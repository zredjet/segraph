import { describe, expect, it } from "vitest";
import {
  MAX_MIX_LAYERS,
  analyzeAudio,
  createStereoBuffer,
  evaluateAudioScore,
  renderAudioSheetRgba,
  renderCompareSheetRgba,
  renderGraph,
  validateText,
} from "../src/index";

describe("Wave 20: バリアント検証一貫化・診断時刻＆スコア連動・fracture 収束・16層ミキサー・2D ラベル＆compare・dispersion panSweep", () => {
  it("validateText が variants 全件の解決値を自動検証し、特定バリアントの W_RANGE / E_RANGE の path と variant 名を明示する", () => {
    const graphText = JSON.stringify({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      params: {
        shards: { type: "number", value: 0.8, min: 0.2, max: 1.4 },
      },
      variants: {
        safe_var: { shards: 0.6 },
        over_var: { shards: 1.3 },
      },
      nodes: {
        // shards=0.8 では debris=0.8 (<=1.0 OK) だが、over_var では debris=1.3 (> min..max 1.0 で W_RANGE)
        frac: { type: "phys.fracture", material: "ice_crack", stage: "debris", stress: 0, breakAt: 0, debris: "$shards", seed: 1 },
        out: { type: "output.wav", in: "frac" },
      },
    });

    const res = validateText(graphText);
    const varWarn = res.issues.find((i) => i.code === "W_RANGE" && i.path.includes("over_var"));
    expect(varWarn).toBeDefined();
    expect(varWarn?.path).toContain("nodes.frac.debris");
    expect(varWarn?.message).toContain("[variant:over_var]");
    // safe_var には W_RANGE が出ない
    expect(res.issues.some((i) => i.path.includes("safe_var"))).toBe(false);
  });

  it("phys.fracture の stage: 'debris' に spanSec / ampDecay が効き、既定値 0 は従来と完全一致する", () => {
    const makeGraph = (extra: Record<string, unknown>) =>
      validateText(
        JSON.stringify({
          version: 1,
          audio: { duration: 1.4, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            f: { type: "phys.fracture", material: "ice_crack", stage: "debris", stress: 0, breakAt: 0, debris: 0.85, seed: 31, ...extra },
            out: { type: "output.wav", in: "f" },
          },
        }),
      ).graph!;

    const baseBuf = renderGraph(makeGraph({})).buffer;
    const explicitZeroBuf = renderGraph(makeGraph({ spanSec: 0, ampDecay: 0 })).buffer;
    for (let i = 0; i < 4000; i += 20) {
      expect(explicitZeroBuf.left[i]).toBe(baseBuf.left[i]);
    }

    const shortControlled = renderGraph(makeGraph({ spanSec: 0.25, ampDecay: 24 })).buffer;
    const spanRms = (arr: Float64Array, startSec: number, endSec: number) => {
      const s0 = Math.round(startSec * 48000);
      const s1 = Math.min(arr.length, Math.round(endSec * 48000));
      let sq = 0;
      for (let i = s0; i < s1; i++) sq += arr[i]! * arr[i]!;
      return Math.sqrt(sq / Math.max(1, s1 - s0));
    };
    // spanSec: 0.25 以降は破片が完全に収束し、0.01〜0.25s にはしっかり鳴っている
    expect(spanRms(shortControlled.left, 0.35, 1.4)).toBeLessThan(spanRms(baseBuf.left, 0.35, 1.4) * 0.15);
    expect(spanRms(shortControlled.left, 0.01, 0.25)).toBeGreaterThan(0.01);
  });

  it("mix.layers が最大 16 層入力と layersNodeId によるサブバス単体抽出に対応する", () => {
    expect(MAX_MIX_LAYERS).toBe(16);
    const nodes: Record<string, Record<string, unknown>> = {};
    const mainMix: Record<string, unknown> = { type: "mix.layers" };
    // 10 系統を直接 mix.layers へ接続 + 小バス subBus も併用
    for (let k = 1; k <= 10; k++) {
      const id = `src${k}`;
      nodes[id] = { type: "osc.basic", wave: "sine", freq: 220 + k * 55, gain: -22 };
      mainMix[`in${k}`] = id;
      mainMix[`gain${k}`] = -6;
      mainMix[`offset${k}`] = (k - 1) * 0.01;
    }
    nodes.subA = { type: "osc.basic", wave: "sine", freq: 500, gain: -18 };
    nodes.subB = { type: "osc.basic", wave: "triangle", freq: 900, gain: -18 };
    nodes.subBus = { type: "mix.layers", in1: "subA", gain1: -2, in2: "subB", gain2: -5, offset2: 0.03 };
    mainMix.in11 = "subBus";
    mainMix.gain11 = -3;
    mainMix.offset11 = 0.02;
    nodes.mainMix = mainMix;
    nodes.lim = { type: "dyn.limiter", in: "mainMix", ceiling: -1.5, fadeOut: 0.04 };
    nodes.out = { type: "output.wav", in: "lim" };

    const compiled = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes,
      }),
    );
    expect(compiled.issues).toEqual([]);

    const renMain = renderGraph(compiled.graph!);
    expect(renMain.layers.length).toBe(11);

    // layersNodeId で subBus の中身 2 層だけ抽出できる（Audio Sheet 用 markers は最終 mainMix を維持）
    const renSub = renderGraph(compiled.graph!, { layersNodeId: "subBus" });
    expect(renSub.layers.map((l) => l.nodeId)).toEqual(["subA", "subB"]);
    expect(renSub.markers.length).toBeGreaterThanOrEqual(9);
  });

  it("filter.dispersion の panSweep が左→右 (-1) / 右→左 (+1) へ亀裂移動パンを描き、モノラル耐性も維持する", () => {
    const runSweep = (panSweep: number) => {
      const res = validateText(
        JSON.stringify({
          version: 1,
          audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            src: { type: "phys.fracture", material: "ice_crack", stage: "rupture", stress: 0, breakAt: 0, spread: 0, seed: 7 },
            disp: { type: "filter.dispersion", in: "src", material: "ice_sheet", distance: 5.5, thickness: 0.9, reflections: 0.25, spread: 0.35, panSweep, mix: 1.0, seed: 3 },
            out: { type: "output.wav", in: "disp" },
          },
        }),
      );
      expect(res.issues).toEqual([]);
      const ren = renderGraph(res.graph!);
      const stats = analyzeAudio(ren.buffer, ren.stereoBeforeMono, res.graph!.audio);
      return { buf: ren.buffer, stats };
    };

    const lr = runSweep(-1.0); // 左→右
    const rl = runSweep(1.0);  // 右→左

    const lrRatio = (buf: { left: Float64Array; right: Float64Array }, aSec: number, bSec: number) => {
      const a = Math.round(aSec * 48000);
      const b = Math.round(bSec * 48000);
      let eL = 0;
      let eR = 0;
      for (let i = a; i < b; i++) {
        eL += buf.left[i]! * buf.left[i]!;
        eR += buf.right[i]! * buf.right[i]!;
      }
      return Math.log((eR + 1e-12) / (eL + 1e-12)); // >0 = 右寄り, <0 = 左寄り
    };

    // panSweep = -1（左→右）: 序盤（0-25ms）は左寄り、後半（55-140ms）は右寄りへ明確にシフト
    const earlyLR = lrRatio(lr.buf, 0.0, 0.025);
    const lateLR = lrRatio(lr.buf, 0.055, 0.14);
    expect(lateLR).toBeGreaterThan(earlyLR + 0.4);
    expect(lr.stats.summary.monoLossDb).toBeLessThanOrEqual(1.8);

    // panSweep = +1（右→左）: 逆方向（序盤は右寄り、後半は左寄り）
    const earlyRL = lrRatio(rl.buf, 0.0, 0.025);
    const lateRL = lrRatio(rl.buf, 0.055, 0.14);
    expect(earlyRL).toBeGreaterThan(lateRL + 0.4);
    expect(rl.stats.summary.monoLossDb).toBeLessThanOrEqual(1.8);
  });

  it("テール再膨張・孤立ピーク反復の発生時刻が summary に記録され、中程度以上の発生でもスコアへ反映される", () => {
    const sr = 48000;
    const n = sr;
    const audio = { duration: 1.0, sampleRate: sr, channels: 2 as const, loop: false, numSamples: n };
    let rng = 9876543;
    const nextN = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return (rng / 4294967296) * 2 - 1;
    };

    // 1) 中程度の後半再膨張（警告しきい値未満でも @620ms 付近の時刻記録＋スコア減点＆提案が出る）
    const bufResurge = createStereoBuffer(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const head = Math.exp(-Math.pow((t - 0.05) / 0.04, 2)) * 0.72;
      const bed = 0.06 * Math.exp(-t / 1.0);
      const bump = Math.exp(-Math.pow((t - 0.62) / 0.06, 2)) * 0.34;
      const fade = i < 48 ? i / 48 : i > n - 1200 ? (n - i) / 1200 : 1;
      const v = nextN() * (head + bed + bump) * fade;
      bufResurge.left[i] = v;
      bufResurge.right[i] = v;
    }
    const rStats = analyzeAudio(bufResurge, bufResurge, audio);
    expect(rStats.summary.tailResurgenceDb).toBeGreaterThanOrEqual(10);
    expect(rStats.summary.tailResurgenceTimeMs).not.toBeNull();
    expect(Math.abs(rStats.summary.tailResurgenceTimeMs! - 620)).toBeLessThan(80);
    const rScore = evaluateAudioScore(rStats);
    expect(rScore.breakdown.envelope).toBeLessThan(20);
    expect(rScore.suggestions.some((s) => s.includes("ms"))).toBe(true);

    // 2) 2 スライス反復の孤立ピーク（+20dB×2〜3）：tonalSpikeTimesMs に時刻配列が入りスコア減点される
    const bufSpike = createStereoBuffer(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.45) * (i < 48 ? i / 48 : 1) * (i > n - 1200 ? (n - i) / 1200 : 1);
      const noise = nextN() * 0.32 * env;
      // 0.35s〜0.62s 付近だけ 1120Hz ピークを混ぜる
      const spikeGate = t > 0.32 && t < 0.62 ? 0.24 : 0;
      const spike = Math.sin(2 * Math.PI * 1120 * t) * spikeGate * env;
      bufSpike.left[i] = noise + spike;
      bufSpike.right[i] = noise + spike;
    }
    const sStats = analyzeAudio(bufSpike, bufSpike, audio);
    expect(sStats.summary.tonalSpikeHz).not.toBeNull();
    expect(sStats.summary.tonalSpikeTimesMs.length).toBeGreaterThanOrEqual(2);
    const sScore = evaluateAudioScore(sStats);
    expect(sScore.breakdown.timbre).toBeLessThan(20);
  });

  it("renderCompareSheetRgba と 2D 密集マーカー配置が決定的に有効な画像を生成する", () => {
    const makeEntry = (label: string, dur: number, freq: number) => {
      const v = validateText(
        JSON.stringify({
          version: 1,
          audio: { duration: dur, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            m: { type: "phys.modal", material: "ice", freq, decay: 0.12, seed: 3 },
            lim: { type: "dyn.limiter", in: "m", ceiling: -1.5, fadeOut: 0.04 },
            out: { type: "output.wav", in: "lim" },
          },
        }),
      );
      const ren = renderGraph(v.graph!);
      const stats = analyzeAudio(ren.buffer, ren.stereoBeforeMono, v.graph!.audio);
      const score = evaluateAudioScore(stats);
      return { label, buffer: ren.buffer, stats, score };
    };

    const e1 = makeEntry("thin_snap", 0.35, 2200);
    const e2 = makeEntry("glacier_split", 0.7, 680);
    const cmp1 = renderCompareSheetRgba("ice-test", [e1, e2]);
    const cmp2 = renderCompareSheetRgba("ice-test", [e1, e2]);
    expect(cmp1.width).toBe(1280);
    expect(cmp1.height).toBeGreaterThan(400);
    expect(cmp1.data).toEqual(cmp2.data);

    // 25ms 以内に 8 個密集したマーカーでも安全・決定的に描画できる
    const tightMarkers = Array.from({ length: 8 }, (_, i) => ({ timeSec: 0.1 + i * 0.003, label: `busLayer_${i + 1}` }));
    const z1 = renderAudioSheetRgba("tight", e2.buffer, e2.stats, tightMarkers, { zoom: { startSec: 0, endSec: 0.3 } });
    const z2 = renderAudioSheetRgba("tight", e2.buffer, e2.stats, tightMarkers, { zoom: { startSec: 0, endSec: 0.3 } });
    expect(z1.data).toEqual(z2.data);
  });
});
