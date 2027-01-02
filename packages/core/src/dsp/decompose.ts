// 段階的実録フォーリー分解（Level 1/2/3）・往復録音表面＆速度推定・要素交換診断（Wave 26 柱 2）。
// 純粋 TypeScript・外部依存ゼロ・完全決定的。

import { clamp, clampFinite, createStereoBuffer, type StereoBuffer } from "./buffer";
import { analyzeStft, computeErbBandEnergies, getErbFilterBank } from "./erb";
import { fftInPlace, hannWindow, ifftInPlace } from "./fft";
import { formatCustomModesSpec, type CustomModalEntry } from "./objectVoice";
import { sha256Bytes, sha256Text } from "../graph/hash";
import { hermiteAt } from "./wav";

export const MAX_DECOMPOSE_TAKES = 16;
export const MAX_DECOMPOSE_SAMPLES = 48000 * 15; // 15 秒上限（メモリ安全）
export const MAX_DTW_CELLS = 250_000;

export interface DecomposedMode extends CustomModalEntry {
  readonly confidence: number;
}

export interface DecomposeResult {
  readonly level: 1 | 2 | 3;
  readonly sampleRate: number;
  readonly length: number;
  readonly modes: readonly DecomposedMode[];
  readonly customModesSpec: string;
  readonly modalEnergyRatio: number;
  readonly modalConfidence: number;
  readonly onsetTimesMs: readonly number[];
  readonly attack: StereoBuffer;
  readonly body: StereoBuffer;
  readonly residual: StereoBuffer;
  /** メモリ内 Float64 での完全再構成誤差 max|original - (attack + body + residual)|。 */
  readonly inMemoryReconError: number;
  /** Level 3 時の順畳み込み信頼度（0..1）。 */
  readonly deconvConfidence?: number;
  /** Level 3 で推定した励振波形（存在時）。 */
  readonly excitation?: StereoBuffer;
  /** 抽出資産の決定論的 SHA-256。 */
  readonly hash: string;
  readonly notes: readonly string[];
}

/** ゼロ位相 4 次（2 次 Butterworth 順逆パス）ローパスフィルタでダウンサンプリング折り返しを抑止する。 */
function applyZeroPhaseLowpass(src: Float64Array, sr: number, cutoffHz: number): Float64Array {
  const n = src.length;
  const out = new Float64Array(src);
  if (n < 4 || cutoffHz <= 0 || cutoffHz >= sr * 0.49) return out;
  const w0 = (2 * Math.PI * cutoffHz) / sr;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const alpha = sinw / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = ((1 - cosw) * 0.5) / a0;
  const b1 = (1 - cosw) / a0;
  const b2 = b0;
  const a1 = (-2 * cosw) / a0;
  const a2 = (1 - alpha) / a0;

  // 順方向パス
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < n; i++) {
    const x0 = out[i]!;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
  }
  // 逆方向パス（位相遅延ゼロ・-24dB/oct 遮断）
  x1 = 0; x2 = 0; y1 = 0; y2 = 0;
  for (let i = n - 1; i >= 0; i--) {
    const x0 = out[i]!;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
  }
  return out;
}

/** 異なるサンプルレートの StereoBuffer をアンチエイリアス付き決定的エルミート補間でリサンプルする。 */
export function resampleBufferToRate(
  buf: StereoBuffer,
  srcSr: number,
  dstSr: number,
): StereoBuffer {
  if (srcSr === dstSr || buf.length === 0) {
    const copy = createStereoBuffer(buf.length);
    copy.left.set(buf.left);
    copy.right.set(buf.right);
    return copy;
  }
  const srcL = dstSr < srcSr ? applyZeroPhaseLowpass(buf.left, srcSr, Math.min(dstSr * 0.43, srcSr * 0.47)) : buf.left;
  const srcR = dstSr < srcSr ? applyZeroPhaseLowpass(buf.right, srcSr, Math.min(dstSr * 0.43, srcSr * 0.47)) : buf.right;
  const dstLen = Math.max(1, Math.min(MAX_DECOMPOSE_SAMPLES, Math.round((buf.length * dstSr) / srcSr)));
  const out = createStereoBuffer(dstLen);
  const ratio = srcSr / dstSr;
  for (let i = 0; i < dstLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    out.left[i] = hermiteAt(srcL, buf.length, idx, frac);
    out.right[i] = hermiteAt(srcR, buf.length, idx, frac);
  }
  return out;
}

/** バッファ先頭の主オンセット位置（サンプル番号）を検出する。 */
function findPrimaryOnset(buf: StereoBuffer): number {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!));
    if (a > peak) peak = a;
  }
  if (peak < 1e-7) return 0;
  const thresh = peak * 0.12;
  for (let i = 0; i < buf.length; i++) {
    if (Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!)) >= thresh) {
      return i;
    }
  }
  return 0;
}

/** オンセットを厳密にサンプル 0 へ揃えたバッファを返す（プリランプ遅延なし）。 */
function alignToExactOnset(buf: StereoBuffer): StereoBuffer {
  const onset = findPrimaryOnset(buf);
  if (onset <= 0) return buf;
  const out = createStereoBuffer(buf.length);
  for (let i = 0; i < buf.length - onset; i++) {
    out.left[i] = buf.left[i + onset]!;
    out.right[i] = buf.right[i + onset]!;
  }
  return out;
}

/** ステレオ信号群から上位共振モード（周波数・減衰・信頼度）をマルチウィンドウ STFT 追跡で抽出する。 */
function extractCandidateModes(
  takesStereo: readonly StereoBuffer[],
  sr: number,
  maxModes = 16,
): { readonly modes: readonly { freqHz: number; decaySec: number; confidence: number }[]; readonly tonalConfidence: number } {
  const fftSize = sr > 48000 ? 4096 : 2048;
  const half = fftSize >> 1;
  const reL = new Float64Array(fftSize);
  const imL = new Float64Array(fftSize);
  const reR = new Float64Array(fftSize);
  const imR = new Float64Array(fftSize);

  const computeStereoMag = (buf: StereoBuffer, off: number, winLen: number, dst: Float64Array): void => {
    const wLen = Math.max(8, Math.min(fftSize, winLen));
    const win = hannWindow(wLen);
    reL.fill(0); imL.fill(0); reR.fill(0); imR.fill(0);
    for (let j = 0; j < wLen && off + j < buf.length; j++) {
      const w = win[j]!;
      reL[j] = buf.left[off + j]! * w;
      reR[j] = buf.right[off + j]! * w;
    }
    fftInPlace(reL, imL);
    fftInPlace(reR, imR);
    for (let k = 1; k < half; k++) {
      const pL = reL[k]! * reL[k]! + imL[k]! * imL[k]!;
      const pR = reR[k]! * reR[k]! + imR[k]! * imR[k]!;
      dst[k] = Math.sqrt(0.5 * (pL + pR)) + 1e-9;
    }
  };

  // テイク間の幾何平均対数スペクトル（共通共振だけが浮かび上がる・逆位相ステレオにも対応）
  const geoLogMag = new Float64Array(half + 1);
  const earlyMag = new Float64Array(half + 1);
  const lateMag = new Float64Array(half + 1);
  const tmpMag = new Float64Array(half + 1);
  const earlyOffset = Math.round(sr * 0.012);
  const lateOffset = Math.round(sr * 0.09);
  let actualDtSum = 0;

  for (const sig of takesStereo) {
    const winLen = Math.min(fftSize, Math.max(64, sig.length));
    const eOff = sig.length > earlyOffset + 128 ? Math.min(Math.max(0, sig.length - winLen), earlyOffset) : 0;
    const lWinLen = Math.min(fftSize, Math.max(64, Math.floor(sig.length * 0.55)));
    const lOff = Math.min(
      Math.max(eOff, sig.length - lWinLen),
      Math.max(eOff, Math.min(lateOffset, Math.floor(sig.length * 0.45))),
    );
    actualDtSum += Math.max(0, (lOff - eOff) / sr);

    computeStereoMag(sig, eOff, winLen, tmpMag);
    for (let k = 1; k < half; k++) {
      const m = tmpMag[k]!;
      geoLogMag[k] = geoLogMag[k]! + Math.log(m);
      earlyMag[k] = earlyMag[k]! + m;
    }

    computeStereoMag(sig, lOff, Math.min(fftSize, Math.max(64, sig.length - lOff)), tmpMag);
    for (let k = 1; k < half; k++) {
      lateMag[k] = lateMag[k]! + tmpMag[k]!;
    }
  }

  const numTakes = Math.max(1, takesStereo.length);
  const avgMag = new Float64Array(half + 1);
  let maxMag = 0;
  let totalEnergy = 0;
  for (let k = 1; k < half; k++) {
    const m = Math.exp(geoLogMag[k]! / numTakes);
    avgMag[k] = m;
    if (m > maxMag) maxMag = m;
    totalEnergy += m * m;
  }
  if (maxMag < 1e-7) return { modes: [], tonalConfidence: 0 };

  // 局所スペクトル背景に対する突出度（prominence）で共振ピークを選別
  const candidates: { freqHz: number; prominence: number; decaySec: number; confidence: number }[] = [];
  const minBin = Math.max(2, Math.floor((45 * fftSize) / sr));
  const maxBin = Math.min(half - 2, Math.ceil((Math.min(14000, sr * 0.42) * fftSize) / sr));
  const avgDtDecay = actualDtSum / numTakes;

  for (let k = minBin; k <= maxBin; k++) {
    const v = avgMag[k]!;
    if (v < avgMag[k - 1]! || v < avgMag[k + 1]!) continue;
    if (v < maxMag * 0.04) continue;

    // 周囲ビン平均との比（ノイズ床なら ≈ 1、鋭い共振モードなら >> 2.2）
    let bgSum = 0;
    let bgCnt = 0;
    for (let j = Math.max(1, k - 8); j <= Math.min(half - 1, k + 8); j++) {
      if (Math.abs(j - k) <= 1) continue;
      bgSum += avgMag[j]!;
      bgCnt++;
    }
    const bg = bgCnt > 0 ? bgSum / bgCnt : 1e-9;
    const prom = v / Math.max(1e-9, bg);
    if (prom < 2.2) continue;

    // 放物線補間による精細周波数推定
    const a = Math.log(avgMag[k - 1]! + 1e-12);
    const b = Math.log(v + 1e-12);
    const c = Math.log(avgMag[k + 1]! + 1e-12);
    const denom = a - 2 * b + c;
    const delta = Math.abs(denom) > 1e-12 ? clamp(0.5 * (a - c) / denom, -0.5, 0.5) : 0;
    const freqHz = ((k + delta) * sr) / fftSize;

    // 実測ウィンドウ間隔 avgDtDecay から T60 を推定（極短テイク時は安全値へフォールバック）
    let decaySec = 0.25;
    if (avgDtDecay >= 0.005) {
      const rDecay = (lateMag[k]! + 1e-9) / (earlyMag[k]! + 1e-9);
      const alpha = rDecay < 0.98 ? -Math.log(Math.max(1e-4, rDecay)) / avgDtDecay : 2.5;
      decaySec = clampFinite(6.907755278982137 / Math.max(0.5, alpha), 0.025, 4.0);
    }
    const conf = clamp((prom - 2.0) / 8.0, 0.1, 1.0);
    candidates.push({ freqHz, prominence: prom * v, decaySec, confidence: conf });
  }

  candidates.sort((x, y) => (y.prominence !== x.prominence ? y.prominence - x.prominence : x.freqHz - y.freqHz));

  // 近接ピーク（±2.5% 以内）を統合して最大 maxModes 本を選出
  const picked: { freqHz: number; decaySec: number; confidence: number }[] = [];
  let peakEnergy = 0;
  for (const cand of candidates) {
    if (picked.length >= maxModes) break;
    if (picked.some((p) => Math.abs(p.freqHz - cand.freqHz) / Math.max(40, p.freqHz) < 0.025)) continue;
    picked.push({ freqHz: cand.freqHz, decaySec: cand.decaySec, confidence: cand.confidence });
    const kBin = Math.min(half - 1, Math.max(1, Math.round((cand.freqHz * fftSize) / sr)));
    peakEnergy += avgMag[kBin]! * avgMag[kBin]! * 3;
  }

  picked.sort((x, y) => x.freqHz - y.freqHz);
  const tonalConfidence = totalEnergy > 1e-12 ? clamp(Math.sqrt(peakEnergy / totalEnergy), 0, 1) : 0;
  return { modes: picked, tonalConfidence };
}

/**
 * 位相整合・線形最小二乗複素共振投影。
 * 基底関数 φ_m(t) = e^{-α_m t} cos(ω_m t), ψ_m(t) = e^{-α_m t} sin(ω_m t) を y = original - attack へ
 * リッジ付き正規方程式で同時射影することで、||residual||^2 <= ||y||^2（反位相リング混入ゼロ）と
 * 厳密な位相再現を同時に保証する。
 */
function projectPhasedModes(
  target: Float64Array,
  sr: number,
  candidates: readonly { freqHz: number; decaySec: number; confidence: number }[],
  onsetStart = 0,
): { readonly body: Float64Array; readonly fittedByIndex: readonly (DecomposedMode | null)[] } {
  const N = target.length;
  const M = candidates.length;
  const body = new Float64Array(N);
  const start = Math.max(0, Math.min(N, onsetStart));
  if (M === 0 || N === 0 || start >= N) return { body, fittedByIndex: new Array(M).fill(null) };

  const D = M * 2;
  // 基底波形をオンセット位置 start から開始（先頭無音区間の偽リング混入・早期減衰を防止）
  const bases: Float64Array[] = [];
  for (let m = 0; m < M; m++) {
    const { freqHz, decaySec } = candidates[m]!;
    const alpha = 6.907755278982137 / Math.max(0.01, decaySec);
    const r = Math.exp(-alpha / sr);
    const w = (2 * Math.PI * freqHz) / sr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const cArr = new Float64Array(N);
    const sArr = new Float64Array(N);
    let re = 1;
    let im = 0;
    for (let i = start; i < N; i++) {
      cArr[i] = re;
      sArr[i] = im;
      const nRe = (re * cw - im * sw) * r;
      const nIm = (re * sw + im * cw) * r;
      re = nRe;
      im = nIm;
    }
    bases.push(cArr, sArr);
  }

  // Gram 行列 G = B^T B + λI と右辺 rhs = B^T y を構築
  const G = new Float64Array(D * D);
  const rhs = new Float64Array(D);
  for (let i = 0; i < D; i++) {
    const bi = bases[i]!;
    let dotY = 0;
    for (let n = start; n < N; n++) dotY += bi[n]! * target[n]!;
    rhs[i] = dotY;
    for (let j = i; j < D; j++) {
      const bj = bases[j]!;
      let dot = 0;
      for (let n = start; n < N; n++) dot += bi[n]! * bj[n]!;
      G[i * D + j] = dot;
      G[j * D + i] = dot;
    }
    G[i * D + i] = G[i * D + i]! * (1 + 1e-4) + 1e-6;
  }

  // 部分ピボット付きガウス消去で G * coeff = rhs を解く
  const aug = new Float64Array(D * (D + 1));
  for (let i = 0; i < D; i++) {
    for (let j = 0; j < D; j++) aug[i * (D + 1) + j] = G[i * D + j]!;
    aug[i * (D + 1) + D] = rhs[i]!;
  }
  for (let col = 0; col < D; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(aug[col * (D + 1) + col]!);
    for (let r = col + 1; r < D; r++) {
      const v = Math.abs(aug[r * (D + 1) + col]!);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-12) continue;
    if (pivotRow !== col) {
      for (let j = col; j <= D; j++) {
        const tmp = aug[col * (D + 1) + j]!;
        aug[col * (D + 1) + j] = aug[pivotRow * (D + 1) + j]!;
        aug[pivotRow * (D + 1) + j] = tmp;
      }
    }
    const diag = aug[col * (D + 1) + col]!;
    for (let r = col + 1; r < D; r++) {
      const factor = aug[r * (D + 1) + col]! / diag;
      if (Math.abs(factor) < 1e-15) continue;
      for (let j = col; j <= D; j++) {
        aug[r * (D + 1) + j] = aug[r * (D + 1) + j]! - factor * aug[col * (D + 1) + j]!;
      }
    }
  }
  const coeff = new Float64Array(D);
  for (let i = D - 1; i >= 0; i--) {
    const diag = aug[i * (D + 1) + i]!;
    if (Math.abs(diag) < 1e-12) continue;
    let s = aug[i * (D + 1) + D]!;
    for (let j = i + 1; j < D; j++) s -= aug[i * (D + 1) + j]! * coeff[j]!;
    coeff[i] = clampFinite(s / diag, -20, 20);
  }

  // body を合成し、モードごとの振幅・位相を抽出
  const fittedByIndex: (DecomposedMode | null)[] = new Array(M).fill(null);
  for (let m = 0; m < M; m++) {
    const a = coeff[m * 2]!;
    const b = coeff[m * 2 + 1]!;
    const amp = Math.hypot(a, b);
    const phaseRad = Math.atan2(-b, a);
    const bc = bases[m * 2]!;
    const bs = bases[m * 2 + 1]!;
    for (let n = start; n < N; n++) {
      body[n] = body[n]! + a * bc[n]! + b * bs[n]!;
    }
    if (amp > 1e-5) {
      fittedByIndex[m] = {
        freqHz: candidates[m]!.freqHz,
        amp: clampFinite(amp, 1e-4, 10),
        decaySec: candidates[m]!.decaySec,
        phaseRad,
        confidence: candidates[m]!.confidence,
      };
    }
  }
  return { body, fittedByIndex };
}

/**
 * 因果ゼロパディング線形 Tikhonov 正則化逆畳み込み（Level 3・ステレオ共通ゲイン維持・順畳み込み信頼度）。
 * refTap を厳密オンセット（プリランプなし）で揃えて nextPow2(lenY + lenH) へパディングし、循環折り返しを防ぐ。
 */
function linearTikhonovDeconvolveStereo(
  yL: Float64Array,
  yR: Float64Array,
  hStereo: StereoBuffer,
  sr: number,
): { readonly excitation: StereoBuffer; readonly confidence: number } {
  const lenY = yL.length;
  const hAligned = alignToExactOnset(hStereo);
  const lenH = Math.min(hAligned.length, Math.round(sr * 2.0));
  const needed = lenY + lenH;
  let fftN = 256;
  const maxN = 1 << 20;
  while (fftN < needed && fftN < maxN) fftN <<= 1;

  // 参照タップの代表インパルス応答（L/R のエネルギー主導チャンネルまたは平均）
  const hTrim = new Float64Array(lenH);
  let eL = 0;
  let eR = 0;
  let eSum = 0;
  for (let i = 0; i < lenH; i++) {
    const l = hAligned.left[i]!;
    const r = hAligned.right[i]!;
    eL += l * l;
    eR += r * r;
    const m = 0.5 * (l + r);
    eSum += m * m;
  }
  const useLeftOnly = eSum < 0.25 * Math.max(eL, eR);
  for (let i = 0; i < lenH; i++) {
    hTrim[i] = useLeftOnly ? (eL >= eR ? hAligned.left[i]! : hAligned.right[i]!) : 0.5 * (hAligned.left[i]! + hAligned.right[i]!);
  }

  const hRe = new Float64Array(fftN);
  const hIm = new Float64Array(fftN);
  const copyH = Math.min(lenH, fftN);
  for (let i = 0; i < copyH; i++) hRe[i] = hTrim[i]!;
  fftInPlace(hRe, hIm);

  let maxH2 = 0;
  for (let k = 0; k < fftN; k++) {
    const h2 = hRe[k]! * hRe[k]! + hIm[k]! * hIm[k]!;
    if (h2 > maxH2) maxH2 = h2;
  }
  if (maxH2 < 1e-12) {
    return { excitation: createStereoBuffer(lenY), confidence: 0 };
  }

  const lambda = maxH2 * 0.008;
  const deconvOne = (y: Float64Array): { readonly rawX: Float64Array; readonly reconErrSq: number; readonly ySq: number } => {
    const yRe = new Float64Array(fftN);
    const yIm = new Float64Array(fftN);
    const copyY = Math.min(lenY, fftN);
    let ySq = 0;
    for (let i = 0; i < copyY; i++) {
      yRe[i] = y[i]!;
      ySq += y[i]! * y[i]!;
    }
    fftInPlace(yRe, yIm);

    const xRe = new Float64Array(fftN);
    const xIm = new Float64Array(fftN);
    for (let k = 0; k < fftN; k++) {
      const hr = hRe[k]!;
      const hi = hIm[k]!;
      const denom = hr * hr + hi * hi + lambda;
      const yr = yRe[k]!;
      const yi = yIm[k]!;
      xRe[k] = (yr * hr + yi * hi) / denom;
      xIm[k] = (yi * hr - yr * hi) / denom;
    }
    ifftInPlace(xRe, xIm);

    const rawX = new Float64Array(lenY);
    for (let i = 0; i < lenY; i++) rawX[i] = clampFinite(xRe[i]!, -16, 16);

    // 実際の因果順畳み込み（x[0..lenY-1] * h）で再構成誤差を計測し、正直な信頼度を算出する
    const fwdRe = new Float64Array(fftN);
    const fwdIm = new Float64Array(fftN);
    for (let i = 0; i < copyY; i++) fwdRe[i] = rawX[i]!;
    fftInPlace(fwdRe, fwdIm);
    for (let k = 0; k < fftN; k++) {
      const xr = fwdRe[k]!;
      const xi = fwdIm[k]!;
      const hr = hRe[k]!;
      const hi = hIm[k]!;
      fwdRe[k] = xr * hr - xi * hi;
      fwdIm[k] = xr * hi + xi * hr;
    }
    ifftInPlace(fwdRe, fwdIm);
    let reconErrSq = 0;
    for (let i = 0; i < copyY; i++) {
      const err = y[i]! - fwdRe[i]!;
      reconErrSq += err * err;
    }
    return { rawX, reconErrSq, ySq };
  };

  const dL = deconvOne(yL);
  const dR = deconvOne(yR);
  const excitation = createStereoBuffer(lenY);
  let sharedPeak = 0;
  for (let i = 0; i < lenY; i++) {
    const al = Math.abs(dL.rawX[i]!);
    const ar = Math.abs(dR.rawX[i]!);
    if (al > sharedPeak) sharedPeak = al;
    if (ar > sharedPeak) sharedPeak = ar;
  }
  const scale = sharedPeak > 1 ? 0.9 / sharedPeak : 1;
  for (let i = 0; i < lenY; i++) {
    excitation.left[i] = dL.rawX[i]! * scale;
    excitation.right[i] = dR.rawX[i]! * scale;
  }

  const totalY = dL.ySq + dR.ySq;
  const totalErr = dL.reconErrSq + dR.reconErrSq;
  const confidence = totalY > 1e-12 ? clamp(1 - Math.sqrt(totalErr / totalY), 0, 1) : 0;
  return { excitation, confidence };
}

/** 段階的実録フォーリー分解（Level 3 参照タップ / Level 2 複数テイク / Level 1 単発フォールバック）。 */
export function decomposeFoleyRecordings(
  takes: readonly { readonly buffer: StereoBuffer; readonly sampleRate: number }[],
  options: {
    readonly refTap?: { readonly buffer: StereoBuffer; readonly sampleRate: number };
    readonly maxModes?: number;
  } = {},
): DecomposeResult {
  if (takes.length === 0) {
    throw new Error("decomposeFoleyRecordings: 少なくとも 1 本の WAV 入力が必要です。");
  }
  const boundedTakes = takes.slice(0, MAX_DECOMPOSE_TAKES);
  const sr = boundedTakes[0]!.sampleRate;

  const resampled = boundedTakes.map((t) => resampleBufferToRate(t.buffer, t.sampleRate, sr));
  const primary = resampled[0]!;
  const len = Math.min(primary.length, MAX_DECOMPOSE_SAMPLES);
  const notes: string[] = [];

  // オンセット検出（ms）
  const onsetTimesMs: number[] = [];
  const winSamp = Math.max(8, Math.round(sr * 0.004));
  let peakAll = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.max(Math.abs(primary.left[i]!), Math.abs(primary.right[i]!));
    if (a > peakAll) peakAll = a;
  }
  if (peakAll > 1e-6) {
    let prev = 0;
    let lastMs = -100;
    for (let pos = 0; pos < len; pos += winSamp) {
      let e = 0;
      for (let i = pos; i < Math.min(len, pos + winSamp); i++) {
        const a = 0.5 * (Math.abs(primary.left[i]!) + Math.abs(primary.right[i]!));
        if (a > e) e = a;
      }
      const ms = (pos / sr) * 1000;
      if (e >= peakAll * 0.15 && e > prev * 1.8 && ms - lastMs >= 25) {
        onsetTimesMs.push(Math.round(ms * 10) / 10);
        lastMs = ms;
        if (onsetTimesMs.length >= 32) break;
      }
      prev = prev * 0.6 + e * 0.4;
    }
  }

  // 1) 排他アタック分離（0..16ms のコサイン窓）で二重計上を防止
  const attack = createStereoBuffer(len);
  const body = createStereoBuffer(len);
  const residual = createStereoBuffer(len);
  const onset0 = findPrimaryOnset(primary);
  const atkFull = Math.round(sr * 0.012);
  const atkFade = Math.round(sr * 0.008);
  const remL = new Float64Array(len);
  const remR = new Float64Array(len);

  for (let i = 0; i < len; i++) {
    let wAtk = 0;
    if (i >= onset0 && i < onset0 + atkFull + atkFade) {
      const d = i - onset0;
      wAtk = d < atkFull ? 1 : 0.5 * (1 + Math.cos((Math.PI * (d - atkFull)) / Math.max(1, atkFade)));
    }
    const xl = primary.left[i]!;
    const xr = primary.right[i]!;
    attack.left[i] = xl * wAtk;
    attack.right[i] = xr * wAtk;
    remL[i] = xl - attack.left[i]!;
    remR[i] = xr - attack.right[i]!;
  }

  // 2) 共振モード候補の抽出（refTap があれば Level 3 として refTap から、無ければテイク群からステレオ抽出）
  let refTapAligned: StereoBuffer | null = null;
  if (options.refTap) {
    const rt = resampleBufferToRate(options.refTap.buffer, options.refTap.sampleRate, sr);
    refTapAligned = alignToExactOnset(rt);
  }

  const alignedTakesStereo: StereoBuffer[] = resampled.map((tb) => {
    const al = alignToExactOnset(tb);
    const takeLen = Math.min(al.length, len);
    const trimmed = createStereoBuffer(takeLen);
    trimmed.left.set(al.left.subarray(0, takeLen));
    trimmed.right.set(al.right.subarray(0, takeLen));
    return trimmed;
  });

  const modeSource = refTapAligned ? [refTapAligned] : alignedTakesStereo;
  const maxModes = Math.max(1, Math.min(24, options.maxModes ?? 14));
  const { modes: candModes, tonalConfidence } = extractCandidateModes(modeSource, sr, maxModes);

  // 3) オンセット基準の位相整合最小二乗投影で body を分離（L/R 両チャンネルの共振モードを統合）
  let fittedModes: readonly DecomposedMode[] = [];
  let modalEnergyRatio = 0;
  let level: 1 | 2 | 3 = refTapAligned ? 3 : resampled.length >= 2 ? 2 : 1;

  if (candModes.length > 0 && (tonalConfidence >= 0.22 || refTapAligned !== null)) {
    const projL = projectPhasedModes(remL, sr, candModes, onset0);
    const projR = projectPhasedModes(remR, sr, candModes, onset0);
    const mergedFitted: DecomposedMode[] = [];
    for (let m = 0; m < candModes.length; m++) {
      const mL = projL.fittedByIndex[m];
      const mR = projR.fittedByIndex[m];
      if (!mL && !mR) continue;
      const aL = mL?.amp ?? 0;
      const aR = mR?.amp ?? 0;
      const rmsAmp = Math.hypot(aL, aR) / Math.SQRT2;
      if (rmsAmp > 1e-5) {
        const ref = aL >= aR ? mL! : mR!;
        mergedFitted.push({
          freqHz: ref.freqHz,
          amp: clampFinite(rmsAmp, 1e-4, 10),
          decaySec: ref.decaySec,
          phaseRad: ref.phaseRad,
          confidence: ref.confidence,
        });
      }
    }
    let remE = 0;
    let bodyE = 0;
    for (let i = 0; i < len; i++) {
      remE += remL[i]! * remL[i]! + remR[i]! * remR[i]!;
      bodyE += projL.body[i]! * projL.body[i]! + projR.body[i]! * projR.body[i]!;
    }
    modalEnergyRatio = remE > 1e-12 ? clamp(bodyE / remE, 0, 1) : 0;

    if (modalEnergyRatio >= 0.08 && mergedFitted.length > 0) {
      body.left.set(projL.body);
      body.right.set(projR.body);
      fittedModes = mergedFitted;
      if (level === 1 && tonalConfidence >= 0.35) {
        level = 2;
        notes.push("単発素材ですがトナル共振信頼度が高いため Level 2（3 成分分解）を適用しました。");
      }
    } else {
      level = 1;
      notes.push("トナル共振エネルギー比が低いため Level 1（アタック＋残差フォールバック）へ切り替えました。");
    }
  } else {
    level = 1;
    notes.push("明確な共振ピークが不足しているため Level 1（アタック＋残差フォールバック）へ切り替えました。");
  }

  // 4) 完全可逆残差 residual = primary - attack - body（in-memory Float64 誤差 < 1e-12）
  let maxReconErr = 0;
  for (let i = 0; i < len; i++) {
    residual.left[i] = primary.left[i]! - attack.left[i]! - body.left[i]!;
    residual.right[i] = primary.right[i]! - attack.right[i]! - body.right[i]!;
    const eL = Math.abs(primary.left[i]! - (attack.left[i]! + body.left[i]! + residual.left[i]!));
    const eR = Math.abs(primary.right[i]! - (attack.right[i]! + body.right[i]! + residual.right[i]!));
    if (eL > maxReconErr) maxReconErr = eL;
    if (eR > maxReconErr) maxReconErr = eR;
  }

  // 5) Level 3: 因果線形 Tikhonov 逆畳み込みで励振波形を抽出（L/R 共通ゲイン維持）
  let excitation: StereoBuffer | undefined;
  let deconvConfidence: number | undefined;
  if (refTapAligned) {
    const dec = linearTikhonovDeconvolveStereo(
      primary.left.subarray(0, len),
      primary.right.subarray(0, len),
      refTapAligned,
      sr,
    );
    excitation = dec.excitation;
    deconvConfidence = dec.confidence;
    if (deconvConfidence < 0.25) {
      notes.push("参照タップとの逆畳み込み信頼度が低めです。残差ブレンド量を高めるか、乾いた単発タップを再収録してください。");
    }
  }

  // 波形ダイジェストを含めた完全決定論的 SHA-256（Level 1 で同一尺・同一オンセットでも別波形を識別）
  const stride = Math.max(1, Math.floor(len / 4096));
  const samplePoints = Math.min(4096, Math.ceil(len / stride));
  const digestBuf = new Uint8Array(samplePoints * 4);
  const digestDv = new DataView(digestBuf.buffer);
  let sumSqL = 0;
  let sumSqR = 0;
  for (let i = 0; i < len; i++) {
    sumSqL += primary.left[i]! * primary.left[i]!;
    sumSqR += primary.right[i]! * primary.right[i]!;
  }
  for (let p = 0; p < samplePoints; p++) {
    const idx = Math.min(len - 1, p * stride);
    const qL = Math.max(-32768, Math.min(32767, Math.round(primary.left[idx]! * 32767)));
    const qR = Math.max(-32768, Math.min(32767, Math.round(primary.right[idx]! * 32767)));
    digestDv.setInt16(p * 4, qL, true);
    digestDv.setInt16(p * 4 + 2, qR, true);
  }
  const sampleDigest = sha256Bytes(digestBuf).slice(0, 24);
  const customModesSpec = formatCustomModesSpec(fittedModes);
  const hash = sha256Text(
    JSON.stringify({
      level,
      sr,
      len,
      customModesSpec,
      onsetTimesMs,
      sampleDigest,
      eL: Math.round(sumSqL * 1e4),
      eR: Math.round(sumSqR * 1e4),
    }),
  );

  return {
    level,
    sampleRate: sr,
    length: len,
    modes: fittedModes,
    customModesSpec,
    modalEnergyRatio: Math.round(modalEnergyRatio * 10000) / 10000,
    modalConfidence: Math.round(tonalConfidence * 10000) / 10000,
    onsetTimesMs,
    attack,
    body,
    residual,
    inMemoryReconError: maxReconErr,
    ...(deconvConfidence !== undefined ? { deconvConfidence: Math.round(deconvConfidence * 10000) / 10000 } : {}),
    ...(excitation ? { excitation } : {}),
    hash,
    notes,
  };
}

/** 分解レベルに応じて、即レンダ可能な Level 1 専用または Level 2–3 用スターターグラフ JSON を生成する。 */
export function buildDecomposedStarterGraph(
  decomp: DecomposeResult,
  paths: { readonly attackRel: string; readonly residualRel: string; readonly excitationRel?: string },
): string {
  const duration = Math.round(clamp(decomp.length / decomp.sampleRate, 0.05, 30) * 1000) / 1000;
  if (decomp.level === 1 || decomp.modes.length === 0) {
    // Level 1: 捏造共振を使わず、実録アタック＋実録残差＋非固体テクスチャ補完で構成
    return JSON.stringify(
      {
        version: 1,
        description: `segraph decompose (Level 1) 自動生成ハイブリッドグラフ [hash:${decomp.hash.slice(0, 12)}]`,
        audio: { duration, sampleRate: decomp.sampleRate, channels: 2, loop: false },
        params: {
          attackGain: { type: "number", value: 0, min: -24, max: 6, unit: "dB", label: "アタック音量" },
          residualGain: { type: "number", value: 0, min: -24, max: 6, unit: "dB", label: "残差音量" },
          textureMix: { type: "number", value: -18, min: -48, max: 0, unit: "dB", label: "テクスチャ補完" },
        },
        nodes: {
          attack: { type: "audio.load", file: paths.attackRel },
          residual: { type: "audio.load", file: paths.residualRel },
          tex: { type: "spectral.texture", in: "residual", preset: "wet_cloth", carrierPreserve: 0.65, iterations: 4 },
          mix: {
            type: "mix.layers",
            in1: "attack",
            gain1: "$attackGain",
            in2: "residual",
            gain2: "$residualGain",
            in3: "tex",
            gain3: "$textureMix",
          },
          lim: { type: "dyn.limiter", in: "mix", ceiling: -1.0 },
          out: { type: "output.wav", in: "lim", bitDepth: "32f" },
        },
      },
      null,
      2,
    );
  }

  // Level 2–3: 抽出共振表 customModes 駆動 phys.object + spectral.graft によるハイブリッド再合成
  const excNode = paths.excitationRel
    ? { type: "audio.load", file: paths.excitationRel }
    : { type: "audio.load", file: paths.attackRel };

  return JSON.stringify(
    {
      version: 1,
      description: `segraph decompose (Level ${decomp.level}) 自動生成ハイブリッドグラフ [hash:${decomp.hash.slice(0, 12)}]`,
      audio: { duration, sampleRate: decomp.sampleRate, channels: 2, loop: false },
      params: {
        sizePitch: { type: "number", value: 440, min: 180, max: 1200, unit: "Hz", label: "材質サイズ音程（440=原寸）" },
        decayScale: { type: "number", value: 0.5, min: 0.1, max: 2.0, unit: "s", label: "余韻長（0.5=原寸）" },
        residualGain: { type: "number", value: -3, min: -36, max: 6, unit: "dB", label: "実録残差ブレンド" },
      },
      nodes: {
        attack: { type: "audio.load", file: paths.attackRel },
        exc: excNode,
        body: {
          type: "phys.object",
          in: "exc",
          material: "custom",
          customModes: decomp.customModesSpec,
          freq: "$sizePitch",
          decay: "$decayScale",
          contactDamping: 0.25,
          spread: 0.25,
        },
        grafted: {
          type: "spectral.graft",
          in: "body",
          donor: "attack",
          attackProtectMs: 8,
          attackMix: 0.85,
          deboneDepth: 0.75,
          residualMix: 0.3,
        },
        residual: { type: "audio.load", file: paths.residualRel },
        mix: {
          type: "mix.layers",
          in1: "grafted",
          gain1: 0,
          in2: "residual",
          gain2: "$residualGain",
        },
        lim: { type: "dyn.limiter", in: "mix", ceiling: -1.0 },
        out: { type: "output.wav", in: "lim", bitDepth: "32f" },
      },
    },
    null,
    2,
  );
}

export interface ReciprocalStrokeResult {
  readonly ok: true;
  readonly strokeCount: number;
  readonly lengthMm: number;
  readonly speedPrior: "constant" | "energy_proportional";
  readonly confidence: number;
  readonly ambiguityNote: string;
  readonly defectsMm: readonly { readonly posMm: number; readonly strength: number }[];
  readonly defectsSpec: string;
  readonly roughnessEstimate: number;
  readonly posKeys: readonly (readonly [number, number])[];
}

/**
 * 往復擦り録音から位置固定ディフェクト（mm）と速度軌跡（posMm keys）を同時推定する（案 1 × 案 13 融合）。
 * 速度の不定性を明示するため speedPrior を要求し、エネルギー不足やストローク不足時は安全にエラーを返す。
 */
export function analyzeReciprocalStrokes(
  buf: StereoBuffer,
  sampleRate: number,
  options: {
    readonly lengthMm?: number;
    readonly speedPrior?: "constant" | "energy_proportional";
  } = {},
): ReciprocalStrokeResult | { readonly ok: false; readonly error: string } {
  const lengthMm = clampFinite(options.lengthMm ?? 300, 10, 5000);
  const speedPrior = options.speedPrior ?? "constant";
  const hop = Math.max(64, Math.round(sampleRate * 0.005)); // 5ms フレーム
  const frameCount = Math.floor(buf.length / hop);
  if (frameCount < 16) {
    return { ok: false, error: "録音が短すぎます（往復ストロークの分離には最低 0.1 秒以上必要です）。" };
  }

  // フレーム RMS と高域エネルギーを算出
  const rms = new Float64Array(frameCount);
  const flux = new Float64Array(frameCount);
  let maxRms = 0;
  for (let f = 0; f < frameCount; f++) {
    let s2 = 0;
    let diff2 = 0;
    const base = f * hop;
    for (let j = 0; j < hop; j++) {
      const x = 0.5 * (buf.left[base + j]! + buf.right[base + j]!);
      s2 += x * x;
      if (j > 0) {
        const xp = 0.5 * (buf.left[base + j - 1]! + buf.right[base + j - 1]!);
        diff2 += (x - xp) * (x - xp);
      }
    }
    rms[f] = Math.sqrt(s2 / hop);
    flux[f] = Math.sqrt(diff2 / hop);
    if (rms[f]! > maxRms) maxRms = rms[f]!;
  }
  if (maxRms < 1e-5) {
    return { ok: false, error: "録音が無音に近いため、往復ストロークを分離できません。" };
  }

  // エネルギー極小（折り返し静止点）からストローク区間を分割（最大 64 ストローク）
  const activeThresh = maxRms * 0.18;
  const strokes: { start: number; end: number }[] = [];
  let inStroke = false;
  let stStart = 0;
  for (let f = 0; f < frameCount; f++) {
    if (!inStroke && rms[f]! >= activeThresh) {
      inStroke = true;
      stStart = f;
    } else if (inStroke && (rms[f]! < activeThresh * 0.6 || f === frameCount - 1)) {
      const stEnd = f === frameCount - 1 ? f : f;
      if (stEnd - stStart >= 5 && strokes.length < 64) {
        strokes.push({ start: stStart, end: stEnd });
      }
      inStroke = false;
    }
  }

  if (strokes.length < 2) {
    return { ok: false, error: `折り返しによる複数ストロークが検出できませんでした（検出数: ${strokes.length}、最低 2 ストローク必要）。` };
  }

  // 基準ストローク 0 の正規化空間座標（M=64 グリッド）へ全ストローク（偶数＝往路、奇数＝復路反転）を DTW 整列
  const M = 64;
  const resampleFeature = (st: { start: number; end: number }, reverse: boolean): Float64Array => {
    const out = new Float64Array(M);
    const span = Math.max(1, st.end - st.start);
    for (let i = 0; i < M; i++) {
      const u = reverse ? 1 - i / (M - 1) : i / (M - 1);
      const pos = st.start + u * span;
      const i0 = Math.min(frameCount - 1, Math.floor(pos));
      const i1 = Math.min(frameCount - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = (flux[i0]! * (1 - frac) + flux[i1]! * frac) / Math.max(1e-7, maxRms);
    }
    return out;
  };

  const refFeat = resampleFeature(strokes[0]!, false);
  const accumSurface = new Float64Array(M);
  accumSurface.set(refFeat);
  let totalAlignmentScore = 0;

  // Sakoe-Chiba 帯域制限 DTW（M=64 → 64×64 = 4096 セル << MAX_DTW_CELLS）
  const band = 14;
  for (let s = 1; s < strokes.length; s++) {
    const rev = s % 2 === 1;
    const feat = resampleFeature(strokes[s]!, rev);
    const dp = new Float64Array(M * M).fill(Number.POSITIVE_INFINITY);
    const parent = new Int8Array(M * M);
    dp[0] = Math.abs(refFeat[0]! - feat[0]!);
    for (let i = 0; i < M; i++) {
      const jLo = Math.max(0, i - band);
      const jHi = Math.min(M - 1, i + band);
      for (let j = jLo; j <= jHi; j++) {
        if (i === 0 && j === 0) continue;
        const cost = Math.abs(refFeat[i]! - feat[j]!);
        let bestPrev = Number.POSITIVE_INFINITY;
        let dir = 0;
        if (i > 0 && j > 0 && dp[(i - 1) * M + (j - 1)]! < bestPrev) {
          bestPrev = dp[(i - 1) * M + (j - 1)]!;
          dir = 1;
        }
        if (i > 0 && dp[(i - 1) * M + j]! < bestPrev) {
          bestPrev = dp[(i - 1) * M + j]!;
          dir = 2;
        }
        if (j > 0 && dp[i * M + (j - 1)]! < bestPrev) {
          bestPrev = dp[i * M + (j - 1)]!;
          dir = 3;
        }
        dp[i * M + j] = cost + bestPrev;
        parent[i * M + j] = dir;
      }
    }
    const finalCost = dp[M * M - 1]!;
    totalAlignmentScore += 1 / (1 + (finalCost / M) * 4);

    // 逆トレースで基準空間グリッドへ射影加算
    const aligned = new Float64Array(M);
    const counts = new Float64Array(M);
    let ci = M - 1;
    let cj = M - 1;
    while (ci >= 0 && cj >= 0) {
      aligned[ci] = aligned[ci]! + feat[cj]!;
      counts[ci] = counts[ci]! + 1;
      const p = parent[ci * M + cj]!;
      if (p === 1) {
        ci--;
        cj--;
      } else if (p === 2) {
        ci--;
      } else if (p === 3) {
        cj--;
      } else {
        break;
      }
    }
    for (let i = 0; i < M; i++) {
      accumSurface[i] = accumSurface[i]! + (counts[i]! > 0 ? aligned[i]! / counts[i]! : feat[i]!);
    }
  }

  for (let i = 0; i < M; i++) accumSurface[i] = accumSurface[i]! / strokes.length;

  // 共通表面プロファイルの局所ピークから位置固定ディフェクトを抽出
  let surfMean = 0;
  for (let i = 0; i < M; i++) surfMean += accumSurface[i]!;
  surfMean /= M;
  const defectsMm: { posMm: number; strength: number }[] = [];
  for (let i = 1; i < M - 1; i++) {
    const v = accumSurface[i]!;
    if (v > accumSurface[i - 1]! && v >= accumSurface[i + 1]! && v > surfMean * 1.45) {
      defectsMm.push({
        posMm: Math.round(((i / (M - 1)) * lengthMm) * 10) / 10,
        strength: Math.round(clamp(v / Math.max(1e-5, surfMean), 0.3, 2.5) * 100) / 100,
      });
    }
  }
  const topDefects = defectsMm
    .sort((a, b) => b.strength - a.strength)
    .slice(0, 12)
    .sort((a, b) => a.posMm - b.posMm);

  // 速度事前仮定に基づいて単調平滑な posMm keys を構成（cumSpeed[0] = 0 で等速時は厳密等間隔）
  const st0 = strokes[0]!;
  const posKeys: [number, number][] = [];
  const sampleCount = 9;
  const cumSpeed = new Float64Array(sampleCount);
  cumSpeed[0] = 0;
  for (let k = 1; k < sampleCount; k++) {
    const u = k / (sampleCount - 1);
    const fIdx = Math.min(frameCount - 1, Math.round(st0.start + u * (st0.end - st0.start)));
    const w = speedPrior === "energy_proportional" ? Math.max(0.15, rms[fIdx]! / maxRms) : 1.0;
    cumSpeed[k] = cumSpeed[k - 1]! + w;
  }
  const maxCum = Math.max(1e-6, cumSpeed[sampleCount - 1]!);
  for (let k = 0; k < sampleCount; k++) {
    const u = k / (sampleCount - 1);
    const tSec = ((st0.start + u * (st0.end - st0.start)) * hop) / sampleRate;
    const xMm = (cumSpeed[k]! / maxCum) * lengthMm;
    posKeys.push([Math.round(tSec * 10000) / 10000, Math.round(xMm * 10) / 10]);
  }

  const confidence = clamp(totalAlignmentScore / Math.max(1, strokes.length - 1), 0, 1);
  return {
    ok: true,
    strokeCount: strokes.length,
    lengthMm,
    speedPrior,
    confidence: Math.round(confidence * 1000) / 1000,
    ambiguityNote: `往復対応付けから位置と速度を同時推定（速度事前仮定: ${speedPrior}）。空間スケールは lengthMm=${lengthMm}mm に準拠します。`,
    defectsMm: topDefects,
    defectsSpec: topDefects.map((d) => `${d.posMm}:${d.strength}:4`).join(", "),
    roughnessEstimate: Math.round(clamp(surfMean * 1.4, 0.1, 1.0) * 1000) / 1000,
    posKeys,
  };
}

export interface ComponentSwapVariant {
  readonly id: "baseline_synth" | "swap_real_attack" | "swap_real_body" | "swap_real_envelope";
  readonly label: string;
  readonly distanceToReal: number;
  readonly improvementPct: number;
  readonly buffer: StereoBuffer;
}

export interface ComponentSwapReport {
  readonly sampleRate: number;
  readonly baselineDistance: number;
  readonly primaryGapDriver: string;
  readonly variants: readonly ComponentSwapVariant[];
}

/**
 * 要素交換ブラインド診断（実録 WAV vs 合成グラフ出力）。
 * アタック・ボディ・時間包絡を 1 要素ずつ実録側へ差し替えて知覚距離（ERB＋包絡）を比較し、
 * 「どの要素が実録との最大ギャップを生んでいるか」を定量特定する。
 */
export function runComponentSwapCheck(
  realBuf: StereoBuffer,
  synthBuf: StereoBuffer,
  sampleRate: number,
): ComponentSwapReport {
  const len = Math.min(realBuf.length, synthBuf.length, MAX_DECOMPOSE_SAMPLES);
  const atkEnd = Math.min(len, Math.round(sampleRate * 0.018));
  const fade = Math.max(8, Math.round(sampleRate * 0.006));

  const realTrim = createStereoBuffer(len);
  const synthTrim = createStereoBuffer(len);
  for (let i = 0; i < len; i++) {
    realTrim.left[i] = realBuf.left[i]!;
    realTrim.right[i] = realBuf.right[i]!;
    synthTrim.left[i] = synthBuf.left[i]!;
    synthTrim.right[i] = synthBuf.right[i]!;
  }

  const atkStart = Math.min(findPrimaryOnset(realTrim), findPrimaryOnset(synthTrim));
  const atkWindowEnd = Math.min(len, atkStart + atkEnd);

  // 1) 実録アタック + 合成ボディ
  const swapAttack = createStereoBuffer(len);
  // 2) 合成アタック + 実録ボディ
  const swapBody = createStereoBuffer(len);
  for (let i = 0; i < len; i++) {
    let w = 0;
    if (i >= atkStart && i < atkWindowEnd) w = 1;
    else if (i >= atkWindowEnd && i < atkWindowEnd + fade) {
      w = 0.5 * (1 + Math.cos((Math.PI * (i - atkWindowEnd)) / fade));
    }
    swapAttack.left[i] = realTrim.left[i]! * w + synthTrim.left[i]! * (1 - w);
    swapAttack.right[i] = realTrim.right[i]! * w + synthTrim.right[i]! * (1 - w);
    swapBody.left[i] = synthTrim.left[i]! * w + realTrim.left[i]! * (1 - w);
    swapBody.right[i] = synthTrim.right[i]! * w + realTrim.right[i]! * (1 - w);
  }

  // 3) 実録エンベロープ + 合成ファインストラクチャ
  const swapEnv = createStereoBuffer(len);
  const envAlpha = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.004));
  let eReal = 0;
  let eSynth = 0;
  for (let i = 0; i < len; i++) {
    const ar = Math.max(Math.abs(realTrim.left[i]!), Math.abs(realTrim.right[i]!));
    const as = Math.max(Math.abs(synthTrim.left[i]!), Math.abs(synthTrim.right[i]!));
    eReal += (ar - eReal) * envAlpha;
    eSynth += (as - eSynth) * envAlpha;
    const ratio = clamp(eReal / (eSynth + 1e-4), 0, 8);
    swapEnv.left[i] = synthTrim.left[i]! * ratio;
    swapEnv.right[i] = synthTrim.right[i]! * ratio;
  }

  // アタック区間とボディ区間を 50:50 で均等評価し、長尺クリップでボディフレーム数に支配されるバイアスを除去
  const distFn = (a: StereoBuffer, b: StereoBuffer): number => {
    const fftSize = 1024;
    const hop = 256;
    const bank = getErbFilterBank(fftSize, sampleRate);
    const saL = analyzeStft(a.left, fftSize, hop, false);
    const saR = analyzeStft(a.right, fftSize, hop, false);
    const sbL = analyzeStft(b.left, fftSize, hop, false);
    const sbR = analyzeStft(b.right, fftSize, hop, false);
    const stride = bank.half + 1;
    const reA = new Float64Array(fftSize);
    const imA = new Float64Array(fftSize);
    const reB = new Float64Array(fftSize);
    const imB = new Float64Array(fftSize);
    const bAL = new Float64Array(bank.bandCount);
    const bAR = new Float64Array(bank.bandCount);
    const bBL = new Float64Array(bank.bandCount);
    const bBR = new Float64Array(bank.bandCount);
    let atkDiffSum = 0;
    let atkCount = 0;
    let bodyDiffSum = 0;
    let bodyCount = 0;
    for (let f = 0; f < saL.numFrames; f++) {
      const off = f * stride;
      const frameCenter = f * hop + (fftSize >> 1);
      const isAtk = frameCenter >= atkStart - hop && frameCenter <= atkWindowEnd + fade;
      for (let k = 0; k <= bank.half; k++) {
        reA[k] = saL.re[off + k]!; imA[k] = saL.im[off + k]!;
        reB[k] = sbL.re[off + k]!; imB[k] = sbL.im[off + k]!;
      }
      computeErbBandEnergies(reA, imA, bank, bAL);
      computeErbBandEnergies(reB, imB, bank, bBL);
      for (let k = 0; k <= bank.half; k++) {
        reA[k] = saR.re[off + k]!; imA[k] = saR.im[off + k]!;
        reB[k] = sbR.re[off + k]!; imB[k] = sbR.im[off + k]!;
      }
      computeErbBandEnergies(reA, imA, bank, bAR);
      computeErbBandEnergies(reB, imB, bank, bBR);
      for (let bi = 0; bi < bank.bandCount; bi++) {
        const ea = 0.5 * (bAL[bi]! + bAR[bi]!);
        const eb = 0.5 * (bBL[bi]! + bBR[bi]!);
        const d = Math.abs(Math.log10(ea + 1e-9) - Math.log10(eb + 1e-9));
        if (isAtk) {
          atkDiffSum += d;
          atkCount++;
        } else {
          bodyDiffSum += d;
          bodyCount++;
        }
      }
    }
    const atkMean = atkCount > 0 ? atkDiffSum / atkCount : 0;
    const bodyMean = bodyCount > 0 ? bodyDiffSum / bodyCount : 0;
    if (atkCount > 0 && bodyCount > 0) return 0.5 * atkMean + 0.5 * bodyMean;
    return atkCount > 0 ? atkMean : bodyMean;
  };

  const baseDist = distFn(realTrim, synthTrim);
  const dAtk = distFn(realTrim, swapAttack);
  const dBody = distFn(realTrim, swapBody);
  const dEnv = distFn(realTrim, swapEnv);

  const pct = (d: number): number =>
    baseDist > 1e-6 ? Math.round(((baseDist - d) / baseDist) * 1000) / 10 : 0;

  const variants: ComponentSwapVariant[] = [
    { id: "baseline_synth", label: "現行合成（ベースライン）", distanceToReal: Math.round(baseDist * 1000) / 1000, improvementPct: 0, buffer: synthTrim },
    { id: "swap_real_attack", label: "実録アタック + 合成ボディ", distanceToReal: Math.round(dAtk * 1000) / 1000, improvementPct: pct(dAtk), buffer: swapAttack },
    { id: "swap_real_body", label: "合成アタック + 実録ボディ", distanceToReal: Math.round(dBody * 1000) / 1000, improvementPct: pct(dBody), buffer: swapBody },
    { id: "swap_real_envelope", label: "実録包絡 + 合成内容", distanceToReal: Math.round(dEnv * 1000) / 1000, improvementPct: pct(dEnv), buffer: swapEnv },
  ];

  const swaps = variants.slice(1).sort((a, b) => b.improvementPct - a.improvementPct);
  const top = swaps[0]!;
  const driverMap: Record<string, string> = {
    swap_real_attack: "アタック／励振（decompose + spectral.graft が最優先）",
    swap_real_body: "共振ボディ／減衰（phys.object / customModes が最優先）",
    swap_real_envelope: "時間包絡／変調（spectral.texture / mod.motion が最優先）",
  };

  return {
    sampleRate,
    baselineDistance: Math.round(baseDist * 1000) / 1000,
    primaryGapDriver: driverMap[top.id] ?? top.label,
    variants,
  };
}
