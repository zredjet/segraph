// noise.crackle: 疎な火花・瓦礫・焚き火・爆発クラックル／無線パチノイズ音源

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { defineNode, p } from "../define";

export default defineNode({
  type: "noise.crackle",
  summary: "疎なパチパチ・火花・瓦礫・爆発クラックル・無線ノイズ音源（低密度 2Hz から高密度まで対応）",
  inputs: {},
  params: {
    density: p.number({ default: 60, min: 2, max: 800, hardMin: 0.5, hardMax: 4000, unit: "Hz", curve: "exp", doc: "1 秒あたりのスパイク発生密度" }),
    sharpness: p.number({ default: 0.7, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "粒の硬さ（1 で鋭いパチッ、0 で粒立ったザラつき）" }),
    variation: p.number({ default: 0.65, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "粒ごとの大小ばらつき（高いほど大小差が自然）" }),
    stereo: p.bool({ default: true, doc: "各クラックルを左右へランダム配置する" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "乱数の種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    density: { from: 260, to: 18, start: 0, end: 0.9, ease: "outExpo", curve: "exp" },
    sharpness: 0.75,
    variation: 0.7,
    seed: 11,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const densityStream = ctx.number("density");
    const sharpness = ctx.number("sharpness").first();
    const variation = ctx.number("variation").first();
    const stereo = ctx.bool("stereo");
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const rng = new Prng(seed, 521);

    // 粒ごとの微小減衰係数（sharpness 1 → 約 0.25ms、0 → 約 3.5ms）
    const baseDecaySec = 0.00025 + (1 - sharpness) * (1 - sharpness) * 0.0035;
    const baseDecaySamples = Math.max(2, Math.round(baseDecaySec * sr));
    const maxBurstLen = Math.min(Math.round(0.012 * sr), baseDecaySamples * 5);

    const n = ctx.loop ? ctx.numSamples : ctx.totalSamples;
    const accL = new Float64Array(n);
    const accR = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      const rate = clamp(densityStream.at(i), 0.5, 4000);
      const prob = rate / sr;
      if (rng.nextFloat() < prob) {
        const ampRaw = Math.pow(rng.nextFloat(), 1 + variation * 2.8);
        const amp = (0.12 + 0.88 * ampRaw) * (rng.nextFloat() < 0.5 ? 1 : -1);
        const pan = stereo ? rng.nextBipolar() * 0.85 : 0;
        const [pL, pR] = panGains(pan);
        const len = Math.max(2, Math.round(maxBurstLen * (0.4 + 0.6 * rng.nextFloat())));
        const decayRate = 4.5 / len;

        // バイポーラ微短パルス＋軽微な高域リンギングでリアルなパチ／破片感を作る
        const ringFreq = 0.15 + rng.nextFloat() * 0.45;
        for (let k = 0; k < len; k++) {
          const dstIdx = ctx.loop ? (i + k) % n : i + k;
          if (dstIdx >= n) break;
          const env = Math.exp(-k * decayRate);
          const grain = k === 0 ? 1 : (0.55 * Math.cos(k * Math.PI * ringFreq) + 0.45 * rng.nextBipolar());
          const v = amp * env * grain;
          accL[dstIdx] = accL[dstIdx]! + v * pL;
          accR[dstIdx] = accR[dstIdx]! + v * pR;
        }
      }
    }

    if (ctx.loop) {
      for (let i = 0; i < n; i++) {
        const g = dbToGain(gainStream.at(i));
        const vl = Math.tanh(accL[i]! * g);
        const vr = Math.tanh(accR[i]! * g);
        out.left[i] = vl;
        out.right[i] = vr;
        out.left[i + n] = vl;
        out.right[i + n] = vr;
        out.left[i + n * 2] = vl;
        out.right[i + n * 2] = vr;
      }
    } else {
      for (let i = 0; i < n; i++) {
        const g = dbToGain(gainStream.at(i));
        out.left[i] = Math.tanh(accL[i]! * g);
        out.right[i] = Math.tanh(accR[i]! * g);
      }
    }

    return out;
  },
});
