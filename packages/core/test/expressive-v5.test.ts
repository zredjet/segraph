import { describe, expect, it } from "vitest";
import {
  analyzeAudio,
  computeMagnitudeSpectrum,
  hannWindow,
  renderGraph,
  validateText,
} from "../src/index";

function renderAndCheck(graph: Record<string, unknown>) {
  const v = validateText(JSON.stringify(graph));
  expect(v.issues, `validation issues: ${JSON.stringify(v.issues)}`).toEqual([]);
  const r1 = renderGraph(v.graph!);
  const r2 = renderGraph(v.graph!);
  expect(r1.buffer.left).toEqual(r2.buffer.left);
  expect(r1.buffer.right).toEqual(r2.buffer.right);
  const stats = analyzeAudio(r1.buffer, r1.stereoBeforeMono, v.graph!.audio);
  return { rendered: r1, stats };
}

function meanRange(arr: Float64Array, startIdx: number, endIdx: number): number {
  const lo = Math.max(0, Math.floor(startIdx));
  const hi = Math.min(arr.length, Math.floor(endIdx));
  if (hi <= lo) return 0;
  let s = 0;
  for (let i = lo; i < hi; i++) s += arr[i]!;
  return s / (hi - lo);
}

function dominantBinHz(samples: Float64Array, sr: number, centerIdx: number, fftSize = 4096): number {
  const win = hannWindow(fftSize);
  const mag = computeMagnitudeSpectrum(samples, centerIdx, fftSize, win);
  let bestK = 1;
  let bestV = -1;
  for (let k = 1; k < mag.length; k++) {
    if (mag[k]! > bestV) {
      bestV = mag[k]!;
      bestK = k;
    }
  }
  return (bestK * sr) / fftSize;
}

describe("Expressive Upgrade v5 (Photorealism & Visceral Foley: 9 new nodes + phys.footstep overhaul)", () => {
  it("Theme 1: phys.footstep 刷新（非音程砂利アバランチ・5 靴種・5 動作）/ phys.granular（8 材質＋ループ）/ phys.fracture（6 材質・前兆→破断）", () => {
    // 刷新された砂利足音は電子サイン波キックにならず、広帯域の粒状ザラつきを持つこと
    const { stats: gravelStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.7, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        fs: { type: "phys.footstep", surface: "gravel", shoe: "boot", action: "walk", weight: 0.7, pace: 1.1, scuff: 0.55, steps: 2, seed: 11 },
        lim: { type: "dyn.limiter", in: "fs", ceiling: -2.0, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(gravelStats.summary.flatness).toBeGreaterThan(0.12);
    expect(gravelStats.summary.bands.bass).toBeLessThan(0.35);
    expect(gravelStats.summary.leadingSilenceMs).toBeLessThan(5);

    for (const shoe of ["boot", "sneaker", "barefoot", "armor", "claw"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fs: { type: "phys.footstep", surface: "stone", shoe, action: "walk", weight: 0.7, seed: 5 },
          lim: { type: "dyn.limiter", in: "fs", ceiling: -2.0, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `footstep shoe=${shoe}`).toBeGreaterThan(-24);
    }

    for (const action of ["walk", "run", "sneak", "stomp", "scuff"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fs: { type: "phys.footstep", surface: "gravel", shoe: "boot", action, weight: 0.7, seed: 7 },
          lim: { type: "dyn.limiter", in: "fs", ceiling: -2.0, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `footstep action=${action}`).toBeGreaterThan(-26);
    }

    // phys.granular 全 8 材質 + loop=true シームレス確認
    for (const material of ["gravel", "sand", "dirt", "debris", "snow", "leaves", "glass_grit", "embers"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          gr: { type: "phys.granular", material, pressure: 0.8, shear: 0.7, grainSize: 0.65, density: 0.85, scatter: 0.5, seed: 9 },
          lim: { type: "dyn.limiter", in: "gr", ceiling: -2.4, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `granular material=${material}`).toBeGreaterThan(-22);
    }

    const { stats: loopGran } = renderAndCheck({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        gr: { type: "phys.granular", material: "sand", pressure: 0.6, shear: 0.7, density: 0.8, scatter: 0.2, seed: 4 },
        lim: { type: "dyn.limiter", in: "gr", ceiling: -2.5, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(loopGran.loopSeam).not.toBeNull();
    expect(loopGran.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(loopGran.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    // phys.fracture 全 6 材質 + 前兆亀裂(0ms)→主破断(150ms) の時間構造検証
    for (const material of ["wood_snap", "bone", "rock", "ice_crack", "glass_shatter", "metal_tear"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fr: { type: "phys.fracture", material, stress: 0.7, breakAt: 0.14, hardness: 0.75, debris: 0.75, size: 0.8, seed: 12 },
          lim: { type: "dyn.limiter", in: "fr", ceiling: -2.2, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `fracture material=${material}`).toBeGreaterThan(-20);
      expect(stats.summary.leadingSilenceMs, `fracture pre-stress=${material}`).toBeLessThan(5);
      expect(stats.summary.peakTimeMs, `fracture break peak=${material}`).toBeGreaterThan(100);
    }
  });

  it("Theme 2: space.mic（6 モデル・軸外減衰）/ filter.body（7 ボディ・モノラル耐性）/ distort.air（衝撃波＋距離吸収）", () => {
    for (const model of ["shotgun", "condenser", "dynamic", "ribbon", "contact", "field"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "noise.color", color: "pink", stereo: false, seed: 3, gain: -8 },
          env: { type: "env.adsr", in: "src", attack: 0.005, hold: 0.25, decay: 0.1, sustain: 0, release: 0.03 },
          mic: { type: "space.mic", in: "env", model, distance: 0.6, offAxis: 0.15, proximity: 0.55, preamp: 0.35, roomTone: 0.15, seed: 4 },
          out: { type: "output.wav", in: "mic", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `mic model=${model}`).toBeGreaterThan(-22);
    }

    // offAxis 増加で自然に高域が丸まり重心が下がること
    const onAxis = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "noise.color", color: "white", stereo: false, seed: 2, gain: -8 },
        mic: { type: "space.mic", in: "src", model: "shotgun", distance: 0.8, offAxis: 0.0, preamp: 0.2, roomTone: 0 },
        out: { type: "output.wav", in: "mic", bitDepth: "16" },
      },
    });
    const offAxis = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "noise.color", color: "white", stereo: false, seed: 2, gain: -8 },
        mic: { type: "space.mic", in: "src", model: "shotgun", distance: 0.8, offAxis: 0.9, preamp: 0.2, roomTone: 0 },
        out: { type: "output.wav", in: "mic", bitDepth: "16" },
      },
    });
    expect(offAxis.stats.summary.centroidHz).toBeLessThan(onAxis.stats.summary.centroidHz * 0.65);

    // filter.body 全 7 種ボディ + 低域同位相による高モノラル耐性
    for (const body of ["earth", "wood_box", "stone_slab", "metal_plate", "hollow_body", "armor", "vehicle_hull"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          imp: { type: "phys.membrane", freq: 110, decay: 0.14, seed: 3 },
          bd: { type: "filter.body", in: "imp", body, size: 1.0, damping: 0.55, presence: 0.65, mix: 0.75, seed: 4 },
          lim: { type: "dyn.limiter", in: "bd", ceiling: -1.8, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `filter.body=${body}`).toBeGreaterThan(-20);
      expect(stats.summary.monoLossDb, `filter.body monoLoss=${body}`).toBeLessThan(1.0);
    }

    // distort.air: pressure 増加で倍音が増え、distance 増加で高域が吸収されること
    const airDry = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "osc.basic", wave: "sine", freq: 200, gain: -4 },
        a: { type: "distort.air", in: "s", pressure: 0, crack: 0, slew: 0, distance: 0, mix: 1 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    const airShock = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "osc.basic", wave: "sine", freq: 200, gain: -4 },
        a: { type: "distort.air", in: "s", pressure: 1.2, crack: 0.9, slew: 0.2, distance: 0, mix: 1 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    expect(airShock.stats.summary.centroidHz).toBeGreaterThan(airDry.stats.summary.centroidHz * 1.3);

    const airNear = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "white", stereo: false, seed: 2, gain: -8 },
        a: { type: "distort.air", in: "n", pressure: 0.4, crack: 0.3, slew: 0.2, distance: 0.0, mix: 1 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    const airFar = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "white", stereo: false, seed: 2, gain: -8 },
        a: { type: "distort.air", in: "n", pressure: 0.4, crack: 0.3, slew: 0.2, distance: 0.9, mix: 1 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    expect(airFar.stats.summary.centroidHz).toBeLessThan(airNear.stats.summary.centroidHz * 0.45);
  });

  it("Theme 3: phys.organic（6 モデル）と phys.weather（6 モデル＋ループシームレス）", () => {
    for (const model of ["flesh_hit", "slime", "squelch", "shell_crush", "breath", "heartbeat"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          org: { type: "phys.organic", model, wetness: 0.7, weight: 0.85, intensity: 0.95, viscosity: 0.55, seed: 15 },
          lim: { type: "dyn.limiter", in: "org", ceiling: -2.0, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `organic model=${model}`).toBeGreaterThan(-24);
    }

    for (const model of ["rain_light", "rain_heavy", "wind_gust", "thunder", "hail", "surf"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.7, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          wx: { type: "phys.weather", model, intensity: 0.9, density: 0.85, surface: 0.55, distance: 0.35, spread: 0.6, seed: 19 },
          lim: { type: "dyn.limiter", in: "wx", ceiling: -2.2, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `weather model=${model}`).toBeGreaterThan(-22);
    }

    for (const loopModel of ["rain_heavy", "wind_gust"] as const) {
      const { stats: loopWx } = renderAndCheck({
        version: 1,
        audio: { duration: 1.2, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          wx: { type: "phys.weather", model: loopModel, intensity: 0.85, density: 0.85, surface: 0.55, distance: 0.35, spread: 0.6, seed: 7 },
          lim: { type: "dyn.limiter", in: "wx", ceiling: -2.4, fadeOut: 0 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(loopWx.loopSeam).not.toBeNull();
      expect(loopWx.loopSeam!.sampleJump, `weather loop jump=${loopModel}`).toBeLessThanOrEqual(0.08);
      expect(loopWx.loopSeam!.rmsDiffDb, `weather loop rms=${loopModel}`).toBeLessThanOrEqual(3.0);
    }
  });

  it("Theme 4: spectral.resynth（SMS 倍音シフト＋残差独立分離）と mod.analyze（5 特徴量抽出精度）", () => {
    // spectral.resynth: 500Hz 正弦波＋ホワイトノイズから +12st シフトすると倍音が 1000Hz へ移り、残差単独では高フラットネスになること
    const runSms = (pitch: number, tonalGain: number, residualGain: number) =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          tone: { type: "osc.basic", wave: "sine", freq: 500, gain: -4 },
          noi: { type: "noise.color", color: "white", stereo: false, seed: 6, gain: -16 },
          mix: { type: "mix.layers", in1: "tone", gain1: 0, in2: "noi", gain2: 0 },
          sms: { type: "spectral.resynth", in: "mix", pitch, inharmonic: 0, tonalGain, residualGain, sensitivity: 0.65, fftSize: "1024", mix: 1 },
          out: { type: "output.wav", in: "sms", bitDepth: "16" },
        },
      });
    const smsUp = runSms(12, 0, -24);
    const smsTonalOnly = runSms(0, 0, -36);
    const smsResOnly = runSms(0, -36, 0);

    const peakUp = dominantBinHz(smsUp.rendered.buffer.left, 48000, 10800);
    expect(Math.abs(peakUp - 1000)).toBeLessThan(35);
    expect(smsResOnly.stats.summary.flatness).toBeGreaterThan(smsTonalOnly.stats.summary.flatness * 4);

    // mod.analyze: centroid は高音 > 低音、flatness はノイズ > 正弦波となること
    for (const feature of ["rms", "centroid", "flatness", "onset", "flux"] as const) {
      const { rendered } = renderAndCheck({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "phys.fracture", material: "rock", stress: 0.5, breakAt: 0.08, seed: 5 },
          ana: { type: "mod.analyze", in: "src", feature, attack: 0.006, release: 0.06, gain: 1.5 },
          out: { type: "output.wav", in: "ana", bitDepth: "16" },
        },
      });
      // 全サンプルが [0, 1] の有効な制御信号であること
      for (let i = 0; i < rendered.buffer.left.length; i += 64) {
        const v = rendered.buffer.left[i]!;
        expect(v, `analyze ${feature} range`).toBeGreaterThanOrEqual(0);
        expect(v, `analyze ${feature} range`).toBeLessThanOrEqual(1);
      }
    }

    const cenLo = renderAndCheck({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "osc.basic", wave: "sine", freq: 200, gain: -6 },
        a: { type: "mod.analyze", in: "s", feature: "centroid", gain: 1.0 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    const cenHi = renderAndCheck({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "osc.basic", wave: "sine", freq: 4000, gain: -6 },
        a: { type: "mod.analyze", in: "s", feature: "centroid", gain: 1.0 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    expect(meanRange(cenHi.rendered.buffer.left, 4000, 12000)).toBeGreaterThan(
      meanRange(cenLo.rendered.buffer.left, 4000, 12000) + 0.35,
    );

    const flatTone = renderAndCheck({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "osc.basic", wave: "sine", freq: 500, gain: -6 },
        a: { type: "mod.analyze", in: "s", feature: "flatness", gain: 1.0 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    const flatNoise = renderAndCheck({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "noise.color", color: "white", stereo: false, seed: 2, gain: -6 },
        a: { type: "mod.analyze", in: "s", feature: "flatness", gain: 1.0 },
        out: { type: "output.wav", in: "a", bitDepth: "16" },
      },
    });
    expect(meanRange(flatNoise.rendered.buffer.left, 4000, 12000)).toBeGreaterThan(
      meanRange(flatTone.rendered.buffer.left, 4000, 12000) + 0.3,
    );
  });
});
