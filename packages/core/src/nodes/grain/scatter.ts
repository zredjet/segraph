// grain.scatter — 決定的グラニュラー／破片・火花・泡・コイン散乱ノード（SPEC Phase 3）。

import { clamp, createStereoBuffer, dbToGain, panGains, type StereoBuffer } from "../../dsp/buffer";
import { Prng, hashU32, seedMix } from "../../dsp/prng";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "grain.scatter",
  summary: "入力音声（最大 4 種の混在ソースまたは内部マイクロ衝撃）をピッチ・定位・時刻を散らして多数配置する粒散らしノード。氷砕け・複合瓦礫・火花・泡・雨・コインシャワー・焚き火ループ用",
  inputs: {
    in: { optional: true, doc: "散らす元音声 1（全未接続時は内部の微細インパルス粒を生成）" },
    in2: { optional: true, doc: "混在散乱する元音声 2（大小破片や別材質の同時散乱用）" },
    in3: { optional: true, doc: "混在散乱する元音声 3" },
    in4: { optional: true, doc: "混在散乱する元音声 4" },
  },
  params: {
    count: p.int({
      default: 24,
      min: 1,
      max: 200,
      hardMin: 1,
      hardMax: 512,
      doc: "散らす粒の個数",
    }),
    start: p.number({
      default: 0,
      min: 0,
      max: 10,
      hardMin: 0,
      hardMax: 30,
      unit: "s",
      animatable: false,
      doc: "散乱の開始時刻（非ループ時）",
    }),
    end: p.number({
      default: 0.6,
      min: 0.02,
      max: 10,
      hardMin: 0.005,
      hardMax: 30,
      unit: "s",
      animatable: false,
      doc: "散乱の終了時刻（非ループ時）",
    }),
    distribution: p.enum({
      values: ["decay", "burst", "uniform", "swell"],
      default: "decay",
      doc: "時間分布（decay: 減衰 / burst: 集中炸裂 / uniform: 均等 / swell: 収束加速）",
    }),
    grainDur: p.number({
      default: 0.14,
      min: 0.008,
      max: 1.5,
      hardMin: 0.003,
      hardMax: 5,
      unit: "s",
      animatable: false,
      doc: "1 粒あたりの再生長",
    }),
    srcOffset: p.number({
      default: 0,
      min: 0,
      max: 5,
      hardMin: 0,
      hardMax: 30,
      unit: "s",
      animatable: false,
      doc: "入力音声の読み出し開始位置",
    }),
    srcJitter: p.number({
      default: 0,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 15,
      unit: "s",
      animatable: false,
      doc: "読み出し位置のランダム揺らぎ幅",
    }),
    pitchSpread: p.number({
      default: 5,
      min: 0,
      max: 24,
      hardMin: 0,
      hardMax: 36,
      unit: "st",
      animatable: false,
      doc: "粒ごとのランダム音程幅（±半音）",
    }),
    pitchDrift: p.number({
      default: 0,
      min: -24,
      max: 24,
      hardMin: -36,
      hardMax: 36,
      unit: "st",
      animatable: false,
      doc: "先頭から末尾への音程推移（半音）",
    }),
    ampDecay: p.number({
      default: 6,
      min: -18,
      max: 36,
      hardMin: -36,
      hardMax: 48,
      unit: "dB",
      animatable: false,
      doc: "先頭から末尾への音量減衰（正で尻すぼみ、負で盛り上がり）",
    }),
    ampJitter: p.number({
      default: 4,
      min: 0,
      max: 18,
      hardMin: 0,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "粒ごとの音量ばらつき",
    }),
    panSpread: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "左右ステレオ散乱の広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      hardMin: 0,
      hardMax: 2147483647,
      doc: "散乱パターンの種",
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
    count: 28,
    start: 0,
    end: 0.55,
    distribution: "decay",
    grainDur: 0.12,
    pitchSpread: 7,
    ampDecay: 9,
    panSpread: 0.8,
    seed: 12,
  },
  process(ctx) {
    const srcPrimary = ctx.inputs.in;
    const extraSources = [ctx.inputs.in2, ctx.inputs.in3, ctx.inputs.in4].filter(
      (s): s is StereoBuffer => s != null && s.length >= 2,
    );
    const sourcePool: StereoBuffer[] = [];
    if (srcPrimary && srcPrimary.length >= 2) sourcePool.push(srcPrimary);
    sourcePool.push(...extraSources);
    const count = ctx.int("count");
    const startSec = ctx.number("start").first();
    const endSec = ctx.number("end").first();
    const distribution = ctx.enum("distribution");
    const grainDur = ctx.number("grainDur").first();
    const srcOffset = ctx.number("srcOffset").first();
    const srcJitter = ctx.number("srcJitter").first();
    const pitchSpread = ctx.number("pitchSpread").first();
    const pitchDrift = ctx.number("pitchDrift").first();
    const ampDecay = ctx.number("ampDecay").first();
    const ampJitter = ctx.number("ampJitter").first();
    const panSpread = ctx.number("panSpread").first();
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const numSamples = ctx.numSamples;
    const totalSamples = ctx.totalSamples;
    const loop = ctx.loop;

    const workLen = loop ? numSamples : totalSamples;
    const work: StereoBuffer = createStereoBuffer(workLen);
    const prng = new Prng(seedMix(seed, 0x5c477e01));

    const winStart = loop ? 0 : Math.min(startSec, Math.max(0, ctx.duration - 0.005));
    const winEnd = loop ? ctx.duration : Math.max(winStart + 0.005, Math.min(endSec, ctx.duration));
    const winSpan = Math.max(0.005, winEnd - winStart);

    // 過密重なりでクリップしないよう平均オーバーラップで自動スケーリング
    const avgOverlap = (count * Math.min(grainDur, winSpan)) / winSpan;
    const overlapNorm = 1 / Math.sqrt(Math.max(1, avgOverlap * 0.75));

    const grainSamples = Math.max(8, Math.round(grainDur * sr));
    const srcBaseSamples = srcOffset * sr;
    const srcJitterSamples = srcJitter * sr;

    // 粒ごとの相対時刻 u (0..1) を決定的に生成
    const us: number[] = [];
    for (let g = 0; g < count; g++) {
      const base = (g + prng.nextFloat()) / count;
      let u: number;
      if (distribution === "uniform") {
        u = base;
      } else if (distribution === "burst") {
        u = g === 0 && !loop ? 0 : Math.pow(prng.nextFloat(), 2.3);
      } else if (distribution === "swell") {
        u = 1 - Math.pow(1 - base, 2.0);
      } else {
        // decay: 先頭は密で自然にまばらへ
        u = g === 0 && !loop ? 0 : Math.pow(base, 1.8);
      }
      us.push(clamp(u, 0, 0.9999));
    }

    for (let g = 0; g < count; g++) {
      const u = us[g]!;
      const onsetSec = winStart + u * winSpan;
      const onsetSample = Math.floor(onsetSec * sr);

      const pitchSt = (prng.nextFloat() * 2 - 1) * pitchSpread + (loop ? 0 : u * pitchDrift);
      const rate = Math.pow(2, pitchSt / 12);
      const decayDb = loop && distribution === "uniform" ? 0 : -u * ampDecay;
      const jitterDb = -prng.nextFloat() * ampJitter;
      const gAmp = dbToGain(decayDb + jitterDb) * overlapNorm;
      const pan = (prng.nextFloat() * 2 - 1) * panSpread;
      const [gL, gR] = panGains(pan);

      const readStart = srcBaseSamples + prng.nextFloat() * srcJitterSamples;
      const attLen = Math.min(Math.round(sr * 0.0015), Math.floor(grainSamples * 0.15));
      const relLen = Math.min(Math.round(sr * 0.022), Math.floor(grainSamples * 0.4));

      const grainSrc =
        sourcePool.length === 0
          ? undefined
          : sourcePool.length === 1
            ? sourcePool[0]
            : sourcePool[hashU32(seedMix(seed, g * 313 + 7)) % sourcePool.length];
      const srcAvailable = grainSrc ? (loop ? Math.min(grainSrc.length, numSamples) : grainSrc.length) : 0;

      if (grainSrc && srcAvailable >= 2) {
        const maxLen = Math.min(grainSamples, Math.floor((srcAvailable - 1 - readStart) / Math.max(0.05, rate)));
        if (maxLen < 4) continue;
        const localRel = Math.min(relLen, Math.floor(maxLen * 0.45));

        for (let i = 0; i < maxLen; i++) {
          const dst = onsetSample + i;
          if (!loop && dst >= workLen) break;
          const outIdx = loop ? ((dst % numSamples) + numSamples) % numSamples : dst;

          let env = 1;
          if (attLen > 0 && i < attLen) {
            env = 0.5 - 0.5 * Math.cos((Math.PI * i) / attLen);
          } else if (localRel > 0 && i >= maxLen - localRel) {
            const k = (maxLen - 1 - i) / localRel;
            env = 0.5 - 0.5 * Math.cos(Math.PI * clamp(k, 0, 1));
          }

          const pos = readStart + i * rate;
          const idx = Math.floor(pos);
          const frac = pos - idx;
          const sL = hermiteAt(grainSrc.left, srcAvailable, idx, frac);
          const sR = hermiteAt(grainSrc.right, srcAvailable, idx, frac);
          const w = env * gAmp;
          work.left[outIdx]! += sL * w * gL;
          work.right[outIdx]! += sR * w * gR;
        }
      } else {
        // 入力未接続時: 決定的マイクロ共振スパーク／水滴粒を生成
        const baseFreq = clamp(1800 * rate, 120, sr * 0.42);
        const omega = (2 * Math.PI * baseFreq) / sr;
        const microLen = Math.min(grainSamples, Math.round(sr * (0.012 + prng.nextFloat() * 0.035)));
        const decayRate = 5.5 / Math.max(1, microLen);
        const gPrng = new Prng(seedMix(seed, g * 97 + 13));
        for (let i = 0; i < microLen; i++) {
          const dst = onsetSample + i;
          if (!loop && dst >= workLen) break;
          const outIdx = loop ? ((dst % numSamples) + numSamples) % numSamples : dst;
          const env = (i < 12 ? i / 12 : 1) * Math.exp(-i * decayRate);
          const tone = Math.sin(omega * i) * 0.65 + (gPrng.nextFloat() * 2 - 1) * 0.35 * Math.exp(-i * decayRate * 2.5);
          const v = tone * env * gAmp * 0.85;
          work.left[outIdx]! += v * gL;
          work.right[outIdx]! += v * gR;
        }
      }
    }

    const out = createStereoBuffer(totalSamples);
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
