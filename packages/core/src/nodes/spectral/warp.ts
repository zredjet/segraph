// spectral.warp — Serum 2 / Ableton Spectral Resonator 流 STFT 周波数領域ワープ FX（和音クオンタイズ・倍音ストレッチ・スペクトルコム・ビン撹拌・ロボ化・凍結・奇偶ステレオ分離）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export const SPECTRAL_WARP_MODES = [
  "harmonic_quantize",
  "freq_stretch",
  "spectral_comb",
  "bin_scramble",
  "robot_flatten",
  "spectral_freeze",
  "odd_even_split",
] as const;

export type SpectralWarpMode = (typeof SPECTRAL_WARP_MODES)[number];

export const SPECTRAL_WARP_CHORDS = [
  "unison",
  "fifth",
  "major",
  "minor",
  "sus4",
  "maj7",
  "min9",
  "whole_tone",
] as const;

export type SpectralWarpChord = (typeof SPECTRAL_WARP_CHORDS)[number];

const CHORD_INTERVALS: Readonly<Record<SpectralWarpChord, readonly number[]>> = {
  unison: [0],
  fifth: [0, 7],
  major: [0, 4, 7],
  minor: [0, 3, 7],
  sus4: [0, 5, 7],
  maj7: [0, 4, 7, 11],
  min9: [0, 3, 7, 10, 14],
  whole_tone: [0, 2, 4, 6, 8, 10],
};

function buildChordTargetBins(
  rootFreq: number,
  chord: SpectralWarpChord,
  fftSize: number,
  sr: number,
): Int32Array {
  const half = fftSize >> 1;
  const binHz = sr / fftSize;
  const intervals = CHORD_INTERVALS[chord];
  const allowedBins: number[] = [];

  for (let oct = -2; oct <= 7; oct++) {
    for (const semi of intervals) {
      const hz = rootFreq * Math.pow(2, oct + semi / 12);
      if (hz < binHz * 1.5 || hz >= sr * 0.46) continue;
      const b = Math.round(hz / binHz);
      if (b >= 1 && b < half) {
        allowedBins.push(b);
      }
    }
  }
  allowedBins.sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const b of allowedBins) {
    if (uniq.length === 0 || uniq[uniq.length - 1] !== b) uniq.push(b);
  }
  if (uniq.length === 0) uniq.push(Math.max(1, Math.min(half - 1, Math.round(rootFreq / binHz))));

  const nearest = new Int32Array(half);
  let ptr = 0;
  for (let k = 1; k < half; k++) {
    while (ptr + 1 < uniq.length && Math.abs(uniq[ptr + 1]! - k) <= Math.abs(uniq[ptr]! - k)) {
      ptr++;
    }
    nearest[k] = uniq[ptr]!;
  }
  return nearest;
}

export default defineNode({
  type: "spectral.warp",
  summary:
    "Serum 2 / Ableton Spectral Resonator 流の STFT 周波数領域ワープ FX。和音スペクトル吸着・非線形周波数ストレッチ・スペクトルコム・ビン撹拌・ロボティクス位相平坦化・凍結・奇偶ステレオ分離の 7 モードで魔法・SF・クリスタル音色へ変貌させる",
  inputs: {
    in: { doc: "周波数領域でワープ処理する入力音声" },
  },
  params: {
    mode: p.enum({
      values: SPECTRAL_WARP_MODES,
      default: "harmonic_quantize",
      doc: "スペクトルワープモード（harmonic_quantize=和音吸着, freq_stretch=非線形倍音ストレッチ, spectral_comb=金属スペクトルコム, bin_scramble=粒子ビン撹拌, robot_flatten=ロボ位相平坦化, spectral_freeze=スペクトル凍結, odd_even_split=奇偶ステレオ分離）",
    }),
    amount: p.number({
      default: 0.78,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ワープ変形強度（0=原スペクトル維持、1=最大変形）",
    }),
    shift: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      doc: "周波数シフト／ストレッチ傾き／コム位相／凍結ポイント調整",
    }),
    rootFreq: p.number({
      default: 220,
      min: 40,
      max: 2000,
      hardMin: 24,
      hardMax: 4000,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "harmonic_quantize / spectral_comb の基準周波数",
    }),
    chord: p.enum({
      values: SPECTRAL_WARP_CHORDS,
      default: "maj7",
      doc: "harmonic_quantize 時にエネルギーを集約する和音スケール",
    }),
    wet: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ウェット比率",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "bin_scramble / 位相拡散用の乱数種",
    }),
  },
  example: {
    mode: "harmonic_quantize",
    amount: 0.85,
    shift: 0.12,
    rootFreq: 261.63,
    chord: "maj7",
    wet: 0.72,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode") as SpectralWarpMode;
    const amountStream = ctx.number("amount");
    const shiftStream = ctx.number("shift");
    const rootFreq = clamp(ctx.number("rootFreq").first(), 24, 4000);
    const chord = ctx.enum("chord") as SpectralWarpChord;
    const wetStream = ctx.number("wet");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const nCycle = ctx.numSamples;
    const out = createStereoBuffer(total);
    if (total === 0) return out;

    const n = 1024;
    const half = n >> 1;
    const hop = n >> 2;
    const win = hannWindow(n);
    const tau = Math.PI * 2;
    const binHz = sr / n;
    const prng = new Prng(seedMix(seed, 0x5bec7a4b));

    // loop=true では renderGraph が 3 周プリロールした末尾 1 周（[total-nCycle .. total)）を周期対象として処理し、
    // 終端継続を先頭へ等パワーオーバーラップラップした完全周期バッファを全 3 周へ展開する
    const cycleBase = ctx.loop ? total - nCycle : 0;
    const spanLen = ctx.loop ? nCycle : total;
    const xfadeLen = ctx.loop ? Math.min(Math.round(sr * 0.06), nCycle >> 2) : 0;
    const renderLen = spanLen + xfadeLen;

    const accL = new Float64Array(renderLen);
    const accR = new Float64Array(renderLen);
    const norm = new Float64Array(renderLen);

    const reL = new Float64Array(n);
    const imL = new Float64Array(n);
    const reR = new Float64Array(n);
    const imR = new Float64Array(n);

    const magL = new Float64Array(half + 1);
    const magR = new Float64Array(half + 1);
    const phL = new Float64Array(half + 1);
    const phR = new Float64Array(half + 1);

    const dstMagL = new Float64Array(half + 1);
    const dstMagR = new Float64Array(half + 1);
    const dstPhL = new Float64Array(half + 1);
    const dstPhR = new Float64Array(half + 1);

    const runPhL = new Float64Array(half + 1);
    const runPhR = new Float64Array(half + 1);
    const monoBinLimit = Math.max(2, Math.floor((220 * n) / sr));
    for (let k = 0; k <= half; k++) {
      const p0 = prng.nextFloat() * tau;
      runPhL[k] = p0;
      runPhR[k] = k < monoBinLimit ? p0 : p0 + prng.nextBipolar() * Math.PI * 0.65;
    }

    const chordMap = mode === "harmonic_quantize" ? buildChordTargetBins(rootFreq, chord, n, sr) : null;

    // bin_scramble 用の決定論的ローカル置換テーブル
    const scramblePerm = new Int32Array(half);
    for (let k = 1; k < half; k++) scramblePerm[k] = k;
    if (mode === "bin_scramble") {
      const baseAmt = clamp(amountStream.first(), 0, 1);
      const radius = Math.max(2, Math.round(4 + baseAmt * 34));
      for (let k = 1; k < half; k++) {
        const delta = Math.round(prng.nextBipolar() * radius);
        const target = clamp(k + delta, 1, half - 1);
        const tmp = scramblePerm[k]!;
        scramblePerm[k] = scramblePerm[target]!;
        scramblePerm[target] = tmp;
      }
    }

    // spectral_freeze 用：事前スキャンして凍結フレーム（loop 時は最大エネルギーフレーム）を決定
    const freezeMagL = new Float64Array(half + 1);
    const freezeMagR = new Float64Array(half + 1);
    let hasFreeze = false;
    const captureFrame = (startIdx: number): void => {
      reL.fill(0);
      imL.fill(0);
      reR.fill(0);
      imR.fill(0);
      for (let j = 0; j < n; j++) {
        const rawIdx = startIdx + j;
        const idx = ctx.loop ? cycleBase + (((rawIdx % nCycle) + nCycle) % nCycle) : rawIdx;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          reL[j] = src.left[idx]! * w;
          reR[j] = src.right[idx]! * w;
        }
      }
      fftInPlace(reL, imL);
      fftInPlace(reR, imR);
      for (let k = 1; k < half; k++) {
        freezeMagL[k] = Math.hypot(reL[k]!, imL[k]!);
        freezeMagR[k] = Math.hypot(reR[k]!, imR[k]!);
      }
      hasFreeze = true;
    };

    if (mode === "spectral_freeze") {
      if (ctx.loop) {
        let bestStart = 0;
        let bestE = -1;
        for (let fs = 0; fs < nCycle; fs += hop) {
          let e = 0;
          for (let j = 0; j < n; j += 8) {
            const idx = cycleBase + ((fs + j) % nCycle);
            const s = src.left[idx]! + src.right[idx]!;
            e += s * s;
          }
          if (e > bestE) {
            bestE = e;
            bestStart = fs;
          }
        }
        captureFrame(bestStart);
      } else {
        const freezeFrac = clamp(0.16 + (clamp(shiftStream.first(), -1, 1) + 1) * 0.22, 0.04, 0.78);
        const targetStart = Math.max(0, Math.min(Math.max(0, total - n), Math.round(total * freezeFrac)));
        captureFrame(targetStart);
      }
    }

    const omegaPerHop = (tau * hop) / n;
    const frameMin = -n + hop;

    for (let frameStart = frameMin; frameStart < renderLen; frameStart += hop) {
      reL.fill(0);
      imL.fill(0);
      reR.fill(0);
      imR.fill(0);

      for (let j = 0; j < n; j++) {
        const rawIdx = frameStart + j;
        const idx = ctx.loop ? cycleBase + (((rawIdx % nCycle) + nCycle) % nCycle) : rawIdx;
        if (idx >= 0 && idx < total) {
          const w = win[j]!;
          reL[j] = src.left[idx]! * w;
          reR[j] = src.right[idx]! * w;
        }
      }

      fftInPlace(reL, imL);
      fftInPlace(reR, imR);

      const rawCenter = frameStart + half;
      const centerSample = ctx.loop
        ? cycleBase + (((rawCenter % nCycle) + nCycle) % nCycle)
        : clamp(rawCenter, 0, total - 1);
      const amt = clamp(amountStream.at(centerSample), 0, 1);
      const shift = clamp(shiftStream.at(centerSample), -1, 1);

      let inEnergy = 0;
      for (let k = 1; k < half; k++) {
        const mL = Math.hypot(reL[k]!, imL[k]!);
        const mR = Math.hypot(reR[k]!, imR[k]!);
        magL[k] = mL;
        magR[k] = mR;
        phL[k] = Math.atan2(imL[k]!, reL[k]!);
        phR[k] = Math.atan2(imR[k]!, reR[k]!);
        inEnergy += mL * mL + mR * mR;
        runPhL[k] = (runPhL[k]! + k * omegaPerHop) % tau;
        runPhR[k] = (runPhR[k]! + k * omegaPerHop) % tau;
      }

      dstMagL.fill(0);
      dstMagR.fill(0);

      if (mode === "harmonic_quantize" && chordMap) {
        const shiftFactor = Math.pow(2, shift * 0.5);
        for (let k = 1; k < half; k++) {
          const keep = 1 - amt;
          dstMagL[k] = dstMagL[k]! + magL[k]! * keep;
          dstMagR[k] = dstMagR[k]! + magR[k]! * keep;
          const baseT = chordMap[k]!;
          const shiftedT = clamp(Math.round(baseT * shiftFactor), 1, half - 1);
          dstMagL[shiftedT] = dstMagL[shiftedT]! + magL[k]! * amt * 0.82;
          dstMagR[shiftedT] = dstMagR[shiftedT]! + magR[k]! * amt * 0.82;
          dstPhL[k] = runPhL[k]!;
          dstPhR[k] = runPhR[k]!;
        }
      } else if (mode === "freq_stretch") {
        const expFactor = Math.pow(2, -shift * 0.65);
        const linShiftBins = shift * amt * half * 0.16;
        for (let k = 1; k < half; k++) {
          const warpedK = Math.pow(k / half, expFactor) * half - linShiftBins;
          const srcK = k * (1 - amt) + warpedK * amt;
          if (srcK >= 1 && srcK < half - 1) {
            const k0 = Math.floor(srcK);
            const f = srcK - k0;
            dstMagL[k] = magL[k0]! * (1 - f) + magL[k0 + 1]! * f;
            dstMagR[k] = magR[k0]! * (1 - f) + magR[k0 + 1]! * f;
          }
          dstPhL[k] = runPhL[k]!;
          dstPhR[k] = runPhR[k]!;
        }
      } else if (mode === "spectral_comb") {
        const spacing = Math.max(30, rootFreq * (0.5 + amt * 1.35));
        const sharp = 1.5 + amt * 4.5;
        for (let k = 1; k < half; k++) {
          const hz = k * binHz;
          const waveL = 0.5 + 0.5 * Math.cos((tau * hz) / spacing + shift * Math.PI);
          const waveR =
            k < monoBinLimit
              ? waveL
              : 0.5 + 0.5 * Math.cos((tau * hz) / spacing + shift * Math.PI + 0.65 * amt);
          const maskL = (1 - amt) + amt * (0.06 + 0.94 * Math.pow(waveL, sharp));
          const maskR = (1 - amt) + amt * (0.06 + 0.94 * Math.pow(waveR, sharp));
          dstMagL[k] = magL[k]! * maskL;
          dstMagR[k] = magR[k]! * maskR;
          dstPhL[k] = phL[k]!;
          dstPhR[k] = phR[k]!;
        }
      } else if (mode === "bin_scramble") {
        const shiftOffset = Math.round(shift * 14);
        for (let k = 1; k < half; k++) {
          const sk = clamp(scramblePerm[k]! + shiftOffset, 1, half - 1);
          dstMagL[k] = magL[k]! * (1 - amt) + magL[sk]! * amt;
          const skR = k < monoBinLimit ? sk : clamp(scramblePerm[half - 1 - k]! - shiftOffset, 1, half - 1);
          dstMagR[k] = magR[k]! * (1 - amt) + (magR[sk]! * 0.72 + magR[skR]! * 0.28) * amt;
          dstPhL[k] = runPhL[k]!;
          dstPhR[k] = runPhR[k]!;
        }
      } else if (mode === "robot_flatten") {
        const carrierPh = shift * Math.PI;
        for (let k = 1; k < half; k++) {
          dstMagL[k] = Math.pow(magL[k]!, 1 + amt * 0.14);
          dstMagR[k] = Math.pow(magR[k]!, 1 + amt * 0.14);
          // 位相をフレーム固定キャリアグリッドへ吸着させることで硬質なロボット・ボコーダー質感を作る
          const flatPh = carrierPh + (k % 2 === 0 ? 0 : amt * 0.35);
          dstPhL[k] = phL[k]! * (1 - amt) + flatPh * amt;
          dstPhR[k] = phR[k]! * (1 - amt) + (k < monoBinLimit ? flatPh : flatPh + 0.18 * amt) * amt;
        }
      } else if (mode === "spectral_freeze") {
        const shiftFactor = Math.pow(2, shift * 0.45);
        for (let k = 1; k < half; k++) {
          const srcK = clamp(Math.round(k / shiftFactor), 1, half - 1);
          const fL = hasFreeze ? freezeMagL[srcK]! : magL[k]!;
          const fR = hasFreeze ? freezeMagR[srcK]! : magR[k]!;
          dstMagL[k] = magL[k]! * (1 - amt) + fL * amt;
          dstMagR[k] = magR[k]! * (1 - amt) + fR * amt;
          dstPhL[k] = runPhL[k]!;
          dstPhR[k] = runPhR[k]!;
        }
      } else {
        // odd_even_split: 低域はモノ芯を保持し、中高域の奇数・偶数ビンを左右へホログラフィック分離
        const shiftBins = Math.round(shift * 6 * amt);
        for (let k = 1; k < half; k++) {
          if (k < monoBinLimit) {
            dstMagL[k] = magL[k]!;
            dstMagR[k] = magR[k]!;
            dstPhL[k] = phL[k]!;
            dstPhR[k] = phR[k]!;
            continue;
          }
          const srcK = clamp(k - shiftBins, 1, half - 1);
          const isEven = (k & 1) === 0;
          const gainL = isEven ? 1 + amt * 0.45 : 1 - amt * 0.78;
          const gainR = isEven ? 1 - amt * 0.78 : 1 + amt * 0.45;
          dstMagL[k] = magL[srcK]! * gainL;
          dstMagR[k] = magR[k]! * gainR;
          dstPhL[k] = runPhL[k]!;
          dstPhR[k] = runPhR[k]!;
        }
      }

      // エネルギー正規化でモード切替時の極端な音量変動を防止
      let outEnergy = 0;
      for (let k = 1; k < half; k++) {
        outEnergy += dstMagL[k]! * dstMagL[k]! + dstMagR[k]! * dstMagR[k]!;
      }
      const normGain =
        mode === "spectral_freeze"
          ? 1.0
          : outEnergy > 1e-8 && inEnergy > 1e-8
            ? clamp(Math.sqrt(inEnergy / outEnergy), 0.35, 2.2)
            : 1.0;

      reL[0] = 0;
      imL[0] = 0;
      reR[0] = 0;
      imR[0] = 0;
      reL[half] = 0;
      imL[half] = 0;
      reR[half] = 0;
      imR[half] = 0;

      for (let k = 1; k < half; k++) {
        const mL = dstMagL[k]! * normGain;
        const mR = dstMagR[k]! * normGain;
        const cL = mL * Math.cos(dstPhL[k]!);
        const sL = mL * Math.sin(dstPhL[k]!);
        const cR = mR * Math.cos(dstPhR[k]!);
        const sR = mR * Math.sin(dstPhR[k]!);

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
        if (idx >= 0 && idx < renderLen) {
          const w = win[j]!;
          accL[idx] = accL[idx]! + reL[j]! * w;
          accR[idx] = accR[idx]! + reR[j]! * w;
          norm[idx] = norm[idx]! + w * w;
        }
      }
    }

    if (ctx.loop && xfadeLen > 0) {
      // 1 周期分の終端継続を先頭へ等パワーオーバーラップラップし、完全周期波形として全 3 周へ書き出す
      const cycL = new Float64Array(nCycle);
      const cycR = new Float64Array(nCycle);
      for (let i = 0; i < nCycle; i++) {
        let wetL = accL[i]! / Math.max(1e-6, norm[i]!);
        let wetR = accR[i]! / Math.max(1e-6, norm[i]!);
        if (i < xfadeLen) {
          const tailIdx = nCycle + i;
          const tailL = accL[tailIdx]! / Math.max(1e-6, norm[tailIdx]!);
          const tailR = accR[tailIdx]! / Math.max(1e-6, norm[tailIdx]!);
          const t = i / xfadeLen;
          const gHead = Math.sin(t * Math.PI * 0.5);
          const gTail = Math.cos(t * Math.PI * 0.5);
          wetL = wetL * gHead + tailL * gTail;
          wetR = wetR * gHead + tailR * gTail;
        }
        const sIdx = cycleBase + i;
        const wet = clamp(wetStream.at(sIdx), 0, 1);
        cycL[i] = clamp(src.left[sIdx]! * (1 - wet) + wetL * wet, -2.5, 2.5);
        cycR[i] = clamp(src.right[sIdx]! * (1 - wet) + wetR * wet, -2.5, 2.5);
      }
      for (let i = 0; i < total; i++) {
        out.left[i] = cycL[i % nCycle]!;
        out.right[i] = cycR[i % nCycle]!;
      }
      return out;
    }

    for (let i = 0; i < total; i++) {
      const denom = Math.max(1e-6, norm[i]!);
      const wetL = accL[i]! / denom;
      const wetR = accR[i]! / denom;
      const wet = clamp(wetStream.at(i), 0, 1);
      out.left[i] = clamp(src.left[i]! * (1 - wet) + wetL * wet, -2.5, 2.5);
      out.right[i] = clamp(src.right[i]! * (1 - wet) + wetR * wet, -2.5, 2.5);
    }

    return out;
  },
});
