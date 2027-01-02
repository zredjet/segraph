import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computePartSha256, toggleNodeMonitorOnly } from "@segraph/core";
import { AudioEngine } from "../src/audio/engine";
import { buildModel } from "../src/model/graph";
import { DocumentStore } from "../src/sync/document";
import type { Transport } from "../src/sync/transport";
import { ExportStudioModal } from "../src/ui/ExportStudioModal";
import { FamilyStudioModal } from "../src/ui/FamilyStudioModal";
import { GraphScreen } from "../src/ui/GraphScreen";
import { Inspector } from "../src/ui/Inspector";
import { EditorContext, SessionContext, UiStore } from "../src/ui/state";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function makeFakeTransport(text: string): Transport {
  return {
    get: async () => ({
      name: "ping.se.json",
      path: "ping.se.json",
      text,
      revision: "r1",
      audioRevision: "a1",
      audioFiles: {},
      files: ["ping.se.json"],
    }),
    put: async () => ({ kind: "ok", revision: "r2" }),
    audio: async () => new Uint8Array(),
    subscribe: () => () => undefined,
  };
}

describe("Wave 25 GUI エディタ: Soft-Proof (monitorOnly) / 外部 parts / Export Studio / Family Studio", () => {
  it("monitorOnly ノードに Inspector の試聴専用トグルが描画され、外部 parts 参照グラフが partFiles 経由で正常コンパイルされる", async () => {
    const baseText = readFileSync(resolve(REPO_ROOT, "examples/ping.se.json"), "utf8");
    const withSoftProof = toggleNodeMonitorOnly(baseText, "room");
    const model = buildModel(withSoftProof, {}, new Map());
    expect(model).not.toBeNull();
    expect(model!.nodes.find((n) => n.id === "room")?.monitorOnly).toBe(true);

    // 回帰: 外部 parts.from を持つグラフが partFiles 渡しでブラウザモデルに正常コンパイルされる
    const weaponsText = readFileSync(resolve(REPO_ROOT, "examples/family-combat/parts/weapons.se.json"), "utf8");
    const weaponsObj = JSON.parse(weaponsText) as { parts: { ironSwordExciter: Record<string, unknown> } };
    const hash = computePartSha256(weaponsObj.parts.ironSwordExciter as never).slice(0, 16);
    const extGraph = JSON.stringify({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      parts: {
        w: { from: "parts/weapons.se.json", part: "ironSwordExciter", sha256: hash },
      },
      nodes: {
        src: { type: "part.w" },
        out: { type: "output.wav", in: "src" },
      },
    });
    const extModel = buildModel(extGraph, {}, new Map(), { "parts/weapons.se.json": weaponsText });
    expect(extModel).not.toBeNull();
    expect(extModel!.compiled).not.toBeNull();
    expect(extModel!.issues.filter((i) => i.severity === "error")).toEqual([]);

    const engine = new AudioEngine();
    engine.setGraph(model!.compiled!, new Map());
    const transport = makeFakeTransport(withSoftProof);
    const doc = new DocumentStore(transport);
    await doc.start();
    const ui = new UiStore(engine);
    ui.set({ screen: "graph", selection: ["room"] });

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
        createElement(SessionContext.Provider, { value: session }, createElement(Inspector, { selection: ["room"] })),
      ),
    );
    expect(htmlInspector).toContain("試聴専用 (Soft-Proof)");
    expect(htmlInspector).toContain('aria-checked="true"');

    const htmlGraph = renderToString(
      createElement(
        EditorContext.Provider,
        { value: { doc, engine, ui } },
        createElement(SessionContext.Provider, { value: session }, createElement(GraphScreen)),
      ),
    );
    expect(htmlGraph).toContain("se-graph-stage");
    expect(htmlGraph).toContain("試聴専用 (Soft-Proof)");
    doc.stop();
  });

  it("ExportStudioModal が Wwise/FMOD・ビット深度切替・TPDF ディザ・BWF/iXML/UCS・同期ステム・aria-modal を例外なく描画する", () => {
    const baseText = readFileSync(resolve(REPO_ROOT, "examples/ping.se.json"), "utf8");
    const transport = makeFakeTransport(baseText);
    const html = renderToString(
      createElement(ExportStudioModal, {
        fileName: "ping.se.json",
        transport,
        onClose: () => undefined,
      }),
    );
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Wwise");
    expect(html).toContain("FMOD Studio");
    expect(html).toContain('data-testid="export-bitdepth-btn"');
    expect(html).toContain('data-testid="export-dither-btn"');
    expect(html).toContain("BWF/iXML/smpl/cue");
    expect(html).toContain("UCS 命名");
    expect(html).toContain("同期ステム書き出し");
  });

  it("FamilyStudioModal が 2D 判別マトリクスと横断パラメータ表・aria-modal を例外なく描画する", () => {
    const baseText = readFileSync(resolve(REPO_ROOT, "examples/ping.se.json"), "utf8");
    const transport = makeFakeTransport(baseText);
    const html = renderToString(
      createElement(FamilyStudioModal, {
        transport,
        currentFileName: "ping.se.json",
        onPreviewBuffer: () => undefined,
        onSwitchFile: () => undefined,
        onClose: () => undefined,
      }),
    );
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Sound Family Studio");
    expect(html).toContain("2D 判別マトリクス");
    expect(html).toContain("横断パラメータ表 (CST)");
  });
});
