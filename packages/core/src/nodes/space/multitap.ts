// space.multitap — 最大 16 タップの幾何学・加速・減速・黄金比・ステレオ旋回マルチタップディレイ。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { DcBlocker } from "../../dsp/svf";
import { defineNode, p } from "../define";

function readRingLin(buf: Float64Array, writeIdx: number, delaySamp: number): number {
  const len = buf.length;
  const pos = ((writeIdx - delaySamp) % len + len) % len;
  const i0 = Math.floor(pos);
  const i1 = (i0 + 1) % len;
  const frac = pos - i0;
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

export default defineNode({
  type: "space.multitap",
  summary: "等間隔・加速・減速・黄金比・左右ピンポン・初期密集の最大 16 タップで峡谷エコーや SF 残像を描くマルチタップディレイ",
  inputs: {
    in: { doc: "マルチタップエコーを掛ける入力音声" },
  },
  params: {
    taps: p.int({
      default: 6,
      min: 2,
      max: 12,
      hardMin: 2,
      hardMax: 16,
      doc: "生成するエコーのタップ数",
    }),
    pattern: p.enum({
      values: ["even", "accel", "decel", "golden", "pingpong", "cluster"],
      default: "golden",
      doc: "タップ時間配置（even=等間隔, accel=加速収束, decel=減速拡散, golden=黄金比拡散, pingpong=左右交互, cluster=初期密集）",
    }),
    span: p.number({
      default: 0.45,
      min: 0.04,
      max: 3.0,
      hardMin: 0.01,
      hardMax: 8.0,
      unit: "s",
      animatable: false,
      doc: "最終タップまでの総時間幅",
    }),
    decay: p.number({
      default: 0.72,
      min: 0.1,
      max: 0.95,
      hardMin: 0.05,
      hardMax: 0.99,
      animatable: false,
      doc: "タップごとの音量保持率",
    }),
    feedback: p.number({
      default: 0.22,
      min: 0,
      max: 0.85,
      hardMin: 0,
      hardMax: 0.92,
      animatable: false,
      doc: "最終タップから入力へ戻す帰還量",
    }),
    damp: p.number({
      default: 0.35,
      min: 0,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.99,
      animatable: false,
      doc: "後半タップほど高域を丸めるダンピング",
    }),
    spread: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "タップごとの左右ステレオ配置幅",
    }),
    mix: p.number({
      default: 0.42,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とマルチタップ出力の混合比",
    }),
  },
  example: {
    taps: 7,
    pattern: "golden",
    span: 0.52,
    decay: 0.74,
    feedback: 0.25,
    damp: 0.35,
    spread: 0.85,
    mix: 0.45,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const tapCount = clamp(ctx.int("taps"), 2, 16);
    const pattern = ctx.enum("pattern");
    const span = clamp(ctx.number("span").first(), 0.01, 8.0);
    const decay = clamp(ctx.number("decay").first(), 0.05, 0.99);
    const feedback = clamp(ctx.number("feedback").first(), 0, 0.92);
    const damp = clamp(ctx.number("damp").first(), 0, 0.99);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    interface TapSpec {
      delaySamp: number;
      gain: number;
      panL: number;
      panR: number;
      lpAlpha: number;
      lpL: number;
      lpR: number;
    }

    const tapSpecs: TapSpec[] = [];
    const phi = 0.61803398875;
    let maxDelaySamp = 16;

    for (let k = 0; k < tapCount; k++) {
      const u = (k + 1) / tapCount;
      let posNorm: number;
      switch (pattern) {
        case "accel":
          // 間隔が徐々に詰まる（1 - (1-u)^1.75）
          posNorm = 1 - Math.pow(1 - u, 1.75);
          break;
        case "decel":
          // 間隔が徐々に広がる（u^1.65）
          posNorm = Math.pow(u, 1.65);
          break;
        case "golden": {
          // 黄金比準乱数で金属的コム干渉を防ぐ
          const gFrac = ((k + 1) * phi) % 1;
          posNorm = clamp((u * 0.78 + gFrac * 0.22), 0.03, 1.0);
          break;
        }
        case "cluster":
          // 前半に密集してから遠距離タップへ飛ぶ
          posNorm = Math.pow(u, 2.15);
          break;
        default:
          // even / pingpong
          posNorm = u;
          break;
      }

      const dSamp = Math.max(4, posNorm * span * sr);
      if (dSamp > maxDelaySamp) maxDelaySamp = Math.ceil(dSamp);

      const tapGain = Math.pow(decay, k);
      let pan: number;
      if (pattern === "pingpong") {
        pan = (k % 2 === 0 ? -1 : 1) * spread;
      } else {
        // 左右交互に少しずつ旋回する配置
        const alt = k % 2 === 0 ? -1 : 1;
        pan = alt * spread * (0.45 + 0.55 * Math.sin(u * Math.PI));
      }
      const [panL, panR] = panGains(clamp(pan, -1, 1));

      const tapCut = clamp(18000 * Math.pow(1 - damp * 0.88, 1 + u * 2.4), 350, sr * 0.44);
      const lpAlpha = 1 - Math.exp((-2 * Math.PI * tapCut) / sr);
      tapSpecs.push({ delaySamp: dSamp, gain: tapGain, panL, panR, lpAlpha, lpL: 0, lpR: 0 });
    }

    const normGain = 1 / Math.sqrt(Math.max(1, tapCount * 0.55));
    const bufLen = maxDelaySamp + 32;
    const bufL = new Float64Array(bufLen);
    const bufR = new Float64Array(bufLen);
    let writeIdx = 0;

    const fbDelaySamp = tapSpecs[tapCount - 1]!.delaySamp;
    const fbLpAlpha = 1 - Math.exp((-2 * Math.PI * clamp(14000 * (1 - damp * 0.85), 400, sr * 0.42)) / sr);
    let fbStateL = 0;
    let fbStateR = 0;
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mix = clamp(mixStream.at(i), 0, 1);

      let sumL = 0;
      let sumR = 0;
      for (let k = 0; k < tapCount; k++) {
        const tp = tapSpecs[k]!;
        const rL = readRingLin(bufL, writeIdx, tp.delaySamp);
        const rR = readRingLin(bufR, writeIdx, tp.delaySamp);
        tp.lpL += tp.lpAlpha * (rL - tp.lpL);
        tp.lpR += tp.lpAlpha * (rR - tp.lpR);
        const monoOrStereoL = tp.lpL * tp.panL;
        const monoOrStereoR = tp.lpR * tp.panR;
        sumL += monoOrStereoL * tp.gain;
        sumR += monoOrStereoR * tp.gain;
      }

      const wetL = sumL * normGain;
      const wetR = sumR * normGain;

      // 最終タップからのフィードバック（左右クロス＋DC 除去＋ダンピング）
      const fbRawL = readRingLin(bufR, writeIdx, fbDelaySamp);
      const fbRawR = readRingLin(bufL, writeIdx, fbDelaySamp);
      fbStateL += fbLpAlpha * (fbRawL - fbStateL);
      fbStateR += fbLpAlpha * (fbRawR - fbStateR);

      bufL[writeIdx] = Math.tanh(inL + dcL.processSample(fbStateL) * feedback);
      bufR[writeIdx] = Math.tanh(inR + dcR.processSample(fbStateR) * feedback);
      writeIdx = (writeIdx + 1) % bufLen;

      out.left[i] = inL * (1 - mix) + wetL * mix;
      out.right[i] = inR * (1 - mix) + wetR * mix;
    }

    return out;
  },
});
