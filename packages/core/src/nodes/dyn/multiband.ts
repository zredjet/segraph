// dyn.multiband — 3 バンド独立コンプ＋高域エキサイター（AAA 寄りの迫力・輪郭・最終マスタリング仕上げ用）。

import { clamp, createStereoBuffer, dbToGain, gainToDb } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

class BandCompressor {
  private env = 0;
  private readonly atkCoeff: number;
  private readonly relCoeff: number;

  constructor(sr: number, attackSec: number, releaseSec: number) {
    this.atkCoeff = 1 - Math.exp(-1 / (attackSec * sr));
    this.relCoeff = 1 - Math.exp(-1 / (releaseSec * sr));
  }

  process(l: number, r: number, amount: number): [number, number] {
    if (amount <= 0.001) return [l, r];
    const level = Math.max(Math.abs(l), Math.abs(r));
    this.env = level > this.env ? this.env + (level - this.env) * this.atkCoeff : this.env + (level - this.env) * this.relCoeff;

    // amount 0..1 を threshold (-6dB..-28dB), ratio (1.5..7), 自動メイクアップへマッピング
    const threshDb = -6 - amount * 22;
    const ratio = 1.5 + amount * 5.5;
    const envDb = gainToDb(this.env);
    let grDb = 0;
    if (envDb > threshDb) {
      grDb = (envDb - threshDb) * (1 - 1 / ratio);
    }
    const makeupDb = amount * 5.5;
    const gain = dbToGain(makeupDb - grDb);
    return [l * gain, r * gain];
  }
}

export default defineNode({
  type: "dyn.multiband",
  summary: "低・中・高 3 バンド（LR4 分割）独立コンプレッサー＋高域倍音エキサイターで迫力と抜けを両立するマスタリング仕上げノード",
  inputs: {
    in: { doc: "マルチバンド処理する入力音声" },
  },
  params: {
    lowFreq: p.number({
      default: 220,
      min: 60,
      max: 800,
      hardMin: 40,
      hardMax: 1500,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "低域／中域のクロスオーバー周波数",
    }),
    highFreq: p.number({
      default: 3200,
      min: 1000,
      max: 10000,
      hardMin: 600,
      hardMax: 14000,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "中域／高域のクロスオーバー周波数",
    }),
    lowComp: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "低域バンドのコンプ強度（重低音を引き締めて安定させる）",
    }),
    midComp: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "中域バンドのコンプ強度（音の芯と存在感を押し出す）",
    }),
    highComp: p.number({
      default: 0.4,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "高域バンドのコンプ強度（耳に刺さるピークを抑えつつ煌めきを整える）",
    }),
    lowGain: p.number({
      default: 0,
      min: -18,
      max: 18,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      doc: "低域バンドの出力ゲイン",
    }),
    midGain: p.number({
      default: 0,
      min: -18,
      max: 18,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      doc: "中域バンドの出力ゲイン",
    }),
    highGain: p.number({
      default: 0,
      min: -18,
      max: 18,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      doc: "高域バンドの出力ゲイン",
    }),
    excite: p.number({
      default: 0.22,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "高域バンドへ付加する倍音エキサイター量（空気感と抜けを強調）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とマルチバンド処理音の混合比（パラレルコンプ用途にも使える）",
    }),
  },
  example: {
    lowFreq: 210,
    highFreq: 3100,
    lowComp: 0.55,
    midComp: 0.4,
    highComp: 0.45,
    lowGain: 1.5,
    midGain: 0.5,
    highGain: 1.0,
    excite: 0.25,
    mix: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const lowFreq = ctx.number("lowFreq").first();
    const highFreq = Math.max(lowFreq * 1.8, ctx.number("highFreq").first());
    const lowComp = clamp(ctx.number("lowComp").first(), 0, 1);
    const midComp = clamp(ctx.number("midComp").first(), 0, 1);
    const highComp = clamp(ctx.number("highComp").first(), 0, 1);
    const lowGainStream = ctx.number("lowGain");
    const midGainStream = ctx.number("midGain");
    const highGainStream = ctx.number("highGain");
    const excite = clamp(ctx.number("excite").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const fLo = clamp(lowFreq, 40, nyquist * 0.5);
    const fHi = clamp(highFreq, fLo * 1.5, nyquist);
    const qButter = Math.SQRT1_2;

    // 4次 Linkwitz-Riley (2x Butterworth) 3バンド分割（L/R）
    const lpLoL1 = new ZdfSvf();
    const lpLoL2 = new ZdfSvf();
    const hpLoL1 = new ZdfSvf();
    const hpLoL2 = new ZdfSvf();
    const lpHiL1 = new ZdfSvf();
    const lpHiL2 = new ZdfSvf();
    const hpHiL1 = new ZdfSvf();
    const hpHiL2 = new ZdfSvf();

    const lpLoR1 = new ZdfSvf();
    const lpLoR2 = new ZdfSvf();
    const hpLoR1 = new ZdfSvf();
    const hpLoR2 = new ZdfSvf();
    const lpHiR1 = new ZdfSvf();
    const lpHiR2 = new ZdfSvf();
    const hpHiR1 = new ZdfSvf();
    const hpHiR2 = new ZdfSvf();

    for (const f of [lpLoL1, lpLoL2, lpLoR1, lpLoR2]) f.setParams("lowpass", fLo, qButter, 0, sr);
    for (const f of [hpLoL1, hpLoL2, hpLoR1, hpLoR2]) f.setParams("highpass", fLo, qButter, 0, sr);
    for (const f of [lpHiL1, lpHiL2, lpHiR1, lpHiR2]) f.setParams("lowpass", fHi, qButter, 0, sr);
    for (const f of [hpHiL1, hpHiL2, hpHiR1, hpHiR2]) f.setParams("highpass", fHi, qButter, 0, sr);

    // 帯域特性に合わせた時定数（低域はゆったり、高域は素早く抑える）
    const compLow = new BandCompressor(sr, 0.012, 0.13);
    const compMid = new BandCompressor(sr, 0.006, 0.085);
    const compHigh = new BandCompressor(sr, 0.0025, 0.055);

    const exHpL = new ZdfSvf();
    const exHpR = new ZdfSvf();
    exHpL.setParams("highpass", fHi, 0.707, 0, sr);
    exHpR.setParams("highpass", fHi, 0.707, 0, sr);

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;

      const lowL = lpLoL2.processSample(lpLoL1.processSample(inL));
      const mhL = hpLoL2.processSample(hpLoL1.processSample(inL));
      const midL = lpHiL2.processSample(lpHiL1.processSample(mhL));
      const highL = hpHiL2.processSample(hpHiL1.processSample(mhL));

      const lowR = lpLoR2.processSample(lpLoR1.processSample(inR));
      const mhR = hpLoR2.processSample(hpLoR1.processSample(inR));
      const midR = lpHiR2.processSample(lpHiR1.processSample(mhR));
      const highR = hpHiR2.processSample(hpHiR1.processSample(mhR));

      const [cLowL, cLowR] = compLow.process(lowL, lowR, lowComp);
      const [cMidL, cMidR] = compMid.process(midL, midR, midComp);
      let [cHighL, cHighR] = compHigh.process(highL, highR, highComp);

      if (excite > 0) {
        const satL = Math.tanh(cHighL * (1.8 + excite * 3.5)) - cHighL * 0.55;
        const satR = Math.tanh(cHighR * (1.8 + excite * 3.5)) - cHighR * 0.55;
        cHighL += exHpL.processSample(satL) * excite * 0.55;
        cHighR += exHpR.processSample(satR) * excite * 0.55;
      }

      const gLo = dbToGain(lowGainStream.at(i));
      const gMid = dbToGain(midGainStream.at(i));
      const gHi = dbToGain(highGainStream.at(i));

      const wetL = cLowL * gLo + cMidL * gMid + cHighL * gHi;
      const wetR = cLowR * gLo + cMidR * gMid + cHighR * gHi;
      const m = clamp(mixStream.at(i), 0, 1);

      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;
    }

    return out;
  },
});
