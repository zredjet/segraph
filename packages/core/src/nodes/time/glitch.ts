// time.glitch — 決定的スライス反復・逆転・欠落・ピッチ跳躍グリッチ（サイバー破壊・バグ・電脳演出用）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "time.glitch",
  summary: "決定的なスライス反復・部分逆転・欠落・ピッチ跳躍でデジタル／サイバー系のグリッチ演出を作る",
  inputs: {
    in: { doc: "グリッチ加工する入力音声" },
  },
  params: {
    sliceMs: p.number({
      default: 36,
      min: 5,
      max: 300,
      hardMin: 3,
      hardMax: 1000,
      unit: "ms",
      animatable: false,
      doc: "スライス区切りの基準長",
    }),
    density: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "各スライスでグリッチが発生する確率",
    }),
    repeatMax: p.int({
      default: 4,
      min: 1,
      max: 16,
      hardMin: 1,
      hardMax: 32,
      doc: "スタッター反復時の最大分割繰り返し数",
    }),
    reverseProb: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "グリッチ区間を逆再生にする確率",
    }),
    dropProb: p.number({
      default: 0.14,
      min: 0,
      max: 0.75,
      hardMin: 0,
      hardMax: 0.9,
      animatable: false,
      doc: "瞬間的な音飛び（ドロップアウト）の確率",
    }),
    pitchJitter: p.number({
      default: 5,
      min: 0,
      max: 18,
      hardMin: 0,
      hardMax: 24,
      unit: "st",
      animatable: false,
      doc: "スライス単位の再生ピッチ跳躍幅（半音）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とグリッチ音の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "グリッチパターンの乱数種",
    }),
  },
  example: {
    sliceMs: 34,
    density: 0.72,
    repeatMax: 5,
    reverseProb: 0.35,
    dropProb: 0.12,
    pitchJitter: 6,
    mix: 1,
    seed: 42,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const sliceMs = ctx.number("sliceMs").first();
    const density = clamp(ctx.number("density").first(), 0, 1);
    const repeatMax = ctx.int("repeatMax");
    const reverseProb = clamp(ctx.number("reverseProb").first(), 0, 1);
    const dropProb = clamp(ctx.number("dropProb").first(), 0, 0.9);
    const pitchJitter = ctx.number("pitchJitter").first();
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x9117c401));

    const baseSliceSamp = Math.max(64, Math.round((sliceMs / 1000) * sr));
    const xfadeSamp = Math.min(Math.floor(baseSliceSamp * 0.2), Math.round(0.0025 * sr));

    let cursor = 0;
    let sliceIndex = 0;

    while (cursor < total) {
      const lenFactor = 0.65 + prng.nextFloat() * 0.75;
      const sliceLen = Math.min(total - cursor, Math.max(48, Math.round(baseSliceSamp * lenFactor)));
      // 先頭スライスは先頭無音にならないよう drop を避ける
      const isFirst = sliceIndex === 0;
      const trigger = prng.nextFloat() < density;

      if (!trigger) {
        for (let j = 0; j < sliceLen; j++) {
          const idx = cursor + j;
          out.left[idx] = src.left[idx]!;
          out.right[idx] = src.right[idx]!;
        }
      } else {
        const drop = !isFirst && prng.nextFloat() < dropProb;
        if (drop) {
          // デジタル途切れ（完全無音ではなく微小残渣 -36dB で不自然なデジタル欠落感）
          for (let j = 0; j < sliceLen; j++) {
            const idx = cursor + j;
            const m = clamp(mixStream.at(idx), 0, 1);
            out.left[idx] = src.left[idx]! * (1 - m * 0.96);
            out.right[idx] = src.right[idx]! * (1 - m * 0.96);
          }
        } else {
          const repeats = 1 + Math.floor(prng.nextFloat() * repeatMax);
          const subLen = Math.max(24, Math.floor(sliceLen / repeats));
          const reversed = prng.nextFloat() < reverseProb;
          const semi = (prng.nextBipolar()) * pitchJitter;
          const rate = Math.pow(2, semi / 12);
          // わずかに過去または現在位置からキャプチャ（先頭は 0 起点）
          const jumpBack = isFirst ? 0 : Math.floor(prng.nextFloat() * Math.min(cursor, baseSliceSamp * 2));
          const anchor = clamp(cursor - jumpBack, 0, Math.max(0, total - 1));
          const subFade = Math.min(xfadeSamp, Math.floor(subLen * 0.22));

          for (let j = 0; j < sliceLen; j++) {
            const idx = cursor + j;
            const local = j % subLen;
            const posOffset = reversed ? (subLen - 1 - local) * rate : local * rate;
            const readPos = clamp(anchor + posOffset, 0, Math.max(0, total - 1));

            let win = 1;
            if (subFade > 0 && local < subFade) {
              win = local / subFade;
            } else if (subFade > 0 && local >= subLen - subFade) {
              win = (subLen - 1 - local) / subFade;
            }

            const idx0 = Math.floor(readPos);
            const frac = readPos - idx0;
            const wetL = hermiteAt(src.left, total, idx0, frac) * win;
            const wetR = hermiteAt(src.right, total, idx0, frac) * win;
            const m = clamp(mixStream.at(idx), 0, 1);
            out.left[idx] = src.left[idx]! * (1 - m) + wetL * m;
            out.right[idx] = src.right[idx]! * (1 - m) + wetR * m;
          }
        }
      }

      cursor += sliceLen;
      sliceIndex++;
    }

    return out;
  },
});
