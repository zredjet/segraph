// time.stutter — 加速マイクロスタッター＆リバース・リトリガー FX（Stutter Edit / Effectrix 流）。
// 入力音声の微小スライスを加減速カーブ・階段ピッチ上昇・逆再生・レゾナンス掃引しながら連射し、SF ハッキング・タイムストップ・ワープチャージを作る。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const STUTTER_MODES = [
  "accel",
  "decel",
  "gate_chop",
  "reverse_burst",
  "pitch_climb",
  "cyber_freeze",
] as const;

export type StutterMode = (typeof STUTTER_MODES)[number];

export interface StutterSliceEvent {
  readonly startNorm: number;
  readonly durNorm: number;
  readonly pitchSemi: number;
  readonly reversed: boolean;
  readonly amp: number;
}

/** 指定パラメータの決定的スタッター発音列（OLED ビジュアライザ＆DSP 共用）を計算する。 */
export function buildStutterSchedule(
  durationSec: number,
  mode: StutterMode,
  rateHz: number,
  accel: number,
  pitchStep: number,
  reverseProb: number,
  decay: number,
  seed: number,
): StutterSliceEvent[] {
  const dur = Math.max(0.05, durationSec);
  const baseRate = clamp(rateHz, 2, 96);
  const acc = clamp(accel, -1, 1);
  const rng = new Prng(seed, 53);
  const events: StutterSliceEvent[] = [];

  let t = 0;
  let stepIdx = 0;
  const maxEvents = 96;
  while (t < dur - 0.004 && stepIdx < maxEvents) {
    const u = clamp(t / dur, 0, 1);
    let instRate = baseRate;
    if (mode === "accel") {
      instRate = baseRate * Math.pow(2, (acc >= 0 ? 0.55 + acc * 1.45 : acc) * u * 1.6);
    } else if (mode === "decel") {
      instRate = baseRate * Math.pow(2, -(0.6 + Math.abs(acc) * 1.2) * u * 1.3);
    } else if (mode === "pitch_climb" || mode === "cyber_freeze") {
      instRate = baseRate * Math.pow(2, acc * u * 1.4);
    } else {
      instRate = baseRate * Math.pow(2, acc * u * 0.9);
    }
    instRate = clamp(instRate, 2, 110);
    const stepDur = Math.min(dur - t, 1 / instRate);
    if (stepDur < 0.005) break;

    const pitchSemi =
      mode === "pitch_climb"
        ? clamp(stepIdx * (pitchStep === 0 ? 1.5 : pitchStep), -24, 24)
        : clamp(pitchStep * u * 6, -24, 24);
    const reversed = mode === "reverse_burst" ? stepIdx % 2 === 1 || rng.nextFloat() < reverseProb : rng.nextFloat() < reverseProb;
    const amp = mode === "gate_chop" && stepIdx % 2 === 1 ? Math.max(0.15, 1 - decay * 0.85) : clamp(1 - decay * 0.55 * u, 0.2, 1);

    events.push({
      startNorm: t / dur,
      durNorm: stepDur / dur,
      pitchSemi,
      reversed,
      amp,
    });
    t += stepDur;
    stepIdx++;
  }
  return events;
}

function readSampleLinear(arr: Float64Array, pos: number): number {
  const n = arr.length;
  if (n === 0) return 0;
  const p = clamp(pos, 0, n - 1.0001);
  const i0 = Math.floor(p);
  const frac = p - i0;
  return arr[i0]! * (1 - frac) + arr[Math.min(n - 1, i0 + 1)]! * frac;
}

export default defineNode({
  type: "time.stutter",
  summary:
    "加速マイクロスタッター＆リバース・リトリガー FX（Stutter Edit / Effectrix 流）。入力スライスを加減速・階段ピッチ上昇・逆再生・フィルタ掃引しながら連射し、SF ハッキング・タイムストップ・ワープ遷移を作る",
  inputs: {
    in: { doc: "スタッター加工する入力音声" },
  },
  params: {
    mode: p.enum({
      values: STUTTER_MODES,
      default: "accel",
      doc: "動作モード（accel=加速連射, decel=減速失速, gate_chop=リズミックチョップ, reverse_burst=逆再生バースト, pitch_climb=階段ピッチ上昇, cyber_freeze=先頭フリーズ連打）",
    }),
    rate: p.number({
      default: 12,
      min: 3,
      max: 64,
      hardMin: 2,
      hardMax: 96,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "基本トリガー速度（1 秒あたりのスライス回数）",
    }),
    accel: p.number({
      default: 0.45,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      animatable: false,
      doc: "時間経過に伴う加減速カーブ（正で加速・負で減速）",
    }),
    sliceMs: p.number({
      default: 48,
      min: 8,
      max: 180,
      hardMin: 4,
      hardMax: 500,
      unit: "ms",
      animatable: false,
      doc: "切り出すソーススライスの基本長",
    }),
    pitchStep: p.number({
      default: 1.0,
      min: -12,
      max: 12,
      hardMin: -24,
      hardMax: 24,
      unit: "st",
      animatable: false,
      doc: "スライスごとのピッチシフト量（半音）",
    }),
    reverseProb: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "各スライスが逆再生になる確率",
    }),
    filterSweep: p.number({
      default: 0.35,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      animatable: false,
      doc: "連射に連動したレゾナンスフィルタ掃引（正=開く・負=閉じる・0=素通し）",
    }),
    decay: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "各スライスのゲート減衰と連射ロールオフ",
    }),
    wet: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ドライ／ウェット混合比",
    }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "逆再生・スライス選択の乱数種" }),
  },
  example: {
    in: "<入力ノード>",
    mode: "accel",
    rate: 10,
    accel: 0.6,
    sliceMs: 42,
    pitchStep: 1.5,
    reverseProb: 0.3,
    filterSweep: 0.45,
    wet: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode") as StutterMode;
    const rate = ctx.number("rate").first();
    const accel = ctx.number("accel").first();
    const sliceMs = clamp(ctx.number("sliceMs").first(), 4, 500);
    const pitchStep = ctx.number("pitchStep").first();
    const reverseProb = clamp(ctx.number("reverseProb").first(), 0, 1);
    const filterSweep = clamp(ctx.number("filterSweep").first(), -1, 1);
    const decay = clamp(ctx.number("decay").first(), 0, 1);
    const wetStream = ctx.number("wet");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const cycleSamples = ctx.numSamples;
    const out = createStereoBuffer(total);
    const wetBufL = new Float64Array(total);
    const wetBufR = new Float64Array(total);

    const schedule = buildStutterSchedule(ctx.duration, mode, rate, accel, pitchStep, reverseProb, decay, seed);
    const sliceSamples = Math.max(64, Math.round((sliceMs / 1000) * sr));
    const cycles = ctx.loop ? 3 : 1;

    for (let c = 0; c < cycles; c++) {
      const cycleOff = c * cycleSamples;
      // cyber_freeze は最初のアクティブ箇所をキャプチャして連打
      let freezeAnchor = cycleOff;
      if (mode === "cyber_freeze") {
        let bestPeak = 0;
        const scanEnd = Math.min(total - sliceSamples, cycleOff + Math.floor(cycleSamples * 0.35));
        for (let i = cycleOff; i < scanEnd; i += 32) {
          const p = Math.abs(src.left[i]!) + Math.abs(src.right[i]!);
          if (p > bestPeak) {
            bestPeak = p;
            freezeAnchor = i;
          }
        }
      }

      for (let eIdx = 0; eIdx < schedule.length; eIdx++) {
        const ev = schedule[eIdx]!;
        const dstStart = cycleOff + Math.round(ev.startNorm * cycleSamples);
        const dstLen = Math.max(16, Math.round(ev.durNorm * cycleSamples));
        const srcAnchor =
          mode === "cyber_freeze"
            ? freezeAnchor
            : mode === "accel" || mode === "pitch_climb"
              ? cycleOff + Math.round(ev.startNorm * 0.45 * cycleSamples)
              : dstStart;
        const speed = Math.pow(2, ev.pitchSemi / 12);
        const edgeSamples = Math.max(8, Math.min(Math.floor(dstLen * 0.16), Math.round(sr * 0.0035)));
        const activeSliceLen = Math.max(32, Math.min(sliceSamples, Math.max(32, total - srcAnchor - 2)));

        for (let j = 0; j < dstLen; j++) {
          const dstIdx = dstStart + j;
          if (dstIdx >= total) break;
          const u = j / dstLen;
          // クリックゼロのレイズドコサイン前後フェード＋任意スライス減衰
          let win = 1;
          if (j < edgeSamples) {
            win = 0.5 - 0.5 * Math.cos((Math.PI * j) / edgeSamples);
          } else if (j >= dstLen - edgeSamples) {
            win = 0.5 - 0.5 * Math.cos((Math.PI * (dstLen - 1 - j)) / edgeSamples);
          }
          const sliceDecay = 1 - decay * 0.45 * u;
          const relPos = (j * speed) % activeSliceLen;
          const srcPos = ev.reversed ? srcAnchor + (activeSliceLen - 1 - relPos) : srcAnchor + relPos;

          const sL = readSampleLinear(src.left, srcPos);
          const sR = readSampleLinear(src.right, srcPos);
          const env = win * sliceDecay * ev.amp;
          wetBufL[dstIdx] = wetBufL[dstIdx]! + sL * env;
          wetBufR[dstIdx] = wetBufR[dstIdx]! + sR * env;
        }
      }
    }

    // 任意のレゾナンスフィルタ掃引
    const useSweep = Math.abs(filterSweep) > 0.02;
    const fltL = new ZdfSvf();
    const fltR = new ZdfSvf();

    for (let i = 0; i < total; i++) {
      let wL = wetBufL[i]!;
      let wR = wetBufR[i]!;
      if (useSweep) {
        if ((i & 31) === 0) {
          const cycU = (i % cycleSamples) / Math.max(1, cycleSamples);
          const sweepPos = filterSweep > 0 ? cycU : 1 - cycU;
          const cutoff = 320 * Math.pow(32, sweepPos * Math.abs(filterSweep) + (1 - Math.abs(filterSweep)) * 0.7);
          const q = 0.8 + Math.abs(filterSweep) * 2.4;
          fltL.setParams("lowpass", clamp(cutoff, 140, Math.min(16000, sr * 0.44)), q, 0, sr);
          fltR.setParams("lowpass", clamp(cutoff, 140, Math.min(16000, sr * 0.44)), q, 0, sr);
        }
        wL = fltL.processSample(wL);
        wR = fltR.processSample(wR);
      }
      const w = clamp(wetStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - w) + wL * w;
      out.right[i] = src.right[i]! * (1 - w) + wR * w;
    }

    return out;
  },
});
