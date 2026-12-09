// osc.fm4 — 4 オペレータ・8 アルゴリズム本格 FM シンセサイザー（DX7 / YM2612 級の金属打撃・鐘・硬質レーザー・重厚ベース用）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "osc.fm4",
  summary: "4 オペレータ・8 アルゴリズム＋OP4 自己帰還を備えた本格 FM シンセ（金属打撃・鐘・硬質レーザー・アーケード／ボス SE 用）",
  inputs: {},
  params: {
    algo: p.enum({
      values: ["0", "1", "2", "3", "4", "5", "6", "7"],
      default: "0",
      doc: "FM 配線アルゴリズム（0=4→3→2→1直列金属, 1=(4+3)→2→1ブラス, 2=(4→3+2)→1鐘/打撃, 3=(4→3)+(2→1)デュアル, 4=4→(3+2+1)厚和音, 5=(4→3→2)+1芯+金属, 6=(4→3)+2+1オルガン, 7=4並列加算）",
    }),
    freq: p.number({
      default: 220,
      min: 20,
      max: 8000,
      hardMin: 10,
      hardMax: 16000,
      unit: "Hz",
      curve: "exp",
      doc: "OP1 の基本周波数",
    }),
    r2: p.number({
      default: 2.0,
      min: 0.25,
      max: 16,
      hardMin: 0.1,
      hardMax: 32,
      animatable: false,
      doc: "OP2 の周波数比（非整数比 1.414 / 2.756 等で鐘・金属音になる）",
    }),
    r3: p.number({
      default: 3.5,
      min: 0.25,
      max: 16,
      hardMin: 0.1,
      hardMax: 32,
      animatable: false,
      doc: "OP3 の周波数比",
    }),
    r4: p.number({
      default: 5.0,
      min: 0.25,
      max: 16,
      hardMin: 0.1,
      hardMax: 32,
      animatable: false,
      doc: "OP4 の周波数比",
    }),
    m2: p.number({
      default: 2.4,
      min: 0,
      max: 12,
      hardMin: 0,
      hardMax: 24,
      doc: "OP2 の変調深度（インデックス）",
    }),
    m3: p.number({
      default: 1.6,
      min: 0,
      max: 12,
      hardMin: 0,
      hardMax: 24,
      doc: "OP3 の変調深度",
    }),
    m4: p.number({
      default: 1.2,
      min: 0,
      max: 12,
      hardMin: 0,
      hardMax: 24,
      doc: "OP4 の変調深度",
    }),
    feedback: p.number({
      default: 0.35,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.5,
      doc: "OP4 の自己フィードバック量（上げるほどノコギリ波〜金属ノイズ的な鋭いアタックになる）",
    }),
    modDecay: p.number({
      default: 0.28,
      min: 0,
      max: 5,
      hardMin: 0,
      hardMax: 20,
      unit: "s",
      animatable: false,
      doc: "変調オペレータ（OP2〜4）の減衰時定数（0 で減衰なし。短くすると鐘やスラップ的な音色変化になる）",
    }),
    spread: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "並列キャリア間のステレオ広がり（微小デチューン付き）",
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
    algo: "2",
    freq: 330,
    r2: 1.414,
    r3: 2.756,
    r4: 5.4,
    m2: 3.2,
    m3: 2.4,
    m4: 1.8,
    feedback: 0.55,
    modDecay: 0.22,
    spread: 0.4,
  },
  process(ctx) {
    const algo = ctx.enum("algo");
    const freqStream = ctx.number("freq");
    const r2 = ctx.number("r2").first();
    const r3 = ctx.number("r3").first();
    const r4 = ctx.number("r4").first();
    const m2Stream = ctx.number("m2");
    const m3Stream = ctx.number("m3");
    const m4Stream = ctx.number("m4");
    const fbStream = ctx.number("feedback");
    const modDecay = ctx.number("modDecay").first();
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const tau = Math.PI * 2;

    const [pAL, pAR] = panGains(-spread * 0.65);
    const [pBL, pBR] = panGains(spread * 0.65);

    let ph1 = 0;
    let ph2 = 0;
    let ph3 = 0;
    let ph4 = 0;
    let prevOp4 = 0;
    let prevOp4B = 0;

    for (let i = 0; i < total; i++) {
      const f = clamp(freqStream.at(i), 10, sr * 0.44);
      const sec = i / sr;
      const env2 = modDecay > 0.001 ? Math.exp(-sec / modDecay) : 1;
      const env3 = modDecay > 0.001 ? Math.exp(-sec / (modDecay * 0.72)) : 1;
      const env4 = modDecay > 0.001 ? Math.exp(-sec / (modDecay * 0.52)) : 1;

      const idx2 = Math.max(0, m2Stream.at(i)) * env2;
      const idx3 = Math.max(0, m3Stream.at(i)) * env3;
      const idx4 = Math.max(0, m4Stream.at(i)) * env4;
      const fb = clamp(fbStream.at(i), 0, 2.5);
      const g = dbToGain(gainStream.at(i));

      // OP4 は自己帰還（2サンプル平均で高域発振の暴れを防止＝DX7 方式）
      const fbSig = 0.5 * (prevOp4 + prevOp4B) * fb;
      const op4 = Math.sin(ph4 * tau + fbSig);
      prevOp4B = prevOp4;
      prevOp4 = op4;

      let outL = 0;
      let outR = 0;

      switch (algo) {
        case "0": {
          // 4 → 3 → 2 → 1
          const op3 = Math.sin(ph3 * tau + op4 * idx4);
          const op2 = Math.sin(ph2 * tau + op3 * idx3);
          const op1 = Math.sin(ph1 * tau + op2 * idx2);
          outL = op1;
          outR = op1;
          break;
        }
        case "1": {
          // (4 + 3) → 2 → 1
          const op3 = Math.sin(ph3 * tau);
          const op2 = Math.sin(ph2 * tau + op4 * idx4 + op3 * idx3);
          const op1 = Math.sin(ph1 * tau + op2 * idx2);
          outL = op1;
          outR = op1;
          break;
        }
        case "2": {
          // (4 → 3 + 2) → 1
          const op3 = Math.sin(ph3 * tau + op4 * idx4);
          const op2 = Math.sin(ph2 * tau);
          const op1 = Math.sin(ph1 * tau + op3 * idx3 + op2 * idx2);
          outL = op1;
          outR = op1;
          break;
        }
        case "3": {
          // (4 → 3) + (2 → 1) デュアルキャリア
          const op3 = Math.sin(ph3 * tau + op4 * idx4);
          const op2 = Math.sin(ph2 * tau);
          const op1 = Math.sin(ph1 * tau + op2 * idx2);
          outL = (op1 * pAL + op3 * pBL) * 0.72;
          outR = (op1 * pAR + op3 * pBR) * 0.72;
          break;
        }
        case "4": {
          // 4 → (3 + 2 + 1)
          const mod = op4 * idx4;
          const op3 = Math.sin(ph3 * tau + mod);
          const op2 = Math.sin(ph2 * tau + mod * 0.8);
          const op1 = Math.sin(ph1 * tau + mod * 0.65);
          outL = (op1 * 0.55 + op2 * pAL * 0.45 + op3 * pBL * 0.45) * 0.75;
          outR = (op1 * 0.55 + op2 * pAR * 0.45 + op3 * pBR * 0.45) * 0.75;
          break;
        }
        case "5": {
          // (4 → 3 → 2) + 1
          const op3 = Math.sin(ph3 * tau + op4 * idx4);
          const op2 = Math.sin(ph2 * tau + op3 * idx3);
          const op1 = Math.sin(ph1 * tau);
          outL = (op1 * 0.65 + op2 * pBL * 0.55) * 0.82;
          outR = (op1 * 0.65 + op2 * pBR * 0.55) * 0.82;
          break;
        }
        case "6": {
          // (4 → 3) + 2 + 1
          const op3 = Math.sin(ph3 * tau + op4 * idx4);
          const op2 = Math.sin(ph2 * tau);
          const op1 = Math.sin(ph1 * tau);
          outL = (op1 * 0.5 + op2 * pAL * 0.45 + op3 * pBL * 0.5) * 0.76;
          outR = (op1 * 0.5 + op2 * pAR * 0.45 + op3 * pBR * 0.5) * 0.76;
          break;
        }
        default: {
          // 7: 4並列加算
          const op3 = Math.sin(ph3 * tau);
          const op2 = Math.sin(ph2 * tau);
          const op1 = Math.sin(ph1 * tau);
          outL = (op1 * 0.45 + op2 * pAL * 0.38 + op3 * pBL * 0.35 + op4 * 0.25) * 0.78;
          outR = (op1 * 0.45 + op2 * pAR * 0.38 + op3 * pBR * 0.35 + op4 * 0.25) * 0.78;
          break;
        }
      }

      out.left[i] = outL * g;
      out.right[i] = outR * g;

      ph1 += f / sr;
      ph2 += (f * r2) / sr;
      ph3 += (f * r3) / sr;
      ph4 += (f * r4) / sr;
      if (ph1 >= 1) ph1 -= Math.floor(ph1);
      if (ph2 >= 1) ph2 -= Math.floor(ph2);
      if (ph3 >= 1) ph3 -= Math.floor(ph3);
      if (ph4 >= 1) ph4 -= Math.floor(ph4);
    }

    return out;
  },
});
