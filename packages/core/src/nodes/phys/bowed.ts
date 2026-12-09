// phys.bowed — Helmholtz スティックスリップ弓摩擦＋導波管弦＋不協和金属ロッド物理による擦弦・ホラー水琴・張力ワイヤー合成ノード（loop: true シームレス対応）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function snapLoopHz(hz: number, duration: number, isLoop: boolean): number {
  if (!isLoop || duration <= 1e-6) return hz;
  return Math.max(1, Math.round(hz * duration)) / duration;
}

interface BowedModelSpec {
  readonly ratios: readonly number[];
  readonly bodyF1: number;
  readonly bodyF2: number;
  readonly bodyQ: number;
  readonly reflectLp: number;
  readonly rosinBias: number;
  readonly rodMix: number; // >0 で水琴・金属ロッドの不協和倍音を加算
  readonly glideDepth: number; // ピッチ揺らぎ・水揺れ深さ
  readonly dampBase: number;
  readonly level: number;
}

const BOWED_SPECS: Readonly<Record<string, BowedModelSpec>> = {
  waterphone: {
    ratios: [1.0, 1.54, 2.31, 3.17],
    bodyF1: 680,
    bodyF2: 2450,
    bodyQ: 3.4,
    reflectLp: 8600,
    rosinBias: 0.72,
    rodMix: 0.85,
    glideDepth: 0.11,
    dampBase: 0.9965,
    level: 1.05,
  },
  horror_strings: {
    ratios: [1.0, 1.059, 1.122, 1.498],
    bodyF1: 310,
    bodyF2: 1420,
    bodyQ: 2.3,
    reflectLp: 6400,
    rosinBias: 0.95,
    rodMix: 0.15,
    glideDepth: 0.035,
    dampBase: 0.9945,
    level: 1.0,
  },
  cello_drone: {
    ratios: [1.0, 1.0035, 0.5, 1.501],
    bodyF1: 165,
    bodyF2: 520,
    bodyQ: 2.0,
    reflectLp: 3800,
    rosinBias: 0.42,
    rodMix: 0.0,
    glideDepth: 0.008,
    dampBase: 0.9955,
    level: 1.15,
  },
  wire_tension: {
    ratios: [1.0, 2.02, 3.09, 4.21],
    bodyF1: 920,
    bodyF2: 3100,
    bodyQ: 3.0,
    reflectLp: 9200,
    rosinBias: 0.65,
    rodMix: 0.62,
    glideDepth: 0.025,
    dampBase: 0.997,
    level: 0.95,
  },
  bow_draw: {
    ratios: [1.0, 1.38, 1.91, 2.68],
    bodyF1: 260,
    bodyF2: 1180,
    bodyQ: 1.7,
    reflectLp: 4200,
    rosinBias: 1.15,
    rodMix: 0.08,
    glideDepth: 0.04,
    dampBase: 0.991,
    level: 1.2,
  },
  saw_singing: {
    ratios: [1.0, 1.002, 2.004, 2.996],
    bodyF1: 760,
    bodyF2: 2200,
    bodyQ: 2.8,
    reflectLp: 5600,
    rosinBias: 0.25,
    rodMix: 0.3,
    glideDepth: 0.055,
    dampBase: 0.9975,
    level: 1.0,
  },
};

export default defineNode({
  type: "phys.bowed",
  summary: "Helmholtz スティックスリップ弓摩擦と導波管弦で擦弦・ホラー水琴・張力ワイヤー・弓引き絞りを合成する物理音源（loop: true 自動シームレス）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["waterphone", "horror_strings", "cello_drone", "wire_tension", "bow_draw", "saw_singing"],
      default: "waterphone",
      doc: "擦弦モデル（waterphone=ホラー水琴, horror_strings=不協和ホラー弦, cello_drone=重厚チェロ持続, wire_tension=鋼鉄ワイヤー張力, bow_draw=弓引き絞り軋み, saw_singing=幻想的ノコギリ音）",
    }),
    pitch: p.number({
      default: 260,
      min: 55,
      max: 1800,
      hardMin: 35,
      hardMax: 3500,
      unit: "Hz",
      doc: "基本音程（アニメーションで恐怖のピッチ上昇やワイヤー緊張を描く）",
    }),
    pressure: p.number({
      default: 0.72,
      min: 0.1,
      max: 1.5,
      hardMin: 0.02,
      hardMax: 2.0,
      doc: "弓圧（高いほど倍音が荒れて軋み・スクラッチが増す）",
    }),
    bowSpeed: p.number({
      default: 0.8,
      min: 0.0,
      max: 1.5,
      hardMin: 0.0,
      hardMax: 2.0,
      doc: "弓の移動速度（0 で弓が止まり余韻だけが残る）",
    }),
    rosin: p.number({
      default: 0.55,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "松脂のザラつき・スティックスリップ擦過ノイズ量",
    }),
    inharmonic: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "金属ロッドや不協和群の非調和広がり",
    }),
    vibrato: p.number({
      default: 0.45,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "ビブラート・水揺れピッチ変調の深さ",
    }),
    spread: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "弦群・共鳴のステレオ広がり",
    }),
    seed: p.int({ default: 17, min: 0, max: 999999, doc: "乱数シード" }),
    gain: p.number({ default: 0, min: -24, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    model: "waterphone",
    pitch: { from: 290, to: 420, ease: "inOutQuad" },
    pressure: 0.78,
    bowSpeed: 0.85,
    rosin: 0.65,
    vibrato: 0.6,
    seed: 17,
  },
  process(ctx) {
    const modelName = ctx.enum("model");
    const spec = BOWED_SPECS[modelName] ?? BOWED_SPECS.waterphone!;
    const inharmonic = clamp(ctx.number("inharmonic").at(0), 0, 1.5);
    const vibrato = clamp(ctx.number("vibrato").at(0), 0, 2.0);
    const spread = clamp(ctx.number("spread").at(0), 0, 1);
    const seed = ctx.int("seed");

    const pitchStream = ctx.number("pitch");
    const pressureStream = ctx.number("pressure");
    const bowSpeedStream = ctx.number("bowSpeed");
    const rosinStream = ctx.number("rosin");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.46;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0xb0ed7711));
    const tau = Math.PI * 2;

    const voiceCount = spec.ratios.length;
    const maxDelay = Math.max(64, Math.ceil(sr / 28) + 8);
    const nutLines: Float32Array[] = [];
    const bridgeLines: Float32Array[] = [];
    const writeIdx = new Int32Array(voiceCount);
    const lpState = new Float64Array(voiceCount);
    const voicePanL = new Float64Array(voiceCount);
    const voicePanR = new Float64Array(voiceCount);
    const voiceVibHz = new Float64Array(voiceCount);
    const voiceVibPh = new Float64Array(voiceCount);
    const voiceDetune = new Float64Array(voiceCount);
    const rodPhases = new Float64Array(voiceCount);

    for (let v = 0; v < voiceCount; v++) {
      nutLines.push(new Float32Array(maxDelay));
      bridgeLines.push(new Float32Array(maxDelay));
      const panPos = voiceCount > 1 ? ((v / (voiceCount - 1)) * 2 - 1) * 0.78 * spread : 0;
      const [pL, pR] = panGains(panPos);
      voicePanL[v] = pL;
      voicePanR[v] = pR;
      const baseVib = modelName === "waterphone" ? 0.55 + v * 0.37 : 3.8 + v * 0.72;
      voiceVibHz[v] = snapLoopHz(baseVib, dur, ctx.loop);
      voiceVibPh[v] = rng.nextFloat() * tau;
      // 非調和性を少しずらす（水琴・ホラー弦のうなりと立体感）
      const spreadRatio = spec.ratios[v]!;
      const inhShift = v === 0 ? 1 : 1 + (spreadRatio - 1) * (0.65 + inharmonic * 0.65);
      voiceDetune[v] = inhShift * (1 + (rng.nextFloat() - 0.5) * 0.008);
    }

    const body1L = new ZdfSvf();
    const body1R = new ZdfSvf();
    const body2L = new ZdfSvf();
    const body2R = new ZdfSvf();
    const rosinBpL = new ZdfSvf();
    const rosinBpR = new ZdfSvf();
    const hpOutL = new ZdfSvf();
    const hpOutR = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    body1L.setParams("bandpass", clamp(spec.bodyF1, 60, nyquist), spec.bodyQ, 0, sr);
    body1R.setParams("bandpass", clamp(spec.bodyF1 * 1.045, 60, nyquist), spec.bodyQ, 0, sr);
    body2L.setParams("bandpass", clamp(spec.bodyF2, 180, nyquist), spec.bodyQ * 1.15, 0, sr);
    body2R.setParams("bandpass", clamp(spec.bodyF2 * 0.96, 180, nyquist), spec.bodyQ * 1.15, 0, sr);
    rosinBpL.setParams("bandpass", modelName === "bow_draw" ? 1850 : 3400, 1.35, 0, sr);
    rosinBpR.setParams("bandpass", modelName === "bow_draw" ? 2150 : 3850, 1.35, 0, sr);
    hpOutL.setParams("highpass", 42, 0.707, 0, sr);
    hpOutR.setParams("highpass", 42, 0.707, 0, sr);

    const lpAlpha = clamp(1 - Math.exp((-tau * spec.reflectLp) / sr), 0.04, 0.92);
    const creakRate = snapLoopHz(modelName === "bow_draw" ? 11.5 : 4.5, dur, ctx.loop);
    let slipState = 0;

    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const basePitch = clamp(pitchStream.at(i), 35, 3500);
      const pressure = clamp(pressureStream.at(i), 0.02, 2.0);
      const bowSpeed = clamp(bowSpeedStream.at(i), 0, 2.0);
      const rosinAmt = clamp(rosinStream.at(i), 0, 2.0);
      const g = dbToGain(gainStream.at(i));

      const n1 = rng.nextBipolar();
      const n2 = rng.nextBipolar();

      // 弓引き絞り・ホラー弦の微細なスティックスリップ引っ掛かり
      const stickRipple =
        modelName === "bow_draw"
          ? 0.62 + 0.38 * Math.sin(t * creakRate * tau + n1 * 0.25)
          : 0.92 + 0.08 * Math.sin(t * creakRate * tau);
      const effBowVel = bowSpeed * stickRipple;

      let sumL = 0;
      let sumR = 0;

      for (let v = 0; v < voiceCount; v++) {
        const vib = 1 + spec.glideDepth * vibrato * Math.sin(t * voiceVibHz[v]! * tau + voiceVibPh[v]!);
        const f = clamp(basePitch * voiceDetune[v]! * vib, 30, nyquist * 0.45);
        const periodSamp = clamp(sr / f, 6, maxDelay - 4);
        // 弓接触位置（弦長の約 1/7 付近）でナット側・駒側に分割
        const bridgeLen = clamp(periodSamp * 0.16, 2, maxDelay - 4);
        const nutLen = clamp(periodSamp - bridgeLen, 3, maxDelay - 4);

        const wi = writeIdx[v]!;
        const nutLine = nutLines[v]!;
        const bridgeLine = bridgeLines[v]!;

        // 遅延線から線形補間読み出し
        let rNut = wi - nutLen;
        while (rNut < 0) rNut += maxDelay;
        const rNut0 = Math.floor(rNut) % maxDelay;
        const rNut1 = (rNut0 + 1) % maxDelay;
        const fNut = rNut - Math.floor(rNut);
        const nutOut = nutLine[rNut0]! * (1 - fNut) + nutLine[rNut1]! * fNut;

        let rBr = wi - bridgeLen;
        while (rBr < 0) rBr += maxDelay;
        const rBr0 = Math.floor(rBr) % maxDelay;
        const rBr1 = (rBr0 + 1) % maxDelay;
        const fBr = rBr - Math.floor(rBr);
        const brOut = bridgeLine[rBr0]! * (1 - fBr) + bridgeLine[rBr1]! * fBr;

        // 駒での反転＋周波数依存損失（1 極 LPF）
        const brRefl = -brOut * spec.dampBase;
        lpState[v] = lpState[v]! + lpAlpha * (brRefl - lpState[v]!);
        const nutRefl = -nutOut * 0.996;

        // Helmholtz スティックスリップ弓摩擦（Friedlander 型非線形反射係数）
        const vString = lpState[v]! + nutRefl;
        const dv = effBowVel * 0.32 - vString;
        const slope = 1.6 + pressure * 3.8;
        // 静止摩擦ピークから動摩擦へ滑る非線形曲線＋松脂マイクロ乱流
        const stickCoeff = clamp(1 / Math.pow(Math.abs(dv * slope) + 0.65, 3.2), 0.015, 0.94);
        const bowForce = (dv * stickCoeff * (0.75 + pressure * 0.55) + n1 * rosinAmt * spec.rosinBias * effBowVel * 0.018);

        // 弦へ書き戻し（安全ソフトクリップで絶対非発散）
        const nextNut = Math.tanh((lpState[v]! + bowForce) * 1.15) * 0.92;
        const nextBr = Math.tanh((nutRefl + bowForce) * 1.15) * 0.92;
        nutLine[wi] = nextNut;
        bridgeLine[wi] = nextBr;
        writeIdx[v] = (wi + 1) % maxDelay;

        let voiceSig = lpState[v]! * 0.72 + bowForce * 0.45;

        // 水琴・鋼鉄ワイヤーの金属ロッド共鳴倍音を加算
        if (spec.rodMix > 0) {
          rodPhases[v] = (rodPhases[v]! + f / sr) % 1;
          const rodOsc = Math.sin(rodPhases[v]! * tau) + 0.35 * Math.sin(rodPhases[v]! * tau * 2.756);
          const excEnv = clamp(effBowVel * (0.55 + pressure * 0.45), 0, 1.5);
          voiceSig += rodOsc * excEnv * spec.rodMix * 0.14 * (1 / (1 + v * 0.35));
        }

        const w = 1 / Math.sqrt(voiceCount);
        sumL += voiceSig * voicePanL[v]! * w;
        sumR += voiceSig * voicePanR[v]! * w;
      }

      // 胴体・共鳴箱フィルタ＋松脂擦過ノイズ
      slipState = slipState * 0.96 + Math.abs(sumL + sumR) * 0.04;
      const rosinNoiseL = rosinBpL.processSample(n1) * rosinAmt * spec.rosinBias * (0.14 + slipState * 0.65) * clamp(effBowVel, 0, 1.4);
      const rosinNoiseR = rosinBpR.processSample(n2) * rosinAmt * spec.rosinBias * (0.14 + slipState * 0.65) * clamp(effBowVel, 0, 1.4);

      const resL = sumL * 0.62 + body1L.processSample(sumL) * 0.85 + body2L.processSample(sumL) * 0.65 + rosinNoiseL;
      const resR = sumR * 0.62 + body1R.processSample(sumR) * 0.85 + body2R.processSample(sumR) * 0.65 + rosinNoiseR;

      const startRamp = !ctx.loop && i < 64 ? i / 64 : 1;
      out.left[i] = dcL.processSample(hpOutL.processSample(Math.tanh(resL * spec.level * 1.1))) * startRamp * g;
      out.right[i] = dcR.processSample(hpOutR.processSample(Math.tanh(resR * spec.level * 1.1))) * startRamp * g;
    }

    // ループ時：最終周期末尾を直前周期末尾と 110ms 等パワークロスフェード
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
