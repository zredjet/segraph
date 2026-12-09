// distort.bitcrush: ビット深度低下＆サンプルレート間引き（レトロ 8bit・無線・グリッチ加工用）

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.bitcrush",
  summary: "ビット深度量子化とサンプルレート間引き（Lo-Fi / 8-bit レトロ化 / 無線通信 / グリッチ用）",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    bits: p.number({ default: 6, min: 2, max: 16, hardMin: 1, hardMax: 24, doc: "量子化ビット数（低いほどザラつく）" }),
    rate: p.number({ default: 12000, min: 800, max: 48000, hardMin: 200, hardMax: 96000, unit: "Hz", curve: "exp", doc: "実効サンプルレート（低いほど金属的折り返しが増える）" }),
    mix: p.number({ default: 1.0, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "原音との混合比" }),
  },
  example: {
    bits: 5,
    rate: 8000,
    mix: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const bitsStream = ctx.number("bits");
    const rateStream = ctx.number("rate");
    const mixStream = ctx.number("mix");
    const sr = ctx.sampleRate;

    let phase = 1;
    let holdL = 0;
    let holdR = 0;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const rate = clamp(rateStream.at(i), 200, sr);
      const bits = clamp(bitsStream.at(i), 1, 24);
      const step = rate / sr;
      phase += step;
      if (phase >= 1) {
        phase -= Math.floor(phase);
        const levels = Math.pow(2, bits - 1);
        holdL = Math.round(clamp(src.left[i]!, -1, 1) * levels) / levels;
        holdR = Math.round(clamp(src.right[i]!, -1, 1) * levels) / levels;
      }
      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - m) + holdL * m;
      out.right[i] = src.right[i]! * (1 - m) + holdR * m;
    }

    return out;
  },
});
