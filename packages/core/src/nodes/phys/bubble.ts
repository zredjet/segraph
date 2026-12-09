// phys.bubble: ミンナート物理気泡モデル（水中泡・スライム・ポーション・水滴・魔法チャイム）

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { defineNode, p } from "../define";

export default defineNode({
  type: "phys.bubble",
  summary: "ミンナート気泡物理モデル（上昇チャープ泡）。水滴・水中泡・スライム・ポーション・魔法の粒に使う",
  inputs: {},
  params: {
    freq: p.number({ default: 480, min: 120, max: 3000, hardMin: 60, hardMax: 8000, unit: "Hz", curve: "exp", animatable: false, doc: "泡の基本周波数" }),
    rise: p.number({ default: 0.9, min: 0.1, max: 2.5, hardMin: 0, hardMax: 6.0, animatable: false, doc: "破裂直前の周波数上昇比（泡の「ポコッ」感）" }),
    decay: p.number({ default: 0.045, min: 0.008, max: 0.25, hardMin: 0.003, hardMax: 1.5, unit: "s", animatable: false, doc: "1 粒の減衰時間" }),
    count: p.int({ default: 5, min: 1, max: 24, hardMin: 1, hardMax: 64, doc: "発生させる泡の個数" }),
    span: p.number({ default: 0.35, min: 0, max: 4.0, hardMin: 0, hardMax: 20, unit: "s", animatable: false, doc: "泡を散らす時間幅（0 で先頭に 1 粒発音）" }),
    spread: p.number({ default: 0.5, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "粒ごとの左右ステレオ広がり" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "タイミング・大きさばらつきの種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    freq: 520,
    rise: 1.1,
    decay: 0.05,
    count: 6,
    span: 0.32,
    spread: 0.55,
    seed: 9,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const baseFreq = ctx.number("freq").first();
    const rise = ctx.number("rise").first();
    const baseDecay = ctx.number("decay").first();
    const count = ctx.int("count");
    const span = ctx.number("span").first();
    const spread = ctx.number("spread").first();
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const rng = new Prng(seed, 617);
    const cycles = ctx.loop ? 3 : 1;

    // 1 周期分の泡イベントリストを先に生成してループ時も全周期で揃える
    interface BubbleEvent {
      atSec: number;
      f0: number;
      tau: number;
      amp: number;
      pL: number;
      pR: number;
    }
    const events: BubbleEvent[] = [];
    for (let b = 0; b < count; b++) {
      // 1 粒目は必ず 0s から開始して先頭無音を防ぐ
      const atSec = b === 0 ? 0 : (span > 0 ? rng.nextFloat() * span : 0);
      const sizeScale = count === 1 ? 1 : Math.pow(2, rng.nextBipolar() * 0.55);
      const f0 = clamp(baseFreq * sizeScale, 60, nyquist * 0.45);
      // 小さい泡（高音）ほど速く減衰する物理則
      const tau = clamp(baseDecay / Math.sqrt(sizeScale), 0.003, 1.5);
      const amp = 0.55 + 0.45 * rng.nextFloat();
      const [pL, pR] = panGains(count === 1 ? 0 : rng.nextBipolar() * spread);
      events.push({ atSec, f0, tau, amp, pL, pR });
    }

    const norm = 0.85 / Math.sqrt(Math.min(4, count));
    const tau2Pi = Math.PI * 2;

    for (let c = 0; c < cycles; c++) {
      const cycleStart = c * ctx.duration;
      for (const ev of events) {
        const startIdx = Math.max(0, Math.round((cycleStart + ev.atSec) * sr));
        const lenSamples = Math.min(ctx.totalSamples - startIdx, Math.round(ev.tau * 5.5 * sr));
        if (lenSamples <= 2) continue;

        let phase = 0;
        const atkSamples = Math.max(2, Math.round(0.0015 * sr));
        for (let k = 0; k < lenSamples; k++) {
          const localS = k / sr;
          const atk = k < atkSamples ? k / atkSamples : 1;
          const env = atk * Math.exp(-localS / ev.tau);
          // ミンナート上昇チャープ（気泡離脱時の体積・界面張力変化）
          const f = clamp(ev.f0 * (1 + rise * (1 - Math.exp(-localS / (ev.tau * 0.65)))), 40, nyquist);
          const y = (Math.sin(phase * tau2Pi) + 0.12 * Math.sin(phase * tau2Pi * 2)) * env * ev.amp * norm;
          const idx = startIdx + k;
          out.left[idx] = out.left[idx]! + y * ev.pL;
          out.right[idx] = out.right[idx]! + y * ev.pR;
          phase += f / sr;
          if (phase >= 1) phase -= Math.floor(phase);
        }
      }
    }

    for (let i = 0; i < ctx.totalSamples; i++) {
      const g = dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh(out.left[i]! * g);
      out.right[i] = Math.tanh(out.right[i]! * g);
    }

    return out;
  },
});
