import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createStereoBuffer, encodeWav } from "@segraph/core";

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

  it("analyze --suggest キャッシュがエスケープ済み audio.load 除外・破損キャッシュ復旧・兄弟ディレクトリ分離・--no-cache を守る", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-analyze-cache-"));
    try {
      const makeSineWav = (hz: number): Uint8Array => {
        const sr = 48000;
        const n = 9600;
        const buf = createStereoBuffer(n);
        for (let i = 0; i < n; i++) {
          const env = Math.sin((Math.PI * i) / n);
          const v = Math.sin((2 * Math.PI * hz * i) / sr) * 0.6 * env;
          buf.left[i] = v;
          buf.right[i] = v;
        }
        return encodeWav(buf, sr, 2, 16);
      };

      const refWav = join(tmp, "ref-440.wav");
      writeFileSync(refWav, makeSineWav(440));

      // 1) Unicode エスケープされた "audio\u002eload" はキャッシュされず WAV 差し替えが即反映される
      const extDir = join(tmp, "ext-samples");
      mkdirSync(extDir, { recursive: true });
      const extWav = join(extDir, "clip.wav");
      writeFileSync(extWav, makeSineWav(440));
      writeFileSync(
        join(extDir, "ext.se.json"),
        '{"version":1,"audio":{"duration":0.2,"sampleRate":48000,"channels":2,"loop":false},"nodes":{"src":{"type":"audio\\u002eload","file":"clip.wav"},"out":{"type":"output.wav","in":"src"}}}',
        "utf8",
      );

      const rExt1 = runCli(["analyze", refWav, "--suggest", "--samples-dir", extDir, "--jobs", "1", "--json"]);
      expect(rExt1.status, rExt1.stderr).toBe(0);
      const sim1 = (JSON.parse(rExt1.stdout) as { suggestions: { similarity: number }[] }).suggestions[0]!.similarity;
      expect(sim1).toBeGreaterThanOrEqual(90);

      // 参照 WAV を 8kHz へ差し替えて再実行（グラフ文字列は不変だがキャッシュされないので類似度が低下する）
      writeFileSync(extWav, makeSineWav(8000));
      const rExt2 = runCli(["analyze", refWav, "--suggest", "--samples-dir", extDir, "--jobs", "1", "--json"]);
      expect(rExt2.status, rExt2.stderr).toBe(0);
      const sim2 = (JSON.parse(rExt2.stdout) as { suggestions: { similarity: number }[] }).suggestions[0]!.similarity;
      expect(sim2).toBeLessThan(sim1 - 10);

      // 2) 兄弟サンプルディレクトリ同士でキャッシュが衝突せず、破損キャッシュから安全に復旧する
      const dirA = join(tmp, "samples-a");
      const dirB = join(tmp, "samples-b");
      mkdirSync(dirA, { recursive: true });
      mkdirSync(dirB, { recursive: true });
      const graph440 = JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: { osc: { type: "osc.basic", wave: "sine", freq: 440, gain: -6 }, out: { type: "output.wav", in: "osc" } },
      });
      const graph6000 = JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: { osc: { type: "osc.basic", wave: "sine", freq: 6000, gain: -6 }, out: { type: "output.wav", in: "osc" } },
      });
      writeFileSync(join(dirA, "tone.se.json"), graph440, "utf8");
      writeFileSync(join(dirB, "tone.se.json"), graph6000, "utf8");

      const rA = runCli(["analyze", refWav, "--suggest", "--samples-dir", dirA, "--jobs", "1", "--json"]);
      const rB = runCli(["analyze", refWav, "--suggest", "--samples-dir", dirB, "--jobs", "1", "--json"]);
      expect(rA.status, rA.stderr).toBe(0);
      expect(rB.status, rB.stderr).toBe(0);
      const simA = (JSON.parse(rA.stdout) as { suggestions: { similarity: number }[] }).suggestions[0]!.similarity;
      const simB = (JSON.parse(rB.stdout) as { suggestions: { similarity: number }[] }).suggestions[0]!.similarity;
      expect(simA).toBeGreaterThan(simB + 15);

      // 兄弟ディレクトリごとに独立キャッシュファイルが作られていること
      const cacheDir = join(tmp, ".segraph-cache");
      const cacheFiles = readdirSync(cacheDir).filter((f) => f.startsWith("sample-signatures-") && f.endsWith(".json"));
      expect(cacheFiles.length).toBeGreaterThanOrEqual(2);

      // キャッシュエントリを破損（signature: {}）させてもクラッシュせず再計算で復旧すること
      const dirAKey = createHash("sha256").update(resolve(dirA)).digest("hex").slice(0, 12);
      const dirACachePath = join(cacheDir, `sample-signatures-${dirAKey}.json`);
      const origCache = JSON.parse(readFileSync(dirACachePath, "utf8")) as {
        version: number;
        engineFingerprint: string;
        entries: Record<string, unknown>;
      };
      origCache.entries["tone.se.json"] = {
        sha256: createHash("sha256").update(graph440).digest("hex"),
        signature: {},
      };
      writeFileSync(dirACachePath, JSON.stringify(origCache), "utf8");

      const rRecovered = runCli(["analyze", refWav, "--suggest", "--samples-dir", dirA, "--jobs", "1", "--json"]);
      expect(rRecovered.status, rRecovered.stderr).toBe(0);
      const simRec = (JSON.parse(rRecovered.stdout) as { suggestions: { similarity: number }[] }).suggestions[0]!.similarity;
      expect(simRec).toBe(simA);

      // 3) --no-cache はキャッシュファイルを作成せず動作する
      const noCacheDir = join(tmp, "samples-nocache");
      mkdirSync(noCacheDir, { recursive: true });
      writeFileSync(join(noCacheDir, "tone.se.json"), graph440, "utf8");
      const noCacheKey = createHash("sha256").update(resolve(noCacheDir)).digest("hex").slice(0, 12);
      const noCachePath = join(cacheDir, `sample-signatures-${noCacheKey}.json`);
      const rNoCache = runCli(["analyze", refWav, "--suggest", "--samples-dir", noCacheDir, "--no-cache", "--jobs", "1", "--json"]);
      expect(rNoCache.status, rNoCache.stderr).toBe(0);
      expect(existsSync(noCachePath)).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
