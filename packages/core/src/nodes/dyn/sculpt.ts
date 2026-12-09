// dyn.sculpt — 3 帯域（LR4 分割）独立トランジェント＆マイクロダイナミクス彫刻ノード（低域腹打ち・中域ザリッ芯・高域飛沫エッジを別々に造形）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "dyn.sculpt",
  summary: "4 次 LR4 クロスオーバーで Low / Mid / High に分割し、帯域ごとにアタックのキレとサステイン余韻を独立彫刻する 3 帯域トランジェントシェイパー",
  inputs: {
    in: { doc: "帯域別トランジェントを彫刻する入力音声" },
  },
  params: {
    lowCross: p.number({
      default: 240,
      min: 80,
      max: 800,
      hardMin: 40,
      hardMax: 1500,
      unit: "Hz",
      animatable: false,
      doc: "Low / Mid のクロスオーバー周波数",
    }),
    highCross: p.number({
      default: 3200,
      min: 1000,
      max: 9000,
      hardMin: 600,
      hardMax: 14000,
      unit: "Hz",
      animatable: false,
      doc: "Mid / High のクロスオーバー周波数",
    }),
    lowAttack: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      animatable: false,
      doc: "低域アタックの強調・抑制（足音や爆発の腹打ち衝撃）",
    }),
    midAttack: p.number({
      default: 4,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      animatable: false,
      doc: "中域アタックの強調・抑制（砂利のザリッ噛み込み・木折れの芯）",
    }),
    highAttack: p.number({
      default: 2,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      animatable: false,
      doc: "高域アタックの強調・抑制（雨の跳ね返り粒・破片エッジ）",
    }),
    lowSustain: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      animatable: false,
      doc: "低域サステイン（轟き・胴鳴り）の増減",
    }),
    midSustain: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      animatable: false,
      doc: "中域サステイン（擦れ・余韻）の増減",
    }),
    highSustain: p.number({
      default: -2,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      animatable: false,
      doc: "高域サステイン（ヒス・高域尾）の増減",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音との混合比",
    }),
  },
  example: {
    lowCross: 240,
    highCross: 3200,
    lowAttack: 2,
    midAttack: 5.5,
    highAttack: 1.5,
    lowSustain: -1.5,
    midSustain: 0,
    highSustain: -3.5,
    mix: 1.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const loX = clamp(ctx.number("lowCross").first(), 40, 1500);
    const hiX = clamp(Math.max(loX * 2, ctx.number("highCross").first()), 600, nyquist);

    const atkDb = [
      clamp(ctx.number("lowAttack").first(), -18, 18),
      clamp(ctx.number("midAttack").first(), -18, 18),
      clamp(ctx.number("highAttack").first(), -18, 18),
    ] as const;
    const susDb = [
      clamp(ctx.number("lowSustain").first(), -18, 18),
      clamp(ctx.number("midSustain").first(), -18, 18),
      clamp(ctx.number("highSustain").first(), -18, 18),
    ] as const;
    const mixStream = ctx.number("mix");

    // 4 次 Linkwitz-Riley 3 バンド分割（2 段カスケード Butterworth Q=0.7071）
    const makePair = (mode: "lowpass" | "highpass", f: number) => {
      const aL = new ZdfSvf(); const bL = new ZdfSvf();
      const aR = new ZdfSvf(); const bR = new ZdfSvf();
      aL.setParams(mode, f, Math.SQRT1_2, 0, sr);
      bL.setParams(mode, f, Math.SQRT1_2, 0, sr);
      aR.setParams(mode, f, Math.SQRT1_2, 0, sr);
      bR.setParams(mode, f, Math.SQRT1_2, 0, sr);
      return { aL, bL, aR, bR };
    };

    const lpLo = makePair("lowpass", loX);
    const hpLo = makePair("highpass", loX);
    const lpHi = makePair("lowpass", hiX);
    const hpHi = makePair("highpass", hiX);

    // 帯域別の高速アタック追従・低速サステイン追従時定数
    const fastAtk = [
      1 - Math.exp(-1 / Math.max(1, 0.0025 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.0012 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.0006 * sr)),
    ] as const;
    const fastRel = [
      1 - Math.exp(-1 / Math.max(1, 0.028 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.016 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.01 * sr)),
    ] as const;
    const slowAtk = [
      1 - Math.exp(-1 / Math.max(1, 0.025 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.015 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.009 * sr)),
    ] as const;
    const slowRel = [
      1 - Math.exp(-1 / Math.max(1, 0.14 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.095 * sr)),
      1 - Math.exp(-1 / Math.max(1, 0.065 * sr)),
    ] as const;

    const eFast = [0, 0, 0];
    const eSlow = [0, 0, 0];
    const gSmooth = [1, 1, 1];
    const gCoeff = 1 - Math.exp(-1 / Math.max(1, 0.0015 * sr));

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mix = clamp(mixStream.at(i), 0, 1);

      const lowL = lpLo.bL.processSample(lpLo.aL.processSample(inL));
      const lowR = lpLo.bR.processSample(lpLo.aR.processSample(inR));
      const remL = hpLo.bL.processSample(hpLo.aL.processSample(inL));
      const remR = hpLo.bR.processSample(hpLo.aR.processSample(inR));
      const midL = lpHi.bL.processSample(lpHi.aL.processSample(remL));
      const midR = lpHi.bR.processSample(lpHi.aR.processSample(remR));
      const hiL = hpHi.bL.processSample(hpHi.aL.processSample(remL));
      const hiR = hpHi.bR.processSample(hpHi.aR.processSample(remR));

      const bandL = [lowL, midL, hiL];
      const bandR = [lowR, midR, hiR];

      let wetL = 0;
      let wetR = 0;

      for (let b = 0; b < 3; b++) {
        const lvl = Math.max(Math.abs(bandL[b]!), Math.abs(bandR[b]!));
        eFast[b] = eFast[b]! + (lvl - eFast[b]!) * (lvl > eFast[b]! ? fastAtk[b]! : fastRel[b]!);
        eSlow[b] = eSlow[b]! + (lvl - eSlow[b]!) * (lvl > eSlow[b]! ? slowAtk[b]! : slowRel[b]!);

        const denom = Math.max(1e-5, eFast[b]! + eSlow[b]!);
        const atkRatio = clamp(Math.max(0, eFast[b]! - eSlow[b]!) / denom * 2.4, 0, 1);
        const susRatio = clamp(Math.max(0, eSlow[b]! - eFast[b]! * 0.45) / denom * 1.6, 0, 1);

        const targetDb = atkDb[b]! * atkRatio + susDb[b]! * susRatio;
        const targetG = dbToGain(clamp(targetDb, -24, 24));
        gSmooth[b] = gSmooth[b]! + (targetG - gSmooth[b]!) * gCoeff;

        wetL += bandL[b]! * gSmooth[b]!;
        wetR += bandR[b]! * gSmooth[b]!;
      }

      out.left[i] = inL * (1 - mix) + wetL * mix;
      out.right[i] = inR * (1 - mix) + wetR * mix;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.04), Math.floor(nCycle * 0.25));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      const cycleStart = total - nCycle;
      if (xfade > 8 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = k / (xfade - 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
        const bridge = 12;
        const targetL = out.left[cycleStart]!;
        const targetR = out.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          out.left[di] = out.left[di]! * (1 - u) + targetL * u;
          out.right[di] = out.right[di]! * (1 - u) + targetR * u;
        }
      }
    }

    return out;
  },
});
