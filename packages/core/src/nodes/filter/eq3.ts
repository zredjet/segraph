// filter.eq3: 3 バンド簡単 EQ（ローシェルフ・ミッドピーク・ハイシェルフの直列 ZDF-SVF）

import { createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.eq3",
  summary: "3 バンド EQ（Low Shelf / Mid Peak / High Shelf）。1 ノードで音色バランスを素早く整える",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    lowFreq: p.number({ default: 160, min: 40, max: 600, hardMin: 20, hardMax: 2000, unit: "Hz", curve: "exp", animatable: false, doc: "低域シェルフ周波数" }),
    lowGain: p.number({ default: 0, min: -18, max: 18, hardMin: -36, hardMax: 36, unit: "dB", doc: "低域ゲイン" }),
    midFreq: p.number({ default: 1200, min: 200, max: 6000, hardMin: 60, hardMax: 16000, unit: "Hz", curve: "exp", doc: "中域ピーク周波数" }),
    midGain: p.number({ default: 0, min: -18, max: 18, hardMin: -36, hardMax: 36, unit: "dB", doc: "中域ゲイン" }),
    midQ: p.number({ default: 1.0, min: 0.3, max: 8.0, hardMin: 0.1, hardMax: 20, animatable: false, doc: "中域の帯域幅（Q）" }),
    highFreq: p.number({ default: 4500, min: 1500, max: 14000, hardMin: 500, hardMax: 20000, unit: "Hz", curve: "exp", animatable: false, doc: "高域シェルフ周波数" }),
    highGain: p.number({ default: 0, min: -18, max: 18, hardMin: -36, hardMax: 36, unit: "dB", doc: "高域ゲイン" }),
  },
  example: {
    lowFreq: 140,
    lowGain: 3,
    midFreq: 420,
    midGain: -4,
    highFreq: 5000,
    highGain: 2.5,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const lowFreq = ctx.number("lowFreq").first();
    const lowGain = ctx.number("lowGain");
    const midFreq = ctx.number("midFreq");
    const midGain = ctx.number("midGain");
    const midQ = ctx.number("midQ").first();
    const highFreq = ctx.number("highFreq").first();
    const highGain = ctx.number("highGain");
    const sr = ctx.sampleRate;

    const lL = new ZdfSvf();
    const lR = new ZdfSvf();
    const mL = new ZdfSvf();
    const mR = new ZdfSvf();
    const hL = new ZdfSvf();
    const hR = new ZdfSvf();

    const allConst = lowGain.isConstant && midFreq.isConstant && midGain.isConstant && highGain.isConstant;
    if (allConst) {
      lL.setParams("lowshelf", lowFreq, 0.707, lowGain.first(), sr);
      lR.setParams("lowshelf", lowFreq, 0.707, lowGain.first(), sr);
      mL.setParams("peak", midFreq.first(), midQ, midGain.first(), sr);
      mR.setParams("peak", midFreq.first(), midQ, midGain.first(), sr);
      hL.setParams("highshelf", highFreq, 0.707, highGain.first(), sr);
      hR.setParams("highshelf", highFreq, 0.707, highGain.first(), sr);
      for (let i = 0; i < ctx.totalSamples; i++) {
        out.left[i] = hL.processSample(mL.processSample(lL.processSample(src.left[i]!)));
        out.right[i] = hR.processSample(mR.processSample(lR.processSample(src.right[i]!)));
      }
      return out;
    }

    for (let i = 0; i < ctx.totalSamples; i++) {
      const lg = lowGain.at(i);
      const mf = midFreq.at(i);
      const mg = midGain.at(i);
      const hg = highGain.at(i);
      lL.setParams("lowshelf", lowFreq, 0.707, lg, sr);
      lR.setParams("lowshelf", lowFreq, 0.707, lg, sr);
      mL.setParams("peak", mf, midQ, mg, sr);
      mR.setParams("peak", mf, midQ, mg, sr);
      hL.setParams("highshelf", highFreq, 0.707, hg, sr);
      hR.setParams("highshelf", highFreq, 0.707, hg, sr);
      out.left[i] = hL.processSample(mL.processSample(lL.processSample(src.left[i]!)));
      out.right[i] = hR.processSample(mR.processSample(lR.processSample(src.right[i]!)));
    }

    return out;
  },
});
