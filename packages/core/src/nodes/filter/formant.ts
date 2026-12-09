// filter.formant: 3 連並列フォルマントフィルタ（母音・モンスター・ロボット・魔法共鳴用）

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface FormantPreset {
  readonly freqs: readonly [number, number, number];
  readonly gains: readonly [number, number, number];
}

const FORMANT_PRESETS: Readonly<Record<string, FormantPreset>> = {
  a: { freqs: [730, 1090, 2440], gains: [1.0, 0.72, 0.35] },
  e: { freqs: [530, 1840, 2480], gains: [1.0, 0.78, 0.42] },
  i: { freqs: [270, 2290, 3010], gains: [1.0, 0.68, 0.38] },
  o: { freqs: [570, 840, 2410], gains: [1.0, 0.75, 0.3] },
  u: { freqs: [300, 870, 2240], gains: [1.0, 0.62, 0.25] },
  growl: { freqs: [340, 780, 1750], gains: [1.1, 0.85, 0.55] },
  robot: { freqs: [460, 1420, 2850], gains: [0.95, 0.9, 0.65] },
};

export default defineNode({
  type: "filter.formant",
  summary: "3 連並列フォルマントフィルタ（母音 a/e/i/o/u・growl・robot）。声質変換・モンスター・魔法の響き用",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    vowel: p.enum({ values: ["a", "e", "i", "o", "u", "growl", "robot"], default: "a", doc: "フォルマント型（growl はモンスター喉共鳴）" }),
    shift: p.number({ default: 0, min: -12, max: 12, hardMin: -24, hardMax: 24, unit: "st", doc: "フォルマント全体の上下シフト（半音）" }),
    resonance: p.number({ default: 6, min: 2, max: 16, hardMin: 1, hardMax: 28, doc: "フォルマントの鋭さ（Q）" }),
    mix: p.number({ default: 0.8, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "原音との混合比" }),
  },
  example: {
    vowel: "growl",
    shift: -4,
    resonance: 7,
    mix: 0.75,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const preset = FORMANT_PRESETS[ctx.enum("vowel")] ?? FORMANT_PRESETS.a!;
    const shiftStream = ctx.number("shift");
    const qStream = ctx.number("resonance");
    const mixStream = ctx.number("mix");
    const sr = ctx.sampleRate;

    const fL = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf()] as const;
    const fR = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf()] as const;
    const allConst = shiftStream.isConstant && qStream.isConstant;

    if (allConst) {
      const mult = Math.pow(2, shiftStream.first() / 12);
      const q = qStream.first();
      for (let k = 0; k < 3; k++) {
        const freq = clamp(preset.freqs[k]! * mult, 60, sr * 0.44);
        fL[k]!.setParams("bandpass", freq, q, 0, sr);
        fR[k]!.setParams("bandpass", freq, q, 0, sr);
      }
    }

    for (let i = 0; i < ctx.totalSamples; i++) {
      if (!allConst) {
        const mult = Math.pow(2, shiftStream.at(i) / 12);
        const q = qStream.at(i);
        for (let k = 0; k < 3; k++) {
          const freq = clamp(preset.freqs[k]! * mult, 60, sr * 0.44);
          fL[k]!.setParams("bandpass", freq, q, 0, sr);
          fR[k]!.setParams("bandpass", freq, q, 0, sr);
        }
      }
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const wetL = (
        fL[0].processSample(inL) * preset.gains[0] +
        fL[1].processSample(inL) * preset.gains[1] +
        fL[2].processSample(inL) * preset.gains[2]
      ) * 1.35;
      const wetR = (
        fR[0].processSample(inR) * preset.gains[0] +
        fR[1].processSample(inR) * preset.gains[1] +
        fR[2].processSample(inR) * preset.gains[2]
      ) * 1.35;
      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;
    }

    return out;
  },
});
