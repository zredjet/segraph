// phys.mech — 精密機械・ラチェット・歯車・銃器ボルト・スイッチ・時計仕掛けクリック連鎖物理モデル。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface MechSpec {
  readonly ratios: readonly [number, number, number, number];
  readonly baseQ: number;
  readonly clickDecayMs: number;
  readonly doubleSnapMs: number;
  readonly gearWhir: number;
}

const MECH_SPECS: Readonly<Record<string, MechSpec>> = {
  ratchet: { ratios: [1.0, 2.38, 4.12, 6.85], baseQ: 18, clickDecayMs: 3.5, doubleSnapMs: 6.5, gearWhir: 0.14 },
  gears: { ratios: [1.0, 1.72, 3.15, 5.4], baseQ: 12, clickDecayMs: 4.5, doubleSnapMs: 0, gearWhir: 0.45 },
  bolt: { ratios: [1.0, 1.94, 3.65, 6.2], baseQ: 22, clickDecayMs: 6.0, doubleSnapMs: 14.0, gearWhir: 0.22 },
  switch: { ratios: [1.0, 2.65, 4.85, 8.1], baseQ: 16, clickDecayMs: 2.2, doubleSnapMs: 9.0, gearWhir: 0.04 },
  clockwork: { ratios: [1.0, 2.92, 5.18, 8.6], baseQ: 26, clickDecayMs: 2.8, doubleSnapMs: 0, gearWhir: 0.08 },
};

export default defineNode({
  type: "phys.mech",
  summary: "ラチェット・歯車・銃器ボルト・スイッチ・時計仕掛けのクリック連鎖と金属筐体共振を生成する機械物理モデル",
  inputs: {},
  params: {
    model: p.enum({
      values: ["ratchet", "gears", "bolt", "switch", "clockwork"],
      default: "ratchet",
      doc: "機構モデル（ratchet=ラチェット巻き上げ, gears=歯車回転, bolt=銃器ボルト/錠前, switch=トグルスイッチ, clockwork=時計/ゼンマイ）",
    }),
    rate: p.number({
      default: 18,
      min: 1,
      max: 120,
      hardMin: 0.5,
      hardMax: 300,
      unit: "Hz",
      curve: "exp",
      doc: "1 秒あたりの噛み合い・クリック回数（アニメーションで加速・減速を表現）",
    }),
    pitch: p.number({
      default: 920,
      min: 180,
      max: 4200,
      hardMin: 100,
      hardMax: 8000,
      unit: "Hz",
      curve: "exp",
      doc: "金属筐体・歯車の基本共鳴周波数",
    }),
    tension: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "バネの張り・金属の硬さ（高いほど鋭く硬質なカチッという鳴きになる）",
    }),
    jitter: p.number({
      default: 0.14,
      min: 0,
      max: 0.6,
      hardMin: 0,
      hardMax: 0.9,
      animatable: false,
      doc: "機構のガタつき・タイミングと強弱の微細ばらつき",
    }),
    spread: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "機械共振のステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "機構個体差の乱数種",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "出力ゲイン",
    }),
  },
  example: {
    model: "ratchet",
    rate: { from: 10, to: 42, start: 0, end: 0.52, ease: "inQuad", curve: "exp" },
    pitch: 960,
    tension: 0.72,
    jitter: 0.12,
    spread: 0.35,
    seed: 14,
  },
  process(ctx) {
    const model = ctx.enum("model");
    const spec = MECH_SPECS[model] ?? MECH_SPECS.ratchet!;
    const rateStream = ctx.number("rate");
    const pitchStream = ctx.number("pitch");
    const tension = clamp(ctx.number("tension").first(), 0, 1);
    const jitter = clamp(ctx.number("jitter").first(), 0, 0.9);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x3ec40001));

    const modeSvfs = Array.from({ length: 4 }, () => new ZdfSvf());
    const modeComp = new Float64Array(4);
    const modePanL = new Float64Array(4);
    const modePanR = new Float64Array(4);
    const modeWeights = [1.0, 0.85, 0.68, 0.52];

    for (let m = 0; m < 4; m++) {
      const pan = m === 0 ? 0 : (m % 2 === 1 ? -1 : 1) * spread * 0.5;
      const [pL, pR] = panGains(pan);
      modePanL[m] = pL;
      modePanR[m] = pR;
    }

    const whirBp = new ZdfSvf();
    const clickHp = new ZdfSvf();
    clickHp.setParams("highpass", clamp(1800 + tension * 2600, 1000, nyquist), 0.8, 0, sr);

    let stepPhase = 1.0; // 0ms で最初のクリックを確実に発火
    let stepCount = 0;
    let clickEnv = 0;
    let snapCountdown = -1;
    let stepAmp = 1;
    let stepToneShift = 1;
    const decaySamples = Math.max(12, Math.round((spec.clickDecayMs / 1000) * sr * (1.3 - tension * 0.55)));
    const clickDecay = Math.exp(-1 / decaySamples);
    const snapDelaySamp = Math.round((spec.doubleSnapMs / 1000) * sr);
    const updateStride = 16;

    for (let i = 0; i < total; i++) {
      const rate = clamp(rateStream.at(i), 0.5, 300);
      const baseHz = clamp(pitchStream.at(i), 100, nyquist * 0.5);
      const g = dbToGain(gainStream.at(i));

      if (stepPhase >= 1) {
        stepPhase -= Math.floor(stepPhase);
        // switch は 1 回（先頭）のみ大きく鳴らし、他は連続クリック
        const fire = model !== "switch" || stepCount === 0;
        if (fire) {
          // clockwork はチクタク交互に音程と強さを変える
          const alt = model === "clockwork" ? (stepCount % 2 === 0 ? 1.08 : 0.91) : 1;
          stepToneShift = alt * (1 + prng.nextBipolar() * jitter * 0.18);
          stepAmp = (0.72 + prng.nextFloat() * 0.45) * (1 - jitter * 0.25 + prng.nextFloat() * jitter * 0.5);
          clickEnv = stepAmp;
          if (snapDelaySamp > 0) {
            snapCountdown = Math.max(8, Math.round(snapDelaySamp * (1 + prng.nextBipolar() * jitter * 0.25)));
          }
        }
        stepCount++;
      }

      if (snapCountdown > 0) {
        snapCountdown--;
        if (snapCountdown === 0) {
          // 爪の跳ね返り・ボルトのロック着座音（2段目の鋭いクリック）
          clickEnv = Math.max(clickEnv, stepAmp * (model === "bolt" ? 1.15 : 0.72));
          stepToneShift *= model === "bolt" ? 1.24 : 1.12;
        }
      }

      if (i % updateStride === 0) {
        for (let m = 0; m < 4; m++) {
          const mf = clamp(baseHz * spec.ratios[m]! * stepToneShift, 80, nyquist);
          const mq = clamp(spec.baseQ * (0.65 + tension * 0.85) * (1 - m * 0.08), 3, 30);
          modeSvfs[m]!.setParams("bandpass", mf, mq, 0, sr);
          modeComp[m] = clamp(Math.sqrt((mq * 1400) / Math.max(120, mf)), 1.5, 11) * 0.58;
        }
        whirBp.setParams("bandpass", clamp(baseHz * (0.55 + Math.min(1, rate / 45) * 0.65), 140, nyquist), 1.6, 0, sr);
      }

      const n = prng.nextBipolar();
      const impulse = clickEnv * (0.65 * n + 0.55);
      clickEnv *= clickDecay;

      let resL = 0;
      let resR = 0;
      for (let m = 0; m < 4; m++) {
        const y = modeSvfs[m]!.processSample(impulse) * modeWeights[m]! * modeComp[m]!;
        resL += y * modePanL[m]!;
        resR += y * modePanR[m]!;
      }

      const sharpClick = clickHp.processSample(impulse) * (0.35 + tension * 0.45);
      const whir = spec.gearWhir > 0 ? whirBp.processSample(n) * spec.gearWhir * clamp(rate / 24, 0.15, 1.4) : 0;

      out.left[i] = Math.tanh((resL + sharpClick + whir) * 1.35) * g;
      out.right[i] = Math.tanh((resR + sharpClick + whir) * 1.35) * g;

      const rateJitter = 1 + prng.nextBipolar() * jitter * 0.08;
      stepPhase += (rate * rateJitter) / sr;
    }

    return out;
  },
});
