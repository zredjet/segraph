// space.hyper — Serum 流 Hyper（多声デチューン・マイクロコーラス）＋ Dimension Expander（モノ耐性 4 タップ立体拡張）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { defineNode, p } from "../define";

function readDelayLinear(buf: Float64Array, writeIdx: number, delaySamples: number): number {
  const len = buf.length;
  const d = clamp(delaySamples, 1, len - 2);
  let readPos = writeIdx - d;
  if (readPos < 0) readPos += len;
  const i0 = Math.floor(readPos) % len;
  const i1 = (i0 + 1) % len;
  const frac = readPos - Math.floor(readPos);
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

export default defineNode({
  type: "space.hyper",
  summary:
    "Serum 定番の Hyper（最大 7 声マイクロユニゾン・コーラス）＋ Dimension（モノ合算時にコム干渉しない 4 タップ立体ステレオ拡張）を 1 ノードでかける空間厚みエフェクト",
  inputs: {
    in: { doc: "広がりと厚みを加える入力音声" },
  },
  params: {
    voices: p.int({
      default: 4,
      min: 1,
      max: 7,
      hardMin: 1,
      hardMax: 7,
      doc: "Hyper ユニゾン・コーラスのボイス数",
    }),
    hyperRate: p.number({
      default: 0.75,
      min: 0.05,
      max: 6,
      hardMin: 0.02,
      hardMax: 16,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "Hyper のピッチ揺らぎ速度（loop=true 時は自動整数周期同期）",
    }),
    hyperDetune: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Hyper のデチューン深さ（大きいほど分厚くうねる）",
    }),
    hyperMix: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Hyper ステージのウェット比率",
    }),
    retrigger: p.bool({
      default: false,
      doc: "true で全ボイスの LFO 位相を揃え、false で均等分散して滑らかに揺らす",
    }),
    dimSize: p.number({
      default: 0.38,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "Dimension Expander の疑似空間サイズ（4〜24ms の 4 タップ広がり）",
    }),
    dimMix: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Dimension Expander のステレオ拡張量（モノ合算時は逆相相殺され位相濁りゼロ）",
    }),
  },
  example: {
    voices: 5,
    hyperRate: 0.85,
    hyperDetune: 0.38,
    hyperMix: 0.35,
    dimSize: 0.42,
    dimMix: 0.38,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const voices = ctx.int("voices");
    const rawRate = clamp(ctx.number("hyperRate").first(), 0.02, 16);
    const detuneStream = ctx.number("hyperDetune");
    const hyperMixStream = ctx.number("hyperMix");
    const retrigger = ctx.bool("retrigger");
    const dimSize = clamp(ctx.number("dimSize").first(), 0, 1);
    const dimMixStream = ctx.number("dimMix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);

    const rate = ctx.loop ? Math.max(1, Math.round(rawRate * dur)) / Math.max(1e-6, dur) : rawRate;
    const tau = Math.PI * 2;

    // Hyper 用ディレイライン（最大 45ms）
    const hyperBufLen = Math.max(64, Math.ceil(sr * 0.05));
    const hyperLineL = new Float64Array(hyperBufLen);
    const hyperLineR = new Float64Array(hyperBufLen);

    // Dimension 用ディレイライン（最大 35ms）
    const dimBufLen = Math.max(64, Math.ceil(sr * 0.04));
    const dimLine = new Float64Array(dimBufLen);

    // 4 タップ Dimension 遅延（素数比で金属的コム感を回避）
    const sizeScale = 0.35 + dimSize * 1.15;
    const dimTaps = [0.0043, 0.0079, 0.0127, 0.0181].map((sec) => sec * sizeScale * sr);

    // 各 Hyper ボイスの初期位相・基本遅延・パン
    const vPhases = new Float64Array(voices);
    const vRateMult = new Float64Array(voices);
    const vBaseMs = new Float64Array(voices);
    const vPanL = new Float64Array(voices);
    const vPanR = new Float64Array(voices);

    for (let v = 0; v < voices; v++) {
      const norm = voices === 1 ? 0 : (v / (voices - 1)) * 2 - 1;
      vPhases[v] = retrigger ? 0 : (v / voices) * tau;
      // loop=true 時は全ボイスを整数倍レートに保ちシームレス継ぎ目を保証
      vRateMult[v] = ctx.loop ? 1 + (v % 2) : 0.82 + (v / Math.max(1, voices - 1)) * 0.36;
      vBaseMs[v] = 5.5 + v * 2.3;
      const [gL, gR] = panGains(norm * 0.82);
      vPanL[v] = gL;
      vPanR[v] = gR;
    }

    const hyperNorm = 1 / Math.sqrt(voices);
    let wHyper = 0;
    let wDim = 0;

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;

      hyperLineL[wHyper] = inL;
      hyperLineR[wHyper] = inR;

      const det = clamp(detuneStream.at(i), 0, 1);
      const hMix = clamp(hyperMixStream.at(i), 0, 1);
      const depthSamples = (0.0004 + det * 0.0046) * sr;

      let hSumL = 0;
      let hSumR = 0;
      const tSec = i / sr;

      if (hMix > 0.0001) {
        for (let v = 0; v < voices; v++) {
          const ph = vPhases[v]! + tau * rate * vRateMult[v]! * tSec;
          const mod = Math.sin(ph) * depthSamples;
          const dSamp = vBaseMs[v]! * 0.001 * sr + mod;
          const sL = readDelayLinear(hyperLineL, wHyper, dSamp);
          const sR = readDelayLinear(hyperLineR, wHyper, dSamp + 0.0007 * sr);
          const monoV = 0.5 * (sL + sR);
          hSumL += (sL * 0.5 + monoV * 0.5) * vPanL[v]!;
          hSumR += (sR * 0.5 + monoV * 0.5) * vPanR[v]!;
        }
      }

      const stage1L = inL * (1 - hMix * 0.45) + hSumL * hyperNorm * hMix;
      const stage1R = inR * (1 - hMix * 0.45) + hSumR * hyperNorm * hMix;

      // Stage 2: Dimension Expander（L/R 逆符号サイド成分のみ付加 → モノ合算で完全相殺）
      const monoIn = 0.5 * (stage1L + stage1R);
      dimLine[wDim] = monoIn;

      const dMix = clamp(dimMixStream.at(i), 0, 1);
      let sideExp = 0;
      if (dMix > 0.0001) {
        const t0 = readDelayLinear(dimLine, wDim, dimTaps[0]!);
        const t1 = readDelayLinear(dimLine, wDim, dimTaps[1]!);
        const t2 = readDelayLinear(dimLine, wDim, dimTaps[2]!);
        const t3 = readDelayLinear(dimLine, wDim, dimTaps[3]!);
        sideExp = (t0 - t1 + t2 - t3) * 0.34 * dMix;
      }

      out.left[i] = stage1L + sideExp;
      out.right[i] = stage1R - sideExp;

      wHyper = (wHyper + 1) % hyperBufLen;
      wDim = (wDim + 1) % dimBufLen;
    }

    return out;
  },
});
