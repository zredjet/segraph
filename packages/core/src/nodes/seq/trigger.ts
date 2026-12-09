// seq.trigger — 任意の上流ノード（最大 4 音源）を時刻・音程・音量・パン・逆再生付きでポリフォニック演奏する汎用イベントサンプラー。

import { clamp, createStereoBuffer, dbToGain, panGains, type StereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

function sampleHermite(buf: Float64Array, pos: number, len: number): number {
  if (pos < 0 || pos >= len - 1) return 0;
  const i1 = Math.floor(pos);
  const f = pos - i1;
  const y0 = buf[i1 > 0 ? i1 - 1 : 0]!;
  const y1 = buf[i1]!;
  const y2 = buf[i1 + 1 < len ? i1 + 1 : len - 1]!;
  const y3 = buf[i1 + 2 < len ? i1 + 2 : len - 1]!;
  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + c0;
}

function findActiveEnd(buf: StereoBuffer, maxLen: number): number {
  let peak = 0;
  for (let i = 0; i < maxLen; i++) {
    const a = Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!));
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return maxLen;
  const thresh = peak * 0.0025;
  for (let i = maxLen - 1; i >= 1; i--) {
    if (Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!)) >= thresh) {
      return Math.min(maxLen, i + 1);
    }
  }
  return maxLen;
}

export default defineNode({
  type: "seq.trigger",
  summary: "任意の上流ノード（物理モデル・シンセ・WAV、最大 4 音源）を時刻・音程・パン・逆再生付きでポリフォニック演奏／連射展開する",
  inputs: {
    in: { doc: "主トリガー音源（スロット 1）" },
    in2: { optional: true, doc: "任意トリガー音源 2（スロット 2）" },
    in3: { optional: true, doc: "任意トリガー音源 3（スロット 3）" },
    in4: { optional: true, doc: "任意トリガー音源 4（スロット 4）" },
  },
  params: {
    notes: p.notes({
      minCount: 1,
      maxCount: 64,
      doc: "トリガー配列（{ at, freq, dur, gain?, release?, pan?, src?(1-4), reverse? }）",
    }),
    rootFreq: p.number({
      default: 440,
      min: 20,
      max: 8000,
      hardMin: 10,
      hardMax: 20000,
      unit: "Hz",
      animatable: false,
      doc: "原速再生（1.0x）となる基準周波数（各イベントは freq / rootFreq 倍速で再生）",
    }),
    poolMode: p.enum({
      values: ["round_robin", "random", "in1"],
      default: "round_robin",
      doc: "src 省略時かつ複数入力接続時の選択方式（round_robin=順番, random=決定的ランダム, in1=常に in）",
    }),
    attack: p.number({
      default: 0.001,
      min: 0,
      max: 0.2,
      hardMin: 0,
      hardMax: 2,
      unit: "s",
      animatable: false,
      doc: "各イベント先頭のクリック防止フェードイン",
    }),
    release: p.number({
      default: 0.03,
      min: 0.002,
      max: 2.0,
      hardMin: 0.001,
      hardMax: 10,
      unit: "s",
      animatable: false,
      doc: "各イベント終了時の既定フェードアウト時間",
    }),
    humanizeMs: p.number({
      default: 0,
      min: 0,
      max: 30,
      hardMin: 0,
      hardMax: 100,
      unit: "ms",
      animatable: false,
      doc: "決定的タイミング揺らぎ幅（連打・アルペジオの機械感をほぐす）",
    }),
    pitchJitter: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 12,
      unit: "st",
      animatable: false,
      doc: "各イベントへ加えるランダム音程ゆらぎ幅（±半音）",
    }),
    poly: p.bool({
      default: true,
      doc: "複数イベントの重なりを許す（false で次イベント開始時に前音をフェード切り）",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "全体ゲイン",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種（humanize / pitchJitter / random 選択の決定性シード）",
    }),
  },
  example: {
    rootFreq: 440,
    notes: [
      { at: 0, freq: "note('C5')", dur: 0.28, pan: -0.3 },
      { at: 0.07, freq: "note('E5')", dur: 0.28, pan: 0.0 },
      { at: 0.14, freq: "note('G5')", dur: 0.36, pan: 0.3 },
    ],
    humanizeMs: 3,
    pitchJitter: 0.12,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const notes = ctx.notes("notes");
    const rootFreq = Math.max(10, ctx.number("rootFreq").first());
    const poolMode = ctx.enum("poolMode");
    const attack = Math.max(0, ctx.number("attack").first());
    const defRelease = Math.max(0.001, ctx.number("release").first());
    const humanizeSec = Math.max(0, ctx.number("humanizeMs").first()) * 0.001;
    const pitchJitter = Math.max(0, ctx.number("pitchJitter").first());
    const poly = ctx.bool("poly");
    const gainStream = ctx.number("gain");
    const seed = ctx.int("seed");

    const slotBufs: (StereoBuffer | null)[] = [
      ctx.inputs.in ?? null,
      ctx.inputs.in2 ?? null,
      ctx.inputs.in3 ?? null,
      ctx.inputs.in4 ?? null,
    ];
    const activePool: StereoBuffer[] = [];
    for (const b of slotBufs) {
      if (b) activePool.push(b);
    }
    if (activePool.length === 0) return out;

    const sr = ctx.sampleRate;
    const srcLen = Math.min(ctx.numSamples, activePool[0]!.left.length);
    const activeEndCache = new Map<StereoBuffer, number>();
    const getActiveEnd = (buf: StereoBuffer): number => {
      let end = activeEndCache.get(buf);
      if (end === undefined) {
        end = findActiveEnd(buf, Math.min(srcLen, buf.left.length));
        activeEndCache.set(buf, end);
      }
      return end;
    };

    const sorted = [...notes].sort((a, b) => a.at - b.at);
    const cycles = ctx.loop ? 3 : 1;

    for (let c = 0; c < cycles; c++) {
      const cycleOffset = c * ctx.duration;
      for (let idx = 0; idx < sorted.length; idx++) {
        const ev = sorted[idx]!;
        const rng = new Prng(seedMix(seed, (c * 131 + idx + 1) * 7919));

        // 先頭イベント (at===0) は先頭無音を作らないよう 0 秒未満へはズラさない
        const jitterTime = humanizeSec > 0
          ? (ev.at <= 1e-6 ? 0 : rng.nextBipolar() * humanizeSec)
          : 0;
        const startSec = Math.max(cycleOffset, cycleOffset + ev.at + jitterTime);

        let effectiveDur = ev.dur;
        if (!poly && idx + 1 < sorted.length) {
          const nextStart = cycleOffset + sorted[idx + 1]!.at;
          effectiveDur = Math.max(0.004, Math.min(effectiveDur, nextStart - startSec));
        }

        // 音源スロット選択
        let src: StereoBuffer;
        if (ev.src !== undefined && ev.src >= 1 && ev.src <= 4 && slotBufs[ev.src - 1]) {
          src = slotBufs[ev.src - 1]!;
        } else if (poolMode === "in1" || activePool.length === 1) {
          src = activePool[0]!;
        } else if (poolMode === "random") {
          src = activePool[rng.nextU32() % activePool.length]!;
        } else {
          src = activePool[idx % activePool.length]!;
        }

        const jitterSemi = pitchJitter > 0 ? rng.nextBipolar() * pitchJitter : 0;
        const speed = clamp((ev.freq / rootFreq) * Math.pow(2, jitterSemi / 12), 0.125, 8.0);
        const noteRelease = ev.release ?? defRelease;
        const totalSec = effectiveDur + noteRelease;
        const startIdx = Math.max(0, Math.round(startSec * sr));
        const endIdx = Math.min(ctx.totalSamples, Math.round((startSec + totalSec) * sr));
        if (startIdx >= endIdx) continue;

        const evGain = dbToGain(ev.gain);
        const [pL, pR] = ev.pan !== undefined ? panGains(ev.pan) : [1, 1];
        const bufLen = Math.min(srcLen, src.left.length);
        const isRev = ev.reverse === true;
        const revEndPos = isRev ? Math.min(bufLen - 1, Math.min(getActiveEnd(src) - 1, Math.round(totalSec * sr * speed))) : 0;

        for (let i = startIdx; i < endIdx; i++) {
          const localIdx = i - startIdx;
          const localS = localIdx / sr;
          const readPos = isRev ? revEndPos - localIdx * speed : localIdx * speed;
          if (readPos < 0 || readPos >= bufLen - 1) {
            if (!isRev) break;
            continue;
          }

          let env = 1;
          if (attack > 0 && localS < attack) {
            env *= localS / attack;
          }
          if (localS > effectiveDur) {
            const u = clamp((localS - effectiveDur) / Math.max(1e-6, noteRelease), 0, 1);
            env *= (1 - u) * (1 - u);
          }

          const sL = sampleHermite(src.left, readPos, bufLen);
          const sR = sampleHermite(src.right, readPos, bufLen);
          const w = env * evGain;
          out.left[i] = out.left[i]! + sL * w * pL;
          out.right[i] = out.right[i]! + sR * w * pR;
        }
      }
    }

    for (let i = 0; i < ctx.totalSamples; i++) {
      const g = dbToGain(gainStream.at(i));
      out.left[i] = out.left[i]! * g;
      out.right[i] = out.right[i]! * g;
    }

    return out;
  },
});
