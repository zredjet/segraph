// phys.modal: モーダル共振音源（金属・木・石・ガラス・氷・鐘の物理共振バンク）

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

const MATERIAL_RATIOS: Readonly<Record<string, readonly number[]>> = {
  // 鋼板・剣刃の非調和プレートモード
  metal: [1.0, 1.593, 2.136, 2.296, 2.653, 2.917, 3.156, 3.501, 3.872, 4.241, 4.618, 5.012, 5.42, 5.89, 6.31, 6.78, 7.21, 7.69, 8.18, 8.71, 9.25, 9.81, 10.4, 11.0],
  // ガラス・クリスタル（倍音間隔が広く澄んだ共鳴）
  glass: [1.0, 2.32, 2.76, 4.25, 5.40, 6.63, 7.91, 9.38, 10.85, 12.45, 14.1, 15.8, 17.5, 19.3, 21.2, 23.0, 25.0, 27.1, 29.2, 31.4, 33.7, 36.0, 38.4, 40.9],
  // 木・ウッドブロック・マリンバ（高次が速く減衰）
  wood: [1.0, 2.576, 3.98, 5.404, 6.82, 8.31, 9.95, 11.4, 13.1, 14.9, 16.7, 18.6, 20.5, 22.5, 24.6, 26.8, 29.0, 31.3, 33.7, 36.2, 38.7, 41.3, 44.0, 46.8],
  // 石・岩（密集した不協和・短い響き）
  stone: [1.0, 1.38, 1.79, 2.21, 2.67, 3.19, 3.74, 4.35, 4.98, 5.63, 6.31, 7.02, 7.77, 8.54, 9.35, 10.18, 11.04, 11.93, 12.85, 13.8, 14.78, 15.79, 16.82, 17.89],
  // 鐘（ハム・プライム・短 3 度ティエルス・クイント・ノミナル）
  bell: [0.5, 1.0, 1.189, 1.5, 2.0, 2.514, 2.66, 3.011, 3.45, 4.07, 4.82, 5.43, 6.12, 6.89, 7.71, 8.58, 9.5, 10.45, 11.44, 12.48, 13.55, 14.66, 15.81, 17.0],
  // 氷・結晶（鋭い高次モード）
  ice: [1.0, 1.87, 2.756, 3.89, 5.14, 6.48, 7.92, 9.51, 11.2, 13.0, 14.9, 16.9, 19.0, 21.2, 23.5, 25.9, 28.4, 31.0, 33.7, 36.5, 39.4, 42.4, 45.5, 48.7],
};

const MATERIAL_DAMP_MULT: Readonly<Record<string, number>> = {
  metal: 1.0,
  glass: 0.75,
  wood: 2.8,
  stone: 3.4,
  bell: 0.85,
  ice: 0.9,
};

export default defineNode({
  type: "phys.modal",
  summary: "モーダル共振音源（metal / glass / wood / stone / bell / ice）。打撃音や外部励振でリアルな材質感を合成する",
  inputs: {
    in: { doc: "外部励振信号（未接続時は内部打撃インパルスで発音）", optional: true },
  },
  params: {
    material: p.enum({ values: ["metal", "glass", "wood", "stone", "bell", "ice"], default: "metal", doc: "材質の共振比テーブル（bell は 0.5× ハム倍音を含むため基音の 1 オクターブ下も鳴る。高音コイン等は metal / glass が向き）" }),
    freq: p.number({ default: 660, min: 80, max: 4000, hardMin: 20, hardMax: 12000, unit: "Hz", curve: "exp", doc: "基本共振周波数（ドップラー／ピッチベンド可）" }),
    modes: p.int({ default: 8, min: 1, max: 16, hardMin: 1, hardMax: 24, doc: "重ねる共振モード数" }),
    decay: p.number({ default: 0.3, min: 0.02, max: 4.0, hardMin: 0.005, hardMax: 15.0, unit: "s", animatable: false, doc: "基本減衰時間（-60dB 相当）" }),
    brightness: p.number({ default: 0.6, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "高次モードの明るさと減衰維持率" }),
    inharmonic: p.number({ default: 0, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "倍音比の非整数ズレ追加量" }),
    strike: p.number({ default: 0.002, min: 0.0005, max: 0.02, hardMin: 0.0002, hardMax: 0.1, unit: "s", animatable: false, doc: "内部打撃の硬さ（短いほど硬く明るい。1/freq より長いと高次倍音が減衰するため高音域は 0.0005〜0.001s が目安）" }),
    tonality: p.number({ default: 1.0, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "共振モード（音程感）と無音程の接触衝撃ノイズの比率（1.0=純粋モーダル共振, 0.3〜0.6=硬い氷塊・石塊の鈍い衝突, 0.0=完全無音程打撃）" }),
    dampingSlope: p.number({ default: 1.0, min: 0.2, max: 4.0, hardMin: 0.1, hardMax: 8.0, animatable: false, doc: "高次モード減衰の傾斜倍率（1.0=材質既定, 大きいほど高次倍音が急速に減衰して鈍く重い質感になる）" }),
    spread: p.number({ default: 0.3, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "モードごとのステレオ配置幅" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "モードごとの微小デチューンの種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    material: "metal",
    freq: 920,
    modes: 10,
    decay: 0.28,
    brightness: 0.75,
    seed: 12,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const material = ctx.enum("material");
    const freqStream = ctx.number("freq");
    const baseFreq = freqStream.first();
    const isFreqConst = freqStream.isConstant;
    const modeCount = ctx.int("modes");
    const baseDecay = ctx.number("decay").first();
    const brightness = ctx.number("brightness").first();
    const inharmonic = ctx.number("inharmonic").first();
    const strikeSec = ctx.number("strike").first();
    const tonality = clamp(ctx.number("tonality").first(), 0, 1);
    const dampingSlope = clamp(ctx.number("dampingSlope").first(), 0.1, 8.0);
    const spread = ctx.number("spread").first();
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const ext = ctx.inputs.in ?? null;

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const ratios = MATERIAL_RATIOS[material] ?? MATERIAL_RATIOS.metal!;
    const dampMult = MATERIAL_DAMP_MULT[material] ?? 1.0;
    const rng = new Prng(seed, 31);

    // 内部打撃励振信号を作成（外部入力がない場合）
    const excL = new Float64Array(ctx.totalSamples);
    const excR = new Float64Array(ctx.totalSamples);
    if (ext !== null) {
      excL.set(ext.left);
      excR.set(ext.right);
    } else {
      const strikeSamples = Math.max(2, Math.round(strikeSec * sr));
      const cycles = ctx.loop ? 3 : 1;
      for (let c = 0; c < cycles; c++) {
        const baseIdx = c * ctx.numSamples;
        // サイクル間で同じ打撃波形になるようサイクルごとに同じサブ PRNG を使う
        const strikeRng = new Prng(seed, 97);
        for (let k = 0; k < strikeSamples && baseIdx + k < ctx.totalSamples; k++) {
          const u = k / (strikeSamples - 1);
          // 滑らかな Hann 打撃パルス（DC 成分を抑えて共振胴鳴りを際立たせる）
          const env = Math.sin(Math.PI * u) * Math.sin(Math.PI * u);
          const v = env * (0.8 + 0.2 * strikeRng.nextBipolar());
          excL[baseIdx + k] = v;
          excR[baseIdx + k] = v;
        }
      }
    }

    // 有効な共振モードを構築
    interface Mode {
      ratioMult: number;
      cosW: number;
      sinW: number;
      r: number;
      ampL: number;
      ampR: number;
      reL: number;
      imL: number;
      reR: number;
      imR: number;
    }

    const activeModes: Mode[] = [];
    let weightSumSq = 0;
    const strikeWeightFactor = Math.max(0.05, Math.min(1, 0.002 / strikeSec));

    for (let m = 0; m < modeCount; m++) {
      const baseRatio = ratios[m] ?? (ratios[ratios.length - 1]! + (m - ratios.length + 1) * 0.75);
      const detune = 1 + rng.nextBipolar() * 0.008;
      const inharmShift = 1 + inharmonic * (m / Math.max(1, modeCount)) * 0.28 * (rng.nextFloat() * 0.5 + 0.5);
      const ratioMult = baseRatio * detune * inharmShift;
      const f = baseFreq * ratioMult;
      if (f < 20 || f >= nyquist) continue;

      const decayFactor = 1 + Math.max(0, baseRatio - 1) * (1.25 - brightness * 0.95) * dampMult * dampingSlope;
      const modeDecay = Math.max(0.004, baseDecay / decayFactor);
      const r = Math.exp(-6.907755278982137 / (modeDecay * sr));
      const w = (2 * Math.PI * f) / sr;

      // 高次モードの振幅（brightness と打撃の硬さに追従）
      const orderRoll = Math.pow(1 / Math.max(0.5, baseRatio), 1.35 - brightness * 1.05);
      const strikeRoll = Math.pow(1 / (1 + (f * strikeSec) * 0.35), 1.2);
      const rawAmp = orderRoll * (ext !== null ? 1 : strikeRoll) * (0.8 + 0.4 * rng.nextFloat());
      weightSumSq += rawAmp * rawAmp;

      const pan = ((m % 2 === 0 ? 1 : -1) * ((m + 1) / Math.max(1, modeCount))) * spread;
      const [pL, pR] = panGains(pan);

      activeModes.push({
        ratioMult,
        cosW: Math.cos(w),
        sinW: Math.sin(w),
        r,
        ampL: rawAmp * pL,
        ampR: rawAmp * pR,
        reL: 0,
        imL: 0,
        reR: 0,
        imR: 0,
      });
    }

    if (activeModes.length === 0) return out;

    // 出力レベルをモード数・励振幅に依らず適切なヘッドルームへ正規化
    const norm = ext !== null
      ? 0.08 / Math.sqrt(Math.max(1e-6, weightSumSq))
      : (0.45 * Math.sqrt(strikeWeightFactor)) / Math.sqrt(Math.max(1e-6, weightSumSq)) / Math.max(1, Math.sqrt(strikeSec * sr * 0.12));

    // 無音程の接触衝撃ノイズ層（tonality < 1 のときのみ生成、tonality === 1 は従来経路と完全一致）
    const useImpactNoise = tonality < 0.999;
    let impL: Float64Array | null = null;
    let impR: Float64Array | null = null;
    if (useImpactNoise) {
      impL = new Float64Array(ctx.totalSamples);
      impR = new Float64Array(ctx.totalSamples);
      const bpBodyL = new ZdfSvf();
      const bpBodyR = new ZdfSvf();
      const bpEdgeL = new ZdfSvf();
      const bpEdgeR = new ZdfSvf();
      const bodyF = clamp(baseFreq * 0.85, 70, nyquist * 0.85);
      const edgeF = clamp(baseFreq * (1.9 + brightness * 1.6), 220, nyquist * 0.92);
      const bodyQ = clamp(1.1 + (1 - brightness) * 0.45, 0.75, 2.2);
      const edgeQ = clamp(0.85 + brightness * 0.55, 0.65, 1.8);
      bpBodyL.setParams("bandpass", bodyF, bodyQ, 0, sr);
      bpBodyR.setParams("bandpass", clamp(bodyF * (1 + spread * 0.08), 70, nyquist * 0.85), bodyQ, 0, sr);
      bpEdgeL.setParams("bandpass", edgeF, edgeQ, 0, sr);
      bpEdgeR.setParams("bandpass", clamp(edgeF * (1 + spread * 0.1), 220, nyquist * 0.92), edgeQ, 0, sr);

      if (ext !== null) {
        const edgeWeight = 0.45 + brightness * 0.65;
        for (let i = 0; i < ctx.totalSamples; i++) {
          const xL = ext.left[i]!;
          const xR = ext.right[i]!;
          impL[i] = bpBodyL.processSample(xL) * 1.15 + bpEdgeL.processSample(xL) * edgeWeight;
          impR[i] = bpBodyR.processSample(xR) * 1.15 + bpEdgeR.processSample(xR) * edgeWeight;
        }
      } else {
        const impactTauSec = clamp(Math.min(baseDecay * 0.32, 0.0028 + strikeSec * 3.4), 0.0014, 0.042) / Math.pow(dampingSlope, 0.35);
        const impactLen = Math.min(ctx.numSamples, Math.max(24, Math.round(impactTauSec * 6.5 * sr)));
        const invTau = 1 / Math.max(4, impactTauSec * sr);
        const edgeTau = 1 / Math.max(2, (0.0004 + strikeSec * 0.9) * sr);
        const cycles = ctx.loop ? 3 : 1;
        const edgeMix = 0.38 + brightness * 0.72;

        for (let c = 0; c < cycles; c++) {
          const baseIdx = c * ctx.numSamples;
          const impRng = new Prng(seed, 577);
          const pol = impRng.nextFloat() < 0.5 ? 1 : -1;
          bpBodyL.reset();
          bpBodyR.reset();
          bpEdgeL.reset();
          bpEdgeR.reset();
          for (let k = 0; k < impactLen && baseIdx + k < ctx.totalSamples; k++) {
            const atk = k < 3 ? (k + 1) / 3 : 1;
            const env = atk * Math.exp(-k * invTau);
            const eEnv = Math.exp(-k * edgeTau);
            const n1 = impRng.nextBipolar();
            const n2 = impRng.nextBipolar();
            const nL = n1;
            const nR = n1 * (1 - spread * 0.55) + n2 * (spread * 0.55);
            const asym = k < 4 ? pol * (1 - k * 0.25) * 0.85 : 0;
            const xL = (asym + nL * (0.65 + eEnv * 1.1)) * env;
            const xR = (asym + nR * (0.65 + eEnv * 1.1)) * env;
            const bodyL = bpBodyL.processSample(xL) * 1.35 + bpEdgeL.processSample(xL) * edgeMix;
            const bodyR = bpBodyR.processSample(xR) * 1.35 + bpEdgeR.processSample(xR) * edgeMix;
            const clickL = eEnv * (asym * 0.32 + nL * 0.28) * (0.5 + brightness * 0.6);
            const clickR = eEnv * (asym * 0.32 + nR * 0.28) * (0.5 + brightness * 0.6);
            impL[baseIdx + k] = (bodyL + clickL) * 0.52;
            impR[baseIdx + k] = (bodyR + clickR) * 0.52;
          }
        }
      }
    }

    const twoPiOverSr = (2 * Math.PI) / sr;
    const impWeight = 1 - tonality;
    for (let i = 0; i < ctx.totalSamples; i++) {
      const inL = excL[i]!;
      const inR = excR[i]!;
      const curBaseFreq = isFreqConst ? baseFreq : freqStream.at(i);
      let sumL = 0;
      let sumR = 0;
      for (let m = 0; m < activeModes.length; m++) {
        const mode = activeModes[m]!;
        const r = mode.r;
        let c = mode.cosW;
        let s = mode.sinW;
        if (!isFreqConst) {
          const w = clamp(curBaseFreq * mode.ratioMult, 20, nyquist) * twoPiOverSr;
          c = Math.cos(w);
          s = Math.sin(w);
        }

        const nextReL = r * (mode.reL * c - mode.imL * s) + inL;
        const nextImL = r * (mode.reL * s + mode.imL * c);
        mode.reL = nextReL;
        mode.imL = nextImL;
        sumL += nextImL * mode.ampL;

        if (ext !== null) {
          const nextReR = r * (mode.reR * c - mode.imR * s) + inR;
          const nextImR = r * (mode.reR * s + mode.imR * c);
          mode.reR = nextReR;
          mode.imR = nextImR;
          sumR += nextImR * mode.ampR;
        } else {
          sumR += nextImL * mode.ampR;
        }
      }
      if (!useImpactNoise) {
        const g = norm * dbToGain(gainStream.at(i));
        // 強い打撃初期スパイクだけ軽く丸めて胴鳴りの存在感を保つ
        out.left[i] = Math.tanh(sumL * g * 1.15) / 1.15;
        out.right[i] = Math.tanh(sumR * g * 1.15) / 1.15;
      } else {
        const gainLin = dbToGain(gainStream.at(i));
        const mixL = (sumL * norm * tonality + impL![i]! * impWeight) * gainLin;
        const mixR = (sumR * norm * tonality + impR![i]! * impWeight) * gainLin;
        out.left[i] = Math.tanh(mixL * 1.15) / 1.15;
        out.right[i] = Math.tanh(mixR * 1.15) / 1.15;
      }
    }

    return out;
  },
});
