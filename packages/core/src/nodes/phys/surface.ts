// phys.surface — 3 層バンドリミテッド JSON サーフェス走査ノード（Wave 26 柱 4 / 異色案 A）。
// 時間ではなく空間座標（mm）に粗さ・歯列・摩耗ディフェクトを固定し、接触軌跡（posMm）で走査する。
// segraph surface invert によるリズム逆設計の結果をそのまま読み込んで逆回転・途中停止できる。

import { parseDefectsSpec, parseTeethSpec, renderSurfaceAudio } from "../../dsp/surface";
import { defineNode, p } from "../define";

export default defineNode({
  type: "phys.surface",
  summary: "空間座標（mm）に固定された 3 層サーフェス（帯域制限粗さ・歯列・摩耗ディフェクト）を接触軌跡で走査し、往復一致・摩耗変化する摩擦／励振音を生成する",
  inputs: {},
  params: {
    lengthMm: p.number({
      default: 200,
      min: 10,
      max: 2000,
      hardMin: 5,
      hardMax: 10000,
      unit: "mm",
      animatable: false,
      doc: "表面の全長（mm）",
    }),
    posMm: p.number({
      default: 0,
      min: 0,
      max: 2000,
      hardMin: 0,
      hardMax: 10000,
      unit: "mm",
      doc: "接触子の現在座標（keys / tween / mod で動かすと優先。定数のまま autoScan=true なら自動掃引）",
    }),
    autoScan: p.bool({
      default: true,
      doc: "posMm が定数のときに 0→lengthMm を自動掃引する",
    }),
    direction: p.enum({
      values: ["forward", "reverse", "oscillate"],
      default: "forward",
      doc: "走査方向（reverse で同じ歯列・傷が逆順に鳴る、oscillate で往復）",
    }),
    speedScale: p.number({
      default: 1.0,
      min: 0.1,
      max: 4.0,
      hardMin: 0.1,
      hardMax: 4.0,
      animatable: false,
      doc: "自動掃引時の速度倍率（oscillate + loop 時は整数往復へスナップ）",
    }),
    stopAt: p.number({
      default: 1.0,
      min: 0.05,
      max: 1.0,
      hardMin: 0.05,
      hardMax: 1.0,
      animatable: false,
      doc: "自動掃引を途中停止する到達比（0.55 で途中まで動かして止まる）",
    }),
    contactRadiusMm: p.number({
      default: 2.5,
      min: 0.3,
      max: 20,
      hardMin: 0.2,
      hardMax: 50,
      unit: "mm",
      animatable: false,
      doc: "接触半径（大きいほど細かい凹凸が平均化され丸い音になる）",
    }),
    pressure: p.number({
      default: 0.75,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 2,
      doc: "接触圧力（動的アニメーション・mod 対応）",
    }),
    roughness: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "層 A：ミクロ空間粗さ（速度結合・コサイン帯域制限、静止時は厳密 DC=0）",
    }),
    grainScaleMm: p.number({
      default: 2.2,
      min: 0.3,
      max: 25,
      hardMin: 0.2,
      hardMax: 50,
      unit: "mm",
      animatable: false,
      doc: "層 A：木目・粒子パターンの基準空間周期（mm）",
    }),
    teethSpec: p.string({
      default: "uniform:18",
      placeholder: "uniform:16 または 12, 34, 58, 95, 140",
      validate: (v) => {
        const res = parseTeethSpec(v, 10000);
        return res.ok ? null : res.error;
      },
      doc: "層 B：歯列・目地・段差の空間定義（uniform:<mm> または mm 座標のカンマ区切り）",
    }),
    defectsSpec: p.string({
      default: "",
      placeholder: "54:1.1:3, 128:0.9:2",
      validate: (v) => {
        const res = parseDefectsSpec(v);
        return res.ok ? null : res.error;
      },
      doc: "層 C：離散ディフェクト（posMm:strength[:durability] のカンマ区切り、通過で摩耗）",
    }),
    wearRate: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "走査中の表面摩耗・ディフェクト削れ速度（loop 時は周期境界でリセット）",
    }),
    outputMode: p.enum({
      values: ["friction", "excitation"],
      default: "friction",
      doc: "出力モード（friction=簡易胴鳴り付き摩擦音、excitation=phys.object / filter.corpus 駆動用生励振）",
    }),
    seed: p.int({
      default: 42,
      min: 0,
      max: 999999,
      doc: "空間粗さ・歯の個体差シード",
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
    lengthMm: 200,
    autoScan: true,
    teethSpec: "uniform:16",
    defectsSpec: "54:1.1:3, 128:0.9:2",
    roughness: 0.55,
    outputMode: "friction",
    seed: 42,
  },
  process(ctx) {
    const lengthMm = ctx.number("lengthMm").first();
    const posStream = ctx.number("posMm");
    const pressStream = ctx.number("pressure");
    const gainStream = ctx.number("gain");

    const teethParsed = parseTeethSpec(ctx.string("teethSpec"), lengthMm);
    const defectsParsed = parseDefectsSpec(ctx.string("defectsSpec"));

    return renderSurfaceAudio({
      lengthMm,
      posMmAt: (i) => posStream.at(i),
      isPosConstant: posStream.isConstant,
      autoScan: ctx.bool("autoScan"),
      direction: ctx.enum("direction") as "forward" | "reverse" | "oscillate",
      speedScale: ctx.number("speedScale").first(),
      stopAt: ctx.number("stopAt").first(),
      contactRadiusMm: ctx.number("contactRadiusMm").first(),
      pressureAt: (i) => pressStream.at(i),
      roughness: ctx.number("roughness").first(),
      grainScaleMm: ctx.number("grainScaleMm").first(),
      teeth: teethParsed.ok ? teethParsed.teeth : [],
      defects: defectsParsed.ok ? defectsParsed.defects : [],
      wearRate: ctx.number("wearRate").first(),
      outputMode: ctx.enum("outputMode") as "excitation" | "friction",
      seed: ctx.int("seed"),
      gainAt: (i) => gainStream.at(i),
      numSamples: ctx.numSamples,
      totalSamples: ctx.totalSamples,
      sampleRate: ctx.sampleRate,
      loop: ctx.loop,
    });
  },
});
