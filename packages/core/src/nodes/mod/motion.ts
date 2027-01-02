// mod.motion — ゲーム動作（.glb / .gltf / *.motion.json または inlineKeys）から運動量 CV を出力するノード（Wave 26 柱 5）。
// 速度・加速度・躍度・角速度・接触候補・姿勢角（アンラップ済み yaw/pitch）・座標を { "mod": "<id>" } へ直結する。

import { clamp, clampFinite, createStereoBuffer } from "../../dsp/buffer";
import {
  evaluateMotionTrackChannel,
  parseInlineMotionKeys,
  type MotionChannelKind,
} from "../../dsp/motion";
import { defineNode, p } from "../define";

export default defineNode({
  type: "mod.motion",
  summary: "トップレベル motion（glTF 2.0 / .glb / *.motion.json）または inlineKeys から速度・加速度・接触・角度 CV を出力する",
  inputs: {},
  params: {
    channel: p.enum({
      values: ["speed", "accel", "jerk", "angularSpeed", "contact", "yaw", "pitch", "posX", "posY", "posZ"],
      default: "speed",
      doc: "抽出する運動チャンネル（yaw/pitch はアンラップ角度、contact は 8ms 保持パルス）",
    }),
    track: p.string({
      default: "",
      placeholder: "weapon_tip（省略時はトップレベル motion.track）",
      doc: "使用するトラック名の上書き（省略時は motion.track を参照）",
    }),
    output: p.enum({
      values: ["normalized", "physical"],
      default: "normalized",
      doc: "出力スケール（normalized=0..1 正規化、physical=物理単位［m/s・度・mm 等］をそのまま出力）",
    }),
    inMin: p.number({
      default: 0,
      min: -1000,
      max: 1000,
      hardMin: -100000,
      hardMax: 100000,
      animatable: false,
      doc: "output=normalized 時の下限基準値（inMin === inMax のときはクリップ自動正規化）",
    }),
    inMax: p.number({
      default: 0,
      min: -1000,
      max: 1000,
      hardMin: -100000,
      hardMax: 100000,
      animatable: false,
      doc: "output=normalized 時の上限基準値（inMin === inMax のときはクリップ自動正規化）",
    }),
    smoothMs: p.number({
      default: 4,
      min: 0,
      max: 100,
      hardMin: 0,
      hardMax: 500,
      unit: "ms",
      animatable: false,
      doc: "CV 出力の 1-pole 平滑化時定数（contact の鋭い立ち上がりを残すなら 0〜2ms）",
    }),
    gain: p.number({
      default: 1.0,
      min: -10,
      max: 10,
      hardMin: -100,
      hardMax: 100,
      animatable: false,
      doc: "出力倍率",
    }),
    floor: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -10,
      hardMax: 10,
      animatable: false,
      doc: "出力フロア下限（normalized 時）",
    }),
    invert: p.bool({
      default: false,
      doc: "normalized 出力を 1 - v へ反転する",
    }),
    inlineKeys: p.string({
      default: "",
      placeholder: "0:0, 0.12:1, 0.28:0.15, 0.45:0",
      validate: (v) => {
        const res = parseInlineMotionKeys(v);
        return res.ok ? null : res.error;
      },
      doc: "外部 motion ファイル無しでスタンドアロン動作させるための簡易キー列（timeSec:value のカンマ区切り）",
    }),
  },
  example: {
    channel: "speed",
    smoothMs: 3,
    inlineKeys: "0:0.1, 0.08:1.0, 0.22:0.25, 0.4:0",
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const motion = ctx.motion();
    const channel = ctx.enum("channel") as MotionChannelKind;
    const outputMode = ctx.enum("output") as "normalized" | "physical";
    const inMin = ctx.number("inMin").first();
    const inMax = ctx.number("inMax").first();
    const useExplicitBounds = Math.abs(inMax - inMin) > 1e-9;
    const smoothMs = clampFinite(ctx.number("smoothMs").first(), 0, 500);
    const gain = clampFinite(ctx.number("gain").first(), -100, 100);
    const floor = clampFinite(ctx.number("floor").first(), -10, 10);
    const invert = ctx.bool("invert");
    const trackOverride = ctx.string("track").trim();

    let cycleValues: Float64Array | null = null;

    if (motion?.data) {
      const tName = trackOverride || motion.track;
      const track = motion.data.tracks[tName];
      if (track) {
        cycleValues = evaluateMotionTrackChannel(track, channel, {
          numSamples: ctx.numSamples,
          sampleRate: ctx.sampleRate,
          startSec: motion.startSec,
          timeScale: motion.timeScale,
          wrap: motion.wrap,
          outputMode,
          ...(useExplicitBounds ? { inMin, inMax } : {}),
        });
      }
    }

    if (!cycleValues) {
      const parsed = parseInlineMotionKeys(ctx.string("inlineKeys"));
      if (parsed.ok && parsed.keys.length > 0) {
        const keys = parsed.keys;
        cycleValues = new Float64Array(ctx.numSamples);
        for (let i = 0; i < ctx.numSamples; i++) {
          const tSec = i / ctx.sampleRate;
          if (keys.length === 1 || tSec <= keys[0]![0]) {
            cycleValues[i] = keys[0]![1];
          } else if (tSec >= keys[keys.length - 1]![0]) {
            cycleValues[i] = keys[keys.length - 1]![1];
          } else {
            let lo = 0;
            let hi = keys.length - 1;
            while (hi - lo > 1) {
              const mid = (lo + hi) >> 1;
              if (keys[mid]![0] <= tSec) lo = mid;
              else hi = mid;
            }
            const [t0, v0] = keys[lo]!;
            const [t1, v1] = keys[hi]!;
            const u = t1 > t0 ? (tSec - t0) / (t1 - t0) : 0;
            cycleValues[i] = v0 + (v1 - v0) * u;
          }
        }
      }
    }

    if (!cycleValues) return out;

    const alpha = smoothMs > 0.05 ? 1 - Math.exp(-1 / Math.max(1, (smoothMs / 1000) * ctx.sampleRate)) : 1;
    let state = cycleValues[0]!;
    const cycles = ctx.loop ? 3 : 1;

    for (let c = 0; c < cycles; c++) {
      const base = c * ctx.numSamples;
      for (let i = 0; i < ctx.numSamples && base + i < ctx.totalSamples; i++) {
        state += (cycleValues[i]! - state) * alpha;
        let v = state;
        if (outputMode === "normalized") {
          v = clamp(v, 0, 1);
          if (invert) v = 1 - v;
          v = floor + v * (1 - floor);
        }
        v *= gain;
        out.left[base + i] = v;
        out.right[base + i] = v;
      }
    }

    return out;
  },
});
