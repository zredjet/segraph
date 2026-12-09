// osc.westcoast — Buchla 259 / Make Noise DPO 流 West Coast コンプレックス発振器（TZFM + 多段ウェーブフォルダ + バクトロール LPG）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const WESTCOAST_LPG_MODES = ["off", "both", "vca", "lp"] as const;
export type WestCoastLpgMode = (typeof WESTCOAST_LPG_MODES)[number];

/** 多段 Buchla 風ウェーブフォルダ（0 入力時の DC オフセットを自動相殺）。 */
export function applyWestCoastFold(x: number, folds: number, symmetry: number): number {
  const f = clamp(folds, 0, 14);
  const sym = clamp(symmetry, -1, 1);
  if (f <= 1e-4 && Math.abs(sym) <= 1e-4) {
    return x;
  }
  const drive = 1 + f * 1.12;
  const bias = sym * 0.42 * Math.min(1, f * 0.45 + 0.3);
  const evalRaw = (v: number): number =>
    Math.sin(v * (Math.PI * 0.5)) * 0.78 + Math.sin(v * Math.PI + sym * 0.75) * 0.22;
  const raw = evalRaw(x * drive + bias) - evalRaw(bias);
  const blend = clamp(f * 1.25 + Math.abs(sym) * 0.5, 0, 1);
  return clamp(x * (1 - blend) + raw * blend, -1.5, 1.5);
}

/** GUI WestCoastVisualizer 用の 1 周期波形プレビューをサンプル列（-1..+1）で生成する。 */
export function sampleWestCoastPreview(opts: {
  modRatio?: number;
  fmIndex?: number;
  folds?: number;
  symmetry?: number;
  lpgMode?: WestCoastLpgMode;
  samples?: number;
}): number[] {
  const modRatio = clamp(opts.modRatio ?? 2, 0.1, 32);
  const fmIndex = clamp(opts.fmIndex ?? 1.4, 0, 24);
  const folds = clamp(opts.folds ?? 2.8, 0, 14);
  const symmetry = clamp(opts.symmetry ?? 0.12, -1, 1);
  const lpgMode = opts.lpgMode ?? "both";
  const count = Math.max(32, Math.min(256, Math.round(opts.samples ?? 128)));
  const tau = Math.PI * 2;
  const out = new Array<number>(count);
  let lpState = 0;
  const lpAlpha = lpgMode === "both" || lpgMode === "lp" ? 0.55 : 1.0;

  for (let i = 0; i < count; i++) {
    const u = i / count;
    const carPh = u * tau;
    const modPh = u * tau * modRatio;
    const raw = Math.sin(carPh + fmIndex * Math.sin(modPh));
    const folded = applyWestCoastFold(raw, folds, symmetry);
    lpState += (folded - lpState) * lpAlpha;
    const vcaShape = lpgMode === "both" || lpgMode === "vca" ? 0.88 : 1.0;
    out[i] = clamp(lpState * vcaShape, -1, 1);
  }
  return out;
}

export default defineNode({
  type: "osc.westcoast",
  summary:
    "Buchla 259 / Make Noise DPO 流の West Coast コンプレックス発振器。リニア TZFM（音程の芯を保つ金属・有機倍音）＋多段ウェーブフォルダ＋バクトロール LPG を 1 ノードに統合し、有機パーカッション・SF ベル・サイバープラックを作る",
  inputs: {
    fmIn: { optional: true, doc: "外部オーディオレート FM 変調入力（任意）" },
  },
  params: {
    freq: p.number({
      default: 180,
      min: 20,
      max: 4000,
      hardMin: 12,
      hardMax: 10000,
      unit: "Hz",
      curve: "exp",
      doc: "キャリア基本周波数",
    }),
    modRatio: p.number({
      default: 2.0,
      min: 0.25,
      max: 12,
      hardMin: 0.1,
      hardMax: 32,
      doc: "内蔵モジュレータのキャリア周波数比（整数=調和的、非整数=金属・鐘系）",
    }),
    fmIndex: p.number({
      default: 1.4,
      min: 0,
      max: 8,
      hardMin: 0,
      hardMax: 24,
      doc: "内蔵リニア TZFM 深度（0 で純粋サイン＋ウェーブフォルダ、上げるほど複雑倍音）",
    }),
    fmAmount: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      doc: "外部 fmIn からの追加オーディオレート FM 深度",
    }),
    folds: p.number({
      default: 2.8,
      min: 0,
      max: 8,
      hardMin: 0,
      hardMax: 14,
      doc: "Buchla 流多段ウェーブフォルダの折り返し量（Timbre）",
    }),
    symmetry: p.number({
      default: 0.12,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      doc: "ウェーブフォルダ非対称バイアス（偶数倍音の温かみと木質共鳴を調整）",
    }),
    lpgMode: p.enum({
      values: WESTCOAST_LPG_MODES,
      default: "both",
      doc: "バクトロール LPG モード（both=音量＋ローパス連動、lp=ローパスのみ、vca=音量のみ、off=持続出力。loop=true 時は自動定常化）",
    }),
    lpgDecay: p.number({
      default: 0.32,
      min: 0.02,
      max: 3.0,
      hardMin: 0.01,
      hardMax: 10,
      unit: "s",
      curve: "exp",
      animatable: false,
      doc: "バクトロール LPG の二段階自然減衰時間（短いと乾いたボンゴ／プラック、長いと金属鐘）",
    }),
    unison: p.int({
      default: 1,
      min: 1,
      max: 7,
      hardMin: 1,
      hardMax: 7,
      doc: "ユニゾンボイス数",
    }),
    detune: p.number({
      default: 10,
      min: 0,
      max: 80,
      hardMin: 0,
      hardMax: 150,
      unit: "cents",
      doc: "ユニゾンデチューン幅",
    }),
    spread: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ広がり",
    }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "位相分散の乱数種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    freq: 220,
    modRatio: 2.41,
    fmIndex: 1.85,
    folds: 3.2,
    symmetry: 0.18,
    lpgMode: "both",
    lpgDecay: 0.34,
    unison: 2,
    detune: 8,
  },
  process(ctx) {
    const freqStream = ctx.number("freq");
    const modRatioStream = ctx.number("modRatio");
    const fmIndexStream = ctx.number("fmIndex");
    const fmAmountStream = ctx.number("fmAmount");
    const foldsStream = ctx.number("folds");
    const symStream = ctx.number("symmetry");
    const lpgMode = ctx.enum("lpgMode") as WestCoastLpgMode;
    const lpgDecay = Math.max(0.01, ctx.number("lpgDecay").first());
    const unison = Math.max(1, Math.min(7, ctx.int("unison")));
    const detuneStream = ctx.number("detune");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const fmBuf = ctx.inputs.fmIn;
    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = Math.max(1e-6, ctx.duration);
    const out = createStereoBuffer(total);
    const tau = Math.PI * 2;
    const prng = new Prng(seedMix(seed, 0x57e57c0a));

    const voicePanL = new Float64Array(unison);
    const voicePanR = new Float64Array(unison);
    const voiceSpreadPos = new Float64Array(unison);
    const carPhase = new Float64Array(unison);
    const modPhase = new Float64Array(unison);

    for (let v = 0; v < unison; v++) {
      const norm = unison === 1 ? 0 : (v / (unison - 1)) * 2 - 1;
      voiceSpreadPos[v] = norm;
      const [pL, pR] = panGains(norm * spread);
      voicePanL[v] = pL;
      voicePanR[v] = pR;
      // 独立分散位相（loop=true 時の 20ms ビート打ち消しを防止）
      carPhase[v] = unison === 1 && !ctx.loop ? 0 : prng.nextFloat() * tau;
      modPhase[v] = unison === 1 && !ctx.loop ? 0 : prng.nextFloat() * tau;
    }

    const baseFreq = clamp(freqStream.first(), 12, sr * 0.42);
    const baseDetune = clamp(detuneStream.first(), 0, 150);
    const baseRatio = clamp(modRatioStream.first(), 0.1, 32);

    // loop=true かつ定数周波数時は、各ボイスのキャリア・モジュレータ双方を厳密な整数周期にスナップ
    const loopSnapFreq = ctx.loop && freqStream.isConstant && detuneStream.isConstant && modRatioStream.isConstant;
    const snappedCarHz = new Float64Array(unison);
    const snappedModHz = new Float64Array(unison);
    if (loopSnapFreq) {
      for (let v = 0; v < unison; v++) {
        const rawCar = baseFreq * Math.pow(2, (voiceSpreadPos[v]! * baseDetune) / 1200);
        const carHz = Math.max(1, Math.round(rawCar * dur)) / dur;
        const modHz = Math.max(1, Math.round(carHz * baseRatio * dur)) / dur;
        snappedCarHz[v] = carHz;
        snappedModHz[v] = modHz;
      }
    }

    const voiceNorm = 1 / Math.sqrt(unison);
    const svfL = new ZdfSvf();
    const svfR = new ZdfSvf();
    const dcL = new DcBlocker(sr, 24);
    const dcR = new DcBlocker(sr, 24);
    const attackSamp = Math.max(1, Math.round(sr * 0.0025));

    // loop=true では DC ブロッカおよび LPG フィルターの初期過渡を完全除去するため、末尾位相からプリウォーム
    if (ctx.loop) {
      const warmSamp = Math.min(total, Math.max(256, Math.round(sr * 0.04)));
      const warmCut = clamp(5600, 400, sr * 0.42);
      if (lpgMode === "both" || lpgMode === "lp") {
        svfL.setParams("lowpass", warmCut, 0.82, 0, sr);
        svfR.setParams("lowpass", warmCut, 0.82, 0, sr);
      }
      const wCar = new Float64Array(unison);
      const wMod = new Float64Array(unison);
      for (let v = 0; v < unison; v++) {
        const carHz = loopSnapFreq
          ? snappedCarHz[v]!
          : baseFreq * Math.pow(2, (voiceSpreadPos[v]! * baseDetune) / 1200);
        const modHz = loopSnapFreq ? snappedModHz[v]! : carHz * baseRatio;
        wCar[v] = ((carPhase[v]! - (tau * carHz * warmSamp) / sr) % tau + tau) % tau;
        wMod[v] = ((modPhase[v]! - (tau * modHz * warmSamp) / sr) % tau + tau) % tau;
      }
      for (let w = 0; w < warmSamp; w++) {
        const srcIdx = ((total - warmSamp + w) % total + total) % total;
        const fmIdx = clamp(fmIndexStream.at(srcIdx), 0, 24);
        const fmAmt = clamp(fmAmountStream.at(srcIdx), 0, 8);
        const folds = clamp(foldsStream.at(srcIdx), 0, 14);
        const sym = clamp(symStream.at(srcIdx), -1, 1);
        const extFm = fmBuf ? (fmBuf.left[srcIdx]! + fmBuf.right[srcIdx]!) * 0.5 * fmAmt * Math.PI : 0;
        let sL = 0;
        let sR = 0;
        for (let v = 0; v < unison; v++) {
          const carHz = loopSnapFreq
            ? snappedCarHz[v]!
            : clamp(freqStream.at(srcIdx), 12, sr * 0.42) * Math.pow(2, (voiceSpreadPos[v]! * clamp(detuneStream.at(srcIdx), 0, 150)) / 1200);
          const modHz = loopSnapFreq ? snappedModHz[v]! : carHz * clamp(modRatioStream.at(srcIdx), 0.1, 32);
          const sample = applyWestCoastFold(Math.sin(wCar[v]! + fmIdx * Math.sin(wMod[v]!) + extFm), folds, sym);
          sL += sample * voicePanL[v]!;
          sR += sample * voicePanR[v]!;
          wCar[v] = (wCar[v]! + (tau * carHz) / sr) % tau;
          wMod[v] = (wMod[v]! + (tau * modHz) / sr) % tau;
        }
        let yL = dcL.processSample(sL * voiceNorm);
        let yR = dcR.processSample(sR * voiceNorm);
        if (lpgMode === "both" || lpgMode === "lp") {
          svfL.processSample(yL);
          svfR.processSample(yR);
        }
      }
    }

    for (let i = 0; i < total; i++) {
      const freq = clamp(freqStream.at(i), 12, sr * 0.42);
      const modRatio = clamp(modRatioStream.at(i), 0.1, 32);
      const fmIdx = clamp(fmIndexStream.at(i), 0, 24);
      const fmAmt = clamp(fmAmountStream.at(i), 0, 8);
      const folds = clamp(foldsStream.at(i), 0, 14);
      const sym = clamp(symStream.at(i), -1, 1);
      const detune = clamp(detuneStream.at(i), 0, 150);
      const gain = dbToGain(clamp(gainStream.at(i), -96, 24));
      const extFm = fmBuf ? (fmBuf.left[i]! + fmBuf.right[i]!) * 0.5 * fmAmt * Math.PI : 0;

      let sumL = 0;
      let sumR = 0;
      for (let v = 0; v < unison; v++) {
        const carHz = loopSnapFreq
          ? snappedCarHz[v]!
          : freq * Math.pow(2, (voiceSpreadPos[v]! * detune) / 1200);
        const modHz = loopSnapFreq ? snappedModHz[v]! : carHz * modRatio;

        const cPh = carPhase[v]!;
        const mPh = modPhase[v]!;
        const fmCore = Math.sin(cPh + fmIdx * Math.sin(mPh) + extFm);
        const sample = applyWestCoastFold(fmCore, folds, sym);

        sumL += sample * voicePanL[v]!;
        sumR += sample * voicePanR[v]!;

        carPhase[v] = (cPh + (tau * carHz) / sr) % tau;
        modPhase[v] = (mPh + (tau * modHz) / sr) % tau;
      }

      let yL = dcL.processSample(sumL * voiceNorm);
      let yR = dcR.processSample(sumR * voiceNorm);

      // バクトロール LPG（二段階の自然な有機減衰）
      if (lpgMode !== "off") {
        if (ctx.loop) {
          if (lpgMode === "both" || lpgMode === "lp") {
            const cut = clamp(5600, 400, sr * 0.42);
            svfL.setParams("lowpass", cut, 0.82, 0, sr);
            svfR.setParams("lowpass", cut, 0.82, 0, sr);
            yL = svfL.processSample(yL);
            yR = svfR.processSample(yR);
          }
        } else {
          const t = i / sr;
          const att = i < attackSamp ? i / attackSamp : 1;
          const tauFast = Math.max(0.008, lpgDecay * 0.36);
          const tauSlow = Math.max(0.02, lpgDecay * 1.35);
          const vactrol = att * (0.68 * Math.exp(-t / tauFast) + 0.32 * Math.exp(-t / tauSlow));
          if (lpgMode === "both" || lpgMode === "lp") {
            const cut = clamp(150 + vactrol * vactrol * 9600, 120, sr * 0.43);
            svfL.setParams("lowpass", cut, 0.88, 0, sr);
            svfR.setParams("lowpass", cut, 0.88, 0, sr);
            yL = svfL.processSample(yL);
            yR = svfR.processSample(yR);
          }
          if (lpgMode === "both" || lpgMode === "vca") {
            const amp = Math.pow(Math.max(0, vactrol), 0.72);
            yL *= amp;
            yR *= amp;
          }
        }
      } else if (!ctx.loop && i < attackSamp) {
        const att = i / attackSamp;
        yL *= att;
        yR *= att;
      }

      out.left[i] = clamp(yL * gain * 0.85, -2.5, 2.5);
      out.right[i] = clamp(yR * gain * 0.85, -2.5, 2.5);
    }

    return out;
  },
});
