// spectral.gate — STFT ビン単位のスペクトルゲート／反転ノイズ抽出／クリスタル倍音分解ノード。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { defineNode, p } from "../define";

function processGateChannel(
  input: Float64Array,
  n: number,
  win: Float64Array,
  mode: string,
  threshAt: (idx: number) => number,
  ratioAt: (idx: number) => number,
  smooth: number,
): Float64Array {
  const total = input.length;
  const out = new Float64Array(total);
  const weightSum = new Float64Array(total);
  const half = n >> 1;
  const hop = n >> 2;

  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const maskState = new Float64Array(half + 1);
  maskState.fill(1);
  const mags = new Float64Array(half + 1);

  for (let start = 0; start < total; start += hop) {
    re.fill(0);
    im.fill(0);
    let energy = 0;
    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const s = input[idx]! * win[j]!;
        re[j] = s;
        energy += s * s;
      }
    }

    if (energy < 1e-12) {
      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx < total) weightSum[idx] = weightSum[idx]! + win[j]! * win[j]!;
      }
      continue;
    }

    fftInPlace(re, im);

    let maxMag = 1e-12;
    for (let k = 0; k <= half; k++) {
      const mg = Math.hypot(re[k]!, im[k]!);
      mags[k] = mg;
      if (mg > maxMag) maxMag = mg;
    }

    const centerIdx = Math.min(total - 1, start + half);
    const threshRel = dbToGain(clamp(threshAt(centerIdx), -80, 0));
    const ratio = clamp(ratioAt(centerIdx), 0, 1);
    const threshMag = maxMag * threshRel;
    const minGain = 1 - ratio;

    for (let k = 0; k <= half; k++) {
      const mg = mags[k]!;
      const rel = mg / Math.max(1e-12, threshMag);
      let targetGain: number;

      if (mode === "invert") {
        // 強い倍音ピークを落とし、閾値以下のノイズ／空気成分だけ残す
        const pass = 1 / (1 + Math.pow(rel, 3.0));
        targetGain = minGain + (1 - minGain) * pass;
      } else if (mode === "crystal") {
        // 際立つ上位ピークを 1.25x 強調し、周囲を鋭く切り抜く
        const pass = Math.pow(rel, 4.0) / (1 + Math.pow(rel, 4.0));
        targetGain = minGain + (1.25 - minGain) * pass;
      } else {
        // gate: 閾値以上の主要倍音を通し、閾値未満を滑らかにカット
        const pass = Math.pow(rel, 3.2) / (1 + Math.pow(rel, 3.2));
        targetGain = minGain + (1 - minGain) * pass;
      }

      const smoothed = maskState[k]! * smooth + targetGain * (1 - smooth);
      maskState[k] = smoothed;

      re[k] = re[k]! * smoothed;
      im[k] = im[k]! * smoothed;
      if (k > 0 && k < half) {
        re[n - k] = re[k]!;
        im[n - k] = -im[k]!;
      }
    }

    ifftInPlace(re, im);

    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const w = win[j]!;
        out[idx] = out[idx]! + re[j]! * w;
        weightSum[idx] = weightSum[idx]! + w * w;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    const ws = weightSum[i]!;
    if (ws > 1e-6) out[i] = out[i]! / ws;
  }
  return out;
}

export default defineNode({
  type: "spectral.gate",
  summary: "STFT 周波数ビン単位で強い倍音だけ抜き出す・逆にノイズ成分だけ抽出するスペクトルゲート（クリスタル分解・電脳グリッチ用）",
  inputs: {
    in: { doc: "スペクトルゲートを掛ける入力音声" },
  },
  params: {
    mode: p.enum({
      values: ["gate", "invert", "crystal"],
      default: "gate",
      doc: "処理モード（gate=主要倍音のみ残す, invert=強い倍音を抜いてノイズ成分だけ抽出, crystal=上位ピーク強調＋鋭い切抜き）",
    }),
    threshold: p.number({
      default: -26,
      min: -60,
      max: -4,
      hardMin: -80,
      hardMax: 0,
      unit: "dB",
      doc: "フレーム最大ピークに対する相対閾値（上げるほど上位の鋭い倍音だけ残る）",
    }),
    ratio: p.number({
      default: 0.92,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "閾値外ビンの減衰深さ（1.0 で完全カット）",
    }),
    fftSize: p.enum({
      values: ["512", "1024", "2048"],
      default: "1024",
      doc: "分析に使う FFT サイズ",
    }),
    smooth: p.number({
      default: 0.35,
      min: 0,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.98,
      animatable: false,
      doc: "時間方向のマスク平滑化（大きいほど滑らか、0 で粒状電脳グリッチ）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と処理後の混合比",
    }),
  },
  example: {
    mode: "crystal",
    threshold: -22,
    ratio: 0.95,
    fftSize: "1024",
    smooth: 0.3,
    mix: 1.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode");
    const threshStream = ctx.number("threshold");
    const ratioStream = ctx.number("ratio");
    const fftSize = Number(ctx.enum("fftSize")) || 1024;
    const smooth = clamp(ctx.number("smooth").first(), 0, 0.98);
    const mixStream = ctx.number("mix");

    const win = hannWindow(fftSize);
    const wetL = processGateChannel(src.left, fftSize, win, mode, (i) => threshStream.at(i), (i) => ratioStream.at(i), smooth);
    const wetR = processGateChannel(src.right, fftSize, win, mode, (i) => threshStream.at(i), (i) => ratioStream.at(i), smooth);

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    for (let i = 0; i < total; i++) {
      const mix = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - mix) + wetL[i]! * mix;
      out.right[i] = src.right[i]! * (1 - mix) + wetR[i]! * mix;
    }

    return out;
  },
});
