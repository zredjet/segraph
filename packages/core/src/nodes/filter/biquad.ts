// filter.biquad: ZDF-SVF ゼロ遅延マルチモードフィルタ（12 / 24 dB/oct + メイクアップゲイン対応）

import { createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { ZdfSvf, type FilterMode } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.biquad",
  summary: "ゼロ遅延マルチモードフィルタ（LP / HP / BP / Notch / Peak / Shelf、12/24dB/oct）。高速スイープでも発散しない",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    mode: p.enum({ values: ["lowpass", "highpass", "bandpass", "notch", "peak", "lowshelf", "highshelf"], default: "lowpass", doc: "フィルタ種別" }),
    freq: p.number({ default: 1200, min: 40, max: 16000, hardMin: 20, hardMax: 22000, unit: "Hz", curve: "exp", doc: "カットオフ／中心周波数" }),
    q: p.number({ default: 0.707, min: 0.2, max: 12, hardMin: 0.1, hardMax: 30, doc: "共鳴の強さ（Q）" }),
    gainDb: p.number({ default: 0, min: -18, max: 18, hardMin: -36, hardMax: 36, unit: "dB", doc: "増減量（peak / shelf 用）" }),
    slope: p.enum({ values: ["12", "24"], default: "12", doc: "減衰スロープ（24 dB/oct で 2 段カスケード）" }),
    makeupGain: p.number({ default: 0, min: -24, max: 24, hardMin: -48, hardMax: 48, unit: "dB", doc: "フィルタ後の出力補正ゲイン" }),
  },
  example: {
    mode: "bandpass",
    freq: { from: 400, to: 3400, start: 0, end: 0.1, ease: "outExpo", curve: "exp" },
    q: 2.0,
    slope: "24",
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const mode = ctx.enum("mode") as FilterMode;
    const freqStream = ctx.number("freq");
    const qStream = ctx.number("q");
    const gainStream = ctx.number("gainDb");
    const twoStage = ctx.enum("slope") === "24";
    const makeupStream = ctx.number("makeupGain");
    const sr = ctx.sampleRate;

    const svfL1 = new ZdfSvf();
    const svfR1 = new ZdfSvf();
    const svfL2 = twoStage ? new ZdfSvf() : null;
    const svfR2 = twoStage ? new ZdfSvf() : null;
    const allConst = freqStream.isConstant && qStream.isConstant && gainStream.isConstant && makeupStream.isConstant;
    if (allConst) {
      const f = freqStream.first();
      const q = qStream.first();
      const g = gainStream.first();
      const mg = makeupStream.first() === 0 ? 1 : dbToGain(makeupStream.first());
      svfL1.setParams(mode, f, q, g, sr);
      svfR1.setParams(mode, f, q, g, sr);
      if (svfL2 && svfR2) {
        svfL2.setParams(mode, f, q, g, sr);
        svfR2.setParams(mode, f, q, g, sr);
      }
      for (let i = 0; i < ctx.totalSamples; i++) {
        let l = svfL1.processSample(src.left[i]!);
        let r = svfR1.processSample(src.right[i]!);
        if (svfL2 && svfR2) {
          l = svfL2.processSample(l);
          r = svfR2.processSample(r);
        }
        out.left[i] = mg === 1 ? l : l * mg;
        out.right[i] = mg === 1 ? r : r * mg;
      }
      return out;
    }

    for (let i = 0; i < ctx.totalSamples; i++) {
      const f = freqStream.at(i);
      const q = qStream.at(i);
      const g = gainStream.at(i);
      const mg = makeupStream.isConstant && makeupStream.first() === 0 ? 1 : dbToGain(makeupStream.at(i));
      svfL1.setParams(mode, f, q, g, sr);
      svfR1.setParams(mode, f, q, g, sr);
      let l = svfL1.processSample(src.left[i]!);
      let r = svfR1.processSample(src.right[i]!);
      if (svfL2 && svfR2) {
        svfL2.setParams(mode, f, q, g, sr);
        svfR2.setParams(mode, f, q, g, sr);
        l = svfL2.processSample(l);
        r = svfR2.processSample(r);
      }
      out.left[i] = mg === 1 ? l : l * mg;
      out.right[i] = mg === 1 ? r : r * mg;
    }
    return out;
  },
});
