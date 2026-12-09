// env.adsr: 振幅エンベロープ（入力音声の音量を時間整形する）

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

function evalEnvelope(
  s: number,
  start: number,
  attack: number,
  hold: number,
  decay: number,
  sustain: number,
  sustainTime: number,
  release: number,
  curve: number,
): number {
  const t0 = s - start;
  if (t0 < 0) return 0;

  if (attack > 0) {
    if (t0 < attack) return t0 / attack;
  }
  const t1 = t0 - attack;
  if (t1 < hold) return 1;

  const t2 = t1 - hold;
  if (decay > 0 && t2 < decay) {
    const u = clamp(t2 / decay, 0, 1);
    return sustain + (1 - sustain) * Math.pow(1 - u, curve);
  }
  if (sustain <= 0) return 0;

  const t3 = t2 - decay;
  if (t3 < sustainTime) return sustain;

  const t4 = t3 - sustainTime;
  if (release > 0 && t4 < release) {
    const u = clamp(t4 / release, 0, 1);
    return sustain * Math.pow(1 - u, curve);
  }
  return 0;
}

export default defineNode({
  type: "env.adsr",
  summary: "振幅エンベロープ（Attack / Hold / Decay / Sustain / Release）で音の立ち上がりと消え方を整える",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    start: p.number({ default: 0, min: 0, max: 10, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: "開始時刻" }),
    attack: p.number({ default: 0.005, min: 0, max: 2, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: "立ち上がり時間" }),
    hold: p.number({ default: 0, min: 0, max: 2, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: "最大音量維持時間" }),
    decay: p.number({ default: 0.15, min: 0, max: 5, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: "減衰時間" }),
    sustain: p.number({ default: 0, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "持続レベル（0 で Decay 後に消える）" }),
    sustainTime: p.number({ default: 0, min: 0, max: 10, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: "持続維持時間（sustain > 0 のとき）" }),
    release: p.number({ default: 0.05, min: 0, max: 5, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: "最終フェードアウト時間" }),
    curve: p.number({ default: 2.0, min: 0.5, max: 6.0, hardMin: 0.25, hardMax: 10, animatable: false, doc: "減衰カーブ指数（1 で線形、2〜3 で自然な減衰）" }),
  },
  example: {
    attack: 0.004,
    decay: 0.22,
    sustain: 0,
    curve: 2.2,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const start = ctx.number("start").first();
    const attack = ctx.number("attack").first();
    const hold = ctx.number("hold").first();
    const decay = ctx.number("decay").first();
    const sustain = ctx.number("sustain").first();
    const sustainTime = ctx.number("sustainTime").first();
    const release = ctx.number("release").first();
    const curve = ctx.number("curve").first();

    const sr = ctx.sampleRate;
    const cycleSamples = ctx.numSamples;
    const isLoop = ctx.loop;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const sampleInCycle = isLoop ? i % cycleSamples : i;
      const s = sampleInCycle / sr;
      const env = evalEnvelope(s, start, attack, hold, decay, sustain, sustainTime, release, curve);
      out.left[i] = src.left[i]! * env;
      out.right[i] = src.right[i]! * env;
    }
    return out;
  },
});
