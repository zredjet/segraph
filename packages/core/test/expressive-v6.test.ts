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

describe("表現力強化 v6（脱・電子音破砕・拡散ボディ・微細砂利グリット・水音＆重厚風・新設 5 ノード）", () => {
  it("phys.fracture の木・岩・骨は純粋正弦波ゼロの広帯域破砕となり、拡散 filter.body も全 7 筐体で低モノラル損失・非電子音を保つ", () => {
    for (const mat of ["wood_snap", "bone", "rock", "ice_crack", "glass_shatter", "metal_tear"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          f: { type: "phys.fracture", material: mat, stress: 0.6, breakAt: 0.08, hardness: 0.8, debris: 0.8, size: 0.9, seed: 11 },
          out: { type: "output.wav", in: "f", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.fracture ${mat}`).toBeGreaterThan(-30);
      if (mat === "wood_snap" || mat === "rock" || mat === "bone") {
        // 木・岩・骨は電子的な音程ピークを持たない
        expect(stats.summary.pitchHz, `${mat} should have no tonal pitch`).toBeUndefined();
        expect(stats.summary.flatness, `${mat} broadband flatness`).toBeGreaterThan(0.14);
      }
    }

    for (const body of ["earth", "wood_box", "stone_slab", "metal_plate", "hollow_body", "armor", "vehicle_hull"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "phys.fracture", material: "wood_snap", stress: 0, breakAt: 0, hardness: 0.85, debris: 0.4, size: 0.85, seed: 3 },
          b: { type: "filter.body", in: "src", body, size: 1.0, damping: 0.6, presence: 0.65, mix: 0.75, seed: 9 },
          out: { type: "output.wav", in: "b", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `filter.body ${body}`).toBeGreaterThan(-35);
      expect(stats.summary.monoLossDb, `filter.body ${body} monoLoss`).toBeLessThan(1.2);
      if (body === "earth" || body === "wood_box" || body === "stone_slab" || body === "hollow_body") {
        expect(stats.summary.pitchHz, `filter.body ${body} non-tonal`).toBeUndefined();
      }
    }
  });

  it("phys.footstep の微細砂利グリット雑音層が有効に機能し、phys.granular もループ継ぎ目を満たす", () => {
    const noGrit = compileAndRender({
      version: 1,
      audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "phys.footstep", surface: "gravel", shoe: "boot", action: "walk", weight: 0.72, scuff: 0.6, grit: 0, steps: 1, seed: 5 },
        out: { type: "output.wav", in: "s", bitDepth: "16" },
      },
    });
    const withGrit = compileAndRender({
      version: 1,
      audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "phys.footstep", surface: "gravel", shoe: "boot", action: "walk", weight: 0.72, scuff: 0.6, grit: 1.1, steps: 1, seed: 5 },
        out: { type: "output.wav", in: "s", bitDepth: "16" },
      },
    });
    expect(withGrit.stats.summary.pitchHz).toBeUndefined();
    expect(withGrit.stats.summary.flatness).toBeGreaterThan(0.15);
    expect(withGrit.stats.summary.rmsDb).toBeGreaterThan(noGrit.stats.summary.rmsDb);

    const granLoop = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        g: { type: "phys.granular", material: "gravel", pressure: 0.7, shear: 0.65, grit: 1.0, seed: 8 },
        out: { type: "output.wav", in: "g", bitDepth: "16" },
      },
    });
    expect(granLoop.stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(granLoop.stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
  });

  it("phys.weather の水溜り水音(puddle)と重厚風圧(weight)、および phys.fire 全 6 モデルがシームレスループ対応で動作する", () => {
    const lightWind = compileAndRender({
      version: 1,
      audio: { duration: 1.4, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        w: { type: "phys.weather", model: "wind_gust", intensity: 0.9, weight: 0.1, seed: 2 },
        out: { type: "output.wav", in: "w", bitDepth: "16" },
      },
    });
    const heavyWind = compileAndRender({
      version: 1,
      audio: { duration: 1.4, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        w: { type: "phys.weather", model: "wind_gust", intensity: 0.9, weight: 1.35, seed: 2 },
        out: { type: "output.wav", in: "w", bitDepth: "16" },
      },
    });
    const lightSubBass = lightWind.stats.summary.bands.sub + lightWind.stats.summary.bands.bass;
    const heavySubBass = heavyWind.stats.summary.bands.sub + heavyWind.stats.summary.bands.bass;
    expect(heavySubBass).toBeGreaterThan(lightSubBass + 0.12);
    expect(heavyWind.stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(heavyWind.stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    const wetRain = compileAndRender({
      version: 1,
      audio: { duration: 1.2, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        r: { type: "phys.weather", model: "rain_heavy", intensity: 0.9, puddle: 1.15, seed: 4 },
        out: { type: "output.wav", in: "r", bitDepth: "16" },
      },
    });
    expect(wetRain.stats.summary.peakDb).toBeGreaterThan(-24);
    expect(wetRain.stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(wetRain.stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    for (const model of ["campfire", "torch", "inferno", "flamethrower", "gas_burner", "embers"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.2, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          f: { type: "phys.fire", model, intensity: 0.9, roar: 0.85, crackle: 0.85, seed: 19 },
          out: { type: "output.wav", in: "f", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.fire ${model}`).toBeGreaterThan(-34);
      expect(stats.loopSeam!.sampleJump, `phys.fire ${model} jump`).toBeLessThanOrEqual(0.08);
      expect(stats.loopSeam!.rmsDiffDb, `phys.fire ${model} rms`).toBeLessThanOrEqual(3.0);
    }
  });

  it("noise.texture 全 8 種・distort.grit 全 5 種・phys.rattle 全 6 種・space.outdoor 全 6 地形が物理通りに機能する", () => {
    for (const texture of ["fine_gravel", "dry_sand", "water_trickle", "wood_splinter", "fabric_rub", "vinyl_dust", "air_hiss", "crowd_murmur"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          t: { type: "noise.texture", texture, density: 0.9, roughness: 0.75, tone: 0.55, seed: 6 },
          out: { type: "output.wav", in: "t", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `noise.texture ${texture}`).toBeGreaterThan(-32);
      expect(stats.loopSeam!.sampleJump, `noise.texture ${texture} jump`).toBeLessThanOrEqual(0.08);
      expect(stats.loopSeam!.rmsDiffDb, `noise.texture ${texture} rms`).toBeLessThanOrEqual(3.0);
    }

    // distort.grit: 無音入力ではノイズ床を漏らさず完全無音のまま、有音入力でザラつきを注入
    const silentGrit = compileAndRender({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "env.curve", level: 0, preset: "free" },
        g: { type: "distort.grit", in: "s", mode: "sand_grit", amount: 1.2, mix: 1.0, seed: 1 },
        out: { type: "output.wav", in: "g", bitDepth: "16" },
      },
    });
    expect(silentGrit.stats.summary.peakDb).toBeLessThan(-90);

    for (const mode of ["sand_grit", "splinter", "spray", "scrape", "air_turbulence"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: { type: "phys.membrane", freq: 110, pitchDrop: 12, decay: 0.14, seed: 2 },
          g: { type: "distort.grit", in: "s", mode, amount: 0.85, transientBoost: 0.9, mix: 0.9, seed: 7 },
          out: { type: "output.wav", in: "g", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `distort.grit ${mode}`).toBeGreaterThan(-26);
    }

    for (const material of ["chain", "armor", "keys", "coins", "bones", "glass_pile"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          r: { type: "phys.rattle", material, motion: 0.85, weight: 0.9, density: 0.9, seed: 15 },
          out: { type: "output.wav", in: "r", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.rattle ${material}`).toBeGreaterThan(-30);
      expect(stats.loopSeam!.sampleJump, `phys.rattle ${material} jump`).toBeLessThanOrEqual(0.08);
      if (material === "bones") {
        expect(stats.summary.pitchHz).toBeUndefined();
      }
    }

    // space.outdoor: 距離を 2m → 70m に遠ざけると空気高域吸収によりスペクトル重心が明確に下がる
    const nearOut = compileAndRender({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "noise.color", color: "white", seed: 1 },
        e: { type: "env.decay", in: "s", attack: 0.002, decay: 0.06 },
        o: { type: "space.outdoor", in: "e", terrain: "open_field", distance: 1.5, humidity: 0.3, reflection: 0.5, mix: 1.0, seed: 3 },
        out: { type: "output.wav", in: "o", bitDepth: "16" },
      },
    });
    const farOut = compileAndRender({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "noise.color", color: "white", seed: 1 },
        e: { type: "env.decay", in: "s", attack: 0.002, decay: 0.06 },
        o: { type: "space.outdoor", in: "e", terrain: "open_field", distance: 70, humidity: 0.3, reflection: 0.5, mix: 1.0, seed: 3 },
        out: { type: "output.wav", in: "o", bitDepth: "16" },
      },
    });
    expect(farOut.stats.summary.centroidHz).toBeLessThan(nearOut.stats.summary.centroidHz * 0.65);

    for (const terrain of ["open_field", "forest", "street", "canyon", "courtyard", "snowfield"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: { type: "phys.fracture", material: "rock", stress: 0, breakAt: 0, debris: 0.4, seed: 9 },
          o: { type: "space.outdoor", in: "s", terrain, distance: 8, reflection: 0.8, mix: 0.9, seed: 4 },
          out: { type: "output.wav", in: "o", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `space.outdoor ${terrain}`).toBeGreaterThan(-34);
    }
  });
});
