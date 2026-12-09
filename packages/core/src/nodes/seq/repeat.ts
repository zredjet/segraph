// seq.repeat — 物理バウンス・加速／減速連打リピーター（跳ねる石・コイン・足音・マシンガン連打）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "seq.repeat",
  summary: "入力音声を加速・減速・一定間隔で繰り返し配置するバウンス／連打ノード。跳ねる石・転がるコイン・足音・連続ヒット用",
  inputs: {
    in: { doc: "繰り返す 1 打分の音声" },
  },
  params: {
    count: p.int({
      default: 6,
      min: 1,
      max: 32,
      hardMin: 1,
      hardMax: 64,
      doc: "発音回数",
    }),
    interval: p.number({
      default: 0.16,
      min: 0.01,
      max: 2.0,
      hardMin: 0.005,
      hardMax: 5.0,
      unit: "s",
      animatable: false,
      doc: "初回と 2 回目の間隔",
    }),
    accel: p.number({
      default: 0.72,
      min: 0.35,
      max: 1.8,
      hardMin: 0.2,
      hardMax: 3.0,
      animatable: false,
      doc: "1 回ごとの間隔倍率（1 未満で重力バウンス加速、1 で等間隔）",
    }),
    jitter: p.number({
      default: 0.05,
      min: 0,
      max: 0.4,
      hardMin: 0,
      hardMax: 0.5,
      animatable: false,
      doc: "間隔の微小ランダム揺らぎ比",
    }),
    gainDecay: p.number({
      default: -3.5,
      min: -18,
      max: 6,
      hardMin: -36,
      hardMax: 12,
      unit: "dB",
      animatable: false,
      doc: "1 回ごとの音量変化（負で自然に減衰）",
    }),
    pitchStep: p.number({
      default: 0.5,
      min: -12,
      max: 12,
      hardMin: -24,
      hardMax: 24,
      unit: "st",
      animatable: false,
      doc: "1 回ごとの音程変化（半音）",
    }),
    pitchJitter: p.number({
      default: 0.8,
      min: 0,
      max: 6,
      hardMin: 0,
      hardMax: 12,
      unit: "st",
      animatable: false,
      doc: "1 回ごとのランダム音程揺らぎ（±半音）",
    }),
    dampStep: p.number({
      default: 0.15,
      min: 0,
      max: 0.8,
      hardMin: 0,
      hardMax: 0.95,
      animatable: false,
      doc: "回を重ねるごとの高域減衰（弱バウンスの丸み）",
    }),
    panSpread: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "2 回目以降の左右ステレオ揺れ幅",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      hardMin: 0,
      hardMax: 2147483647,
      doc: "揺らぎの種",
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
    count: 7,
    interval: 0.15,
    accel: 0.72,
    gainDecay: -3.2,
    pitchStep: 0.6,
    pitchJitter: 1.0,
    dampStep: 0.18,
    panSpread: 0.35,
    seed: 5,
  },
  process(ctx) {
    const src = ctx.inputs.in;
    const totalSamples = ctx.totalSamples;
    const numSamples = ctx.numSamples;
    const loop = ctx.loop;
    const out = createStereoBuffer(totalSamples);
    if (!src || src.length < 2) return out;

    const count = ctx.int("count");
    const interval = ctx.number("interval").first();
    const accel = ctx.number("accel").first();
    const jitter = ctx.number("jitter").first();
    const gainDecay = ctx.number("gainDecay").first();
    const pitchStep = ctx.number("pitchStep").first();
    const pitchJitter = ctx.number("pitchJitter").first();
    const dampStep = ctx.number("dampStep").first();
    const panSpread = ctx.number("panSpread").first();
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const srcLen = Math.min(src.length, numSamples);
    const workLen = loop ? numSamples : totalSamples;
    const work = createStereoBuffer(workLen);
    const prng = new Prng(seedMix(seed, 0x7e9ea701));

    let curSec = 0;
    let curStep = interval;
    const fadeOutSamples = Math.min(Math.round(sr * 0.004), Math.floor(srcLen * 0.1));

    for (let k = 0; k < count; k++) {
      if (!loop && curSec >= ctx.duration) break;
      const onset = Math.round(curSec * sr);

      const amp = dbToGain(gainDecay * k);
      const pitchSt = pitchStep * k + (k === 0 ? 0 : (prng.nextFloat() * 2 - 1) * pitchJitter);
      const rate = Math.pow(2, pitchSt / 12);
      const pan = k === 0 ? 0 : (prng.nextFloat() * 2 - 1) * panSpread;
      const [gL, gR] = panGains(pan);

      // 後の弱バウンスほど高域を自然に丸める 1 次 LPF
      const cutoffHz = clamp(20000 * Math.pow(1 - dampStep * 0.65, k), 350, sr * 0.45);
      const alpha = dampStep > 0 && k > 0 ? 1 - Math.exp((-2 * Math.PI * cutoffHz) / sr) : 1;
      let lpL = 0;
      let lpR = 0;

      const maxOut = Math.floor((srcLen - 1) / Math.max(0.05, rate));
      for (let i = 0; i < maxOut; i++) {
        const dst = onset + i;
        if (!loop && dst >= workLen) break;
        const outIdx = loop ? ((dst % numSamples) + numSamples) % numSamples : dst;

        const pos = i * rate;
        const idx = Math.floor(pos);
        const frac = pos - idx;
        let sL = hermiteAt(src.left, srcLen, idx, frac);
        let sR = hermiteAt(src.right, srcLen, idx, frac);
        if (alpha < 1) {
          lpL += alpha * (sL - lpL);
          lpR += alpha * (sR - lpR);
          sL = lpL;
          sR = lpR;
        }
        let env = 1;
        if (fadeOutSamples > 0 && i >= maxOut - fadeOutSamples) {
          env = (maxOut - 1 - i) / fadeOutSamples;
        }
        const w = amp * env;
        work.left[outIdx]! += sL * w * gL;
        work.right[outIdx]! += sR * w * gR;
      }

      const jitterFactor = 1 + (prng.nextFloat() * 2 - 1) * jitter;
      curSec += Math.max(0.005, curStep * jitterFactor);
      curStep = Math.max(0.005, curStep * accel);
    }

    if (loop) {
      for (let i = 0; i < totalSamples; i++) {
        const srcIdx = i % numSamples;
        const g = dbToGain(gainStream.at(i));
        out.left[i] = work.left[srcIdx]! * g;
        out.right[i] = work.right[srcIdx]! * g;
      }
    } else {
      for (let i = 0; i < totalSamples; i++) {
        const g = dbToGain(gainStream.at(i));
        out.left[i] = work.left[i]! * g;
        out.right[i] = work.right[i]! * g;
      }
    }
    return out;
  },
});
