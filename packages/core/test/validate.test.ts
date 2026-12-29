import { describe, expect, it } from "vitest";
import { NODE_LIST } from "../src/nodes/registry";
import { validateText } from "../src/graph/compile";

function minimal(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
    nodes: {
      osc: { type: "osc.basic", freq: 440 },
      env: { type: "env.adsr", in: "osc", attack: 0.005, decay: 0.2, sustain: 0 },
      out: { type: "output.wav", in: "env" },
    },
    ...overrides,
  });
}

describe("validateText", () => {
  it("最小グラフがエラー・警告 0 件で通る", () => {
    const res = validateText(minimal());
    expect(res.issues).toEqual([]);
    expect(res.graph).toBeDefined();
    expect(res.graph!.order).toEqual(["osc", "env"]);
  });

  it("すべての登録ノードの example が検証を通る", () => {
    for (const def of NODE_LIST) {
      if (def.output) continue;
      const nodes: Record<string, unknown> = {};
      let srcCount = 0;
      const nodeObj: Record<string, unknown> = { type: def.type };
      for (const [inName, spec] of Object.entries(def.inputs)) {
        if (!spec.optional) {
          const id = `src${++srcCount}`;
          nodes[id] = { type: "osc.basic", freq: 440 };
          nodeObj[inName] = id;
        }
      }
      if (def.example) {
        for (const [k, v] of Object.entries(def.example)) {
          if (typeof v === "string" && v.startsWith("<")) {
            const id = `opt${++srcCount}`;
            nodes[id] = { type: "osc.basic", freq: 660 };
            nodeObj[k] = id;
          } else {
            nodeObj[k] = v;
          }
        }
      }
      nodes.target = nodeObj;
      nodes.out = { type: "output.wav", in: "target" };
      const res = validateText(minimal({ nodes }));
      const errs = res.issues.filter((i) => i.severity === "error");
      expect(errs, `${def.type} の example でエラー: ${JSON.stringify(errs)}`).toEqual([]);
    }
  });

  it("各エラーコードを正しく検出する", () => {
    const expectCode = (text: string, code: string) => {
      const res = validateText(text);
      expect(res.issues.some((i) => i.code === code), `expected ${code}, got ${JSON.stringify(res.issues)}`).toBe(true);
    };

    expectCode("{bad", "E_PARSE");
    expectCode("[]", "E_STRUCTURE");
    expectCode(minimal({ version: 2 }), "E_VERSION");
    expectCode(minimal({ audio: { duration: 100 } }), "E_AUDIO");
    expectCode(minimal({ nodes: { BadName: { type: "osc.basic" }, out: { type: "output.wav", in: "BadName" } } }), "E_NAME");
    expectCode(minimal({ nodes: { a: { type: "osc.basi" }, out: { type: "output.wav", in: "a" } } }), "E_UNKNOWN_TYPE");
    expectCode(minimal({ nodes: { a: { type: "osc.basic", frequency: 440 }, out: { type: "output.wav", in: "a" } } }), "E_UNKNOWN_KEY");
    expectCode(minimal({ nodes: { a: { type: "filter.biquad" }, out: { type: "output.wav", in: "a" } } }), "E_MISSING_INPUT");
    expectCode(minimal({ nodes: { a: { type: "seq.notes" }, out: { type: "output.wav", in: "a" } } }), "E_MISSING_PARAM");
    expectCode(minimal({ nodes: { a: { type: "filter.biquad", in: "missing" }, out: { type: "output.wav", in: "a" } } }), "E_BAD_REF");
    expectCode(
      minimal({
        nodes: {
          a: { type: "filter.biquad", in: "b" },
          b: { type: "filter.biquad", in: "a" },
          out: { type: "output.wav", in: "a" },
        },
      }),
      "E_CYCLE",
    );
    expectCode(minimal({ nodes: { a: { type: "osc.basic", wave: "invalid" }, out: { type: "output.wav", in: "a" } } }), "E_TYPE");
    expectCode(minimal({ nodes: { a: { type: "osc.basic", freq: 50000 }, out: { type: "output.wav", in: "a" } } }), "E_RANGE");
    expectCode(
      minimal({
        nodes: {
          a: { type: "osc.basic", freq: { from: 0, to: 440, curve: "exp" } },
          out: { type: "output.wav", in: "a" },
        },
      }),
      "E_ANIM",
    );
    expectCode(minimal({ nodes: { a: { type: "osc.basic", freq: "unknownFn(1)" }, out: { type: "output.wav", in: "a" } } }), "E_EXPR");
    expectCode(minimal({ nodes: { a: { type: "seq.notes", notes: [{ at: -1, freq: 440, dur: 0.1 }] }, out: { type: "output.wav", in: "a" } } }), "E_NOTES");
    expectCode(minimal({ nodes: { a: { type: "osc.basic" } } }), "E_OUTPUT");
  });

  it("W_RANGE / W_PARAM_RANGE / W_UNREACHABLE / W_UNUSED_PARAM の警告を検出する", () => {
    const rUnused = validateText(minimal({ params: { unused: 1 } }));
    expect(rUnused.issues.some((i) => i.code === "W_UNUSED_PARAM")).toBe(true);

    const rUnreach = validateText(
      minimal({
        nodes: {
          osc: { type: "osc.basic", freq: 440 },
          orphan: { type: "noise.color" },
          out: { type: "output.wav", in: "osc" },
        },
      }),
    );
    expect(rUnreach.issues.some((i) => i.code === "W_UNREACHABLE")).toBe(true);

    const rBound = validateText(
      minimal({
        params: { f: { type: "number", value: 440, min: 0, max: 1000 } },
        nodes: {
          osc: { type: "osc.basic", freq: "$f" },
          out: { type: "output.wav", in: "osc" },
        },
      }),
    );
    expect(rBound.issues.some((i) => i.code === "W_PARAM_RANGE")).toBe(true);
  });

  it("E_RANGE の hint に目安範囲が含まれる", () => {
    const res = validateText(
      minimal({
        nodes: {
          osc: { type: "osc.basic", freq: 440 },
          flt: { type: "filter.biquad", in: "osc", q: 50 },
          out: { type: "output.wav", in: "flt" },
        },
      }),
    );
    const err = res.issues.find((i) => i.code === "E_RANGE");
    expect(err).toBeDefined();
    expect(err?.hint).toContain("30 以下にする");
    expect(err?.hint).toContain("目安範囲: 0.2〜12");
  });

  it("int パラメータの定数式・seq.notes の個別 release/pan・audio.load の存在検証が動く", () => {
    // int 定数式 OK
    const rIntOk = validateText(
      minimal({
        params: { seed: { type: "int", value: 10, min: 0, max: 100 } },
        nodes: {
          n: { type: "noise.crackle", seed: "$seed + 1" },
          out: { type: "output.wav", in: "n" },
        },
      }),
    );
    expect(rIntOk.issues).toEqual([]);
    expect(rIntOk.graph!.nodes.n!.params.seed).toEqual({ kind: "int", value: 11 });

    // int 小数式は E_TYPE + round ヒント
    const rIntFrac = validateText(
      minimal({
        params: { seed: { type: "int", value: 10, min: 0, max: 100 } },
        nodes: {
          n: { type: "noise.crackle", seed: "$seed + 0.5" },
          out: { type: "output.wav", in: "n" },
        },
      }),
    );
    expect(rIntFrac.issues.some((i) => i.code === "E_TYPE" && i.hint?.includes("round"))).toBe(true);

    // seq.notes 個別 release / pan
    const rNotes = validateText(
      minimal({
        nodes: {
          seq: {
            type: "seq.notes",
            notes: [{ at: 0, freq: "note('E6')", dur: 0.1, release: 0.03, pan: -0.25 }],
          },
          out: { type: "output.wav", in: "seq" },
        },
      }),
    );
    expect(rNotes.issues).toEqual([]);

    // audio.load ローダー欠損エラー
    const rMissing = validateText(
      minimal({
        nodes: {
          src: { type: "audio.load", file: "missing.wav" },
          out: { type: "output.wav", in: "src" },
        },
      }),
      {
        audioLoader: () => ({ ok: false, message: "missing.wav が見つかりません", hint: "パスを確認" }),
      },
    );
    expect(rMissing.issues.some((i) => i.code === "E_AUDIO_FILE")).toBe(true);
  });

  it("時間式の終端 t=1（1.0s@48kHz 等）が描画器と同じ正確除算で検証され、境界チェックの隅ケースを漏らさない", () => {
    // 1) t=1 が 1.0 に厳密到達し log(1 - t) や 30 * floor(t) を検証時に確実に弾く（1.0s @ 48kHz = 48000 samples -> 47999/47999 = 1）
    const rLogEnd = validateText(
      minimal({
        audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", freq: 440, gain: "log(1 - t)" },
          out: { type: "output.wav", in: "osc" },
        },
      }),
    );
    expect(rLogEnd.issues.some((i) => i.code === "E_EXPR")).toBe(true);

    const rFloorEnd = validateText(
      minimal({
        audio: { duration: 0.01, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", freq: 440, gain: "30 * floor(t)" },
          out: { type: "output.wav", in: "osc" },
        },
      }),
    );
    expect(rFloorEnd.issues.some((i) => i.code === "E_RANGE")).toBe(true);

    // 2) 境界チェックで freq 解決失敗時にデフォルト値（440）へフォールバックし、兄弟 gain の W_PARAM_RANGE も維持される
    const rSiblingFallback = validateText(
      minimal({
        params: { x: { type: "number", value: 1, min: 0, max: 1 } },
        nodes: {
          osc: { type: "osc.basic", freq: "100 / $x", gain: "freq / 10" },
          out: { type: "output.wav", in: "osc" },
        },
      }),
    );
    const rangePaths = rSiblingFallback.issues.filter((i) => i.code === "W_PARAM_RANGE").map((i) => i.path);
    expect(rangePaths).toContain("nodes.osc.freq");
    expect(rangePaths).toContain("nodes.osc.gain");

    // 3) -0 と +0 を別境界として区別し W_PARAM_RANGE を落とさない
    const rNegZero = validateText(
      '{"version":1,"audio":{"duration":0.1,"sampleRate":48000,"channels":2,"loop":false},"params":{"x":{"type":"number","value":-0,"min":0,"max":1}},"nodes":{"osc":{"type":"osc.basic","freq":440,"gain":"clamp(1 / $x, -10, 30)"},"out":{"type":"output.wav","in":"osc"}}}',
    );
    expect(rNegZero.issues.some((i) => i.code === "W_PARAM_RANGE")).toBe(true);

    // 4) 未使用の int パラメータでも非整数境界なら W_PARAM_RANGE を出す
    const rUnusedIntBound = validateText(
      minimal({
        params: { unusedInt: { type: "int", value: 2, min: 1.5, max: 4 } },
        nodes: {
          osc: { type: "osc.basic", freq: 440 },
          out: { type: "output.wav", in: "osc" },
        },
      }),
    );
    expect(rUnusedIntBound.issues.some((i) => i.code === "W_UNUSED_PARAM")).toBe(true);
    expect(rUnusedIntBound.issues.some((i) => i.code === "W_PARAM_RANGE" && i.path === "params.unusedInt")).toBe(true);

    // 5) audio.load の file に $ が含まれていても fileOverride 適用時に誤って W_PARAM_RANGE を出さない
    const rFileOv = validateText(
      minimal({
        params: { g: { type: "number", value: 0, min: -6, max: 0 } },
        nodes: {
          src: { type: "audio.load", file: "/abs/$clip.wav", gain: "$g" },
          out: { type: "output.wav", in: "src" },
        },
      }),
      {
        fileOverride: "good.wav",
        audioLoader: (p) =>
          p === "good.wav"
            ? {
                ok: true,
                audio: {
                  sampleRate: 48000,
                  channels: 2,
                  length: 480,
                  duration: 0.01,
                  left: new Float64Array(480),
                  right: new Float64Array(480),
                },
              }
            : { ok: false, message: `missing ${p}` },
      },
    );
    expect(rFileOv.issues.filter((i) => i.code === "W_PARAM_RANGE")).toEqual([]);
  });
});
