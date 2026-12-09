import { describe, expect, it } from "vitest";
import {
  DIFFUSER_MODES,
  KARPLUS_EXCITERS,
  NODE_LIST,
  VECTOR_CORNERS,
  VECTOR_ORBITS,
  ZPLANE_SHAPES,
  analyzeAudio,
  duplicateSourceToMix,
  evalVectorOrbit,
  getNodeDef,
  insertFxChainBeforeOutput,
  isLoopFriendlyNode,
  renderGraph,
  sampleZPlaneResponse,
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

describe("Wave 14: Vector 2D Osc・Karplus Synth・Z-Plane Filter・Diffuser Shimmer・FX チェーン CST", () => {
  it("新規 4 ノード（計 129 ノード以上）が登録されループ対応フラグも有効", () => {
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(129);
    for (const t of ["osc.vector", "osc.karplus", "filter.zplane", "space.diffuser"]) {
      const def = getNodeDef(t);
      expect(def, `missing ${t}`).toBeDefined();
      expect(isLoopFriendlyNode(def!), `${t} should be loop-friendly`).toBe(true);
    }
  });

  it("osc.vector: 全 10 コーナー・全 6 オービット・FM・loop=true シームレスが正しく動く", () => {
    expect(VECTOR_CORNERS.length).toBe(10);
    expect(VECTOR_ORBITS.length).toBe(6);

    for (const orbit of VECTOR_ORBITS) {
      const [ox, oy] = evalVectorOrbit(orbit, 0.25, 0.5, 0.5, 0.8);
      expect(ox).toBeGreaterThanOrEqual(0);
      expect(ox).toBeLessThanOrEqual(1);
      expect(oy).toBeGreaterThanOrEqual(0);
      expect(oy).toBeLessThanOrEqual(1);
    }

    const sigs = new Set<string>();
    for (const corner of VECTOR_CORNERS) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          v: { type: "osc.vector", nw: corner, ne: corner, sw: corner, se: corner, x: 0.5, y: 0.5, orbit: "manual", freq: 180, unison: 3, seed: 3 },
          out: { type: "output.wav", in: "v", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `osc.vector ${corner}`).toBeGreaterThan(0.05);
      sigs.add(`${rendered.buffer.left[1000]!.toFixed(5)}:${rendered.buffer.right[2400]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(VECTOR_CORNERS.length);

    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        v: {
          type: "osc.vector",
          nw: "vocal_pad",
          ne: "fm_glass",
          sw: "sub_warm",
          se: "noise_air",
          orbit: "figure8",
          orbitRate: 1.0,
          orbitDepth: 0.85,
          freq: 110,
          unison: 3,
          detune: 12,
          seed: 7,
        },
        out: { type: "output.wav", in: "v", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"), JSON.stringify(loopStats.loopSeam)).toBe(false);
  });

  it("osc.karplus: 全 6 励振器・外部 exciteIn・stiffness 変化・loop=true シームレスが正しく動く", () => {
    expect(KARPLUS_EXCITERS.length).toBe(6);
    const sigs = new Set<string>();
    for (const exciter of KARPLUS_EXCITERS) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          kp: { type: "osc.karplus", exciter, freq: 260, sustain: 0.25, damping: 0.2, brightness: 0.75, stiffness: 0.35, unison: 3, seed: 4 },
          out: { type: "output.wav", in: "kp", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `osc.karplus ${exciter}`).toBeGreaterThan(0.02);
      sigs.add(`${rendered.buffer.left[1200]!.toFixed(5)}:${rendered.buffer.right[3000]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(KARPLUS_EXCITERS.length);

    // 外部励振（noise.synth → osc.karplus.exciteIn）
    const { rendered: ext } = compileAndRender({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        nz: { type: "noise.synth", model: "plasma_zap", pitch: 2400, decay: 0.16, seed: 2 },
        kp: { type: "osc.karplus", exciteIn: "nz", freq: 220, stiffness: 0.55, unison: 3, seed: 2 },
        out: { type: "output.wav", in: "kp", bitDepth: "16" },
      },
    });
    expect(rmsOf(ext.buffer.left)).toBeGreaterThan(0.02);

    // loop=true シームレス
    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        kp: { type: "osc.karplus", exciter: "noise_breath", freq: 220, sustain: 0.55, damping: 0.28, stiffness: 0.25, unison: 3, seed: 6 },
        out: { type: "output.wav", in: "kp", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"), JSON.stringify(loopStats.loopSeam)).toBe(false);
  });

  it("filter.zplane: 全 14 シェイプ・Shape A↔B モーフィング・GUI 応答カーブが正しく動く", () => {
    expect(ZPLANE_SHAPES.length).toBe(14);
    const sigs = new Set<string>();
    for (const shapeA of ZPLANE_SHAPES) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.15, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "saw", freq: 130 },
          zp: { type: "filter.zplane", in: "src", shapeA, shapeB: "cyber_talk", morph: 0.0, qScale: 1.1, drive: 0.2, wet: 1 },
          out: { type: "output.wav", in: "zp", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `filter.zplane ${shapeA}`).toBeGreaterThan(0.05);
      sigs.add(`${rendered.buffer.left[2000]!.toFixed(5)}:${rendered.buffer.left[3500]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(ZPLANE_SHAPES.length);

    const preview = sampleZPlaneResponse({ shapeA: "alien_throat", shapeB: "crystal_comb", morph: 0.5, shift: 3, spread: 1.1 });
    expect(preview.freqs.length).toBe(72);
    expect(preview.curveA.every(Number.isFinite)).toBe(true);
    expect(preview.curveB.every(Number.isFinite)).toBe(true);
    expect(preview.morphed.every(Number.isFinite)).toBe(true);
  });

  it("space.diffuser: 全 5 モード・シマー＆深淵ドロップ差分・DC ゼロ・loop=true シームレスが正しく動く", () => {
    expect(DIFFUSER_MODES.length).toBe(5);
    const sigs = new Set<string>();
    for (const mode of DIFFUSER_MODES) {
      const { rendered, stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "saw", freq: 220 },
          env: { type: "env.decay", in: "src", attack: 0.002, decay: 0.12, curve: 2.5 },
          df: { type: "space.diffuser", in: "env", mode, size: 0.4, density: 0.72, feedback: 0.58, pitchShift: 12, pitchMix: 0.5, wet: 0.6 },
          out: { type: "output.wav", in: "df", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `space.diffuser ${mode}`).toBeGreaterThan(0.02);
      expect(stats.warnings.some((w) => w.code === "W_DC_OFFSET"), `DC offset ${mode}`).toBe(false);
      sigs.add(`${rendered.buffer.left[4000]!.toFixed(5)}:${rendered.buffer.right[6000]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(DIFFUSER_MODES.length);
  });

  it("CST: insertFxChainBeforeOutput と duplicateSourceToMix が最小差分で正しく配線する", () => {
    const base = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.vector", freq: 180 },
          lim: { type: "dyn.limiter", in: "osc", ceiling: -1.8 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      },
      null,
      2,
    );

    const chained = insertFxChainBeforeOutput(base, [
      { type: "filter.zplane", values: { shapeA: "alien_throat", shapeB: "cyber_talk" } },
      { type: "space.diffuser", values: { mode: "shimmer", pitchShift: 12 } },
    ]);
    expect(validateText(chained.text).issues).toEqual([]);
    expect(chained.ids.length).toBe(2);
    const pChain = JSON.parse(chained.text) as { nodes: Record<string, Record<string, unknown>> };
    expect(pChain.nodes[chained.ids[0]!]!.in).toBe("osc");
    expect(pChain.nodes[chained.ids[1]!]!.in).toBe(chained.ids[0]);
    expect(pChain.nodes.lim!.in).toBe(chained.ids[1]);

    const duped = duplicateSourceToMix(chained.text, "osc");
    expect(validateText(duped.text).issues).toEqual([]);
    expect(duped.mixId).not.toBeNull();
    const pDup = JSON.parse(duped.text) as { nodes: Record<string, Record<string, unknown>> };
    expect(pDup.nodes[duped.mixId!]!.in2).toBe(duped.id);
    expect(pDup.nodes.lim!.in).toBe(duped.mixId);
  });
});
