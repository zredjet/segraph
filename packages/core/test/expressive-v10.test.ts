import { describe, expect, it } from "vitest";
import {
  NODE_LIST,
  analyzeAudio,
  analyzeReferenceAudio,
  autoFixGraphText,
  computeAudioSignature,
  exploreGraphParams,
  generateStarterGraphFromReference,
  isLoopFriendlyNode,
  renderGraph,
  scoreSignatureSimilarity,
  validateText,
} from "../src/index";

function compileAndRender(spec: object) {
  const v = validateText(JSON.stringify(spec));
  expect(v.issues, JSON.stringify(v.issues)).toEqual([]);
  const r1 = renderGraph(v.graph!);
  const r2 = renderGraph(v.graph!);
  expect(r1.buffer.left).toEqual(r2.buffer.left);
  expect(r1.buffer.right).toEqual(r2.buffer.right);
  const stats = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
  return { rendered: r1, stats };
}

describe("表現力強化＆機能改善 v10（113 ノード達成：擦弦・空圧油圧・自然生態・動的モーフィング・プレート残響・参照逆引き自動生成・共有探索）", () => {
  it("Theme 1A: phys.bowed 全 6 モデルが決定的に発音し、loop=true でシームレスループする", () => {
    for (const model of ["waterphone", "horror_strings", "cello_drone", "wire_tension", "bow_draw", "saw_singing"] as const) {
      const isLoop = model === "cello_drone" || model === "waterphone";
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: isLoop ? 1.8 : 0.9, sampleRate: 48000, channels: 2, loop: isLoop },
        nodes: {
          b: {
            type: "phys.bowed",
            model,
            pitch: model === "cello_drone" ? 110 : 320,
            pressure: 0.78,
            bowSpeed: 0.85,
            rosin: 0.62,
            inharmonic: 0.55,
            vibrato: 0.55,
            spread: 0.72,
            seed: 17,
          },
          limit: { type: "dyn.limiter", in: "b", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: isLoop ? 0 : 0.08 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.bowed ${model}`).toBeGreaterThan(-24);
      expect(stats.summary.monoLossDb, `phys.bowed ${model} mono`).toBeLessThan(2.5);
      if (isLoop) {
        expect(stats.loopSeam, `phys.bowed ${model} loopSeam`).not.toBeNull();
        expect(stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
        expect(stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
      }
    }
  });

  it("Theme 1B: phys.pneumatic 全 6 モデルが決定的に発音し、gas_leak ループでシームレス継ぎ目を満たす", () => {
    for (const model of ["airlock_seal", "hydraulic_piston", "steam_valve", "gas_leak", "tire_hiss", "spray_burst"] as const) {
      const isLoop = model === "gas_leak";
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: isLoop ? 1.8 : 0.95, sampleRate: 48000, channels: 2, loop: isLoop },
        nodes: {
          p: {
            type: "phys.pneumatic",
            model,
            pressure: 0.92,
            aperture: 0.78,
            valve: 0.85,
            pipeTone: 1.0,
            moisture: 0.48,
            spread: 0.68,
            seed: 23,
          },
          limit: { type: "dyn.limiter", in: "p", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: isLoop ? 0 : 0.08 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.pneumatic ${model}`).toBeGreaterThan(-22);
      expect(stats.summary.monoLossDb, `phys.pneumatic ${model} mono`).toBeLessThan(2.8);
      if (isLoop) {
        expect(stats.loopSeam).not.toBeNull();
        expect(stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
        expect(stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
      }
    }
  });

  it("Theme 1C: phys.fauna 全 6 モデルが loop=true で決定的にシームレスループ（W_LOOP_SEAM なし）を満たす", () => {
    for (const model of [
      "songbird_forest",
      "crow_hawk",
      "night_crickets",
      "summer_cicadas",
      "marsh_frogs",
      "owl_twilight",
    ] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 2.4, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          f: {
            type: "phys.fauna",
            model,
            density: 0.88,
            activity: 0.9,
            distance: 0.3,
            spread: 0.8,
            seed: 31,
          },
          limit: { type: "dyn.limiter", in: "f", ceiling: -2.4, release: 0.06, dcBlock: true, fadeOut: 0 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.fauna ${model}`).toBeGreaterThan(-24);
      expect(stats.summary.monoLossDb, `phys.fauna ${model} mono`).toBeLessThan(2.8);
      expect(stats.loopSeam, `phys.fauna ${model} loopSeam`).not.toBeNull();
      expect(stats.loopSeam!.sampleJump, `phys.fauna ${model} jump`).toBeLessThanOrEqual(0.08);
      expect(stats.loopSeam!.rmsDiffDb, `phys.fauna ${model} rms`).toBeLessThanOrEqual(3.0);
    }
  });

  it("Theme 1D: mix.morph 全 4 モードが連続補間・帯域別遷移・XY 4 点補間を正しく実行する", () => {
    for (const mode of ["equal_power", "linear", "spectral_band", "xy_quad"] as const) {
      const { rendered, stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          lo: { type: "osc.basic", wave: "sine", freq: 140, gain: -6 },
          hi: { type: "osc.basic", wave: "sine", freq: 1800, gain: -6 },
          ...(mode === "xy_quad"
            ? {
                mid1: { type: "osc.basic", wave: "triangle", freq: 440, gain: -6 },
                mid2: { type: "osc.basic", wave: "triangle", freq: 880, gain: -6 },
              }
            : {}),
          m: {
            type: "mix.morph",
            in1: "lo",
            in2: "hi",
            ...(mode === "xy_quad" ? { in3: "mid1", in4: "mid2" } : {}),
            mode,
            pos: { from: 0, to: 1, ease: "linear" },
            posY: { from: 0, to: 1, ease: "linear" },
            bandStagger: 0.35,
          },
          limit: { type: "dyn.limiter", in: "m", ceiling: -2.0, release: 0.04, dcBlock: true, fadeOut: 0.04 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `mix.morph ${mode}`).toBeGreaterThan(-16);
      if (mode === "equal_power" || mode === "spectral_band") {
        // 前半 (lo 140Hz 支配) より後半 (hi 1800Hz 支配) の方が重心が高い
        const firstSlice = stats.slices[0]!;
        const lastSlice = stats.slices[stats.slices.length - 2]!;
        expect(lastSlice.centroidHz, `mix.morph ${mode} sweep`).toBeGreaterThan(firstSlice.centroidHz * 2);
      }
      expect(rendered.buffer.length).toBe(Math.round(48000 * 0.8));
    }
  });

  it("Theme 2: space.plate 全 4 モデルが決定的に残響付加し、loop=true でもシームレス継ぎ目を満たす", () => {
    for (const model of ["steel_plate", "gold_foil", "spring_tank", "gated_80s"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          hit: { type: "phys.modal", material: "metal", freq: 580, decay: 0.3, strike: 0.0012, brightness: 0.72, seed: 5 },
          pl: {
            type: "space.plate",
            in: "hit",
            model,
            decay: 1.0,
            damp: 0.4,
            predelay: 0.01,
            dispersion: 0.75,
            lowCut: 160,
            width: 0.86,
            mix: 0.45,
            seed: 9,
          },
          limit: { type: "dyn.limiter", in: "pl", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.08 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `space.plate ${model}`).toBeGreaterThan(-24);
      expect(stats.summary.monoLossDb, `space.plate ${model} mono`).toBeLessThan(2.5);
    }

    // loop=true でのシームレス動作確認
    const loopRes = compileAndRender({
      version: 1,
      audio: { duration: 1.8, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "phys.bowed", model: "cello_drone", pitch: 110, pressure: 0.7, bowSpeed: 0.8, seed: 3 },
        pl: { type: "space.plate", in: "src", model: "gold_foil", decay: 1.1, damp: 0.45, mix: 0.35, seed: 4 },
        limit: { type: "dyn.limiter", in: "pl", ceiling: -2.4, release: 0.06, dcBlock: true, fadeOut: 0 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    expect(loopRes.stats.loopSeam).not.toBeNull();
    expect(loopRes.stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(loopRes.stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
  });

  it("Theme 3 & 5: NODE_LIST=113・参照音響特徴距離＆スターター自動生成・共有 exploreGraphParams が正しく動く", () => {
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(113);
    for (const t of ["phys.bowed", "phys.pneumatic", "phys.fauna", "mix.morph", "space.plate"]) {
      const def = NODE_LIST.find((d) => d.type === t)!;
      expect(def, `node ${t}`).toBeDefined();
      expect(isLoopFriendlyNode(def), `loop friendly ${t}`).toBe(true);
    }

    // 参照音声を解析 -> 自己一致度 100% -> スターターグラフ生成 -> 検証＆描画通過
    const refRender = compileAndRender({
      version: 1,
      audio: { duration: 0.75, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.modal", material: "metal", freq: 680, decay: 0.35, strike: 0.001, brightness: 0.7, seed: 4 },
        limit: { type: "dyn.limiter", in: "hit", ceiling: -2.0, release: 0.04, dcBlock: true, fadeOut: 0.06 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    const refAnalysis = analyzeReferenceAudio(refRender.rendered.buffer, 48000, 2);
    const sig = computeAudioSignature(refAnalysis.stats, refAnalysis);
    const selfScore = scoreSignatureSimilarity(sig, sig);
    expect(selfScore.similarity).toBe(100);

    let starter = generateStarterGraphFromReference(refAnalysis, "ref-metal");
    const fixed = autoFixGraphText(starter);
    if (!fixed.error && fixed.changed) starter = fixed.text;
    const starterVal = validateText(starter);
    expect(starterVal.issues, JSON.stringify(starterVal.issues)).toEqual([]);
    const starterRen = renderGraph(starterVal.graph!);
    const starterStats = analyzeAudio(starterRen.buffer, starterRen.stereoBeforeMono, starterVal.graph!.audio);
    expect(starterStats.warnings).toEqual([]);

    // 共有 exploreGraphParams の決定性＆ランキング検証
    const exp1 = exploreGraphParams(starter, { count: 4, seed: 5 });
    const exp2 = exploreGraphParams(starter, { count: 4, seed: 5 });
    expect(exp1.ok).toBe(true);
    expect(exp1.candidates.length).toBe(4);
    expect(exp1.candidates.map((c) => c.params)).toEqual(exp2.candidates.map((c) => c.params));
    expect(exp1.candidates[0]!.score).toBeGreaterThanOrEqual(exp1.candidates[3]!.score);
  });
});
