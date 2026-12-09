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

describe("Expressive Upgrade v2 (Themes 1-5: 13 new nodes)", () => {
  it("Theme 1: time.reverse / time.tapestop / time.glitch が決定的に時間演出を行う", () => {
    // time.reverse (trimSilence=on で先頭無音を抑制しつつ後半ピークへ吸い込む)
    const { rendered: revRes, stats: revStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.modal", material: "metal", freq: 700, decay: 0.35, seed: 2 },
        rev: { type: "time.reverse", in: "hit", trimSilence: "on", swell: 1.4, fadeIn: 0.005, fadeOut: 0.01 },
        lim: { type: "dyn.limiter", in: "rev", ceiling: -1.5, fadeOut: 0.02 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(revStats.summary.leadingSilenceMs).toBeLessThan(10);
    expect(revStats.summary.peakDb).toBeGreaterThan(-18);
    expect(revStats.summary.peakTimeMs).toBeGreaterThan(100);
    expect(revRes.buffer.left.length).toBe(Math.round(0.6 * 48000));

    // time.tapestop 全 3 モード
    for (const mode of ["stop", "start", "slowdown"] as const) {
      const { rendered: tsRes, stats: tsStats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "saw", freq: 380 },
          lp: { type: "filter.biquad", in: "osc", mode: "lowpass", freq: 2400, q: 0.8 },
          ts: { type: "time.tapestop", in: "lp", mode, at: 0.08, time: 0.4, curve: 1.8, minSpeed: 0.02, muteOnStop: "on" },
          lim: { type: "dyn.limiter", in: "ts", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(tsStats.summary.peakDb, `tapestop mode=${mode}`).toBeGreaterThan(-15);
      if (mode === "stop") {
        // 停止完了後は無音になっていること
        let tailPeak = 0;
        for (let i = Math.floor(0.54 * 48000); i < tsRes.buffer.left.length; i++) {
          tailPeak = Math.max(tailPeak, Math.abs(tsRes.buffer.left[i]!));
        }
        expect(tailPeak).toBeLessThan(0.01);
      }
    }

    // time.glitch（シード変更で出力パターンが変わり、原音とも異なること）
    const makeGlitch = (seed: number) =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "saw", freq: 260 },
          env: { type: "env.adsr", in: "osc", attack: 0.004, hold: 0.4, decay: 0.1, sustain: 0, release: 0.03 },
          gl: { type: "time.glitch", in: "env", sliceMs: 30, density: 0.8, repeatMax: 5, reverseProb: 0.4, dropProb: 0.15, pitchJitter: 6, seed },
          lim: { type: "dyn.limiter", in: "gl", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
    const g1 = makeGlitch(10);
    const g2 = makeGlitch(20);
    expect(g1.stats.summary.peakDb).toBeGreaterThan(-15);
    expect(g1.rendered.buffer.left).not.toEqual(g2.rendered.buffer.left);
  });

  it("Theme 2: spectral.vocoder / spectral.blur / pitch.freqshift（単側波帯検証含む）が動作する", () => {
    // spectral.vocoder
    const { stats: vocStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        car: { type: "osc.supersaw", wave: "saw", freq: 140, voices: 5, detune: 14, seed: 3 },
        mod: { type: "phys.vocal", character: "human", pitch: 150, vowel: { from: 0.1, to: 0.9, start: 0, end: 0.5 }, seed: 4 },
        env: { type: "env.adsr", in: "mod", attack: 0.005, hold: 0.42, decay: 0.14, sustain: 0, release: 0.05 },
        voc: { type: "spectral.vocoder", in: "car", mod: "env", bands: 16, formantShift: -2, unvoiced: 0.2 },
        lim: { type: "dyn.limiter", in: "voc", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(vocStats.summary.peakDb).toBeGreaterThan(-15);
    expect(vocStats.summary.leadingSilenceMs).toBeLessThan(8);

    // spectral.blur (freeze=on で短い衝撃音を後半まで凍結持続できること)
    const { rendered: blurFreeze, stats: blurStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.85, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        imp: { type: "phys.modal", material: "glass", freq: 660, decay: 0.12, seed: 7 },
        bl: { type: "spectral.blur", in: "imp", fftSize: "2048", blur: 0.82, freeze: "on", freezeAt: 0.06, shimmer: 0.35, stereo: 0.65, mix: 0.95, seed: 8 },
        lim: { type: "dyn.limiter", in: "bl", ceiling: -1.5, fadeOut: 0.08 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(blurStats.summary.peakDb).toBeGreaterThan(-24);
    let lateRms = 0;
    for (let i = Math.floor(0.45 * 48000); i < Math.floor(0.65 * 48000); i++) {
      lateRms += blurFreeze.buffer.left[i]! ** 2;
    }
    expect(Math.sqrt(lateRms / (0.2 * 48000))).toBeGreaterThan(0.01);

    // pitch.freqshift のヒルベルト単側波帯検証（500Hz 正弦波 +200Hz → upper=700Hz, lower=300Hz）
    const { rendered: upperRes } = renderAndCheck({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        sine: { type: "osc.basic", wave: "sine", freq: 500, gain: -6 },
        fs: { type: "pitch.freqshift", in: "sine", shiftHz: 200, sideband: "upper", mix: 1 },
        out: { type: "output.wav", in: "fs", bitDepth: "16" },
      },
    });
    const upperInfo = dominantBinHz(upperRes.buffer.left, 48000, 9600);
    expect(Math.abs(upperInfo.peakHz - 700)).toBeLessThan(18);
    const bin700 = Math.round((700 * 4096) / 48000);
    const bin300 = Math.round((300 * 4096) / 48000);
    // 単側波帯抑圧比が 20 倍以上（>26dB）あることを厳密検証
    expect(upperInfo.mag[bin700]!).toBeGreaterThan(upperInfo.mag[bin300]! * 20);

    const { rendered: lowerRes } = renderAndCheck({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        sine: { type: "osc.basic", wave: "sine", freq: 500, gain: -6 },
        fs: { type: "pitch.freqshift", in: "sine", shiftHz: 200, sideband: "lower", mix: 1 },
        out: { type: "output.wav", in: "fs", bitDepth: "16" },
      },
    });
    const lowerInfo = dominantBinHz(lowerRes.buffer.left, 48000, 9600);
    expect(Math.abs(lowerInfo.peakHz - 300)).toBeLessThan(18);
    expect(lowerInfo.mag[bin300]!).toBeGreaterThan(lowerInfo.mag[bin700]! * 20);
  });

  it("Theme 3: phys.vocal（6 キャラ）と phys.pipe（6 モデル）が決定的に発音する", () => {
    for (const character of ["monster", "beast", "human", "ghost", "bird", "insect"] as const) {
      const pitch = character === "bird" || character === "insect" ? 1100 : 120;
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          v: {
            type: "phys.vocal",
            character,
            pitch,
            vowel: { from: 0.15, to: 0.85, start: 0, end: 0.4 },
            throat: 1.0,
            growl: 0.5,
            breath: 0.3,
            seed: 13,
          },
          env: { type: "env.adsr", in: "v", attack: 0.005, hold: 0.32, decay: 0.12, sustain: 0, release: 0.04 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `vocal character=${character}`).toBeGreaterThan(-22);
      expect(stats.summary.monoLossDb, `vocal monoLoss=${character}`).toBeLessThan(3.0);
    }

    for (const model of ["horn", "flute", "reed", "steam", "flame", "whistle"] as const) {
      const freq = model === "whistle" || model === "flute" ? 660 : 180;
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          p: {
            type: "phys.pipe",
            model,
            freq,
            blow: { keys: [[0, 0.4], [0.1, 1.15], [0.4, 0.1]] },
            turbulence: 0.35,
            brightness: 0.6,
            flutter: 0.2,
            seed: 21,
          },
          env: { type: "env.adsr", in: "p", attack: 0.005, hold: 0.34, decay: 0.1, sustain: 0, release: 0.04 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `pipe model=${model}`).toBeGreaterThan(-24);
      expect(stats.summary.monoLossDb, `pipe monoLoss=${model}`).toBeLessThan(3.0);
    }
  });

  it("Theme 4: osc.wavetable（6 バンク）/ distort.wavefold（3 形状）/ dyn.subgen が動作する", () => {
    for (const bank of ["analog", "cyber", "glass", "monster", "acid", "vocal"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          wt: {
            type: "osc.wavetable",
            bank,
            freq: 180,
            morph: { from: 0, to: 1, start: 0, end: 0.4 },
            warp: 0.3,
            unison: 3,
            detune: 14,
            spread: 0.6,
            seed: 5,
          },
          env: { type: "env.adsr", in: "wt", attack: 0.004, hold: 0.26, decay: 0.12, sustain: 0, release: 0.04 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `wavetable bank=${bank}`).toBeGreaterThan(-16);
    }

    for (const shape of ["sine", "triangle", "serge"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "sine", freq: 220 },
          env: { type: "env.adsr", in: "osc", attack: 0.003, hold: 0.28, decay: 0.1, sustain: 0, release: 0.04 },
          wf: { type: "distort.wavefold", in: "env", shape, drive: 5.5, symmetry: 0.45, tone: 9000, mix: 1 },
          lim: { type: "dyn.limiter", in: "wf", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      // 純サイン波 (220Hz) より明確に重心が高まり、DC バイアスも抑えられていること
      expect(stats.summary.centroidHz, `wavefold shape=${shape}`).toBeGreaterThan(450);
      expect(Math.abs(stats.summary.dcOffset), `wavefold dc=${shape}`).toBeLessThan(0.02);
    }

    // dyn.subgen が Sub 帯域を明確に補強し、モノラル崩れゼロであること
    const { stats: drySub } = renderAndCheck({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.membrane", freq: 115, pitchDrop: 8, dropTime: 0.04, decay: 0.35, seed: 3 },
        out: { type: "output.wav", in: "hit", bitDepth: "16" },
      },
    });
    const { stats: withSub } = renderAndCheck({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.membrane", freq: 115, pitchDrop: 8, dropTime: 0.04, decay: 0.35, seed: 3 },
        sub: { type: "dyn.subgen", in: "hit", crossover: 150, oct1: 1.0, oct2: 0.3, tightness: 0.7, drive: 0.3, mix: 0.8 },
        lim: { type: "dyn.limiter", in: "sub", ceiling: -1.5, fadeOut: 0.04 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(withSub.summary.bands.sub).toBeGreaterThan(drySub.summary.bands.sub + 0.05);
    expect(withSub.summary.monoLossDb).toBeLessThan(0.5);
  });

  it("Theme 5: grain.stretch（伸縮＆loop シームレス）と dyn.multiband が動作する", () => {
    // grain.stretch による 3 倍スロー伸縮（短い衝撃音が後半まで伸びること）
    const { stats: shortStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.modal", material: "stone", freq: 520, decay: 0.12, seed: 5 },
        lim: { type: "dyn.limiter", in: "hit", ceiling: -1.5, fadeOut: 0.04 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    const { stats: stretchedStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.modal", material: "stone", freq: 520, decay: 0.12, seed: 5 },
        str: { type: "grain.stretch", in: "hit", speed: 0.25, pitch: -7, grainMs: 65, density: 5, jitter: 0.15, stereo: 0.35, seed: 6 },
        lim: { type: "dyn.limiter", in: "str", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(stretchedStats.summary.activeDurationMs).toBeGreaterThan(shortStats.summary.activeDurationMs * 1.6);

    // grain.stretch loop: true シームレス確認
    const { stats: loopStretch } = renderAndCheck({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        bed: { type: "noise.color", color: "pink", stereo: false, seed: 9, gain: -8 },
        bp: { type: "filter.biquad", in: "bed", mode: "bandpass", freq: 620, q: 1.4, makeupGain: 4 },
        str: { type: "grain.stretch", in: "bp", speed: 0.5, pitch: -4, grainMs: 80, density: 4, jitter: 0.12, stereo: 0.3, seed: 10 },
        lim: { type: "dyn.limiter", in: "str", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(loopStretch.loopSeam).not.toBeNull();
    expect(loopStretch.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(loopStretch.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    // dyn.multiband（高域エキサイターと 3 バンド圧縮がモノラル崩れゼロで効くこと）
    const { stats: mbClean } = renderAndCheck({
      version: 1,
      audio: { duration: 0.55, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        m1: { type: "phys.membrane", freq: 90, decay: 0.32, seed: 2 },
        m2: { type: "phys.modal", material: "metal", freq: 1400, decay: 0.25, seed: 3, gain: -4 },
        mix: { type: "mix.layers", in1: "m1", gain1: 0, in2: "m2", gain2: 0 },
        mb: {
          type: "dyn.multiband",
          in: "mix",
          lowFreq: 200,
          highFreq: 2800,
          lowComp: 0.6,
          midComp: 0.5,
          highComp: 0.5,
          lowGain: 1,
          midGain: 1,
          highGain: 2,
          excite: 0.45,
          mix: 1,
        },
        lim: { type: "dyn.limiter", in: "mb", ceiling: -1.5, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(mbClean.summary.peakDb).toBeGreaterThan(-10);
    expect(mbClean.summary.monoLossDb).toBeLessThan(0.5);
  });
});
