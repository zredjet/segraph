// phys.granular — 物理粒体・接触アバランチ音源（中〜中高域の角張り石噛み込み＆粗大 stick-slip ラチェット摩擦＋微細グリット雑音）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface GranularSpec {
  readonly rateBase: number;
  readonly freqLo: number;
  readonly freqHi: number;
  readonly tauMs: number;
  readonly clickAmp: number;
  readonly shearLo: number;
  readonly shearHi: number;
  readonly shearLp: number;
  readonly shearQ: number;
  readonly shearAmp: number;
  readonly gritSpikeProb: number;
  readonly clusterProb: number;
  readonly clusterSize: number;
  readonly crystalRing: number;
}

const GRANULAR_SPECS: Readonly<Record<string, GranularSpec>> = {
  gravel:     { rateBase: 520, freqLo: 680,  freqHi: 5800,  tauMs: 1.45, clickAmp: 1.08, shearLo: 860,  shearHi: 3600, shearLp: 7600,  shearQ: 0.85, shearAmp: 0.72, gritSpikeProb: 0.14, clusterProb: 0.54, clusterSize: 6, crystalRing: 0 },
  sand:       { rateBase: 940, freqLo: 2200, freqHi: 10800, tauMs: 0.55, clickAmp: 0.66, shearLo: 2600, shearHi: 8800, shearLp: 12500, shearQ: 0.62, shearAmp: 0.92, gritSpikeProb: 0.22, clusterProb: 0.24, clusterSize: 3, crystalRing: 0 },
  dirt:       { rateBase: 450, freqLo: 520,  freqHi: 4200,  tauMs: 1.55, clickAmp: 0.85, shearLo: 640,  shearHi: 2900, shearLp: 6200,  shearQ: 0.88, shearAmp: 0.78, gritSpikeProb: 0.12, clusterProb: 0.38, clusterSize: 4, crystalRing: 0 },
  debris:     { rateBase: 280, freqLo: 320,  freqHi: 5200,  tauMs: 2.35, clickAmp: 1.25, shearLo: 480,  shearHi: 3400, shearLp: 7200,  shearQ: 0.9,  shearAmp: 0.64, gritSpikeProb: 0.11, clusterProb: 0.56, clusterSize: 6, crystalRing: 0 },
  snow:       { rateBase: 620, freqLo: 1050, freqHi: 5800,  tauMs: 1.65, clickAmp: 0.9,  shearLo: 1180, shearHi: 3800, shearLp: 7400,  shearQ: 1.45, shearAmp: 0.88, gritSpikeProb: 0.14, clusterProb: 0.44, clusterSize: 5, crystalRing: 0 },
  leaves:     { rateBase: 360, freqLo: 1350, freqHi: 8200,  tauMs: 2.2,  clickAmp: 0.78, shearLo: 1950, shearHi: 6800, shearLp: 10200, shearQ: 0.75, shearAmp: 0.92, gritSpikeProb: 0.1,  clusterProb: 0.52, clusterSize: 5, crystalRing: 0 },
  glass_grit: { rateBase: 420, freqLo: 2600, freqHi: 12500, tauMs: 2.1,  clickAmp: 1.02, shearLo: 3400, shearHi: 9800, shearLp: 14000, shearQ: 1.15, shearAmp: 0.5,  gritSpikeProb: 0.11, clusterProb: 0.48, clusterSize: 5, crystalRing: 0.38 },
  embers:     { rateBase: 290, freqLo: 1600, freqHi: 10200, tauMs: 0.72, clickAmp: 1.15, shearLo: 850,  shearHi: 4800, shearLp: 11200, shearQ: 0.82, shearAmp: 0.42, gritSpikeProb: 0.08, clusterProb: 0.3,  clusterSize: 3, crystalRing: 0 },
};

export default defineNode({
  type: "phys.granular",
  summary: "荷重 pressure と擦り速度 shear で角張り石の噛み込みアバランチ・粗大 stick-slip 摩擦・微細グリット雑音を合成する物理粒体音源",
  inputs: {},
  params: {
    material: p.enum({
      values: ["gravel", "sand", "dirt", "debris", "snow", "leaves", "glass_grit", "embers"],
      default: "gravel",
      doc: "粒体の材質（gravel=砂利, sand=砂, dirt=土, debris=崩落瓦礫, snow=雪, leaves=落ち葉, glass_grit=ガラス破片, embers=薪の残り火）",
    }),
    pressure: p.number({
      default: 0.75,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "垂直荷重・踏み込み圧（アニメーションで踏み締めや落石の強弱を描く）",
    }),
    shear: p.number({
      default: 0.6,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "水平擦り・滑り速度（上げるほど連続的なザリザリ噛み込み摩擦が増す）",
    }),
    grainSize: p.number({
      default: 0.6,
      min: 0.15,
      max: 1.8,
      hardMin: 0.1,
      hardMax: 3.0,
      animatable: false,
      doc: "粒の大きさ（小さいほど細かい砂利・砂、大きいほどゴロゴロした石・瓦礫）",
    }),
    density: p.number({
      default: 0.85,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.5,
      animatable: false,
      doc: "マイクロ衝突の発生密度倍率",
    }),
    grit: p.number({
      default: 0.75,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "粒間の粗大 stick-slip 噛み込み＆微細擦過雑音の強さ",
    }),
    scatter: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "荷重が抜けたあとに遅れて転がり落ちる小石・破片バウンスの量",
    }),
    spread: p.number({
      default: 0.48,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "粒衝突のステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "全体ゲイン",
    }),
  },
  example: {
    material: "gravel",
    pressure: { keys: [[0, 0.95, "outQuad"], [0.22, 0.85, "inQuad"], [0.55, 0.05]] },
    shear: { keys: [[0, 0.75, "linear"], [0.35, 0.9, "inQuad"], [0.62, 0.04]] },
    grainSize: 0.65,
    density: 0.9,
    grit: 0.85,
    scatter: 0.55,
    seed: 12,
  },
  process(ctx) {
    const material = ctx.enum("material");
    const spec = GRANULAR_SPECS[material] ?? GRANULAR_SPECS.gravel!;
    const pressStream = ctx.number("pressure");
    const shearStream = ctx.number("shear");
    const grainSize = clamp(ctx.number("grainSize").first(), 0.1, 3.0);
    const density = clamp(ctx.number("density").first(), 0.05, 2.5);
    const gritAmt = clamp(ctx.number("grit").first(), 0, 2.0);
    const scatter = clamp(ctx.number("scatter").first(), 0, 1);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 8821));

    const sizePitch = clamp(Math.pow(0.6 / grainSize, 0.45), 0.45, 2.0);
    const sizeTau = clamp(Math.pow(grainSize / 0.6, 0.45), 0.45, 2.2);

    const stamp = (startIdx: number, fHz: number, tauSec: number, amp: number, panL: number, panR: number) => {
      const len = Math.min(total - startIdx, Math.max(8, Math.round(tauSec * 4.5 * sr)));
      if (startIdx < 0 || len <= 2) return;
      const bp = new ZdfSvf();
      bp.setParams("bandpass", clamp(fHz, 160, nyquist), spec.crystalRing > 0 ? 2.2 : 1.6, 0, sr);
      const invTau = 1 / Math.max(1, tauSec * sr);
      const polarity = rng.nextFloat() < 0.5 ? 1 : -1;
      const w = spec.crystalRing > 0 ? (Math.PI * 2 * clamp(fHz * 1.15, 600, nyquist)) / sr : 0;
      const ph = rng.nextFloat() * Math.PI * 2;

      for (let k = 0; k < len; k++) {
        const env = (k < 2 ? (k + 1) * 0.5 : 1) * Math.exp(-k * invTau);
        const n = rng.nextBipolar();
        const shock = k < 3 ? (polarity * (1 - k * 0.3) * 0.68 + n * 0.52) : 0;
        let body = bp.processSample(shock * 1.55 + n * (0.38 + env * 0.92)) * env * 1.4;
        if (spec.crystalRing > 0) {
          body += Math.sin(w * k + ph) * env * spec.crystalRing * 0.32;
        }
        const val = (shock * 0.35 + body) * amp;
        const idx = startIdx + k;
        out.left[idx] = out.left[idx]! + val * panL;
        out.right[idx] = out.right[idx]! + val * panR;
      }
    };

    // 1) 粗大 stick-slip ラチェット摩擦＋中域重心グリットベッド（高域ヒス過多を抑えてザリッ感を強調）
    const bp1L = new ZdfSvf();
    const bp1R = new ZdfSvf();
    const bp2L = new ZdfSvf();
    const bp2R = new ZdfSvf();
    const lpOutL = new ZdfSvf();
    const lpOutR = new ZdfSvf();
    lpOutL.setParams("lowpass", clamp(spec.shearLp * sizePitch, 2200, nyquist), 0.707, 0, sr);
    lpOutR.setParams("lowpass", clamp(spec.shearLp * sizePitch, 2200, nyquist), 0.707, 0, sr);

    let texMod = 0.6;
    let ratchetVal = 0.8;
    let ratchetLeft = 0;

    for (let i = 0; i < total; i++) {
      const p = clamp(pressStream.at(i), 0, 2);
      const sh = clamp(shearStream.at(i), 0, 2);
      const act = clamp(p * 0.55 + sh * 0.78, 0, 2);

      if (i % 16 === 0) {
        const f1 = clamp(spec.shearLo * sizePitch * (0.85 + sh * 0.25), 180, nyquist);
        const f2 = clamp(spec.shearHi * sizePitch * (0.82 + p * 0.2), 360, nyquist);
        bp1L.setParams("bandpass", f1, spec.shearQ, 0, sr);
        bp1R.setParams("bandpass", clamp(f1 * 1.08, 180, nyquist), spec.shearQ, 0, sr);
        bp2L.setParams("bandpass", f2, 0.85, 0, sr);
        bp2R.setParams("bandpass", clamp(f2 * 0.93, 360, nyquist), 0.85, 0, sr);
      }

      if (ratchetLeft <= 0) {
        ratchetVal = 0.22 + Math.pow(rng.nextFloat(), 1.35) * 1.68;
        ratchetLeft = Math.round(sr * (0.0025 + rng.nextFloat() * 0.009));
      }
      ratchetLeft--;

      const n1 = rng.nextBipolar();
      const n2 = rng.nextBipolar();
      texMod += (0.3 + rng.nextFloat() * 0.95 - texMod) * 0.045;

      const spProb = spec.gritSpikeProb * clamp(gritAmt, 0, 1.8) * clamp(act, 0, 1.5);
      const spL = rng.nextFloat() < spProb ? rng.nextBipolar() * (1.2 + rng.nextFloat() * 1.8) : 0;
      const spR = rng.nextFloat() < spProb ? rng.nextBipolar() * (1.2 + rng.nextFloat() * 1.8) : 0;

      const nL = n1 * 0.75 + spL * 0.65;
      const nR = (n1 * (1 - spread * 0.75) + n2 * (spread * 0.75)) * 0.75 + spR * 0.65;

      const gritBlend = 1 - clamp(gritAmt * 0.35, 0, 0.5) + ratchetVal * clamp(gritAmt * 0.42, 0, 0.7);
      const sL = lpOutL.processSample(bp1L.processSample(nL) * 1.32 + bp2L.processSample(nL) * 0.88) *
        spec.shearAmp * act * texMod * gritBlend * 0.42;
      const sR = lpOutR.processSample(bp1R.processSample(nR) * 1.32 + bp2R.processSample(nR) * 0.88) *
        spec.shearAmp * act * texMod * gritBlend * 0.42;
      out.left[i] = sL;
      out.right[i] = sR;
    }

    // 2) 非一様ポアソン＆雪崩クラスター型マイクロ粒衝突群（急増荷重で咬合アバランチ発火）
    const normAmp = (spec.clickAmp * 0.4) / Math.sqrt(Math.max(0.5, density));
    let cursor = 0;
    let prevPress = pressStream.at(0);

    if (prevPress > 0.05 || shearStream.at(0) > 0.05) {
      const f0 = clamp(spec.freqLo * Math.pow(spec.freqHi / spec.freqLo, rng.nextFloat()) * sizePitch, 180, nyquist);
      const [pL, pR] = panGains(rng.nextBipolar() * spread);
      stamp(0, f0, clamp(spec.tauMs * 0.001 * sizeTau, 0.0003, 0.006), normAmp * 0.95, pL, pR);
    }

    while (cursor < total - 8) {
      const p = clamp(pressStream.at(cursor), 0, 2);
      const sh = clamp(shearStream.at(cursor), 0, 2);
      const pressRise = Math.max(0, p - prevPress);
      const drive = p * 0.72 + sh * 0.85 + pressRise * 3.5;

      if (scatter > 0.02 && prevPress - p > 0.04 && rng.nextFloat() < scatter * 0.65) {
        let bt = cursor + Math.round((0.02 + rng.nextFloat() * 0.07) * sr);
        let ba = normAmp * (0.38 + rng.nextFloat() * 0.35) * scatter;
        const sf = clamp(spec.freqLo * Math.pow(spec.freqHi / spec.freqLo, rng.nextFloat()) * sizePitch * 1.12, 300, nyquist);
        const [spL, spR] = panGains(rng.nextBipolar() * spread);
        for (let b = 0; b < 3; b++) {
          if (bt >= total - 8) break;
          stamp(bt, sf, clamp(spec.tauMs * 0.00085 * sizeTau, 0.0003, 0.004), ba, spL, spR);
          bt += Math.round((0.015 + rng.nextFloat() * 0.028) * Math.pow(0.68, b) * sr);
          ba *= 0.52;
        }
      }
      prevPress = p;

      if (drive < 0.02) {
        cursor += Math.round(sr * 0.005);
        continue;
      }

      const instRate = clamp(spec.rateBase * density * drive, 12, 2200);
      const u = Math.max(1e-4, rng.nextFloat());
      const stepSamp = Math.max(4, Math.round((-Math.log(u) / instRate) * sr));
      cursor += stepSamp;
      if (cursor >= total - 8) break;

      const isCluster = rng.nextFloat() < spec.clusterProb;
      const burstCount = isCluster ? 1 + (rng.nextU32() % spec.clusterSize) : 1;
      for (let b = 0; b < burstCount; b++) {
        const idx = cursor + (b === 0 ? 0 : Math.round(rng.nextFloat() * 0.0042 * sr));
        if (idx >= total - 8) break;
        const fHz = clamp(
          spec.freqLo * Math.pow(spec.freqHi / spec.freqLo, rng.nextFloat()) * sizePitch,
          160,
          nyquist,
        );
        const gTau = clamp((spec.tauMs * (0.35 + rng.nextFloat() * 1.15) * sizeTau) * 0.001, 0.0003, 0.006);
        const vel = (Math.pow(rng.nextFloat(), 1.75) * 1.75 + 0.25) * clamp(drive, 0.15, 1.5);
        const [pL, pR] = panGains(rng.nextBipolar() * spread);
        stamp(idx, fHz, gTau, normAmp * vel, pL, pR);
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const clickFade = ctx.loop ? 0 : Math.min(total, 16);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const startRamp = clickFade > 0 && i < clickFade ? i / clickFade : 1;
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.1) * g * startRamp;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.1) * g * startRamp;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.04), Math.floor(nCycle * 0.25));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      const cycleStart = total - nCycle;
      if (xfade > 8 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = k / (xfade - 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
        const bridge = 8;
        const targetL = out.left[cycleStart]!;
        const targetR = out.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          out.left[di] = out.left[di]! * (1 - u) + targetL * u;
          out.right[di] = out.right[di]! * (1 - u) + targetR * u;
        }
      }
    }

    return out;
  },
});
