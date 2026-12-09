import { describe, expect, it } from "vitest";
import {
  GRANULAR_CHORDS,
  GRANULAR_SOURCES,
  NODE_LIST,
  SHAPER_FILTER_POS,
  SHAPER_MODES,
  STEP_PRESETS,
  SWARM_MODES,
  addSourceToMix,
  analyzeAudio,
  evalShaperTransfer,
  getNodeDef,
  isLoopFriendlyNode,
  parseStepPattern,
  renderGraph,
  sampleDualFilterResponse,
  validateStepPattern,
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

describe("Wave 13: Granular Osc・Step Sequencer CV・WaveShaper Pre/Post・Swarm Osc・Rack 自動配線 CST", () => {
  it("新規 4 ノード（計 125 ノード）が登録されループ対応フラグも有効", () => {
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(125);
    for (const t of ["osc.granular", "osc.swarm", "mod.step", "distort.shaper"]) {
      const def = getNodeDef(t);
      expect(def, `missing ${t}`).toBeDefined();
      expect(isLoopFriendlyNode(def!), `${t} should be loop-friendly`).toBe(true);
    }
  });

  it("osc.granular: 全 6 内蔵ソース・全 6 コード・外部音声入力・loop=true シームレスが正しく動く", () => {
    expect(GRANULAR_SOURCES.length).toBe(6);
    expect(GRANULAR_CHORDS.length).toBe(6);

    const sigs = new Set<string>();
    for (const source of GRANULAR_SOURCES) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          gr: { type: "osc.granular", source, freq: 260, pos: 0.4, grainSize: 0.06, density: 28, chord: "shimmer", seed: 5 },
          out: { type: "output.wav", in: "gr", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `osc.granular ${source}`).toBeGreaterThan(0.03);
      expect(rendered.buffer.left.every(Number.isFinite)).toBe(true);
      sigs.add(`${rendered.buffer.left[1200]!.toFixed(5)}:${rendered.buffer.right[2400]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(GRANULAR_SOURCES.length);

    // 外部入力（phys.blade → osc.granular.in）でグラニュラー再合成できる
    const { rendered: ext } = compileAndRender({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        blade: { type: "phys.blade", model: "steel_clash", intensity: 0.9, seed: 3 },
        gr: { type: "osc.granular", in: "blade", freq: 330, pos: 0.25, grainSize: 0.06, density: 30, chord: "octave", seed: 4 },
        out: { type: "output.wav", in: "gr", bitDepth: "16" },
      },
    });
    expect(rmsOf(ext.buffer.left)).toBeGreaterThan(0.02);

    // loop=true で W_LOOP_SEAM なし
    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        gr: { type: "osc.granular", source: "crystal_ice", freq: 220, pos: 0.45, grainSize: 0.08, density: 26, chord: "shimmer", seed: 9 },
        out: { type: "output.wav", in: "gr", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"), JSON.stringify(loopStats.loopSeam)).toBe(false);
  });

  it("mod.step: 全 8 プリセット・カスタム半音パターン・normalized モード・構文検証が正しく動く", () => {
    expect(STEP_PRESETS.length).toBe(8);
    expect(validateStepPattern("0, 4, 7, 12")).toBeNull();
    expect(validateStepPattern("0, abc, 7")).not.toBeNull();
    expect(parseStepPattern("0, 7, 12", "arp_up")).toEqual([0, 7, 12]);

    // semitone モード: "0, 12" が 0.0 → +1.0 オクターブ CV を出力する
    const { rendered: semi } = compileAndRender({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        st: { type: "mod.step", preset: "custom", steps: "0, 12", mode: "semitone", rate: 10, glide: 0 },
        out: { type: "output.wav", in: "st", bitDepth: "16" },
      },
    });
    // 最初のステップ (0..0.1s) は 0、2 番目のステップ (0.1..0.2s) は +1.0
    expect(Math.abs(semi.buffer.left[1000]!)).toBeLessThan(0.01);
    expect(Math.abs(semi.buffer.left[7000]! - 1.0)).toBeLessThan(0.01);

    // normalized モード (0..1) がゲート動作し範囲外に出ない
    const { rendered: norm } = compileAndRender({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        st: { type: "mod.step", preset: "trance_gate", mode: "normalized", rate: 16, gate: 0.5, glide: 0, bipolar: false },
        out: { type: "output.wav", in: "st", bitDepth: "16" },
      },
    });
    for (let i = 0; i < norm.buffer.left.length; i++) {
      expect(norm.buffer.left[i]!).toBeGreaterThanOrEqual(-1e-6);
      expect(norm.buffer.left[i]!).toBeLessThanOrEqual(1 + 1e-6);
    }

    // 不正 steps 文字列は validateText でエラーになる
    const bad = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          st: { type: "mod.step", steps: "0, invalid, 12" },
          out: { type: "output.wav", in: "st", bitDepth: "16" },
        },
      }),
    );
    expect(bad.issues.some((i) => i.severity === "error")).toBe(true);
  });

  it("distort.shaper: 全 10 歪みモード・Pre/Post フィルタ・DC 自動除去・伝達関数プレビューが正しく動く", () => {
    expect(SHAPER_MODES.length).toBe(10);
    expect(SHAPER_FILTER_POS.length).toBe(3);

    const sigs = new Set<string>();
    for (const mode of SHAPER_MODES) {
      expect(Number.isFinite(evalShaperTransfer(mode, 0.5, 6, 0.2))).toBe(true);
      const { rendered, stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "saw", freq: 140 },
          shp: {
            type: "distort.shaper",
            in: "src",
            mode,
            drive: 7,
            asym: 0.65,
            filterPos: "post",
            filterMode: "lowpass",
            filterFreq: 2600,
            filterQ: 1.6,
            wet: 1,
          },
          out: { type: "output.wav", in: "shp", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `distort.shaper ${mode}`).toBeGreaterThan(0.05);
      expect(stats.warnings.some((w) => w.code === "W_DC_OFFSET"), `DC offset on ${mode}`).toBe(false);
      sigs.add(`${rendered.buffer.left[2000]!.toFixed(5)}:${rendered.buffer.left[4000]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(SHAPER_MODES.length);
  });

  it("osc.swarm: 全 7 モード・16 声・FM 入力・loop=true シームレスが正しく動く", () => {
    expect(SWARM_MODES.length).toBe(7);
    const sigs = new Set<string>();
    for (const mode of SWARM_MODES) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fm: { type: "osc.basic", wave: "sine", freq: 220 },
          sw: {
            type: "osc.swarm",
            fmIn: "fm",
            mode,
            freq: 110,
            voices: 12,
            spreadPitch: 0.5,
            drift: 0.3,
            harmonicTilt: 0.2,
            fmAmount: 0.4,
            stereo: 0.6,
            seed: 5,
          },
          out: { type: "output.wav", in: "sw", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `osc.swarm ${mode}`).toBeGreaterThan(0.05);
      sigs.add(`${rendered.buffer.left[1000]!.toFixed(5)}:${rendered.buffer.right[3000]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(SWARM_MODES.length);

    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        sw: { type: "osc.swarm", mode: "chord_pad", freq: 110, voices: 9, spreadPitch: 0.45, drift: 0.25, driftRate: 1.0, stereo: 0.55, seed: 3 },
        out: { type: "output.wav", in: "sw", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"), JSON.stringify(loopStats.loopSeam)).toBe(false);
  });

  it("GUI 用 sampleDualFilterResponse と CST addSourceToMix が正しく動作する", () => {
    const resp = sampleDualFilterResponse({
      routing: "parallel",
      type1: "lp24",
      freq1: 680,
      res1: 0.5,
      type2: "formant",
      freq2: 1400,
      res2: 0.6,
      linkOffset: 7,
      morph: 0.5,
    });
    expect(resp.freqs.length).toBe(72);
    expect(resp.curve1.every(Number.isFinite)).toBe(true);
    expect(resp.curve2?.every(Number.isFinite)).toBe(true);
    expect(resp.combined.every(Number.isFinite)).toBe(true);

    // 1) mix.layers が無いグラフでは dyn.limiter 手前に mix.layers を自動生成して合流
    const simpleGraph = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "sine", freq: 220 },
          lim: { type: "dyn.limiter", in: "osc", ceiling: -1.8 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      },
      null,
      2,
    );
    const added1 = addSourceToMix(simpleGraph, "osc.granular");
    expect(validateText(added1.text).issues).toEqual([]);
    expect(added1.mixId).not.toBeNull();
    const p1 = JSON.parse(added1.text) as { nodes: Record<string, Record<string, unknown>> };
    expect(p1.nodes.lim!.in).toBe(added1.mixId);
    expect(p1.nodes[added1.mixId!]!.in1).toBe("osc");
    expect(p1.nodes[added1.mixId!]!.in2).toBe(added1.id);

    // 2) すでに mix.layers があるグラフでは空きスロット in3 へ直接合流
    const added2 = addSourceToMix(added1.text, "osc.swarm");
    expect(validateText(added2.text).issues).toEqual([]);
    expect(added2.mixId).toBe(added1.mixId);
    const p2 = JSON.parse(added2.text) as { nodes: Record<string, Record<string, unknown>> };
    expect(p2.nodes[added2.mixId!]!.in3).toBe(added2.id);
  });
});
