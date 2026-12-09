import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { setGraphParamValue, type GraphResponse } from "@segraph/core";
import { startEditorServer, type EditorServer } from "../src/editor/server";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("segraph editor ローカルサーバー", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function setupWorkspace(): Promise<{ dir: string; file: string; server: EditorServer }> {
    const dir = mkdtempSync(join(tmpdir(), "segraph-editor-test-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "assets"), { recursive: true });
    copyFileSync(join(REPO_ROOT, "examples/assets/voice-sample.wav"), join(dir, "assets/voice-sample.wav"));
    copyFileSync(join(REPO_ROOT, "examples/recipe-explosion.se.json"), join(dir, "explosion.se.json"));
    copyFileSync(join(REPO_ROOT, "examples/foley-radio.se.json"), join(dir, "radio.se.json"));

    const file = join(dir, "explosion.se.json");
    const server = await startEditorServer({ file, port: 0 });
    cleanups.push(() => server.close());
    return { dir, file, server };
  }

  it("HTML / JS / CSS / IBM Plex フォントと CSP ヘッダを 127.0.0.1 から配信する", async () => {
    const { server } = await setupWorkspace();

    const html = await fetch(server.url);
    expect(html.status).toBe(200);
    expect(html.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(await html.text()).toContain("/editor.js");

    const js = await fetch(`${server.url}editor.js`);
    expect(js.status).toBe(200);
    expect((await js.text()).length).toBeGreaterThan(10_000);

    const css = await fetch(`${server.url}editor.css`);
    expect(css.status).toBe(200);
    expect(await css.text()).toContain("--bg");

    const font = await fetch(`${server.url}IBMPlexMono-Regular.woff2`);
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
  });

  it("最小差分 PUT・楽観ロック 409・外部変更 SSE 通知・ファイル切替・音声アセット配信が動作する", async () => {
    const { file, server } = await setupWorkspace();

    // 初期 GET
    const res1 = await fetch(`${server.url}api/graph`);
    expect(res1.status).toBe(200);
    const graph1 = (await res1.json()) as GraphResponse;
    expect(graph1.name).toBe("explosion.se.json");
    expect(graph1.files).toEqual(["explosion.se.json", "radio.se.json"]);

    // 最小差分 PUT
    const edited = setGraphParamValue(graph1.text, "punch", 0.92);
    const putOk = await fetch(`${server.url}api/graph`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: edited, baseRevision: graph1.revision }),
    });
    expect(putOk.status).toBe(200);
    const putBody = (await putOk.json()) as { revision: string };
    expect(putBody.revision).not.toBe(graph1.revision);
    const saved = readFileSync(file, "utf8");
    expect(saved).toBe(edited);
    // 変更した 1 行以外は 1 バイトも変わらない
    const diffLines = graph1.text.split("\n").filter((l, i) => l !== saved.split("\n")[i]);
    expect(diffLines.length).toBe(1);

    // 古い revision での PUT は 409 Conflict
    const putConflict = await fetch(`${server.url}api/graph`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: graph1.text, baseRevision: graph1.revision }),
    });
    expect(putConflict.status).toBe(409);

    // 別 Origin からの書き込みは 403
    const badOrigin = await fetch(`${server.url}api/graph`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ text: edited, baseRevision: putBody.revision }),
    });
    expect(badOrigin.status).toBe(403);

    // 外部編集で SSE が通知されることを確認
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${server.url}api/events`, { signal: sseAbort.signal });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    // 初回接続イベントを読み飛ばす
    await reader.read();

    const externalText = setGraphParamValue(edited, "punch", 0.55);
    writeFileSync(file, externalText, "utf8");

    const received = await Promise.race([
      (async () => {
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return buf;
          buf += decoder.decode(value, { stream: true });
          if (buf.includes("event: change")) return buf;
        }
      })(),
      new Promise<string>((resolveTimeout) => setTimeout(() => resolveTimeout("TIMEOUT"), 2500)),
    ]);
    sseAbort.abort();
    expect(received).not.toBe("TIMEOUT");
    expect(received).toContain("event: change");

    // audio.load を含む radio.se.json へ切り替えて WAV 取得できることを確認
    const sw = await fetch(`${server.url}api/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file: "radio.se.json" }),
    });
    expect(sw.status).toBe(200);
    const radioGraph = (await sw.json()) as GraphResponse;
    const entry = radioGraph.audioFiles["assets/voice-sample.wav"];
    expect(entry && "key" in entry).toBe(true);
    if (entry && "key" in entry) {
      const wavRes = await fetch(`${server.url}api/audio/${entry.key}`);
      expect(wavRes.status).toBe(200);
      expect(wavRes.headers.get("content-type")).toBe("audio/wav");
      const wavBytes = new Uint8Array(await wavRes.arrayBuffer());
      expect(String.fromCharCode(...wavBytes.slice(0, 4))).toBe("RIFF");
    }

    // 新規作成 POST /api/files
    const created = await fetch(`${server.url}api/files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "new-ui", source: "preset", preset: "template:ui" }),
    });
    expect(created.status).toBe(200);
    const newGraph = (await created.json()) as GraphResponse;
    expect(newGraph.name).toBe("new-ui.se.json");
  });
});
