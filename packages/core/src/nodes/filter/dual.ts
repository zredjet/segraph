// filter.dual — Serum 2 / Vital 流デュアル・モーフィングフィルタ（直列 / 並列 / 左右独立 Split L-R ＋ Link Offset）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const DUAL_FILTER_TYPES = [
  "lp24",
  "lp12",
  "hp24",
  "bp12",
  "notch",
  "peak",
  "comb_plus",
  "comb_minus",
  "formant",
  "phaser",
] as const;

export type DualFilterType = (typeof DUAL_FILTER_TYPES)[number];

function readDelay(buf: Float64Array, w: number, delaySamp: number): number {
  const len = buf.length;
  const d = clamp(delaySamp, 1, len - 2);
  let pos = w - d;
  if (pos < 0) pos += len;
  const i0 = Math.floor(pos) % len;
  const i1 = (i0 + 1) % len;
  const frac = pos - Math.floor(pos);
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

class FilterSlot {
  private readonly svf1 = new ZdfSvf();
  private readonly svf2 = new ZdfSvf();
  private readonly svf3 = new ZdfSvf();
  private readonly combBuf: Float64Array;
  private combW = 0;
  private combLp = 0;
  private readonly apZ = new Float64Array(6);
  private readonly apX = new Float64Array(6);
  private phFb = 0;

  constructor(sr: number) {
    this.combBuf = new Float64Array(Math.max(128, Math.ceil(sr / 18) + 8));
  }

  process(xIn: number, type: DualFilterType, freqHz: number, res: number, drive: number, sr: number): number {
    const drv = clamp(drive, 0, 1);
    const x = drv > 0.001 ? Math.tanh(xIn * (1 + drv * 4.5)) / Math.tanh(1 + drv * 4.5) : xIn;
    const f = clamp(freqHz, 22, sr * 0.44);
    const r = clamp(res, 0, 0.96);

    switch (type) {
      case "lp12":
        this.svf1.setParams("lowpass", f, 0.707 + r * 9.5, 0, sr);
        return this.svf1.processSample(x);
      case "lp24":
        this.svf1.setParams("lowpass", f, 0.707 + r * 7.5, 0, sr);
        this.svf2.setParams("lowpass", f, 0.707 + r * 2.5, 0, sr);
        return this.svf2.processSample(Math.tanh(this.svf1.processSample(x) * (1 + drv * 0.8)));
      case "hp24":
        this.svf1.setParams("highpass", f, 0.707 + r * 7.5, 0, sr);
        this.svf2.setParams("highpass", f, 0.707 + r * 2.0, 0, sr);
        return this.svf2.processSample(this.svf1.processSample(x));
      case "bp12":
        this.svf1.setParams("bandpass", f, 0.8 + r * 11, 0, sr);
        return this.svf1.processSample(x);
      case "notch":
        this.svf1.setParams("notch", f, 0.8 + r * 9, 0, sr);
        return this.svf1.processSample(x);
      case "peak":
        this.svf1.setParams("peak", f, 1.0 + r * 6, 4 + r * 14, sr);
        return this.svf1.processSample(x);
      case "comb_plus":
      case "comb_minus": {
        const sign = type === "comb_plus" ? 1 : -1;
        const del = readDelay(this.combBuf, this.combW, sr / f);
        this.combLp += (del - this.combLp) * 0.55;
        const w = Math.tanh(x + this.combLp * (0.18 + r * 0.76) * sign);
        this.combBuf[this.combW] = w;
        this.combW = (this.combW + 1) % this.combBuf.length;
        return w * 0.78;
      }
      case "formant": {
        const q = 2.8 + r * 9;
        const f1 = clamp(f * 0.65, 90, sr * 0.42);
        const f2 = clamp(f * 1.85, 220, sr * 0.43);
        const f3 = clamp(f * 3.15, 400, sr * 0.43);
        this.svf1.setParams("bandpass", f1, q, 0, sr);
        this.svf2.setParams("bandpass", f2, q, 0, sr);
        this.svf3.setParams("bandpass", f3, q * 0.9, 0, sr);
        return Math.tanh((this.svf1.processSample(x) + this.svf2.processSample(x) * 0.82 + this.svf3.processSample(x) * 0.45) * 1.4);
      }
      case "phaser": {
        const g = clamp((Math.tan((Math.PI * f) / sr) - 1) / (Math.tan((Math.PI * f) / sr) + 1), -0.98, 0.98);
        let y = Math.tanh(x - this.phFb * r * 0.78);
        for (let s = 0; s < 6; s++) {
          const outS = g * (y - this.apZ[s]!) + this.apX[s]!;
          this.apX[s] = y;
          this.apZ[s] = outS;
          y = outS;
        }
        this.phFb = y;
        return (x + y) * 0.62;
      }
    }
  }
}

export default defineNode({
  type: "filter.dual",
  summary:
    "Serum 2 / Vital 流デュアル・モーフィングフィルタ。2 基のフィルタ（LP/HP/BP/Notch/Comb/Formant/Phaser）を直列・並列・左右独立（Split L/R）で同時駆動し、linkOffset で連動スイープできる",
  inputs: {
    in: { doc: "デュアルフィルタを通す入力音声" },
  },
  params: {
    routing: p.enum({
      values: ["serial", "parallel", "split_lr"],
      default: "parallel",
      doc: "2 基のルーティング（serial=直列1→2, parallel=並列morphブレンド, split_lr=左chをF1・右chをF2で立体分離）",
    }),
    type1: p.enum({
      values: DUAL_FILTER_TYPES,
      default: "lp24",
      doc: "Filter 1 の種類",
    }),
    freq1: p.number({
      default: 680,
      min: 25,
      max: 12000,
      hardMin: 20,
      hardMax: 16000,
      unit: "Hz",
      curve: "exp",
      doc: "Filter 1 のカットオフ／共振周波数",
    }),
    res1: p.number({
      default: 0.45,
      min: 0,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.98,
      doc: "Filter 1 のレゾナンス",
    }),
    drive1: p.number({
      default: 0.2,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Filter 1 のドライブ",
    }),
    type2: p.enum({
      values: DUAL_FILTER_TYPES,
      default: "comb_plus",
      doc: "Filter 2 の種類",
    }),
    freq2: p.number({
      default: 1400,
      min: 25,
      max: 12000,
      hardMin: 20,
      hardMax: 16000,
      unit: "Hz",
      curve: "exp",
      doc: "Filter 2 のカットオフ／共振周波数（linkOffset が 0 以外のときは freq1 に連動）",
    }),
    res2: p.number({
      default: 0.55,
      min: 0,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.98,
      doc: "Filter 2 のレゾナンス",
    }),
    drive2: p.number({
      default: 0.18,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Filter 2 のドライブ",
    }),
    linkOffset: p.number({
      default: 0,
      min: -36,
      max: 36,
      hardMin: -48,
      hardMax: 48,
      unit: "st",
      doc: "0 以外のとき Filter 2 を freq1 + linkOffset 半音へ自動連動（1 つの変調で 2 基同時スイープ）",
    }),
    morph: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Filter 1 ↔ Filter 2 のモーフィング比率（parallel=F1→F2クロスフェード, serial=F1→直列F2, split_lr=左右分離度）",
    }),
    wet: p.number({
      default: 0.9,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "エフェクト全体のウェット比率",
    }),
  },
  example: {
    routing: "parallel",
    type1: "lp24",
    freq1: { from: 280, to: 3200, start: 0, end: 0.45, ease: "outExpo", curve: "exp" },
    res1: 0.48,
    type2: "formant",
    freq2: 900,
    res2: 0.62,
    linkOffset: 7,
    morph: { from: 0.15, to: 0.85, start: 0, end: 0.5, ease: "inOutQuad" },
    wet: 0.88,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const routing = ctx.enum("routing");
    const type1 = ctx.enum("type1") as DualFilterType;
    const type2 = ctx.enum("type2") as DualFilterType;
    const freq1Stream = ctx.number("freq1");
    const res1Stream = ctx.number("res1");
    const drive1Stream = ctx.number("drive1");
    const freq2Stream = ctx.number("freq2");
    const res2Stream = ctx.number("res2");
    const drive2Stream = ctx.number("drive2");
    const linkStream = ctx.number("linkOffset");
    const morphStream = ctx.number("morph");
    const wetStream = ctx.number("wet");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const f1L = new FilterSlot(sr);
    const f1R = new FilterSlot(sr);
    const f2L = new FilterSlot(sr);
    const f2R = new FilterSlot(sr);

    for (let i = 0; i < total; i++) {
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;

      const f1 = clamp(freq1Stream.at(i), 20, sr * 0.44);
      const r1 = clamp(res1Stream.at(i), 0, 0.98);
      const d1 = clamp(drive1Stream.at(i), 0, 1);

      const linkSt = clamp(linkStream.at(i), -48, 48);
      const f2 = Math.abs(linkSt) > 0.001 ? clamp(f1 * Math.pow(2, linkSt / 12), 20, sr * 0.44) : clamp(freq2Stream.at(i), 20, sr * 0.44);
      const r2 = clamp(res2Stream.at(i), 0, 0.98);
      const d2 = clamp(drive2Stream.at(i), 0, 1);
      const m = clamp(morphStream.at(i), 0, 1);

      let wL = 0;
      let wR = 0;

      if (routing === "serial") {
        const s1L = f1L.process(dryL, type1, f1, r1, d1, sr);
        const s1R = f1R.process(dryR, type1, f1, r1, d1, sr);
        const s2L = f2L.process(s1L, type2, f2, r2, d2, sr);
        const s2R = f2R.process(s1R, type2, f2, r2, d2, sr);
        wL = s1L * (1 - m) + s2L * m;
        wR = s1R * (1 - m) + s2R * m;
      } else if (routing === "split_lr") {
        const s1L = f1L.process(dryL, type1, f1, r1, d1, sr);
        const s2R = f2R.process(dryR, type2, f2, r2, d2, sr);
        const s1R = f1R.process(dryR, type1, f1, r1, d1, sr);
        const s2L = f2L.process(dryL, type2, f2, r2, d2, sr);
        // morph=0 で中央ブレンド、morph=1 で左=F1・右=F2 に完全立体分離
        const midL = 0.5 * (s1L + s2L);
        const midR = 0.5 * (s1R + s2R);
        wL = midL * (1 - m) + s1L * m;
        wR = midR * (1 - m) + s2R * m;
      } else {
        const s1L = f1L.process(dryL, type1, f1, r1, d1, sr);
        const s1R = f1R.process(dryR, type1, f1, r1, d1, sr);
        const s2L = f2L.process(dryL, type2, f2, r2, d2, sr);
        const s2R = f2R.process(dryR, type2, f2, r2, d2, sr);
        wL = s1L * (1 - m) + s2L * m;
        wR = s1R * (1 - m) + s2R * m;
      }

      const wet = clamp(wetStream.at(i), 0, 1);
      out.left[i] = dryL * (1 - wet) + wL * wet;
      out.right[i] = dryR * (1 - wet) + wR * wet;
    }

    return out;
  },
});

/** GUI フィルタ特性ビューア用の軽量・決定的な周波数振幅（dB）評価関数（20Hz〜16kHz 対数軸）。 */
export function evalSingleFilterMagDb(type: string, freqHz: number, cutoffHz: number, res: number): number {
  const f = Math.max(20, freqHz);
  const fc = clamp(cutoffHz, 20, 16000);
  const r = clamp(res, 0, 0.98);
  const q = 0.707 + r * 9.0;
  const w = f / fc;
  const w2 = w * w;

  switch (type) {
    case "lp12":
    case "french_lp": {
      const denom = Math.sqrt((1 - w2) * (1 - w2) + (w / q) * (w / q));
      return clamp(20 * Math.log10(1 / Math.max(1e-5, denom)), -30, 18);
    }
    case "lp24": {
      const denom = Math.sqrt((1 - w2) * (1 - w2) + (w / (0.707 + r * 4.5)) * (w / (0.707 + r * 4.5)));
      return clamp(40 * Math.log10(1 / Math.max(1e-5, denom)), -30, 18);
    }
    case "hp12": {
      const denom = Math.sqrt((1 - w2) * (1 - w2) + (w / q) * (w / q));
      return clamp(20 * Math.log10(w2 / Math.max(1e-5, denom)), -30, 18);
    }
    case "hp24": {
      const denom = Math.sqrt((1 - w2) * (1 - w2) + (w / (0.707 + r * 4.5)) * (w / (0.707 + r * 4.5)));
      return clamp(40 * Math.log10(w2 / Math.max(1e-5, denom)), -30, 18);
    }
    case "bp12": {
      const denom = Math.sqrt((1 - w2) * (1 - w2) + (w / q) * (w / q));
      return clamp(20 * Math.log10((w / q) / Math.max(1e-5, denom)) + r * 6, -30, 18);
    }
    case "notch": {
      const num = Math.abs(1 - w2);
      const denom = Math.sqrt((1 - w2) * (1 - w2) + (w / q) * (w / q));
      return clamp(20 * Math.log10(Math.max(1e-4, num) / Math.max(1e-5, denom)), -30, 18);
    }
    case "peak": {
      const boost = 4 + r * 14;
      const dist = Math.log2(w);
      return clamp(boost * Math.exp(-dist * dist * (2.5 + r * 8)), -30, 18);
    }
    case "comb_plus":
    case "flange_plus": {
      const c = Math.cos((Math.PI * 2 * f) / fc);
      const fb = 0.25 + r * 0.65;
      const mag = 1 / Math.sqrt(Math.max(0.04, 1 + fb * fb - 2 * fb * c));
      return clamp(20 * Math.log10(mag) - 3, -30, 18);
    }
    case "comb_minus":
    case "flange_minus": {
      const c = Math.cos((Math.PI * 2 * f) / fc);
      const fb = 0.25 + r * 0.65;
      const mag = 1 / Math.sqrt(Math.max(0.04, 1 + fb * fb + 2 * fb * c));
      return clamp(20 * Math.log10(mag) - 3, -30, 18);
    }
    case "formant":
    case "vowel_morph": {
      const f1 = fc * 0.42;
      const f2 = fc * 1.15;
      const f3 = fc * 2.45;
      const d1 = Math.log2(f / Math.max(30, f1));
      const d2 = Math.log2(f / Math.max(60, f2));
      const d3 = Math.log2(f / Math.max(120, f3));
      const bw = 4 + r * 14;
      const peak =
        Math.exp(-d1 * d1 * bw) + 0.85 * Math.exp(-d2 * d2 * bw) + 0.5 * Math.exp(-d3 * d3 * bw);
      return clamp(-16 + peak * (14 + r * 12), -30, 18);
    }
    case "phaser":
    case "phaser_24": {
      const logSpan = Math.log2(f / fc);
      const notch = Math.cos(logSpan * Math.PI * (type === "phaser_24" ? 3.2 : 2.0));
      return clamp(-4 - (1 - notch) * (4 + r * 9), -30, 18);
    }
    case "reverb_filter":
    case "allpass_disp":
    case "ring_mod": {
      const dist = Math.log2(w);
      const ripple = Math.sin(dist * Math.PI * 4) * (2 + r * 5);
      return clamp(ripple + (4 + r * 6) * Math.exp(-dist * dist * 3) - 2, -30, 18);
    }
    default:
      return 0;
  }
}

export interface FilterResponsePreview {
  readonly freqs: number[];
  readonly curve1: number[];
  readonly curve2?: number[];
  readonly combined: number[];
}

export function sampleDualFilterResponse(
  opts: {
    routing: string;
    type1: string;
    freq1: number;
    res1: number;
    type2?: string;
    freq2?: number;
    res2?: number;
    linkOffset?: number;
    morph?: number;
  },
  points = 72,
): FilterResponsePreview {
  const n = Math.max(16, points);
  const fMin = 25;
  const fMax = 16000;
  const logMin = Math.log(fMin);
  const logMax = Math.log(fMax);

  const freqs: number[] = [];
  const curve1: number[] = [];
  const curve2: number[] = [];
  const combined: number[] = [];

  const hasSecond = typeof opts.type2 === "string";
  const linkSt = opts.linkOffset ?? 0;
  const f2 =
    hasSecond && Math.abs(linkSt) > 0.001
      ? clamp(opts.freq1 * Math.pow(2, linkSt / 12), 20, 16000)
      : (opts.freq2 ?? 1400);
  const m = clamp(opts.morph ?? 0.5, 0, 1);

  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    const hz = Math.exp(logMin + u * (logMax - logMin));
    freqs.push(hz);
    const db1 = evalSingleFilterMagDb(opts.type1, hz, opts.freq1, opts.res1);
    curve1.push(db1);
    if (!hasSecond) {
      combined.push(db1);
    } else {
      const db2 = evalSingleFilterMagDb(opts.type2!, hz, f2, opts.res2 ?? 0.5);
      curve2.push(db2);
      if (opts.routing === "serial") {
        combined.push(clamp(db1 + db2 * m, -30, 18));
      } else {
        const g1 = Math.pow(10, db1 / 20);
        const g2 = Math.pow(10, db2 / 20);
        const mixG = g1 * (1 - m) + g2 * m;
        combined.push(clamp(20 * Math.log10(Math.max(1e-5, mixG)), -30, 18));
      }
    }
  }

  return hasSecond ? { freqs, curve1, curve2, combined } : { freqs, curve1, combined };
}
