import { describe, expect, it } from "vitest";
import {
  DISPERSION_MATERIALS,
  NODE_LIST,
  analyzeAudio,
  buildFlexuralDispersionIr,
  createStereoBuffer,
  evaluateAudioScore,
  renderAudioSheetRgba,
  renderGraph,
  renderLayersSheetRgba,
  validateText,
} from "../src/index";

function centroidTimeOfFilteredImpulse(buf: Float64Array, sr: number, fCenter: number): number {
  // 簡易複素バンドパス包絡（ガボール変調）で周波数 fCenter 付近のエネルギー到達重心時刻（秒）を測る
  const w = (2 * Math.PI * fCenter) / sr;
  let num = 0;
  let den = 0;
  const win = Math.max(16, Math.round(0.004 * sr));
  for (let i = 0; i < buf.length; i += 4) {
    let re = 0;
    let im = 0;
    const end = Math.min(buf.length, i + win);
    for (let k = i; k < end; k++) {
      const s = buf[k]!;
      re += s * Math.cos(w * k);
      im += s * Math.sin(w * k);
    }
    const e = re * re + im * im;
    const t = (i + win * 0.5) / sr;
    num += t * e;
    den += e;
  }
  return den > 1e-12 ? num / den : 0;
}

describe("Wave 19: 曲げ波分散・物理強化・vars・variants 尺上書き・新診断指標", () => {
  it("filter.dispersion が登録され、全 4 材質で決定性・モノラル耐性・物理曲げ波分散（高域先行・低域遅延）を満たす", () => {
    expect(NODE_LIST.some((d) => d.type === "filter.dispersion")).toBe(true);

    // インパルス応答で高周波（4kHz）が低周波（200Hz）より明確に早く到達する物理分散を確認
    const sr = 48000;
    const ir = buildFlexuralDispersionIr(sr, {
      material: "ice_sheet",
      distance: 6.0,
      thickness: 1.0,
      lowCutoff: 80,
      damping: 0.1,
      reflections: 0,
      spread: 0,
      seed: 1,
    });
    const tHigh = centroidTimeOfFilteredImpulse(ir, sr, 4000);
    const tMid = centroidTimeOfFilteredImpulse(ir, sr, 1000);
    const tLow = centroidTimeOfFilteredImpulse(ir, sr, 200);
    expect(tHigh).toBeLessThan(tMid);
    expect(tMid).toBeLessThan(tLow);
    expect(tLow - tHigh).toBeGreaterThan(0.02);

    // 全 4 材質のグラフ実行・決定性・モノラル耐性
    for (const material of DISPERSION_MATERIALS) {
      const text = JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "phys.fracture", material: "ice_crack", stress: 0, breakAt: 0, debris: 0.2, spread: 0, seed: 3 },
          disp: { type: "filter.dispersion", in: "src", material, distance: 4.0, thickness: 1.0, spread: 0.6, reflections: 0.2, mix: 1.0, seed: 5 },
          lim: { type: "dyn.limiter", in: "disp", ceiling: -1.5, fadeOut: 0.06 },
          out: { type: "output.wav", in: "lim" },
        },
      });
      const v = validateText(text);
      expect(v.issues, `material=${material}`).toEqual([]);
      const r1 = renderGraph(v.graph!);
      const r2 = renderGraph(v.graph!);
      expect(r1.buffer.left[1200]).toBe(r2.buffer.left[1200]);
      const st = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
      expect(st.summary.peakDb).toBeGreaterThan(-20);
      expect(st.summary.monoLossDb).toBeLessThanOrEqual(2.5);
      expect(st.summary.leadingSilenceMs).toBeLessThan(5.0);
    }

    // mix: 0 で原音と完全一致
    const dryText = JSON.stringify({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "osc.basic", wave: "saw", freq: 330 },
        disp: { type: "filter.dispersion", in: "src", material: "ice_sheet", distance: 5.0, mix: 0 },
        out: { type: "output.wav", in: "disp" },
      },
    });
    const dv = validateText(dryText);
    const dr = renderGraph(dv.graph!);
    const srOnly = renderGraph(dv.graph!, { targetNodeId: "src" });
    for (let i = 0; i < 500; i++) {
      expect(Math.abs(dr.buffer.left[i]! - srOnly.buffer.left[i]!)).toBeLessThan(1e-12);
    }
  });

  it("phys.fracture のステージ分離・個別ゲイン・内部 dispersion と phys.friction の stick_slip モードが機能する", () => {
    // Stage 分離: pre は breakAt より前にエネルギーが集中、rupture は breakAt 以降にエネルギーが集中
    const makeStageGraph = (extra: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          f: {
            type: "phys.fracture",
            material: "ice_crack",
            stress: 0.8,
            breakAt: 0.2,
            hardness: 0.9,
            debris: 0.7,
            size: 1.0,
            seed: 42,
            ...extra,
          },
          out: { type: "output.wav", in: "f" },
        },
      });

    const preG = validateText(makeStageGraph({ stage: "pre" })).graph!;
    const rupG = validateText(makeStageGraph({ stage: "rupture" })).graph!;
    const dispG = validateText(makeStageGraph({ stage: "rupture", dispersion: 0.85 })).graph!;
    const preBuf = renderGraph(preG).buffer;
    const rupBuf = renderGraph(rupG).buffer;
    const dispBuf = renderGraph(dispG).buffer;

    const splitIdx = Math.round(0.195 * 48000);
    const rmsSpan = (arr: Float64Array, a: number, b: number) => {
      let s = 0;
      for (let i = a; i < b; i++) s += arr[i]! * arr[i]!;
      return Math.sqrt(s / Math.max(1, b - a));
    };
    // pre は breakAt 前が鳴り、breakAt 後はほぼ無音
    expect(rmsSpan(preBuf.left, 0, splitIdx)).toBeGreaterThan(0.01);
    expect(rmsSpan(preBuf.left, Math.round(0.25 * 48000), preBuf.length)).toBeLessThan(0.002);
    // rupture は breakAt 前が完全無音、breakAt 以降が鳴る
    expect(rmsSpan(rupBuf.left, 0, splitIdx)).toBeLessThan(1e-6);
    expect(rmsSpan(rupBuf.left, splitIdx, Math.round(0.32 * 48000))).toBeGreaterThan(0.02);
    // dispersion > 0 は原音と明確に異なる波形（分散広がり）を生む
    let diffEnergy = 0;
    for (let i = splitIdx; i < rupBuf.length; i++) {
      const d = dispBuf.left[i]! - rupBuf.left[i]!;
      diffEnergy += d * d;
    }
    expect(diffEnergy).toBeGreaterThan(1.0);

    // phys.friction: stick_slip モードは continuous モードより間欠的でクレストファクターが高い
    const contRes = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fr: { type: "phys.friction", material: "ice", mode: "continuous", bodyFreq: 900, speed: 0.65, pressure: 0.7, seed: 9 },
          out: { type: "output.wav", in: "fr" },
        },
      }),
    );
    const ssRes = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fr: {
            type: "phys.friction",
            material: "ice",
            mode: "stick_slip",
            intermittency: 0.85,
            tension: 0.65,
            bodyFreq: 900,
            speed: 0.65,
            pressure: 0.7,
            seed: 9,
          },
          out: { type: "output.wav", in: "fr" },
        },
      }),
    );
    expect(contRes.issues).toEqual([]);
    expect(ssRes.issues).toEqual([]);
    const contOut = renderGraph(contRes.graph!);
    const ssOut = renderGraph(ssRes.graph!);
    const contStats = analyzeAudio(contOut.buffer, contOut.stereoBeforeMono, contRes.graph!.audio);
    const ssStats = analyzeAudio(ssOut.buffer, ssOut.stereoBeforeMono, ssRes.graph!.audio);
    expect(ssStats.summary.peakDb).toBeGreaterThan(-18);
    expect(ssStats.summary.leadingSilenceMs).toBeLessThan(5.0);
    expect(ssStats.summary.crestDb).toBeGreaterThan(contStats.summary.crestDb + 2.0);
  });

  it("phys.debris の dust / spanSec / ampDecay と phys.modal の tonality / dampingSlope が期待通り効く", () => {
    // phys.debris: spanSec を固定すると audio.duration が長くなっても後半（0.7s〜1.4s）は静かに収束する
    const buildDebris = (duration: number, extra: Record<string, unknown>) =>
      validateText(
        JSON.stringify({
          version: 1,
          audio: { duration, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            d: { type: "phys.debris", material: "ice_shards", amount: 0.7, cascade: 0.6, seed: 21, ...extra },
            out: { type: "output.wav", in: "d" },
          },
        }),
      ).graph!;

    const longAuto = renderGraph(buildDebris(1.5, {})).buffer;
    const longControlled = renderGraph(buildDebris(1.5, { dust: 0, spanSec: 0.35, ampDecay: 24 })).buffer;

    const tailRms = (arr: Float64Array) => {
      const start = Math.round(0.8 * 48000);
      let s = 0;
      for (let i = start; i < arr.length; i++) s += arr[i]! * arr[i]!;
      return Math.sqrt(s / Math.max(1, arr.length - start));
    };
    expect(tailRms(longControlled.left)).toBeLessThan(tailRms(longAuto.left) * 0.25);

    // phys.modal: tonality を 0 にすると flatness が上がり無音程衝突寄りになる + dampingSlope で高域が速く減衰
    const tonalG = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          m: { type: "phys.modal", material: "ice", freq: 1100, modes: 8, decay: 0.25, brightness: 0.8, tonality: 1.0, dampingSlope: 1.0, seed: 5 },
          out: { type: "output.wav", in: "m" },
        },
      }),
    ).graph!;
    const impactG = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          m: { type: "phys.modal", material: "ice", freq: 1100, modes: 8, decay: 0.25, brightness: 0.8, tonality: 0.0, dampingSlope: 2.5, seed: 5 },
          out: { type: "output.wav", in: "m" },
        },
      }),
    ).graph!;
    const tOut = renderGraph(tonalG);
    const iOut = renderGraph(impactG);
    const tSt = analyzeAudio(tOut.buffer, tOut.stereoBeforeMono, tonalG.audio);
    const iSt = analyzeAudio(iOut.buffer, iOut.stereoBeforeMono, impactG.audio);
    expect(iSt.summary.peakDb).toBeGreaterThan(-24);
    expect(iSt.summary.flatness).toBeGreaterThan(tSt.summary.flatness);
  });

  it("vars 計算変数・seq.trigger / keys の $var 相対時刻式・variants の audio.duration 上書きを正しく検証＆解決する", () => {
    const graphObj = {
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
      params: {
        stress: { type: "number", value: 0.8, min: 0, max: 1 },
        seed: { type: "int", value: 10, min: 0, max: 999 },
      },
      vars: {
        breakAt: "clamp($stress * 0.25, 0, 0.35)",
        t1: "$breakAt * 0.4",
        t2: "$breakAt * 0.85",
        seedNext: "$seed + 3",
      },
      variants: {
        short_snap: { audio: { duration: 0.55 }, stress: 0.0, seed: 20 },
        long_split: { audio: { duration: 1.6 }, stress: 1.0, seed: 30 },
      },
      nodes: {
        click: { type: "phys.modal", material: "ice", freq: 2400, decay: 0.02, tonality: 0.2, seed: "$seedNext" },
        seq: {
          type: "seq.trigger",
          in: "click",
          notes: [
            { at: 0, freq: 440, dur: 0.02 },
            { at: "$t1", freq: 520, dur: 0.02 },
            { at: "$t2", freq: 640, dur: 0.02 },
          ],
          seed: "$seed",
        },
        crunch: {
          type: "phys.crunch",
          material: "crust_snow",
          force: { keys: [[0, 0.2, "linear"], ["$breakAt", 1.2, "outExpo"], ["$breakAt + 0.2", 0.0]] },
          seed: "$seed",
        },
        mix: { type: "mix.layers", in1: "seq", gain1: 0, in2: "crunch", gain2: -2, offset2: "$breakAt" },
        lim: { type: "dyn.limiter", in: "mix", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim" },
      },
    };
    const text = JSON.stringify(graphObj);

    const defRes = validateText(text);
    expect(defRes.issues).toEqual([]);
    expect(defRes.graph!.vars?.breakAt).toBeCloseTo(0.2, 6);
    expect(defRes.graph!.vars?.t1).toBeCloseTo(0.08, 6);
    expect(defRes.graph!.vars?.seedNext).toBe(13);
    expect(defRes.graph!.variantAudio?.short_snap?.duration).toBe(0.55);
    expect(defRes.graph!.variantAudio?.long_split?.duration).toBe(1.6);

    // variant 適用時に audio.duration と vars が連動して切り替わる
    const shortRes = validateText(text, { variant: "short_snap" });
    expect(shortRes.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(shortRes.graph!.audio.duration).toBe(0.55);
    expect(shortRes.graph!.vars?.breakAt).toBe(0);

    const longRes = validateText(text, { variant: "long_split" });
    expect(longRes.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(longRes.graph!.audio.duration).toBe(1.6);
    expect(longRes.graph!.vars?.breakAt).toBeCloseTo(0.25, 6);

    // エラー検出: vars 循環 (E_CYCLE), 未使用 var (W_UNUSED_VAR), variants に直接 duration を書いたときのヒント
    const cycRes = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        vars: { a: "$b + 1", b: "$a + 1" },
        nodes: { o: { type: "osc.basic", freq: "$a" }, out: { type: "output.wav", in: "o" } },
      }),
    );
    expect(cycRes.issues.some((i) => i.code === "E_CYCLE")).toBe(true);

    const unusedVarRes = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        vars: { unusedV: "440 * 2" },
        nodes: { o: { type: "osc.basic", freq: 440 }, out: { type: "output.wav", in: "o" } },
      }),
    );
    expect(unusedVarRes.issues.some((i) => i.code === "W_UNUSED_VAR")).toBe(true);

    const badVarDurRes = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        variants: { short: { duration: 0.2 } },
        nodes: { o: { type: "osc.basic", freq: 440 }, out: { type: "output.wav", in: "o" } },
      }),
    );
    const durErr = badVarDurRes.issues.find((i) => i.code === "E_BAD_REF");
    expect(durErr).toBeDefined();
    expect(durErr?.hint).toContain('"audio"');
  });

  it("Audio Sheet の zoom 描画と 12 個密集マーカーの重なり回避が安全・決定的に動作する", () => {
    const res = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          f: { type: "phys.fracture", material: "ice_crack", stress: 0.6, breakAt: 0.15, dispersion: 0.6, seed: 5 },
          out: { type: "output.wav", in: "f" },
        },
      }),
    );
    const ren = renderGraph(res.graph!);
    const st = analyzeAudio(ren.buffer, ren.stereoBeforeMono, res.graph!.audio);
    const denseMarkers = Array.from({ length: 12 }, (_, i) => ({
      timeSec: 0.15 + i * 0.002,
      label: `layerName_${i + 1}`,
    }));

    const fullImg = renderAudioSheetRgba("dense", ren.buffer, st, denseMarkers);
    const zoomImg1 = renderAudioSheetRgba("dense", ren.buffer, st, denseMarkers, { zoom: { startSec: 0, endSec: 0.25 } });
    const zoomImg2 = renderAudioSheetRgba("dense", ren.buffer, st, denseMarkers, { zoom: { startSec: 0, endSec: 0.25 } });
    expect(zoomImg1.width).toBe(1200);
    expect(zoomImg1.height).toBe(760);
    expect(zoomImg1.data).toEqual(zoomImg2.data);
    // 全体シートとズームシートは異なる画像になっている
    let diffPixels = 0;
    for (let i = 0; i < fullImg.data.length; i += 4) {
      if (fullImg.data[i] !== zoomImg1.data[i]) diffPixels++;
    }
    expect(diffPixels).toBeGreaterThan(10000);

    const layersZoom = renderLayersSheetRgba(
      "dense",
      [{ slot: 1, nodeId: "f", offsetSec: 0.15, gainDb: 0, buffer: ren.buffer }],
      1.0,
      48000,
      { zoom: { startSec: 0, endSec: 0.25 } },
    );
    expect(layersZoom.width).toBe(1200);
    expect(layersZoom.height).toBeGreaterThan(100);
  });

  it("W_TAIL_RESURGENCE（後半再膨張）と W_TONAL_REPEAT（非調性 SE での孤立狭帯域ピーク反復）を検知・減点し、純音コインには誤爆しない", () => {
    const sr = 48000;
    const dur = 1.0;
    const n = sr;
    const audio = { duration: dur, sampleRate: sr, channels: 2 as const, loop: false, numSamples: n };

    // 1) テール再膨張波形: 0.06s で主ピーク→破片テールが連続して鳴りつつ谷（約 -11dB）へ落ち→0.78s で砂雨が主ピーク並みに再膨張
    const resurge = createStereoBuffer(n);
    let rng = 1234567;
    const nextN = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return (rng / 4294967296) * 2 - 1;
    };
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const head = Math.exp(-Math.pow((t - 0.06) / 0.05, 2)) * 0.65;
      const bed = 0.16 * Math.exp(-t / 1.2);
      const tail = Math.exp(-Math.pow((t - 0.78) / 0.08, 2)) * 0.56;
      const fade = i < 48 ? i / 48 : i > n - 1200 ? (n - i) / 1200 : 1;
      const v = nextN() * (head + bed + tail) * fade;
      resurge.left[i] = v;
      resurge.right[i] = v;
    }
    const rStats = analyzeAudio(resurge, resurge, audio);
    expect(rStats.summary.tailResurgenceDb).toBeGreaterThanOrEqual(6.0);
    expect(rStats.warnings.map((w) => w.code)).toContain("W_TAIL_RESURGENCE");
    const rScore = evaluateAudioScore(rStats);
    expect(rScore.breakdown.envelope).toBeLessThan(20);

    // 1b) 無音谷を挟む独立した 2 歩の足音（マルチイベント）には W_TAIL_RESURGENCE を誤爆しない
    const twoSteps = createStereoBuffer(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const step1 = Math.exp(-Math.pow((t - 0.05) / 0.03, 2)) * 0.65;
      const step2 = Math.exp(-Math.pow((t - 0.62) / 0.03, 2)) * 0.62;
      const fade = i < 48 ? i / 48 : i > n - 1200 ? (n - i) / 1200 : 1;
      const v = nextN() * (step1 + step2) * fade;
      twoSteps.left[i] = v;
      twoSteps.right[i] = v;
    }
    const tsStats = analyzeAudio(twoSteps, twoSteps, audio);
    expect(tsStats.warnings.map((w) => w.code)).not.toContain("W_TAIL_RESURGENCE");

    // 2) 非調性 SE での木琴化（広帯域ノイズ衝撃に 1094Hz の孤立サイン波スパイクが連続して鳴る）
    const marimbaBug = createStereoBuffer(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.35) * (i < 48 ? i / 48 : 1) * (i > n - 1200 ? (n - i) / 1200 : 1);
      const noise = nextN() * 0.25 * env;
      const spike = Math.sin(2 * Math.PI * 1094 * t) * 0.42 * env;
      marimbaBug.left[i] = noise + spike;
      marimbaBug.right[i] = noise + spike;
    }
    const mStats = analyzeAudio(marimbaBug, marimbaBug, audio);
    expect(mStats.summary.tonalSpikeHz).not.toBeNull();
    expect(Math.abs(mStats.summary.tonalSpikeHz! - 1094)).toBeLessThan(90);
    expect(mStats.summary.tonalSpikeRepeatCount).toBeGreaterThanOrEqual(3);
    expect(mStats.warnings.map((w) => w.code)).toContain("W_TONAL_REPEAT");
    const mScore = evaluateAudioScore(mStats);
    expect(mScore.breakdown.timbre).toBeLessThan(20);

    // 3) 意図的な純音 UI コイン（2 音メロディ）には W_TONAL_REPEAT も W_TAIL_RESURGENCE も誤爆しない
    const coinG = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          seq: {
            type: "seq.notes",
            wave: "triangle",
            notes: [
              { at: 0, freq: "note('B5')", dur: 0.08 },
              { at: 0.08, freq: "note('E6')", dur: 0.32 },
            ],
            attack: 0.002,
            decay: 0.24,
            sustain: 0.1,
            release: 0.08,
          },
          lim: { type: "dyn.limiter", in: "seq", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim" },
        },
      }),
    ).graph!;
    const cOut = renderGraph(coinG);
    const cStats = analyzeAudio(cOut.buffer, cOut.stereoBeforeMono, coinG.audio);
    expect(cStats.warnings.map((w) => w.code)).not.toContain("W_TONAL_REPEAT");
    expect(cStats.warnings.map((w) => w.code)).not.toContain("W_TAIL_RESURGENCE");
  });
});
