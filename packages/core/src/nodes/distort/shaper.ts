// distort.shaper — Serum Distortion 流 10 種マルチウェーブシェイパー＋Pre/Post 連動共鳴フィルタ。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf, type FilterMode } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const SHAPER_MODES = [
  "tube",
  "soft_clip",
  "hard_clip",
  "linear_fold",
  "sine_fold",
  "zero_square",
  "downsample",
  "asym_bias",
  "diode_rect",
  "stomp_fuzz",
] as const;

export type ShaperMode = (typeof SHAPER_MODES)[number];

export const SHAPER_FILTER_POS = ["off", "pre", "post"] as const;
export type ShaperFilterPos = (typeof SHAPER_FILTER_POS)[number];

export const SHAPER_FILTER_MODES = ["lowpass", "bandpass", "highpass"] as const;
export type ShaperFilterMode = (typeof SHAPER_FILTER_MODES)[number];

/** 1 サンプルの非線形ウェーブシェイパー伝達関数（GUI の伝達曲線ビューアとも完全共有）。 */
export function evalShaperTransfer(mode: ShaperMode, x: number, drive: number, asym: number): number {
  const d = clamp(drive, 1, 24);
  const a = clamp(asym, -1, 1);
  const biased = x * d + a * 0.65;

  switch (mode) {
    case "tube": {
      const y = biased >= 0 ? Math.tanh(biased) : Math.tanh(biased * 0.72) * 1.08;
      return y - Math.tanh(a * 0.65) * 0.5;
    }
    case "soft_clip":
      return (2 / Math.PI) * Math.atan(biased * 1.4);
    case "hard_clip":
      return clamp(biased, -1, 1);
    case "linear_fold": {
      // 三角波折り返し（Serums Linear Fold）
      const t = (biased + 1) * 0.5;
      const frac = t - Math.floor(t);
      const tri = 1 - Math.abs(frac * 2 - 1) * 2;
      return clamp(tri, -1, 1);
    }
    case "sine_fold":
      return Math.sin(biased * Math.PI * 0.55);
    case "zero_square": {
      const s = Math.tanh(biased * 4.5);
      const sq = Math.sign(biased) * (1 - Math.exp(-Math.abs(biased) * 3.2));
      return clamp(0.35 * s + 0.65 * sq, -1, 1);
    }
    case "downsample": {
      // 伝達曲線プレビュー時は量子化ステップ表示
      const levels = Math.max(2, Math.round(16 / Math.sqrt(d)));
      return clamp(Math.round(Math.tanh(biased * 0.6) * levels) / levels, -1, 1);
    }
    case "asym_bias": {
      const pos = Math.tanh(biased * 1.35);
      const neg = biased / (1 + Math.abs(biased) * 0.55);
      return clamp(biased >= 0 ? pos : neg, -1, 1);
    }
    case "diode_rect": {
      // 半波・全波ハイブリッド整流（倍音オクターブ強調）
      const full = Math.abs(Math.tanh(biased)) * 1.4 - 0.55;
      const half = biased > 0 ? Math.tanh(biased * 1.2) : Math.tanh(biased * 0.18);
      return clamp(0.55 * half + 0.45 * full, -1, 1);
    }
    case "stomp_fuzz": {
      const g = Math.tanh(biased * 1.8);
      return clamp(g + 0.35 * Math.sin(g * Math.PI * 2.5) * (0.4 + Math.abs(a) * 0.6), -1, 1);
    }
  }
}

export default defineNode({
  type: "distort.shaper",
  summary:
    "Serum Distortion 流の 10 種マルチウェーブシェイパー＋Pre/Post 連動共鳴フィルタ。歪み前後のフィルタ彫刻でニューロベース・レーザー・金属咆哮・鋭い UI パンチを 1 スロットで作り込む",
  inputs: {
    in: { doc: "ウェーブシェイパーを通す入力音声" },
  },
  params: {
    mode: p.enum({
      values: SHAPER_MODES,
      default: "tube",
      doc: "歪み方式（tube/soft_clip/hard_clip/linear_fold/sine_fold/zero_square/downsample/asym_bias/diode_rect/stomp_fuzz）",
    }),
    drive: p.number({
      default: 4.5,
      min: 1,
      max: 24,
      hardMin: 1,
      hardMax: 48,
      curve: "exp",
      doc: "歪みドライブ倍率",
    }),
    asym: p.number({
      default: 0.15,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      doc: "非対称バイアス（偶数次倍音の押し出し）",
    }),
    filterPos: p.enum({
      values: SHAPER_FILTER_POS,
      default: "post",
      doc: "内蔵フィルタ挿入位置（off=なし, pre=歪み前彫刻, post=歪み後の倍音整形）",
    }),
    filterMode: p.enum({
      values: SHAPER_FILTER_MODES,
      default: "lowpass",
      doc: "内蔵フィルタ特性（lowpass/bandpass/highpass）",
    }),
    filterFreq: p.number({
      default: 3200,
      min: 40,
      max: 16000,
      hardMin: 25,
      hardMax: 20000,
      unit: "Hz",
      curve: "exp",
      doc: "内蔵 Pre/Post フィルタのカットオフ周波数",
    }),
    filterQ: p.number({
      default: 1.2,
      min: 0.4,
      max: 12,
      hardMin: 0.3,
      hardMax: 18,
      curve: "exp",
      doc: "内蔵フィルタのレゾナンス Q",
    }),
    outGain: p.number({
      default: 0,
      min: -24,
      max: 12,
      hardMin: -48,
      hardMax: 24,
      unit: "dB",
      doc: "出力補正ゲイン",
    }),
    wet: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ドライ／ウェット比率",
    }),
  },
  example: {
    mode: "linear_fold",
    drive: 6.5,
    asym: 0.25,
    filterPos: "post",
    filterMode: "lowpass",
    filterFreq: { from: 5400, to: 1100, start: 0, end: 0.45, ease: "outExpo", curve: "exp" },
    filterQ: 2.2,
    wet: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode") as ShaperMode;
    const driveStream = ctx.number("drive");
    const asymStream = ctx.number("asym");
    const filterPos = ctx.enum("filterPos") as ShaperFilterPos;
    const filterMode = ctx.enum("filterMode") as ShaperFilterMode;
    const freqStream = ctx.number("filterFreq");
    const qStream = ctx.number("filterQ");
    const gainStream = ctx.number("outGain");
    const wetStream = ctx.number("wet");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const svfL = new ZdfSvf();
    const svfR = new ZdfSvf();
    const dcL = new DcBlocker(sr, 24);
    const dcR = new DcBlocker(sr, 24);

    let holdL = 0;
    let holdR = 0;
    let holdAcc = 0;

    for (let i = 0; i < total; i++) {
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;
      const drive = clamp(driveStream.at(i), 1, 48);
      const asym = clamp(asymStream.at(i), -1, 1);
      const wet = clamp(wetStream.at(i), 0, 1);
      const outG = dbToGain(gainStream.at(i));

      if (filterPos !== "off") {
        const f = clamp(freqStream.at(i), 25, sr * 0.44);
        const q = clamp(qStream.at(i), 0.3, 18);
        svfL.setParams(filterMode as FilterMode, f, q, 0, sr);
        svfR.setParams(filterMode as FilterMode, f, q, 0, sr);
      }

      let xL = dryL;
      let xR = dryR;
      if (filterPos === "pre") {
        xL = svfL.processSample(xL);
        xR = svfR.processSample(xR);
      }

      let yL: number;
      let yR: number;
      if (mode === "downsample") {
        const dsFactor = Math.max(1, 1 + (drive - 1) * 1.45);
        holdAcc += 1;
        if (holdAcc >= dsFactor) {
          holdAcc -= dsFactor;
          holdL = Math.tanh((xL * (1 + drive * 0.15) + asym * 0.3) * 1.15);
          holdR = Math.tanh((xR * (1 + drive * 0.15) + asym * 0.3) * 1.15);
        }
        yL = holdL;
        yR = holdR;
      } else {
        yL = evalShaperTransfer(mode, xL, drive, asym);
        yR = evalShaperTransfer(mode, xR, drive, asym);
      }

      // 非対称バイアス・整流による DC オフセットを自動除去（t=0 が無音入力なら静止バイアスを事前プリセットして起動クリックを防ぐ）
      if (i === 0 && mode !== "downsample" && Math.abs(dryL) < 1e-12 && Math.abs(dryR) < 1e-12) {
        dcL.prime(yL);
        dcR.prime(yR);
      }
      yL = dcL.processSample(yL);
      yR = dcR.processSample(yR);

      if (filterPos === "post") {
        yL = svfL.processSample(yL);
        yR = svfR.processSample(yR);
      }

      // ドライブ量による極端な音量段差を穏やかに自動補正
      const autoComp = 1 / Math.pow(Math.max(1, drive), 0.16);
      const mixL = dryL * (1 - wet) + yL * autoComp * wet;
      const mixR = dryR * (1 - wet) + yR * autoComp * wet;

      out.left[i] = clamp(mixL * outG, -2.5, 2.5);
      out.right[i] = clamp(mixR * outG, -2.5, 2.5);
    }

    return out;
  },
});
