// mod.step — Serum / Pigments 流ステップシーケンサー＆アルペジエータ CV ジェネレータ（半音音程モード＆正規化ゲートモード両対応）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export const STEP_PRESETS = [
  "custom",
  "arp_up",
  "arp_down",
  "lock_on",
  "power_up",
  "alarm_2tone",
  "trance_gate",
  "glitch_code",
] as const;

export type StepPreset = (typeof STEP_PRESETS)[number];

export const STEP_MODES = ["semitone", "normalized"] as const;
export type StepMode = (typeof STEP_MODES)[number];

export const STEP_PRESET_VALUES: Readonly<Record<StepPreset, readonly number[]>> = {
  custom: [0, 4, 7, 12],
  arp_up: [0, 4, 7, 12, 16, 12, 7, 4],
  arp_down: [12, 7, 4, 0, -5, 0, 4, 7],
  lock_on: [0, 7, 12, 12],
  power_up: [0, 2, 4, 7, 9, 12, 16, 19],
  alarm_2tone: [0, 6, 0, 6, 0, 6, 12, 6],
  trance_gate: [1, 0.25, 0.85, 0.95, 0.15, 0.8, 0.35, 1],
  glitch_code: [0, 12, 3, 15, -5, 10, 7, 19],
};

/** ステップパターン文字列を検証（空文字はプリセット使用のため OK）。 */
export function validateStepPattern(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parts = trimmed.split(/[\s,]+/).filter((s) => s.length > 0);
  if (parts.length === 0) return "1 つ以上の数値をカンマ区切りで指定してください。";
  if (parts.length > 64) return "ステップ数は最大 64 までです。";
  for (const token of parts) {
    const n = Number(token);
    if (!Number.isFinite(n)) {
      return `数値として解釈できないステップ "${token}" が含まれています（例: "0, 4, 7, 12"）。`;
    }
    if (n < -48 || n > 48) {
      return `ステップ値 ${n} が範囲外です（-48〜+48）。`;
    }
  }
  return null;
}

/** ステップ文字列またはプリセットから有効な数値配列を返す（GUI エディタ共用）。 */
export function parseStepPattern(raw: string | undefined, preset: string | undefined): number[] {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length > 0 && validateStepPattern(trimmed) === null) {
    return trimmed
      .split(/[\s,]+/)
      .filter((s) => s.length > 0)
      .map((s) => Number(s));
  }
  const key = (preset && preset in STEP_PRESET_VALUES ? preset : "arp_up") as StepPreset;
  return [...STEP_PRESET_VALUES[key]];
}

export default defineNode({
  type: "mod.step",
  summary:
    "Serum / Pigments 流ステップシーケンサー＆アルペジエータ CV。半音音階パターン（freq の exp 変調に直結）やリズムゲートパターンでレベルアップ・ロックオン・SF 通信音・リズム変調を 1 ノード生成する",
  inputs: {},
  params: {
    preset: p.enum({
      values: STEP_PRESETS,
      default: "arp_up",
      doc: "内蔵ステップパターン（steps が空のとき使用：arp_up/arp_down/lock_on/power_up/alarm_2tone/trance_gate/glitch_code/custom）",
    }),
    steps: p.string({
      default: "",
      placeholder: "0, 4, 7, 12, 7, 4",
      validate: validateStepPattern,
      doc: "カスタムステップ配列（カンマ/空白区切りの数値。semitone=半音値, normalized=0..1。空なら preset を使用）",
    }),
    mode: p.enum({
      values: STEP_MODES,
      default: "semitone",
      doc: "出力単位（semitone=半音値を 値/12 オクターブ CV 出力, normalized=0..1 ゲート／フィルタ開閉 CV）",
    }),
    rate: p.number({
      default: 10,
      min: 0.5,
      max: 60,
      hardMin: 0.1,
      hardMax: 240,
      unit: "Hz",
      curve: "exp",
      doc: "ステップ進行速度（1 秒あたりのステップ数。loop=true かつ定数時はパターン全体で自動整数同期）",
    }),
    gate: p.number({
      default: 0.9,
      min: 0.05,
      max: 1,
      hardMin: 0.02,
      hardMax: 1,
      doc: "1 ステップ内の発音ゲート長比率（normalized モードでオフ区間を 0 に落とす）",
    }),
    glide: p.number({
      default: 0.004,
      min: 0,
      max: 0.25,
      hardMin: 0,
      hardMax: 1.0,
      unit: "s",
      animatable: false,
      doc: "ステップ切り替え時のポルタメント／スムージング時定数",
    }),
    swing: p.number({
      default: 0,
      min: 0,
      max: 0.45,
      hardMin: 0,
      hardMax: 0.48,
      animatable: false,
      doc: "偶数ステップを後ろへずらすスウィング量",
    }),
    bipolar: p.bool({
      default: false,
      doc: "normalized モード時に 0..1 を -1..+1 へ変換して出力（semitone モードは常に符号付きオクターブ出力）",
    }),
  },
  example: {
    preset: "power_up",
    mode: "semitone",
    rate: 12,
    glide: 0.004,
  },
  process(ctx) {
    const preset = ctx.enum("preset") as StepPreset;
    const stepsStr = ctx.string("steps");
    const mode = ctx.enum("mode") as StepMode;
    const rateStream = ctx.number("rate");
    const gateStream = ctx.number("gate");
    const glideSec = Math.max(0, ctx.number("glide").first());
    const swing = clamp(ctx.number("swing").first(), 0, 0.48);
    const bipolar = ctx.bool("bipolar");

    const pattern = parseStepPattern(stepsStr, preset);
    const patLen = Math.max(1, pattern.length);

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);

    // loop=true かつ rate 定数時は、パターン長単位でちょうど整数周回するよう速度をスナップ
    const snappedRate =
      ctx.loop && rateStream.isConstant
        ? (Math.max(1, Math.round((rateStream.first() * dur) / patLen)) * patLen) / Math.max(1e-6, dur)
        : null;

    const glideCoeff = glideSec > 1e-6 ? 1 - Math.exp(-1 / (glideSec * sr)) : 1;

    const evalStepTarget = (stepPos: number, gate: number): number => {
      // 2 ステップ単位で swing 適用
      const pairIdx = Math.floor(stepPos / 2);
      const inPair = stepPos - pairIdx * 2; // 0..2
      const split = 1 + swing;
      let idxInPair: number;
      let localPhase: number;
      if (inPair < split) {
        idxInPair = 0;
        localPhase = inPair / split;
      } else {
        idxInPair = 1;
        localPhase = (inPair - split) / Math.max(1e-6, 2 - split);
      }
      const stepIdx = ((pairIdx * 2 + idxInPair) % patLen + patLen) % patLen;
      const rawVal = pattern[stepIdx]!;

      if (mode === "semitone") {
        // 半音値 → オクターブ CV（+12 = +1.0, +7 = +0.5833...）
        return clamp(rawVal / 12, -4, 4);
      }
      // normalized モード（0..1、値が 1 を超える場合は 0..1 へ自動正規化）
      let maxAbs = 1;
      for (const v of pattern) maxAbs = Math.max(maxAbs, Math.abs(v));
      const norm = clamp(maxAbs > 1.001 ? (rawVal + maxAbs) / (2 * maxAbs) : rawVal, 0, 1);
      const gated = localPhase <= gate ? norm : 0;
      return bipolar ? gated * 2 - 1 : gated;
    };

    let stepPhase = 0;
    let smoothed = evalStepTarget(0, clamp(gateStream.at(0), 0.02, 1));

    for (let i = 0; i < total; i++) {
      const rate = snappedRate ?? clamp(rateStream.at(i), 0.1, 240);
      const gate = clamp(gateStream.at(i), 0.02, 1);
      const target = evalStepTarget(stepPhase, gate);
      smoothed += (target - smoothed) * glideCoeff;
      out.left[i] = smoothed;
      out.right[i] = smoothed;
      stepPhase += rate / sr;
    }

    return out;
  },
});
