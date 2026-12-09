// noise.color: カラーノイズ／ベルベットノイズ音源（white / pink / brown / velvet）

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { defineNode, p } from "../define";

function fillChannel(
  dst: Float64Array,
  color: string,
  densityStream: { at(i: number): number },
  gainStream: { at(i: number): number },
  sr: number,
  rng: Prng,
): void {
  const n = dst.length;
  if (color === "white") {
    for (let i = 0; i < n; i++) {
      dst[i] = rng.nextBipolar() * dbToGain(gainStream.at(i));
    }
    return;
  }
  if (color === "pink") {
    // Paul Kellet 7 段近似フィルタ（-3dB/oct）
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = rng.nextBipolar();
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.14;
      b6 = w * 0.115926;
      dst[i] = pink * dbToGain(gainStream.at(i));
    }
    return;
  }
  if (color === "brown") {
    // リーキー積分（-6dB/oct、約 18Hz リークで DC ドリフトを防止）
    const leak = Math.exp((-2 * Math.PI * 18) / sr);
    const scale = Math.sqrt(1 - leak * leak) * 1.4;
    let state = 0;
    for (let i = 0; i < n; i++) {
      state = state * leak + rng.nextBipolar() * scale;
      dst[i] = clamp(state, -2, 2) * dbToGain(gainStream.at(i));
    }
    return;
  }
  // velvet: グリッドごとに 1 つ疎な ±1 インパルスを配置（濁りのない滑らかなノイズ）
  let gridEnd = 0;
  let pulsePos = -1;
  let pulseSign = 1;
  for (let i = 0; i < n; i++) {
    if (i >= gridEnd) {
      const dens = clamp(densityStream.at(i), 10, sr * 0.5);
      const gridLen = Math.max(1, Math.round(sr / dens));
      pulsePos = i + Math.floor(rng.nextFloat() * gridLen);
      pulseSign = rng.nextFloat() < 0.5 ? 1 : -1;
      gridEnd = i + gridLen;
    }
    dst[i] = i === pulsePos ? pulseSign * dbToGain(gainStream.at(i)) : 0;
  }
}

export default defineNode({
  type: "noise.color",
  summary: "カラーノイズ／ベルベットノイズ音源（white / pink / brown / velvet）。爆発の轟音・風切り・打撃に使う",
  inputs: {},
  params: {
    color: p.enum({ values: ["white", "pink", "brown", "velvet"], default: "white", doc: "ノイズの種類" }),
    density: p.number({ default: 2000, min: 100, max: 12000, hardMin: 10, hardMax: 24000, unit: "Hz", doc: "インパルス密度（velvet のとき）" }),
    stereo: p.bool({ default: true, doc: "左右で独立したノイズを生成する" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "乱数の種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    color: "velvet",
    density: 3200,
    seed: 12,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const color = ctx.enum("color");
    const densityStream = ctx.number("density");
    const gainStream = ctx.number("gain");
    const stereo = ctx.bool("stereo");
    const seed = ctx.int("seed");

    if (!ctx.loop) {
      fillChannel(out.left, color, densityStream, gainStream, ctx.sampleRate, new Prng(seed, 1));
      if (stereo) {
        fillChannel(out.right, color, densityStream, gainStream, ctx.sampleRate, new Prng(seed, 2));
      } else {
        out.right.set(out.left);
      }
      return out;
    }

    // loop: true のときは 1 周期分をシームレスにクロスフェード折り返しして 3 周期へタイルする
    const N = ctx.numSamples;
    const fade = Math.min(Math.floor(N / 4), Math.max(16, Math.round(0.015 * ctx.sampleRate)));
    const makeSeamlessCycle = (salt: number): Float64Array => {
      const tmp = new Float64Array(N + fade);
      fillChannel(tmp, color, densityStream, gainStream, ctx.sampleRate, new Prng(seed, salt));
      const cyc = new Float64Array(N);
      cyc.set(tmp.subarray(0, N));
      for (let k = 0; k < fade; k++) {
        const u = k / fade;
        const wHead = Math.sin(u * Math.PI * 0.5);
        const wTail = Math.cos(u * Math.PI * 0.5);
        cyc[k] = cyc[k]! * wHead + tmp[N + k]! * wTail;
      }
      return cyc;
    };

    const cycL = makeSeamlessCycle(1);
    const cycR = stereo ? makeSeamlessCycle(2) : cycL;
    for (let c = 0; c < 3; c++) {
      out.left.set(cycL, c * N);
      out.right.set(cycR, c * N);
    }
    return out;
  },
});
