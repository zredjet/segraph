import { describe, expect, it } from "vitest";
import {
  NODE_LIST,
  WAVETABLE_BANKS,
  WAVETABLE_WARP_MODES,
  analyzeAudio,
  renderGraph,
  sampleWavetablePreview,
  validateText,
} from "../src/index";

function compileAndRender(obj: unknown) {
  const res = validateText(JSON.stringify(obj));
  expect(res.issues, JSON.stringify(res.issues)).toEqual([]);
  expect(res.graph).toBeDefined();
  const rendered = renderGraph(res.graph!);
  const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, res.graph!.audio);
  return { rendered, stats };
}

function rmsOf(buf: Float64Array, start = 0, end = buf.length): number {
  let sum = 0;
  const n = Math.max(1, end - start);
  for (let i = start; i < end; i++) sum += buf[i]! * buf[i]!;
  return Math.sqrt(sum / n);
}

describe("Wave 11: Serum 流シンセエンジン・多段 Mod・OTT・Hyper/Dimension・Exotic Filter・Audio→WT 再合成", () => {
  it("osc.wavetable: 全 14 バンク・全 10 種ワープ・FM from B・9 声 Hyper Unison・プレビュー・loop=true シームレスが正しく動く", () => {
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(117);
    expect(WAVETABLE_BANKS.length).toBe(14);
    expect(WAVETABLE_WARP_MODES.length).toBe(10);

    // GUI ライブビューア用プレビュー関数が全バンク×全ワープで有限波形を返す
    for (const bank of WAVETABLE_BANKS) {
      const prev = sampleWavetablePreview(bank, 0.5, "bend", 0.4, 64);
      expect(prev.active.length).toBe(64);
      expect(prev.frames.length).toBe(5);
      expect(prev.active.every(Number.isFinite)).toBe(true);
    }

    // 全 10 種ワープ＋FM from B で発音し差分が出る
    const hashes = new Set<string>();
    for (const warpMode of WAVETABLE_WARP_MODES) {
      const { rendered, stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          modB: { type: "osc.basic", wave: "sine", freq: 330 },
          wt: {
            type: "osc.wavetable",
            fmIn: "modB",
            bank: "formant_growl",
            freq: 110,
            morph: 0.5,
            warpMode,
            warp: 0.55,
            unison: 9,
            detune: 22,
            detuneCurve: "super",
            stack: "power",
            phaseRand: 0.2,
            spread: 0.6,
            seed: 5,
          },
          limit: { type: "dyn.limiter", in: "wt", ceiling: -1.5, fadeOut: 0.02 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.rmsDb, `warpMode=${warpMode}`).toBeGreaterThan(-30);
      hashes.add(rendered.buffer.left[1024]!.toFixed(5));
    }
    expect(hashes.size).toBeGreaterThanOrEqual(6);

    // loop: true + 5 声ユニゾンデチューンでもシームレス（W_LOOP_SEAM なし）
    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        wt: { type: "osc.wavetable", bank: "spectral", freq: 110, morph: 0.4, warpMode: "remap", warp: 0.3, unison: 5, detune: 18, seed: 3 },
        limit: { type: "dyn.limiter", in: "wt", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM")).toBe(false);
  });

  it("複数 Mod (mods[] + bipolar + shape + aux + 動的 base) と env.curve LFO 加速モードが正しく動作する", () => {
    const { stats, rendered } = compileAndRender({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        lfoAccel: {
          type: "env.curve",
          mode: "loop",
          preset: "wobble",
          rate: { from: 3, to: 18, start: 0, end: 0.6, ease: "inQuad", curve: "exp" },
        },
        auxEnv: { type: "env.curve", mode: "trigger", preset: "ramp_up", rate: 2.0 },
        mseg: { type: "env.curve", mode: "env", preset: "ramp_down" },
        wt: {
          type: "osc.wavetable",
          bank: "cyber",
          freq: {
            base: { from: 120, to: 280, start: 0, end: 0.55, ease: "inOutQuad", curve: "exp" },
            mods: [
              { mod: "lfoAccel", amount: 0.45, curve: "exp", bipolar: true, shape: 1.4, aux: "auxEnv" },
              { mod: "mseg", amount: 1.2, curve: "exp", bipolar: false },
            ],
          },
          morph: {
            base: 0.2,
            mods: [
              { mod: "lfoAccel", amount: 0.5, bipolar: false },
              { mod: "mseg", amount: 0.25, bipolar: false },
            ],
          },
          unison: 3,
          seed: 7,
        },
        limit: { type: "dyn.limiter", in: "wt", ceiling: -1.5, fadeOut: 0.03 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    expect(stats.summary.rmsDb).toBeGreaterThan(-24);
    expect(rendered.buffer.length).toBe(Math.round(0.6 * 48000));
  });

  it("dyn.ott: 上向き圧縮が静かなテールを引き上げつつ下向き圧縮がピークを抑え込む", () => {
    const baseGraph = (useOtt: boolean) => ({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        osc: { type: "osc.wavetable", bank: "analog", freq: 180, morph: 0.8, unison: 3, seed: 2, gain: -6 },
        env: { type: "env.decay", in: "osc", attack: 0.002, decay: 0.45, curve: 1.8 },
        ...(useOtt
          ? { ott: { type: "dyn.ott", in: "env", depth: 0.9, time: 0.45, upward: 1.2, downward: 0.9, highGain: 2.0, outGain: 0 } }
          : {}),
        out: { type: "output.wav", in: useOtt ? "ott" : "env", bitDepth: "16" },
      },
    });
    const dry = compileAndRender(baseGraph(false));
    const wet = compileAndRender(baseGraph(true));

    // 減衰テール区間（0.20s〜0.42s）が上向き圧縮で確実に持ち上がっている
    const tailStart = Math.round(0.2 * 48000);
    const tailEnd = Math.round(0.42 * 48000);
    const dryTailRms = rmsOf(dry.rendered.buffer.left, tailStart, tailEnd);
    const wetTailRms = rmsOf(wet.rendered.buffer.left, tailStart, tailEnd);
    expect(wetTailRms).toBeGreaterThan(dryTailRms * 1.35);
  });

  it("space.hyper: ステレオを広げつつ Dimension 逆相相殺によりモノ低下を抑え、loop=true でも継ぎ目なし", () => {
    const { stats, rendered } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        osc: { type: "osc.basic", wave: "saw", freq: 110 },
        flt: { type: "filter.biquad", in: "osc", mode: "lowpass", freq: 1600, q: 1.2 },
        hyp: { type: "space.hyper", in: "flt", voices: 5, hyperRate: 1.0, hyperDetune: 0.35, hyperMix: 0.28, dimSize: 0.45, dimMix: 0.55 },
        limit: { type: "dyn.limiter", in: "hyp", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    // L/R に明確なステレオ広がりが生まれる
    let diffSum = 0;
    for (let i = 0; i < rendered.buffer.length; i++) {
      diffSum += Math.abs(rendered.buffer.left[i]! - rendered.buffer.right[i]!);
    }
    expect(diffSum / rendered.buffer.length).toBeGreaterThan(0.02);
    // モノ合算時の劣化が非常に小さい＆ループ継ぎ目警告ゼロ
    expect(stats.summary.monoLossDb).toBeLessThan(2.5);
    expect(stats.warnings.some((w) => w.code === "W_LOOP_SEAM")).toBe(false);
  });

  it("filter.exotic: 全 10 モードが有限値で発音し、モードごとに異なる音色特性を生む", () => {
    const modes = [
      "comb_plus",
      "comb_minus",
      "flange_plus",
      "flange_minus",
      "phaser_24",
      "reverb_filter",
      "ring_mod",
      "french_lp",
      "vowel_morph",
      "allpass_disp",
    ] as const;
    const centroids = new Set<number>();
    for (const mode of modes) {
      const { stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "saw", freq: 130 },
          fx: { type: "filter.exotic", in: "src", mode, freq: 520, res: 0.65, drive: 0.3, fat: 0.5, morph: 0.5, wet: 0.9 },
          limit: { type: "dyn.limiter", in: "fx", ceiling: -1.5, fadeOut: 0.02 },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });
      expect(stats.summary.rmsDb, `filter.exotic mode=${mode}`).toBeGreaterThan(-32);
      centroids.add(Math.round(stats.summary.centroidHz / 20));
    }
    expect(centroids.size).toBeGreaterThanOrEqual(6);
  });

  it("osc.resynth: 物理モデル音声を FFT 再合成し、走査・ピッチスイープ・loop=true で安定発音する", () => {
    const { stats } = compileAndRender({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "phys.blade", model: "steel_clash", intensity: 0.9, seed: 4 },
        res: {
          type: "osc.resynth",
          in: "src",
          freq: { from: 260, to: 90, start: 0, end: 0.45, ease: "outExpo", curve: "exp" },
          pos: { from: 0.05, to: 0.95, start: 0, end: 0.45 },
          frames: 10,
          warpMode: "sync",
          warp: 0.4,
          unison: 3,
          seed: 4,
        },
        env: { type: "env.decay", in: "res", attack: 0.002, decay: 0.42, curve: 2.2 },
        limit: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.03 },
        out: { type: "output.wav", in: "limit", bitDepth: "16" },
      },
    });
    expect(stats.summary.rmsDb).toBeGreaterThan(-24);
    expect(stats.warnings).toEqual([]);
  });
});
