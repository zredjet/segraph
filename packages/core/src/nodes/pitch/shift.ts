// pitch.shift: 尺を変えずに音程を変える決定的 2 窓 Hann OLA ピッチシフター（モンスター声・フォーリー加工用）

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "pitch.shift",
  summary: "再生時間を変えずに音程をシフトする（±24 半音、アニメーション可）。モンスター声・フォーリーピッチ加工用",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    semitones: p.number({ default: 0, min: -18, max: 18, hardMin: -24, hardMax: 24, unit: "st", doc: "音程シフト量（半音、負で低く重厚に）" }),
    grainMs: p.number({ default: 36, min: 12, max: 90, hardMin: 6, hardMax: 160, unit: "ms", animatable: false, doc: "グレイン窓長（声は 30〜50ms、打撃は 15〜25ms）" }),
    mix: p.number({ default: 1.0, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "原音との混合比" }),
  },
  example: {
    semitones: -7,
    grainMs: 40,
    mix: 1.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const semiStream = ctx.number("semitones");
    const grainMs = ctx.number("grainMs").first();
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const winLen = Math.max(64, Math.round((grainMs / 1000) * sr));
    const halfWin = Math.round(winLen * 0.5);
    const n = ctx.totalSamples;

    // 2 つの 180 度位相差の遅延ポインタを先読み中央揃え（ゼロ遅延補償）で読み出す
    let phasor = 0;

    const readSrc = (buf: Float64Array, pos: number): number => {
      if (pos < 0 || pos >= n - 1) {
        if (ctx.loop) {
          const wrapped = ((pos % n) + n) % n;
          const b0 = Math.floor(wrapped);
          const f = wrapped - b0;
          return buf[b0]! * (1 - f) + buf[(b0 + 1) % n]! * f;
        }
        return 0;
      }
      const b0 = Math.floor(pos);
      const f = pos - b0;
      return buf[b0]! * (1 - f) + buf[b0 + 1]! * f;
    };

    for (let i = 0; i < n; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;

      const semi = clamp(semiStream.at(i), -24, 24);
      const ratio = Math.pow(2, semi / 12);
      const deltaPhasor = (1 - ratio) / winLen;
      phasor += deltaPhasor;
      phasor -= Math.floor(phasor);

      const p1 = phasor;
      const p2 = (phasor + 0.5) % 1;
      // 平均遅延 halfWin を先読み相殺し、先頭無音（W_LEADING_SILENCE）を生まない
      const pos1 = i + halfWin - p1 * winLen;
      const pos2 = i + halfWin - p2 * winLen;

      // Hann 窓（w1 + w2 = 1）
      const w1 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p1);
      const w2 = 1 - w1;

      const wetL = readSrc(src.left, pos1) * w1 + readSrc(src.left, pos2) * w2;
      const wetR = readSrc(src.right, pos1) * w1 + readSrc(src.right, pos2) * w2;

      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;
    }

    return out;
  },
});
