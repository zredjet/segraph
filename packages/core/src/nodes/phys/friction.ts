// phys.friction — stick-slip 連続摩擦物理モデル（抜刀の金属擦り・重い石扉・ドアの軋み・雪／砂利の踏みしめ用）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface FrictionMaterialSpec {
  readonly ratios: readonly number[];
  readonly baseQ: number;
  readonly stickRateHz: number;
  readonly gritRatio: number;
  readonly highBandHz: number;
}

const MATERIAL_SPECS: Readonly<Record<string, FrictionMaterialSpec>> = {
  metal: {
    ratios: [1.0, 2.32, 3.68, 5.14, 6.82, 8.95],
    baseQ: 28,
    stickRateHz: 115,
    gritRatio: 0.32,
    highBandHz: 4600,
  },
  wood: {
    ratios: [1.0, 1.62, 2.48, 3.55, 4.92, 6.4],
    baseQ: 14,
    stickRateHz: 42,
    gritRatio: 0.42,
    highBandHz: 1850,
  },
  stone: {
    ratios: [1.0, 1.43, 2.17, 3.12, 4.36, 5.88],
    baseQ: 10,
    stickRateHz: 55,
    gritRatio: 0.68,
    highBandHz: 2200,
  },
  gravel: {
    ratios: [1.0, 1.88, 2.94, 4.45, 6.12, 8.3],
    baseQ: 6,
    stickRateHz: 145,
    gritRatio: 0.85,
    highBandHz: 3400,
  },
  ice: {
    ratios: [1.0, 2.11, 3.74, 5.42, 7.68, 10.2],
    baseQ: 34,
    stickRateHz: 95,
    gritRatio: 0.45,
    highBandHz: 5800,
  },
  creak: {
    ratios: [1.0, 1.54, 2.26, 3.18, 4.42, 6.05],
    baseQ: 22,
    stickRateHz: 24,
    gritRatio: 0.28,
    highBandHz: 2100,
  },
};

export default defineNode({
  type: "phys.friction",
  summary: "stick-slip（固着と滑り）による連続摩擦・擦れ・軋みの物理モデル。抜刀の金属擦り・重い石扉・ドアの軋み・砂利や雪の踏みしめに使う",
  inputs: {},
  params: {
    material: p.enum({
      values: ["metal", "wood", "stone", "gravel", "ice", "creak"],
      default: "metal",
      doc: "摩擦対象の材質（metal=抜刀擦り, wood=木擦れ, stone=石扉引きずり, gravel=砂利/雪, ice=氷削り, creak=蝶番の軋み）",
    }),
    mode: p.enum({
      values: ["continuous", "stick_slip"],
      default: "continuous",
      doc: "摩擦モード（continuous=連続擦れ・抜刀, stick_slip=応力蓄積→間欠的な結晶滑り・テンションクリーク『ミシッ…ピキッ』）",
    }),
    intermittency: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "stick_slip モード時の間欠度（高いほど静寂の溜めが長く、突発的な『ミシッ…ギシッ』になる）",
    }),
    tension: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "stick_slip モード時の応力蓄積の張り詰め度（高いほど破断寸前の鋭い連続クラック・高密度パルス群になる）",
    }),
    bodyFreq: p.number({
      default: 520,
      min: 60,
      max: 4000,
      hardMin: 35,
      hardMax: 8000,
      unit: "Hz",
      curve: "exp",
      doc: "物体の基本共鳴周波数",
    }),
    speed: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "擦る速度（アニメーションで抜き始め→加速→止まりを表現できる）",
    }),
    pressure: p.number({
      default: 0.65,
      min: 0.05,
      max: 1,
      hardMin: 0.01,
      hardMax: 1.5,
      doc: "押し付け圧力（強いほど stick-slip の引っ掛かりと倍音が際立つ）",
    }),
    roughness: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "表面の粗さ（低いほど滑らかな金属鳴き、高いほどザラついた擦過音）",
    }),
    spread: p.number({
      default: 0.4,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "共振モードのステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "表面微細凹凸の種",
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
    material: "metal",
    bodyFreq: { from: 680, to: 1280, start: 0, end: 0.35, ease: "outQuad", curve: "exp" },
    speed: { keys: [[0, 0.25, "outQuad"], [0.16, 0.95, "inQuad"], [0.36, 0.08]] },
    pressure: 0.72,
    roughness: 0.38,
    seed: 12,
  },
  process(ctx) {
    const material = ctx.enum("material");
    const mode = ctx.enum("mode");
    const spec = MATERIAL_SPECS[material] ?? MATERIAL_SPECS.metal!;
    const bodyFreqStream = ctx.number("bodyFreq");
    const speedStream = ctx.number("speed");
    const pressureStream = ctx.number("pressure");
    const roughnessStream = ctx.number("roughness");
    const intermittencyStream = ctx.number("intermittency");
    const tensionStream = ctx.number("tension");
    const spread = ctx.number("spread").first();
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.43;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0xf1c71001));

    if (mode === "stick_slip") {
      // 間欠スティックスリップ／テンション・クリーク物理モデル（応力蓄積→臨界突破→結晶滑りバースト→再固着）
      const numModes = Math.min(4, spec.ratios.length);
      const modeSvfs = Array.from({ length: numModes }, () => new ZdfSvf());
      const modePanL = new Float64Array(numModes);
      const modePanR = new Float64Array(numModes);
      const modeDetune = new Float64Array(numModes);
      const modeWeights = new Float64Array(numModes);
      const snapBpL = new ZdfSvf();
      const snapBpR = new ZdfSvf();

      for (let m = 0; m < numModes; m++) {
        modeDetune[m] = 1 + prng.nextBipolar() * 0.035;
        modeWeights[m] = Math.pow(0.72, m);
        const pan = (m % 2 === 0 ? -1 : 1) * spread * Math.min(1, 0.35 + (m / numModes) * 0.65);
        const [gL, gR] = panGains(pan);
        modePanL[m] = gL;
        modePanR[m] = gR;
      }

      // 初期応力を閾値直前にセットして開始 2ms 以内に最初の亀裂／軋みが鳴る（先頭無音ゼロ）
      let stressAcc = 0.992;
      let stressThreshold = 1.0;
      let burstRemaining = 0;
      let subGapSamples = 0;
      let slipEnv = 0;
      let snapEnv = 0;
      let slipPolarity = 1;
      let burstPanL = 1;
      let burstPanR = 1;
      let burstPitchShift = 1;
      let creakTailEnv = 0;
      const isIceOrBrittle = material === "ice" || material === "stone" || material === "gravel";
      const modeUpdateStride = 16;

      for (let i = 0; i < total; i++) {
        const spd = clamp(speedStream.at(i), 0, 1.5);
        const pres = clamp(pressureStream.at(i), 0.01, 1.5);
        const rough = clamp(roughnessStream.at(i), 0, 1);
        const interm = clamp(intermittencyStream.at(i), 0, 1);
        const tens = clamp(tensionStream.at(i), 0, 1);
        const baseHz = clamp(bodyFreqStream.at(i), 35, nyquist);
        const g = dbToGain(gainStream.at(i));

        if (i % modeUpdateStride === 0) {
          const pitchLift = 1 + tens * 0.28 + (spd - 0.5) * 0.12;
          // ice / stone は高 Q 金属鳴りを抑えて乾いた結晶滑り・軋みに寄せる
          const maxModeQ = isIceOrBrittle ? 6.5 : 13.0;
          const qScale = clamp(1.15 - rough * 0.55 - (isIceOrBrittle ? 0.35 : 0), 0.25, 1.2);
          for (let m = 0; m < numModes; m++) {
            const mf = clamp(baseHz * spec.ratios[m]! * modeDetune[m]! * pitchLift * burstPitchShift, 45, nyquist);
            const mq = clamp(spec.baseQ * 0.32 * qScale * (1 - m * 0.1), 1.4, maxModeQ);
            modeSvfs[m]!.setParams("bandpass", mf, mq, 0, sr);
          }
          const snapF = clamp(spec.highBandHz * (0.55 + tens * 0.65) * burstPitchShift, 450, nyquist);
          snapBpL.setParams("bandpass", snapF, isIceOrBrittle ? 1.6 : 1.15, 0, sr);
          snapBpR.setParams("bandpass", clamp(snapF * 1.12, 450, nyquist), isIceOrBrittle ? 1.6 : 1.15, 0, sr);
        }

        const activeVel = Math.pow(clamp(spd, 0, 1.5), 0.8);
        // 応力蓄積レート：intermittency が高いほどイベント間隔が広がり、tension が高いほど加速する
        const eventRateHz = (2.6 + (1 - interm) * 26.0) * (0.28 + activeVel * 1.45) * (0.6 + tens * 1.15) / (0.65 + pres * 0.45);
        stressAcc += eventRateHz / sr;

        let impulse = 0;
        let snapImp = 0;
        if (burstRemaining > 0) {
          subGapSamples--;
          if (subGapSamples <= 0) {
            burstRemaining--;
            subGapSamples = Math.max(
              24,
              Math.round((0.0018 + prng.nextFloat() * (0.011 - tens * 0.007)) * sr),
            );
            const bite = (0.42 + 0.58 * prng.nextFloat()) * (0.55 + pres * 0.75) * Math.max(0.25, activeVel);
            slipPolarity = prng.nextFloat() < 0.55 ? 1 : -1;
            impulse = slipPolarity * bite;
            snapImp = bite * (0.7 + tens * 0.7 + rough * 0.45);
            creakTailEnv = Math.min(1, creakTailEnv + 0.32 * bite);
          }
        } else if (stressAcc >= stressThreshold && activeVel > 0.01) {
          stressAcc = 0;
          stressThreshold = 0.45 + prng.nextFloat() * (0.75 + interm * 1.15);
          // 1 回の臨界開放で 1〜4 発のマイクロ滑りクラスタを発生
          burstRemaining = 1 + Math.floor(prng.nextFloat() * (1.8 + tens * 2.8));
          subGapSamples = 0;
          const [pL, pR] = panGains(prng.nextBipolar() * spread * 0.78);
          burstPanL = pL;
          burstPanR = pR;
          burstPitchShift = 0.82 + prng.nextFloat() * 0.42;
          const bite = (0.62 + 0.48 * prng.nextFloat()) * (0.65 + pres * 0.75) * Math.max(0.25, activeVel);
          slipPolarity = prng.nextFloat() < 0.6 ? 1 : -1;
          impulse = slipPolarity * bite;
          snapImp = bite * (0.85 + tens * 0.75 + rough * 0.45);
          creakTailEnv = Math.min(1, creakTailEnv + 0.45 * bite);
        }

        // 固着→開放の非対称スリップ波形（木・creak は少し粘り、氷・石は極短く鋭い）
        const slipDecay = isIceOrBrittle ? 0.86 : 0.945;
        const snapDecay = isIceOrBrittle ? 0.78 : 0.85;
        slipEnv = slipEnv * slipDecay + impulse;
        snapEnv = snapEnv * snapDecay + snapImp;
        creakTailEnv *= isIceOrBrittle ? 0.9965 : 0.9982;

        const rawN = prng.nextBipolar();
        const rawNR = prng.nextBipolar();
        // バースト発火中だけ広帯域結晶クラック＋短共鳴が鳴り、固着区間は静寂へ戻る
        const exc = Math.tanh((slipEnv * (0.65 + pres * 0.45) + rawN * snapEnv * (0.55 + rough * 0.7)) * 1.45);
        let resL = 0;
        let resR = 0;
        const resScale = isIceOrBrittle ? 0.52 : 0.95;
        for (let m = 0; m < numModes; m++) {
          const y = modeSvfs[m]!.processSample(exc) * modeWeights[m]! * resScale;
          resL += y * modePanL[m]!;
          resR += y * modePanR[m]!;
        }

        const sideAmt = spread * 0.5;
        const corrNR = rawN * (1 - sideAmt) + rawNR * sideAmt;
        const snapExcL = (snapEnv * (0.45 * slipPolarity + rawN * 0.95) + rawN * creakTailEnv * 0.14) * Math.max(0.2, activeVel);
        const snapExcR = (snapEnv * (0.45 * slipPolarity + corrNR * 0.95) + corrNR * creakTailEnv * 0.14) * Math.max(0.2, activeVel);
        const crackL = snapBpL.processSample(snapExcL) * (isIceOrBrittle ? 1.45 : 0.85) * burstPanL;
        const crackR = snapBpR.processSample(snapExcR) * (isIceOrBrittle ? 1.45 : 0.85) * burstPanR;

        const clickEdge = snapEnv * (rawN * 0.26 + slipPolarity * 0.18) * (isIceOrBrittle ? 0.85 : 0.35);
        const startRamp = i < 24 ? i / 24 : 1;
        out.left[i] = Math.tanh((resL * burstPanL + crackL + clickEdge * burstPanL) * 1.85) * startRamp * g;
        out.right[i] = Math.tanh((resR * burstPanR + crackR + clickEdge * burstPanR) * 1.85) * startRamp * g;
      }

      return out;
    }

    const numModes = spec.ratios.length;
    const modeSvfs = Array.from({ length: numModes }, () => new ZdfSvf());
    const modePanL = new Float64Array(numModes);
    const modePanR = new Float64Array(numModes);
    const modeDetune = new Float64Array(numModes);
    const modeWeights = new Float64Array(numModes);
    const modeComp = new Float64Array(numModes);

    for (let m = 0; m < numModes; m++) {
      modeDetune[m] = 1 + prng.nextBipolar() * 0.015;
      modeWeights[m] = Math.pow(0.76, m);
      modeComp[m] = 1;
      const pan = m === 0 ? 0 : (m % 2 === 1 ? -1 : 1) * spread * Math.min(1, 0.35 + (m / numModes) * 0.65);
      const [gL, gR] = panGains(pan);
      modePanL[m] = gL;
      modePanR[m] = gR;
    }

    const gritBp = new ZdfSvf();
    const gritBpR = new ZdfSvf();

    // stick-slip 状態変数（速度と圧力に応じた固着→開放パルス列）
    let slipPhase = 0;
    let roughState = 0;
    let prevSlipBurst = 0;

    // 制御更新コスト削減のため 16 サンプルごとにモード共振係数を更新
    const modeUpdateStride = 16;

    for (let i = 0; i < total; i++) {
      const spd = clamp(speedStream.at(i), 0, 1.5);
      const pres = clamp(pressureStream.at(i), 0.01, 1.5);
      const rough = clamp(roughnessStream.at(i), 0, 1);
      const baseHz = clamp(bodyFreqStream.at(i), 35, nyquist);
      const g = dbToGain(gainStream.at(i));

      if (i % modeUpdateStride === 0) {
        // 速度上昇・圧力変化で共鳴ピークがわずかに上がる物理挙動
        const pitchMod = 1 + (spd - 0.5) * (material === "creak" ? 0.24 : 0.09);
        const qScale = clamp(1.3 - rough * 0.65, 0.35, 1.5);
        for (let m = 0; m < numModes; m++) {
          const mf = clamp(baseHz * spec.ratios[m]! * modeDetune[m]! * pitchMod, 35, nyquist);
          const mq = clamp(spec.baseQ * qScale * (1 - m * 0.07), 2, 30);
          modeSvfs[m]!.setParams("bandpass", mf, mq, 0, sr);
          // 狭帯域バンドパスのエネルギー減衰を帯域幅（mf / mq）で補正し、低域の胴鳴りも豊かに鳴らす
          modeComp[m] = clamp(Math.sqrt((mq * 1400) / Math.max(90, mf)), 1.5, 14) * 0.55;
        }
        const gritF = clamp(spec.highBandHz * (0.6 + spd * 0.75), 350, nyquist);
        gritBp.setParams("bandpass", gritF, 1.2, 0, sr);
        gritBpR.setParams("bandpass", gritF * 1.07, 1.2, 0, sr);
      }

      // 速度 0 に近いと励振も静かに止まる
      const activeVel = Math.pow(clamp(spd, 0, 1.5), 0.75);
      const rawNoise = prng.nextBipolar();
      const rawNoiseR = prng.nextBipolar();
      // 表面凹凸の低周波揺らぎ（摩擦のムラ）
      roughState = roughState * 0.985 + rawNoise * 0.015;

      // stick-slip パルス周期: 速度に比例し圧力が高いほど間隔が粘る
      const stickHz = clamp(
        spec.stickRateHz * (0.25 + spd * 1.65) / (0.65 + pres * 0.55) * (1 + roughState * 2.2),
        6,
        1400,
      );
      slipPhase += stickHz / sr;
      let slipImpulse = 0;
      if (slipPhase >= 1) {
        slipPhase -= Math.floor(slipPhase);
        // 開放瞬間のマイクロ衝撃（圧力と粗さで強弱ばらつき）
        const bite = 0.45 + 0.55 * prng.nextFloat();
        slipImpulse = (prng.nextFloat() < 0.7 ? 1 : -0.7) * bite * (0.55 + pres * 0.85);
      }
      // 固着→開放の非対称な引っ張り波形（saw-like impulse decay）
      prevSlipBurst = prevSlipBurst * (material === "creak" ? 0.92 : 0.78) + slipImpulse;

      // 連続摩擦ノイズ + stick-slip 衝撃を合成して励振信号を作る
      const microGrit = rawNoise * (0.25 + rough * 0.95) * (0.4 + Math.abs(roughState) * 3.5);
      const excitation = Math.tanh((prevSlipBurst * (0.7 + pres * 0.5) + microGrit * 0.6) * activeVel * 1.35);

      let resL = 0;
      let resR = 0;
      for (let m = 0; m < numModes; m++) {
        const y = modeSvfs[m]!.processSample(excitation) * modeWeights[m]! * modeComp[m]!;
        resL += y * modePanL[m]!;
        resR += y * modePanR[m]!;
      }

      // 表面の細かな擦過ノイズ層（モノラル芯を残しつつ spread 分だけステレオ化）
      const sideAmt = spread * 0.45;
      const corrNoiseR = rawNoise * (1 - sideAmt) + rawNoiseR * sideAmt;
      const surfScale = (spec.gritRatio * 0.6 + rough * 0.55) * 0.65;
      const surfL = gritBp.processSample((rawNoise * 0.65 + prevSlipBurst * 0.35) * activeVel) * surfScale;
      const surfR = gritBpR.processSample((corrNoiseR * 0.65 + prevSlipBurst * 0.35) * activeVel) * surfScale;

      const mixL = Math.tanh((resL + surfL) * 2.5) * g;
      const mixR = Math.tanh((resR + surfR) * 2.5) * g;
      out.left[i] = mixL;
      out.right[i] = mixR;
    }

    return out;
  },
});
