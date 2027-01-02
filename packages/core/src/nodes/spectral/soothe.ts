// spectral.soothe — 耳に刺さる狭帯域共鳴ピーク・電子音リング・箱鳴りを STFT 上で自動検出し滑らかに抑圧する動的スペクトル共鳴サプレッサー（Soothe 系・loop: true シームレス対応）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { defineNode, p } from "../define";

function processSootheChannel(
  input: Float64Array,
  sr: number,
  n: number,
  win: Float64Array,
  mode: string,
  depthAt: (idx: number) => number,
  sharpness: number,
  focusLow: number,
  focusHigh: number,
  smooth: number,
  loopCycle: number,
): Float64Array {
  const total = input.length;
  const out = new Float64Array(total);
  const weightSum = new Float64Array(total);
  const half = n >> 1;
  const hop = n >> 2;
  const binHz = sr / n;

  const loBin = clamp(Math.floor(focusLow / binHz), 1, half - 2);
  const hiBin = clamp(Math.ceil(focusHigh / binHz), loBin + 1, half - 1);
  // Hann 窓メインローブ（±2 ビン）を除外して真の周辺フロアを算出（鋭い正弦波リングの自己汚染を防止）
  const excludeInner = 3;
  const neighHalf = clamp(Math.round(18 / Math.max(1, sharpness * 0.55)), 6, 22);
  const kneeDb = mode === "hard" ? 2.0 : 3.4;
  const slope = mode === "hard" ? 0.92 : 0.68;
  const atkSmooth = smooth * 0.42;
  const relSmooth = smooth;

  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const mags = new Float64Array(half + 1);
  const gainState = new Float64Array(half + 1);
  gainState.fill(1.0);

  for (let start = -n + hop; start < total; start += hop) {
    re.fill(0);
    im.fill(0);
    let energy = 0;
    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx >= 0 && idx < total) {
        const s = input[idx]! * win[j]!;
        re[j] = s;
        energy += s * s;
      } else if (loopCycle > 0 && idx >= total && idx - loopCycle >= 0 && idx - loopCycle < total) {
        // ループ終端では次周期先頭を循環参照し、ゼロ詰めによる RMS 落ち込みを根絶
        const s = input[idx - loopCycle]! * win[j]!;
        re[j] = s;
        energy += s * s;
      } else if (loopCycle > 0 && idx < 0 && idx + loopCycle >= 0 && idx + loopCycle < total) {
        // ループ先頭側でも前周期末尾を循環参照し、COLA 重みを均一化
        const s = input[idx + loopCycle]! * win[j]!;
        re[j] = s;
        energy += s * s;
      }
    }

    if (energy < 1e-12) {
      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx >= 0 && idx < total) weightSum[idx] = weightSum[idx]! + win[j]! * win[j]!;
      }
      continue;
    }

    fftInPlace(re, im);

    for (let k = 0; k <= half; k++) {
      mags[k] = Math.hypot(re[k]!, im[k]!);
    }

    const centerIdx = clamp(start + half, 0, total - 1);
    const maxDepthDb = clamp(depthAt(centerIdx), 0, 24);

    for (let k = 0; k <= half; k++) {
      let targetGain = 1.0;

      if (k >= loBin && k <= hiBin && maxDepthDb > 0.01) {
        // 帯域端の滑らかなフェード重み（帯域境界での段差防止）
        const edgeFadeLo = clamp((k - loBin) / Math.max(1, Math.min(6, (hiBin - loBin) * 0.2)), 0, 1);
        const edgeFadeHi = clamp((hiBin - k) / Math.max(1, Math.min(6, (hiBin - loBin) * 0.2)), 0, 1);
        const bandWeight = Math.min(edgeFadeLo, edgeFadeHi);

        // 中心ビン近傍を除いた周辺スペクトルの局所基準フロア（平均＋中央寄り下限補正）
        let sum = 0;
        let count = 0;
        const a = Math.max(1, k - neighHalf);
        const b = Math.min(half - 1, k + neighHalf);
        for (let m = a; m <= b; m++) {
          if (Math.abs(m - k) < excludeInner) continue;
          sum += mags[m]!;
          count++;
        }
        const localFloor = count > 0 ? sum / count : mags[k]!;
        const curMag = mags[k]!;
        if (curMag > localFloor * 1.05 && localFloor > 1e-11) {
          const excessDb = 20 * Math.log10(curMag / localFloor);
          if (excessDb > kneeDb) {
            const over = excessDb - kneeDb;
            // ソフトニー曲線で突出ピーク量に応じた滑らかな動的減衰を算出
            const rawCutDb = Math.min(maxDepthDb, over * slope * (0.75 + sharpness * 0.14));
            targetGain = dbToGain(-rawCutDb * bandWeight);
          }
        }
      }

      const prevG = gainState[k]!;
      const coeff = targetGain < prevG ? atkSmooth : relSmooth;
      const gSmooth = prevG * coeff + targetGain * (1 - coeff);
      gainState[k] = gSmooth;

      const applied = mode === "delta" ? 1 - gSmooth : gSmooth;
      re[k] = re[k]! * applied;
      im[k] = im[k]! * applied;
      if (k > 0 && k < half) {
        re[n - k] = re[k]!;
        im[n - k] = -im[k]!;
      }
    }

    ifftInPlace(re, im);

    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx >= 0 && idx < total) {
        const w = win[j]!;
        out[idx] = out[idx]! + re[j]! * w;
        weightSum[idx] = weightSum[idx]! + w * w;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    const ws = weightSum[i]!;
    if (ws > 1e-6) {
      const val = out[i]! / ws;
      // 先頭半窓区間（i < half）で入力が実質無音（localInMax < 1e-4）なのに
      // 遅延着弾トランジェントの逆方向 STFT プリリンギングが漏出する現象を抑止する（Wave 22）
      if (mode !== "delta" && i < half) {
        let localInMax = 0;
        const lo = Math.max(0, i - 16);
        const hi = Math.min(total - 1, i + 16);
        for (let j = lo; j <= hi; j++) {
          const a = Math.abs(input[j]!);
          if (a > localInMax) localInMax = a;
        }
        if (localInMax < 1e-4 && Math.abs(val) > localInMax * 2.5 + 1e-6) {
          out[i] = input[i]!;
          continue;
        }
      }
      out[i] = val;
    }
  }
  return out;
}

export default defineNode({
  type: "spectral.soothe",
  summary: "耳に刺さる狭帯域共鳴ピーク・金属的な電子音リング・箱鳴りを STFT 局所基準で自動検出し滑らかに抑圧する動的共鳴サプレッサー（Soothe 系・loop: true 対応）",
  inputs: {
    in: { doc: "共鳴ピークを滑らかに抑える入力音声" },
  },
  params: {
    depth: p.number({
      default: 6.5,
      min: 0,
      max: 18,
      hardMin: 0,
      hardMax: 24,
      unit: "dB",
      doc: "突出した狭帯域共鳴に対する最大自動抑圧量",
    }),
    sharpness: p.number({
      default: 3.6,
      min: 1,
      max: 8,
      hardMin: 0.5,
      hardMax: 12,
      animatable: false,
      doc: "共鳴検出の鋭さ（高いほど針のように狭い電子音・耳障りピークだけを精密カットし、太い胴鳴りは残す）",
    }),
    focusLow: p.number({
      default: 750,
      min: 120,
      max: 8000,
      hardMin: 60,
      hardMax: 14000,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "動的共鳴監視帯域の下限周波数",
    }),
    focusHigh: p.number({
      default: 7800,
      min: 600,
      max: 18000,
      hardMin: 300,
      hardMax: 21000,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "動的共鳴監視帯域の上限周波数",
    }),
    smooth: p.number({
      default: 0.45,
      min: 0,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.98,
      animatable: false,
      doc: "時間方向の抑圧追従の滑らかさ（大きいほど自然で揺れにくい）",
    }),
    mode: p.enum({
      values: ["soft", "hard", "delta"],
      default: "soft",
      doc: "抑圧モード（soft=自然な生々しさ維持, hard=強い金属リング・電子音徹底除去, delta=除去された共鳴成分のみ試聴出力）",
    }),
    fftSize: p.enum({
      values: ["512", "1024", "2048"],
      default: "1024",
      doc: "分析 FFT サイズ（1024 が時間と周波数の最良バランス、2048 でより狭いリングを精密狙撃）",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ドライ／ウェット混合比",
    }),
  },
  example: {
    depth: 7.5,
    sharpness: 4.0,
    focusLow: 650,
    focusHigh: 7200,
    smooth: 0.48,
    mode: "soft",
    fftSize: "1024",
    mix: 1.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const depthStream = ctx.number("depth");
    const sharpness = clamp(ctx.number("sharpness").first(), 0.5, 12);
    const loRaw = ctx.number("focusLow").first();
    const hiRaw = ctx.number("focusHigh").first();
    const focusLow = Math.min(loRaw, hiRaw - 100);
    const focusHigh = Math.max(hiRaw, focusLow + 100);
    const smooth = clamp(ctx.number("smooth").first(), 0, 0.98);
    const mode = ctx.enum("mode");
    const fftSize = Number(ctx.enum("fftSize")) || 1024;
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const win = hannWindow(fftSize);
    const depthAt = (idx: number) => depthStream.at(idx);

    const loopCycle = ctx.loop && total >= ctx.numSamples * 3 ? ctx.numSamples : 0;
    const wetL = processSootheChannel(src.left, sr, fftSize, win, mode, depthAt, sharpness, focusLow, focusHigh, smooth, loopCycle);
    const wetR = processSootheChannel(src.right, sr, fftSize, win, mode, depthAt, sharpness, focusLow, focusHigh, smooth, loopCycle);

    const out = createStereoBuffer(total);
    for (let i = 0; i < total; i++) {
      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - m) + wetL[i]! * m;
      out.right[i] = src.right[i]! * (1 - m) + wetR[i]! * m;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.11), Math.floor(nCycle * 0.25));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      const cycleStart = total - nCycle;
      if (xfade > 8 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = k / (xfade - 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
        const bridge = 12;
        const targetL = out.left[cycleStart]!;
        const targetR = out.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          out.left[di] = out.left[di]! * (1 - u) + targetL * u;
          out.right[di] = out.right[di]! * (1 - u) + targetR * u;
        }
      }
    }

    return out;
  },
});
