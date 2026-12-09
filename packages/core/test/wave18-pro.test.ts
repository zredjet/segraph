import { describe, expect, it } from "vitest";
import {
  NODE_LIST,
  STUTTER_MODES,
  SUBHARMONIC_MODES,
  analyzeAudio,
  buildStutterSchedule,
  insertParallelFxSplit,
  renderGraph,
  sampleSubharmonicPreview,
  validateText,
} from "../src/index";

describe("Wave 18 Pro DSP & CST Ops", () => {
  it("osc.subharmonic と time.stutter がノード一覧に登録され総数が 136 以上", () => {
    const types = new Set(NODE_LIST.map((d) => d.type));
    expect(types.has("osc.subharmonic")).toBe(true);
    expect(types.has("time.stutter")).toBe(true);
    expect(NODE_LIST.length).toBeGreaterThanOrEqual(136);
  });

  it("osc.subharmonic 全 5 モードが破綻せず、モノラル耐性とループ連続性を満たす", () => {
    for (const mode of SUBHARMONIC_MODES) {
      const text = JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          sub: { type: "osc.subharmonic", mode, freq: 180, subMix: 0.78, subSine: 0.6, brass: 0.72, dropDepth: 0.3, drive: 0.4, spread: 0.5 },
          out: { type: "output.wav", in: "sub" },
        },
      });
      const v = validateText(text);
      expect(v.issues, `mode=${mode}`).toEqual([]);
      const r1 = renderGraph(v.graph!);
      const r2 = renderGraph(v.graph!);
      expect(r1.buffer.left[1000]).toBe(r2.buffer.left[1000]);
      const st = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
      expect(st.summary.peakDb).toBeGreaterThan(-18);
      expect(st.summary.monoLossDb).toBeLessThanOrEqual(1.2);
    }

    // loop: true シーム連続性
    const loopText = JSON.stringify({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        sub: { type: "osc.subharmonic", mode: "mecha_hum", freq: 120, subMix: 0.7, subSine: 0.6, brass: 0.5, dropDepth: 0, spread: 0.35 },
        out: { type: "output.wav", in: "sub" },
      },
    });
    const lv = validateText(loopText);
    expect(lv.issues).toEqual([]);
    const lr = renderGraph(lv.graph!);
    const lst = analyzeAudio(lr.buffer, lr.stereoBeforeMono, lv.graph!.audio);
    expect(lst.loopSeam).not.toBeNull();
    expect(lst.loopSeam!.sampleJump).toBeLessThanOrEqual(0.06);

    // プレビュー関数
    const prev = sampleSubharmonicPreview("braaam", 160, 0.8, 0.7, 0.4);
    expect(prev.ratios.length).toBe(6);
    expect(prev.ratios[0]!.div).toBe(1);
    expect(prev.ratios[5]!.div).toBe(6);
    expect(prev.wave.length).toBe(96);
  });

  it("time.stutter 全 6 モードが正常にレンダリングされ、スケジュールが決定的かつ wet=0 で原音一致する", () => {
    for (const mode of STUTTER_MODES) {
      const text = JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.wavetable", bank: "cyber", freq: 440, morph: 0.4 },
          stut: { type: "time.stutter", in: "osc", mode, rate: 12, accel: 0.5, sliceMs: 40, pitchStep: 1.5, reverseProb: 0.3, filterSweep: 0.5, wet: 0.9, seed: 11 },
          out: { type: "output.wav", in: "stut" },
        },
      });
      const v = validateText(text);
      expect(v.issues, `mode=${mode}`).toEqual([]);
      const r1 = renderGraph(v.graph!);
      const r2 = renderGraph(v.graph!);
      expect(r1.buffer.left[4096]).toBe(r2.buffer.left[4096]);
      const st = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
      expect(st.summary.peakDb).toBeGreaterThan(-24);

      const sched = buildStutterSchedule(0.5, mode, 12, 0.5, 1.5, 0.3, 0.2, 11);
      expect(sched.length).toBeGreaterThanOrEqual(3);
    }

    // wet=0 は入力と完全一致
    const dryText = JSON.stringify({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        osc: { type: "osc.basic", wave: "sine", freq: 440 },
        stut: { type: "time.stutter", in: "osc", mode: "accel", rate: 14, wet: 0 },
        out: { type: "output.wav", in: "stut" },
      },
    });
    const dv = validateText(dryText);
    const dr = renderGraph(dv.graph!);
    const oscOnly = renderGraph(dv.graph!, { targetNodeId: "osc" });
    for (let i = 0; i < 200; i++) {
      expect(Math.abs(dr.buffer.left[i]! - oscOnly.buffer.left[i]!)).toBeLessThan(1e-9);
    }
  });

  it("insertParallelFxSplit が parallel_send と multiband_split を検証 0 エラーで最小差分挿入する", () => {
    const baseText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.subharmonic", mode: "braaam", freq: 180 },
          limit: { type: "dyn.limiter", in: "osc", ceiling: -1.5 },
          out: { type: "output.wav", in: "limit" },
        },
      },
      null,
      2,
    );

    const par = insertParallelFxSplit(baseText, "parallel_send", "distort.shaper");
    expect(par.ids.length).toBe(2);
    const pv = validateText(par.text);
    expect(pv.issues).toEqual([]);
    const pr = renderGraph(pv.graph!);
    expect(pr.buffer.length).toBeGreaterThan(1000);

    const mb = insertParallelFxSplit(baseText, "multiband_split", "distort.shaper");
    expect(mb.ids.length).toBe(4);
    const mv = validateText(mb.text);
    expect(mv.issues).toEqual([]);
    const mr = renderGraph(mv.graph!);
    expect(mr.buffer.length).toBeGreaterThan(1000);
  });
});
