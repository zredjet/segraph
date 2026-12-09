// phys.rattle — 鎖・甲冑・鍵束・硬貨・骨・ガラス片など複数硬質パーツがぶつかり擦れ合うガタつき・装備フォーリー物理モデル（loop: true シームレス対応）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface RattleSpec {
  readonly rateBase: number;
  readonly freqLo: number;
  readonly freqHi: number;
  readonly decayMs: number;
  readonly modeRatios: readonly number[];
  readonly ringLevel: number;
  readonly scrapeLo: number;
  readonly scrapeHi: number;
  readonly scrapeLevel: number;
  readonly clusterSize: number;
  readonly clickQ: number;
}

const RATTLE_SPECS: Readonly<Record<string, RattleSpec>> = {
  chain:      { rateBase: 58,  freqLo: 1150, freqHi: 5200, decayMs: 14,  modeRatios: [1, 1.83, 2.91, 4.35], ringLevel: 0.62, scrapeLo: 1800, scrapeHi: 6800, scrapeLevel: 0.42, clusterSize: 5, clickQ: 2.2 },
  armor:      { rateBase: 36,  freqLo: 580,  freqHi: 3200, decayMs: 24,  modeRatios: [1, 1.62, 2.48, 3.74], ringLevel: 0.55, scrapeLo: 900,  scrapeHi: 4200, scrapeLevel: 0.48, clusterSize: 4, clickQ: 1.9 },
  keys:       { rateBase: 86,  freqLo: 2600, freqHi: 8600, decayMs: 16,  modeRatios: [1, 1.94, 3.12, 4.82], ringLevel: 0.72, scrapeLo: 3200, scrapeHi: 9800, scrapeLevel: 0.34, clusterSize: 6, clickQ: 2.6 },
  coins:      { rateBase: 92,  freqLo: 3400, freqHi: 10200, decayMs: 20, modeRatios: [1, 2.18, 3.65, 5.42], ringLevel: 0.78, scrapeLo: 3800, scrapeHi: 10800, scrapeLevel: 0.28, clusterSize: 6, clickQ: 2.8 },
  bones:      { rateBase: 48,  freqLo: 480,  freqHi: 3400, decayMs: 5.5, modeRatios: [1, 1.48],             ringLevel: 0.0,  scrapeLo: 650,  scrapeHi: 3200, scrapeLevel: 0.38, clusterSize: 4, clickQ: 1.85 },
  glass_pile: { rateBase: 64,  freqLo: 2200, freqHi: 10800, decayMs: 18, modeRatios: [1, 1.77, 2.84, 4.18], ringLevel: 0.68, scrapeLo: 2800, scrapeHi: 10400, scrapeLevel: 0.36, clusterSize: 5, clickQ: 2.5 },
};

export default defineNode({
  type: "phys.rattle",
  summary: "鎖・甲冑・鍵束・硬貨・骨・ガラス片など複数の硬質パーツがぶつかり擦れ合う装備・ガタつき物理モデル（loop: true 対応）",
  inputs: {},
  params: {
    material: p.enum({
      values: ["chain", "armor", "keys", "coins", "bones", "glass_pile"],
      default: "chain",
      doc: "硬質クラスター材質（chain=鉄鎖, armor=金属甲冑, keys=鍵束, coins=硬貨袋, bones=骸骨/骨塊, glass_pile=ガラス片）",
    }),
    motion: p.number({
      default: 0.8,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "揺れ・移動の勢い（アニメーションで歩行リズムや急停止のジャラッを描く）",
    }),
    weight: p.number({
      default: 0.85,
      min: 0.25,
      max: 2.5,
      hardMin: 0.15,
      hardMax: 4.0,
      animatable: false,
      doc: "パーツの質量・大きさ（大きいほど低く重い鉄鎖・重鎧になる）",
    }),
    density: p.number({
      default: 0.85,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.5,
      animatable: false,
      doc: "パーツ衝突の密度倍率",
    }),
    damping: p.number({
      default: 0.52,
      min: 0.1,
      max: 1.0,
      hardMin: 0.05,
      hardMax: 1.0,
      animatable: false,
      doc: "パーツ同士の接触減衰（高いほど乾いた短いカチャ音、低いほど響きが残る）",
    }),
    spread: p.number({
      default: 0.48,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ広がり",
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
    material: "chain",
    motion: { keys: [[0, 0.95, "outQuad"], [0.22, 0.72, "inOutQuad"], [0.46, 0.9, "outQuad"], [0.76, 0.08]] },
    weight: 0.95,
    density: 0.9,
    damping: 0.55,
    spread: 0.45,
    seed: 27,
  },
  process(ctx) {
    const material = ctx.enum("material");
    const spec = RATTLE_SPECS[material] ?? RATTLE_SPECS.chain!;
    const motionStream = ctx.number("motion");
    const weight = clamp(ctx.number("weight").first(), 0.15, 4.0);
    const density = clamp(ctx.number("density").first(), 0.05, 2.5);
    const damping = clamp(ctx.number("damping").first(), 0.05, 1.0);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 6827));
    const tau = Math.PI * 2;

    const pitchScale = clamp(Math.pow(0.85 / weight, 0.45), 0.4, 2.0);
    const dampScale = clamp(1.38 - damping * 0.92, 0.22, 1.45);

    const stampPartClink = (startIdx: number, baseHz: number, amp: number, panL: number, panR: number) => {
      const decaySec = clamp(spec.decayMs * 0.001 * dampScale * (0.55 + rng.nextFloat() * 0.85), 0.0012, 0.09);
      const len = Math.min(total - startIdx, Math.max(12, Math.round(decaySec * 4.5 * sr)));
      if (startIdx < 0 || len <= 2) return;

      const bp = new ZdfSvf();
      bp.setParams("bandpass", clamp(baseHz, 180, nyquist), spec.clickQ, 0, sr);
      const invClickTau = 1 / Math.max(2, (0.00045 + rng.nextFloat() * 0.0014) * sr);
      const pol = rng.nextFloat() < 0.5 ? 1 : -1;

      // 金属・ガラスのみ非調和 3〜4 モードの極短リング（骨は ringLevel === 0 の完全無音程）
      const mCount = spec.ringLevel > 0.01 ? spec.modeRatios.length : 0;
      const ws = new Float64Array(mCount);
      const phs = new Float64Array(mCount);
      const invTaus = new Float64Array(mCount);
      const mAmps = new Float64Array(mCount);
      for (let m = 0; m < mCount; m++) {
        const mf = clamp(baseHz * spec.modeRatios[m]! * (0.94 + rng.nextFloat() * 0.12), 180, nyquist);
        ws[m] = (tau * mf) / sr;
        phs[m] = rng.nextFloat() * tau;
        invTaus[m] = 1 / Math.max(4, (decaySec / (1 + m * 0.42)) * sr);
        mAmps[m] = (spec.ringLevel * 0.42) / (1 + m * 0.55);
      }

      for (let k = 0; k < len; k++) {
        const atk = k < 2 ? (k + 1) * 0.5 : 1;
        const n = rng.nextBipolar();
        const clickEnv = Math.exp(-k * invClickTau);
        const shock = k < 3 ? pol * (1 - k * 0.3) * 0.75 + n * 0.45 : 0;
        let val = (shock * 0.35 + bp.processSample(shock * 1.5 + n * clickEnv * 1.6) * (0.65 + clickEnv * 0.7)) * atk;

        for (let m = 0; m < mCount; m++) {
          val += Math.sin(ws[m]! * k + phs[m]!) * Math.exp(-k * invTaus[m]!) * mAmps[m]! * atk;
        }

        const outVal = val * amp;
        const idx = startIdx + k;
        out.left[idx] = out.left[idx]! + outVal * panL;
        out.right[idx] = out.right[idx]! + outVal * panR;
      }
    };

    // 1) パーツ同士の微細擦れ摩擦ベッド（motion に追従する金属・骨の接触擦れ）
    const sc1L = new ZdfSvf();
    const sc1R = new ZdfSvf();
    const sc2L = new ZdfSvf();
    const sc2R = new ZdfSvf();
    let scMod = 0.5;
    sc1L.setParams("bandpass", clamp(spec.scrapeLo * pitchScale, 250, nyquist), 1.15, 0, sr);
    sc1R.setParams("bandpass", clamp(spec.scrapeLo * pitchScale * 1.07, 250, nyquist), 1.15, 0, sr);
    sc2L.setParams("bandpass", clamp(spec.scrapeHi * pitchScale, 600, nyquist), 0.95, 0, sr);
    sc2R.setParams("bandpass", clamp(spec.scrapeHi * pitchScale * 0.94, 600, nyquist), 0.95, 0, sr);

    for (let i = 0; i < total; i++) {
      const m = clamp(motionStream.at(i), 0, 2);
      scMod += (0.2 + Math.pow(rng.nextFloat(), 1.4) * 1.4 - scMod) * 0.09;
      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const nL = w1;
      const nR = w1 * (1 - spread * 0.75) + w2 * (spread * 0.75);
      const env = m * scMod * spec.scrapeLevel * 0.24;
      out.left[i] = (sc1L.processSample(nL) * 0.8 + sc2L.processSample(nL) * 0.7) * env;
      out.right[i] = (sc1R.processSample(nR) * 0.8 + sc2R.processSample(nR) * 0.7) * env;
    }

    // 2) ポアソン＆加速度トリガによる硬質衝突クラスター群
    const norm = 0.54 / Math.sqrt(Math.max(0.5, density * spec.clusterSize * 0.35));
    let cursor = 0;
    let prevM = motionStream.at(0);

    // motion が冒頭から立っていれば 0ms 付近に先頭ヒットを確保
    if (prevM > 0.05) {
      const f0 = clamp(spec.freqLo * Math.pow(spec.freqHi / spec.freqLo, rng.nextFloat()) * pitchScale, 220, nyquist);
      const [pL, pR] = panGains(rng.nextBipolar() * spread);
      stampPartClink(0, f0, norm * clamp(prevM, 0.3, 1.5), pL, pR);
    }

    while (cursor < total - 16) {
      const m = clamp(motionStream.at(cursor), 0, 2);
      const accel = Math.abs(m - prevM);
      prevM = m;
      const drive = clamp(m + accel * 4.5, 0, 2.2);

      if (drive < 0.03) {
        cursor += Math.round(sr * 0.008);
        continue;
      }

      const instRate = clamp(spec.rateBase * density * drive, 6, 480);
      const u = Math.max(1e-4, rng.nextFloat());
      cursor += Math.max(8, Math.round((-Math.log(u) / instRate) * sr));
      if (cursor >= total - 16) break;

      const burst = 1 + (rng.nextU32() % spec.clusterSize);
      const basePan = rng.nextBipolar() * spread;
      for (let b = 0; b < burst; b++) {
        const idx = cursor + (b === 0 ? 0 : Math.round((0.0012 + rng.nextFloat() * 0.009) * sr));
        if (idx >= total - 12) break;
        const fHz = clamp(
          spec.freqLo * Math.pow(spec.freqHi / spec.freqLo, rng.nextFloat()) * pitchScale,
          200,
          nyquist,
        );
        const vel = (0.28 + Math.pow(rng.nextFloat(), 1.6) * 1.45) * clamp(drive, 0.2, 1.6);
        const [pL, pR] = panGains(clamp(basePan + rng.nextBipolar() * 0.22 * spread, -1, 1));
        stampPartClink(idx, fHz, norm * vel, pL, pR);
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const clickFade = ctx.loop ? 0 : Math.min(total, 16);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const ramp = clickFade > 0 && i < clickFade ? i / clickFade : 1;
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.08) * g * ramp;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.08) * g * ramp;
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
