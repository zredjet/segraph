// noise.synth — Serum Noise Oscillator 流ピッチ追従＆ワンショット・アタックトランジェント音源（FM from Noise 対応）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const NOISE_SYNTH_MODELS = [
  "mech_click",
  "plasma_zap",
  "glass_spark",
  "air_whoosh",
  "digital_burst",
  "metal_ping",
  "vinyl_grit",
  "sub_thump",
] as const;

export type NoiseSynthModel = (typeof NOISE_SYNTH_MODELS)[number];

export default defineNode({
  type: "noise.synth",
  summary:
    "Serum の Noise Oscillator 流アタックトランジェント＆ピッチ追従ノイズ音源。打撃の芯・火花・デジタル粒子を重ねるほか、osc.wavetable.fmIn へ送って FM from Noise にも使える",
  inputs: {},
  params: {
    model: p.enum({
      values: NOISE_SYNTH_MODELS,
      default: "plasma_zap",
      doc: "ノイズ／トランジェント種別（mech_click/plasma_zap/glass_spark/air_whoosh/digital_burst/metal_ping/vinyl_grit/sub_thump）",
    }),
    pitch: p.number({
      default: 1200,
      min: 60,
      max: 12000,
      hardMin: 30,
      hardMax: 16000,
      unit: "Hz",
      curve: "exp",
      doc: "ピッチ追従の中心周波数（pitchTrack > 0 で音色が連動）",
    }),
    pitchTrack: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "pitch パラメータへの周波数追従度",
    }),
    oneShot: p.bool({
      default: true,
      doc: "true でアタック専用ワンショット発音、false で連続テクスチャ（loop=true 対応）",
    }),
    decay: p.number({
      default: 0.14,
      min: 0.008,
      max: 2.0,
      hardMin: 0.003,
      hardMax: 8.0,
      unit: "s",
      curve: "exp",
      animatable: false,
      doc: "oneShot=true 時の減衰時間",
    }),
    tone: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "帯域の明るさ・共振の鋭さ",
    }),
    density: p.number({
      default: 0.65,
      min: 0.05,
      max: 1,
      hardMin: 0.01,
      hardMax: 1,
      doc: "粒子／放電／クリックの密度",
    }),
    stereo: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "左右デコリレーション幅（0=モノ芯）",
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
    model: "plasma_zap",
    pitch: { from: 3200, to: 480, start: 0, end: 0.18, ease: "outExpo", curve: "exp" },
    oneShot: true,
    decay: 0.16,
    tone: 0.68,
    density: 0.72,
    stereo: 0.4,
    seed: 9,
  },
  process(ctx) {
    const model = ctx.enum("model") as NoiseSynthModel;
    const pitchStream = ctx.number("pitch");
    const pitchTrack = clamp(ctx.number("pitchTrack").first(), 0, 1);
    const oneShot = ctx.bool("oneShot");
    const decaySec = clamp(ctx.number("decay").first(), 0.003, 8.0);
    const toneStream = ctx.number("tone");
    const densityStream = ctx.number("density");
    const stereo = clamp(ctx.number("stereo").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const nCycle = ctx.numSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x4e53594e));
    const tau = Math.PI * 2;

    // ループ用周期ノイズテーブル（oneShot=false かつ loop=true のとき継ぎ目ゼロ）
    const tableLen = ctx.loop && !oneShot ? nCycle : 0;
    const loopNoiseL = tableLen > 0 ? new Float64Array(tableLen) : null;
    const loopNoiseR = tableLen > 0 ? new Float64Array(tableLen) : null;
    if (loopNoiseL && loopNoiseR) {
      for (let i = 0; i < tableLen; i++) {
        loopNoiseL[i] = prng.nextBipolar();
        loopNoiseR[i] = prng.nextBipolar();
      }
    }

    const fltL1 = new ZdfSvf();
    const fltR1 = new ZdfSvf();
    const fltL2 = new ZdfSvf();
    const fltR2 = new ZdfSvf();

    let holdL = 0;
    let holdR = 0;
    let holdCnt = 0;
    let ringPh = 0;
    let subPh = 0;

    for (let i = 0; i < total; i++) {
      const s = ctx.loop ? (i % nCycle) / sr : i / sr;
      const env = oneShot ? Math.exp(-s / Math.max(0.003, decaySec * 0.42)) * clamp(s / 0.0008, 0, 1) : 1;
      if (oneShot && env < 1e-6) {
        out.left[i] = 0;
        out.right[i] = 0;
        continue;
      }

      const pHz = clamp(pitchStream.at(i), 30, sr * 0.44);
      const tone = clamp(toneStream.at(i), 0, 1);
      const dens = clamp(densityStream.at(i), 0.01, 1);
      const g = dbToGain(gainStream.at(i)) * env;

      const rawL = loopNoiseL ? loopNoiseL[i % tableLen]! : prng.nextBipolar();
      const rawR = loopNoiseR ? loopNoiseR[i % tableLen]! : prng.nextBipolar();
      const nL = rawL;
      const nR = rawL * (1 - stereo) + rawR * stereo;

      const trackCenter = 1200 * (1 - pitchTrack) + pHz * pitchTrack;
      let yL = 0;
      let yR = 0;

      switch (model) {
        case "mech_click": {
          // 鋭い機械スイッチ・トリガーの 2 峰クリック
          const snap = Math.exp(-s / 0.0045) + 0.55 * Math.exp(-Math.pow((s - 0.012) / 0.003, 2));
          fltL1.setParams("bandpass", clamp(trackCenter * (1.2 + tone * 1.4), 250, sr * 0.43), 2.4 + tone * 3.5, 0, sr);
          fltR1.setParams("bandpass", clamp(trackCenter * (1.22 + tone * 1.4), 250, sr * 0.43), 2.4 + tone * 3.5, 0, sr);
          const imp = (Math.abs(nL) > 1 - dens * 0.7 ? nL * 1.8 : nL * 0.45) * (oneShot ? snap : 1);
          const impR = (Math.abs(nR) > 1 - dens * 0.7 ? nR * 1.8 : nR * 0.45) * (oneShot ? snap : 1);
          yL = Math.tanh(fltL1.processSample(imp) * 2.2);
          yR = Math.tanh(fltR1.processSample(impR) * 2.2);
          break;
        }
        case "plasma_zap": {
          // 放電スパーク＋ピッチ追従リング変調ノイズ
          ringPh += (tau * clamp(trackCenter * 0.85, 60, sr * 0.4)) / sr;
          if (ringPh >= tau) ringPh -= tau;
          const gate = Math.abs(nL) > 0.92 - dens * 0.65 ? 1.7 : 0.38;
          fltL1.setParams("bandpass", clamp(trackCenter * (0.9 + tone * 1.8), 160, sr * 0.43), 1.6 + tone * 4.0, 0, sr);
          fltR1.setParams("bandpass", clamp(trackCenter * (0.95 + tone * 1.8), 160, sr * 0.43), 1.6 + tone * 4.0, 0, sr);
          const mod = 0.5 + 0.5 * Math.sin(ringPh);
          yL = Math.tanh(fltL1.processSample(nL * gate * (0.45 + mod * 0.85)) * 1.8);
          yR = Math.tanh(fltR1.processSample(nR * gate * (0.45 + mod * 0.85)) * 1.8);
          break;
        }
        case "glass_spark": {
          // 高域ガラス結晶粒の煌めきバースト
          const prob = 0.015 + dens * 0.16;
          const sparkL = Math.abs(nL) > 1 - prob ? Math.sign(nL) * 2.4 : nL * 0.12;
          const sparkR = Math.abs(nR) > 1 - prob ? Math.sign(nR) * 2.4 : nR * 0.12;
          fltL1.setParams("bandpass", clamp(trackCenter * 2.1, 800, sr * 0.43), 5.5 + tone * 6, 0, sr);
          fltR1.setParams("bandpass", clamp(trackCenter * 2.45, 900, sr * 0.43), 5.5 + tone * 6, 0, sr);
          fltL2.setParams("highpass", clamp(trackCenter * 1.1, 400, sr * 0.4), 0.707, 0, sr);
          fltR2.setParams("highpass", clamp(trackCenter * 1.1, 400, sr * 0.4), 0.707, 0, sr);
          yL = fltL1.processSample(sparkL) * 1.4 + fltL2.processSample(nL) * 0.22;
          yR = fltR1.processSample(sparkR) * 1.4 + fltR2.processSample(nR) * 0.22;
          break;
        }
        case "air_whoosh": {
          // 滑らかな風切り・息の空気レイヤー
          fltL1.setParams("bandpass", clamp(trackCenter * (0.5 + tone * 1.4), 140, sr * 0.42), 0.85 + tone * 1.6, 0, sr);
          fltR1.setParams("bandpass", clamp(trackCenter * (0.52 + tone * 1.4), 140, sr * 0.42), 0.85 + tone * 1.6, 0, sr);
          yL = fltL1.processSample(nL) * 1.25;
          yR = fltR1.processSample(nR) * 1.25;
          break;
        }
        case "digital_burst": {
          // サンプル＆ホールド階段状サイバービットノイズ（FM from Noise に最適）
          const stepSamples = Math.max(1, Math.round(sr / clamp(trackCenter * (0.5 + dens * 3.5), 120, sr * 0.45)));
          if (holdCnt <= 0) {
            holdL = Math.round(nL * (2 + tone * 6)) / (2 + tone * 6);
            holdR = Math.round(nR * (2 + tone * 6)) / (2 + tone * 6);
            holdCnt = stepSamples;
          }
          holdCnt--;
          yL = holdL * 0.88;
          yR = holdR * 0.88;
          break;
        }
        case "metal_ping": {
          // 高 Q 二重金属共振ピン＋微細ノイズ打撃
          fltL1.setParams("bandpass", clamp(trackCenter, 220, sr * 0.42), 9 + tone * 14, 0, sr);
          fltR1.setParams("bandpass", clamp(trackCenter * 1.015, 220, sr * 0.42), 9 + tone * 14, 0, sr);
          fltL2.setParams("bandpass", clamp(trackCenter * 2.76, 400, sr * 0.43), 10 + tone * 12, 0, sr);
          fltR2.setParams("bandpass", clamp(trackCenter * 2.81, 400, sr * 0.43), 10 + tone * 12, 0, sr);
          const exc = oneShot ? Math.exp(-s / 0.008) : 0.35 + dens * 0.65;
          yL = (fltL1.processSample(nL * exc) + fltL2.processSample(nL * exc) * 0.65) * 1.6;
          yR = (fltR1.processSample(nR * exc) + fltR2.processSample(nR * exc) * 0.65) * 1.6;
          break;
        }
        case "vinyl_grit": {
          // 疎なパチパチ＋温かいアナログザラつき
          const popL = Math.abs(nL) > 0.985 - dens * 0.04 ? Math.sign(nL) * 2.6 : 0;
          const popR = Math.abs(nR) > 0.985 - dens * 0.04 ? Math.sign(nR) * 2.6 : 0;
          fltL1.setParams("bandpass", clamp(trackCenter * 1.5, 400, sr * 0.42), 1.1, 0, sr);
          fltR1.setParams("bandpass", clamp(trackCenter * 1.5, 400, sr * 0.42), 1.1, 0, sr);
          yL = fltL1.processSample(nL * 0.35 + popL);
          yR = fltR1.processSample(nR * 0.35 + popR);
          break;
        }
        case "sub_thump": {
          // キック／衝撃の低域パンチ（高速ピッチ落下サイン＋短い高域クリック）
          const dropHz = clamp(trackCenter * 0.14 * (1 + 3.2 * Math.exp(-s / 0.022)), 28, 800);
          subPh += (tau * dropHz) / sr;
          if (subPh >= tau) subPh -= tau;
          const click = oneShot ? Math.exp(-s / 0.003) * tone * 0.55 : tone * 0.15;
          yL = Math.sin(subPh) * 0.85 + nL * click;
          yR = Math.sin(subPh) * 0.85 + nR * click;
          break;
        }
      }

      out.left[i] = clamp(yL * g, -2, 2);
      out.right[i] = clamp(yR * g, -2, 2);
    }

    return out;
  },
});
