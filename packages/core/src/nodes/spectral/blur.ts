// spectral.blur — STFT スペクトル凍結・ブラー・オクターブシマー（異空間・幽玄パッド・魔法結界・時間凍結用）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export default defineNode({
  type: "spectral.blur",
  summary: "STFT 周波数領域でスペクトルを時間的に溶かす／凍結・オクターブシマー化する異空間パッド＆テクスチャ処理",
  inputs: {
    in: { doc: "スペクトル加工する入力音声" },
  },
  params: {
    fftSize: p.enum({
      values: ["512", "1024", "2048", "4096"],
      default: "2048",
      doc: "STFT 窓長（大きいほど滑らかで夢幻的な周波数解像度になる）",
    }),
    blur: p.number({
      default: 0.78,
      min: 0,
      max: 0.99,
      hardMin: 0,
      hardMax: 0.995,
      animatable: false,
      doc: "スペクトル振幅の時間平滑化量（大きいほど音色が空間へ溶け残る）",
    }),
    freeze: p.enum({
      values: ["off", "on"],
      default: "off",
      doc: "on で freezeAt 時点のスペクトルを凍結して持続パッド化する",
    }),
    freezeAt: p.number({
      default: 0.14,
      min: 0,
      max: 60,
      hardMin: 0,
      hardMax: 300,
      unit: "s",
      animatable: false,
      doc: "freeze=on のときにスペクトルを凍結する時刻",
    }),
    shimmer: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "1 オクターブ上の周波数ビンへエネルギーを転写する神秘的シマー量",
    }),
    brightness: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      animatable: false,
      doc: "高域スペクトルの明暗チルト（負で暗く深い、正で透明に輝く）",
    }),
    stereo: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "中高域（250Hz 以上）のステレオ位相拡散による空間の広がり",
    }),
    mix: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とスペクトル処理音の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "位相拡散の乱数種",
    }),
  },
  example: {
    fftSize: "2048",
    blur: 0.84,
    freeze: "off",
    shimmer: 0.35,
    brightness: 0.15,
    stereo: 0.7,
    mix: 0.8,
    seed: 17,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const n = Number(ctx.enum("fftSize"));
    const half = n >> 1;
    const hop = n >> 2; // 75% オーバーラップ（Hann 窓で完全再構成）
    const blur = clamp(ctx.number("blur").first(), 0, 0.995);
    const freeze = ctx.enum("freeze") === "on";
    const freezeSamp = Math.round(ctx.number("freezeAt").first() * ctx.sampleRate);
    const shimmer = clamp(ctx.number("shimmer").first(), 0, 1);
    const brightness = clamp(ctx.number("brightness").first(), -1, 1);
    const stereo = clamp(ctx.number("stereo").first(), 0, 1);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const win = hannWindow(n);
    const prng = new Prng(seedMix(seed, 0x5bec7b10));

    const accL = new Float64Array(total);
    const accR = new Float64Array(total);
    const norm = new Float64Array(total);

    const smoothMagL = new Float64Array(half + 1);
    const smoothMagR = new Float64Array(half + 1);
    const phaseL = new Float64Array(half + 1);
    const phaseR = new Float64Array(half + 1);
    const prevInPhaseL = new Float64Array(half + 1);
    const prevInPhaseR = new Float64Array(half + 1);

    const reL = new Float64Array(n);
    const imL = new Float64Array(n);
    const reR = new Float64Array(n);
    const imR = new Float64Array(n);

    // 初期位相をランダム化（低域 <250Hz は L/R 共通にしてモノラル互換性を維持）
    const monoBinLimit = Math.max(2, Math.floor((250 * n) / sr));
    const tau = Math.PI * 2;
    for (let k = 0; k <= half; k++) {
      const p0 = prng.nextFloat() * tau;
      phaseL[k] = p0;
      phaseR[k] = k < monoBinLimit ? p0 : p0 + (prng.nextBipolar() * Math.PI * stereo);
    }

    const omegaPerHop = (tau * hop) / n;
    let frozen = false;

    // ゼロ遅延で先頭から途切れなく再構成するため -n + hop から走査
    for (let frameStart = -n + hop; frameStart < total; frameStart += hop) {
      reL.fill(0);
      imL.fill(0);
      reR.fill(0);
      imR.fill(0);

      for (let j = 0; j < n; j++) {
        const idx = frameStart + j;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          reL[j] = src.left[idx]! * w;
          reR[j] = src.right[idx]! * w;
        }
      }

      fftInPlace(reL, imL);
      fftInPlace(reR, imR);

      const frameCenter = frameStart + half;
      if (freeze && !frozen && frameCenter >= freezeSamp) {
        // 凍結時刻に達した瞬間のスペクトルを保持（もし直前が無音なら現在フレームを採用）
        let curEnergy = 0;
        for (let k = 1; k < half; k++) {
          curEnergy += smoothMagL[k]! + smoothMagR[k]!;
        }
        if (curEnergy < 1e-6) {
          for (let k = 1; k < half; k++) {
            smoothMagL[k] = Math.hypot(reL[k]!, imL[k]!);
            smoothMagR[k] = Math.hypot(reR[k]!, imR[k]!);
          }
        }
        frozen = true;
      }

      const alpha = frozen ? 1 : blur;
      const diffuseAmt = frozen ? 1 : clamp(blur * 1.15, 0, 1);

      for (let k = 1; k < half; k++) {
        const curMagL = Math.hypot(reL[k]!, imL[k]!);
        const curMagR = Math.hypot(reR[k]!, imR[k]!);
        const curPhL = Math.atan2(imL[k]!, reL[k]!);
        const curPhR = Math.atan2(imR[k]!, reR[k]!);

        if (!frozen) {
          smoothMagL[k] = smoothMagL[k]! * alpha + curMagL * (1 - alpha);
          smoothMagR[k] = smoothMagR[k]! * alpha + curMagR * (1 - alpha);
        }

        // ブラー・凍結が強いほど自然な角速度前進＋微小揺らぎで滑らかなクラウド位相にする
        const expected = k * omegaPerHop;
        const dPhL = curPhL - prevInPhaseL[k]!;
        const dPhR = curPhR - prevInPhaseR[k]!;
        prevInPhaseL[k] = curPhL;
        prevInPhaseR[k] = curPhR;

        const randStep = prng.nextBipolar() * Math.PI * 0.45 * diffuseAmt;
        const randStepR = k < monoBinLimit ? randStep : prng.nextBipolar() * Math.PI * 0.45 * diffuseAmt * stereo + randStep * (1 - stereo);
        phaseL[k] = phaseL[k]! + expected * diffuseAmt + dPhL * (1 - diffuseAmt) + randStep;
        phaseR[k] = phaseR[k]! + expected * diffuseAmt + dPhR * (1 - diffuseAmt) + randStepR;
        if (k < monoBinLimit) {
          phaseR[k] = phaseL[k]!;
        }
      }

      // シマー（1 オクターブ上へ転写）と明暗チルトを適用して合成スペクトルを構成
      reL[0] = 0;
      imL[0] = 0;
      reR[0] = 0;
      imR[0] = 0;
      reL[half] = 0;
      imL[half] = 0;
      reR[half] = 0;
      imR[half] = 0;

      for (let k = 1; k < half; k++) {
        let mL = smoothMagL[k]!;
        let mR = smoothMagR[k]!;
        if (shimmer > 0 && k % 2 === 0 && (k >> 1) >= 1) {
          const srcBin = k >> 1;
          mL += smoothMagL[srcBin]! * shimmer * 0.55;
          mR += smoothMagR[srcBin]! * shimmer * 0.55;
        }
        if (brightness !== 0) {
          const normF = k / half;
          const tiltGain = Math.pow(Math.max(0.02, normF * 6), brightness * 0.45);
          mL *= tiltGain;
          mR *= tiltGain;
        }

        const pL = phaseL[k]!;
        const pR = phaseR[k]!;
        const cL = mL * Math.cos(pL);
        const sL = mL * Math.sin(pL);
        const cR = mR * Math.cos(pR);
        const sR = mR * Math.sin(pR);

        reL[k] = cL;
        imL[k] = sL;
        reL[n - k] = cL;
        imL[n - k] = -sL;

        reR[k] = cR;
        imR[k] = sR;
        reR[n - k] = cR;
        imR[n - k] = -sR;
      }

      ifftInPlace(reL, imL);
      ifftInPlace(reR, imR);

      for (let j = 0; j < n; j++) {
        const idx = frameStart + j;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          accL[idx] = accL[idx]! + reL[j]! * w;
          accR[idx] = accR[idx]! + reR[j]! * w;
          norm[idx] = norm[idx]! + w * w;
        }
      }
    }

    const blurMakeup = 1 + (freeze ? 0.9 : blur * 0.85);
    for (let i = 0; i < total; i++) {
      const denom = Math.max(1e-6, norm[i]!);
      const wetL = (accL[i]! / denom) * blurMakeup;
      const wetR = (accR[i]! / denom) * blurMakeup;
      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - m) + wetL * m;
      out.right[i] = src.right[i]! * (1 - m) + wetR * m;
    }

    return out;
  },
});
