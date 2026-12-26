// 音響統計・帯域解析・決定的音響警告（SPEC 11.2 / 11.3）。

import type { AudioSpec, CompiledGraph, CompiledNode } from "../graph/types";
import { gainToDb, type StereoBuffer } from "./buffer";
import {
  applyKWeighting,
  applyPhoneFilter,
  computeMagnitudeSpectrum,
  estimatePitchHz,
  estimateTruePeak,
  hannWindow,
  hzToNoteString,
} from "./fft";

export type AudioWarningCode =
  | "W_SILENT"
  | "W_CLIPPING"
  | "W_DC_OFFSET"
  | "W_CLICK_START"
  | "W_CLICK_END"
  | "W_LEADING_SILENCE"
  | "W_LOOP_SEAM"
  | "W_PHASE_CANCEL"
  | "W_SUB_ONLY"
  | "W_HARSH"
  | "W_MUDDY"
  | "W_TAIL_RESURGENCE"
  | "W_TONAL_REPEAT";

export interface AudioWarning {
  code: AudioWarningCode;
  message: string;
  hint: string;
}

export interface BandEnergy {
  sub: number;
  bass: number;
  lowMid: number;
  mid: number;
  presence: number;
  air: number;
}

export interface SliceStats {
  index: number;
  startMs: number;
  endMs: number;
  rmsDb: number;
  peakDb: number;
  centroidHz: number;
  peakFreqHz: number;
  flatness: number;
  pitchHz: number | null;
  note: string | null;
}

export interface LoopSeamStats {
  sampleJump: number;
  rmsDiffDb: number;
  spectralDiff: number;
}

export interface AudioSummary {
  leadingSilenceMs: number;
  attackMs: number;
  peakTimeMs: number;
  activeDurationMs: number;
  peakDb: number;
  truePeakDbtp: number;
  rmsDb: number;
  lufs: number;
  crestDb: number;
  dcOffset: number;
  centroidHz: number;
  flatness: number;
  dominantPitchHz: number | null;
  dominantNote: string | null;
  monoLossDb: number;
  phoneLossDb: number;
  stereoRmsDb: number;
  monoRmsDb: number;
  phoneRmsDb: number;
  /** 主ピーク通過後に谷を越えて後半で再膨張した最大上昇幅（dB、単調減衰なら 0）。 */
  tailResurgenceDb: number;
  /** テール再膨張の最大ピークが発生した時刻（ms、3dB 未満なら null）。 */
  tailResurgenceTimeMs: number | null;
  /** テール再膨張ピークの主ピークに対する相対音量差（dB、3dB 未満なら null）。 */
  tailResurgencePeakDiffDb: number | null;
  /** テール再膨張が深い無音谷（>19dB）を挟まない連続テール由来かどうか。 */
  tailResurgenceContinuous: boolean;
  /** 複数スライスで反復検出された孤立狭帯域ピークの代表周波数（Hz、未検出なら null）。 */
  tonalSpikeHz: number | null;
  /** 同一周波数帯（±6%）で孤立狭帯域ピークが反復したスライス数。 */
  tonalSpikeRepeatCount: number;
  /** 反復検出された孤立狭帯域ピークの周囲帯域に対する平均突出度（dB）。 */
  tonalSpikeProminenceDb: number;
  /** 反復検出された孤立狭帯域ピークの各発生時刻（スライス中央 ms の昇順配列）。 */
  tonalSpikeTimesMs: readonly number[];
  /** 検出された反復狭帯域ピークが seq.notes 主体の調性ファンファーレ・音楽音程由来かどうか。 */
  tonalSpikeIsMusical?: boolean;
  bands: BandEnergy;
}

export interface AudioStats {
  audio: {
    duration: number;
    sampleRate: number;
    channels: 1 | 2;
    loop: boolean;
    samples: number;
  };
  summary: AudioSummary;
  slices: SliceStats[];
  loopSeam: LoopSeamStats | null;
  warnings: AudioWarning[];
}

export interface AnalyzeOptions {
  /** --node で途中ノードを出力するときは、最終出力向けの W_CLICK_END を抑制する。 */
  intermediateNode?: boolean;
  /** seq.notes 等の調性メロディ主体グラフであることを解析器へ伝えるヒント。 */
  tonalGraph?: boolean;
}

function isEnvCurveZeroGateForAnalysis(node: CompiledNode): boolean {
  if (node.type !== "env.curve") return false;
  const lvl = node.params.level;
  const flr = node.params.floor;
  const inv = node.params.invert;
  const lvlZero = lvl !== undefined && lvl.kind === "const" && lvl.value === 0;
  const flrZero = flr === undefined || (flr.kind === "const" && flr.value === 0);
  const invFalse = inv === undefined || (inv.kind === "bool" && inv.value === false);
  return lvlZero && flrZero && invFalse;
}

function getActiveAudioInputKeys(node: CompiledNode, graph: CompiledGraph): readonly string[] | null {
  if (node.disabled) {
    if (node.inputs.in) return ["in"];
    if (node.inputs.in1) return ["in1"];
    const first = Object.keys(node.inputs)[0];
    return first ? [first] : [];
  }
  if (isEnvCurveZeroGateForAnalysis(node)) {
    return [];
  }
  if (node.type === "mod.analyze" || node.type === "mod.remap") {
    return [];
  }
  if (node.type === "dyn.compress" || node.type === "dyn.duckspectral" || node.type === "mod.envfollow") {
    return node.inputs.in ? ["in"] : [];
  }
  if (node.type === "mix.morph") {
    const mode = node.params.mode?.kind === "enum" ? node.params.mode.value : "equal_power";
    const posP = node.params.pos;
    const posYP = node.params.posY;
    if (mode === "xy_quad") {
      const hasConstX = posP?.kind === "const" && (posP.value <= 0 || posP.value >= 1);
      const hasConstY = posYP?.kind === "const" && (posYP.value <= 0 || posYP.value >= 1);
      if (hasConstX || hasConstY) {
        const allowLeft = !hasConstX || posP!.value <= 0;
        const allowRight = !hasConstX || posP!.value >= 1;
        const allowTop = !hasConstY || posYP!.value <= 0;
        const allowBottom = !hasConstY || posYP!.value >= 1;
        const active = new Set<string>();
        if (allowLeft && allowTop && node.inputs.in1) active.add("in1");
        if (allowRight && allowTop && node.inputs.in2) active.add("in2");
        if (allowLeft && allowBottom) active.add(node.inputs.in3 ? "in3" : "in1");
        if (allowRight && allowBottom) active.add(node.inputs.in4 ? "in4" : "in2");
        return [...active].filter((k) => Boolean(node.inputs[k]));
      }
      return null;
    }
    if (posP?.kind === "const") {
      const staggerP = node.params.bandStagger;
      const staggerZero = staggerP === undefined || (staggerP.kind === "const" && staggerP.value === 0);
      if (mode === "spectral_band" && !staggerZero) return null;
      const slots = ["in1", "in2", ...(node.inputs.in3 ? ["in3"] : []), ...(node.inputs.in4 ? ["in4"] : [])];
      if (posP.value <= 0) return ["in1"];
      if (posP.value >= 1) return [slots[slots.length - 1]!];
    }
    return null;
  }
  if (node.type === "mix.layers") {
    const active: string[] = [];
    for (let k = 1; k <= 16; k++) {
      const key = `in${k}`;
      if (!node.inputs[key]) continue;
      if (!graph.audio.loop) {
        const offP = node.params[`offset${k}`];
        if (offP?.kind === "const" && offP.value >= graph.audio.duration) continue;
      }
      const gainP = node.params[`gain${k}`];
      if (gainP?.kind === "const" && gainP.value <= -90) continue;
      active.push(key);
    }
    return active;
  }
  return null;
}

/** 指定ノード（既定は最終出力）へオーディオ経路で到達するアクティブな seq.notes ノードを含むか判定する。 */
export function hasActiveNoteSequencer(graph: CompiledGraph, targetNodeId?: string): boolean {
  const rootId = targetNodeId ?? graph.outputSource;
  if (!rootId || !graph.nodes[rootId]) return false;
  const visited = new Set<string>();
  const stack: string[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = graph.nodes[id];
    if (!node) continue;
    if (!node.disabled && node.type === "seq.notes") {
      const hasNotes = node.params.notes?.kind !== "notes" || node.params.notes.value.length > 0;
      const muted = node.params.gain?.kind === "const" && node.params.gain.value <= -90;
      if (hasNotes && !muted) {
        return true;
      }
    }
    const activeKeys = getActiveAudioInputKeys(node, graph);
    if (activeKeys !== null) {
      for (const k of activeKeys) {
        const up = node.inputs[k];
        if (up) stack.push(up);
      }
    } else {
      for (const up of Object.values(node.inputs)) {
        stack.push(up);
      }
    }
  }
  return false;
}

/** 検出された tonalSpike が意図的な音楽的持続音程（ファンファーレ／チャイム等）か判定する。 */
export function isSustainedMusicalTone(
  stats: Pick<AudioStats, "summary" | "slices" | "warnings"> & { audio?: Pick<AudioStats["audio"], "loop"> },
): boolean {
  const s = stats.summary;
  if (s.tonalSpikeHz === null || s.tonalSpikeRepeatCount < 2) return false;
  if (stats.warnings.some((w) => w.code === "W_TONAL_REPEAT")) return false;
  if (s.tonalSpikeIsMusical !== undefined) return s.tonalSpikeIsMusical;
  if (stats.audio?.loop === true) return false;
  const activeSlices = stats.slices.filter((sl) => sl.rmsDb > -48);
  const pitchedSliceCount = activeSlices.filter((sl) => sl.pitchHz !== null).length;
  const pitchedSliceRatio = activeSlices.length > 0 ? pitchedSliceCount / activeSlices.length : 0;
  return s.dominantPitchHz !== null && s.flatness < 0.12 && pitchedSliceRatio > 0.25;
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}

function rmsOf(buf: Float64Array, start = 0, end = buf.length): number {
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  if (e <= s) return 0;
  let acc = 0;
  for (let i = s; i < e; i++) {
    const v = buf[i]!;
    acc += v * v;
  }
  return Math.sqrt(acc / (e - s));
}

function spectrumMetrics(mag: Float64Array, sampleRate: number, fftSize: number): {
  centroidHz: number;
  peakFreqHz: number;
  flatness: number;
  bandPowers: [number, number, number, number, number, number];
  maxBinPowerRatio: number;
  presencePeakRatio: number;
  topSpikeHz: number;
  topSpikePromDb: number;
} {
  const bins = mag.length;
  const binHz = sampleRate / fftSize;
  let weightedFreq = 0;
  let magSum = 0;
  let logPowerSum = 0;
  let powerSum = 0;
  let validBins = 0;
  const bp: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  let maxPower = 0;
  let peakFreqHz = 0;
  let maxPresenceBinPower = 0;
  let presenceTotalPower = 0;
  const binPowers = new Float64Array(bins);

  for (let b = 1; b < bins; b++) {
    const f = b * binHz;
    if (f < 20 || f > 16000) continue;
    const m = mag[b]!;
    const p = m * m;
    binPowers[b] = p;
    weightedFreq += f * m;
    magSum += m;
    powerSum += p;
    logPowerSum += Math.log(p + 1e-18);
    validBins++;
    if (p > maxPower) {
      maxPower = p;
      peakFreqHz = f;
    }

    if (f < 60) bp[0] += p;
    else if (f < 200) bp[1] += p;
    else if (f < 600) bp[2] += p;
    else if (f < 2000) bp[3] += p;
    else if (f < 6000) {
      bp[4] += p;
      presenceTotalPower += p;
      if (f >= 2500 && f <= 5000 && p > maxPresenceBinPower) {
        maxPresenceBinPower = p;
      }
    } else {
      bp[5] += p;
    }
  }

  // 250Hz〜6000Hz における孤立狭帯域ピークの局所突出度（Tone-to-Noise Prominence, dB）を算出
  let topSpikeHz = 0;
  let topSpikePromDb = 0;
  const minSpikeBin = Math.max(4, Math.ceil(250 / binHz));
  const maxSpikeBin = Math.min(bins - 5, Math.floor(6000 / binHz));
  const bgScratch: number[] = [];
  for (let b = minSpikeBin; b <= maxSpikeBin; b++) {
    const p = binPowers[b]!;
    if (p < 1e-10 || p < binPowers[b - 1]! || p < binPowers[b + 1]!) continue;
    // 全体の微小ノイズフロアではなく主エネルギーの 1% 以上を占める有意味なピークのみ対象
    if (powerSum > 0 && p < powerSum * 0.015) continue;
    bgScratch.length = 0;
    for (let d = 3; d <= 10; d++) {
      if (b - d >= 1) bgScratch.push(binPowers[b - d]!);
      if (b + d < bins) bgScratch.push(binPowers[b + d]!);
    }
    if (bgScratch.length < 4) continue;
    bgScratch.sort((a, c) => a - c);
    const medBg = bgScratch[bgScratch.length >> 1]!;
    const promDb = 10 * Math.log10((p + 1e-18) / (medBg + 1e-18));
    if (promDb > topSpikePromDb) {
      topSpikePromDb = promDb;
      topSpikeHz = b * binHz;
    }
  }

  const centroidHz = magSum > 1e-12 ? weightedFreq / magSum : 0;
  const meanPower = validBins > 0 ? powerSum / validBins : 0;
  const geoPower = validBins > 0 ? Math.exp(logPowerSum / validBins) : 0;
  const flatness = meanPower > 1e-16 ? Math.min(1, geoPower / meanPower) : 0;
  const maxBinPowerRatio = powerSum > 1e-16 ? maxPower / powerSum : 0;
  const presencePeakRatio = presenceTotalPower > 1e-16 ? maxPresenceBinPower / presenceTotalPower : 0;

  return { centroidHz, peakFreqHz, flatness, bandPowers: bp, maxBinPowerRatio, presencePeakRatio, topSpikeHz, topSpikePromDb };
}

export function analyzeAudio(
  buffer: StereoBuffer,
  stereoBeforeMono: StereoBuffer,
  audio: AudioSpec,
  options: AnalyzeOptions = {},
): AudioStats {
  const n = buffer.length;
  const sr = audio.sampleRate;
  const L = buffer.left;
  const R = buffer.right;

  // モノラル合算波形（解析用）
  const mono = new Float64Array(n);
  let peakRaw = 0;
  let peakIndex = 0;
  let sumSqStereo = 0;
  let sumL = 0;
  let sumR = 0;

  for (let i = 0; i < n; i++) {
    const l = L[i]!;
    const r = R[i]!;
    const m = (l + r) * 0.5;
    mono[i] = m;
    sumL += l;
    sumR += r;
    sumSqStereo += 0.5 * (l * l + r * r);
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peakRaw) {
      peakRaw = a;
      peakIndex = i;
    }
  }

  const dcOffset = Math.max(Math.abs(sumL / n), Math.abs(sumR / n));
  const peakDb = gainToDb(peakRaw);
  const rmsLin = Math.sqrt(sumSqStereo / n);
  const rmsDb = gainToDb(rmsLin);
  const crestDb = peakRaw > 1e-6 && rmsLin > 1e-6 ? peakDb - rmsDb : 0;

  // True Peak（4x オーバーサンプリング）
  const tpL = estimateTruePeak(L);
  const tpR = estimateTruePeak(R);
  const truePeakDbtp = gainToDb(Math.max(tpL, tpR));

  // K-weighted LUFS（ITU-R BS.1770: -0.691 + 10*log10(meanSqL + meanSqR) または mono 相当）
  const kL = applyKWeighting(L, sr);
  const kR = applyKWeighting(R, sr);
  let kEnergy = 0;
  for (let i = 0; i < n; i++) {
    kEnergy += 0.5 * (kL[i]! * kL[i]! + kR[i]! * kR[i]!);
  }
  const kMean = kEnergy / Math.max(1, n);
  // アクティブ区間のみでの K-weighted 実効音量（短尺 SE でも無音末尾に引っ張られない）
  const activeThresh = 0.003981; // -48 dBFS
  let firstActive = -1;
  let lastActive = -1;
  for (let i = 0; i < n; i++) {
    if (Math.abs(L[i]!) >= activeThresh || Math.abs(R[i]!) >= activeThresh) {
      if (firstActive === -1) firstActive = i;
      lastActive = i;
    }
  }
  const activeSpan = firstActive >= 0 && lastActive >= firstActive ? lastActive - firstActive + 1 : 0;
  let kActiveEnergy = 0;
  if (activeSpan > 0) {
    for (let i = firstActive; i <= lastActive; i++) {
      kActiveEnergy += 0.5 * (kL[i]! * kL[i]! + kR[i]! * kR[i]!);
    }
  }
  const kEff = activeSpan > 0 ? kActiveEnergy / activeSpan : kMean;
  const lufs = kEff > 1e-12 ? -0.691 + 10 * Math.log10(kEff) : -120;

  // 先頭無音・アタック時間・実効長
  const leadingSilenceMs = firstActive >= 0 ? (firstActive / sr) * 1000 : audio.duration * 1000;
  const activeDurationMs = activeSpan > 0 ? (activeSpan / sr) * 1000 : 0;
  const peakTimeMs = (peakIndex / sr) * 1000;

  // attackMs: 発音開始からピーク -3dB (0.707 * peakRaw) に初めて到達するまでの時間
  let attackMs = 0;
  if (firstActive >= 0 && peakRaw >= activeThresh) {
    const target = peakRaw * 0.707;
    let reached = peakIndex;
    for (let i = firstActive; i <= peakIndex; i++) {
      if (Math.abs(L[i]!) >= target || Math.abs(R[i]!) >= target) {
        reached = i;
        break;
      }
    }
    attackMs = ((reached - firstActive) / sr) * 1000;
  }

  // モノラル・スマホ耐性比較（stereoBeforeMono を基準にステレオ幅による位相打ち消しを測る）
  const preMono = new Float64Array(n);
  let preStereoSq = 0;
  for (let i = 0; i < n; i++) {
    const l = stereoBeforeMono.left[i]!;
    const r = stereoBeforeMono.right[i]!;
    preStereoSq += 0.5 * (l * l + r * r);
    preMono[i] = 0.5 * (l + r);
  }
  const stereoRmsLin = Math.sqrt(preStereoSq / n);
  const monoRmsLin = rmsOf(preMono);
  const phoneSig = applyPhoneFilter(preMono, sr);
  const phoneRmsLin = rmsOf(phoneSig);
  const stereoRmsDb = gainToDb(stereoRmsLin);
  const monoRmsDb = gainToDb(monoRmsLin);
  const phoneRmsDb = gainToDb(phoneRmsLin);
  const monoLossDb = stereoRmsLin > 1e-6 ? Math.max(0, stereoRmsDb - monoRmsDb) : 0;
  const phoneLossDb = stereoRmsLin > 1e-6 ? Math.max(0, stereoRmsDb - phoneRmsDb) : 0;

  // 時間スライス統計（8〜12 等分）
  const sliceCount = Math.min(16, Math.max(8, Math.round(audio.duration / 0.08)));
  const fftSize = 1024;
  const win = hannWindow(fftSize);
  const slices: SliceStats[] = [];

  const totalBandPowers = [0, 0, 0, 0, 0, 0];
  let weightedCentroidSum = 0;
  let weightedFlatnessSum = 0;
  let sliceEnergySum = 0;
  let maxSliceRmsDb = -120;
  let maxSliceFlatness = 0;
  let maxHarshPeak = 0;
  const sliceSpikes: { hz: number; promDb: number; rmsDb: number; centerMs: number }[] = [];

  for (let si = 0; si < sliceCount; si++) {
    const startIdx = Math.floor((si * n) / sliceCount);
    const endIdx = Math.floor(((si + 1) * n) / sliceCount);
    const sliceRms = rmsOf(mono, startIdx, endIdx);
    let slicePeak = 0;
    for (let i = startIdx; i < endIdx; i++) {
      const a = Math.max(Math.abs(L[i]!), Math.abs(R[i]!));
      if (a > slicePeak) slicePeak = a;
    }
    const sRmsDb = gainToDb(sliceRms);
    const center = (startIdx + endIdx) >> 1;
    const mag = computeMagnitudeSpectrum(mono, center, fftSize, win, audio.loop);
    const sm = spectrumMetrics(mag, sr, fftSize);
    if (sRmsDb > maxSliceRmsDb) {
      maxSliceRmsDb = sRmsDb;
      maxSliceFlatness = sm.flatness;
    }
    for (let b = 0; b < 6; b++) totalBandPowers[b] = totalBandPowers[b]! + sm.bandPowers[b]!;
    if (sm.presencePeakRatio > maxHarshPeak && sRmsDb > -30) {
      maxHarshPeak = sm.presencePeakRatio;
    }
    sliceSpikes.push({ hz: sm.topSpikeHz, promDb: sm.topSpikePromDb, rmsDb: sRmsDb, centerMs: Math.round((center / sr) * 1000) });

    const wE = sliceRms * sliceRms;
    weightedCentroidSum += sm.centroidHz * wE;
    weightedFlatnessSum += sm.flatness * wE;
    sliceEnergySum += wE;

    // 音程推定（ある程度音があり、純音性が高いとき）
    const pitch = sRmsDb > -36 && sm.flatness < 0.45
      ? estimatePitchHz(mono, startIdx, endIdx - startIdx, sr)
      : null;

    slices.push({
      index: si,
      startMs: round1((startIdx / sr) * 1000),
      endMs: round1((endIdx / sr) * 1000),
      rmsDb: round1(sRmsDb),
      peakDb: round1(gainToDb(slicePeak)),
      centroidHz: Math.round(sm.centroidHz),
      peakFreqHz: Math.round(sm.peakFreqHz),
      flatness: round3(sm.flatness),
      pitchHz: pitch !== null ? round1(pitch) : null,
      note: pitch !== null ? hzToNoteString(pitch) : null,
    });
  }

  const totalBP = totalBandPowers.reduce((a, b) => a + b, 0);
  const bands: BandEnergy = totalBP > 1e-16
    ? {
        sub: round3(totalBandPowers[0]! / totalBP),
        bass: round3(totalBandPowers[1]! / totalBP),
        lowMid: round3(totalBandPowers[2]! / totalBP),
        mid: round3(totalBandPowers[3]! / totalBP),
        presence: round3(totalBandPowers[4]! / totalBP),
        air: round3(totalBandPowers[5]! / totalBP),
      }
    : { sub: 0, bass: 0, lowMid: 0, mid: 0, presence: 0, air: 0 };

  const centroidHz = sliceEnergySum > 1e-12 ? Math.round(weightedCentroidSum / sliceEnergySum) : 0;
  const flatness = sliceEnergySum > 1e-12 ? round3(weightedFlatnessSum / sliceEnergySum) : 0;

  // 代表ピッチ（最も音量が高くピッチ検出されたスライスから取得）
  let dominantPitchHz: number | null = null;
  let bestPitchRms = -120;
  for (const sl of slices) {
    if (sl.pitchHz !== null && sl.rmsDb > bestPitchRms) {
      bestPitchRms = sl.rmsDb;
      dominantPitchHz = sl.pitchHz;
    }
  }
  const dominantNote = dominantPitchHz !== null ? hzToNoteString(dominantPitchHz) : null;

  // テール再膨張指標の算出（30ms 窓・15ms ホップの RMS 包絡から主ピーク後の後半再上昇を検出）
  let tailResurgenceDb = 0;
  let resurgePeakDb = -120;
  let resurgeTimeSec = 0;
  let resurgeValleyDropDb = 0;
  let envMaxDb = -120;
  let envMaxTimeSec = 0;
  const activeEndSec = lastActive >= 0 ? lastActive / sr : audio.duration;
  {
    const envWin = Math.max(64, Math.round(0.03 * sr));
    const envHop = Math.max(32, Math.round(0.015 * sr));
    const frameCount = n >= envWin ? Math.floor((n - envWin) / envHop) + 1 : 0;
    if (frameCount >= 4) {
      const envDb = new Float64Array(frameCount);
      let maxIdx = 0;
      for (let fi = 0; fi < frameCount; fi++) {
        const s0 = fi * envHop;
        let sq = 0;
        for (let i = s0; i < s0 + envWin; i++) {
          const l = L[i]!;
          const r = R[i]!;
          sq += 0.5 * (l * l + r * r);
        }
        const db = gainToDb(Math.sqrt(sq / envWin));
        envDb[fi] = db;
        if (db > envMaxDb) {
          envMaxDb = db;
          maxIdx = fi;
        }
      }
      envMaxTimeSec = (maxIdx * envHop + envWin * 0.5) / sr;
      let minSincePeak = envMaxDb;
      for (let j = maxIdx + 1; j < frameCount; j++) {
        const cur = envDb[j]!;
        if (cur < minSincePeak) minSincePeak = cur;
        const tSec = (j * envHop + envWin * 0.5) / sr;
        if (tSec < envMaxTimeSec + 0.06) continue;
        if (cur < envMaxDb - 18) continue;
        const rise = cur - minSincePeak;
        if (rise > tailResurgenceDb) {
          tailResurgenceDb = rise;
          resurgePeakDb = cur;
          resurgeTimeSec = tSec;
          resurgeValleyDropDb = envMaxDb - minSincePeak;
        }
      }
    }
  }

  // 孤立狭帯域ピーク反復の算出（アクティブスライス群から同一周波数帯 ±6% に突出するピークの反復をクラスタリング）
  const activeSpikes = sliceSpikes.filter(
    (sp) => sp.hz > 0 && sp.promDb >= 14.0 && sp.rmsDb > maxSliceRmsDb - 26 && sp.rmsDb > -42,
  );
  let tonalSpikeHz: number | null = null;
  let tonalSpikeRepeatCount = 0;
  let tonalSpikeProminenceDb = 0;
  let tonalSpikeTimesMs: number[] = [];
  for (let i = 0; i < activeSpikes.length; i++) {
    const base = activeSpikes[i]!;
    let cnt = 0;
    let hzSum = 0;
    let promSum = 0;
    const times: number[] = [];
    for (let j = 0; j < activeSpikes.length; j++) {
      const other = activeSpikes[j]!;
      if (Math.abs(other.hz - base.hz) / base.hz <= 0.06) {
        cnt++;
        hzSum += other.hz;
        promSum += other.promDb;
        times.push(other.centerMs);
      }
    }
    const avgProm = cnt > 0 ? promSum / cnt : 0;
    if (cnt > tonalSpikeRepeatCount || (cnt === tonalSpikeRepeatCount && avgProm > tonalSpikeProminenceDb)) {
      tonalSpikeRepeatCount = cnt;
      tonalSpikeHz = cnt >= 2 ? Math.round(hzSum / cnt) : null;
      tonalSpikeProminenceDb = cnt >= 2 ? round1(avgProm) : 0;
      tonalSpikeTimesMs = cnt >= 2 ? [...new Set(times)].sort((a, b) => a - b) : [];
    }
  }
  if (tonalSpikeRepeatCount < 2) {
    tonalSpikeHz = null;
    tonalSpikeRepeatCount = 0;
    tonalSpikeProminenceDb = 0;
    tonalSpikeTimesMs = [];
  }

  // ループ継ぎ目検査
  let loopSeam: LoopSeamStats | null = null;
  if (audio.loop && n >= 16) {
    const jumpL = Math.abs(L[0]! - L[n - 1]!);
    const jumpR = Math.abs(R[0]! - R[n - 1]!);
    const sampleJump = round4(Math.max(jumpL, jumpR));
    const winSamples = Math.min(Math.floor(n / 4), Math.round(0.02 * sr));
    const headRms = gainToDb(rmsOf(mono, 0, winSamples));
    const tailRms = gainToDb(rmsOf(mono, n - winSamples, n));
    const rmsDiffDb = round1(Math.abs(headRms - tailRms));

    const headMag = computeMagnitudeSpectrum(mono, Math.min(n - 1, fftSize >> 1), fftSize, win);
    const tailMag = computeMagnitudeSpectrum(mono, Math.max(0, n - (fftSize >> 1)), fftSize, win);
    let diffSq = 0;
    let normSq = 0;
    for (let b = 1; b < headMag.length; b++) {
      const d = headMag[b]! - tailMag[b]!;
      diffSq += d * d;
      normSq += headMag[b]! * headMag[b]! + tailMag[b]! * tailMag[b]!;
    }
    const spectralDiff = normSq > 1e-12 ? round3(Math.sqrt(diffSq / normSq)) : 0;
    loopSeam = { sampleJump, rmsDiffDb, spectralDiff };
  }

  // 音響警告の判定（SPEC 11.3）
  const warnings: AudioWarning[] = [];
  if (peakDb < -48) {
    warnings.push({
      code: "W_SILENT",
      message: `出力がほぼ無音です（最大ピーク ${round1(peakDb)} dBFS）。`,
      hint: "音源・エンベロープ・ミキサーのゲインと接続を確認する。",
    });
  } else {
    if (peakRaw > 1.0 + 1e-6 || truePeakDbtp > -0.3) {
      warnings.push({
        code: "W_CLIPPING",
        message: `クリップまたはトゥルーピーク超過が起きています（Peak ${round1(peakDb)} dBFS, True Peak ${round1(truePeakDbtp)} dBTP）。`,
        hint: "最終出力の前に dyn.limiter（ceiling: -1.0）を置くか、ミキサーのゲインを下げる。",
      });
    }
    if (dcOffset > 0.02) {
      warnings.push({
        code: "W_DC_OFFSET",
        message: `DC オフセットが偏っています（${round4(dcOffset)}）。`,
        hint: "dyn.limiter（dcBlock: true）または filter.biquad（highpass 30Hz）を通す。",
      });
    }
    if (!audio.loop) {
      // 先頭クリック検査（サンプル 0 自体が大きく立ち上がっている場合）
      const initAmp = Math.max(Math.abs(L[0]!), Math.abs(R[0]!));
      if (initAmp > 0.15) {
        warnings.push({
          code: "W_CLICK_START",
          message: `先頭サンプルの振幅が大きく（${round3(initAmp)}）、再生開始時にプチノイズが出る恐れがあります。`,
          hint: "env.adsr の attack を 0.002 秒以上にする。",
        });
      }
      // 先頭無音検査
      if (leadingSilenceMs > 5.0) {
        warnings.push({
          code: "W_LEADING_SILENCE",
          message: `先頭に ${round1(leadingSilenceMs)}ms の無音があります（ゲーム操作の遅延感の原因になります）。`,
          hint: "最初の層の start / offset を 0 にし、0 秒から発音開始する。",
        });
      }
      // 末尾ブツ切れ検査（--node の途中ノードでは出さない）
      if (!options.intermediateNode) {
        const tailLen = Math.min(n, Math.max(8, Math.round(0.01 * sr)));
        const tailRmsDb = gainToDb(rmsOf(mono, n - tailLen, n));
        const endAmp = Math.max(Math.abs(L[n - 1]!), Math.abs(R[n - 1]!));
        if (tailRmsDb > maxSliceRmsDb - 24 && (endAmp > 0.02 || tailRmsDb > -32)) {
          warnings.push({
            code: "W_CLICK_END",
            message: `非ループ素材ですが末尾に音が残ったまま切れています（末尾 10ms RMS ${round1(tailRmsDb)} dBFS、終端振幅 ${round3(endAmp)}）。`,
            hint: "audio.duration を伸ばすか、env.adsr / space.reverb の decay・release を短くする。",
          });
        }
      }
    } else if (loopSeam !== null) {
      if (loopSeam.sampleJump > 0.08 || loopSeam.rmsDiffDb > 3.0) {
        warnings.push({
          code: "W_LOOP_SEAM",
          message: `ループ継ぎ目に不連続があります（振幅段差 ${loopSeam.sampleJump}、音量差 ${loopSeam.rmsDiffDb} dB）。`,
          hint: "変調に正規化時間 t を使って周期を揃え、エンベロープや残響を定常状態にする。",
        });
      }
    }

    if (audio.channels === 2 && monoLossDb > 3.0) {
      warnings.push({
        code: "W_PHASE_CANCEL",
        message: `モノラル化すると音量が ${round1(monoLossDb)} dB 落ちます（位相打ち消し）。`,
        hint: "左右の位相差や極端なステレオ処理を抑える。",
      });
    }
    if (bands.sub + bands.bass > 0.85 && phoneLossDb > 12.0) {
      warnings.push({
        code: "W_SUB_ONLY",
        message: `エネルギーの ${Math.round((bands.sub + bands.bass) * 100)}% が 200Hz 未満に偏り、小型スピーカーで ${round1(phoneLossDb)} dB 減衰します。`,
        hint: "distort.drive で倍音を加えるか、中域〜高域のアタック層を重ねる。",
      });
    }
    if (bands.presence > 0.65 && maxHarshPeak > 0.28) {
      warnings.push({
        code: "W_HARSH",
        message: `2〜6kHz（Presence 帯）が ${Math.round(bands.presence * 100)}% を占め、耳に刺さる共振ピークがあります。`,
        hint: "filter.biquad の lowpass や peak カットで 2.5〜5kHz を抑える。",
      });
    }
    if (bands.lowMid > 0.55 && centroidHz < 450 && flatness > 0.35) {
      warnings.push({
        code: "W_MUDDY",
        message: `200〜600Hz が ${Math.round(bands.lowMid * 100)}% と過多で、音がこもる傾向があります（重心 ${centroidHz}Hz）。`,
        hint: "filter.biquad の highpass や peak カットで 250〜450Hz を整理する。",
      });
    }
    // テール再膨張警告（非ループ・衝撃減衰型 SE で、音が途切れず連続した谷 -6〜-19dB を経た後に後半で主ピーク付近まで再膨張している）
    // ※ 20dB 超の深い無音谷を挟む独立 2 発目イベント（足音連続・羽ばたき 2 連打等）は除外する
    if (
      !audio.loop &&
      !options.intermediateNode &&
      audio.duration >= 0.45 &&
      activeDurationMs >= 350 &&
      !(dominantPitchHz !== null && flatness < 0.1) &&
      envMaxTimeSec <= activeEndSec * 0.55 &&
      resurgeTimeSec >= Math.max(envMaxTimeSec + 0.12, activeEndSec * 0.48) &&
      resurgeValleyDropDb >= 6.0 &&
      resurgeValleyDropDb <= 19.0 &&
      tailResurgenceDb >= 6.0 &&
      resurgePeakDb >= envMaxDb - 4.0
    ) {
      warnings.push({
        code: "W_TAIL_RESURGENCE",
        message: `主ピーク（${Math.round(envMaxTimeSec * 1000)}ms）通過後の後半（${Math.round(resurgeTimeSec * 1000)}ms 付近）で音量が +${round1(tailResurgenceDb)}dB 再膨張しています（主ピーク比 ${round1(resurgePeakDb - envMaxDb)}dB）。`,
        hint: "phys.debris の spanSec / ampDecay / dust や env.decay で後半の破片・残響を主ピークより控えめに収束させる。",
      });
    }
    // 非調性 SE での孤立狭帯域ピーク反復警告（木琴化・意図しない単一音程スパイク連続）
    // 純音メロディ・UI チャイム等（flatness < 0.08）や seq.notes 主体の調性ファンファーレは除外し、
    // 広帯域ノイズ床を持つ SE での強突出反復のみ検知する
    const activeSliceList = slices.filter((sl) => sl.rmsDb > -48);
    const pitchedSliceCnt = activeSliceList.filter((sl) => sl.pitchHz !== null).length;
    const pitchedRatio = activeSliceList.length > 0 ? pitchedSliceCnt / activeSliceList.length : 0;
    const isIntentionalNoteMelody =
      options.tonalGraph === true && dominantPitchHz !== null && flatness < 0.15 && pitchedRatio > 0.25;
    const isBroadbandContext =
      !isIntentionalNoteMelody && (flatness >= 0.08 || (dominantPitchHz === null && maxSliceFlatness >= 0.12));
    if (
      !audio.loop &&
      !options.intermediateNode &&
      isBroadbandContext &&
      tonalSpikeHz !== null &&
      tonalSpikeRepeatCount >= 4 &&
      tonalSpikeProminenceDb >= 22.0
    ) {
      warnings.push({
        code: "W_TONAL_REPEAT",
        message: `非調性 SE 内に ${tonalSpikeHz}Hz 付近の孤立狭帯域ピーク（突出 +${tonalSpikeProminenceDb}dB）が ${tonalSpikeRepeatCount} スライス反復しています（@${tonalSpikeTimesMs.map((t) => `${t}ms`).join(",")}、意図しない木琴化・音程化）。`,
        hint: "phys.modal の tonality を下げる・grain.scatter の pitchSpread を広げる・または spectral.soothe で孤立共振を抑える。",
      });
    }
  }

  const tailResurgenceTimeMs = tailResurgenceDb >= 3.0 ? Math.round(resurgeTimeSec * 1000) : null;
  const tailResurgencePeakDiffDb = tailResurgenceDb >= 3.0 ? round1(resurgePeakDb - envMaxDb) : null;
  const tailResurgenceContinuous = tailResurgenceDb >= 3.0 && resurgeValleyDropDb >= 6.0 && resurgeValleyDropDb <= 19.0;

  let tonalSpikeIsMusical: boolean | undefined;
  if (tonalSpikeHz !== null && tonalSpikeRepeatCount >= 2 && !warnings.some((w) => w.code === "W_TONAL_REPEAT")) {
    const activeSlices = slices.filter((sl) => sl.rmsDb > -48);
    const pitchedSliceCount = activeSlices.filter((sl) => sl.pitchHz !== null).length;
    const pitchedSliceRatio = activeSlices.length > 0 ? pitchedSliceCount / activeSlices.length : 0;
    const musicalByGraph =
      options.tonalGraph === true && dominantPitchHz !== null && flatness < 0.15 && pitchedSliceRatio > 0.25;
    const musicalBySignal =
      !audio.loop && dominantPitchHz !== null && flatness < 0.12 && pitchedSliceRatio > 0.25;
    if (musicalByGraph || musicalBySignal) {
      tonalSpikeIsMusical = true;
    }
  }

  return {
    audio: {
      duration: audio.duration,
      sampleRate: audio.sampleRate,
      channels: audio.channels,
      loop: audio.loop,
      samples: n,
    },
    summary: {
      leadingSilenceMs: round1(leadingSilenceMs),
      attackMs: round1(attackMs),
      peakTimeMs: round1(peakTimeMs),
      activeDurationMs: round1(activeDurationMs),
      peakDb: round1(peakDb),
      truePeakDbtp: round1(truePeakDbtp),
      rmsDb: round1(rmsDb),
      lufs: round1(lufs),
      crestDb: round1(crestDb),
      dcOffset: round4(dcOffset),
      centroidHz,
      flatness,
      dominantPitchHz,
      dominantNote,
      monoLossDb: round1(monoLossDb),
      phoneLossDb: round1(phoneLossDb),
      stereoRmsDb: round1(stereoRmsDb),
      monoRmsDb: round1(monoRmsDb),
      phoneRmsDb: round1(phoneRmsDb),
      tailResurgenceDb: round1(tailResurgenceDb),
      tailResurgenceTimeMs,
      tailResurgencePeakDiffDb,
      tailResurgenceContinuous,
      tonalSpikeHz,
      tonalSpikeRepeatCount,
      tonalSpikeProminenceDb,
      tonalSpikeTimesMs,
      ...(tonalSpikeIsMusical ? { tonalSpikeIsMusical: true } : {}),
      bands,
    },
    slices,
    loopSeam,
    warnings,
  };
}

export interface ResonantPeak {
  readonly freqHz: number;
  readonly relDb: number;
  readonly ratioToTop: number;
  readonly note: string;
}

export interface TransientEvent {
  readonly timeMs: number;
  readonly peakDb: number;
}

export interface ReferenceAnalysis {
  readonly stats: AudioStats;
  readonly resonantPeaks: readonly ResonantPeak[];
  readonly transients: readonly TransientEvent[];
}

/**
 * 参照 WAV 音声を解析し、通常統計に加えて上位共振周波数（モーダル再現用）と
 * トランジェント発音時刻一覧を抽出する（segraph analyze 用）。
 */
export function analyzeReferenceAudio(
  buffer: StereoBuffer,
  sampleRate: number,
  channels: 1 | 2 = 2,
): ReferenceAnalysis {
  const audio: AudioSpec = {
    duration: buffer.length / sampleRate,
    sampleRate,
    channels,
    loop: false,
    numSamples: buffer.length,
  };
  const stats = analyzeAudio(buffer, buffer, audio);
  const n = buffer.length;
  const mono = new Float64Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (buffer.left[i]! + buffer.right[i]!);

  // 1. 平均パワースペクトル（4096pt FFT）から上位 8 つの共振ピークを抽出
  const fftSize = 4096;
  const win = hannWindow(fftSize);
  const half = fftSize >> 1;
  const avgPower = new Float64Array(half);
  const frames = Math.max(1, Math.min(32, Math.ceil(n / 1024)));
  for (let f = 0; f < frames; f++) {
    const center = Math.floor(((f + 0.5) / frames) * n);
    const mag = computeMagnitudeSpectrum(mono, center, fftSize, win, false);
    for (let b = 1; b < half; b++) {
      avgPower[b] = avgPower[b]! + mag[b]! * mag[b]!;
    }
  }

  const binHz = sampleRate / fftSize;
  const candidates: { freq: number; power: number }[] = [];
  for (let b = 2; b < half - 2; b++) {
    const f = b * binHz;
    if (f < 30 || f > 14000) continue;
    const p = avgPower[b]!;
    if (p > avgPower[b - 1]! && p >= avgPower[b + 1]! && p > 1e-12) {
      // 放物線補間で精密ピーク周波数を得る
      const pL = Math.log(avgPower[b - 1]! + 1e-18);
      const pC = Math.log(p + 1e-18);
      const pR = Math.log(avgPower[b + 1]! + 1e-18);
      const denom = pL - 2 * pC + pR;
      const delta = Math.abs(denom) > 1e-12 ? 0.5 * (pL - pR) / denom : 0;
      const interpFreq = (b + Math.max(-0.5, Math.min(0.5, delta))) * binHz;
      candidates.push({ freq: interpFreq, power: p });
    }
  }
  candidates.sort((a, b) => b.power - a.power);

  const selected: { freq: number; power: number }[] = [];
  for (const c of candidates) {
    if (selected.length >= 8) break;
    // すでに選ばれたピークから 8%（約 1.3 半音）以上離れているものだけ採用
    const tooClose = selected.some((s) => Math.max(s.freq / c.freq, c.freq / s.freq) < 1.08);
    if (!tooClose) selected.push(c);
  }

  const topPower = selected[0]?.power ?? 1e-12;
  const topFreq = selected[0]?.freq ?? 1;
  const resonantPeaks: ResonantPeak[] = selected.map((s) => ({
    freqHz: round1(s.freq),
    relDb: round1(10 * Math.log10(Math.max(1e-12, s.power / topPower))),
    ratioToTop: round3(s.freq / topFreq),
    note: hzToNoteString(s.freq),
  }));

  // 2. トランジェント発音時刻の抽出（5ms 窓エネルギーの急上昇点）
  const hop = Math.max(16, Math.round(0.005 * sampleRate));
  const numHops = Math.floor(n / hop);
  const envArr = new Float64Array(numHops);
  let globalMax = 0;
  for (let h = 0; h < numHops; h++) {
    let pk = 0;
    const base = h * hop;
    for (let k = 0; k < hop && base + k < n; k++) {
      const a = Math.max(Math.abs(buffer.left[base + k]!), Math.abs(buffer.right[base + k]!));
      if (a > pk) pk = a;
    }
    envArr[h] = pk;
    if (pk > globalMax) globalMax = pk;
  }

  const transients: TransientEvent[] = [];
  const minAmp = Math.max(0.015, globalMax * 0.12);
  let lastTransientHop = -100;
  for (let h = 0; h < numHops; h++) {
    const cur = envArr[h]!;
    const prev = h > 0 ? envArr[h - 1]! : 0;
    const flux = cur - prev;
    if (cur >= minAmp && (h === 0 || flux > prev * 0.45 + globalMax * 0.06) && h - lastTransientHop >= 4) {
      transients.push({
        timeMs: round1(((h * hop) / sampleRate) * 1000),
        peakDb: round1(gainToDb(cur)),
      });
      lastTransientHop = h;
      if (transients.length >= 16) break;
    }
  }

  return { stats, resonantPeaks, transients };
}

export interface AudioDiffResult {
  readonly durationMsDelta: number;
  readonly activeDurationMsDelta: number;
  readonly attackMsDelta: number;
  readonly lufsDelta: number;
  readonly peakDbDelta: number;
  readonly truePeakDbtpDelta: number;
  readonly crestDbDelta: number;
  readonly centroidHzDelta: number;
  readonly monoLossDbDelta: number;
  readonly phoneLossDbDelta: number;
  readonly bandsDelta: BandEnergy;
  readonly warningsAdded: readonly AudioWarningCode[];
  readonly warningsResolved: readonly AudioWarningCode[];
}

export function diffAudioStats(before: AudioStats, after: AudioStats): AudioDiffResult {
  const bCodes = new Set(before.warnings.map((w) => w.code));
  const aCodes = new Set(after.warnings.map((w) => w.code));
  const warningsAdded = [...aCodes].filter((c) => !bCodes.has(c));
  const warningsResolved = [...bCodes].filter((c) => !aCodes.has(c));

  return {
    durationMsDelta: round1((after.audio.duration - before.audio.duration) * 1000),
    activeDurationMsDelta: round1(after.summary.activeDurationMs - before.summary.activeDurationMs),
    attackMsDelta: round1(after.summary.attackMs - before.summary.attackMs),
    lufsDelta: round1(after.summary.lufs - before.summary.lufs),
    peakDbDelta: round1(after.summary.peakDb - before.summary.peakDb),
    truePeakDbtpDelta: round1(after.summary.truePeakDbtp - before.summary.truePeakDbtp),
    crestDbDelta: round1(after.summary.crestDb - before.summary.crestDb),
    centroidHzDelta: Math.round(after.summary.centroidHz - before.summary.centroidHz),
    monoLossDbDelta: round1(after.summary.monoLossDb - before.summary.monoLossDb),
    phoneLossDbDelta: round1(after.summary.phoneLossDb - before.summary.phoneLossDb),
    bandsDelta: {
      sub: round3(after.summary.bands.sub - before.summary.bands.sub),
      bass: round3(after.summary.bands.bass - before.summary.bands.bass),
      lowMid: round3(after.summary.bands.lowMid - before.summary.bands.lowMid),
      mid: round3(after.summary.bands.mid - before.summary.bands.mid),
      presence: round3(after.summary.bands.presence - before.summary.bands.presence),
      air: round3(after.summary.bands.air - before.summary.bands.air),
    },
    warningsAdded,
    warningsResolved,
  };
}
