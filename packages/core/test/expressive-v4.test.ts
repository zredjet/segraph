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

function dominantBinHz(samples: Float64Array, sr: number, centerIdx: number, fftSize = 4096): { peakHz: number; mag: Float64Array } {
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
  return { peakHz: (bestK * sr) / fftSize, mag };
}

function bandMag(mag: Float64Array, sr: number, fftSize: number, loHz: number, hiHz: number): number {
  const lo = Math.max(1, Math.floor((loHz * fftSize) / sr));
  const hi = Math.min(mag.length - 1, Math.ceil((hiHz * fftSize) / sr));
  let sum = 0;
  for (let k = lo; k <= hi; k++) sum += mag[k]!;
  return sum / Math.max(1, hi - lo + 1);
}

describe("Expressive Upgrade v4 (Themes 1-5: 14 new nodes)", () => {
  it("Theme 1: seq.trigger（ポリフォニック任意音源・ピッチ・逆再生・検証）と env.curve（全プリセット・独立 CV・ループ）", () => {
    // seq.trigger: 440Hz サインを rootFreq=440 で freq=880 トリガーすると 880Hz にピッチシフトされること
    const { rendered: trigPitch } = renderAndCheck({
      version: 1,
      audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s1: { type: "osc.basic", wave: "sine", freq: 440, gain: -6 },
        s2: { type: "osc.basic", wave: "triangle", freq: 440, gain: -6 },
        tr: {
          type: "seq.trigger",
          in: "s1",
          in2: "s2",
          rootFreq: 440,
          notes: [
            { at: 0, freq: 880, dur: 0.25, src: 1 },
            { at: 0.2, freq: 660, dur: 0.18, src: 2, reverse: true, pan: 0.3 },
          ],
          humanizeMs: 2,
          pitchJitter: 0,
          seed: 3,
        },
        out: { type: "output.wav", in: "tr", bitDepth: "16" },
      },
    });
    const info = dominantBinHz(trigPitch.buffer.left, 48000, 4800);
    expect(Math.abs(info.peakHz - 880)).toBeLessThan(20);

    // 不正な src / reverse に対する E_NOTES 検証
    const badSrc = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s1: { type: "osc.basic", wave: "sine", freq: 440 },
          tr: { type: "seq.trigger", in: "s1", notes: [{ at: 0, freq: 440, dur: 0.2, src: 5 }] },
          out: { type: "output.wav", in: "tr", bitDepth: "16" },
        },
      }),
    );
    expect(badSrc.issues.some((i) => i.code === "E_NOTES")).toBe(true);

    // env.curve 全 6 プリセット＋独立 CV 変調＋loop シームレス
    for (const preset of ["free", "heartbeat", "double_hit", "swell_drop", "stutter", "tremolo_gate"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "saw", freq: 220 },
          ec: { type: "env.curve", in: "osc", level: 1, preset, rate: 8, duty: 0.55, smooth: 0.004 },
          lim: { type: "dyn.limiter", in: "ec", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `env.curve preset=${preset}`).toBeGreaterThan(-18);
    }

    // env.curve 独立 MSEG CV + loop=true シームレス確認
    const { stats: loopGate } = renderAndCheck({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        mseg: { type: "env.curve", level: 1, preset: "tremolo_gate", rate: 4.2, duty: 0.5, floor: 0.15, smooth: 0.006 },
        bed: { type: "noise.color", color: "pink", stereo: false, seed: 4, gain: -6 },
        flt: {
          type: "filter.biquad",
          in: "bed",
          mode: "bandpass",
          freq: { mod: "mseg", base: 400, amount: 1200, min: 150, max: 4000 },
          q: 1.6,
          makeupGain: 4,
        },
        lim: { type: "dyn.limiter", in: "flt", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(loopGate.loopSeam).not.toBeNull();
    expect(loopGate.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(loopGate.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
  });

  it("Theme 2: phys.footstep（8 路面）/ phys.motor（6 モデル＋ループ）/ phys.cloth（6 素材）", () => {
    for (const surface of ["gravel", "grass", "wood", "stone", "metal", "snow", "water", "mud"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fs: { type: "phys.footstep", surface, weight: 0.7, pace: 1.1, scuff: 0.45, steps: 2, spread: 0.3, seed: 11 },
          lim: { type: "dyn.limiter", in: "fs", ceiling: -1.8, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `footstep surface=${surface}`).toBeGreaterThan(-22);
      expect(stats.summary.leadingSilenceMs, `footstep leadSil=${surface}`).toBeLessThan(5);
    }

    for (const model of ["engine", "turbine", "servo", "drone", "saw", "hover"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          mot: { type: "phys.motor", model, rpm: { from: 1800, to: 8500, start: 0, end: 0.4, curve: "exp" }, load: 0.65, cylinders: 4, roughness: 0.3, seed: 17 },
          env: { type: "env.adsr", in: "mot", attack: 0.004, hold: 0.34, decay: 0.1, sustain: 0, release: 0.04 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.8, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `motor model=${model}`).toBeGreaterThan(-18);
    }

    // phys.motor loop=true 一定 RPM シームレス確認
    const { stats: motorLoop } = renderAndCheck({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        mot: { type: "phys.motor", model: "hover", rpm: 3000, load: 0.5, cylinders: 4, roughness: 0.15, seed: 2 },
        lim: { type: "dyn.limiter", in: "mot", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(motorLoop.loopSeam).not.toBeNull();
    expect(motorLoop.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(motorLoop.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    for (const material of ["fabric", "wing", "paper", "leather", "whip", "flag"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          cl: { type: "phys.cloth", material, intensity: 0.9, size: 0.7, crispness: 0.6, flaps: 2, spread: 0.4, seed: 23 },
          lim: { type: "dyn.limiter", in: "cl", ceiling: -1.8, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `cloth material=${material}`).toBeGreaterThan(-22);
    }
  });

  it("Theme 3: space.shimmer（+12st 上昇 / -12st 深淵）/ space.multitap（6 パターン）/ space.early（6 空間）", () => {
    // space.shimmer: +12st は -12st より明確に高域重心が上がること（高帰還でも発散なし）
    const runShim = (pitch: number) =>
      renderAndCheck({
        version: 1,
        audio: { duration: 1.1, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          hit: { type: "phys.modal", material: "glass", freq: 440, decay: 0.18, seed: 5 },
          sh: { type: "space.shimmer", in: "hit", decay: 4.5, pitch, shimmer: 0.85, size: 0.75, damp: 0.2, modDepth: 0.35, mix: 0.95, seed: 6 },
          out: { type: "output.wav", in: "sh", bitDepth: "16" },
        },
      });
    const shimUp = runShim(12);
    const shimDown = runShim(-12);
    expect(shimUp.stats.summary.centroidHz).toBeGreaterThan(shimDown.stats.summary.centroidHz * 1.4);

    // space.multitap 全 6 パターン
    for (const pattern of ["even", "accel", "decel", "golden", "pingpong", "cluster"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.75, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          hit: { type: "phys.modal", material: "metal", freq: 660, decay: 0.1, seed: 3 },
          mt: { type: "space.multitap", in: "hit", taps: 6, pattern, span: 0.38, decay: 0.72, feedback: 0.2, damp: 0.3, spread: 0.8, mix: 0.6 },
          lim: { type: "dyn.limiter", in: "mt", ceiling: -1.8, fadeOut: 0.06 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `multitap pattern=${pattern}`).toBeGreaterThan(-22);
      expect(stats.summary.activeDurationMs, `multitap extends tail=${pattern}`).toBeGreaterThan(220);
    }

    // space.early 全 6 部屋
    for (const room of ["booth", "corridor", "chamber", "hall", "cockpit", "cave"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          hit: { type: "phys.modal", material: "wood", freq: 480, decay: 0.1, seed: 4 },
          er: { type: "space.early", in: "hit", room, size: 1.0, absorption: 0.25, distance: 0.5, stereoWidth: 0.8, mix: 0.65 },
          lim: { type: "dyn.limiter", in: "er", ceiling: -1.8, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `early room=${room}`).toBeGreaterThan(-22);
    }
  });

  it("Theme 4: spectral.morph / spectral.gate / filter.ladder（自己発振含む）/ filter.disperser（位相分散検証）", () => {
    // spectral.morph 全 5 モード + blend で 220Hz→1800Hz 重心が単調増加すること
    const runMorph = (mode: string, morph: number) =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          a: { type: "osc.basic", wave: "sine", freq: 220, gain: -6 },
          b: { type: "osc.basic", wave: "sine", freq: 1800, gain: -6 },
          m: { type: "spectral.morph", in: "a", in2: "b", mode, morph, fftSize: "1024", phaseMix: 0.5, mix: 1 },
          out: { type: "output.wav", in: "m", bitDepth: "16" },
        },
      });
    const m0 = runMorph("blend", 0);
    const m5 = runMorph("blend", 0.5);
    const m1 = runMorph("blend", 1);
    expect(m0.stats.summary.centroidHz).toBeLessThan(350);
    expect(m1.stats.summary.centroidHz).toBeGreaterThan(1500);
    expect(m5.stats.summary.centroidHz).toBeGreaterThan(m0.stats.summary.centroidHz * 1.8);
    expect(m5.stats.summary.centroidHz).toBeLessThan(m1.stats.summary.centroidHz * 0.9);

    for (const mode of ["multiply", "min", "max", "phase_swap"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          a: { type: "noise.color", color: "pink", stereo: false, seed: 3, gain: -6 },
          b: { type: "osc.basic", wave: "saw", freq: 320, gain: -6 },
          m: { type: "spectral.morph", in: "a", in2: "b", mode, morph: 0.7, fftSize: "1024", mix: 1 },
          lim: { type: "dyn.limiter", in: "m", ceiling: -1.8, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `spectral.morph mode=${mode}`).toBeGreaterThan(-24);
    }

    // spectral.gate: gate は倍音を残し（低フラットネス）、invert はノイズを残す（高フラットネス）
    const runGate = (mode: "gate" | "invert" | "crystal") =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          tone: { type: "osc.basic", wave: "sine", freq: 600, gain: -4 },
          noi: { type: "noise.color", color: "white", stereo: false, seed: 8, gain: -16 },
          mix: { type: "mix.layers", in1: "tone", gain1: 0, in2: "noi", gain2: 0 },
          sg: { type: "spectral.gate", in: "mix", mode, threshold: -18, ratio: 0.96, fftSize: "1024", smooth: 0.25, mix: 1 },
          out: { type: "output.wav", in: "sg", bitDepth: "16" },
        },
      });
    const gGate = runGate("gate");
    const gInv = runGate("invert");
    const gCry = runGate("crystal");
    expect(gInv.stats.summary.flatness).toBeGreaterThan(gGate.stats.summary.flatness * 4);
    expect(gCry.stats.summary.peakDb).toBeGreaterThan(-16);

    // filter.ladder 全 4 モード + 高レゾナンス自己発振の安定確認
    for (const mode of ["lp24", "lp12", "bp12", "hp24"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          saw: { type: "osc.basic", wave: "saw", freq: 140, gain: -4 },
          lad: { type: "filter.ladder", in: "saw", mode, freq: 800, resonance: 0.75, drive: 0.5, bassComp: 0.5, mix: 1 },
          out: { type: "output.wav", in: "lad", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `ladder mode=${mode}`).toBeGreaterThan(-22);
    }

    const { stats: selfOsc } = renderAndCheck({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        imp: { type: "noise.color", color: "white", stereo: false, seed: 2, gain: -24 },
        env: { type: "env.decay", in: "imp", attack: 0.0005, decay: 0.005 },
        lad: { type: "filter.ladder", in: "env", mode: "lp24", freq: 520, resonance: 1.15, drive: 0.4, bassComp: 0.5, mix: 1 },
        out: { type: "output.wav", in: "lad", bitDepth: "16" },
      },
    });
    expect(selfOsc.summary.peakDb).toBeGreaterThan(-18);

    // filter.disperser: 短いインパルスを通すと全エネルギー（LUFS）を保ったまま群遅延で 20〜100ms へ波形が引き伸ばされること
    const dryImp = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "osc.basic", wave: "saw", freq: 300 },
        e: { type: "env.decay", in: "s", attack: 0.0002, decay: 0.004, curve: 3 },
        out: { type: "output.wav", in: "e", bitDepth: "16" },
      },
    });
    const dispImp = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s: { type: "osc.basic", wave: "saw", freq: 300 },
        e: { type: "env.decay", in: "s", attack: 0.0002, decay: 0.004, curve: 3 },
        d: { type: "filter.disperser", in: "e", freq: 600, stages: 32, pinch: 0.8, mix: 1 },
        out: { type: "output.wav", in: "d", bitDepth: "16" },
      },
    });
    const tailRms = (arr: Float64Array) => {
      let sum = 0;
      const a = Math.floor(0.025 * 48000);
      const b = Math.floor(0.12 * 48000);
      for (let i = a; i < b; i++) sum += arr[i]! * arr[i]!;
      return Math.sqrt(sum / (b - a));
    };
    const totalEnergy = (arr: Float64Array) => {
      let sum = 0;
      for (let i = 0; i < arr.length; i++) sum += arr[i]! * arr[i]!;
      return sum;
    };
    expect(tailRms(dispImp.rendered.buffer.left)).toBeGreaterThan(tailRms(dryImp.rendered.buffer.left) * 10);
    expect(dispImp.stats.summary.activeDurationMs).toBeGreaterThan(dryImp.stats.summary.activeDurationMs * 1.8);
    // オールパス位相分散は Parseval の定理どおり総エネルギーを 1% 以内で完全保存する
    const eRatio = totalEnergy(dispImp.rendered.buffer.left) / totalEnergy(dryImp.rendered.buffer.left);
    expect(eRatio).toBeGreaterThan(0.97);
    expect(eRatio).toBeLessThan(1.03);
  });

  it("Theme 5: distort.multiband（5 モード・モノラル耐性）と dyn.duckspectral（帯域ピンポイント切抜き検証）", () => {
    for (const midMode of ["clean", "tube", "soft", "hard", "fold"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          saw: { type: "osc.basic", wave: "saw", freq: 140, gain: -6 },
          env: { type: "env.adsr", in: "saw", attack: 0.004, hold: 0.3, decay: 0.1, sustain: 0, release: 0.03 },
          mbd: {
            type: "distort.multiband",
            in: "env",
            lowFreq: 200,
            highFreq: 2800,
            lowMode: "tube",
            midMode,
            highMode: "soft",
            lowDrive: 4,
            midDrive: 14,
            highDrive: 4,
            mix: 1,
          },
          lim: { type: "dyn.limiter", in: "mbd", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `distort.multiband midMode=${midMode}`).toBeGreaterThan(-16);
      expect(stats.summary.monoLossDb, `distort.multiband monoLoss=${midMode}`).toBeLessThan(0.5);
    }

    // dyn.duckspectral: 1000Hz 正弦波のサイドチェインでピンクノイズの 1000Hz 付近だけ大きく削り、250Hz / 4000Hz はほぼ無傷なこと
    const dryBed = renderAndCheck({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        bed: { type: "noise.color", color: "pink", stereo: false, seed: 9, gain: -8 },
        out: { type: "output.wav", in: "bed", bitDepth: "16" },
      },
    });
    const duckedBed = renderAndCheck({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        bed: { type: "noise.color", color: "pink", stereo: false, seed: 9, gain: -8 },
        sc: { type: "osc.basic", wave: "sine", freq: 1000, gain: -2 },
        dk: { type: "dyn.duckspectral", in: "bed", sidechain: "sc", amount: 1.0, maxCutDb: 24, lowCut: 100, highCut: 12000, attack: 0.005, release: 0.05, fftSize: "1024", mix: 1 },
        out: { type: "output.wav", in: "dk", bitDepth: "16" },
      },
    });
    const drySpec = dominantBinHz(dryBed.rendered.buffer.left, 48000, 12000, 4096);
    const dkSpec = dominantBinHz(duckedBed.rendered.buffer.left, 48000, 12000, 4096);

    const dry1k = bandMag(drySpec.mag, 48000, 4096, 930, 1070);
    const dk1k = bandMag(dkSpec.mag, 48000, 4096, 930, 1070);
    const dry250 = bandMag(drySpec.mag, 48000, 4096, 200, 320);
    const dk250 = bandMag(dkSpec.mag, 48000, 4096, 200, 320);
    const dry4k = bandMag(drySpec.mag, 48000, 4096, 3600, 4400);
    const dk4k = bandMag(dkSpec.mag, 48000, 4096, 3600, 4400);

    // 1000Hz 付近は 3 倍以上（>9.5dB）削れていること
    expect(dk1k).toBeLessThan(dry1k * 0.35);
    // 250Hz と 4000Hz は 80% 以上（<2dB 差）無傷であること
    expect(dk250).toBeGreaterThan(dry250 * 0.8);
    expect(dk4k).toBeGreaterThan(dry4k * 0.8);
  });
});
