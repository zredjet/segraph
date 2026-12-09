// 参照 WAV の音響特徴量抽出・類似サンプル距離スコア算出・スターター .se.json 自動生成（純粋 TS・ゼロ依存）。

import { clamp } from "./buffer";
import type { AudioStats, ReferenceAnalysis } from "./analyze";

export interface AudioSignature {
  readonly durationSec: number;
  readonly isLoopLike: boolean;
  readonly lufs: number;
  readonly crestDb: number;
  readonly centroidHz: number;
  readonly flatness: number;
  readonly tonal: boolean;
  readonly dominantPitchHz: number | null;
  readonly transientDensity: number; // transients per second
  readonly bands: readonly [number, number, number, number, number, number]; // sub, bass, lowMid, mid, presence, air
}

export interface SampleSimilarityMatch {
  readonly file: string;
  readonly similarity: number; // 0..100
  readonly reasons: readonly string[];
}

export function computeAudioSignature(stats: AudioStats, ref?: ReferenceAnalysis): AudioSignature {
  const dur = Math.max(0.05, stats.audio.duration);
  const s = stats.summary;
  const activeRatio = s.activeDurationMs / Math.max(1, dur * 1000);
  const isLoopLike = stats.audio.loop || (dur >= 1.2 && activeRatio >= 0.85 && s.crestDb <= 15.5);
  const transientCount = ref ? ref.transients.length : Math.max(1, Math.round(s.crestDb > 14 ? 2 : 1));
  const tonal = s.dominantPitchHz !== null && s.flatness < 0.14;
  return {
    durationSec: dur,
    isLoopLike,
    lufs: s.lufs,
    crestDb: s.crestDb,
    centroidHz: s.centroidHz,
    flatness: s.flatness,
    tonal,
    dominantPitchHz: s.dominantPitchHz,
    transientDensity: transientCount / dur,
    bands: [s.bands.sub, s.bands.bass, s.bands.lowMid, s.bands.mid, s.bands.presence, s.bands.air],
  };
}

export function scoreSignatureSimilarity(target: AudioSignature, candidate: AudioSignature): { similarity: number; reasons: string[] } {
  // 1) 6 帯域 LTAS コサイン／L1 類似度（重み 40%）
  let bandL1 = 0;
  for (let i = 0; i < 6; i++) {
    bandL1 += Math.abs(target.bands[i]! - candidate.bands[i]!);
  }
  const bandSim = clamp(1 - bandL1 * 0.75, 0, 1);

  // 2) スペクトル重心（対数オクターブ距離、重み 20%）
  const octDiff = Math.abs(Math.log2(Math.max(60, target.centroidHz) / Math.max(60, candidate.centroidHz)));
  const centroidSim = clamp(1 - octDiff / 3.0, 0, 1);

  // 3) 音色特性（平坦度・調性・クレスト、重み 25%）
  const flatDiff = Math.abs(target.flatness - candidate.flatness);
  const crestDiff = Math.abs(target.crestDb - candidate.crestDb) / 14;
  const tonalMatch = target.tonal === candidate.tonal ? 1 : 0.45;
  const textureSim = clamp((1 - Math.min(1, flatDiff * 3.5)) * 0.4 + (1 - Math.min(1, crestDiff)) * 0.35 + tonalMatch * 0.25, 0, 1);

  // 4) 尺・ループ適性（重み 15%）
  const durDiff = Math.abs(Math.log2(Math.max(0.08, target.durationSec) / Math.max(0.08, candidate.durationSec)));
  const loopBonus = target.isLoopLike === candidate.isLoopLike ? 1 : 0.5;
  const timeSim = clamp((1 - Math.min(1, durDiff / 2.6)) * 0.65 + loopBonus * 0.35, 0, 1);

  const total = Math.round(clamp((bandSim * 0.4 + centroidSim * 0.2 + textureSim * 0.25 + timeSim * 0.15) * 100, 0, 100));
  const reasons: string[] = [];
  if (bandSim >= 0.75) reasons.push("帯域バランス近似");
  if (centroidSim >= 0.75) reasons.push(`重心近似 (${Math.round(candidate.centroidHz)}Hz)`);
  if (target.tonal === candidate.tonal) reasons.push(target.tonal ? "調性あり一致" : "ノイズ/打撃系一致");
  if (target.isLoopLike && candidate.isLoopLike) reasons.push("環境ループ系一致");
  if (reasons.length === 0) reasons.push("総合特徴近似");
  return { similarity: total, reasons };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** 参照 WAV の解析結果から、そのまま `validate` ＆ `render --strict` を通過するスターター `.se.json` を決定的に生成する。 */
export function generateStarterGraphFromReference(ref: ReferenceAnalysis, stemName: string): string {
  const stats = ref.stats;
  const s = stats.summary;
  const sig = computeAudioSignature(stats, ref);
  const dur = round3(clamp(stats.audio.duration, 0.12, 8.0));
  const isLoop = sig.isLoopLike;

  // 主共振周波数またはスペクトル重心から基準ピッチを決定
  const topPeakHz = ref.resonantPeaks[0]?.freqHz ?? s.dominantPitchHz ?? clamp(s.centroidHz * 0.45, 110, 1600);
  const basePitch = Math.round(clamp(topPeakHz, 65, 2200));
  const lowWeight = s.bands.sub + s.bands.bass;
  const highWeight = s.bands.presence + s.bands.air;
  const eqLowDb = round3(clamp((lowWeight - 0.18) * 14, -6, 6));
  const eqMidDb = round3(clamp((s.bands.mid + s.bands.lowMid - 0.45) * 8, -4, 4));
  const eqHighDb = round3(clamp((highWeight - 0.25) * 14, -6, 6));
  const brightnessHz = Math.round(clamp(s.centroidHz * 1.35, 650, 9500));

  const safeTitle = stemName.replace(/[^\p{L}\p{N}_\- ]/gu, "").trim() || "reference-clone";

  if (isLoop) {
    // 連続環境／ドローン系スターターグラフ（loop: true、W_LOOP_SEAM ゼロ設計）
    const graph = {
      version: 1,
      description: `${safeTitle} の参照解析から自動生成したループ環境スターター（重心 ${Math.round(s.centroidHz)}Hz / ピーク ${basePitch}Hz）`,
      audio: { duration: round3(clamp(dur, 1.2, 6.0)), sampleRate: 48000, channels: 2, loop: true },
      params: {
        pitch: { type: "number", value: basePitch, min: Math.max(45, Math.round(basePitch * 0.5)), max: Math.min(3000, Math.round(basePitch * 2.0)), unit: "Hz", label: "基準音程" },
        brightness: { type: "number", value: brightnessHz, min: 400, max: 12000, unit: "Hz", label: "明るさ" },
        texture: { type: "number", value: round3(clamp(0.45 + s.flatness * 2.2, 0.2, 1.2)), min: 0.1, max: 1.5, label: "質感密度" },
        seed: { type: "int", value: 11, min: 1, max: 999, label: "個体差" },
      },
      nodes: {
        bedNoise: {
          type: "noise.color",
          color: lowWeight > 0.35 ? "brown" : "pink",
          stereo: true,
          seed: "$seed",
          gain: -4,
        },
        bedFilter: {
          type: "filter.biquad",
          in: "bedNoise",
          mode: "lowpass",
          freq: "clamp($brightness, 300, 14000)",
          q: 0.9,
          slope: "12",
        },
        toneLayer: {
          type: "osc.additive",
          profile: sig.tonal ? "harmonic" : "dark",
          freq: "clamp($pitch, 45, 3000)",
          partials: 12,
          tilt: sig.tonal ? -1.2 : -2.4,
          stretch: 1.01,
          shimmer: 0.25,
          seed: "$seed + 1",
          gain: sig.tonal ? -7 : -14,
        },
        grainDetail: {
          type: "noise.crackle",
          density: "clamp(18 * $texture, 4, 180)",
          sharpness: 0.45,
          stereo: true,
          seed: "$seed + 2",
          gain: -12,
        },
        mix: {
          type: "mix.layers",
          in1: "bedFilter",
          gain1: 0,
          in2: "toneLayer",
          gain2: 0,
          in3: "grainDetail",
          gain3: -4,
        },
        eq: {
          type: "filter.eq3",
          in: "mix",
          lowGain: eqLowDb,
          midGain: eqMidDb,
          highGain: eqHighDb,
          lowFreq: 200,
          highFreq: 3200,
        },
        width: { type: "space.width", in: "eq", width: 1.05, monoBelow: 140 },
        limit: { type: "dyn.limiter", in: "width", ceiling: -2.0, release: 0.06, dcBlock: true, fadeOut: 0 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    };
    return `${JSON.stringify(graph, null, 2)}\n`;
  }

  // ワンショット系スターターグラフ（共振ピーク＋衝撃ボディ＋トランジェントノイズの 3 層構成）
  const attackSec = round3(clamp(s.attackMs / 1000, 0.002, Math.min(0.08, dur * 0.25)));
  const decaySec = round3(clamp(Math.max(0.08, (s.activeDurationMs / 1000) * 0.72), 0.06, Math.max(0.12, dur * 0.88)));
  const fadeOutSec = round3(clamp(dur * 0.14, 0.025, 0.09));
  const modalMat = sig.tonal ? (highWeight > 0.35 ? "metal" : "glass") : lowWeight > 0.3 ? "stone" : "wood";

  const graph = {
    version: 1,
    description: `${safeTitle} の参照解析から自動生成したワンショットスターター（共振 ${basePitch}Hz / 重心 ${Math.round(s.centroidHz)}Hz）`,
    audio: { duration: dur, sampleRate: 48000, channels: 2, loop: false },
    params: {
      pitch: { type: "number", value: basePitch, min: Math.max(45, Math.round(basePitch * 0.5)), max: Math.min(3600, Math.round(basePitch * 1.8)), unit: "Hz", label: "基準共振ピッチ" },
      brightness: { type: "number", value: brightnessHz, min: 450, max: 12000, unit: "Hz", label: "高域の明るさ" },
      decay: { type: "number", value: decaySec, min: round3(Math.max(0.05, decaySec * 0.4)), max: round3(Math.min(Math.max(0.2, dur * 0.95), decaySec * 1.5)), unit: "s", label: "減衰時間" },
      seed: { type: "int", value: 7, min: 1, max: 999, label: "個体差" },
    },
    nodes: {
      bodyModal: {
        type: "phys.modal",
        material: modalMat,
        freq: "clamp($pitch, 45, 3800)",
        decay: "clamp($decay, 0.04, 4.0)",
        strike: round3(clamp(attackSec * 0.45, 0.0008, 0.012)),
        brightness: round3(clamp(0.45 + highWeight * 0.5, 0.15, 0.95)),
        modes: 12,
        seed: "$seed",
        gain: sig.tonal ? -2 : -5,
      },
      lowPunch: {
        type: "phys.membrane",
        freq: Math.round(clamp(lowWeight > 0.25 ? 72 : 115, 45, 180)),
        pitchDrop: 14,
        dropTime: round3(clamp(dur * 0.12, 0.025, 0.09)),
        decay: round3(clamp(decaySec * 0.55, 0.05, 0.45)),
        strike: 0.002,
        gain: lowWeight > 0.25 ? -3 : -9,
      },
      airNoise: {
        type: "noise.color",
        color: highWeight > 0.35 ? "white" : "pink",
        stereo: false,
        seed: "$seed + 1",
      },
      airFilter: {
        type: "filter.biquad",
        in: "airNoise",
        mode: "bandpass",
        freq: { from: "clamp($brightness, 450, 12000)", to: "clamp($brightness * 0.38, 220, 6000)", ease: "outExpo" },
        q: 1.1,
        makeupGain: 4,
      },
      airEnv: {
        type: "env.decay",
        in: "airFilter",
        attack: attackSec,
        decay: "clamp($decay * 0.85, 0.04, 4.0)",
        curve: 2.2,
      },
      mix: {
        type: "mix.layers",
        in1: "bodyModal",
        gain1: 0,
        in2: "lowPunch",
        gain2: 0,
        in3: "airEnv",
        gain3: sig.tonal ? -8 : -2,
      },
      eq: {
        type: "filter.eq3",
        in: "mix",
        lowGain: eqLowDb,
        midGain: eqMidDb,
        highGain: eqHighDb,
        lowFreq: 210,
        highFreq: 3200,
      },
      space: {
        type: "space.plate",
        in: "eq",
        model: sig.tonal ? "steel_plate" : "gold_foil",
        decay: round3(clamp(decaySec * 0.9, 0.18, 1.4)),
        damp: 0.48,
        predelay: 0.008,
        mix: 0.22,
        seed: "$seed + 2",
      },
      width: { type: "space.width", in: "space", width: 1.05, monoBelow: 150 },
      limit: { type: "dyn.limiter", in: "width", ceiling: -1.8, release: 0.045, dcBlock: true, fadeOut: fadeOutSec },
      out: { type: "output.wav", in: "limit", bitDepth: "16" },
    },
  };
  return `${JSON.stringify(graph, null, 2)}\n`;
}
