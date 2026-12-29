// dyn.limiter: ゼロ遅延先読みリミッター＋DC ブロッカー（SPEC 8.1 / Wave 22 4x True Peak 制限対応）

import { createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { computeTruePeakEnvelope } from "../../dsp/fft";
import { DcBlocker } from "../../dsp/svf";
import { defineNode, p } from "../define";

function applyLookaheadLimitPass(
  inL: Float64Array,
  inR: Float64Array,
  outL: Float64Array,
  outR: Float64Array,
  peakEnv: Float64Array,
  ceiling: number,
  lookSamples: number,
  atkCoeff: number,
  relCoeff: number,
): void {
  const n = inL.length;
  const winPeak = new Float64Array(n);
  const dequeIdx = new Int32Array(n);
  const dequeVal = new Float64Array(n);
  let head = 0;
  let tail = 0;

  for (let i = n - 1; i >= 0; i--) {
    const v = peakEnv[i]!;
    while (tail > head && dequeVal[tail - 1]! <= v) tail--;
    dequeIdx[tail] = i;
    dequeVal[tail] = v;
    tail++;
    while (dequeIdx[head]! > i + lookSamples) head++;
    winPeak[i] = dequeVal[head]!;
  }

  let gain = 1.0;
  for (let i = 0; i < n; i++) {
    const pk = winPeak[i]!;
    const targetGain = pk > ceiling ? ceiling / pk : 1.0;
    if (targetGain < gain) {
      gain = targetGain + atkCoeff * (gain - targetGain);
    } else {
      gain = targetGain + relCoeff * (gain - targetGain);
    }
    const instPeak = peakEnv[i]!;
    const safeGain = instPeak * gain > ceiling ? ceiling / instPeak : gain;
    outL[i] = inL[i]! * safeGain;
    outR[i] = inR[i]! * safeGain;
  }
}

export default defineNode({
  type: "dyn.limiter",
  summary: "ゼロ遅延先読みピークリミッターと DC 除去。出力直前に置いてクリップとポップノイズを防ぐ（truePeak: true で 4x ISP 超過も抑圧）",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    ceiling: p.number({ default: -1.0, min: -12, max: 0, hardMin: -24, hardMax: 0, unit: "dB", animatable: false, doc: "最大出力上限" }),
    release: p.number({ default: 0.05, min: 0.01, max: 0.5, hardMin: 0.005, hardMax: 2.0, unit: "s", animatable: false, doc: "リカバリ時間" }),
    dcBlock: p.bool({ default: true, doc: "20Hz 未満の DC オフセットを除去する" }),
    fadeOut: p.number({ default: 0, min: 0, max: 1.0, hardMin: 0, hardMax: 10, unit: "s", animatable: false, doc: "末尾フェードアウト時間（非ループ時のブツ切れ防止）" }),
    truePeak: p.bool({ default: false, doc: "4x オーバーサンプリング True Peak 制限を有効化し、高域金属・破砕トランジェントの ISP 超過（W_CLIPPING）を ceiling 以下へ抑える" }),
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
    const useTruePeak = ctx.bool("truePeak");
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
    const atkCoeff = Math.exp(-1 / Math.max(1, 0.0015 * sr));
    const relCoeff = Math.exp(-1 / Math.max(1, releaseSec * sr));

    if (!useTruePeak) {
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
    } else {
      // 4x Lanczos True Peak 包絡による先読み制限＋最大 2 回の残留 ISP 精緻化パス
      const tpEnv = computeTruePeakEnvelope(workL, workR, ceiling);
      applyLookaheadLimitPass(workL, workR, out.left, out.right, tpEnv, ceiling, lookSamples, atkCoeff, relCoeff);

      const refineLook = Math.max(4, Math.round(0.001 * sr));
      const refineAtk = Math.exp(-1 / Math.max(1, 0.0008 * sr));
      const refineRel = Math.exp(-1 / Math.max(1, Math.min(releaseSec, 0.04) * sr));
      for (let pass = 0; pass < 2; pass++) {
        const postEnv = computeTruePeakEnvelope(out.left, out.right, ceiling);
        let maxPost = 0;
        for (let i = 0; i < n; i++) {
          const v = postEnv[i]!;
          if (v > maxPost) maxPost = v;
        }
        if (maxPost <= ceiling * 1.001) break;
        const tmpL = new Float64Array(out.left);
        const tmpR = new Float64Array(out.right);
        // 急峻なゲイン段差自体が Lanczos オーバーシュートを起こさないよう ±4 サンプル幅へ拡散
        const spreadEnv = new Float64Array(postEnv);
        for (let i = 0; i < n; i++) {
          const v = postEnv[i]!;
          if (v > ceiling) {
            const lo = Math.max(0, i - 4);
            const hi = Math.min(n - 1, i + 4);
            for (let j = lo; j <= hi; j++) {
              if (v > spreadEnv[j]!) spreadEnv[j] = v;
            }
          }
        }
        applyLookaheadLimitPass(tmpL, tmpR, out.left, out.right, spreadEnv, ceiling, refineLook, refineAtk, refineRel);
      }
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
