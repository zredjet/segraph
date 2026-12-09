// phys.pneumatic — 音速ノズル噴流・バルブ開閉クリック・管内共鳴・油圧サーボ・蒸気飛沫を合成する圧縮空気＆油圧物理エンジン（loop: true シームレス対応）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface PneumaticSpec {
  readonly valveThumpHz: number;
  readonly valveClickHz: number;
  readonly valveAmp: number;
  readonly jetLoHz: number;
  readonly jetHiHz: number;
  readonly jetQ: number;
  readonly pipeHz1: number;
  readonly pipeHz2: number;
  readonly pipeQ: number;
  readonly servoHz: number; // >0 で油圧ピストンの金属サーボ駆動うなり
  readonly decayTau: number; // 非ループ時の自然減圧時定数
  readonly sputterRate: number;
  readonly level: number;
}

const PNEUMATIC_SPECS: Readonly<Record<string, PneumaticSpec>> = {
  airlock_seal: {
    valveThumpHz: 115,
    valveClickHz: 2400,
    valveAmp: 1.05,
    jetLoHz: 680,
    jetHiHz: 6800,
    jetQ: 0.72,
    pipeHz1: 1120,
    pipeHz2: 2850,
    pipeQ: 5.5,
    servoHz: 185,
    decayTau: 0.42,
    sputterRate: 22,
    level: 1.05,
  },
  hydraulic_piston: {
    valveThumpHz: 95,
    valveClickHz: 1950,
    valveAmp: 0.95,
    jetLoHz: 460,
    jetHiHz: 4600,
    jetQ: 0.85,
    pipeHz1: 780,
    pipeHz2: 1920,
    pipeQ: 4.8,
    servoHz: 290,
    decayTau: 0.36,
    sputterRate: 14,
    level: 1.1,
  },
  steam_valve: {
    valveThumpHz: 165,
    valveClickHz: 3200,
    valveAmp: 0.75,
    jetLoHz: 1200,
    jetHiHz: 9800,
    jetQ: 0.65,
    pipeHz1: 2150,
    pipeHz2: 4950,
    pipeQ: 6.2,
    servoHz: 0,
    decayTau: 0.52,
    sputterRate: 58,
    level: 1.0,
  },
  gas_leak: {
    valveThumpHz: 180,
    valveClickHz: 3600,
    valveAmp: 0.2,
    jetLoHz: 2200,
    jetHiHz: 11500,
    jetQ: 0.9,
    pipeHz1: 3600,
    pipeHz2: 6800,
    pipeQ: 8.5,
    servoHz: 0,
    decayTau: 1.5,
    sputterRate: 18,
    level: 0.95,
  },
  tire_hiss: {
    valveThumpHz: 210,
    valveClickHz: 3400,
    valveAmp: 0.32,
    jetLoHz: 1850,
    jetHiHz: 10800,
    jetQ: 0.8,
    pipeHz1: 2950,
    pipeHz2: 5900,
    pipeQ: 5.0,
    servoHz: 0,
    decayTau: 0.65,
    sputterRate: 12,
    level: 1.0,
  },
  spray_burst: {
    valveThumpHz: 260,
    valveClickHz: 4200,
    valveAmp: 0.62,
    jetLoHz: 2400,
    jetHiHz: 12600,
    jetQ: 0.6,
    pipeHz1: 4200,
    pipeHz2: 7800,
    pipeQ: 3.4,
    servoHz: 0,
    decayTau: 0.24,
    sputterRate: 95,
    level: 1.0,
  },
};

export default defineNode({
  type: "phys.pneumatic",
  summary: "圧縮空気・蒸気・油圧ピストン・SF エアロック・ガス漏れを音速ノズル噴流とバルブ機械音で合成する流体物理エンジン（loop: true 自動シームレス）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["airlock_seal", "hydraulic_piston", "steam_valve", "gas_leak", "tire_hiss", "spray_burst"],
      default: "airlock_seal",
      doc: "空圧・油圧モデル（airlock_seal=SFエアロック開放, hydraulic_piston=巨大ロボ油圧排気, steam_valve=蒸気安全弁, gas_leak=高圧ガス漏れ, tire_hiss=空気抜け, spray_burst=スプレー/消火器）",
    }),
    pressure: p.number({
      default: 0.92,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "タンク圧力（アニメーションでプシュッ！の開放〜減圧カーブを自在に制御）",
    }),
    aperture: p.number({
      default: 0.72,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.0,
      doc: "ノズル開度（小さいほど鋭い高域ヒス、大きいほど太い轟音ジェット）",
    }),
    valve: p.number({
      default: 0.82,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "開放瞬間の金属バルブ・ロック解除クリックの強さ",
    }),
    pipeTone: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.5,
      hardMin: 0.25,
      hardMax: 4.0,
      animatable: false,
      doc: "配管・ノズル共鳴ピッチ倍率（低いほど大型重機、高いほど細管）",
    }),
    moisture: p.number({
      default: 0.45,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "蒸気水滴・飛沫スパッタ量",
    }),
    spread: p.number({
      default: 0.68,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "噴流と管鳴りのステレオ広がり",
    }),
    seed: p.int({ default: 23, min: 0, max: 999999, doc: "乱数シード" }),
    gain: p.number({ default: 0, min: -24, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    model: "airlock_seal",
    pressure: { keys: [[0, 1.0, "outQuad"], [0.42, 0.35, "outExpo"], [0.95, 0.02]] },
    aperture: 0.85,
    valve: 0.9,
    pipeTone: 0.95,
    seed: 23,
  },
  process(ctx) {
    const modelName = ctx.enum("model");
    const spec = PNEUMATIC_SPECS[modelName] ?? PNEUMATIC_SPECS.airlock_seal!;
    const valveAmt = clamp(ctx.number("valve").at(0), 0, 2.0);
    const pipeTone = clamp(ctx.number("pipeTone").at(0), 0.25, 4.0);
    const moisture = clamp(ctx.number("moisture").at(0), 0, 2.0);
    const spread = clamp(ctx.number("spread").at(0), 0, 1);
    const seed = ctx.int("seed");

    const pressureStream = ctx.number("pressure");
    const apertureStream = ctx.number("aperture");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.46;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0x9e0a71c3));
    const tau = Math.PI * 2;

    const jetBpL = new ZdfSvf();
    const jetBpR = new ZdfSvf();
    const jetAirL = new ZdfSvf();
    const jetAirR = new ZdfSvf();
    const pipe1L = new ZdfSvf();
    const pipe1R = new ZdfSvf();
    const pipe2L = new ZdfSvf();
    const pipe2R = new ZdfSvf();
    const valveLow = new ZdfSvf();
    const valveHi = new ZdfSvf();
    const sputBpL = new ZdfSvf();
    const sputBpR = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    valveLow.setParams("bandpass", clamp(spec.valveThumpHz * pipeTone, 45, 900), 2.4, 0, sr);
    valveHi.setParams("bandpass", clamp(spec.valveClickHz * pipeTone, 500, nyquist), 3.6, 0, sr);
    sputBpL.setParams("bandpass", clamp(3600 * pipeTone, 800, nyquist), 2.2, 0, sr);
    sputBpR.setParams("bandpass", clamp(4100 * pipeTone, 800, nyquist), 2.2, 0, sr);

    const [panPipe1L, panPipe1R] = panGains(-0.42 * spread);
    const [panPipe2L, panPipe2R] = panGains(0.45 * spread);

    let sputEnvL = 0;
    let sputEnvR = 0;
    let servoPh = 0;
    let pinkL = 0;
    let pinkR = 0;
    const updateStride = 32;
    let sputRng = new Prng(seedMix(seed, 0x59077e41));

    for (let i = 0; i < total; i++) {
      if (ctx.loop && ctx.numSamples > 0 && i % ctx.numSamples === 0) {
        sputRng = new Prng(seedMix(seed, 0x59077e41));
      }

      const t = i / sr;
      const rawPressure = clamp(pressureStream.at(i), 0, 2.0);
      const aperture = clamp(apertureStream.at(i), 0.05, 2.0);
      const g = dbToGain(gainStream.at(i));

      // 非ループ時は定数 pressure でも自然に減圧するカーブを緩やかに合成（アニメ時は指定圧力を尊重）
      const autoDecay = ctx.loop || modelName === "gas_leak" ? 1 : Math.exp(-t / Math.max(0.08, spec.decayTau * 1.45));
      const pEff = rawPressure * (0.45 + 0.55 * autoDecay);

      if (i % updateStride === 0) {
        // 圧力が高いほど高速・高域、開度が大きいほど低域へシフト
        const apShift = 1 / Math.pow(aperture, 0.42);
        const jetFreq = clamp((spec.jetLoHz + (spec.jetHiHz - spec.jetLoHz) * clamp(pEff * 0.72, 0, 1)) * apShift * 0.55, 140, nyquist * 0.85);
        const airFreq = clamp(spec.jetHiHz * (0.65 + 0.42 * pEff) * Math.sqrt(apShift), 800, nyquist * 0.92);
        jetBpL.setParams("bandpass", jetFreq, spec.jetQ, 0, sr);
        jetBpR.setParams("bandpass", clamp(jetFreq * 1.07, 140, nyquist * 0.88), spec.jetQ, 0, sr);
        jetAirL.setParams("highpass", clamp(airFreq * 0.48, 600, nyquist * 0.78), 0.75, 0, sr);
        jetAirR.setParams("highpass", clamp(airFreq * 0.52, 600, nyquist * 0.78), 0.75, 0, sr);

        const p1 = clamp(spec.pipeHz1 * pipeTone * (0.78 + 0.34 * pEff), 140, nyquist * 0.85);
        const p2 = clamp(spec.pipeHz2 * pipeTone * (0.82 + 0.28 * pEff), 280, nyquist * 0.88);
        pipe1L.setParams("bandpass", p1, spec.pipeQ, 0, sr);
        pipe1R.setParams("bandpass", clamp(p1 * 1.03, 140, nyquist * 0.88), spec.pipeQ, 0, sr);
        pipe2L.setParams("bandpass", p2, spec.pipeQ * 1.1, 0, sr);
        pipe2R.setParams("bandpass", clamp(p2 * 0.97, 280, nyquist * 0.88), spec.pipeQ * 1.1, 0, sr);
      }

      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const corr = 1 - spread * 0.75;
      const nL = w1;
      const nR = w1 * corr + w2 * Math.sqrt(Math.max(0, 1 - corr * corr));
      pinkL = pinkL * 0.92 + nL * 0.28;
      pinkR = pinkR * 0.92 + nR * 0.28;

      // 1) バルブ開放の機械衝撃（非ループ時の先頭 0〜32ms）
      let valveSig = 0;
      if (!ctx.loop && valveAmt > 0 && t < 0.06) {
        const clickEnv = Math.exp(-t / 0.0028);
        const thumpEnv = Math.exp(-t / 0.014);
        const latchClick = Math.sin(t * spec.valveClickHz * pipeTone * tau) * clickEnv * 0.55;
        const bodyThump = Math.sin(t * spec.valveThumpHz * pipeTone * tau * (1 + 0.5 * Math.exp(-t / 0.005))) * thumpEnv * 0.75;
        valveSig =
          (valveLow.processSample(w1 * thumpEnv * 2.2) +
            valveHi.processSample(w2 * clickEnv * 2.6) +
            latchClick +
            bodyThump) *
          spec.valveAmp *
          valveAmt *
          0.72;
      }

      // 2) 音速ノズル噴流（太い中低域ジェット＋鋭い高域エアシアー）
      const jetDrive = clamp(pEff * (0.65 + 0.5 * aperture), 0, 2.2);
      const jetBodyL = jetBpL.processSample(pinkL * 1.55 + nL * 0.65) * 1.35 * jetDrive;
      const jetBodyR = jetBpR.processSample(pinkR * 1.55 + nR * 0.65) * 1.35 * jetDrive;
      const jetHissL = jetAirL.processSample(nL) * 0.42 * pEff;
      const jetHissR = jetAirR.processSample(nR) * 0.42 * pEff;

      // 3) 管内ヘルムホルツ共鳴（配管を吹き抜ける笛鳴り・金属ダクト感）
      const r1L = pipe1L.processSample(nL) * 0.55 * pEff;
      const r1R = pipe1R.processSample(nR) * 0.55 * pEff;
      const r2L = pipe2L.processSample(nL) * 0.34 * pEff;
      const r2R = pipe2R.processSample(nR) * 0.34 * pEff;
      const pipeMixL = r1L * panPipe1L + r2L * panPipe2L;
      const pipeMixR = r1R * panPipe1R + r2R * panPipe2R;

      // 4) 油圧ピストン・エアロックの機械サーボ唸り
      let servoSig = 0;
      if (spec.servoHz > 0) {
        const sHz = clamp(spec.servoHz * pipeTone * (0.65 + 0.65 * pEff), 55, 1400);
        servoPh = (servoPh + sHz / sr) % 1;
        const sEnv = ctx.loop ? pEff * 0.16 : pEff * Math.exp(-t / 0.34) * 0.28;
        servoSig = (Math.sin(servoPh * tau) * 0.65 + Math.tanh(Math.sin(servoPh * tau * 2.0) * 1.8) * 0.35) * sEnv;
      }

      // 5) 蒸気・スプレーの湿潤スパッタ粒（moisture）
      const sputProb = (spec.sputterRate * (0.4 + moisture) * pEff) / sr;
      if (sputRng.nextFloat() < sputProb) sputEnvL = Math.min(1.5, sputEnvL + 0.45 + sputRng.nextFloat() * 0.65);
      if (sputRng.nextFloat() < sputProb) sputEnvR = Math.min(1.5, sputEnvR + 0.45 + sputRng.nextFloat() * 0.65);
      sputEnvL *= 0.985;
      sputEnvR *= 0.985;
      const spL = sputBpL.processSample(w1) * sputEnvL * moisture * 0.48;
      const spR = sputBpR.processSample(w2) * sputEnvR * moisture * 0.48;

      const mixL = (jetBodyL + jetHissL + pipeMixL + valveSig + servoSig + spL) * spec.level;
      const mixR = (jetBodyR + jetHissR + pipeMixR + valveSig + servoSig + spR) * spec.level;
      const startRamp = !ctx.loop && i < 16 ? i / 16 : 1;

      out.left[i] = dcL.processSample(Math.tanh(mixL * 0.95)) * startRamp * g;
      out.right[i] = dcR.processSample(Math.tanh(mixR * 0.95)) * startRamp * g;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.11), Math.floor(nCycle * 0.25));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      const cycleStart = total - nCycle;
      if (xfade > 8 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = k / (xfade - 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
        const bridge = 16;
        const targetL = out.left[cycleStart]!;
        const targetR = out.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          out.left[di] = out.left[di]! * (1 - u) + targetL * u;
          out.right[di] = out.right[di]! * (1 - u) + targetR * u;
        }
      }
    }

    return out;
  },
});
