import { describe, expect, it } from "vitest";
import {
  analyzeAudio,
  evaluateAudioScore,
  renderCompareSheetRgba,
  renderGraph,
  validateText,
  type AudioStats,
} from "../src/index";

function makeMinimalStats(overrides: {
  loop?: boolean;
  duration?: number;
  flatness?: number;
  dominantPitchHz?: number | null;
  tonalSpikeHz?: number | null;
  tonalSpikeRepeatCount?: number;
  tonalSpikeProminenceDb?: number;
  tonalSpikeTimesMs?: number[];
  pitchedSliceCount?: number;
  totalSlices?: number;
  tailResurgenceDb?: number;
  tailResurgenceTimeMs?: number | null;
  tailResurgencePeakDiffDb?: number | null;
  tailResurgenceContinuous?: boolean;
}): AudioStats {
  const totalSlices = overrides.totalSlices ?? 12;
  const pitchedCount = overrides.pitchedSliceCount ?? 0;
  const dur = overrides.duration ?? 1.0;
  const slices = Array.from({ length: totalSlices }, (_, idx) => ({
    index: idx,
    startMs: Math.round((idx / totalSlices) * dur * 1000),
    endMs: Math.round(((idx + 1) / totalSlices) * dur * 1000),
    rmsDb: -24,
    peakDb: -8,
    centroidHz: 2400,
    peakFreqHz: 2320,
    flatness: overrides.flatness ?? 0.035,
    pitchHz: idx < pitchedCount ? 650 : null,
    note: idx < pitchedCount ? "E5" : null,
  }));

  return {
    audio: {
      duration: dur,
      sampleRate: 48000,
      channels: 2,
      loop: overrides.loop ?? false,
      samples: Math.round(dur * 48000),
    },
    summary: {
      leadingSilenceMs: 0,
      attackMs: 0.3,
      peakTimeMs: 1.0,
      activeDurationMs: dur * 800,
      peakDb: -2.0,
      truePeakDbtp: -1.5,
      rmsDb: -24,
      lufs: -22,
      crestDb: 20,
      dcOffset: 0,
      centroidHz: 2800,
      flatness: overrides.flatness ?? 0.035,
      dominantPitchHz: overrides.dominantPitchHz ?? null,
      dominantNote: overrides.dominantPitchHz ? "E5" : null,
      monoLossDb: 0.2,
      phoneLossDb: 2.0,
      stereoRmsDb: -24,
      monoRmsDb: -24.2,
      phoneRmsDb: -26,
      tailResurgenceDb: overrides.tailResurgenceDb ?? 0,
      tailResurgenceTimeMs: overrides.tailResurgenceTimeMs ?? null,
      tailResurgencePeakDiffDb: overrides.tailResurgencePeakDiffDb ?? null,
      tailResurgenceContinuous: overrides.tailResurgenceContinuous ?? false,
      tonalSpikeHz: overrides.tonalSpikeHz ?? null,
      tonalSpikeRepeatCount: overrides.tonalSpikeRepeatCount ?? 0,
      tonalSpikeProminenceDb: overrides.tonalSpikeProminenceDb ?? 0,
      tonalSpikeTimesMs: overrides.tonalSpikeTimesMs ?? [],
      bands: { sub: 0.01, bass: 0.05, lowMid: 0.14, mid: 0.5, presence: 0.22, air: 0.08 },
    },
    slices,
    warnings: [],
  };
}

describe("Wave 21 Core: tonalSpike 盲点解消・離散バウンス整理・非アクティブ分岐短絡・W_RANGE 精度", () => {
  it("evaluateAudioScore が flatness < 0.12 の非調性フォーリーおよび loop: true の突出狭帯域スパイクを捕捉し、純音チャイムは誤減点しない", () => {
    // 1) ceramic-teacup-shatter Iter 1 相当（flatness=0.035, pitchedSliceRatio=1/12, +21.1dB×2 @354,432ms）
    const ceramicIter1 = makeMinimalStats({
      flatness: 0.035,
      dominantPitchHz: 649.6,
      pitchedSliceCount: 1,
      totalSlices: 12,
      tonalSpikeHz: 2320,
      tonalSpikeRepeatCount: 2,
      tonalSpikeProminenceDb: 21.1,
      tonalSpikeTimesMs: [354, 432],
    });
    const scCeramic = evaluateAudioScore(ceramicIter1);
    expect(scCeramic.breakdown.timbre).toBeLessThan(20);
    expect(scCeramic.score).toBeLessThan(100);
    expect(scCeramic.suggestions.some((s) => s.includes("2320Hz"))).toBe(true);

    // 2) bamboo-shishi-odoshi deep_bamboo 相当（loop: true, flatness=0.038, dominantPitchHz=null, +22.5dB×2 @1463,1688ms）
    const loopDeepBamboo = makeMinimalStats({
      loop: true,
      duration: 3.6,
      flatness: 0.038,
      dominantPitchHz: null,
      pitchedSliceCount: 0,
      totalSlices: 16,
      tonalSpikeHz: 281,
      tonalSpikeRepeatCount: 2,
      tonalSpikeProminenceDb: 22.5,
      tonalSpikeTimesMs: [1463, 1688],
    });
    const scLoop = evaluateAudioScore(loopDeepBamboo);
    expect(scLoop.breakdown.timbre).toBeLessThan(20);
    expect(scLoop.suggestions.some((s) => s.includes("281Hz"))).toBe(true);

    // 3) 意図的な音楽チャイム／UI メロディ（過半のスライスが有音程）は誤減点しない
    const musicalChime = makeMinimalStats({
      flatness: 0.012,
      dominantPitchHz: 880,
      pitchedSliceCount: 9,
      totalSlices: 12,
      tonalSpikeHz: 880,
      tonalSpikeRepeatCount: 4,
      tonalSpikeProminenceDb: 24.0,
      tonalSpikeTimesMs: [100, 200, 300, 400],
    });
    const scChime = evaluateAudioScore(musicalChime);
    expect(scChime.breakdown.timbre).toBe(20);
    expect(scChime.score).toBe(100);

    // 4) 序盤（< 40%）の自然な離散バウンス（tailResurgenceContinuous=false, @210ms / 980ms）は減点しない
    const earlyBounce = makeMinimalStats({
      duration: 0.98,
      tailResurgenceDb: 14.3,
      tailResurgenceTimeMs: 210,
      tailResurgencePeakDiffDb: -11.4,
      tailResurgenceContinuous: false,
    });
    expect(evaluateAudioScore(earlyBounce).breakdown.envelope).toBe(20);
  });

  it("非アクティブ分岐（env.curve level=0・mix.morph pos=0/1・offset>=duration）がゼロコスト短絡され、出力が完全ビット一致する", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
      params: {
        useHeavyRain: { type: "number", value: 0, min: 0, max: 1 },
        morphPos: { type: "number", value: 0, min: 0, max: 1 },
      },
      nodes: {
        // アクティブ枝
        activeSrc: { type: "phys.modal", material: "wood", freq: 440, decay: 0.2, seed: 11 },
        // 非アクティブ枝 1: env.curve level=0 で完全ミュート
        mutedWeather: { type: "phys.weather", model: "rain_heavy", intensity: 0.9, seed: 22 },
        mutedGate: { type: "env.curve", in: "mutedWeather", level: "$useHeavyRain", floor: 0 },
        // 非アクティブ枝 2: mix.morph pos=0 で in2 が完全未使用
        unusedWater: { type: "phys.water", model: "mountain_stream", intensity: 0.8, seed: 33 },
        morphed: { type: "mix.morph", in1: "activeSrc", in2: "unusedWater", mode: "equal_power", pos: "$morphPos" },
        // 非アクティブ枝 3: offset >= duration の層
        lateDebris: { type: "phys.debris", material: "rock_fall", amount: 0.8, seed: 44 },
        mix: { type: "mix.layers", in1: "morphed", gain1: 0, in2: "mutedGate", gain2: 0, in3: "lateDebris", gain3: 0, offset3: 1.0 },
        lim: { type: "dyn.limiter", in: "mix", ceiling: -1.5, fadeOut: 0.04 },
        out: { type: "output.wav", in: "lim" },
      },
    });

    const compiled = validateText(graphText);
    expect(compiled.graph).toBeDefined();

    // 短絡あり（通常描画）と短絡なし（captureAllNodes: true）で波形が 100% ビット一致
    const fast = renderGraph(compiled.graph!, { profile: true });
    const full = renderGraph(compiled.graph!, { captureAllNodes: true, profile: true });

    expect(fast.buffer.length).toBe(full.buffer.length);
    for (let i = 0; i < fast.buffer.length; i++) {
      expect(fast.buffer.left[i]).toBe(full.buffer.left[i]);
      expect(fast.buffer.right[i]).toBe(full.buffer.right[i]);
    }

    // プロファイルで非アクティブ 3 枝がすべて bypassed=true / elapsedMs=0 になっている
    const byId = new Map((fast.nodeTimings ?? []).map((t) => [t.nodeId, t]));
    expect(byId.get("mutedWeather")?.bypassed).toBe(true);
    expect(byId.get("mutedWeather")?.elapsedMs).toBe(0);
    expect(byId.get("mutedGate")?.bypassed).toBe(true);
    expect(byId.get("unusedWater")?.bypassed).toBe(true);
    expect(byId.get("unusedWater")?.elapsedMs).toBe(0);
    expect(byId.get("lateDebris")?.bypassed).toBe(true);
    expect(byId.get("activeSrc")?.bypassed).toBe(false);
  });

  it("W_RANGE の小数丸め矛盾表示（0.00045 vs 0.0005）を回避し正確な値を表示する", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        m: { type: "phys.modal", material: "stone", freq: 600, strike: 0.00045, decay: 0.15, seed: 5 },
        lim: { type: "dyn.limiter", in: "m", ceiling: -1.5, fadeOut: 0.04 },
        out: { type: "output.wav", in: "lim" },
      },
    });
    const res = validateText(graphText);
    const wr = res.issues.find((i) => i.code === "W_RANGE" && i.path === "nodes.m.strike");
    expect(wr).toBeDefined();
    expect(wr!.message).toContain("0.00045");
    expect(wr!.message).not.toContain("値 0.0005 が目安範囲 0.0005");
  });

  it("renderCompareSheetRgba が LUFS spread バッジと SPIKE/BOUNCE 優先表示を描画してクラッシュしない", () => {
    const g1 = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: { type: "phys.modal", material: "glass", freq: 1200, decay: 0.2, seed: 1 },
          lim: { type: "dyn.limiter", in: "s", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim" },
        },
      }),
    );
    const ren = renderGraph(g1.graph!);
    const st = analyzeAudio(ren.buffer, ren.stereoBeforeMono, g1.graph!.audio);
    const sc = evaluateAudioScore(st);
    const rgba = renderCompareSheetRgba("test-spread", [
      { label: "v1", buffer: ren.buffer, stats: st, score: sc },
      { label: "v2", buffer: ren.buffer, stats: { ...st, summary: { ...st.summary, lufs: st.summary.lufs - 4.5 } }, score: sc },
    ]);
    expect(rgba.width).toBe(1280);
    expect(rgba.height).toBeGreaterThan(400);
  });
});
