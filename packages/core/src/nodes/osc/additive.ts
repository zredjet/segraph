// osc.additive — 倍音構造モーフィング加算シンセサイザー（魔法詠唱・クリスタル・ベル・ダーク共鳴・SF オーラ用）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

function profilePartialWeight(profile: string, k: number): number {
  switch (profile) {
    case "bell":
      // 鐘・チャイム寄りの輝かしい倍音構造
      return k === 1 ? 1 : k === 2 ? 0.65 : k === 3 ? 0.72 : Math.pow(k, -0.75);
    case "organ":
      // ドローバーオルガン的（1, 2, 3, 4, 6, 8 倍音が際立つ）
      return k === 1 || k === 2 || k === 3 || k === 4 || k === 6 || k === 8 ? 0.9 / Math.sqrt(k) : 0.18 / k;
    case "glass":
      // 澄んだ高次ガラス共鳴（中〜高倍音に透明ピーク）
      return k === 1 ? 0.85 : (0.55 + 0.45 * Math.sin(k * 1.1)) * Math.pow(k, -0.6);
    case "brass":
      // 金管・ファンファーレ的な力強い中次倍音
      return (0.4 + 0.6 * Math.exp(-Math.pow((k - 4) / 3.5, 2))) / Math.pow(k, 0.55);
    case "dark":
      // 低次強調＋不穏な奇数高次
      return k <= 3 ? 1 / k : (k % 2 === 1 ? 0.65 : 0.2) * Math.pow(k, -0.95);
    default:
      // harmonic: 滑らかな 1/k 基本倍音列
      return 1 / k;
  }
}

export default defineNode({
  type: "osc.additive",
  summary: "最大 32 本の倍音を個別に合成し、スペクトル傾き・奇偶バランス・非整数ストレッチ・シマーを時間変化させられる加算モーフィング音源",
  inputs: {},
  params: {
    profile: p.enum({
      values: ["harmonic", "bell", "organ", "glass", "brass", "dark"],
      default: "glass",
      doc: "倍音分布の基本キャラクター",
    }),
    freq: p.number({
      default: 440,
      min: 30,
      max: 4000,
      hardMin: 20,
      hardMax: 12000,
      unit: "Hz",
      curve: "exp",
      doc: "基本周波数",
    }),
    partials: p.int({
      default: 16,
      min: 2,
      max: 32,
      hardMin: 1,
      hardMax: 48,
      doc: "合成する倍音の本数",
    }),
    tilt: p.number({
      default: -0.35,
      min: -2.0,
      max: 1.0,
      hardMin: -3.0,
      hardMax: 2.0,
      doc: "スペクトル傾き（負で暗く柔らかく、正で高次倍音が鋭く輝く）",
    }),
    oddEven: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      doc: "奇偶倍音バランス（-1 で中空な奇数倍音のみ、+1 でオクターブ感のある偶数倍音強調）",
    }),
    stretch: p.number({
      default: 0.08,
      min: -0.4,
      max: 1.5,
      hardMin: -0.6,
      hardMax: 2.5,
      doc: "倍音比の非整数ストレッチ（0 で純整数倍音、正で金属・結晶的な鐘の響き）",
    }),
    shimmer: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "高次倍音の微小デチューン＆ステレオきらめき量",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "倍音位相・微小デチューンの種",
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
    profile: "glass",
    freq: 523.25,
    partials: 18,
    tilt: { from: -1.1, to: 0.35, start: 0, end: 0.55, ease: "outQuad" },
    stretch: 0.14,
    shimmer: 0.45,
    seed: 9,
  },
  process(ctx) {
    const profile = ctx.enum("profile");
    const freqStream = ctx.number("freq");
    const partials = ctx.int("partials");
    const tiltStream = ctx.number("tilt");
    const oddEvenStream = ctx.number("oddEven");
    const stretchStream = ctx.number("stretch");
    const shimmerStream = ctx.number("shimmer");
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.45;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0xadd17101));

    const baseWeights = new Float64Array(partials);
    const phases = new Float64Array(partials);
    const jitterSigns = new Float64Array(partials);
    const panL = new Float64Array(partials);
    const panR = new Float64Array(partials);

    for (let m = 0; m < partials; m++) {
      const k = m + 1;
      baseWeights[m] = profilePartialWeight(profile, k);
      phases[m] = m === 0 ? 0 : prng.nextFloat() * Math.PI * 2;
      jitterSigns[m] = prng.nextBipolar();
      // 基音は中央、高次倍音ほど左右に広がる
      const pan = m === 0 ? 0 : (m % 2 === 1 ? -1 : 1) * Math.min(0.85, (m / partials) * 0.9);
      const [gL, gR] = panGains(pan);
      panL[m] = gL;
      panR[m] = gR;
    }

    const tau = Math.PI * 2;
    const invSr = 1 / sr;
    const norm = 0.68 / Math.sqrt(Math.max(1, partials * 0.35));

    for (let i = 0; i < total; i++) {
      const baseF = clamp(freqStream.at(i), 20, nyquist);
      const tilt = clamp(tiltStream.at(i), -3, 2);
      const oddEven = clamp(oddEvenStream.at(i), -1, 1);
      const stretch = clamp(stretchStream.at(i), -0.6, 2.5);
      const shimmer = clamp(shimmerStream.at(i), 0, 1);
      const g = dbToGain(gainStream.at(i)) * norm;

      let accL = 0;
      let accR = 0;
      const stretchExp = 1 + stretch * 0.18;

      for (let m = 0; m < partials; m++) {
        const k = m + 1;
        const detuneMul = m === 0 ? 1 : 1 + jitterSigns[m]! * shimmer * 0.006 * Math.sqrt(k);
        const f = baseF * Math.pow(k, stretchExp) * detuneMul;
        if (f >= nyquist) continue;

        // ナイキスト手前で滑らかにロールオフ（エイリアシングゼロ）
        const nyqRoll = f > nyquist * 0.8 ? clamp((nyquist - f) / (nyquist * 0.2), 0, 1) : 1;
        const parityGain = k === 1 ? 1 : k % 2 === 1 ? clamp(1 - oddEven * 0.85, 0.05, 1.5) : clamp(1 + oddEven * 0.85, 0.05, 1.5);
        const tiltGain = Math.pow(k, tilt * 0.55);
        const amp = baseWeights[m]! * parityGain * tiltGain * nyqRoll;

        const ph = phases[m]!;
        const s = Math.sin(ph) * amp;
        const stereoAmt = shimmer;
        const lWeight = 1 * (1 - stereoAmt) + panL[m]! * stereoAmt;
        const rWeight = 1 * (1 - stereoAmt) + panR[m]! * stereoAmt;
        accL += s * lWeight;
        accR += s * rWeight;

        let nextPh = ph + tau * f * invSr;
        if (nextPh >= tau) nextPh -= tau * Math.floor(nextPh / tau);
        phases[m] = nextPh;
      }

      out.left[i] = accL * g;
      out.right[i] = accR * g;
    }

    return out;
  },
});
