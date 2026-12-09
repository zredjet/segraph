// osc.granular — Serum 2 Granular Oscillator 流・ピッチ追従シンセ・グラニュラー発振器（内蔵 6 テクスチャ＋任意入力のリアルタイムクラウド化）。

import { clamp, createStereoBuffer, dbToGain, panGains, type StereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const GRANULAR_SOURCES = [
  "crystal_ice",
  "plasma_arc",
  "metal_shimmer",
  "vocal_choir",
  "bio_swarm",
  "sub_cloud",
] as const;

export type GranularSource = (typeof GRANULAR_SOURCES)[number];

export const GRANULAR_CHORDS = ["unison", "octave", "fifth", "shimmer", "minor", "alien"] as const;
export type GranularChord = (typeof GRANULAR_CHORDS)[number];

export const GRANULAR_ENVELOPES = ["hann", "tukey", "pluck", "reverse"] as const;
export type GranularEnvelope = (typeof GRANULAR_ENVELOPES)[number];

const CHORD_SEMITONES: Readonly<Record<GranularChord, readonly number[]>> = {
  unison: [0],
  octave: [0, 12, -12],
  fifth: [0, 7, 12],
  shimmer: [0, 7, 12, 19, 24],
  minor: [0, 3, 7, 12],
  alien: [0, 6, 11, 17, 23],
};

function evalGrainEnv(shape: GranularEnvelope, u: number): number {
  const x = clamp(u, 0, 1);
  switch (shape) {
    case "hann":
      return 0.5 - 0.5 * Math.cos(Math.PI * 2 * x);
    case "tukey":
      if (x < 0.2) return 0.5 - 0.5 * Math.cos((Math.PI * x) / 0.2);
      if (x > 0.8) return 0.5 - 0.5 * Math.cos((Math.PI * (1 - x)) / 0.2);
      return 1;
    case "pluck":
      return x < 0.08 ? x / 0.08 : Math.pow(1 - (x - 0.08) / 0.92, 2.2);
    case "reverse":
      return x > 0.92 ? (1 - x) / 0.08 : Math.pow(x / 0.92, 2.2);
  }
}

/** 内蔵グラニュラーテクスチャ（約 0.65 秒 @ sr、220 Hz 基準）を決定的に生成する。 */
function synthBuiltinGrainSource(source: GranularSource, sr: number, seed: number): StereoBuffer {
  const len = Math.max(4096, Math.round(sr * 0.65));
  const buf = createStereoBuffer(len);
  const prng = new Prng(seedMix(seed, 0x6772616e));
  const tau = Math.PI * 2;
  const f0 = 220;

  const svfL = new ZdfSvf();
  const svfR = new ZdfSvf();
  let ph1 = 0;
  let ph2 = 0.7;
  let ph3 = 1.9;

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const u = i / len;
    let l = 0;
    let r = 0;

    switch (source) {
      case "crystal_ice": {
        const partials = [1, 2, 2.756, 4.07, 5.404, 7.12, 9.65];
        for (let k = 0; k < partials.length; k++) {
          const ratio = partials[k]!;
          const amp = (0.45 / Math.pow(k + 1, 0.72)) * (0.65 + 0.35 * Math.sin(tau * (1.5 + k * 0.7) * t + k));
          l += Math.sin(tau * f0 * ratio * t + k * 0.9) * amp;
          r += Math.sin(tau * f0 * ratio * 1.003 * t + k * 1.5) * amp;
        }
        const spark = prng.nextBipolar() * 0.08;
        svfL.setParams("bandpass", 3600 + u * 2400, 4.5, 0, sr);
        svfR.setParams("bandpass", 3900 + u * 2200, 4.5, 0, sr);
        l += svfL.processSample(spark);
        r += svfR.processSample(spark);
        break;
      }
      case "plasma_arc": {
        const modIdx = 1.4 + 2.4 * (0.5 + 0.5 * Math.sin(tau * 3.1 * t));
        const mod = Math.sin(tau * f0 * 3.01 * t + u * 4.0) * modIdx;
        const buzz = Math.tanh((Math.sin(tau * f0 * t + mod) + 0.45 * Math.sin(tau * f0 * 2 * t - mod * 0.7)) * 1.6);
        const buzzR = Math.tanh((Math.sin(tau * f0 * 1.004 * t + mod * 1.05) + 0.45 * Math.sin(tau * f0 * 2.003 * t)) * 1.6);
        const crk = Math.abs(prng.nextBipolar()) > 0.96 ? prng.nextBipolar() * 0.7 : 0;
        l = buzz * 0.72 + crk * 0.28;
        r = buzzR * 0.72 - crk * 0.22;
        break;
      }
      case "metal_shimmer": {
        const ratios = [1, 1.414, 2.0, 2.91, 3.82, 5.14, 6.73, 8.21];
        for (let k = 0; k < ratios.length; k++) {
          const w = (0.42 / Math.pow(k + 1, 0.58)) * (0.55 + 0.45 * Math.cos(tau * (0.9 + k * 0.5) * t));
          l += Math.sin(tau * f0 * ratios[k]! * t + k * 1.2) * w;
          r += Math.sin(tau * f0 * ratios[k]! * 1.005 * t + k * 2.1) * w;
        }
        break;
      }
      case "vocal_choir": {
        ph1 += (tau * f0) / sr;
        ph2 += (tau * f0 * 1.004) / sr;
        const sawL = ((ph1 / tau) % 1) * 2 - 1;
        const sawR = ((ph2 / tau) % 1) * 2 - 1;
        const formF1 = 420 + 260 * Math.sin(tau * 1.2 * t);
        const formF2 = 1200 + 850 * (0.5 + 0.5 * Math.sin(tau * 0.8 * t + 1.1));
        svfL.setParams("bandpass", formF1, 3.2, 0, sr);
        svfR.setParams("bandpass", formF2, 4.2, 0, sr);
        const f1L = svfL.processSample(sawL);
        const f2R = svfR.processSample(sawR);
        l = Math.tanh((f1L * 1.5 + f2R * 0.85 + Math.sin(ph1) * 0.45) * 0.9);
        r = Math.tanh((f1L * 0.95 + f2R * 1.35 + Math.sin(ph2) * 0.45) * 0.9);
        break;
      }
      case "bio_swarm": {
        const chirpF = f0 * (0.85 + 0.55 * Math.sin(tau * 6.5 * t) + 0.2 * Math.sin(tau * 17.3 * t));
        ph1 += (tau * chirpF) / sr;
        ph2 += (tau * chirpF * 1.503) / sr;
        ph3 += (tau * chirpF * 2.31) / sr;
        const pulse = 0.55 + 0.45 * Math.sin(tau * 11 * t);
        const n = prng.nextBipolar() * 0.14;
        l = Math.tanh((Math.sin(ph1) * 0.6 + Math.sin(ph2) * 0.45 + Math.sin(ph3) * 0.3) * pulse + n);
        r = Math.tanh((Math.sin(ph1 + 0.7) * 0.6 + Math.sin(ph2 + 1.1) * 0.45 + Math.sin(ph3 + 1.8) * 0.3) * pulse - n * 0.8);
        break;
      }
      case "sub_cloud": {
        const w1 = Math.sin(tau * f0 * 0.5 * t);
        const w2 = Math.sin(tau * f0 * t + 0.4 * Math.sin(tau * 1.8 * t)) * 0.62;
        const w3 = Math.sin(tau * f0 * 1.5 * t + 0.6) * 0.34;
        const w4 = Math.sin(tau * f0 * 2.0 * t + 1.2) * 0.2;
        l = (w1 + w2 + w3 + w4) * 0.55;
        r = (w1 + Math.sin(tau * f0 * 1.003 * t + 0.9) * 0.62 + Math.sin(tau * f0 * 1.498 * t) * 0.34 + w4) * 0.55;
        break;
      }
    }

    // 端のクリックを防ぐフェードイン/アウト（読出領域全体が滑らか）
    const edge = Math.min(1, i / 128, (len - 1 - i) / 128);
    buf.left[i] = clamp(l * edge, -1.5, 1.5);
    buf.right[i] = clamp(r * edge, -1.5, 1.5);
  }
  return buf;
}

function readLin(arr: Float64Array, pos: number): number {
  const len = arr.length;
  const wrapped = ((pos % len) + len) % len;
  const i0 = Math.floor(wrapped);
  const i1 = (i0 + 1) % len;
  const f = wrapped - i0;
  return arr[i0]! + (arr[i1]! - arr[i0]!) * f;
}

export default defineNode({
  type: "osc.granular",
  summary:
    "Serum 2 Granular Oscillator 流のピッチ追従シンセ・グラニュラー発振器。内蔵 6 テクスチャまたは任意の入力音声を微細グレインへ分解・和音拡散し、結晶霧・魔法オーラ・ワープ雲を 1 ノードで生成する",
  inputs: {
    in: { optional: true, doc: "グラニュラー化する外部入力音声（省略時は内蔵シンセテクスチャ source を使用）" },
  },
  params: {
    source: p.enum({
      values: GRANULAR_SOURCES,
      default: "crystal_ice",
      doc: "内蔵グレイン音源（in 未接続時に使用：crystal_ice/plasma_arc/metal_shimmer/vocal_choir/bio_swarm/sub_cloud）",
    }),
    freq: p.number({
      default: 220,
      min: 30,
      max: 4000,
      hardMin: 16,
      hardMax: 8000,
      unit: "Hz",
      curve: "exp",
      doc: "グレイン再生ピッチ（220Hz が原速 1.0x 基準。変調でリアルタイム音程制御）",
    }),
    pos: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ソース波形内のグレイン読出スキャン位置（0〜1）",
    }),
    grainSize: p.number({
      default: 0.065,
      min: 0.008,
      max: 0.4,
      hardMin: 0.004,
      hardMax: 1.0,
      unit: "s",
      curve: "exp",
      animatable: false,
      doc: "1 グレインの持続長（短いほど粒子感・長いほど滑らかなパッド）",
    }),
    density: p.number({
      default: 24,
      min: 2,
      max: 90,
      hardMin: 1,
      hardMax: 180,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "毎秒のグレイン発射密度（loop=true 時は整数個へ自動周期同期）",
    }),
    spray: p.number({
      default: 0.22,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "読出位置のランダム拡散幅",
    }),
    pitchSpread: p.number({
      default: 0.14,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "各グレインの微細ピッチ揺らぎ幅（0=正確、1=±50cent 拡散）",
    }),
    chord: p.enum({
      values: GRANULAR_CHORDS,
      default: "shimmer",
      doc: "グレインごとの和音ピッチ拡散（unison/octave/fifth/shimmer/minor/alien）",
    }),
    envShape: p.enum({
      values: GRANULAR_ENVELOPES,
      default: "hann",
      doc: "グレイン窓形状（hann=滑らか, tukey=厚め, pluck=鋭い粒, reverse=逆再生吸い込み）",
    }),
    reverseProb: p.number({
      default: 0.15,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "各グレインが逆方向再生される確率（幻想・魔法テクスチャ向け）",
    }),
    stereo: p.number({
      default: 0.68,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "グレインのステレオ定位広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数種",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "出力ゲイン",
    }),
  },
  example: {
    source: "crystal_ice",
    freq: 330,
    pos: { from: 0.1, to: 0.85, start: 0, end: 0.8, ease: "inOutQuad" },
    grainSize: 0.075,
    density: 28,
    chord: "shimmer",
    reverseProb: 0.25,
    stereo: 0.65,
  },
  process(ctx) {
    const source = ctx.enum("source") as GranularSource;
    const freqStream = ctx.number("freq");
    const posStream = ctx.number("pos");
    const grainSizeSec = clamp(ctx.number("grainSize").first(), 0.004, 1.0);
    const density = clamp(ctx.number("density").first(), 1, 180);
    const spray = clamp(ctx.number("spray").first(), 0, 1);
    const pitchSpread = clamp(ctx.number("pitchSpread").first(), 0, 1);
    const chord = ctx.enum("chord") as GranularChord;
    const envShape = ctx.enum("envShape") as GranularEnvelope;
    const reverseProb = clamp(ctx.number("reverseProb").first(), 0, 1);
    const stereo = clamp(ctx.number("stereo").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const nCycle = ctx.numSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x4752414e));
    const intervals = CHORD_SEMITONES[chord];

    const srcBuf = ctx.inputs.in ?? synthBuiltinGrainSource(source, sr, seed);
    const srcLen = Math.max(64, srcBuf.length);
    const grainLen = Math.max(32, Math.round(grainSizeSec * sr));

    // 平均重なり数でゲインを正規化（密度を上げてもクリップしない）
    const overlap = Math.max(1, density * grainSizeSec);
    const normGain = 0.72 / Math.sqrt(overlap);

    if (ctx.loop) {
      // シームレスループ：1 サイクル分の周期バッファへ wrap 加算してから totalSamples へ複製
      const cycleL = new Float64Array(nCycle);
      const cycleR = new Float64Array(nCycle);
      const grainCount = Math.max(4, Math.round(density * dur));
      const stride = nCycle / grainCount;

      for (let g = 0; g < grainCount; g++) {
        const jitter = (prng.nextFloat() - 0.5) * stride * 0.75;
        const startInCycle = Math.floor(((g * stride + jitter) % nCycle + nCycle) % nCycle);
        // 制御ストリームは周期内位置でサンプル
        const sampleIdx = Math.min(total - 1, startInCycle);
        const pitchRatio = clamp(freqStream.at(sampleIdx), 16, 8000) / 220;
        const chordSt = intervals[g % intervals.length]!;
        const detSt = (prng.nextFloat() * 2 - 1) * pitchSpread * 0.55;
        const rate = clamp(pitchRatio * Math.pow(2, (chordSt + detSt) / 12), 0.12, 8.0);

        const basePos = clamp(posStream.at(sampleIdx), 0, 1);
        const startSrcPos = clamp(basePos + (prng.nextFloat() - 0.5) * spray * 0.7, 0.02, 0.96) * srcLen;
        const isRev = prng.nextFloat() < reverseProb;
        const pan = (prng.nextFloat() * 2 - 1) * stereo;
        const [pL, pR] = panGains(pan);

        for (let k = 0; k < grainLen; k++) {
          const u = k / (grainLen - 1);
          const win = evalGrainEnv(envShape, u);
          const readPos = isRev ? startSrcPos - k * rate : startSrcPos + k * rate;
          const sL = readLin(srcBuf.left, readPos);
          const sR = readLin(srcBuf.right, readPos);
          const dest = (startInCycle + k) % nCycle;
          cycleL[dest] = cycleL[dest]! + sL * win * pL * normGain;
          cycleR[dest] = cycleR[dest]! + sR * win * pR * normGain;
        }
      }

      for (let i = 0; i < total; i++) {
        const ci = i % nCycle;
        const gVal = dbToGain(gainStream.at(i));
        out.left[i] = clamp(cycleL[ci]! * gVal, -2, 2);
        out.right[i] = clamp(cycleR[ci]! * gVal, -2, 2);
      }
      return out;
    }

    // 非ループ：先頭から即座に発音（g=0 はサンプル 0 開始で W_LEADING_SILENCE 防止）
    const grainCount = Math.max(2, Math.ceil(density * (total / sr)) + 2);
    const stride = sr / density;

    for (let g = 0; g < grainCount; g++) {
      const startSample =
        g === 0
          ? 0
          : Math.max(0, Math.round(g * stride + (prng.nextFloat() - 0.5) * stride * 0.65));
      if (startSample >= total) break;

      const pitchRatio = clamp(freqStream.at(startSample), 16, 8000) / 220;
      const chordSt = intervals[g % intervals.length]!;
      const detSt = (prng.nextFloat() * 2 - 1) * pitchSpread * 0.55;
      const rate = clamp(pitchRatio * Math.pow(2, (chordSt + detSt) / 12), 0.12, 8.0);

      const basePos = clamp(posStream.at(startSample), 0, 1);
      const startSrcPos = clamp(basePos + (prng.nextFloat() - 0.5) * spray * 0.7, 0.02, 0.96) * srcLen;
      const isRev = g > 0 && prng.nextFloat() < reverseProb;
      const pan = g === 0 ? 0 : (prng.nextFloat() * 2 - 1) * stereo;
      const [pL, pR] = panGains(pan);

      const endK = Math.min(grainLen, total - startSample);
      for (let k = 0; k < endK; k++) {
        const u = k / Math.max(1, grainLen - 1);
        const win = evalGrainEnv(envShape, u);
        const readPos = isRev ? startSrcPos - k * rate : startSrcPos + k * rate;
        const sL = readLin(srcBuf.left, readPos);
        const sR = readLin(srcBuf.right, readPos);
        const dst = startSample + k;
        out.left[dst] = out.left[dst]! + sL * win * pL * normGain;
        out.right[dst] = out.right[dst]! + sR * win * pR * normGain;
      }
    }

    for (let i = 0; i < total; i++) {
      const gVal = dbToGain(gainStream.at(i));
      out.left[i] = clamp(out.left[i]! * gVal, -2, 2);
      out.right[i] = clamp(out.right[i]! * gVal, -2, 2);
    }

    return out;
  },
});
