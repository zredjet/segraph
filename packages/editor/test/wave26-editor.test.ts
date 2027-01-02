import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  addSourceToMix,
  invertRhythmToSurface,
  parseGlbBinary,
  setSurfaceFromInversion,
  validateText,
  type ParsedMotionData,
} from "@segraph/core";
import { AudioEngine } from "../src/audio/engine";
import { buildModel } from "../src/model/graph";
import { DocumentStore } from "../src/sync/document";
import type { Transport } from "../src/sync/transport";
import { ExpressiveLabModal } from "../src/ui/ExpressiveLabModal";
import { HOT_SWAP_GROUPS, QUICK_FX_ITEMS, RackScreen } from "../src/ui/RackScreen";
import { EditorContext, SessionContext, UiStore } from "../src/ui/state";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function makeFakeTransport(text: string, motionAsset?: ParsedMotionData): Transport {
  return {
    get: async () => ({
      name: "motion-blade-slash.se.json",
      path: "motion-blade-slash.se.json",
      text,
      revision: "r1",
      audioFiles: {},
      ...(motionAsset ? { motionAsset } : {}),
      files: ["motion-blade-slash.se.json"],
    }),
    put: async () => ({ kind: "ok", revision: "r2" }),
    audio: async () => new Uint8Array(),
    subscribe: () => () => undefined,
  };
}

describe("Wave 26 GUI エディタ: motionAsset 伝播・Rack ノード分類・表現ラボモーダル", () => {
  it("外部 GLB motionAsset を伴うグラフが buildModel / DocumentStore / AudioEngine / ExpressiveLabModal / RackScreen で正常動作する", async () => {
    const graphText = readFileSync(
      resolve(REPO_ROOT, "examples/expressive-combat-suite/motion-blade-slash.se.json"),
      "utf8",
    );
    const glbBytes = readFileSync(resolve(REPO_ROOT, "examples/expressive-combat-suite/sword-swing.glb"));
    const parsedGlb = parseGlbBinary(
      new Uint8Array(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength),
      "sword-swing.glb",
      { space: "world" },
    );
    expect(parsedGlb.ok).toBe(true);
    if (!parsedGlb.ok) return;

    const model = buildModel(graphText, {}, new Map(), undefined, parsedGlb.data);
    expect(model).not.toBeNull();
    expect(model!.errors).toEqual([]);
    expect(model!.compiled?.motion?.track).toBe("weapon_tip");

    const engine = new AudioEngine();
    engine.setGraph(model!.compiled!, new Map());
    const bundle = engine.getCurrent();
    expect(bundle).not.toBeNull();

    const transport = makeFakeTransport(graphText, parsedGlb.data);
    const doc = new DocumentStore(transport);
    await doc.start();
    expect(doc.getState().motionAsset?.tracks.weapon_tip).toBeDefined();

    const ui = new UiStore(engine);
    ui.set({ screen: "rack" });

    // ExpressiveLabModal SSR（aria-modal / role=dialog / 3 タブ）
    const labHtml = renderToString(
      createElement(ExpressiveLabModal, {
        transport,
        model,
        text: graphText,
        editable: true,
        bundle,
        onPreviewBuffer: () => undefined,
        onApplyEdit: () => undefined,
        onSelectNode: () => undefined,
        onClose: () => undefined,
      }),
    );
    expect(labHtml).toContain('role="dialog"');
    expect(labHtml).toContain('aria-modal="true"');
    expect(labHtml).toContain("表現ラボ");
    expect(labHtml).toContain("反実仮想プローブ (2)");
    expect(labHtml).toContain("モーション同期");
    expect(labHtml).toContain("表面・リズム逆設計");

    // RackScreen SSR（seq.exciter / phys.object / spectral.texture ソースモード / mod.motion / space.radiation を破綻なく描画）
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
    expect(rackHtml).toContain("bladeObj");
    expect(rackHtml).toContain("mSpeed");
  });

  it("回帰: Rack FX/Mod 候補の安全性・CV モード seq.exciter 分類・motionError 表示・新規 phys.surface 自動結線", () => {
    // 2 入力必須の spectral.graft や未初期化の mod.motion を壊れるワンクリック挿入候補から除外
    expect(QUICK_FX_ITEMS.some((i) => i.type === "spectral.graft")).toBe(false);
    expect(HOT_SWAP_GROUPS.fx.includes("spectral.graft")).toBe(false);
    expect(HOT_SWAP_GROUPS.mod.includes("mod.motion")).toBe(false);

    // サーバー側 motionError が buildModel の診断にそのまま表示されること
    const brokenMotionText = JSON.stringify({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      motion: { file: "missing.glb", track: "tip" },
      nodes: {
        m: { type: "mod.motion", channel: "speed" },
        o: { type: "osc.basic", wave: "sine", freq: { base: 400, mod: "m", amount: 200 } },
        out: { type: "output.wav", in: "o" },
      },
    });
    const mErr = buildModel(brokenMotionText, {}, new Map(), undefined, undefined, "シンボリックリンク拒否エラー");
    expect(mErr?.errors.some((e) => e.message.includes("シンボリックリンク拒否エラー"))).toBe(true);

    // 新規 phys.surface 作成 + setSurfaceFromInversion が孤立せず出力へ自動結線されること
    const baseText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          o: { type: "osc.basic", wave: "sine", freq: 440, gain: -6 },
          out: { type: "output.wav", in: "o" },
        },
      },
      null,
      2,
    );
    const inv = invertRhythmToSurface([0, 120, 220, 310], { mode: "uniform_teeth_accel", lengthMm: 200 });
    expect(inv.ok).toBe(true);
    if (inv.ok) {
      const added = addSourceToMix(baseText, "phys.surface", { values: { lengthMm: inv.result.lengthMm } });
      const applied = setSurfaceFromInversion(added.text, added.id, inv.result);
      const v = validateText(applied);
      expect(v.issues.filter((i) => i.severity === "error")).toEqual([]);
      expect(v.issues.filter((i) => i.code === "W_UNREACHABLE")).toEqual([]);
    }
  });
});
