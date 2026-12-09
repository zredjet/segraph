// filter.dispersion — 弾性板の曲げ波分散（Flexural Plate Dispersion）物理フィルタ。
// Kirchhoff-Love 薄板理論に基づき、高周波が先に届き低周波が τ_g(ω) ∝ 1/√ω で遅れて到達する
// 広帯域の群遅延分散を FFT 畳み込みで厳密・決定的に再現する（凍湖・氷板の破断・鋼板・スプリング用）。

import { clamp, createStereoBuffer, type StereoBuffer } from "../../dsp/buffer";
import { convolveMonoFft, ifftInPlace } from "../../dsp/fft";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";

export const DISPERSION_MATERIALS = ["ice_sheet", "metal_plate", "spring", "glass_pane"] as const;
export type DispersionMaterial = (typeof DISPERSION_MATERIALS)[number];

interface DispersionMaterialSpec {
  /** 距離 1m・厚さ 1.0 での基準分散スケール C（単位: s·Hz^(1/2)）。 */
  readonly dispScale: number;
  /** デフォルトの低域分散飽和周波数 f0 (Hz)。 */
  readonly defaultLowCutoff: number;
  /** 高域の熱弾性吸収係数。 */
  readonly highDamp: number;
  /** スプリング特有のカットオフ付近分散ピーク周波数 (Hz, 0 で無効)。 */
  readonly springPoleHz: number;
  /** スプリング分散ピークの幅 (Hz)。 */
  readonly springPoleWidthHz: number;
  /** スプリング分散ピークの追加群遅延 (s)。 */
  readonly springPeakDelaySec: number;
  /** 板端反射の基本減衰率。 */
  readonly reflGain: number;
}

const MATERIAL_SPECS: Readonly<Record<DispersionMaterial, DispersionMaterialSpec>> = {
  ice_sheet: {
    dispScale: 0.24,
    defaultLowCutoff: 85,
    highDamp: 0.26,
    springPoleHz: 0,
    springPoleWidthHz: 1,
    springPeakDelaySec: 0,
    reflGain: 0.42,
  },
  metal_plate: {
    dispScale: 0.19,
    defaultLowCutoff: 70,
    highDamp: 0.14,
    springPoleHz: 0,
    springPoleWidthHz: 1,
    springPeakDelaySec: 0,
    reflGain: 0.52,
  },
  spring: {
    dispScale: 0.26,
    defaultLowCutoff: 115,
    highDamp: 0.30,
    springPoleHz: 3300,
    springPoleWidthHz: 780,
    springPeakDelaySec: 0.011,
    reflGain: 0.58,
  },
  glass_pane: {
    dispScale: 0.15,
    defaultLowCutoff: 135,
    highDamp: 0.10,
    springPoleHz: 0,
    springPoleWidthHz: 1,
    springPeakDelaySec: 0,
    reflGain: 0.36,
  },
};

export interface FlexuralDispersionParams {
  readonly material: DispersionMaterial;
  readonly distance: number;
  readonly thickness: number;
  readonly lowCutoff: number;
  readonly damping: number;
  readonly reflections: number;
  readonly spread: number;
  readonly panSweep?: number;
  readonly seed: number;
}

function nextPow2(n: number): number {
  let p2 = 1;
  while (p2 < n) p2 <<= 1;
  return p2;
}

/**
 * 曲げ波分散の解析的位相・振幅応答から 1 チャンネル分の実数インパルス応答（IR）を決定的に構築する。
 * 高周波端（Nyquist）の群遅延がほぼ 0ms（先頭無音を作らない）になるよう正規化し、
 * 低域ほど τ_g(f) ∝ 1/√(f + f0) で単調増加する群遅延を与える。
 * channelSign (-1 | 0 | +1) を指定すると、350Hz 以上の帯域のみ微小な距離差を与え
 * 低域のモノラル位相耐性を損なわずにステレオ空間の裂け感を付与する。
 */
export function buildFlexuralDispersionIr(
  sampleRate: number,
  params: FlexuralDispersionParams,
  channelSign: -1 | 0 | 1 = 0,
): Float64Array {
  const spec = MATERIAL_SPECS[params.material] ?? MATERIAL_SPECS.ice_sheet;
  const dist = clamp(params.distance, 0.05, 30);
  const thick = clamp(params.thickness, 0.15, 6);
  const f0 = clamp(params.lowCutoff > 0 ? params.lowCutoff : spec.defaultLowCutoff, 30, 800);
  const damping = clamp(params.damping, 0, 1);
  const refl = clamp(params.reflections, 0, 1);
  const spread = clamp(params.spread, 0, 1);
  const panSweep = clamp(params.panSweep ?? 0, -1, 1);
  const hasPanSweep = Math.abs(panSweep) > 1e-4 && channelSign !== 0;
  // panSweep = -1 は左→右へ裂け目が走る（sweepDir = +1: 開始=左, 終端=右）
  const sweepDir = -panSweep;
  const logF0 = Math.log(f0);
  const logSpan = Math.max(0.5, Math.log(8000) - logF0);
  const nyq = sampleRate * 0.5;

  // 曲げ波分散係数 C = dispScale * distance / sqrt(thickness)
  const rawC = (spec.dispScale * dist) / Math.sqrt(thick);
  const invSqrtMax = 1 / Math.sqrt(nyq + f0);
  const invSqrtF0 = 1 / Math.sqrt(f0);
  const unitMaxDelay = Math.max(1e-6, invSqrtF0 - invSqrtMax);
  // 極端な設定でも IR 長とメモリが爆発しないよう、単発最大群遅延を 0.28s 以内に収める
  const maxDirectDelay = 0.28;
  const C = Math.min(rawC, maxDirectDelay / unitMaxDelay);

  // 反射がある場合は反射の追加到達時間も IR 長に確保する
  const prng = new Prng(seedMix(params.seed, 0xd15b3a01));
  const reflDelay1 = 0.008 + Math.min(0.055, dist * 0.0045) * (0.88 + prng.nextFloat() * 0.24);
  const reflDelay2 = reflDelay1 * (1.68 + prng.nextFloat() * 0.32);
  const reflDistMult1 = 1.65 + prng.nextFloat() * 0.2;
  const reflDistMult2 = 2.45 + prng.nextFloat() * 0.25;

  const baseMaxDelaySec = C * unitMaxDelay + (spec.springPoleHz > 0 ? spec.springPeakDelaySec * Math.min(2.5, Math.sqrt(dist)) : 0);
  const totalTailSec = refl > 0.01 ? baseMaxDelaySec * 1.45 + reflDelay2 : baseMaxDelaySec;
  const preDelaySec = 0.0005; // 0.5ms: 高周波シンク波形の対称プリリンギングを吸収しつつ先頭無音は 0.5ms 未満
  const irLen = clamp(nextPow2(Math.ceil((totalTailSec + preDelaySec) * sampleRate * 1.65) + 512), 1024, 32768);

  const re = new Float64Array(irLen);
  const im = new Float64Array(irLen);
  const half = irLen >> 1;
  const binHz = sampleRate / irLen;
  const twoPi = Math.PI * 2;
  const sqrtF0 = Math.sqrt(f0);
  const sqrtNyqF0 = Math.sqrt(nyq + f0);

  // スプリング共鳴分散のスケール
  const sprAmp = spec.springPoleHz > 0 ? spec.springPeakDelaySec * Math.min(2.4, Math.sqrt(dist / thick)) : 0;
  const sprFp = spec.springPoleHz;
  const sprW = spec.springPoleWidthHz;
  const sprAtan0 = spec.springPoleHz > 0 ? Math.atan(-sprFp / sprW) : 0;

  // 反射の振幅（板端反射は極性交互＋エネルギー正規化）
  const r1 = refl * spec.reflGain;
  const r2 = refl * spec.reflGain * 0.52;
  const energyNorm = 1 / Math.sqrt(1 + r1 * r1 + r2 * r2);

  // ステレオ分散差（有界な左右位相差＋モノラル和を保つ相補帯域傾斜で、全材質・全距離のモノラル耐性を保証）
  const reflSign1 = -1;
  const reflJitterL = channelSign * spread * 0.00045;
  const seedPhaseA = (params.seed % 17) * 0.37;
  const seedPhaseB = (params.seed % 13) * 0.41;

  re[0] = energyNorm;
  im[0] = 0;

  for (let k = 1; k < half; k++) {
    const f = k * binHz;
    // 低域モノラル安全係数: 550Hz 未満は 0、1800Hz 以上で 1 へ滑らかに遷移
    const stereoWeight = f <= 550 ? 0 : f >= 1800 ? 1 : (f - 550) / 1250;
    const logBand = Math.log2(Math.max(1, f / 450));
    const stereoPhase = channelSign * spread * stereoWeight * 0.52 * Math.sin(logBand * 2.35 + seedPhaseA);
    const stereoTilt = 1 + channelSign * spread * stereoWeight * 0.16 * Math.cos(logBand * 1.9 + seedPhaseB);

    // 解析的曲げ波位相 φ(f) = -2π C (2√(f+f0) - 2√f0 - f/√(nyq+f0))
    const phaseFlex = -twoPi * C * (2 * Math.sqrt(f + f0) - 2 * sqrtF0 - f / sqrtNyqF0);
    const phasePre = -twoPi * f * preDelaySec;
    const phaseSpr = sprAmp > 0 ? -twoPi * sprAmp * sprW * (Math.atan((f - sprFp) / sprW) - sprAtan0) : 0;
    const phi0 = phaseFlex + phasePre + phaseSpr + stereoPhase;

    // 距離・周波数依存の熱弾性減衰
    const dampExp = damping * spec.highDamp * Math.pow(f / 7500, 1.3) * Math.min(2.4, Math.sqrt(dist));
    const freqPanMul = hasPanSweep
      ? clamp(1 + channelSign * sweepDir * (0.55 - 1.1 * clamp((Math.log(f) - logF0) / logSpan, 0, 1)) * 0.42, 0.4, 1.6)
      : 1;
    const amp0 = Math.exp(-dampExp) * stereoTilt * freqPanMul;

    let hr = amp0 * Math.cos(phi0);
    let hi = amp0 * Math.sin(phi0);

    // 板端からの二次・三次分散反射波（伝播距離が長いため、より強く分散・高域減衰する）
    if (refl > 0.01) {
      const reflPan1 = hasPanSweep ? clamp(1 + channelSign * sweepDir * 0.24, 0.5, 1.5) : 1;
      const reflPan2 = hasPanSweep ? clamp(1 + channelSign * sweepDir * 0.42, 0.4, 1.6) : 1;
      const c1 = Math.min(C * reflDistMult1, (maxDirectDelay * 1.45) / unitMaxDelay);
      const phi1 =
        -twoPi * c1 * (2 * Math.sqrt(f + f0) - 2 * sqrtF0 - f / sqrtNyqF0) -
        twoPi * f * (preDelaySec + Math.max(0.002, reflDelay1 + reflJitterL * stereoWeight)) +
        phaseSpr * 1.4 +
        stereoPhase * 0.8;
      const a1 = r1 * Math.exp(-dampExp * 1.75) * reflSign1 * reflPan1;
      hr += a1 * Math.cos(phi1);
      hi += a1 * Math.sin(phi1);

      const c2 = Math.min(C * reflDistMult2, (maxDirectDelay * 1.8) / unitMaxDelay);
      const phi2 =
        -twoPi * c2 * (2 * Math.sqrt(f + f0) - 2 * sqrtF0 - f / sqrtNyqF0) -
        twoPi * f * (preDelaySec + Math.max(0.004, reflDelay2 - reflJitterL * stereoWeight)) +
        phaseSpr * 1.9 -
        stereoPhase * 0.8;
      const a2 = r2 * Math.exp(-dampExp * 2.5) * reflPan2;
      hr += a2 * Math.cos(phi2);
      hi += a2 * Math.sin(phi2);
    }

    const vr = hr * energyNorm;
    const vi = hi * energyNorm;
    re[k] = vr;
    im[k] = vi;
    // 実数信号のためのエルミート対称
    re[irLen - k] = vr;
    im[irLen - k] = -vi;
  }

  // Nyquist ビンは実数
  const nyqDamp = Math.exp(-damping * spec.highDamp * Math.pow(nyq / 7500, 1.3) * Math.min(2.4, Math.sqrt(dist)));
  re[half] = nyqDamp * energyNorm;
  im[half] = 0;

  ifftInPlace(re, im);

  // 時間領域クリーンアップ：末尾 14% に滑らかなコサイン窓を掛け、循環折り返し残差を完全に消す
  const activeLen = Math.min(irLen, Math.max(512, Math.ceil((totalTailSec + preDelaySec) * sampleRate * 1.38) + 256));
  const ir = new Float64Array(activeLen);
  const fadeInLen = Math.min(8, activeLen);
  const fadeOutLen = Math.max(32, Math.floor(activeLen * 0.14));
  const fadeOutStart = activeLen - fadeOutLen;

  const sweepDurSamples = Math.max(64, Math.round(Math.max(0.035, baseMaxDelaySec * 1.15) * sampleRate));

  for (let i = 0; i < activeLen; i++) {
    let w = 1;
    if (i < fadeInLen) w *= 0.5 * (1 - Math.cos((Math.PI * (i + 1)) / fadeInLen));
    if (i >= fadeOutStart) {
      const u = (i - fadeOutStart) / Math.max(1, fadeOutLen - 1);
      w *= 0.5 * (1 + Math.cos(Math.PI * u));
    }
    if (hasPanSweep) {
      // 亀裂の時間伝播パン移動（(1-p)+(1+p)=2 のモノラル保存則を保ちつつ L↔R へ走査）
      const uTime = clamp(i / sweepDurSamples, 0, 1);
      const timePan = sweepDir * (2 * uTime - 1) * 0.58;
      w *= clamp(1 + channelSign * timePan, 0.25, 1.75);
    }
    ir[i] = re[i]! * w;
  }

  return ir;
}

/**
 * ステレオバッファへ曲げ波分散を畳み込み適用する共通 DSP ヘルパー。
 * `filter.dispersion` と `phys.fracture` の内部板分散の両方から共有される。
 */
export function applyFlexuralDispersion(
  src: StereoBuffer,
  sampleRate: number,
  params: FlexuralDispersionParams,
  mix: number,
): StereoBuffer {
  const n = src.length;
  const out = createStereoBuffer(n);
  const m = clamp(mix, 0, 1);
  if (m <= 1e-6) {
    out.left.set(src.left);
    out.right.set(src.right);
    return out;
  }

  const useStereoIr = params.spread > 0.01 || Math.abs(params.panSweep ?? 0) > 0.01;
  const irL = buildFlexuralDispersionIr(sampleRate, params, useStereoIr ? -1 : 0);
  const irR = useStereoIr ? buildFlexuralDispersionIr(sampleRate, params, 1) : irL;

  const wetL = convolveMonoFft(src.left, irL);
  const wetR = convolveMonoFft(src.right, irR);
  const dry = 1 - m;
  for (let i = 0; i < n; i++) {
    out.left[i] = src.left[i]! * dry + wetL[i]! * m;
    out.right[i] = src.right[i]! * dry + wetR[i]! * m;
  }
  return out;
}

export default defineNode({
  type: "filter.dispersion",
  summary:
    "弾性板の曲げ波分散（τ_g(ω) ∝ 1/√ω）を物理再現する広帯域位相分散フィルタ。高周波が先に届き低周波が数〜数十ms遅れる氷板破断『ピシィィン！』・鋼板・スプリング質感を作る",
  inputs: {
    in: { doc: "曲げ波分散を掛ける入力音声（破断・打撃・クリック・モーダル等）" },
  },
  params: {
    material: p.enum({
      values: DISPERSION_MATERIALS,
      default: "ice_sheet",
      doc: "伝播媒質（ice_sheet=凍湖・氷板, metal_plate=鋼板・シンバル, spring=螺旋スプリング, glass_pane=強化ガラス板）",
    }),
    distance: p.number({
      default: 3.5,
      min: 0.2,
      max: 16,
      hardMin: 0.05,
      hardMax: 30,
      unit: "m",
      animatable: false,
      doc: "弾性波の伝播距離（大きいほど高周波と低周波の到達時間差が広がり、氷湖の長い『ピィィン…ドゥォン』になる）",
    }),
    thickness: p.number({
      default: 1.0,
      min: 0.25,
      max: 3.0,
      hardMin: 0.15,
      hardMax: 6.0,
      animatable: false,
      doc: "板厚スケール（薄いほど曲げ剛性が低く分散が強い、厚いほど剛性が高く短い鋭い分散になる）",
    }),
    lowCutoff: p.number({
      default: 85,
      min: 40,
      max: 320,
      hardMin: 30,
      hardMax: 800,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "群遅延の低域飽和下限周波数（低いほど超低域まで長く引き伸ばされる）",
    }),
    damping: p.number({
      default: 0.28,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "伝播に伴う高域の熱弾性吸収（0 で純粋オールパス、上げると遠距離伝播の自然な高域減衰）",
    }),
    reflections: p.number({
      default: 0.15,
      min: 0,
      max: 0.85,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "板端からの二次・三次分散反射波の混入量（0 で純粋 1 パス分散、上げると氷板・鋼板の張り裂け反響）",
    }),
    spread: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "中高域の左右伝播距離差によるステレオ広がり（低域はモノラル位相を保持）",
    }),
    panSweep: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      animatable: false,
      doc: "亀裂が左右へ走る空間パン移動量（-1=左から右へ裂ける、+1=右から左へ裂ける、0=中央固定。モノラル和保存型）",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と曲げ波分散出力の混合比（1.0 で純粋な板伝播波、0.4〜0.7 で原音アタックと分散尾を両立）",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "板端反射タイミングの種",
    }),
  },
  example: {
    material: "ice_sheet",
    distance: 4.2,
    thickness: 1.0,
    lowCutoff: 85,
    damping: 0.25,
    reflections: 0.2,
    spread: 0.5,
    mix: 0.9,
    seed: 7,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const material = ctx.enum("material") as DispersionMaterial;
    const distance = ctx.number("distance").first();
    const thickness = ctx.number("thickness").first();
    const lowCutoff = ctx.number("lowCutoff").first();
    const damping = ctx.number("damping").first();
    const reflections = ctx.number("reflections").first();
    const spread = ctx.number("spread").first();
    const panSweep = ctx.number("panSweep").first();
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const params: FlexuralDispersionParams = {
      material,
      distance,
      thickness,
      lowCutoff,
      damping,
      reflections,
      spread,
      panSweep,
      seed,
    };

    if (mixStream.isConstant) {
      return applyFlexuralDispersion(src, ctx.sampleRate, params, mixStream.first());
    }

    const wet = applyFlexuralDispersion(src, ctx.sampleRate, params, 1);
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    for (let i = 0; i < total; i++) {
      const m = clamp(mixStream.at(i), 0, 1);
      const dry = 1 - m;
      out.left[i] = src.left[i]! * dry + wet.left[i]! * m;
      out.right[i] = src.right[i]! * dry + wet.right[i]! * m;
    }
    return out;
  },
});
