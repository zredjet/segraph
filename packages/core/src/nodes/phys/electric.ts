// phys.electric — 高圧アーク放電・テスラコイル・感電バチバチ・プラズマバズ物理モデル。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "phys.electric",
  summary: "高圧アーク放電・テスラコイル・感電スパーク・プラズマバズを合成する電気放電物理モデル",
  inputs: {},
  params: {
    humFreq: p.number({
      default: 120,
      min: 40,
      max: 600,
      hardMin: 25,
      hardMax: 2000,
      unit: "Hz",
      curve: "exp",
      doc: "プラズマアークの基本脈動周波数（100〜120Hz で商用交流アーク、高めだと高周波テスラ／レーザー感）",
    }),
    intensity: p.number({
      default: 0.75,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "放電強度（アニメーションで通電立ち上がり・スパーク強弱・途切れを描く）",
    }),
    sparkRate: p.number({
      default: 55,
      min: 4,
      max: 400,
      hardMin: 1,
      hardMax: 1200,
      unit: "Hz",
      curve: "exp",
      doc: "コロナ放電・パチパチ跳躍スパークの 1 秒あたり発生頻度",
    }),
    crackle: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "アークの不安定さ・バチバチ鋭い放電パルスの比率",
    }),
    brightness: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "放電スパークの高域鋭さ（高いほど針のような高圧電撃）",
    }),
    spread: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "跳躍スパークのステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "放電パターンの乱数種",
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
    humFreq: 120,
    intensity: { keys: [[0, 1.0, "outQuad"], [0.25, 0.72, "inOutQuad"], [0.55, 0.05]] },
    sparkRate: 78,
    crackle: 0.72,
    brightness: 0.7,
    spread: 0.55,
    seed: 19,
  },
  process(ctx) {
    const humStream = ctx.number("humFreq");
    const intStream = ctx.number("intensity");
    const rateStream = ctx.number("sparkRate");
    const crackleStream = ctx.number("crackle");
    const bright = clamp(ctx.number("brightness").first(), 0, 1);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0xe1ec7001));

    const arcBp = new ZdfSvf();
    const sparkHpL = new ZdfSvf();
    const sparkHpR = new ZdfSvf();
    const sparkResL = new ZdfSvf();
    const sparkResR = new ZdfSvf();
    const dcL = new DcBlocker(sr, 28);
    const dcR = new DcBlocker(sr, 28);

    const hpCut = clamp(1200 + bright * 2800, 800, nyquist);
    sparkHpL.setParams("highpass", hpCut, 0.85, 0, sr);
    sparkHpR.setParams("highpass", hpCut, 0.85, 0, sr);

    let humPhase = 0;
    let flicker = 0.7;
    let sparkEnv = 0;
    let sparkSign = 1;
    let sparkPanL = 1;
    let sparkPanR = 1;
    let sparkFreq = 3200;
    let nextBurst = 0;
    let burstHold = Math.round(0.03 * sr);
    const tau = Math.PI * 2;
    const updateStride = 16;

    // 先頭から即座にパチッと放電が立つように初期化
    sparkEnv = 0.95;

    for (let i = 0; i < total; i++) {
      const humHz = clamp(humStream.at(i), 25, 2000);
      const intensity = clamp(intStream.at(i), 0, 2.0);
      const sparkRate = clamp(rateStream.at(i), 1, 1200);
      const crackle = clamp(crackleStream.at(i), 0, 1);
      const g = dbToGain(gainStream.at(i));

      const n = prng.nextBipolar();
      flicker = clamp(flicker * 0.985 + (0.65 + n * 0.7) * 0.015, 0.15, 1.35);

      // 不規則なアーク跳躍バースト（オン/オフ的うねり）
      if (burstHold > 0) {
        burstHold--;
      } else {
        nextBurst--;
        if (nextBurst <= 0) {
          burstHold = Math.round((0.008 + prng.nextFloat() * 0.045) * sr);
          nextBurst = Math.round((0.004 + prng.nextFloat() * (0.045 * (1 - crackle * 0.5))) * sr);
        }
      }
      const arcGate = burstHold > 0 ? 1 : 0.28;

      if (i % updateStride === 0) {
        const colHz = clamp(520 + bright * 1900 + flicker * 750, 260, nyquist);
        arcBp.setParams("bandpass", colHz, 2.2, 0, sr);
        sparkResL.setParams("bandpass", clamp(sparkFreq, 500, nyquist), 3.0, 0, sr);
        sparkResR.setParams("bandpass", clamp(sparkFreq * 1.06, 500, nyquist), 3.0, 0, sr);
      }

      // プラズマアーク基本波（全波整流＋鋭い非線形クリップで強烈な偶数/奇数倍音バズ）
      const sRaw = Math.sin(humPhase * tau);
      const arcWave = Math.tanh((Math.abs(sRaw) * 2.4 - 0.9 + Math.sin(humPhase * tau * 3) * 0.45) * (1.8 + intensity * 1.6));
      const arcCol = arcBp.processSample(arcWave + n * 0.35) * 1.7 + arcWave * 0.32;
      const buzz = arcCol * intensity * flicker * arcGate * (0.72 - crackle * 0.22);

      // ポアソン過程による鋭いコロナ放電スパーク
      if (prng.nextFloat() < (sparkRate * (0.4 + intensity * 0.9)) / sr) {
        sparkEnv = 0.6 + prng.nextFloat() * 0.9;
        sparkSign = prng.nextFloat() < 0.5 ? 1 : -1;
        sparkFreq = clamp((1600 + prng.nextFloat() * 5400) * (0.6 + bright * 0.8), 600, nyquist);
        const [pL, pR] = panGains(prng.nextBipolar() * spread * 0.65);
        sparkPanL = pL;
        sparkPanR = pR;
      }
      sparkEnv *= Math.exp(-1 / ((0.0008 + (1 - bright) * 0.0028) * sr));
      const snapPulse = sparkEnv * (sparkSign * 0.6 + n * 0.75) * (0.55 + crackle * 1.15) * intensity;

      const spL = (sparkHpL.processSample(snapPulse * sparkPanL) * 0.7 + sparkResL.processSample(snapPulse * sparkPanL) * 1.5);
      const spR = (sparkHpR.processSample(snapPulse * sparkPanR) * 0.7 + sparkResR.processSample(snapPulse * sparkPanR) * 1.5);

      const wetL = dcL.processSample(Math.tanh((buzz + spL) * 0.92)) * g;
      const wetR = dcR.processSample(Math.tanh((buzz + spR) * 0.92)) * g;

      out.left[i] = wetL;
      out.right[i] = wetR;

      humPhase += (humHz * (1 + (flicker - 0.7) * 0.14)) / sr;
      if (humPhase >= 1) humPhase -= Math.floor(humPhase);
    }

    return out;
  },
});
