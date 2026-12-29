// osc.spectral — Serum 2 / Vital 流スペクトル・オシレータ（ピッチ独立フォルマント・インハーモニック金属化・シェパード無限上昇・プラズマブラー）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export const SPECTRAL_SHAPES = [
  "saw",
  "square",
  "pulse",
  "super_comb",
  "harmonic_series",
  "metallic_bell",
  "organ",
  "shepard",
] as const;

export type SpectralShape = (typeof SPECTRAL_SHAPES)[number];

const MAX_PARTIALS = 28;
const BELL_RATIOS = [1.0, 1.41, 2.0, 2.756, 3.18, 4.07, 5.404, 6.22, 7.31, 8.93, 10.4, 12.1, 14.3, 16.8];

function shapeBaseAmp(shape: SpectralShape, h: number, morph: number): number {
  switch (shape) {
    case "saw":
      return 1 / Math.pow(h, 0.92 - morph * 0.22);
    case "square":
      return h % 2 === 1 ? 1 / Math.pow(h, 0.9) : morph * 0.45 / h;
    case "pulse": {
      const duty = 0.08 + morph * 0.42;
      return Math.abs(Math.sin(Math.PI * h * duty)) / Math.pow(h, 0.78);
    }
    case "super_comb": {
      const peak = 0.5 + 0.5 * Math.cos(h * (0.45 + morph * 1.65) - morph * Math.PI * 2);
      return Math.pow(peak, 2.0) / Math.pow(h, 0.65);
    }
    case "harmonic_series": {
      const center = 1 + morph * 14;
      const win = Math.exp(-Math.pow((h - center) / (2.5 + morph * 3.5), 2));
      return (0.2 / Math.pow(h, 0.9)) + win * 0.95;
    }
    case "metallic_bell": {
      const decay = Math.pow(h, -(0.45 + (1 - morph) * 0.55));
      const shimmer = 0.55 + 0.45 * Math.sin(h * (1.1 + morph * 2.2));
      return decay * shimmer;
    }
    case "organ": {
      const drawbars = [1.0, 0.72, 0.85, 0.55, 0.12, 0.65, 0.08, 0.48, 0.05, 0.15, 0.04, 0.35];
      const base = h <= drawbars.length ? drawbars[h - 1]! : 0.12 / Math.sqrt(h);
      return base * (0.55 + morph * 0.65 * Math.cos(h * 0.5));
    }
    case "shepard":
      return 1;
  }
}

export default defineNode({
  type: "osc.spectral",
  summary:
    "Serum 2 / Vital 流スペクトル・オシレータ。ピッチ独立フォルマントシフト・インハーモニック金属化・シェパード無限上昇/下降・スペクトルコム・プラズマブラーを 1 ノードで自在に彫刻する",
  inputs: {
    fmIn: { optional: true, doc: "オーディオレート FM 変調用の外部入力（任意）" },
  },
  params: {
    shape: p.enum({
      values: SPECTRAL_SHAPES,
      default: "saw",
      doc: "基本スペクトル形状（saw/square/pulse/super_comb/harmonic_series/metallic_bell/organ/shepard=無限上昇・下降錯覚音）",
    }),
    freq: p.number({
      default: 130,
      min: 20,
      max: 5000,
      hardMin: 10,
      hardMax: 12000,
      unit: "Hz",
      curve: "exp",
      doc: "基本周波数",
    }),
    morph: p.number({
      default: 0.4,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "スペクトル形状モーフィング",
    }),
    formantShift: p.number({
      default: 0,
      min: -24,
      max: 24,
      hardMin: -36,
      hardMax: 36,
      unit: "st",
      doc: "ピッチ独立フォルマントシフト（基音を変えず声道・共鳴体サイズだけ伸縮）",
    }),
    inharmonic: p.number({
      default: 0,
      min: -0.4,
      max: 1.2,
      hardMin: -0.6,
      hardMax: 2.0,
      doc: "非調和ストレッチ（0=純シンセ倍音、正で金属ベル・結晶・異星刃物へ連続変形）",
    }),
    spectralComb: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "周波数領域の櫛形スペクトルノッチ強度（ホログラム・SF 共鳴感）",
    }),
    oddEven: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      doc: "奇偶倍音バランス（-1=中空な奇数倍音のみ、0=中立、+1=豊かな偶数倍音強調）",
    }),
    spectralBlur: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "倍音位相の微細揺らぎブラー（純音からプラズマ霧・オーラ質感へ拡散）",
    }),
    shepardSpeed: p.number({
      default: 0.5,
      min: -2,
      max: 2,
      hardMin: -6,
      hardMax: 6,
      unit: "oct/s",
      animatable: false,
      doc: "shepard 形状時の無限上昇(+)／下降(-)速度（loop=true 時は自動整数周期同期）",
    }),
    fmAmount: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      doc: "fmIn 入力からのオーディオレート FM 深度",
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
      default: 12,
      min: 0,
      max: 80,
      hardMin: 0,
      hardMax: 150,
      unit: "cents",
      doc: "ユニゾンデチューン幅",
    }),
    spread: p.number({
      default: 0.6,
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
    shape: "shepard",
    freq: 110,
    morph: 0.55,
    formantShift: { from: -8, to: 12, start: 0, end: 0.85, ease: "inOutQuad" },
    inharmonic: 0.15,
    spectralComb: 0.35,
    shepardSpeed: 0.75,
    unison: 3,
    detune: 14,
  },
  process(ctx) {
    const shape = ctx.enum("shape") as SpectralShape;
    const freqStream = ctx.number("freq");
    const morphStream = ctx.number("morph");
    const formantStream = ctx.number("formantShift");
    const inharmStream = ctx.number("inharmonic");
    const combStream = ctx.number("spectralComb");
    const oddEvenStream = ctx.number("oddEven");
    const blurStream = ctx.number("spectralBlur");
    const rawShepardSpeed = clamp(ctx.number("shepardSpeed").first(), -6, 6);
    const fmAmountStream = ctx.number("fmAmount");
    const unison = ctx.int("unison");
    const detuneStream = ctx.number("detune");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const fmBuf = ctx.inputs.fmIn;

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x53504543));
    const tau = Math.PI * 2;
    const nyquist = sr * 0.45;

    // Shepard モード（8 オクターブ層がガウス窓の下で無限に循環上昇/下降する）
    if (shape === "shepard") {
      const octaves = 8;
      const shepSpeed = ctx.loop
        ? (Math.sign(rawShepardSpeed || 1) * Math.max(1, Math.round(Math.abs(rawShepardSpeed) * dur))) / Math.max(1e-6, dur)
        : rawShepardSpeed;
      const layerPhases = new Float64Array(octaves * unison);
      const voiceOffsets = new Float64Array(unison);
      const panL = new Float64Array(unison);
      const panR = new Float64Array(unison);

      for (let v = 0; v < unison; v++) {
        const norm = unison === 1 ? 0 : (v / (unison - 1)) * 2 - 1;
        voiceOffsets[v] = norm;
        const [gL, gR] = panGains(norm * spread);
        panL[v] = gL;
        panR[v] = gR;
        for (let o = 0; o < octaves; o++) {
          layerPhases[v * octaves + o] = prng.nextFloat() * tau;
        }
      }

      const normGain = 0.42 / Math.sqrt(unison);
      const detuneConst = detuneStream.isConstant;
      const gainConst = gainStream.isConstant;
      const constGainVal = gainConst ? dbToGain(gainStream.first()) * normGain : 0;
      const detMults = new Float64Array(unison);
      if (detuneConst) {
        const det0 = Math.max(0, detuneStream.first());
        for (let v = 0; v < unison; v++) {
          detMults[v] = Math.pow(2, (voiceOffsets[v]! * det0) / 1200);
        }
      }
      const octHzBase = new Float64Array(octaves);
      const octBell = new Float64Array(octaves);
      const octComb = new Float64Array(octaves);

      for (let i = 0; i < total; i++) {
        const baseHz = clamp(freqStream.at(i), 20, 2000);
        const morph = clamp(morphStream.at(i), 0, 1);
        const formantRatio = Math.pow(2, clamp(formantStream.at(i), -36, 36) / 12);
        const inharm = clamp(inharmStream.at(i), -0.6, 2.0);
        const comb = clamp(combStream.at(i), 0, 1);
        const g = gainConst ? constGainVal : dbToGain(gainStream.at(i)) * normGain;
        const fmSig = fmBuf ? 0.5 * (fmBuf.left[i]! + fmBuf.right[i]!) * clamp(fmAmountStream.at(i), 0, 8) : 0;
        if (!detuneConst) {
          const detune = Math.max(0, detuneStream.at(i));
          for (let v = 0; v < unison; v++) {
            detMults[v] = Math.pow(2, (voiceOffsets[v]! * detune) / 1200);
          }
        }

        const tSec = i / sr;
        const shiftOct = shepSpeed * tSec;
        const centerLog = Math.log2(clamp(baseHz * 4 * formantRatio, 120, 6000));
        const inharmScale = 1 + inharm * 0.08;
        const combMul = 2 + morph * 4;
        for (let o = 0; o < octaves; o++) {
          const rawOct = o + shiftOct;
          const wrapped = ((rawOct % octaves) + octaves) % octaves;
          const octaveOffset = wrapped - 3;
          octHzBase[o] = baseHz * Math.pow(2, octaveOffset * inharmScale);
          const distFromMid = (wrapped / octaves - 0.5) * 2;
          octBell[o] = Math.exp(-4.6 * distFromMid * distFromMid) * Math.sin(Math.PI * (wrapped / octaves));
          octComb[o] = comb > 0.01 ? 1 - comb * (0.5 - 0.5 * Math.cos(wrapped * Math.PI * combMul)) : 1;
        }

        let sumL = 0;
        let sumR = 0;

        for (let v = 0; v < unison; v++) {
          const detMult = detMults[v]!;
          let vSample = 0;
          const vBase = v * octaves;
          for (let o = 0; o < octaves; o++) {
            const hz = octHzBase[o]! * detMult;
            if (hz < 22 || hz > nyquist) continue;
            const formWeight = Math.exp(-0.22 * Math.pow(Math.log2(hz) - centerLog, 2));
            const idx = vBase + o;
            const ph = layerPhases[idx]! + fmSig * 1.4;
            const tone = Math.sin(ph) + morph * 0.35 * Math.sin(ph * 2) + morph * 0.16 * Math.sin(ph * 3);
            vSample += tone * octBell[o]! * (0.45 + 0.55 * formWeight) * octComb[o]!;

            let nextPh = layerPhases[idx]! + (tau * hz) / sr;
            if (nextPh >= tau) nextPh -= tau;
            layerPhases[idx] = nextPh;
          }
          sumL += vSample * panL[v]!;
          sumR += vSample * panR[v]!;
        }

        out.left[i] = sumL * g;
        out.right[i] = sumR * g;
      }
      return out;
    }

    // 一般スペクトル合成モード（最大 28 倍音の直接加算＋独立フォルマント＋インハーモニック＋ブラー）
    const partialCount = shape === "metallic_bell" ? BELL_RATIOS.length : MAX_PARTIALS;
    const phases = new Float64Array(unison * partialCount);
    const jitterRates = new Float64Array(partialCount);
    const voiceOffsets = new Float64Array(unison);
    const panL = new Float64Array(unison);
    const panR = new Float64Array(unison);

    for (let k = 0; k < partialCount; k++) {
      jitterRates[k] = ctx.loop ? (1 + (k % 5)) / Math.max(1e-6, dur) : 2.5 + prng.nextFloat() * 14;
    }
    for (let v = 0; v < unison; v++) {
      const norm = unison === 1 ? 0 : (v / (unison - 1)) * 2 - 1;
      voiceOffsets[v] = norm;
      const [gL, gR] = panGains(norm * spread);
      panL[v] = gL;
      panR[v] = gR;
      for (let k = 0; k < partialCount; k++) {
        // ボイス×倍音ごとに独立分散した位相を与え、ユニゾンうなりが全倍音で同時相殺するのを防ぐ
        const voiceKPh = v === 0 ? (Math.PI * k * (k + 1)) / partialCount : prng.nextFloat() * tau;
        phases[v * partialCount + k] = voiceKPh % tau;
      }
    }

    const snapLoop = ctx.loop && freqStream.isConstant && detuneStream.isConstant && inharmStream.isConstant;
    const snappedPhaseInc = new Float64Array(unison * partialCount);
    if (snapLoop) {
      const bHz = clamp(freqStream.first(), 10, sr * 0.42);
      const det = Math.max(0, detuneStream.first());
      const inh = clamp(inharmStream.first(), -0.6, 2.0);
      for (let v = 0; v < unison; v++) {
        const vHz = bHz * Math.pow(2, (voiceOffsets[v]! * det) / 1200);
        for (let k = 0; k < partialCount; k++) {
          const h = k + 1;
          const baseRatio = shape === "metallic_bell" ? BELL_RATIOS[k]! : h;
          const ratio = Math.pow(baseRatio, 1 + inh * 0.28);
          const rawHz = vHz * ratio;
          const pHz = Math.max(1, Math.round(rawHz * dur)) / Math.max(1e-6, dur);
          snappedPhaseInc[v * partialCount + k] = (tau * pHz) / sr;
        }
      }
    }

    const amps = new Float64Array(partialCount);
    const ratios = new Float64Array(partialCount);
    const blurMods = new Float64Array(partialCount);
    const detMults = new Float64Array(unison);
    const normGain = 0.58 / Math.sqrt(unison);
    const blockStride = 16;

    const blockParamsConst =
      freqStream.isConstant &&
      morphStream.isConstant &&
      formantStream.isConstant &&
      inharmStream.isConstant &&
      combStream.isConstant &&
      oddEvenStream.isConstant;
    const detuneConst = detuneStream.isConstant;
    const gainConst = gainStream.isConstant;
    const constGainVal = gainConst ? dbToGain(gainStream.first()) * normGain : 0;
    if (detuneConst && !snapLoop) {
      const det0 = Math.max(0, detuneStream.first());
      for (let v = 0; v < unison; v++) {
        detMults[v] = Math.pow(2, (voiceOffsets[v]! * det0) / 1200);
      }
    }

    let activeCount = partialCount;
    const activeIndices = new Int32Array(partialCount);
    for (let k = 0; k < partialCount; k++) activeIndices[k] = k;

    const updateBlockSpectrum = (i: number, baseHz: number): void => {
      const morph = clamp(morphStream.at(i), 0, 1);
      const formRatio = Math.pow(2, clamp(formantStream.at(i), -36, 36) / 12);
      const inh = clamp(inharmStream.at(i), -0.6, 2.0);
      const comb = clamp(combStream.at(i), 0, 1);
      const oddEven = clamp(oddEvenStream.at(i), -1, 1);
      const formPeakHz = clamp(520 * formRatio, 90, 9000);
      const formPeak2Hz = clamp(1650 * formRatio, 240, 13000);

      let energy = 0;
      for (let k = 0; k < partialCount; k++) {
        const h = k + 1;
        const baseRatio = shape === "metallic_bell" ? BELL_RATIOS[k]! : h;
        const ratio = Math.pow(baseRatio, 1 + inh * 0.28);
        ratios[k] = ratio;

        const pHz = baseHz * ratio;
        if (pHz >= nyquist) {
          amps[k] = 0;
          continue;
        }
        let a = shapeBaseAmp(shape, h, morph);
        // 奇偶バランス
        if (oddEven < 0 && h % 2 === 0) a *= 1 + oddEven;
        else if (oddEven > 0 && h % 2 === 1 && h > 1) a *= 1 - oddEven * 0.78;
        // ピッチ独立フォルマント包絡
        if (Math.abs(formRatio - 1) > 0.01) {
          const d1 = Math.log2(pHz / formPeakHz);
          const d2 = Math.log2(pHz / formPeak2Hz);
          const env = 0.22 + 0.95 * Math.exp(-d1 * d1 * 1.4) + 0.65 * Math.exp(-d2 * d2 * 1.8);
          a *= env;
        }
        // スペクトルコムノッチ
        if (comb > 0.005) {
          const c = 0.5 + 0.5 * Math.cos(h * (0.9 + morph * 1.8));
          a *= 1 - comb * (1 - c);
        }
        // ナイキスト付近ロールオフ
        const nyqFade = clamp((nyquist - pHz) / (nyquist * 0.12), 0, 1);
        a *= nyqFade;
        amps[k] = a;
        energy += a * a;
      }
      const invRms = energy > 1e-8 ? 1 / Math.sqrt(energy) : 1;
      for (let k = 0; k < partialCount; k++) amps[k] = amps[k]! * invRms;
    };

    if (blockParamsConst && total > 0) {
      updateBlockSpectrum(0, clamp(freqStream.first(), 10, sr * 0.42));
      activeCount = 0;
      for (let k = 0; k < partialCount; k++) {
        if (amps[k]! >= 0.002) activeIndices[activeCount++] = k;
      }
    }

    const twoTau = tau * 2;
    for (let i = 0; i < total; i++) {
      const baseHz = clamp(freqStream.at(i), 10, sr * 0.42);
      const blur = clamp(blurStream.at(i), 0, 1);
      const g = gainConst ? constGainVal : dbToGain(gainStream.at(i)) * normGain;
      const fmSig = fmBuf ? 0.5 * (fmBuf.left[i]! + fmBuf.right[i]!) * clamp(fmAmountStream.at(i), 0, 8) : 0;

      if (!blockParamsConst && i % blockStride === 0) {
        updateBlockSpectrum(i, baseHz);
      }
      if (!detuneConst && !snapLoop) {
        const detune = Math.max(0, detuneStream.at(i));
        for (let v = 0; v < unison; v++) {
          detMults[v] = Math.pow(2, (voiceOffsets[v]! * detune) / 1200);
        }
      }

      const hasBlur = blur > 0.005;
      if (hasBlur) {
        const tSec = i / sr;
        const blurScale = blur * 1.65;
        if (blockParamsConst) {
          for (let ai = 0; ai < activeCount; ai++) {
            const k = activeIndices[ai]!;
            blurMods[k] = blurScale * Math.sin(tau * jitterRates[k]! * tSec + k * 1.37);
          }
        } else {
          for (let k = 0; k < partialCount; k++) {
            if (amps[k]! >= 0.002) {
              blurMods[k] = blurScale * Math.sin(tau * jitterRates[k]! * tSec + k * 1.37);
            }
          }
        }
      }

      let sumL = 0;
      let sumR = 0;

      if (blockParamsConst) {
        for (let v = 0; v < unison; v++) {
          const vBaseHz = snapLoop ? 0 : baseHz * detMults[v]!;
          const vOff = v * partialCount;
          let vSig = 0;
          for (let ai = 0; ai < activeCount; ai++) {
            const k = activeIndices[ai]!;
            const idx = vOff + k;
            const curPh = phases[idx]!;
            const ph = curPh + fmSig * (1 + k * 0.15) + (hasBlur ? blurMods[k]! : 0);
            vSig += Math.sin(ph) * amps[k]!;
            const inc = snapLoop ? snappedPhaseInc[idx]! : (tau * (vBaseHz * ratios[k]!)) / sr;
            let nextPh = curPh + inc;
            if (nextPh >= tau) {
              nextPh = nextPh < twoTau ? nextPh - tau : nextPh - Math.floor(nextPh / tau) * tau;
            }
            phases[idx] = nextPh;
          }
          sumL += vSig * panL[v]!;
          sumR += vSig * panR[v]!;
        }
      } else {
        for (let v = 0; v < unison; v++) {
          const vBaseHz = snapLoop ? 0 : baseHz * detMults[v]!;
          const vOff = v * partialCount;
          let vSig = 0;
          for (let k = 0; k < partialCount; k++) {
            const idx = vOff + k;
            const a = amps[k]!;
            const curPh = phases[idx]!;
            if (a >= 0.002) {
              const ph = curPh + fmSig * (1 + k * 0.15) + (hasBlur ? blurMods[k]! : 0);
              vSig += Math.sin(ph) * a;
            }
            const inc = snapLoop ? snappedPhaseInc[idx]! : (tau * (vBaseHz * ratios[k]!)) / sr;
            let nextPh = curPh + inc;
            if (nextPh >= tau) {
              nextPh = nextPh < twoTau ? nextPh - tau : nextPh - Math.floor(nextPh / tau) * tau;
            }
            phases[idx] = nextPh;
          }
          sumL += vSig * panL[v]!;
          sumR += vSig * panR[v]!;
        }
      }

      out.left[i] = sumL * g;
      out.right[i] = sumR * g;
    }

    return out;
  },
});
