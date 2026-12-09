// space.width: ステレオ幅制御・低域モノラルクロスオーバー・微小ハース広がり・パン

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "space.width",
  summary: "ステレオ幅調整・低域モノラル化クロスオーバー・ハース広がり・パン。MonoLoss を抑えつつ立体感を両立する",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    width: p.number({ default: 1.0, min: 0, max: 2.0, hardMin: 0, hardMax: 3.0, doc: "ステレオ幅（0=モノラル, 1=原音, >1=ワイド）" }),
    monoBelow: p.number({ default: 140, min: 0, max: 600, hardMin: 0, hardMax: 2000, unit: "Hz", animatable: false, doc: "この周波数未満の低域を強制モノラル化（0 で無効）" }),
    haasMs: p.number({ default: 0, min: 0, max: 18, hardMin: 0, hardMax: 30, unit: "ms", animatable: false, doc: "右チャンネル微小遅延による広がり（掛けすぎると MonoLoss 増）" }),
    pan: p.number({ default: 0, min: -1, max: 1, hardMin: -1, hardMax: 1, doc: "最終パン位置（-1 左〜1 右）" }),
  },
  example: {
    width: 1.35,
    monoBelow: 160,
    haasMs: 4,
    pan: 0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const widthStream = ctx.number("width");
    const monoBelow = ctx.number("monoBelow").first();
    const haasMs = ctx.number("haasMs").first();
    const panStream = ctx.number("pan");

    const sr = ctx.sampleRate;
    const haasSamples = Math.round((haasMs / 1000) * sr);
    const delayBuf = haasSamples > 0 ? new Float64Array(haasSamples) : null;
    let dIdx = 0;

    // 低域モノラル化：Side 成分だけに 2 段ハイパスを掛けることで位相歪みなく低域 Side を除去
    const useMonoBass = monoBelow >= 20;
    const sideHp1 = useMonoBass ? new ZdfSvf() : null;
    const sideHp2 = useMonoBass ? new ZdfSvf() : null;
    if (sideHp1 && sideHp2) {
      sideHp1.setParams("highpass", monoBelow, 0.707, 0, sr);
      sideHp2.setParams("highpass", monoBelow, 0.707, 0, sr);
    }

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inL = src.left[i]!;
      let inR = src.right[i]!;

      if (delayBuf !== null) {
        const delayed = delayBuf[dIdx]!;
        delayBuf[dIdx] = inR;
        dIdx++;
        if (dIdx >= haasSamples) dIdx = 0;
        inR = delayed;
      }

      const mid = 0.5 * (inL + inR);
      let side = 0.5 * (inL - inR);
      if (sideHp1 && sideHp2) {
        side = sideHp2.processSample(sideHp1.processSample(side));
      }

      const w = clamp(widthStream.at(i), 0, 3);
      const sScaled = side * w;
      const [pL, pR] = panGains(clamp(panStream.at(i), -1, 1));
      out.left[i] = (mid + sScaled) * pL;
      out.right[i] = (mid - sScaled) * pR;
    }

    return out;
  },
});
