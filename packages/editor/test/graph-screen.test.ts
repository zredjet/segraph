import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NODE_LIST, addNode, isLoopFriendlyNode, matchesNodeQuery, normalizeSearchText, scoreNodeQuery } from "@segraph/core";
import { AudioEngine } from "../src/audio/engine";
import { buildModel } from "../src/model/graph";
import { DocumentStore } from "../src/sync/document";
import type { Transport } from "../src/sync/transport";
import { App } from "../src/ui/App";
import { GraphScreen } from "../src/ui/GraphScreen";
import { Inspector } from "../src/ui/Inspector";
import { QUICK_FX_ITEMS } from "../src/ui/RackScreen";
import { EditorContext, SessionContext, UiStore } from "../src/ui/state";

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

    const validTypes = new Set(NODE_LIST.map((d) => d.type));
    for (const item of QUICK_FX_ITEMS) {
      expect(validTypes.has(item.type), `QUICK_FX_ITEMS invalid type: ${item.type}`).toBe(true);
    }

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
});
