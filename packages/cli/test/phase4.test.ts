import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { setGraphParamValue } from "@segraph/core";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");

const MAX_CLI_BUFFER_BYTES = 32 * 1024 * 1024;

function runCliAsync(args: string[], cwd = root): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (res: { status: number; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      resolvePromise(res);
    };
    const child = spawn(process.execPath, [cliBin, ...args], {
      cwd,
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

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe.concurrent("Phase 4: ゲーム連携・圧縮出力・ビルド・品質ゲート", () => {
  it("output.wav / output.ogg / output.mp3 が有効ヘッダかつバイト単位で完全に決定的である", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-p4-codec-"));
    try {
      const dir1 = join(tmp, "run1");
      const dir2 = join(tmp, "run2");
      const [r1, r2] = await Promise.all([
        runCliAsync(["render", "examples/export-formats.se.json", "--out", dir1, "--strict"]),
        runCliAsync(["render", "examples/export-formats.se.json", "--out", dir2, "--strict"]),
      ]);
      expect(r1.status, `${r1.stderr}\n${r1.stdout}`).toBe(0);
      expect(r2.status, `${r2.stderr}\n${r2.stdout}`).toBe(0);

      const wav1 = readFileSync(join(dir1, "export-formats.wav"));
      const ogg1 = readFileSync(join(dir1, "export-formats.ogg"));
      const mp31 = readFileSync(join(dir1, "export-formats.mp3"));
      expect(wav1.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(ogg1.subarray(0, 4).toString("ascii")).toBe("OggS");
      expect(mp31.length).toBeGreaterThan(200);
      // OGG / MP3 は非圧縮 WAV より小さい
      expect(ogg1.length).toBeLessThan(wav1.length);
      expect(mp31.length).toBeLessThan(wav1.length);

      // バイト単位完全決定性
      expect(sha256(join(dir1, "export-formats.wav"))).toBe(sha256(join(dir2, "export-formats.wav")));
      expect(sha256(join(dir1, "export-formats.ogg"))).toBe(sha256(join(dir2, "export-formats.ogg")));
      expect(sha256(join(dir1, "export-formats.mp3"))).toBe(sha256(join(dir2, "export-formats.mp3")));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("variants（--all-variants）・--variations N・--normalize・Godot 4 / Howler 書き出し＆カタログ生成が動作する", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-p4-export-"));
    try {
      const godotDir = join(tmp, "godot");
      const howlerDir = join(tmp, "howler");
      const [rGodot, rHowler] = await Promise.all([
        runCliAsync([
          "render",
          "examples/export-formats.se.json",
          "--all-variants",
          "--variations",
          "3",
          "--normalize",
          "-15",
          "--codec",
          "ogg",
          "--export",
          "--format",
          "godot",
          "--codegen",
          "gd",
          "--godot-prefix",
          "res://sfx",
          "--out",
          godotDir,
          "--strict",
        ]),
        runCliAsync([
          "render",
          "samples/ui-fire.se.json",
          "samples/impact-metal.se.json",
          "--export",
          "--format",
          "howler",
          "--codec",
          "mp3",
          "--codegen",
          "ts",
          "--out",
          howlerDir,
        ]),
      ]);
      expect(rGodot.status, `${rGodot.stderr}\n${rGodot.stdout}`).toBe(0);
      expect(existsSync(join(godotDir, "export-formats-small_01.ogg"))).toBe(true);
      expect(existsSync(join(godotDir, "export-formats-small_03.ogg"))).toBe(true);
      expect(existsSync(join(godotDir, "export-formats-heavy_01.ogg"))).toBe(true);
      // バリエーション間で異なる音声が生成される（マシンガン防止）
      expect(sha256(join(godotDir, "export-formats-small_01.ogg"))).not.toBe(
        sha256(join(godotDir, "export-formats-small_02.ogg")),
      );

      // Godot 4 AudioStreamRandomizer (.tres) と GDScript カタログ
      const tres = readFileSync(join(godotDir, "export-formats-small.tres"), "utf8");
      expect(tres).toContain('type="AudioStreamRandomizer"');
      expect(tres).toContain('type="AudioStreamOggVorbis"');
      expect(tres).toContain('path="res://sfx/export-formats-small_01.ogg"');
      expect(tres).toContain("streams_count = 3");

      const gd = readFileSync(join(godotDir, "se_catalog.gd"), "utf8");
      expect(gd).toContain("class_name SeCatalog");
      expect(gd).toContain("EXPORT_FORMATS_SMALL");
      expect(gd).toContain("res://sfx/export-formats-small.tres");

      // Howler 書き出し + --codegen ts
      expect(rHowler.status, `${rHowler.stderr}\n${rHowler.stdout}`).toBe(0);
      const howlerManifest = JSON.parse(readFileSync(join(howlerDir, "howler-manifest.json"), "utf8")) as {
        sounds: Record<string, { src: string[] }>;
      };
      expect(howlerManifest.sounds["ui-fire"]?.src).toEqual(["ui-fire.mp3"]);
      const tsCat = readFileSync(join(howlerDir, "se-catalog.ts"), "utf8");
      expect(tsCat).toContain("export type SeId");
      expect(tsCat).toContain("export class SePlayer");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph pack が Audio Sprite と Howler 互換スプライト定義 JSON を生成する", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-p4-pack-"));
    try {
      const rPack = await runCliAsync([
        "pack",
        "samples/ui-fire.se.json",
        "samples/impact-wood.se.json",
        "samples/impact-metal.se.json",
        "--out",
        tmp,
        "--name",
        "game-ui",
        "--codec",
        "all",
        "--gap",
        "50",
        "--normalize",
        "-15",
        "--strict",
      ]);
      expect(rPack.status, `${rPack.stderr}\n${rPack.stdout}`).toBe(0);
      expect(existsSync(join(tmp, "game-ui.ogg"))).toBe(true);
      expect(existsSync(join(tmp, "game-ui.mp3"))).toBe(true);
      expect(existsSync(join(tmp, "game-ui.wav"))).toBe(true);

      const spriteJson = JSON.parse(readFileSync(join(tmp, "game-ui.sprite.json"), "utf8")) as {
        src: string[];
        sprite: Record<string, [number, number, boolean]>;
      };
      expect(spriteJson.src).toEqual(["game-ui.ogg", "game-ui.mp3", "game-ui.wav"]);
      const s1 = spriteJson.sprite["impact-metal"]!;
      const s2 = spriteJson.sprite["impact-wood"]!;
      const s3 = spriteJson.sprite["ui-fire"]!;
      expect(s1[0]).toBe(0);
      expect(s2[0]).toBeGreaterThanOrEqual(s1[0] + s1[1] + 45);
      expect(s3[0]).toBeGreaterThanOrEqual(s2[0] + s2[1] + 45);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph build がキャッシュ・LUFS 統一・GUI(CST)編集後の差分再書き出し・予算ガードを通す", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-p4-build-"));
    try {
      const demoCopy = join(tmp, "demo");
      cpSync(join(root, "demo"), demoCopy, { recursive: true });
      // キャッシュ・生成物をクリーンにして初回ビルドをテスト
      rmSync(join(demoCopy, "generated"), { recursive: true, force: true });
      rmSync(join(demoCopy, ".segraph-cache"), { recursive: true, force: true });

      const cfgPath = join(demoCopy, "segraph.config.json");
      const r1 = await runCliAsync(["build", cfgPath, "--strict"]);
      expect(r1.status, `${r1.stderr}\n${r1.stdout}`).toBe(0);
      expect(r1.stdout).toContain("6 rendered, 0 cached");
      expect(existsSync(join(demoCopy, "generated/se-catalog.ts"))).toBe(true);

      const slashBeforeHash = sha256(join(demoCopy, "generated/slash_01.ogg"));

      // 2 回目は全件キャッシュヒット
      const r2 = await runCliAsync(["build", cfgPath, "--strict"]);
      expect(r2.status, `${r2.stderr}\n${r2.stdout}`).toBe(0);
      expect(r2.stdout).toContain("0 rendered, 6 cached");

      // 人間が GUI（CST 最小差分）で slash.se.json の flame パラメータを編集 → 再ビルドで slash のみ更新
      const slashPath = join(demoCopy, "se/slash.se.json");
      const edited = setGraphParamValue(readFileSync(slashPath, "utf8"), "flame", 0.25);
      writeFileSync(slashPath, edited, "utf8");

      const r3 = await runCliAsync(["build", cfgPath, "--strict"]);
      expect(r3.status, `${r3.stderr}\n${r3.stdout}`).toBe(0);
      expect(r3.stdout).toContain("1 rendered, 5 cached");
      expect(sha256(join(demoCopy, "generated/slash_01.ogg"))).not.toBe(slashBeforeHash);

      // 予算ガード（極端に小さい maxFileBytes で E_BUDGET 失敗すること）
      const tightCfg = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
      tightCfg.budget = { maxFileBytes: 100 };
      const tightPath = join(demoCopy, "segraph-tight.config.json");
      writeFileSync(tightPath, JSON.stringify(tightCfg, null, 2), "utf8");
      const rTight = await runCliAsync(["build", tightPath]);
      expect(rTight.status).toBe(1);
      expect(rTight.stderr).toContain("E_BUDGET");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph score / audit / fix / preview（fxgraph 同期含む）が正常に動作する", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-p4-tools-"));
    try {
      const brokenPath = join(tmp, "broken.se.json");
      writeFileSync(
        brokenPath,
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
            nodes: {
              osc: { type: "osc.basic", wave: "saw", freq: 440, gain: 9 },
              mix: { type: "mix.layers", in1: "osc", gain1: 0, offset1: 0.04 },
              out: { type: "output.wav", in: "mix", bitDepth: "16" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
      const fxMockPath = join(tmp, "slash.fx.json");
      writeFileSync(
        fxMockPath,
        JSON.stringify({ canvas: { fps: 24, frames: 18 }, events: { hit: 4, peak: 8 } }),
        "utf8",
      );
      const htmlPath = join(tmp, "board.html");

      const [rScore, rAudit, rFix, rPrev] = await Promise.all([
        runCliAsync(["score", "samples/impact-glass.se.json", "samples/ambience-water.se.json", "--min-score", "90", "--json"]),
        runCliAsync(["audit", "demo/segraph.config.json", "--strict", "--json"]),
        runCliAsync(["fix", brokenPath, "--json"]),
        runCliAsync(["preview", "samples/slash-fire.se.json", "samples/ui-fire.se.json", "--out", htmlPath, "--fx", fxMockPath]),
      ]);

      // score
      expect(rScore.status, rScore.stderr).toBe(0);
      const scoreJson = JSON.parse(rScore.stdout) as { ok: boolean; results: { score: number }[] };
      expect(scoreJson.ok).toBe(true);
      expect(scoreJson.results.every((r) => r.score >= 95)).toBe(true);

      // audit（config 指定）
      expect(rAudit.status, rAudit.stderr).toBe(0);
      const auditJson = JSON.parse(rAudit.stdout) as { ok: boolean; total: number; passed: number };
      expect(auditJson.ok).toBe(true);
      expect(auditJson.passed).toBe(6);

      // fix
      expect(rFix.status, rFix.stderr).toBe(0);
      const fixJson = JSON.parse(rFix.stdout) as { results: { changed: boolean; warningsBefore: string[]; warningsAfter: string[] }[] };
      expect(fixJson.results[0]!.changed).toBe(true);
      expect(fixJson.results[0]!.warningsBefore.length).toBeGreaterThan(0);
      expect(fixJson.results[0]!.warningsAfter.length).toBe(0);
      // 修復後 --strict で通過する
      const rStrictAfterFix = await runCliAsync(["render", brokenPath, "--out", join(tmp, "fixed-out"), "--strict"]);
      expect(rStrictAfterFix.status, `${rStrictAfterFix.stderr}\n${rStrictAfterFix.stdout}`).toBe(0);

      // preview（fxgraph タイムライン同期・外部 URL ゼロ）
      expect(rPrev.status, rPrev.stderr).toBe(0);
      const html = readFileSync(htmlPath, "utf8");
      expect(html).toContain("SEGRAPH SOUNDBOARD");
      expect(html).toContain("slash.fx.json");
      expect(html).not.toMatch(/https?:\/\//i);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
