import { describe, expect, it } from "vitest";
import {
  FUNCTION_CV_MODES,
  NODE_LIST,
  SPECTRAL_WARP_CHORDS,
  SPECTRAL_WARP_MODES,
  WESTCOAST_LPG_MODES,
  analyzeAudio,
  applyWestCoastFold,
  getNodeDef,
  isLoopFriendlyNode,
  renderGraph,
  sampleFunctionCvPreview,
  sampleWestCoastPreview,
  swapNodeType,
  validateText,
} from "../src/index";

function compileAndRender(obj: unknown) {
  const res = validateText(JSON.stringify(obj));
  expect(res.issues, JSON.stringify(res.issues)).toEqual([]);
  expect(res.graph).toBeDefined();
  const rendered = renderGraph(res.graph!);
  const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, res.graph!.audio);
  return { rendered, stats };
}

function rmsOf(buf: Float64Array, start = 0, end = buf.length): number {
  let sum = 0;
  const n = Math.max(1, end - start);
  for (let i = start; i < end; i++) sum += buf[i]! * buf[i]!;
  return Math.sqrt(sum / n);
}

describe("Wave 15: West Coast Complex Osc・Function CV・Spectral Warp・Grain Delay・swapNodeType CST", () => {
  it("新規 4 ノード（計 133 ノード以上）が登録されループ対応フラグも有効", () => {
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(133);
    for (const t of ["osc.westcoast", "mod.function", "spectral.warp", "space.graindelay"]) {
      const def = getNodeDef(t);
      expect(def, `missing ${t}`).toBeDefined();
      expect(isLoopFriendlyNode(def!), `${t} should be loop-friendly`).toBe(true);
    }
  });

  it("osc.westcoast: 全 4 LPG モード・TZFM・多段 Wavefold・プレビュー・loop=true シームレスが正しく動く", () => {
    expect(WESTCOAST_LPG_MODES.length).toBe(4);
    expect(Math.abs(applyWestCoastFold(0, 4.5, 0.35))).toBeLessThan(1e-6);

    const preview = sampleWestCoastPreview({ modRatio: 2.41, fmIndex: 1.8, folds: 3.5, symmetry: 0.2, lpgMode: "both", samples: 120 });
    expect(preview.length).toBe(120);
    expect(preview.every((v) => Number.isFinite(v) && v >= -1 && v <= 1)).toBe(true);

    const sigs = new Set<string>();
    for (const lpgMode of WESTCOAST_LPG_MODES) {
      const { rendered, stats } = compileAndRender({
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          wc: {
            type: "osc.westcoast",
            freq: 220,
            modRatio: 2.41,
            fmIndex: 1.8,
            folds: 3.4,
            symmetry: 0.22,
            lpgMode,
            lpgDecay: 0.22,
            unison: 2,
            detune: 8,
            seed: 5,
          },
          out: { type: "output.wav", in: "wc", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `osc.westcoast ${lpgMode}`).toBeGreaterThan(0.05);
      expect(stats.warnings.some((w) => w.code === "W_DC_OFFSET"), `DC offset ${lpgMode}`).toBe(false);
      sigs.add(`${rendered.buffer.left[3600]!.toFixed(5)}:${rendered.buffer.right[9000]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(WESTCOAST_LPG_MODES.length);

    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        wc: {
          type: "osc.westcoast",
          freq: 110,
          modRatio: 2.0,
          fmIndex: 1.5,
          folds: 3.2,
          symmetry: 0.15,
          lpgMode: "both",
          unison: 3,
          detune: 12,
          seed: 9,
        },
        out: { type: "output.wav", in: "wc", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"), JSON.stringify(loopStats.loopSeam)).toBe(false);
  });

  it("mod.function: 全 8 物理関数／カオスモード・バイポーラ・プレビュー・loop=true 連続性が正しく動く", () => {
    expect(FUNCTION_CV_MODES.length).toBe(8);
    const sigs = new Set<string>();
    for (const mode of FUNCTION_CV_MODES) {
      const prev = sampleFunctionCvPreview({ mode, gravity: 0.68, cycles: 6, damping: 0.4, curve: 1.4, smooth: 0.004, bipolar: false, seed: 7, samples: 120 });
      expect(prev.length).toBe(120);
      expect(prev.every((v) => Number.isFinite(v) && v >= -0.01 && v <= 1.01), `preview ${mode}`).toBe(true);

      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fn: { type: "mod.function", mode, gravity: 0.7, cycles: 6, damping: 0.4, curve: 1.4, smooth: 0.004, seed: 7 },
          out: { type: "output.wav", in: "fn", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `mod.function ${mode}`).toBeGreaterThan(0.05);
      sigs.add(`${rendered.buffer.left[2400]!.toFixed(5)}:${rendered.buffer.left[11000]!.toFixed(5)}`);

      const { rendered: loopRen } = compileAndRender({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          fn: { type: "mod.function", mode, gravity: 0.65, cycles: 4, damping: 0.3, curve: 1.3, smooth: 0.008, seed: 7 },
          out: { type: "output.wav", in: "fn", bitDepth: "16" },
        },
      });
      const head = loopRen.buffer.left[0]!;
      const tail = loopRen.buffer.left[loopRen.buffer.length - 1]!;
      expect(Math.abs(head - tail), `mod.function loop jump ${mode}`).toBeLessThan(0.06);
    }
    expect(sigs.size).toBe(FUNCTION_CV_MODES.length);
  });

  it("spectral.warp: 全 7 モード・全 8 和音・loop=true シームレスが正しく動く", () => {
    expect(SPECTRAL_WARP_MODES.length).toBe(7);
    expect(SPECTRAL_WARP_CHORDS.length).toBe(8);
    const sigs = new Set<string>();
    for (const mode of SPECTRAL_WARP_MODES) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "saw", freq: 180 },
          sw: { type: "spectral.warp", in: "src", mode, amount: 0.85, shift: 0.2, rootFreq: 220, chord: "maj7", wet: 1, seed: 11 },
          out: { type: "output.wav", in: "sw", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `spectral.warp ${mode}`).toBeGreaterThan(0.05);
      sigs.add(`${rendered.buffer.left[5000]!.toFixed(5)}:${rendered.buffer.right[9000]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(SPECTRAL_WARP_MODES.length);

    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "osc.westcoast", freq: 110, modRatio: 2, fmIndex: 1.2, folds: 2.5, lpgMode: "off", unison: 2, seed: 3 },
        sw: { type: "spectral.warp", in: "src", mode: "harmonic_quantize", amount: 0.75, rootFreq: 220, chord: "min9", wet: 0.7, seed: 3 },
        out: { type: "output.wav", in: "sw", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"), JSON.stringify(loopStats.loopSeam)).toBe(false);
  });

  it("space.graindelay: ピッチシフト・逆再生・DC ゼロ・loop=true シームレスが正しく動く", () => {
    const { rendered: up, stats: upStats } = compileAndRender({
      version: 1,
      audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "osc.westcoast", freq: 240, folds: 2.5, lpgMode: "both", lpgDecay: 0.16, seed: 2 },
        gd: {
          type: "space.graindelay",
          in: "src",
          delayTime: 0.08,
          grainSize: 0.05,
          density: 22,
          pitchShift: 12,
          reverseProb: 0.5,
          spray: 0.25,
          feedback: 0.52,
          damp: 7200,
          stereo: 0.75,
          wet: 0.65,
          seed: 7,
        },
        out: { type: "output.wav", in: "gd", bitDepth: "16" },
      },
    });
    expect(rmsOf(up.buffer.left)).toBeGreaterThan(0.04);
    expect(upStats.warnings.some((w) => w.code === "W_DC_OFFSET")).toBe(false);

    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.5, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "osc.westcoast", freq: 110, modRatio: 2, fmIndex: 1.2, folds: 2.4, lpgMode: "lp", unison: 2, seed: 4 },
        gd: {
          type: "space.graindelay",
          in: "src",
          delayTime: 0.15,
          grainSize: 0.065,
          density: 18,
          pitchShift: 12,
          reverseProb: 0.4,
          feedback: 0.45,
          wet: 0.42,
          seed: 4,
        },
        out: { type: "output.wav", in: "gd", bitDepth: "16" },
      },
    });
    expect(loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"), JSON.stringify(loopStats.loopSeam)).toBe(false);
  });

  it("CST: swapNodeType が下流配線・互換パラメータ・mix↔wet 変換を保ちつつ非互換パラメータを最小差分で除去する", () => {
    const base = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: {
            type: "osc.westcoast",
            freq: 220,
            modRatio: 2.4,
            fmIndex: 1.9,
            folds: 3.8,
            lpgMode: "both",
            unison: 3,
            detune: 14,
            spread: 0.55,
            seed: 9,
          },
          fx: {
            type: "spectral.blur",
            in: "osc",
            blur: 0.72,
            mix: 0.65,
            seed: 9,
          },
          out: { type: "output.wav", in: "fx", bitDepth: "16" },
        },
      },
      null,
      2,
    );

    // OSC ホットスワップ: osc.westcoast -> osc.vector（freq/unison/detune/spread/seed 維持、modRatio/fmIndex/folds/lpgMode 除去）
    const swappedOsc = swapNodeType(base, "osc", "osc.vector");
    expect(validateText(swappedOsc).issues).toEqual([]);
    const pOsc = JSON.parse(swappedOsc) as { nodes: Record<string, Record<string, unknown>> };
    expect(pOsc.nodes.osc!.type).toBe("osc.vector");
    expect(pOsc.nodes.osc!.freq).toBe(220);
    expect(pOsc.nodes.osc!.unison).toBe(3);
    expect(pOsc.nodes.osc!.detune).toBe(14);
    expect(pOsc.nodes.osc!.folds).toBeUndefined();
    expect(pOsc.nodes.osc!.lpgMode).toBeUndefined();
    expect(pOsc.nodes.fx!.in).toBe("osc");

    // FX ホットスワップ: spectral.blur (mix) -> spectral.warp (wet へ自動引き継ぎ！)
    const swappedFx = swapNodeType(swappedOsc, "fx", "spectral.warp");
    expect(validateText(swappedFx).issues).toEqual([]);
    const pFx = JSON.parse(swappedFx) as { nodes: Record<string, Record<string, unknown>> };
    expect(pFx.nodes.fx!.type).toBe("spectral.warp");
    expect(pFx.nodes.fx!.in).toBe("osc");
    expect(pFx.nodes.fx!.wet).toBe(0.65);
    expect(pFx.nodes.fx!.mix).toBeUndefined();
    expect(pFx.nodes.fx!.blur).toBeUndefined();
    expect(pFx.nodes.out!.in).toBe("fx");
  });
});
