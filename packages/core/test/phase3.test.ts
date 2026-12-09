import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  addNode,
  analyzeAudio,
  importPart,
  parseJson,
  parsePartsSection,
  renderGraph,
  setNodeValue,
  validateText,
  type Issue,
  type JsonObject,
} from "../src/index";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

describe("Phase 3: grain.scatter / seq.repeat", () => {
  it("grain.scatter が 4 分布すべて・入力有無で決定的に音声を生成する", () => {
    for (const distribution of ["decay", "burst", "uniform", "swell"] as const) {
      for (const withInput of [false, true]) {
        const graphText = JSON.stringify({
          version: 1,
          audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            ...(withInput
              ? {
                  src: {
                    type: "phys.modal",
                    material: "ice",
                    freq: 1400,
                    decay: 0.08,
                    seed: 3,
                  },
                }
              : {}),
            sc: {
              type: "grain.scatter",
              ...(withInput ? { in: "src" } : {}),
              count: 18,
              start: 0,
              end: 0.38,
              distribution,
              grainDur: 0.08,
              pitchSpread: 6,
              ampDecay: distribution === "swell" ? -8 : 8,
              panSpread: 0.8,
              seed: 12,
            },
            lim: { type: "dyn.limiter", in: "sc", ceiling: -1.5, fadeOut: 0.05 },
            out: { type: "output.wav", in: "lim", bitDepth: "16" },
          },
        });
        const v = validateText(graphText);
        expect(v.issues, `${distribution} withInput=${withInput}`).toEqual([]);
        const r1 = renderGraph(v.graph!);
        const r2 = renderGraph(v.graph!);
        expect(r1.buffer.left).toEqual(r2.buffer.left);
        expect(r1.buffer.right).toEqual(r2.buffer.right);
        const stats = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
        expect(stats.summary.peakDb).toBeGreaterThan(-30);
      }
    }
  });

  it("grain.scatter の loop: true で周期ラップによりシーム警告 0 件になる", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 1.5, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        bub: { type: "phys.bubble", freq: 620, rise: 1.5, decay: 0.055, count: 1, span: 0, seed: 5 },
        sc: {
          type: "grain.scatter",
          in: "bub",
          count: 32,
          start: 0,
          end: 1.5,
          distribution: "uniform",
          grainDur: 0.06,
          pitchSpread: 8,
          ampDecay: 0,
          ampJitter: 4,
          panSpread: 0.75,
          seed: 17,
        },
        bed: { type: "noise.color", color: "pink", stereo: false, seed: 9, gain: -8 },
        bp: { type: "filter.biquad", in: "bed", mode: "bandpass", freq: 900, q: 1.0, makeupGain: 4 },
        mix: { type: "mix.layers", in1: "bp", gain1: -2, in2: "sc", gain2: -2 },
        lim: { type: "dyn.limiter", in: "mix", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    const v = validateText(graphText);
    expect(v.issues).toEqual([]);
    const r1 = renderGraph(v.graph!);
    const r2 = renderGraph(v.graph!);
    expect(r1.buffer.left).toEqual(r2.buffer.left);
    const stats = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
    expect(stats.loopSeam).not.toBeNull();
    expect(stats.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(stats.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
    expect(stats.warnings).toEqual([]);
  });

  it("seq.repeat が重力バウンス（加速・減衰・高域ダンプ）を決定的に合成する", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.modal", material: "stone", freq: 440, decay: 0.06, seed: 2 },
        rep: {
          type: "seq.repeat",
          in: "hit",
          count: 7,
          interval: 0.18,
          accel: 0.7,
          jitter: 0.04,
          gainDecay: -3.2,
          pitchStep: 0.6,
          pitchJitter: 0.8,
          dampStep: 0.2,
          panSpread: 0.4,
          seed: 4,
        },
        lim: { type: "dyn.limiter", in: "rep", ceiling: -1.5, fadeOut: 0.06 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    const v = validateText(graphText);
    expect(v.issues).toEqual([]);
    const r1 = renderGraph(v.graph!);
    const r2 = renderGraph(v.graph!);
    expect(r1.buffer.left).toEqual(r2.buffer.left);
    expect(r1.buffer.right).toEqual(r2.buffer.right);
    const stats = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
    expect(stats.warnings).toEqual([]);
    expect(stats.summary.activeDurationMs).toBeGreaterThan(450);
  });
});

describe("Phase 3: サブグラフ部品化（parts）と importPart", () => {
  it("同じ部品を別パラメータで複数呼び出し、disabled バイパスも正常に動作する", () => {
    const base = {
      version: 1,
      audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
      params: { seed: { type: "int", value: 3, min: 0, max: 99 } },
      parts: {
        tone: {
          params: { f: { type: "number", value: 440 } },
          nodes: {
            o: { type: "osc.basic", wave: "triangle", freq: "clamp($f, 100, 4000)" },
            e: { type: "env.decay", in: "o", attack: 0.002, decay: 0.16, curve: 2.2 },
          },
          out: "e",
        },
        fx: {
          inputs: ["in"],
          params: { wet: { type: "number", value: 0.3 } },
          nodes: {
            rv: { type: "space.reverb", in: "in", decay: 0.25, mix: "$wet", seed: "$seed" },
          },
          out: "rv",
        },
      },
      nodes: {
        a: { type: "part.tone", f: 520 },
        b: { type: "part.tone", f: 780 },
        mix: { type: "mix.layers", in1: "a", gain1: -3, in2: "b", gain2: -3, offset2: 0.06 },
        space: { type: "part.fx", in: "mix", wet: 0.25 },
        lim: { type: "dyn.limiter", in: "space", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    };

    const active = validateText(JSON.stringify(base));
    expect(active.issues).toEqual([]);
    const outActive = renderGraph(active.graph!);

    // part.fx を disabled: true にすると素通しになる
    const bypassed = structuredClone(base);
    (bypassed.nodes.space as Record<string, unknown>).disabled = true;
    const vBypass = validateText(JSON.stringify(bypassed));
    expect(vBypass.issues.filter((i) => i.severity === "error")).toEqual([]);
    const outBypass = renderGraph(vBypass.graph!);

    let maxDiff = 0;
    for (let i = 0; i < outActive.buffer.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(outActive.buffer.left[i]! - outBypass.buffer.left[i]!));
    }
    expect(maxDiff).toBeGreaterThan(0.01);
  });

  it("未定義部品・入力欠落・出力ノード混入・入れ子部品の検証エラーを返す", () => {
    const badText = JSON.stringify({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      parts: {
        good: {
          inputs: ["in"],
          nodes: { f: { type: "filter.eq3", in: "in" } },
          out: "f",
        },
        badInner: {
          nodes: {
            nested: { type: "part.good", in: "x" },
            badOut: { type: "output.wav", in: "nested" },
          },
          out: "missing",
        },
      },
      nodes: {
        src: { type: "osc.basic", freq: 440 },
        noInput: { type: "part.good" },
        typo: { type: "part.goo", in: "src" },
        out: { type: "output.wav", in: "src", bitDepth: "16" },
      },
    });
    const res = validateText(badText);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain("E_OUTPUT");
    expect(codes).toContain("E_UNKNOWN_TYPE");
    expect(codes).toContain("E_BAD_REF");
    expect(codes).toContain("E_MISSING_INPUT");
  });

  it("skills/segraph/parts/common.se.json の全 8 部品がエラー 0 件で展開・レンダリングできる", () => {
    const commonPath = join(root, "skills/segraph/parts/common.se.json");
    const commonText = readFileSync(commonPath, "utf8");
    const parsed = parseJson(commonText);
    expect(parsed.issues).toEqual([]);
    expect(parsed.value).not.toBeNull();
    const rawObj = parsed.value as JsonObject;
    const partIssues: Issue[] = [];
    const parts = parsePartsSection(rawObj.parts, partIssues);
    expect(partIssues).toEqual([]);
    const partNames = Object.keys(parts);
    expect(partNames.length).toBeGreaterThanOrEqual(8);

    for (const name of partNames) {
      const def = parts[name]!;
      const needsIn = def.inputs.includes("in");
      const rawPart = (rawObj.parts as JsonObject)[name]!;
      const usesSeed = JSON.stringify(rawPart).includes("$seed");
      const testGraph: JsonObject = {
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        ...(usesSeed ? { params: rawObj.params as JsonObject } : {}),
        parts: { [name]: rawPart },
        nodes: {
          ...(needsIn
            ? {
                seedHit: { type: "phys.modal", material: "metal", freq: 620, decay: 0.2, seed: 1 },
              }
            : {}),
          target: {
            type: `part.${name}`,
            ...(needsIn ? { in: "seedHit" } : {}),
          },
          lim: { type: "dyn.limiter", in: "target", ceiling: -1.5, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      };
      const v = validateText(JSON.stringify(testGraph));
      expect(v.issues, `common part.${name} issues: ${JSON.stringify(v.issues)}`).toEqual([]);
      const rendered = renderGraph(v.graph!);
      const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, v.graph!.audio);
      expect(stats.summary.peakDb, `common part.${name} should produce audio`).toBeGreaterThan(-40);
    }
  });

  it("importPart が CST 最小差分で部品と不足外部 params を引き継ぎ、--as / overwrite も機能する", () => {
    const commonText = readFileSync(join(root, "skills/segraph/parts/common.se.json"), "utf8");
    const targetText = `{
  "version": 1,
  "audio": { "duration": 0.45, "sampleRate": 48000, "channels": 2, "loop": false },
  "nodes": {
    "ping": { "type": "phys.modal", "material": "metal", "freq": 880, "decay": 0.2 },
    "lim": { "type": "dyn.limiter", "in": "ping", "ceiling": -1.5, "fadeOut": 0.05 },
    "out": { "type": "output.wav", "in": "lim", "bitDepth": "16" }
  }
}
`;

    // seed が未定義のターゲットへ warmSpace を取り込むと seed が自動追加される
    const imported = importPart(targetText, commonText, "warmSpace");
    expect(imported.name).toBe("warmSpace");
    expect(imported.addedParams).toContain("seed");
    expect(validateText(imported.text).issues.filter((i) => i.severity === "error")).toEqual([]);

    // 取り込んだ part.warmSpace を実際に配線すると警告も 0 件でレンダリングできる
    const added = addNode(imported.text, "part.warmSpace", { id: "sp", values: { in: "ping", wet: 0.25 } });
    const wired = setNodeValue(added.text, "lim", "in", "sp");
    const wiredRes = validateText(wired);
    expect(wiredRes.issues).toEqual([]);
    expect(renderGraph(wiredRes.graph!).buffer.length).toBeGreaterThan(0);

    // 既存名への再取り込みは overwrite なしで拒否される
    expect(() => importPart(imported.text, commonText, "warmSpace")).toThrow();

    // as オプションで別名取り込みできる
    const renamed = importPart(imported.text, commonText, "warmSpace", { as: "wideSpace" });
    expect(renamed.name).toBe("wideSpace");
    expect(validateText(renamed.text).issues.filter((i) => i.severity === "error")).toEqual([]);

    // overwrite: true で上書き可能
    const overwritten = importPart(renamed.text, commonText, "warmSpace", { overwrite: true });
    expect(validateText(overwritten.text).issues.filter((i) => i.severity === "error")).toEqual([]);
  });
});
