import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { validateText } from "@segraph/core";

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

export function verifySamplesShard(shardIndex: number, shardCount: number): void {
  const tmp = mkdtempSync(join(tmpdir(), `segraph-samples-s${shardIndex}-`));
  try {
    const samplesDir = join(root, "samples");
    const allFiles = readdirSync(samplesDir).filter((f) => f.endsWith(".se.json")).sort();
    expect(allFiles.length).toBeGreaterThanOrEqual(110);
    const files = allFiles.filter((_, idx) => idx % shardCount === shardIndex);

    for (const f of files) {
      const text = readFileSync(join(samplesDir, f), "utf8");
      const v = validateText(text);
      expect(v.issues, `samples/${f} validate issues: ${JSON.stringify(v.issues)}`).toEqual([]);
    }

    const jobs = String(Math.max(1, Math.min(2, Math.floor(availableParallelism() / 6))));
    const relPaths = files.map((f) => `samples/${f}`);
    const dir1Root = join(tmp, "run1");
    const dir2Root = join(tmp, "run2");
    // 2 回目は逆順で実行し、プロセス内キャッシュ間の状態漏れがないことも同時検証する
    const r1 = runCli(["render", ...relPaths, "--out", dir1Root, "--strict", "--jobs", jobs]);
    const r2 = runCli(["render", ...[...relPaths].reverse(), "--out", dir2Root, "--strict", "--jobs", jobs]);
    expect(r1.status, `samples shard ${shardIndex} run1: ${r1.stderr}\n${r1.stdout}`).toBe(0);
    expect(r2.status, `samples shard ${shardIndex} run2: ${r2.stderr}\n${r2.stdout}`).toBe(0);

    for (const f of files) {
      const stem = f.replace(/\.se\.json$/, "");
      const dir1 = join(dir1Root, stem);
      const dir2 = join(dir2Root, stem);

      expect(sha256(join(dir1, `${stem}.wav`)), `${stem}.wav determinism`).toBe(sha256(join(dir2, `${stem}.wav`)));
      expect(sha256(join(dir1, `${stem}.stats.json`)), `${stem}.stats.json determinism`).toBe(
        sha256(join(dir2, `${stem}.stats.json`)),
      );
      expect(sha256(join(dir1, `${stem}.sheet.png`)), `${stem}.sheet.png determinism`).toBe(
        sha256(join(dir2, `${stem}.sheet.png`)),
      );

      const statsObj = JSON.parse(readFileSync(join(dir1, `${stem}.stats.json`), "utf8")) as {
        audio: { loop: boolean };
        loopSeam: { sampleJump: number; rmsDiffDb: number } | null;
        warnings: unknown[];
      };
      expect(statsObj.warnings).toEqual([]);
      if (statsObj.audio.loop) {
        expect(statsObj.loopSeam).not.toBeNull();
        expect(statsObj.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
        expect(statsObj.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
      }
    }
    if (shardIndex === 0) {
      let totalLoopCount = 0;
      for (const f of allFiles) {
        const parsed = JSON.parse(readFileSync(join(samplesDir, f), "utf8")) as { audio?: { loop?: boolean } };
        if (parsed.audio?.loop === true) totalLoopCount++;
      }
      expect(totalLoopCount).toBeGreaterThanOrEqual(3);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
