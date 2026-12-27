import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analyzeAudio,
  getNodeDef,
  renderGraph,
  validateText,
  type StereoBuffer,
} from "../src/index";
import { buildSpeedWarpedTimes } from "../src/nodes/phys/card";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function renderJson(obj: unknown): {
  buffer: StereoBuffer;
  sampleRate: number;
  stats: ReturnType<typeof analyzeAudio>;
} {
  const text = JSON.stringify(obj);
  const v = validateText(text);
  expect(v.issues.filter((i) => i.severity === "error"), `validate errors: ${JSON.stringify(v.issues)}`).toEqual([]);
  expect(v.graph).toBeDefined();
  const res = renderGraph(v.graph!);
  const stats = analyzeAudio(res.buffer, res.stereoBeforeMono, v.graph!.audio);
  return { buffer: res.buffer, sampleRate: v.graph!.audio.sampleRate, stats };
}

function maxAbs(buf: StereoBuffer): number {
  let m = 0;
  for (let i = 0; i < buf.length; i++) {
    const aL = Math.abs(buf.left[i]!);
    const aR = Math.abs(buf.right[i]!);
    if (!Number.isFinite(aL) || !Number.isFinite(aR)) return Number.NaN;
    if (aL > m) m = aL;
    if (aR > m) m = aR;
  }
  return m;
}

function rmsRange(buf: StereoBuffer, sr: number, startSec: number, endSec: number): number {
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const s1 = Math.min(buf.length, Math.floor(endSec * sr));
  if (s1 <= s0) return 0;
  let sum = 0;
  for (let i = s0; i < s1; i++) {
    sum += 0.5 * (buf.left[i]! * buf.left[i]! + buf.right[i]! * buf.right[i]!);
  }
  return Math.sqrt(sum / (s1 - s0));
}

function lrDiffDb(buf: StereoBuffer): number {
  let sL = 0;
  let sR = 0;
  for (let i = 0; i < buf.length; i++) {
    sL += buf.left[i]! * buf.left[i]!;
    sR += buf.right[i]! * buf.right[i]!;
  }
  return 10 * Math.log10((sL + 1e-18) / (sR + 1e-18));
}

function buffersEqual(a: StereoBuffer, b: StereoBuffer): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a.left[i] !== b.left[i] || a.right[i] !== b.right[i]) return false;
  }
  return true;
}

describe("Wave 24: phys.card / phys.foil カードゲーム向け物理モデル＆サンプル検証", () => {
  const cardActions = [
    "slide",
    "flip",
    "place",
    "riffle",
    "bridge",
    "fan",
    "overhand",
    "tap_stack",
    "flick",
  ] as const;
  const sleeves = ["paper", "matte", "gloss", "rigid"] as const;
  const surfaces = ["playmat", "felt", "wood", "glass"] as const;
  const foilActions = ["tear", "peel", "crinkle", "pop_open"] as const;
  const foilMaterials = ["mylar_foil", "cellophane", "kraft_paper", "wax_pack"] as const;

  it("phys.card と phys.foil が登録され、全アクション×材質で有限・決定的・非無音出力を生成する", () => {
    expect(getNodeDef("phys.card")).toBeDefined();
    expect(getNodeDef("phys.foil")).toBeDefined();

    for (const action of cardActions) {
      const g = {
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c: { type: "phys.card", action, sleeve: "matte", surface: "playmat", cards: 20, speed: 1.0, force: 0.9, seed: 7 },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      };
      const r1 = renderJson(g);
      const r2 = renderJson(g);
      expect(Number.isFinite(maxAbs(r1.buffer)), `card/${action} finite`).toBe(true);
      expect(r1.stats.summary.peakDb, `card/${action} non-silent`).toBeGreaterThan(-35);
      expect(buffersEqual(r1.buffer, r2.buffer), `card/${action} deterministic`).toBe(true);
    }

    for (const sleeve of sleeves) {
      for (const surface of surfaces) {
        const { buffer, stats } = renderJson({
          version: 1,
          audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            c: { type: "phys.card", action: "place", sleeve, surface, force: 0.95, seed: 5 },
            out: { type: "output.wav", in: "c", bitDepth: "16" },
          },
        });
        expect(Number.isFinite(maxAbs(buffer)), `card/${sleeve}/${surface} finite`).toBe(true);
        expect(stats.summary.peakDb, `card/${sleeve}/${surface} non-silent`).toBeGreaterThan(-35);
      }
    }

    for (const action of foilActions) {
      for (const material of foilMaterials) {
        const g = {
          version: 1,
          audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            f: { type: "phys.foil", action, material, speed: 0.95, tension: 0.72, crinkle: 0.8, seed: 9 },
            out: { type: "output.wav", in: "f", bitDepth: "16" },
          },
        };
        const r1 = renderJson(g);
        const r2 = renderJson(g);
        expect(Number.isFinite(maxAbs(r1.buffer)), `foil/${action}/${material} finite`).toBe(true);
        expect(r1.stats.summary.peakDb, `foil/${action}/${material} non-silent`).toBeGreaterThan(-35);
        expect(buffersEqual(r1.buffer, r2.buffer), `foil/${action}/${material} deterministic`).toBe(true);
      }
    }
  });

  it("loop: true で phys.card 全 9 アクション・phys.foil 全 4 アクションが無音化せず、slide ループでも surface が反映される", () => {
    for (const action of cardActions) {
      const { stats, buffer } = renderJson({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          c: { type: "phys.card", action, sleeve: "matte", surface: "playmat", cards: 16, force: 0.9, seed: 11 },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      expect(Number.isFinite(maxAbs(buffer)), `loop card/${action} finite`).toBe(true);
      expect(stats.summary.peakDb, `loop card/${action} must not be silent`).toBeGreaterThan(-32);
    }

    for (const action of foilActions) {
      const { stats, buffer } = renderJson({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          f: { type: "phys.foil", action, material: "mylar_foil", speed: 0.9, crinkle: 0.8, seed: 11 },
          out: { type: "output.wav", in: "f", bitDepth: "16" },
        },
      });
      expect(Number.isFinite(maxAbs(buffer)), `loop foil/${action} finite`).toBe(true);
      expect(stats.summary.peakDb, `loop foil/${action} must not be silent`).toBeGreaterThan(-32);
    }

    // loop slide で felt と glass が異なる波形を生成する（surface 無視バグ再発防止）
    const feltLoop = renderJson({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        c: { type: "phys.card", action: "slide", sleeve: "matte", surface: "felt", force: 0.85, seed: 21 },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    const glassLoop = renderJson({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        c: { type: "phys.card", action: "slide", sleeve: "matte", surface: "glass", force: 0.85, seed: 21 },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    expect(buffersEqual(feltLoop.buffer, glassLoop.buffer)).toBe(false);
  });

  it("ループ継ぎ目が多シード（slide-loop 50種・pack-drag-loop 50種・crinkle 50種）で W_LOOP_SEAM ゼロを満たす", () => {
    const checkLoopFile = (relPath: string, seeds: number) => {
      const raw = JSON.parse(readFileSync(resolve(repoRoot, relPath), "utf8")) as {
        params: { seed: { value: number } };
      };
      const fails: string[] = [];
      for (let s = 0; s < seeds; s++) {
        raw.params.seed.value = s;
        const { stats } = renderJson(raw);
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
      const { stats } = renderJson({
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

  it("force=0 で phys.card 全 9 アクションが厳密無音、crinkle=0 で phys.foil/crinkle が厳密無音になる", () => {
    for (const action of cardActions) {
      for (const loop of [false, true]) {
        const { buffer } = renderJson({
          version: 1,
          audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop },
          nodes: {
            c: { type: "phys.card", action, force: 0, seed: 3 },
            out: { type: "output.wav", in: "c", bitDepth: "16" },
          },
        });
        expect(maxAbs(buffer), `card/${action} loop=${loop} force=0 silent`).toBe(0);
      }
    }

    const crinkleZero = renderJson({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        f: { type: "phys.foil", action: "crinkle", crinkle: 0, seed: 3 },
        out: { type: "output.wav", in: "f", bitDepth: "16" },
      },
    });
    expect(maxAbs(crinkleZero.buffer)).toBe(0);

    // pop_open は crinkle=0 でもポップ本体は発音し、後続の余韻座屈が消える
    const popZero = renderJson({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        f: { type: "phys.foil", action: "pop_open", crinkle: 0, seed: 3 },
        out: { type: "output.wav", in: "f", bitDepth: "16" },
      },
    });
    expect(popZero.stats.summary.peakDb).toBeGreaterThan(-25);
    expect(rmsRange(popZero.buffer, popZero.sampleRate, 0.14, 0.28)).toBeLessThan(1e-3);
  });

  it("極短尺（10ms/20ms/50ms/150ms）および複数サンプルレート（22050/44100/96000Hz）で負添字・発散・消失ゼロ", () => {
    for (const duration of [0.01, 0.02, 0.05, 0.15]) {
      const pop = renderJson({
        version: 1,
        audio: { duration, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          f: { type: "phys.foil", action: "pop_open", material: "mylar_foil", seed: 4 },
          out: { type: "output.wav", in: "f", bitDepth: "16" },
        },
      });
      expect(Number.isFinite(maxAbs(pop.buffer)), `pop_open ${duration}s finite`).toBe(true);
      expect(pop.stats.summary.peakDb, `pop_open ${duration}s audible`).toBeGreaterThan(-25);

      const riffle = renderJson({
        version: 1,
        audio: { duration, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c: { type: "phys.card", action: "riffle", cards: 80, force: 0.9, seed: 4 },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      expect(Number.isFinite(maxAbs(riffle.buffer)), `riffle ${duration}s finite`).toBe(true);
      expect(riffle.stats.summary.peakDb, `riffle ${duration}s audible`).toBeGreaterThan(-30);
    }

    for (const sampleRate of [22050, 44100, 96000]) {
      const c = renderJson({
        version: 1,
        audio: { duration: 0.25, sampleRate, channels: 2, loop: false },
        nodes: {
          c: { type: "phys.card", action: "flip", seed: 5 },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      const f = renderJson({
        version: 1,
        audio: { duration: 0.25, sampleRate, channels: 2, loop: false },
        nodes: {
          f: { type: "phys.foil", action: "tear", seed: 5 },
          out: { type: "output.wav", in: "f", bitDepth: "16" },
        },
      });
      expect(Number.isFinite(maxAbs(c.buffer)), `card ${sampleRate}Hz finite`).toBe(true);
      expect(Number.isFinite(maxAbs(f.buffer)), `foil ${sampleRate}Hz finite`).toBe(true);
      expect(c.stats.summary.peakDb).toBeGreaterThan(-35);
      expect(f.stats.summary.peakDb).toBeGreaterThan(-35);
    }
  });

  it("ステレオ等パワー処理：spread=0 で完全 L===R、spread>0 で L/R 電力バランス良好（右ch劣化ゼロ）", () => {
    for (const node of [
      { type: "phys.card", action: "slide", spread: 0, seed: 7 },
      { type: "phys.card", action: "flip", spread: 0, seed: 7 },
      { type: "phys.foil", action: "tear", spread: 0, seed: 7 },
      { type: "phys.foil", action: "peel", spread: 0, seed: 7 },
      { type: "phys.foil", action: "crinkle", spread: 0, seed: 7 },
    ]) {
      const { buffer } = renderJson({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          n: node,
          out: { type: "output.wav", in: "n", bitDepth: "16" },
        },
      });
      let maxDiff = 0;
      for (let i = 0; i < buffer.length; i++) {
        const d = Math.abs(buffer.left[i]! - buffer.right[i]!);
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff, `${node.type}/${node.action} spread=0 exact L===R`).toBe(0);
    }

    // spread > 0 で L/R RMS 差が 0.8dB 以内（以前の線形混合 -1.3dB 低下を解消）
    for (const node of [
      { type: "phys.card", action: "slide", spread: 0.55, seed: 13 },
      { type: "phys.foil", action: "tear", spread: 0.62, seed: 13 },
      { type: "phys.foil", action: "peel", spread: 0.55, seed: 13 },
      { type: "phys.foil", action: "crinkle", spread: 0.55, seed: 13 },
    ]) {
      const { buffer } = renderJson({
        version: 1,
        audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          n: node,
          out: { type: "output.wav", in: "n", bitDepth: "16" },
        },
      });
      expect(Math.abs(lrDiffDb(buffer)), `${node.type}/${node.action} L/R RMS balance`).toBeLessThan(0.8);
    }
  });

  it("トリガー検出が 2ms 短パルス・ステップ高原・120ms 緩慢ランプを正確時刻で捕捉する", () => {
    // 1) 100→101→102ms の 2ms 短パルス：0ms で誤発火せず、100ms 付近で確実に発音
    const pulse = renderJson({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "place",
          force: { keys: [[0, 0], [0.099, 0], [0.101, 1.0], [0.103, 0], [0.25, 0]] },
          seed: 7,
        },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    expect(rmsRange(pulse.buffer, pulse.sampleRate, 0, 0.08)).toBeLessThan(1e-6);
    expect(rmsRange(pulse.buffer, pulse.sampleRate, 0.095, 0.14)).toBeGreaterThan(0.02);

    // 2) 100ms からのステップ高原：64ms 遅延せず 100〜120ms 内に即時発火
    const step = renderJson({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "place",
          force: { keys: [[0, 0], [0.099, 0], [0.102, 1.0], [0.28, 1.0]] },
          seed: 7,
        },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    expect(rmsRange(step.buffer, step.sampleRate, 0, 0.08)).toBeLessThan(1e-6);
    expect(rmsRange(step.buffer, step.sampleRate, 0.10, 0.13)).toBeGreaterThan(0.02);

    // 3) 0.05s → 0.17s の 120ms 緩慢ランプ：65ms で早期発火せず頂点（170ms）付近で発火
    const ramp = renderJson({
      version: 1,
      audio: { duration: 0.32, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "place",
          force: { keys: [[0, 0], [0.05, 0], [0.17, 1.0], [0.23, 0]] },
          seed: 7,
        },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    expect(rmsRange(ramp.buffer, ramp.sampleRate, 0.05, 0.14)).toBeLessThan(1e-4);
    expect(rmsRange(ramp.buffer, ramp.sampleRate, 0.16, 0.22)).toBeGreaterThan(0.02);
  });

  it("パラメータ忠実度（cards・speed アニメ・spanSec・riffle S 字中盤最密・sleeve rigid 差別化）を検証する", () => {
    // 1) fan の cards=3 / 8 / 18 がすべて別波形になる
    const fan3 = renderJson({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: { c: { type: "phys.card", action: "fan", cards: 3, seed: 10 }, out: { type: "output.wav", in: "c" } },
    });
    const fan8 = renderJson({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: { c: { type: "phys.card", action: "fan", cards: 8, seed: 10 }, out: { type: "output.wav", in: "c" } },
    });
    const fan18 = renderJson({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: { c: { type: "phys.card", action: "fan", cards: 18, seed: 10 }, out: { type: "output.wav", in: "c" } },
    });
    expect(buffersEqual(fan3.buffer, fan8.buffer)).toBe(false);
    expect(buffersEqual(fan8.buffer, fan18.buffer)).toBe(false);

    // 2) riffle の S 字緩急（中盤 1/3 が序盤・終盤 1/3 より密で高 RMS）
    const riffle = renderJson({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "riffle", cards: 36, spanSec: 0.48, speed: 1.0, force: 1.0, seed: 11 },
        out: { type: "output.wav", in: "c" },
      },
    });
    const rStart = rmsRange(riffle.buffer, riffle.sampleRate, 0.02, 0.16);
    const rMid = rmsRange(riffle.buffer, riffle.sampleRate, 0.17, 0.33);
    const rEnd = rmsRange(riffle.buffer, riffle.sampleRate, 0.34, 0.48);
    expect(rMid).toBeGreaterThan(rStart);
    expect(rMid).toBeGreaterThan(rEnd);

    // 3) spanSec 指定で尺内に収束し後半が無音化される
    const bounded = renderJson({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "bridge", cards: 30, spanSec: 0.35, speed: 1.0, force: 0.9, seed: 12 },
        out: { type: "output.wav", in: "c" },
      },
    });
    expect(rmsRange(bounded.buffer, bounded.sampleRate, 0.05, 0.36)).toBeGreaterThan(0.02);
    expect(rmsRange(bounded.buffer, bounded.sampleRate, 0.55, 0.95)).toBeLessThan(1e-3);

    // 4) speed アニメーション（加速 vs 減速）でリフルのエネルギー重心が変化する
    const accel = renderJson({
      version: 1,
      audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "riffle",
          cards: 32,
          spanSec: 0.45,
          speed: { from: 0.35, to: 2.0 },
          seed: 14,
        },
        out: { type: "output.wav", in: "c" },
      },
    });
    const decel = renderJson({
      version: 1,
      audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "riffle",
          cards: 32,
          spanSec: 0.45,
          speed: { from: 2.0, to: 0.35 },
          seed: 14,
        },
        out: { type: "output.wav", in: "c" },
      },
    });
    expect(buffersEqual(accel.buffer, decel.buffer)).toBe(false);

    // 5) rigid スリーブ（plateRingLevel 実装）と paper スリーブの明確な差別化
    const paper = renderJson({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: { c: { type: "phys.card", action: "flick", sleeve: "paper", seed: 8 }, out: { type: "output.wav", in: "c" } },
    });
    const rigid = renderJson({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: { c: { type: "phys.card", action: "flick", sleeve: "rigid", seed: 8 }, out: { type: "output.wav", in: "c" } },
    });
    expect(buffersEqual(paper.buffer, rigid.buffer)).toBe(false);
  });

  it("カードゲームサンプルの実戦要件（overhand 低域抑制・riffle ブリッジ存在・snap_only 着地ゼロ・pack-tear 完了後ポップ）を満たす", () => {
    // 1) card-shuffle-overhand: 机キック化せず MID+PRES 主体、brisk < casual でテンポ差あり
    const ovRaw = JSON.parse(readFileSync(resolve(repoRoot, "samples/card-shuffle-overhand.se.json"), "utf8"));
    const ovDefault = renderJson(ovRaw);
    expect(ovDefault.stats.summary.bands.sub + ovDefault.stats.summary.bands.bass).toBeLessThan(0.12);
    expect(ovDefault.stats.summary.bands.mid + ovDefault.stats.summary.bands.presence).toBeGreaterThan(0.6);

    const ovBrisk = validateText(JSON.stringify(ovRaw), { variant: "brisk" });
    const ovCasual = validateText(JSON.stringify(ovRaw), { variant: "casual" });
    const rBrisk = renderGraph(ovBrisk.graph!);
    const rCasual = renderGraph(ovCasual.graph!);
    const sBrisk = analyzeAudio(rBrisk.buffer, rBrisk.stereoBeforeMono, ovBrisk.graph!.audio);
    const sCasual = analyzeAudio(rCasual.buffer, rCasual.stereoBeforeMono, ovCasual.graph!.audio);
    expect(sBrisk.summary.activeDurationMs).toBeLessThan(sCasual.summary.activeDurationMs - 150);

    // 2) card-flick-discard [snap_only]: 着地音がゼロ
    const flRaw = readFileSync(resolve(repoRoot, "samples/card-flick-discard.se.json"), "utf8");
    const snapVal = validateText(flRaw, { variant: "snap_only" });
    const rSnap = renderGraph(snapVal.graph!);
    const snapOnly = analyzeAudio(rSnap.buffer, rSnap.stereoBeforeMono, snapVal.graph!.audio);
    expect(snapOnly.summary.bands.sub + snapOnly.summary.bands.bass).toBeLessThan(0.05);
    expect(snapOnly.summary.activeDurationMs).toBeLessThan(80);

    // 3) card-shuffle-riffle: 後半ブリッジ区間（450〜760ms）に十分なエネルギーがあり着地まで鳴り切る
    const rfRaw = readFileSync(resolve(repoRoot, "samples/card-shuffle-riffle.se.json"), "utf8");
    const rfVal = validateText(rfRaw);
    const rfBuf = renderGraph(rfVal.graph!).buffer;
    const riffleRms = rmsRange(rfBuf, rfVal.graph!.audio.sampleRate, 0.05, 0.38);
    const bridgeRms = rmsRange(rfBuf, rfVal.graph!.audio.sampleRate, 0.42, 0.74);
    const bridgeDiffDb = 20 * Math.log10((bridgeRms + 1e-12) / (riffleRms + 1e-12));
    expect(bridgeDiffDb).toBeGreaterThan(-6.0);

    // 4) card-pack-tear: 引き裂き終了後（475〜570ms）に独立した開封ポップのピークが存在
    const ptRaw = readFileSync(resolve(repoRoot, "samples/card-pack-tear.se.json"), "utf8");
    const ptVal = validateText(ptRaw);
    const ptBuf = renderGraph(ptVal.graph!).buffer;
    expect(rmsRange(ptBuf, ptVal.graph!.audio.sampleRate, 0.475, 0.57)).toBeGreaterThan(0.03);
  });

  it("Round 2〜3 回帰テスト：純関数曲線間隔・因果force・各周期ループ独立・スライダー全域＆極値・40ms/加速/16kHz安全・8s長尺", () => {
    // 1) buildSpeedWarpedTimes 純関数の発音間隔を直接検証（bridge 単調減少、fan 単調増加、riffle 中盤最密、急加速でも団子化ゼロ）
    const constSpd = () => 1.0;
    const brTimes = buildSpeedWarpedTimes(34, 0.36, "bridge_accel", constSpd);
    for (let i = 1; i < brTimes.length - 1; i++) {
      const prevDt = brTimes[i]! - brTimes[i - 1]!;
      const curDt = brTimes[i + 1]! - brTimes[i]!;
      expect(curDt, `bridge_accel interval[${i}] should strictly shrink`).toBeLessThan(prevDt);
    }
    const fanTimes = buildSpeedWarpedTimes(14, 0.24, "fan_out", constSpd);
    for (let i = 1; i < fanTimes.length - 1; i++) {
      const prevDt = fanTimes[i]! - fanTimes[i - 1]!;
      const curDt = fanTimes[i + 1]! - fanTimes[i]!;
      expect(curDt, `fan_out interval[${i}] should strictly grow`).toBeGreaterThan(prevDt);
    }
    const rfTimes = buildSpeedWarpedTimes(32, 0.4, "riffle_s", constSpd);
    const rfMidDt = rfTimes[16]! - rfTimes[15]!;
    expect(rfMidDt).toBeLessThan(rfTimes[1]! - rfTimes[0]!);
    expect(rfMidDt).toBeLessThan(rfTimes[31]! - rfTimes[30]!);

    const accelTimes = buildSpeedWarpedTimes(80, 0.806, "riffle_s", (t) => (t < 0.77 ? 0.15 : 1.5));
    for (let i = 1; i < accelTimes.length; i++) {
      expect(accelTimes[i]!, `accel riffle card[${i}] monotonic`).toBeGreaterThan(accelTimes[i - 1]!);
    }
    expect(accelTimes[accelTimes.length - 1]!).toBeLessThanOrEqual(0.806 + 1e-9);

    // 2) 動的 force の因果性：slide / tap_stack / bridge で 0..200ms 先読み誤発音ゼロ、place 0.05→1.0 逆流ゼロ
    for (const cfg of [
      { action: "slide" as const },
      { action: "tap_stack" as const },
      { action: "bridge" as const, spanSec: 0.225 },
    ]) {
      const delayed = renderJson({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c: {
            type: "phys.card",
            ...cfg,
            force: { keys: [[0, 0], [0.2, 0], [0.202, 1.0], [0.4, 1.0]] },
            seed: 7,
          },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      expect(rmsRange(delayed.buffer, delayed.sampleRate, 0, 0.195), `${cfg.action} pre-200ms silence`).toBe(0);
      expect(rmsRange(delayed.buffer, delayed.sampleRate, 0.2, 0.38), `${cfg.action} post-200ms audible`).toBeGreaterThan(0.01);
    }

    const placeConst005 = renderJson({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: { c: { type: "phys.card", action: "place", force: 0.05, seed: 5 }, out: { type: "output.wav", in: "c" } },
    });
    const placeStepUp = renderJson({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "place",
          force: { keys: [[0, 0.05], [0.03, 0.05], [0.04, 1.0], [0.2, 1.0]] },
          seed: 5,
        },
        out: { type: "output.wav", in: "c" },
      },
    });
    const rms005 = rmsRange(placeConst005.buffer, placeConst005.sampleRate, 0, 0.03);
    const rmsStep = rmsRange(placeStepUp.buffer, placeStepUp.sampleRate, 0, 0.03);
    expect(Math.abs(20 * Math.log10((rmsStep + 1e-9) / (rms005 + 1e-9)))).toBeLessThan(1.5);

    // 2b) f0 ∈ [0.02, 0.03) デッドバンド解消 ＆ 単調上昇 0.05→1.0 二重発火ゼロ ＆ 予備入力+ゼロギャップ後の先読みゼロ
    const deadbandRes = renderJson({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "place", force: { keys: [[0, 0.025], [0.05, 1.0], [0.15, 0.025]] }, seed: 5 },
        out: { type: "output.wav", in: "c" },
      },
    });
    expect(deadbandRes.stats.summary.peakDb).toBeGreaterThan(-12);

    const monoRisePlace = renderJson({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "place", force: { keys: [[0, 0.05], [0.002, 1.0], [0.4, 1.0]] }, seed: 5 },
        out: { type: "output.wav", in: "c" },
      },
    });
    // 0ms の 1 打目のみで 75ms 付近に偽 2 打目が発火しない（100ms 以降は減衰済み）
    expect(rmsRange(monoRisePlace.buffer, monoRisePlace.sampleRate, 0, 0.05)).toBeGreaterThan(0.05);
    expect(rmsRange(monoRisePlace.buffer, monoRisePlace.sampleRate, 0.08, 0.25)).toBeLessThan(0.005);

    for (const cfg of [
      { action: "tap_stack" as const },
      { action: "bridge" as const, spanSec: 0.225 },
    ]) {
      const basePre = renderJson({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c: {
            type: "phys.card",
            ...cfg,
            force: { keys: [[0, 0], [0.184, 0], [0.186, 0.02], [0.19, 0], [0.4, 0]] },
            seed: 7,
          },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      const prePulseGap = renderJson({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c: {
            type: "phys.card",
            ...cfg,
            force: { keys: [[0, 0], [0.184, 0], [0.186, 0.02], [0.19, 0], [0.199, 0], [0.201, 1.0], [0.4, 1.0]] },
            seed: 7,
          },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      // 201ms の本発火の有無で 0..198ms が 1 サンプルも変化しない（完全因果性！）
      const iEnd = Math.floor(0.198 * prePulseGap.sampleRate);
      let maxDiff = 0;
      for (let i = 0; i < iEnd; i++) {
        maxDiff = Math.max(
          maxDiff,
          Math.abs(prePulseGap.buffer.left[i]! - basePre.buffer.left[i]!),
          Math.abs(prePulseGap.buffer.right[i]! - basePre.buffer.right[i]!),
        );
      }
      expect(maxDiff, `${cfg.action} strict causality before 198ms`).toBe(0);
    }

    // 3) riffle の微小 force(0) クレッシェンドで音圧崩壊（-34dB/-11dB）しない
    const rfZero = renderJson({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "riffle", cards: 24, spanSec: 0.4, force: { from: 0, to: 1.0 }, seed: 9 },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    const rfTiny = renderJson({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "riffle", cards: 24, spanSec: 0.4, force: { from: 0.001, to: 1.0 }, seed: 9 },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    expect(Math.abs(rfZero.stats.summary.peakDb - rfTiny.stats.summary.peakDb)).toBeLessThan(1.5);

    // 4) 定数低 force=0.08・動的低 force 0→0.05・0→0.15 ランプ・16kHz 2ms パルス捕捉
    const lowConst = renderJson({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: { c: { type: "phys.card", action: "place", force: 0.08, seed: 5 }, out: { type: "output.wav", in: "c" } },
    });
    expect(lowConst.stats.summary.peakDb).toBeGreaterThan(-45);

    const lowDyn = renderJson({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "place", force: { keys: [[0, 0], [0.05, 0], [0.07, 0.05], [0.12, 0]] }, seed: 5 },
        out: { type: "output.wav", in: "c" },
      },
    });
    expect(rmsRange(lowDyn.buffer, lowDyn.sampleRate, 0.055, 0.14)).toBeGreaterThan(0.001);

    const lowRamp = renderJson({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: { type: "phys.card", action: "place", force: { keys: [[0, 0], [0.06, 0], [0.08, 0.15], [0.14, 0]] }, seed: 5 },
        out: { type: "output.wav", in: "c" },
      },
    });
    expect(rmsRange(lowRamp.buffer, lowRamp.sampleRate, 0.065, 0.14)).toBeGreaterThan(0.005);

    const pulse16k = renderJson({
      version: 1,
      audio: { duration: 0.25, sampleRate: 16000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "place",
          force: { keys: [[0, 0], [0.099, 0], [0.101, 1.0], [0.103, 0], [0.25, 0]] },
          seed: 7,
        },
        out: { type: "output.wav", in: "c" },
      },
    });
    expect(rmsRange(pulse16k.buffer, pulse16k.sampleRate, 0, 0.08)).toBeLessThan(1e-6);
    expect(rmsRange(pulse16k.buffer, pulse16k.sampleRate, 0.095, 0.14)).toBeGreaterThan(0.01);

    // 5) ループ 3 周期プリロール：上流 1 周期ディレイ（timeL/timeR 両方 0.5s、card＆foil）＆ 下流ディレイ時の第 2/3 周期完全独立！
    const delayedCardLoop = renderJson({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 220, gain: 0 },
        dly: { type: "space.delay", in: "src", time: 0.5, timeR: 0.5, feedback: 0, mix: 1.0 },
        c: {
          type: "phys.card",
          action: "slide",
          force: { mod: "dly", source: "env", base: 0, amount: 0.9, attack: 0.005, release: 0.05 },
          seed: 3,
        },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    expect(delayedCardLoop.stats.summary.peakDb).toBeGreaterThan(-30);

    const foilDirect = renderJson({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 220, gain: 0 },
        f: {
          type: "phys.foil",
          action: "tear",
          speed: { mod: "src", source: "env", base: 0.25, amount: 1.0, attack: 0.005, release: 0.05 },
          seed: 3,
        },
        out: { type: "output.wav", in: "f", bitDepth: "16" },
      },
    });
    const foilDelayed = renderJson({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 220, gain: 0 },
        dly: { type: "space.delay", in: "src", time: 0.5, timeR: 0.5, feedback: 0, mix: 1.0 },
        f: {
          type: "phys.foil",
          action: "tear",
          speed: { mod: "dly", source: "env", base: 0.25, amount: 1.0, attack: 0.005, release: 0.05 },
          seed: 3,
        },
        out: { type: "output.wav", in: "f", bitDepth: "16" },
      },
    });
    expect(Math.abs(foilDirect.stats.summary.rmsDb - foilDelayed.stats.summary.rmsDb)).toBeLessThan(1.0);

    // 下流 1 周期ディレイ検証（env.adsr + space.delay で第 2 周期のみ／第 3 周期のみ独立変調、かつ第 3 周期 speed 変更が第 2 周期 490ms 発音へ逆流しない）
    const makeDownstreamGate = (delaySec: number) =>
      renderJson({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          src: { type: "osc.basic", wave: "sine", freq: 220, gain: 0 },
          gated: { type: "env.adsr", in: "src", attack: 0.002, decay: 0.01, sustain: 1.0, sustainTime: 0.4, release: 0.01 },
          dlyIn: { type: "space.delay", in: "gated", time: delaySec, timeR: delaySec, feedback: 0, mix: 1.0 },
          c: {
            type: "phys.card",
            action: "slide",
            force: { mod: "dlyIn", source: "env", base: 0, amount: 0.9, attack: 0.005, release: 0.02 },
            seed: 4,
          },
          dlyOut: { type: "space.delay", in: "c", time: 0.5, timeR: 0.5, feedback: 0, mix: 1.0 },
          out: { type: "output.wav", in: "dlyOut", bitDepth: "16" },
        },
      });
    // delaySec=1.0 → 第 3 周期のみ ON、第 2 周期は完全無音 → dlyOut 後の第 3 周期は完全無音
    expect(makeDownstreamGate(1.0).stats.summary.peakDb).toBeLessThan(-60);
    // delaySec=0.5 → 第 2 周期のみ ON、第 3 周期は完全無音 → dlyOut 後の第 3 周期は発音
    expect(makeDownstreamGate(0.5).stats.summary.peakDb).toBeGreaterThan(-25);

    // 周期末 490ms 発火時に第 3 周期のみの speed 変更が第 2 周期出力へ逆流しない（wrapIdx 境界保護）
    const makeTailSpdTest = (c3SpeedAmount: number) =>
      renderJson({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          src: { type: "osc.basic", wave: "sine", freq: 220, gain: 0 },
          dlySpd: { type: "space.delay", in: "src", time: 1.0, timeR: 1.0, feedback: 0, mix: 1.0 },
          c: {
            type: "phys.card",
            action: "flip",
            force: { keys: [[0, 0], [0.488, 0], [0.49, 0.9], [0.498, 0]] },
            speed: { mod: "dlySpd", source: "env", base: 0.6, amount: c3SpeedAmount, attack: 0.002, release: 0.01 },
            seed: 4,
          },
          dlyOut: { type: "space.delay", in: "c", time: 0.5, timeR: 0.5, feedback: 0, mix: 1.0 },
          out: { type: "output.wav", in: "dlyOut", bitDepth: "16" },
        },
      });
    expect(buffersEqual(makeTailSpdTest(0).buffer, makeTailSpdTest(1.2).buffer)).toBe(true);

    // 6) 極短尺 10ms ＆ 40ms 境界（80枚）＋ 加速リフル80枚 ＋ 16kHz/10ms pop_open で過渡集中クリップ＆終端切断ゼロ
    for (const dur of [0.01, 0.04]) {
      for (const node of [
        { type: "phys.card", action: "riffle", cards: 80, force: 0.9, seed: 4 },
        { type: "phys.card", action: "bridge", cards: 80, force: 0.9, seed: 4 },
        { type: "phys.card", action: "overhand", cards: 40, force: 0.9, seed: 4 },
        { type: "phys.foil", action: "pop_open", material: "mylar_foil", seed: 4 },
      ]) {
        const res = renderJson({
          version: 1,
          audio: { duration: dur, sampleRate: 48000, channels: 2, loop: false },
          nodes: { n: node, out: { type: "output.wav", in: "n", bitDepth: "16" } },
        });
        const badCodes = res.stats.warnings
          .map((w) => w.code)
          .filter((c) => c === "W_CLIPPING" || c === "W_DC_OFFSET");
        expect(badCodes, `${node.type}/${node.action} ${dur * 1000}ms warnings`).toEqual([]);
        const endAmp = Math.max(
          Math.abs(res.buffer.left[res.buffer.length - 1]!),
          Math.abs(res.buffer.right[res.buffer.length - 1]!),
        );
        expect(endAmp, `${node.type}/${node.action} ${dur * 1000}ms endAmp`).toBeLessThan(0.001);
      }
    }

    for (let s = 0; s < 20; s++) {
      const accelRes = renderJson({
        version: 1,
        audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c: {
            type: "phys.card",
            action: "riffle",
            cards: 80,
            force: 0.9,
            spanSec: 0.84,
            speed: { keys: [[0, 0.15], [0.77, 0.15], [0.78, 1.5], [1.0, 1.5]] },
            seed: s,
          },
          out: { type: "output.wav", in: "c", bitDepth: "16" },
        },
      });
      expect(accelRes.stats.warnings.some((w) => w.code === "W_CLIPPING"), `accel riffle seed=${s}`).toBe(false);

      for (const popDur of [0.01, 0.03999, 0.04]) {
        const pop16k = renderJson({
          version: 1,
          audio: { duration: popDur, sampleRate: 16000, channels: 2, loop: false },
          nodes: {
            f: { type: "phys.foil", action: "pop_open", material: "mylar_foil", seed: s },
            out: { type: "output.wav", in: "f", bitDepth: "16" },
          },
        });
        expect(pop16k.stats.warnings.some((w) => w.code === "W_CLIPPING"), `16kHz ${popDur}s pop_open seed=${s}`).toBe(false);
        expect(pop16k.stats.summary.truePeakDbtp, `16kHz ${popDur}s pop_open TP seed=${s}`).toBeLessThanOrEqual(-0.3);
      }
    }

    // 40ms/80枚/急加速 overhand でも束団子化・W_CLIPPING ゼロ
    const accelOverhand = renderJson({
      version: 1,
      audio: { duration: 0.04, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c: {
          type: "phys.card",
          action: "overhand",
          cards: 80,
          force: 1.2,
          speed: { keys: [[0, 0.15], [0.03, 0.15], [0.032, 1.5], [0.04, 1.5]] },
          seed: 105,
        },
        out: { type: "output.wav", in: "c", bitDepth: "16" },
      },
    });
    expect(accelOverhand.stats.warnings.some((w) => w.code === "W_CLIPPING")).toBe(false);

    // 7) 公開スライダー極値でポップ頂点・着地低域・W_RANGE が直接保持され、同一 duration で 3 サンプルとも speed 全域がテンポ連動
    const ptMaxLo = JSON.parse(readFileSync(resolve(repoRoot, "samples/card-pack-tear.se.json"), "utf8"));
    ptMaxLo.params.tearSpan.value = 0.78;
    ptMaxLo.params.popGain.value = -24;
    const ptMaxHi = structuredClone(ptMaxLo);
    ptMaxHi.params.popGain.value = 2;
    const ptLoRes = renderJson(ptMaxLo);
    const ptHiRes = renderJson(ptMaxHi);
    // tearEnd = 0.74 * 0.72 = 0.5328s → pop apex window [0.535, 0.60] で明確に +6dB 以上の差
    const popApexLo = rmsRange(ptLoRes.buffer, ptLoRes.sampleRate, 0.535, 0.6);
    const popApexHi = rmsRange(ptHiRes.buffer, ptHiRes.sampleRate, 0.535, 0.6);
    expect(popApexHi).toBeGreaterThan(0.03);
    expect(20 * Math.log10((popApexHi + 1e-9) / (popApexLo + 1e-9))).toBeGreaterThan(6.0);

    const rfMax = JSON.parse(readFileSync(resolve(repoRoot, "samples/card-shuffle-riffle.se.json"), "utf8"));
    rfMax.params.riffleSpan.value = 0.50;
    rfMax.params.bridgeSpan.value = 0.40;
    rfMax.params.speed.value = 0.65;
    const rfMaxRes = renderJson(rfMax);
    // 着地時刻 = offset2(0.529) + bridgeSpan(0.483)*0.91 ≈ 0.968s（fadeOut 開始 1.095s より十分手前！）
    const lowPassRms = (buf: StereoBuffer, sr: number, sSec: number, eSec: number): number => {
      const a = 1 - Math.exp((-2 * Math.PI * 350) / sr);
      let lp = 0;
      let sum = 0;
      let cnt = 0;
      const i0 = Math.max(0, Math.floor(sSec * sr));
      const i1 = Math.min(buf.length, Math.floor(eSec * sr));
      for (let i = 0; i < i1; i++) {
        const m = 0.5 * (buf.left[i]! + buf.right[i]!);
        lp += (m - lp) * a;
        if (i >= i0) {
          sum += lp * lp;
          cnt++;
        }
      }
      return Math.sqrt(sum / Math.max(1, cnt));
    };
    expect(rmsRange(rfMaxRes.buffer, rfMaxRes.sampleRate, 0.93, 1.03)).toBeGreaterThan(0.015);
    expect(lowPassRms(rfMaxRes.buffer, rfMaxRes.sampleRate, 0.93, 1.03)).toBeGreaterThan(0.005);

    const stMax = JSON.parse(readFileSync(resolve(repoRoot, "samples/card-stack-tap.se.json"), "utf8"));
    const stDefRes = renderJson(stMax);
    expect(rmsRange(stDefRes.buffer, stDefRes.sampleRate, 0, 0.06)).toBeGreaterThan(0.03);
    expect(rmsRange(stDefRes.buffer, stDefRes.sampleRate, 0.145, 0.22)).toBeGreaterThan(0.03);
    stMax.params.force.value = 1.4;
    stMax.params.tap2.value = 1.2;
    const stVal = validateText(JSON.stringify(stMax));
    expect(stVal.issues).toEqual([]);

    // 同一 duration のまま speed = min / default / max で実効長が順に短くなることを 3 サンプルすべてで検証
    for (const [relPath, minSpd, defSpd, maxSpd] of [
      ["samples/card-shuffle-riffle.se.json", 0.65, 0.96, 1.4],
      ["samples/card-fan-spread.se.json", 0.65, 0.98, 1.45],
      ["samples/card-shuffle-overhand.se.json", 0.70, 0.96, 1.4],
    ] as const) {
      const base = JSON.parse(readFileSync(resolve(repoRoot, relPath), "utf8"));
      const runSpd = (v: number) => {
        const copy = structuredClone(base);
        copy.params.speed.value = v;
        return renderJson(copy).stats.summary.activeDurationMs;
      };
      const durMin = runSpd(minSpd);
      const durDef = runSpd(defSpd);
      const durMax = runSpd(maxSpd);
      expect(durDef, `${relPath} speed default < min`).toBeLessThan(durMin - 15);
      expect(durMax, `${relPath} speed max < default`).toBeLessThan(durDef - 15);
    }

    // 8) overhand の cards 連続感度（12 vs 18 vs 68 vs 80 すべて別波形）
    const renderOvCards = (cards: number) =>
      renderJson({
        version: 1,
        audio: { duration: 0.7, sampleRate: 48000, channels: 2, loop: false },
        nodes: { c: { type: "phys.card", action: "overhand", cards, seed: 5 }, out: { type: "output.wav", in: "c" } },
      }).buffer;
    expect(buffersEqual(renderOvCards(12), renderOvCards(18))).toBe(false);
    expect(buffersEqual(renderOvCards(68), renderOvCards(80))).toBe(false);

    // 9) peel ループ多シード（wax_pack 25種）＆ 8s 長尺ループ密度維持 ＆ crinkle firm truePeak 保護
    let peelWarns = 0;
    for (let s = 0; s < 25; s++) {
      const pRes = renderJson({
        version: 1,
        audio: { duration: 0.9, sampleRate: 48000, channels: 2, loop: true },
        nodes: { f: { type: "phys.foil", action: "peel", material: "wax_pack", speed: 0.85, seed: s }, out: { type: "output.wav", in: "f" } },
      });
      if (pRes.stats.warnings.some((w) => w.code === "W_LOOP_SEAM")) peelWarns++;
    }
    expect(peelWarns).toBe(0);

    const longLoop = renderJson({
      version: 1,
      audio: { duration: 8.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: { f: { type: "phys.foil", action: "tear", material: "cellophane", speed: 1.5, seed: 7 }, out: { type: "output.wav", in: "f" } },
    });
    expect(Number.isFinite(maxAbs(longLoop.buffer))).toBe(true);
    expect(rmsRange(longLoop.buffer, longLoop.sampleRate, 0.5, 1.5)).toBeGreaterThan(0.02);
    expect(rmsRange(longLoop.buffer, longLoop.sampleRate, 6.5, 7.5)).toBeGreaterThan(0.02);

    const crRaw = JSON.parse(readFileSync(resolve(repoRoot, "samples/card-pack-crinkle.se.json"), "utf8"));
    for (const s of [0, 33, 50, 77]) {
      crRaw.variants.firm.seed = s;
      const v = validateText(JSON.stringify(crRaw), { variant: "firm" });
      const r = renderGraph(v.graph!);
      const st = analyzeAudio(r.buffer, r.stereoBeforeMono, v.graph!.audio);
      expect(st.warnings.some((w) => w.code === "W_CLIPPING"), `crinkle firm seed=${s}`).toBe(false);
      expect(st.summary.truePeakDbtp).toBeLessThanOrEqual(-1.2);
    }

    // 10) Wave 24.1 多シード True Peak 回帰防止（単体 phys.foil/tear 64種・22.05kHz 16種・サンプル3種 25種・低SR 8/16kHz）
    let rawTearClip = 0;
    for (let s = 0; s < 64; s++) {
      const tRes = renderJson({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: { f: { type: "phys.foil", action: "tear", material: "mylar_foil", seed: s }, out: { type: "output.wav", in: "f" } },
      });
      if (tRes.stats.warnings.some((w) => w.code === "W_CLIPPING") || tRes.stats.summary.truePeakDbtp > -0.1) rawTearClip++;
    }
    expect(rawTearClip, "raw phys.foil/tear 48kHz 64 seeds W_CLIPPING").toBe(0);

    for (const action of ["tear", "crinkle"] as const) {
      for (let s = 0; s < 16; s++) {
        const res22 = renderJson({
          version: 1,
          audio: { duration: 0.25, sampleRate: 22050, channels: 2, loop: false },
          nodes: { f: { type: "phys.foil", action, material: "mylar_foil", seed: s }, out: { type: "output.wav", in: "f" } },
        });
        expect(res22.stats.warnings.some((w) => w.code === "W_CLIPPING"), `foil/${action} 22050Hz seed=${s}`).toBe(false);
      }
    }

    // 32kHz 境界 SR（Codex 回帰シード 451 / 1257 含む）＆ card-pack-drag-loop 回帰シード（234 / 652）
    for (const s of [0, 1, 19, 451, 1257]) {
      const res32 = renderJson({
        version: 1,
        audio: { duration: 0.25, sampleRate: 32000, channels: 2, loop: false },
        nodes: { f: { type: "phys.foil", action: "tear", material: "mylar_foil", seed: s }, out: { type: "output.wav", in: "f" } },
      });
      expect(res32.stats.warnings.some((w) => w.code === "W_CLIPPING"), `foil/tear 32000Hz seed=${s}`).toBe(false);
      expect(res32.stats.summary.truePeakDbtp, `foil/tear 32000Hz seed=${s} dBTP`).toBeLessThanOrEqual(-0.8);
    }
    {
      const dragRaw = JSON.parse(readFileSync(resolve(repoRoot, "samples/card-pack-drag-loop.se.json"), "utf8"));
      for (const s of [234, 652]) {
        const copy = structuredClone(dragRaw);
        copy.params.seed.value = s;
        const { stats } = renderJson(copy);
        expect(stats.warnings.some((w) => w.code === "W_LOOP_SEAM"), `card-pack-drag-loop seed=${s}`).toBe(false);
      }
    }

    for (const [relPath, variant] of [
      ["samples/card-shuffle-riffle.se.json", "fast"],
      ["samples/card-flick-discard.se.json", "snap_only"],
      ["samples/card-stack-tap.se.json", "heavy_deck"],
      ["examples/phys-foil.se.json", undefined],
    ] as const) {
      const raw = JSON.parse(readFileSync(resolve(repoRoot, relPath), "utf8"));
      for (let s = 0; s < 25; s++) {
        const copy = structuredClone(raw);
        if (variant && copy.variants?.[variant]) {
          copy.variants[variant].seed = s;
        } else {
          copy.params.seed.value = s;
        }
        const v = validateText(JSON.stringify(copy), variant ? { variant } : undefined);
        const r = renderGraph(v.graph!);
        const st = analyzeAudio(r.buffer, r.stereoBeforeMono, v.graph!.audio);
        expect(st.warnings.some((w) => w.code === "W_CLIPPING"), `${relPath}#${variant ?? "default"} seed=${s}`).toBe(false);
        expect(st.summary.truePeakDbtp, `${relPath}#${variant ?? "default"} seed=${s} dBTP`).toBeLessThanOrEqual(-1.2);
      }
    }

    for (const srLow of [8000, 16000]) {
      const cLow = renderJson({
        version: 1,
        audio: { duration: 0.25, sampleRate: srLow, channels: 2, loop: false },
        nodes: { c: { type: "phys.card", action: "slide", seed: 9 }, out: { type: "output.wav", in: "c" } },
      });
      const fLow = renderJson({
        version: 1,
        audio: { duration: 0.25, sampleRate: srLow, channels: 2, loop: false },
        nodes: { f: { type: "phys.foil", action: "tear", seed: 9 }, out: { type: "output.wav", in: "f" } },
      });
      expect(Number.isFinite(maxAbs(cLow.buffer)), `card ${srLow}Hz finite`).toBe(true);
      expect(Number.isFinite(maxAbs(fLow.buffer)), `foil ${srLow}Hz finite`).toBe(true);
      expect(fLow.stats.warnings.some((w) => w.code === "W_CLIPPING"), `foil ${srLow}Hz no clip`).toBe(false);
    }
  }, 60_000);
});
