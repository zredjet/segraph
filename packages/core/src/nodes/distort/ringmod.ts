// distort.ringmod: リング変調（金属エッジ・ロボット／エイリアン声・SF シールド・レーザー用）

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.ringmod",
  summary: "リング変調（内蔵発振器または外部信号との乗算）。ロボット声・金属クラン・SF レーザー／バリア用",
  inputs: {
    in: { doc: "入力音声" },
    mod: { doc: "外部変調信号（未接続時は内蔵発振器を使用）", optional: true },
  },
  params: {
    freq: p.number({ default: 180, min: 20, max: 4000, hardMin: 1, hardMax: 16000, unit: "Hz", curve: "exp", doc: "内蔵キャリア周波数" }),
    wave: p.enum({ values: ["sine", "triangle", "square"], default: "sine", doc: "内蔵キャリア波形" }),
    mix: p.number({ default: 0.7, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "原音との混合比" }),
  },
  example: {
    freq: 140,
    wave: "sine",
    mix: 0.65,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mod = ctx.inputs.mod ?? null;
    const out = createStereoBuffer(ctx.totalSamples);
    const freqStream = ctx.number("freq");
    const wave = ctx.enum("wave");
    const mixStream = ctx.number("mix");
    const sr = ctx.sampleRate;
    const tau = Math.PI * 2;
    let phase = 0;

    for (let i = 0; i < ctx.totalSamples; i++) {
      let mL: number;
      let mR: number;
      if (mod !== null) {
        mL = mod.left[i]!;
        mR = mod.right[i]!;
      } else {
        const f = clamp(freqStream.at(i), 1, sr * 0.45);
        let c: number;
        if (wave === "sine") {
          c = Math.sin(phase * tau);
        } else if (wave === "triangle") {
          const p0 = (phase + 0.25) % 1;
          c = 1 - 4 * Math.abs(p0 - 0.5);
        } else {
          c = phase < 0.5 ? 1 : -1;
        }
        mL = c;
        mR = c;
        phase += f / sr;
        if (phase >= 1) phase -= Math.floor(phase);
      }

      const mix = clamp(mixStream.at(i), 0, 1);
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      out.left[i] = inL * (1 - mix) + (inL * mL) * mix;
      out.right[i] = inR * (1 - mix) + (inR * mR) * mix;
    }

    return out;
  },
});
