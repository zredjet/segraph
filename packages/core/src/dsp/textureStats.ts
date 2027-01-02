// 非定常・多スケール変調テクスチャ統計合成＆キャリア転写エンジン（Wave 26 柱 3）。
// STFT 領域（n=2048, hop=256）の 24 バンド ERB 包絡行列上で統計射影を反復し、
// 高速（1s 100ms 級）・完全決定的・任意長ループシームレス・時間変化 morph(t) を実現する。

import { clamp, clampFinite, createStereoBuffer, dbToGain, type StereoBuffer } from "./buffer";
import { ERB_BAND_COUNT, analyzeStft, computeErbBandEnergies, getErbFilterBank, synthesizeStft } from "./erb";
import { fftInPlace, ifftInPlace } from "./fft";
import { Prng } from "./prng";

export const MOD_BAND_COUNT = 6;
export const TEXTURE_DNA_MAX_CHARS = 16384;

export interface TextureDna {
  readonly version: 1;
  readonly name: string;
  readonly bandCount: number;
  /** 各 ERB バンドの平均包絡（0..1 正規化）。 */
  readonly bandMean: readonly number[];
  /** 各 ERB バンドの標準偏差／平均比（変動係数 CV）。 */
  readonly bandCv: readonly number[];
  /** 各 ERB バンドの尖度（間欠性・パチパチ度、1.5..24）。 */
  readonly bandKurtosis: readonly number[];
  /** 24×24 対称帯域間相関行列（フラット長 576、対角 1）。 */
  readonly crossCorr: readonly number[];
  /** 各 ERB バンドの 6 変調帯域（約 2, 4, 8, 16, 32, 64Hz）相対パワー比（計 24*6 = 144）。 */
  readonly modPower: readonly number[];
}

export const TEXTURE_PRESET_NAMES = [
  "fire_crackle",
  "water_stream",
  "mud_squelch",
  "viscous_slime",
  "dry_sand",
  "wet_cloth",
  "electric_arc",
  "beast_throat",
  "snow_crunch",
  "boiling_magma",
] as const;

export type TexturePresetName = (typeof TEXTURE_PRESET_NAMES)[number];

/** 対角収縮付き安全コレスキー分解（非正定値行列でも絶対に NaN を出さない）。 */
export function safeCholesky(matrix: Float64Array, n: number): Float64Array {
  const L = new Float64Array(n * n);
  const work = new Float64Array(n * n);

  for (let attempt = 0; attempt <= 10; attempt++) {
    const alpha = attempt === 0 ? 1e-4 : Math.min(1, 0.02 * Math.pow(2, attempt - 1));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const v = matrix[i * n + j]!;
        const safeV = Number.isFinite(v) ? clamp(v, -0.999, 0.999) : 0;
        work[i * n + j] = i === j ? 1 : safeV * (1 - alpha);
      }
    }

    L.fill(0);
    let ok = true;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let sum = work[i * n + j]!;
        for (let k = 0; k < j; k++) {
          sum -= L[i * n + k]! * L[j * n + k]!;
        }
        if (i === j) {
          if (sum <= 1e-9 || !Number.isFinite(sum)) {
            ok = false;
            break;
          }
          L[i * n + j] = Math.sqrt(sum);
        } else {
          L[i * n + j] = sum / L[j * n + j]!;
        }
      }
      if (!ok) break;
    }
    if (ok) return L;
  }

  // 最終フォールバック: 単位行列
  L.fill(0);
  for (let i = 0; i < n; i++) L[i * n + i] = 1;
  return L;
}

function buildPresetDna(
  name: TexturePresetName,
  profile: {
    tilt: number; // -1=低域寄り, +1=高域寄り
    peakBand: number; // 0..23
    spread: number;
    cv: number;
    kurtBase: number;
    kurtHigh: number;
    neighborCorr: number;
    longCorr: number; // 低域→高域の長距離連動
    modWeights: readonly [number, number, number, number, number, number];
  },
): TextureDna {
  const B = ERB_BAND_COUNT;
  const bandMean: number[] = [];
  const bandCv: number[] = [];
  const bandKurtosis: number[] = [];
  const crossCorr: number[] = new Array(B * B).fill(0);
  const modPower: number[] = [];

  let maxMean = 0;
  for (let b = 0; b < B; b++) {
    const u = b / (B - 1);
    const dist = (b - profile.peakBand) / Math.max(1, profile.spread);
    const m = Math.exp(-0.5 * dist * dist) * Math.pow(0.4 + u * 1.2, profile.tilt) + 0.06;
    bandMean.push(m);
    if (m > maxMean) maxMean = m;
    bandCv.push(clamp(profile.cv * (0.75 + 0.5 * u), 0.12, 2.8));
    bandKurtosis.push(clamp(profile.kurtBase + (profile.kurtHigh - profile.kurtBase) * Math.pow(u, 1.4), 1.8, 22));
  }
  for (let b = 0; b < B; b++) bandMean[b] = bandMean[b]! / Math.max(1e-6, maxMean);

  for (let i = 0; i < B; i++) {
    for (let j = 0; j < B; j++) {
      if (i === j) {
        crossCorr[i * B + j] = 1;
      } else {
        const d = Math.abs(i - j);
        const local = profile.neighborCorr * Math.exp(-d / 2.6);
        const longTerm = profile.longCorr * Math.exp(-Math.abs(d - 10) / 6.0);
        crossCorr[i * B + j] = clamp(local + longTerm, -0.5, 0.92);
      }
    }
  }

  let wSum = 0;
  for (const w of profile.modWeights) wSum += w;
  for (let b = 0; b < B; b++) {
    const u = b / (B - 1);
    for (let m = 0; m < MOD_BAND_COUNT; m++) {
      // 高域バンドほど高速変調成分がわずかに優位
      const shift = 0.8 + 0.4 * (m / (MOD_BAND_COUNT - 1)) * u;
      modPower.push((profile.modWeights[m]! / Math.max(1e-6, wSum)) * shift);
    }
  }

  return {
    version: 1,
    name,
    bandCount: B,
    bandMean,
    bandCv,
    bandKurtosis,
    crossCorr,
    modPower,
  };
}

export const BUILTIN_TEXTURE_DNAS: Readonly<Record<TexturePresetName, TextureDna>> = {
  fire_crackle: buildPresetDna("fire_crackle", {
    tilt: -0.35, peakBand: 5, spread: 8.5, cv: 1.15, kurtBase: 3.2, kurtHigh: 16.5,
    neighborCorr: 0.48, longCorr: 0.34, modWeights: [0.28, 0.24, 0.16, 0.12, 0.11, 0.09],
  }),
  water_stream: buildPresetDna("water_stream", {
    tilt: 0.15, peakBand: 11, spread: 7.0, cv: 0.52, kurtBase: 2.8, kurtHigh: 5.5,
    neighborCorr: 0.62, longCorr: 0.15, modWeights: [0.18, 0.25, 0.24, 0.17, 0.10, 0.06],
  }),
  mud_squelch: buildPresetDna("mud_squelch", {
    tilt: -0.45, peakBand: 7, spread: 5.5, cv: 1.05, kurtBase: 5.0, kurtHigh: 11.0,
    neighborCorr: 0.72, longCorr: 0.28, modWeights: [0.14, 0.22, 0.28, 0.20, 0.11, 0.05],
  }),
  viscous_slime: buildPresetDna("viscous_slime", {
    tilt: -0.15, peakBand: 9, spread: 6.0, cv: 0.95, kurtBase: 4.2, kurtHigh: 13.0,
    neighborCorr: 0.68, longCorr: 0.22, modWeights: [0.22, 0.28, 0.22, 0.14, 0.09, 0.05],
  }),
  dry_sand: buildPresetDna("dry_sand", {
    tilt: 0.65, peakBand: 16, spread: 6.0, cv: 0.42, kurtBase: 2.6, kurtHigh: 6.8,
    neighborCorr: 0.38, longCorr: 0.08, modWeights: [0.06, 0.10, 0.16, 0.22, 0.24, 0.22],
  }),
  wet_cloth: buildPresetDna("wet_cloth", {
    tilt: -0.25, peakBand: 8, spread: 7.5, cv: 0.68, kurtBase: 3.1, kurtHigh: 5.0,
    neighborCorr: 0.58, longCorr: 0.18, modWeights: [0.25, 0.28, 0.22, 0.14, 0.07, 0.04],
  }),
  electric_arc: buildPresetDna("electric_arc", {
    tilt: 0.55, peakBand: 14, spread: 7.5, cv: 1.45, kurtBase: 6.5, kurtHigh: 19.0,
    neighborCorr: 0.64, longCorr: 0.42, modWeights: [0.08, 0.10, 0.14, 0.20, 0.24, 0.24],
  }),
  beast_throat: buildPresetDna("beast_throat", {
    tilt: -0.55, peakBand: 4, spread: 6.5, cv: 0.88, kurtBase: 3.6, kurtHigh: 7.5,
    neighborCorr: 0.76, longCorr: 0.35, modWeights: [0.16, 0.20, 0.26, 0.22, 0.11, 0.05],
  }),
  snow_crunch: buildPresetDna("snow_crunch", {
    tilt: 0.35, peakBand: 13, spread: 6.5, cv: 1.08, kurtBase: 4.0, kurtHigh: 14.0,
    neighborCorr: 0.54, longCorr: 0.24, modWeights: [0.10, 0.14, 0.20, 0.24, 0.19, 0.13],
  }),
  boiling_magma: buildPresetDna("boiling_magma", {
    tilt: -0.7, peakBand: 3, spread: 6.0, cv: 1.12, kurtBase: 5.5, kurtHigh: 12.5,
    neighborCorr: 0.7, longCorr: 0.38, modWeights: [0.34, 0.28, 0.18, 0.10, 0.06, 0.04],
  }),
};

/** 実録 WAV バッファから 24 バンド ERB 聴覚テクスチャ統計 DNA を抽出する（`segraph analyze --texture` 用）。 */
export function extractTextureDna(
  buf: StereoBuffer,
  sampleRate: number,
  name = "extracted",
): TextureDna {
  const fftSize = sampleRate > 48000 ? 2048 : 1024;
  const hop = fftSize >> 2;
  const mono = new Float64Array(buf.length);
  for (let i = 0; i < buf.length; i++) mono[i] = 0.5 * (buf.left[i]! + buf.right[i]!);

  const stft = analyzeStft(mono, fftSize, hop, false);
  const bank = getErbFilterBank(fftSize, sampleRate);
  const B = bank.bandCount;
  const T = Math.max(1, stft.numFrames);
  const stride = bank.half + 1;

  // 各フレームの ERB 振幅包絡 E[b][t] = sqrt(bandEnergy)
  const env: Float64Array[] = [];
  for (let b = 0; b < B; b++) env.push(new Float64Array(T));
  const reFrame = new Float64Array(fftSize);
  const imFrame = new Float64Array(fftSize);
  const tmpBand = new Float64Array(B);

  for (let t = 0; t < T; t++) {
    const base = t * stride;
    for (let k = 0; k <= bank.half; k++) {
      reFrame[k] = stft.re[base + k]!;
      imFrame[k] = stft.im[base + k]!;
    }
    computeErbBandEnergies(reFrame, imFrame, bank, tmpBand);
    for (let b = 0; b < B; b++) {
      env[b]![t] = Math.sqrt(Math.max(0, tmpBand[b]!));
    }
  }

  const bandMean = new Array<number>(B).fill(0);
  const bandStd = new Array<number>(B).fill(0);
  const bandCv = new Array<number>(B).fill(0);
  const bandKurtosis = new Array<number>(B).fill(3);

  let maxMean = 0;
  for (let b = 0; b < B; b++) {
    const e = env[b]!;
    let sum = 0;
    for (let t = 0; t < T; t++) sum += e[t]!;
    const mean = sum / T;
    bandMean[b] = mean;
    if (mean > maxMean) maxMean = mean;

    let m2 = 0;
    let m4 = 0;
    for (let t = 0; t < T; t++) {
      const d = e[t]! - mean;
      const d2 = d * d;
      m2 += d2;
      m4 += d2 * d2;
    }
    const variance = m2 / T;
    const std = Math.sqrt(variance);
    bandStd[b] = std;
    bandCv[b] = mean > 1e-9 ? clamp(std / mean, 0.05, 3.0) : 0.25;
    bandKurtosis[b] = variance > 1e-18 ? clamp((m4 / T) / (variance * variance), 1.5, 24.0) : 3.0;
  }
  const normMean = maxMean > 1e-9 ? 1 / maxMean : 1;
  for (let b = 0; b < B; b++) {
    bandMean[b] = clamp(bandMean[b]! * normMean, 0.001, 1.0);
  }

  // 24×24 帯域間相関行列
  const crossCorr = new Array<number>(B * B).fill(0);
  for (let i = 0; i < B; i++) {
    crossCorr[i * B + i] = 1;
    const si = bandStd[i]!;
    const mi = bandMean[i]! / normMean;
    const ei = env[i]!;
    for (let j = i + 1; j < B; j++) {
      const sj = bandStd[j]!;
      let r = 0;
      if (si > 1e-9 && sj > 1e-9) {
        const mj = bandMean[j]! / normMean;
        const ej = env[j]!;
        let cov = 0;
        for (let t = 0; t < T; t++) cov += (ei[t]! - mi) * (ej[t]! - mj);
        r = clamp(cov / (T * si * sj), -0.95, 0.95);
      }
      crossCorr[i * B + j] = r;
      crossCorr[j * B + i] = r;
    }
  }

  // 6 変調帯域パワー（フレームレートに対する対数分割）
  const modPower = new Array<number>(B * MOD_BAND_COUNT).fill(1 / MOD_BAND_COUNT);
  const frameRate = sampleRate / hop;
  const modN = nextPow2Clamped(Math.max(16, T), 4096);
  const mRe = new Float64Array(modN);
  const mIm = new Float64Array(modN);
  const modEdges = computeModBandEdges(frameRate);

  for (let b = 0; b < B; b++) {
    const e = env[b]!;
    const mean = bandMean[b]! / normMean;
    mRe.fill(0);
    mIm.fill(0);
    const copyLen = Math.min(T, modN);
    for (let t = 0; t < copyLen; t++) mRe[t] = e[t]! - mean;
    fftInPlace(mRe, mIm);
    const pwr = new Float64Array(MOD_BAND_COUNT);
    let totalP = 0;
    for (let k = 1; k <= (modN >> 1); k++) {
      const fMod = (k * frameRate) / modN;
      let mb = 0;
      while (mb < MOD_BAND_COUNT - 1 && fMod > modEdges[mb + 1]!) mb++;
      const p = mRe[k]! * mRe[k]! + mIm[k]! * mIm[k]!;
      pwr[mb] = pwr[mb]! + p;
      totalP += p;
    }
    for (let mb = 0; mb < MOD_BAND_COUNT; mb++) {
      modPower[b * MOD_BAND_COUNT + mb] = totalP > 1e-18 ? pwr[mb]! / totalP : 1 / MOD_BAND_COUNT;
    }
  }

  return {
    version: 1,
    name,
    bandCount: B,
    bandMean,
    bandCv,
    bandKurtosis,
    crossCorr,
    modPower,
  };
}

/** TextureDna を JSON 文字列へシリアライズする（compact 精度で ≤ 6KB に収める）。 */
export function serializeTextureDna(dna: TextureDna): string {
  const round3 = (arr: readonly number[]): number[] => arr.map((v) => Math.round(v * 1000) / 1000);
  return JSON.stringify({
    v: 1,
    n: dna.name,
    m: round3(dna.bandMean),
    cv: round3(dna.bandCv),
    k: round3(dna.bandKurtosis),
    // 上三角のみを格納してサイズを半分に圧縮（復元時に完全対称化）
    c: (() => {
      const out: number[] = [];
      for (let i = 0; i < dna.bandCount; i++) {
        for (let j = i + 1; j < dna.bandCount; j++) {
          out.push(Math.round((dna.crossCorr[i * dna.bandCount + j] ?? 0) * 1000) / 1000);
        }
      }
      return out;
    })(),
    p: round3(dna.modPower),
  });
}

/** シリアライズ済み DNA JSON 文字列を厳格検証・復元する。 */
export function parseTextureDnaString(
  raw: string,
): { readonly ok: true; readonly dna: TextureDna } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "dna 文字列が空です。" };
  if (trimmed.length > TEXTURE_DNA_MAX_CHARS) {
    return { ok: false, error: `dna 文字列が上限（${TEXTURE_DNA_MAX_CHARS} 文字）を超えています。` };
  }
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "dna は JSON オブジェクト形式で書きます。" };
    }
    obj = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, error: "dna の JSON 構文が不正です。" };
  }

  const B = ERB_BAND_COUNT;
  const mRaw = (obj.m ?? obj.bandMean) as unknown;
  const cvRaw = (obj.cv ?? obj.bandCv) as unknown;
  const kRaw = (obj.k ?? obj.bandKurtosis) as unknown;
  const cRaw = (obj.c ?? obj.crossCorr) as unknown;
  const pRaw = (obj.p ?? obj.modPower) as unknown;

  if (!Array.isArray(mRaw) || mRaw.length !== B || !mRaw.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
    return { ok: false, error: `dna.m（bandMean）は長さ ${B} の非負有限数値配列である必要があります。` };
  }
  if (!Array.isArray(cvRaw) || cvRaw.length !== B || !cvRaw.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
    return { ok: false, error: `dna.cv（bandCv）は長さ ${B} の非負有限数値配列である必要があります。` };
  }
  if (!Array.isArray(kRaw) || kRaw.length !== B || !kRaw.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 1)) {
    return { ok: false, error: `dna.k（bandKurtosis）は長さ ${B} の >=1 有限数値配列である必要があります。` };
  }
  if (!Array.isArray(pRaw) || pRaw.length !== B * MOD_BAND_COUNT || !pRaw.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
    return { ok: false, error: `dna.p（modPower）は長さ ${B * MOD_BAND_COUNT} の非負有限数値配列である必要があります。` };
  }

  const crossCorr = new Array<number>(B * B).fill(0);
  const expectedTri = (B * (B - 1)) / 2;
  if (Array.isArray(cRaw) && cRaw.length === expectedTri && cRaw.every((v) => typeof v === "number" && Number.isFinite(v))) {
    let idx = 0;
    for (let i = 0; i < B; i++) {
      crossCorr[i * B + i] = 1;
      for (let j = i + 1; j < B; j++) {
        const val = clamp(cRaw[idx++] as number, -0.99, 0.99);
        crossCorr[i * B + j] = val;
        crossCorr[j * B + i] = val;
      }
    }
  } else if (Array.isArray(cRaw) && cRaw.length === B * B && cRaw.every((v) => typeof v === "number" && Number.isFinite(v))) {
    for (let i = 0; i < B; i++) {
      crossCorr[i * B + i] = 1;
      for (let j = i + 1; j < B; j++) {
        const sym = clamp(0.5 * ((cRaw[i * B + j] as number) + (cRaw[j * B + i] as number)), -0.99, 0.99);
        crossCorr[i * B + j] = sym;
        crossCorr[j * B + i] = sym;
      }
    }
  } else {
    return { ok: false, error: `dna.c（crossCorr）は長さ ${expectedTri}（上三角）または ${B * B} の数値配列である必要があります。` };
  }

  return {
    ok: true,
    dna: {
      version: 1,
      name: typeof obj.n === "string" ? obj.n : typeof obj.name === "string" ? obj.name : "custom",
      bandCount: B,
      bandMean: mRaw.map((v) => clamp(v as number, 0.001, 2)),
      bandCv: cvRaw.map((v) => clamp(v as number, 0.05, 3)),
      bandKurtosis: kRaw.map((v) => clamp(v as number, 1.5, 24)),
      crossCorr,
      modPower: pRaw.map((v) => clamp(v as number, 0, 10)),
    },
  };
}

function nextPow2Clamped(n: number, maxPow2: number): number {
  let p = 16;
  while (p < n && p < maxPow2) p <<= 1;
  return p;
}

function computeModBandEdges(frameRate: number): readonly number[] {
  const nyq = Math.max(8, frameRate * 0.48);
  const lo = Math.min(2.0, nyq * 0.08);
  const ratio = Math.pow(nyq / lo, 1 / MOD_BAND_COUNT);
  const edges: number[] = [0];
  let f = lo;
  for (let i = 1; i < MOD_BAND_COUNT; i++) {
    f *= ratio;
    edges.push(f);
  }
  edges.push(nyq);
  return edges;
}

/** 1 つの定常 DNA に対する 24×T 包絡行列を反復統計射影で合成する（正値領域＋収縮 Cholesky＋最良反復保持）。 */
function projectEnvelopesToDna(
  baseEnv: readonly Float64Array[],
  dna: TextureDna,
  frameRate: number,
  crossCoupling: number,
  modRate: number,
  iterations: number,
  seed: number,
): Float64Array[] {
  const B = ERB_BAND_COUNT;
  const T = baseEnv[0]!.length;
  const cur: Float64Array[] = [];
  for (let b = 0; b < B; b++) {
    const arr = new Float64Array(T);
    arr.set(baseEnv[b]!);
    cur.push(arr);
  }

  // 相関行列を crossCoupling で単位行列と補間し、安全コレスキー分解
  const scaledCorr = new Float64Array(B * B);
  for (let i = 0; i < B; i++) {
    for (let j = 0; j < B; j++) {
      scaledCorr[i * B + j] = i === j ? 1 : dna.crossCorr[i * B + j]! * crossCoupling;
    }
  }
  const targetChol = safeCholesky(scaledCorr, B);
  const modN = nextPow2Clamped(Math.max(16, T), 8192);
  const mRe = new Float64Array(modN);
  const mIm = new Float64Array(modN);
  const modEdges = computeModBandEdges(frameRate);
  const rng = new Prng(seed, 0x7e41);

  let bestErr = Number.POSITIVE_INFINITY;
  const best: Float64Array[] = cur.map((a) => new Float64Array(a));

  const iters = Math.max(1, Math.min(12, Math.round(iterations)));
  const effModRate = clampFinite(modRate, 0.25, Math.min(4.0, (frameRate * 0.45) / 32));

  for (let it = 0; it < iters; it++) {
    // (1) 変調スペクトル整合（各バンド包絡の 6 変調帯域パワー比を整合）
    if (T >= 8) {
      for (let b = 0; b < B; b++) {
        const e = cur[b]!;
        let mean = 0;
        for (let t = 0; t < T; t++) mean += e[t]!;
        mean /= T;

        mRe.fill(0);
        mIm.fill(0);
        const usable = Math.min(T, modN);
        for (let t = 0; t < usable; t++) mRe[t] = e[t]! - mean;
        fftInPlace(mRe, mIm);

        const curP = new Float64Array(MOD_BAND_COUNT);
        let curTotal = 0;
        const binBand = new Int32Array((modN >> 1) + 1);
        for (let k = 1; k <= (modN >> 1); k++) {
          const fMod = ((k * frameRate) / modN) / effModRate;
          let mb = 0;
          while (mb < MOD_BAND_COUNT - 1 && fMod > modEdges[mb + 1]!) mb++;
          binBand[k] = mb;
          const p = mRe[k]! * mRe[k]! + mIm[k]! * mIm[k]!;
          curP[mb] = curP[mb]! + p;
          curTotal += p;
        }

        if (curTotal > 1e-16) {
          let tgtTotal = 0;
          for (let mb = 0; mb < MOD_BAND_COUNT; mb++) tgtTotal += dna.modPower[b * MOD_BAND_COUNT + mb]!;
          const invTgt = tgtTotal > 1e-12 ? 1 / tgtTotal : 1 / MOD_BAND_COUNT;
          for (let k = 1; k <= (modN >> 1); k++) {
            const mb = binBand[k]!;
            const tgtFrac = dna.modPower[b * MOD_BAND_COUNT + mb]! * invTgt;
            const curFrac = curP[mb]! / curTotal;
            const g = clamp(Math.sqrt((tgtFrac + 1e-4) / (curFrac + 1e-4)), 0.25, 4.0);
            mRe[k] = mRe[k]! * g;
            mIm[k] = mIm[k]! * g;
            if (k < (modN >> 1)) {
              mRe[modN - k] = mRe[k]!;
              mIm[modN - k] = -mIm[k]!;
            }
          }
          ifftInPlace(mRe, mIm);
          for (let t = 0; t < usable; t++) {
            // 非負領域に厳格保持
            e[t] = Math.max(1e-5, mean + mRe[t]!);
          }
        }
      }
    }

    // (2) 帯域間相関射影（標準化→現在相関の白化近似＋ターゲット Cholesky 適用→非負復元）
    if (crossCoupling > 0.01 && T >= 4) {
      const means = new Float64Array(B);
      const stds = new Float64Array(B);
      const Z: Float64Array[] = [];
      for (let b = 0; b < B; b++) {
        const e = cur[b]!;
        let s = 0;
        for (let t = 0; t < T; t++) s += e[t]!;
        const m = s / T;
        means[b] = m;
        let v = 0;
        for (let t = 0; t < T; t++) {
          const d = e[t]! - m;
          v += d * d;
        }
        const sd = Math.sqrt(v / T);
        stds[b] = sd;
        const zb = new Float64Array(T);
        const inv = sd > 1e-7 ? 1 / sd : 0;
        for (let t = 0; t < T; t++) {
          zb[t] = inv > 0 ? (e[t]! - m) * inv : rng.nextBipolar() * 0.2;
        }
        Z.push(zb);
      }

      // 現在相関の逆平方根で簡易脱相関しつつ目標相関をブレンド
      const curCorr = new Float64Array(B * B);
      for (let i = 0; i < B; i++) {
        curCorr[i * B + i] = 1;
        for (let j = i + 1; j < B; j++) {
          let c = 0;
          const zi = Z[i]!;
          const zj = Z[j]!;
          for (let t = 0; t < T; t++) c += zi[t]! * zj[t]!;
          const r = clamp(c / T, -0.95, 0.95);
          curCorr[i * B + j] = r;
          curCorr[j * B + i] = r;
        }
      }
      const curChol = safeCholesky(curCorr, B);
      // 下三角前進代入で白化 W = curChol^-1 * Z
      const W: Float64Array[] = Array.from({ length: B }, () => new Float64Array(T));
      for (let i = 0; i < B; i++) {
        const diag = Math.max(1e-4, curChol[i * B + i]!);
        const wi = W[i]!;
        const zi = Z[i]!;
        for (let t = 0; t < T; t++) {
          let val = zi[t]!;
          for (let k = 0; k < i; k++) val -= curChol[i * B + k]! * W[k]![t]!;
          wi[t] = val / diag;
        }
      }

      // 目標相関 Y = targetChol * W
      for (let i = 0; i < B; i++) {
        const e = cur[i]!;
        const m = means[i]!;
        const sd = Math.max(1e-5, stds[i]!);
        for (let t = 0; t < T; t++) {
          let y = 0;
          for (let k = 0; k <= i; k++) y += targetChol[i * B + k]! * W[k]![t]!;
          e[t] = Math.max(1e-5, m + y * sd);
        }
      }
    }

    // (3) 正値領域べき乗モーメント整合（mean / std / kurtosis を単調二分探索で安全整合）
    let errSum = 0;
    for (let b = 0; b < B; b++) {
      const e = cur[b]!;
      const targetMean = Math.max(1e-4, dna.bandMean[b]!);
      const targetKurt = clamp(dna.bandKurtosis[b]!, 1.5, 22);
      const targetCv = clamp(dna.bandCv[b]!, 0.05, 3.0);

      // 非負信号 e >= 0 に対する単調べき乗変換 e^γ で尖度を高速整合（8 ステップ二分探索）
      let loG = 0.35;
      let hiG = 3.2;
      let bestG = 1.0;
      let bestKDiff = Number.POSITIVE_INFINITY;
      for (let step = 0; step < 8; step++) {
        const g = 0.5 * (loG + hiG);
        let s1 = 0;
        for (let t = 0; t < T; t++) s1 += Math.pow(e[t]!, g);
        const m = s1 / T;
        let m2 = 0;
        let m4 = 0;
        for (let t = 0; t < T; t++) {
          const d = Math.pow(e[t]!, g) - m;
          const d2 = d * d;
          m2 += d2;
          m4 += d2 * d2;
        }
        const v = m2 / T;
        const kVal = v > 1e-18 ? (m4 / T) / (v * v) : 3.0;
        const diff = Math.abs(kVal - targetKurt);
        if (diff < bestKDiff) {
          bestKDiff = diff;
          bestG = g;
        }
        if (kVal < targetKurt) loG = g;
        else hiG = g;
      }

      let s1 = 0;
      for (let t = 0; t < T; t++) {
        const v = Math.pow(e[t]!, bestG);
        e[t] = v;
        s1 += v;
      }
      const mNow = s1 / T;
      let vNow = 0;
      for (let t = 0; t < T; t++) {
        const d = e[t]! - mNow;
        vNow += d * d;
      }
      const sdNow = Math.sqrt(vNow / T);
      const targetStd = targetMean * targetCv;
      const scale = sdNow > 1e-9 ? targetStd / sdNow : 1;

      for (let t = 0; t < T; t++) {
        e[t] = Math.max(1e-5, targetMean + (e[t]! - mNow) * scale);
      }
      errSum += bestKDiff;
    }

    if (Number.isFinite(errSum) && errSum < bestErr) {
      bestErr = errSum;
      for (let b = 0; b < B; b++) best[b]!.set(cur[b]!);
    }
  }

  return best;
}

export interface TextureSynthesisOptions {
  readonly dnaA: TextureDna;
  readonly dnaB: TextureDna | null;
  readonly morphAt: (sampleIdx: number) => number;
  readonly intermittencyAt: (sampleIdx: number) => number;
  readonly crossCoupling: number;
  readonly modRate: number;
  readonly carrierPreserve: number;
  readonly iterations: number;
  readonly seed: number;
  readonly mix: number;
  readonly gainAt: (sampleIdx: number) => number;
  readonly numSamples: number;
  readonly totalSamples: number;
  readonly sampleRate: number;
  readonly loop: boolean;
  readonly carrier: StereoBuffer | null;
}

/**
 * STFT 領域 ERB 包絡射影による高速・決定論的テクスチャ合成／キャリア統計転写。
 * loop: true 時は 1 周期を周期 STFT で合成し 3 周期へタイリングすることで任意長 numSamples で完全シームレスを保証する。
 */
export function synthesizeTexture(opts: TextureSynthesisOptions): StereoBuffer {
  const { sampleRate: sr, numSamples, totalSamples, loop, carrier } = opts;
  const out = createStereoBuffer(totalSamples);
  const workLen = loop ? numSamples : totalSamples;
  const fftSize = sr > 48000 ? 2048 : 1024;
  const hop = fftSize >> 2;
  const bank = getErbFilterBank(fftSize, sr);
  const B = bank.bandCount;

  // 初期キャリア（L/R 独立位相：外部入力があればそれを使用、無ければシード付き広帯域ノイズ）
  const srcL = new Float64Array(workLen);
  const srcR = new Float64Array(workLen);
  if (carrier) {
    const srcOffset = loop ? numSamples * 2 : 0;
    for (let i = 0; i < workLen; i++) {
      const idx = Math.min(carrier.length - 1, srcOffset + i);
      srcL[i] = carrier.left[idx]!;
      srcR[i] = carrier.right[idx]!;
    }
  } else {
    // モノラル耐性を保ちつつ自然なステレオ広がりを得るため、共通 Mid + 独立 Side で初期キャリアを生成する
    const rngM = new Prng(opts.seed, 0x31a5);
    const rngS = new Prng(opts.seed, 0x9c4b);
    for (let i = 0; i < workLen; i++) {
      const m = rngM.nextBipolar() * 0.42;
      const s = rngS.nextBipolar() * 0.24;
      srcL[i] = m + s;
      srcR[i] = m - s;
    }
  }

  // 1 回の順 STFT（ステレオ L/R）
  const stftL = analyzeStft(srcL, fftSize, hop, loop);
  const stftR = analyzeStft(srcR, fftSize, hop, loop);
  const T = stftL.numFrames;
  const stride = bank.half + 1;
  const frameRate = sr / hop;

  // 共有ステレオ平均 ERB 包絡行列を抽出（L/R 同一ゲイン適用でステレオ像を保護）
  const baseEnv: Float64Array[] = Array.from({ length: B }, () => new Float64Array(T));
  const reTmp = new Float64Array(fftSize);
  const imTmp = new Float64Array(fftSize);
  const bandTmpL = new Float64Array(B);
  const bandTmpR = new Float64Array(B);
  let maxEnv = 0;

  for (let t = 0; t < T; t++) {
    const off = t * stride;
    for (let k = 0; k <= bank.half; k++) {
      reTmp[k] = stftL.re[off + k]!;
      imTmp[k] = stftL.im[off + k]!;
    }
    computeErbBandEnergies(reTmp, imTmp, bank, bandTmpL);
    for (let k = 0; k <= bank.half; k++) {
      reTmp[k] = stftR.re[off + k]!;
      imTmp[k] = stftR.im[off + k]!;
    }
    computeErbBandEnergies(reTmp, imTmp, bank, bandTmpR);

    for (let b = 0; b < B; b++) {
      const e = Math.sqrt(Math.max(0, 0.5 * (bandTmpL[b]! + bandTmpR[b]!)));
      baseEnv[b]![t] = e;
      if (e > maxEnv) maxEnv = e;
    }
  }

  // 無音キャリアなら安全にゼロ出力
  if (maxEnv <= 1e-8) return out;

  // 共有シードから DNA A（必要に応じ DNA B も）へ包絡行列を統計射影
  const projA = projectEnvelopesToDna(
    baseEnv,
    opts.dnaA,
    frameRate,
    opts.crossCoupling,
    opts.modRate,
    opts.iterations,
    opts.seed,
  );
  const useMorph = opts.dnaB !== null;
  const projB = useMorph
    ? projectEnvelopesToDna(
        baseEnv,
        opts.dnaB!,
        frameRate,
        opts.crossCoupling,
        opts.modRate,
        opts.iterations,
        opts.seed,
      )
    : null;

  // loop: true 時、非 2 の冪フレーム数 T でも境界前後 40ms の RMS・包絡が完全一致するよう円環平均へ滑らかに接続
  if (loop && T >= 8) {
    const blendEnvs = (envs: Float64Array[]): void => {
      const span = Math.min(10, Math.max(4, T >> 2));
      for (let b = 0; b < B; b++) {
        const e = envs[b]!;
        let seamSum = 0;
        const avgWin = Math.min(span, 6);
        for (let k = 0; k < avgWin; k++) {
          seamSum += e[k]! + e[T - 1 - k]!;
        }
        const seamMean = seamSum / (2 * avgWin);
        for (let k = 0; k < span; k++) {
          const w = 0.5 * (1 + Math.cos((Math.PI * (k + 0.5)) / span));
          e[k] = e[k]! * (1 - w) + seamMean * w;
          e[T - 1 - k] = e[T - 1 - k]! * (1 - w) + seamMean * w;
        }
      }
    };
    blendEnvs(projA);
    if (projB) blendEnvs(projB);
  }

  // 各フレームの目標包絡へ morph(t)・intermittency(t)・carrierPreserve を適用し、キャリアスペクトルへ乗算
  const relFloor = maxEnv * 1e-3;
  const preserve = carrier ? clampFinite(opts.carrierPreserve, 0, 1) : 0;

  // 出力ヘッドルーム安定化のため投影包絡の RMS スケールを把握
  let projEnergy = 0;
  for (let b = 0; b < B; b++) {
    for (let t = 0; t < T; t++) {
      const v = projA[b]![t]!;
      projEnergy += v * v;
    }
  }
  const projRms = Math.sqrt(projEnergy / Math.max(1, B * T));
  const targetScale = carrier ? maxEnv * 0.45 / Math.max(1e-6, projRms) : 0.14 / Math.max(1e-6, projRms);

  const modCycleOffset = loop ? numSamples * 2 : 0;
  for (let t = 0; t < T; t++) {
    const rawCenter = stftL.frameStarts[t]! + (fftSize >> 1);
    const wrappedCenter = loop ? ((rawCenter % workLen) + workLen) % workLen : clamp(rawCenter, 0, workLen - 1);
    const evalIdx = Math.min(totalSamples - 1, modCycleOffset + wrappedCenter);
    const mFrac = useMorph ? clampFinite(opts.morphAt(evalIdx), 0, 1) : 0;
    const inter = clampFinite(opts.intermittencyAt(evalIdx), 0.2, 3.0);

    // 各 ERB バンドのターゲット包絡比を算出
    const bandGain = new Float64Array(B);
    for (let b = 0; b < B; b++) {
      const eCur = baseEnv[b]![t]!;
      const eA = projA[b]![t]!;
      const eTargetRaw = projB ? eA * (1 - mFrac) + projB[b]![t]! * mFrac : eA;
      // intermittency による局所尖度（ダイナミックコントラスト）シェーピング
      const bandMeanRef = Math.max(1e-4, projB ? opts.dnaA.bandMean[b]! * (1 - mFrac) + opts.dnaB!.bandMean[b]! * mFrac : opts.dnaA.bandMean[b]!);
      const shaped = bandMeanRef * Math.pow(Math.max(1e-4, eTargetRaw / bandMeanRef), inter);
      const eTarget = shaped * targetScale;
      const blended = preserve > 0 ? eCur * preserve + eTarget * (1 - preserve) : eTarget;
      bandGain[b] = clampFinite(blended / (eCur + relFloor), 0, 16);
    }

    // ERB 重み二乗和 Σ_b W_b(k)^2 = 1 により、各周波数ビン k の滑らかな実ゲインを合成（キャリア位相を完全保持！）
    const off = t * stride;
    for (let k = 0; k <= bank.half; k++) {
      let gBin = 0;
      for (let b = 0; b < B; b++) {
        const w = bank.weights[b]![k]!;
        if (w > 1e-12) gBin += w * w * bandGain[b]!;
      }
      stftL.re[off + k] = stftL.re[off + k]! * gBin;
      stftL.im[off + k] = stftL.im[off + k]! * gBin;
      stftR.re[off + k] = stftR.re[off + k]! * gBin;
      stftR.im[off + k] = stftR.im[off + k]! * gBin;
    }
  }

  // 1 回の逆 STFT
  const wetL = synthesizeStft(stftL);
  const wetR = synthesizeStft(stftR);

  const wetMix = carrier ? clampFinite(opts.mix, 0, 1) : 1;
  const dryMix = 1 - wetMix;

  if (loop) {
    // ループ時の 6 サンプル微細境界結合はウェット信号のみへ適用し、mix=0 のドライ素通しを 1 ビットも改変しない
    if (numSamples >= 16) {
      const stitch = (arr: Float64Array): void => {
        const mid = 0.5 * (arr[0]! + arr[numSamples - 1]!);
        const halfLen = 6;
        for (let k = 0; k < halfLen; k++) {
          const w = 0.5 * (1 + Math.cos((Math.PI * (k + 0.5)) / halfLen));
          arr[k] = arr[k]! * (1 - w) + mid * w;
          arr[numSamples - 1 - k] = arr[numSamples - 1 - k]! * (1 - w) + mid * w;
        }
      };
      stitch(wetL);
      stitch(wetR);
    }
    const cycL = new Float64Array(numSamples);
    const cycR = new Float64Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
      cycL[i] = srcL[i]! * dryMix + wetL[i]! * wetMix;
      cycR[i] = srcR[i]! * dryMix + wetR[i]! * wetMix;
    }
    for (let c = 0; c < 3; c++) {
      const base = c * numSamples;
      for (let i = 0; i < numSamples && base + i < totalSamples; i++) {
        const g = dbToGain(opts.gainAt(base + i));
        out.left[base + i] = cycL[i]! * g;
        out.right[base + i] = cycR[i]! * g;
      }
    }
  } else {
    for (let i = 0; i < totalSamples; i++) {
      const g = dbToGain(opts.gainAt(i));
      out.left[i] = (srcL[i]! * dryMix + wetL[i]! * wetMix) * g;
      out.right[i] = (srcR[i]! * dryMix + wetR[i]! * wetMix) * g;
    }
  }

  return out;
}
