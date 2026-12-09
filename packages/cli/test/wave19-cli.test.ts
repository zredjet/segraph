import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");

function runCli(args: string[], cwd = root) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd,
    encoding: "utf8",
  });
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("Wave 19 CLI: --zoom・variants 尺上書き・全コマンド --all-variants 一貫対応", () => {
  it("render --all-variants がデフォルト＋全バリアントを尺違いで出力し、--zoom --layers で拡大シートを生成する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w19-render-"));
    try {
      const outDir1 = join(tmp, "run1");
      const outDir2 = join(tmp, "run2");
      const args = [
        "render",
        "examples/filter-dispersion.se.json",
        "--all-variants",
        "--layers",
        "--zoom",
        "0:0.25",
        "--strict",
      ];
      const r1 = runCli([...args, "--out", outDir1]);
      const r2 = runCli([...args, "--out", outDir2]);
      expect(r1.status, `${r1.stderr}\n${r1.stdout}`).toBe(0);
      expect(r2.status, `${r2.stderr}\n${r2.stdout}`).toBe(0);

      // デフォルト＋2 バリアントすべてが 1 回の実行で出力される
      const defWav = join(outDir1, "filter-dispersion.wav");
      const thinWav = join(outDir1, "filter-dispersion-thin_snap.wav");
      const lakeWav = join(outDir1, "filter-dispersion-frozen_lake.wav");
      expect(existsSync(defWav)).toBe(true);
      expect(existsSync(thinWav)).toBe(true);
      expect(existsSync(lakeWav)).toBe(true);

      // variants.<name>.audio.duration に従って実際の WAV 長が変わっている（0.58s < 0.92s < 1.35s）
      const defLen = readFileSync(defWav).length;
      const thinLen = readFileSync(thinWav).length;
      const lakeLen = readFileSync(lakeWav).length;
      expect(thinLen).toBeLessThan(defLen);
      expect(defLen).toBeLessThan(lakeLen);
      expect(thinLen).toBe(44 + Math.round(0.58 * 48000) * 4);
      expect(lakeLen).toBe(44 + Math.round(1.35 * 48000) * 4);

      // --zoom シートと --zoom --layers シートが出力され、完全決定的である
      const zSheet1 = join(outDir1, "filter-dispersion.zoom.sheet.png");
      const zSheet2 = join(outDir2, "filter-dispersion.zoom.sheet.png");
      const zLayers1 = join(outDir1, "filter-dispersion.zoom.layers.sheet.png");
      expect(existsSync(zSheet1)).toBe(true);
      expect(existsSync(zLayers1)).toBe(true);
      expect(sha256(zSheet1)).toBe(sha256(zSheet2));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preview / score / audit が --all-variants（デフォルト含む）を一貫して展開し、特定バリアントのみの警告も捕捉する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w19-variants-"));
    try {
      // 1) preview --all-variants で 3 種（default + thin_snap + frozen_lake）が 1 枚の HTML に展開される
      const htmlPath = join(tmp, "board.html");
      const rPrev = runCli([
        "preview",
        "examples/filter-dispersion.se.json",
        "--all-variants",
        "--out",
        htmlPath,
      ]);
      expect(rPrev.status, `${rPrev.stderr}\n${rPrev.stdout}`).toBe(0);
      const html = readFileSync(htmlPath, "utf8");
      expect(html).toContain('"id":"filter-dispersion"');
      expect(html).toContain('"id":"filter-dispersion-thin_snap"');
      expect(html).toContain('"id":"filter-dispersion-frozen_lake"');
      expect(html).toContain('"durationMs":580');
      expect(html).toContain('"durationMs":1350');

      // 2) score --all-variants --json で 3 件すべて採点される
      const rScore = runCli([
        "score",
        "examples/filter-dispersion.se.json",
        "--all-variants",
        "--min-score",
        "85",
        "--json",
      ]);
      expect(rScore.status, `${rScore.stderr}\n${rScore.stdout}`).toBe(0);
      const scoreJson = JSON.parse(rScore.stdout) as {
        ok: boolean;
        results: { variant?: string; score: number }[];
      };
      expect(scoreJson.ok).toBe(true);
      expect(scoreJson.results.length).toBe(3);
      expect(scoreJson.results.map((r) => r.variant ?? "default")).toEqual(["default", "thin_snap", "frozen_lake"]);

      // 3) 特定バリアント（clip_bad）だけ W_CLIPPING が出るグラフで audit / score --all-variants が確実に検知する
      const badVarGraph = join(tmp, "clip-variant.se.json");
      writeFileSync(
        badVarGraph,
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
            params: {
              driveDb: { type: "number", value: -4, min: -12, max: 14 },
            },
            variants: {
              clean_ok: { audio: { duration: 0.25 }, driveDb: -6 },
              clip_bad: { driveDb: 12 },
            },
            nodes: {
              osc: { type: "osc.basic", wave: "triangle", freq: 440, gain: "$driveDb" },
              env: { type: "env.decay", in: "osc", attack: 0.004, decay: 0.16, curve: 2.0 },
              out: { type: "output.wav", in: "env" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      // デフォルトのみ audit --strict なら通る
      const rAuditDefault = runCli(["audit", badVarGraph, "--strict", "--json"]);
      expect(rAuditDefault.status, rAuditDefault.stdout).toBe(0);

      // --all-variants なら clip_bad の W_CLIPPING を確実に捕捉して失敗する
      const rAuditAll = runCli(["audit", badVarGraph, "--all-variants", "--strict", "--json"]);
      expect(rAuditAll.status).toBe(1);
      const auditJson = JSON.parse(rAuditAll.stdout) as {
        ok: boolean;
        total: number;
        entries: { id: string; variant?: string; ok: boolean; warnings: string[] }[];
      };
      expect(auditJson.ok).toBe(false);
      expect(auditJson.total).toBe(3);
      const badEntry = auditJson.entries.find((e) => e.variant === "clip_bad");
      expect(badEntry).toBeDefined();
      expect(badEntry!.ok).toBe(false);
      expect(badEntry!.warnings).toContain("W_CLIPPING");

      // score --all-variants でも clip_bad の低スコア＆警告が報告される
      const rScoreBad = runCli(["score", badVarGraph, "--all-variants", "--min-score", "90", "--json"]);
      expect(rScoreBad.status).toBe(1);
      const scoreBadJson = JSON.parse(rScoreBad.stdout) as {
        ok: boolean;
        results: { variant?: string; ok: boolean; warnings: string[] }[];
      };
      const badScoreEntry = scoreBadJson.results.find((r) => r.variant === "clip_bad");
      expect(badScoreEntry?.warnings).toContain("W_CLIPPING");
      expect(badScoreEntry?.ok).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
