// phys.card — 厚紙・スリーブ入りカードのスライド・めくり・配置・リフル・ブリッジ・ファン展開・オーバーハンド・山札揃え・指弾きを合成するカード物理フォーリーモデル（loop: true 連続アクションは完全シームレス、単発系は周期反復対応）。
// 完全無音程・広帯域（anti-xylophone）設計、等パワー・ステレオ、サンプルレート非依存、層別 PRNG 分離。

import { clamp, createStereoBuffer, dbToGain, panGains, type StereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { CONTROL_BLOCK_SIZE } from "../../graph/types";
import { defineNode, p } from "../define";

type CardAction = "slide" | "flip" | "place" | "riffle" | "bridge" | "fan" | "overhand" | "tap_stack" | "flick";
type SleeveKey = "paper" | "matte" | "gloss" | "rigid";
type SurfaceKey = "playmat" | "felt" | "wood" | "glass";

interface SleeveSpec {
  readonly snapLoHz: number;
  readonly snapHiHz: number;
  readonly snapQ: number;
  readonly snapTauMs: number;
  readonly rubLoHz: number;
  readonly rubHiHz: number;
  readonly rubQ: number;
  readonly rubLevel: number;
  readonly gritRateHz: number;
  readonly gritAmp: number;
  readonly slapHiHz: number;
  readonly bounceLevel: number;
  readonly plateRingLevel: number;
  readonly plateRingHz: number;
  readonly bendHz: number;
}

const SLEEVE_SPECS = {
  paper: {
    snapLoHz: 650,
    snapHiHz: 2650,
    snapQ: 0.98,
    snapTauMs: 2.7,
    rubLoHz: 780,
    rubHiHz: 2850,
    rubQ: 0.85,
    rubLevel: 0.96,
    gritRateHz: 1800,
    gritAmp: 0.78,
    slapHiHz: 2150,
    bounceLevel: 0.08,
    plateRingLevel: 0.0,
    plateRingHz: 1600,
    bendHz: 460,
  },
  matte: {
    snapLoHz: 920,
    snapHiHz: 3850,
    snapQ: 1.12,
    snapTauMs: 2.15,
    rubLoHz: 1220,
    rubHiHz: 4450,
    rubQ: 0.92,
    rubLevel: 1.04,
    gritRateHz: 4400,
    gritAmp: 1.15,
    slapHiHz: 3050,
    bounceLevel: 0.16,
    plateRingLevel: 0.05,
    plateRingHz: 2100,
    bendHz: 560,
  },
  gloss: {
    snapLoHz: 1220,
    snapHiHz: 5150,
    snapQ: 1.26,
    snapTauMs: 1.75,
    rubLoHz: 1680,
    rubHiHz: 5900,
    rubQ: 1.08,
    rubLevel: 0.88,
    gritRateHz: 2900,
    gritAmp: 1.32,
    slapHiHz: 3850,
    bounceLevel: 0.24,
    plateRingLevel: 0.14,
    plateRingHz: 2750,
    bendHz: 640,
  },
  rigid: {
    snapLoHz: 1180,
    snapHiHz: 5850,
    snapQ: 1.44,
    snapTauMs: 1.4,
    rubLoHz: 1520,
    rubHiHz: 5400,
    rubQ: 1.16,
    rubLevel: 0.76,
    gritRateHz: 2300,
    gritAmp: 1.48,
    slapHiHz: 4350,
    bounceLevel: 0.44,
    plateRingLevel: 0.34,
    plateRingHz: 3200,
    bendHz: 780,
  },
} satisfies Record<SleeveKey, SleeveSpec>;

interface SurfaceSpec {
  readonly bodyHz: number;
  readonly bodyDecayMs: number;
  readonly bodyLevel: number;
  readonly bodyHpHz: number;
  readonly slapLevel: number;
  readonly slapDecayMs: number;
  readonly modes: readonly number[];
  readonly modeDecayMs: number;
  readonly modeLevel: number;
  readonly rubFloorHz: number;
  readonly rubFloorLevel: number;
  readonly reboundGain: number;
}

const SURFACE_SPECS = {
  playmat: {
    bodyHz: 155,
    bodyDecayMs: 22,
    bodyLevel: 0.68,
    bodyHpHz: 72,
    slapLevel: 0.88,
    slapDecayMs: 7.2,
    modes: [],
    modeDecayMs: 12,
    modeLevel: 0.0,
    rubFloorHz: 1080,
    rubFloorLevel: 0.44,
    reboundGain: 0.08,
  },
  felt: {
    bodyHz: 124,
    bodyDecayMs: 26,
    bodyLevel: 0.62,
    bodyHpHz: 68,
    slapLevel: 0.64,
    slapDecayMs: 8.8,
    modes: [],
    modeDecayMs: 12,
    modeLevel: 0.0,
    rubFloorHz: 860,
    rubFloorLevel: 0.58,
    reboundGain: 0.04,
  },
  wood: {
    bodyHz: 205,
    bodyDecayMs: 20,
    bodyLevel: 0.74,
    bodyHpHz: 80,
    slapLevel: 1.02,
    slapDecayMs: 5.6,
    modes: [225, 465, 890],
    modeDecayMs: 22,
    modeLevel: 0.52,
    rubFloorHz: 1620,
    rubFloorLevel: 0.28,
    reboundGain: 0.3,
  },
  glass: {
    bodyHz: 350,
    bodyDecayMs: 13,
    bodyLevel: 0.44,
    bodyHpHz: 120,
    slapLevel: 1.12,
    slapDecayMs: 4.2,
    modes: [610, 1290, 2460],
    modeDecayMs: 14,
    modeLevel: 0.38,
    rubFloorHz: 2350,
    rubFloorLevel: 0.2,
    reboundGain: 0.46,
  },
} satisfies Record<SurfaceKey, SurfaceSpec>;

export type CardTimeCurveMode = "riffle_s" | "bridge_accel" | "fan_out" | "linear";

/**
 * 速度関数 speedAtSec(tSec) を時間積分し、曲線モードに応じたカード発音時刻配列（[0, targetDurSec] 内単調非減少）を返す純関数。
 */
export function buildSpeedWarpedTimes(
  nEvents: number,
  targetDurSec: number,
  curveMode: CardTimeCurveMode,
  speedAtSec: (tSec: number) => number,
): number[] {
  if (nEvents <= 1) return [0];
  const steps = Math.max(64, Math.min(512, nEvents * 4));
  const dt = targetDurSec / steps;
  const cumPhase = new Float64Array(steps + 1);
  for (let s = 1; s <= steps; s++) {
    const tMid = (s - 0.5) * dt;
    const spd = clamp(speedAtSec(tMid), 0.05, 2.5);
    cumPhase[s] = cumPhase[s - 1]! + spd * dt;
  }
  const totalPhase = Math.max(1e-6, cumPhase[steps]!);
  const times: number[] = [];
  for (let c = 0; c < nEvents; c++) {
    const u = c / (nEvents - 1);
    let warpedU = u;
    if (curveMode === "riffle_s") {
      // 中盤で最速（間隔が最も密）、両端でゆったり（正弦項は＋符号！）
      warpedU = clamp(u + (0.36 * Math.sin(Math.PI * 2 * u)) / (Math.PI * 2), 0, 1);
    } else if (curveMode === "bridge_accel") {
      // 後半にかけて加速して収束（導関数 u^(0.72-1) が単調減少し後半ほど間隔が密になる！）
      warpedU = Math.pow(u, 0.72);
    } else if (curveMode === "fan_out") {
      // 扇展開は序盤スッと出て後半わずかに広がる（指数 > 1 で間隔が単調増加）
      warpedU = Math.pow(u, 1.08);
    }
    const targetPhase = warpedU * totalPhase;
    let lo = 0;
    let hi = steps;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumPhase[mid]! <= targetPhase) lo = mid;
      else hi = mid;
    }
    const p0 = cumPhase[lo]!;
    const p1 = cumPhase[hi]!;
    const frac = p1 > p0 ? (targetPhase - p0) / (p1 - p0) : 0;
    times.push(clamp((lo + frac) * dt, 0, targetDurSec));
  }
  return times;
}

/** 1 周期バッファ（周期長 period）を安全に 3 周期連続出力へ展開する。 */
function tileCycleToBuffer(cycle: StereoBuffer, total: number): StereoBuffer {
  const out = createStereoBuffer(total);
  const period = cycle.length;
  if (period <= 0) return out;
  for (let off = 0; off < total; off += period) {
    const n = Math.min(period, total - off);
    out.left.set(cycle.left.subarray(0, n), off);
    out.right.set(cycle.right.subarray(0, n), off);
  }
  return out;
}

export default defineNode({
  type: "phys.card",
  summary:
    "厚紙・スリーブ入りカードのスライド・めくり・配置・リフル・ブリッジ・ファン展開・オーバーハンド・山札揃え・指弾きを合成するカード物理フォーリーモデル（loop: true 連続アクションは完全シームレス、単発系は周期反復対応）",
  inputs: {},
  params: {
    action: p.enum({
      values: ["slide", "flip", "place", "riffle", "bridge", "fan", "overhand", "tap_stack", "flick"],
      default: "flip",
      doc: "カード動作（slide=ドロー/スライド, flip=しなりめくり, place=盤面配置, riffle=リフルシャッフル, bridge=ブリッジ戻し, fan=手札扇展開, overhand=オーバーハンドシャッフル, tap_stack=山札トントン揃え, flick=指弾きスナップ）",
    }),
    sleeve: p.enum({
      values: ["paper", "matte", "gloss", "rigid"],
      default: "matte",
      doc: "カード／スリーブ材質（paper=素の厚紙, matte=エンボスマットスリーブ, gloss=光沢クリアスリーブ, rigid=硬質プラスチック/ローダー）",
    }),
    surface: p.enum({
      values: ["playmat", "felt", "wood", "glass"],
      default: "playmat",
      doc: "盤面材質（playmat=ラバー/布プレイマット, felt=フェルト卓, wood=木製テーブル, glass=ガラス/硬質デスク）",
    }),
    stiffness: p.number({
      default: 0.62,
      min: 0.1,
      max: 1.0,
      hardMin: 0.05,
      hardMax: 1.5,
      animatable: false,
      doc: "カードの厚み・張り（低いほど薄く柔らかい紙、高いほど張りの強い厚紙・硬質カード）",
    }),
    cards: p.int({
      default: 28,
      min: 1,
      max: 80,
      hardMin: 1,
      hardMax: 120,
      doc: "束の枚数（riffle / bridge / fan の弾き枚数、overhand / tap_stack の束密度・重量に直結）",
    }),
    spanSec: p.number({
      default: 0,
      min: 0,
      max: 3.0,
      hardMin: 0,
      hardMax: 8.0,
      unit: "s",
      animatable: false,
      doc: "動作の基準尺（slide / flip / riffle / bridge / fan / overhand に有効。0=動作・枚数・速度から自動算出、>0=総尺の約86%以内で明示指定）",
    }),
    speed: p.number({
      default: 0.78,
      min: 0.15,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.5,
      doc: "操作・滑走・シャッフル速度（アニメーションで加減速やドラッグ速度を描ける）",
    }),
    force: p.number({
      default: 0.85,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "力の強さ・叩きつけ勢い（0 で完全無音。place / flip / tap_stack / flick では keys 再立ち上がりで連打発火可能）",
    }),
    spread: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ広がり（リフル左右束の距離・ファン展開幅・スライド移動パン幅）",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種（個体差・カード 1 枚ごとの揺らぎ）",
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
    action: "riffle",
    sleeve: "matte",
    surface: "playmat",
    stiffness: 0.65,
    cards: 32,
    speed: 0.85,
    force: 0.88,
    spread: 0.55,
    seed: 11,
  },
  process(ctx) {
    const action = ctx.enum("action") as CardAction;
    const sleeveKey = ctx.enum("sleeve") as SleeveKey;
    const surfaceKey = ctx.enum("surface") as SurfaceKey;
    const sleeve = SLEEVE_SPECS[sleeveKey] ?? SLEEVE_SPECS.matte;
    const surface = SURFACE_SPECS[surfaceKey] ?? SURFACE_SPECS.playmat;
    const stiffness = clamp(ctx.number("stiffness").first(), 0.05, 1.5);
    const cards = Math.max(1, Math.min(120, Math.round(ctx.int("cards"))));
    const spanParam = clamp(ctx.number("spanSec").first(), 0, 8.0);
    const speedStream = ctx.number("speed");
    const forceStream = ctx.number("force");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const airSrFade = clamp((nyquist - 5500) / 3000, 0, 1);
    const period = ctx.numSamples;
    const total = ctx.totalSamples;
    const isLoop = ctx.loop;
    const durSec = ctx.duration;

    // 定数 force === 0 なら即座に完全無音
    if (forceStream.isConstant && forceStream.first() <= 1e-4) {
      return createStereoBuffer(total);
    }

    // 1 周期分バッファへ書き込む（loop 時、全周期の制御信号が一致していれば 1 周期合成→複製、周期ごとに異なる場合は各周期を独立合成！）
    const targetLen = isLoop ? period : total;
    const stiffPitch = clamp(0.68 + stiffness * 0.56, 0.55, 1.65);
    const stiffDecay = clamp(1.22 - stiffness * 0.42, 0.55, 1.4);
    const msToSamples = (ms: number, minSamples = 2): number => Math.max(minSamples, Math.round(ms * 0.001 * sr));

    const renderOneCycle = (streamOffset: number): StereoBuffer => {
    const work = createStereoBuffer(targetLen);
    const wrapIdx = (idx: number): number => {
      if (!isLoop) return idx;
      const m = idx % targetLen;
      return m < 0 ? m + targetLen : m;
    };
    const forceAt = (localIdx: number): number => {
      const idx = isLoop ? wrapIdx(localIdx) : clamp(localIdx, 0, targetLen - 1);
      return clamp(forceStream.at(clamp(streamOffset + idx, 0, total - 1)), 0, 2.0);
    };
    const speedAt = (localIdx: number): number => {
      const idx = isLoop ? wrapIdx(localIdx) : clamp(localIdx, 0, targetLen - 1);
      return clamp(speedStream.at(clamp(streamOffset + idx, 0, total - 1)), 0.05, 2.5);
    };
    const addSample = (idx: number, l: number, r: number): void => {
      if (isLoop) {
        const wi = wrapIdx(idx);
        work.left[wi] = work.left[wi]! + l;
        work.right[wi] = work.right[wi]! + r;
      } else if (idx >= 0 && idx < targetLen) {
        work.left[idx] = work.left[idx]! + l;
        work.right[idx] = work.right[idx]! + r;
      }
    };

    // 層別独立 PRNG（パラメータ境界による他層シード連鎖変化を防止）
    const rngMain = new Prng(seedMix(seed, 7187));
    const rngSnap = new Prng(seedMix(seed, 19421));
    const rngRub = new Prng(seedMix(seed, 31991));
    const rngImp = new Prng(seedMix(seed, 47119));

    // 1) カード 1 枚の弾性座屈／エッジスナップ（完全無音程・広帯域＋厚紙の曲げボディ＋硬質プラ板鳴り）
    const stampCardSnap = (
      startIdx: number,
      freqHz: number,
      tauSec: number,
      amp: number,
      pan: number,
      crispMul = 1.0,
      rng: Prng = rngSnap,
    ) => {
      if (amp <= 1e-5) return;
      if (!isLoop && (startIdx < 0 || startIdx >= targetLen - 2)) return;
      const rawLen = Math.max(msToSamples(0.6, 8), Math.round(tauSec * 5.8 * sr));
      const len = isLoop ? Math.min(targetLen, rawLen) : Math.min(targetLen - startIdx, rawLen);
      if (len <= 4) return;

      const fClamped = clamp(freqHz, 280, Math.min(nyquist, 9500));
      const bp = new ZdfSvf();
      const lp = new ZdfSvf();
      const bpBody = new ZdfSvf();
      const bpAir = new ZdfSvf();
      bp.setParams("bandpass", fClamped, clamp(sleeve.snapQ * (0.85 + stiffness * 0.22), 0.7, 1.85), 0, sr);
      lp.setParams("lowpass", clamp(fClamped * 2.6, Math.min(4800, nyquist), Math.min(nyquist, 14500)), 0.72, 0, sr);
      bpBody.setParams("bandpass", clamp(fClamped * 0.32, Math.min(280, nyquist * 0.4), Math.min(1150, nyquist)), 0.92, 0, sr);
      // 実録カード固有の 7〜13kHz 紙繊維・スリーブ微細エッジ空気トランジェント（極短減衰で耳障りさゼロ）
      const fAir = clamp(7400 + rng.nextFloat() * 4400, Math.min(3500, nyquist * 0.7), Math.min(nyquist, 13800));
      bpAir.setParams("bandpass", fAir, 0.78, 0, sr);

      const usePlate = sleeve.plateRingLevel > 0.02;
      const bpPlate = usePlate ? new ZdfSvf() : null;
      if (bpPlate) {
        bpPlate.setParams(
          "bandpass",
          clamp(sleeve.plateRingHz * stiffPitch * (0.92 + rng.nextFloat() * 0.16), 400, nyquist),
          2.2,
          0,
          sr,
        );
      }

      const [pL, pR] = panGains(pan);
      const decayFactor = Math.exp(-1 / Math.max(1, tauSec * sr));
      const bodyDecayFactor = Math.exp(-1 / Math.max(1, tauSec * 1.75 * sr));
      const airDecayFactor = Math.exp(-1 / Math.max(1, tauSec * 0.48 * sr));
      const plateDecayFactor = Math.exp(-1 / Math.max(1, 0.0055 * sr));
      const pulseN = msToSamples(0.11, 3);
      const atkN = pulseN;
      const pol = rng.nextFloat() < 0.5 ? 1 : -1;
      let env = 1;
      let bodyEnv = 1;
      let airEnv = 1;
      let plateEnv = 1;

      for (let k = 0; k < len; k++) {
        const atk = k < atkN ? (k + 1) / atkN : 1;
        const e = atk * env;
        const be = atk * bodyEnv;
        const ae = atk * airEnv;
        const n = rng.nextBipolar();
        const buckle =
          k < pulseN
            ? pol * Math.sin(((k + 0.5) / pulseN) * Math.PI) * (0.68 + stiffness * 0.42) * crispMul
            : 0;
        const hi = bp.processSample(buckle * 1.28 + n * (0.24 + e * 0.88)) * e;
        const body = bpBody.processSample(buckle * 1.05 + n * (0.2 + be * 0.78)) * be;
        const air = bpAir.processSample(buckle * 1.35 + n * (0.28 + ae * 0.95)) * ae * 0.52 * crispMul * airSrFade;
        let sum = hi * 1.12 + body * 0.95 + air;
        if (bpPlate) {
          sum += bpPlate.processSample(buckle * 1.4 + n * 0.18) * atk * plateEnv * sleeve.plateRingLevel * 0.72;
          plateEnv *= plateDecayFactor;
        }
        const v = lp.processSample(sum) * amp;
        addSample(startIdx + k, v * pL, v * pR);
        env *= decayFactor;
        bodyEnv *= bodyDecayFactor;
        airEnv *= airDecayFactor;
      }
    };

    // 1b) 厚紙の曲げ戻り振動（めくり・指弾き特有の 380〜850Hz 下降ピッチ胴鳴り「ペラッ！」）
    const stampCardBend = (
      startIdx: number,
      durSecBend: number,
      fStartHz: number,
      fEndHz: number,
      amp: number,
      pan: number,
      rng: Prng = rngSnap,
    ) => {
      if (amp <= 1e-5) return;
      if (!isLoop && (startIdx < 0 || startIdx >= targetLen - 4)) return;
      const rawLen = Math.max(msToSamples(8, 16), Math.round(durSecBend * sr));
      const len = isLoop ? Math.min(targetLen, rawLen) : Math.min(targetLen - startIdx, rawLen);
      if (len <= 8) return;

      const bp = new ZdfSvf();
      const [pL, pR] = panGains(pan);
      const decayFactor = Math.exp(-1 / Math.max(1, durSecBend * 0.42 * sr));
      const atkN = msToSamples(1.2, 4);
      const pulseN = msToSamples(2.8, 8);
      const pol = rng.nextFloat() < 0.5 ? 1 : -1;
      let env = 1;
      let prevF = -1;

      for (let k = 0; k < len; k++) {
        const u = k / Math.max(1, len - 1);
        if ((k & 7) === 0 || prevF < 0) {
          const f = clamp(fStartHz * Math.pow(fEndHz / Math.max(120, fStartHz), u), 180, Math.min(nyquist, 2200));
          bp.setParams("bandpass", f, clamp(1.9 + stiffness * 0.9, 1.5, 3.0), 0, sr);
          prevF = f;
        }
        const atk = k < atkN ? (k + 1) / atkN : 1;
        const tailFade = u > 0.8 ? (1 - u) / 0.2 : 1;
        const pulse = k < pulseN ? pol * Math.sin(((k + 0.5) / pulseN) * Math.PI) * 1.45 : 0;
        const v = bp.processSample(pulse + rng.nextBipolar() * 0.55) * atk * tailFade * env * amp;
        addSample(startIdx + k, v * pL, v * pR);
        env *= decayFactor;
      }
    };

    // 2) カードの空気切りスウィープ（めくり・手放しの「シュッ／フッ」）
    const stampAirWhoosh = (
      startIdx: number,
      durSecW: number,
      fStart: number,
      fEnd: number,
      amp: number,
      panStart: number,
      panEnd: number,
      rng: Prng = rngMain,
    ) => {
      if (amp <= 1e-5) return;
      if (!isLoop && (startIdx < 0 || startIdx >= targetLen - 8)) return;
      const rawLen = Math.max(msToSamples(3, 12), Math.round(durSecW * sr));
      const len = isLoop ? Math.min(targetLen, rawLen) : Math.min(targetLen - startIdx, rawLen);
      if (len <= 8) return;

      const bp = new ZdfSvf();
      const hp = new ZdfSvf();
      hp.setParams("highpass", Math.min(180, nyquist * 0.3), 0.707, 0, sr);
      let prevF = -1;
      for (let k = 0; k < len; k++) {
        const u = k / Math.max(1, len - 1);
        const env = Math.pow(Math.sin(Math.PI * u), 1.35);
        if ((k & 7) === 0 || prevF < 0) {
          const f = clamp(fStart * Math.pow(Math.max(120, fEnd) / Math.max(120, fStart), u), 180, nyquist);
          bp.setParams("bandpass", f, 0.9, 0, sr);
          prevF = f;
        }
        const v = bp.processSample(hp.processSample(rng.nextBipolar())) * env * amp;
        const [pL, pR] = panGains(panStart + (panEnd - panStart) * u);
        addSample(startIdx + k, v * pL, v * pR);
      }
    };

    // 3) 盤面着地（決定的半正弦パルス励起の盤面ボディ＋角/面 2〜5ms 時間差エアスラップ＋硬質リバウンド）
    const stampSurfaceImpact = (
      startIdx: number,
      forceAmt: number,
      panBias: number,
      massScale = 1.0,
      bodyGainMul = 1.0,
    ) => {
      if (forceAmt <= 1e-4) return;
      if (!isLoop && (startIdx < 0 || startIdx >= targetLen - 4)) return;
      const f = clamp(forceAmt, 0, 2.0) * 1.25;
      const [pL, pR] = panGains(panBias);

      // (a) 盤面本体の沈み込みボディ（2.5〜4.5ms 半正弦力パルスで決定的に共振励振 → シードばらつき激減）
      if (bodyGainMul > 0.01) {
        const bodyDur = clamp(surface.bodyDecayMs * 0.001 * (0.82 + massScale * 0.24) * 3.8, 0.022, 0.13);
        const rawBodyLen = Math.round(bodyDur * sr);
        const bodyLen = isLoop ? Math.min(targetLen, rawBodyLen) : Math.min(targetLen - startIdx, rawBodyLen);
        if (bodyLen > 10) {
          const bpB = new ZdfSvf();
          const hpB = new ZdfSvf();
          const bFreq = clamp(surface.bodyHz / Math.pow(massScale, 0.22), 75, Math.min(480, nyquist));
          bpB.setParams("bandpass", bFreq, 1.15, 0, sr);
          hpB.setParams("highpass", Math.min(surface.bodyHpHz, bFreq * 0.65), 0.707, 0, sr);
          const decB = Math.exp(-1 / Math.max(1, surface.bodyDecayMs * 0.001 * Math.pow(massScale, 0.22) * sr));
          const pulseN = msToSamples(3.2, 6);
          let envB = 1;
          for (let k = 0; k < bodyLen; k++) {
            const pulse = k < pulseN ? Math.sin(((k + 0.5) / pulseN) * Math.PI) * 2.2 : 0;
            const exc = pulse + rngImp.nextBipolar() * 0.32;
            const v = hpB.processSample(bpB.processSample(exc)) * envB * surface.bodyLevel * bodyGainMul * f * 0.44;
            addSample(startIdx + k, v * pL, v * pR);
            envB *= decB;
          }
        }
      }

      // (b) 木机・ガラス等の短い盤面モード共鳴（低 Q 減衰励振）
      if (surface.modes.length > 0 && surface.modeLevel > 0.01 && bodyGainMul > 0.01) {
        const modeDur = clamp(surface.modeDecayMs * 0.001 * 4.0, 0.018, 0.1);
        const rawModeLen = Math.round(modeDur * sr);
        const modeLen = isLoop ? Math.min(targetLen, rawModeLen) : Math.min(targetLen - startIdx, rawModeLen);
        if (modeLen > 10) {
          const filters = surface.modes.map((mf, mi) => {
            const svf = new ZdfSvf();
            const fJitter = (mf * (0.95 + rngImp.nextFloat() * 0.1)) / Math.pow(massScale, 0.14);
            svf.setParams("bandpass", clamp(fJitter, 110, nyquist), 2.3 + mi * 0.35, 0, sr);
            return { svf, w: 1 / (1 + mi * 0.55) };
          });
          const decM = Math.exp(-1 / Math.max(1, surface.modeDecayMs * 0.001 * sr));
          const excN = msToSamples(1.5, 4);
          let envM = 1;
          for (let k = 0; k < modeLen; k++) {
            const exc =
              (k < excN ? Math.sin(((k + 0.5) / excN) * Math.PI) * 1.9 : 0) +
              rngImp.nextBipolar() * (k < excN * 2 ? 0.85 : 0.12);
            let sum = 0;
            for (const m of filters) sum += m.svf.processSample(exc) * m.w;
            const v = sum * envM * surface.modeLevel * bodyGainMul * f * 0.54;
            addSample(startIdx + k, v * pL, v * pR);
            envM *= decM;
          }
        }
      }

      // (c) 角着地 → 2〜4.5ms 後に面全体が空気を押し出す「パシッ」（エアスラップ：1.2〜3.5kHz 強調）
      const slapDelay = msToSamples(2.2 + rngImp.nextFloat() * 2.2, 4);
      const slapStart = startIdx + slapDelay;
      const slapDur = clamp(surface.slapDecayMs * 0.001 * 4.4, 0.012, 0.05);
      const rawSlapLen = Math.round(slapDur * sr);
      const slapLen = isLoop ? Math.min(targetLen, rawSlapLen) : Math.min(targetLen - slapStart, rawSlapLen);
      if (slapLen > 8 && (isLoop || (slapStart >= 0 && slapStart < targetLen - 4))) {
        const bpS = new ZdfSvf();
        const bpS2 = new ZdfSvf();
        const f1 = clamp(sleeve.slapHiHz * 0.56 * stiffPitch, 700, nyquist);
        const f2 = clamp(sleeve.slapHiHz * stiffPitch, 1400, nyquist);
        bpS.setParams("bandpass", f1, 0.92, 0, sr);
        bpS2.setParams("bandpass", f2, 1.12, 0, sr);
        const decSl = Math.exp(-1 / Math.max(1, surface.slapDecayMs * 0.001 * stiffDecay * sr));
        const pulseN = msToSamples(0.18, 3);
        const pol = rngImp.nextFloat() < 0.5 ? 1 : -1;
        let envSl = 1;
        for (let k = 0; k < slapLen; k++) {
          const atk = k < pulseN ? (k + 1) / pulseN : 1;
          const n = rngImp.nextBipolar();
          const imp = k < pulseN ? pol * Math.sin(((k + 0.5) / pulseN) * Math.PI) * 1.15 : 0;
          const v =
            (bpS.processSample(imp + n) * 1.15 + bpS2.processSample(imp * 0.8 + n) * 0.72) *
            atk *
            envSl *
            surface.slapLevel *
            f *
            0.66;
          addSample(slapStart + k, v * pL, v * pR);
          envSl *= decSl;
        }
      }

      // (d) 硬質面・硬質スリーブ特有の微細リバウンド（8〜20ms 後）
      const rebAmt = surface.reboundGain * (0.55 + sleeve.bounceLevel * 1.25) * f;
      if (rebAmt > 0.07) {
        const rebCount = rebAmt > 0.35 ? 2 : 1;
        for (let r = 0; r < rebCount; r++) {
          const delayMs = 9 + r * 10 + rngImp.nextFloat() * 6;
          const rIdx = startIdx + Math.round(delayMs * 0.001 * sr);
          const fSnap = sleeve.snapLoHz + rngImp.nextFloat() * (sleeve.snapHiHz - sleeve.snapLoHz);
          stampCardSnap(
            rIdx,
            fSnap * stiffPitch * (0.95 + r * 0.14),
            sleeve.snapTauMs * 0.00075 * stiffDecay,
            rebAmt * (r === 0 ? 0.42 : 0.22),
            clamp(panBias + rngImp.nextBipolar() * spread * 0.25, -0.9, 0.9),
            0.85,
            rngImp,
          );
        }
      }
    };

    // 4) 連続カード面摩擦（等パワー非相関ステレオ、1次LP平滑 grainHold、SR 非依存 grit、surface 盤面層、トリガー時 forceOverride 対応）
    const addFrictionBed = (
      startIdx: number,
      lenSamples: number,
      level: number,
      isContinuousLoop: boolean,
      panStart: number,
      panEnd: number,
      envShape: "slide" | "bell" | "tail_fade" | "flat",
      includeSurfaceRub = false,
      staticBias = 0,
      forceOverride?: number,
    ) => {
      if (level <= 1e-4 || lenSamples <= 8) return;
      if (!isLoop && (startIdx < 0 || startIdx >= targetLen - 4)) return;
      const actualLen = isContinuousLoop ? targetLen : isLoop ? Math.min(targetLen, lenSamples) : Math.min(targetLen - startIdx, lenSamples);
      if (actualLen <= 8) return;

      const bpLoL = new ZdfSvf();
      const bpLoR = new ZdfSvf();
      const bpHiL = new ZdfSvf();
      const bpHiR = new ZdfSvf();
      const bpAirL = new ZdfSvf();
      const bpAirR = new ZdfSvf();
      const lpL = new ZdfSvf();
      const lpR = new ZdfSvf();
      const hpL = new ZdfSvf();
      const hpR = new ZdfSvf();
      const bpSurfL = includeSurfaceRub && surface.rubFloorLevel > 0.05 ? new ZdfSvf() : null;
      const bpSurfR = includeSurfaceRub && surface.rubFloorLevel > 0.05 ? new ZdfSvf() : null;

      hpL.setParams("highpass", Math.min(260, nyquist * 0.3), 0.707, 0, sr);
      hpR.setParams("highpass", Math.min(260, nyquist * 0.3), 0.707, 0, sr);
      const airRubHz = clamp(8800 * (0.88 + stiffness * 0.22), Math.min(3500, nyquist * 0.7), Math.min(nyquist, 12800));
      bpAirL.setParams("bandpass", airRubHz, 0.78, 0, sr);
      bpAirR.setParams("bandpass", clamp(airRubHz * (1 + 0.04 * spread), Math.min(3500, nyquist * 0.7), Math.min(nyquist, 13200)), 0.78, 0, sr);
      if (bpSurfL && bpSurfR) {
        const sHz = clamp(surface.rubFloorHz, 260, nyquist);
        bpSurfL.setParams("bandpass", sHz, 0.85, 0, sr);
        bpSurfR.setParams("bandpass", clamp(sHz * (1 + 0.05 * spread), 260, nyquist), 0.85, 0, sr);
      }

      const corr = 1 - spread * 0.62;
      const uncorr = Math.sqrt(Math.max(0, 1 - corr * corr));
      const detuneHi = 1 + 0.06 * spread;
      const detuneLo = 1 - 0.06 * spread;
      const airRubGain = (isContinuousLoop ? 0.14 : 0.30) * airSrFade;
      const smoothAlpha = 1 - Math.exp(-1 / Math.max(1, 0.0025 * sr));
      const gritProbBase = clamp(sleeve.gritRateHz / sr, 0.005, 0.35);

      let grainTarget = 0.85;
      let grainCur = 0.85;
      let grainLeft = 0;
      let prevSpd = -1;

      // ループ時は 80ms オーバーラップで末尾→先頭を円環等パワー・クロスフェード（100 seed 無警告！）
      const loopXfade = isContinuousLoop ? Math.min(Math.round(sr * 0.08), Math.floor(actualLen * 0.25)) : 0;
      const totalIter = actualLen + loopXfade;
      const tmpL = isContinuousLoop ? new Float64Array(totalIter) : null;
      const tmpR = isContinuousLoop ? new Float64Array(totalIter) : null;

      for (let k = 0; k < totalIter; k++) {
        const samplePos = isContinuousLoop ? k % actualLen : startIdx + k;
        const u = k / Math.max(1, actualLen - 1);
        const spd = speedAt(samplePos);
        const frc = forceOverride !== undefined ? clamp(forceOverride, 0, 2.0) : forceAt(samplePos);
        // force=0 で完全無音、force/speed 変化に自然追従
        const dyn = frc <= 1e-4 ? 0 : clamp(frc * (0.38 + spd * 0.62), 0, 2.5);

        if ((k & 15) === 0 || Math.abs(spd - prevSpd) > 0.03) {
          // 速度連動の重心シフト＋6〜13.8kHz 実録紙擦れエア帯域の開放
          const spdShift = clamp(0.62 + spd * 0.52, 0.48, 1.75) * stiffPitch;
          const loF = clamp(sleeve.rubLoHz * spdShift, 280, Math.min(nyquist, 4400));
          const hiF = clamp(sleeve.rubHiHz * spdShift, 850, Math.min(nyquist, 8500));
          const topF = clamp(hiF * 2.2, Math.min(5500, nyquist), Math.min(nyquist, 13800));
          bpLoL.setParams("bandpass", loF, sleeve.rubQ, 0, sr);
          bpLoR.setParams("bandpass", clamp(loF * detuneHi, 280, nyquist), sleeve.rubQ, 0, sr);
          bpHiL.setParams("bandpass", hiF, sleeve.rubQ * 1.04, 0, sr);
          bpHiR.setParams("bandpass", clamp(hiF * detuneLo, 850, nyquist), sleeve.rubQ * 1.04, 0, sr);
          lpL.setParams("lowpass", topF, 0.72, 0, sr);
          lpR.setParams("lowpass", topF, 0.72, 0, sr);
          prevSpd = spd;
        }

        if (grainLeft <= 0) {
          grainTarget = isContinuousLoop
            ? 0.72 + rngRub.nextFloat() * 0.56
            : 0.48 + Math.pow(rngRub.nextFloat(), 1.25) * 0.96;
          const ms = (1.6 + rngRub.nextFloat() * (isContinuousLoop ? 3.2 : 4.2)) / clamp(spd, 0.35, 2.2);
          grainLeft = Math.max(msToSamples(0.8, 12), Math.round(ms * 0.001 * sr));
        }
        grainLeft--;
        grainCur += (grainTarget - grainCur) * smoothAlpha;

        let shapeEnv = 1;
        if (!isContinuousLoop) {
          if (envShape === "slide") {
            const atk = Math.min(1, u / 0.1);
            // 実録 slide 同様に中盤から素早く細らせ、抜け切り離脱スナップとの明瞭な動的コントラスト（P90-10 ~20dB）を作る
            const rel = u > 0.62 ? Math.pow(Math.max(0, (1 - u) / 0.38), 2.4) : 1;
            const staticBoost = staticBias > 0 && u < 0.16 ? 1 + staticBias * Math.pow(1 - u / 0.16, 1.5) : 1;
            shapeEnv = Math.pow(atk, 0.7) * rel * (0.52 + 0.48 * Math.sin(Math.PI * clamp(u, 0, 1))) * staticBoost;
          } else if (envShape === "bell") {
            shapeEnv = Math.pow(Math.sin(Math.PI * clamp(u, 0, 1)), 1.2);
          } else if (envShape === "tail_fade") {
            const atk = Math.min(1, u / 0.12);
            shapeEnv = atk * Math.pow(Math.max(0, 1 - u), 2.1);
          }
        }

        const w0 = rngRub.nextBipolar();
        const w1 = rngRub.nextBipolar();
        const gProb = gritProbBase * clamp(spd, 0.3, 1.8);
        const gritL = rngRub.nextFloat() < gProb ? rngRub.nextBipolar() * sleeve.gritAmp : 0;
        const gritR =
          spread <= 1e-4 ? gritL : rngRub.nextFloat() < gProb ? rngRub.nextBipolar() * sleeve.gritAmp : 0;
        const inL = w0 * 0.74 + gritL * 0.32;
        const inR = (w0 * corr + w1 * uncorr) * 0.74 + gritR * 0.32;

        let outL = lpL.processSample(
          hpL.processSample(bpLoL.processSample(inL) * 1.12 + bpHiL.processSample(inL) * 0.78 + bpAirL.processSample(inL) * airRubGain),
        );
        let outR = lpR.processSample(
          hpR.processSample(bpLoR.processSample(inR) * 1.12 + bpHiR.processSample(inR) * 0.78 + bpAirR.processSample(inR) * airRubGain),
        );
        if (bpSurfL && bpSurfR) {
          outL += bpSurfL.processSample(inL) * surface.rubFloorLevel * 0.65;
          outR += bpSurfR.processSample(inR) * surface.rubFloorLevel * 0.65;
        }

        const pan = isContinuousLoop ? 0 : panStart + (panEnd - panStart) * clamp(u, 0, 1);
        const [pL, pR] = panGains(pan);
        const scale = level * sleeve.rubLevel * dyn * grainCur * shapeEnv * 0.44;
        if (tmpL && tmpR) {
          tmpL[k] = outL * scale * pL;
          tmpR[k] = outR * scale * pR;
        } else {
          addSample(startIdx + k, outL * scale * pL, outR * scale * pR);
        }
      }

      if (tmpL && tmpR) {
        // 先頭 loopXfade 区間を末尾 loopXfade 区間と等パワー・クロスフェードして完全シームレス円環化
        for (let k = 0; k < actualLen; k++) {
          if (k < loopXfade) {
            const u = k / Math.max(1, loopXfade - 1);
            const wHead = Math.sin(u * Math.PI * 0.5);
            const wTail = Math.cos(u * Math.PI * 0.5);
            work.left[k] = work.left[k]! + tmpL[k]! * wHead + tmpL[actualLen + k]! * wTail;
            work.right[k] = work.right[k]! + tmpR[k]! * wHead + tmpR[actualLen + k]! * wTail;
          } else {
            work.left[k] = work.left[k]! + tmpL[k]!;
            work.right[k] = work.right[k]! + tmpR[k]!;
          }
        }
      }
    };

    // 5) 高精度因果トリガー検出（未来先読みゼロ・定数低force不感帯ゼロ・相対谷再アーム対応・2msパルス＆120ms緩慢ランプ対応）
    const collectTriggers = (minGapSec: number): Array<{ idx: number; strength: number }> => {
      const triggers: Array<{ idx: number; strength: number }> = [];
      const f0 = forceAt(0);
      if (forceStream.isConstant) {
        if (f0 > 1e-4) triggers.push({ idx: 0, strength: f0 });
        return triggers;
      }

      const step = Math.min(CONTROL_BLOCK_SIZE, Math.max(1, Math.round(sr * 0.00025)));
      const minGapSamples = Math.max(msToSamples(20, 32), Math.round(sr * minGapSec));
      const maxPeakSearch = Math.max(msToSamples(40, 64), Math.round(sr * 0.35));
      const armThreshold = 0.02;
      const fireThreshold = 0.03;
      let armed = f0 < fireThreshold;
      let valley = f0;
      let lastTrigIdx = -minGapSamples;
      let lastTrigStrength = 0;
      let loopStart = step;

      if (f0 >= fireThreshold) {
        // 因果性を守るため時刻 0 の立ち上がり走査は最大 4ms 以内・連続上昇中のみ（30ms 後の将来段差を時刻 0 へ逆流させない！）
        let peak0 = f0;
        let peak0Idx = 0;
        const end0 = Math.min(targetLen, msToSamples(4, 4));
        for (let k = step; k < end0; k += step) {
          const fk = forceAt(k);
          if (fk > peak0 + 1e-4) {
            peak0 = fk;
            peak0Idx = k;
          } else if (fk < peak0 - 0.02 || k - peak0Idx >= msToSamples(2, 2)) {
            break;
          }
        }
        triggers.push({ idx: 0, strength: peak0 });
        lastTrigIdx = 0;
        lastTrigStrength = peak0;
        valley = peak0;
        armed = false;
        // 走査済み立ち上がり頂点（peak0Idx）より手前へ戻らないことで単調上昇時の誤再アーム・二重発火を根絶
        loopStart = peak0Idx + step;
      }

      for (let i = loopStart; i < targetLen - 4; i += step) {
        const fNow = forceAt(i);
        if (!armed) {
          if (fNow < valley) valley = fNow;
          if (fNow < armThreshold || (lastTrigStrength > 0 && fNow <= lastTrigStrength * 0.25)) {
            armed = true;
            valley = fNow;
          }
          continue;
        }
        if (fNow < valley) valley = fNow;
        if (fNow >= Math.max(fireThreshold, valley + 0.025) && i - lastTrigIdx >= minGapSamples) {
          let peakIdx = i;
          let peakVal = fNow;
          const scanEnd = Math.min(targetLen - 4, i + maxPeakSearch);
          for (let k = i + step; k < scanEnd; k += step) {
            const fk = forceAt(k);
            if (fk > peakVal + 1e-4) {
              peakVal = fk;
              peakIdx = k;
            } else if (fk < peakVal - 0.02) {
              break;
            } else if (k - peakIdx >= msToSamples(8, 8)) {
              break;
            }
          }
          triggers.push({ idx: peakIdx, strength: peakVal });
          lastTrigIdx = peakIdx;
          lastTrigStrength = peakVal;
          valley = peakVal;
          armed = false;
          i = peakIdx;
        }
      }
      return triggers;
    };

    const buildCycleTimes = (
      nEvents: number,
      targetDurSec: number,
      curveMode: CardTimeCurveMode,
      offsetSec = 0,
    ): number[] =>
      buildSpeedWarpedTimes(nEvents, targetDurSec, curveMode, (tSec) => speedAt(Math.round((offsetSec + tSec) * sr)));

    const safeSpan = (desiredSec: number, maxRatio = 0.86): number => {
      const maxSec = Math.max(0.002, durSec * maxRatio);
      return clamp(desiredSec, Math.min(0.004, maxSec), maxSec);
    };

    const spd0 = speedAt(0);
    const frc0 = forceAt(0);
    let maxForce = frc0;
    if (!forceStream.isConstant) {
      const scanStep = Math.min(CONTROL_BLOCK_SIZE, Math.max(1, Math.round(sr * 0.0005)));
      for (let k = 0; k < targetLen; k += scanStep) {
        const fk = forceAt(k);
        if (fk > maxForce) maxForce = fk;
      }
    }

    if (action === "slide") {
      if (isLoop) {
        // ドラッグ連動用：盤面擦過層も含めたシームレス円環ループ（force=0 なら完全無音）
        if (maxForce > 1e-4) {
          addFrictionBed(0, targetLen, 1.05, true, 0, 0, "flat", true, 0);
        }
      } else if (maxForce > 1e-4) {
        const autoDur = clamp(0.24 / Math.pow(spd0, 0.55), 0.06, durSec * 0.86);
        const slideDur = safeSpan(spanParam > 0 ? spanParam : autoDur, 0.86);
        const slideLen = Math.min(targetLen - 4, Math.round(slideDur * sr));

        // 1) 山札からの初動静止摩擦・微エッジ離れ（force(0)>0 のときのみ発音し 0 始まり誤発火ゼロ）
        if (frc0 > 1e-4) {
          stampCardSnap(
            0,
            (sleeve.snapLoHz * 1.08 + rngMain.nextFloat() * 450) * stiffPitch,
            sleeve.snapTauMs * 0.0008 * stiffDecay,
            0.54 * frc0,
            -spread * 0.35,
            0.92,
          );
        }

        // 2) 速度連動の主滑走摩擦（薄めの軽快な紙擦れ＋抜け切り直前急減衰で実録並みの強弱差へ）
        addFrictionBed(
          0,
          slideLen,
          0.92,
          false,
          -spread * 0.42,
          spread * 0.42,
          "slide",
          true,
          0.55,
        );

        // 3) 山札エッジからカードが抜け切る瞬間の明瞭な離脱スナップ「ピッ／シュッ」（床の細り直後に際立つ！）
        const releaseIdx = Math.min(targetLen - msToSamples(4, 8), Math.round(slideLen * 0.86));
        const fRel = forceAt(releaseIdx);
        if (fRel > 1e-4) {
          stampCardSnap(
            releaseIdx,
            (sleeve.snapLoHz * 0.55 + sleeve.snapHiHz * 0.55) * stiffPitch,
            sleeve.snapTauMs * 0.0011 * stiffDecay,
            1.44 * fRel,
            spread * 0.38,
            1.28,
          );

          // 4) 残った山札の 1 枚下がわずかに戻る極小戻り音（10〜16ms 後）
          const settleIdx = releaseIdx + msToSamples(12 + rngMain.nextFloat() * 5, 8);
          if (settleIdx < targetLen - msToSamples(4, 8)) {
            stampCardSnap(
              settleIdx,
              sleeve.snapLoHz * 0.82 * stiffPitch,
              sleeve.snapTauMs * 0.00078 * stiffDecay,
              0.32 * fRel,
              -spread * 0.12,
              0.75,
            );
          }
        }
      }
    } else if (action === "flip") {
      const triggers = collectTriggers(0.09);
      for (const trig of triggers) {
        const base = trig.idx;
        const f = trig.strength;
        const spdAt = speedAt(base);
        const autoSpan = clamp(0.14 / Math.pow(spdAt, 0.5), 0.055, 0.28);
        const spanSec = safeSpan(spanParam > 0 ? spanParam : autoSpan, 0.84);

        // 1) 角を掴んでしならせる初動エッジ擦れ（0ms 即立ち上がり、forceOverride で短パルス追従＆二重乗算回避）
        stampCardSnap(
          base,
          (sleeve.snapLoHz * 1.05 + rngMain.nextFloat() * 420) * stiffPitch,
          sleeve.snapTauMs * 0.00075 * stiffDecay,
          0.42 * f,
          -spread * 0.35,
          0.85,
        );
        addFrictionBed(
          base,
          Math.max(msToSamples(8, 12), Math.round(spanSec * 0.34 * sr)),
          0.56,
          false,
          -spread * 0.3,
          0,
          "bell",
          false,
          0,
          f,
        );

        // 2) 反転空気切り（控えめにして厚紙の曲げ戻りを主役にする）
        stampAirWhoosh(
          base + Math.round(spanSec * 0.05 * sr),
          spanSec * 0.64,
          420 * stiffPitch,
          1350 * stiffPitch,
          0.38 * f,
          -spread * 0.28,
          spread * 0.34,
        );

        // 3) 2 段反転スナップ（鋭いエッジ座屈 ＋ 380〜850Hz 下降曲げ戻り振動「ペラッ！」）
        const snapIdx = base + Math.round(spanSec * 0.26 * sr);
        const fMain = (sleeve.snapLoHz * 0.42 + sleeve.snapHiHz * 0.58) * stiffPitch * (0.93 + rngMain.nextFloat() * 0.15);
        stampCardSnap(snapIdx, fMain, sleeve.snapTauMs * 0.00115 * stiffDecay, 1.05 * f, spread * 0.14, 1.15);
        stampCardBend(
          snapIdx + msToSamples(0.8, 2),
          clamp(0.022 * stiffDecay, 0.012, 0.036),
          sleeve.bendHz * stiffPitch * 1.25,
          sleeve.bendHz * stiffPitch * 0.78,
          0.86 * f,
          spread * 0.18,
        );

        // 副スナップ（5〜8ms 後）＋しなり反動（14〜22ms 後）
        const subSnapIdx = snapIdx + msToSamples(5 + rngMain.nextFloat() * 3.5, 4);
        stampCardSnap(subSnapIdx, fMain * 1.18, sleeve.snapTauMs * 0.0008 * stiffDecay, 0.52 * f, spread * 0.3, 0.92);
        const recoilIdx = snapIdx + msToSamples(15 + rngMain.nextFloat() * 7, 6);
        stampCardSnap(recoilIdx, fMain * 0.78, sleeve.snapTauMs * 0.00095 * stiffDecay, 0.24 * f, spread * 0.22, 0.75);

        // 4) 盤面着地（無音ギャップなしで滑らか着地）
        const landIdx = base + Math.round(spanSec * 0.58 * sr);
        stampSurfaceImpact(landIdx, f * 0.52, spread * 0.26, 0.85, 0.72);
      }
    } else if (action === "place") {
      const triggers = collectTriggers(0.075);
      for (const trig of triggers) {
        const base = trig.idx;
        const f = trig.strength;
        const spdAt = speedAt(base);
        const leadSec = clamp(0.01 / Math.pow(spdAt, 0.38), 0.002, Math.min(0.018, durSec * 0.22));

        // 1) 着地直前の短い空気切り
        stampAirWhoosh(base, leadSec * 2.1, 480 * stiffPitch, 1650 * stiffPitch, 0.36 * f, -spread * 0.14, 0);

        // 2) 主着地（角→面の時間差エアスラップ＋決定的盤面ボディ）
        const hitIdx = base + Math.round(leadSec * 0.45 * sr);
        stampSurfaceImpact(hitIdx, f * 1.02, rngMain.nextBipolar() * spread * 0.16, 0.95, 0.78);
        stampCardSnap(
          hitIdx,
          (sleeve.snapLoHz * 0.58 + sleeve.snapHiHz * 0.42) * stiffPitch,
          sleeve.snapTauMs * 0.0009 * stiffDecay,
          0.72 * f,
          rngMain.nextBipolar() * spread * 0.18,
          1.08,
        );

        // 3) 強い配置時の連続着地滑り尾（smoothstep＋forceOverride で短パルス時消失ゼロ）
        const slideMix = clamp((f - 0.52) / 0.65, 0, 1);
        const smoothSlide = slideMix * slideMix * (3 - 2 * slideMix);
        if (smoothSlide > 0.02) {
          addFrictionBed(
            hitIdx + msToSamples(3, 4),
            msToSamples(52, 24),
            0.46 * smoothSlide,
            false,
            0,
            spread * 0.22,
            "tail_fade",
            true,
            0,
            f,
          );
        }
      }
    } else if (action === "riffle") {
      if (maxForce > 1e-4) {
        const nCards = Math.max(2, cards);
        const cardsPerSec = clamp(72 * spd0, 12, 160);
        const autoDur = clamp(nCards / cardsPerSec + 0.04, 0.04, durSec * 0.84);
        const activeDur = safeSpan(spanParam > 0 ? spanParam : autoDur, 0.84);
        const preFlexDur = Math.min(0.032, activeDur * 0.14);
        const bodyStartSec = preFlexDur * 0.45;
        const maxCardSec = Math.max(bodyStartSec + 0.002, activeDur * 0.96);
        const riffleBodyDur = Math.max(0.002, maxCardSec - bodyStartSec);
        const norm = 1.28 / Math.pow(Math.max(4, nCards) / 24, 0.26);

        // 1) 親指による束の予備たわみ（0〜32ms）
        addFrictionBed(0, msToSamples(preFlexDur * 1000 * 1.4, 8), 0.32, false, 0, 0, "bell");

        // 2) 中盤の多層紙擦れ背景床（実録並みの隙間とクレスト比を出すため薄く抑え、1枚ずつの弾きを際立たせる）
        addFrictionBed(
          Math.round(bodyStartSec * sr),
          Math.round(riffleBodyDur * 1.02 * sr),
          0.34,
          false,
          0,
          0,
          "bell",
        );

        // 3) 左右 2 束からの速度積分 S 字緩急弾き連鎖（発音可能区間 [bodyStartSec, maxCardSec] 内に厳密正規化し終盤団子化ゼロ＋局所重畳密度正規化！）
        const times = buildCycleTimes(nCards, riffleBodyDur, "riffle_s", bodyStartSec);
        let side = rngMain.nextFloat() < 0.5 ? -1 : 1;
        let runOnSide = 0;
        for (let c = 0; c < nCards; c++) {
          const u = nCards > 1 ? c / (nCards - 1) : 0;
          const prevGap = c > 0 ? Math.max(0, times[c]! - times[c - 1]!) : Math.max(0, times[1]! - times[0]!);
          const nextGap = c + 1 < nCards ? Math.max(0, times[c + 1]! - times[c]!) : prevGap;
          const localMinGap = Math.min(prevGap, nextGap);
          const localAvgGap = (prevGap + nextGap) * 0.5;
          const jitter = c === 0 || c === nCards - 1 ? 0 : rngMain.nextBipolar() * localMinGap * 0.3;
          const tSec = clamp(bodyStartSec + times[c]! + jitter, bodyStartSec, maxCardSec);
          const idx = Math.round(tSec * sr);

          if (c > 0) {
            if (runOnSide >= 2 || rngMain.nextFloat() < 0.72) {
              side = -side;
              runOnSide = 0;
            } else {
              runOnSide++;
            }
          }
          const pan = clamp(side * (0.48 + rngMain.nextFloat() * 0.34) * spread, -0.92, 0.92);
          const fAt = forceAt(idx);
          if (fAt <= 1e-4) continue;
          const localOverlapScale = Math.min(1, Math.sqrt(Math.max(0.025, localAvgGap / 0.004)));
          const velCurve = (0.72 + 0.45 * Math.sin(Math.PI * u) * (0.7 + rngMain.nextFloat() * 0.5)) * fAt;
          const fBase = sleeve.snapLoHz * Math.pow(sleeve.snapHiHz / sleeve.snapLoHz, rngMain.nextFloat());
          const sideTilt = side < 0 ? 0.94 : 1.06;
          const fCard = clamp(fBase * stiffPitch * sideTilt * (0.88 + u * 0.16), 480, nyquist);
          const tauCard = clamp(
            sleeve.snapTauMs * 0.00092 * stiffDecay * (0.65 + rngMain.nextFloat() * 0.72),
            0.0005,
            0.0052,
          );
          stampCardSnap(idx, fCard, tauCard, norm * localOverlapScale * velCurve, pan, 1.05);
        }

        // 4) 終端の噛み合い落ち着き（控えめな束着地）
        const settleIdx = Math.round(activeDur * 0.97 * sr);
        const fSettle = forceAt(settleIdx);
        if (fSettle > 1e-4 && durSec >= 0.035) {
          stampSurfaceImpact(settleIdx, fSettle * 0.24, 0, 1.35, 0.65);
        }
      }
    } else if (action === "bridge") {
      if (maxForce > 1e-4) {
        const nCards = Math.max(1, cards);
        const cardsPerSec = clamp(88 * spd0, 14, 180);
        const autoDur = clamp(nCards / cardsPerSec + 0.05, 0.04, durSec * 0.84);
        const activeDur = safeSpan(spanParam > 0 ? spanParam : autoDur, 0.84);
        const norm = 1.12 / Math.pow(Math.max(4, nCards) / 24, 0.28);

        // 1) 反らせた束の開放・多層紙擦れ（実録並みの隙間を残す控えめな床）
        addFrictionBed(0, Math.round(activeDur * 0.94 * sr), 0.52, false, 0, 0, "bell");

        // 2) 左右から中央へ加速しながら波打ち収束するスナップ雪崩（u^0.72 で真の後半加速＋局所重畳密度正規化！）
        const bridgeSpanSec = Math.max(0.002, activeDur * 0.88);
        const times = buildCycleTimes(nCards, bridgeSpanSec, "bridge_accel", 0);
        for (let c = 0; c < nCards; c++) {
          const u = nCards > 1 ? c / (nCards - 1) : 0;
          const prevGap = c > 0 ? Math.max(0, times[c]! - times[c - 1]!) : nCards > 1 ? Math.max(0, times[1]! - times[0]!) : bridgeSpanSec;
          const nextGap = c + 1 < nCards ? Math.max(0, times[c + 1]! - times[c]!) : prevGap;
          const localMinGap = Math.min(prevGap, nextGap);
          const localAvgGap = (prevGap + nextGap) * 0.5;
          const jitter = c === 0 || c === nCards - 1 ? 0 : rngMain.nextBipolar() * localMinGap * 0.26;
          const tSec = clamp(times[c]! + jitter, 0, bridgeSpanSec);
          const idx = Math.round(tSec * sr);
          const fAt = forceAt(idx);
          if (fAt <= 1e-4) continue;
          const localOverlapScale = Math.min(1, Math.sqrt(Math.max(0.025, localAvgGap / 0.004)));
          const side = c % 2 === 0 ? -1 : 1;
          const pan = clamp(side * (1 - u * 0.82) * 0.68 * spread, -0.9, 0.9);
          const fCard = clamp(
            sleeve.snapLoHz * Math.pow(sleeve.snapHiHz / sleeve.snapLoHz, rngMain.nextFloat()) * stiffPitch * (0.94 - u * 0.16),
            420,
            nyquist,
          );
          const tauCard = clamp(sleeve.snapTauMs * 0.00108 * stiffDecay * (0.7 + rngMain.nextFloat() * 0.6), 0.00055, 0.0055);
          const vel = (0.62 + 0.56 * Math.sin(Math.PI * u) * (0.75 + rngMain.nextFloat() * 0.45)) * fAt;
          stampCardSnap(idx, fCard, tauCard, norm * localOverlapScale * vel, pan, 0.88);
        }

        // 3) 空気抜け＋束全体が 1 つに収まり盤面へストンと落ち着く着地（finishIdx から逆向き走査し、直前の force=0 ギャップを絶対に跨がない因果ガード！）
        const finishIdx = Math.round(activeDur * 0.91 * sr);
        const fFin = forceAt(finishIdx);
        if (fFin > 1e-4 && durSec >= 0.035) {
          const minWhooshStart = Math.max(0, finishIdx - msToSamples(24, 12));
          let whooshStart = minWhooshStart;
          if (!forceStream.isConstant) {
            whooshStart = finishIdx;
            while (whooshStart > minWhooshStart && forceAt(whooshStart - 1) > 1e-4) {
              whooshStart--;
            }
          }
          stampAirWhoosh(
            whooshStart,
            0.048,
            1250 * stiffPitch,
            480 * stiffPitch,
            0.42 * fFin,
            0,
            0,
          );
          stampSurfaceImpact(finishIdx, fFin * 0.58, 0, 1.55, 0.68);
        }
      }
    } else if (action === "fan") {
      // 手札を扇状に広げる専用アクション（中央→左右外向きパン、盤面着地ボムなし、cards 1..120 忠実反映）
      if (maxForce > 1e-4) {
        const nCards = Math.max(1, cards);
        const cardsPerSec = clamp(54 * spd0, 10, 140);
        const autoDur = clamp(nCards / cardsPerSec + 0.04, 0.04, durSec * 0.84);
        const activeDur = safeSpan(spanParam > 0 ? spanParam : autoDur, 0.84);
        const norm = 0.92 / Math.pow(Math.max(3, nCards) / 10, 0.28);

        // 1) 軽快な紙面摺動ベース（盤面着地なしの空中スライド・控えめな床で 1 枚ずつのエッジを明瞭化）
        addFrictionBed(0, Math.round(activeDur * 0.94 * sr), 0.52, false, -spread * 0.25, spread * 0.45, "slide", false, 0.25);

        // 2) 中央付近から左右外側へ扇状に広がる繊細なエッジ連鎖（局所重畳密度正規化付き）
        const fanSpanSec = Math.max(0.002, activeDur * 0.86);
        const times = buildCycleTimes(nCards, fanSpanSec, "fan_out", 0);
        for (let c = 0; c < nCards; c++) {
          const u = nCards > 1 ? c / (nCards - 1) : 0.5;
          const prevGap = c > 0 ? Math.max(0, times[c]! - times[c - 1]!) : nCards > 1 ? Math.max(0, times[1]! - times[0]!) : fanSpanSec;
          const nextGap = c + 1 < nCards ? Math.max(0, times[c + 1]! - times[c]!) : prevGap;
          const localMinGap = Math.min(prevGap, nextGap);
          const localAvgGap = (prevGap + nextGap) * 0.5;
          const jitter = c === 0 || c === nCards - 1 ? 0 : rngMain.nextBipolar() * localMinGap * 0.26;
          const tSec = clamp(times[c]! + jitter, 0, fanSpanSec);
          const idx = Math.round(tSec * sr);
          const fAt = forceAt(idx);
          if (fAt <= 1e-4) continue;
          const localOverlapScale = Math.min(1, Math.sqrt(Math.max(0.025, localAvgGap / 0.004)));
          const pan = clamp((-0.25 + u * 0.95) * spread, -0.9, 0.9);
          const fCard = clamp(
            sleeve.snapLoHz * Math.pow(sleeve.snapHiHz / sleeve.snapLoHz, 0.35 + rngMain.nextFloat() * 0.65) * stiffPitch * (0.9 + u * 0.22),
            650,
            nyquist,
          );
          const tauCard = clamp(sleeve.snapTauMs * 0.00085 * stiffDecay * (0.7 + rngMain.nextFloat() * 0.5), 0.00045, 0.004);
          const vel = (0.72 + 0.42 * Math.sin(Math.PI * clamp(u, 0.05, 0.95))) * fAt;
          stampCardSnap(idx, fCard, tauCard, norm * localOverlapScale * vel, pan, 0.92);
        }
      }
    } else if (action === "overhand") {
      // オーバーハンド／ヒンズーシャッフル専用アクション（手中で束を擦る→引き抜く→紙束へ柔らかく落とす。速度アニメ＆cards連続追従・各束音色差付き）
      if (maxForce > 1e-4) {
        const packetCount = Math.min(cards, clamp(Math.round(2 + Math.sqrt(cards) * 0.62), 2, 9));
        const autoDur = clamp((packetCount * 0.125) / Math.pow(spd0, 0.82), 0.08, durSec * 0.86);
        const activeDur = safeSpan(spanParam > 0 ? spanParam : autoDur, 0.86);

        // 速度積分ベース＋人間味ある不規則間隔（通常尺は従来タイミングを完全維持、極短尺・急加速圧縮時のみ overhandSpan 正規化＋局所重畳密度正規化で飽和ゼロ！）
        const rawStarts = buildCycleTimes(packetCount + 1, activeDur, "linear", 0);
        const isCompressed = rawStarts[packetCount - 1]! >= activeDur - 0.004 || activeDur / packetCount < 0.045;
        const overhandSpan = isCompressed ? Math.max(0.002, activeDur - 0.003) : activeDur;
        const warpedStarts = isCompressed ? buildCycleTimes(packetCount + 1, overhandSpan, "linear", 0) : rawStarts;
        const thicknessScale = clamp(0.84 + Math.pow(cards / 40, 0.78) * 0.32, 0.82, 1.65);

        for (let pIdx = 0; pIdx < packetCount; pIdx++) {
          const baseStart = warpedStarts[pIdx]!;
          const baseEnd = warpedStarts[pIdx + 1]!;
          const rawSegDur = Math.max(0.0005, baseEnd - baseStart);
          const prevSegDur = pIdx > 0 ? Math.max(0.0005, baseStart - warpedStarts[pIdx - 1]!) : rawSegDur;
          const segDur = Math.max(0.004, rawSegDur);
          const u = packetCount > 1 ? pIdx / (packetCount - 1) : 0;
          const jitterSec =
            pIdx === 0
              ? 0
              : isCompressed && pIdx === packetCount - 1
                ? 0
                : rngMain.nextBipolar() * (isCompressed ? Math.min(prevSegDur, rawSegDur) : segDur) * 0.14;
          const pStartSec = clamp(baseStart + jitterSec, 0, Math.max(0.001, activeDur - 0.003));
          const pStart = Math.round(pStartSec * sr);
          const fAt = forceAt(pStart);
          if (fAt <= 1e-4) continue;
          // 通常間隔（>=45ms）では 1.0 無変更、極短尺・急加速圧縮時のみ物理密度正規化でクリップ防止
          const packetOverlapScale = Math.min(1, Math.sqrt(Math.max(0.06, rawSegDur / 0.045)));
          const pForce = fAt * packetOverlapScale * (1.06 - u * 0.22) * (0.84 + rngMain.nextFloat() * 0.28);
          const pan = clamp(((pIdx % 2 === 0 ? -1 : 1) * 0.28 + rngMain.nextBipolar() * 0.16) * spread, -0.85, 0.85);
          // 束ごとの厚み・角度差による音色バリエーション（全束が同じ音にならない！）
          const packetTilt = (0.88 + u * 0.18 + rngMain.nextBipolar() * 0.09) / Math.pow(thicknessScale, 0.18);

          // Step 1: 束先端の鋭いエッジ接触＋束間の軽快な擦過「シャッ」（実録 overhand の二相構造）
          stampCardSnap(
            pStart,
            clamp((sleeve.snapLoHz * 0.72 + sleeve.snapHiHz * 0.35) * stiffPitch * packetTilt, 650, nyquist),
            sleeve.snapTauMs * 0.00072 * stiffDecay,
            0.54 * pForce,
            pan,
            1.08,
          );
          const rubDurSec = clamp(segDur * 0.44, Math.min(0.003, segDur * 0.45), Math.min(0.068, activeDur * 0.4));
          addFrictionBed(
            pStart,
            Math.max(10, Math.round(rubDurSec * sr)),
            0.84,
            false,
            pan - spread * 0.18,
            pan + spread * 0.18,
            "slide",
            false,
            0,
            pForce,
          );

          // Step 2: 引き抜き離脱エッジ（cards に連続追従する枚数＆厚み）
          const dropIdx = Math.min(targetLen - 4, pStart + Math.round(rubDurSec * 0.72 * sr));
          const subCards = Math.max(1, Math.min(9, Math.round(1 + (cards / packetCount) * 0.48)));
          const subNorm = (0.72 * pForce) / Math.sqrt(Math.max(1, subCards * 0.55));
          for (let sc = 0; sc < subCards; sc++) {
            const scIdx = dropIdx + msToSamples(sc * (1.4 + rngMain.nextFloat() * 2.1), 1);
            if (!isLoop && scIdx >= targetLen - 3) break;
            const fEdge = clamp(
              sleeve.snapLoHz * Math.pow(sleeve.snapHiHz / sleeve.snapLoHz, rngMain.nextFloat()) * stiffPitch * packetTilt,
              520,
              nyquist,
            );
            stampCardSnap(
              scIdx,
              fEdge,
              sleeve.snapTauMs * 0.00095 * stiffDecay * thicknessScale,
              subNorm * (0.7 + rngMain.nextFloat() * 0.5),
              clamp(pan + rngMain.nextBipolar() * spread * 0.2, -0.9, 0.9),
              0.92,
            );
          }

          // Step 3: 手のひら＆下の紙束への柔らかな接触（700〜1650Hz 中心、盤面低域キックなし！）
          if (durSec >= 0.03) {
            stampCardBend(
              dropIdx + msToSamples(1.8, 2),
              clamp(0.02 * thicknessScale, 0.012, 0.032),
              1180 * stiffPitch * packetTilt,
              620 * stiffPitch * packetTilt,
              0.74 * pForce,
              pan,
            );
            stampSurfaceImpact(dropIdx + msToSamples(1.5, 2), pForce * 0.5, pan, thicknessScale, 0.18);
          }
        }
      }
    } else if (action === "tap_stack") {
      const triggers = collectTriggers(0.095);
      const edgeCount = Math.max(1, Math.min(40, Math.round(1 + Math.sqrt(cards) * 2.8)));
      const massScale = clamp(0.95 + Math.pow(cards / 40, 0.58) * 0.85, 0.95, 2.65);

      for (let tIdx = 0; tIdx < triggers.length; tIdx++) {
        const trig = triggers[tIdx]!;
        const base = trig.idx;
        const f = trig.strength;
        const spdAt = speedAt(base);
        const aligned = tIdx > 0;
        const dispersionSec = (aligned ? 0.006 : 0.017) / Math.pow(spdAt, 0.25);
        const bodyMul = aligned ? 0.62 : 0.78;
        const hiTilt = aligned ? 1.14 : 0.95;

        // 1) 打撃直前の側面擦れ（base から逆向き走査し直前の force=0 ギャップを絶対に跨がない因果ガード＋forceOverride）
        const rubLen = msToSamples(aligned ? 14 : 22, 16);
        const minRubStart = base >= rubLen ? base - Math.round(rubLen * 0.55) : base;
        let rubStart = minRubStart;
        if (!forceStream.isConstant && minRubStart < base) {
          rubStart = base;
          while (rubStart > minRubStart && forceAt(rubStart - 1) > 1e-4) {
            rubStart--;
          }
        }
        addFrictionBed(rubStart, rubLen, 0.52, false, 0, 0, "bell", false, 0, f);

        // 2) 束の締まった盤面着地
        stampSurfaceImpact(base, f * 0.95, rngMain.nextBipolar() * spread * 0.12, massScale, bodyMul);

        // 3) カード束エッジのマイクロクラスター
        const edgeNorm = (0.86 * f) / Math.sqrt(Math.max(1.5, edgeCount * 0.42));
        for (let e = 0; e < edgeCount; e++) {
          const u = e === 0 ? 0 : Math.pow(rngMain.nextFloat(), aligned ? 1.9 : 1.35);
          const idx = base + Math.round(u * dispersionSec * sr);
          const fEdge = clamp(
            sleeve.snapLoHz * Math.pow(sleeve.snapHiHz / sleeve.snapLoHz, rngMain.nextFloat()) * stiffPitch * hiTilt,
            520,
            nyquist,
          );
          const tauEdge = clamp(
            sleeve.snapTauMs * 0.00078 * stiffDecay * (0.6 + rngMain.nextFloat() * 0.65),
            0.00042,
            0.0038,
          );
          stampCardSnap(
            idx,
            fEdge,
            tauEdge,
            edgeNorm * (0.62 + rngMain.nextFloat() * 0.68) * (1 - u * 0.4),
            rngMain.nextBipolar() * spread * (aligned ? 0.2 : 0.34),
            aligned ? 1.12 : 0.92,
          );
        }
      }
    } else if (action === "flick") {
      const triggers = collectTriggers(0.075);
      for (const trig of triggers) {
        const base = trig.idx;
        const f = trig.strength;
        const spdAt = speedAt(base);
        const prepMs = clamp(4.5 / Math.pow(spdAt, 0.45), 1.8, 9.0);

        // 1) 指腹から弾ける直前の極短しなり擦れ（forceOverride で短パルス追従＆二重乗算回避）
        addFrictionBed(base, msToSamples(prepMs * 2.2, 12), 0.5, false, -spread * 0.15, 0, "bell", false, 0, f);

        // 2) 鋭い弾性座屈スナップ（パチンッ！）
        const snapIdx = base + msToSamples(prepMs, 3);
        const fMain = clamp((sleeve.snapLoHz * 0.32 + sleeve.snapHiHz * 0.72) * stiffPitch * clamp(0.85 + spdAt * 0.18, 0.75, 1.25), 950, nyquist);
        stampCardSnap(snapIdx, fMain, sleeve.snapTauMs * 0.00125 * stiffDecay, 1.32 * f, rngMain.nextBipolar() * spread * 0.2, 1.4);

        // 3) カード板の曲げ戻り振動（380〜950Hz 下降ピッチ胴鳴り）
        stampCardBend(
          snapIdx + msToSamples(1.2, 2),
          clamp(0.028 * stiffDecay, 0.015, 0.045),
          sleeve.bendHz * stiffPitch * 1.35,
          sleeve.bendHz * stiffPitch * 0.75,
          0.92 * f,
          rngMain.nextBipolar() * spread * 0.16,
        );

        // 4) 空気切り飛翔尾（着地へ滑らかに繋がる 58ms）
        stampAirWhoosh(
          snapIdx,
          clamp(0.058 / Math.pow(spdAt, 0.2), 0.032, 0.08),
          1650 * stiffPitch,
          560 * stiffPitch,
          0.38 * f,
          0,
          spread * 0.28,
        );
      }
    }

      return work;
    };

    // 出力整形（DC 除去＋極短アタック保護 0.15ms。ループ時は周期ごとの制御信号一致なら 1 周期複製、異なれば各周期独立評価→連続 DC 除去＋SR 非依存境界ブリッジ）
    // 低サンプルレート（<32kHz）時の 4x True Peak ISP 超過を防ぐ出力天井（44.1/48/96kHz では厳密に 1.0 無変更）
    const srCeiling = sr < 32000 ? clamp(0.62 + ((sr - 8000) / 24000) * 0.34, 0.62, 0.96) : 1.0;
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    if (isLoop) {
      const numCycles = Math.max(1, Math.ceil(total / targetLen));
      let cyclesIdentical = true;
      if (!forceStream.isConstant || !speedStream.isConstant) {
        for (let c = 1; c < numCycles && cyclesIdentical; c++) {
          const off = c * targetLen;
          const n = Math.min(targetLen, total - off);
          for (let i = 0; i < n; i++) {
            if (
              forceStream.at(i) !== forceStream.at(off + i) ||
              speedStream.at(i) !== speedStream.at(off + i)
            ) {
              cyclesIdentical = false;
              break;
            }
          }
        }
      }
      let tiled: StereoBuffer;
      if (cyclesIdentical) {
        tiled = tileCycleToBuffer(renderOneCycle(0), total);
      } else {
        tiled = createStereoBuffer(total);
        for (let c = 0; c < numCycles; c++) {
          const off = c * targetLen;
          const n = Math.min(targetLen, total - off);
          const cyc = renderOneCycle(off);
          tiled.left.set(cyc.left.subarray(0, n), off);
          tiled.right.set(cyc.right.subarray(0, n), off);
        }
      }
      for (let i = 0; i < total; i++) {
        const g = dbToGain(gainStream.at(i)) * srCeiling;
        tiled.left[i] = Math.tanh(dcL.processSample(tiled.left[i]!) * 1.22) * g;
        tiled.right[i] = Math.tanh(dcR.processSample(tiled.right[i]!) * 1.22) * g;
      }
      const cycleStart = total - targetLen;
      const bridge = Math.min(msToSamples(0.16, 4), Math.floor(targetLen * 0.25));
      if (cycleStart >= 0 && bridge >= 2) {
        const targetL = tiled.left[cycleStart]!;
        const targetR = tiled.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          tiled.left[di] = tiled.left[di]! * (1 - u) + targetL * u;
          tiled.right[di] = tiled.right[di]! * (1 - u) + targetR * u;
        }
      }
      return tiled;
    }

    const work = renderOneCycle(0);
    const atkRamp = Math.min(targetLen, msToSamples(0.15, 4));
    // 全非ループ出力の末尾 2.2ms に極短安全テーパーを付与（40ms 境界含む全尺で終端振幅 0.000 を保証、通常尺の可聴部には無影響）
    const tailFade = Math.min(Math.floor(targetLen * 0.18), msToSamples(2.2, 6));
    for (let i = 0; i < targetLen; i++) {
      const g = dbToGain(gainStream.at(i)) * srCeiling;
      const ramp = atkRamp > 0 && i < atkRamp ? i / atkRamp : 1;
      const tail = tailFade > 0 && i >= targetLen - tailFade ? (targetLen - 1 - i) / tailFade : 1;
      work.left[i] = Math.tanh(dcL.processSample(work.left[i]!) * 1.22) * g * ramp * tail;
      work.right[i] = Math.tanh(dcR.processSample(work.right[i]!) * 1.22) * g * ramp * tail;
    }
    return work;
  },
});
