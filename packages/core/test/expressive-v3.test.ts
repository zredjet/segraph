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

function rmsRange(samples: Float64Array, startIdx: number, endIdx: number): number {
  const lo = Math.max(0, Math.floor(startIdx));
  const hi = Math.min(samples.length, Math.floor(endIdx));
  if (hi <= lo) return 0;
  let sum = 0;
  for (let i = lo; i < hi; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / (hi - lo));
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

describe("Expressive Upgrade v3 (Universal Modulation + Themes 1-5: 12 new nodes)", () => {
  it("Theme 1: 汎用パラメータ変調（wave / env / exp / parts 展開 / エラー検知）と mod.cv 全 7 波形", () => {
    // mod.cv 全 7 波形が filter.biquad.freq を決定的に変調できること
    for (const wave of ["sine", "triangle", "saw", "square", "sh", "wander", "chaos"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          cv: { type: "mod.cv", wave, rate: 5, polarity: "bipolar", smooth: 0.005, depth: 1, seed: 11 },
          osc: { type: "osc.basic", wave: "saw", freq: 180 },
          flt: {
            type: "filter.biquad",
            in: "osc",
            mode: "lowpass",
            freq: { mod: "cv", base: 900, amount: 1.5, curve: "exp", min: 120, max: 6000 },
            q: 2.0,
          },
          env: { type: "env.adsr", in: "flt", attack: 0.004, hold: 0.3, decay: 0.1, sustain: 0, release: 0.03 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `mod.cv wave=${wave}`).toBeGreaterThan(-16);
    }

    // loop=true でのシームレス変調
    const { stats: loopMod } = renderAndCheck({
      version: 1,
      audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: true },
      nodes: {
        cv: { type: "mod.cv", wave: "sine", rate: 3.1, polarity: "bipolar", smooth: 0, depth: 1, seed: 1 },
        bed: { type: "noise.color", color: "pink", stereo: false, seed: 2, gain: -6 },
        flt: {
          type: "filter.biquad",
          in: "bed",
          mode: "bandpass",
          freq: { mod: "cv", base: 800, amount: 400, min: 200, max: 3000 },
          q: 1.8,
          makeupGain: 4,
        },
        lim: { type: "dyn.limiter", in: "flt", ceiling: -2.0, fadeOut: 0 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(loopMod.loopSeam).not.toBeNull();
    expect(loopMod.loopSeam!.sampleJump).toBeLessThanOrEqual(0.08);
    expect(loopMod.loopSeam!.rmsDiffDb).toBeLessThanOrEqual(3.0);

    // source: "env" エンベロープ追従変調（打撃直後は明るく、減衰後は暗く閉じる）
    const { rendered: envMod } = renderAndCheck({
      version: 1,
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        hit: { type: "phys.membrane", freq: 95, decay: 0.14, seed: 3 },
        pad: { type: "noise.color", color: "white", stereo: false, seed: 4, gain: -6 },
        flt: {
          type: "filter.biquad",
          in: "pad",
          mode: "lowpass",
          freq: { mod: "hit", source: "env", base: 250, amount: 5500, attack: 0.002, release: 0.05, gain: 2.0, min: 150, max: 8000 },
          q: 1.0,
        },
        out: { type: "output.wav", in: "flt", bitDepth: "16" },
      },
    });
    const earlySpec = dominantBinHz(envMod.buffer.left, 48000, 1800, 2048);
    const lateSpec = dominantBinHz(envMod.buffer.left, 48000, 20000, 2048);
    // 高域 (>1500Hz) の平均マグニチュードが打撃直後の方が遥かに大きいこと
    const avgHigh = (mag: Float64Array) => {
      let s = 0;
      const startBin = Math.floor((1500 * 2048) / 48000);
      const endBin = Math.floor((6000 * 2048) / 48000);
      for (let k = startBin; k < endBin; k++) s += mag[k]!;
      return s / (endBin - startBin);
    };
    expect(avgHigh(earlySpec.mag)).toBeGreaterThan(avgHigh(lateSpec.mag) * 3.0);

    // 循環参照エラー（E_CYCLE）と未定義ノード参照（E_BAD_REF）の検知
    const cyc = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "sine", freq: { mod: "flt", base: 440, amount: 100 } },
          flt: { type: "filter.biquad", in: "osc", mode: "lowpass", freq: 1000, q: 0.707 },
          out: { type: "output.wav", in: "flt", bitDepth: "16" },
        },
      }),
    );
    expect(cyc.issues.some((i) => i.code === "E_CYCLE")).toBe(true);

    const badRef = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "sine", freq: { mod: "ghostNode", base: 440, amount: 100 } },
          out: { type: "output.wav", in: "osc", bitDepth: "16" },
        },
      }),
    );
    expect(badRef.issues.some((i) => i.code === "E_BAD_REF")).toBe(true);

    // parts 定義内の { mod: "<内部ノード>" } が展開リライトされて正常動作すること
    const { stats: partStats } = renderAndCheck({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      parts: {
        wobble: {
          inputs: ["in"],
          out: "flt",
          params: { rate: { type: "number", value: 6, min: 0.5, max: 30 } },
          nodes: {
            lfo: { type: "mod.cv", wave: "sine", rate: "$rate", polarity: "bipolar", smooth: 0.002, depth: 1, seed: 1 },
            flt: {
              type: "filter.biquad",
              in: "in",
              mode: "lowpass",
              freq: { mod: "lfo", base: 1000, amount: 600, min: 200, max: 4000 },
              q: 1.5,
            },
          },
        },
      },
      nodes: {
        src: { type: "osc.basic", wave: "saw", freq: 200 },
        wob: { type: "part.wobble", in: "src", rate: 8 },
        env: { type: "env.adsr", in: "wob", attack: 0.004, hold: 0.28, decay: 0.08, sustain: 0, release: 0.03 },
        out: { type: "output.wav", in: "env", bitDepth: "16" },
      },
    });
    expect(partStats.summary.peakDb).toBeGreaterThan(-16);
  });

  it("Theme 2: space.binaural（左右定位・距離減衰）と space.occlusion（5 材質・連続遮蔽）", () => {
    // space.binaural: 左定位(-90°)は L > R、右定位(+90°)は R > L、遠距離は減衰
    const runBin = (azimuth: number, elevation: number, distance: number) =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "noise.color", color: "pink", stereo: false, seed: 7, gain: -6 },
          env: { type: "env.adsr", in: "src", attack: 0.005, hold: 0.22, decay: 0.08, sustain: 0, release: 0.03 },
          bin: { type: "space.binaural", in: "env", azimuth, elevation, distance },
          out: { type: "output.wav", in: "bin", bitDepth: "16" },
        },
      });

    const leftPos = runBin(-90, 0, 1.2);
    const rightPos = runBin(90, 0, 1.2);
    const farPos = runBin(0, 0, 12.0);
    const nearPos = runBin(0, 0, 1.2);

    const lRmsAtLeft = rmsRange(leftPos.rendered.buffer.left, 1000, 12000);
    const rRmsAtLeft = rmsRange(leftPos.rendered.buffer.right, 1000, 12000);
    expect(lRmsAtLeft).toBeGreaterThan(rRmsAtLeft * 1.4);

    const lRmsAtRight = rmsRange(rightPos.rendered.buffer.left, 1000, 12000);
    const rRmsAtRight = rmsRange(rightPos.rendered.buffer.right, 1000, 12000);
    expect(rRmsAtRight).toBeGreaterThan(lRmsAtRight * 1.4);

    const nearRms = rmsRange(nearPos.rendered.buffer.left, 1000, 12000);
    const farRms = rmsRange(farPos.rendered.buffer.left, 1000, 12000);
    expect(nearRms).toBeGreaterThan(farRms * 1.8);

    // space.occlusion 全 5 材質 + amount 増加でスペクトル重心が下がること
    const { stats: dryOcc } = renderAndCheck({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "noise.color", color: "white", stereo: false, seed: 9, gain: -8 },
        env: { type: "env.adsr", in: "src", attack: 0.005, hold: 0.25, decay: 0.1, sustain: 0, release: 0.03 },
        occ: { type: "space.occlusion", in: "env", material: "underwater", amount: 0.0 },
        out: { type: "output.wav", in: "occ", bitDepth: "16" },
      },
    });

    for (const material of ["wall", "door", "underwater", "helmet", "distant"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "noise.color", color: "white", stereo: false, seed: 9, gain: -8 },
          env: { type: "env.adsr", in: "src", attack: 0.005, hold: 0.25, decay: 0.1, sustain: 0, release: 0.03 },
          occ: { type: "space.occlusion", in: "env", material, amount: 0.9, resonance: 0.6 },
          lim: { type: "dyn.limiter", in: "occ", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `occlusion material=${material}`).toBeGreaterThan(-24);
      expect(stats.summary.centroidHz, `occlusion darkens material=${material}`).toBeLessThan(dryOcc.summary.centroidHz * 0.65);
    }
  });

  it("Theme 3: distort.tape / distort.cabinet（6 モデル）/ osc.fm4（8 アルゴリズム＋帰還）", () => {
    // distort.tape: 倍音付加とシード依存性
    const runTape = (seed: number, drive: number) =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "sine", freq: 220 },
          env: { type: "env.adsr", in: "osc", attack: 0.005, hold: 0.3, decay: 0.1, sustain: 0, release: 0.03 },
          tape: { type: "distort.tape", in: "env", drive, wow: 0.35, flutter: 0.25, warmth: 0.45, dropout: 0.25, hiss: 0.1, seed },
          lim: { type: "dyn.limiter", in: "tape", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
    const t1 = runTape(10, 0.85);
    const t2 = runTape(20, 0.85);
    expect(t1.stats.summary.centroidHz).toBeGreaterThan(320);
    expect(t1.rendered.buffer.left).not.toEqual(t2.rendered.buffer.left);

    // distort.cabinet 全 6 モデル
    const cabCentroids: Record<string, number> = {};
    for (const model of ["guitar_cab", "megaphone", "crt_tv", "handheld", "intercom", "phonograph"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: { type: "osc.basic", wave: "saw", freq: 180 },
          env: { type: "env.adsr", in: "osc", attack: 0.004, hold: 0.25, decay: 0.1, sustain: 0, release: 0.03 },
          cab: { type: "distort.cabinet", in: "env", model, drive: 0.55, resonance: 0.65, mix: 1 },
          lim: { type: "dyn.limiter", in: "cab", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `cabinet model=${model}`).toBeGreaterThan(-18);
      cabCentroids[model] = stats.summary.centroidHz;
    }
    // 拡声器はギターキャビ・蓄音機と明確に異なる帯域重心を持つこと
    expect(cabCentroids["megaphone"]).toBeGreaterThan(cabCentroids["guitar_cab"]! * 1.15);

    // osc.fm4 全 8 アルゴリズム + OP4 帰還増加で倍音が増えること
    for (const algo of ["0", "1", "2", "3", "4", "5", "6", "7"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          fm: { type: "osc.fm4", algo, freq: 220, r2: 2.0, r3: 3.5, r4: 5.0, m2: 2.2, m3: 1.8, m4: 1.4, feedback: 0.4, modDecay: 0.3 },
          env: { type: "env.adsr", in: "fm", attack: 0.003, hold: 0.24, decay: 0.12, sustain: 0, release: 0.03 },
          lim: { type: "dyn.limiter", in: "env", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `osc.fm4 algo=${algo}`).toBeGreaterThan(-16);
    }

    const fmFb0 = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        fm: { type: "osc.fm4", algo: "0", freq: 220, r2: 2, r3: 3, r4: 4, m2: 1.2, m3: 1.2, m4: 1.5, feedback: 0, modDecay: 0.5 },
        out: { type: "output.wav", in: "fm", bitDepth: "16" },
      },
    });
    const fmFbHi = renderAndCheck({
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        fm: { type: "osc.fm4", algo: "0", freq: 220, r2: 2, r3: 3, r4: 4, m2: 1.2, m3: 1.2, m4: 1.5, feedback: 1.2, modDecay: 0.5 },
        out: { type: "output.wav", in: "fm", bitDepth: "16" },
      },
    });
    expect(fmFbHi.stats.summary.centroidHz).toBeGreaterThan(fmFb0.stats.summary.centroidHz);
  });

  it("Theme 4: phys.electric / phys.liquid（5 モデル）/ phys.mech（5 モデル）", () => {
    // phys.electric
    const e1 = renderAndCheck({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        el: { type: "phys.electric", humFreq: 120, intensity: 0.9, sparkRate: 85, crackle: 0.75, brightness: 0.7, spread: 0.5, seed: 11 },
        lim: { type: "dyn.limiter", in: "el", ceiling: -2.0, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    const e2 = renderAndCheck({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        el: { type: "phys.electric", humFreq: 120, intensity: 0.9, sparkRate: 85, crackle: 0.75, brightness: 0.7, spread: 0.5, seed: 22 },
        lim: { type: "dyn.limiter", in: "el", ceiling: -2.0, fadeOut: 0.05 },
        out: { type: "output.wav", in: "lim", bitDepth: "16" },
      },
    });
    expect(e1.stats.summary.leadingSilenceMs).toBeLessThan(5);
    expect(e1.stats.summary.peakDb).toBeGreaterThan(-16);
    expect(e1.rendered.buffer.left).not.toEqual(e2.rendered.buffer.left);

    // phys.liquid 全 5 モデル
    for (const model of ["splash", "pour", "drip", "boil", "mud"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          liq: { type: "phys.liquid", model, flow: 0.85, pitch: 520, density: 0.7, viscosity: 0.35, spread: 0.45, seed: 17 },
          lim: { type: "dyn.limiter", in: "liq", ceiling: -1.5, fadeOut: 0.05 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `liquid model=${model}`).toBeGreaterThan(-24);
    }

    // phys.mech 全 5 モデル
    for (const model of ["ratchet", "gears", "bolt", "switch", "clockwork"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          m: { type: "phys.mech", model, rate: 16, pitch: 960, tension: 0.7, jitter: 0.12, spread: 0.35, seed: 31 },
          lim: { type: "dyn.limiter", in: "m", ceiling: -2.0, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `mech model=${model}`).toBeGreaterThan(-24);
      expect(stats.summary.leadingSilenceMs, `mech leadSil=${model}`).toBeLessThan(5);
    }
  });

  it("Theme 5: pitch.resonator（和音導波管）/ spectral.match（重心転写）/ spectral.split（HPSS 分離）", () => {
    // pitch.resonator: ノイズの単発励振が明確な低フラットネス和音共鳴へ変わること
    for (const chord of ["maj7", "minor", "dim", "fifth", "pentatonic"] as const) {
      const { stats } = renderAndCheck({
        version: 1,
        audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          n: { type: "noise.color", color: "white", stereo: false, seed: 5 },
          imp: { type: "env.adsr", in: "n", attack: 0.0005, hold: 0.008, decay: 0.015, sustain: 0, release: 0.005 },
          res: { type: "pitch.resonator", in: "imp", chord, rootFreq: 261.63, decay: 0.85, brightness: 0.65, detune: 6, spread: 0.6, mix: 0.98 },
          lim: { type: "dyn.limiter", in: "res", ceiling: -1.5, fadeOut: 0.06 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
      expect(stats.summary.peakDb, `resonator chord=${chord}`).toBeGreaterThan(-22);
      expect(stats.summary.flatness, `resonator tonal=${chord}`).toBeLessThan(0.08);
    }

    // spectral.match: 明るい参照 vs 暗い参照へホワイトノイズの重心が明確に寄ること
    const runMatch = (refMode: "lowpass" | "highpass", refFreq: number) =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "noise.color", color: "white", stereo: false, seed: 12, gain: -8 },
          srcEnv: { type: "env.adsr", in: "src", attack: 0.005, hold: 0.35, decay: 0.1, sustain: 0, release: 0.03 },
          refNoise: { type: "noise.color", color: "pink", stereo: false, seed: 13, gain: -6 },
          refFlt: { type: "filter.biquad", in: "refNoise", mode: refMode, freq: refFreq, q: 0.9 },
          refEnv: { type: "env.adsr", in: "refFlt", attack: 0.005, hold: 0.35, decay: 0.1, sustain: 0, release: 0.03 },
          matched: { type: "spectral.match", in: "srcEnv", ref: "refEnv", fftSize: "1024", amount: 0.95, smooth: 0.3, maxBoostDb: 18, mix: 1 },
          lim: { type: "dyn.limiter", in: "matched", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim", bitDepth: "16" },
        },
      });
    const darkMatched = runMatch("lowpass", 420);
    const brightMatched = runMatch("highpass", 4200);
    expect(brightMatched.stats.summary.centroidHz).toBeGreaterThan(darkMatched.stats.summary.centroidHz * 2.2);

    // spectral.split: アタッククリック＋持続正弦波を transient / tonal / balance で綺麗に分離できること
    const runSplit = (mode: "transient" | "tonal" | "balance") =>
      renderAndCheck({
        version: 1,
        audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          clickSrc: { type: "noise.color", color: "white", stereo: false, seed: 3 },
          click: { type: "env.adsr", in: "clickSrc", attack: 0.0005, hold: 0.003, decay: 0.012, sustain: 0, release: 0.005 },
          toneSrc: { type: "osc.basic", wave: "sine", freq: 520, gain: -4 },
          tone: { type: "env.adsr", in: "toneSrc", attack: 0.005, hold: 0.45, decay: 0.12, sustain: 0, release: 0.04 },
          mix: { type: "mix.layers", in1: "click", gain1: 0, in2: "tone", gain2: -2 },
          sp: { type: "spectral.split", in: "mix", mode, fftSize: "1024", separation: 2.5, transientGain: 3, tonalGain: -3, mix: 1 },
          out: { type: "output.wav", in: "sp", bitDepth: "16" },
        },
      });
    const transRes = runSplit("transient");
    const tonalRes = runSplit("tonal");
    const balRes = runSplit("balance");

    // 持続区間 (200ms〜450ms) のエネルギーは tonal >> transient であること
    const tonalLate = rmsRange(tonalRes.rendered.buffer.left, 0.2 * 48000, 0.45 * 48000);
    const transLate = rmsRange(transRes.rendered.buffer.left, 0.2 * 48000, 0.45 * 48000);
    expect(tonalLate).toBeGreaterThan(transLate * 4.0);

    // 先頭アタック区間 (0〜35ms) に対する持続区間の比は transient の方が圧倒的にアタック寄りであること
    const transEarly = rmsRange(transRes.rendered.buffer.left, 0, 0.035 * 48000);
    expect(transEarly).toBeGreaterThan(transLate * 3.0);
    expect(balRes.stats.summary.peakDb).toBeGreaterThan(-16);
  });
});
