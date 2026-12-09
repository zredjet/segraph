import { describe, expect, it } from "vitest";
import {
  DUAL_FILTER_TYPES,
  MOD_REMAP_OPS,
  NODE_LIST,
  NOISE_SYNTH_MODELS,
  SPECTRAL_SHAPES,
  WAVETABLE_FORMULA_PRESETS,
  analyzeAudio,
  compileWavetableFormula,
  getNodeDef,
  insertFxBeforeOutput,
  isLoopFriendlyNode,
  renderGraph,
  sampleWavetablePreview,
  swapChainNodes,
  validateText,
  validateWavetableFormula,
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

describe("Wave 12: Serum 2 流スペクトル発振・Noise Synth・Dual Filter・Mod Remap・Formula・Rack CST", () => {
  it("新規 4 ノード（計 121 ノード）が登録されループ対応フラグも有効", () => {
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(121);
    for (const t of ["osc.spectral", "noise.synth", "filter.dual", "mod.remap"]) {
      const def = getNodeDef(t);
      expect(def, `missing ${t}`).toBeDefined();
      expect(isLoopFriendlyNode(def!), `${t} should be loop-friendly`).toBe(true);
    }
  });

  it("osc.spectral: 全 8 形状・フォルマント・インハーモニック・FM・loop=true シームレスが正しく動く", () => {
    expect(SPECTRAL_SHAPES.length).toBe(8);
    const sigs = new Set<string>();
    for (const shape of SPECTRAL_SHAPES) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fm: { type: "osc.basic", wave: "sine", freq: 220 },
          sp: {
            type: "osc.spectral",
            fmIn: "fm",
            shape,
            freq: 130,
            morph: 0.55,
            formantShift: 6,
            inharmonic: 0.22,
            spectralComb: 0.3,
            oddEven: 0.2,
            spectralBlur: 0.15,
            fmAmount: 0.5,
            unison: 3,
            detune: 14,
            spread: 0.6,
            seed: 4,
          },
          out: { type: "output.wav", in: "sp", bitDepth: "16" },
        },
      });
      const r = rmsOf(rendered.buffer.left);
      expect(r, `osc.spectral ${shape} silent`).toBeGreaterThan(0.05);
      expect(rendered.buffer.left.every(Number.isFinite)).toBe(true);
      sigs.add(`${rendered.buffer.left[1024]!.toFixed(5)}:${rendered.buffer.right[2048]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(SPECTRAL_SHAPES.length);

    // loop=true で LFO 変調下でも継ぎ目ゼロ（W_LOOP_SEAM なし）
    const { stats: loopStats } = compileAndRender({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        lfo: { type: "mod.cv", wave: "sine", rate: 1, polarity: "bipolar", seed: 1 },
        sp: {
          type: "osc.spectral",
          shape: "super_comb",
          freq: 110,
          morph: { mod: "lfo", base: 0.5, amount: 0.4 },
          formantShift: { mod: "lfo", base: 0, amount: 8 },
          inharmonic: 0.12,
          unison: 3,
          detune: 12,
          seed: 2,
        },
        out: { type: "output.wav", in: "sp", bitDepth: "16" },
      },
    });
    expect(
      loopStats.warnings.some((w) => w.code === "W_LOOP_SEAM"),
      `loopSeam=${JSON.stringify(loopStats.loopSeam)}`,
    ).toBe(false);
  });

  it("noise.synth: 全 8 モデル・連続ループ・FM from Noise（osc.wavetable.fmIn）が正しく動く", () => {
    expect(NOISE_SYNTH_MODELS.length).toBe(8);
    const sigs = new Set<string>();
    for (const model of NOISE_SYNTH_MODELS) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          nz: { type: "noise.synth", model, pitch: 1400, oneShot: true, decay: 0.14, tone: 0.65, density: 0.75, stereo: 0.4, seed: 7 },
          out: { type: "output.wav", in: "nz", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left, 0, 4800), `noise.synth ${model}`).toBeGreaterThan(0.01);
      sigs.add(`${rendered.buffer.left[512]!.toFixed(5)}:${rendered.buffer.right[1024]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(NOISE_SYNTH_MODELS.length);

    // FM from Noise 比較（fmAmount=0 vs 2.5 で明確に音色が変わる）
    const base = compileAndRender({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        nz: { type: "noise.synth", model: "digital_burst", pitch: 2200, decay: 0.18, seed: 3 },
        wt: { type: "osc.wavetable", fmIn: "nz", bank: "cyber", freq: 180, fmAmount: 0, unison: 1, spread: 0 },
        out: { type: "output.wav", in: "wt", bitDepth: "16" },
      },
    });
    const fm = compileAndRender({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        nz: { type: "noise.synth", model: "digital_burst", pitch: 2200, decay: 0.18, seed: 3 },
        wt: { type: "osc.wavetable", fmIn: "nz", bank: "cyber", freq: 180, fmAmount: 2.5, unison: 1, spread: 0 },
        out: { type: "output.wav", in: "wt", bitDepth: "16" },
      },
    });
    let diff = 0;
    for (let i = 0; i < 4000; i++) diff += Math.abs(base.rendered.buffer.left[i]! - fm.rendered.buffer.left[i]!);
    expect(diff / 4000).toBeGreaterThan(0.05);
  });

  it("filter.dual: 全 10 種タイプ・serial/parallel/split_lr・linkOffset が正しく動作する", () => {
    expect(DUAL_FILTER_TYPES.length).toBe(10);
    for (const t of DUAL_FILTER_TYPES) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.15, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "saw", freq: 140 },
          flt: { type: "filter.dual", in: "src", routing: "serial", type1: t, freq1: 900, res1: 0.5, type2: "lp12", freq2: 2400, wet: 1 },
          out: { type: "output.wav", in: "flt", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `filter.dual ${t}`).toBeGreaterThan(0.02);
      expect(rendered.buffer.left.every(Number.isFinite)).toBe(true);
    }

    // split_lr + linkOffset でモノラル入力から明確な左右フィルタ差を生む
    const { rendered: split } = compileAndRender({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "osc.basic", wave: "saw", freq: 140 },
        flt: {
          type: "filter.dual",
          in: "src",
          routing: "split_lr",
          type1: "lp24",
          freq1: 420,
          res1: 0.55,
          type2: "hp24",
          freq2: 1800,
          res2: 0.55,
          linkOffset: 12,
          morph: 1.0,
          wet: 1.0,
        },
        out: { type: "output.wav", in: "flt", bitDepth: "16" },
      },
    });
    let lrDiff = 0;
    for (let i = 500; i < 4500; i++) lrDiff += Math.abs(split.buffer.left[i]! - split.buffer.right[i]!);
    expect(lrDiff / 4000).toBeGreaterThan(0.05);
  });

  it("mod.remap: 全 11 種演算・quantize 階段化・bipolar=false 0..1 クランプが正しく動く", () => {
    expect(MOD_REMAP_OPS.length).toBe(11);
    for (const op of MOD_REMAP_OPS) {
      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          c1: { type: "mod.cv", wave: "triangle", rate: 5, polarity: "bipolar" },
          c2: { type: "mod.cv", wave: "sine", rate: 3, polarity: "bipolar" },
          rm: { type: "mod.remap", in1: "c1", in2: "c2", op, steps: 5, rate: 12, slew: 0.002, scale: 1, offset: 0 },
          out: { type: "output.wav", in: "rm", bitDepth: "16" },
        },
      });
      expect(rendered.buffer.left.every(Number.isFinite), `mod.remap ${op}`).toBe(true);
    }

    // bipolar: false は全サンプル 0..1 に収まる
    const { rendered: uni } = compileAndRender({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        c1: { type: "mod.cv", wave: "sine", rate: 6, polarity: "bipolar" },
        rm: { type: "mod.remap", in1: "c1", op: "quantize", steps: 4, slew: 0, bipolar: false },
        out: { type: "output.wav", in: "rm", bitDepth: "16" },
      },
    });
    for (let i = 0; i < uni.buffer.left.length; i++) {
      expect(uni.buffer.left[i]!).toBeGreaterThanOrEqual(-1e-6);
      expect(uni.buffer.left[i]!).toBeLessThanOrEqual(1 + 1e-6);
    }
  });

  it("osc.wavetable Formula Engine: 6 種プリセット・preview・不正構文バリデーションが正しく動く", () => {
    expect(WAVETABLE_FORMULA_PRESETS.length).toBe(6);
    const sigs = new Set<string>();
    for (const preset of WAVETABLE_FORMULA_PRESETS) {
      expect(validateWavetableFormula(preset.formula)).toBeNull();
      const fn = compileWavetableFormula(preset.formula);
      expect(fn.ok).toBe(true);

      const prev = sampleWavetablePreview("cyber", 0.5, "none", 0, 64, preset.formula);
      expect(prev.formulaError).toBeUndefined();
      expect(prev.active.length).toBe(64);
      expect(prev.active.every(Number.isFinite)).toBe(true);

      const { rendered } = compileAndRender({
        version: 1,
        audio: { duration: 0.18, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          wt: { type: "osc.wavetable", formula: preset.formula, freq: 180, morph: { from: 0, to: 1, start: 0, end: 0.16 }, unison: 1, spread: 0 },
          out: { type: "output.wav", in: "wt", bitDepth: "16" },
        },
      });
      expect(rmsOf(rendered.buffer.left), `formula ${preset.id}`).toBeGreaterThan(0.1);
      sigs.add(`${rendered.buffer.left[1000]!.toFixed(5)}:${rendered.buffer.left[3000]!.toFixed(5)}`);
    }
    expect(sigs.size).toBe(WAVETABLE_FORMULA_PRESETS.length);

    // 不正な数式は validateText がエラー報告する（クラッシュしない）
    const bad = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          wt: { type: "osc.wavetable", formula: "sin(tau*x + )", freq: 220 },
          out: { type: "output.wav", in: "wt", bitDepth: "16" },
        },
      }),
    );
    expect(bad.issues.some((i) => i.severity === "error")).toBe(true);
  });

  it("CST: swapChainNodes と insertFxBeforeOutput が最小差分で FX 順序入替・自動挿入できる", () => {
    const baseText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "saw", freq: 140 },
          flt: { type: "filter.biquad", in: "osc", mode: "lowpass", freq: 1200 },
          dst: { type: "distort.drive", in: "flt", drive: 2.5 },
          lim: { type: "dyn.limiter", in: "dst", ceiling: -1.8 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      },
      null,
      2,
    );

    // flt → dst を dst → flt へ直列入替
    const swapped = swapChainNodes(baseText, "flt", "dst");
    const vSwap = validateText(swapped);
    expect(vSwap.issues).toEqual([]);
    const parsedSwap = JSON.parse(swapped) as { nodes: Record<string, { in?: string }> };
    expect(parsedSwap.nodes.dst!.in).toBe("osc");
    expect(parsedSwap.nodes.flt!.in).toBe("dst");
    expect(parsedSwap.nodes.lim!.in).toBe("flt");

    // insertFxBeforeOutput は末尾 dyn.limiter の直前に挿入する
    const inserted = insertFxBeforeOutput(swapped, "space.hyper");
    const vIns = validateText(inserted.text);
    expect(vIns.issues).toEqual([]);
    const parsedIns = JSON.parse(inserted.text) as { nodes: Record<string, { in?: string }> };
    expect(parsedIns.nodes[inserted.id]!.in).toBe("flt");
    expect(parsedIns.nodes.lim!.in).toBe(inserted.id);
    expect(parsedIns.nodes.out!.in).toBe("lim");

    // 直列でない 2 ノードは EditError
    expect(() => swapChainNodes(baseText, "osc", "lim")).toThrow();
  });
});
