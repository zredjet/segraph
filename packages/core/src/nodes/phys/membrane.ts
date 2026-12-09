// phys.membrane: 円形膜・太鼓・爆発衝撃胴鳴り・重打撃の物理共振モデル

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { defineNode, p } from "../define";

// 円形膜のベッセル関数ゼロ点比（J_m(k_mn * r) = 0）
const MEMBRANE_RATIOS = [
  1.0, 1.593, 2.136, 2.296, 2.653, 2.917, 3.156, 3.501,
  3.600, 3.898, 4.154, 4.460, 4.601, 4.903, 5.131, 5.420,
];

export default defineNode({
  type: "phys.membrane",
  summary: "円形膜の物理共振モデル（衝撃ピッチドロップ付き）。太鼓・爆発の腹打ち胴鳴り・重打撃・盾受け用",
  inputs: {
    in: { doc: "外部励振信号（未接続時は内部ビーター打撃パルスで発音）", optional: true },
  },
  params: {
    freq: p.number({ default: 75, min: 30, max: 600, hardMin: 20, hardMax: 2000, unit: "Hz", curve: "exp", animatable: false, doc: "定常基本共振周波数" }),
    pitchDrop: p.number({ default: 14, min: 0, max: 30, hardMin: 0, hardMax: 48, unit: "st", animatable: false, doc: "打撃瞬間のピッチ上昇幅（半音、衝撃の押し出し感）" }),
    dropTime: p.number({ default: 0.045, min: 0.005, max: 0.3, hardMin: 0.002, hardMax: 2.0, unit: "s", animatable: false, doc: "ピッチが定常へ落ちる時間" }),
    modes: p.int({ default: 8, min: 1, max: 12, hardMin: 1, hardMax: 16, doc: "重ねる膜共振モード数" }),
    decay: p.number({ default: 0.38, min: 0.03, max: 3.0, hardMin: 0.005, hardMax: 10, unit: "s", animatable: false, doc: "基本減衰時間" }),
    brightness: p.number({ default: 0.45, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "高次膜モードの明るさ・打面のアタック感" }),
    strike: p.number({ default: 0.0025, min: 0.0004, max: 0.015, hardMin: 0.0002, hardMax: 0.08, unit: "s", animatable: false, doc: "打撃インパルスの硬さ（短いほど硬いパンチ）" }),
    spread: p.number({ default: 0.15, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "高次モードのステレオ広がり（基音は中央固定）" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "微小デチューンの種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    freq: 52,
    pitchDrop: 20,
    dropTime: 0.055,
    modes: 8,
    decay: 0.48,
    brightness: 0.55,
    strike: 0.0012,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const baseFreq = ctx.number("freq").first();
    const pitchDropSt = ctx.number("pitchDrop").first();
    const dropTime = ctx.number("dropTime").first();
    const modeCount = ctx.int("modes");
    const baseDecay = ctx.number("decay").first();
    const brightness = ctx.number("brightness").first();
    const strikeSec = ctx.number("strike").first();
    const spread = ctx.number("spread").first();
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const ext = ctx.inputs.in ?? null;

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const rng = new Prng(seed, 409);

    const excL = new Float64Array(ctx.totalSamples);
    const excR = new Float64Array(ctx.totalSamples);
    if (ext !== null) {
      excL.set(ext.left);
      excR.set(ext.right);
    } else {
      const strikeSamples = Math.max(2, Math.round(strikeSec * sr));
      const cycles = ctx.loop ? 3 : 1;
      for (let c = 0; c < cycles; c++) {
        const baseIdx = c * ctx.numSamples;
        const srng = new Prng(seed, 71);
        for (let k = 0; k < strikeSamples && baseIdx + k < ctx.totalSamples; k++) {
          const u = k / (strikeSamples - 1);
          const env = Math.sin(Math.PI * u) * Math.sin(Math.PI * u);
          const v = env * (0.85 + 0.15 * srng.nextBipolar());
          excL[baseIdx + k] = v;
          excR[baseIdx + k] = v;
        }
      }
    }

    interface MemMode {
      ratio: number;
      r: number;
      ampL: number;
      ampR: number;
      reL: number;
      imL: number;
      reR: number;
      imR: number;
    }

    const modes: MemMode[] = [];
    let weightSq = 0;
    for (let m = 0; m < modeCount; m++) {
      const ratio = (MEMBRANE_RATIOS[m] ?? (5.42 + (m - 15) * 0.35)) * (1 + rng.nextBipolar() * 0.01);
      if (baseFreq * ratio >= nyquist) continue;
      // 高次モードは膜の内部摩擦で基音より速く減衰
      const decayMult = 1 + (ratio - 1) * (2.6 - brightness * 1.9);
      const modeDecay = Math.max(0.008, baseDecay / decayMult);
      const r = Math.exp(-6.907755278982137 / (modeDecay * sr));
      const rawAmp = m === 0 ? 1.0 : Math.pow(1 / ratio, 1.8 - brightness * 1.25) * (0.7 + 0.3 * rng.nextFloat());
      weightSq += rawAmp * rawAmp;

      // 基音は必ずモノラル中央（パン 0）にして低域の位相打ち消しを防ぐ
      const pan = m === 0 ? 0 : ((m % 2 === 0 ? 1 : -1) * (m / Math.max(1, modeCount))) * spread;
      const [pL, pR] = panGains(pan);

      modes.push({
        ratio,
        r,
        ampL: rawAmp * pL,
        ampR: rawAmp * pR,
        reL: 0,
        imL: 0,
        reR: 0,
        imR: 0,
      });
    }
    if (modes.length === 0) return out;

    const norm = ext !== null
      ? 0.12 / Math.sqrt(Math.max(1e-6, weightSq))
      : 0.72 / Math.sqrt(Math.max(1e-6, weightSq)) / Math.max(1, Math.sqrt(strikeSec * sr * 0.25));
    const twoPiOverSr = (2 * Math.PI) / sr;
    const invDropTime = 1 / Math.max(0.002, dropTime);

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inCycle = ctx.loop ? i % ctx.numSamples : i;
      const localS = inCycle / sr;
      // 衝撃時の非線形張力による指数ピッチドロップ
      const dropRatio = pitchDropSt > 0 ? Math.pow(2, (pitchDropSt / 12) * Math.exp(-localS * invDropTime)) : 1;
      const curBaseFreq = baseFreq * dropRatio;
      const inL = excL[i]!;
      const inR = excR[i]!;
      let sumL = 0;
      let sumR = 0;

      for (let m = 0; m < modes.length; m++) {
        const md = modes[m]!;
        const w = clamp(curBaseFreq * md.ratio, 20, nyquist) * twoPiOverSr;
        const c = Math.cos(w);
        const s = Math.sin(w);
        const r = md.r;

        const nextReL = r * (md.reL * c - md.imL * s) + inL;
        const nextImL = r * (md.reL * s + md.imL * c);
        md.reL = nextReL;
        md.imL = nextImL;
        sumL += nextImL * md.ampL;

        if (ext !== null) {
          const nextReR = r * (md.reR * c - md.imR * s) + inR;
          const nextImR = r * (md.reR * s + md.imR * c);
          md.reR = nextReR;
          md.imR = nextImR;
          sumR += nextImR * md.ampR;
        } else {
          sumR += nextImL * md.ampR;
        }
      }

      const g = norm * dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh(sumL * g * 1.1) / 1.1;
      out.right[i] = Math.tanh(sumR * g * 1.1) / 1.1;
    }

    return out;
  },
});
