// mod.phaser — 多段オールパスフェイザー（SF ビーム・魔法バリア・ダーク空間・金属うねり用）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "mod.phaser",
  summary: "多段オールパスフィルタによる深い位相ノッチうねり（SF レーザー・エネルギーシールド・魔法オーラ・ダーク余韻用）",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    stages: p.enum({
      values: ["2", "4", "6", "8", "12"],
      default: "6",
      doc: "オールパス段数（多いほどノッチが増えて濃密なうねりになる）",
    }),
    minFreq: p.number({
      default: 220,
      min: 60,
      max: 4000,
      hardMin: 30,
      hardMax: 12000,
      unit: "Hz",
      curve: "exp",
      doc: "ノッチ掃引の下限周波数",
    }),
    maxFreq: p.number({
      default: 3200,
      min: 200,
      max: 14000,
      hardMin: 80,
      hardMax: 18000,
      unit: "Hz",
      curve: "exp",
      doc: "ノッチ掃引の上限周波数",
    }),
    rate: p.number({
      default: 1.5,
      min: 0.1,
      max: 16,
      hardMin: 0.05,
      hardMax: 40,
      unit: "Hz",
      curve: "exp",
      doc: "掃引速度（loop 時は自動で整数周期に同期）",
    }),
    feedback: p.number({
      default: 0.55,
      min: -0.88,
      max: 0.88,
      hardMin: -0.94,
      hardMax: 0.94,
      doc: "帰還量（上げるほど鋭く宇宙的な共鳴になる）",
    }),
    stereoPhase: p.number({
      default: 0.2,
      min: 0,
      max: 0.5,
      hardMin: 0,
      hardMax: 0.5,
      animatable: false,
      doc: "左右の位相オフセット（立体的な回転感）",
    }),
    mix: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と位相シフト音の混合比（0.5〜0.7 で最も深いノッチ）",
    }),
  },
  example: {
    stages: "6",
    minFreq: 240,
    maxFreq: 3600,
    rate: 2.0,
    feedback: 0.6,
    stereoPhase: 0.2,
    mix: 0.65,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const stages = Number(ctx.enum("stages"));
    const minFreqStream = ctx.number("minFreq");
    const maxFreqStream = ctx.number("maxFreq");
    const rateStream = ctx.number("rate");
    const fbStream = ctx.number("feedback");
    const stereoPhase = ctx.number("stereoPhase").first();
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const apL_x = new Float64Array(stages);
    const apL_y = new Float64Array(stages);
    const apR_x = new Float64Array(stages);
    const apR_y = new Float64Array(stages);

    const snappedLoopRate =
      ctx.loop && rateStream.isConstant
        ? Math.max(1, Math.round(rateStream.first() * ctx.duration)) / ctx.duration
        : null;

    let phase = 0;
    let fbL = 0;
    let fbR = 0;
    const tau = Math.PI * 2;

    const allpassCoeff = (freqHz: number): number => {
      const f = clamp(freqHz, 25, sr * 0.42);
      const t = Math.tan((Math.PI * f) / sr);
      return (t - 1) / (t + 1);
    };

    for (let i = 0; i < total; i++) {
      const fLo = clamp(minFreqStream.at(i), 30, sr * 0.4);
      const fHi = Math.max(fLo * 1.05, clamp(maxFreqStream.at(i), 40, sr * 0.42));
      const fb = clamp(fbStream.at(i), -0.94, 0.94);
      const m = clamp(mixStream.at(i), 0, 1);

      const uL = 0.5 + 0.5 * Math.sin(phase * tau);
      const uR = 0.5 + 0.5 * Math.sin((phase + stereoPhase) * tau);
      const coeffL = allpassCoeff(fLo * Math.pow(fHi / fLo, uL));
      const coeffR = allpassCoeff(fLo * Math.pow(fHi / fLo, uR));

      const inL = src.left[i]!;
      const inR = src.right[i]!;
      let yL = Math.tanh(inL + fbL * fb);
      let yR = Math.tanh(inR + fbR * fb);

      for (let s = 0; s < stages; s++) {
        const nextL = coeffL * yL + apL_x[s]! - coeffL * apL_y[s]!;
        apL_x[s] = yL;
        apL_y[s] = nextL;
        yL = nextL;

        const nextR = coeffR * yR + apR_x[s]! - coeffR * apR_y[s]!;
        apR_x[s] = yR;
        apR_y[s] = nextR;
        yR = nextR;
      }

      fbL = yL;
      fbR = yR;

      out.left[i] = inL * (1 - m * 0.5) + yL * (m * 0.5);
      out.right[i] = inR * (1 - m * 0.5) + yR * (m * 0.5);

      const rate = snappedLoopRate ?? clamp(rateStream.at(i), 0.05, 40);
      phase += rate / sr;
      if (phase >= 1) phase -= Math.floor(phase);
    }

    return out;
  },
});
