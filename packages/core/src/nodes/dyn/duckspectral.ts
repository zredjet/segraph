// dyn.duckspectral — STFT 帯域別サイドチェイン・スペクトルダッキング（Trackspacer 型：被る周波数ビンだけピンポイントに退かせる）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { defineNode, p } from "../define";

function duckChannel(
  input: Float64Array,
  scL: Float64Array,
  scR: Float64Array,
  n: number,
  win: Float64Array,
  amountAt: (idx: number) => number,
  minGain: number,
  lowBin: number,
  highBin: number,
  atkCoeff: number,
  relCoeff: number,
): Float64Array {
  const total = input.length;
  const out = new Float64Array(total);
  const weightSum = new Float64Array(total);
  const half = n >> 1;
  const hop = n >> 2;

  const reIn = new Float64Array(n);
  const imIn = new Float64Array(n);
  const reSc = new Float64Array(n);
  const imSc = new Float64Array(n);
  const scMag = new Float64Array(half + 1);
  const scEnv = new Float64Array(half + 1);

  for (let start = 0; start < total; start += hop) {
    reIn.fill(0);
    imIn.fill(0);
    reSc.fill(0);
    imSc.fill(0);

    let eIn = 0;
    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const w = win[j]!;
        const si = input[idx]! * w;
        const sc = 0.5 * (scL[idx]! + scR[idx]!) * w;
        reIn[j] = si;
        reSc[j] = sc;
        eIn += si * si;
      }
    }

    if (eIn < 1e-12) {
      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx < total) weightSum[idx] = weightSum[idx]! + win[j]! * win[j]!;
      }
      continue;
    }

    fftInPlace(reIn, imIn);
    fftInPlace(reSc, imSc);

    for (let k = 0; k <= half; k++) {
      scMag[k] = Math.hypot(reSc[k]!, imSc[k]!);
    }

    const centerIdx = Math.min(total - 1, start + half);
    const amt = clamp(amountAt(centerIdx), 0, 1);

    for (let k = 0; k <= half; k++) {
      // ±1 ビン平滑化で音楽的なポケット幅を作る
      const smSc = (scMag[Math.max(0, k - 1)]! + scMag[k]! * 2 + scMag[Math.min(half, k + 1)]!) * 0.25;
      const prev = scEnv[k]!;
      const coeff = smSc > prev ? atkCoeff : relCoeff;
      const curEnv = prev + coeff * (smSc - prev);
      scEnv[k] = curEnv;

      if (k >= lowBin && k <= highBin && amt > 0 && curEnv > 1e-6) {
        const inMag = Math.hypot(reIn[k]!, imIn[k]!);
        // サイドチェインが支配的なビンほど強く退かせ、無関係なビンは 1.0 を保つ
        const dominance = curEnv / (curEnv + inMag * 0.55 + 0.015);
        const duckDepth = clamp(dominance * amt * 1.25, 0, 1);
        const g = Math.pow(minGain, duckDepth);
        reIn[k] = reIn[k]! * g;
        imIn[k] = imIn[k]! * g;
        if (k > 0 && k < half) {
          reIn[n - k] = reIn[k]!;
          imIn[n - k] = -imIn[k]!;
        }
      }
    }

    ifftInPlace(reIn, imIn);

    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const w = win[j]!;
        out[idx] = out[idx]! + reIn[j]! * w;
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
  type: "dyn.duckspectral",
  summary: "sidechain が鳴っている周波数ビンだけピンポイントに in を退かせる STFT スペクトルダッカー（大音量レイヤー同士の濁りを根絶）",
  inputs: {
    in: { doc: "帯域を譲る側の入力音声（轟音・パッド・残響など）" },
    sidechain: { doc: "優先して前に出したい基準音声（打撃・声・刃鳴りなど）" },
  },
  params: {
    amount: p.number({
      default: 0.78,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "帯域別ダッキングの深さ（0=無効, 1=最大切抜き）",
    }),
    maxCutDb: p.number({
      default: 18,
      min: 3,
      max: 36,
      hardMin: 1,
      hardMax: 48,
      unit: "dB",
      animatable: false,
      doc: "1 ビンあたりの最大カット量",
    }),
    lowCut: p.number({
      default: 40,
      min: 20,
      max: 4000,
      hardMin: 20,
      hardMax: 12000,
      unit: "Hz",
      animatable: false,
      doc: "ダッキングを適用する下限周波数",
    }),
    highCut: p.number({
      default: 16000,
      min: 500,
      max: 20000,
      hardMin: 200,
      hardMax: 22000,
      unit: "Hz",
      animatable: false,
      doc: "ダッキングを適用する上限周波数",
    }),
    attack: p.number({
      default: 0.008,
      min: 0.002,
      max: 0.1,
      hardMin: 0.001,
      hardMax: 0.5,
      unit: "s",
      animatable: false,
      doc: "サイドチェイン反応の立ち上がり速度",
    }),
    release: p.number({
      default: 0.08,
      min: 0.01,
      max: 0.6,
      hardMin: 0.005,
      hardMax: 2.0,
      unit: "s",
      animatable: false,
      doc: "サイドチェイン終了後の復帰速度",
    }),
    fftSize: p.enum({
      values: ["512", "1024", "2048"],
      default: "1024",
      doc: "帯域分割の FFT サイズ",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とダッキング後の混合比",
    }),
  },
  example: {
    amount: 0.85,
    maxCutDb: 20,
    lowCut: 60,
    highCut: 12000,
    attack: 0.006,
    release: 0.09,
    fftSize: "1024",
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const sc = ctx.inputs.sidechain!;
    const amountStream = ctx.number("amount");
    const maxCutDb = clamp(ctx.number("maxCutDb").first(), 1, 48);
    const lowCut = clamp(ctx.number("lowCut").first(), 20, 12000);
    const highCut = clamp(ctx.number("highCut").first(), Math.max(200, lowCut + 50), ctx.sampleRate * 0.49);
    const attack = clamp(ctx.number("attack").first(), 0.001, 0.5);
    const release = clamp(ctx.number("release").first(), 0.005, 2.0);
    const fftSize = Number(ctx.enum("fftSize")) || 1024;
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const hopSec = (fftSize >> 2) / sr;
    const atkCoeff = 1 - Math.exp(-hopSec / attack);
    const relCoeff = 1 - Math.exp(-hopSec / release);
    const minGain = dbToGain(-maxCutDb);
    const half = fftSize >> 1;
    const lowBin = clamp(Math.floor((lowCut * fftSize) / sr), 1, half);
    const highBin = clamp(Math.ceil((highCut * fftSize) / sr), lowBin, half);

    const win = hannWindow(fftSize);
    const amountAt = (idx: number) => amountStream.at(idx);

    const wetL = duckChannel(src.left, sc.left, sc.right, fftSize, win, amountAt, minGain, lowBin, highBin, atkCoeff, relCoeff);
    const wetR = duckChannel(src.right, sc.left, sc.right, fftSize, win, amountAt, minGain, lowBin, highBin, atkCoeff, relCoeff);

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
