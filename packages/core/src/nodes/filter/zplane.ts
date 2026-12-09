// filter.zplane — E-mu Morpheus / Serum 2 流 6 極 Z-Plane モーフィング・レゾネーターフィルタ
// （14 種の彫刻済み多峰共鳴骨格 Shape A ↔ Shape B を対数周波数空間で滑らかに連続補間）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const ZPLANE_SHAPES = [
  "vowel_a",
  "vowel_i",
  "vowel_u",
  "metal_tube",
  "alien_throat",
  "phaser_6notch",
  "laser_chirp",
  "crystal_comb",
  "cyber_talk",
  "deep_abyss",
  "glass_harp",
  "insect_chatter",
  "acid_triple",
  "hollow_wood",
] as const;

export type ZPlaneShape = (typeof ZPLANE_SHAPES)[number];

/** 各シェイプの 6 極定義：[中心周波数 Hz, Q, ピーク/ノッチゲイン dB]。 */
export type ZPlanePole = readonly [freqHz: number, q: number, gainDb: number];

export const ZPLANE_POLE_TABLE: Readonly<Record<ZPlaneShape, readonly [ZPlanePole, ZPlanePole, ZPlanePole, ZPlanePole, ZPlanePole, ZPlanePole]>> = {
  vowel_a: [
    [730, 5.2, 13],
    [1090, 5.6, 11],
    [2440, 6.2, 8],
    [3400, 4.5, 4],
    [450, 3.2, -10],
    [1680, 3.8, -11],
  ],
  vowel_i: [
    [270, 5.4, 12],
    [2290, 6.8, 13],
    [3010, 6.4, 9],
    [4200, 5.0, 5],
    [820, 2.8, -14],
    [1450, 3.2, -12],
  ],
  vowel_u: [
    [300, 5.2, 13],
    [870, 5.5, 11],
    [2240, 6.0, 6],
    [3200, 4.0, -6],
    [1420, 3.4, -14],
    [4600, 2.6, -12],
  ],
  metal_tube: [
    [380, 7.5, 11],
    [910, 8.2, 12],
    [1760, 9.0, 12],
    [2980, 9.5, 11],
    [4450, 8.5, 9],
    [1280, 5.0, -14],
  ],
  alien_throat: [
    [210, 6.2, 12],
    [610, 7.5, 13],
    [1520, 8.2, 12],
    [2890, 7.0, 10],
    [980, 4.2, -15],
    [4100, 5.0, 7],
  ],
  phaser_6notch: [
    [240, 4.8, -16],
    [540, 5.2, -16],
    [1180, 5.8, -16],
    [2350, 6.0, -15],
    [4600, 5.5, -14],
    [820, 3.6, 8],
  ],
  laser_chirp: [
    [460, 4.2, -10],
    [1150, 7.0, 13],
    [2650, 8.5, 14],
    [5200, 7.5, 11],
    [1820, 5.0, -12],
    [7600, 5.2, 7],
  ],
  crystal_comb: [
    [520, 9.0, 11],
    [1040, 9.5, 11],
    [1560, 9.5, 10],
    [2600, 9.8, 12],
    [4160, 9.2, 11],
    [6240, 8.5, 9],
  ],
  cyber_talk: [
    [420, 6.8, 12],
    [1340, 8.0, 14],
    [2180, 7.4, 11],
    [3620, 8.2, 10],
    [840, 4.5, -15],
    [2900, 5.2, -13],
  ],
  deep_abyss: [
    [110, 4.5, 12],
    [260, 5.6, 11],
    [580, 4.8, 7],
    [1200, 3.2, -12],
    [2400, 2.8, -15],
    [4800, 2.4, -16],
  ],
  glass_harp: [
    [680, 8.5, 10],
    [1490, 9.2, 12],
    [2820, 9.8, 13],
    [4650, 9.0, 11],
    [7200, 8.0, 8],
    [1050, 4.5, -12],
  ],
  insect_chatter: [
    [880, 7.8, 11],
    [1920, 8.6, 13],
    [3350, 9.0, 14],
    [5150, 8.5, 12],
    [420, 3.5, -14],
    [2580, 5.4, -13],
  ],
  acid_triple: [
    [340, 6.5, 14],
    [1020, 7.2, 13],
    [2750, 6.8, 11],
    [650, 4.0, -12],
    [1720, 4.4, -12],
    [5200, 3.0, -10],
  ],
  hollow_wood: [
    [240, 6.2, 12],
    [620, 7.0, 11],
    [1290, 6.4, 8],
    [2150, 5.0, -10],
    [3800, 3.6, -13],
    [420, 4.2, -11],
  ],
};

function interpolatePoles(
  shapeA: ZPlaneShape,
  shapeB: ZPlaneShape,
  morph: number,
  shiftSt: number,
  spread: number,
  qScale: number,
): [number, number, number][] {
  const pa = ZPLANE_POLE_TABLE[shapeA];
  const pb = ZPLANE_POLE_TABLE[shapeB];
  const m = clamp(morph, 0, 1);
  const shiftMult = Math.pow(2, clamp(shiftSt, -36, 36) / 12);
  const sp = clamp(spread, 0.3, 2.5);
  const qs = clamp(qScale, 0.3, 3.0);

  // 対数中心（約 1200Hz）を基準に spread で極間隔を伸縮
  const pivotLog = Math.log(1200);
  const out: [number, number, number][] = [];

  for (let k = 0; k < 6; k++) {
    const [fa, qa, ga] = pa[k]!;
    const [fb, qb, gb] = pb[k]!;
    const logF = Math.log(fa) * (1 - m) + Math.log(fb) * m;
    const stretchedLog = pivotLog + (logF - pivotLog) * sp;
    const f = clamp(Math.exp(stretchedLog) * shiftMult, 35, 16000);
    const q = clamp((qa * (1 - m) + qb * m) * qs, 0.6, 16);
    const g = clamp(ga * (1 - m) + gb * m, -18, 16);
    out.push([f, q, g]);
  }
  return out;
}

export interface ZPlaneResponsePreview {
  readonly freqs: number[];
  readonly curveA: number[];
  readonly curveB: number[];
  readonly morphed: number[];
}

/** GUI ZPlaneVisualizer 用の 6 極周波数応答カーブ（Shape A / Shape B / 現在モーフ状態）。 */
export function sampleZPlaneResponse(
  opts: {
    shapeA: ZPlaneShape;
    shapeB: ZPlaneShape;
    morph: number;
    shift?: number;
    spread?: number;
    qScale?: number;
  },
  points = 72,
): ZPlaneResponsePreview {
  const n = Math.max(16, points);
  const shift = opts.shift ?? 0;
  const spread = opts.spread ?? 1;
  const qScale = opts.qScale ?? 1;

  const polesA = interpolatePoles(opts.shapeA, opts.shapeA, 0, shift, spread, qScale);
  const polesB = interpolatePoles(opts.shapeB, opts.shapeB, 0, shift, spread, qScale);
  const polesM = interpolatePoles(opts.shapeA, opts.shapeB, opts.morph, shift, spread, qScale);

  const evalSet = (hz: number, poles: readonly [number, number, number][]): number => {
    let db = 0;
    for (const [fc, q, g] of poles) {
      const dist = Math.log2(hz / fc);
      const width = Math.max(0.12, 1.35 / Math.sqrt(q));
      db += g * Math.exp(-(dist * dist) / (width * width));
    }
    return clamp(db * 0.72, -26, 22);
  };

  const logMin = Math.log(40);
  const logMax = Math.log(14000);
  const freqs: number[] = [];
  const curveA: number[] = [];
  const curveB: number[] = [];
  const morphed: number[] = [];

  for (let i = 0; i < n; i++) {
    const hz = Math.exp(logMin + (i / (n - 1)) * (logMax - logMin));
    freqs.push(hz);
    curveA.push(evalSet(hz, polesA));
    curveB.push(evalSet(hz, polesB));
    morphed.push(evalSet(hz, polesM));
  }
  return { freqs, curveA, curveB, morphed };
}

export default defineNode({
  type: "filter.zplane",
  summary:
    "E-mu Morpheus / Serum 2 流の 6 極 Z-Plane モーフィングフィルタ。14 種の多峰レゾナンス骨格（Shape A ↔ Shape B）を対数空間で連続補間し、喋る武器・異星クリーチャー・SF バリアを彫刻する",
  inputs: {
    in: { doc: "Z-Plane モーフィングフィルタを通す入力音声" },
  },
  params: {
    shapeA: p.enum({
      values: ZPLANE_SHAPES,
      default: "alien_throat",
      doc: "開始側（morph=0）の 6 極共鳴骨格",
    }),
    shapeB: p.enum({
      values: ZPLANE_SHAPES,
      default: "cyber_talk",
      doc: "目標側（morph=1）の 6 極共鳴骨格",
    }),
    morph: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "Shape A ↔ Shape B の Z-Plane 補間位置",
    }),
    shift: p.number({
      default: 0,
      min: -24,
      max: 24,
      hardMin: -36,
      hardMax: 36,
      unit: "st",
      doc: "6 極全体の周波数シフト（半音）",
    }),
    spread: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.0,
      hardMin: 0.3,
      hardMax: 2.5,
      doc: "極同士の間隔スケール（1200Hz 中心に伸縮）",
    }),
    qScale: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.2,
      hardMin: 0.3,
      hardMax: 3.0,
      doc: "全 6 極のレゾナンス鋭さ倍率",
    }),
    drive: p.number({
      default: 0.22,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "前段ソフトドライブ量",
    }),
    wet: p.number({
      default: 0.88,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ウェット比率",
    }),
  },
  example: {
    shapeA: "alien_throat",
    shapeB: "cyber_talk",
    morph: { from: 0, to: 1, start: 0, end: 0.65, ease: "inOutQuad" },
    shift: { from: -4, to: 8, start: 0, end: 0.65 },
    qScale: 1.15,
    drive: 0.28,
    wet: 0.9,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const shapeA = ctx.enum("shapeA") as ZPlaneShape;
    const shapeB = ctx.enum("shapeB") as ZPlaneShape;
    const morphStream = ctx.number("morph");
    const shiftStream = ctx.number("shift");
    const spreadStream = ctx.number("spread");
    const qScaleStream = ctx.number("qScale");
    const driveStream = ctx.number("drive");
    const wetStream = ctx.number("wet");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const fltsL = Array.from({ length: 6 }, () => new ZdfSvf());
    const fltsR = Array.from({ length: 6 }, () => new ZdfSvf());
    const blockStride = 8;

    for (let i = 0; i < total; i++) {
      if (i % blockStride === 0) {
        const poles = interpolatePoles(
          shapeA,
          shapeB,
          morphStream.at(i),
          shiftStream.at(i),
          spreadStream.at(i),
          qScaleStream.at(i),
        );
        for (let k = 0; k < 6; k++) {
          const [f, q, g] = poles[k]!;
          const safeF = clamp(f, 35, sr * 0.43);
          fltsL[k]!.setParams("peak", safeF, q, g * 0.72, sr);
          fltsR[k]!.setParams("peak", safeF, q, g * 0.72, sr);
        }
      }

      const dryL = src.left[i]!;
      const dryR = src.right[i]!;
      const drv = 1 + clamp(driveStream.at(i), 0, 1) * 3.2;
      const wet = clamp(wetStream.at(i), 0, 1);

      let yL = drv > 1.02 ? Math.tanh(dryL * drv) / Math.tanh(drv) : dryL;
      let yR = drv > 1.02 ? Math.tanh(dryR * drv) / Math.tanh(drv) : dryR;

      for (let k = 0; k < 6; k++) {
        yL = fltsL[k]!.processSample(yL);
        yR = fltsR[k]!.processSample(yR);
      }

      // 6 極ブースト後の過度なレベル上昇を滑らかに抑える
      yL = Math.tanh(yL * 0.62) * 1.15;
      yR = Math.tanh(yR * 0.62) * 1.15;

      out.left[i] = clamp(dryL * (1 - wet) + yL * wet, -2.5, 2.5);
      out.right[i] = clamp(dryR * (1 - wet) + yR * wet, -2.5, 2.5);
    }

    return out;
  },
});
