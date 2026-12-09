// filter.comb: コム共振・フランジフィルタ（剣の金属剪断・ジェット風切り・ロボット・空洞共鳴用）

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.comb",
  summary: "コム共振／フランジフィルタ（フィードバック・フィードフォワード両対応）。剣の刃鳴り剪断・ジェット風切り・金属共鳴用",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    mode: p.enum({ values: ["feedback", "feedforward"], default: "feedback", doc: "共振方式（feedback で鋭い金属共鳴、feedforward でフランジノッチ）" }),
    freq: p.number({ default: 600, min: 40, max: 4000, hardMin: 20, hardMax: 12000, unit: "Hz", curve: "exp", doc: "コム基本周波数（スイープ可）" }),
    feedback: p.number({ default: 0.7, min: -0.95, max: 0.95, hardMin: -0.97, hardMax: 0.97, doc: "帰還／混合係数（負値で奇数倍音の中空金属感）" }),
    damp: p.number({ default: 0.25, min: 0, max: 1, hardMin: 0, hardMax: 0.99, animatable: false, doc: "帰還ループ内の高域吸収率" }),
    mix: p.number({ default: 0.65, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "原音との混合比" }),
  },
  example: {
    mode: "feedback",
    freq: { from: 1800, to: 420, start: 0, end: 0.18, ease: "outExpo", curve: "exp" },
    feedback: -0.78,
    damp: 0.2,
    mix: 0.65,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const isFeedback = ctx.enum("mode") === "feedback";
    const freqStream = ctx.number("freq");
    const fbStream = ctx.number("feedback");
    const damp = ctx.number("damp").first();
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const maxDelay = Math.ceil(sr / 18) + 8;
    const bufL = new Float64Array(maxDelay);
    const bufR = new Float64Array(maxDelay);
    const lpAlpha = clamp(1 - damp * 0.85, 0.08, 1);
    let lpL = 0;
    let lpR = 0;
    let writeIdx = 0;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const f = clamp(freqStream.at(i), 20, sr * 0.42);
      const delaySamples = clamp(sr / f, 1.5, maxDelay - 3);
      const dInt = Math.floor(delaySamples);
      const dFrac = delaySamples - dInt;

      const idx0 = (writeIdx - dInt + maxDelay) % maxDelay;
      const idx1 = (idx0 - 1 + maxDelay) % maxDelay;
      const delL = bufL[idx0]! * (1 - dFrac) + bufL[idx1]! * dFrac;
      const delR = bufR[idx0]! * (1 - dFrac) + bufR[idx1]! * dFrac;

      const fb = clamp(fbStream.at(i), -0.97, 0.97);
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      let wetL: number;
      let wetR: number;

      if (isFeedback) {
        lpL += lpAlpha * (delL - lpL);
        lpR += lpAlpha * (delR - lpR);
        // 帰還が強いときの音量増大を抑えるため (1 - 0.55 * |fb|) で正規化
        const scale = 1 - Math.abs(fb) * 0.55;
        const yL = inL * scale + lpL * fb;
        const yR = inR * scale + lpR * fb;
        bufL[writeIdx] = yL;
        bufR[writeIdx] = yR;
        wetL = yL;
        wetR = yR;
      } else {
        bufL[writeIdx] = inL;
        bufR[writeIdx] = inR;
        const scale = 1 / (1 + Math.abs(fb));
        wetL = (inL + delL * fb) * scale;
        wetR = (inR + delR * fb) * scale;
      }

      writeIdx++;
      if (writeIdx >= maxDelay) writeIdx = 0;

      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;
    }

    return out;
  },
});
