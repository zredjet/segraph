// mod.remap — Serum / Phase Plant 流 CV 演算・ステップ量子化・サンプル＆ホールド・スルー整形ノード。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export const MOD_REMAP_OPS = [
  "passthrough",
  "add",
  "multiply",
  "min",
  "max",
  "diff",
  "quantize",
  "slew",
  "rectify",
  "fold",
  "sample_hold",
] as const;

export type ModRemapOp = (typeof MOD_REMAP_OPS)[number];

export default defineNode({
  type: "mod.remap",
  summary:
    "Serum / Phase Plant 流の変調 CV 加工ノード。2 信号の加算・乗算・ステップ量子化（quantize：SF テレメトリ音程化）・サンプル＆ホールド・スルー整形を行う",
  inputs: {
    in1: { doc: "主となる変調 CV 入力（mod.cv / env.curve / mod.analyze 等）" },
    in2: { optional: true, doc: "合成用の第 2 変調 CV 入力（add / multiply / min / max / diff 用）" },
  },
  params: {
    op: p.enum({
      values: MOD_REMAP_OPS,
      default: "quantize",
      doc: "CV 演算方式（passthrough/add/multiply/min/max/diff/quantize=階段化/slew=滑らか化/rectify=絶対値/fold=折り返し/sample_hold=周期ホールド）",
    }),
    steps: p.int({
      default: 6,
      min: 2,
      max: 32,
      hardMin: 2,
      hardMax: 64,
      doc: "quantize 時のステップ分割数（音程アルペジオ・SF テレメトリ段階化用）",
    }),
    rate: p.number({
      default: 12,
      min: 0.5,
      max: 60,
      hardMin: 0.1,
      hardMax: 240,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "sample_hold のサンプリング周波数（loop=true 時は自動整数周期同期）",
    }),
    slew: p.number({
      default: 0.004,
      min: 0,
      max: 0.5,
      hardMin: 0,
      hardMax: 2,
      unit: "s",
      animatable: false,
      doc: "段差を丸めるスムージング／スルー時定数",
    }),
    scale: p.number({
      default: 1,
      min: -4,
      max: 4,
      hardMin: -10,
      hardMax: 10,
      doc: "出力スケール倍率",
    }),
    offset: p.number({
      default: 0,
      min: -2,
      max: 2,
      hardMin: -4,
      hardMax: 4,
      doc: "出力オフセット加算",
    }),
    curve: p.number({
      default: 1,
      min: 0.25,
      max: 4,
      hardMin: 0.1,
      hardMax: 8,
      animatable: false,
      doc: "出力カーブ曲率（>1 で鋭く、<1 で丸く）",
    }),
    bipolar: p.bool({
      default: true,
      doc: "false のとき出力を 0..1 へクランプ正規化",
    }),
  },
  example: {
    op: "quantize",
    steps: 6,
    slew: 0.004,
    scale: 1,
    offset: 0,
  },
  process(ctx) {
    const src1 = ctx.inputs.in1!;
    const src2 = ctx.inputs.in2;
    const op = ctx.enum("op") as ModRemapOp;
    const steps = ctx.int("steps");
    const rawRate = clamp(ctx.number("rate").first(), 0.1, 240);
    const slewSec = Math.max(0, ctx.number("slew").first());
    const scaleStream = ctx.number("scale");
    const offsetStream = ctx.number("offset");
    const curve = clamp(ctx.number("curve").first(), 0.1, 8);
    const bipolar = ctx.bool("bipolar");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);

    const effSlew = op === "slew" ? Math.max(0.008, slewSec) : slewSec;
    const smoothCoeff = effSlew > 1e-6 ? 1 - Math.exp(-1 / (effSlew * sr)) : 1;
    const rate = ctx.loop ? Math.max(1, Math.round(rawRate * dur)) / Math.max(1e-6, dur) : rawRate;
    const holdPeriod = Math.max(1, Math.round(sr / rate));

    let held = 0.5 * (src1.left[0]! + src1.right[0]!);
    let smoothed = held;

    for (let i = 0; i < total; i++) {
      const a = 0.5 * (src1.left[i]! + src1.right[i]!);
      const b = src2 ? 0.5 * (src2.left[i]! + src2.right[i]!) : 0;

      let v = a;
      switch (op) {
        case "passthrough":
        case "slew":
          v = a;
          break;
        case "add":
          v = a + b;
          break;
        case "multiply":
          v = a * (src2 ? b : a);
          break;
        case "min":
          v = src2 ? Math.min(a, b) : a;
          break;
        case "max":
          v = src2 ? Math.max(a, b) : a;
          break;
        case "diff":
          v = a - b;
          break;
        case "quantize":
          v = Math.round(a * steps) / steps;
          break;
        case "rectify":
          v = Math.abs(a);
          break;
        case "fold": {
          const x = a * 2;
          const m = ((x + 1) % 4 + 4) % 4;
          v = m < 2 ? m - 1 : 3 - m;
          break;
        }
        case "sample_hold": {
          if (i % holdPeriod === 0) held = a;
          v = held;
          break;
        }
      }

      if (curve !== 1) {
        v = Math.sign(v) * Math.pow(Math.abs(v), curve);
      }
      v = v * scaleStream.at(i) + offsetStream.at(i);
      v = bipolar ? clamp(v, -2, 2) : clamp(v, 0, 1);

      if (i === 0) smoothed = v;
      else smoothed += (v - smoothed) * smoothCoeff;

      out.left[i] = smoothed;
      out.right[i] = smoothed;
    }

    return out;
  },
});
