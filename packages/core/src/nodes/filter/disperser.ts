// filter.disperser — 最大 48 段カスケード・オールパス位相分散フィルタ（SF レーザー・超濃密打撃・アニメ斬撃の位相「ギュンッ！」効果）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.disperser",
  summary: "最大 48 段のオールパスフィルタで周波数振幅を変えずに位相遅延だけを分散させ、SF レーザーやジューシーな打撃アタックを作る",
  inputs: {
    in: { doc: "位相分散を掛ける入力音声（衝撃・クリック・ベース・レーザー等）" },
  },
  params: {
    freq: p.number({
      default: 420,
      min: 40,
      max: 8000,
      hardMin: 20,
      hardMax: 16000,
      unit: "Hz",
      curve: "exp",
      doc: "位相分散が集中する中心周波数（低域でベースパンチ、中域で SF レーザー感）",
    }),
    stages: p.int({
      default: 16,
      min: 2,
      max: 32,
      hardMin: 1,
      hardMax: 48,
      doc: "カスケードする 2 次オールパス段数（多いほど位相の『ギュンッ』感が強烈になる）",
    }),
    pinch: p.number({
      default: 0.55,
      min: 0.1,
      max: 1.0,
      hardMin: 0.05,
      hardMax: 1.0,
      doc: "分散帯域の鋭さ（高いほど中心周波数付近へ鋭く群遅延が集まる）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と位相分散出力の混合比（1.0 で純粋な位相分散、0.5 でフェイザー的干渉）",
    }),
  },
  example: {
    freq: 360,
    stages: 20,
    pinch: 0.65,
    mix: 1.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const freqStream = ctx.number("freq");
    const stages = clamp(ctx.int("stages"), 1, 48);
    const pinchStream = ctx.number("pinch");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    // Direct Form II Transposed の 2 次オールパス状態配列（段数分、ゼロアロケーション）
    const z1L = new Float64Array(stages);
    const z2L = new Float64Array(stages);
    const z1R = new Float64Array(stages);
    const z2R = new Float64Array(stages);

    let b0 = 1;
    let b1 = 0;
    let b2 = 0;
    let a1 = 0;
    let a2 = 0;

    for (let i = 0; i < total; i++) {
      if (i % 16 === 0) {
        const f = clamp(freqStream.at(i), 20, nyquist);
        const pinch = clamp(pinchStream.at(i), 0.05, 1.0);
        const q = 0.4 + pinch * 2.4;
        const w0 = (2 * Math.PI * f) / sr;
        const cosW = Math.cos(w0);
        const sinW = Math.sin(w0);
        const alpha = sinW / (2 * q);
        const invA0 = 1 / (1 + alpha);
        b0 = (1 - alpha) * invA0;
        b1 = (-2 * cosW) * invA0;
        b2 = (1 + alpha) * invA0; // = 1
        a1 = b1;
        a2 = b0;
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mix = clamp(mixStream.at(i), 0, 1);

      let yL = inL;
      let yR = inR;
      for (let s = 0; s < stages; s++) {
        const outL = b0 * yL + z1L[s]!;
        z1L[s] = b1 * yL - a1 * outL + z2L[s]!;
        z2L[s] = b2 * yL - a2 * outL;
        yL = outL;

        const outR = b0 * yR + z1R[s]!;
        z1R[s] = b1 * yR - a1 * outR + z2R[s]!;
        z2R[s] = b2 * yR - a2 * outR;
        yR = outR;
      }

      out.left[i] = inL * (1 - mix) + yL * mix;
      out.right[i] = inR * (1 - mix) + yR * mix;
    }

    return out;
  },
});
