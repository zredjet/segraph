// osc.fm: 2 オペレータ FM シンセサイザー（金属打撃・ベル・レーザー・SF UI 用）

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "osc.fm",
  summary: "2 オペレータ FM シンセサイザー（比率・変調指数・自己フィードバック・指数減衰付き）。金属・ベル・レーザー・SF 音用",
  inputs: {},
  params: {
    freq: p.number({ default: 440, min: 20, max: 8000, hardMin: 1, hardMax: 22000, unit: "Hz", curve: "exp", doc: "キャリア基本周波数" }),
    ratio: p.number({ default: 2.0, min: 0.25, max: 12, hardMin: 0.05, hardMax: 32, doc: "モジュレータ周波数比（非整数で金属・鐘系）" }),
    index: p.number({ default: 4.0, min: 0, max: 16, hardMin: 0, hardMax: 40, doc: "FM 変調指数（大きいほど倍音が広がる）" }),
    modDecay: p.number({ default: 0.15, min: 0, max: 3.0, hardMin: 0, hardMax: 15, unit: "s", animatable: false, doc: "変調指数の自然減衰時間（0 で減衰なし）" }),
    feedback: p.number({ default: 0, min: 0, max: 0.85, hardMin: 0, hardMax: 1.0, doc: "モジュレータ自己フィードバック（倍音の荒さ）" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    freq: 880,
    ratio: 2.756,
    index: 6.5,
    modDecay: 0.12,
    feedback: 0.2,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const freqStream = ctx.number("freq");
    const ratioStream = ctx.number("ratio");
    const indexStream = ctx.number("index");
    const modDecay = ctx.number("modDecay").first();
    const fbStream = ctx.number("feedback");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.45;
    const tau = Math.PI * 2;
    let carPhase = 0;
    let modPhase = 0;
    let prevMod1 = 0;
    let prevMod2 = 0;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inCycle = ctx.loop ? i % ctx.numSamples : i;
      const localS = inCycle / sr;
      const f = clamp(freqStream.at(i), 1, nyquist);
      const r = clamp(ratioStream.at(i), 0.05, 32);
      const mf = clamp(f * r, 0.5, nyquist);
      const fb = clamp(fbStream.at(i), 0, 1) * 1.4;
      const decayEnv = modDecay > 0 ? Math.exp((-4.60517 * localS) / modDecay) : 1;
      const idx = Math.max(0, indexStream.at(i)) * decayEnv;

      // 2 サンプル平均のフィードバックで高フィードバック時の発振チャタリングを防ぐ
      const fbTerm = 0.5 * (prevMod1 + prevMod2) * fb;
      const modOut = Math.sin(modPhase * tau + fbTerm);
      prevMod2 = prevMod1;
      prevMod1 = modOut;

      const y = Math.sin(carPhase * tau + modOut * idx) * dbToGain(gainStream.at(i));
      out.left[i] = y;
      out.right[i] = y;

      carPhase += f / sr;
      if (carPhase >= 1) carPhase -= Math.floor(carPhase);
      modPhase += mf / sr;
      if (modPhase >= 1) modPhase -= Math.floor(modPhase);
    }

    return out;
  },
});
