import { describe, expect, it } from "vitest";
import {
  EditError,
  addGraphParam,
  addNode,
  autoLayout,
  clearLayout,
  connectInput,
  duplicateNodes,
  inlineGraphParam,
  insertNodeOnEdge,
  removeGraphParam,
  removeNode,
  renameGraphParam,
  renameNode,
  renderGraph,
  setAudioValue,
  setDescription,
  setGraphParamMeta,
  setGraphParamValue,
  setLayout,
  setNodeValue,
  toggleNodeDisabled,
  validateText,
} from "../src/index";

const SAMPLE = `{
  "version": 1,
  "description": "テスト用ピン音",
  "audio": { "duration": 0.25, "sampleRate": 48000, "channels": 2, "loop": false },
  "params": {
    "pitch": { "type": "number", "value": 880, "min": 220, "max": 2200, "unit": "Hz", "label": "音程" },
    "bright": 0.6
  },
  "nodes": {
    "osc": { "type": "osc.basic", "wave": "sine", "freq": "$pitch" },
    "flt": { "type": "filter.biquad", "in": "osc", "mode": "lowpass", "freq": "1000 + $bright * 3000" },
    "env": { "type": "env.decay", "in": "flt", "attack": 0.002, "decay": 0.18 },
    "out": { "type": "output.wav", "in": "env", "bitDepth": "16" }
  }
}
`;

describe("CST 最小差分編集（@segraph/core/edit）", () => {
  it("params の value 変更は該当数値だけを変え、他行を 1 バイトも変えない", () => {
    const edited = setGraphParamValue(SAMPLE, "pitch", 1046.5);
    const beforeLines = SAMPLE.split("\n");
    const afterLines = edited.split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    const changedIndexes = beforeLines.flatMap((line, i) => (line !== afterLines[i] ? [i] : []));
    expect(changedIndexes).toEqual([5]);
    expect(afterLines[5]).toContain('"value": 1046.5');
    expect(validateText(edited).issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("短い書き方の params の値・メタ更新・リネーム・インライン・削除ができる", () => {
    const v1 = setGraphParamValue(SAMPLE, "bright", 0.85);
    expect(v1).toContain('"bright": 0.85');

    const v2 = setGraphParamMeta(v1, "bright", { min: 0, max: 1, unit: "", label: "明るさ" });
    expect(v2).toContain('"label": "明るさ"');

    const v3 = renameGraphParam(v2, "bright", "tone");
    expect(v3).toContain('"tone":');
    expect(v3).toContain("$tone * 3000");

    const v4 = addGraphParam(v3, "seed", { type: "int", value: 1, min: 0, max: 99, label: "個体差" });
    expect(v4).toContain('"seed":');

    const v5 = inlineGraphParam(v4, "tone");
    expect(v5).toContain("1000 + 0.85 * 3000");
    const v6 = removeGraphParam(v5, "tone");
    expect(v6).not.toContain('"tone"');
    expect(validateText(v6).issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("ノード追加・配線・循環拒否・間に挟む・複製・改名・削除・layout 操作ができる", () => {
    const added = addNode(SAMPLE, "space.reverb", { values: { mix: 0.25 } });
    expect(added.id).toBe("reverb");
    // 出力ノードより前に挿入される
    expect(added.text.indexOf('"reverb"')).toBeLessThan(added.text.indexOf('"out"'));

    const wired = connectInput(added.text, "reverb", "in", "env");
    const wiredOut = connectInput(wired, "out", "in", "reverb");
    expect(validateText(wiredOut).issues.filter((i) => i.severity === "error")).toEqual([]);

    // 循環接続は E_EDIT_CYCLE を投げる
    expect(() => connectInput(wiredOut, "flt", "in", "reverb")).toThrowError(EditError);
    try {
      connectInput(wiredOut, "flt", "in", "reverb");
    } catch (e) {
      expect((e as EditError).code).toBe("E_EDIT_CYCLE");
    }

    // 線の間にノードを挟む
    const inserted = insertNodeOnEdge(wiredOut, "env", "in", "distort.drive");
    expect(inserted.id).toBe("drive");
    expect(validateText(inserted.text).issues.filter((i) => i.severity === "error")).toEqual([]);

    // 複製
    const dup = duplicateNodes(inserted.text, ["osc", "flt"]);
    expect(dup.ids).toEqual(["osc2", "flt2"]);
    expect(dup.text).toContain('"in": "osc2"');

    // リネーム
    const renamed = renameNode(dup.text, "drive", "warmDrive");
    expect(renamed).toContain('"in": "warmDrive"');
    expect(validateText(renamed).issues.filter((i) => i.severity === "error")).toEqual([]);

    // 削除と layout 整理
    const withPos = setLayout(renamed, { warmDrive: [200, 100], osc: [0, 100] });
    expect(withPos).toContain('"layout"');
    const removed = removeNode(withPos, "warmDrive");
    expect(removed).not.toContain('"warmDrive"');
    const cleared = clearLayout(removed);
    expect(cleared).not.toContain('"layout"');
  });

  it("audio と description の最小差分更新ができる", () => {
    const a1 = setAudioValue(SAMPLE, "duration", 0.5);
    expect(a1).toContain('"duration": 0.5');
    const a2 = setAudioValue(a1, "loop", true);
    expect(a2).toContain('"loop": true');
    const a3 = setDescription(a2, "新しい説明");
    expect(a3).toContain('"description": "新しい説明"');
    expect(validateText(a3).issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("autoLayout は決定的で、fixed 指定ノードの位置を保持する", () => {
    const nodes = [
      { id: "osc", inputs: [] },
      { id: "flt", inputs: ["osc"] },
      { id: "env", inputs: ["flt"] },
      { id: "out", inputs: ["env"] },
    ];
    const p1 = autoLayout(nodes);
    const p2 = autoLayout(nodes);
    expect(p1).toEqual(p2);
    expect(p1.osc![0]).toBeLessThan(p1.flt![0]);
    expect(p1.flt![0]).toBeLessThan(p1.env![0]);
    expect(p1.env![0]).toBeLessThan(p1.out![0]);

    const withFixed = autoLayout(nodes, { flt: [333, 222] });
    expect(withFixed.flt).toEqual([333, 222]);
    expect(withFixed.osc).toEqual(p1.osc);
  });

  it("disabled バイパスと captureAllNodes が DSP レンダラで正しく動作する", () => {
    const toggled = toggleNodeDisabled(SAMPLE, "flt");
    expect(toggled).toContain('"disabled": true');
    const c1 = validateText(toggled);
    expect(c1.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(c1.graph?.nodes.flt?.disabled).toBe(true);

    const out = renderGraph(c1.graph!, { captureAllNodes: true });
    expect(out.nodeBuffers?.has("osc")).toBe(true);
    expect(out.nodeBuffers?.has("flt")).toBe(true);
    expect(out.nodeBuffers?.has("env")).toBe(true);
    expect(out.nodeBuffers?.has("out")).toBe(true);
    // バイパスされた flt は osc と完全一致する
    expect(out.nodeBuffers!.get("flt")!.left[100]).toBe(out.nodeBuffers!.get("osc")!.left[100]);

    // 音源ノードを disabled にすると無音になる
    const mutedSrc = setNodeValue(SAMPLE, "osc", "disabled", true);
    const c2 = validateText(mutedSrc);
    const out2 = renderGraph(c2.graph!, { captureAllNodes: true });
    let peak = 0;
    for (let i = 0; i < out2.buffer.length; i++) peak = Math.max(peak, Math.abs(out2.buffer.left[i]!));
    expect(peak).toBe(0);

    // 再度 toggle すると disabled キーが消える
    const untoggled = toggleNodeDisabled(toggled, "flt");
    expect(untoggled).not.toContain('"disabled"');
  });
});
