// mix.layers: 多層合成ミキサー（最大 16 系統。各層のゲイン・パン・開始遅延 offset 秒に対応）

import { createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { defineNode, p, type InputSpec, type ParamSpec } from "../define";

export const MAX_MIX_LAYERS = 16;

const inputs: Record<string, InputSpec> = {
  in1: { doc: "層 1 の入力" },
};
const params: Record<string, ParamSpec> = {};

for (let k = 1; k <= MAX_MIX_LAYERS; k++) {
  if (k > 1) {
    inputs[`in${k}`] = { doc: `層 ${k} の入力`, optional: true };
  }
  params[`gain${k}`] = p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: `層 ${k} のゲイン` });
  params[`pan${k}`] = p.number({ default: 0, min: -1, max: 1, hardMin: -1, hardMax: 1, doc: `層 ${k} のパン（-1 左〜1 右）` });
  params[`offset${k}`] = p.number({ default: 0, min: 0, max: 10, hardMin: 0, hardMax: 30, unit: "s", animatable: false, doc: `層 ${k} の開始遅延` });
}
params.masterGain = p.number({ default: 0, min: -24, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "合成後の全体ゲイン" });

export default defineNode({
  type: "mix.layers",
  summary: "最大 16 層をゲイン（dB）・パン・開始遅延（offset 秒）つきで合成するミキサー。SE の多層構成に使う",
  inputs,
  params,
  example: {
    in2: "<2 層目のノード ID>",
    gain1: 0,
    gain2: -6,
    offset2: 0.015,
    pan1: -0.2,
    pan2: 0.2,
  },
  process(ctx) {
    const n = ctx.totalSamples;
    const out = createStereoBuffer(n);
    const sr = ctx.sampleRate;
    const cycleSamples = ctx.numSamples;
    const isLoop = ctx.loop;

    for (let k = 1; k <= MAX_MIX_LAYERS; k++) {
      const src = ctx.inputs[`in${k}`] ?? null;
      if (src === null) continue;
      const gainStream = ctx.number(`gain${k}`);
      const panStream = ctx.number(`pan${k}`);
      const offsetSamples = Math.max(0, Math.round(ctx.number(`offset${k}`).first() * sr));

      if (!isLoop) {
        for (let i = 0; i < n; i++) {
          const dstIdx = i + offsetSamples;
          if (dstIdx >= n) break;
          const g = dbToGain(gainStream.at(dstIdx));
          const [pL, pR] = panGains(panStream.at(dstIdx));
          out.left[dstIdx] = out.left[dstIdx]! + src.left[i]! * g * pL;
          out.right[dstIdx] = out.right[dstIdx]! + src.right[i]! * g * pR;
        }
      } else {
        // ループ時は周期内で折り返して加算
        const shift = offsetSamples % cycleSamples;
        for (let i = 0; i < n; i++) {
          const cycleBase = i - (i % cycleSamples);
          const srcInCycle = ((i % cycleSamples) - shift + cycleSamples) % cycleSamples;
          const srcIdx = cycleBase + srcInCycle;
          const g = dbToGain(gainStream.at(i));
          const [pL, pR] = panGains(panStream.at(i));
          out.left[i] = out.left[i]! + src.left[srcIdx]! * g * pL;
          out.right[i] = out.right[i]! + src.right[srcIdx]! * g * pR;
        }
      }
    }

    const masterStream = ctx.number("masterGain");
    for (let i = 0; i < n; i++) {
      const mg = dbToGain(masterStream.at(i));
      out.left[i] = out.left[i]! * mg;
      out.right[i] = out.right[i]! * mg;
    }

    return out;
  },
});
