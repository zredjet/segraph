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

describe("表現力強化 v8（105 ノード達成：剣戟＆発砲物理・マクロ連続水環境・非線形声帯分岐・建築ルーム・動的スペクトル共鳴サプレッサー）", () => {
  it("Theme 1: phys.blade 全 6 モデル＆phys.ballistic 全 6 モデルが決定的に発音し、薬莢・距離・滑走物理が反映される", () => {
    for (const model of ["katana_draw", "steel_clash", "parry_ring", "dagger_slice", "heavy_cleave", "blade_scrape"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.72, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          b: {
            type: "phys.blade",
            model,
            intensity: { keys: [[0, 1.0, "outExpo"], [0.22, 0.35, "outQuad"], [0.62, 0.02]] },
            pitch: 840,
            edge: 0.8,
            slide: 0.6,
            whoosh: 0.45,
            decay: 0.75,
            seed: 19,
          },
          out: { type: "output.wav", in: "b", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.blade ${model}`).toBeGreaterThan(-26);
      expect(stats.summary.monoLossDb, `phys.blade ${model} mono`).toBeLessThan(3.0);
    }

    for (const model of ["pistol", "rifle", "shotgun", "sniper_crack", "cannon", "bow_release"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.9, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: {
            type: "phys.ballistic",
            model,
            caliber: 1.0,
            crack: 0.92,
            mech: 0.78,
            casing: 0.7,
            tail: 0.7,
            distance: 3.0,
            seed: 29,
          },
          out: { type: "output.wav", in: "s", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.ballistic ${model}`).toBeGreaterThan(-22);
      expect(stats.summary.monoLossDb, `phys.ballistic ${model} mono`).toBeLessThan(2.5);
    }

    // 空薬莢あり vs なしで 250ms 以降の後半高域エネルギーに有意差が出る
    const withCasing = compileAndRender({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "phys.ballistic", model: "pistol", casing: 1.2, tail: 0.05, seed: 7 },
        out: { type: "output.wav", in: "s", bitDepth: "16" },
      },
    });
    const noCasing = compileAndRender({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "phys.ballistic", model: "pistol", casing: 0.0, tail: 0.05, seed: 7 },
        out: { type: "output.wav", in: "s", bitDepth: "16" },
      },
    });
    let lateWith = 0;
    let lateNo = 0;
    const startIdx = Math.round(48000 * 0.2);
    for (let i = startIdx; i < withCasing.rendered.buffer.left.length; i++) {
      lateWith += withCasing.rendered.buffer.left[i]! ** 2 + withCasing.rendered.buffer.right[i]! ** 2;
      lateNo += noCasing.rendered.buffer.left[i]! ** 2 + noCasing.rendered.buffer.right[i]! ** 2;
    }
    expect(lateWith).toBeGreaterThan(lateNo * 1.8);
  });

  it("Theme 2: phys.water 全 6 モデルがシームレスループ条件（W_LOOP_SEAM なし）と水環境ごとの帯域特性を満たす", () => {
    for (const model of ["ocean_surf", "mountain_stream", "waterfall", "underwater", "river_rapids", "harbor_lap"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 1.6, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          w: {
            type: "phys.water",
            model,
            intensity: 0.92,
            surge: 0.9,
            foam: 0.85,
            bubbles: 0.82,
            spread: 0.82,
            seed: 41,
          },
          limit: { type: "dyn.limiter", in: "w", ceiling: -2.4, release: 0.06, dcBlock: true, fadeOut: 0 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `phys.water ${model}`).toBeGreaterThan(-18);
      expect(stats.loopSeam, `phys.water ${model} loopSeam`).not.toBeNull();
      expect(stats.loopSeam!.sampleJump, `phys.water ${model} sampleJump`).toBeLessThanOrEqual(0.08);
      expect(stats.loopSeam!.rmsDiffDb, `phys.water ${model} rmsDiffDb`).toBeLessThanOrEqual(3.0);
      if (model === "underwater") {
        expect(stats.summary.bands.sub + stats.summary.bands.bass + stats.summary.bands.lowMid).toBeGreaterThan(0.65);
      }
    }
  });

  it("Theme 3: phys.vocal の非線形分岐・粘膜ラトル・巨大胸郭が後方互換かつ明確な音響変化を生む", () => {
    const base = compileAndRender({
      version: 1,
      audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        v: { type: "phys.vocal", character: "monster", pitch: 95, vowel: 0.55, throat: 1.4, growl: 0.72, breath: 0.3, seed: 11 },
        out: { type: "output.wav", in: "v", bitDepth: "16" },
      },
    });
    const explicitZero = compileAndRender({
      version: 1,
      audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        v: {
          type: "phys.vocal",
          character: "monster",
          pitch: 95,
          vowel: 0.55,
          throat: 1.4,
          growl: 0.72,
          breath: 0.3,
          bifurcation: 0,
          mucus: 0,
          chest: 0,
          seed: 11,
        },
        out: { type: "output.wav", in: "v", bitDepth: "16" },
      },
    });
    expect(base.rendered.buffer.left).toEqual(explicitZero.rendered.buffer.left);
    expect(base.rendered.buffer.right).toEqual(explicitZero.rendered.buffer.right);

    const organic = compileAndRender({
      version: 1,
      audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        v: {
          type: "phys.vocal",
          character: "monster",
          pitch: 95,
          vowel: 0.55,
          throat: 1.4,
          growl: 0.72,
          breath: 0.3,
          bifurcation: 0.85,
          mucus: 0.65,
          chest: 0.85,
          seed: 11,
        },
        out: { type: "output.wav", in: "v", bitDepth: "16" },
      },
    });
    let diffSq = 0;
    for (let i = 0; i < base.rendered.buffer.left.length; i++) {
      const d = organic.rendered.buffer.left[i]! - base.rendered.buffer.left[i]!;
      diffSq += d * d;
    }
    expect(Math.sqrt(diffSq / base.rendered.buffer.left.length)).toBeGreaterThan(0.05);
    expect(organic.stats.summary.bands.sub + organic.stats.summary.bands.bass).toBeGreaterThan(
      base.stats.summary.bands.sub + base.stats.summary.bands.bass,
    );
  });

  it("Theme 4: space.room 全 7 壁材と spectral.soothe の狭帯域共鳴抑圧・delta 試聴・ループシームレスが機能する", () => {
    for (const material of ["concrete", "wood_hall", "tiled_bath", "cathedral_stone", "cavern", "metal_hangar", "small_booth"] as const) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.85, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          imp: { type: "phys.ballistic", model: "pistol", tail: 0.05, casing: 0, seed: 5 },
          room: { type: "space.room", in: "imp", material, size: 1.0, distance: 3.0, damping: 0.4, flutter: 0.5, mix: 0.65, seed: 6 },
          out: { type: "output.wav", in: "room", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `space.room ${material}`).toBeGreaterThan(-24);
      expect(stats.summary.monoLossDb, `space.room ${material} mono`).toBeLessThan(3.0);
    }

    // spectral.soothe: 広帯域ノイズに刺さった 2800Hz の強い狭帯域ピークをピンポイント抑圧できる
    const rawHarsh = compileAndRender({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "pink", seed: 3, gain: -12 },
        ring: { type: "osc.basic", wave: "sine", freq: 2800, gain: -2 },
        mix: { type: "mix.layers", in1: "n", gain1: 0, in2: "ring", gain2: 0 },
        out: { type: "output.wav", in: "mix", bitDepth: "16" },
      },
    });
    const soothed = compileAndRender({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "pink", seed: 3, gain: -12 },
        ring: { type: "osc.basic", wave: "sine", freq: 2800, gain: -2 },
        mix: { type: "mix.layers", in1: "n", gain1: 0, in2: "ring", gain2: 0 },
        soothe: { type: "spectral.soothe", in: "mix", depth: 14, sharpness: 5.0, focusLow: 1000, focusHigh: 6000, mode: "hard", mix: 1.0 },
        out: { type: "output.wav", in: "soothe", bitDepth: "16" },
      },
    });
    const delta = compileAndRender({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "pink", seed: 3, gain: -12 },
        ring: { type: "osc.basic", wave: "sine", freq: 2800, gain: -2 },
        mix: { type: "mix.layers", in1: "n", gain1: 0, in2: "ring", gain2: 0 },
        soothe: { type: "spectral.soothe", in: "mix", depth: 14, sharpness: 5.0, focusLow: 1000, focusHigh: 6000, mode: "delta", mix: 1.0 },
        out: { type: "output.wav", in: "soothe", bitDepth: "16" },
      },
    });
    // 2800Hz の突き抜けピークが明確に減衰し、delta には抑圧された共鳴エネルギーが現れる
    expect(soothed.stats.summary.rmsDb).toBeLessThan(rawHarsh.stats.summary.rmsDb - 4.0);
    expect(delta.stats.summary.peakDb).toBeGreaterThan(-15);

    // space.room + spectral.soothe のループシームレス確認
    const loopRes = compileAndRender({
      version: 1,
      audio: { duration: 1.6, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        w: { type: "phys.water", model: "mountain_stream", intensity: 0.9, seed: 12 },
        r: { type: "space.room", in: "w", material: "cavern", size: 1.1, distance: 3.5, mix: 0.45, seed: 13 },
        s: { type: "spectral.soothe", in: "r", depth: 6.0, sharpness: 3.8, focusLow: 800, focusHigh: 7500, mode: "soft", mix: 0.9 },
        limit: { type: "dyn.limiter", in: "s", ceiling: -2.4, release: 0.06, dcBlock: true, fadeOut: 0 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    expect(loopRes.stats.loopSeam).not.toBeNull();
    expect(loopRes.stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(loopRes.stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
  });
});
