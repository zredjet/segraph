// spectral.texture — 非定常・多スケール変調テクスチャ合成＆キャリア転写ノード（Wave 26 柱 3）。
// 炎・水・泥・粘液・布・雪・電気・生体などの非固体乱流テクスチャを 24 バンド ERB 統計 DNA（尖度・帯域間相関・変調スペクトル）
// で生成、あるいは既存ノード出力（in）のキャリア位相を保ったまま変調統計だけを転写する。

import {
  BUILTIN_TEXTURE_DNAS,
  TEXTURE_PRESET_NAMES,
  parseTextureDnaString,
  synthesizeTexture,
  type TextureDna,
  type TexturePresetName,
} from "../../dsp/textureStats";
import { defineNode, p } from "../define";

const PRESET_VALUES = [...TEXTURE_PRESET_NAMES, "custom"] as const;
const MORPH_VALUES = ["none", ...TEXTURE_PRESET_NAMES] as const;

export default defineNode({
  type: "spectral.texture",
  summary: "24 バンド ERB 変調統計 DNA（尖度・帯域間相関・多スケール変調）で非固体・乱流テクスチャを合成、または入力キャリアへ統計転写する",
  inputs: {
    in: {
      optional: true,
      doc: "任意のキャリア音声（未接続時は広帯域ノイズから生成、接続時は位相・音程を保持したまま変調統計のみ転写）",
    },
  },
  params: {
    preset: p.enum({
      values: PRESET_VALUES,
      default: "fire_crackle",
      doc: "ベースとなるテクスチャ統計 DNA（custom 時は dna 文字列を使用）",
    }),
    morphPreset: p.enum({
      values: MORPH_VALUES,
      default: "none",
      doc: "時間遷移先のテクスチャ統計 DNA（none で単一 DNA）",
    }),
    morph: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "preset → morphPreset 間の非定常モーフィング量（tween / keys / mod 対応）",
    }),
    intermittency: p.number({
      default: 1.0,
      min: 0.3,
      max: 2.5,
      hardMin: 0.2,
      hardMax: 3.0,
      doc: "局所的な間欠性・パチパチ感（尖度）の倍率（動的変調可）",
    }),
    crossCoupling: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "帯域間エンベロープ相関の強さ（低域のうねりと高域の爆ぜの連動度）",
    }),
    modRate: p.number({
      default: 1.0,
      min: 0.25,
      max: 3.0,
      hardMin: 0.25,
      hardMax: 4.0,
      animatable: false,
      doc: "変調時間スケールの速度倍率",
    }),
    carrierPreserve: p.number({
      default: 0.3,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "in 接続時に原音包絡をどれだけ残すか（0=統計完全転写、1=原音優先）",
    }),
    dna: p.string({
      default: "",
      placeholder: '{"v":1,"n":"custom","m":[...],"cv":[...],"k":[...],"c":[...],"p":[...]}',
      validate: (v) => {
        if (!v.trim()) return null;
        const parsed = parseTextureDnaString(v);
        return parsed.ok ? null : parsed.error;
      },
      doc: "segraph analyze --texture で抽出したカスタム統計 DNA JSON（preset=custom 時に使用）",
    }),
    iterations: p.int({
      default: 5,
      min: 1,
      max: 10,
      hardMin: 1,
      hardMax: 12,
      doc: "統計射影の反復回数（多いほど統計精度が高い）",
    }),
    seed: p.int({
      default: 19,
      min: 0,
      max: 999999,
      doc: "テクスチャ生成乱数の種",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "in 接続時のウェット混合比",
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
    preset: "fire_crackle",
    intermittency: 1.15,
    crossCoupling: 0.75,
    iterations: 5,
    seed: 19,
  },
  process(ctx) {
    const presetName = ctx.enum("preset");
    let dnaA: TextureDna;
    if (presetName === "custom") {
      const parsed = parseTextureDnaString(ctx.string("dna"));
      dnaA = parsed.ok ? parsed.dna : BUILTIN_TEXTURE_DNAS.fire_crackle;
    } else {
      dnaA = BUILTIN_TEXTURE_DNAS[presetName as TexturePresetName] ?? BUILTIN_TEXTURE_DNAS.fire_crackle;
    }

    const morphName = ctx.enum("morphPreset");
    const dnaB: TextureDna | null =
      morphName !== "none" ? (BUILTIN_TEXTURE_DNAS[morphName as TexturePresetName] ?? null) : null;

    const morphStream = ctx.number("morph");
    const interStream = ctx.number("intermittency");
    const gainStream = ctx.number("gain");

    return synthesizeTexture({
      dnaA,
      dnaB,
      morphAt: (i) => morphStream.at(i),
      intermittencyAt: (i) => interStream.at(i),
      crossCoupling: ctx.number("crossCoupling").first(),
      modRate: ctx.number("modRate").first(),
      carrierPreserve: ctx.number("carrierPreserve").first(),
      iterations: ctx.int("iterations"),
      seed: ctx.int("seed"),
      mix: ctx.number("mix").first(),
      gainAt: (i) => gainStream.at(i),
      numSamples: ctx.numSamples,
      totalSamples: ctx.totalSamples,
      sampleRate: ctx.sampleRate,
      loop: ctx.loop,
      carrier: ctx.inputs.in ?? null,
    });
  },
});
