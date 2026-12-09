// distort.drive: 2x オーバーサンプリング歪み・サチュレーション（soft / hard / tube / fuzz / fold）

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function shape(mode: string, x: number): number {
  switch (mode) {
    case "soft":
      return Math.tanh(x);
    case "hard":
      return clamp(x, -1, 1);
    case "tube": {
      // 非対称サチュレーション（偶数次倍音付加）
      const biased = x + 0.18;
      return Math.tanh(biased) - Math.tanh(0.18);
    }
    case "fuzz": {
      const s = Math.sign(x);
      return s * (1 - Math.exp(-Math.abs(x) * 2.5));
    }
    case "fold":
      return Math.sin(x * (Math.PI * 0.5));
    default:
      return Math.tanh(x);
  }
}

export default defineNode({
  type: "distort.drive",
  summary: "歪み・サチュレーション（soft / hard / tube / fuzz / fold）。爆発の迫力や打撃の倍音付加に使う",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    mode: p.enum({ values: ["soft", "hard", "tube", "fuzz", "fold"], default: "soft", doc: "歪みアルゴリズム" }),
    drive: p.number({ default: 12, min: 0, max: 36, hardMin: 0, hardMax: 48, unit: "dB", doc: "入力ドライブ量" }),
    tone: p.number({ default: 16000, min: 500, max: 20000, hardMin: 200, hardMax: 22000, unit: "Hz", curve: "exp", doc: "後段ローパス（高域ざらつき抑制）" }),
    mix: p.number({ default: 1, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "原音との混合比" }),
    outputGain: p.number({ default: 0, min: -24, max: 12, hardMin: -48, hardMax: 24, unit: "dB", doc: "出力補正ゲイン" }),
  },
  example: {
    mode: "tube",
    drive: 16,
    tone: 6000,
    mix: 0.8,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const mode = ctx.enum("mode");
    const driveStream = ctx.number("drive");
    const toneStream = ctx.number("tone");
    const mixStream = ctx.number("mix");
    const outGainStream = ctx.number("outputGain");
    const sr = ctx.sampleRate;

    const dcL = new DcBlocker(sr, 18);
    const dcR = new DcBlocker(sr, 18);
    const toneL = new ZdfSvf();
    const toneR = new ZdfSvf();
    const toneConst = toneStream.isConstant;
    if (toneConst) {
      toneL.setParams("lowpass", toneStream.first(), 0.707, 0, sr);
      toneR.setParams("lowpass", toneStream.first(), 0.707, 0, sr);
    }

    let prevL = 0;
    let prevR = 0;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const drv = dbToGain(driveStream.at(i));
      const mix = clamp(mixStream.at(i), 0, 1);
      const og = dbToGain(outGainStream.at(i));

      // 2x オーバーサンプリング（中点線形補間 → 非線形変換 → 2 点平均）
      const midL = 0.5 * (prevL + inL);
      const midR = 0.5 * (prevR + inR);
      prevL = inL;
      prevR = inR;

      let wetL = 0.5 * (shape(mode, midL * drv) + shape(mode, inL * drv));
      let wetR = 0.5 * (shape(mode, midR * drv) + shape(mode, inR * drv));

      wetL = dcL.processSample(wetL);
      wetR = dcR.processSample(wetR);

      if (!toneConst) {
        const tf = toneStream.at(i);
        toneL.setParams("lowpass", tf, 0.707, 0, sr);
        toneR.setParams("lowpass", tf, 0.707, 0, sr);
      }
      wetL = toneL.processSample(wetL);
      wetR = toneR.processSample(wetR);

      out.left[i] = (inL * (1 - mix) + wetL * mix) * og;
      out.right[i] = (inR * (1 - mix) + wetR * mix) * og;
    }

    return out;
  },
});
