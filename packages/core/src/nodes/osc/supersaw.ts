// osc.supersaw — ユニゾン・デチューン多ボイス発振器（魔法チャージ・ボス登場・SF ビーム・華やかなシンセ用）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

function polyBlep(t: number, dt: number): number {
  if (dt <= 0) return 0;
  if (t < dt) {
    const u = t / dt;
    return u + u - u * u - 1;
  }
  if (t > 1 - dt) {
    const u = (t - 1) / dt;
    return u * u + u + u + 1;
  }
  return 0;
}

function sampleWave(wave: string, ph: number, dt: number): number {
  if (wave === "sine") return Math.sin(ph * Math.PI * 2);
  if (wave === "triangle") {
    const p0 = (ph + 0.25) % 1;
    return 1 - 4 * Math.abs(p0 - 0.5);
  }
  if (wave === "square") {
    let y = ph < 0.5 ? 1 : -1;
    y += polyBlep(ph, dt);
    y -= polyBlep((ph + 0.5) % 1, dt);
    return y;
  }
  return 2 * ph - 1 - polyBlep(ph, dt);
}

export default defineNode({
  type: "osc.supersaw",
  summary: "最大 9 ボイスを微細デチューン＆ステレオ配置して重ねるユニゾン厚音発振器（魔法詠唱・チャージ・ボス演出・SF ビーム用）",
  inputs: {},
  params: {
    wave: p.enum({
      values: ["saw", "triangle", "square", "sine"],
      default: "saw",
      doc: "基本波形（PolyBLEP アンチエイリアス対応）",
    }),
    freq: p.number({
      default: 220,
      min: 30,
      max: 4000,
      hardMin: 16,
      hardMax: 16000,
      unit: "Hz",
      curve: "exp",
      doc: "基本周波数",
    }),
    voices: p.int({
      default: 7,
      min: 1,
      max: 9,
      hardMin: 1,
      hardMax: 13,
      doc: "重ねるユニゾンボイス数",
    }),
    detune: p.number({
      default: 24,
      min: 0,
      max: 100,
      hardMin: 0,
      hardMax: 200,
      unit: "c",
      doc: "最大デチューン幅（セント、大きいほど分厚くうねる）",
    }),
    spread: p.number({
      default: 0.78,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "サイドボイスのステレオ広がり",
    }),
    sideMix: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "中央ボイスに対するデチューンサイド層の強さ",
    }),
    subGain: p.number({
      default: -12,
      min: -48,
      max: 0,
      hardMin: -96,
      hardMax: 6,
      unit: "dB",
      doc: "1 オクターブ下センター・サブオシレータの音量（-48 以下でほぼオフ）",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "各ボイスの初期位相を散らす種",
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
    wave: "saw",
    freq: { from: 140, to: 440, start: 0, end: 0.7, ease: "inQuad", curve: "exp" },
    voices: 7,
    detune: 28,
    spread: 0.8,
    subGain: -10,
    seed: 5,
  },
  process(ctx) {
    const wave = ctx.enum("wave");
    const freqStream = ctx.number("freq");
    const voices = ctx.int("voices");
    const detuneStream = ctx.number("detune");
    const spread = ctx.number("spread").first();
    const sideMixStream = ctx.number("sideMix");
    const subGainStream = ctx.number("subGain");
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.45;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x505a0001));

    // JP-8000 風の非線形対称デチューン配置
    const detuneRatios = new Float64Array(voices);
    const panL = new Float64Array(voices);
    const panR = new Float64Array(voices);
    const phases = new Float64Array(voices);
    const isCenter = new Uint8Array(voices);

    const centerIdx = Math.floor(voices / 2);
    for (let v = 0; v < voices; v++) {
      const norm = voices === 1 ? 0 : (v - centerIdx) / Math.max(1, centerIdx);
      // 外側ほど少し広がるカーブで濃密なビート感を作る
      detuneRatios[v] = Math.sign(norm) * Math.pow(Math.abs(norm), 1.25);
      const pan = norm * spread;
      const [gL, gR] = panGains(pan);
      panL[v] = gL;
      panR[v] = gR;
      phases[v] = v === centerIdx ? 0 : prng.nextFloat();
      isCenter[v] = v === centerIdx ? 1 : 0;
    }

    let subPhase = 0;
    const normGain = 1 / Math.sqrt(Math.max(1, voices));

    for (let i = 0; i < total; i++) {
      const baseF = clamp(freqStream.at(i), 16, nyquist);
      const detCents = clamp(detuneStream.at(i), 0, 200);
      const sideMix = clamp(sideMixStream.at(i), 0, 1);
      const subDb = subGainStream.at(i);
      const subLin = subDb <= -47 ? 0 : dbToGain(subDb);
      const g = dbToGain(gainStream.at(i)) * normGain;

      let accL = 0;
      let accR = 0;
      for (let v = 0; v < voices; v++) {
        const cents = detuneRatios[v]! * detCents;
        const f = clamp(baseF * Math.pow(2, cents / 1200), 10, nyquist);
        const dt = f / sr;
        const ph = phases[v]!;
        const w = isCenter[v] === 1 ? 1 : sideMix;
        const y = sampleWave(wave, ph, dt) * w;
        accL += y * panL[v]!;
        accR += y * panR[v]!;
        let nextPh = ph + dt;
        if (nextPh >= 1) nextPh -= Math.floor(nextPh);
        phases[v] = nextPh;
      }

      if (subLin > 0) {
        const subDt = clamp(baseF * 0.5, 16, nyquist) / sr;
        const subY = Math.sin(subPhase * Math.PI * 2) * subLin * 0.7;
        accL += subY;
        accR += subY;
        subPhase += subDt;
        if (subPhase >= 1) subPhase -= Math.floor(subPhase);
      }

      out.left[i] = accL * g;
      out.right[i] = accR * g;
    }

    return out;
  },
});
