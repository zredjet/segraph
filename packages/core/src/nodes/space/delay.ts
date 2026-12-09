// space.delay: ステレオ／ピンポン／スラップバックディレイ（高域ダンピング・ローカット付き）

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "space.delay",
  summary: "ステレオ／ピンポン／スラップバックディレイ。コイン・魔法チャイム・洞窟やまびこ・無線反射用",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    time: p.number({ default: 0.12, min: 0.005, max: 1.5, hardMin: 0.001, hardMax: 4.0, unit: "s", animatable: false, doc: "左（または共通）遅延時間" }),
    timeR: p.number({ default: 0.16, min: 0.005, max: 1.5, hardMin: 0.001, hardMax: 4.0, unit: "s", animatable: false, doc: "右チャンネル遅延時間（ステレオ広がり用）" }),
    feedback: p.number({ default: 0.35, min: 0, max: 0.88, hardMin: 0, hardMax: 0.95, doc: "帰還量（やまびこの回数）" }),
    damp: p.number({ default: 0.35, min: 0, max: 1, hardMin: 0, hardMax: 0.99, animatable: false, doc: "反響ごとの高域吸収率" }),
    highpass: p.number({ default: 180, min: 20, max: 2000, hardMin: 20, hardMax: 8000, unit: "Hz", curve: "exp", animatable: false, doc: "反響ループの低域カット（こもり防止）" }),
    pingPong: p.bool({ default: false, doc: "左右を交互に跳ね返すピンポンディレイにする" }),
    mix: p.number({ default: 0.3, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "乾音と反響音の混合比" }),
  },
  example: {
    time: 0.085,
    timeR: 0.125,
    feedback: 0.32,
    damp: 0.3,
    pingPong: true,
    mix: 0.28,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const timeL = ctx.number("time").first();
    const timeR = ctx.number("timeR").first();
    const fbStream = ctx.number("feedback");
    const damp = ctx.number("damp").first();
    const hpFreq = ctx.number("highpass").first();
    const pingPong = ctx.bool("pingPong");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const lenL = Math.max(1, Math.round(timeL * sr));
    const lenR = Math.max(1, Math.round(timeR * sr));
    const bufL = new Float64Array(lenL);
    const bufR = new Float64Array(lenR);
    let idxL = 0;
    let idxR = 0;

    const lpAlpha = clamp(1 - damp * 0.85, 0.08, 1);
    let lpL = 0;
    let lpR = 0;
    const hpL = new ZdfSvf();
    const hpR = new ZdfSvf();
    hpL.setParams("highpass", hpFreq, 0.707, 0, sr);
    hpR.setParams("highpass", hpFreq, 0.707, 0, sr);

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const tapL = bufL[idxL]!;
      const tapR = bufR[idxR]!;

      lpL += lpAlpha * (tapL - lpL);
      lpR += lpAlpha * (tapR - lpR);
      const cleanL = hpL.processSample(lpL);
      const cleanR = hpR.processSample(lpR);

      const fb = clamp(fbStream.at(i), 0, 0.95);
      if (pingPong) {
        const monoIn = 0.5 * (inL + inR);
        bufL[idxL] = monoIn + cleanR * fb;
        bufR[idxR] = cleanL * fb;
      } else {
        bufL[idxL] = inL + cleanL * fb;
        bufR[idxR] = inR + cleanR * fb;
      }

      idxL++;
      if (idxL >= lenL) idxL = 0;
      idxR++;
      if (idxR >= lenR) idxR = 0;

      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = inL * (1 - m) + tapL * m;
      out.right[i] = inR * (1 - m) + tapR * m;
    }

    return out;
  },
});
