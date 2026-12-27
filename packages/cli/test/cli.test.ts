import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NODE_LIST, decodeWav, validateText, type AudioFileLoadResult } from "@segraph/core";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");

function runCli(args: string[]) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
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

  it("全 examples/*.se.json が決定性・--strict 0 警告・回帰基準ハッシュを満たす", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-det-"));
    const expectedDir = join(root, "examples/expected");
    const updateExpected = process.env.UPDATE_EXPECTED === "1";
    if (updateExpected) mkdirSync(expectedDir, { recursive: true });

    try {
      const examplesDir = join(root, "examples");
      const files = readdirSync(examplesDir).filter((f) => f.endsWith(".se.json")).sort();

      for (const f of files) {
        const stem = f.replace(/\.se\.json$/, "");
        const dir1 = join(tmp, stem, "run1");
        const dir2 = join(tmp, stem, "run2");

        const t0 = performance.now();
        const r1 = runCli(["render", `examples/${f}`, "--out", dir1, "--strict"]);
        const elapsed = performance.now() - t0;
        const r2 = runCli(["render", `examples/${f}`, "--out", dir2, "--strict"]);

        expect(r1.status, `${f} run1 stderr: ${r1.stderr}\nstdout: ${r1.stdout}`).toBe(0);
        expect(r2.status, `${f} run2 stderr: ${r2.stderr}`).toBe(0);
        expect(elapsed, `${f} render elapsed`).toBeLessThan(2000);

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

  it("segraph new / analyze / diff コマンドが正常に動作する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-cmds-"));
    try {
      // new 全テンプレート + 検証
      for (const tpl of [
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
      ] as const) {
        const dst = join(tmp, `tpl-${tpl}.se.json`);
        const rNew = runCli(["new", dst, "--template", tpl]);
        expect(rNew.status, rNew.stderr).toBe(0);
        const rVal = runCli(["validate", dst]);
        expect(rVal.status, rVal.stdout).toBe(0);
        const rRen = runCli(["render", dst, "--out", join(tmp, `out-${tpl}`), "--strict"]);
        expect(rRen.status, `${tpl}: ${rRen.stdout}\n${rRen.stderr}`).toBe(0);
      }

      // new --from
      const cloned = join(tmp, "cloned.se.json");
      expect(runCli(["new", cloned, "--from", "examples/ping.se.json"]).status).toBe(0);
      expect(runCli(["validate", cloned]).status).toBe(0);

      // analyze
      const analyzeOut = join(tmp, "analyze");
      const rAna = runCli(["analyze", "examples/assets/voice-sample.wav", "--out", analyzeOut, "--json"]);
      expect(rAna.status, rAna.stderr).toBe(0);
      const anaJson = JSON.parse(rAna.stdout) as { resonantPeaks: unknown[]; transients: unknown[] };
      expect(anaJson.resonantPeaks.length).toBeGreaterThan(0);
      expect(existsSync(join(analyzeOut, "voice-sample.analyze.sheet.png"))).toBe(true);

      // diff
      const diffOut = join(tmp, "diff");
      const rDiff = runCli(["diff", "examples/explosion.se.json", "examples/recipe-explosion.se.json", "--out", diffOut, "--json"]);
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

  it("全 samples/*.se.json（110 種）が検証 0 件・--strict 0 警告・決定性・ループシーム検査を満たす", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-samples-"));
    try {
      const samplesDir = join(root, "samples");
      const files = readdirSync(samplesDir).filter((f) => f.endsWith(".se.json")).sort();
      expect(files.length).toBeGreaterThanOrEqual(110);

      let loopCount = 0;
      for (const f of files) {
        const text = readFileSync(join(samplesDir, f), "utf8");
        const v = validateText(text);
        expect(v.issues, `samples/${f} validate issues: ${JSON.stringify(v.issues)}`).toEqual([]);

        const stem = f.replace(/\.se\.json$/, "");
        const dir1 = join(tmp, stem, "run1");
        const dir2 = join(tmp, stem, "run2");
        const r1 = runCli(["render", `samples/${f}`, "--out", dir1, "--strict"]);
        const r2 = runCli(["render", `samples/${f}`, "--out", dir2, "--strict"]);
        expect(r1.status, `samples/${f} run1: ${r1.stderr}\n${r1.stdout}`).toBe(0);
        expect(r2.status, `samples/${f} run2: ${r2.stderr}`).toBe(0);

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
          loopCount++;
          expect(statsObj.loopSeam).not.toBeNull();
          expect(statsObj.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
          expect(statsObj.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
        }
      }
      expect(loopCount).toBeGreaterThanOrEqual(3);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 120_000);
});
