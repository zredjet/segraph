// osc.swarm — Phase Plant / Pigments 流・最大 16 声スーパーハーモニック＆カオス群発オシレータ。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export const SWARM_MODES = [
  "supersaw",
  "super_tri",
  "chord_pad",
  "metallic_swarm",
  "insect_hive",
  "alien_choir",
  "chaos_fm",
] as const;

export type SwarmMode = (typeof SWARM_MODES)[number];

const CHORD_PAD_ST = [0, 0, 7, 12, 12, 16, 19, 24, -12, 4, 11, 14, 7, 19, 0, 12];
const METALLIC_RATIOS = [1, 1.007, 1.414, 1.732, 2.0, 2.31, 2.756, 3.18, 3.62, 4.07, 4.82, 5.4, 6.13, 6.89, 7.51, 8.23];
const CHOIR_ST = [0, 0.12, -0.11, 7, 12, 12.14, 15.9, -12, 4, 7.09, 19, -5, 11.9, 14, 24, 0.06];

/** 1 ボイスの簡易バンドリミット波形（tilt で暗め〜鋭めを連続制御）。 */
function swarmWave(mode: SwarmMode, ph: number, tilt: number, fmSig: number, voiceIdx: number): number {
  const p = ph + fmSig;
  const bright = clamp((tilt + 1) * 0.5, 0, 1);

  switch (mode) {
    case "supersaw": {
      const s1 = Math.sin(p);
      const s2 = Math.sin(p * 2) * 0.5;
      const s3 = Math.sin(p * 3) * (0.28 + bright * 0.14);
      const s4 = Math.sin(p * 4) * (0.14 + bright * 0.16);
      const s5 = Math.sin(p * 5) * (0.06 + bright * 0.14);
      const s6 = Math.sin(p * 6) * (bright * 0.11);
      return (s1 + s2 + s3 + s4 + s5 + s6) * 0.62;
    }
    case "super_tri": {
      const s1 = Math.sin(p);
      const s3 = -Math.sin(p * 3) * (0.14 + bright * 0.12);
      const s5 = Math.sin(p * 5) * (0.04 + bright * 0.1);
      const s2 = Math.sin(p * 2) * (bright * 0.12);
      return (s1 + s2 + s3 + s5) * 0.85;
    }
    case "chord_pad": {
      const s1 = Math.sin(p);
      const s2 = Math.sin(p * 2) * (0.22 + bright * 0.25);
      const s3 = Math.sin(p * 3) * (0.08 + bright * 0.18);
      return (s1 + s2 + s3) * 0.78;
    }
    case "metallic_swarm": {
      const mod = Math.sin(p * (2.41 + (voiceIdx % 4) * 0.37)) * (0.45 + bright * 1.4);
      return Math.sin(p + mod) * 0.82;
    }
    case "insect_hive": {
      const buzz = Math.tanh((Math.sin(p) + Math.sin(p * 2.01) * 0.65 + Math.sin(p * 3.03) * (0.35 + bright * 0.45)) * (1.2 + bright * 0.9));
      return buzz * 0.72;
    }
    case "alien_choir": {
      const fHarm = 2 + Math.round(bright * 4) + (voiceIdx % 3);
      return (Math.sin(p) * 0.68 + Math.sin(p * fHarm) * (0.28 + bright * 0.26) * Math.pow(0.5 + 0.5 * Math.sin(p), 2)) * 0.82;
    }
    case "chaos_fm": {
      const idx = 0.65 + bright * 2.1 + (voiceIdx % 5) * 0.22;
      const m1 = Math.sin(p * 1.5 + Math.sin(p * 2.7) * (0.5 + bright * 0.8));
      return Math.sin(p + m1 * idx) * 0.82;
    }
  }
}

export default defineNode({
  type: "osc.swarm",
  summary:
    "Phase Plant / Pigments 流の最大 16 声スーパーハーモニック＆カオス群発オシレータ。デチューン〜コード〜金属・虫群・異星コーラスまで 1 ノードで圧倒的な厚みと有機ドリフトを生み出す",
  inputs: {
    fmIn: { optional: true, doc: "オーディオレート FM 変調用の外部入力（任意）" },
  },
  params: {
    mode: p.enum({
      values: SWARM_MODES,
      default: "supersaw",
      doc: "群発モード（supersaw/super_tri/chord_pad/metallic_swarm/insect_hive/alien_choir/chaos_fm）",
    }),
    freq: p.number({
      default: 110,
      min: 20,
      max: 4000,
      hardMin: 12,
      hardMax: 10000,
      unit: "Hz",
      curve: "exp",
      doc: "中心基本周波数",
    }),
    voices: p.int({
      default: 9,
      min: 2,
      max: 16,
      hardMin: 2,
      hardMax: 16,
      doc: "群発ボイス数（2〜16 声）",
    }),
    spreadPitch: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ピッチ拡散量（0=ユニゾン寄り、1=ワイドデチューン／コード／非調和カオス拡散）",
    }),
    drift: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "各ボイス独立の有機ピッチドリフト深さ",
    }),
    driftRate: p.number({
      default: 1.5,
      min: 0.1,
      max: 12,
      hardMin: 0.05,
      hardMax: 30,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "有機ピッチドリフト速度（loop=true 時は自動整数周期同期）",
    }),
    harmonicTilt: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      doc: "倍音の明るさ傾き（-1=太く丸い、+1=鋭く金属的）",
    }),
    fmAmount: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      doc: "fmIn からのオーディオレート FM 深度",
    }),
    stereo: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ定位広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数種",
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
    mode: "metallic_swarm",
    freq: { from: 95, to: 145, start: 0, end: 0.75, ease: "inOutQuad", curve: "exp" },
    voices: 11,
    spreadPitch: 0.48,
    drift: 0.35,
    harmonicTilt: 0.3,
    stereo: 0.72,
  },
  process(ctx) {
    const mode = ctx.enum("mode") as SwarmMode;
    const freqStream = ctx.number("freq");
    const voices = ctx.int("voices");
    const spreadStream = ctx.number("spreadPitch");
    const driftStream = ctx.number("drift");
    const rawDriftRate = clamp(ctx.number("driftRate").first(), 0.05, 30);
    const tiltStream = ctx.number("harmonicTilt");
    const fmAmountStream = ctx.number("fmAmount");
    const stereo = clamp(ctx.number("stereo").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const fmBuf = ctx.inputs.fmIn;

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x53574152));
    const tau = Math.PI * 2;
    const nyquist = sr * 0.44;

    const phases = new Float64Array(voices);
    const driftPhases = new Float64Array(voices);
    const driftRates = new Float64Array(voices);
    const voiceNorm = new Float64Array(voices);
    const voiceRandSt = new Float64Array(voices);
    const panL = new Float64Array(voices);
    const panR = new Float64Array(voices);

    for (let v = 0; v < voices; v++) {
      const norm = voices === 1 ? 0 : (v / (voices - 1)) * 2 - 1;
      voiceNorm[v] = norm;
      // 独立位相分散でピーク集中とループ境界うなりを防止
      phases[v] = prng.nextFloat() * tau;
      driftPhases[v] = prng.nextFloat() * tau;
      const baseRate = rawDriftRate * (0.65 + prng.nextFloat() * 0.75);
      driftRates[v] = ctx.loop
        ? Math.max(1, Math.round(baseRate * dur)) / Math.max(1e-6, dur)
        : baseRate;
      voiceRandSt[v] = (prng.nextFloat() * 2 - 1) * 1.4;
      const pan = norm * stereo;
      const [gL, gR] = panGains(pan);
      panL[v] = gL;
      panR[v] = gR;
    }

    // ボイス固有ピッチ倍率計算
    const voiceRatio = (v: number, sp: number): number => {
      const norm = voiceNorm[v]!;
      switch (mode) {
        case "supersaw":
        case "super_tri": {
          // 中心はタイト、外側は指数カーブでデチューン最大 ±65 cents
          const cents = Math.sign(norm) * Math.pow(Math.abs(norm), 1.35) * (10 + sp * 65);
          return Math.pow(2, cents / 1200);
        }
        case "chord_pad": {
          const targetSt = CHORD_PAD_ST[v % CHORD_PAD_ST.length]!;
          const st = targetSt * sp + norm * 0.14;
          return Math.pow(2, st / 12);
        }
        case "metallic_swarm": {
          const targetR = METALLIC_RATIOS[v % METALLIC_RATIOS.length]!;
          return 1 + (targetR - 1) * (0.04 + sp * 0.96);
        }
        case "insect_hive": {
          const st = norm * (1.2 + sp * 7.5) + voiceRandSt[v]! * sp * 2.2;
          return Math.pow(2, st / 12);
        }
        case "alien_choir": {
          const targetSt = CHOIR_ST[v % CHOIR_ST.length]!;
          return Math.pow(2, (targetSt * sp + norm * 0.18) / 12);
        }
        case "chaos_fm": {
          const st = norm * (0.5 + sp * 11) + voiceRandSt[v]! * sp * 3.5;
          return Math.pow(2, st / 12);
        }
      }
    };

    const snapLoop = ctx.loop && freqStream.isConstant && spreadStream.isConstant;
    const snappedHz = new Float64Array(voices);
    if (snapLoop) {
      const bHz = clamp(freqStream.first(), 12, nyquist);
      const sp = clamp(spreadStream.first(), 0, 1);
      for (let v = 0; v < voices; v++) {
        const rawHz = clamp(bHz * voiceRatio(v, sp), 12, nyquist);
        snappedHz[v] = Math.max(1, Math.round(rawHz * dur)) / Math.max(1e-6, dur);
      }
    }

    const normGain = 0.72 / Math.sqrt(voices);

    for (let i = 0; i < total; i++) {
      const baseHz = clamp(freqStream.at(i), 12, nyquist);
      const sp = clamp(spreadStream.at(i), 0, 1);
      const drift = clamp(driftStream.at(i), 0, 1);
      const tilt = clamp(tiltStream.at(i), -1, 1);
      const g = dbToGain(gainStream.at(i)) * normGain;
      const fmSig = fmBuf ? 0.5 * (fmBuf.left[i]! + fmBuf.right[i]!) * clamp(fmAmountStream.at(i), 0, 8) : 0;

      const tSec = i / sr;
      let sumL = 0;
      let sumR = 0;

      for (let v = 0; v < voices; v++) {
        const baseVHz = snapLoop ? snappedHz[v]! : clamp(baseHz * voiceRatio(v, sp), 12, nyquist);
        // loop 時は周期ドリフト位相変調（平均周波数ゼロシフト）で継ぎ目ゼロを保持
        const driftSine = Math.sin(tau * driftRates[v]! * tSec + driftPhases[v]!);
        const phaseMod = ctx.loop ? drift * 1.45 * driftSine : 0;
        const hz = ctx.loop ? baseVHz : clamp(baseVHz * Math.pow(2, (drift * 0.42 * driftSine) / 12), 12, nyquist);

        const y = swarmWave(mode, phases[v]! + phaseMod, tilt, fmSig, v);
        sumL += y * panL[v]!;
        sumR += y * panR[v]!;

        let nextPh = phases[v]! + (tau * hz) / sr;
        if (nextPh >= tau) nextPh -= Math.floor(nextPh / tau) * tau;
        phases[v] = nextPh;
      }

      out.left[i] = clamp(sumL * g, -2.5, 2.5);
      out.right[i] = clamp(sumR * g, -2.5, 2.5);
    }

    return out;
  },
});
