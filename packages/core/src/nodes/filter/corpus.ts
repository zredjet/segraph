// filter.corpus — 物理共鳴体リゾネータ FX（Ableton Corpus / Mutable Rings 流）。
// 任意の入力信号（シンセ・ノイズ・打撃音）を 8 種の物理形状（梁・マリンバ・弦・膜・金属板・管・空洞・結晶）の 16 モード共振バンクで励起する。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { DcBlocker } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const CORPUS_MATERIALS = [
  "beam",
  "marimba",
  "string",
  "membrane",
  "plate",
  "pipe",
  "tube",
  "crystal",
] as const;

export type CorpusMaterial = (typeof CORPUS_MATERIALS)[number];

const MODE_COUNT = 16;

const MATERIAL_RATIOS: Readonly<Record<CorpusMaterial, readonly number[]>> = {
  // オイラー・ベルヌーイ梁（金属バー・鉄琴）
  beam: [1.0, 2.756, 5.404, 8.933, 13.344, 18.64, 24.8, 31.8, 39.6, 48.2, 57.5, 67.6, 78.4, 89.9, 102.0, 115.0],
  // マリンバ（基音＋4 倍音アーチ調律・高次急減衰）
  marimba: [1.0, 3.98, 9.21, 15.8, 22.9, 30.8, 39.2, 48.1, 57.6, 67.4, 77.8, 88.5, 99.6, 111.0, 123.0, 135.5],
  // 剛性付き弦（調和列＋わずかなストレッチ）
  string: [1.0, 2.004, 3.012, 4.028, 5.052, 6.085, 7.128, 8.182, 9.248, 10.326, 11.417, 12.522, 13.642, 14.777, 15.928, 17.095],
  // 円形膜（ベッセル零点・打楽器／胴鳴り）
  membrane: [1.0, 1.594, 2.136, 2.296, 2.653, 2.917, 3.156, 3.501, 3.60, 3.872, 4.059, 4.241, 4.618, 4.903, 5.131, 5.42],
  // 2D 金属プレート（クラドニ非調和密集）
  plate: [1.0, 1.48, 1.93, 2.41, 2.86, 3.31, 3.89, 4.42, 5.05, 5.68, 6.39, 7.12, 7.91, 8.74, 9.63, 10.58],
  // 閉管／開管エアコラム（奇数倍音優位の管共鳴）
  pipe: [1.0, 2.99, 5.02, 7.01, 9.04, 11.03, 13.06, 15.08, 17.11, 19.15, 21.19, 23.24, 25.3, 27.37, 29.44, 31.52],
  // 中空ダクト・SF 金属筒（低中域の濃い共鳴）
  tube: [1.0, 1.414, 2.0, 2.236, 2.828, 3.162, 3.606, 4.123, 4.472, 5.0, 5.385, 5.831, 6.325, 6.708, 7.211, 7.81],
  // クリスタル／ガラス（広間隔で澄んだ高 Q 倍音）
  crystal: [1.0, 2.32, 2.76, 4.25, 5.40, 6.63, 7.91, 9.38, 10.85, 12.45, 14.1, 15.8, 17.5, 19.3, 21.2, 23.0],
};

const MATERIAL_DAMP_SLOPE: Readonly<Record<CorpusMaterial, number>> = {
  beam: 0.72,
  marimba: 1.95,
  string: 0.85,
  membrane: 1.35,
  plate: 0.65,
  pipe: 1.05,
  tube: 1.15,
  crystal: 0.45,
};

export interface CorpusModePreview {
  readonly freqHz: number;
  readonly amp: number;
  readonly decayNorm: number;
}

function computeModeLayout(
  material: CorpusMaterial,
  tuneHz: number,
  brightness: number,
  inharmonic: number,
  hitPos: number,
): CorpusModePreview[] {
  const baseRatios = MATERIAL_RATIOS[material] ?? MATERIAL_RATIOS.plate;
  const slope = MATERIAL_DAMP_SLOPE[material] ?? 1.0;
  const warpExp = Math.pow(2, clamp(inharmonic, -0.5, 0.5) * 0.9);
  const bright = clamp(brightness, 0, 1);
  const pos = clamp(hitPos, 0.02, 0.98);

  const modes: CorpusModePreview[] = [];
  for (let k = 0; k < MODE_COUNT; k++) {
    const rawR = baseRatios[k]!;
    const r = k === 0 ? 1 : Math.pow(rawR, warpExp);
    const freqHz = tuneHz * r;
    // 打撃／受聴位置による節（ノード）重み付け（中心付近は偶数次が減り、端寄りで高次が立つ）
    const nodal = 0.28 + 0.72 * Math.abs(Math.sin(Math.PI * (k + 1) * pos));
    const brightExp = 1.65 - bright * 1.3;
    const rolloff = 1 / Math.pow(Math.max(1, r), Math.max(0.18, brightExp * 0.62));
    const decayNorm = 1 / (1 + Math.pow(k / 5.5, 1.35) * slope * (1.35 - bright * 0.85));
    modes.push({
      freqHz,
      amp: nodal * rolloff,
      decayNorm: clamp(decayNorm, 0.08, 1),
    });
  }
  return modes;
}

/** OLED ビジュアライザ用：各共振モードの周波数・振幅・減衰比を返す。 */
export function sampleCorpusPreview(
  material: CorpusMaterial,
  tuneHz: number,
  brightness: number,
  inharmonic: number,
  hitPos: number,
): readonly CorpusModePreview[] {
  return computeModeLayout(material, clamp(tuneHz, 30, 4000), brightness, inharmonic, hitPos);
}

export default defineNode({
  type: "filter.corpus",
  summary:
    "物理共鳴体リゾネータ FX（Ableton Corpus / Rings 流）。任意の入力音を金属板・梁・マリンバ・弦・膜・管・空洞・結晶の 16 モード共振バンクで共鳴させ、リアルな材質感と空間胴鳴りを付与する",
  inputs: {
    in: { doc: "励振元となるオーディオ入力（シンセ・ノイズ・打撃音など任意）" },
  },
  params: {
    material: p.enum({
      values: CORPUS_MATERIALS,
      default: "plate",
      doc: "共鳴体の物理形状（beam / marimba / string / membrane / plate / pipe / tube / crystal）",
    }),
    tune: p.number({
      default: 220,
      min: 40,
      max: 2000,
      hardMin: 20,
      hardMax: 6000,
      unit: "Hz",
      curve: "exp",
      doc: "共鳴体の基本ピッチ周波数（変調やピッチスイープ対応）",
    }),
    decay: p.number({
      default: 0.38,
      min: 0.02,
      max: 3.5,
      hardMin: 0.01,
      hardMax: 12.0,
      unit: "s",
      curve: "exp",
      doc: "共鳴の減衰時間（短いと乾いた胴鳴り、長いと金属・ガラス残響）",
    }),
    brightness: p.number({
      default: 0.62,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "高次共振モードの明るさと減衰維持率",
    }),
    inharmonic: p.number({
      default: 0,
      min: -0.5,
      max: 0.5,
      hardMin: -0.8,
      hardMax: 0.8,
      animatable: false,
      doc: "共振モード間隔の非調和ストレッチ（負で密集・正で金属／SF 的に拡散）",
    }),
    hitPos: p.number({
      default: 0.34,
      min: 0.05,
      max: 0.95,
      hardMin: 0.02,
      hardMax: 0.98,
      animatable: false,
      doc: "共鳴体の励振／聴取位置（中心=中空、端寄り=鋭い倍音）",
    }),
    ratio: p.number({
      default: 1.0,
      min: 0.5,
      max: 1.5,
      hardMin: 0.25,
      hardMax: 2.0,
      animatable: false,
      doc: "L/R 間の共鳴サイズ比（1.0 で対称、わずかにずらすと立体的な胴鳴り）",
    }),
    bleed: p.number({
      default: 0.18,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "励振アタックのダイレクト滲み量（打撃芯を残す）",
    }),
    width: p.number({
      default: 0.48,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "共振モードのステレオ広がり幅",
    }),
    wet: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ドライ／ウェット混合比",
    }),
  },
  example: {
    in: "<励振元>",
    material: "plate",
    tune: 240,
    decay: 0.42,
    brightness: 0.68,
    hitPos: 0.28,
    width: 0.5,
    wet: 0.75,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const material = ctx.enum("material") as CorpusMaterial;
    const tuneStream = ctx.number("tune");
    const decayStream = ctx.number("decay");
    const brightStream = ctx.number("brightness");
    const inharmonic = ctx.number("inharmonic").first();
    const hitPos = ctx.number("hitPos").first();
    const ratioLR = clamp(ctx.number("ratio").first(), 0.25, 2.0);
    const bleed = clamp(ctx.number("bleed").first(), 0, 1);
    const width = clamp(ctx.number("width").first(), 0, 1);
    const wetStream = ctx.number("wet");

    const n = ctx.totalSamples;
    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const out = createStereoBuffer(n);

    const baseRatios = MATERIAL_RATIOS[material] ?? MATERIAL_RATIOS.plate;
    const slope = MATERIAL_DAMP_SLOPE[material] ?? 1.0;
    const warpExp = Math.pow(2, clamp(inharmonic, -0.5, 0.5) * 0.9);
    const pos = clamp(hitPos, 0.02, 0.98);

    const ratios = new Float64Array(MODE_COUNT);
    const nodalWeights = new Float64Array(MODE_COUNT);
    const panL = new Float64Array(MODE_COUNT);
    const panR = new Float64Array(MODE_COUNT);

    for (let k = 0; k < MODE_COUNT; k++) {
      ratios[k] = k === 0 ? 1 : Math.pow(baseRatios[k]!, warpExp);
      nodalWeights[k] = 0.28 + 0.72 * Math.abs(Math.sin(Math.PI * (k + 1) * pos));
      // 交互に左右へ控えめにパン分散（モノラル合算時にも相殺しない同相パン）
      const sign = k % 2 === 0 ? 1 : -1;
      const spreadFrac = width * 0.55 * (k === 0 ? 0.12 : 0.4 + 0.6 * (k / (MODE_COUNT - 1)));
      const pVal = clamp(sign * spreadFrac, -0.85, 0.85);
      const ang = (pVal + 1) * 0.25 * Math.PI;
      panL[k] = Math.cos(ang);
      panR[k] = Math.sin(ang);
    }

    // 各モードの 2 次共振状態（L / R 独立）
    const y1L = new Float64Array(MODE_COUNT);
    const y2L = new Float64Array(MODE_COUNT);
    const y1R = new Float64Array(MODE_COUNT);
    const y2R = new Float64Array(MODE_COUNT);

    // 係数配列（制御レート 32 サンプルごとに更新）
    const a1L = new Float64Array(MODE_COUNT);
    const a2L = new Float64Array(MODE_COUNT);
    const gL = new Float64Array(MODE_COUNT);
    const a1R = new Float64Array(MODE_COUNT);
    const a2R = new Float64Array(MODE_COUNT);
    const gR = new Float64Array(MODE_COUNT);
    const active = new Uint8Array(MODE_COUNT);

    const updateCoeffs = (idx: number): void => {
      const tuneHz = clamp(tuneStream.at(idx), 20, 6000);
      const decaySec = clamp(decayStream.at(idx), 0.01, 12.0);
      const bright = clamp(brightStream.at(idx), 0, 1);
      const brightExp = 1.65 - bright * 1.3;
      let energySum = 0;

      for (let k = 0; k < MODE_COUNT; k++) {
        const rRatio = ratios[k]!;
        const fL = tuneHz * rRatio;
        const fR = clamp(fL * ratioLR, 20, nyquist);
        if (fL >= nyquist || fL < 18) {
          active[k] = 0;
          continue;
        }
        active[k] = 1;
        const decayNorm = clamp(1 / (1 + Math.pow(k / 5.5, 1.35) * slope * (1.35 - bright * 0.85)), 0.06, 1);
        const t60 = Math.max(0.008, decaySec * decayNorm);
        const poleR = clamp(Math.exp(-6.907755278982137 / (t60 * sr)), 0.82, 0.99975);
        const wL = (2 * Math.PI * fL) / sr;
        const wR = (2 * Math.PI * fR) / sr;
        const rolloff = 1 / Math.pow(Math.max(1, rRatio), Math.max(0.18, brightExp * 0.62));
        const modeAmp = nodalWeights[k]! * rolloff;
        // バンドパス共振器のエネルギー整合ゲイン (1 - r) * sqrt(1 - r^2) 系スケーリング
        const gainNorm = (1 - poleR) * 1.95 * modeAmp;

        a1L[k] = 2 * poleR * Math.cos(wL);
        a2L[k] = poleR * poleR;
        gL[k] = gainNorm * panL[k]!;

        a1R[k] = 2 * poleR * Math.cos(wR);
        a2R[k] = poleR * poleR;
        gR[k] = gainNorm * panR[k]!;
        energySum += modeAmp * modeAmp;
      }

      const normScale = energySum > 1e-6 ? 1.55 / Math.sqrt(energySum) : 1;
      for (let k = 0; k < MODE_COUNT; k++) {
        gL[k] = gL[k]! * normScale;
        gR[k] = gR[k]! * normScale;
      }
    };

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const CTRL_STEP = 32;
    const isStatic = tuneStream.isConstant && decayStream.isConstant && brightStream.isConstant;
    updateCoeffs(0);

    for (let i = 0; i < n; i++) {
      if (!isStatic && (i & (CTRL_STEP - 1)) === 0 && i > 0) {
        updateCoeffs(i);
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const excL = inL * 0.85 + inR * 0.15;
      const excR = inR * 0.85 + inL * 0.15;

      let resL = 0;
      let resR = 0;
      for (let k = 0; k < MODE_COUNT; k++) {
        if (active[k] === 0) continue;
        const nL = gL[k]! * excL + a1L[k]! * y1L[k]! - a2L[k]! * y2L[k]!;
        y2L[k] = y1L[k]!;
        y1L[k] = nL;
        resL += nL;

        const nR = gR[k]! * excR + a1R[k]! * y1R[k]! - a2R[k]! * y2R[k]!;
        y2R[k] = y1R[k]!;
        y1R[k] = nR;
        resR += nR;
      }

      // 穏やかなソフトクリップで超高 Q 共鳴の過大スパイクを防ぐ
      const wetL = Math.tanh(dcL.processSample(resL + excL * bleed * 0.45) * 0.92) / 0.92;
      const wetR = Math.tanh(dcR.processSample(resR + excR * bleed * 0.45) * 0.92) / 0.92;
      const w = clamp(wetStream.at(i), 0, 1);
      out.left[i] = inL * (1 - w) + wetL * w;
      out.right[i] = inR * (1 - w) + wetR * w;
    }

    return out;
  },
});
