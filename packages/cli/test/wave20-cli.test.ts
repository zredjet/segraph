import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("Wave 20 CLI: バリアント検証一貫化・audit 詳細・play/diff --variant・segraph compare・--layers サブバス", () => {
  it("validate / render --all-variants --strict / audit --all-variants --strict が特定バリアントの W_RANGE を一貫検知し path と詳細を出す", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w20-var-"));
    try {
      const gPath = join(tmp, "var-warn.se.json");
      writeFileSync(
        gPath,
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
            params: {
              shards: { type: "number", value: 0.7, min: 0.2, max: 1.4 },
            },
            variants: {
              clean: { audio: { duration: 0.35 }, shards: 0.5 },
              over: { audio: { duration: 0.55 }, shards: 1.3 },
            },
            nodes: {
              frac: { type: "phys.fracture", material: "ice_crack", stage: "debris", stress: 0, breakAt: 0, debris: "$shards", spanSec: 0.22, ampDecay: 18, seed: 9 },
              lim: { type: "dyn.limiter", in: "frac", ceiling: -1.5, fadeOut: 0.04 },
              out: { type: "output.wav", in: "lim" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      // 1) validate 自体が over バリアントの W_RANGE と nodes.frac.debris を報告し、--strict で exit 1
      const valRes = runCli(["validate", gPath, "--strict", "--json"]);
      expect(valRes.status).toBe(1);
      const valJson = JSON.parse(valRes.stdout) as { ok: boolean; issues: Array<{ code: string; path: string; message: string }> };
      expect(valJson.ok).toBe(false);
      expect(valJson.issues.some((i) => i.code === "W_RANGE" && i.path.includes("over") && i.path.includes("nodes.frac.debris"))).toBe(true);

      // 2) render --all-variants --strict も一貫して exit 1 かつ問題箇所を表示
      const renRes = runCli(["render", gPath, "--all-variants", "--strict", "--out", join(tmp, "out")]);
      expect(renRes.status).toBe(1);
      expect(renRes.stdout).toContain("W_RANGE");
      expect(renRes.stdout).toContain("nodes.frac.debris");

      // 3) audit --all-variants --strict --json が warningDetails に path と message を含める
      const audJsonRes = runCli(["audit", gPath, "--all-variants", "--strict", "--json"]);
      expect(audJsonRes.status).toBe(1);
      const audData = JSON.parse(audJsonRes.stdout) as {
        entries: Array<{
          id: string;
          ok: boolean;
          warningDetails: Array<{ code: string; path?: string; message: string }>;
        }>;
      };
      const overEntry = audData.entries.find((e) => e.id === "var-warn-over");
      expect(overEntry?.ok).toBe(false);
      expect(overEntry?.warningDetails.some((w) => w.code === "W_RANGE" && w.path === "nodes.frac.debris")).toBe(true);

      // テキスト表示でも詳細箇所が出る
      const audTxtRes = runCli(["audit", gPath, "--all-variants", "--strict"]);
      expect(audTxtRes.status).toBe(1);
      expect(audTxtRes.stdout).toContain("警告・違反詳細:");
      expect(audTxtRes.stdout).toContain("nodes.frac.debris");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("play --variant/--all-variants・diff --variant・segraph compare・render --layers <busId> が正常動作する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w20-cli-"));
    try {
      const sample = join(root, "examples/filter-dispersion.se.json");

      // 1) play --all-variants --dry-run --json（デフォルト＋2 バリアント＝3 件、尺上書き反映）
      const playAll = runCli(["play", sample, "--all-variants", "--dry-run", "--json"]);
      expect(playAll.status, playAll.stderr).toBe(0);
      const playData = JSON.parse(playAll.stdout) as {
        count: number;
        items: Array<{ variant?: string; durationSec: number }>;
      };
      expect(playData.count).toBe(3);
      expect(playData.items[0]?.variant).toBeUndefined();
      expect(playData.items[0]?.durationSec).toBeCloseTo(0.92, 2);
      expect(playData.items.find((i) => i.variant === "thin_snap")?.durationSec).toBeCloseTo(0.58, 2);
      expect(playData.items.find((i) => i.variant === "frozen_lake")?.durationSec).toBeCloseTo(1.35, 2);

      // play --variant 単体指定
      const playOne = runCli(["play", sample, "--variant", "thin_snap", "--dry-run", "--json"]);
      expect(playOne.status, playOne.stderr).toBe(0);
      const playOneData = JSON.parse(playOne.stdout) as { count: number; items: Array<{ variant?: string }> };
      expect(playOneData.count).toBe(1);
      expect(playOneData.items[0]?.variant).toBe("thin_snap");

      // 2) diff --variant（同一グラフの 2 バリアント比較ショートカット）
      const diffRes = runCli(["diff", sample, "--variant", "thin_snap", "--variant", "frozen_lake", "--out", join(tmp, "diff"), "--json"]);
      expect(diffRes.status, diffRes.stderr).toBe(0);
      const diffData = JSON.parse(diffRes.stdout) as { beforeVariant: string; afterVariant: string; diff: { durationMsDelta: number }; sheetPath: string };
      expect(diffData.beforeVariant).toBe("thin_snap");
      expect(diffData.afterVariant).toBe("frozen_lake");
      expect(diffData.diff.durationMsDelta).toBeCloseTo(770, 0);
      expect(existsSync(diffData.sheetPath)).toBe(true);

      // 3) segraph compare（全バリアント縦並び比較 PNG + --zoom 対応）
      const cmpDir = join(tmp, "cmp");
      const cmpRes = runCli(["compare", sample, "--all-variants", "--zoom", "0:0.25", "--out", cmpDir, "--json"]);
      expect(cmpRes.status, cmpRes.stderr).toBe(0);
      const cmpData = JSON.parse(cmpRes.stdout) as { count: number; sheetPath: string; items: Array<{ label: string; durationMs: number }> };
      expect(cmpData.count).toBe(3);
      expect(existsSync(cmpData.sheetPath)).toBe(true);
      const pngBytes = readFileSync(cmpData.sheetPath);
      expect(pngBytes.subarray(0, 4).toString("hex")).toBe("89504e47");
      expect(cmpData.items.map((i) => i.label)).toEqual(["default", "thin_snap", "frozen_lake"]);

      // 4) render --layers <subBusId>（特定サブバスの中身を Layers Sheet 化）
      const busGraph = join(tmp, "nested-bus.se.json");
      writeFileSync(
        busGraph,
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
            nodes: {
              a: { type: "phys.modal", material: "ice", freq: 1800, decay: 0.08, seed: 1 },
              b: { type: "phys.modal", material: "stone", freq: 650, decay: 0.08, seed: 2 },
              subBus: { type: "mix.layers", in1: "a", gain1: -2, in2: "b", gain2: -4, offset2: 0.04 },
              c: { type: "phys.membrane", freq: 90, decay: 0.1, seed: 3 },
              mainMix: { type: "mix.layers", in1: "subBus", gain1: 0, in2: "c", gain2: -6, offset2: 0.02 },
              lim: { type: "dyn.limiter", in: "mainMix", ceiling: -1.5, fadeOut: 0.04 },
              out: { type: "output.wav", in: "lim" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
      const busOut = join(tmp, "bus-out");
      const busRes = runCli(["render", busGraph, "--layers", "subBus", "--out", busOut, "--strict"]);
      expect(busRes.status, busRes.stderr).toBe(0);
      expect(existsSync(join(busOut, "nested-bus.layers.subBus.sheet.png"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
