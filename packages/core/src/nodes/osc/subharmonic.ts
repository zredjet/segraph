// osc.subharmonic — シネマティック・サブハーモニック＆ブラーム重低音エンジン（Trautonium / Moog Subharmonicon 流）。
// 基音に対する分数倍音列（f/2, f/3, f/4, f/5, f/6）＋位相固定モノラル・サブサイン＋ブラス共鳴＋シネマティックピッチドロップを 1 ノードで生成する。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { Prng } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const SUBHARMONIC_MODES = [
  "braaam",
  "trautonium",
  "sub_organ",
  "mecha_hum",
  "abyss_drop",
] as const;

export type SubharmonicMode = (typeof SUBHARMONIC_MODES)[number];

const SUB_DIVISORS = [1, 2, 3, 4, 5, 6] as const;

const MODE_WEIGHTS: Readonly<Record<SubharmonicMode, readonly number[]>> = {
  braaam: [0.95, 0.88, 0.56, 0.72, 0.34, 0.42],
  trautonium: [0.65, 0.9, 0.85, 0.7, 0.62, 0.48],
  sub_organ: [0.8, 1.0, 0.45, 0.82, 0.25, 0.3],
  mecha_hum: [0.72, 0.68, 0.82, 0.52, 0.78, 0.58],
  abyss_drop: [0.55, 0.96, 0.62, 0.88, 0.4, 0.52],
};

export interface SubharmonicPreview {
  readonly ratios: readonly { div: number; freqHz: number; amp: number }[];
  readonly wave: readonly number[];
}

/** OLED ビジュアライザ用：サブハーモニック分数倍音列の強度分布と代表波形 1 周期を返す。 */
export function sampleSubharmonicPreview(
  mode: SubharmonicMode,
  freqHz: number,
  subMix: number,
  brass: number,
  drive: number,
): SubharmonicPreview {
  const weights = MODE_WEIGHTS[mode] ?? MODE_WEIGHTS.braaam;
  const sub = clamp(subMix, 0, 1);
  const br = clamp(brass, 0, 1);
  const drv = 1 + clamp(drive, 0, 1) * 3.8;

  const ratios = SUB_DIVISORS.map((div, idx) => {
    const baseW = weights[idx]!;
    const scaled = idx === 0 ? baseW * (0.45 + br * 0.55) : baseW * (0.25 + sub * 0.85);
    return { div, freqHz: freqHz / div, amp: clamp(scaled, 0, 1) };
  });

  const N = 96;
  const wave: number[] = [];
  for (let i = 0; i < N; i++) {
    const ph = (i / N) * Math.PI * 2;
    let s = 0;
    for (let k = 0; k < ratios.length; k++) {
      const r = ratios[k]!;
      // 分数倍音の合成（視覚的に見やすいよう 6 周期窓で描画）
      const p6 = (ph * 6) / r.div;
      const sawLike = Math.sin(p6) + br * 0.42 * Math.sin(p6 * 2) + br * 0.24 * Math.sin(p6 * 3);
      s += sawLike * r.amp;
    }
    wave.push(Math.tanh((s / 3.4) * drv));
  }
  return { ratios, wave };
}

export default defineNode({
  type: "osc.subharmonic",
  summary:
    "シネマティック・サブハーモニック＆ブラーム重低音エンジン（Trautonium / Subharmonicon 流）。分数倍音列 f/2..f/6＋位相固定サブサイン＋ブラス共鳴＋ピッチドロップでモノラル耐性の高い重低音・ボス登場・巨大メカ音を作る",
  inputs: {
    fmIn: { optional: true, doc: "外部オーディオレート FM 変調入力（任意）" },
  },
  params: {
    mode: p.enum({
      values: SUBHARMONIC_MODES,
      default: "braaam",
      doc: "サブハーモニック配列モード（braaam / trautonium / sub_organ / mecha_hum / abyss_drop）",
    }),
    freq: p.number({
      default: 165,
      min: 45,
      max: 880,
      hardMin: 24,
      hardMax: 4000,
      unit: "Hz",
      curve: "exp",
      doc: "基音周波数（この下へ f/2, f/3, f/4, f/5, f/6 の分数倍音が展開される）",
    }),
    subMix: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "分数倍音列（f/2..f/6）の厚み",
    }),
    subSine: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "位相固定モノラル・サブサイン（f/2）の補強量（モノラル合算でも絶対に消えない芯）",
    }),
    brass: p.number({
      default: 0.62,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "アナログブラス風の倍音・ホルン共鳴の鋭さ",
    }),
    dropDepth: p.number({
      default: 0.35,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 4,
      unit: "oct",
      animatable: false,
      doc: "シネマティック・サブピッチドロップ幅（オクターブ。loop=true 時は自動抑制）",
    }),
    dropTime: p.number({
      default: 0.32,
      min: 0.03,
      max: 2.0,
      hardMin: 0.01,
      hardMax: 6.0,
      unit: "s",
      animatable: false,
      doc: "ピッチドロップの到達時間",
    }),
    drive: p.number({
      default: 0.48,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ブラス・チューブ飽和ドライブ量",
    }),
    spread: p.number({
      default: 0.42,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "中高域（180Hz 以上）のみのステレオ広がり（超低域は常にセンター固定）",
    }),
    fmAmount: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      doc: "外部 fmIn からの追加オーディオレート FM 深度",
    }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "微小デチューンの乱数種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    mode: "braaam",
    freq: 150,
    subMix: 0.78,
    subSine: 0.6,
    brass: 0.68,
    dropDepth: 0.45,
    dropTime: 0.38,
    drive: 0.52,
    spread: 0.45,
  },
  process(ctx) {
    const mode = ctx.enum("mode") as SubharmonicMode;
    const freqStream = ctx.number("freq");
    const subMixStream = ctx.number("subMix");
    const subSineStream = ctx.number("subSine");
    const brassStream = ctx.number("brass");
    const dropDepth = ctx.loop ? 0 : clamp(ctx.number("dropDepth").first(), 0, 4);
    const dropTime = clamp(ctx.number("dropTime").first(), 0.01, 6.0);
    const driveStream = ctx.number("drive");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const fmAmtStream = ctx.number("fmAmount");
    const gainStream = ctx.number("gain");
    const fmIn = ctx.inputs.fmIn ?? null;
    const seed = ctx.int("seed");

    const n = ctx.totalSamples;
    const sr = ctx.sampleRate;
    const tau = Math.PI * 2;
    const out = createStereoBuffer(n);

    const weights = MODE_WEIGHTS[mode] ?? MODE_WEIGHTS.braaam;
    const rng = new Prng(seed, 71);
    const phasesL = new Float64Array(SUB_DIVISORS.length);
    const phasesR = new Float64Array(SUB_DIVISORS.length);
    const detuneR = new Float64Array(SUB_DIVISORS.length);
    for (let k = 0; k < SUB_DIVISORS.length; k++) {
      // loop=true 時は完全位相連続を保つため微小デチューンを 0 周期整合へ抑える
      const det = ctx.loop ? 0 : (rng.nextBipolar() * 0.0045 + (k % 2 === 0 ? 0.0022 : -0.0022)) * spread;
      detuneR[k] = 1 + det;
    }

    let subSinePhase = 0;
    const brassFltL = new ZdfSvf();
    const brassFltR = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    const loopCyclesBase = ctx.loop ? Math.max(1, Math.round((freqStream.first() / 6) * ctx.duration)) : 0;
    const loopBaseHz = ctx.loop ? (loopCyclesBase * 6) / Math.max(0.05, ctx.duration) : 0;

    for (let i = 0; i < n; i++) {
      const sec = i / sr;
      const dropEnv = dropDepth > 0 ? Math.exp(-sec / Math.max(0.02, dropTime * 0.45)) : 0;
      const dropMult = dropDepth > 0 ? Math.pow(2, dropDepth * (dropEnv - 0.5)) : 1;
      const fRaw = ctx.loop && freqStream.isConstant ? loopBaseHz : clamp(freqStream.at(i), 20, 4000);
      const fmVal = fmIn ? (fmIn.left[i]! + fmIn.right[i]!) * 0.5 * fmAmtStream.at(i) : 0;
      const f = clamp(fRaw * dropMult * (1 + fmVal * 0.35), 22, sr * 0.4);

      const subMix = clamp(subMixStream.at(i), 0, 1);
      const subSine = clamp(subSineStream.at(i), 0, 1);
      const brass = clamp(brassStream.at(i), 0, 1);
      const drive = clamp(driveStream.at(i), 0, 1);

      // 位相固定モノラル・サブサイン（f/2、最低 28Hz ガード）
      const subFreq = f * 0.5 < 28 ? f : f * 0.5;
      subSinePhase += subFreq / sr;
      if (subSinePhase >= 1) subSinePhase -= Math.floor(subSinePhase);
      const subCore = Math.sin(subSinePhase * tau) * subSine * 0.72;

      let upperL = 0;
      let upperR = 0;
      for (let k = 0; k < SUB_DIVISORS.length; k++) {
        const div = SUB_DIVISORS[k]!;
        const fk = f / div;
        if (fk < 22) continue;
        const w = k === 0 ? weights[k]! * (0.45 + brass * 0.55) : weights[k]! * (0.2 + subMix * 0.85);
        const dpL = fk / sr;
        const dpR = (fk * (fk >= 140 ? detuneR[k]! : 1)) / sr;
        phasesL[k] = (phasesL[k]! + dpL) % 1;
        phasesR[k] = (phasesR[k]! + dpR) % 1;

        const pL = phasesL[k]!;
        const pR = phasesR[k]!;
        // ブラス倍音豊かなポリノコギリ近似（奇数・偶数倍音を滑らかにブレンド）
        const sL =
          Math.sin(pL * tau) +
          brass * 0.48 * Math.sin(pL * tau * 2) +
          brass * 0.28 * Math.sin(pL * tau * 3) +
          brass * 0.16 * Math.sin(pL * tau * 5);
        const sR =
          Math.sin(pR * tau) +
          brass * 0.48 * Math.sin(pR * tau * 2) +
          brass * 0.28 * Math.sin(pR * tau * 3) +
          brass * 0.16 * Math.sin(pR * tau * 5);
        upperL += sL * w;
        upperR += sR * w;
      }

      if ((i & 31) === 0) {
        const cutoff = clamp(f * (1.8 + brass * 9.5 + drive * 3.5), 140, Math.min(9500, sr * 0.42));
        const q = 0.85 + brass * 1.6;
        brassFltL.setParams("lowpass", cutoff, q, 0, sr);
        brassFltR.setParams("lowpass", cutoff, q, 0, sr);
      }

      const drvScale = 1 + drive * 3.6;
      const shapedL = Math.tanh(brassFltL.processSample(upperL * 0.34) * drvScale) / Math.tanh(drvScale * 0.9 + 0.35);
      const shapedR = Math.tanh(brassFltR.processSample(upperR * 0.34) * drvScale) / Math.tanh(drvScale * 0.9 + 0.35);

      // モノラル耐性確保：低域は完全同相 subCore、中高域のみ spread でステレオ化
      const mid = (shapedL + shapedR) * 0.5;
      const side = (shapedL - shapedR) * 0.5 * spread;
      const g = dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh((dcL.processSample(mid + side) * 0.82 + subCore) * 0.95) * g;
      out.right[i] = Math.tanh((dcR.processSample(mid - side) * 0.82 + subCore) * 0.95) * g;
    }

    return out;
  },
});
