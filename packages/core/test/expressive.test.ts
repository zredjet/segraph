import { describe, expect, it } from "vitest";
import {
  analyzeAudio,
  convolveMonoFft,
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

describe("Expressive Upgrade (Themes 1-3)", () => {
  it("convolveMonoFft が時間領域の厳密な線形畳み込みと一致する", () => {
    const x = new Float32Array(1300);
    for (let i = 0; i < x.length; i++) x[i] = Math.sin(i * 0.13) * Math.exp(-i / 400);
    const h = new Float32Array(700);
    for (let i = 0; i < h.length; i++) h[i] = Math.cos(i * 0.07) * Math.exp(-i / 180);

    const fast = convolveMonoFft(x, h, x.length);
    let maxErr = 0;
    for (let n = 0; n < x.length; n++) {
      let acc = 0;
      const kMax = Math.min(n, h.length - 1);
      for (let k = 0; k <= kMax; k++) {
        acc += x[n - k]! * h[k]!;
      }
      const err = Math.abs(fast[n]! - acc);
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(1e-4);
  });

  it("space.convolve が全 7 プリセットと外部 ir 入力で決定的に畳み込む", () => {
    const presets = [
      "wood_room",
      "stone_cave",
      "metal_duct",
      "large_hall",
      "spring",
      "speaker_small",
      "outdoor_slap",
    ] as const;

    for (const preset of presets) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "phys.modal", material: "metal", freq: 620, decay: 0.12, seed: 3 },
          conv: {
            type: "space.convolve",
            in: "src",
            preset,
            length: 0.45,
            preDelay: 0.008,
            damp: 0.35,
            stereo: 0.85,
            mix: 0.45,
            seed: 11,
          },
          lim: { type: "dyn.limiter", in: "conv", ceiling: -1.5, fadeOut: 0.06 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `preset=${preset}`).toBeGreaterThan(-30);
    }

    // 外部 ir 入力を使ったクロス畳み込み
    const { stats: extStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "phys.membrane", freq: 180, decay: 0.14, seed: 2 },
        irSig: { type: "phys.modal", material: "glass", freq: 1100, decay: 0.25, seed: 9 },
        conv: {
          type: "space.convolve",
          in: "src",
          ir: "irSig",
          length: 0.3,
          mix: 0.6,
          seed: 4,
        },
        lim: { type: "dyn.limiter", in: "conv", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(extStats.summary.peakDb).toBeGreaterThan(-25);
  });

  it("space.doppler が 5 モーションすべてで先頭無音ゼロ・左右定位移動を満たす", () => {
    const motions = ["leftToRight", "rightToLeft", "approach", "recede", "custom"] as const;
    for (const motion of motions) {
      const { rendered, stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.7, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          tone: { type: "osc.basic", wave: "saw", freq: 320 },
          env: { type: "env.adsr", in: "tone", attack: 0.005, hold: 0.5, decay: 0.1, sustain: 0, release: 0.05 },
          dopp: {
            type: "space.doppler",
            in: "env",
            motion,
            span: 32,
            minDist: 2.4,
            rolloff: 0.75,
            airAbsorb: 0.55,
            panWidth: 0.9,
            speedOfSound: 343,
            ...(motion === "custom" ? { pos: { from: -1, to: 1, start: 0, end: 0.65 } } : {}),
          },
          lim: { type: "dyn.limiter", in: "dopp", ceiling: -1.5, fadeOut: 0.06 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.leadingSilenceMs, `motion=${motion}`).toBeLessThan(10);
      expect(stats.summary.peakDb, `motion=${motion}`).toBeGreaterThan(-25);

      if (motion === "leftToRight") {
        // 前半は左が強く、後半は右が強いこと
        const sr = 48000;
        let earlyL = 0;
        let earlyR = 0;
        let lateL = 0;
        let lateR = 0;
        for (let i = Math.floor(0.05 * sr); i < Math.floor(0.22 * sr); i++) {
          earlyL += rendered.buffer.left[i]! ** 2;
          earlyR += rendered.buffer.right[i]! ** 2;
        }
        for (let i = Math.floor(0.45 * sr); i < Math.floor(0.6 * sr); i++) {
          lateL += rendered.buffer.left[i]! ** 2;
          lateR += rendered.buffer.right[i]! ** 2;
        }
        expect(earlyL).toBeGreaterThan(earlyR * 1.4);
        expect(lateR).toBeGreaterThan(lateL * 1.4);
      }
    }
  });

  it("mod.chorus と mod.phaser が通常レンダリングおよび loop: true でシームレス動作する", () => {
    const { stats: chorusLoop } = renderAndCheck({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "osc.basic", wave: "saw", freq: 110, gain: -6 },
        lp: { type: "filter.biquad", in: "src", mode: "lowpass", freq: 1400, q: 0.9 },
        ch: {
          type: "mod.chorus",
          in: "lp",
          voices: 4,
          rate: 1.8,
          delayMs: 8,
          depthMs: 2.5,
          spread: 0.85,
          mix: 0.55,
        },
        lim: { type: "dyn.limiter", in: "ch", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(chorusLoop.loopSeam).not.toBeNull();
    expect(chorusLoop.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(chorusLoop.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    const { stats: phaserLoop } = renderAndCheck({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        src: { type: "osc.basic", wave: "saw", freq: 110, gain: -6 },
        lp: { type: "filter.biquad", in: "src", mode: "lowpass", freq: 1800, q: 0.8 },
        ph: {
          type: "mod.phaser",
          in: "lp",
          stages: "6",
          rate: 1.4,
          minFreq: 260,
          maxFreq: 2800,
          feedback: 0.55,
          stereoPhase: 0.25,
          mix: 0.65,
        },
        lim: { type: "dyn.limiter", in: "ph", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(phaserLoop.loopSeam).not.toBeNull();
    expect(phaserLoop.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(phaserLoop.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);
  });

  it("osc.supersaw（4 波形）と osc.additive（6 プロファイル）が決定的に発音する", () => {
    for (const wave of ["saw", "triangle", "square", "sine"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          ss: {
            type: "osc.supersaw",
            wave,
            freq: 180,
            voices: 7,
            detune: 24,
            spread: 0.8,
            subGain: -8,
            seed: 5,
          },
          env: { type: "env.adsr", in: "ss", attack: 0.005, hold: 0.25, decay: 0.12, sustain: 0, release: 0.04 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `supersaw wave=${wave}`).toBeGreaterThan(-18);
    }

    for (const profile of ["harmonic", "bell", "organ", "glass", "brass", "dark"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          add: {
            type: "osc.additive",
            freq: 440,
            partials: 16,
            profile,
            tilt: { from: -0.6, to: -1.8, start: 0, end: 0.4 },
            oddEven: 0.15,
            stretch: 0.08,
            shimmer: 0.35,
            seed: 7,
          },
          env: { type: "env.adsr", in: "add", attack: 0.004, hold: 0.2, decay: 0.15, sustain: 0, release: 0.05 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `additive profile=${profile}`).toBeGreaterThan(-22);
    }
  });

  it("phys.friction が全 6 材質で決定的に摩擦音を生成する", () => {
    for (const material of ["metal", "wood", "stone", "gravel", "ice", "creak"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fr: {
            type: "phys.friction",
            material,
            bodyFreq: { from: 260, to: 420, start: 0, end: 0.4, curve: "exp" },
            speed: { keys: [[0, 0.25], [0.2, 0.9], [0.42, 0.05]] },
            pressure: 0.72,
            roughness: 0.45,
            spread: 0.4,
            seed: 19,
          },
          env: { type: "env.adsr", in: "fr", attack: 0.005, hold: 0.34, decay: 0.1, sustain: 0, release: 0.04 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `friction material=${material}`).toBeGreaterThan(-18);
      expect(stats.summary.monoLossDb, `friction monoLoss=${material}`).toBeLessThan(3.0);
    }
  });

  it("mod.envfollow が全 5 ターゲットと外部 sidechain で動的に追従する", () => {
    for (const target of ["lowpass", "bandpass", "highpass", "drive", "gain"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "saw", freq: 140 },
          env: { type: "env.adsr", in: "src", attack: 0.003, hold: 0.05, decay: 0.32, sustain: 0, release: 0.05 },
          ef: {
            type: "mod.envfollow",
            in: "env",
            target,
            attack: 0.003,
            release: 0.09,
            sensitivity: 2.0,
            amount: 0.85,
            baseFreq: 280,
            rangeOct: 4.0,
            q: 2.2,
            driveDb: 18,
          },
          lim: { type: "dyn.limiter", in: "ef", ceiling: -1.5, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `envfollow target=${target}`).toBeGreaterThan(-28);
    }

    // sidechain によるダッキング（gain target で負の amount）
    const { rendered: ducked } = renderAndCheck({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        pad: { type: "osc.basic", wave: "sine", freq: 330, gain: -6 },
        hit: { type: "phys.membrane", freq: 90, decay: 0.12, seed: 1 },
        ef: {
          type: "mod.envfollow",
          in: "pad",
          sidechain: "hit",
          target: "gain",
          attack: 0.002,
          release: 0.06,
          sensitivity: 3.0,
          amount: -0.9,
        },
        out: { type: "output.wav", in: "ef", bitDepth: "16" },
      },
    });
    let earlyEnergy = 0;
    let lateEnergy = 0;
    for (let i = 480; i < 4800; i++) earlyEnergy += ducked.buffer.left[i]! ** 2;
    for (let i = 12000; i < 16320; i++) lateEnergy += ducked.buffer.left[i]! ** 2;
    expect(lateEnergy).toBeGreaterThan(earlyEnergy * 2.0);
  });

  it("seq.notes の fm_bell / vibrato / glide と grain.scatter のマルチ入力が動作する", () => {
    const notes = [
      { at: 0, freq: 523.25, dur: 0.18, gain: 0 },
      { at: 0.14, freq: 659.25, dur: 0.22, gain: 0 },
      { at: 0.28, freq: 783.99, dur: 0.4, gain: 0 },
    ];
    const { rendered: fmRes, stats: fmStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: {
          type: "seq.notes",
          notes,
          wave: "fm_bell",
          fmIndex: 2.8,
          fmRatio: 2.0,
          vibratoRate: 6.2,
          vibratoDepth: 14,
          glide: 0.025,
          attack: 0.003,
          release: 0.12,
        },
        lim: { type: "dyn.limiter", in: "mel", ceiling: -1.5, fadeOut: 0.06 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    const { rendered: sineRes } = renderAndCheck({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: {
          type: "seq.notes",
          notes,
          wave: "sine",
          attack: 0.003,
          release: 0.12,
        },
        lim: { type: "dyn.limiter", in: "mel", ceiling: -1.5, fadeOut: 0.06 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(fmStats.summary.peakDb).toBeGreaterThan(-18);
    expect(fmRes.buffer.left).not.toEqual(sineRes.buffer.left);

    // grain.scatter 4入力プール
    const { rendered: multiRes, stats: multiStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s1: { type: "phys.modal", material: "glass", freq: 880, decay: 0.08, seed: 1 },
        s2: { type: "phys.modal", material: "metal", freq: 1320, decay: 0.08, seed: 2 },
        s3: { type: "phys.modal", material: "ice", freq: 1760, decay: 0.08, seed: 3 },
        s4: { type: "phys.modal", material: "wood", freq: 520, decay: 0.08, seed: 4 },
        sc: {
          type: "grain.scatter",
          in: "s1",
          in2: "s2",
          in3: "s3",
          in4: "s4",
          count: 24,
          start: 0,
          end: 0.45,
          grainDur: 0.07,
          pitchSpread: 5,
          seed: 31,
        },
        lim: { type: "dyn.limiter", in: "sc", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    const { rendered: singleRes } = renderAndCheck({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        s1: { type: "phys.modal", material: "glass", freq: 880, decay: 0.08, seed: 1 },
        sc: {
          type: "grain.scatter",
          in: "s1",
          count: 24,
          start: 0,
          end: 0.45,
          grainDur: 0.07,
          pitchSpread: 5,
          seed: 31,
        },
        lim: { type: "dyn.limiter", in: "sc", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(multiStats.summary.peakDb).toBeGreaterThan(-25);
    expect(multiRes.buffer.left).not.toEqual(singleRes.buffer.left);
  });
});
