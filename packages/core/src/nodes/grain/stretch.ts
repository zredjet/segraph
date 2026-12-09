// grain.stretch — ピッチ独立グラニュラー・タイムストレッチ／フリーズ（フォーリー巨大化・スローモーション・幽玄テクスチャ用）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "grain.stretch",
  summary: "再生速度とピッチを独立制御できるグラニュラー・タイムストレッチ＆スクラブ／フリーズ（スロー演出・フォーリー巨大化用）",
  inputs: {
    in: { doc: "時間伸縮・ピッチ加工する入力音声" },
  },
  params: {
    speed: p.number({
      default: 0.45,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      animatable: false,
      doc: "時間進行速度（0.25=4倍スロー, 0.5=2倍スロー, 1=等速ピッチ変更, 0=フリーズ）",
    }),
    pitch: p.number({
      default: 0,
      min: -24,
      max: 24,
      hardMin: -36,
      hardMax: 36,
      unit: "st",
      doc: "再生速度とは独立したピッチシフト（半音）",
    }),
    position: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "読み取り位置オフセット（0〜1。speed=0 でアニメーションすると任意スクラブ再生）",
    }),
    grainMs: p.number({
      default: 68,
      min: 14,
      max: 260,
      hardMin: 8,
      hardMax: 600,
      unit: "ms",
      animatable: false,
      doc: "各グレインの窓長（短いほどリズム重視、長いほど滑らかなドローン）",
    }),
    density: p.int({
      default: 4,
      min: 2,
      max: 8,
      hardMin: 2,
      hardMax: 12,
      doc: "同時重ね合わせグレイン数（多いほど滑らかで厚みが出る）",
    }),
    jitter: p.number({
      default: 0.14,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "グレイン読み取り位置の微小ランダム揺らぎ（金属的なコム感をほぐす）",
    }),
    stereo: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "グレインごとのステレオ拡散量",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とストレッチ音の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "グレイン揺らぎ・定位の乱数種",
    }),
  },
  example: {
    speed: 0.35,
    pitch: -7,
    position: 0,
    grainMs: 72,
    density: 5,
    jitter: 0.16,
    stereo: 0.4,
    mix: 1,
    seed: 23,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const speed = clamp(ctx.number("speed").first(), 0, 8);
    const pitchStream = ctx.number("pitch");
    const posStream = ctx.number("position");
    const grainMs = ctx.number("grainMs").first();
    const density = ctx.int("density");
    const jitter = clamp(ctx.number("jitter").first(), 0, 1);
    const stereo = clamp(ctx.number("stereo").first(), 0, 1);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x97a15720));

    const grainLen = Math.max(64, Math.round((grainMs / 1000) * sr));
    const jitterMaxSamp = grainLen * jitter * 0.9;
    const tau = Math.PI * 2;

    // 各グレインストリームの状態（位相を均等ずらしして途切れ・先頭無音ゼロを実現）
    const grainAge = new Int32Array(density);
    const grainStart = new Float64Array(density);
    const grainPanL = new Float64Array(density);
    const grainPanR = new Float64Array(density);

    const initAnchor = posStream.first() * Math.max(0, total - 1);
    for (let g = 0; g < density; g++) {
      grainAge[g] = Math.floor((g * grainLen) / density);
      const jit = g === 0 ? 0 : prng.nextFloat() * jitterMaxSamp * 0.5;
      grainStart[g] = clamp(initAnchor + jit, 0, Math.max(0, total - 1));
      const pan = density === 1 ? 0 : (((g / (density - 1)) * 2 - 1) * stereo * 0.55);
      const [gL, gR] = panGains(pan);
      grainPanL[g] = gL;
      grainPanR[g] = gR;
    }

    const wrapOrClamp = (pos: number): number => {
      if (ctx.loop && total > 1) {
        return ((pos % total) + total) % total;
      }
      return clamp(pos, 0, Math.max(0, total - 1));
    };

    for (let i = 0; i < total; i++) {
      const semi = clamp(pitchStream.at(i), -36, 36);
      const pitchRatio = Math.pow(2, semi / 12);
      const baseAnchor = posStream.at(i) * Math.max(0, total - 1) + i * speed;
      const m = clamp(mixStream.at(i), 0, 1);

      let sumL = 0;
      let sumR = 0;
      let winSum = 0;

      for (let g = 0; g < density; g++) {
        let age = grainAge[g]!;
        if (age >= grainLen) {
          age = 0;
          const jit = prng.nextBipolar() * jitterMaxSamp;
          grainStart[g] = wrapOrClamp(baseAnchor + jit);
          const pan = prng.nextBipolar() * stereo * 0.55;
          const [gL, gR] = panGains(pan);
          grainPanL[g] = gL;
          grainPanR[g] = gR;
        }

        const u = age / grainLen;
        const win = 0.5 * (1 - Math.cos(tau * u));
        const readPos = wrapOrClamp(grainStart[g]! + age * pitchRatio);
        const idx0 = Math.floor(readPos);
        const frac = readPos - idx0;
        const sL = hermiteAt(src.left, total, idx0, frac);
        const sR = hermiteAt(src.right, total, idx0, frac);

        // モノラル入力でもステレオ入力でも位相崩れしない均等パン適用
        const pL = grainPanL[g]!;
        const pR = grainPanR[g]!;
        sumL += (sL * pL + sR * (1 - pL) * 0.15) * win;
        sumR += (sR * pR + sL * (1 - pR) * 0.15) * win;
        winSum += win;

        grainAge[g] = age + 1;
      }

      const norm = winSum > 1e-6 ? 1.35 / winSum : 0;
      const wetL = sumL * norm;
      const wetR = sumR * norm;

      out.left[i] = src.left[i]! * (1 - m) + wetL * m;
      out.right[i] = src.right[i]! * (1 - m) + wetR * m;
    }

    return out;
  },
});
