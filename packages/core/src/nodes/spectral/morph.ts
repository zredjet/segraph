// spectral.morph — 2 音源を STFT 上でリアルタイム融合するクロスモーフィング＆ハイブリッド合成ノード。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { fftInPlace, hannWindow, ifftInPlace } from "../../dsp/fft";
import { defineNode, p } from "../define";

function processMorphChannel(
  a: Float64Array,
  b: Float64Array,
  n: number,
  win: Float64Array,
  mode: string,
  morphAt: (idx: number) => number,
  phaseMix: number,
): Float64Array {
  const total = a.length;
  const out = new Float64Array(total);
  const weightSum = new Float64Array(total);
  const half = n >> 1;
  const hop = n >> 2;

  const reA = new Float64Array(n);
  const imA = new Float64Array(n);
  const reB = new Float64Array(n);
  const imB = new Float64Array(n);
  const reO = new Float64Array(n);
  const imO = new Float64Array(n);
  const magO = new Float64Array(half + 1);

  for (let start = 0; start < total; start += hop) {
    reA.fill(0);
    imA.fill(0);
    reB.fill(0);
    imB.fill(0);

    let eA = 0;
    let eB = 0;
    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const w = win[j]!;
        const sa = a[idx]! * w;
        const sb = b[idx]! * w;
        reA[j] = sa;
        reB[j] = sb;
        eA += sa * sa;
        eB += sb * sb;
      }
    }

    if (eA < 1e-12 && eB < 1e-12) {
      for (let j = 0; j < n; j++) {
        const idx = start + j;
        if (idx < total) weightSum[idx] = weightSum[idx]! + win[j]! * win[j]!;
      }
      continue;
    }

    fftInPlace(reA, imA);
    fftInPlace(reB, imB);

    const centerIdx = Math.min(total - 1, start + half);
    const m = clamp(morphAt(centerIdx), 0, 1);

    // multiply / min 用にフレームエネルギー補正を計算
    let crossEnergy = 0;
    let refEnergy = 0;
    if (mode === "multiply") {
      for (let k = 0; k <= half; k++) {
        const m1 = Math.hypot(reA[k]!, imA[k]!);
        const m2 = Math.hypot(reB[k]!, imB[k]!);
        const c = Math.sqrt(m1 * m2);
        magO[k] = c;
        crossEnergy += c * c;
        refEnergy += 0.5 * (m1 * m1 + m2 * m2);
      }
    }
    const crossScale = mode === "multiply" && crossEnergy > 1e-12
      ? clamp(Math.sqrt(refEnergy / crossEnergy), 0.5, 4.0)
      : 1;

    for (let k = 0; k <= half; k++) {
      const aRe = reA[k]!;
      const aIm = imA[k]!;
      const bRe = reB[k]!;
      const bIm = imB[k]!;
      const m1 = Math.hypot(aRe, aIm);
      const m2 = Math.hypot(bRe, bIm);

      let targetMag: number;
      if (mode === "blend") {
        const lin = (1 - m) * m1 + m * m2;
        const geo = m1 > 1e-9 && m2 > 1e-9 ? Math.pow(m1, 1 - m) * Math.pow(m2, m) : lin * 0.5;
        targetMag = 0.55 * lin + 0.45 * geo;
      } else if (mode === "multiply") {
        const cross = magO[k]! * crossScale;
        targetMag = (1 - m) * m1 + m * cross;
      } else if (mode === "min") {
        targetMag = (1 - m) * m1 + m * Math.min(m1, m2) * 1.35;
      } else if (mode === "max") {
        targetMag = (1 - m) * m1 + m * Math.max(m1, m2);
      } else {
        // phase_swap: 振幅は in のまま位相だけ in2 側へ寄せる
        targetMag = m1;
      }

      // 単位フェーザ補間（位相ラップの破綻を防ぐ）
      const uaRe = m1 > 1e-12 ? aRe / m1 : 1;
      const uaIm = m1 > 1e-12 ? aIm / m1 : 0;
      const ubRe = m2 > 1e-12 ? bRe / m2 : uaRe;
      const ubIm = m2 > 1e-12 ? bIm / m2 : uaIm;

      const pBlend = mode === "phase_swap"
        ? m
        : mode === "blend"
          ? clamp(m * (0.4 + phaseMix * 0.6), 0, 1)
          : clamp(m * phaseMix, 0, 1);

      let pRe = uaRe * (1 - pBlend) + ubRe * pBlend;
      let pIm = uaIm * (1 - pBlend) + ubIm * pBlend;
      const pLen = Math.hypot(pRe, pIm);
      if (pLen > 1e-8) {
        pRe /= pLen;
        pIm /= pLen;
      } else {
        pRe = pBlend < 0.5 ? uaRe : ubRe;
        pIm = pBlend < 0.5 ? uaIm : ubIm;
      }

      reO[k] = targetMag * pRe;
      imO[k] = targetMag * pIm;
      if (k > 0 && k < half) {
        reO[n - k] = reO[k]!;
        imO[n - k] = -imO[k]!;
      }
    }

    ifftInPlace(reO, imO);

    for (let j = 0; j < n; j++) {
      const idx = start + j;
      if (idx < total) {
        const w = win[j]!;
        out[idx] = out[idx]! + reO[j]! * w;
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
  type: "spectral.morph",
  summary: "2 音源を STFT スペクトル上で連続融合し、咆哮×ジェット・風×水晶などの異素材ハイブリッド音を作るモーフィングノード",
  inputs: {
    in: { doc: "ベースとなる入力音声 A（morph=0 側）" },
    in2: { doc: "融合する入力音声 B（morph=1 側）" },
  },
  params: {
    mode: p.enum({
      values: ["blend", "multiply", "min", "max", "phase_swap"],
      default: "blend",
      doc: "融合方式（blend=滑らかモーフィング, multiply=共通倍音交差合成, min=共通成分抽出, max=強成分合成, phase_swap=inの振幅×in2の位相）",
    }),
    morph: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "融合位置（0=in そのまま、1=in2 / 完全ハイブリッド。アニメーションで変身を描く）",
    }),
    fftSize: p.enum({
      values: ["512", "1024", "2048"],
      default: "1024",
      doc: "STFT 窓長（小さいほど時間追従重視、大きいほど倍音解像度重視）",
    }),
    phaseMix: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "位相情報のブレンド寄り具合（0=in寄り、1=in2寄り）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音（in）と融合出力の混合比",
    }),
  },
  example: {
    mode: "blend",
    morph: { from: 0.1, to: 0.9, start: 0.05, end: 0.6, ease: "inOutQuad" },
    fftSize: "1024",
    phaseMix: 0.5,
    mix: 1.0,
  },
  process(ctx) {
    const srcA = ctx.inputs.in!;
    const srcB = ctx.inputs.in2!;
    const mode = ctx.enum("mode");
    const morphStream = ctx.number("morph");
    const fftSize = Number(ctx.enum("fftSize")) || 1024;
    const phaseMix = clamp(ctx.number("phaseMix").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const win = hannWindow(fftSize);
    const morphAt = (idx: number) => morphStream.at(idx);

    const wetL = processMorphChannel(srcA.left, srcB.left, fftSize, win, mode, morphAt, phaseMix);
    const wetR = processMorphChannel(srcA.right, srcB.right, fftSize, win, mode, morphAt, phaseMix);

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    for (let i = 0; i < total; i++) {
      const mix = clamp(mixStream.at(i), 0, 1);
      out.left[i] = srcA.left[i]! * (1 - mix) + wetL[i]! * mix;
      out.right[i] = srcA.right[i]! * (1 - mix) + wetR[i]! * mix;
    }

    return out;
  },
});
