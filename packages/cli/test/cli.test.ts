import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NODE_LIST, decodeWav, validateText, type AudioFileLoadResult } from "@segraph/core";
import { encodePng } from "../src/png";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");
const MAX_CLI_BUFFER_BYTES = 32 * 1024 * 1024;

function runCli(args: string[]) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: MAX_CLI_BUFFER_BYTES,
  });
}

function runCliAsync(args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (res: { status: number; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      resolvePromise(res);
    };
    const child = spawn(process.execPath, [cliBin, ...args], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    child.on("error", (e) => {
      finish({ status: 1, stdout: "", stderr: e.message });
    });
    if (child.stdout) {
      child.stdout.on("data", (c: Buffer) => {
        outBytes += c.length;
        if (outBytes > MAX_CLI_BUFFER_BYTES) {
          child.kill();
          finish({ status: 1, stdout: Buffer.concat(out).toString("utf8"), stderr: `stdout exceeded ${MAX_CLI_BUFFER_BYTES} bytes` });
          return;
        }
        out.push(c);
      });
    }
    if (child.stderr) {
      child.stderr.on("data", (c: Buffer) => {
        errBytes += c.length;
        if (errBytes > MAX_CLI_BUFFER_BYTES) {
          child.kill();
          finish({ status: 1, stdout: Buffer.concat(out).toString("utf8"), stderr: `stderr exceeded ${MAX_CLI_BUFFER_BYTES} bytes` });
          return;
        }
        err.push(c);
      });
    }
    child.on("close", (code) => {
      finish({
        status: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workers = Math.max(1, Math.min(limit, items.length));
  let nextIdx = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const idx = nextIdx++;
        if (idx >= items.length) return;
        results[idx] = await fn(items[idx]!, idx);
      }
    }),
  );
  return results;
}

function makeTestAudioLoader(baseDir: string) {
  return (relPath: string): AudioFileLoadResult => {
    const full = resolve(baseDir, relPath);
    try {
      const decoded = decodeWav(new Uint8Array(readFileSync(full)));
      return decoded.ok ? { ok: true, audio: decoded.audio } : { ok: false, message: decoded.error };
    } catch {
      return { ok: false, message: `missing ${full}` };
    }
  };
}

describe("segraph CLI", () => {
  it("docs/NODES.md が segraph nodes --markdown と一致する", () => {
    const res = runCli(["nodes", "--markdown"]);
    expect(res.status).toBe(0);
    const current = readFileSync(join(root, "docs/NODES.md"), "utf8");
    expect(current).toBe(res.stdout);
  });

  it("skills/segraph/ のレシピ・プリセットが examples/ と完全一致する", () => {
    const examplesDir = join(root, "examples");
    const checkSync = (prefix: string, skillSubdir: string) => {
      const expected = readdirSync(examplesDir).filter((f) => f.startsWith(prefix) && f.endsWith(".se.json")).sort();
      const actual = readdirSync(join(root, "skills/segraph", skillSubdir)).filter((f) => f.endsWith(".se.json")).sort();
      expect(actual).toEqual(expected);
      for (const f of expected) {
        expect(readFileSync(join(root, "skills/segraph", skillSubdir, f), "utf8")).toBe(
          readFileSync(join(examplesDir, f), "utf8"),
        );
      }
    };
    checkSync("recipe-", "recipes");
    checkSync("foley-", "presets");
  });

  it("nodes コマンドが一覧・詳細・未知型エラーを返す", () => {
    const list = runCli(["nodes"]);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain("phys.modal");
    expect(list.stdout).toContain("phys.membrane");
    expect(list.stdout).toContain("audio.load");
    expect(list.stdout).toContain("space.width");

    const detail = runCli(["nodes", "phys.modal", "filter.biquad"]);
    expect(detail.status).toBe(0);
    expect(detail.stdout).toContain("使用例:");
    expect(detail.stdout).toContain("値の書き方:");

    const bad = runCli(["nodes", "phys.moda"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("E_UNKNOWN_TYPE");
    expect(bad.stderr).toContain("phys.modal");
  });

  it("examples/*.se.json は全 139 ノードを網羅し、すべて検証エラー・警告 0 件で通る", () => {
    const examplesDir = join(root, "examples");
    const files = readdirSync(examplesDir).filter((f) => f.endsWith(".se.json")).sort();
    expect(files.length).toBeGreaterThanOrEqual(124);

    const loader = makeTestAudioLoader(examplesDir);
    const usedTypes = new Set<string>();
    for (const f of files) {
      const text = readFileSync(join(examplesDir, f), "utf8");
      const res = validateText(text, { audioLoader: loader });
      expect(res.issues, `${f} の検証問題: ${JSON.stringify(res.issues)}`).toEqual([]);
      expect(res.graph).toBeDefined();
      for (const n of Object.values(res.graph!.nodes)) usedTypes.add(n.type);
    }
    for (const def of NODE_LIST) {
      expect(usedTypes.has(def.type), `ノード ${def.type} を使うサンプルが examples/ にありません`).toBe(true);
    }
  });

  it("--node / --layers / --set / --audio（単体＆フォルダ一括加工）が正常に動作する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-opts-"));
    try {
      const rNode = runCli(["render", "examples/ping.se.json", "--out", tmp, "--node", "ring"]);
      expect(rNode.status, rNode.stderr).toBe(0);
      expect(readFileSync(join(tmp, "ping.node.ring.wav")).length).toBeGreaterThan(44);

      const rSet = runCli(["render", "examples/ping.se.json", "--out", tmp, "--set", "pitch=1320", "--layers"]);
      expect(rSet.status, rSet.stderr).toBe(0);
      expect(readFileSync(join(tmp, "ping.set.layers.sheet.png")).length).toBeGreaterThan(100);

      // 単体 WAV 加工（無線）
      const singleOut = join(tmp, "radio-single");
      const rRadio = runCli([
        "render",
        "examples/foley-radio.se.json",
        "--audio",
        "examples/assets/voice-sample.wav",
        "--tail",
        "0.2",
        "--out",
        singleOut,
        "--strict",
      ]);
      expect(rRadio.status, `${rRadio.stderr}\n${rRadio.stdout}`).toBe(0);
      expect(readFileSync(join(singleOut, "voice-sample.wav")).length).toBeGreaterThan(44);

      // フォルダ一括 WAV 加工（洞窟残響）
      const batchOut = join(tmp, "cave-batch");
      const rBatch = runCli([
        "render",
        "examples/foley-cave.se.json",
        "--audio",
        "examples/assets",
        "--tail",
        "0.6",
        "--out",
        batchOut,
        "--strict",
      ]);
      expect(rBatch.status, `${rBatch.stderr}\n${rBatch.stdout}`).toBe(0);
      expect(existsSync(join(batchOut, "voice-sample.wav"))).toBe(true);
      expect(existsSync(join(batchOut, "impact-sample.wav"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph new / analyze / diff コマンドが正常に動作する", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-cmds-"));
    try {
      // new 全テンプレートを並列生成 → 検証 → 並列バッチ描画
      const templates = [
        "se",
        "ui",
        "loop",
        "synth-shepard-charge",
        "synth-fm-noise-glitch",
        "synth-dual-morph-magic",
        "synth-granular-aura",
        "synth-step-arp-ui",
        "synth-swarm-boss",
        "synth-vector-morph",
        "synth-karplus-crystal",
        "synth-zplane-creature",
        "synth-westcoast-pluck",
        "synth-spectral-warp-magic",
        "synth-grain-delay-crystal",
      ] as const;
      const tplFiles = templates.map((tpl) => join(tmp, `tpl-${tpl}.se.json`));
      const newResults = await mapWithConcurrency(templates, 4, (tpl, idx) =>
        runCliAsync(["new", tplFiles[idx]!, "--template", tpl]),
      );
      for (let i = 0; i < templates.length; i++) {
        expect(newResults[i]!.status, `${templates[i]} new: ${newResults[i]!.stderr}`).toBe(0);
      }

      const cloned = join(tmp, "cloned.se.json");
      const analyzeOut = join(tmp, "analyze");
      const diffOut = join(tmp, "diff");
      const tplOut = join(tmp, "tpl-out");
      const batchJobs = String(Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))));

      const [rBatchRen, valResults, rClone, rAna, rDiff] = await Promise.all([
        runCliAsync(["render", ...tplFiles, "--out", tplOut, "--strict", "--jobs", batchJobs]),
        mapWithConcurrency(tplFiles, 4, (dst) => runCliAsync(["validate", dst])),
        runCliAsync(["new", cloned, "--from", "examples/ping.se.json"]).then(async (r) => {
          if (r.status !== 0) return { newRes: r, valRes: r };
          return { newRes: r, valRes: await runCliAsync(["validate", cloned]) };
        }),
        runCliAsync(["analyze", "examples/assets/voice-sample.wav", "--out", analyzeOut, "--json"]),
        runCliAsync(["diff", "examples/explosion.se.json", "examples/recipe-explosion.se.json", "--out", diffOut, "--json"]),
      ]);

      expect(rBatchRen.status, `templates render: ${rBatchRen.stdout}\n${rBatchRen.stderr}`).toBe(0);
      for (let i = 0; i < templates.length; i++) {
        const stem = `tpl-${templates[i]!}`;
        expect(valResults[i]!.status, `${templates[i]} validate: ${valResults[i]!.stdout}`).toBe(0);
        expect(existsSync(join(tplOut, stem, `${stem}.wav`)), `${stem}.wav missing`).toBe(true);
        expect(existsSync(join(tplOut, stem, `${stem}.stats.json`)), `${stem}.stats.json missing`).toBe(true);
        expect(existsSync(join(tplOut, stem, `${stem}.sheet.png`)), `${stem}.sheet.png missing`).toBe(true);
      }

      expect(rClone.newRes.status).toBe(0);
      expect(rClone.valRes.status).toBe(0);

      expect(rAna.status, rAna.stderr).toBe(0);
      const anaJson = JSON.parse(rAna.stdout) as { resonantPeaks: unknown[]; transients: unknown[] };
      expect(anaJson.resonantPeaks.length).toBeGreaterThan(0);
      expect(existsSync(join(analyzeOut, "voice-sample.analyze.sheet.png"))).toBe(true);

      expect(rDiff.status, rDiff.stderr).toBe(0);
      const diffJson = JSON.parse(rDiff.stdout) as { diff: { centroidHzDelta: number } };
      expect(typeof diffJson.diff.centroidHzDelta).toBe("number");
      expect(existsSync(join(diffOut, "diff.sheet.png"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph part list / import コマンドが正常に動作する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-part-"));
    try {
      // 共通部品ライブラリ一覧
      const rList = runCli(["part", "list", "skills/segraph/parts/common.se.json"]);
      expect(rList.status, rList.stderr).toBe(0);
      expect(rList.stdout).toContain("part.subImpact");
      expect(rList.stdout).toContain("part.warmSpace");

      const rJson = runCli(["part", "list", "skills/segraph/parts/common.se.json", "--json"]);
      expect(rJson.status, rJson.stderr).toBe(0);
      const listed = JSON.parse(rJson.stdout) as { name: string }[];
      expect(listed.length).toBeGreaterThanOrEqual(8);

      // 新規グラフへ warmSpace を取り込み、validate & render が通る
      const target = join(tmp, "my-se.se.json");
      expect(runCli(["new", target, "--template", "se"]).status).toBe(0);
      const rImp = runCli(["part", "import", target, "skills/segraph/parts/common.se.json", "warmSpace", "--as", "mySpace"]);
      expect(rImp.status, `${rImp.stderr}\n${rImp.stdout}`).toBe(0);
      expect(rImp.stdout).toContain("part.mySpace");
      expect(runCli(["validate", target]).status).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("encodePng が非整数・非正の寸法を拒否し、scripts/typecheck.mjs はシンボリックリンク経由でも型検査を実行する", () => {
    expect(() => encodePng(1.125, 2, new Uint8Array(9))).toThrow();
    expect(() => encodePng(0, 2, new Uint8Array(0))).toThrow();
    expect(() => encodePng(-1, 2, new Uint8Array(0))).toThrow();

    // シンボリックリンク経由で scripts/typecheck.mjs を起動してもスキップされず実行されること
    const tmp = mkdtempSync(join(tmpdir(), "segraph-tc-sym-"));
    try {
      const linkPath = join(tmp, "typecheck-link.mjs");
      let linked = false;
      try {
        symlinkSync(join(root, "scripts/typecheck.mjs"), linkPath);
        linked = true;
      } catch {
        // Windows 権限不足などでシンボリックリンク作成不可の場合はスキップ
      }
      if (linked) {
        const res = spawnSync(process.execPath, [linkPath], {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` },
        });
        expect(res.status, `symlink typecheck stderr: ${res.stderr}`).toBe(0);
        // PATH を空にすると tsc 起動自体が失敗するはず（スキップによる偽陽性 exit 0 を否定）
        if (process.platform !== "win32") {
          const probe = spawnSync(process.execPath, [linkPath], {
            cwd: root,
            encoding: "utf8",
            env: { ...process.env, PATH: "" },
          });
          expect(probe.status, "symlink typecheck must actually execute tsc instead of silently exiting 0").not.toBe(0);
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
