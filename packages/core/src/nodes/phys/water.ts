// phys.water — 海岸の打ち寄せ＆引き波（バックウォッシュ＆濡れ小石引きずり）・渓流・滝・水中・急流・港のさざ波を多層流体物理＋非同期 Minnaert 気泡コーラスで合成するマクロ水環境エンジン（loop: true 自動シームレス）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface WaterSpec {
  readonly surgeRateHz: number;
  readonly surgeDepth: number;
  readonly subCutHz: number;
  readonly subLevel: number;
  readonly bodyLoHz: number;
  readonly bodyHiHz: number;
  readonly bodyLevel: number;
  readonly foamLoHz: number;
  readonly foamHiHz: number;
  readonly foamLevel: number;
  readonly backwashLevel: number; // 引き波の下降泡スウィープ＋湿った小石転がり引きずり
  readonly bubbleRate: number;
  readonly bubbleLoHz: number;
  readonly bubbleHiHz: number;
  readonly bubbleRise: number;
  readonly bubbleLevel: number;
  readonly underwaterCutHz: number; // >0 で水中ローパス
}

const WATER_SPECS: Readonly<Record<string, WaterSpec>> = {
  ocean_surf: {
    surgeRateHz: 0.21,
    surgeDepth: 0.88,
    subCutHz: 112,
    subLevel: 1.35,
    bodyLoHz: 220,
    bodyHiHz: 1550,
    bodyLevel: 1.08,
    foamLoHz: 1350,
    foamHiHz: 6400,
    foamLevel: 0.94,
    backwashLevel: 1.25,
    bubbleRate: 24,
    bubbleLoHz: 380,
    bubbleHiHz: 1850,
    bubbleRise: 1.6,
    bubbleLevel: 0.34,
    underwaterCutHz: 0,
  },
  mountain_stream: {
    surgeRateHz: 0.65,
    surgeDepth: 0.26,
    subCutHz: 155,
    subLevel: 0.45,
    bodyLoHz: 320,
    bodyHiHz: 1850,
    bodyLevel: 0.82,
    foamLoHz: 1650,
    foamHiHz: 5600,
    foamLevel: 0.58,
    backwashLevel: 0.18,
    bubbleRate: 68,
    bubbleLoHz: 420,
    bubbleHiHz: 2450,
    bubbleRise: 2.8,
    bubbleLevel: 0.88,
    underwaterCutHz: 0,
  },
  waterfall: {
    surgeRateHz: 0.42,
    surgeDepth: 0.22,
    subCutHz: 128,
    subLevel: 1.52,
    bodyLoHz: 220,
    bodyHiHz: 1950,
    bodyLevel: 1.28,
    foamLoHz: 1850,
    foamHiHz: 7200,
    foamLevel: 0.96,
    backwashLevel: 0.24,
    bubbleRate: 44,
    bubbleLoHz: 260,
    bubbleHiHz: 1350,
    bubbleRise: 1.8,
    bubbleLevel: 0.52,
    underwaterCutHz: 0,
  },
  underwater: {
    surgeRateHz: 0.32,
    surgeDepth: 0.42,
    subCutHz: 92,
    subLevel: 1.48,
    bodyLoHz: 110,
    bodyHiHz: 340,
    bodyLevel: 0.86,
    foamLoHz: 240,
    foamHiHz: 640,
    foamLevel: 0.22,
    backwashLevel: 0.04,
    bubbleRate: 18,
    bubbleLoHz: 165,
    bubbleHiHz: 680,
    bubbleRise: 2.2,
    bubbleLevel: 0.92,
    underwaterCutHz: 580,
  },
  river_rapids: {
    surgeRateHz: 0.85,
    surgeDepth: 0.36,
    subCutHz: 135,
    subLevel: 1.05,
    bodyLoHz: 260,
    bodyHiHz: 1750,
    bodyLevel: 1.15,
    foamLoHz: 1450,
    foamHiHz: 6400,
    foamLevel: 0.86,
    backwashLevel: 0.32,
    bubbleRate: 78,
    bubbleLoHz: 340,
    bubbleHiHz: 2250,
    bubbleRise: 2.4,
    bubbleLevel: 0.78,
    underwaterCutHz: 0,
  },
  harbor_lap: {
    surgeRateHz: 0.52,
    surgeDepth: 0.58,
    subCutHz: 110,
    subLevel: 0.65,
    bodyLoHz: 210,
    bodyHiHz: 1150,
    bodyLevel: 0.68,
    foamLoHz: 980,
    foamHiHz: 3800,
    foamLevel: 0.42,
    backwashLevel: 0.22,
    bubbleRate: 36,
    bubbleLoHz: 290,
    bubbleHiHz: 1550,
    bubbleRise: 2.5,
    bubbleLevel: 0.82,
    underwaterCutHz: 0,
  },
};

interface BubbleVoice {
  active: boolean;
  age: number;
  maxAge: number;
  f0: number;
  rise: number;
  tauSamp: number;
  amp: number;
  phase: number;
  panL: number;
  panR: number;
}

interface ShingleGrain {
  active: boolean;
  age: number;
  maxAge: number;
  tauSamp: number;
  amp: number;
  panL: number;
  panR: number;
  tone: number;
  z1: number;
  z2: number;
}

function snapLoopHz(hz: number, duration: number, isLoop: boolean): number {
  if (!isLoop || duration <= 1e-6) return hz;
  return Math.max(1, Math.round(hz * duration)) / duration;
}

function smoothBell(x: number, center: number, width: number): number {
  // 円環 [0, 1) 上の滑らかなガウス山（波の各幕フェーズ用）
  let d = x - center;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return Math.exp(-(d * d) / (2 * width * width));
}

export default defineNode({
  type: "phys.water",
  summary: "海岸の打ち寄せ＆明確な引き波（バックウォッシュ＋濡れ小石転がり）・渓流・滝・水中・急流・港のさざ波を合成する（loop: true 自動シームレス）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["ocean_surf", "mountain_stream", "waterfall", "underwater", "river_rapids", "harbor_lap"],
      default: "ocean_surf",
      doc: "水環境モデル（ocean_surf=海岸の波＆引き波, mountain_stream=渓流せせらぎ, waterfall=滝＆滝壺, underwater=水中没入, river_rapids=急流, harbor_lap=港のさざ波）",
    }),
    intensity: p.number({
      default: 0.92,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "水勢・波の強さ（アニメーションで波の接近・滝への接近を描く）",
    }),
    surge: p.number({
      default: 0.88,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "低域静水圧サージ・波の押し寄せと砕波クレストの重厚さ",
    }),
    foam: p.number({
      default: 0.82,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "砕波フォーム・飛沫・浜へ広がる泡の量",
    }),
    backwash: p.number({
      default: 0.88,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "引き波（バックウォッシュ）の強さ：砕波後に低域が引き、6.5→1.8kHz へ下がる泡引き音と湿った小石転がりが海へ戻る量",
    }),
    bubbles: p.number({
      default: 0.78,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "非同期 Minnaert 気泡コーラス（渓流のポコポコ・水中の泡）の密度",
    }),
    spread: p.number({
      default: 0.82,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "海岸線・川幅・気泡配置のステレオ広がり",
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
    model: "ocean_surf",
    intensity: 0.95,
    surge: 0.96,
    foam: 0.86,
    backwash: 1.05,
    bubbles: 0.6,
    spread: 0.84,
    seed: 23,
  },
  process(ctx) {
    const modelName = ctx.enum("model");
    const spec = WATER_SPECS[modelName] ?? WATER_SPECS.ocean_surf!;
    const intStream = ctx.number("intensity");
    const surgeAmt = clamp(ctx.number("surge").first(), 0, 2.0);
    const foamAmt = clamp(ctx.number("foam").first(), 0, 2.0);
    const backwashAmt = clamp(ctx.number("backwash").first(), 0, 2.0);
    const bubbleAmt = clamp(ctx.number("bubbles").first(), 0, 2.0);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0x7a7e0001));
    let bubbleRng = new Prng(seedMix(seed, 0x7a7eb0b1));
    let shingleRng = new Prng(seedMix(seed, 0x7a7e5116));
    const tau = Math.PI * 2;
    const dur = Math.max(0.1, ctx.duration);

    // ループ時は全サージ・パン・チャネル変調周波数を 1 周期整数倍に厳密スナップ
    const surgeHzA = snapLoopHz(spec.surgeRateHz, dur, ctx.loop);
    const surgeHzB = snapLoopHz(spec.surgeRateHz * 2.0, dur, ctx.loop);
    const panHz1 = snapLoopHz(0.31, dur, ctx.loop);
    const panHz2 = snapLoopHz(0.47, dur, ctx.loop);
    const streamHz1 = snapLoopHz(1.18, dur, ctx.loop);
    const streamHz2 = snapLoopHz(1.74, dur, ctx.loop);
    const streamHz3 = snapLoopHz(2.41, dur, ctx.loop);

    // ocean_surf は波頭(0.28)→浜広がり(0.46)→長い引き波(0.74)を聴きやすく整列、ループ端(0.0/1.0)は静かな波間へ配置
    const phaseOffset = modelName === "ocean_surf" ? 0.0 : rng.nextFloat();
    const phSurgeB = rng.nextFloat() * tau;
    const phPan1 = rng.nextFloat() * tau;
    const phPan2 = rng.nextFloat() * tau;
    const phS1 = rng.nextFloat() * tau;
    const phS2 = rng.nextFloat() * tau;
    const phS3 = rng.nextFloat() * tau;

    // 層 1: 静水圧サブサージ（センター重心）
    const subLp = new ZdfSvf();
    const subHp = new ZdfSvf();
    subLp.setParams("lowpass", clamp(spec.subCutHz, 45, 220), 0.85, 0, sr);
    subHp.setParams("highpass", 28, 0.707, 0, sr);

    // 層 2: 岩場・砕波の 3 系統流水ボディ
    const bodyBp1 = new ZdfSvf();
    const bodyBp2 = new ZdfSvf();
    const bodyBp3 = new ZdfSvf();

    // 層 3: 砕波フォーム
    const foamBpL = new ZdfSvf();
    const foamBpR = new ZdfSvf();

    // 層 3.5: 引き波（バックウォッシュ）専用 6.5kHz→1.7kHz 下降スウィープ泡引きフィルタ＋湿小石転がりフィルタ
    const backwashBpL = new ZdfSvf();
    const backwashBpR = new ZdfSvf();
    const backwashAirHpL = new ZdfSvf();
    const backwashAirHpR = new ZdfSvf();
    backwashAirHpL.setParams("highpass", 2400, 0.75, 0, sr);
    backwashAirHpR.setParams("highpass", 2650, 0.75, 0, sr);

    // 水中モード用の耳圧ローパス
    const uwLpL = new ZdfSvf();
    const uwLpR = new ZdfSvf();
    if (spec.underwaterCutHz > 0) {
      uwLpL.setParams("lowpass", spec.underwaterCutHz, 0.92, 0, sr);
      uwLpR.setParams("lowpass", spec.underwaterCutHz * 0.96, 0.92, 0, sr);
    }

    const dcL = new DcBlocker(sr, 22);
    const dcR = new DcBlocker(sr, 22);

    // 層 4: 24 声非同期 Minnaert 気泡コーラス
    const voiceCount = 24;
    const voices: BubbleVoice[] = Array.from({ length: voiceCount }, () => ({
      active: false,
      age: 0,
      maxAge: 0,
      f0: 500,
      rise: 2.0,
      tauSamp: 200,
      amp: 0,
      phase: 0,
      panL: 0.707,
      panR: 0.707,
    }));

    // 層 5: 引き波にさらわれて転がり戻る湿った小石・貝砂（18 粒プール、無音程バンドパス粒）
    const shingleCount = 18;
    const shingles: ShingleGrain[] = Array.from({ length: shingleCount }, () => ({
      active: false,
      age: 0,
      maxAge: 0,
      tauSamp: 80,
      amp: 0,
      panL: 0.707,
      panR: 0.707,
      tone: 0.5,
      z1: 0,
      z2: 0,
    }));

    let pink1 = 0;
    let pink2 = 0;
    let pink3 = 0;
    let brown = 0;
    let fizzEnvL = 0;
    let fizzEnvR = 0;
    const updateStride = 32;

    for (let i = 0; i < total; i++) {
      if (ctx.loop && ctx.numSamples > 0 && i % ctx.numSamples === 0) {
        bubbleRng = new Prng(seedMix(seed, 0x7a7eb0b1));
        shingleRng = new Prng(seedMix(seed, 0x7a7e5116));
      }
      const t = i / sr;
      const inten = clamp(intStream.at(i), 0, 2.0);
      const g = dbToGain(gainStream.at(i));

      // 円環上の波周期位相 p ∈ [0, 1)
      const rawCycles = t * surgeHzA + phaseOffset;
      const pCycle = rawCycles - Math.floor(rawCycles);

      let subEnv: number;
      let crashEnv: number;
      let spreadWashEnv: number;
      let backwashEnv: number;
      let backwashSweep: number; // 1(高い泡) → 0(海へ引き戻る低い引き音)

      if (modelName === "ocean_surf") {
        // 明確な 4 幕波振り付け：
        // 0.00..0.24 うねり接近 → 0.24..0.44 砕波クラッシュ → 0.44..0.58 浜広がり → 0.56..0.94 長い引き波！
        const swellRise = smoothBell(pCycle, 0.22, 0.13);
        const crestBreak = smoothBell(pCycle, 0.34, 0.11);
        const beachWash = smoothBell(pCycle, 0.48, 0.1);
        const pullBack = smoothBell(pCycle, 0.71, 0.15);

        const dScale = clamp(surgeAmt, 0, 1.4);
        // 引き波フェーズ（0.58..0.92）では低域波圧がスッと引いて「引き」を際立たせる
        subEnv = 0.24 + (swellRise * 0.85 + crestBreak * 0.78) * dScale;
        crashEnv = 0.2 + (swellRise * 0.42 + crestBreak * 1.15 + beachWash * 0.45) * dScale;
        spreadWashEnv = 0.18 + (crestBreak * 0.85 + beachWash * 1.05 + pullBack * 0.35);
        backwashEnv = pullBack * clamp(backwashAmt, 0, 1.8);
        // 引き波の進行度（0.50 で 1.0 → 0.92 で 0.0 へ滑らかに降下）
        backwashSweep = clamp(1 - (pCycle - 0.46) / 0.48, 0, 1);
      } else {
        const rawSurge = 0.5 + 0.5 * Math.sin(pCycle * tau);
        const secSurge = 0.5 + 0.5 * Math.sin(t * surgeHzB * tau + phSurgeB);
        const surgeShape = rawSurge * 0.75 + secSurge * 0.25;
        const surgeMod = 1 - spec.surgeDepth * clamp(surgeAmt, 0, 1.35) * 0.7 + spec.surgeDepth * clamp(surgeAmt, 0, 1.35) * surgeShape;
        subEnv = surgeMod;
        crashEnv = surgeMod;
        spreadWashEnv = 0.45 + surgeShape * 0.8;
        backwashEnv = Math.pow(0.5 + 0.5 * Math.sin(pCycle * tau - 1.4), 1.6) * clamp(backwashAmt, 0, 1.8);
        backwashSweep = 0.5 + 0.5 * Math.cos(pCycle * tau);
      }

      const m1 = 0.5 + 0.5 * Math.sin(t * streamHz1 * tau + phS1);
      const m2 = 0.5 + 0.5 * Math.sin(t * streamHz2 * tau + phS2);
      const m3 = 0.5 + 0.5 * Math.sin(t * streamHz3 * tau + phS3);

      if (i % updateStride === 0) {
        const b1Hz = clamp(spec.bodyLoHz + (spec.bodyHiHz - spec.bodyLoHz) * (0.2 + m1 * 0.55) * (0.68 + crashEnv * 0.36), 90, nyquist * 0.75);
        const b2Hz = clamp(spec.bodyLoHz * 1.35 + (spec.bodyHiHz - spec.bodyLoHz) * (0.35 + m2 * 0.65), 110, nyquist * 0.8);
        const b3Hz = clamp(spec.bodyLoHz * 0.85 + (spec.bodyHiHz - spec.bodyLoHz) * (0.15 + m3 * 0.5), 85, nyquist * 0.7);
        bodyBp1.setParams("bandpass", b1Hz, 1.35, 0, sr);
        bodyBp2.setParams("bandpass", b2Hz, 1.65, 0, sr);
        bodyBp3.setParams("bandpass", b3Hz, 1.45, 0, sr);

        const fLHz = clamp(spec.foamLoHz + (spec.foamHiHz - spec.foamLoHz) * (0.25 + clamp(spreadWashEnv, 0, 1.5) * 0.4 + m1 * 0.18), 200, nyquist * 0.88);
        const fRHz = clamp(spec.foamLoHz + (spec.foamHiHz - spec.foamLoHz) * (0.25 + clamp(spreadWashEnv, 0, 1.5) * 0.38 + m2 * 0.2), 200, nyquist * 0.88);
        foamBpL.setParams("bandpass", fLHz, 1.05, 0, sr);
        foamBpR.setParams("bandpass", fRHz, 1.05, 0, sr);

        // 引き波：6.2kHz の薄く広がる泡から 1.5kHz の重く引き戻される水流へ滑らかに下降スウィープ！
        const bwHzL = clamp(1450 + 4850 * Math.pow(backwashSweep, 1.25) * (0.9 + m1 * 0.2), 650, nyquist * 0.88);
        const bwHzR = clamp(1550 + 4650 * Math.pow(backwashSweep, 1.25) * (0.9 + m2 * 0.2), 650, nyquist * 0.88);
        backwashBpL.setParams("bandpass", bwHzL, 1.25, 0, sr);
        backwashBpR.setParams("bandpass", bwHzR, 1.25, 0, sr);
      }

      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const w3 = rng.nextBipolar();

      pink1 = pink1 * 0.78 + w1 * 0.22;
      pink2 = pink2 * 0.74 + w2 * 0.26;
      pink3 = pink3 * 0.82 + w3 * 0.18;
      brown = clamp(brown * 0.965 + w1 * 0.085, -1.5, 1.5);

      // 層 1: 静水圧サブサージ（引き波フェーズでは静かに引く）
      const subSig = subHp.processSample(subLp.processSample(brown * 1.05 + pink1 * 0.45)) * spec.subLevel * subEnv * 0.82;

      // 層 2: 左右掃引する 3 系統の砕波・流水ボディ
      const pan1 = Math.sin(t * panHz1 * tau + phPan1) * 0.68 * spread;
      const pan2 = Math.sin(t * panHz2 * tau + phPan2) * 0.74 * spread;
      const [p1L, p1R] = panGains(pan1);
      const [p2L, p2R] = panGains(pan2);
      const b1 = bodyBp1.processSample(pink1 * 1.95) * (0.65 + m1 * 0.55);
      const b2 = bodyBp2.processSample(pink2 * 1.95) * (0.65 + m2 * 0.55);
      const b3 = bodyBp3.processSample(pink3 * 1.75) * (0.65 + m3 * 0.55);
      const bodyL = (b1 * p1L + b2 * p2L + b3 * 0.65) * spec.bodyLevel * crashEnv;
      const bodyR = (b1 * p1R + b2 * p2R + b3 * 0.65) * spec.bodyLevel * crashEnv;

      // 層 3: 砕波フォーム＆浜広がり泡
      const foamL = foamBpL.processSample(w1 * 0.65 + pink2 * 0.35) * spec.foamLevel * foamAmt * spreadWashEnv * 1.15;
      const foamR = foamBpR.processSample(w2 * 0.65 + pink1 * 0.35) * spec.foamLevel * foamAmt * spreadWashEnv * 1.15;

      // 層 3.5: 引き波バックウォッシュ（下降スウィープ泡引き音＋細かい泡弾けシュワシュワ）
      const bwRate = (280 * (0.2 + backwashEnv * 1.2)) / sr;
      if (shingleRng.nextFloat() < bwRate) {
        fizzEnvL = Math.min(1.4, fizzEnvL + 0.38 + shingleRng.nextFloat() * 0.55);
      }
      if (shingleRng.nextFloat() < bwRate) {
        fizzEnvR = Math.min(1.4, fizzEnvR + 0.38 + shingleRng.nextFloat() * 0.55);
      }
      fizzEnvL *= 0.945;
      fizzEnvR *= 0.945;

      // 引き波は浜の左右端からゆっくり海へ引き戻るステレオ揺らぎを与える
      const pullPan = Math.sin(pCycle * tau * 1.0 + 0.8) * 0.38 * spread;
      const [bwPanL, bwPanR] = panGains(pullPan);
      const bwWashL = backwashBpL.processSample(w1 * 0.72 + pink2 * 0.28) * (0.72 + fizzEnvL * 0.58);
      const bwWashR = backwashBpR.processSample(w2 * 0.72 + pink1 * 0.28) * (0.72 + fizzEnvR * 0.58);
      const bwFizzL = backwashAirHpL.processSample(w1) * (0.22 + fizzEnvL * 0.72) * (0.35 + backwashSweep * 0.65);
      const bwFizzR = backwashAirHpR.processSample(w2) * (0.22 + fizzEnvR * 0.72) * (0.35 + backwashSweep * 0.65);
      const backwashOutL = (bwWashL * (0.7 + bwPanL * 0.5) + bwFizzL * 0.65) * spec.backwashLevel * backwashEnv * 1.15;
      const backwashOutR = (bwWashR * (0.7 + bwPanR * 0.5) + bwFizzR * 0.65) * spec.backwashLevel * backwashEnv * 1.15;

      // 層 5: 引き波の湿った小石・砂利・貝殻の転がり引きずり（wet shingle drag）
      const shingleProb = spec.backwashLevel > 0.35 ? (190 * backwashEnv * (0.3 + (1 - backwashSweep) * 0.95)) / sr : 0;
      if (shingleProb > 0 && shingleRng.nextFloat() < shingleProb) {
        for (let s = 0; s < shingleCount; s++) {
          const sg = shingles[s]!;
          if (!sg.active) {
            const durMs = 1.6 + shingleRng.nextFloat() * 4.8;
            const [spL, spR] = panGains(shingleRng.nextBipolar() * 0.86 * spread);
            sg.active = true;
            sg.age = 0;
            sg.maxAge = Math.round((durMs * 0.001) * sr * 4.5);
            sg.tauSamp = Math.max(18, (durMs * 0.001) * sr);
            sg.amp = (0.32 + shingleRng.nextFloat() * 0.68) * (0.65 + (1 - backwashSweep) * 0.55);
            sg.panL = spL;
            sg.panR = spR;
            // 濡れた石同士の擦れ帯域（1100〜4400Hz の無音程粗粒フィルタ係数）
            sg.tone = 0.22 + shingleRng.nextFloat() * 0.55;
            sg.z1 = 0;
            sg.z2 = 0;
            break;
          }
        }
      }

      let shingleL = 0;
      let shingleR = 0;
      for (let s = 0; s < shingleCount; s++) {
        const sg = shingles[s]!;
        if (!sg.active) continue;
        const n = shingleRng.nextBipolar();
        // 簡易 2 極バンドパスで個別の湿った石ころ接触音を無音程生成
        const lp = sg.z1 + sg.tone * (n - sg.z1);
        const bp = lp - sg.z2;
        sg.z2 = sg.z2 + (sg.tone * 0.42) * (lp - sg.z2);
        sg.z1 = lp;
        const env = (sg.age < 6 ? sg.age / 6 : 1) * Math.exp(-sg.age / sg.tauSamp);
        const val = bp * env * sg.amp * 0.52;
        shingleL += val * sg.panL;
        shingleR += val * sg.panR;
        sg.age++;
        if (sg.age >= sg.maxAge) sg.active = false;
      }

      // 層 4: 非同期 Minnaert 気泡コーラス（ループ時は周期同期 PRNG＋等電力クロスフェードで継ぎ目ゼロ）
      const bProb = (spec.bubbleRate * bubbleAmt * clamp(inten, 0, 1.5) * (0.45 + crashEnv * 0.45 + backwashEnv * 0.35)) / sr;
      if (bProb > 0 && bubbleRng.nextFloat() < bProb) {
        for (let v = 0; v < voiceCount; v++) {
          const vc = voices[v]!;
          if (!vc.active) {
            const r = bubbleRng.nextFloat();
            const f0 = spec.bubbleLoHz * Math.pow(spec.bubbleHiHz / spec.bubbleLoHz, r);
            const durSecBubble = clamp(28 / Math.max(120, f0), 0.008, 0.095);
            const [bpL, bpR] = panGains(bubbleRng.nextBipolar() * 0.82 * spread);
            vc.active = true;
            vc.age = 0;
            vc.maxAge = Math.round(durSecBubble * sr * 4.2);
            vc.f0 = f0;
            vc.rise = spec.bubbleRise * (0.7 + bubbleRng.nextFloat() * 0.65);
            vc.tauSamp = Math.max(24, durSecBubble * sr);
            vc.amp = (0.35 + bubbleRng.nextFloat() * 0.65) * (0.7 + (1 - r) * 0.4);
            vc.phase = 0;
            vc.panL = bpL;
            vc.panR = bpR;
            break;
          }
        }
      }

      let bubL = 0;
      let bubR = 0;
      for (let v = 0; v < voiceCount; v++) {
        const vc = voices[v]!;
        if (!vc.active) continue;
        const dtSec = vc.age / sr;
        const instF = clamp(vc.f0 * (1 + vc.rise * dtSec * 8.5), 80, nyquist);
        vc.phase += instF / sr;
        if (vc.phase >= 1) vc.phase -= Math.floor(vc.phase);
        const atk = vc.age < 10 ? vc.age / 10 : 1;
        const env = atk * Math.exp(-vc.age / vc.tauSamp);
        const s = Math.sin(vc.phase * tau) * env * vc.amp;
        bubL += s * vc.panL;
        bubR += s * vc.panR;
        vc.age++;
        if (vc.age >= vc.maxAge) vc.active = false;
      }

      const bScale = spec.bubbleLevel * bubbleAmt * 0.42;
      let mixL = (subSig + bodyL * 0.68 + foamL * 0.54 + backwashOutL + shingleL * spec.backwashLevel + bubL * bScale) * inten;
      let mixR = (subSig + bodyR * 0.68 + foamR * 0.54 + backwashOutR + shingleR * spec.backwashLevel + bubR * bScale) * inten;

      if (spec.underwaterCutHz > 0) {
        mixL = uwLpL.processSample(mixL) * 1.45;
        mixR = uwLpR.processSample(mixR) * 1.45;
      }

      const startRamp = !ctx.loop && i < 16 ? i / 16 : 1;
      out.left[i] = dcL.processSample(Math.tanh(mixL * 0.9)) * startRamp * g;
      out.right[i] = dcR.processSample(Math.tanh(mixR * 0.9)) * startRamp * g;
    }

    // ループ時の等電力クロスフェード（110ms で波形・RMS・スペクトルすべてを完全シームレス化）
    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.11), Math.floor(nCycle * 0.25));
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
        const bridge = 16;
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
