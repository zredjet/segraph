// 3 層バンドリミテッド JSON サーフェス場＆リズム→物体・動作逆設計ソルバ（Wave 26 柱 4）。
// 層 A（速度結合・コサイン漸減オクターブ粗さ＝静止時 DC=0）、層 B（マクロ歯列）、層 C（摩耗する離散ディフェクト）と、
// 目標イベント時刻列から物理構造と運動軌跡を逆算する invertRhythmToSurface を提供する。

import { clamp, clampFinite, createStereoBuffer, dbToGain, type StereoBuffer } from "./buffer";
import { Prng, seedMix } from "./prng";
import { ZdfSvf } from "./svf";

export const MAX_SURFACE_TEETH = 128;
export const MAX_SURFACE_DEFECTS = 64;

export interface SurfaceDefect {
  readonly posMm: number;
  readonly strength: number;
  readonly durability: number;
}

export interface ParsedTeethSpec {
  readonly positionsMm: readonly number[];
}

export function parseTeethSpec(
  spec: string,
  lengthMm: number,
): { readonly ok: true; readonly teeth: readonly number[] } | { readonly ok: false; readonly error: string } {
  const trimmed = spec.trim();
  if (!trimmed) return { ok: true, teeth: [] };

  const uniMatch = /^uniform\s*:\s*([0-9.]+)(?:\s*:\s*([0-9.]+))?$/i.exec(trimmed);
  if (uniMatch) {
    const step = Number(uniMatch[1]);
    const startOffset = uniMatch[2] !== undefined ? Number(uniMatch[2]) : step * 0.5;
    if (!Number.isFinite(step) || step < 0.5 || step > 500) {
      return { ok: false, error: `teethSpec の uniform 間隔 "${uniMatch[1]}" は 0.5〜500 mm にしてください。` };
    }
    if (!Number.isFinite(startOffset) || startOffset < 0 || startOffset > lengthMm) {
      return { ok: false, error: `teethSpec の開始オフセットが範囲外です。` };
    }
    const teeth: number[] = [];
    for (let x = startOffset; x <= lengthMm + 1e-6 && teeth.length < MAX_SURFACE_TEETH; x += step) {
      teeth.push(Math.round(x * 1000) / 1000);
    }
    return { ok: true, teeth };
  }

  const tokens = trimmed.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length > MAX_SURFACE_TEETH) {
    return { ok: false, error: `teethSpec の歯数は最大 ${MAX_SURFACE_TEETH} 個です。` };
  }
  const teeth: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const v = Number(tokens[i]);
    if (!Number.isFinite(v) || v < 0 || v > 10000) {
      return { ok: false, error: `teethSpec[${i}] "${tokens[i]}" は 0〜10000 mm の有限数にしてください。` };
    }
    teeth.push(v);
  }
  teeth.sort((a, b) => a - b);
  return { ok: true, teeth };
}

export function parseDefectsSpec(
  spec: string,
): { readonly ok: true; readonly defects: readonly SurfaceDefect[] } | { readonly ok: false; readonly error: string } {
  const trimmed = spec.trim();
  if (!trimmed) return { ok: true, defects: [] };

  const tokens = trimmed.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length > MAX_SURFACE_DEFECTS) {
    return { ok: false, error: `defectsSpec のディフェクト数は最大 ${MAX_SURFACE_DEFECTS} 個です。` };
  }
  const defects: SurfaceDefect[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const parts = tokens[i]!.split(":").map((s) => s.trim());
    if (parts.length < 2 || parts.length > 3) {
      return { ok: false, error: `defectsSpec[${i}] "${tokens[i]}" は "posMm:strength[:durability]" 形式で書きます。` };
    }
    const posMm = Number(parts[0]);
    const strength = Number(parts[1]);
    const durability = parts[2] !== undefined && parts[2] !== "" ? Number(parts[2]) : 999;
    if (!Number.isFinite(posMm) || posMm < 0 || posMm > 10000) {
      return { ok: false, error: `defectsSpec[${i}] の座標 "${parts[0]}" が範囲外です。` };
    }
    if (!Number.isFinite(strength) || strength <= 0 || strength > 5) {
      return { ok: false, error: `defectsSpec[${i}] の強度 "${parts[1]}" は (0, 5] にしてください。` };
    }
    if (!Number.isFinite(durability) || durability < 1 || durability > 10000) {
      return { ok: false, error: `defectsSpec[${i}] の耐久値 "${parts[2]}" は 1〜10000 にしてください。` };
    }
    defects.push({ posMm, strength, durability });
  }
  defects.sort((a, b) => a.posMm - b.posMm);
  return { ok: true, defects };
}

/** 空間座標 x（mm）に対する滑らかな値ノイズの解析微分 h'(x) を返す（period 指定時は完全周期化）。 */
function spatialSlopeNoise(x: number, seed: number, periodCells = 0): number {
  const xi = Math.floor(x);
  const f = x - xi;
  // 5 次エルミート補間（C2 連続）の解析導関数
  const d = 30 * f * f * (f * (f - 2) + 1);
  const i0 = periodCells > 0 ? ((xi % periodCells) + periodCells) % periodCells : xi;
  const i1 = periodCells > 0 ? (((xi + 1) % periodCells) + periodCells) % periodCells : xi + 1;
  const h0 = ((seedMix(seed, i0 * 374761393) >>> 8) / 0x00ffffff) * 2 - 1;
  const h1 = ((seedMix(seed, i1 * 374761393) >>> 8) / 0x00ffffff) * 2 - 1;
  return (h1 - h0) * d;
}

export interface SurfaceRenderOptions {
  readonly lengthMm: number;
  readonly posMmAt: (sampleIdx: number) => number;
  readonly isPosConstant: boolean;
  readonly autoScan: boolean;
  readonly direction: "forward" | "reverse" | "oscillate";
  readonly speedScale: number;
  readonly stopAt: number;
  readonly contactRadiusMm: number;
  readonly pressureAt: (sampleIdx: number) => number;
  readonly roughness: number;
  readonly grainScaleMm: number;
  readonly teeth: readonly number[];
  readonly defects: readonly SurfaceDefect[];
  readonly wearRate: number;
  readonly outputMode: "excitation" | "friction";
  readonly seed: number;
  readonly gainAt: (sampleIdx: number) => number;
  readonly numSamples: number;
  readonly totalSamples: number;
  readonly sampleRate: number;
  readonly loop: boolean;
}

/**
 * 3 層バンドリミテッド表面モデルをサンプル精度で走査し、摩擦／励振信号を合成する。
 * - 層 A: 1-pole 平滑化速度に基づくコサイン漸減オクターブ粗さ（静止時は厳密 DC=0）
 * - 層 B: 1 サンプル内の複数歯交差をサブサンプル時刻で漏れなく帯域制限インパルス合成
 * - 層 C: 空間ヒステリシス付き摩耗耐久ディフェクト（loop: true 時は周期境界で耐久リセット）
 */
export function renderSurfaceAudio(opts: SurfaceRenderOptions): StereoBuffer {
  const { sampleRate: sr, numSamples, totalSamples, loop } = opts;
  const out = createStereoBuffer(totalSamples);
  const lenMm = clampFinite(opts.lengthMm, 5, 10000);
  const radiusMm = clampFinite(opts.contactRadiusMm, 0.2, 50);
  const grainMm = clampFinite(opts.grainScaleMm, 0.2, 50);
  const roughAmt = clampFinite(opts.roughness, 0, 1);
  const stopAt = clampFinite(opts.stopAt, 0.05, 1.0);
  const speedScale = clampFinite(opts.speedScale, 0.1, 4.0);
  const wearRate = clampFinite(opts.wearRate, 0, 1);

  // 1-pole 速度平滑化（τ ≈ 1.5ms）により 32 サンプル制御ブロックの階段ノイズを除去
  const velAlpha = 1 - Math.exp(-1 / Math.max(1, sr * 0.0015));
  const hysteresisMm = Math.max(0.2, radiusMm * 0.25);

  const teeth = opts.teeth;
  const defects = opts.defects;
  const defectRemaining = new Float64Array(defects.length);
  const defectArmed = new Uint8Array(defects.length);
  const resetDefects = (): void => {
    for (let d = 0; d < defects.length; d++) {
      defectRemaining[d] = defects[d]!.durability;
      defectArmed[d] = 1;
    }
  };
  resetDefects();

  // インパルス共鳴リング（歯・ディフェクト交差時の短い帯域制限減衰インパルス）
  const svfL = new ZdfSvf();
  const svfR = new ZdfSvf();
  const fricBodyL = new ZdfSvf();
  const fricBodyR = new ZdfSvf();
  svfL.setParams("bandpass", clamp(1800 / Math.sqrt(radiusMm), 350, sr * 0.35), 2.2, 0, sr);
  svfR.setParams("bandpass", clamp(1920 / Math.sqrt(radiusMm), 350, sr * 0.35), 2.2, 0, sr);
  fricBodyL.setParams("bandpass", 920, 1.6, 0, sr);
  fricBodyR.setParams("bandpass", 1040, 1.6, 0, sr);

  let rng = new Prng(opts.seed, 0x50fa);

  // 自動掃引時の位置関数
  const computeAutoPos = (inCycleSample: number): number => {
    const uRaw = inCycleSample / Math.max(1, numSamples - 1);
    const uScaled = Math.min(stopAt, uRaw * speedScale);
    if (opts.direction === "forward") {
      return uScaled * lenMm;
    }
    if (opts.direction === "reverse") {
      return (1 - uScaled) * lenMm;
    }
    // oscillate: ループ時は整数往復へスナップして完全シームレス
    const cyclesPerLoop = loop ? Math.max(1, Math.round(speedScale)) : speedScale;
    const phase = Math.min(stopAt * cyclesPerLoop, uRaw * cyclesPerLoop);
    const tri = 1 - Math.abs(((phase * 2) % 2) - 1);
    return tri * lenMm;
  };

  const resolvePosAt = (sampleIdx: number, inCycleSample: number): number => {
    if (opts.autoScan && opts.isPosConstant) {
      return computeAutoPos(inCycleSample);
    }
    const p = clampFinite(opts.posMmAt(sampleIdx), 0, lenMm);
    return opts.direction === "reverse" ? lenMm - p : p;
  };

  // prevPos も同一の方向変換で初期化（reverse 静止時にサンプル 0 で全歯発火する事故を防止）
  let prevPos = resolvePosAt(0, 0);
  let smoothVel = 0;
  let globalWear = 0;
  const wearLeak = loop ? Math.exp(-3.0 / Math.max(1, numSamples)) : 1.0;
  let toothImpulseL = 0;
  let toothImpulseR = 0;
  const impDecay = Math.exp(-1 / Math.max(2, sr * 0.0022));

  // 6 オクターブの空間周波数（1/grainMm から 32/grainMm）
  const OCTAVES = 6;
  const octBaseFreq = 1 / grainMm; // cycles / mm
  const periodicWrapNoise = loop && opts.direction !== "oscillate";

  for (let i = 0; i < totalSamples; i++) {
    const inCycle = loop ? i % numSamples : i;
    const isCycleStart = loop && i > 0 && inCycle === 0;
    if (isCycleStart) {
      resetDefects();
      rng = new Prng(opts.seed, 0x50fa);
    }

    const rawPos = resolvePosAt(i, inCycle);

    // ループ境界ラップ時の大ジャンプはリフトオフ扱いとし、全歯を一斉発火させない
    const deltaMm = isCycleStart ? 0 : rawPos - prevPos;
    const instVel = deltaMm * sr; // mm/s
    smoothVel += (instVel - smoothVel) * velAlpha;
    const absVel = Math.abs(smoothVel);
    const press = clampFinite(opts.pressureAt(i), 0, 2);

    // 層 A: 速度結合・コサイン漸減オクターブ粗さ（v = 0 で厳密 0）
    let microSig = 0;
    if (roughAmt > 1e-5 && absVel > 1e-3 && press > 1e-5) {
      const kMax = (0.42 * sr) / Math.max(absVel, 1e-3);
      const kLo = kMax * 0.5;
      const velNorm = Math.min(1.5, absVel / 320);
      const wearAtten = 1 / (1 + globalWear * 0.8);

      for (let oct = 0; oct < OCTAVES; oct++) {
        const kOct = octBaseFreq * (1 << oct);
        if (kOct >= kMax) break;
        // [0.5*kMax, kMax] で滑らかなコサイン漸減（ナイキスト帯域制限・オクターブ切替クリックゼロ）
        let bandWeight = 1;
        if (kOct > kLo) {
          const frac = (kOct - kLo) / Math.max(1e-9, kMax - kLo);
          bandWeight = 0.5 * (1 + Math.cos(Math.PI * frac));
        }
        // 接触半径による空間開口ローパス（大きいほど微細凹凸が滑らかに平均化される）
        const apertureArg = kOct * radiusMm * 0.35;
        const contactWeight = Math.exp(-0.5 * apertureArg * apertureArg);
        const octAmp = Math.pow(0.62, oct) * bandWeight * contactWeight;
        const periodCells = periodicWrapNoise ? Math.max(2, Math.round(lenMm * kOct)) : 0;
        const coord = periodicWrapNoise ? (rawPos / lenMm) * periodCells : rawPos * kOct;
        microSig += spatialSlopeNoise(coord, seedMix(opts.seed, oct + 1), periodCells) * octAmp;
      }
      microSig *= roughAmt * velNorm * press * wearAtten * 0.35;
      if (wearRate > 0) {
        globalWear = Math.min(2, globalWear * wearLeak + absVel * press * wearRate * 1e-7);
      }
    }

    // 層 B & 層 C: [prevPos, rawPos] 間の全交差を進行方向順に漏れなく検出
    let hitEnergyL = 0;
    let hitEnergyR = 0;
    if (!isCycleStart && Math.abs(deltaMm) > 1e-9 && press > 1e-5) {
      const dir = deltaMm > 0 ? 1 : -1;
      const loX = dir > 0 ? prevPos : rawPos;
      const hiX = dir > 0 ? rawPos : prevPos;
      const velBoost = clamp(Math.sqrt(Math.max(0.05, absVel / 220)), 0.15, 2.2);

      // 層 B: マクロ歯列
      for (let ti = 0; ti < teeth.length; ti++) {
        const tx = teeth[ti]!;
        const crossed = dir > 0 ? (tx > loX && tx <= hiX) : (tx >= loX && tx < hiX);
        if (!crossed) continue;
        // 歯ごとの固有微小キャラクター（位置由来シードなので往復で同じ歯は同じ音色！）
        const toothHash = seedMix(opts.seed, Math.round(tx * 100) + 0x1000);
        const tr = new Prng(toothHash, 7);
        const strike = (0.75 + 0.35 * tr.nextFloat()) * press * velBoost;
        hitEnergyL += strike * (0.9 + 0.2 * tr.nextFloat());
        hitEnergyR += strike * (0.9 + 0.2 * tr.nextFloat());
      }

      // 層 C: 摩耗耐久ディフェクト（接触がヒステリシス帯を離れるまで再アームせず往復ジッター枯渇を防止）
      for (let di = 0; di < defects.length; di++) {
        const def = defects[di]!;
        const dx = def.posMm;
        if (!defectArmed[di]) {
          if (Math.abs(rawPos - dx) >= hysteresisMm) {
            defectArmed[di] = 1;
          }
          continue;
        }
        const crossed = dir > 0 ? (dx > loX && dx <= hiX) : (dx >= loX && dx < hiX);
        if (!crossed) continue;
        const rem = defectRemaining[di]!;
        if (rem <= 0) continue;
        const wearFrac = clamp(rem / Math.max(1, def.durability), 0.15, 1);
        const strike = def.strength * wearFrac * press * velBoost * 1.15;
        hitEnergyL += strike;
        hitEnergyR += strike * 0.94;
        if (wearRate > 0) {
          defectRemaining[di] = Math.max(0, rem - wearRate);
        }
        defectArmed[di] = 0;
      }
    } else {
      // 静止・移動極小でも十分離れていれば再アーム
      for (let di = 0; di < defects.length; di++) {
        if (!defectArmed[di] && Math.abs(rawPos - defects[di]!.posMm) >= hysteresisMm) {
          defectArmed[di] = 1;
        }
      }
    }

    toothImpulseL = toothImpulseL * impDecay + hitEnergyL * (0.85 + 0.15 * rng.nextBipolar());
    toothImpulseR = toothImpulseR * impDecay + hitEnergyR * (0.85 + 0.15 * rng.nextBipolar());

    const clickL = svfL.processSample(toothImpulseL) * 0.85 + toothImpulseL * 0.25;
    const clickR = svfR.processSample(toothImpulseR) * 0.85 + toothImpulseR * 0.25;

    let yL = microSig + clickL;
    let yR = microSig * 0.96 + clickR;
    if (opts.outputMode === "friction") {
      yL = yL * 0.55 + fricBodyL.processSample(yL) * 0.95;
      yR = yR * 0.55 + fricBodyR.processSample(yR) * 0.95;
    }

    const g = dbToGain(opts.gainAt(i));
    out.left[i] = yL * g;
    out.right[i] = yR * g;
    prevPos = rawPos;
  }

  return out;
}

export type RhythmInvertMode =
  | "uniform_teeth_accel"
  | "worn_teeth_const"
  | "stalling_resistance"
  | "missing_tooth";

export interface RhythmInversionResult {
  readonly mode: RhythmInvertMode;
  readonly lengthMm: number;
  readonly durationSec: number;
  readonly teethMm: readonly number[];
  readonly teethSpec: string;
  readonly posKeys: readonly (readonly [number, number])[];
  readonly pressureKeys: readonly (readonly [number, number])[];
  readonly leadInSec: number;
  readonly maxErrorMs: number;
  readonly summary: string;
}

/**
 * デザイナーが指定したイベント時刻列（ms）から、それを物理的に再現する
 * 表面歯構造（teethSpec）と単調な運動軌跡（posMm keys）を逆設計する。
 */
export function invertRhythmToSurface(
  timesMs: readonly number[],
  options: {
    readonly mode?: RhythmInvertMode;
    readonly lengthMm?: number;
  } = {},
): { readonly ok: true; readonly result: RhythmInversionResult } | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(timesMs) || timesMs.length < 2 || timesMs.length > 64) {
    return { ok: false, error: "timesMs は 2〜64 個の有限時刻配列を指定してください。" };
  }
  for (let i = 0; i < timesMs.length; i++) {
    const t = timesMs[i]!;
    if (!Number.isFinite(t) || t < 0 || t > 30000) {
      return { ok: false, error: `timesMs[${i}] (${t}) は 0〜30000 ms の有限数にしてください。` };
    }
    if (i > 0 && t - timesMs[i - 1]! < 0.5) {
      return { ok: false, error: `timesMs は厳密昇順かつ 0.5ms 以上の間隔が必要です（[${i - 1}]=${timesMs[i - 1]}, [${i}]=${t}）。` };
    }
  }

  const mode: RhythmInvertMode = options.mode ?? "uniform_teeth_accel";
  const lengthMm = clampFinite(options.lengthMm ?? 200, 10, 2000);
  // 0ms の歯が開始位置と重なって不発にならないよう微小リードインを挿入
  const leadInSec = timesMs[0]! < 2 ? 0.005 : 0;
  const timesSec = timesMs.map((ms) => ms / 1000 + leadInSec);
  const tStart = timesSec[0]!;
  const tEnd = timesSec[timesSec.length - 1]!;
  const spanSec = Math.max(0.005, tEnd - tStart);
  const durationSec = Math.min(30, Math.max(tEnd + 0.12, 0.25));
  const N = timesSec.length;

  // 歯の配置領域 [margin, lengthMm - margin]
  const startMargin = Math.max(4, lengthMm * 0.06);
  const endMargin = lengthMm - startMargin;
  const usableLen = Math.max(4, endMargin - startMargin);

  let teethMm: number[] = [];
  let posKeys: [number, number][] = [];
  let pressureKeys: [number, number][] = [[0, 0.7], [durationSec, 0.7]];
  let summary = "";

  if (mode === "uniform_teeth_accel") {
    // 均等な歯列 + 操作者の加減速軌跡 x(t_i) = tooth_i
    for (let i = 0; i < N; i++) {
      const frac = N === 1 ? 0.5 : i / (N - 1);
      teethMm.push(round3(startMargin + frac * usableLen));
    }
    posKeys.push([0, 0]);
    for (let i = 0; i < N; i++) {
      posKeys.push([round4(timesSec[i]!), teethMm[i]!]);
    }
    posKeys.push([round4(Math.min(durationSec, tEnd + 0.05)), round3(lengthMm)]);
    summary = `均等歯列（間隔 ${(usableLen / Math.max(1, N - 1)).toFixed(1)}mm）と加減速ハンド軌跡を逆算`;
  } else if (mode === "worn_teeth_const") {
    // 一定速度の手 + 不均一・摩耗した歯座標
    const speed = usableLen / spanSec; // mm/s
    for (let i = 0; i < N; i++) {
      const x = startMargin + (timesSec[i]! - tStart) * speed;
      teethMm.push(round3(x));
    }
    const t0Pos = Math.max(0, startMargin - tStart * speed);
    posKeys.push([0, round3(t0Pos)]);
    posKeys.push([round4(tStart), round3(startMargin)]);
    posKeys.push([round4(tEnd), round3(endMargin)]);
    posKeys.push([round4(Math.min(durationSec, tEnd + 0.04)), round3(lengthMm)]);
    summary = `定速（${speed.toFixed(0)}mm/s）の手と不均一摩耗歯列 ${N} 本を逆算`;
  } else if (mode === "stalling_resistance") {
    // 均等歯列 + 後半の抵抗増加（圧力上昇＆減速・最後の解放）
    for (let i = 0; i < N; i++) {
      const frac = i / (N - 1);
      teethMm.push(round3(startMargin + frac * usableLen));
    }
    posKeys.push([0, 0]);
    pressureKeys = [[0, 0.55]];
    for (let i = 0; i < N; i++) {
      posKeys.push([round4(timesSec[i]!), teethMm[i]!]);
      const dtPrev = i > 0 ? timesSec[i]! - timesSec[i - 1]! : spanSec / N;
      const slowness = clamp(dtPrev / Math.max(0.005, spanSec / N), 0.5, 2.5);
      pressureKeys.push([round4(timesSec[i]!), round3(clamp(0.45 + slowness * 0.35, 0.4, 1.35))]);
    }
    posKeys.push([round4(Math.min(durationSec, tEnd + 0.05)), round3(lengthMm)]);
    summary = `均等歯列と抵抗区間での圧力上昇・失速プロファイルを逆算`;
  } else {
    // missing_tooth: 等間隔格子（最大 64 歯）から最も適合する基準刻みを選び欠損歯を表現
    let minGap = Number.POSITIVE_INFINITY;
    for (let i = 1; i < N; i++) {
      const g = timesSec[i]! - timesSec[i - 1]!;
      if (g < minGap) minGap = g;
    }
    // 格子点数は「区間数 + 1」（上限 64 歯）を守って基準ステップを決定し、全イベントが一意に割り当てられるまで格子を精緻化
    let gridCount = Math.max(N, Math.min(64, Math.round(spanSec / Math.max(0.005, minGap)) + 1));
    let usedSlots = new Set<number>();
    for (;;) {
      usedSlots = new Set<number>();
      for (let i = 0; i < N; i++) {
        const slot = Math.min(gridCount - 1, Math.max(0, Math.round(((timesSec[i]! - tStart) / spanSec) * (gridCount - 1))));
        usedSlots.add(slot);
      }
      if (usedSlots.size === N || gridCount >= 64) break;
      gridCount = Math.min(64, gridCount * 2);
    }
    if (usedSlots.size < N) {
      return {
        ok: false,
        error: `missing_tooth モードでは 64 歯格子内で全 ${N} イベントを衝突なく配置できません（間隔が狭すぎます）。uniform_teeth_accel または worn_teeth_const を使用してください。`,
      };
    }
    const stepMm = usableLen / Math.max(1, gridCount - 1);
    teethMm = [...usedSlots].sort((a, b) => a - b).map((s) => round3(startMargin + s * stepMm));
    const speed = usableLen / spanSec;
    posKeys.push([0, round3(Math.max(0, startMargin - tStart * speed))]);
    posKeys.push([round4(tStart), round3(startMargin)]);
    posKeys.push([round4(tEnd), round3(endMargin)]);
    posKeys.push([round4(Math.min(durationSec, tEnd + 0.04)), round3(lengthMm)]);
    summary = `${gridCount} 歯基準格子から ${gridCount - teethMm.length} 箇所の欠損歯を推定（定速 ${speed.toFixed(0)}mm/s）`;
  }

  // 厳密単調な posKeys へ正規化（同一時刻を除去し、実交差誤差を算出）
  const dedupKeys: [number, number][] = [];
  for (const [tk, xk] of posKeys) {
    if (dedupKeys.length === 0 || tk > dedupKeys[dedupKeys.length - 1]![0] + 1e-5) {
      const clampedX = dedupKeys.length > 0 ? Math.max(dedupKeys[dedupKeys.length - 1]![1], xk) : xk;
      dedupKeys.push([tk, round3(clamp(clampedX, 0, lengthMm))]);
    }
  }

  // 線形補間軌跡での理論交差時刻と目標時刻の最大誤差（ms）を計測
  let maxErrMs = 0;
  for (let i = 0; i < teethMm.length; i++) {
    const tx = teethMm[i]!;
    const crossT = findLinearCrossingTime(dedupKeys, tx);
    const targetT = i < timesSec.length ? timesSec[i]! : tEnd;
    if (crossT !== null) {
      const err = Math.abs(crossT - targetT) * 1000;
      if (err > maxErrMs) maxErrMs = err;
    }
  }

  return {
    ok: true,
    result: {
      mode,
      lengthMm,
      durationSec: round4(durationSec),
      teethMm,
      teethSpec: teethMm.join(", "),
      posKeys: dedupKeys,
      pressureKeys,
      leadInSec,
      maxErrorMs: round3(maxErrMs),
      summary,
    },
  };
}

function findLinearCrossingTime(keys: readonly (readonly [number, number])[], targetX: number): number | null {
  for (let i = 1; i < keys.length; i++) {
    const [t0, x0] = keys[i - 1]!;
    const [t1, x1] = keys[i]!;
    if (x0 <= targetX && x1 >= targetX && x1 > x0) {
      const u = (targetX - x0) / (x1 - x0);
      return t0 + u * (t1 - t0);
    }
  }
  return null;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}
