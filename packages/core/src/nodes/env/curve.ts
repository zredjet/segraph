// env.curve — Serum 流自由ブレイクポイント曲線（MSEG）＆ワンショット／ループ LFO 整形ノード（入力省略時は独立 CV 源）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export const ENV_CURVE_PRESETS = [
  "free",
  "heartbeat",
  "double_hit",
  "swell_drop",
  "stutter",
  "tremolo_gate",
  "ramp_down",
  "ramp_up",
  "plucked",
  "wobble",
  "bounce",
  "glitch_step",
  "chaos_burst",
] as const;

export type EnvCurvePreset = (typeof ENV_CURVE_PRESETS)[number];

const GLITCH_PATTERN = [1.0, 0.15, 0.85, 0.95, 0.1, 0.65, 0.25, 1.0, 0.45, 0.9, 0.05, 0.78, 0.3, 0.92, 0.18, 0.6];

function evalNormalizedShape(preset: string, uRaw: number, duty: number): number {
  const u = clamp(uRaw, 0, 1);
  switch (preset) {
    case "heartbeat": {
      const p1 = Math.exp(-Math.pow((u - 0.1) / 0.065, 2));
      const p2 = 0.72 * Math.exp(-Math.pow((u - 0.34) / 0.075, 2));
      return clamp(p1 + p2, 0, 1);
    }
    case "double_hit": {
      const hit1 = u < 0.28 ? Math.exp(-u / 0.07) : 0;
      const hit2 = u >= 0.24 ? Math.exp(-(u - 0.24) / 0.18) : 0;
      return clamp(Math.max(hit1, hit2), 0, 1);
    }
    case "swell_drop": {
      if (u < 0.62) return Math.pow(u / 0.62, 2.2);
      if (u < 0.67) return 1 - (u - 0.62) / 0.05;
      return 0.85 * Math.exp(-(u - 0.67) / 0.14);
    }
    case "ramp_down":
      return Math.pow(1 - u, 2.2);
    case "ramp_up":
      return Math.pow(u, 2.2);
    case "plucked":
      return u < 0.015 ? u / 0.015 : Math.pow(1 - (u - 0.015) / 0.985, 3.5);
    case "wobble":
      return 0.5 - 0.5 * Math.cos(Math.PI * 2 * u);
    case "bounce": {
      const b = Math.abs(Math.sin(Math.PI * Math.pow(u, 0.58) * 4));
      return clamp(b * (1 - 0.62 * u), 0, 1);
    }
    case "glitch_step": {
      const idx = Math.min(15, Math.floor(u * 16));
      const frac = u * 16 - idx;
      return frac < duty ? GLITCH_PATTERN[idx]! : 0.08;
    }
    case "chaos_burst": {
      const env = Math.sin(Math.PI * u);
      const jitter = 0.5 + 0.35 * Math.sin(u * 41.3) + 0.15 * Math.cos(u * 97.1);
      return clamp(env * jitter, 0, 1);
    }
    default:
      return 1;
  }
}

function evalPreset(preset: string, s: number, dur: number, rate: number, duty: number): number {
  if (preset === "stutter") {
    const step = Math.floor(s * rate) & 7;
    const phase = s * rate - Math.floor(s * rate);
    const pattern = [1, 0.2, 1, 1, 0.15, 1, 0.35, 1];
    const stepAmp = pattern[step]!;
    return phase < duty ? stepAmp : 0;
  }
  if (preset === "tremolo_gate") {
    const phase = s * rate - Math.floor(s * rate);
    return phase < duty ? 1 : 0;
  }
  const u = dur > 0 ? clamp(s / dur, 0, 1) : 0;
  return evalNormalizedShape(preset, u, duty);
}

export default defineNode({
  type: "env.curve",
  summary:
    "自由な keys / tween 曲線（Serum 流 MSEG）やワンショット／加速 LFO プリセットで音量整形＆独立 CV 生成を行うノード",
  inputs: {
    in: { optional: true, doc: "整形する入力音声（省略時は独立した MSEG / LFO 制御信号 CV を出力）" },
  },
  params: {
    level: p.number({
      default: 1,
      min: -1,
      max: 2,
      hardMin: -2,
      hardMax: 4,
      curve: "linear",
      doc: "時刻ごとの振幅／制御カーブ（keys や時間式で自由な多段 MSEG カーブを描く）",
    }),
    mode: p.enum({
      values: ["env", "loop", "trigger"],
      default: "env",
      doc: "動作モード（env=全体尺に追従, loop=rate Hz で反復する Serum LFO, trigger=rate Hz で 1 周期ワンショット）",
    }),
    preset: p.enum({
      values: ENV_CURVE_PRESETS,
      default: "free",
      doc: "内蔵リズム／Serum LFO 形状プリセット（free=level のみ、他は level に乗算適用）",
    }),
    rate: p.number({
      default: 8,
      min: 0.25,
      max: 40,
      hardMin: 0.1,
      hardMax: 120,
      unit: "Hz",
      curve: "exp",
      doc: "LFO / stutter / tremolo_gate の速度（アニメーションで加速ライザーも可能・loop 時は定数で自動同期）",
    }),
    duty: p.number({
      default: 0.55,
      min: 0.05,
      max: 0.95,
      hardMin: 0.02,
      hardMax: 0.98,
      doc: "ゲート開放比率（stutter / tremolo_gate / glitch_step 用）",
    }),
    power: p.number({
      default: 1,
      min: 0.25,
      max: 4,
      hardMin: 0.1,
      hardMax: 8,
      animatable: false,
      doc: "カーブの湾曲度（>1 で鋭く締まり、<1 で膨らむ）",
    }),
    floor: p.number({
      default: 0,
      min: 0,
      max: 0.9,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "最小フロア値（ゲート閉じ時の残存音量／CV 下限）",
    }),
    smooth: p.number({
      default: 0.003,
      min: 0,
      max: 0.1,
      hardMin: 0,
      hardMax: 0.5,
      unit: "s",
      animatable: false,
      doc: "急峻なゲート変化のクリックを防ぐスムージング時定数",
    }),
    invert: p.bool({
      default: false,
      doc: "カーブを 1 - v へ上下反転する（ダッキングや逆変調向け）",
    }),
  },
  example: {
    level: { keys: [[0, 1, "outQuad"], [0.12, 0.2, "inQuad"], [0.22, 0.95, "outExpo"], [0.5, 0]] },
    mode: "env",
    preset: "free",
    smooth: 0.004,
  },
  process(ctx) {
    const src = ctx.inputs.in;
    const levelStream = ctx.number("level");
    const mode = ctx.enum("mode");
    const preset = ctx.enum("preset");
    const rateStream = ctx.number("rate");
    const dutyStream = ctx.number("duty");
    const power = clamp(ctx.number("power").first(), 0.1, 8);
    const floor = clamp(ctx.number("floor").first(), 0, 1);
    const smoothSec = Math.max(0, ctx.number("smooth").first());
    const invert = ctx.bool("invert");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const nCycle = ctx.numSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);

    const smoothCoeff = smoothSec > 1e-6 ? 1 - Math.exp(-1 / (smoothSec * sr)) : 1;

    // 既定 mode === "env" は既存テスト・回帰ハッシュと完全ビット一致
    if (mode === "env") {
      const snapLoopRate = ctx.loop && rateStream.isConstant && (preset === "tremolo_gate" || preset === "stutter");
      const snappedRate = snapLoopRate
        ? Math.max(1, Math.round(rateStream.first() * dur)) / Math.max(1e-6, dur)
        : rateStream.first();

      const computeRaw = (i: number): number => {
        const s = ctx.loop ? (i % nCycle) / sr : i / sr;
        const base = levelStream.at(i);
        const r = snapLoopRate ? snappedRate : rateStream.at(i);
        const d = clamp(dutyStream.at(i), 0.02, 0.98);
        const mult = preset === "free" ? 1 : evalPreset(preset, s, dur, r, d);
        let v = base * mult;
        if (power !== 1) {
          v = Math.sign(v) * Math.pow(Math.abs(v), power);
        }
        if (invert) {
          v = 1 - v;
        }
        return floor + (1 - floor) * v;
      };

      let smoothed = computeRaw(0);
      for (let i = 0; i < total; i++) {
        const target = computeRaw(i);
        smoothed += (target - smoothed) * smoothCoeff;
        if (src) {
          out.left[i] = src.left[i]! * smoothed;
          out.right[i] = src.right[i]! * smoothed;
        } else {
          out.left[i] = smoothed;
          out.right[i] = smoothed;
        }
      }
      return out;
    }

    // Serum LFO モード（loop = 連続反復／rate 加速対応, trigger = 1 周期ワンショット）
    const snapLfo = ctx.loop && mode === "loop" && rateStream.isConstant;
    const snappedRate = snapLfo ? Math.max(1, Math.round(rateStream.first() * dur)) / Math.max(1e-6, dur) : rateStream.first();
    const shapeName = preset === "free" ? "wobble" : preset;

    const evalLfoAt = (phase01: number, i: number): number => {
      const base = levelStream.at(i);
      const d = clamp(dutyStream.at(i), 0.02, 0.98);
      let mult = 1;
      if (shapeName === "tremolo_gate") {
        mult = phase01 < d ? 1 : 0;
      } else if (shapeName === "stutter") {
        const idx = Math.min(7, Math.floor(phase01 * 8));
        const sub = phase01 * 8 - idx;
        const pat = [1, 0.2, 1, 1, 0.15, 1, 0.35, 1];
        mult = sub < d ? pat[idx]! : 0;
      } else {
        mult = evalNormalizedShape(shapeName, phase01, d);
      }
      let v = base * mult;
      if (power !== 1) v = Math.sign(v) * Math.pow(Math.abs(v), power);
      if (invert) v = 1 - v;
      return floor + (1 - floor) * v;
    };

    let phase = 0;
    let smoothed = evalLfoAt(0, 0);

    for (let i = 0; i < total; i++) {
      const p01 = mode === "loop" ? phase - Math.floor(phase) : clamp(phase, 0, 1);
      const target = evalLfoAt(p01, i);
      smoothed += (target - smoothed) * smoothCoeff;
      if (src) {
        out.left[i] = src.left[i]! * smoothed;
        out.right[i] = src.right[i]! * smoothed;
      } else {
        out.left[i] = smoothed;
        out.right[i] = smoothed;
      }
      const r = snapLfo ? snappedRate : Math.max(0.05, rateStream.at(i));
      phase += r / sr;
      if (mode === "loop" && phase >= 1) phase -= Math.floor(phase);
    }

    return out;
  },
});
