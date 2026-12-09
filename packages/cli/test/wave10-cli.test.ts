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

describe("segraph CLI Wave 10 機能改善テスト（analyze --suggest/--init・Unity C# / Unreal 書き出し・build --jobs 並列）", () => {
  it("segraph analyze --suggest --init が類似サンプル Top 3 を返し、生成されたスターターが --strict を通過する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-analyze-init-"));
    try {
      const initGraph = join(tmp, "starter-clone.se.json");
      const res = runCli([
        "analyze",
        "examples/assets/impact-sample.wav",
        "--suggest",
        "--samples-dir",
        "samples",
        "--init",
        initGraph,
        "--json",
      ]);
      expect(res.status, `${res.stderr}\n${res.stdout}`).toBe(0);
      const data = JSON.parse(res.stdout) as {
        suggestions: { file: string; similarity: number; reasons: string[] }[];
        generatedGraphPath: string;
      };
      expect(data.suggestions.length).toBe(3);
      expect(data.suggestions[0]!.similarity).toBeGreaterThanOrEqual(data.suggestions[1]!.similarity);
      expect(existsSync(initGraph)).toBe(true);

      const ren = runCli(["render", initGraph, "--out", join(tmp, "rendered"), "--strict"]);
      expect(ren.status, `${ren.stderr}\n${ren.stdout}`).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph render --export --format unity --codegen cs と --format unreal が Unity C# / Unreal DataTable CSV を生成する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-engine-export-"));
    try {
      const unityOut = join(tmp, "unity");
      const rUnity = runCli([
        "render",
        "examples/phys-bowed.se.json",
        "examples/phys-pneumatic.se.json",
        "--export",
        "--format",
        "unity",
        "--codegen",
        "cs",
        "--variations",
        "2",
        "--codec",
        "wav",
        "--out",
        unityOut,
      ]);
      expect(rUnity.status, `${rUnity.stderr}\n${rUnity.stdout}`).toBe(0);
      expect(existsSync(join(unityOut, "SeGraphAudioBank.asset.json"))).toBe(true);
      expect(existsSync(join(unityOut, "segraph-unity-manifest.json"))).toBe(true);
      const csPath = join(unityOut, "SeCatalog.cs");
      expect(existsSync(csPath)).toBe(true);
      const csText = readFileSync(csPath, "utf8");
      expect(csText).toContain("namespace SeGraph.Audio");
      expect(csText).toContain("public enum SeId");
      expect(csText).toContain("PhysBowed");
      expect(csText).toContain("PhysPneumatic");
      expect(csText).toContain("PickResourcePath");

      const unrealOut = join(tmp, "unreal");
      const rUnreal = runCli([
        "render",
        "examples/phys-fauna.se.json",
        "--export",
        "--format",
        "unreal",
        "--codec",
        "wav",
        "--out",
        unrealOut,
      ]);
      expect(rUnreal.status, `${rUnreal.stderr}\n${rUnreal.stdout}`).toBe(0);
      const csvPath = join(unrealOut, "segraph-unreal-datatable.csv");
      expect(existsSync(csvPath)).toBe(true);
      const csvText = readFileSync(csvPath, "utf8");
      expect(csvText).toContain("---,SoundId,Category,PrimaryFile,Variations,bLooping");
      expect(csvText).toContain("phys-fauna");
      expect(csvText).toContain("True");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph build --jobs 2 が並列ビルドを完走し、単スレッド (--jobs 1) と同一のマニフェスト＆C#カタログを出力する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-build-jobs-"));
    try {
      const out1 = join(tmp, "out-j1");
      const out2 = join(tmp, "out-j2");
      const makeConfig = (outDir: string, cacheDir: string) =>
        JSON.stringify(
          {
            version: 1,
            outDir,
            cacheDir,
            format: "unity",
            codegen: "cs",
            codec: "wav",
            inputs: [
              { path: join(root, "examples/ping.se.json"), category: "ui" },
              { path: join(root, "examples/phys-bowed.se.json"), category: "combat" },
              { path: join(root, "examples/phys-pneumatic.se.json"), category: "foley" },
              { path: join(root, "examples/space-plate.se.json"), category: "combat" },
            ],
          },
          null,
          2,
        );

      const cfg1 = join(tmp, "cfg1.json");
      const cfg2 = join(tmp, "cfg2.json");
      writeFileSync(cfg1, makeConfig(out1, join(tmp, "cache1")), "utf8");
      writeFileSync(cfg2, makeConfig(out2, join(tmp, "cache2")), "utf8");

      const b1 = runCli(["build", cfg1, "--no-cache", "--jobs", "1", "--strict"]);
      const b2 = runCli(["build", cfg2, "--no-cache", "--jobs", "2", "--strict"]);
      expect(b1.status, `${b1.stderr}\n${b1.stdout}`).toBe(0);
      expect(b2.status, `${b2.stderr}\n${b2.stdout}`).toBe(0);
      expect(b2.stdout).toContain("jobs=2");

      expect(readFileSync(join(out2, "segraph-unity-manifest.json"), "utf8")).toBe(
        readFileSync(join(out1, "segraph-unity-manifest.json"), "utf8"),
      );
      expect(readFileSync(join(out2, "SeCatalog.cs"), "utf8")).toBe(readFileSync(join(out1, "SeCatalog.cs"), "utf8"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
