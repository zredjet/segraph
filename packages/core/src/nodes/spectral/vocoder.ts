// spectral.vocoder — マルチバンド・チャネルボコーダー（ロボット声・喋る魔法／炎・異星ボイス・フォーリー転写用）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "spectral.vocoder",
  summary: "mod（声・ドラム・摩擦など）のスペクトル包絡を in（シンセ・ノイズ・和音）へ転写するマルチバンドボコーダー",
  inputs: {
    in: { doc: "キャリア音源（音色・音程を与える側。osc.supersaw / noise.color 等）" },
    mod: { doc: "モジュレータ音源（声やリズムなどスペクトル包絡を与える側）" },
  },
  params: {
    bands: p.int({
      default: 16,
      min: 6,
      max: 24,
      hardMin: 4,
      hardMax: 32,
      doc: "対数等間隔の分析／合成バンド数（多いほど声の明瞭度が上がる）",
    }),
    lowFreq: p.number({
      default: 120,
      min: 50,
      max: 800,
      hardMin: 35,
      hardMax: 1500,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "最低バンドの中心周波数",
    }),
    highFreq: p.number({
      default: 7600,
      min: 1500,
      max: 16000,
      hardMin: 800,
      hardMax: 18000,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "最高バンドの中心周波数",
    }),
    q: p.number({
      default: 4.5,
      min: 1.5,
      max: 14,
      hardMin: 1,
      hardMax: 20,
      animatable: false,
      doc: "各バンドの選択度 Q（高いほどロボット的・鋭いフォルマント）",
    }),
    formantShift: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -24,
      hardMax: 24,
      unit: "st",
      doc: "キャリア合成側バンドのフォルマントシフト（負で巨人・怪物声、正で小型ロボ声）",
    }),
    attack: p.number({
      default: 0.004,
      min: 0.0005,
      max: 0.1,
      hardMin: 0.0002,
      hardMax: 0.5,
      unit: "s",
      animatable: false,
      doc: "各バンド包絡線の立ち上がり追従時間",
    }),
    release: p.number({
      default: 0.028,
      min: 0.003,
      max: 0.4,
      hardMin: 0.001,
      hardMax: 2.0,
      unit: "s",
      animatable: false,
      doc: "各バンド包絡線の減衰追従時間",
    }),
    unvoiced: p.number({
      default: 0.18,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "モジュレータの高域子音（4.5kHz 以上）を混ぜて言葉の輪郭を補う量",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "キャリア原音とボコーダー音の混合比",
    }),
  },
  example: {
    bands: 16,
    lowFreq: 120,
    highFreq: 7600,
    q: 4.8,
    formantShift: -2,
    attack: 0.004,
    release: 0.026,
    unvoiced: 0.22,
    mix: 1,
  },
  process(ctx) {
    const carrier = ctx.inputs.in!;
    const mod = ctx.inputs.mod!;
    const bands = ctx.int("bands");
    const lowFreq = ctx.number("lowFreq").first();
    const highFreq = Math.max(lowFreq * 2, ctx.number("highFreq").first());
    const q = ctx.number("q").first();
    const formantStream = ctx.number("formantShift");
    const atk = Math.max(0.0002, ctx.number("attack").first());
    const rel = Math.max(0.001, ctx.number("release").first());
    const unvoiced = clamp(ctx.number("unvoiced").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const atkCoeff = 1 - Math.exp(-1 / (atk * sr));
    const relCoeff = 1 - Math.exp(-1 / (rel * sr));

    // 各バンドの分析フィルタ（2段カスケード）＆キャリア合成フィルタ（L/R）
    const bandFreqs = new Float64Array(bands);
    const modF1 = Array.from({ length: bands }, () => new ZdfSvf());
    const modF2 = Array.from({ length: bands }, () => new ZdfSvf());
    const carL1 = Array.from({ length: bands }, () => new ZdfSvf());
    const carL2 = Array.from({ length: bands }, () => new ZdfSvf());
    const carR1 = Array.from({ length: bands }, () => new ZdfSvf());
    const carR2 = Array.from({ length: bands }, () => new ZdfSvf());
    const env = new Float64Array(bands);

    const logRatio = Math.log(highFreq / lowFreq);
    for (let b = 0; b < bands; b++) {
      const f = clamp(lowFreq * Math.exp((b / Math.max(1, bands - 1)) * logRatio), 35, nyquist);
      bandFreqs[b] = f;
      modF1[b]!.setParams("bandpass", f, q, 0, sr);
      modF2[b]!.setParams("bandpass", f, q, 0, sr);
    }

    const unvoicedHpf = new ZdfSvf();
    unvoicedHpf.setParams("highpass", clamp(4500, 1000, nyquist), 0.707, 0, sr);

    const setCarrierBands = (shiftSemi: number): void => {
      const ratio = Math.pow(2, shiftSemi / 12);
      for (let b = 0; b < bands; b++) {
        const cf = clamp(bandFreqs[b]! * ratio, 35, nyquist);
        carL1[b]!.setParams("bandpass", cf, q, 0, sr);
        carL2[b]!.setParams("bandpass", cf, q, 0, sr);
        carR1[b]!.setParams("bandpass", cf, q, 0, sr);
        carR2[b]!.setParams("bandpass", cf, q, 0, sr);
      }
    };

    setCarrierBands(formantStream.first());
    const updateStride = 32;
    // 各バンドの 1/f ロールオフを補う周波数チルト補正（中高域フォルマントを明瞭に立てる）
    const bandWeights = new Float64Array(bands);
    const baseBandGain = Math.sqrt(q) * (34.0 / Math.sqrt(bands / 12));
    for (let b = 0; b < bands; b++) {
      const freqRatio = bandFreqs[b]! / Math.max(40, lowFreq);
      bandWeights[b] = baseBandGain * Math.pow(freqRatio, 0.52);
    }

    // モジュレータの唇放射プリエンファシス（+6dB/oct 相当で子音・中高域母音の抜けを確保）
    let prevMod = 0;

    for (let i = 0; i < total; i++) {
      if (!formantStream.isConstant && i > 0 && i % updateStride === 0) {
        setCarrierBands(formantStream.at(i));
      }

      const rawMod = 0.5 * (mod.left[i]! + mod.right[i]!);
      const mMono = rawMod - 0.72 * prevMod;
      prevMod = rawMod;
      const cL = carrier.left[i]!;
      const cR = carrier.right[i]!;

      let sumL = 0;
      let sumR = 0;

      for (let b = 0; b < bands; b++) {
        const mBand = modF2[b]!.processSample(modF1[b]!.processSample(mMono));
        const rect = Math.abs(mBand);
        const curEnv = env[b]!;
        const nextEnv = rect > curEnv ? curEnv + (rect - curEnv) * atkCoeff : curEnv + (rect - curEnv) * relCoeff;
        env[b] = nextEnv;

        const yL = carL2[b]!.processSample(carL1[b]!.processSample(cL));
        const yR = carR2[b]!.processSample(carR1[b]!.processSample(cR));
        const w = bandWeights[b]! * nextEnv;
        sumL += yL * w;
        sumR += yR * w;
      }

      const hiss = unvoiced > 0 ? unvoicedHpf.processSample(rawMod) * unvoiced * 0.85 : 0;
      const wetL = Math.tanh((sumL + hiss) * 1.1);
      const wetR = Math.tanh((sumR + hiss) * 1.1);
      const mix = clamp(mixStream.at(i), 0, 1);

      out.left[i] = cL * (1 - mix) + wetL * mix;
      out.right[i] = cR * (1 - mix) + wetR * mix;
    }

    return out;
  },
});
