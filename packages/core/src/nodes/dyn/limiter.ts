// dyn.limiter: ゼロ遅延先読みリミッター＋DC ブロッカー（SPEC 8.1）

import { createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { DcBlocker } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "dyn.limiter",
  summary: "ゼロ遅延先読みピークリミッターと DC 除去。出力直前に置いてクリップとポップノイズを防ぐ",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    ceiling: p.number({ default: -1.0, min: -12, max: 0, hardMin: -24, hardMax: 0, unit: "dB", animatable: false, doc: "最大出力上限" }),
    release: p.number({ default: 0.05, min: 0.01, max: 0.5, hardMin: 0.005, hardMax: 2.0, unit: "s", animatable: false, doc: "リカバリ時間" }),
    dcBlock: p.bool({ default: true, doc: "20Hz 未満の DC オフセットを除去する" }),
    fadeOut: p.number({ default: 0, min: 0, max: 1.0, hardMin: 0, hardMax: 10, unit: "s", animatable: false, doc: "末尾フェードアウト時間（非ループ時のブツ切れ防止）" }),
  },
  example: {
    ceiling: -1.0,
    release: 0.05,
    dcBlock: true,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const n = ctx.totalSamples;
    const out = createStereoBuffer(n);
    const ceiling = dbToGain(ctx.number("ceiling").first());
    const releaseSec = ctx.number("release").first();
    const dcBlock = ctx.bool("dcBlock");
    const sr = ctx.sampleRate;

    // 1. DC 除去（任意）
    const workL = new Float64Array(n);
    const workR = new Float64Array(n);
    if (dcBlock) {
      const dcL = new DcBlocker(sr, 16);
      const dcR = new DcBlocker(sr, 16);
      for (let i = 0; i < n; i++) {
        workL[i] = dcL.processSample(src.left[i]!);
        workR[i] = dcR.processSample(src.right[i]!);
      }
    } else {
      workL.set(src.left);
      workR.set(src.right);
    }

    // 2. O(N) 単調デックで先読み窓（前後 2ms）の最大ステレオピークを求める（ゼロ遅延補償）
    const lookSamples = Math.max(1, Math.round(0.002 * sr));
    const winPeak = new Float64Array(n);
    const dequeIdx = new Int32Array(n);
    const dequeVal = new Float64Array(n);
    let head = 0;
    let tail = 0;

    // まず [i, i + lookSamples] の最大値を計算（後ろ向きに走査すると i を先頭にした前方窓になる）
    for (let i = n - 1; i >= 0; i--) {
      const v = Math.max(Math.abs(workL[i]!), Math.abs(workR[i]!));
      while (tail > head && dequeVal[tail - 1]! <= v) tail--;
      dequeIdx[tail] = i;
      dequeVal[tail] = v;
      tail++;
      while (dequeIdx[head]! > i + lookSamples) head++;
      winPeak[i] = dequeVal[head]!;
    }

    // 3. 必要ゲイン列に対して滑らかなアタック／リリース平滑化
    const atkCoeff = Math.exp(-1 / Math.max(1, 0.0015 * sr));
    const relCoeff = Math.exp(-1 / Math.max(1, releaseSec * sr));
    let gain = 1.0;

    for (let i = 0; i < n; i++) {
      const pk = winPeak[i]!;
      const targetGain = pk > ceiling ? ceiling / pk : 1.0;
      if (targetGain < gain) {
        gain = targetGain + atkCoeff * (gain - targetGain);
      } else {
        gain = targetGain + relCoeff * (gain - targetGain);
      }
      // 瞬時ピークが ceiling を絶対に超えないよう安全ガード
      const instPeak = Math.max(Math.abs(workL[i]!), Math.abs(workR[i]!));
      const safeGain = instPeak * gain > ceiling ? ceiling / instPeak : gain;
      out.left[i] = workL[i]! * safeGain;
      out.right[i] = workR[i]! * safeGain;
    }

    const fadeOutSec = ctx.number("fadeOut").first();
    if (!ctx.loop && fadeOutSec > 0) {
      const fadeSamples = Math.min(n, Math.round(fadeOutSec * sr));
      const fadeStart = n - fadeSamples;
      for (let i = fadeStart; i < n; i++) {
        const u = (i - fadeStart) / Math.max(1, fadeSamples);
        const f = (1 - u) * (1 - u);
        out.left[i] = out.left[i]! * f;
        out.right[i] = out.right[i]! * f;
      }
    }

    return out;
  },
});
