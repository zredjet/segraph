// osc.chiptune: レトロ 8-bit / PSG 音源（NES パルス・4bit 三角・GB ウェーブ・15bit LFSR ノイズ）

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { defineNode, p } from "../define";

// NES 2A03 の 32 ステップ 4-bit 三角波テーブル（-1..+1 に正規化）
const NES_TRI_TABLE = [
  15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
].map((v) => (v / 7.5) - 1);

// GB 風 4-bit リッチ波形（硬めで抜ける 32 サンプル波形）
const GB_WAVE_TABLE = [
  15, 15, 14, 13, 12, 14, 15, 11, 9, 7, 5, 6, 8, 4, 2, 0,
  0, 1, 3, 4, 2, 1, 0, 4, 6, 8, 10, 9, 7, 11, 13, 15,
].map((v) => (v / 7.5) - 1);

export default defineNode({
  type: "osc.chiptune",
  summary: "レトロ 8-bit / PSG 音源（NES パルス 12.5/25/50%・4bit 三角波・GB 波形・15bit LFSR ノイズ）",
  inputs: {},
  params: {
    mode: p.enum({
      values: ["nes_pulse12", "nes_pulse25", "nes_pulse50", "nes_tri4bit", "gb_wave", "lfsr_noise", "lfsr_short"],
      default: "nes_pulse25",
      doc: "チップ波形モード（lfsr_short は金属的 8bit ノイズ）",
    }),
    freq: p.number({ default: 440, min: 40, max: 12000, hardMin: 10, hardMax: 24000, unit: "Hz", curve: "exp", doc: "周波数／LFSR クロックレート" }),
    seed: p.int({ default: 1, min: 0, max: 999999, doc: "LFSR 初期状態の種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    mode: "nes_pulse25",
    freq: { from: 320, to: 960, start: 0, end: 0.14, ease: "outQuad", curve: "exp" },
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const mode = ctx.enum("mode");
    const freqStream = ctx.number("freq");
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const sr = ctx.sampleRate;

    let phase = 0;
    // 15-bit LFSR（0 禁止のため下位ビットを保証）
    let lfsr = ((seed * 2654435761) & 0x7fff) || 1;
    let lfsrOut = (lfsr & 1) ? 1 : -1;
    const isShortLfsr = mode === "lfsr_short";

    for (let i = 0; i < ctx.totalSamples; i++) {
      const f = clamp(freqStream.at(i), 10, sr * 0.48);
      const dt = f / sr;
      let y = 0;

      if (mode === "lfsr_noise" || mode === "lfsr_short") {
        // クロックレートに応じて LFSR を進める
        phase += dt * 2;
        while (phase >= 1) {
          phase -= 1;
          const tap = isShortLfsr ? ((lfsr >> 6) & 1) : ((lfsr >> 1) & 1);
          const fb = (lfsr & 1) ^ tap;
          lfsr = (lfsr >> 1) | (fb << 14);
          if (lfsr === 0) lfsr = 1;
          lfsrOut = (lfsr & 1) ? 1 : -1;
        }
        y = lfsrOut * 0.7;
      } else {
        if (mode === "nes_pulse12") {
          y = (phase < 0.125 ? 1 : -1) + 0.75; // DC オフセット補正
          y *= 0.65;
        } else if (mode === "nes_pulse25") {
          y = (phase < 0.25 ? 1 : -1) + 0.5;
          y *= 0.72;
        } else if (mode === "nes_pulse50") {
          y = phase < 0.5 ? 0.85 : -0.85;
        } else if (mode === "nes_tri4bit") {
          const step = Math.floor(phase * 32) & 31;
          y = NES_TRI_TABLE[step]!;
        } else {
          const step = Math.floor(phase * 32) & 31;
          y = GB_WAVE_TABLE[step]!;
        }
        phase += dt;
        if (phase >= 1) phase -= Math.floor(phase);
      }

      const g = dbToGain(gainStream.at(i));
      const sample = y * g;
      out.left[i] = sample;
      out.right[i] = sample;
    }

    return out;
  },
});
