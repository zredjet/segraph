// phys.fire — 焚き火・松明・業火・火炎放射・ガスバーナー・残り火の燃焼物理モデル（低域対流炎圧＋燃焼乱流＋薪・樹脂パチパチ破裂、loop: true 自動シームレス）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface FireSpec {
  readonly roarHz: number;
  readonly roarLevel: number;
  readonly lapRate: number;
  readonly hissLoHz: number;
  readonly hissHiHz: number;
  readonly hissLevel: number;
  readonly crackleRate: number;
  readonly crackleLevel: number;
  readonly crackleLoHz: number;
  readonly crackleHiHz: number;
  readonly jetBias: number;
}

const FIRE_SPECS: Readonly<Record<string, FireSpec>> = {
  campfire:     { roarHz: 85,  roarLevel: 0.72, lapRate: 4.2, hissLoHz: 420,  hissHiHz: 2800, hissLevel: 0.56, crackleRate: 42,  crackleLevel: 0.85, crackleLoHz: 1800, crackleHiHz: 11200, jetBias: 0.0 },
  torch:        { roarHz: 115, roarLevel: 0.65, lapRate: 6.5, hissLoHz: 580,  hissHiHz: 3600, hissLevel: 0.72, crackleRate: 24,  crackleLevel: 0.52, crackleLoHz: 2200, crackleHiHz: 10500, jetBias: 0.15 },
  inferno:      { roarHz: 68,  roarLevel: 1.15, lapRate: 3.4, hissLoHz: 320,  hissHiHz: 3200, hissLevel: 0.88, crackleRate: 68,  crackleLevel: 0.75, crackleLoHz: 1400, crackleHiHz: 9800,  jetBias: 0.25 },
  flamethrower: { roarHz: 95,  roarLevel: 1.05, lapRate: 8.5, hissLoHz: 750,  hissHiHz: 5400, hissLevel: 1.08, crackleRate: 18,  crackleLevel: 0.35, crackleLoHz: 2400, crackleHiHz: 11000, jetBias: 0.85 },
  gas_burner:   { roarHz: 135, roarLevel: 0.52, lapRate: 9.0, hissLoHz: 1400, hissHiHz: 7800, hissLevel: 0.96, crackleRate: 4,   crackleLevel: 0.12, crackleLoHz: 3200, crackleHiHz: 11500, jetBias: 0.92 },
  embers:       { roarHz: 72,  roarLevel: 0.32, lapRate: 2.2, hissLoHz: 650,  hissHiHz: 4200, hissLevel: 0.38, crackleRate: 88,  crackleLevel: 1.05, crackleLoHz: 2200, crackleHiHz: 12400, jetBias: 0.0 },
};

export default defineNode({
  type: "phys.fire",
  summary: "焚き火・松明・業火・火炎放射・ガスバーナー・残り火を対流炎圧・燃焼乱流・薪パチパチで物理合成する（loop: true 自動シームレス）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["campfire", "torch", "inferno", "flamethrower", "gas_burner", "embers"],
      default: "campfire",
      doc: "炎モデル（campfire=焚き火, torch=松明, inferno=業火, flamethrower=火炎放射, gas_burner=ガスバーナー, embers=残り火）",
    }),
    intensity: p.number({
      default: 0.85,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "燃焼の勢い（アニメーションで燃え上がり・鎮火・噴射を描く）",
    }),
    roar: p.number({
      default: 0.78,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "30〜180Hz のボボボ対流炎圧・轟き成分の強さ",
    }),
    crackle: p.number({
      default: 0.75,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "薪の樹脂破裂・火の粉パチパチの密度と強さ",
    }),
    size: p.number({
      default: 0.85,
      min: 0.2,
      max: 2.5,
      hardMin: 0.1,
      hardMax: 4.0,
      animatable: false,
      doc: "炎の物理サイズ（大きいほど低く重い対流うねりになる）",
    }),
    spread: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "火の粉と燃焼乱流のステレオ広がり",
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
    model: "campfire",
    intensity: 0.88,
    roar: 0.8,
    crackle: 0.82,
    size: 0.9,
    spread: 0.58,
    seed: 19,
  },
  process(ctx) {
    const model = ctx.enum("model");
    const spec = FIRE_SPECS[model] ?? FIRE_SPECS.campfire!;
    const intStream = ctx.number("intensity");
    const roarAmt = clamp(ctx.number("roar").first(), 0, 2.0);
    const crackleAmt = clamp(ctx.number("crackle").first(), 0, 2.0);
    const size = clamp(ctx.number("size").first(), 0.1, 4.0);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 5413));
    const sizeScale = clamp(Math.pow(0.85 / size, 0.42), 0.45, 2.0);

    // 1) 不規則な対流炎ラップ（「ボボボ・ゴォッ」と空気を巻き込む低域圧力塊。loop=true 時は周期ラップで継ぎ目完全滑らか）
    const lapEnv = new Float64Array(total);
    const lapRate = spec.lapRate * clamp(Math.pow(0.85 / size, 0.25), 0.55, 1.6);
    if (ctx.loop && ctx.numSamples > 64) {
      const nCycle = ctx.numSamples;
      const cycLap = new Float64Array(nCycle);
      let lapCur = Math.round(sr * (0.08 + rng.nextFloat() * 0.14));
      while (lapCur < nCycle) {
        const lapDur = (0.045 + rng.nextFloat() * 0.15) * (0.75 + size * 0.3);
        const lapLen = Math.min(nCycle, Math.round(lapDur * sr));
        const amp = 0.45 + Math.pow(rng.nextFloat(), 1.3) * 1.15;
        for (let k = 0; k < lapLen; k++) {
          const u = k / lapLen;
          const w = Math.pow(Math.sin(u * Math.PI), 1.35) * (1.3 - 0.55 * u);
          const idx = (lapCur + k) % nCycle;
          cycLap[idx] = Math.min(2.4, cycLap[idx]! + w * amp);
        }
        const u = Math.max(1e-4, rng.nextFloat());
        lapCur += Math.max(Math.round(sr * 0.025), Math.round((-Math.log(u) / Math.max(0.8, lapRate)) * sr));
      }
      // 継ぎ目境界（±30ms）付近の対流ラップ段差を滑らかに平均化して RMS シームを安定化
      const smoothW = Math.min(Math.round(sr * 0.03), Math.floor(nCycle * 0.1));
      const edgeVal = (cycLap[0]! + cycLap[nCycle - 1]!) * 0.5;
      for (let k = 0; k < smoothW; k++) {
        const t = k / smoothW;
        const idxA = k;
        const idxB = nCycle - 1 - k;
        cycLap[idxA] = edgeVal * (1 - t) + cycLap[idxA]! * t;
        cycLap[idxB] = edgeVal * (1 - t) + cycLap[idxB]! * t;
      }
      for (let i = 0; i < total; i++) lapEnv[i] = cycLap[i % nCycle]!;
    } else {
      let lapCur = 0;
      while (lapCur < total - 32) {
        const lapDur = (0.045 + rng.nextFloat() * 0.15) * (0.75 + size * 0.3);
        const lapLen = Math.min(total - lapCur, Math.round(lapDur * sr));
        const amp = 0.45 + Math.pow(rng.nextFloat(), 1.3) * 1.15;
        for (let k = 0; k < lapLen; k++) {
          const u = k / lapLen;
          const w = Math.pow(Math.sin(u * Math.PI), 1.35) * (1.3 - 0.55 * u);
          lapEnv[lapCur + k] = Math.min(2.4, lapEnv[lapCur + k]! + w * amp);
        }
        const u = Math.max(1e-4, rng.nextFloat());
        lapCur += Math.max(Math.round(sr * 0.025), Math.round((-Math.log(u) / Math.max(0.8, lapRate)) * sr));
      }
    }

    // 2) 低域炎圧（同相モノラル芯）＋中域燃焼乱流＋高域ジェット・火炎ヒス
    const roar1 = new ZdfSvf();
    const roar2 = new ZdfSvf();
    const midL = new ZdfSvf();
    const midR = new ZdfSvf();
    const hiL = new ZdfSvf();
    const hiR = new ZdfSvf();

    let flickerL = 0.6;
    let flickerR = 0.6;
    let hissMod = 0.7;

    for (let i = 0; i < total; i++) {
      const inten = clamp(intStream.at(i), 0, 2);
      const lap = clamp(0.32 + lapEnv[i]! * 0.85, 0.15, 2.2);

      flickerL += (0.25 + rng.nextFloat() * 1.2 - flickerL) * 0.008;
      flickerR += (0.25 + rng.nextFloat() * 1.2 - flickerR) * 0.008;
      hissMod += (0.4 + rng.nextFloat() * 0.9 - hissMod) * 0.025;

      if (i % 16 === 0) {
        const rCut = clamp(spec.roarHz * sizeScale * (0.78 + lap * 0.42), 38, 280);
        roar1.setParams("lowpass", rCut, 0.85, 0, sr);
        roar2.setParams("lowpass", clamp(rCut * 1.25, 48, 340), 0.75, 0, sr);

        const mHz = clamp(spec.hissLoHz * sizeScale * (0.8 + lap * 0.35), 180, 4200);
        midL.setParams("bandpass", mHz, 0.75, 0, sr);
        midR.setParams("bandpass", clamp(mHz * 1.07, 180, 4200), 0.75, 0, sr);

        const hHz = clamp(spec.hissHiHz * (0.75 + inten * 0.25 + spec.jetBias * 0.25), 700, nyquist);
        hiL.setParams("bandpass", hHz, 0.68, 0, sr);
        hiR.setParams("bandpass", clamp(hHz * 0.94, 700, nyquist), 0.68, 0, sr);
      }

      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const nL = w1;
      const nR = w1 * (1 - spread * 0.76) + w2 * (spread * 0.76);

      // 左右同相のボボボ対流低域
      const lowRoar = roar2.processSample(roar1.processSample(w1 * 3.4)) * spec.roarLevel * roarAmt * lap * 0.78;
      const bodyL = midL.processSample(nL) * spec.hissLevel * (0.55 + flickerL * 0.65) * (0.6 + lap * 0.42) * 0.56;
      const bodyR = midR.processSample(nR) * spec.hissLevel * (0.55 + flickerR * 0.65) * (0.6 + lap * 0.42) * 0.56;
      const airGain = spec.hissLevel * (0.35 + spec.jetBias * 0.72) * hissMod * 0.42;
      const airL = hiL.processSample(nL) * airGain;
      const airR = hiR.processSample(nR) * airGain;

      out.left[i] = (lowRoar + bodyL + airL) * inten;
      out.right[i] = (lowRoar + bodyR + airR) * inten;
    }

    // 3) 薪の樹脂破裂・火の粉パチパチクラックル（完全無音程の極短高圧破裂。loop=true 時は周期同期＋継ぎ目境界の突発大破裂を抑えて rmsDiff を安定化）
    if (crackleAmt > 0.01 && spec.crackleLevel > 0.01) {
      const rate = spec.crackleRate * clamp(crackleAmt, 0.15, 2.0);
      const norm = (spec.crackleLevel * clamp(crackleAmt, 0, 1.5) * 0.62) / Math.sqrt(Math.max(12, rate * 0.16));
      const nCycle = ctx.numSamples;
      const seamGuard = ctx.loop ? Math.min(Math.round(sr * 0.028), Math.floor(nCycle * 0.1)) : 0;
      const spanLimit = ctx.loop && nCycle > 64 ? nCycle : total;
      const numCycles = ctx.loop && nCycle > 64 ? Math.ceil(total / nCycle) : 1;

      let cur = seamGuard;
      while (cur < spanLimit - Math.max(16, seamGuard)) {
        const refIdx = ctx.loop ? total - nCycle + cur : cur;
        const inten = clamp(intStream.at(Math.min(total - 1, Math.max(0, refIdx))), 0, 2);
        if (inten > 0.03) {
          const isBurst = rng.nextFloat() < 0.32;
          const cnt = isBurst ? 2 + (rng.nextU32() % 3) : 1;
          const basePan = rng.nextBipolar() * spread;
          for (let b = 0; b < cnt; b++) {
            const relIdx = cur + (b === 0 ? 0 : Math.round((0.001 + rng.nextFloat() * 0.0055) * sr));
            if (relIdx >= spanLimit - Math.max(12, seamGuard)) break;
            const isWoodPop = rng.nextFloat() < 0.28;
            const fHz = clamp(
              isWoodPop
                ? spec.crackleLoHz * (0.65 + rng.nextFloat() * 1.1)
                : spec.crackleLoHz * Math.pow(spec.crackleHiHz / spec.crackleLoHz, rng.nextFloat()),
              600,
              nyquist,
            );
            const cTau = isWoodPop ? 0.0012 + rng.nextFloat() * 0.0022 : 0.00025 + rng.nextFloat() * 0.00085;
            const cLen = Math.max(8, Math.round(cTau * 4.5 * sr));
            const amp = norm * (isWoodPop ? 1.35 : 0.45 + Math.pow(rng.nextFloat(), 1.7) * 1.5) * inten;
            const [pL, pR] = panGains(clamp(basePan + rng.nextBipolar() * 0.15, -1, 1));
            const bp = new ZdfSvf();
            bp.setParams("bandpass", fHz, 1.35, 0, sr);
            const pol = rng.nextFloat() < 0.5 ? 1 : -1;
            const invTau = 1 / Math.max(1, cTau * sr);
            const grain = new Float64Array(cLen);
            for (let k = 0; k < cLen; k++) {
              const env = (k < 2 ? (k + 1) * 0.5 : 1) * Math.exp(-k * invTau);
              const n = rng.nextBipolar();
              const snap = k < 3 ? pol * (1 - k * 0.3) * 0.9 + n * 0.5 : 0;
              grain[k] = (snap * 0.55 + bp.processSample(snap * 1.2 + n) * env * 1.45) * amp;
            }
            for (let cy = 0; cy < numCycles; cy++) {
              const idx0 = cy * nCycle + relIdx;
              if (idx0 >= total) break;
              const maxK = Math.min(cLen, total - idx0);
              for (let k = 0; k < maxK; k++) {
                const val = grain[k]!;
                const idx = idx0 + k;
                out.left[idx] = out.left[idx]! + val * pL;
                out.right[idx] = out.right[idx]! + val * pR;
              }
            }
          }
        }
        const u = Math.max(1e-4, rng.nextFloat());
        cur += Math.max(8, Math.round((-Math.log(u) / Math.max(2, rate)) * sr));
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
      const xfade = Math.min(Math.round(sr * 0.045), Math.floor(nCycle * 0.25));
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
