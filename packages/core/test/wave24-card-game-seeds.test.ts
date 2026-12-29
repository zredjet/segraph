import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeAudio, renderGraph, validateText } from "../src/index";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function renderStats(obj: unknown) {
  const v = validateText(JSON.stringify(obj));
  expect(v.issues.filter((i) => i.severity === "error"), `validate errors: ${JSON.stringify(v.issues)}`).toEqual([]);
  expect(v.graph).toBeDefined();
  const res = renderGraph(v.graph!);
  return analyzeAudio(res.buffer, res.stereoBeforeMono, v.graph!.audio);
}

describe("Wave 24: phys.card / phys.foil 多シード ループ継ぎ目検証", () => {
  it("ループ継ぎ目が多シード（slide-loop 50種・pack-drag-loop 50種・crinkle 50種）で W_LOOP_SEAM ゼロを満たす", () => {
    const checkLoopFile = (relPath: string, seeds: number) => {
      const raw = JSON.parse(readFileSync(resolve(repoRoot, relPath), "utf8")) as {
        params: { seed: { value: number } };
      };
      const fails: string[] = [];
      for (let s = 0; s < seeds; s++) {
        raw.params.seed.value = s;
        const stats = renderStats(raw);
        if (stats.warnings.some((w) => w.code === "W_LOOP_SEAM")) {
          fails.push(`seed=${s}(jump=${stats.loopSeam?.sampleJump.toFixed(4)},rms=${stats.loopSeam?.rmsDiffDb.toFixed(2)}dB)`);
        }
      }
      expect(fails, `${relPath} W_LOOP_SEAM over ${seeds} seeds`).toEqual([]);
    };

    checkLoopFile("samples/card-slide-loop.se.json", 50);
    checkLoopFile("samples/card-pack-drag-loop.se.json", 50);

    let crinkleWarns = 0;
    for (let s = 0; s < 50; s++) {
      const stats = renderStats({
        version: 1,
        audio: { duration: 0.72, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          f: { type: "phys.foil", action: "crinkle", material: "mylar_foil", speed: 0.9, tension: 0.72, crinkle: 0.85, spread: 0.45, seed: s },
          out: { type: "output.wav", in: "f", bitDepth: "16" },
        },
      });
      if (stats.warnings.some((w) => w.code === "W_LOOP_SEAM")) crinkleWarns++;
    }
    expect(crinkleWarns, "phys.foil/crinkle loop W_LOOP_SEAM over 50 seeds").toBe(0);
  }, 45_000);
});
