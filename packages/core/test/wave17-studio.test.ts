import { describe, expect, it } from "vitest";
import {
  CORPUS_MATERIALS,
  EditError,
  analyzeAudio,
  bindMacroToNodeParam,
  morphGraphTexts,
  morphTwoSources,
  renderGraph,
  sampleCorpusPreview,
  setGraphParamValue,
  setNodeValue,
  spliceNodeIntoEdge,
  validateText,
} from "@segraph/core";

describe("Wave 17: filter.corpus 物理共鳴 FX & Studio CST 編集操作", () => {
  it("filter.corpus 全 8 材質が決定的に共鳴し、loop=true でもシームレスに動作する", () => {
    for (const mat of CORPUS_MATERIALS) {
      const modes = sampleCorpusPreview(mat, 240, 0.7, 0.05, 0.3);
      expect(modes.length, `preview modes ${mat}`).toBe(16);
      expect(modes[0]!.freqHz).toBeCloseTo(240, 3);

      const text = JSON.stringify({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          exc: { type: "noise.synth", model: "metal_ping", pitch: 520, oneShot: true, decay: 0.04, seed: 7 },
          corp: { type: "filter.corpus", in: "exc", material: mat, tune: 240, decay: 0.35, brightness: 0.7, hitPos: 0.3, wet: 0.85 },
          out: { type: "output.wav", in: "corp" },
        },
      });
      const v = validateText(text);
      expect(v.issues, `validate ${mat}`).toEqual([]);
      expect(v.graph).toBeDefined();

      const r1 = renderGraph(v.graph!);
      const r2 = renderGraph(v.graph!);
      expect(r1.buffer.left).toEqual(r2.buffer.left);
      const stats = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
      expect(stats.summary.peakDb, `non-silent ${mat}`).toBeGreaterThan(-40);
      expect(stats.summary.monoLossDb, `mono safe ${mat}`).toBeLessThan(6);
    }

    // loop: true シームレス確認
    const loopGraph = JSON.stringify({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "noise.color", color: "pink", seed: 11 },
        corp: { type: "filter.corpus", in: "src", material: "tube", tune: 160, decay: 0.4, brightness: 0.6, wet: 0.8 },
        limit: { type: "dyn.limiter", in: "corp", ceiling: -1.5, dcBlock: true },
        out: { type: "output.wav", in: "limit" },
      },
    });
    const vl = validateText(loopGraph);
    expect(vl.issues).toEqual([]);
    const rl = renderGraph(vl.graph!);
    const sl = analyzeAudio(rl.buffer, rl.stereoBeforeMono, vl.graph!.audio);
    expect(sl.warnings.some((w) => w.code === "W_LOOP_SEAM")).toBe(false);
  });

  it("morphGraphTexts がスナップショット A ↔ B の params・ノード値・mod 値を連続補間し検証を通過する", () => {
    const snapA = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        params: {
          intensity: { type: "number", value: 0.2, min: 0, max: 1 },
        },
        nodes: {
          lfo: { type: "mod.cv", wave: "sine", rate: 2, depth: "$intensity" },
          osc: {
            type: "osc.westcoast",
            freq: 200,
            folds: { mod: "lfo", base: 1.0, amount: 1.0, bipolar: false },
            symmetry: -0.4,
          },
          out: { type: "output.wav", in: "osc" },
        },
      },
      null,
      2,
    );
    let snapB = setGraphParamValue(snapA, "intensity", 0.8);
    snapB = setNodeValue(snapB, "osc", "freq", 600);
    snapB = setNodeValue(snapB, "osc", "symmetry", 0.4);
    snapB = setNodeValue(snapB, "osc", "folds", { mod: "lfo", base: 5.0, amount: 3.0, bipolar: false });

    const mid = morphGraphTexts(snapA, snapB, 0.5);
    const parsed = JSON.parse(mid) as {
      params: { intensity: { value: number } };
      nodes: { osc: { freq: number; symmetry: number; folds: { base: number; amount: number } } };
    };
    expect(parsed.params.intensity.value).toBeCloseTo(0.5, 3);
    expect(parsed.nodes.osc.freq).toBeCloseTo(400, 1);
    expect(parsed.nodes.osc.symmetry).toBeCloseTo(0, 3);
    expect(parsed.nodes.osc.folds.base).toBeCloseTo(3.0, 3);
    expect(parsed.nodes.osc.folds.amount).toBeCloseTo(2.0, 3);
    expect(validateText(mid).issues).toEqual([]);
  });

  it("bindMacroToNodeParam が $macro 連動式を書き込み、Macro 操作で実レンダリング出力が変化する", () => {
    const base = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        params: {
          macro1: { type: "number", value: 0.5, min: 0, max: 1, label: "Macro 1" },
        },
        nodes: {
          osc: { type: "osc.westcoast", freq: 220, folds: 2.5, lpgDecay: 0.2 },
          out: { type: "output.wav", in: "osc" },
        },
      },
      null,
      2,
    );
    const bound = bindMacroToNodeParam(base, "macro1", "osc", "folds");
    expect(bound).toContain("$macro1");
    const vLo = validateText(setGraphParamValue(bound, "macro1", 0.05));
    const vHi = validateText(setGraphParamValue(bound, "macro1", 0.95));
    expect(vLo.issues).toEqual([]);
    expect(vHi.issues).toEqual([]);
    const rLo = renderGraph(vLo.graph!);
    const rHi = renderGraph(vHi.graph!);
    let diff = 0;
    for (let i = 0; i < rLo.buffer.length; i += 32) {
      diff += Math.abs(rLo.buffer.left[i]! - rHi.buffer.left[i]!);
    }
    expect(diff).toBeGreaterThan(1);
  });

  it("morphTwoSources が 2 音源を spectral.morph で融合し mix.layers の重複スロットを整理する", () => {
    const base = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          oscA: { type: "osc.westcoast", freq: 220, folds: 2.5, lpgDecay: 0.2 },
          oscB: { type: "osc.wavetable", freq: 330, bank: "metallic", morph: 0.4 },
          mix: { type: "mix.layers", in1: "oscA", gain1: 0, in2: "oscB", gain2: -3 },
          limit: { type: "dyn.limiter", in: "mix", ceiling: -1.5 },
          out: { type: "output.wav", in: "limit" },
        },
      },
      null,
      2,
    );
    const res = morphTwoSources(base, "oscA", "oscB", "spectral");
    const v = validateText(res.text);
    expect(v.issues).toEqual([]);
    const obj = JSON.parse(res.text) as { nodes: Record<string, Record<string, unknown>> };
    expect(obj.nodes[res.id]?.type).toBe("spectral.morph");
    expect(obj.nodes[res.id]?.in).toBe("oscA");
    expect(obj.nodes[res.id]?.in2).toBe("oscB");
    expect(obj.nodes.mix?.in1).toBe(res.id);
    expect(obj.nodes.mix?.in2).toBeUndefined();
    const rendered = renderGraph(v.graph!);
    expect(rendered.buffer.length).toBeGreaterThan(0);
  });

  it("spliceNodeIntoEdge が既存 FX ノードをケーブルへ自動割り込み挿入し、循環接続を拒否する", () => {
    const base = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.westcoast", freq: 220, lpgDecay: 0.2 },
          corp: { type: "filter.corpus", in: "osc", material: "plate", tune: 220 },
          drive: { type: "distort.drive", in: "osc", drive: 2.5 },
          out: { type: "output.wav", in: "corp" },
        },
      },
      null,
      2,
    );
    // drive を corp → out の辺へ割り込み挿入
    const spliced = spliceNodeIntoEdge(base, "drive", "out", "in");
    const obj = JSON.parse(spliced) as { nodes: Record<string, Record<string, unknown>> };
    expect(obj.nodes.drive?.in).toBe("corp");
    expect(obj.nodes.out?.in).toBe("drive");
    expect(validateText(spliced).issues).toEqual([]);

    // 循環になる操作（上流の corp を下流 drive → out へ割り込ませる）は E_EDIT_CYCLE を投げる
    expect(() => spliceNodeIntoEdge(spliced, "corp", "out", "in")).toThrow(EditError);
    // すでに接続先直前の辺へ再割り込みは安全に無変更で通る
    expect(spliceNodeIntoEdge(spliced, "drive", "out", "in")).toBe(spliced);
  });
});
