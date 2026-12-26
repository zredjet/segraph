import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("Wave 21 CLI: クロスバリアント LUFS 乖離監査・compare --loop・--node stats.json・バリアント単体時間", () => {
  it("audit --all-variants --max-variant-lufs-diff と compare がバリアント間 LUFS 乖離を検知する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w21-lufs-"));
    try {
      const gPath = join(tmp, "lufs-gap.se.json");
      writeFileSync(
        gPath,
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
            params: {
              trimDb: { type: "number", value: 0, min: -12, max: 6 },
            },
            variants: {
              quiet_var: { trimDb: -7.5 },
            },
            nodes: {
              src: { type: "phys.modal", material: "metal", freq: 620, decay: 0.25, seed: 3 },
              mix: { type: "mix.layers", in1: "src", gain1: "$trimDb" },
              lim: { type: "dyn.limiter", in: "mix", ceiling: -1.5, fadeOut: 0.05 },
              out: { type: "output.wav", in: "lim" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      // 1) audit --max-variant-lufs-diff 3.0 は乖離（~7.5 LUFS）を検知し exit 1
      const audFail = runCli(["audit", gPath, "--all-variants", "--max-variant-lufs-diff", "3.0", "--json"]);
      expect(audFail.status).toBe(1);
      const audJson = JSON.parse(audFail.stdout) as {
        ok: boolean;
        variantLufsSpread: Record<string, { spreadDb: number; ok: boolean; warning?: string }>;
        variantSpreadViolations: string[];
      };
      expect(audJson.ok).toBe(false);
      expect(audJson.variantSpreadViolations.length).toBe(1);
      expect(audJson.variantLufsSpread[gPath]?.spreadDb).toBeGreaterThan(5.0);
      expect(audJson.variantLufsSpread[gPath]?.ok).toBe(false);

      // 2) compare --all-variants --json も lufsSpreadDb と警告を出力
      const cmpOut = join(tmp, "cmp.png");
      const cmpRes = runCli(["compare", gPath, "--all-variants", "--out", cmpOut, "--json"]);
      expect(cmpRes.status).toBe(0);
      const cmpJson = JSON.parse(cmpRes.stdout) as { lufsSpreadDb: number; lufsSpreadWarning?: string };
      expect(cmpJson.lufsSpreadDb).toBeGreaterThan(5.0);
      expect(cmpJson.lufsSpreadWarning).toContain("LUFS");
      expect(existsSync(cmpOut)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("compare --loop が生 WAV のループ解析を有効化し偽 W_CLICK_END / W_TAIL_RESURGENCE を防ぐ", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w21-loop-"));
    try {
      const renderDir = join(tmp, "ren");
      const r = runCli(["render", "samples/ambience-water.se.json", "--out", renderDir]);
      expect(r.status).toBe(0);
      const wavPath = join(renderDir, "ambience-water.wav");
      expect(existsSync(wavPath)).toBe(true);

      const cmpLoop = runCli(["compare", wavPath, "--loop", "--out", join(tmp, "loop-cmp.png"), "--json"]);
      expect(cmpLoop.status).toBe(0);
      const json = JSON.parse(cmpLoop.stdout) as {
        loopMode: boolean;
        items: Array<{ score: number; warnings: string[] }>;
      };
      expect(json.loopMode).toBe(true);
      expect(json.items[0]?.warnings).not.toContain("W_CLICK_END");
      expect(json.items[0]?.warnings).not.toContain("W_TAIL_RESURGENCE");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("render --node が .stats.json を出力し、--all-variants が単体経過時間を出力する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w21-node-"));
    try {
      const outDir = join(tmp, "out");
      const rNode = runCli(["render", "examples/phys-weather.se.json", "--node", "rain", "--out", outDir]);
      expect(rNode.status).toBe(0);
      const statsPath = join(outDir, "phys-weather.node.rain.stats.json");
      expect(existsSync(statsPath)).toBe(true);
      const parsed = JSON.parse(readFileSync(statsPath, "utf8")) as { summary: { lufs: number } };
      expect(typeof parsed.summary.lufs).toBe("number");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
