// phys.pluck: Karplus-Strong 物理弦・弓・ワイヤー・弾き音モデル

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { defineNode, p } from "../define";

export default defineNode({
  type: "phys.pluck",
  summary: "Karplus-Strong 物理弦モデル。弓の弦・金属ワイヤー・弾き UI・魔法のハープ等を合成する",
  inputs: {
    in: { doc: "外部励振信号（未接続時は内部ピッキングバーストで発音）", optional: true },
  },
  params: {
    freq: p.number({ default: 330, min: 50, max: 3000, hardMin: 25, hardMax: 8000, unit: "Hz", curve: "exp", doc: "基本周波数（ピッチベンド可）" }),
    decay: p.number({ default: 0.6, min: 0.05, max: 5.0, hardMin: 0.01, hardMax: 15, unit: "s", animatable: false, doc: "減衰時間（-60dB 相当）" }),
    damping: p.number({ default: 0.35, min: 0, max: 1, hardMin: 0, hardMax: 0.99, animatable: false, doc: "高域の吸収（高いほど柔らかく木質）" }),
    pickPos: p.number({ default: 0.22, min: 0.05, max: 0.5, hardMin: 0.02, hardMax: 0.5, animatable: false, doc: "弾く位置（0.5 で温かく、小さいほど硬く金属的）" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "励振ノイズの種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    freq: "note('E4')",
    decay: 0.8,
    damping: 0.3,
    pickPos: 0.18,
    seed: 5,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const freqStream = ctx.number("freq");
    const decaySec = ctx.number("decay").first();
    const damping = ctx.number("damping").first();
    const pickPos = ctx.number("pickPos").first();
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const ext = ctx.inputs.in ?? null;

    const sr = ctx.sampleRate;
    const maxDelay = Math.ceil(sr / 20) + 8;
    const bufL = new Float64Array(maxDelay);
    const bufR = new Float64Array(maxDelay);

    // 励振信号の準備
    const excL = new Float64Array(ctx.totalSamples);
    const excR = new Float64Array(ctx.totalSamples);
    if (ext !== null) {
      excL.set(ext.left);
      excR.set(ext.right);
    } else {
      const f0 = clamp(freqStream.first(), 25, sr * 0.4);
      const burstLen = Math.max(4, Math.min(Math.round(sr / f0), Math.round(0.025 * sr)));
      const pickDelay = Math.max(1, Math.round(burstLen * pickPos));
      const cycles = ctx.loop ? 3 : 1;
      for (let c = 0; c < cycles; c++) {
        const base = c * ctx.numSamples;
        const rng = new Prng(seed, 313);
        const raw = new Float64Array(burstLen);
        let mean = 0;
        for (let k = 0; k < burstLen; k++) {
          const w = Math.sin((Math.PI * k) / Math.max(1, burstLen - 1));
          raw[k] = rng.nextBipolar() * w;
          mean += raw[k]!;
        }
        mean /= burstLen;
        for (let k = 0; k < burstLen && base + k < ctx.totalSamples; k++) {
          const cur = raw[k]! - mean;
          const comb = k >= pickDelay ? cur - raw[k - pickDelay]! + mean : cur;
          excL[base + k] = comb * 0.85;
          excR[base + k] = comb * 0.85;
        }
      }
    }

    // ダンピングローパス係数（1 極平滑化）
    const lpAlpha = clamp(1 - damping * 0.82, 0.08, 1);
    let lpL = 0;
    let lpR = 0;
    let writeIdx = 0;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const f = clamp(freqStream.at(i), 25, sr * 0.42);
      const delaySamples = clamp(sr / f - 0.5, 2, maxDelay - 3);
      const dInt = Math.floor(delaySamples);
      const dFrac = delaySamples - dInt;

      const idx0 = (writeIdx - dInt + maxDelay) % maxDelay;
      const idx1 = (idx0 - 1 + maxDelay) % maxDelay;
      const delL = bufL[idx0]! * (1 - dFrac) + bufL[idx1]! * dFrac;
      const delR = bufR[idx0]! * (1 - dFrac) + bufR[idx1]! * dFrac;

      // 周期長に応じた厳密なフィードバックゲイン（絶対発散しない上限 0.9992）
      const periodSec = delaySamples / sr;
      const fb = Math.min(0.9992, Math.pow(10, (-3 * periodSec) / Math.max(0.01, decaySec)));

      lpL += lpAlpha * (delL - lpL);
      lpR += lpAlpha * (delR - lpR);

      const yL = excL[i]! + lpL * fb;
      const yR = excR[i]! + lpR * fb;

      bufL[writeIdx] = yL;
      bufR[writeIdx] = yR;
      writeIdx++;
      if (writeIdx >= maxDelay) writeIdx = 0;

      const g = dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh(yL * g);
      out.right[i] = Math.tanh(yR * g);
    }

    return out;
  },
});
