// space.reverb: 決定的 8ch Hadamard FDN ステレオリバーブ

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { defineNode, p } from "../define";

// 互いに素に近い基本遅延長（ms、size=1.0 基準）
const BASE_DELAY_MS = [13.1, 17.3, 22.7, 29.3, 35.9, 43.1, 52.3, 61.9] as const;
const HADAMARD_SCALE = 1 / Math.sqrt(8);

class AllpassDiffuser {
  private readonly buf: Float64Array;
  private idx = 0;

  constructor(
    samples: number,
    private readonly g: number,
  ) {
    this.buf = new Float64Array(Math.max(1, samples));
  }

  process(x: number): number {
    const delayed = this.buf[this.idx]!;
    const v = x + delayed * this.g;
    this.buf[this.idx] = v;
    this.idx = (this.idx + 1) % this.buf.length;
    return delayed - v * this.g;
  }
}

export default defineNode({
  type: "space.reverb",
  summary: "決定的ステレオ FDN リバーブ。短い部屋の馴染みから洞窟の残響まで空間の広がりを加える",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    decay: p.number({ default: 0.6, min: 0.05, max: 6.0, hardMin: 0.02, hardMax: 15.0, unit: "s", animatable: false, doc: "残響時間（RT60 相当）" }),
    size: p.number({ default: 0.4, min: 0.1, max: 1.0, hardMin: 0.05, hardMax: 1.0, animatable: false, doc: "空間の大きさ" }),
    damp: p.number({ default: 0.5, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "高域の吸収率（大きいほど暗い）" }),
    preDelay: p.number({ default: 0.005, min: 0, max: 0.08, hardMin: 0, hardMax: 0.25, unit: "s", animatable: false, doc: "残響開始までの遅延" }),
    mix: p.number({ default: 0.25, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "残響の混合比" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "遅延長の微小ばらつき" }),
  },
  example: {
    decay: 0.35,
    size: 0.3,
    damp: 0.45,
    mix: 0.18,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const decay = ctx.number("decay").first();
    const size = ctx.number("size").first();
    const damp = ctx.number("damp").first();
    const preDelaySec = ctx.number("preDelay").first();
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");
    const sr = ctx.sampleRate;

    const rng = new Prng(seed, 53);
    const preDelaySamples = Math.max(0, Math.round(preDelaySec * sr));
    const preL = new Float64Array(Math.max(1, preDelaySamples + 1));
    const preR = new Float64Array(Math.max(1, preDelaySamples + 1));
    let preIdx = 0;

    // 入力ディフューザ（鋭いインパルスでも金属的なフラッターを防ぐ）
    const diffL1 = new AllpassDiffuser(Math.round(0.0021 * sr * (0.6 + 0.4 * size)), 0.55);
    const diffL2 = new AllpassDiffuser(Math.round(0.0037 * sr * (0.6 + 0.4 * size)), 0.5);
    const diffR1 = new AllpassDiffuser(Math.round(0.0024 * sr * (0.6 + 0.4 * size)), 0.55);
    const diffR2 = new AllpassDiffuser(Math.round(0.0041 * sr * (0.6 + 0.4 * size)), 0.5);

    const lines: Float64Array[] = [];
    const ptrs = new Int32Array(8);
    const gains = new Float64Array(8);
    const lpState = new Float64Array(8);

    // ダンピング用 1 次ローパス（damp=0 でほぼ素通し、damp=1 で約 1.2kHz カット）
    const dampCutoff = 1200 + Math.pow(1 - damp, 2.2) * 16800;
    const dampAlpha = damp <= 0.001 ? 1 : 1 - Math.exp((-2 * Math.PI * dampCutoff) / sr);

    for (let ch = 0; ch < 8; ch++) {
      const jitter = 1 + rng.nextBipolar() * 0.04;
      const dSec = (BASE_DELAY_MS[ch]! / 1000) * (0.2 + 0.8 * size) * jitter;
      const len = Math.max(8, Math.round(dSec * sr));
      lines.push(new Float64Array(len));
      // RT60 減衰係数（上限 0.9995 で絶対安定）
      gains[ch] = Math.min(0.9995, Math.pow(10, (-3 * (len / sr)) / decay));
    }

    const tap = new Float64Array(8);
    const mixed = new Float64Array(8);

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;

      let pInL = inL;
      let pInR = inR;
      if (preDelaySamples > 0) {
        const readIdx = (preIdx - preDelaySamples + preL.length) % preL.length;
        pInL = preL[readIdx]!;
        pInR = preR[readIdx]!;
        preL[preIdx] = inL;
        preR[preIdx] = inR;
        preIdx = (preIdx + 1) % preL.length;
      }

      const dL = diffL2.process(diffL1.process(pInL));
      const dR = diffR2.process(diffR1.process(pInR));

      // 8 本の遅延線から出力を読む
      for (let ch = 0; ch < 8; ch++) {
        const line = lines[ch]!;
        const ptr = ptrs[ch]!;
        const raw = line[ptr]!;
        lpState[ch] = lpState[ch]! + dampAlpha * (raw - lpState[ch]!);
        tap[ch] = lpState[ch]! * gains[ch]!;
      }

      // 8 点高速 Walsh-Hadamard 変換（直交エネルギー保存）
      const t0 = tap[0]! + tap[1]!;
      const t1 = tap[0]! - tap[1]!;
      const t2 = tap[2]! + tap[3]!;
      const t3 = tap[2]! - tap[3]!;
      const t4 = tap[4]! + tap[5]!;
      const t5 = tap[4]! - tap[5]!;
      const t6 = tap[6]! + tap[7]!;
      const t7 = tap[6]! - tap[7]!;

      const u0 = t0 + t2;
      const u1 = t1 + t3;
      const u2 = t0 - t2;
      const u3 = t1 - t3;
      const u4 = t4 + t6;
      const u5 = t5 + t7;
      const u6 = t4 - t6;
      const u7 = t5 - t7;

      mixed[0] = (u0 + u4) * HADAMARD_SCALE;
      mixed[1] = (u1 + u5) * HADAMARD_SCALE;
      mixed[2] = (u2 + u6) * HADAMARD_SCALE;
      mixed[3] = (u3 + u7) * HADAMARD_SCALE;
      mixed[4] = (u0 - u4) * HADAMARD_SCALE;
      mixed[5] = (u1 - u5) * HADAMARD_SCALE;
      mixed[6] = (u2 - u6) * HADAMARD_SCALE;
      mixed[7] = (u3 - u7) * HADAMARD_SCALE;

      // 入力を 8 本へ注入して書き戻す
      const inj = 0.35;
      for (let ch = 0; ch < 8; ch++) {
        const line = lines[ch]!;
        const ptr = ptrs[ch]!;
        const feed = (ch % 2 === 0 ? dL : dR) * (ch < 4 ? inj : -inj);
        line[ptr] = mixed[ch]! + feed;
        ptrs[ch] = (ptr + 1) % line.length;
      }

      // 左右非相関なステレオ取り出し
      const wetL = (tap[0]! + tap[2]! - tap[4]! + tap[6]!) * 0.45;
      const wetR = (tap[1]! - tap[3]! + tap[5]! + tap[7]!) * 0.45;
      const mix = clamp(mixStream.at(i), 0, 1);
      out.left[i] = inL * (1 - mix) + wetL * mix;
      out.right[i] = inR * (1 - mix) + wetR * mix;
    }

    return out;
  },
});
