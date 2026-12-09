// osc.vector — Prophet VS / Wavestation / Serum 2 流 2D 4 隅ベクトル・モーフィング発振器（内蔵軌跡オービット＋FM＋ループ完全同期）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export const VECTOR_CORNERS = [
  "analog_saw",
  "fm_glass",
  "vocal_pad",
  "metal_ring",
  "acid_squelch",
  "sub_warm",
  "cyber_buzz",
  "organ_hollow",
  "noise_air",
  "bell_harm",
] as const;

export type VectorCorner = (typeof VECTOR_CORNERS)[number];

export const VECTOR_ORBITS = ["manual", "circle", "figure8", "diamond", "sweep_diag", "spiral"] as const;
export type VectorOrbit = (typeof VECTOR_ORBITS)[number];

/** 指定軌跡・正規化位相 u (0..1) における 2D ベクトル座標 [x, y]（GUI VectorPadEditor 共用）。 */
export function evalVectorOrbit(
  orbit: VectorOrbit,
  u: number,
  baseX: number,
  baseY: number,
  depth: number,
): [number, number] {
  const bx = clamp(baseX, 0, 1);
  const by = clamp(baseY, 0, 1);
  const d = clamp(depth, 0, 1) * 0.48;
  if (orbit === "manual" || d < 1e-4) return [bx, by];

  const tau = Math.PI * 2;
  const ang = u * tau;
  let dx = 0;
  let dy = 0;

  switch (orbit) {
    case "circle":
      dx = Math.cos(ang) * d;
      dy = Math.sin(ang) * d;
      break;
    case "figure8":
      dx = Math.sin(ang) * d;
      dy = Math.sin(ang * 2) * d * 0.85;
      break;
    case "diamond": {
      const f = ((u % 1) + 1) % 1;
      const seg = f * 4;
      if (seg < 1) {
        dx = d * seg;
        dy = d * (1 - seg);
      } else if (seg < 2) {
        const s = seg - 1;
        dx = d * (1 - s);
        dy = -d * s;
      } else if (seg < 3) {
        const s = seg - 2;
        dx = -d * s;
        dy = -d * (1 - s);
      } else {
        const s = seg - 3;
        dx = -d * (1 - s);
        dy = d * s;
      }
      break;
    }
    case "sweep_diag": {
      const tri = 1 - Math.abs((((u % 1) + 1) % 1) * 2 - 1);
      dx = (tri * 2 - 1) * d;
      dy = (tri * 2 - 1) * d;
      break;
    }
    case "spiral": {
      const env = 0.25 + 0.75 * (0.5 - 0.5 * Math.cos(ang));
      dx = Math.cos(ang * 2) * d * env;
      dy = Math.sin(ang * 2) * d * env;
      break;
    }
  }

  return [clamp(bx + dx, 0, 1), clamp(by + dy, 0, 1)];
}

/** 10 種のコーナー音色コアを位相 ph (0..2π) で評価。 */
function evalCornerCore(corner: VectorCorner, ph: number, noiseVal: number): number {
  switch (corner) {
    case "analog_saw":
      return (
        (Math.sin(ph) +
          Math.sin(ph * 2) * 0.5 +
          Math.sin(ph * 3) * 0.33 +
          Math.sin(ph * 4) * 0.25 +
          Math.sin(ph * 5) * 0.2 +
          Math.sin(ph * 6) * 0.14) *
        0.58
      );
    case "fm_glass":
      return Math.sin(ph + 1.9 * Math.sin(ph * 3.0)) * 0.88;
    case "vocal_pad":
      return (Math.sin(ph) * 0.65 + Math.sin(ph * 3) * 0.38 + Math.sin(ph * 5) * 0.26 * Math.pow(0.5 + 0.5 * Math.sin(ph), 2)) * 0.82;
    case "metal_ring":
      return Math.sin(ph + 2.4 * Math.sin(ph * 2.414)) * 0.75 + Math.sin(ph * 3.73) * 0.22;
    case "acid_squelch":
      return Math.tanh((Math.sin(ph) + Math.sin(ph * 2) * 0.72 + Math.sin(ph * 4) * 0.58 + Math.sin(ph * 7) * 0.42) * 1.45) * 0.78;
    case "sub_warm":
      return Math.sin(ph) * 0.85 + Math.sin(ph * 2) * 0.22;
    case "cyber_buzz": {
      const raw = Math.sin(ph) + 0.55 * Math.sin(ph * 3 + 0.4) + 0.35 * Math.sin(ph * 6);
      return Math.round(clamp(raw * 0.65, -1, 1) * 5) / 5;
    }
    case "organ_hollow":
      return (Math.sin(ph) * 0.72 + Math.sin(ph * 3) * 0.36 + Math.sin(ph * 5) * 0.18 + Math.sin(ph * 7) * 0.1) * 0.85;
    case "noise_air":
      return noiseVal * 0.65 + Math.sin(ph) * 0.32;
    case "bell_harm":
      return (Math.sin(ph) * 0.52 + Math.sin(ph * 2.756) * 0.36 + Math.sin(ph * 5.404) * 0.22 + Math.sin(ph * 8.93) * 0.12) * 0.88;
  }
}

export default defineNode({
  type: "osc.vector",
  summary:
    "Prophet VS / Wavestation / Serum 2 流の 2D 4 隅ベクトル・モーフィング発振器。NW/NE/SW/SE に 4 種の音色コアを配置し、X/Y 座標と内蔵軌跡オービットで滑らかに 2 次元ブレンドする",
  inputs: {
    fmIn: { optional: true, doc: "オーディオレート FM 変調用の外部入力（任意）" },
  },
  params: {
    nw: p.enum({ values: VECTOR_CORNERS, default: "analog_saw", doc: "左上 (X=0, Y=1) の音色コア" }),
    ne: p.enum({ values: VECTOR_CORNERS, default: "fm_glass", doc: "右上 (X=1, Y=1) の音色コア" }),
    sw: p.enum({ values: VECTOR_CORNERS, default: "sub_warm", doc: "左下 (X=0, Y=0) の音色コア" }),
    se: p.enum({ values: VECTOR_CORNERS, default: "metal_ring", doc: "右下 (X=1, Y=0) の音色コア" }),
    x: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "横軸ベクトル座標（0=左 NW/SW ↔ 1=右 NE/SE）",
    }),
    y: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "縦軸ベクトル座標（0=下 SW/SE ↔ 1=上 NW/NE）",
    }),
    orbit: p.enum({
      values: VECTOR_ORBITS,
      default: "circle",
      doc: "内蔵 2D 軌跡ジェネレータ（manual/circle/figure8/diamond/sweep_diag/spiral）",
    }),
    orbitRate: p.number({
      default: 1.5,
      min: 0.1,
      max: 16,
      hardMin: 0.05,
      hardMax: 48,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "内蔵軌跡の周回速度（loop=true 時は自動整数周期同期）",
    }),
    orbitDepth: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "内蔵軌跡の振幅半径（0=静止、1=4 隅全域スキャン）",
    }),
    freq: p.number({
      default: 165,
      min: 20,
      max: 4000,
      hardMin: 12,
      hardMax: 10000,
      unit: "Hz",
      curve: "exp",
      doc: "基本周波数",
    }),
    fmAmount: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      doc: "fmIn からのオーディオレート FM 深度",
    }),
    unison: p.int({
      default: 3,
      min: 1,
      max: 7,
      hardMin: 1,
      hardMax: 7,
      doc: "ユニゾンボイス数",
    }),
    detune: p.number({
      default: 14,
      min: 0,
      max: 80,
      hardMin: 0,
      hardMax: 150,
      unit: "cents",
      doc: "ユニゾンデチューン幅",
    }),
    spread: p.number({
      default: 0.58,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ広がり",
    }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "乱数種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    nw: "analog_saw",
    ne: "fm_glass",
    sw: "sub_warm",
    se: "metal_ring",
    x: 0.5,
    y: 0.5,
    orbit: "figure8",
    orbitRate: 1.5,
    orbitDepth: 0.82,
    freq: 165,
    unison: 5,
    detune: 16,
  },
  process(ctx) {
    const nw = ctx.enum("nw") as VectorCorner;
    const ne = ctx.enum("ne") as VectorCorner;
    const sw = ctx.enum("sw") as VectorCorner;
    const se = ctx.enum("se") as VectorCorner;
    const xStream = ctx.number("x");
    const yStream = ctx.number("y");
    const orbit = ctx.enum("orbit") as VectorOrbit;
    const rawOrbitRate = clamp(ctx.number("orbitRate").first(), 0.05, 48);
    const orbitDepthStream = ctx.number("orbitDepth");
    const freqStream = ctx.number("freq");
    const fmAmountStream = ctx.number("fmAmount");
    const unison = ctx.int("unison");
    const detuneStream = ctx.number("detune");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const fmBuf = ctx.inputs.fmIn;

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const nCycle = ctx.numSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x56454354));
    const tau = Math.PI * 2;
    const nyquist = sr * 0.44;

    const orbitRate = ctx.loop
      ? Math.max(1, Math.round(rawOrbitRate * dur)) / Math.max(1e-6, dur)
      : rawOrbitRate;

    const hasNoise = nw === "noise_air" || ne === "noise_air" || sw === "noise_air" || se === "noise_air";
    const noiseTable = hasNoise && ctx.loop ? new Float64Array(nCycle) : null;
    if (noiseTable) {
      let lp = 0;
      for (let i = 0; i < nCycle; i++) {
        lp += (prng.nextBipolar() - lp) * 0.35;
        noiseTable[i] = lp * 1.6;
      }
    }

    const phases = new Float64Array(unison);
    const voiceNorm = new Float64Array(unison);
    const panL = new Float64Array(unison);
    const panR = new Float64Array(unison);
    for (let v = 0; v < unison; v++) {
      const norm = unison === 1 ? 0 : (v / (unison - 1)) * 2 - 1;
      voiceNorm[v] = norm;
      phases[v] = prng.nextFloat() * tau;
      const [gL, gR] = panGains(norm * spread);
      panL[v] = gL;
      panR[v] = gR;
    }

    const snapLoop = ctx.loop && freqStream.isConstant && detuneStream.isConstant;
    const snappedHz = new Float64Array(unison);
    if (snapLoop) {
      const bHz = clamp(freqStream.first(), 12, nyquist);
      const det = Math.max(0, detuneStream.first());
      for (let v = 0; v < unison; v++) {
        const rawHz = clamp(bHz * Math.pow(2, (voiceNorm[v]! * det) / 1200), 12, nyquist);
        snappedHz[v] = Math.max(1, Math.round(rawHz * dur)) / Math.max(1e-6, dur);
      }
    }

    const normGain = 0.78 / Math.sqrt(unison);
    let noiseLp = 0;

    for (let i = 0; i < total; i++) {
      const baseHz = clamp(freqStream.at(i), 12, nyquist);
      const det = Math.max(0, detuneStream.at(i));
      const g = dbToGain(gainStream.at(i)) * normGain;
      const fmSig = fmBuf ? 0.5 * (fmBuf.left[i]! + fmBuf.right[i]!) * clamp(fmAmountStream.at(i), 0, 8) : 0;

      const uOrbit = (i / sr) * orbitRate;
      const [vx, vy] = evalVectorOrbit(orbit, uOrbit, xStream.at(i), yStream.at(i), orbitDepthStream.at(i));

      const wNW = (1 - vx) * vy;
      const wNE = vx * vy;
      const wSW = (1 - vx) * (1 - vy);
      const wSE = vx * (1 - vy);

      let nVal = 0;
      if (hasNoise) {
        if (noiseTable) {
          nVal = noiseTable[i % nCycle]!;
        } else {
          noiseLp += (prng.nextBipolar() - noiseLp) * 0.35;
          nVal = noiseLp * 1.6;
        }
      }

      let sumL = 0;
      let sumR = 0;
      for (let v = 0; v < unison; v++) {
        const ph = phases[v]! + fmSig;
        let sample = 0;
        if (wNW > 1e-4) sample += evalCornerCore(nw, ph, nVal) * wNW;
        if (wNE > 1e-4) sample += evalCornerCore(ne, ph, nVal) * wNE;
        if (wSW > 1e-4) sample += evalCornerCore(sw, ph, nVal) * wSW;
        if (wSE > 1e-4) sample += evalCornerCore(se, ph, nVal) * wSE;

        sumL += sample * panL[v]!;
        sumR += sample * panR[v]!;

        const vHz = snapLoop ? snappedHz[v]! : clamp(baseHz * Math.pow(2, (voiceNorm[v]! * det) / 1200), 12, nyquist);
        let nextPh = phases[v]! + (tau * vHz) / sr;
        if (nextPh >= tau) nextPh -= Math.floor(nextPh / tau) * tau;
        phases[v] = nextPh;
      }

      out.left[i] = clamp(sumL * g, -2.5, 2.5);
      out.right[i] = clamp(sumR * g, -2.5, 2.5);
    }

    return out;
  },
});
