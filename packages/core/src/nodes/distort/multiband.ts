// distort.multiband — 4 次 Linkwitz-Riley 3 バンド独立サチュレーション＆ウェーブシェイパー（低域の濁り・高域の耳障りを防ぐ AAA 歪み）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function shapeSample(x: number, mode: string, driveDb: number): number {
  if (mode === "clean" || driveDb <= 0.01) return x;
  const g = dbToGain(driveDb);
  const comp = 1 / Math.pow(g, 0.42);
  const d = x * g;

  switch (mode) {
    case "tube": {
      // 非対称 2 次倍音（偶数倍音の温かさ）
      const biased = d + 0.14 * Math.tanh(d);
      return (Math.tanh(biased) - Math.tanh(0.14 * Math.tanh(0))) * comp;
    }
    case "hard": {
      // 鋭いソフトニー・ハードクリップ
      const a = Math.abs(d);
      const y = a <= 0.6 ? d : Math.sign(d) * (0.6 + 0.4 * Math.tanh((a - 0.6) * 3.5));
      return y * comp;
    }
    case "fold": {
      // 金属的ウェーブフォールディング
      return Math.sin(Math.tanh(d * 0.55) * Math.PI * 1.45) * comp;
    }
    default:
      // soft
      return Math.tanh(d) * comp;
  }
}

class BandSplitter3 {
  private readonly lo1 = new ZdfSvf();
  private readonly lo2 = new ZdfSvf();
  private readonly hi1 = new ZdfSvf();
  private readonly hi2 = new ZdfSvf();
  private readonly midLo1 = new ZdfSvf();
  private readonly midLo2 = new ZdfSvf();
  private readonly highHi1 = new ZdfSvf();
  private readonly highHi2 = new ZdfSvf();
  private apB0 = 1;
  private apB1 = 0;
  private apZ1 = 0;
  private apZ2 = 0;

  configure(lowFreq: number, highFreq: number, sr: number): void {
    const q = Math.SQRT1_2;
    this.lo1.setParams("lowpass", lowFreq, q, 0, sr);
    this.lo2.setParams("lowpass", lowFreq, q, 0, sr);
    this.hi1.setParams("highpass", lowFreq, q, 0, sr);
    this.hi2.setParams("highpass", lowFreq, q, 0, sr);

    this.midLo1.setParams("lowpass", highFreq, q, 0, sr);
    this.midLo2.setParams("lowpass", highFreq, q, 0, sr);
    this.highHi1.setParams("highpass", highFreq, q, 0, sr);
    this.highHi2.setParams("highpass", highFreq, q, 0, sr);

    // Low バンドの位相を高域クロスオーバーに揃える 2 次オールパス（LR4 の和が完全フラットになる）
    const w0 = (2 * Math.PI * highFreq) / sr;
    const alpha = Math.sin(w0) / (2 * q);
    const invA0 = 1 / (1 + alpha);
    this.apB0 = (1 - alpha) * invA0;
    this.apB1 = (-2 * Math.cos(w0)) * invA0;
  }

  split(x: number): [number, number, number] {
    const rawLow = this.lo2.processSample(this.lo1.processSample(x));
    const low = this.apB0 * rawLow + this.apZ1;
    this.apZ1 = this.apB1 * rawLow - this.apB1 * low + this.apZ2;
    this.apZ2 = rawLow - this.apB0 * low;

    const upper = this.hi2.processSample(this.hi1.processSample(x));
    const mid = this.midLo2.processSample(this.midLo1.processSample(upper));
    const high = this.highHi2.processSample(this.highHi1.processSample(upper));
    return [low, mid, high];
  }
}

export default defineNode({
  type: "distort.multiband",
  summary: "4 次 LR4 クロスオーバーで Low / Mid / High を独立に歪ませ、低域の濁りと高域の耳障りを防ぎながら AAA 級の迫力を作るマルチバンド歪み",
  inputs: {
    in: { doc: "マルチバンド歪みを掛ける入力音声" },
  },
  params: {
    lowFreq: p.number({
      default: 220,
      min: 60,
      max: 800,
      hardMin: 40,
      hardMax: 2000,
      unit: "Hz",
      animatable: false,
      doc: "Low / Mid のクロスオーバー周波数",
    }),
    highFreq: p.number({
      default: 2800,
      min: 800,
      max: 9000,
      hardMin: 400,
      hardMax: 14000,
      unit: "Hz",
      animatable: false,
      doc: "Mid / High のクロスオーバー周波数",
    }),
    lowMode: p.enum({
      values: ["clean", "tube", "soft", "hard", "fold"],
      default: "tube",
      doc: "Low 帯域の歪み種別（clean や tube で濁らず太い低域を保つ）",
    }),
    midMode: p.enum({
      values: ["clean", "tube", "soft", "hard", "fold"],
      default: "hard",
      doc: "Mid 帯域の歪み種別（hard / fold でバイト感と迫力を出す）",
    }),
    highMode: p.enum({
      values: ["clean", "tube", "soft", "hard", "fold"],
      default: "soft",
      doc: "High 帯域の歪み種別（soft / clean で耳障りなジャリつきを防ぐ）",
    }),
    lowDrive: p.number({
      default: 4,
      min: 0,
      max: 24,
      hardMin: 0,
      hardMax: 36,
      unit: "dB",
      doc: "Low 帯域のドライブ量",
    }),
    midDrive: p.number({
      default: 10,
      min: 0,
      max: 24,
      hardMin: 0,
      hardMax: 36,
      unit: "dB",
      doc: "Mid 帯域のドライブ量",
    }),
    highDrive: p.number({
      default: 5,
      min: 0,
      max: 24,
      hardMin: 0,
      hardMax: 36,
      unit: "dB",
      doc: "High 帯域のドライブ量",
    }),
    lowGain: p.number({
      default: 0,
      min: -18,
      max: 12,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "Low 帯域の出力ゲイン",
    }),
    midGain: p.number({
      default: 0,
      min: -18,
      max: 12,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "Mid 帯域の出力ゲイン",
    }),
    highGain: p.number({
      default: 0,
      min: -18,
      max: 12,
      hardMin: -36,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "High 帯域の出力ゲイン",
    }),
    mix: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とマルチバンド歪みの混合比",
    }),
  },
  example: {
    lowFreq: 210,
    highFreq: 3000,
    lowMode: "tube",
    midMode: "hard",
    highMode: "soft",
    lowDrive: 4,
    midDrive: 12,
    highDrive: 5,
    mix: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const lowFreq = clamp(ctx.number("lowFreq").first(), 40, Math.min(2000, nyquist * 0.5));
    const highFreq = clamp(ctx.number("highFreq").first(), Math.max(400, lowFreq * 1.5), nyquist);

    const lowMode = ctx.enum("lowMode");
    const midMode = ctx.enum("midMode");
    const highMode = ctx.enum("highMode");

    const lowDrive = ctx.number("lowDrive");
    const midDrive = ctx.number("midDrive");
    const highDrive = ctx.number("highDrive");

    const lowGain = dbToGain(ctx.number("lowGain").first());
    const midGain = dbToGain(ctx.number("midGain").first());
    const highGain = dbToGain(ctx.number("highGain").first());
    const mixStream = ctx.number("mix");

    const splitL = new BandSplitter3();
    const splitR = new BandSplitter3();
    splitL.configure(lowFreq, highFreq, sr);
    splitR.configure(lowFreq, highFreq, sr);

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const lDrv = clamp(lowDrive.at(i), 0, 36);
      const mDrv = clamp(midDrive.at(i), 0, 36);
      const hDrv = clamp(highDrive.at(i), 0, 36);
      const mix = clamp(mixStream.at(i), 0, 1);

      const [lL, mL, hL] = splitL.split(inL);
      const [lR, mR, hR] = splitR.split(inR);

      const wetL = dcL.processSample(
        shapeSample(lL, lowMode, lDrv) * lowGain +
        shapeSample(mL, midMode, mDrv) * midGain +
        shapeSample(hL, highMode, hDrv) * highGain,
      );
      const wetR = dcR.processSample(
        shapeSample(lR, lowMode, lDrv) * lowGain +
        shapeSample(mR, midMode, mDrv) * midGain +
        shapeSample(hR, highMode, hDrv) * highGain,
      );

      out.left[i] = inL * (1 - mix) + wetL * mix;
      out.right[i] = inR * (1 - mix) + wetR * mix;
    }

    return out;
  },
});
