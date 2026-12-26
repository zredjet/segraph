// space.convolve — 決定的 FFT コンボリューション（内蔵プロシージャル IR 7 種＋任意入力 IR 畳み込み）。

import { clamp, createStereoBuffer, type StereoBuffer } from "../../dsp/buffer";
import { convolveMonoFft } from "../../dsp/fft";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function synthesizeProceduralIr(
  preset: string,
  lengthSec: number,
  damp: number,
  stereoWidth: number,
  seed: number,
  sr: number,
): StereoBuffer {
  const n = Math.max(64, Math.min(Math.round(sr * 3.0), Math.round(sr * lengthSec)));
  const ir = createStereoBuffer(n);
  const prngL = new Prng(seedMix(seed, 0xc0110001));
  const prngR = new Prng(seedMix(seed, 0xc0110002));
  const svfL = new ZdfSvf();
  const svfR = new ZdfSvf();

  if (preset === "speaker_small") {
    // 小型ラジオ・スピーカーキャビネットの箱鳴り IR（短い共振バースト）
    const boxLen = Math.min(n, Math.round(sr * 0.045));
    const modes = [
      { f: 420, q: 3.2, g: 0.7 },
      { f: 1180, q: 4.5, g: 0.9 },
      { f: 2450, q: 3.8, g: 0.65 },
      { f: 3450, q: 5.0, g: 0.4 },
    ];
    for (let i = 0; i < boxLen; i++) {
      const t = i / sr;
      let vL = i === 0 ? 0.55 : 0;
      let vR = i === 0 ? 0.55 : 0;
      for (let m = 0; m < modes.length; m++) {
        const md = modes[m]!;
        const dec = Math.exp(-t * (45 + m * 28));
        const ph = 2 * Math.PI * md.f * t;
        vL += Math.sin(ph) * md.g * dec * 0.25;
        vR += Math.sin(ph + stereoWidth * 0.25 * (m + 1)) * md.g * dec * 0.25;
      }
      const grit = (prngL.nextBipolar() * 0.08) * Math.exp(-t * 140);
      ir.left[i] = vL + grit;
      ir.right[i] = vR + grit * (1 - stereoWidth * 0.5) + prngR.nextBipolar() * 0.08 * Math.exp(-t * 140) * stereoWidth * 0.5;
    }
    svfL.setParams("highpass", 280, 0.8, 0, sr);
    svfR.setParams("highpass", 280, 0.8, 0, sr);
    for (let i = 0; i < boxLen; i++) {
      ir.left[i] = svfL.processSample(ir.left[i]!);
      ir.right[i] = svfR.processSample(ir.right[i]!);
    }
    return normalizeIrEnergy(ir);
  }

  if (preset === "outdoor_slap") {
    // 屋外・峡谷の壁反射スラップバック IR
    const taps = [
      { ms: 42, g: 0.68, pan: -0.35 },
      { ms: 67, g: 0.52, pan: 0.42 },
      { ms: 118, g: 0.36, pan: -0.55 },
      { ms: 175, g: 0.24, pan: 0.5 },
      { ms: 245, g: 0.14, pan: -0.3 },
      { ms: 330, g: 0.08, pan: 0.25 },
    ];
    for (const tap of taps) {
      const idx = Math.round((tap.ms / 1000) * sr);
      if (idx >= n) continue;
      const burst = Math.min(n - idx, Math.round(sr * 0.025));
      for (let k = 0; k < burst; k++) {
        const env = Math.exp(-k / (sr * 0.006));
        const noiseL = k === 0 ? 0.6 : prngL.nextBipolar() * 0.45;
        const noiseR = k === 0 ? 0.6 : prngR.nextBipolar() * 0.45;
        const pan = tap.pan * stereoWidth;
        const gL = tap.g * Math.cos(((pan + 1) * Math.PI) / 4);
        const gR = tap.g * Math.sin(((pan + 1) * Math.PI) / 4);
        ir.left[idx + k] = ir.left[idx + k]! + noiseL * env * gL;
        ir.right[idx + k] = ir.right[idx + k]! + noiseR * env * gR;
      }
    }
    const lpHz = clamp(9500 * (1 - damp * 0.72), 800, 14000);
    svfL.setParams("lowpass", lpHz, 0.707, 0, sr);
    svfR.setParams("lowpass", lpHz, 0.707, 0, sr);
    for (let i = 0; i < n; i++) {
      ir.left[i] = svfL.processSample(ir.left[i]!);
      ir.right[i] = svfR.processSample(ir.right[i]!);
    }
    return normalizeIrEnergy(ir);
  }

  if (preset === "spring") {
    // レトロ・スプリングリバーブタンク（分散チャープと金属バネ共鳴）
    const springDecay = Math.max(0.08, lengthSec);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.exp((-6.5 * t) / springDecay);
      const chirp = Math.sin(2 * Math.PI * (160 * t + 650 * t * t)) * 0.35 * Math.exp(-t * 14);
      const twang = (Math.sin(2 * Math.PI * 1420 * t) * 0.25 + Math.sin(2 * Math.PI * 2380 * t) * 0.18) * Math.exp(-t * 9);
      const nL = prngL.nextBipolar();
      const nR = prngR.nextBipolar();
      const diff = stereoWidth;
      ir.left[i] = (nL * 0.65 + chirp + twang) * env;
      ir.right[i] = ((nL * (1 - diff) + nR * diff) * 0.65 + chirp + twang * 0.9) * env;
    }
    svfL.setParams("bandpass", clamp(2400 * (1 - damp * 0.5), 600, 5000), 0.75, 0, sr);
    svfR.setParams("bandpass", clamp(2400 * (1 - damp * 0.5), 600, 5000), 0.75, 0, sr);
    for (let i = 0; i < n; i++) {
      ir.left[i] = svfL.processSample(ir.left[i]!);
      ir.right[i] = svfR.processSample(ir.right[i]!);
    }
    return normalizeIrEnergy(ir);
  }

  // 空間プリセット（wood_room / stone_cave / metal_duct / large_hall）
  const isMetal = preset === "metal_duct";
  const isCave = preset === "stone_cave";
  const isHall = preset === "large_hall";

  const erCount = isMetal ? 18 : isCave ? 14 : isHall ? 16 : 12;
  const erSpanMs = isMetal ? 32 : isCave ? 95 : isHall ? 85 : 38;
  for (let e = 0; e < erCount; e++) {
    const ms = 2 + Math.pow((e + 0.5) / erCount, 1.35) * erSpanMs + prngL.nextFloat() * 3;
    const idx = Math.min(n - 1, Math.round((ms / 1000) * sr));
    const amp = Math.pow(1 - e / (erCount + 2), 1.4) * (isMetal ? 0.95 : 0.75);
    const signL = prngL.nextFloat() < 0.5 ? 1 : -1;
    const signR = prngR.nextFloat() < 0.5 ? 1 : -1;
    ir.left[idx] = ir.left[idx]! + amp * signL;
    ir.right[idx] = ir.right[idx]! + amp * (signL * (1 - stereoWidth) + signR * stereoWidth);
  }

  // 金属ダクトは管共鳴モードを重畳
  if (isMetal) {
    const ductModes = [310, 645, 985, 1490, 2120, 2940];
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.exp((-6.0 * t) / Math.max(0.08, lengthSec));
      let mSum = 0;
      for (let m = 0; m < ductModes.length; m++) {
        mSum += Math.sin(2 * Math.PI * ductModes[m]! * t) * Math.exp(-m * 0.25);
      }
      const nL = prngL.nextBipolar();
      const nR = prngR.nextBipolar();
      ir.left[i] = ir.left[i]! + (mSum * 0.12 + nL * 0.42) * env;
      ir.right[i] = ir.right[i]! + (mSum * 0.12 + (nL * (1 - stereoWidth) + nR * stereoWidth) * 0.42) * env;
    }
  } else {
    const attackSec = isHall ? 0.035 : isCave ? 0.022 : 0.008;
    const decayRate = 6.9 / Math.max(0.05, lengthSec);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const build = t < attackSec ? t / attackSec : 1;
      const env = build * Math.exp(-t * decayRate);
      const nL = prngL.nextBipolar();
      const nR = prngR.nextBipolar();
      ir.left[i] = ir.left[i]! + nL * 0.45 * env;
      ir.right[i] = ir.right[i]! + (nL * (1 - stereoWidth) + nR * stereoWidth) * 0.45 * env;
    }
  }

  // 材質ごとの時間依存ダンピング LPF（高域が先に減衰してリアルな空気吸収になる）
  const baseCut = isCave ? 4200 : isMetal ? 11000 : isHall ? 8200 : 6200;
  const endCut = clamp(baseCut * (0.18 + (1 - damp) * 0.45), 350, 12000);
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1);
    const fc = clamp(baseCut * Math.pow(endCut / baseCut, u) * (1 - damp * 0.45), 250, sr * 0.44);
    svfL.setParams("lowpass", fc, 0.707, 0, sr);
    svfR.setParams("lowpass", fc, 0.707, 0, sr);
    ir.left[i] = svfL.processSample(ir.left[i]!);
    ir.right[i] = svfR.processSample(ir.right[i]!);
  }
  return normalizeIrEnergy(ir);
}

function normalizeIrEnergy(ir: StereoBuffer): StereoBuffer {
  let eL = 0;
  let eR = 0;
  for (let i = 0; i < ir.length; i++) {
    eL += ir.left[i]! * ir.left[i]!;
    eR += ir.right[i]! * ir.right[i]!;
  }
  const rms = Math.sqrt(Math.max(1e-12, 0.5 * (eL + eR)));
  const scale = 0.85 / rms;
  for (let i = 0; i < ir.length; i++) {
    ir.left[i] = ir.left[i]! * scale;
    ir.right[i] = ir.right[i]! * scale;
  }
  return ir;
}

export default defineNode({
  type: "space.convolve",
  summary: "決定的 FFT 畳み込みノード。内蔵プロシージャル IR 7 種（木部屋・洞窟・金属ダクト・ホール・スプリング・小型スピーカー・屋外反射）または外部 WAV/ノード IR で実在感のある空間・ボディ鳴りを与える",
  inputs: {
    in: { doc: "入力音声" },
    ir: { optional: true, doc: "任意の畳み込みインパルス応答（audio.load の WAV IR や phys.modal 等。省略時は preset を使用）" },
  },
  params: {
    preset: p.enum({
      values: ["wood_room", "stone_cave", "metal_duct", "large_hall", "spring", "speaker_small", "outdoor_slap"],
      default: "wood_room",
      aliases: ["room", "material"],
      doc: "内蔵プロシージャル IR の種類（ir 未接続時に使用）",
    }),
    length: p.number({
      default: 0.45,
      min: 0.03,
      max: 2.5,
      hardMin: 0.01,
      hardMax: 3.0,
      unit: "s",
      animatable: false,
      doc: "IR の長さ（最大 3.0 秒）",
    }),
    preDelay: p.number({
      default: 0.004,
      min: 0,
      max: 0.1,
      hardMin: 0,
      hardMax: 0.3,
      unit: "s",
      animatable: false,
      doc: "畳み込み残響の開始遅延",
    }),
    damp: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "高域の吸収（高いほど暗く落ち着いた空間）",
    }),
    stereo: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "IR のステレオ非相関度（広がり）",
    }),
    mix: p.number({
      default: 0.32,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と畳み込み音の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "初期反射パターンの種",
    }),
  },
  example: {
    preset: "stone_cave",
    length: 0.85,
    preDelay: 0.012,
    damp: 0.4,
    stereo: 0.8,
    mix: 0.35,
    seed: 7,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const extIr = ctx.inputs.ir;
    const preset = ctx.enum("preset");
    const lengthSec = ctx.number("length").first();
    const preDelaySec = ctx.number("preDelay").first();
    const damp = ctx.number("damp").first();
    const stereo = ctx.number("stereo").first();
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const maxIrSamples = Math.max(32, Math.min(Math.round(sr * 3.0), Math.round(sr * lengthSec)));

    let irBuf: StereoBuffer;
    if (extIr && extIr.length > 0) {
      const len = Math.min(extIr.length, maxIrSamples);
      irBuf = createStereoBuffer(len);
      irBuf.left.set(extIr.left.subarray(0, len));
      irBuf.right.set(extIr.right.subarray(0, len));
      // 外部 IR の末尾を軽くフェードして不連続を防止
      const fade = Math.min(64, Math.floor(len * 0.1));
      for (let k = 0; k < fade; k++) {
        const w = (fade - k) / fade;
        const idx = len - fade + k;
        irBuf.left[idx] = irBuf.left[idx]! * w;
        irBuf.right[idx] = irBuf.right[idx]! * w;
      }
      irBuf = normalizeIrEnergy(irBuf);
    } else {
      irBuf = synthesizeProceduralIr(preset, lengthSec, damp, stereo, seed, sr);
    }

    const wetL = convolveMonoFft(src.left, irBuf.left);
    const wetR = convolveMonoFft(src.right, irBuf.right);
    const preSamples = Math.round(preDelaySec * sr);

    const out = createStereoBuffer(ctx.totalSamples);
    for (let i = 0; i < ctx.totalSamples; i++) {
      const m = clamp(mixStream.at(i), 0, 1);
      const wi = i - preSamples;
      const wL = wi >= 0 ? wetL[wi]! : 0;
      const wR = wi >= 0 ? wetR[wi]! : 0;
      out.left[i] = src.left[i]! * (1 - m) + wL * m;
      out.right[i] = src.right[i]! * (1 - m) + wR * m;
    }
    return out;
  },
});
