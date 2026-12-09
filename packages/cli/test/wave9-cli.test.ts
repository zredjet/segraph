import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");

function runCli(args: string[]) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("segraph CLI Wave 9 機能改善テスト（play / nodes 検索 / explore / --profile / --jobs 並列実行）", () => {
  it("segraph nodes --query / --category / --loop-only が日本語・英語・列挙値で絞り込みできる", () => {
    const q1 = runCli(["nodes", "--query", "酒場", "--json"]);
    expect(q1.status, q1.stderr).toBe(0);
    const list1 = JSON.parse(q1.stdout) as { type: string; loopFriendly: boolean }[];
    expect(list1.some((n) => n.type === "phys.crowd" && n.loopFriendly)).toBe(true);

    const q2 = runCli(["nodes", "--category", "space", "--loop-only", "--json"]);
    expect(q2.status, q2.stderr).toBe(0);
    const list2 = JSON.parse(q2.stdout) as { type: string; loopFriendly: boolean }[];
    expect(list2.length).toBeGreaterThan(0);
    expect(list2.every((n) => n.type.startsWith("space.") && n.loopFriendly)).toBe(true);
    expect(list2.some((n) => n.type === "space.panner")).toBe(true);

    const q3 = runCli(["nodes", "-q", "orbit", "-c", "space"]);
    expect(q3.status, q3.stderr).toBe(0);
    expect(q3.stdout).toContain("space.panner");
    expect(q3.stdout).toContain("[LOOP]");
  });

  it("segraph play --dry-run --json が単体・--set・--variations・--ab・--loop モードで安全に計画出力できる", () => {
    const rSingle = runCli(["play", "examples/ping.se.json", "--set", "pitch=1100", "--node", "ring", "--dry-run", "--json"]);
    expect(rSingle.status, rSingle.stderr).toBe(0);
    const jSingle = JSON.parse(rSingle.stdout) as { ok: boolean; dryRun: boolean; count: number; items: { label: string; score: number }[] };
    expect(jSingle.ok).toBe(true);
    expect(jSingle.dryRun).toBe(true);
    expect(jSingle.count).toBe(1);
    expect(jSingle.items[0]!.label).toContain("node:ring");

    const rVars = runCli(["play", "examples/ping.se.json", "--variations", "3", "--dry-run", "--json"]);
    expect(rVars.status, rVars.stderr).toBe(0);
    const jVars = JSON.parse(rVars.stdout) as { count: number; items: { label: string }[] };
    expect(jVars.count).toBe(3);

    const rAb = runCli(["play", "examples/recipe-explosion.se.json", "--ab", "examples/explosion.se.json", "--dry-run", "--json"]);
    expect(rAb.status, rAb.stderr).toBe(0);
    const jAb = JSON.parse(rAb.stdout) as { count: number; items: { label: string }[] };
    expect(jAb.count).toBe(2);
    expect(jAb.items[0]!.label).toContain("[A: Before]");
    expect(jAb.items[1]!.label).toContain("[B: After]");

    const rLoop = runCli(["play", "examples/phys-crowd.se.json", "--loop", "--dry-run", "--json"]);
    expect(rLoop.status, rLoop.stderr).toBe(0);
    const jLoop = JSON.parse(rLoop.stdout) as { count: number; items: { durationSec: number }[] };
    expect(jLoop.count).toBe(1);
    expect(jLoop.items[0]!.durationSec).toBeGreaterThan(4.5);
  });

  it("segraph explore が安全探索・採点・単一 HTML 出力・CST 最小差分 --apply 書き戻しを実行できる", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-explore-"));
    try {
      const target = join(tmp, "ping-copy.se.json");
      const outDir = join(tmp, "explore-out");
      copyFileSync(join(root, "examples/ping.se.json"), target);

      const res = runCli(["explore", target, "--count", "4", "--seed", "7", "--out", outDir, "--apply", "1", "--json"]);
      expect(res.status, `${res.stderr}\n${res.stdout}`).toBe(0);
      const data = JSON.parse(res.stdout) as {
        ok: boolean;
        appliedRank: number | null;
        htmlPath: string;
        candidates: { rank: number; score: number; wavFile: string; sheetFile: string }[];
      };
      expect(data.ok).toBe(true);
      expect(data.candidates.length).toBe(4);
      expect(data.appliedRank).toBe(1);
      expect(existsSync(data.htmlPath)).toBe(true);
      expect(readFileSync(data.htmlPath, "utf8")).toContain("<audio controls");
      for (const c of data.candidates) {
        expect(existsSync(c.wavFile)).toBe(true);
        expect(existsSync(c.sheetFile)).toBe(true);
      }

      // 適用後ファイルがそのまま検証＆レンダリングに通る
      const val = runCli(["validate", target]);
      expect(val.status, val.stderr).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph render --profile と並列バッチ render/score --jobs 2 が正常に動作し単スレッドと同一結果になる", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-jobs-"));
    try {
      const profOut = join(tmp, "prof");
      const rProf = runCli(["render", "examples/phys-debris.se.json", "--out", profOut, "--profile"]);
      expect(rProf.status, rProf.stderr).toBe(0);
      expect(rProf.stdout).toContain("プロファイル");
      expect(rProf.stdout).toContain("phys.debris");

      // 並列バッチ render --jobs 2
      const batchOut = join(tmp, "batch");
      const rBatch = runCli([
        "render",
        "examples/ping.se.json",
        "examples/phys-debris.se.json",
        "examples/phys-crowd.se.json",
        "examples/space-panner.se.json",
        "--out",
        batchOut,
        "--strict",
        "--jobs",
        "2",
      ]);
      expect(rBatch.status, `${rBatch.stderr}\n${rBatch.stdout}`).toBe(0);
      expect(existsSync(join(batchOut, "ping", "ping.wav"))).toBe(true);
      expect(existsSync(join(batchOut, "phys-debris", "phys-debris.wav"))).toBe(true);
      expect(existsSync(join(batchOut, "phys-crowd", "phys-crowd.wav"))).toBe(true);
      expect(existsSync(join(batchOut, "space-panner", "space-panner.wav"))).toBe(true);

      // 並列 score --jobs 2 が単スレッド score と完全一致する
      const scoreArgs = [
        "score",
        "examples/ping.se.json",
        "examples/phys-debris.se.json",
        "examples/phys-crowd.se.json",
        "examples/space-panner.se.json",
        "--json",
      ];
      const s1 = runCli([...scoreArgs, "--jobs", "1"]);
      const s2 = runCli([...scoreArgs, "--jobs", "2"]);
      expect(s1.status, s1.stderr).toBe(0);
      expect(s2.status, s2.stderr).toBe(0);
      const j1 = JSON.parse(s1.stdout) as { ok: boolean; jobs: number; results: unknown[] };
      const j2 = JSON.parse(s2.stdout) as { ok: boolean; jobs: number; results: unknown[] };
      expect(j1.jobs).toBe(1);
      expect(j2.jobs).toBe(2);
      expect(j2.results).toEqual(j1.results);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
