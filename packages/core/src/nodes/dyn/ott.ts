// dyn.ott — Serum 流 3 バンド上向き＋下向きマルチバンドコンプレッサー（OTT：微細倍音の持ち上げ＋ピーク密着）。

import { clamp, createStereoBuffer, dbToGain, gainToDb } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

class OttBand {
  private env = 0;
  private gainSmooth = 1;
  private readonly atkCoeff: number;
  private readonly relCoeff: number;
  private readonly gainCoeff: number;

  constructor(sr: number, attackSec: number, releaseSec: number) {
    this.atkCoeff = 1 - Math.exp(-1 / Math.max(1, attackSec * sr));
    this.relCoeff = 1 - Math.exp(-1 / Math.max(1, releaseSec * sr));
    this.gainCoeff = 1 - Math.exp(-1 / Math.max(1, 0.002 * sr));
  }

  process(
    l: number,
    r: number,
    upThreshDb: number,
    downThreshDb: number,
    upward: number,
    downward: number,
  ): [number, number] {
    const level = Math.max(Math.abs(l), Math.abs(r));
    this.env = level > this.env ? this.env + (level - this.env) * this.atkCoeff : this.env + (level - this.env) * this.relCoeff;

    const envDb = gainToDb(Math.max(1e-7, this.env));
    let deltaDb = 0;

    // 下向き圧縮（高音圧ピークをタイトに抑え込む）
    if (downward > 0.001 && envDb > downThreshDb) {
      const ratio = 1 + downward * 9.0; // 最大 10:1
      deltaDb -= (envDb - downThreshDb) * (1 - 1 / ratio);
    }

    // 上向き圧縮（静かな倍音・空気感・ザラつきを引き上げる。無音域 -70dB 以下は滑らかに保護）
    if (upward > 0.001 && envDb < upThreshDb && envDb > -70) {
      const floorGate = clamp((envDb + 70) / 12, 0, 1);
      const ratio = 1 + upward * 5.0;
      const rawBoost = (upThreshDb - envDb) * (1 - 1 / ratio) * floorGate;
      deltaDb += Math.min(15.5, rawBoost);
    }

    const targetGain = dbToGain(clamp(deltaDb, -24, 16));
    this.gainSmooth += (targetGain - this.gainSmooth) * this.gainCoeff;
    return [l * this.gainSmooth, r * this.gainSmooth];
  }
}

export default defineNode({
  type: "dyn.ott",
  summary:
    "Serum の Multiband Comp (OTT) 方式で低・中・高 3 帯域へ上向き圧縮（微細倍音・ザラつき持ち上げ）と下向き圧縮を同時適用し、シンセ＆SE に圧倒的な密度と煌めきを与えるノード",
  inputs: {
    in: { doc: "OTT マルチバンド処理する入力音声" },
  },
  params: {
    depth: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "OTT 処理の適用量（Dry/Wet パラレルブレンド。0.4〜0.75 が実戦的）",
    }),
    time: p.number({
      default: 1.0,
      min: 0.15,
      max: 4.0,
      hardMin: 0.05,
      hardMax: 8.0,
      curve: "exp",
      animatable: false,
      doc: "エンベロープ時定数倍率（小さいほど攻撃的に張り付き、大きいほど自然）",
    }),
    upward: p.number({
      default: 0.75,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "上向き圧縮の強さ（静かな倍音・リバーブ尾・高域ディテールを引き上げる）",
    }),
    downward: p.number({
      default: 0.75,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "下向き圧縮の強さ（ピークを均一に押さえ込み音圧と一体感を作る）",
    }),
    inGain: p.number({
      default: 0,
      min: -18,
      max: 18,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      doc: "入力ドライブゲイン",
    }),
    lowGain: p.number({
      default: 1.5,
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
      default: 2.0,
      min: -18,
      max: 18,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      doc: "高域バンドの出力ゲイン（煌めき・抜け調整）",
    }),
    lowFreq: p.number({
      default: 140,
      min: 50,
      max: 600,
      hardMin: 30,
      hardMax: 1200,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "低域／中域のクロスオーバー周波数",
    }),
    highFreq: p.number({
      default: 2600,
      min: 900,
      max: 9000,
      hardMin: 500,
      hardMax: 14000,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "中域／高域のクロスオーバー周波数",
    }),
    outGain: p.number({
      default: -2.0,
      min: -24,
      max: 18,
      hardMin: -48,
      hardMax: 24,
      unit: "dB",
      doc: "出力トリムゲイン",
    }),
  },
  example: {
    depth: 0.62,
    time: 0.85,
    upward: 0.72,
    downward: 0.78,
    lowGain: 1.5,
    midGain: 0,
    highGain: 2.0,
    outGain: -2.5,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const depthStream = ctx.number("depth");
    const timeScale = clamp(ctx.number("time").first(), 0.05, 8.0);
    const upwardStream = ctx.number("upward");
    const downwardStream = ctx.number("downward");
    const inGainStream = ctx.number("inGain");
    const lowGainStream = ctx.number("lowGain");
    const midGainStream = ctx.number("midGain");
    const highGainStream = ctx.number("highGain");
    const outGainStream = ctx.number("outGain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const fLo = clamp(ctx.number("lowFreq").first(), 30, nyquist * 0.45);
    const fHi = clamp(Math.max(fLo * 1.8, ctx.number("highFreq").first()), fLo * 1.5, nyquist);
    const qButter = Math.SQRT1_2;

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

    const bandLow = new OttBand(sr, 0.014 * timeScale, 0.14 * timeScale);
    const bandMid = new OttBand(sr, 0.007 * timeScale, 0.095 * timeScale);
    const bandHigh = new OttBand(sr, 0.003 * timeScale, 0.06 * timeScale);

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    for (let i = 0; i < total; i++) {
      const gIn = dbToGain(inGainStream.at(i));
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;
      const inL = dryL * gIn;
      const inR = dryR * gIn;

      const lowL = lpLoL2.processSample(lpLoL1.processSample(inL));
      const mhL = hpLoL2.processSample(hpLoL1.processSample(inL));
      const midL = lpHiL2.processSample(lpHiL1.processSample(mhL));
      const highL = hpHiL2.processSample(hpHiL1.processSample(mhL));

      const lowR = lpLoR2.processSample(lpLoR1.processSample(inR));
      const mhR = hpLoR2.processSample(hpLoR1.processSample(inR));
      const midR = lpHiR2.processSample(lpHiR1.processSample(mhR));
      const highR = hpHiR2.processSample(hpHiR1.processSample(mhR));

      const up = clamp(upwardStream.at(i), 0, 2);
      const dn = clamp(downwardStream.at(i), 0, 2);

      // Xfer OTT 準拠の帯域別スレッショルド（低域は重く、中高域の微細ディテールを豊かに持ち上げる）
      const [oLowL, oLowR] = bandLow.process(lowL, lowR, -22, -14, up, dn);
      const [oMidL, oMidR] = bandMid.process(midL, midR, -24, -16, up, dn);
      const [oHighL, oHighR] = bandHigh.process(highL, highR, -26, -18, up, dn);

      const gLo = dbToGain(lowGainStream.at(i));
      const gMid = dbToGain(midGainStream.at(i));
      const gHi = dbToGain(highGainStream.at(i));
      const gOut = dbToGain(outGainStream.at(i));

      const wetL = Math.tanh((oLowL * gLo + oMidL * gMid + oHighL * gHi) * gOut * 0.85) / 0.85;
      const wetR = Math.tanh((oLowR * gLo + oMidR * gMid + oHighR * gHi) * gOut * 0.85) / 0.85;
      const d = clamp(depthStream.at(i), 0, 1);

      out.left[i] = dryL * (1 - d) + wetL * d;
      out.right[i] = dryR * (1 - d) + wetR * d;
    }

    return out;
  },
});
