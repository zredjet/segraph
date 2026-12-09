import { describe, expect, it } from "vitest";
import { analyzeAudio, renderGraph, validateText } from "../src/index";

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

describe("表現力強化 v7（100 ノード達成：砂利ザリッ噛み込み・4 層リアル雨・多層重厚風・遠景キャノピー・3 帯域彫刻＆ティルト）", () => {
  it("phys.crunch 全 6 材質と刷新 phys.footstep/phys.granular が中〜中高域重心の無音程ザリッ噛み込みを生成する", () => {
    for (const material of ["gravel_bite", "crust_snow", "dry_leaves", "bone_crush", "wood_splinter", "shell_crunch"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c: {
            type: "phys.crunch",
            material,
            force: { keys: [[0, 1.0, "outQuad"], [0.22, 0.28, "inQuad"], [0.48, 0.02]] },
            bite: 0.95,
            coarseness: 0.85,
            seed: 17,
          },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.crunch ${material}`).toBeGreaterThan(-28);
      expect(stats.summary.pitchHz, `phys.crunch ${material} non-tonal`).toBeUndefined();
      if (material === "gravel_bite") {
        // 砂利ザリッ噛み込みは超高域ヒス過多にならず Mid+Presence に集中する
        expect(stats.summary.bands.mid + stats.summary.bands.presence).toBeGreaterThan(0.65);
        expect(stats.summary.bands.air).toBeLessThan(0.18);
      }
    }

    const gravelStep = compileAndRender({
      version: 1,
      audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "phys.footstep", surface: "gravel", shoe: "boot", action: "walk", weight: 0.78, scuff: 0.65, grit: 1.0, steps: 1, seed: 31 },
        out: { type: "output.wav", in: "s", bitDepth: "16" },
      },
    });
    expect(gravelStep.stats.summary.pitchHz).toBeUndefined();
    expect(gravelStep.stats.summary.bands.mid + gravelStep.stats.summary.bands.presence).toBeGreaterThan(0.65);
    expect(gravelStep.stats.summary.bands.air).toBeLessThan(0.2);
  });

  it("phys.weather の 4 層雨（地面跳ね返り splashback ＋ 遠景反響 farEcho）と space.canopy 全 6 環境がシームレス動作する", () => {
    const dryRain = compileAndRender({
      version: 1,
      audio: { duration: 1.4, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        r: { type: "phys.weather", model: "rain_heavy", intensity: 0.85, surface: 0.7, puddle: 0.5, splashback: 0, farEcho: 0, seed: 7 },
        out: { type: "output.wav", in: "r", bitDepth: "16" },
      },
    });
    const richRain = compileAndRender({
      version: 1,
      audio: { duration: 1.4, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        r: { type: "phys.weather", model: "rain_heavy", intensity: 0.85, surface: 0.7, puddle: 0.9, splashback: 1.25, farEcho: 1.1, seed: 7 },
        out: { type: "output.wav", in: "r", bitDepth: "16" },
      },
    });
    expect(richRain.stats.summary.rmsDb).toBeGreaterThan(dryRain.stats.summary.rmsDb + 0.8);
    expect(richRain.stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(richRain.stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    for (const environment of ["rain_city", "deep_forest", "mountain_valley", "open_sea", "stone_ruins", "cavern_vast"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.2, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          src: { type: "phys.weather", model: "rain_light", intensity: 0.8, seed: 3 },
          c: { type: "space.canopy", in: "src", environment, distance: 40, decay: 1.2, diffusion: 0.85, wet: 0.48, seed: 11 },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `space.canopy ${environment}`).toBeGreaterThan(-30);
      expect(stats.loopSeam!.sampleJump, `space.canopy ${environment} jump`).toBeLessThanOrEqual(0.08);
      expect(stats.loopSeam!.rmsDiffDb, `space.canopy ${environment} rms`).toBeLessThanOrEqual(3.0);
    }
  });

  it("phys.wind 全 6 環境が多層非同期ステレオ重厚風をシームレスループ対応で生成する", () => {
    for (const environment of ["gale", "canyon", "blizzard", "forest", "eaves", "vacuum"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.6, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          w: { type: "phys.wind", environment, intensity: 0.92, weight: 1.15, howl: 0.88, turbulence: 0.95, spread: 0.82, seed: 44 },
          out: { type: "output.wav", in: "w", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.wind ${environment}`).toBeGreaterThan(-26);
      expect(stats.summary.monoLossDb, `phys.wind ${environment} monoLoss`).toBeLessThan(1.5);
      expect(stats.loopSeam!.sampleJump, `phys.wind ${environment} jump`).toBeLessThanOrEqual(0.08);
      expect(stats.loopSeam!.rmsDiffDb, `phys.wind ${environment} rms`).toBeLessThanOrEqual(3.0);
      if (environment === "gale" || environment === "vacuum") {
        expect(stats.summary.bands.sub + stats.summary.bands.bass).toBeGreaterThan(0.5);
      }
    }
  });

  it("filter.tilt の明暗傾き＆中域バイト制御、および dyn.sculpt の LR4 3 帯域トランジェント彫刻が物理通りに働く", () => {
    const darkTilt = compileAndRender({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "pink", seed: 1 },
        e: { type: "env.decay", in: "n", attack: 0.002, decay: 0.18 },
        t: { type: "filter.tilt", in: "e", tiltDb: -8, pivotHz: 1000, biteDb: 0, airDb: -6, mix: 1.0 },
        out: { type: "output.wav", in: "t", bitDepth: "16" },
      },
    });
    const brightTilt = compileAndRender({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "pink", seed: 1 },
        e: { type: "env.decay", in: "n", attack: 0.002, decay: 0.18 },
        t: { type: "filter.tilt", in: "e", tiltDb: 8, pivotHz: 1000, biteDb: 0, airDb: 6, mix: 1.0 },
        out: { type: "output.wav", in: "t", bitDepth: "16" },
      },
    });
    expect(brightTilt.stats.summary.centroidHz).toBeGreaterThan(darkTilt.stats.summary.centroidHz * 1.6);

    const flatSculpt = compileAndRender({
      version: 1,
      audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.crunch", material: "gravel_bite", force: { keys: [[0, 1.0], [0.22, 0.2], [0.4, 0.01]] }, seed: 2 },
        s: { type: "dyn.sculpt", in: "c", lowAttack: 0, midAttack: 0, highAttack: 0, lowSustain: 0, midSustain: 0, highSustain: 0, mix: 1.0 },
        out: { type: "output.wav", in: "s", bitDepth: "16" },
      },
    });
    const punchSculpt = compileAndRender({
      version: 1,
      audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.crunch", material: "gravel_bite", force: { keys: [[0, 1.0], [0.22, 0.2], [0.4, 0.01]] }, seed: 2 },
        s: { type: "dyn.sculpt", in: "c", lowAttack: 4, midAttack: 8, highAttack: 2, lowSustain: -3, midSustain: -2, highSustain: -6, mix: 1.0 },
        out: { type: "output.wav", in: "s", bitDepth: "16" },
      },
    });
    expect(punchSculpt.stats.summary.peakDb).toBeGreaterThan(flatSculpt.stats.summary.peakDb + 1.5);
  });
});
