// env.decay: 超高速打撃・トランジェント用のシンプル減衰エンベロープ

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "env.decay",
  summary: "打撃・クリック・破裂音向けのシンプルなアタック＋指数減衰エンベロープ（1 ノードで簡潔に記述）",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    start: p.number({ default: 0, min: 0, max: 10, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: "開始時刻" }),
    attack: p.number({ default: 0.001, min: 0, max: 0.2, hardMin: 0, hardMax: 5, unit: "s", animatable: false, doc: "立ち上がり時間" }),
    decay: p.number({ default: 0.12, min: 0.003, max: 4.0, hardMin: 0.0005, hardMax: 30, unit: "s", animatable: false, doc: "0 まで減衰する時間" }),
    curve: p.number({ default: 2.5, min: 0.5, max: 6.0, hardMin: 0.25, hardMax: 12, animatable: false, doc: "減衰カーブ指数（高いほど鋭く急減衰）" }),
  },
  example: {
    attack: 0.0008,
    decay: 0.09,
    curve: 3.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const startSec = ctx.number("start").first();
    const attack = ctx.number("attack").first();
    const decay = ctx.number("decay").first();
    const curve = ctx.number("curve").first();
    const sr = ctx.sampleRate;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inCycle = ctx.loop ? i % ctx.numSamples : i;
      const localS = inCycle / sr - startSec;
      let env = 0;
      if (localS >= 0) {
        if (attack > 0 && localS < attack) {
          env = localS / attack;
        } else {
          const afterAtk = localS - attack;
          if (afterAtk < decay) {
            const u = clamp(afterAtk / Math.max(1e-6, decay), 0, 1);
            env = Math.pow(1 - u, curve);
          }
        }
      }
      out.left[i] = src.left[i]! * env;
      out.right[i] = src.right[i]! * env;
    }

    return out;
  },
});
