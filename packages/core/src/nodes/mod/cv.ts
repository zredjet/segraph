// mod.cv — 汎用コントロール信号ジェネレータ（任意ノードのパラメータを { "mod": "<id>", ... } で揺らす専用 LFO／有機ウォンド／カオス源）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export default defineNode({
  type: "mod.cv",
  summary: "任意ノードの動的パラメータを { \"mod\": \"<id>\", \"base\": ..., \"amount\": ... } で変調するための専用 LFO／有機ゆらぎ／カオス信号源",
  inputs: {},
  params: {
    wave: p.enum({
      values: ["sine", "triangle", "saw", "square", "sh", "wander", "chaos"],
      default: "sine",
      doc: "制御波形（sh=段階ランダム, wander=滑らかな有機ゆらぎ, chaos=決定的カオス軌道）",
    }),
    rate: p.number({
      default: 2.5,
      min: 0.05,
      max: 60,
      hardMin: 0.01,
      hardMax: 240,
      unit: "Hz",
      curve: "exp",
      doc: "変調速度（loop=true かつ定数 rate のときは自動で整数周期に同期）",
    }),
    phase: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "初期位相オフセット（0〜1）",
    }),
    polarity: p.enum({
      values: ["bipolar", "unipolar"],
      default: "bipolar",
      doc: "出力極性（bipolar=-1〜+1, unipolar=0〜+1）",
    }),
    smooth: p.number({
      default: 0.004,
      min: 0,
      max: 0.5,
      hardMin: 0,
      hardMax: 2,
      unit: "s",
      animatable: false,
      doc: "急峻な変化（square / sh 等）を丸めるスムージング時定数",
    }),
    depth: p.number({
      default: 1,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 4,
      doc: "出力振幅スケール（アニメーションで揺らぎを徐々に強めたり弱めたりできる）",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "sh / wander / chaos の乱数種",
    }),
  },
  example: {
    wave: "wander",
    rate: 3.5,
    polarity: "bipolar",
    smooth: 0.01,
    depth: 1,
    seed: 12,
  },
  process(ctx) {
    const wave = ctx.enum("wave");
    const rateStream = ctx.number("rate");
    const initPhase = ctx.number("phase").first();
    const unipolar = ctx.enum("polarity") === "unipolar";
    const smoothSec = ctx.number("smooth").first();
    const depthStream = ctx.number("depth");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0xc7000001));

    const snappedLoopRate =
      ctx.loop && rateStream.isConstant
        ? Math.max(1, Math.round(rateStream.first() * ctx.duration)) / ctx.duration
        : null;

    // wander / sh の周期テーブル（loop 時も継ぎ目なく巡回）
    const stepsPerCycle = Math.max(4, Math.round((snappedLoopRate ?? Math.max(0.25, rateStream.first())) * ctx.duration));
    const tableLen = ctx.loop ? stepsPerCycle : Math.max(64, Math.ceil(ctx.duration * 250) + 16);
    const randTable = new Float64Array(tableLen);
    for (let k = 0; k < tableLen; k++) {
      randTable[k] = prng.nextBipolar();
    }

    // Lorenz 離散カオス状態（決定的かつ有界）
    let lx = 0.1 + prng.nextFloat() * 0.5;
    let ly = 0.2 + prng.nextFloat() * 0.4;
    let lz = 18.0 + prng.nextFloat() * 4.0;

    const smoothCoeff = smoothSec > 0.0001 ? 1 - Math.exp(-1 / (smoothSec * sr)) : 1;
    let smoothed = 0;
    let phase = initPhase;
    let stepIndex = 0;
    const tau = Math.PI * 2;

    const cubicCatmull = (y0: number, y1: number, y2: number, y3: number, u: number): number => {
      const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
      const a1 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
      const a2 = -0.5 * y0 + 0.5 * y2;
      const a3 = y1;
      return clamp(((a0 * u + a1) * u + a2) * u + a3, -1, 1);
    };

    for (let i = 0; i < total; i++) {
      const rate = snappedLoopRate ?? clamp(rateStream.at(i), 0.01, 240);
      const depth = clamp(depthStream.at(i), 0, 4);

      const ph = phase - Math.floor(phase);
      let raw = 0;
      switch (wave) {
        case "sine":
          raw = Math.sin(ph * tau);
          break;
        case "triangle":
          raw = ph < 0.25 ? ph * 4 : ph < 0.75 ? 2 - ph * 4 : ph * 4 - 4;
          break;
        case "saw":
          raw = ph * 2 - 1;
          break;
        case "square":
          raw = ph < 0.5 ? 1 : -1;
          break;
        case "sh": {
          const idx = ((stepIndex % tableLen) + tableLen) % tableLen;
          raw = randTable[idx]!;
          break;
        }
        case "wander": {
          const i1 = ((stepIndex % tableLen) + tableLen) % tableLen;
          const i0 = (i1 - 1 + tableLen) % tableLen;
          const i2 = (i1 + 1) % tableLen;
          const i3 = (i1 + 2) % tableLen;
          raw = cubicCatmull(randTable[i0]!, randTable[i1]!, randTable[i2]!, randTable[i3]!, ph);
          break;
        }
        case "chaos": {
          // Lorenz 方程式を rate に比例した時間刻みで安全に積分
          const dt = clamp((rate * 0.14) / sr, 1e-6, 0.008);
          const dx = 10 * (ly - lx);
          const dy = lx * (28 - lz) - ly;
          const dz = lx * ly - (8 / 3) * lz;
          lx = clamp(lx + dx * dt, -40, 40);
          ly = clamp(ly + dy * dt, -40, 40);
          lz = clamp(lz + dz * dt, 0, 60);
          raw = clamp(lx / 18, -1, 1);
          break;
        }
      }

      if (unipolar) raw = 0.5 + 0.5 * raw;
      smoothed = i === 0 ? raw : smoothed + (raw - smoothed) * smoothCoeff;
      const v = smoothed * depth;

      out.left[i] = v;
      out.right[i] = v;

      const prevFloor = Math.floor(phase);
      phase += rate / sr;
      const nextFloor = Math.floor(phase);
      if (nextFloor > prevFloor) {
        stepIndex += nextFloor - prevFloor;
      }
    }

    return out;
  },
});
