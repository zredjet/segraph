import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NODE_LIST, addNode, getNodeDef, isLoopFriendlyNode, matchesNodeQuery, normalizeSearchText, scoreNodeQuery } from "@segraph/core";
import { AudioEngine } from "../src/audio/engine";
import { buildModel } from "../src/model/graph";
import { DocumentStore } from "../src/sync/document";
import type { Transport } from "../src/sync/transport";
import { App } from "../src/ui/App";
import { GraphScreen } from "../src/ui/GraphScreen";
import { Inspector } from "../src/ui/Inspector";
import { FX_CHAIN_PRESETS, HOT_SWAP_GROUPS, MINI_PATCH_PRESETS, QUICK_FX_ITEMS, RackScreen } from "../src/ui/RackScreen";
import { EditorContext, SessionContext, UiStore } from "../src/ui/state";
import { mutateMultipleNodes, mutateNodeParams } from "../src/model/mutate";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function makeFakeTransport(text: string): Transport {
  return {
    get: async () => ({
      name: "test.se.json",
      path: "test.se.json",
      text,
      revision: "r1",
      audioRevision: "a1",
      audioFiles: {},
      files: ["test.se.json"],
    }),
    put: async () => ({ kind: "ok", revision: "r2" }),
    audio: async () => new Uint8Array(),
    subscribe: () => () => undefined,
  };
}

describe("GUI エディタ：グラフ画面・ノード追加の回帰検証", () => {
  it("全ノード種別を addNode して選択しても App / GraphScreen / Inspector が例外なく描画できる", async () => {
    const sampleText = readFileSync(resolve(root, "examples/ping.se.json"), "utf8");
    const baseModel = buildModel(sampleText, {}, new Map())!;
    const engine = new AudioEngine();
    engine.setGraph(baseModel.compiled!, new Map());

    for (const def of NODE_LIST) {
      const added = addNode(sampleText, def.type);
      const model = buildModel(added.text, {}, new Map());
      expect(model, `buildModel for ${def.type}`).not.toBeNull();

      const transport = makeFakeTransport(added.text);
      const doc = new DocumentStore(transport);
      await doc.start();
      const ui = new UiStore(engine);
      ui.set({ screen: "graph", selection: [added.id] });

      const htmlApp = renderToString(createElement(App, { editor: { doc, engine, ui }, transport }));
      expect(htmlApp, `App render for ${def.type}`).toContain(def.type);

      const session = {
        model: model!,
        assets: new Map(),
        editable: true,
        edit: () => null,
        preview: () => undefined,
        transport,
      };

      const htmlInspector = renderToString(
        createElement(
          EditorContext.Provider,
          { value: { doc, engine, ui } },
          createElement(SessionContext.Provider, { value: session }, createElement(Inspector, { selection: [added.id] })),
        ),
      );
      expect(htmlInspector, `Inspector render for ${def.type}`).toContain(def.type);

      const htmlGraph = renderToString(
        createElement(
          EditorContext.Provider,
          { value: { doc, engine, ui } },
          createElement(SessionContext.Provider, { value: session }, createElement(GraphScreen)),
        ),
      );
      expect(htmlGraph, `GraphScreen render for ${def.type}`).toContain("se-graph-stage");
      // QUICK_FX_ITEMS の全種別がレジストリに存在する
      const validTypes = new Set(NODE_LIST.map((d) => d.type));
      for (const item of QUICK_FX_ITEMS) {
        expect(validTypes.has(item.type), `QUICK_FX_ITEMS invalid type: ${item.type}`).toBe(true);
      }

      doc.stop();
    }
  });

  it("全サンプルへ単体発振器 (osc.*) を追加しても構文エラーや新たな検証エラーが発生しない", () => {
    const samplesDir = resolve(root, "samples");
    const files = readdirSync(samplesDir).filter((f) => f.endsWith(".se.json")).sort();
    const standaloneOscDefs = NODE_LIST.filter(
      (d) => d.type.startsWith("osc.") && Object.values(d.inputs).every((inp) => inp.optional),
    );
    for (const f of files) {
      const text = readFileSync(resolve(samplesDir, f), "utf8");
      const base = buildModel(text, {}, new Map());
      expect(base, `${f} base buildModel`).not.toBeNull();
      for (const def of standaloneOscDefs) {
        const added = addNode(text, def.type);
        const model = buildModel(added.text, {}, new Map());
        expect(model, `${f} + ${def.type} buildModel`).not.toBeNull();
        expect(model!.errors, `${f} + ${def.type} errors`).toEqual(base!.errors);
      }
    }
  });

  it("ReactFlow の選択同期ループ（Error #185）再発防止：onSelectionChange と useEffect 経由の rfNodes 同期を持たない", () => {
    const src = readFileSync(resolve(root, "packages/editor/src/ui/GraphScreen.tsx"), "utf8");
    expect(src).not.toContain("onSelectionChange");
    expect(src).not.toContain("setRfNodes");
    expect(src).toContain("isComposing");
  });

  it("ノード検索：日本語カテゴリ名・カタカナ／ひらがな・長音揺れ・全角・ループ・ランキングが正しく機能する", () => {
    expect(normalizeSearchText("フィルター")).toBe(normalizeSearchText("フィルタ"));
    expect(normalizeSearchText("るーぷ")).toBe(normalizeSearchText("ループ"));
    expect(normalizeSearchText("ＲＯＯＭ")).toBe("room");

    const catQueries: [string, string][] = [
      ["発振器", "osc.basic"],
      ["オシレーター", "osc.fm4"],
      ["シーケンス", "seq.repeat"],
      ["音声入力", "audio.load"],
      ["フィルター", "filter.biquad"],
      ["ふぃるたー", "filter.ladder"],
      ["ダイナミクス", "dyn.limiter"],
      ["コンプレッサー", "dyn.compress"],
      ["ミックス", "mix.layers"],
      ["空間", "space.room"],
      ["リバーブ", "space.reverb"],
      ["出力", "output.wav"],
    ];
    for (const [q, expectedType] of catQueries) {
      const matched = NODE_LIST.filter((d) => matchesNodeQuery(d, q));
      expect(matched.some((d) => d.type === expectedType), `query "${q}" should match ${expectedType}`).toBe(true);
    }

    // ループ検索で全 loop-friendly ノードがヒットする
    const loopNodes = NODE_LIST.filter((d) => isLoopFriendlyNode(d));
    const loopMatched = NODE_LIST.filter((d) => matchesNodeQuery(d, "ループ"));
    expect(loopMatched.length).toBeGreaterThanOrEqual(loopNodes.length);

    // ランキング: "room" 検索で space.room が最上位
    const roomRanked = NODE_LIST.map((d) => ({ type: d.type, score: scoreNodeQuery(d, "room") }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    expect(roomRanked[0]?.type).toBe("space.room");

    // styles.css に未定義トークン（--accent / --surface-subtle）が残っていない
    const css = readFileSync(resolve(root, "packages/editor/src/styles.css"), "utf8");
    expect(css).not.toContain("var(--accent)");
    expect(css).not.toContain("var(--surface-subtle)");
  });

  it("Wave 12: RackScreen の SSR 描画と Smart Mutate（subtle/bold）が全シンセサンプルで例外・エラーなく機能する", async () => {
    const files = [
      "samples/synth-shepard-warp-charge.se.json",
      "samples/synth-fm-noise-cyber-shatter.se.json",
      "samples/synth-formula-alien-beam.se.json",
      "samples/synth-dual-filter-portal-loop.se.json",
      "samples/synth-quantized-telemetry-ui.se.json",
    ];
    for (const rel of files) {
      const text = readFileSync(resolve(root, rel), "utf8");
      const model = buildModel(text, {}, new Map());
      expect(model, `${rel} model`).not.toBeNull();
      expect(model!.errors, `${rel} errors`).toEqual([]);

      const engine = new AudioEngine();
      engine.setGraph(model!.compiled!, new Map());
      const transport = makeFakeTransport(text);
      const doc = new DocumentStore(transport);
      await doc.start();
      const ui = new UiStore(engine);
      ui.set({ screen: "rack" });

      const session = {
        model: model!,
        assets: new Map(),
        editable: true,
        edit: () => null,
        preview: () => undefined,
        transport,
      };
      const html = renderToString(
        createElement(
          EditorContext.Provider,
          { value: { doc, engine, ui } },
          createElement(SessionContext.Provider, { value: session }, createElement(RackScreen)),
        ),
      );
      expect(html, `RackScreen SSR ${rel}`).toContain("Synth Rack");

      // Smart Mutate（subtle & bold）が壊れた JSON や検証エラーを生まない
      for (const node of model!.nodes) {
        if (node.output) continue;
        const mSubtle = mutateNodeParams(text, node, "subtle", 7);
        const mBold = mutateNodeParams(text, node, "bold", 19);
        const vSub = buildModel(mSubtle, {}, new Map());
        const vBold = buildModel(mBold, {}, new Map());
        expect(vSub?.errors, `subtle mutate ${rel}:${node.id}`).toEqual([]);
        expect(vBold?.errors, `bold mutate ${rel}:${node.id}`).toEqual([]);
      }
      // QUICK_FX_ITEMS の全種別がレジストリに存在する
      const validTypes = new Set(NODE_LIST.map((d) => d.type));
      for (const item of QUICK_FX_ITEMS) {
        expect(validTypes.has(item.type), `QUICK_FX_ITEMS invalid type: ${item.type}`).toBe(true);
      }

      doc.stop();
    }
  });

  it("Wave 13: Rack ライブモニタ・Step/Filter/Shaper ビジュアライザ・ロック付き一括 Mutate が全 Wave 13 サンプルで動作する", async () => {
    const files = [
      "samples/synth-granular-crystal-aura-loop.se.json",
      "samples/synth-step-levelup-fanfare.se.json",
      "samples/synth-shaper-neuro-laser.se.json",
      "samples/synth-swarm-boss-roar.se.json",
      "samples/synth-granular-blade-shimmer.se.json",
    ];
    for (const rel of files) {
      const text = readFileSync(resolve(root, rel), "utf8");
      const model = buildModel(text, {}, new Map());
      expect(model, `${rel} model`).not.toBeNull();
      expect(model!.errors, `${rel} errors`).toEqual([]);

      const engine = new AudioEngine();
      engine.setGraph(model!.compiled!, new Map());
      const transport = makeFakeTransport(text);
      const doc = new DocumentStore(transport);
      await doc.start();
      const ui = new UiStore(engine);
      ui.set({ screen: "rack" });

      const session = {
        model: model!,
        assets: new Map(),
        editable: true,
        edit: () => null,
        preview: () => undefined,
        transport,
      };
      const html = renderToString(
        createElement(
          EditorContext.Provider,
          { value: { doc, engine, ui } },
          createElement(SessionContext.Provider, { value: session }, createElement(RackScreen)),
        ),
      );
      expect(html, `RackScreen live monitor ${rel}`).toContain("rack-live-monitor");
      expect(html, `RackScreen pitch pad ${rel}`).toContain("rack-pitch-pad");
      if (rel.includes("step-levelup")) expect(html).toContain("step-sequencer-editor");
      if (rel.includes("shaper-neuro")) expect(html).toContain("waveshaper-visualizer");
      if (rel.includes("swarm-boss")) expect(html).toContain("filter-response-visualizer");

      // 先頭 OSC をロックして一括変異 → ロックノードは不変・全体エラー 0
      const firstOsc = model!.nodes.find((n) => n.type.startsWith("osc."));
      if (firstOsc) {
        const mutated = mutateMultipleNodes(text, model!.nodes, new Set([firstOsc.id]), "subtle", 42);
        const vMut = buildModel(mutated, {}, new Map());
        expect(vMut?.errors, `batch mutate ${rel}`).toEqual([]);
        const beforeObj = JSON.parse(text) as { nodes: Record<string, unknown> };
        const afterObj = JSON.parse(mutated) as { nodes: Record<string, unknown> };
        expect(afterObj.nodes[firstOsc.id]).toEqual(beforeObj.nodes[firstOsc.id]);
      }
      doc.stop();
    }
  });

  it("Wave 14: Vector 2D Pad / Z-Plane / FX チェーンプリセット / Mix dB スライダーが全 Wave 14 サンプルで描画・検証通過する", async () => {
    const validTypes = new Set(NODE_LIST.map((d) => d.type));
    for (const preset of FX_CHAIN_PRESETS) {
      expect(preset.steps.length).toBeGreaterThanOrEqual(2);
      for (const s of preset.steps) {
        expect(validTypes.has(s.type), `FX_CHAIN_PRESETS invalid type: ${s.type}`).toBe(true);
      }
    }

    const files = [
      "samples/synth-vector-orbit-portal-loop.se.json",
      "samples/synth-karplus-crystal-harp.se.json",
      "samples/synth-zplane-alien-speech.se.json",
      "samples/synth-diffuser-warp-abyss.se.json",
      "samples/synth-karplus-plasma-whip.se.json",
    ];
    for (const rel of files) {
      const text = readFileSync(resolve(root, rel), "utf8");
      const model = buildModel(text, {}, new Map());
      expect(model, `${rel} model`).not.toBeNull();
      expect(model!.errors, `${rel} errors`).toEqual([]);

      const engine = new AudioEngine();
      engine.setGraph(model!.compiled!, new Map());
      const transport = makeFakeTransport(text);
      const doc = new DocumentStore(transport);
      await doc.start();
      const ui = new UiStore(engine);
      ui.set({ screen: "rack" });

      const session = {
        model: model!,
        assets: new Map(),
        editable: true,
        edit: () => null,
        preview: () => undefined,
        transport,
      };
      const html = renderToString(
        createElement(
          EditorContext.Provider,
          { value: { doc, engine, ui } },
          createElement(SessionContext.Provider, { value: session }, createElement(RackScreen)),
        ),
      );
      expect(html, `FX chain btn ${rel}`).toContain("rack-fx-chain-btn");
      expect(html, `Quick explore btn ${rel}`).toContain("rack-explore-btn");
      if (rel.includes("vector-orbit")) expect(html).toContain("vector-pad-editor");
      if (rel.includes("zplane-alien")) expect(html).toContain("zplane-visualizer");
      if (rel.includes("karplus-crystal")) expect(html).toContain("rack-mix-gain-kp");
      doc.stop();
    }
  });

  it("Wave 15: WestCoast / FunctionCV / ホットスワップ / ミニプリセット / 相関メータ / 全FXバイパスが描画・検証通過する", async () => {
    const validTypes = new Set(NODE_LIST.map((d) => d.type));
    for (const [group, types] of Object.entries(HOT_SWAP_GROUPS)) {
      expect(types.length, `HOT_SWAP_GROUPS.${group}`).toBeGreaterThanOrEqual(4);
      for (const t of types) {
        expect(validTypes.has(t), `HOT_SWAP_GROUPS.${group} invalid type: ${t}`).toBe(true);
      }
    }
    for (const [nodeType, presets] of Object.entries(MINI_PATCH_PRESETS)) {
      const def = getNodeDef(nodeType);
      expect(def, `MINI_PATCH_PRESETS unknown nodeType: ${nodeType}`).toBeDefined();
      for (const preset of presets) {
        for (const [k, v] of Object.entries(preset.values)) {
          const spec = def!.params[k];
          expect(spec, `MINI_PATCH_PRESETS[${nodeType}].${preset.id} unknown param ${k}`).toBeDefined();
          if (spec!.kind === "enum") {
            expect(spec!.values.includes(String(v)), `invalid enum ${nodeType}.${k}=${String(v)}`).toBe(true);
          }
        }
      }
    }

    const files = [
      "samples/synth-westcoast-buchla-perc.se.json",
      "samples/synth-function-bounce-charge.se.json",
      "samples/synth-spectral-warp-chord-bloom.se.json",
      "samples/synth-grain-delay-crystal-echo.se.json",
      "samples/synth-westcoast-portal-loop.se.json",
    ];
    for (const rel of files) {
      const text = readFileSync(resolve(root, rel), "utf8");
      const model = buildModel(text, {}, new Map());
      expect(model, `${rel} model`).not.toBeNull();
      expect(model!.errors, `${rel} errors`).toEqual([]);

      const engine = new AudioEngine();
      engine.setGraph(model!.compiled!, new Map());
      const transport = makeFakeTransport(text);
      const doc = new DocumentStore(transport);
      await doc.start();
      const ui = new UiStore(engine);
      ui.set({ screen: "rack" });

      const session = {
        model: model!,
        assets: new Map(),
        editable: true,
        edit: () => null,
        preview: () => undefined,
        transport,
      };
      const html = renderToString(
        createElement(
          EditorContext.Provider,
          { value: { doc, engine, ui } },
          createElement(SessionContext.Provider, { value: session }, createElement(RackScreen)),
        ),
      );
      expect(html, `corr meter ${rel}`).toContain("rack-corr-meter");
      expect(html, `scope toggle ${rel}`).toContain("rack-scope-toggle");
      expect(html, `all fx bypass ${rel}`).toContain("rack-fx-bypass-all");
      expect(html, `Plan A subtabs ${rel}`).toContain("rack-subtab-synth");
      expect(html, `Plan A FX subtab ${rel}`).toContain("rack-subtab-fx");
      expect(html, `Plan A Matrix subtab ${rel}`).toContain("rack-subtab-matrix");
      expect(html, `CNC rotary knob ${rel}`).toContain("/synth-knob-cap.png");
      expect(html, `Macro flagship dial ${rel}`).toContain("/synth-macro-knob.png");
      if (rel.includes("westcoast-buchla")) {
        expect(html).toContain("westcoast-visualizer");
        expect(html).toContain("function-cv-visualizer");
        expect(html).toContain("rack-swap-type-wc");
        expect(html).toContain("mini-patch-wc-buchla_bongo");
      }
      if (rel.includes("spectral-warp-chord")) {
        expect(html).toContain("mini-patch-swarp-chord_crystal");
      }
      if (rel.includes("grain-delay-crystal")) {
        expect(html).toContain("mini-patch-gd-crystal_spiral");
      }
      doc.stop();
    }
  });

  it("Wave 17: filter.corpus / seq.notes / Macro 割当ピン / 3×3量産 / 自動試聴 / Graph LEDメータが描画通過する", async () => {
    const corpusText = readFileSync(resolve(root, "samples/synth-corpus-metal-resonance.se.json"), "utf8");
    const model = buildModel(corpusText, {}, new Map());
    expect(model).not.toBeNull();
    expect(model!.errors).toEqual([]);

    const engine = new AudioEngine();
    engine.setGraph(model!.compiled!, new Map());
    const transport = makeFakeTransport(corpusText);
    const doc = new DocumentStore(transport);
    await doc.start();
    const ui = new UiStore(engine);
    ui.set({ screen: "rack" });
    const session = {
      model: model!,
      assets: new Map(),
      editable: true,
      edit: () => null,
      preview: () => undefined,
      transport,
    };

    const rackHtml = renderToString(
      createElement(
        EditorContext.Provider,
        { value: { doc, engine, ui } },
        createElement(SessionContext.Provider, { value: session }, createElement(RackScreen)),
      ),
    );
    expect(rackHtml).toContain("corpus-visualizer");
    expect(rackHtml).toContain("mini-patch-corp-metal_plate");
    expect(rackHtml).toContain("arm-macro-tune");
    expect(rackHtml).toContain("rack-var-btn");
    expect(rackHtml).toContain("auto-audition-btn");
    expect(rackHtml).toContain("rack-kbd-toggle");

    // seq.notes を含むグラフで NoteSeqEditor が描画される
    const seqText = JSON.stringify({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        seq: {
          type: "seq.notes",
          wave: "fm_bell",
          notes: [
            { at: 0, freq: "note('B5')", dur: 0.08 },
            { at: 0.08, freq: "note('E6')", dur: 0.26 },
          ],
        },
        out: { type: "output.wav", in: "seq" },
      },
    });
    const seqModel = buildModel(seqText, {}, new Map());
    expect(seqModel!.errors).toEqual([]);
    const seqSession = { ...session, model: seqModel! };
    const seqHtml = renderToString(
      createElement(
        EditorContext.Provider,
        { value: { doc, engine, ui } },
        createElement(SessionContext.Provider, { value: seqSession }, createElement(RackScreen)),
      ),
    );
    expect(seqHtml).toContain("note-seq-editor");
    expect(seqHtml).toContain("note-preset-arp_up");

    // Wave 18: osc.subharmonic / time.stutter / filter.eq3 ビジュアライザ & プロ診断ボタン SSR
    const w18Text = JSON.stringify({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      params: {
        freq: { type: "number", value: 165, min: 60, max: 400 },
      },
      nodes: {
        subh: { type: "osc.subharmonic", mode: "braaam", freq: "$freq" },
        stut: { type: "time.stutter", in: "subh", mode: "accel", rate: 12 },
        eq: { type: "filter.eq3", in: "stut", lowGain: 2, midGain: 3, highGain: 2 },
        out: { type: "output.wav", in: "eq" },
      },
    });
    const w18Model = buildModel(w18Text, {}, new Map());
    expect(w18Model!.errors).toEqual([]);
    engine.setGraph(w18Model!.compiled!, new Map());
    const w18Session = { ...session, model: w18Model! };
    const w18Html = renderToString(
      createElement(
        EditorContext.Provider,
        { value: { doc, engine, ui } },
        createElement(SessionContext.Provider, { value: w18Session }, createElement(RackScreen)),
      ),
    );
    expect(w18Html).toContain("subharmonic-visualizer");
    expect(w18Html).toContain("stutter-visualizer");
    expect(w18Html).toContain("rack-pro-meters-btn");

    // filter.eq3 のみ FX にある場合、Hero FX に InteractiveEqVisualizer が描画される
    const eqOnlyText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        osc: { type: "osc.subharmonic", mode: "braaam", freq: 180 },
        eq: { type: "filter.eq3", in: "osc", lowGain: 2, midGain: -3, highGain: 2 },
        out: { type: "output.wav", in: "eq" },
      },
    });
    const eqModel = buildModel(eqOnlyText, {}, new Map());
    expect(eqModel!.errors).toEqual([]);
    const eqHtml = renderToString(
      createElement(
        EditorContext.Provider,
        { value: { doc, engine, ui } },
        createElement(SessionContext.Provider, { value: { ...session, model: eqModel! } }, createElement(RackScreen)),
      ),
    );
    expect(eqHtml).toContain("interactive-eq-visualizer");
    expect(eqHtml).toContain("eq-handle-mid");
    doc.stop();
  });
});
