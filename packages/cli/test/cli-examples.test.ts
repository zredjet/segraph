import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");

function runCli(args: string[]) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function parsePerFileElapsedMs(stdout: string): Map<string, number> {
  const map = new Map<string, number>();
  const re = /^rendered\s+(.+?)\s+->\s+.+\((\d+)ms\)\r?$/gm;
  for (const m of stdout.matchAll(re)) {
    const src = m[1]!.replaceAll("\\", "/");
    const base = src.split("/").pop() ?? src;
    map.set(base, Number(m[2]!));
  }
  return map;
}

describe("segraph CLI: examples/ 全件決定性・回帰基準", () => {
  it("全 examples/*.se.json が決定性・--strict 0 警告・回帰基準ハッシュを満たす", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-det-"));
    const expectedDir = join(root, "examples/expected");
    const updateExpected = process.env.UPDATE_EXPECTED === "1";
    if (updateExpected) mkdirSync(expectedDir, { recursive: true });

    try {
      const examplesDir = join(root, "examples");
      const files = readdirSync(examplesDir).filter((f) => f.endsWith(".se.json")).sort();
      const jobs = String(Math.max(1, Math.min(3, Math.floor(availableParallelism() / 4))));
      const dir1Root = join(tmp, "run1");
      const dir2Root = join(tmp, "run2");

      // 代表 1 件の起動＋検証＋描画＋PNG 書き出しの端到端レイテンシを確認
      const tSingle = performance.now();
      const rSingle = runCli(["render", "examples/ping.se.json", "--out", join(tmp, "single-ping"), "--strict"]);
      const singleElapsed = performance.now() - tSingle;
      expect(rSingle.status, `single ping stderr: ${rSingle.stderr}`).toBe(0);
      expect(singleElapsed, "ping.se.json E2E CLI render").toBeLessThan(2000);

      const r1 = runCli(["render", "examples", "--out", dir1Root, "--strict", "--jobs", jobs]);
      const r2 = runCli(["render", "examples", "--out", dir2Root, "--strict", "--jobs", jobs]);

      expect(r1.status, `examples run1 stderr: ${r1.stderr}\nstdout: ${r1.stdout}`).toBe(0);
      expect(r2.status, `examples run2 stderr: ${r2.stderr}\nstdout: ${r2.stdout}`).toBe(0);

      const elapsedByFile = parsePerFileElapsedMs(r1.stdout);
      expect(elapsedByFile.size, "全 examples の描画時間ログが出力されていること").toBe(files.length);

      for (const f of files) {
        const stem = f.replace(/\.se\.json$/, "");
        const dir1 = join(dir1Root, stem);
        const dir2 = join(dir2Root, stem);

        const elapsed = elapsedByFile.get(f);
        expect(elapsed, `${f} render elapsed missing from stdout`).toBeDefined();
        expect(elapsed!, `${f} render elapsed`).toBeLessThan(2000);

        const wavHash = sha256(join(dir1, `${stem}.wav`));
        const statsHash = sha256(join(dir1, `${stem}.stats.json`));
        const sheetHash = sha256(join(dir1, `${stem}.sheet.png`));
        expect(wavHash, `${stem}.wav determinism`).toBe(sha256(join(dir2, `${stem}.wav`)));
        expect(statsHash, `${stem}.stats.json determinism`).toBe(sha256(join(dir2, `${stem}.stats.json`)));
        expect(sheetHash, `${stem}.sheet.png determinism`).toBe(sha256(join(dir2, `${stem}.sheet.png`)));

        const baselinePath = join(expectedDir, `${stem}.hash.json`);
        if (updateExpected) {
          const statsObj = JSON.parse(readFileSync(join(dir1, `${stem}.stats.json`), "utf8")) as {
            summary: { peakDb: number; lufs: number; monoLossDb: number; phoneLossDb: number };
          };
          writeFileSync(
            baselinePath,
            `${JSON.stringify(
              {
                wavSha256: wavHash,
                peakDb: statsObj.summary.peakDb,
                lufs: statsObj.summary.lufs,
                monoLossDb: statsObj.summary.monoLossDb,
                phoneLossDb: statsObj.summary.phoneLossDb,
              },
              null,
              2,
            )}\n`,
            "utf8",
          );
        } else {
          expect(existsSync(baselinePath), `回帰基準 ${baselinePath} がありません（UPDATE_EXPECTED=1 pnpm test で生成）`).toBe(true);
          const expected = JSON.parse(readFileSync(baselinePath, "utf8")) as { wavSha256: string };
          expect(wavHash, `${stem}.wav regression hash`).toBe(expected.wavSha256);
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);
});
