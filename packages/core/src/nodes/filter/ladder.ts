// filter.ladder — 2x オーバーサンプリング非線形 4 段トランジスタラダーフィルタ＆自己発振（Moog / TB-303 級アナログ質感）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

class NonlinearLadder {
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;
  private s4 = 0;
  private prevX = 0;

  process(x: number, g: number, resK: number, driveAmt: number, bassComp: number, mode: string): number {
    // 2x オーバーサンプリング（線形補間サブステップ）で高周波安定性と自己発振精度を確保
    const mid = 0.5 * (this.prevX + x);
    this.prevX = x;
    this.step(mid, g, resK, driveAmt, bassComp);
    return this.step(x, g, resK, driveAmt, bassComp, mode);
  }

  private step(x: number, g: number, resK: number, driveAmt: number, bassComp: number, mode?: string): number {
    const preDrive = 1 + driveAmt * 2.8;
    const invDrive = 1 / Math.tanh(preDrive);
    const drivenIn = Math.tanh(x * preDrive) * invDrive;

    // 高レゾナンス時の低域痩せ補償付きフィードバック
    const fb = resK * (this.s4 - bassComp * 0.48 * drivenIn);
    const u = Math.tanh(drivenIn - fb);

    // 4 段非線形 tanh カスケード（Huovilainen 近似）
    const t0 = Math.tanh(u);
    const t1 = Math.tanh(this.s1);
    const t2 = Math.tanh(this.s2);
    const t3 = Math.tanh(this.s3);
    const t4 = Math.tanh(this.s4);

    this.s1 += g * (t0 - t1);
    this.s2 += g * (t1 - t2);
    this.s3 += g * (t2 - t3);
    this.s4 += g * (t3 - t4);

    if (!mode) return 0;
    switch (mode) {
      case "lp12":
        return this.s2;
      case "bp12":
        return 2.0 * (this.s2 - this.s3);
      case "hp24":
        return u - 4 * this.s1 + 6 * this.s2 - 4 * this.s3 + this.s4;
      default:
        // lp24
        return this.s4;
    }
  }
}

export default defineNode({
  type: "filter.ladder",
  summary: "4 段非線形 tanh カスケードによる温かく太いアナログ・ラダーフィルタ（高レゾナンス自己発振・低域補償・2x オーバーサンプリング）",
  inputs: {
    in: { doc: "ラダーフィルタを通す入力音声" },
  },
  params: {
    mode: p.enum({
      values: ["lp24", "lp12", "bp12", "hp24"],
      default: "lp24",
      doc: "フィルタ出力タップ（lp24=王道24dBローパス, lp12=12dB, bp12=バンドパス, hp24=24dBハイパス）",
    }),
    freq: p.number({
      default: 1200,
      min: 30,
      max: 16000,
      hardMin: 18,
      hardMax: 20000,
      unit: "Hz",
      curve: "exp",
      doc: "カットオフ周波数（高速スイープや mod 変調でも安定）",
    }),
    resonance: p.number({
      default: 0.45,
      min: 0,
      max: 1.15,
      hardMin: 0,
      hardMax: 1.35,
      doc: "レゾナンスの強さ（0.98 以上でアナログ自己発振に入る）",
    }),
    drive: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "段間トランジスタ飽和ドライブ（太さと倍音を増す）",
    }),
    bassComp: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "レゾナンス上昇時の低域痩せ補償",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とフィルタ出力の混合比",
    }),
  },
  example: {
    mode: "lp24",
    freq: { from: 4200, to: 180, start: 0, end: 0.45, ease: "outExpo", curve: "exp" },
    resonance: 0.82,
    drive: 0.55,
    bassComp: 0.5,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode");
    const freqStream = ctx.number("freq");
    const resStream = ctx.number("resonance");
    const driveStream = ctx.number("drive");
    const bassComp = clamp(ctx.number("bassComp").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const osSr = sr * 2;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const ladL = new NonlinearLadder();
    const ladR = new NonlinearLadder();

    let g = 0.1;
    let resK = 0;

    for (let i = 0; i < total; i++) {
      if (i % 8 === 0) {
        const f = clamp(freqStream.at(i), 18, nyquist);
        const w = (2 * Math.PI * f) / osSr;
        // 周波数補正付き 1 次係数（高域でのカットオフ垂れを抑制）
        g = clamp(1 - Math.exp(-w * (1 + 0.12 * w)), 1e-4, 0.92);
        const res = clamp(resStream.at(i), 0, 1.35);
        // 高域付近の自己発振ゲイン低下を緩やかに補正しつつ発散防止
        resK = clamp(res * 3.96 * (1 + 0.14 * g), 0, 5.2);
      }

      const drive = clamp(driveStream.at(i), 0, 1.5);
      const mix = clamp(mixStream.at(i), 0, 1);
      const inL = src.left[i]!;
      const inR = src.right[i]!;

      const yL = ladL.process(inL, g, resK, drive, bassComp, mode);
      const yR = ladR.process(inR, g, resK, drive, bassComp, mode);

      out.left[i] = inL * (1 - mix) + yL * mix;
      out.right[i] = inR * (1 - mix) + yR * mix;
    }

    return out;
  },
});
