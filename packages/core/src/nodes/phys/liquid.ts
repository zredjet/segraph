// phys.liquid — 連続流体物理モデル（水しぶき・注ぎ・滴り・煮え立ち・ぬかるみ／スライム用）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface BubbleVoice {
  active: boolean;
  age: number;
  maxAge: number;
  freq0: number;
  riseRate: number;
  decaySamples: number;
  amp: number;
  phase: number;
  panL: number;
  panR: number;
}

export default defineNode({
  type: "phys.liquid",
  summary: "Minnaert 気泡群＋飛沫乱流＋空洞共鳴による連続流体物理モデル（水しぶき・注ぎ・滴り・煮え立ち・ぬかるみ用）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["splash", "pour", "drip", "boil", "mud"],
      default: "pour",
      doc: "流体モデル（splash=水しぶき, pour=注ぎ/水位上昇, drip=洞窟の滴り, boil=大釜/マグマ煮え立ち, mud=ぬかるみ/スライム）",
    }),
    flow: p.number({
      default: 0.72,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "流量・勢い（アニメーションで飛び散りや注ぎ終わりを制御）",
    }),
    pitch: p.number({
      default: 580,
      min: 120,
      max: 2400,
      hardMin: 80,
      hardMax: 4800,
      unit: "Hz",
      curve: "exp",
      doc: "気泡・液面共鳴の基準周波数（pour では時間とともに水位上昇ピッチが加わる）",
    }),
    density: p.number({
      default: 0.65,
      min: 0.05,
      max: 1,
      hardMin: 0.02,
      hardMax: 1.5,
      animatable: false,
      doc: "気泡・飛沫粒子の発生密度",
    }),
    viscosity: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "液体の粘性（低いほどサラサラした水、高いほどドロッとしたマグマ／スライム）",
    }),
    spread: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "気泡・水しぶきのステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "気泡・飛沫の乱数種",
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
    model: "pour",
    flow: { keys: [[0, 0.45, "outQuad"], [0.15, 0.9, "linear"], [0.75, 0.8, "inQuad"], [0.95, 0.05]] },
    pitch: 540,
    density: 0.72,
    viscosity: 0.18,
    spread: 0.5,
    seed: 29,
  },
  process(ctx) {
    const model = ctx.enum("model");
    const flowStream = ctx.number("flow");
    const pitchStream = ctx.number("pitch");
    const density = clamp(ctx.number("density").first(), 0.02, 1.5);
    const visc = clamp(ctx.number("viscosity").first(), 0, 1);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x11c01d01));

    const maxVoices = 24;
    const voices: BubbleVoice[] = Array.from({ length: maxVoices }, () => ({
      active: false,
      age: 0,
      maxAge: 1,
      freq0: 500,
      riseRate: 0.5,
      decaySamples: 400,
      amp: 0,
      phase: 0,
      panL: 1,
      panR: 1,
    }));

    const sprayBpL = new ZdfSvf();
    const sprayBpR = new ZdfSvf();
    const cavityBp = new ZdfSvf();
    const tau = Math.PI * 2;
    const updateStride = 16;

    const spawnBubble = (baseHz: number, flow: number, progress: number, forcedBig = false): void => {
      let slot: BubbleVoice | null = null;
      for (const v of voices) {
        if (!v.active) {
          slot = v;
          break;
        }
      }
      if (!slot) slot = voices[Math.floor(prng.nextFloat() * maxVoices)]!;

      const viscScale = 1 - visc * 0.58;
      let f0 = baseHz * viscScale * Math.pow(2, prng.nextBipolar() * 0.95);
      let rise = 0.65 + prng.nextFloat() * 1.1;
      let durSec = (0.018 + prng.nextFloat() * 0.045) * (1 + visc * 0.7);

      if (model === "pour") {
        // 容器が満たされるにつれピッチが約 1 オクターブ上昇
        f0 *= 0.72 + progress * 0.95;
        durSec *= 0.85;
      } else if (model === "drip") {
        f0 = baseHz * (0.82 + prng.nextFloat() * 0.45);
        rise = 1.15 + prng.nextFloat() * 0.7;
        durSec = 0.032 + prng.nextFloat() * 0.038;
      } else if (model === "boil") {
        f0 *= 0.48 + prng.nextFloat() * 0.55;
        rise = 0.85 + prng.nextFloat() * 0.85;
        durSec = 0.035 + prng.nextFloat() * 0.06;
      } else if (model === "mud") {
        f0 *= 0.34 + prng.nextFloat() * 0.42;
        rise = 0.45 + prng.nextFloat() * 0.65;
        durSec = 0.045 + prng.nextFloat() * 0.075;
      } else if (forcedBig) {
        f0 *= 0.75;
      }

      slot.active = true;
      slot.age = 0;
      slot.freq0 = clamp(f0, 75, nyquist * 0.65);
      slot.riseRate = rise;
      slot.decaySamples = Math.max(48, Math.round(durSec * sr * 0.38));
      slot.maxAge = Math.max(96, Math.round(durSec * sr));
      slot.amp = (0.35 + prng.nextFloat() * 0.65) * clamp(flow, 0.25, 1.4) * (forcedBig ? 1.25 : 1);
      slot.phase = 0;
      const [pL, pR] = panGains(prng.nextBipolar() * spread * 0.65);
      slot.panL = pL;
      slot.panR = pR;
    };

    // 先頭無音を防ぐため 0ms で最初の気泡・飛沫を確定トリガー
    spawnBubble(pitchStream.first(), Math.max(0.5, flowStream.first()), 0, true);

    const baseRate =
      model === "splash" ? 95 : model === "pour" ? 68 : model === "boil" ? 42 : model === "mud" ? 28 : 8.5;

    for (let i = 0; i < total; i++) {
      const progress = total > 1 ? i / (total - 1) : 0;
      const flow = clamp(flowStream.at(i), 0, 2.0);
      const baseHz = clamp(pitchStream.at(i), 80, nyquist * 0.5);
      const g = dbToGain(gainStream.at(i));

      if (i % updateStride === 0) {
        const sprayCut =
          model === "mud"
            ? clamp(420 + (1 - visc) * 900, 240, 2600)
            : model === "pour"
              ? clamp((1600 + progress * 2200) * (1 - visc * 0.5), 500, nyquist)
              : clamp((2400 + flow * 1600) * (1 - visc * 0.55), 500, nyquist);
        const sprayQ = model === "mud" ? 2.4 : 1.05;
        sprayBpL.setParams("bandpass", sprayCut, sprayQ, 0, sr);
        sprayBpR.setParams("bandpass", clamp(sprayCut * 1.08, 240, nyquist), sprayQ, 0, sr);
        const cavHz = clamp(baseHz * (model === "pour" ? 0.65 + progress * 0.95 : 0.75), 110, nyquist * 0.6);
        cavityBp.setParams("bandpass", cavHz, 3.2, 0, sr);
      }

      // splash は前半に爆発的に集中、他は流量に比例して発生
      const modelRateMult = model === "splash" ? Math.exp(-progress * 3.6) * 2.2 + 0.15 : 1;
      const spawnProb = (baseRate * density * flow * modelRateMult) / sr;
      if (prng.nextFloat() < spawnProb) {
        spawnBubble(baseHz, flow, progress, false);
      }

      let bubL = 0;
      let bubR = 0;
      for (const v of voices) {
        if (!v.active) continue;
        const tNorm = v.age / v.maxAge;
        const instHz = clamp(v.freq0 * (1 + v.riseRate * tNorm), 60, nyquist);
        v.phase += instHz / sr;
        if (v.phase >= 1) v.phase -= Math.floor(v.phase);

        const attack = Math.min(1, v.age / 14);
        const env = attack * Math.exp(-v.age / v.decaySamples);
        // 気泡の丸い正弦波＋わずかな粘性倍音
        const s = (Math.sin(v.phase * tau) + Math.sin(v.phase * tau * 2) * (0.14 + visc * 0.25)) * env * v.amp;
        bubL += s * v.panL;
        bubR += s * v.panR;

        v.age++;
        if (v.age >= v.maxAge) v.active = false;
      }

      // 飛沫・液面乱流層（モノラル芯を残しつつ広がりを付ける）
      const nL = prng.nextBipolar();
      const nR = nL * (1 - spread * 0.45) + prng.nextBipolar() * (spread * 0.45);
      const sprayWeight =
        model === "splash"
          ? (0.95 * Math.exp(-progress * 3.2) + 0.08) * flow
          : model === "pour"
            ? 0.48 * flow
            : model === "mud"
              ? 0.55 * flow
              : model === "boil"
                ? 0.32 * flow
                : 0.06 * flow;

      const spL = sprayBpL.processSample(nL) * sprayWeight;
      const spR = sprayBpR.processSample(nR) * sprayWeight;
      const cav = model === "pour" || model === "mud" ? cavityBp.processSample(nL) * 0.55 * flow : 0;

      out.left[i] = Math.tanh((bubL * 0.72 + spL + cav) * 1.15) * g;
      out.right[i] = Math.tanh((bubR * 0.72 + spR + cav) * 1.15) * g;
    }

    return out;
  },
});
