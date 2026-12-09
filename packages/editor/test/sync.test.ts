import { describe, expect, it } from "vitest";
import { setGraphParamValue, setNodeValue, type ChangeEvent, type GraphResponse } from "@segraph/core";
import { describeChanges } from "../src/sync/diff";
import { DocumentStore } from "../src/sync/document";
import type { PutResult, Transport } from "../src/sync/transport";

const BASE_GRAPH = `{
  "version": 1,
  "description": "同期テスト音",
  "audio": { "duration": 0.4, "sampleRate": 48000, "channels": 2, "loop": false },
  "params": {
    "pitch": { "type": "number", "value": 880, "min": 220, "max": 2200, "unit": "Hz", "label": "音程" },
    "gain": { "type": "number", "value": -3, "min": -24, "max": 6, "unit": "dB", "label": "音量" }
  },
  "nodes": {
    "osc": { "type": "osc.basic", "wave": "sine", "freq": "$pitch" },
    "env": { "type": "env.decay", "in": "osc", "decay": 0.25 },
    "out": { "type": "output.wav", "in": "env" }
  }
}
`;

function createMockTransport(initialText: string) {
  let serverText = initialText;
  let revNum = 1;
  let onChangeCb: ((e: ChangeEvent) => void) | null = null;
  let onConnCb: ((c: boolean) => void) | null = null;
  const puts: { text: string; baseRevision: string | null }[] = [];

  const rev = () => `rev-${revNum}`;
  const snapshot = (): GraphResponse => ({
    name: "test.se.json",
    path: "/tmp/test.se.json",
    text: serverText,
    revision: rev(),
    audioFiles: {},
    files: ["test.se.json"],
  });

  const transport: Transport = {
    async get() {
      return snapshot();
    },
    async put(text, baseRevision): Promise<PutResult> {
      puts.push({ text, baseRevision });
      if (baseRevision !== rev()) {
        return { kind: "conflict", file: snapshot() };
      }
      serverText = text;
      revNum++;
      return { kind: "ok", revision: rev() };
    },
    async audio() {
      return new Uint8Array();
    },
    subscribe(onChange, onConnection) {
      onChangeCb = onChange;
      onConnCb = onConnection;
      onConnection(true);
      return () => {
        onChangeCb = null;
        onConnCb = null;
      };
    },
  };

  return {
    transport,
    puts,
    getServerText: () => serverText,
    externalWrite(nextText: string) {
      serverText = nextText;
      revNum++;
      onChangeCb?.({ revision: rev(), audioRevision: "a0", file: "test.se.json" });
    },
    setConnected(c: boolean) {
      onConnCb?.(c);
    },
  };
}

describe("DocumentStore & 外部変更差分（packages/editor）", () => {
  it("スライダー連続編集を 1 回の Undo にまとめ、最小差分で書き戻す", async () => {
    let clock = 1000;
    const mock = createMockTransport(BASE_GRAPH);
    const store = new DocumentStore(mock.transport, { now: () => clock });
    await store.start();
    expect(store.getState().phase).toBe("ready");
    expect(store.getState().editable).toBe(true);

    // 200ms 間隔で 3 回スライダーを動かす -> 同じ mergeKey なので Undo 1 単位にまとまる
    store.edit({ label: "音程", mergeKey: "param:pitch", apply: (t) => setGraphParamValue(t, "pitch", 900) });
    clock += 200;
    store.edit({ label: "音程", mergeKey: "param:pitch", apply: (t) => setGraphParamValue(t, "pitch", 960) });
    clock += 200;
    store.edit({ label: "音程", mergeKey: "param:pitch", apply: (t) => setGraphParamValue(t, "pitch", 1040) });
    await store.settled();

    expect(mock.getServerText()).toContain('"value": 1040');
    // 未編集行は 1 バイトも変わっていない
    const origLines = BASE_GRAPH.split("\n");
    const savedLines = mock.getServerText().split("\n");
    expect(origLines.filter((l, i) => l !== savedLines[i]).length).toBe(1);

    // 1 回の undo で 880 へ戻る
    store.undo();
    await store.settled();
    expect(mock.getServerText()).toContain('"value": 880');
    expect(store.getState().canRedo).toBe(true);

    store.redo();
    await store.settled();
    expect(mock.getServerText()).toContain('"value": 1040');
    store.stop();
  });

  it("外部変更を検知して差分サマリー・changedNodes・beforeExternalText を記録する", async () => {
    const mock = createMockTransport(BASE_GRAPH);
    const store = new DocumentStore(mock.transport);
    await store.start();

    const aiEdited = setNodeValue(setGraphParamValue(BASE_GRAPH, "pitch", 1320), "env", "decay", 0.35);
    mock.externalWrite(aiEdited);
    await store.settled();

    const st = store.getState();
    expect(st.text).toBe(aiEdited);
    expect(st.beforeExternalText).toBe(BASE_GRAPH);
    expect(st.changedNodes).toContain("env");
    const ext = st.notices.find((n) => n.kind === "external");
    expect(ext).toBeDefined();
    expect(ext!.lines.some((l) => l.includes("1320"))).toBe(true);
    expect(ext!.lines.some((l) => l.includes("env"))).toBe(true);
    store.stop();
  });

  it("破損した JSON が外部から書かれても直前の内容を保ち、修正後に自動復帰する", async () => {
    const mock = createMockTransport(BASE_GRAPH);
    const store = new DocumentStore(mock.transport);
    await store.start();

    mock.externalWrite("{ broken json");
    await store.settled();
    expect(store.getState().broken).not.toBeNull();
    expect(store.getState().editable).toBe(false);
    expect(store.getState().text).toBe(BASE_GRAPH);

    const fixed = setGraphParamValue(BASE_GRAPH, "gain", -6);
    mock.externalWrite(fixed);
    await store.settled();
    expect(store.getState().broken).toBeNull();
    expect(store.getState().editable).toBe(true);
    expect(store.getState().text).toBe(fixed);
    store.stop();
  });

  it("describeChanges がパラメータ・ノード・audio の変更を日本語で要約する", () => {
    const after = setNodeValue(setGraphParamValue(BASE_GRAPH, "pitch", 660), "osc", "wave", "triangle");
    const diff = describeChanges(BASE_GRAPH, after);
    expect(diff.nodes).toEqual(["osc"]);
    expect(diff.lines.some((l) => l.includes("660"))).toBe(true);
    expect(diff.lines.some((l) => l.includes("triangle"))).toBe(true);
  });
});
