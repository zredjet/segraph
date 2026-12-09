// phys.motor — 回転体・燃焼・推力物理モデル（エンジン・ジェットタービン・メカサーボ・ドローン・チェーンソー・ホバー）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "phys.motor",
  summary: "rpm 動的制御によるエンジン・ジェットタービン・メカサーボ・ドローン・チェーンソー・ホバーの回転物理モデル",
  inputs: {},
  params: {
    model: p.enum({
      values: ["engine", "turbine", "servo", "drone", "saw", "hover"],
      default: "engine",
      doc: "動力モデル（engine=内燃エンジン, turbine=ジェットタービン, servo=電動サーボ/メカ関節, drone=マルチローター, saw=チェーンソー, hover=SFホバー推進）",
    }),
    rpm: p.number({
      default: 2400,
      min: 300,
      max: 18000,
      hardMin: 60,
      hardMax: 40000,
      unit: "rpm",
      curve: "exp",
      doc: "回転数（アニメーションで吹かし・加速・停止を描く。loop=true かつ定数時は整数周期に自動同期）",
    }),
    load: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "負荷・スロットル開度（上げるほど燃焼圧・ジェット噴射・歪みが増す）",
    }),
    cylinders: p.int({
      default: 4,
      min: 1,
      max: 12,
      hardMin: 1,
      hardMax: 24,
      doc: "気筒数／タービン翼数（多いほど高周波で滑らかな回転音）",
    }),
    roughness: p.number({
      default: 0.3,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "回転ムラ・排気振動・機械荒さ",
    }),
    spread: p.number({
      default: 0.32,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "排気・空気流のステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "全体ゲイン",
    }),
  },
  example: {
    model: "turbine",
    rpm: { from: 1200, to: 12000, start: 0, end: 0.7, ease: "inOutQuad", curve: "exp" },
    load: 0.72,
    cylinders: 6,
    roughness: 0.25,
    seed: 9,
  },
  process(ctx) {
    const model = ctx.enum("model");
    const rpmStream = ctx.number("rpm");
    const loadStream = ctx.number("load");
    const cylinders = clamp(ctx.int("cylinders"), 1, 24);
    const roughStream = ctx.number("roughness");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const tau = Math.PI * 2;

    const rng = new Prng(seedMix(seed, 9137));

    // loop=true かつ rpm が定数ならシャフト周波数を整数周期にスナップ
    const snapLoop = ctx.loop && rpmStream.isConstant;
    const snappedShaftHz = snapLoop
      ? Math.max(1, Math.round((rpmStream.first() / 60) * ctx.duration)) / Math.max(1e-6, ctx.duration)
      : 0;

    let phShaft = 0;
    let phFire = 0;
    let phSub = 0;
    let phR2 = 0.17;
    let phR3 = 0.43;
    let phR4 = 0.71;
    let jitterState = 0;

    const res1L = new ZdfSvf();
    const res1R = new ZdfSvf();
    const res2L = new ZdfSvf();
    const res2R = new ZdfSvf();
    const airL = new ZdfSvf();
    const airR = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    for (let i = 0; i < total; i++) {
      const rpm = clamp(rpmStream.at(i), 60, 40000);
      const load = clamp(loadStream.at(i), 0, 1.5);
      const rough = clamp(roughStream.at(i), 0, 1);

      // 回転ムラ（スムーズ乱数）
      const n1 = rng.nextBipolar();
      const n2 = rng.nextBipolar();
      jitterState += (n1 - jitterState) * 0.015;
      const jitMult = 1 + jitterState * rough * 0.085;

      const fShaft = (snapLoop ? snappedShaftHz : rpm / 60) * jitMult;
      const fireOrder = model === "engine" ? cylinders * 0.5 : cylinders;
      const fFire = clamp(fShaft * fireOrder, 12, nyquist * 0.85);

      if (i % 16 === 0) {
        if (model === "engine" || model === "saw") {
          const exF1 = clamp(95 + fFire * 1.4 + load * 110, 60, 1800);
          const exF2 = clamp(420 + fFire * 3.2 + load * 480, 180, 5200);
          res1L.setParams("bandpass", exF1, 1.8, 0, sr);
          res1R.setParams("bandpass", clamp(exF1 * 1.03, 60, 1800), 1.8, 0, sr);
          res2L.setParams("bandpass", exF2, 2.2, 0, sr);
          res2R.setParams("bandpass", clamp(exF2 * 0.97, 180, 5200), 2.2, 0, sr);
          airL.setParams("bandpass", clamp(1200 + load * 2600, 400, nyquist), 0.9, 0, sr);
          airR.setParams("bandpass", clamp(1350 + load * 2600, 400, nyquist), 0.9, 0, sr);
        } else if (model === "turbine") {
          const jetF = clamp(360 + load * 1800 + fShaft * 5, 180, 7500);
          res1L.setParams("bandpass", clamp(fFire * 2.5, 200, nyquist), 3.4, 0, sr);
          res1R.setParams("bandpass", clamp(fFire * 2.54, 200, nyquist), 3.4, 0, sr);
          airL.setParams("bandpass", jetF, 0.75, 0, sr);
          airR.setParams("bandpass", clamp(jetF * 1.06, 180, 7500), 0.75, 0, sr);
          res2L.setParams("lowpass", clamp(1600 + load * 6500, 400, nyquist), 0.707, 0, sr);
          res2R.setParams("lowpass", clamp(1600 + load * 6500, 400, nyquist), 0.707, 0, sr);
        } else if (model === "servo") {
          const bodyF = clamp(520 + fFire * 2.2, 180, nyquist);
          res1L.setParams("bandpass", bodyF, 2.8, 0, sr);
          res1R.setParams("bandpass", clamp(bodyF * 1.04, 180, nyquist), 2.8, 0, sr);
          airL.setParams("highpass", clamp(1400 + load * 1200, 500, 7000), 0.707, 0, sr);
          airR.setParams("highpass", clamp(1400 + load * 1200, 500, 7000), 0.707, 0, sr);
        } else if (model === "drone") {
          const washF = clamp(240 + fFire * 1.5, 120, 4200);
          res1L.setParams("lowpass", clamp(1800 + load * 3200, 400, nyquist), 0.9, 0, sr);
          res1R.setParams("lowpass", clamp(1800 + load * 3200, 400, nyquist), 0.9, 0, sr);
          airL.setParams("bandpass", washF, 1.1, 0, sr);
          airR.setParams("bandpass", clamp(washF * 1.05, 120, 4200), 1.1, 0, sr);
        } else {
          // hover
          const hF = clamp(180 + fFire * 1.8 + load * 420, 80, 4800);
          res1L.setParams("lowpass", clamp(900 + load * 4200, 260, nyquist), 1.4, 0, sr);
          res1R.setParams("lowpass", clamp(900 + load * 4200, 260, nyquist), 1.4, 0, sr);
          airL.setParams("bandpass", hF, 1.6, 0, sr);
          airR.setParams("bandpass", clamp(hF * 1.05, 80, 4800), 1.6, 0, sr);
        }
      }

      const noiseL = n1;
      const noiseR = n1 * (1 - spread * 0.7) + n2 * (spread * 0.7);

      let sigL = 0;
      let sigR = 0;

      if (model === "engine") {
        // 非対称気筒燃焼パルス＋クランク軸低域＋排気管 2 共振＋吸気ノイズ
        const p = phFire - Math.floor(phFire);
        const pulse = Math.exp(-p * (5.5 - load * 2.0)) * Math.sin(p * Math.PI * (2 + load * 3)) - 0.18;
        const crank = Math.sin(phShaft * tau) * 0.35 + Math.sin(phFire * tau) * 0.55;
        const raw = Math.tanh((pulse * (1.2 + load * 1.6) + crank) * (1.1 + rough * 0.8));
        const exL = res1L.processSample(raw) * 1.6 + res2L.processSample(raw) * (0.75 + load * 0.75);
        const exR = res1R.processSample(raw) * 1.6 + res2R.processSample(raw) * (0.75 + load * 0.75);
        const airGain = (0.14 + load * 0.24 + rough * 0.14);
        sigL = raw * 0.28 + exL * 0.65 + airL.processSample(noiseL) * airGain;
        sigR = raw * 0.28 + exR * 0.65 + airR.processSample(noiseR) * airGain;
      } else if (model === "turbine") {
        // 高周波タービンブレードのウィーン＋広帯域ジェット噴射轟音
        const whine =
          Math.sin(phFire * tau) * 0.26 +
          Math.sin(phFire * tau * 2.0) * 0.2 +
          Math.sin(phFire * tau * 3.01) * 0.13 +
          Math.sin(phShaft * tau * 1.5) * 0.12;
        const jetAmp = 0.55 + load * 0.95;
        const jetL = res2L.processSample(airL.processSample(noiseL) * 2.2 + noiseL * 0.45) * jetAmp;
        const jetR = res2R.processSample(airR.processSample(noiseR) * 2.2 + noiseR * 0.45) * jetAmp;
        const wL = whine * (0.45 + load * 0.45) + res1L.processSample(noiseL) * 0.4;
        const wR = whine * (0.45 + load * 0.45) + res1R.processSample(noiseR) * 0.4;
        sigL = wL + jetL;
        sigR = wR + jetR;
      } else if (model === "servo") {
        // 精密電動モーター＋歯車噛み合い＋PWM 倍音
        const teeth = Math.sin(phFire * tau) * 0.45 + Math.sin(phFire * tau * 2.0) * 0.3 + Math.sin(phFire * tau * 4.0) * 0.16;
        const whine = Math.sin(phFire * tau * 5.3 + Math.sin(phShaft * tau) * 0.6) * (0.22 + load * 0.25);
        const gearGrind = airL.processSample(noiseL) * (0.14 + rough * 0.32) * (0.5 + 0.5 * Math.sin(phFire * tau));
        const gearGrindR = airR.processSample(noiseR) * (0.14 + rough * 0.32) * (0.5 + 0.5 * Math.sin(phFire * tau));
        sigL = res1L.processSample(teeth + whine) * 1.1 + teeth * 0.35 + gearGrind;
        sigR = res1R.processSample(teeth + whine) * 1.1 + teeth * 0.35 + gearGrindR;
      } else if (model === "drone") {
        // 4 基の微妙にズレたプロペラうなり＋ダウンウォッシュ風音
        const prop = (ph: number) => Math.sin(ph * tau) * 0.5 + Math.sin(ph * tau * 2) * 0.35 + Math.sin(ph * tau * 3) * 0.22;
        const pL = prop(phFire) + prop(phR2) * 0.92 + prop(phR3) * 0.55;
        const pR = prop(phFire) * 0.55 + prop(phR3) * 0.92 + prop(phR4);
        const washAmp = 0.45 + load * 0.55;
        sigL = res1L.processSample(pL * 0.38) + airL.processSample(noiseL) * washAmp;
        sigR = res1R.processSample(pR * 0.38) + airR.processSample(noiseR) * washAmp;
      } else if (model === "saw") {
        // 攻撃的な 2 ストローク燃焼＋チェーン金属カチャカチャ音
        const p = phFire - Math.floor(phFire);
        const bark = Math.tanh((Math.exp(-p * 7) * 2.4 - 0.35 + Math.sin(phFire * tau * 2.5) * 0.4) * (1.8 + load * 2.4));
        const chain = Math.sin(phFire * tau * 7.1 + n1 * 0.8) * (0.22 + load * 0.25);
        sigL = res1L.processSample(bark) * 1.2 + res2L.processSample(bark + chain) * 0.95 + airL.processSample(noiseL) * (0.2 + rough * 0.25);
        sigR = res1R.processSample(bark) * 1.2 + res2R.processSample(bark + chain) * 0.95 + airR.processSample(noiseR) * (0.2 + rough * 0.25);
      } else {
        // hover: SF 反重力ツインハミング＋低域脈動＋イオン風
        const h1 = Math.sin(phFire * tau) * 0.45 + Math.sin(phSub * tau) * 0.42;
        const h2 = Math.sin(phR2 * tau * 1.5) * 0.32 + Math.sin(phFire * tau * 2.02) * 0.24;
        const pulse = 0.72 + 0.28 * Math.sin(phShaft * tau * 0.5);
        sigL = res1L.processSample((h1 + h2) * pulse) + airL.processSample(noiseL) * (0.28 + load * 0.35);
        sigR = res1R.processSample((h1 + h2 * 0.95) * pulse) + airR.processSample(noiseR) * (0.28 + load * 0.35);
      }

      const g = dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh(dcL.processSample(sigL) * 0.95) * g;
      out.right[i] = Math.tanh(dcR.processSample(sigR) * 0.95) * g;

      phShaft += fShaft / sr;
      if (phShaft >= 1) phShaft -= Math.floor(phShaft);
      phFire += fFire / sr;
      if (phFire >= 1) phFire -= Math.floor(phFire);
      phSub += (fFire * 0.5) / sr;
      if (phSub >= 1) phSub -= Math.floor(phSub);
      phR2 += (fFire * 1.013) / sr;
      if (phR2 >= 1) phR2 -= Math.floor(phR2);
      phR3 += (fFire * 0.989) / sr;
      if (phR3 >= 1) phR3 -= Math.floor(phR3);
      phR4 += (fFire * 1.024) / sr;
      if (phR4 >= 1) phR4 -= Math.floor(phR4);
    }

    // loop=true 時は最終周の末尾 35ms を直前プリロール周の末尾と等パワークロスフェードしてシームレス化
    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.035), Math.floor(nCycle * 0.25));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      if (xfade > 4 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = (k + 1) / (xfade + 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
      }
    }

    return out;
  },
});
