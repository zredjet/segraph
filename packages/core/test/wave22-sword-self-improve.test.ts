import { describe, expect, it } from "vitest";
import { analyzeAudio, renderGraph, validateText } from "../src/index";

describe("Wave 22 Self-Improve DSP & Diagnostics (TruePeak Limiter, phys.blade Zero-Gate, distort.shaper Prime, spectral.soothe Pre-Ring Guard, Smart --layers)", () => {
  it("dyn.limiter の truePeak: true が高域金属トランジェントの ISP 超過（W_CLIPPING）を ceiling 以下へ確実に抑える", () => {
    const makeGraph = (truePeak: boolean) =>
      JSON.stringify({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          blade: {
            type: "phys.blade",
            model: "parry_ring",
            intensity: 1.4,
            pitch: 1450,
            edge: 1.0,
            slide: 0.4,
            whoosh: 0.2,
            decay: 0.35,
            seed: 42,
          },
          bright: {
            type: "filter.eq3",
            in: "blade",
            lowFreq: 200,
            lowGain: -6,
            midFreq: 4200,
            midGain: 8,
            highFreq: 9500,
            highGain: 10,
          },
          drive: {
            type: "distort.drive",
            in: "bright",
            mode: "hard",
            drive: 10,
            tone: 18000,
            mix: 1.0,
          },
          limit: {
            type: "dyn.limiter",
            in: "drive",
            ceiling: -1.5,
            release: 0.04,
            dcBlock: true,
            fadeOut: 0.03,
            truePeak,
          },
          out: { type: "output.wav", in: "limit", bitDepth: "16" },
        },
      });

    const offComp = validateText(makeGraph(false));
    expect(offComp.graph).toBeDefined();
    const offRes = renderGraph(offComp.graph!);
    const offStats = analyzeAudio(offRes.buffer, offRes.stereoBeforeMono, offComp.graph!.audio);

    const onComp = validateText(makeGraph(true));
    expect(onComp.graph).toBeDefined();
    const onRes = renderGraph(onComp.graph!);
    const onStats = analyzeAudio(onRes.buffer, onRes.stereoBeforeMono, onComp.graph!.audio);

    // truePeak: false では ISP オーバーシュートが起き得る高域クリップ信号でも、truePeak: true は ceiling (-1.5dB) 以内かつ W_CLIPPING ゼロ
    expect(offStats.summary.truePeakDbtp).toBeGreaterThan(-1.4);
    expect(onStats.summary.truePeakDbtp).toBeLessThanOrEqual(-1.45);
    expect(onStats.warnings.some((w) => w.code === "W_CLIPPING")).toBe(false);
  });

  it("phys.blade が intensity=0 の無音・待機区間で初期ショック・火花スパイクを誤発火しない", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        delayed: {
          type: "phys.blade",
          model: "parry_ring",
          intensity: { keys: [[0, 0.0, "linear"], [0.15, 0.0, "outExpo"], [0.16, 1.2, "outExpo"], [0.45, 0.01]] },
          pitch: 920,
          edge: 0.9,
          seed: 7,
        },
        out: { type: "output.wav", in: "delayed", bitDepth: "16" },
      },
    });
    const comp = validateText(graphText);
    expect(comp.graph).toBeDefined();
    const res = renderGraph(comp.graph!);
    // 先頭 100ms（intensity=0 区間）は完全無音であること
    let maxEarly = 0;
    for (let i = 0; i < 4800; i++) {
      maxEarly = Math.max(maxEarly, Math.abs(res.buffer.left[i]!), Math.abs(res.buffer.right[i]!));
    }
    expect(maxEarly).toBeLessThan(1e-9);
    // 160ms 以降の立ち上がり後はしっかり発音すること
    let maxLate = 0;
    for (let i = 7200; i < res.buffer.length; i++) {
      maxLate = Math.max(maxLate, Math.abs(res.buffer.left[i]!), Math.abs(res.buffer.right[i]!));
    }
    expect(maxLate).toBeGreaterThan(0.15);
  });

  it("distort.shaper (soft_clip + default asym) がゼロ立ち上がり入力で t=0 起動クリックを発生しない", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "noise.color", color: "pink", seed: 1 },
        env: {
          type: "env.curve",
          in: "src",
          level: { keys: [[0, 0, "linear"], [0.02, 0, "outQuad"], [0.04, 0.8, "outExpo"], [0.25, 0]] },
        },
        shp: {
          type: "distort.shaper",
          in: "env",
          mode: "soft_clip",
          drive: 1.6,
          asym: 0.15,
          filterPos: "post",
          filterMode: "lowpass",
          filterFreq: 10600,
          wet: 1.0,
        },
        out: { type: "output.wav", in: "shp", bitDepth: "16" },
      },
    });
    const comp = validateText(graphText);
    expect(comp.graph).toBeDefined();
    const res = renderGraph(comp.graph!);
    // 無音区間 0..15ms に起動ステップクリックが出ていないこと
    let maxEarly = 0;
    for (let i = 0; i < 720; i++) {
      maxEarly = Math.max(maxEarly, Math.abs(res.buffer.left[i]!), Math.abs(res.buffer.right[i]!));
    }
    expect(maxEarly).toBeLessThan(1e-5);
  });

  it("spectral.soothe が遅延着弾トランジェント手前の t=0..1ms へ孤立 STFT プリリンギングクリックを漏出しない", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        blade: {
          type: "phys.blade",
          model: "heavy_cleave",
          intensity: 1.0,
          pitch: 420,
          edge: 0.9,
          seed: 19,
        },
        mix: {
          type: "mix.layers",
          in1: "blade",
          offset1: 0.016,
          gain1: 0,
        },
        soothe: {
          type: "spectral.soothe",
          in: "mix",
          depth: 11.5,
          sharpness: 5.5,
          focusLow: 380,
          focusHigh: 9500,
          mode: "hard",
          fftSize: "1024",
          mix: 0.9,
        },
        out: { type: "output.wav", in: "soothe", bitDepth: "16" },
      },
    });
    const comp = validateText(graphText);
    expect(comp.graph).toBeDefined();
    const res = renderGraph(comp.graph!);
    // 0..5ms（着弾 16ms より十分手前の無音区間）に逆流クリックが出ていないこと
    let maxEarly = 0;
    for (let i = 0; i < 240; i++) {
      maxEarly = Math.max(maxEarly, Math.abs(res.buffer.left[i]!), Math.abs(res.buffer.right[i]!));
    }
    expect(maxEarly).toBeLessThan(1e-4);
    const stats = analyzeAudio(res.buffer, res.stereoBeforeMono, comp.graph!.audio);
    expect(stats.summary.peakTimeMs).toBeGreaterThan(10);
  });

  it("並列空間バスを持つグラフで既定の layers 収集が下流の 2 系統バスではなく入力数最多の主ミキサーを選ぶ", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        a: { type: "noise.color", color: "white", seed: 1 },
        b: { type: "noise.color", color: "pink", seed: 2 },
        c: { type: "noise.color", color: "brown", seed: 3 },
        d: { type: "osc.basic", wave: "sine", freq: 440 },
        mainMix: {
          type: "mix.layers",
          in1: "a",
          in2: "b",
          in3: "c",
          in4: "d",
          gain1: -12,
          gain2: -12,
          gain3: -12,
          gain4: -12,
        },
        rev: { type: "space.reverb", in: "mainMix", decay: 0.4, mix: 1.0 },
        spaceBus: {
          type: "mix.layers",
          in1: "mainMix",
          in2: "rev",
          gain1: 0,
          gain2: -9,
        },
        out: { type: "output.wav", in: "spaceBus", bitDepth: "16" },
      },
    });
    const comp = validateText(graphText);
    expect(comp.graph).toBeDefined();
    const res = renderGraph(comp.graph!);
    expect(res.layers.map((l) => l.nodeId)).toEqual(["a", "b", "c", "d"]);
    // 明示指定なら下流の spaceBus も従来通り取得できる
    const explicit = renderGraph(comp.graph!, { layersNodeId: "spaceBus" });
    expect(explicit.layers.map((l) => l.nodeId)).toEqual(["mainMix", "rev"]);
  });

  it("回帰 (tri-review C2): spectral.soothe が t=0 から非無音信号が入るグラフの先頭 10ms で STFT 窓正規化スパイクを起こさない", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        nz: { type: "noise.color", color: "pink", seed: 11, gain: -6 },
        ring: { type: "osc.basic", wave: "sine", freq: 2400, gain: -6 },
        mix: { type: "mix.layers", in1: "nz", in2: "ring", gain1: 0, gain2: 0 },
        soothe: {
          type: "spectral.soothe",
          in: "mix",
          depth: 12,
          sharpness: 5.5,
          focusLow: 360,
          focusHigh: 7200,
          mode: "hard",
          fftSize: "1024",
          mix: 0.92,
        },
        out: { type: "output.wav", in: "soothe", bitDepth: "16" },
      },
    });
    const comp = validateText(graphText);
    expect(comp.graph).toBeDefined();
    const res = renderGraph(comp.graph!, { captureAllNodes: true });
    const pre = res.nodeBuffers!.get("mix")!;
    const post = res.nodeBuffers!.get("soothe")!;
    let prePeak10 = 0;
    let postPeak10 = 0;
    const n10 = Math.round(48000 * 0.01);
    for (let i = 0; i < n10; i++) {
      prePeak10 = Math.max(prePeak10, Math.abs(pre.left[i]!), Math.abs(pre.right[i]!));
      postPeak10 = Math.max(postPeak10, Math.abs(post.left[i]!), Math.abs(post.right[i]!));
    }
    expect(prePeak10).toBeGreaterThan(0.1);
    // 旧 start=0 実装では 0.23ms で +12..+24dB 爆発していた。COLA 正規化後は入力比 +3dB 未満に収まること
    expect(postPeak10).toBeLessThan(prePeak10 * 1.4);
  });

  it("回帰 (tri-review L2): mix.layers の変調ゲイン（modulated）が layers[].gainDb に実効ピーク基準で反映される", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        cv: { type: "mod.motion", channel: "speed", inlineKeys: "0:0, 0.12:0.5, 0.25:0" },
        src: { type: "osc.basic", wave: "sine", freq: 440, gain: -6 },
        mix: {
          type: "mix.layers",
          in1: "src",
          gain1: { base: -18, mod: "cv", amount: 12 },
        },
        out: { type: "output.wav", in: "mix", bitDepth: "16" },
      },
    });
    const comp = validateText(graphText);
    expect(comp.graph).toBeDefined();
    const res = renderGraph(comp.graph!);
    expect(res.layers.length).toBe(1);
    // ピーク時の cv=0.5 なので -18 + 6 = -12 dB 付近（旧実装の固定 0 dB ではないこと）
    expect(res.layers[0]!.gainDb).toBeLessThan(-10);
    expect(res.layers[0]!.gainDb).toBeGreaterThan(-14);
  });
});
