// mod.function — Make Noise Maths / Serge DUSG 流 物理関数＆カオス CV ジェネレータ（バウンス・スプリング・加速ランプ・Lorenz カオス等 8 モード）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export const FUNCTION_CV_MODES = [
  "bounce_accel",
  "bounce_decel",
  "spring_ring",
  "ramp_accel",
  "burst_train",
  "rise_fall",
  "chaos_lorenz",
  "random_walk",
] as const;

export type FunctionCvMode = (typeof FUNCTION_CV_MODES)[number];

export interface FunctionCvParams {
  mode: FunctionCvMode;
  gravity: number;
  cycles: number;
  damping: number;
  curve: number;
  smooth: number;
  bipolar: boolean;
  seed: number;
}

/** 物理関数 CV 波形を生成する（DSP 本体・GUI プレビュー共用）。 */
function generateFunctionCv(
  total: number,
  sr: number,
  opts: FunctionCvParams,
  loop: boolean,
): Float64Array {
  const mode = opts.mode;
  const gravity = clamp(opts.gravity, 0.02, 1.5);
  const cycles = Math.max(1, clamp(opts.cycles, 1, 64));
  const damping = clamp(opts.damping, 0, 0.99);
  const curve = clamp(opts.curve, 0.15, 8);
  const smoothSec = Math.max(0, opts.smooth);
  const bipolar = opts.bipolar;
  const seed = opts.seed | 0;

  const raw = new Float64Array(total);
  const tau = Math.PI * 2;
  const nEvents = Math.max(1, Math.round(cycles));

  if (mode === "bounce_accel" || mode === "bounce_decel") {
    // 幾何数列で区間幅を縮小（加速バウンス）または拡大（減速バウンス）して [0, 1] へ正規化
    const ratio = clamp(0.86 - gravity * 0.34, 0.42, 0.95);
    const widths = new Float64Array(nEvents);
    let sumW = 0;
    for (let k = 0; k < nEvents; k++) {
      const idx = mode === "bounce_accel" ? k : nEvents - 1 - k;
      const w = Math.pow(ratio, idx);
      widths[k] = w;
      sumW += w;
    }
    const starts = new Float64Array(nEvents + 1);
    let acc = 0;
    for (let k = 0; k < nEvents; k++) {
      starts[k] = acc / sumW;
      acc += widths[k]!;
    }
    starts[nEvents] = 1.00001;

    let ev = 0;
    for (let i = 0; i < total; i++) {
      const u = total > 1 ? i / (total - 1) : 0;
      while (ev < nEvents - 1 && u >= starts[ev + 1]!) ev++;
      const s0 = starts[ev]!;
      const s1 = starts[ev + 1]!;
      const local = clamp((u - s0) / Math.max(1e-6, s1 - s0), 0, 1);
      // 立ち上がり短め＋指数減衰のバウンス衝撃パルス
      const hit = local < 0.08 ? local / 0.08 : Math.pow(1 - (local - 0.08) / 0.92, curve);
      const decayAmp =
        mode === "bounce_accel"
          ? Math.pow(1 - damping * 0.55, ev)
          : Math.pow(1 - damping * 0.55, nEvents - 1 - ev);
      raw[i] = clamp(hit * decayAmp, 0, 1);
    }
  } else if (mode === "spring_ring") {
    const dampRate = loop ? 0 : 0.4 + damping * 5.2;
    const cyc = loop ? Math.max(1, Math.round(cycles)) : cycles * (0.7 + gravity * 0.6);
    for (let i = 0; i < total; i++) {
      const u = total > 1 ? i / total : 0;
      const env = Math.exp(-u * dampRate);
      const osc = Math.cos(tau * cyc * u);
      const shaped = Math.sign(osc) * Math.pow(Math.abs(osc), 1 / Math.max(0.25, curve));
      raw[i] = clamp(0.5 + 0.5 * shaped * env, 0, 1);
    }
  } else if (mode === "ramp_accel") {
    const k = 0.4 + gravity * 3.6;
    const denom = Math.exp(k) - 1;
    for (let i = 0; i < total; i++) {
      const u = total > 1 ? i / total : 0;
      const ph = cycles * ((Math.exp(k * u) - 1) / denom);
      const frac = ph - Math.floor(ph);
      const env = loop ? 1 : 1 - damping * 0.45 * (1 - u);
      raw[i] = clamp(Math.pow(frac, curve) * env, 0, 1);
    }
  } else if (mode === "burst_train") {
    const cyc = loop ? nEvents : cycles;
    const duty = clamp(0.18 + (1 - clamp(gravity, 0, 1)) * 0.62, 0.12, 0.88);
    for (let i = 0; i < total; i++) {
      const u = total > 1 ? i / total : 0;
      const ph = (u * cyc) % 1;
      let val = 0;
      if (ph < duty) {
        const local = ph / duty;
        val = local < 0.1 ? local / 0.1 : Math.pow(1 - (local - 0.1) / 0.9, curve);
      }
      const macroEnv = loop ? 1 : Math.pow(1 - damping * 0.72 * u, 1.2);
      raw[i] = clamp(val * macroEnv, 0, 1);
    }
  } else if (mode === "rise_fall") {
    const cyc = loop ? nEvents : cycles;
    const riseShare = clamp(0.08 + gravity * 0.56, 0.08, 0.92);
    for (let i = 0; i < total; i++) {
      const u = total > 1 ? i / total : 0;
      const ph = (u * cyc) % 1;
      const val =
        ph < riseShare
          ? Math.pow(ph / riseShare, 1 / curve)
          : Math.pow(1 - (ph - riseShare) / Math.max(1e-6, 1 - riseShare), curve);
      const macroEnv = loop ? 1 : 1 - damping * 0.55 * u;
      raw[i] = clamp(val * macroEnv, 0, 1);
    }
  } else if (mode === "chaos_lorenz") {
    const prng = new Prng(seedMix(seed, 0xc4a05107));
    let x = 0.1 + prng.nextBipolar() * 0.05;
    let y = 0.0 + prng.nextBipolar() * 0.05;
    let z = 0.0 + prng.nextBipolar() * 0.05;
    const sigma = 10;
    const rho = 24 + gravity * 8;
    const beta = 8 / 3;
    // 初期アトラクタ安定化ウォームアップ
    for (let w = 0; w < 220; w++) {
      const dt = 0.005;
      const dx = sigma * (y - x);
      const dy = x * (rho - z) - y;
      const dz = x * y - beta * z;
      x += dx * dt;
      y += dy * dt;
      z += dz * dt;
    }
    const simTime = 1.6 + cycles * (0.45 + gravity * 0.35);
    const subSteps = Math.max(1, Math.ceil((simTime / Math.max(1, total)) / 0.006));
    const dt = simTime / (Math.max(1, total) * subSteps);
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < total; i++) {
      for (let s = 0; s < subSteps; s++) {
        const dx = sigma * (y - x);
        const dy = x * (rho - z) - y;
        const dz = x * y - beta * z;
        x = clamp(x + dx * dt, -60, 60);
        y = clamp(y + dy * dt, -60, 60);
        z = clamp(z + dz * dt, -20, 90);
      }
      raw[i] = x;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    const span = Math.max(1e-6, maxX - minX);
    for (let i = 0; i < total; i++) {
      const norm = clamp((raw[i]! - minX) / span, 0, 1);
      raw[i] = Math.pow(norm, 1 / Math.max(0.35, Math.min(2.5, curve)));
    }
  } else {
    // random_walk（滑らか三次補間ウォーク、loop=true 時は閉曲線化）
    const prng = new Prng(seedMix(seed, 0x7a1d04a1));
    const knots = Math.max(3, Math.round(cycles * 2));
    const pts = new Float64Array(knots + 1);
    let cur = 0.5;
    for (let k = 0; k < knots; k++) {
      const step = prng.nextBipolar() * (0.28 + gravity * 0.42);
      cur = clamp(cur * (1 - damping * 0.3) + 0.5 * (damping * 0.3) + step, 0.04, 0.96);
      pts[k] = cur;
    }
    pts[knots] = loop ? pts[0]! : clamp(cur + prng.nextBipolar() * 0.25, 0.04, 0.96);
    for (let i = 0; i < total; i++) {
      const pos = (i / Math.max(1, total)) * knots;
      const k1 = Math.floor(pos) % knots;
      const k0 = loop ? (k1 - 1 + knots) % knots : Math.max(0, k1 - 1);
      const k2 = loop ? (k1 + 1) % knots : Math.min(knots, k1 + 1);
      const k3 = loop ? (k1 + 2) % knots : Math.min(knots, k1 + 2);
      const t = pos - Math.floor(pos);
      const y0 = pts[k0]!;
      const y1 = pts[k1]!;
      const y2 = pts[k2]!;
      const y3 = pts[k3]!;
      const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
      const a1 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
      const a2 = -0.5 * y0 + 0.5 * y2;
      const a3 = y1;
      const val = ((a0 * t + a1) * t + a2) * t + a3;
      raw[i] = clamp(Math.pow(clamp(val, 0, 1), curve * 0.75 + 0.25), 0, 1);
    }
  }

  // loop=true 時は末尾 10% を先頭値へコサインクロスフェードし、CV の継ぎ目段差を完全除去
  if (loop && total > 8) {
    const xfLen = Math.max(4, Math.floor(total * 0.1));
    const headVal = raw[0]!;
    for (let k = 0; k < xfLen; k++) {
      const idx = total - xfLen + k;
      const t = (k + 1) / xfLen;
      const blend = 0.5 - 0.5 * Math.cos(Math.PI * t);
      raw[idx] = raw[idx]! * (1 - blend) + headVal * blend;
    }
  }

  // スムージングフィルタ（loop=true 時は全周ウォームアップして先頭・末尾の連続性を厳密一致させる）
  const coeff = smoothSec > 1e-6 ? 1 - Math.exp(-1 / (smoothSec * sr)) : 1;
  let state = raw[0]!;
  if (loop && coeff < 1 && total > 8) {
    const warm = Math.min(total, Math.max(64, Math.round(smoothSec * sr * 10)));
    state = raw[total - warm]!;
    for (let i = total - warm; i < total; i++) {
      state += (raw[i]! - state) * coeff;
    }
    // 2 周目の末尾収束も揃えるため、さらに短い 1 パスで完全に定常化
    if (total <= 262144) {
      let s2 = state;
      for (let i = 0; i < total; i++) {
        s2 += (raw[i]! - s2) * coeff;
      }
      state = s2;
    }
  }
  const out = new Float64Array(total);
  for (let i = 0; i < total; i++) {
    state += (raw[i]! - state) * coeff;
    out[i] = bipolar ? state * 2 - 1 : state;
  }
  return out;
}

/** GUI FunctionCvVisualizer 用の CV 波形プレビューを生成する。 */
export function sampleFunctionCvPreview(opts: {
  mode?: FunctionCvMode;
  gravity?: number;
  cycles?: number;
  damping?: number;
  curve?: number;
  smooth?: number;
  bipolar?: boolean;
  seed?: number;
  samples?: number;
}): number[] {
  const count = Math.max(32, Math.min(256, Math.round(opts.samples ?? 128)));
  const arr = generateFunctionCv(
    count,
    count, // 1 秒相当に正規化
    {
      mode: opts.mode ?? "bounce_accel",
      gravity: opts.gravity ?? 0.65,
      cycles: opts.cycles ?? 6,
      damping: opts.damping ?? 0.45,
      curve: opts.curve ?? 1.4,
      smooth: opts.smooth ?? 0.004,
      bipolar: opts.bipolar ?? false,
      seed: opts.seed ?? 0,
    },
    false,
  );
  return Array.from(arr);
}

export default defineNode({
  type: "mod.function",
  summary:
    "Make Noise Maths / Serge DUSG 流の物理関数＆カオス CV ジェネレータ。バウンス加速／減速・減衰スプリング・加速チャージランプ・バースト連射・Lorenz カオス等 8 モードで有機的なモジュレーションカーブを生成する",
  inputs: {},
  params: {
    mode: p.enum({
      values: FUNCTION_CV_MODES,
      default: "bounce_accel",
      doc: "関数モード（bounce_accel=加速バウンス, bounce_decel=減速バウンス, spring_ring=減衰バネ振動, ramp_accel=加速チャージ鋸波, burst_train=連射バースト, rise_fall=非対称ライズ/フォール, chaos_lorenz=Lorenz カオス, random_walk=滑らかランダムウォーク）",
    }),
    gravity: p.number({
      default: 0.65,
      min: 0.05,
      max: 1.0,
      hardMin: 0.02,
      hardMax: 1.5,
      animatable: false,
      doc: "重力・加速係数（バウンス収束速度・ランプ加速度・ライズ/フォール非対称比を制御）",
    }),
    cycles: p.number({
      default: 6,
      min: 1,
      max: 32,
      hardMin: 1,
      hardMax: 64,
      animatable: false,
      doc: "全尺内のバウンス／振動／バースト反復回数",
    }),
    damping: p.number({
      default: 0.45,
      min: 0,
      max: 0.98,
      hardMin: 0,
      hardMax: 0.99,
      animatable: false,
      doc: "反復ごとの振幅減衰率",
    }),
    curve: p.number({
      default: 1.4,
      min: 0.25,
      max: 4.0,
      hardMin: 0.15,
      hardMax: 8.0,
      animatable: false,
      doc: "カーブ指数（>1 で鋭い指数減衰、<1 で丸みのある輪郭）",
    }),
    smooth: p.number({
      default: 0.004,
      min: 0,
      max: 0.1,
      hardMin: 0,
      hardMax: 0.5,
      unit: "s",
      animatable: false,
      doc: "CV 出力のスムージング時定数",
    }),
    bipolar: p.bool({
      default: false,
      doc: "true で 0..1 の代わりに -1..+1 を出力",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "chaos_lorenz / random_walk 用の乱数種",
    }),
  },
  example: {
    mode: "bounce_accel",
    gravity: 0.72,
    cycles: 7,
    damping: 0.35,
    curve: 1.5,
  },
  process(ctx) {
    const cycleLen = ctx.loop ? ctx.numSamples : ctx.totalSamples;
    const values = generateFunctionCv(
      cycleLen,
      ctx.sampleRate,
      {
        mode: ctx.enum("mode") as FunctionCvMode,
        gravity: ctx.number("gravity").first(),
        cycles: ctx.number("cycles").first(),
        damping: ctx.number("damping").first(),
        curve: ctx.number("curve").first(),
        smooth: ctx.number("smooth").first(),
        bipolar: ctx.bool("bipolar"),
        seed: ctx.int("seed"),
      },
      ctx.loop,
    );

    const out = createStereoBuffer(ctx.totalSamples);
    for (let i = 0; i < ctx.totalSamples; i++) {
      const v = values[i % cycleLen]!;
      out.left[i] = v;
      out.right[i] = v;
    }
    return out;
  },
});
