// filter.body — 高密度拡散マイクロモード＆構造フォルマント実体ボディ共鳴畳み込み（地面・木箱・石板・鉄板・中空体・鎧・車体）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { convolveMonoFft } from "../../dsp/fft";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface BodySpec {
  readonly lowHz: number;
  readonly midHz: number;
  readonly hiHz: number;
  readonly lowQ: number;
  readonly midQ: number;
  readonly decaySec: number;
  readonly irLenSec: number;
  readonly directWeight: number;
  readonly surfaceDelayMs: number;
  // 0 = 木・地面・石・肉体など非金属（純粋正弦波ゼロの拡散構造 IR）、>0 = 鉄板・鎧・車体のみ抑制された非調和モードを付与
  readonly metalRing: number;
}

const BODY_SPECS: Readonly<Record<string, BodySpec>> = {
  earth:        { lowHz: 95,  midHz: 320,  hiHz: 1150, lowQ: 0.95, midQ: 1.05, decaySec: 0.022, irLenSec: 0.055, directWeight: 0.78, surfaceDelayMs: 1.1, metalRing: 0 },
  wood_box:     { lowHz: 145, midHz: 460,  hiHz: 1650, lowQ: 1.45, midQ: 1.65, decaySec: 0.048, irLenSec: 0.125, directWeight: 0.62, surfaceDelayMs: 2.0, metalRing: 0 },
  stone_slab:   { lowHz: 195, midHz: 680,  hiHz: 2450, lowQ: 1.25, midQ: 1.45, decaySec: 0.032, irLenSec: 0.085, directWeight: 0.68, surfaceDelayMs: 1.3, metalRing: 0 },
  metal_plate:  { lowHz: 185, midHz: 780,  hiHz: 3200, lowQ: 1.6,  midQ: 2.1,  decaySec: 0.095, irLenSec: 0.2,   directWeight: 0.52, surfaceDelayMs: 1.7, metalRing: 0.28 },
  hollow_body:  { lowHz: 105, midHz: 340,  hiHz: 1100, lowQ: 1.35, midQ: 1.4,  decaySec: 0.044, irLenSec: 0.11,  directWeight: 0.64, surfaceDelayMs: 2.4, metalRing: 0 },
  armor:        { lowHz: 260, midHz: 980,  hiHz: 3800, lowQ: 1.7,  midQ: 2.0,  decaySec: 0.082, irLenSec: 0.17,  directWeight: 0.55, surfaceDelayMs: 1.5, metalRing: 0.24 },
  vehicle_hull: { lowHz: 78,  midHz: 280,  hiHz: 1450, lowQ: 1.4,  midQ: 1.65, decaySec: 0.11,  irLenSec: 0.22,  directWeight: 0.52, surfaceDelayMs: 3.0, metalRing: 0.22 },
};

function buildBodyIrPair(
  spec: BodySpec,
  size: number,
  damping: number,
  presence: number,
  sr: number,
  seed: number,
): readonly [Float64Array, Float64Array] {
  const irLen = clamp(Math.round(spec.irLenSec * clamp(size, 0.4, 2.5) * sr), 256, Math.round(sr * 0.4));
  const irL = new Float64Array(irLen);
  const irR = new Float64Array(irLen);
  const rng = new Prng(seed);
  const nyquist = sr * 0.43;
  const tau = Math.PI * 2;
  const freqScale = clamp(1 / Math.pow(size, 0.52), 0.38, 2.1);
  const dampScale = clamp(1.38 - damping * 0.85, 0.24, 1.45);

  // 1) 直接接触インパルス（0ms 遅延で先頭無音・位相遅れゼロ）
  irL[0] = spec.directWeight;
  irR[0] = spec.directWeight;

  // 2) 極短の表面初期反射 8 タップ（木材・石板・地面の実測インパルスに近い微小反射群）
  for (let r = 0; r < 8; r++) {
    const baseMs = spec.surfaceDelayMs * (0.35 + r * 0.38 + rng.nextFloat() * 0.22);
    const rSampL = Math.min(irLen - 1, Math.max(2, Math.round(baseMs * 0.001 * sr)));
    const rSampR = Math.min(irLen - 1, Math.max(2, Math.round((baseMs + 0.12 * (r % 2 === 0 ? 1 : -1)) * 0.001 * sr)));
    const sign = r % 2 === 0 ? 1 : -1;
    const wTap = sign * (0.18 / (1 + r * 0.52)) * (0.5 + presence * 0.65);
    irL[rSampL] = irL[rSampL]! + wTap;
    irR[rSampR] = irR[rSampR]! + wTap;
  }

  // 3) 拡散マイクロモード構造床（疎な正弦波コムを排除し、数千の重なり合う実物ボディモードを低 Q フォルマント減衰ノイズ IR で再現）
  const loFilt = new ZdfSvf();
  const midFiltL = new ZdfSvf();
  const midFiltR = new ZdfSvf();
  const hiFiltL = new ZdfSvf();
  const hiFiltR = new ZdfSvf();

  const fLo = clamp(spec.lowHz * freqScale, 45, 700);
  const fMid = clamp(spec.midHz * freqScale, 120, 3200);
  const fHi = clamp(spec.hiHz * freqScale, 380, nyquist);

  loFilt.setParams("bandpass", fLo, spec.lowQ, 0, sr);
  midFiltL.setParams("bandpass", fMid, spec.midQ, 0, sr);
  midFiltR.setParams("bandpass", clamp(fMid * 1.03, 120, 3200), spec.midQ, 0, sr);
  hiFiltL.setParams("bandpass", fHi, 0.95, 0, sr);
  hiFiltR.setParams("bandpass", clamp(fHi * 0.96, 380, nyquist), 0.95, 0, sr);

  const loTau = Math.max(0.004, spec.decaySec * dampScale * 1.15);
  const midTau = Math.max(0.003, spec.decaySec * dampScale * 0.72);
  const hiTau = Math.max(0.0018, spec.decaySec * dampScale * 0.36);

  const invLo = 1 / (loTau * sr);
  const invMid = 1 / (midTau * sr);
  const invHi = 1 / (hiTau * sr);

  const bedAmp = 0.24 / Math.sqrt(Math.max(1, loTau * 45));
  for (let k = 1; k < irLen; k++) {
    const nCommon = rng.nextBipolar();
    const nSide = rng.nextBipolar();
    // 低域（<600Hz 相当）は左右完全同相でモノラル打ち消しを防止
    const lo = loFilt.processSample(nCommon) * Math.exp(-k * invLo) * 1.15;
    const midL = midFiltL.processSample(nCommon * 0.85 + nSide * 0.25) * Math.exp(-k * invMid) * (0.72 + presence * 0.35);
    const midR = midFiltR.processSample(nCommon * 0.85 - nSide * 0.25) * Math.exp(-k * invMid) * (0.72 + presence * 0.35);
    const hiL = hiFiltL.processSample(nCommon * 0.55 + nSide * 0.55) * Math.exp(-k * invHi) * (0.35 + presence * 0.85);
    const hiR = hiFiltR.processSample(nCommon * 0.55 - nSide * 0.55) * Math.exp(-k * invHi) * (0.35 + presence * 0.85);

    const onset = k < 12 ? k / 12 : 1;
    irL[k] = irL[k]! + (lo + midL + hiL) * bedAmp * onset;
    irR[k] = irR[k]! + (lo + midR + hiR) * bedAmp * onset;
  }

  // 4) 鉄板・鎧・車体など金属系ボディのみ、拡散床の奥に抑制された非調和プレートモード 12 本をブレンド
  if (spec.metalRing > 0.01) {
    const modes = 12;
    for (let m = 0; m < modes; m++) {
      const u = m / (modes - 1);
      const f = clamp(
        spec.lowHz * 1.35 * freqScale * Math.pow(18, Math.pow(u, 0.88)) * (0.93 + rng.nextFloat() * 0.14),
        120,
        nyquist,
      );
      const mTau = Math.max(0.004, spec.decaySec * dampScale * 0.78 * Math.pow(1 - u * 0.68, 0.85));
      const amp = (spec.metalRing * 0.12 * (1 - u * 0.45) * (0.6 + presence * 0.6)) / Math.sqrt(modes * 0.5);
      const phL = rng.nextFloat() * tau;
      const stereoAmt = clamp((f - 600) / 2400, 0, 1);
      const phR = phL + rng.nextBipolar() * 0.5 * stereoAmt;
      const wL = (tau * f) / sr;
      const wR = (tau * f * (1 + rng.nextBipolar() * 0.005 * stereoAmt)) / sr;
      const invTau = 1 / (mTau * sr);
      const maxK = Math.min(irLen, Math.round(mTau * 4.5 * sr));
      for (let k = 1; k < maxK; k++) {
        const env = Math.exp(-k * invTau) * amp;
        irL[k] = irL[k]! + Math.sin(wL * k + phL) * env;
        irR[k] = irR[k]! + Math.sin(wR * k + phR) * env;
      }
    }
  }

  // IR 全体のエネルギー正規化
  const normOne = (ir: Float64Array) => {
    let energy = 0;
    for (let i = 0; i < irLen; i++) energy += ir[i]! * ir[i]!;
    const norm = 1 / Math.sqrt(Math.max(1e-6, energy));
    for (let i = 0; i < irLen; i++) ir[i] = ir[i]! * norm;
  };
  normOne(irL);
  normOne(irR);

  return [irL, irR];
}

export default defineNode({
  type: "filter.body",
  summary: "拡散マイクロモード＆構造フォルマント実体ボディ共鳴を畳み込み、地面・木箱・石板・鉄板・肉体空洞・鎧・車体の実在質量を付与する",
  inputs: {
    in: { doc: "ボディ共鳴を付与する入力音声" },
  },
  params: {
    body: p.enum({
      values: ["earth", "wood_box", "stone_slab", "metal_plate", "hollow_body", "armor", "vehicle_hull"],
      default: "wood_box",
      doc: "共鳴ボディ種別（earth=地面/土, wood_box=木箱/床, stone_slab=石板, metal_plate=鉄板, hollow_body=肉体/空洞, armor=甲冑, vehicle_hull=車体/機体）",
    }),
    size: p.number({
      default: 1.0,
      min: 0.3,
      max: 3.0,
      hardMin: 0.2,
      hardMax: 5.0,
      animatable: false,
      doc: "ボディの物理サイズ倍率（大きいほど重厚で低い共鳴になる）",
    }),
    damping: p.number({
      default: 0.55,
      min: 0.1,
      max: 1.0,
      hardMin: 0.05,
      hardMax: 1.0,
      animatable: false,
      doc: "ボディの減衰・詰まり具合（高いほど締まった重い響き）",
    }),
    presence: p.number({
      default: 0.6,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "接触表面の硬さ・高域ボディ倍音の立ち具合",
    }),
    mix: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とボディ共鳴出力の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種（モード微細配置の決定性シード）",
    }),
  },
  example: {
    body: "wood_box",
    size: 1.0,
    damping: 0.55,
    presence: 0.65,
    mix: 0.72,
    seed: 9,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const bodyName = ctx.enum("body");
    const spec = BODY_SPECS[bodyName] ?? BODY_SPECS.wood_box!;
    const size = clamp(ctx.number("size").first(), 0.2, 5.0);
    const damping = clamp(ctx.number("damping").first(), 0.05, 1.0);
    const presence = clamp(ctx.number("presence").first(), 0, 1);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const [irL, irR] = buildBodyIrPair(spec, size, damping, presence, sr, seedMix(seed, 4903));

    const wetL = convolveMonoFft(src.left, irL);
    const wetR = convolveMonoFft(src.right, irR);

    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    for (let i = 0; i < total; i++) {
      const mix = clamp(mixStream.at(i), 0, 1);
      out.left[i] = src.left[i]! * (1 - mix) + wetL[i]! * mix;
      out.right[i] = src.right[i]! * (1 - mix) + wetR[i]! * mix;
    }

    return out;
  },
});
