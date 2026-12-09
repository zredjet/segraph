// pitch.freqshift — ヒルベルト解析信号による線形 Hz 周波数シフター（金属不協和・SF シールド・異次元ワープ・バーバーポール用）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

// Niemitalo 90度位相差 IIR オールパス対（20Hz〜20kHz で位相誤差 <0.7度）
const HILBERT_A = [0.6923878, 0.9360654322959, 0.988229522686, 0.9987488452737] as const;
const HILBERT_B = [0.4021921162426, 0.856171088242, 0.9722909545651, 0.9952884791278] as const;

class HilbertPair {
  private readonly ax1 = new Float64Array(4);
  private readonly ax2 = new Float64Array(4);
  private readonly ay1 = new Float64Array(4);
  private readonly ay2 = new Float64Array(4);
  private readonly bx1 = new Float64Array(4);
  private readonly bx2 = new Float64Array(4);
  private readonly by1 = new Float64Array(4);
  private readonly by2 = new Float64Array(4);
  private prevA = 0;

  process(x: number): [number, number] {
    // Olli Niemitalo 2次オールパス H(z) = (z^-2 - c) / (1 - c*z^-2)
    // y[n] = c * (y[n-2] - x[n]) + x[n-2]（極は実軸 ±sqrt(c)、20Hz〜20kHz で直交位相差 90度）
    let a = x;
    for (let s = 0; s < 4; s++) {
      const c = HILBERT_A[s]!;
      const y = c * (this.ay2[s]! - a) + this.ax2[s]!;
      this.ax2[s] = this.ax1[s]!;
      this.ax1[s] = a;
      this.ay2[s] = this.ay1[s]!;
      this.ay1[s] = y;
      a = y;
    }
    // ブランチ A に 1 サンプル遅延を加えて 90 度直交対を完成させる
    const outQ = this.prevA;
    this.prevA = a;

    let b = x;
    for (let s = 0; s < 4; s++) {
      const c = HILBERT_B[s]!;
      const y = c * (this.by2[s]! - b) + this.bx2[s]!;
      this.bx2[s] = this.bx1[s]!;
      this.bx1[s] = b;
      this.by2[s] = this.by1[s]!;
      this.by1[s] = y;
      b = y;
    }

    // Branch B が同相 (I)、Branch A + z^-1 が -90度直交 (Q)
    return [b, outQ];
  }
}

export default defineNode({
  type: "pitch.freqshift",
  summary: "倍音比を崩して全周波数成分を線形 Hz シフトする周波数シフター（SF シールド・ロボット声・不気味な金属・無限上昇用）",
  inputs: {
    in: { doc: "周波数シフトする入力音声" },
  },
  params: {
    shiftHz: p.number({
      default: 140,
      min: -2000,
      max: 2000,
      hardMin: -8000,
      hardMax: 8000,
      unit: "Hz",
      doc: "線形周波数シフト量（正で上方、負で下方。倍音比がずれて金属的・異質な質感になる）",
    }),
    sideband: p.enum({
      values: ["upper", "lower", "both"],
      default: "upper",
      doc: "出力側波帯（upper=+shiftHz, lower=-shiftHz, both=左に上・右に下を配置）",
    }),
    stereoOffset: p.number({
      default: 0,
      min: -200,
      max: 200,
      hardMin: -1000,
      hardMax: 1000,
      unit: "Hz",
      animatable: false,
      doc: "R チャンネルへの追加シフト差（2〜8Hz の微小差で立体的な螺旋うねりになる）",
    }),
    feedback: p.number({
      default: 0,
      min: -0.75,
      max: 0.75,
      hardMin: -0.88,
      hardMax: 0.88,
      doc: "帰還量（0 より大きいとシフトが連鎖し、無限上昇／下降するバーバーポール効果になる）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とシフト音の混合比",
    }),
  },
  example: {
    shiftHz: { from: 260, to: -180, start: 0, end: 0.55, ease: "inOutQuad" },
    sideband: "upper",
    stereoOffset: 4.5,
    feedback: 0.25,
    mix: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const shiftStream = ctx.number("shiftHz");
    const sideband = ctx.enum("sideband");
    const stereoOffset = ctx.number("stereoOffset").first();
    const fbStream = ctx.number("feedback");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const hilbertL = new HilbertPair();
    const hilbertR = new HilbertPair();
    const tau = Math.PI * 2;
    let phaseL = 0;
    let phaseR = 0;
    let fbL = 0;
    let fbR = 0;

    for (let i = 0; i < total; i++) {
      const hz = shiftStream.at(i);
      const fb = clamp(fbStream.at(i), -0.88, 0.88);
      const m = clamp(mixStream.at(i), 0, 1);

      const dryL = src.left[i]!;
      const dryR = src.right[i]!;

      const [iL, qL] = hilbertL.process(Math.tanh(dryL + fbL * fb));
      const [iR, qR] = hilbertR.process(Math.tanh(dryR + fbR * fb));

      const cL = Math.cos(phaseL);
      const sL = Math.sin(phaseL);
      const cR = Math.cos(phaseR);
      const sR = Math.sin(phaseR);

      let wetL: number;
      let wetR: number;
      if (sideband === "lower") {
        wetL = iL * cL + qL * sL;
        wetR = iR * cR + qR * sR;
      } else if (sideband === "both") {
        wetL = iL * cL - qL * sL;
        wetR = iR * cR + qR * sR;
      } else {
        wetL = iL * cL - qL * sL;
        wetR = iR * cR - qR * sR;
      }

      fbL = wetL;
      fbR = wetR;

      out.left[i] = dryL * (1 - m) + wetL * m;
      out.right[i] = dryR * (1 - m) + wetR * m;

      phaseL += (tau * hz) / sr;
      phaseR += (tau * (hz + stereoOffset)) / sr;
      if (phaseL > tau || phaseL < -tau) phaseL %= tau;
      if (phaseR > tau || phaseR < -tau) phaseR %= tau;
    }

    return out;
  },
});
