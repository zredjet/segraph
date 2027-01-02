// seq.exciter — 状態継続・イベント単位励振生成器（Wave 26 柱 1）。
// イベントごとに Hertz 接触時間則・安定イベント ID シード・カスケード発火・ヒーロー/背景 LOD で励振波形を生成し、
// StereoBuffer.events メタデータとして下流の phys.object や CV 派生ノードへ単一イベント列を共有する。

import {
  generateImpactEvents,
  parseEventsSpec,
  synthesizeExcitationBuffer,
  type EventScheduleModel,
  type ExciterOutputMode,
} from "../../dsp/objectVoice";
import { defineNode, p } from "../define";

export default defineNode({
  type: "seq.exciter",
  summary: "イベント単位で Hertz 接触則・安定 ID シード・カスケード発火・LOD 縮約により物理励振や同期 CV を生成し、下流の共有共鳴体へ単一イベント列を渡す",
  inputs: {
    in: {
      optional: true,
      doc: "任意の上流音声または別 seq.exciter 出力（events 付き入力なら同一イベント列を継承して CV を派生）",
    },
  },
  params: {
    model: p.enum({
      values: ["bounce", "avalanche", "rattle", "footstep", "custom"],
      default: "bounce",
      doc: "イベント発生モデル（bounce=重力バウンス, avalanche=瓦礫雪崩, rattle=マイクロチャタリング, footstep=歩行, custom=eventsSpec 指定）",
    }),
    outputMode: p.enum({
      values: ["excitation", "contact_cv", "energy_cv", "pos_cv"],
      default: "excitation",
      doc: "出力形式（excitation=共鳴体駆動用励振, contact_cv=接触制振 CV, energy_cv=強度 CV, pos_cv=打点位置 CV）",
    }),
    count: p.int({
      default: 8,
      min: 1,
      max: 64,
      hardMin: 1,
      hardMax: 256,
      doc: "基本イベント数（avalanche 等で多粒展開可、maxHeroVoices を超える粒は自動 LOD 縮約）",
    }),
    firstAt: p.number({
      default: 0,
      min: 0,
      max: 5,
      hardMin: 0,
      hardMax: 29,
      unit: "s",
      animatable: false,
      doc: "最初のイベント発生時刻",
    }),
    interval: p.number({
      default: 0.14,
      min: 0.006,
      max: 1.5,
      hardMin: 0.003,
      hardMax: 10,
      unit: "s",
      animatable: false,
      doc: "初回と 2 回目の間隔",
    }),
    restitution: p.number({
      default: 0.65,
      min: 0.3,
      max: 0.94,
      hardMin: 0.25,
      hardMax: 0.96,
      animatable: false,
      doc: "反発係数（小さいほど急速に間隔が詰まり減衰）",
    }),
    velocityDecay: p.number({
      default: 0.72,
      min: 0.3,
      max: 0.98,
      hardMin: 0.25,
      hardMax: 0.99,
      animatable: false,
      doc: "1 イベントごとの強度減衰比",
    }),
    hardness: p.number({
      default: 0.7,
      min: 0.05,
      max: 1,
      hardMin: 0.05,
      hardMax: 1,
      animatable: false,
      doc: "接触の硬さ（高いほど接触時間が短く高域まで伸びる）",
    }),
    contactMs: p.number({
      default: 2.0,
      min: 0.4,
      max: 15,
      hardMin: 0.25,
      hardMax: 50,
      unit: "ms",
      animatable: false,
      doc: "基準接触時間（Hertz 則により強打は短く・弱打は長くなる）",
    }),
    mass: p.number({
      default: 1.0,
      min: 0.2,
      max: 5.0,
      hardMin: 0.1,
      hardMax: 10.0,
      animatable: false,
      doc: "衝突物体の相対質量（大きいほど接触が長く重くなる）",
    }),
    hitSpread: p.number({
      default: 0.22,
      min: 0,
      max: 0.45,
      hardMin: 0,
      hardMax: 0.45,
      animatable: false,
      doc: "イベントごとの打点位置・定位のばらつき幅",
    }),
    cascadeProb: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "強打イベントから二次破片イベントを決定論的に分岐生成する確率",
    }),
    cascadeThreshold: p.number({
      default: 0.55,
      min: 0.1,
      max: 1.5,
      hardMin: 0.1,
      hardMax: 2.0,
      animatable: false,
      doc: "二次カスケードが発火する最小イベント強度",
    }),
    maxHeroVoices: p.int({
      default: 32,
      min: 4,
      max: 64,
      hardMin: 1,
      hardMax: 64,
      doc: "フル励振合成するエネルギー上位ヒーローイベント数（超過分は高速背景 LOD 縮約）",
    }),
    eventsSpec: p.string({
      default: "",
      placeholder: "e1@0.00:1.0:0.25:0.8, e2@0.12:0.65:0.62:0.5",
      validate: (v) => {
        const res = parseEventsSpec(v);
        return res.ok ? null : res.error;
      },
      doc: "model=custom 用のイベント仕様（[id@]atSec:velocity[:hitPos[:hardness[:mass[:pan]]]] のカンマ区切り）",
    }),
    seed: p.int({
      default: 1,
      min: 0,
      max: 999999,
      doc: "物体・イベント乱数のシード",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "励振出力ゲイン（CV 出力モード時はレンジ保護のため無視）",
    }),
  },
  example: {
    model: "bounce",
    count: 7,
    interval: 0.14,
    restitution: 0.65,
    hardness: 0.72,
    seed: 11,
  },
  process(ctx) {
    const ext = ctx.inputs.in ?? null;
    const outputMode = ctx.enum("outputMode") as ExciterOutputMode;
    const model = ctx.enum("model") as EventScheduleModel;

    // 上流バッファが events メタデータを持っていれば（空配列 [] 含む）そのまま継承する
    const inheritedEvents = ext?.events !== undefined ? ext.events : null;
    const events = inheritedEvents ?? generateImpactEvents({
      model,
      duration: ctx.duration,
      loop: ctx.loop,
      count: ctx.int("count"),
      firstAt: ctx.number("firstAt").first(),
      interval: ctx.number("interval").first(),
      restitution: ctx.number("restitution").first(),
      velocityDecay: ctx.number("velocityDecay").first(),
      hardness: ctx.number("hardness").first(),
      contactMs: ctx.number("contactMs").first(),
      mass: ctx.number("mass").first(),
      hitSpread: ctx.number("hitSpread").first(),
      cascadeProb: ctx.number("cascadeProb").first(),
      cascadeThreshold: ctx.number("cascadeThreshold").first(),
      maxHeroVoices: ctx.int("maxHeroVoices"),
      eventsSpec: ctx.string("eventsSpec"),
      seed: ctx.int("seed"),
    });

    const sampleInput = outputMode === "excitation" && ext && !ext.events ? ext : null;
    return synthesizeExcitationBuffer(
      events,
      ctx.numSamples,
      ctx.totalSamples,
      ctx.sampleRate,
      ctx.loop,
      outputMode,
      ctx.number("gain").first(),
      sampleInput,
    );
  },
});
