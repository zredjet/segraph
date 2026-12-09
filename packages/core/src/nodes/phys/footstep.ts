// phys.footstep — 歩容力学（踵噛み込み『ザッ！』→荷重移動ジャム砂利『ジャリッ！』→蹴り出し剪断→遅れて転がる小石）＋8 路面・5 靴種・5 動作のリアル足音物理モデル。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface SurfaceSpec {
  readonly thudHz: number;
  readonly thudDecay: number;
  readonly thudLevel: number;
  readonly biteCount: number;
  readonly biteStartHz: number;
  readonly biteEndHz: number;
  readonly biteLevel: number;
  readonly microCount: number;
  readonly microFreqLo: number;
  readonly microFreqHi: number;
  readonly microTauMs: number;
  readonly microLevel: number;
  readonly shearHzLo: number;
  readonly shearHzHi: number;
  readonly shearQ: number;
  readonly shearLevel: number;
  readonly gritLoHz: number;
  readonly gritHiHz: number;
  readonly gritLpHz: number;
  readonly gritLevel: number;
  readonly gritDensity: number;
  readonly strayCount: number;
  readonly strayFreqLo: number;
  readonly strayFreqHi: number;
  readonly modalFreqs: readonly number[];
  readonly modalDecay: number;
  readonly modalLevel: number;
  readonly wetSquelch: boolean;
  readonly splashBubbles: boolean;
  readonly snowSqueak: boolean;
}

const SURFACE_SPECS: Readonly<Record<string, SurfaceSpec>> = {
  gravel: {
    thudHz: 168, thudDecay: 0.028, thudLevel: 0.62,
    biteCount: 28, biteStartHz: 3900, biteEndHz: 1150, biteLevel: 1.45,
    microCount: 230, microFreqLo: 720, microFreqHi: 5800, microTauMs: 1.45, microLevel: 1.25,
    shearHzLo: 950, shearHzHi: 3800, shearQ: 0.88, shearLevel: 0.92,
    gritLoHz: 780, gritHiHz: 3300, gritLpHz: 7600, gritLevel: 0.72, gritDensity: 0.14,
    strayCount: 12, strayFreqLo: 1100, strayFreqHi: 5200,
    modalFreqs: [], modalDecay: 0.015, modalLevel: 0,
    wetSquelch: false, splashBubbles: false, snowSqueak: false,
  },
  grass: {
    thudHz: 125, thudDecay: 0.032, thudLevel: 0.54,
    biteCount: 12, biteStartHz: 3400, biteEndHz: 1600, biteLevel: 0.58,
    microCount: 115, microFreqLo: 1400, microFreqHi: 7800, microTauMs: 1.65, microLevel: 0.55,
    shearHzLo: 1800, shearHzHi: 6800, shearQ: 0.72, shearLevel: 1.05,
    gritLoHz: 1600, gritHiHz: 5600, gritLpHz: 8800, gritLevel: 0.52, gritDensity: 0.08,
    strayCount: 4, strayFreqLo: 2200, strayFreqHi: 6800,
    modalFreqs: [], modalDecay: 0.015, modalLevel: 0,
    wetSquelch: false, splashBubbles: false, snowSqueak: false,
  },
  wood: {
    thudHz: 148, thudDecay: 0.034, thudLevel: 0.82,
    biteCount: 6, biteStartHz: 1900, biteEndHz: 850, biteLevel: 0.36,
    microCount: 40, microFreqLo: 620, microFreqHi: 3400, microTauMs: 1.35, microLevel: 0.36,
    shearHzLo: 950, shearHzHi: 2900, shearQ: 1.1, shearLevel: 0.34,
    gritLoHz: 820, gritHiHz: 3100, gritLpHz: 6400, gritLevel: 0.22, gritDensity: 0.05,
    strayCount: 2, strayFreqLo: 850, strayFreqHi: 2400,
    modalFreqs: [142, 268, 495, 840], modalDecay: 0.042, modalLevel: 0.45,
    wetSquelch: false, splashBubbles: false, snowSqueak: false,
  },
  stone: {
    thudHz: 195, thudDecay: 0.022, thudLevel: 0.86,
    biteCount: 10, biteStartHz: 3400, biteEndHz: 1500, biteLevel: 0.62,
    microCount: 72, microFreqLo: 1100, microFreqHi: 6800, microTauMs: 0.85, microLevel: 0.78,
    shearHzLo: 1500, shearHzHi: 5200, shearQ: 0.95, shearLevel: 0.44,
    gritLoHz: 1200, gritHiHz: 4800, gritLpHz: 8200, gritLevel: 0.38, gritDensity: 0.09,
    strayCount: 3, strayFreqLo: 1800, strayFreqHi: 5800,
    modalFreqs: [460, 1080, 2120], modalDecay: 0.014, modalLevel: 0.24,
    wetSquelch: false, splashBubbles: false, snowSqueak: false,
  },
  metal: {
    thudHz: 180, thudDecay: 0.024, thudLevel: 0.65,
    biteCount: 8, biteStartHz: 3600, biteEndHz: 1900, biteLevel: 0.48,
    microCount: 45, microFreqLo: 1600, microFreqHi: 8200, microTauMs: 0.95, microLevel: 0.62,
    shearHzLo: 1900, shearHzHi: 6400, shearQ: 1.35, shearLevel: 0.34,
    gritLoHz: 1500, gritHiHz: 5400, gritLpHz: 9200, gritLevel: 0.2, gritDensity: 0.05,
    strayCount: 2, strayFreqLo: 2200, strayFreqHi: 6800,
    modalFreqs: [295, 678, 1340, 2390, 3820], modalDecay: 0.125, modalLevel: 0.65,
    wetSquelch: false, splashBubbles: false, snowSqueak: false,
  },
  snow: {
    thudHz: 125, thudDecay: 0.032, thudLevel: 0.5,
    biteCount: 24, biteStartHz: 2900, biteEndHz: 980, biteLevel: 1.25,
    microCount: 240, microFreqLo: 950, microFreqHi: 5800, microTauMs: 1.6, microLevel: 1.12,
    shearHzLo: 1200, shearHzHi: 3800, shearQ: 1.45, shearLevel: 0.96,
    gritLoHz: 1100, gritHiHz: 4200, gritLpHz: 7200, gritLevel: 0.68, gritDensity: 0.12,
    strayCount: 5, strayFreqLo: 1200, strayFreqHi: 4200,
    modalFreqs: [], modalDecay: 0.015, modalLevel: 0,
    wetSquelch: false, splashBubbles: false, snowSqueak: true,
  },
  water: {
    thudHz: 135, thudDecay: 0.032, thudLevel: 0.48,
    biteCount: 10, biteStartHz: 2600, biteEndHz: 900, biteLevel: 0.55,
    microCount: 150, microFreqLo: 950, microFreqHi: 7200, microTauMs: 2.0, microLevel: 0.78,
    shearHzLo: 1400, shearHzHi: 6200, shearQ: 0.65, shearLevel: 1.02,
    gritLoHz: 1050, gritHiHz: 5200, gritLpHz: 9400, gritLevel: 0.48, gritDensity: 0.08,
    strayCount: 8, strayFreqLo: 700, strayFreqHi: 3200,
    modalFreqs: [], modalDecay: 0.02, modalLevel: 0,
    wetSquelch: false, splashBubbles: true, snowSqueak: false,
  },
  mud: {
    thudHz: 110, thudDecay: 0.04, thudLevel: 0.65,
    biteCount: 8, biteStartHz: 1400, biteEndHz: 480, biteLevel: 0.52,
    microCount: 95, microFreqLo: 360, microFreqHi: 2400, microTauMs: 2.3, microLevel: 0.68,
    shearHzLo: 420, shearHzHi: 1850, shearQ: 2.2, shearLevel: 1.02,
    gritLoHz: 520, gritHiHz: 2100, gritLpHz: 5200, gritLevel: 0.36, gritDensity: 0.06,
    strayCount: 6, strayFreqLo: 280, strayFreqHi: 1400,
    modalFreqs: [], modalDecay: 0.02, modalLevel: 0,
    wetSquelch: true, splashBubbles: true, snowSqueak: false,
  },
};

interface ShoeSpec {
  readonly thudMult: number;
  readonly clickMult: number;
  readonly scuffMult: number;
  readonly brightMult: number;
  readonly armorClink: boolean;
  readonly clawClicks: boolean;
}

const SHOE_SPECS: Readonly<Record<string, ShoeSpec>> = {
  boot: { thudMult: 1.0, clickMult: 1.0, scuffMult: 1.0, brightMult: 1.0, armorClink: false, clawClicks: false },
  sneaker: { thudMult: 0.82, clickMult: 0.72, scuffMult: 1.08, brightMult: 0.88, armorClink: false, clawClicks: false },
  barefoot: { thudMult: 0.65, clickMult: 0.48, scuffMult: 0.82, brightMult: 0.72, armorClink: false, clawClicks: false },
  armor: { thudMult: 1.25, clickMult: 1.3, scuffMult: 1.15, brightMult: 1.18, armorClink: true, clawClicks: false },
  claw: { thudMult: 0.78, clickMult: 1.35, scuffMult: 1.1, brightMult: 1.25, armorClink: false, clawClicks: true },
};

/** 1 粒の完全無音程・角張り硬質クリック（低 Q フィルタ広帯域衝撃で本物の石・砂・雪の衝突質感を刻む）。 */
function stampMicroGrain(
  outL: Float64Array,
  outR: Float64Array,
  startIdx: number,
  sr: number,
  freqHz: number,
  tauSec: number,
  amp: number,
  panL: number,
  panR: number,
  rng: Prng,
  qVal = 1.5,
): void {
  const len = Math.min(outL.length - startIdx, Math.max(10, Math.round(tauSec * 4.6 * sr)));
  if (startIdx < 0 || len <= 2) return;
  const bp = new ZdfSvf();
  bp.setParams("bandpass", clamp(freqHz, 180, sr * 0.44), qVal, 0, sr);
  const invTau = 1 / Math.max(1, tauSec * sr);
  const snapWeight = 0.72 + rng.nextFloat() * 0.55;
  const polarity = rng.nextFloat() < 0.5 ? 1 : -1;

  for (let k = 0; k < len; k++) {
    const env = (k < 2 ? (k + 1) * 0.5 : 1) * Math.exp(-k * invTau);
    const n = rng.nextBipolar();
    const shock = k < 3 ? (polarity * (1 - k * 0.3) * 0.68 + n * 0.52) * snapWeight : 0;
    const filtered = bp.processSample(shock * 1.55 + n * (0.38 + env * 0.95)) * env * 1.45;
    const val = (shock * 0.35 + filtered) * amp;
    const idx = startIdx + k;
    outL[idx] = outL[idx]! + val * panL;
    outR[idx] = outR[idx]! + val * panR;
  }
}

export default defineNode({
  type: "phys.footstep",
  summary: "広帯域地面衝撃・着地瞬間の石噛み込み『ザリッ！』咬合アバランチ・中域剪断・細かい砂利雑音・転がり小石＋8 路面／5 靴種／5 動作のリアル足音物理モデル",
  inputs: {},
  params: {
    surface: p.enum({
      values: ["gravel", "grass", "wood", "stone", "metal", "snow", "water", "mud"],
      default: "gravel",
      doc: "路面材質（gravel=砂利, grass=草地, wood=木床, stone=石畳, metal=鉄板, snow=雪, water=水溜り, mud=ぬかるみ）",
    }),
    shoe: p.enum({
      values: ["boot", "sneaker", "barefoot", "armor", "claw"],
      default: "boot",
      doc: "履物・足裏タイプ（boot=革ブーツ, sneaker=運動靴, barefoot=裸足, armor=鉄鎧ブーツ, claw=獣爪）",
    }),
    action: p.enum({
      values: ["walk", "run", "sneak", "stomp", "scuff"],
      default: "walk",
      doc: "歩容動作（walk=歩行, run=駆け足, sneak=忍び足, stomp=踏みつけ, scuff=引きずり・急停止）",
    }),
    weight: p.number({
      default: 0.65,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.0,
      animatable: false,
      doc: "体重・足音の重さ（小さいほど軽快、大きいほど重心が低く沈む）",
    }),
    pace: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.5,
      hardMin: 0.2,
      hardMax: 5.0,
      animatable: false,
      doc: "歩行テンポ（踵→つま先の時間間隔。大きいほど速足・タイト）",
    }),
    scuff: p.number({
      default: 0.42,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "踏み締め・擦り足・転がり小石の豊かさ",
    }),
    grit: p.number({
      default: 0.78,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "踏み込み瞬間のザリッ噛み込み＆細かい砂利擦過雑音の豊かさ",
    }),
    steps: p.int({
      default: 1,
      min: 1,
      max: 8,
      hardMin: 1,
      hardMax: 16,
      doc: "1 ファイル内に生成する歩数（1=単発、2〜8=連続歩行）",
    }),
    spread: p.number({
      default: 0.3,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "飛び散る粒と左右足のステレオ広がり",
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
    surface: "gravel",
    shoe: "boot",
    action: "walk",
    weight: 0.7,
    pace: 1.1,
    scuff: 0.5,
    grit: 0.85,
    steps: 2,
    seed: 14,
  },
  process(ctx) {
    const surface = ctx.enum("surface");
    const shoeName = ctx.enum("shoe");
    const action = ctx.enum("action");
    const spec = SURFACE_SPECS[surface] ?? SURFACE_SPECS.gravel!;
    const shoe = SHOE_SPECS[shoeName] ?? SHOE_SPECS.boot!;
    const weight = clamp(ctx.number("weight").first(), 0.05, 2.0);
    const pace = clamp(ctx.number("pace").first(), 0.2, 5.0);
    const scuffAmt = clamp(ctx.number("scuff").first(), 0, 1.5);
    const gritAmt = clamp(ctx.number("grit").first(), 0, 2.0);
    const steps = clamp(ctx.int("steps"), 1, 16);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const tau = Math.PI * 2;

    const actionPace = action === "run" ? pace * 1.45 : action === "sneak" ? pace * 0.75 : action === "stomp" ? pace * 1.25 : pace;
    const actionWeight = action === "stomp" ? weight * 1.45 : action === "sneak" ? weight * 0.52 : action === "run" ? weight * 1.12 : weight;
    const actionScuff = action === "scuff" ? clamp(scuffAmt * 1.7 + 0.35, 0, 1.8) : action === "sneak" ? scuffAmt * 0.7 : scuffAmt;
    const durScale = action === "scuff" ? 1.45 : action === "run" ? 0.72 : action === "stomp" ? 0.85 : 1.0;

    const pitchScale = clamp(Math.pow(0.7 / Math.max(0.15, actionWeight), 0.28), 0.62, 1.5);
    const stepInterval = steps > 1 ? Math.min(0.62 / actionPace, (ctx.duration * 0.82) / steps) : 0;

    for (let st = 0; st < steps; st++) {
      const rng = new Prng(seedMix(seed, (st + 1) * 6151));
      const baseStartSec = st === 0 ? 0 : st * stepInterval + rng.nextBipolar() * 0.016;
      const startSample = Math.max(0, Math.round(baseStartSec * sr));
      if (startSample >= total) break;

      const stepPan = steps > 1 ? (st % 2 === 0 ? -1 : 1) * 0.16 * spread : 0;
      const [footL, footR] = panGains(stepPan);
      const stepWeight = actionWeight * (0.88 + rng.nextFloat() * 0.24);
      const stepPitch = pitchScale * (0.92 + rng.nextFloat() * 0.16);

      // 1) 非音程・広帯域の踵接地＆つま先接地ショック（中低域の地面圧密質量感）
      const toeOffsetSec = ((0.056 + rng.nextFloat() * 0.022) / actionPace) * durScale;
      const subHits: { offsetSec: number; amp: number; fMult: number; isHeel: boolean }[] = action === "stomp"
        ? [{ offsetSec: 0, amp: 1.32, fMult: 0.9, isHeel: true }]
        : [
            { offsetSec: 0, amp: 0.96, fMult: 1.0, isHeel: true },
            { offsetSec: toeOffsetSec, amp: 0.82, fMult: 1.18, isHeel: false },
          ];

      for (const sh of subHits) {
        const s0 = startSample + Math.round(sh.offsetSec * sr);
        const thudLen = Math.min(total - s0, Math.round(spec.thudDecay * 5.8 * sr));
        if (thudLen > 6) {
          const lp = new ZdfSvf();
          const bpCompact = new ZdfSvf();
          const bpSlap = new ZdfSvf();
          const cutHz = clamp(spec.thudHz * stepPitch * sh.fMult, 65, 420);
          lp.setParams("lowpass", cutHz, 0.72, 0, sr);
          bpCompact.setParams("bandpass", clamp(cutHz * 2.4, 240, 1200), 1.05, 0, sr);
          bpSlap.setParams("bandpass", clamp(cutHz * 4.5 * shoe.brightMult, 360, 2800), 1.0, 0, sr);

          const thudGain = spec.thudLevel * shoe.thudMult * sh.amp * (0.55 + stepWeight * 0.45);
          const slapGain = 0.42 * shoe.clickMult * sh.amp;
          const decSamp = Math.max(36, spec.thudDecay * (0.85 + stepWeight * 0.24) * sr);

          for (let k = 0; k < thudLen; k++) {
            const env = (k < 8 ? (k + 1) / 8 : 1) * Math.exp(-k / decSamp);
            const slapEnv = Math.exp(-k / Math.max(14, 0.0055 * sr));
            const rawN = rng.nextBipolar();
            const pressureBump = k < 104 ? Math.sin((k / 104) * Math.PI) * 0.3 : 0;
            const body = (lp.processSample(rawN * 2.5 + pressureBump) * env * thudGain) +
              (bpCompact.processSample(rawN * 2.1) * env * thudGain * 0.48) +
              (bpSlap.processSample(rawN) * slapEnv * slapGain);
            const idx = s0 + k;
            out.left[idx] = out.left[idx]! + body * footL;
            out.right[idx] = out.right[idx]! + body * footR;
          }
        }

        // 1.5) 踏んだ瞬間の「ザリッ！／ジャリッ！」ジャム砂利噛み込み波（踵 0〜42ms ＆ つま先 0〜55ms）
        // 噛み合った数十個の角張り石が一斉にズレながら圧密ロックする下降スウィープ咬合ラチェット！
        if (spec.biteCount > 0 && spec.biteLevel > 0.01) {
          const biteSpanSec = ((sh.isHeel ? 0.04 : 0.062) / actionPace) * durScale;
          const biteNum = Math.max(4, Math.round(spec.biteCount * (sh.isHeel ? 0.8 : 1.05) * (0.55 + gritAmt * 0.55)));
          const biteNorm = (spec.biteLevel * shoe.clickMult * sh.amp * 0.74) / Math.sqrt(Math.max(8, biteNum * 0.28));

          // (a) 下降スウィープ型の角張り石噛み込み連続クリック列（3.9kHz → 1.15kHz へ締まる「ザ-リ-ッ！」）
          for (let b = 0; b < biteNum; b++) {
            const u = b === 0 ? 0 : Math.pow(b / biteNum, 1.18);
            const jitter = b === 0 ? 0 : rng.nextBipolar() * 0.0022;
            const bIdx = s0 + Math.max(0, Math.round((u * biteSpanSec + jitter) * sr));
            if (bIdx >= total - 10) continue;

            // 石が締まり込むほど中心周波数が下がる（これが耳に「ザリッ！」と聞こえる物理子音）
            const sweepHz = spec.biteStartHz * Math.pow(spec.biteEndHz / spec.biteStartHz, u);
            const fHz = clamp(sweepHz * (0.76 + rng.nextFloat() * 0.52) * shoe.brightMult, 380, nyquist);
            const bTau = clamp((0.0009 + u * 0.0022) * (0.65 + rng.nextFloat() * 0.7), 0.0005, 0.0055);
            // 粗大な stick-slip 咬合パルス（数粒ごとに強い「ガリッ！」スパイクが立つ）
            const ratchet = b % 3 === 0 ? 1.48 : 0.62 + rng.nextFloat() * 0.65;
            const [bpL, bpR] = panGains(clamp(stepPan + rng.nextBipolar() * spread * 0.65, -1, 1));
            stampMicroGrain(out.left, out.right, bIdx, sr, fHz, bTau, biteNorm * ratchet, bpL, bpR, rng, 1.85);
          }

          // (b) 咬合圧密の粗大 stick-slip ジャグ摩擦バースト（高域ヒスではなく 900Hz〜3.4kHz の乾いた噛み込み擦れ）
          const biteLen = Math.min(total - s0, Math.round(biteSpanSec * 1.25 * sr));
          if (biteLen > 24) {
            const bpBite1 = new ZdfSvf();
            const bpBite2 = new ZdfSvf();
            let ratchetHold = 0.8;
            let holdCounter = 0;
            const biteGain = spec.biteLevel * sh.amp * (0.45 + gritAmt * 0.45) * 0.56;

            for (let k = 0; k < biteLen; k++) {
              const u = k / biteLen;
              if (k % 16 === 0) {
                const f1 = clamp((spec.biteStartHz * 0.55) * Math.pow(spec.biteEndHz / spec.biteStartHz, u), 450, 4200);
                const f2 = clamp(f1 * 1.95, 900, 6200);
                bpBite1.setParams("bandpass", f1, 1.35, 0, sr);
                bpBite2.setParams("bandpass", f2, 1.2, 0, sr);
              }
              // 35〜95Hz 相当の荒い石噛み込みジャグ変調（階段状ラチェットで「ザ・リ・リ・ッ」の歯切れを生む）
              if (holdCounter <= 0) {
                ratchetHold = 0.22 + Math.pow(rng.nextFloat(), 1.35) * 1.75;
                holdCounter = Math.round(sr * (0.0025 + rng.nextFloat() * 0.0085));
              }
              holdCounter--;

              const env = (k < 6 ? (k + 1) / 6 : 1) * Math.sin(Math.min(1, u) * Math.PI) ** 0.72 * (1.2 - 0.45 * u);
              const n = rng.nextBipolar();
              const rawSpike = rng.nextFloat() < 0.08 ? rng.nextBipolar() * 2.2 : 0;
              const v = (bpBite1.processSample(n + rawSpike) * 1.25 + bpBite2.processSample(n + rawSpike) * 0.85) * env * ratchetHold * biteGain;
              const idx = s0 + k;
              out.left[idx] = out.left[idx]! + v * footL;
              out.right[idx] = out.right[idx]! + v * footR;
            }
          }
        }

        // 木床・石畳・鉄板の固有床面共鳴
        if (spec.modalLevel > 0 && spec.modalFreqs.length > 0) {
          const mLen = Math.min(total - s0, Math.round(spec.modalDecay * 5 * sr));
          if (surface === "metal") {
            for (let m = 0; m < spec.modalFreqs.length; m++) {
              const mf = clamp(spec.modalFreqs[m]! * stepPitch * (0.95 + rng.nextFloat() * 0.1), 65, nyquist);
              const mTau = spec.modalDecay / (1 + m * 0.45);
              const mAmp = (spec.modalLevel * sh.amp * 0.36) / (1 + m * 0.48);
              const [mpL, mpR] = panGains(clamp(stepPan + rng.nextBipolar() * 0.3 * spread, -1, 1));
              const wStep = (tau * mf) / sr;
              for (let k = 0; k < mLen; k++) {
                const t = k / sr;
                const env = (k < 10 ? k / 10 : 1) * Math.exp(-t / mTau);
                const val = Math.sin(wStep * k) * env * mAmp;
                const idx = s0 + k;
                out.left[idx] = out.left[idx]! + val * mpL;
                out.right[idx] = out.right[idx]! + val * mpR;
              }
            }
          } else if (mLen > 8) {
            const bp1 = new ZdfSvf();
            const bp2 = new ZdfSvf();
            bp1.setParams("bandpass", clamp(spec.modalFreqs[0]! * stepPitch, 75, 1800), 1.65, 0, sr);
            bp2.setParams("bandpass", clamp(spec.modalFreqs[1]! * stepPitch, 140, 3200), 1.55, 0, sr);
            const mTauSamp = Math.max(24, spec.modalDecay * sr);
            const mAmp = spec.modalLevel * sh.amp * 0.65;
            for (let k = 0; k < mLen; k++) {
              const env = (k < 6 ? (k + 1) / 6 : 1) * Math.exp(-k / mTauSamp) * mAmp;
              const n = rng.nextBipolar();
              const val = (bp1.processSample(n) * 0.9 + bp2.processSample(n) * 0.6) * env;
              const idx = s0 + k;
              out.left[idx] = out.left[idx]! + val * footL;
              out.right[idx] = out.right[idx]! + val * footR;
            }
          }
        }
      }

      // 2) 高密度マイクロ接触アバランチ（中〜中高域重心の角張り石粒・雪結晶・破片衝突クラスター）
      const rollSpanSec = ((0.145 + 0.05 * actionScuff) / actionPace) * durScale;
      const totalGrains = Math.round(spec.microCount * (0.65 + actionScuff * 0.55) * (0.85 + stepWeight * 0.25));
      const numClusters = Math.max(4, Math.round(totalGrains / 18));
      const grainNorm = (spec.microLevel * shoe.clickMult * 0.56) / Math.sqrt(Math.max(16, totalGrains * 0.22));

      for (let cl = 0; cl < numClusters; cl++) {
        const clPhase = cl === 0 ? 0.01 : Math.pow(rng.nextFloat(), 1.15);
        const clCenter = cl === 0
          ? 0.001
          : clPhase < 0.42
            ? (clPhase / 0.42) * toeOffsetSec * 0.85
            : toeOffsetSec * 0.78 + ((clPhase - 0.42) / 0.58) * (rollSpanSec - toeOffsetSec * 0.65);
        const clSpread = 0.004 + rng.nextFloat() * 0.015;
        const clSize = Math.max(3, Math.round((totalGrains / numClusters) * (0.5 + rng.nextFloat())));

        for (let g = 0; g < clSize; g++) {
          const gTime = Math.max(0, clCenter + rng.nextBipolar() * clSpread);
          const gIdx = startSample + Math.round(gTime * sr);
          const fHz = clamp(
            spec.microFreqLo * Math.pow(spec.microFreqHi / spec.microFreqLo, rng.nextFloat()) * shoe.brightMult,
            180,
            nyquist,
          );
          const gTau = clamp((spec.microTauMs * (0.35 + rng.nextFloat() * 1.15)) * 0.001, 0.0003, 0.0052);
          const vel = Math.pow(rng.nextFloat(), 1.8) * 1.85 + 0.22;
          const [gpL, gpR] = panGains(clamp(stepPan + rng.nextBipolar() * spread, -1, 1));
          stampMicroGrain(out.left, out.right, gIdx, sr, fHz, gTau, grainNorm * vel, gpL, gpR, rng);
        }
      }

      // 3) 踏み締め＆蹴り出し剪断の連続広帯域グレイン摩擦（中域の乾いた擦れ＋2 峰はっきり分離）
      const shearDurSec = ((0.165 + 0.075 * actionScuff) / actionPace) * durScale;
      const shearLen = Math.min(total - startSample, Math.round(shearDurSec * sr));
      if (shearLen > 16) {
        const bp1L = new ZdfSvf();
        const bp1R = new ZdfSvf();
        const bp2L = new ZdfSvf();
        const bp2R = new ZdfSvf();
        const sGain = spec.shearLevel * shoe.scuffMult * (0.42 + actionScuff * 0.58) * 0.56;
        let modEnv = 0.5;

        for (let k = 0; k < shearLen; k++) {
          const u = k / shearLen;
          if (k % 16 === 0) {
            const f1 = spec.wetSquelch
              ? clamp(spec.shearHzHi * (1.15 - u * 0.72), 180, nyquist)
              : clamp(spec.shearHzLo * (1.12 - 0.32 * u), 200, nyquist);
            const f2 = clamp(spec.shearHzHi * (1.05 - 0.24 * u) * shoe.brightMult, 400, nyquist);
            bp1L.setParams("bandpass", f1, spec.shearQ, 0, sr);
            bp1R.setParams("bandpass", clamp(f1 * 1.09, 200, nyquist), spec.shearQ, 0, sr);
            bp2L.setParams("bandpass", f2, 0.9, 0, sr);
            bp2R.setParams("bandpass", clamp(f2 * 0.93, 400, nyquist), 0.9, 0, sr);
          }
          // 踵（0.12）とつま先蹴り出し（0.58）を明瞭に分離
          const p1 = Math.exp(-Math.pow((u - 0.12) / 0.11, 2));
          const p2 = 0.95 * Math.exp(-Math.pow((u - 0.58) / 0.19, 2));
          const baseEnv = clamp((k < 18 ? k / 18 : 1) * (p1 * 0.9 + p2) * (1 - u * 0.35), 0, 1.2);
          const jitterTarget = 0.28 + rng.nextFloat() * 1.05;
          modEnv += (jitterTarget - modEnv) * 0.055;

          const n1 = rng.nextBipolar();
          const n2 = rng.nextBipolar();
          const nL = n1;
          const nR = n1 * (1 - spread * 0.72) + n2 * (spread * 0.72);

          const out1L = bp1L.processSample(nL) * 1.45 + bp2L.processSample(nL) * 0.78;
          const out1R = bp1R.processSample(nR) * 1.45 + bp2R.processSample(nR) * 0.78;
          const env = baseEnv * modEnv * sGain;
          const idx = startSample + k;
          out.left[idx] = out.left[idx]! + out1L * env * footL;
          out.right[idx] = out.right[idx]! + out1R * env * footR;
        }
      }

      // 3.5) 細かい砂利・砂の微細擦過雑音層（超高域ヒスを物理ロールオフし、中〜中高域の乾いた砕石ザラつきに特化）
      if (gritAmt > 0.01 && spec.gritLevel > 0.01) {
        const gritDurSec = ((0.22 + 0.09 * actionScuff) / actionPace) * durScale;
        const gritLen = Math.min(total - startSample, Math.round(gritDurSec * sr));
        if (gritLen > 24) {
          const gLoL = new ZdfSvf();
          const gLoR = new ZdfSvf();
          const gHiL = new ZdfSvf();
          const gHiR = new ZdfSvf();
          const gLpL = new ZdfSvf();
          const gLpR = new ZdfSvf();

          const fLo = clamp(spec.gritLoHz * shoe.brightMult, 320, nyquist);
          const fHi = clamp(spec.gritHiHz * shoe.brightMult, 950, nyquist);

          gLoL.setParams("bandpass", fLo, 0.72, 0, sr);
          gLoR.setParams("bandpass", clamp(fLo * 1.07, 320, nyquist), 0.72, 0, sr);
          gHiL.setParams("bandpass", fHi, 0.78, 0, sr);
          gHiR.setParams("bandpass", clamp(fHi * 0.94, 950, nyquist), 0.78, 0, sr);
          gLpL.setParams("lowpass", clamp(spec.gritLpHz, 2400, nyquist), 0.707, 0, sr);
          gLpR.setParams("lowpass", clamp(spec.gritLpHz, 2400, nyquist), 0.707, 0, sr);

          const gritGain = spec.gritLevel * gritAmt * shoe.scuffMult * (0.45 + actionScuff * 0.5) * 0.36;
          let fastAm = 0.6;
          let slowAm = 0.7;

          for (let k = 0; k < gritLen; k++) {
            const u = k / gritLen;
            const heel = Math.exp(-Math.pow((u - 0.1) / 0.1, 2)) * 0.95;
            const press = Math.exp(-Math.pow((u - 0.44) / 0.19, 2)) * 1.05;
            const settleTail = Math.exp(-Math.pow((u - 0.74) / 0.17, 2)) * 0.32;
            const envShape = (k < 18 ? k / 18 : 1) * (heel + press + settleTail) * (1 - Math.pow(u, 3.2));

            fastAm += (0.15 + Math.pow(rng.nextFloat(), 1.45) * 1.7 - fastAm) * 0.13;
            slowAm += (0.45 + rng.nextFloat() * 0.85 - slowAm) * 0.015;

            const w1 = rng.nextBipolar();
            const w2 = rng.nextBipolar();
            const spikeProb = spec.gritDensity * (0.45 + envShape * 0.85);
            const spL = rng.nextFloat() < spikeProb ? rng.nextBipolar() * (1.2 + rng.nextFloat() * 1.9) : 0;
            const spR = rng.nextFloat() < spikeProb ? rng.nextBipolar() * (1.2 + rng.nextFloat() * 1.9) : 0;

            const inL = w1 * 0.62 + spL;
            const inR = (w1 * (1 - spread * 0.78) + w2 * (spread * 0.78)) * 0.62 + spR;

            const gritL = gLpL.processSample(gLoL.processSample(inL) * 1.1 + gHiL.processSample(inL) * 0.95);
            const gritR = gLpR.processSample(gLoR.processSample(inR) * 1.1 + gHiR.processSample(inR) * 0.95);

            const env = envShape * fastAm * slowAm * gritGain;
            const idx = startSample + k;
            out.left[idx] = out.left[idx]! + gritL * env * footL;
            out.right[idx] = out.right[idx]! + gritR * env * footR;
          }
        }
      }

      // 4) 靴離れ後に遅れて転がる小石・破片バウンス
      const strayNum = Math.round(spec.strayCount * (0.45 + actionScuff * 0.75));
      for (let p = 0; p < strayNum; p++) {
        let bounceT = ((0.095 + rng.nextFloat() * 0.17) / actionPace) * durScale;
        let bounceAmp = (0.16 + rng.nextFloat() * 0.2) * spec.microLevel * 0.44;
        const bounces = 1 + (rng.nextU32() % 3);
        const fBase = clamp(
          spec.strayFreqLo * Math.pow(spec.strayFreqHi / spec.strayFreqLo, rng.nextFloat()),
          400,
          nyquist,
        );
        const strayPan = clamp(stepPan + rng.nextBipolar() * Math.min(1, spread * 1.35), -1, 1);
        const [spL, spR] = panGains(strayPan);

        for (let b = 0; b < bounces; b++) {
          const bIdx = startSample + Math.round(bounceT * sr);
          if (bIdx >= total - 8) break;
          const bTau = 0.0005 + rng.nextFloat() * 0.0014;
          stampMicroGrain(out.left, out.right, bIdx, sr, clamp(fBase * (1 + b * 0.08), 300, nyquist), bTau, bounceAmp, spL, spR, rng);
          bounceT += (0.016 + rng.nextFloat() * 0.026) * Math.pow(0.68, b);
          bounceAmp *= 0.54;
        }
      }

      // 雪専用の低温きしみ
      if (spec.snowSqueak) {
        const sqStart = startSample + Math.round((0.028 / actionPace) * sr);
        const sqLen = Math.min(total - sqStart, Math.round((0.085 / actionPace) * sr));
        if (sqLen > 16) {
          let ph = 0;
          const f0 = 620 + rng.nextFloat() * 340;
          for (let k = 0; k < sqLen; k++) {
            const u = k / sqLen;
            const instF = f0 * (1 + 0.35 * Math.sin(u * Math.PI) + rng.nextBipolar() * 0.04);
            ph += (tau * instF) / sr;
            const env = Math.sin(u * Math.PI) ** 1.5 * 0.15;
            const val = Math.sin(ph) * env;
            const idx = sqStart + k;
            out.left[idx] = out.left[idx]! + val * footL;
            out.right[idx] = out.right[idx]! + val * footR;
          }
        }
      }

      // 水溜り・泥専用の跳ね気泡チャープ
      if (spec.splashBubbles) {
        const bCount = surface === "water" ? 16 : 8;
        for (let b = 0; b < bCount; b++) {
          const bOff = (0.014 + rng.nextFloat() * 0.16) / actionPace;
          const bStart = startSample + Math.round(bOff * sr);
          const bTau = surface === "water" ? 0.014 + rng.nextFloat() * 0.022 : 0.02 + rng.nextFloat() * 0.026;
          const bLen = Math.min(total - bStart, Math.round(bTau * 4.5 * sr));
          if (bLen <= 4) continue;
          const f0 = surface === "water" ? 450 + rng.nextFloat() * 1100 : 180 + rng.nextFloat() * 440;
          const rise = surface === "water" ? 15 : 6.5;
          const bAmp = 0.22 / Math.sqrt(bCount * 0.45);
          const [bpL, bpR] = panGains(clamp(stepPan + rng.nextBipolar() * spread, -1, 1));
          let ph = 0;
          for (let k = 0; k < bLen; k++) {
            const t = k / sr;
            const instF = clamp(f0 * (1 + rise * t), 80, nyquist);
            ph += (tau * instF) / sr;
            const env = (k < 6 ? k / 6 : 1) * Math.exp(-t / bTau);
            const sig = Math.sin(ph) * env * bAmp;
            const idx = bStart + k;
            out.left[idx] = out.left[idx]! + sig * bpL;
            out.right[idx] = out.right[idx]! + sig * bpR;
          }
        }
      }

      // 鎧ブーツ（armor）・獣爪（claw）
      if (shoe.armorClink) {
        const clinkStart = startSample + Math.round((0.018 + rng.nextFloat() * 0.03) * sr);
        const freqs = [1840, 2910, 4420, 6180];
        const cLen = Math.min(total - clinkStart, Math.round(0.085 * sr));
        if (cLen > 8) {
          for (let m = 0; m < freqs.length; m++) {
            const w = (tau * freqs[m]! * (0.94 + rng.nextFloat() * 0.12)) / sr;
            const cTau = 0.028 / (1 + m * 0.35);
            for (let k = 0; k < cLen; k++) {
              const val = Math.sin(w * k) * Math.exp(-(k / sr) / cTau) * (0.095 / (1 + m * 0.4));
              const idx = clinkStart + k;
              out.left[idx] = out.left[idx]! + val * footL;
              out.right[idx] = out.right[idx]! + val * footR;
            }
          }
        }
      }
      if (shoe.clawClicks) {
        for (let cl = 0; cl < 3; cl++) {
          const cIdx = startSample + Math.round(((0.004 + cl * 0.009) / actionPace) * sr);
          stampMicroGrain(out.left, out.right, cIdx, sr, 2800 + rng.nextFloat() * 3400, 0.0012, 0.24, footL, footR, rng);
        }
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const clickFade = ctx.loop ? 0 : Math.min(total, 16);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const ramp = clickFade > 0 && i < clickFade ? i / clickFade : 1;
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.12) * g * ramp;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.12) * g * ramp;
    }

    return out;
  },
});
