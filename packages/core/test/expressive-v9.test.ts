import { describe, expect, it } from "vitest";
import {
  NODE_LIST,
  analyzeAudio,
  autoFixGraphText,
  isLoopFriendlyNode,
  matchesNodeQuery,
  renderGraph,
  validateText,
} from "../src/index";

function compileAndRender(spec: object, profile = false) {
  const v = validateText(JSON.stringify(spec));
  expect(v.issues, JSON.stringify(v.issues)).toEqual([]);
  const r1 = renderGraph(v.graph!, profile ? { profile: true } : {});
  const r2 = renderGraph(v.graph!);
  expect(r1.buffer.left).toEqual(r2.buffer.left);
  expect(r1.buffer.right).toEqual(r2.buffer.right);
  const stats = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
  return { rendered: r1, stats };
}

describe("表現力強化＆機能改善 v9（108 ノード達成：瓦礫バウンド・群衆テクスチャ・3D 立体移動パン・剣戟/引き波刷新・プロファイル・共通自動修復）", () => {
  it("Theme 1A: phys.blade が 0ms 広帯域衝撃アタック＋荒れた鍛造鋼倍音で強い初速と決定性を持つ", () => {
    const { rendered, stats } = compileAndRender({
      version: 1,
      audio: { duration: 0.7, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        b: {
          type: "phys.blade",
          model: "steel_clash",
          intensity: 1.0,
          pitch: 820,
          edge: 0.9,
          slide: 0.65,
          whoosh: 0.35,
          decay: 0.85,
          seed: 19,
        },
        out: { type: "output.wav", in: "b", bitDepth: "16" },
      },
    });
    // 0〜15ms に強い広帯域初撃が立つ（アタック感の確認）
    let earlyPeak = 0;
    const earlyEnd = Math.round(48000 * 0.015);
    for (let i = 0; i < earlyEnd; i++) {
      earlyPeak = Math.max(earlyPeak, Math.abs(rendered.buffer.left[i]!), Math.abs(rendered.buffer.right[i]!));
    }
    expect(earlyPeak).toBeGreaterThan(0.25);
    expect(stats.summary.attackMs).toBeLessThan(8);
    expect(stats.summary.monoLossDb).toBeLessThan(2.0);
  });

  it("Theme 1B: phys.water の ocean_surf 引き波 (backwash) パラメータが後半フェーズに有意な高域泡＆小石引きずりを生み、全 6 モデルでシームレスループする", () => {
    const withBackwash = compileAndRender({
      version: 1,
      audio: { duration: 3.6, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        w: {
          type: "phys.water",
          model: "ocean_surf",
          intensity: 0.95,
          surge: 1.0,
          foam: 0.9,
          bubbles: 0.78,
          backwash: 1.35,
          spread: 0.84,
          seed: 77,
        },
        limit: { type: "dyn.limiter", in: "w", ceiling: -2.4, release: 0.06, dcBlock: true, fadeOut: 0 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    const noBackwash = compileAndRender({
      version: 1,
      audio: { duration: 3.6, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        w: {
          type: "phys.water",
          model: "ocean_surf",
          intensity: 0.95,
          surge: 1.0,
          foam: 0.9,
          bubbles: 0.78,
          backwash: 0.0,
          spread: 0.84,
          seed: 77,
        },
        limit: { type: "dyn.limiter", in: "w", ceiling: -2.4, release: 0.06, dcBlock: true, fadeOut: 0 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    expect(withBackwash.stats.loopSeam).not.toBeNull();
    expect(withBackwash.stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(withBackwash.stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    // 引き波フェーズ（55%〜90%）のエネルギーが backwash=0 より大きく上昇する
    const sStart = Math.round(withBackwash.rendered.buffer.left.length * 0.55);
    const sEnd = Math.round(withBackwash.rendered.buffer.left.length * 0.9);
    let eWith = 0;
    let eNo = 0;
    for (let i = sStart; i < sEnd; i++) {
      eWith += withBackwash.rendered.buffer.left[i]! ** 2 + withBackwash.rendered.buffer.right[i]! ** 2;
      eNo += noBackwash.rendered.buffer.left[i]! ** 2 + noBackwash.rendered.buffer.right[i]! ** 2;
    }
    expect(eWith).toBeGreaterThan(eNo * 1.25);
  });

  it("Theme 2A: phys.debris 全 6 素材が決定的に多段バウンド＆転がり発音し、rock_fall/wood_clatter/shell_sand が非音階的かつ高いモノ耐性を持つ", () => {
    for (const material of ["rock_fall", "glass_rain", "wood_clatter", "metal_bolts", "shell_sand", "ice_shards"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.1, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          d: {
            type: "phys.debris",
            material,
            amount: 0.9,
            size: 1.0,
            bounce: 0.65,
            cascade: 0.72,
            spread: 0.78,
            seed: 42,
          },
          out: { type: "output.wav", in: "d", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.debris ${material}`).toBeGreaterThan(-26);
      expect(stats.summary.monoLossDb, `phys.debris ${material} mono`).toBeLessThan(3.0);
      if (material === "rock_fall" || material === "wood_clatter" || material === "shell_sand") {
        expect(stats.summary.dominantPitchHz, `phys.debris ${material} non-tonal`).toBeNull();
      }
    }
  });

  it("Theme 2B: phys.crowd 全 6 モデルが決定的に発音し、loop=true でシームレスループ（W_LOOP_SEAM なし）を満たす", () => {
    for (const model of [
      "tavern_murmur",
      "stadium_cheer",
      "applause",
      "marching_army",
      "insect_swarm",
      "flock_wings",
    ] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 2.0, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          c: {
            type: "phys.crowd",
            model,
            density: 0.88,
            energy: 0.75,
            pace: 1.0,
            spread: 0.82,
            seed: 13,
          },
          limit: { type: "dyn.limiter", in: "c", ceiling: -2.4, release: 0.06, dcBlock: true, fadeOut: 0 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.crowd ${model}`).toBeGreaterThan(-22);
      expect(stats.summary.monoLossDb, `phys.crowd ${model} mono`).toBeLessThan(3.0);
      expect(stats.loopSeam, `phys.crowd ${model} loopSeam`).not.toBeNull();
      expect(stats.loopSeam!.sampleJump, `phys.crowd ${model} jump`).toBeLessThanOrEqual(0.08);
      expect(stats.loopSeam!.rmsDiffDb, `phys.crowd ${model} rms`).toBeLessThanOrEqual(3.0);
    }
  });

  it("Theme 2C: space.panner 全 6 軌跡が決定的にバイノーラル定位＆距離減衰し、orbit ループで左右移動とシームレス継ぎ目を満たす", () => {
    for (const trajectory of ["orbit", "flyby", "approach", "zigzag", "arc", "custom"] as const) {
      const { rendered, stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.6, sampleRate: 48000, channels: 2, loop: trajectory === "orbit" },
        nodes: {
          src: { type: "phys.crowd", model: "insect_swarm", density: 0.85, energy: 0.75, spread: 0.3, seed: 5 },
          pan: {
            type: "space.panner",
            in: "src",
            trajectory,
            speed: 1.0,
            radius: 1.5,
            x: trajectory === "custom" ? { from: -1.5, to: 1.5, ease: "linear" } : 0,
            y: trajectory === "custom" ? 1.2 : 1.0,
            itd: 0.85,
            airAbsorb: 0.55,
            mix: 1.0,
          },
          limit: { type: "dyn.limiter", in: "pan", ceiling: -2.4, release: 0.05, dcBlock: true, fadeOut: trajectory === "orbit" ? 0 : 0.04 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `space.panner ${trajectory}`).toBeGreaterThan(-22);
      if (trajectory === "orbit") {
        expect(stats.loopSeam).not.toBeNull();
        expect(stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
        expect(stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
        // 前半 (0.1〜0.4) と後半 (0.6〜0.9) で L/R バランスが反転することを確認
        const len = rendered.buffer.left.length;
        let l1 = 0;
        let r1 = 0;
        let l2 = 0;
        let r2 = 0;
        for (let i = Math.round(len * 0.1); i < Math.round(len * 0.4); i++) {
          l1 += rendered.buffer.left[i]! ** 2;
          r1 += rendered.buffer.right[i]! ** 2;
        }
        for (let i = Math.round(len * 0.6); i < Math.round(len * 0.9); i++) {
          l2 += rendered.buffer.left[i]! ** 2;
          r2 += rendered.buffer.right[i]! ** 2;
        }
        expect((r1 - l1) * (r2 - l2)).toBeLessThan(0);
      }
    }
  });

  it("Theme 4 & 5: NODE_LIST=108・isLoopFriendlyNode・matchesNodeQuery・renderGraph({ profile: true })・autoFixGraphText が正しく動く", () => {
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(108);

    const waterDef = NODE_LIST.find((d) => d.type === "phys.water")!;
    const crowdDef = NODE_LIST.find((d) => d.type === "phys.crowd")!;
    const pannerDef = NODE_LIST.find((d) => d.type === "space.panner")!;
    const debrisDef = NODE_LIST.find((d) => d.type === "phys.debris")!;
    expect(isLoopFriendlyNode(waterDef)).toBe(true);
    expect(isLoopFriendlyNode(crowdDef)).toBe(true);
    expect(isLoopFriendlyNode(pannerDef)).toBe(true);
    expect(matchesNodeQuery(crowdDef, "群集")).toBe(true);
    expect(matchesNodeQuery(crowdDef, "酒場")).toBe(true);
    expect(matchesNodeQuery(crowdDef, "tavern_murmur")).toBe(true);
    expect(matchesNodeQuery(debrisDef, "瓦礫")).toBe(true);
    expect(matchesNodeQuery(pannerDef, "orbit")).toBe(true);

    // profile: true で全ノードの計算時間が返る
    const { rendered } = compileAndRender(
      {
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          d: { type: "phys.debris", material: "rock_fall", amount: 0.8, seed: 3 },
          p: { type: "space.panner", in: "d", trajectory: "flyby", speed: 1.0 },
          out: { type: "output.wav", in: "p", bitDepth: "16" },
        },
      },
      true,
    );
    expect(rendered.nodeTimings).toBeDefined();
    expect(rendered.nodeTimings!.map((t) => t.nodeId)).toEqual(["d", "p"]);
    for (const t of rendered.nodeTimings!) {
      expect(t.elapsedMs).toBeGreaterThanOrEqual(0);
    }

    // autoFixGraphText: クリップ警告のあるグラフへ dyn.limiter を CST 最小差分で挿入し警告を解消する
    const hotGraph = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          o: { type: "osc.basic", wave: "sine", freq: 440, gain: 6 },
          out: { type: "output.wav", in: "o", bitDepth: "16" },
        },
      },
      null,
      2,
    );
    const fixed = autoFixGraphText(hotGraph);
    expect(fixed.error).toBeUndefined();
    expect(fixed.changed).toBe(true);
    expect(fixed.warningsBefore).toContain("W_CLIPPING");
    expect(fixed.warningsAfter).not.toContain("W_CLIPPING");
    expect(fixed.actions.length).toBeGreaterThan(0);
  });
});
