// phys.debris — 瓦礫・ガラス片・木片・金属ボルト・貝砂・氷片が多点落下し重力バウンドしながら転がり収束する物理カスケードモデル。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface DebrisSpec {
  readonly freqLo: number;
  readonly freqHi: number;
  readonly decayMsLo: number;
  readonly decayMsHi: number;
  readonly tonalWeight: number; // 0 = 完全無音程（石・木・砂）, >0 = ガラス・金属・氷の微細リング
  readonly modeRatios: readonly number[];
  readonly restitution: number; // 跳ね返り係数
  readonly maxBounces: number;
  readonly dustLevel: number; // 落下に伴う砂塵・細粒フロア
  readonly pieceCountBase: number;
}

const DEBRIS_SPECS: Readonly<Record<string, DebrisSpec>> = {
  rock_fall: {
    freqLo: 260,
    freqHi: 2850,
    decayMsLo: 3.5,
    decayMsHi: 14.0,
    tonalWeight: 0.0,
    modeRatios: [1.0, 1.54],
    restitution: 0.56,
    maxBounces: 5,
    dustLevel: 0.42,
    pieceCountBase: 36,
  },
  glass_rain: {
    freqLo: 1950,
    freqHi: 9800,
    decayMsLo: 8.0,
    decayMsHi: 38.0,
    tonalWeight: 0.72,
    modeRatios: [1.0, 1.82, 2.94, 4.15],
    restitution: 0.66,
    maxBounces: 6,
    dustLevel: 0.14,
    pieceCountBase: 48,
  },
  wood_clatter: {
    freqLo: 320,
    freqHi: 2450,
    decayMsLo: 4.5,
    decayMsHi: 18.0,
    tonalWeight: 0.0,
    modeRatios: [1.0, 1.68],
    restitution: 0.62,
    maxBounces: 6,
    dustLevel: 0.18,
    pieceCountBase: 32,
  },
  metal_bolts: {
    freqLo: 1450,
    freqHi: 7400,
    decayMsLo: 14.0,
    decayMsHi: 52.0,
    tonalWeight: 0.78,
    modeRatios: [1.0, 1.94, 3.18, 4.72],
    restitution: 0.72,
    maxBounces: 7,
    dustLevel: 0.06,
    pieceCountBase: 30,
  },
  shell_sand: {
    freqLo: 1150,
    freqHi: 6200,
    decayMsLo: 1.5,
    decayMsHi: 6.2,
    tonalWeight: 0.0,
    modeRatios: [1.0, 1.42],
    restitution: 0.48,
    maxBounces: 4,
    dustLevel: 0.56,
    pieceCountBase: 72,
  },
  ice_shards: {
    freqLo: 1650,
    freqHi: 8600,
    decayMsLo: 6.5,
    decayMsHi: 26.0,
    tonalWeight: 0.58,
    modeRatios: [1.0, 1.71, 2.68, 3.85],
    restitution: 0.64,
    maxBounces: 6,
    dustLevel: 0.24,
    pieceCountBase: 44,
  },
};

interface DebrisHit {
  readonly startIdx: number;
  readonly lenSamp: number;
  readonly tauSamp: number;
  readonly freq: number;
  readonly amp: number;
  readonly panL: number;
  readonly panR: number;
  readonly rollFactor: number;
}

export default defineNode({
  type: "phys.debris",
  summary: "瓦礫・ガラス片・木片・金属ボルト・貝砂・氷片が複数サイズで多点落下し、重力バウンド＆転がり収束する物理カスケードモデル",
  inputs: {},
  params: {
    material: p.enum({
      values: ["rock_fall", "glass_rain", "wood_clatter", "metal_bolts", "shell_sand", "ice_shards"],
      default: "rock_fall",
      doc: "破片材質（rock_fall=瓦礫/落石, glass_rain=ガラス片, wood_clatter=木片/板屑, metal_bolts=金属ボルト/薬莢群, shell_sand=小石/貝砂, ice_shards=氷片）",
    }),
    amount: p.number({
      default: 0.85,
      min: 0.15,
      max: 1.5,
      hardMin: 0.1,
      hardMax: 2.0,
      animatable: false,
      doc: "降り注ぐ破片の個数密度",
    }),
    size: p.number({
      default: 1.0,
      min: 0.35,
      max: 2.5,
      hardMin: 0.2,
      hardMax: 4.0,
      animatable: false,
      doc: "破片サイズのスケール（大きいほど低く重い塊になる）",
    }),
    bounce: p.number({
      default: 0.78,
      min: 0.1,
      max: 1.2,
      hardMin: 0.05,
      hardMax: 1.4,
      animatable: false,
      doc: "床の硬さ・跳ね返り回数（高いほど硬い石床で長く跳ね転がる）",
    }),
    cascade: p.number({
      default: 0.62,
      min: 0.08,
      max: 1.0,
      hardMin: 0.04,
      hardMax: 1.0,
      animatable: false,
      doc: "落下タイミングのばらけ幅（小さいほど一斉に着弾、大きいほどパラパラ長く降り続く）",
    }),
    dust: p.number({
      default: 1.0,
      min: 0,
      max: 1.0,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "落下に連動する粉塵・細粒ノイズ量（0 で完全オフ、1.0 で材質既定の標準粉塵）",
    }),
    spanSec: p.number({
      default: 0,
      min: 0,
      max: 4.0,
      hardMin: 0,
      hardMax: 15.0,
      unit: "s",
      animatable: false,
      doc: "破片落下が広がる時間幅（0 で audio.duration に自動追従、>0 で全体の尺に依存せず指定秒数内に収束）",
    }),
    ampDecay: p.number({
      default: 0,
      min: 0,
      max: 36,
      hardMin: 0,
      hardMax: 60,
      unit: "dB",
      animatable: false,
      doc: "落下時間幅の末尾に向けた破片音量の減衰量（0 で均一、12〜24dB で後半へ自然に収束）",
    }),
    spread: p.number({
      default: 0.78,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "破片着弾位置のステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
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
    material: "rock_fall",
    amount: 0.92,
    size: 1.05,
    bounce: 0.82,
    cascade: 0.58,
    spread: 0.78,
    seed: 37,
  },
  process(ctx) {
    const matName = ctx.enum("material");
    const spec = DEBRIS_SPECS[matName] ?? DEBRIS_SPECS.rock_fall!;
    const amount = clamp(ctx.number("amount").first(), 0.1, 2.0);
    const sizeScale = clamp(ctx.number("size").first(), 0.2, 4.0);
    const bounceScale = clamp(ctx.number("bounce").first(), 0.05, 1.4);
    const cascade = clamp(ctx.number("cascade").first(), 0.04, 1.0);
    const dustScale = clamp(ctx.number("dust").first(), 0, 2.0);
    const spanSec = clamp(ctx.number("spanSec").first(), 0, 15.0);
    const ampDecay = clamp(ctx.number("ampDecay").first(), 0, 60);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const dur = Math.max(0.1, ctx.duration);
    const spanDur = spanSec > 0 ? Math.max(0.04, spanSec) : dur;
    const decayRefSec = Math.max(0.05, spanDur * Math.max(0.2, cascade));
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0xdeb00101));
    const tau = Math.PI * 2;

    const invSize = 1 / Math.pow(sizeScale, 0.55);
    const pieceCount = clamp(Math.round(spec.pieceCountBase * amount), 8, 120);
    const hits: DebrisHit[] = [];

    // 1) 各破片の初回落下＋重力加速バウンド＋転がり収束スケジュールを決定的に生成
    for (let pIdx = 0; pIdx < pieceCount; pIdx++) {
      // 指数寄り分布：先頭〜中盤で多く着弾し、後半にかけてパラパラと落ち着く
      const uArr = Math.pow(rng.nextFloat(), 1.45) * cascade * spanDur * 0.68;
      // 破片の相対質量（大きい破片は低く重く、小さい破片は高く軽い）
      const pieceMass = 0.45 + Math.pow(rng.nextFloat(), 1.6) * 1.35;
      const pieceFreq = clamp(
        (spec.freqLo * Math.pow(spec.freqHi / spec.freqLo, 1 - clamp((pieceMass - 0.45) / 1.35, 0, 1))) * invSize,
        120,
        nyquist * 0.88,
      );
      const pieceDecayMs = spec.decayMsLo + (spec.decayMsHi - spec.decayMsLo) * clamp(pieceMass / 1.6, 0, 1);
      const basePan = rng.nextBipolar() * 0.88 * spread;
      const panDrift = rng.nextBipolar() * 0.12 * spread;

      let tHit = uArr;
      let gapSec = (0.045 + rng.nextFloat() * 0.11) * (0.65 + pieceMass * 0.45) * clamp(bounceScale, 0.25, 1.35);
      let amp = (0.35 + rng.nextFloat() * 0.65) * (0.72 + pieceMass * 0.32);
      const rest = clamp(spec.restitution * (0.75 + bounceScale * 0.28), 0.22, 0.84);
      const bounces = Math.max(1, Math.round(spec.maxBounces * clamp(bounceScale, 0.3, 1.25)));

      for (let b = 0; b <= bounces; b++) {
        const startIdx = Math.round(tHit * sr);
        if (startIdx >= total - 32) break;
        const [pL, pR] = panGains(clamp(basePan + panDrift * b, -0.92, 0.92));
        const tauSamp = Math.max(14, (pieceDecayMs * 0.001) * sr * Math.pow(0.84, b));
        const lenSamp = Math.min(total - startIdx, Math.round(tauSamp * (spec.tonalWeight > 0 ? 5.5 : 4.2)));
        const hitAmp = ampDecay > 0
          ? amp * (b === 0 ? 1.0 : 0.78) * dbToGain(-ampDecay * clamp(tHit / decayRefSec, 0, 1.5))
          : amp * (b === 0 ? 1.0 : 0.78);
        hits.push({
          startIdx,
          lenSamp,
          tauSamp,
          freq: clamp(pieceFreq * (0.96 + rng.nextFloat() * 0.1 + b * 0.03), 110, nyquist * 0.9),
          amp: hitAmp,
          panL: pL,
          panR: pR,
          rollFactor: b / Math.max(1, bounces),
        });
        tHit += gapSec;
        gapSec *= rest * (0.85 + rng.nextFloat() * 0.28);
        amp *= rest * (0.82 + rng.nextFloat() * 0.2);
        if (gapSec < 0.008 || amp < 0.04) break;
      }
    }

    // 2) 各ヒットをステレオバッファへ直接加算合成（無音程広帯域石・木 or 密結合ガラス・金属）
    const mixL = new Float64Array(total);
    const mixR = new Float64Array(total);

    for (let h = 0; h < hits.length; h++) {
      const hit = hits[h]!;
      const fNorm = clamp((hit.freq * 2) / sr, 0.008, 0.82);
      const qCoef = clamp(0.18 + (1 - hit.rollFactor) * 0.14, 0.12, 0.36);
      const w0 = (tau * hit.freq) / sr;
      const cosW = Math.cos(w0);
      const sinW = Math.sin(w0);
      const alpha = sinW / (2 * (spec.tonalWeight > 0 ? 3.2 : 1.55));
      const b0 = alpha;
      const a0Inv = 1 / (1 + alpha);
      const b0n = b0 * a0Inv;
      const a1n = -2 * cosW * a0Inv;
      const a2n = (1 - alpha) * a0Inv;

      let x1 = 0;
      let x2 = 0;
      let y1 = 0;
      let y2 = 0;

      const phase0 = rng.nextFloat() * tau;
      const modeCount = spec.tonalWeight > 0 ? spec.modeRatios.length : 0;

      for (let k = 0; k < hit.lenSamp; k++) {
        const idx = hit.startIdx + k;
        const atk = k < 8 ? k / 8 : 1;
        const env = atk * Math.exp(-k / hit.tauSamp);
        const n = rng.nextBipolar();

        // 広帯域コンタクト打撃（全材質の硬質タッチ芯）
        const bp = b0n * (n - x2) - a1n * y1 - a2n * y2;
        x2 = x1;
        x1 = n;
        y2 = y1;
        y1 = bp;
        const rawClick = k < 18 ? n * Math.exp(-k / 6) * (0.55 + qCoef) : 0;
        let sample = (bp * (2.6 + (1 - fNorm) * 1.4) + rawClick) * env;

        // ガラス・金属・氷のみ、非調和な高次マイクロリングを自然に重ねる（石・木・砂は 0% で電子音ゼロ！）
        if (modeCount > 0) {
          const tLocal = k / sr;
          let ring = 0;
          for (let m = 0; m < modeCount; m++) {
            const fm = hit.freq * spec.modeRatios[m]!;
            if (fm >= nyquist) break;
            const mEnv = Math.exp(-k / (hit.tauSamp * (1.2 - m * 0.2)));
            ring += Math.sin(tau * fm * tLocal + phase0 + m * 1.7) * mEnv * (m === 0 ? 0.5 : m === 1 ? 0.36 : 0.22);
          }
          sample = sample * (1 - spec.tonalWeight * 0.5) + ring * spec.tonalWeight * atk * 0.65;
        }

        const v = sample * hit.amp * 0.24;
        mixL[idx] = mixL[idx]! + v * hit.panL;
        mixR[idx] = mixR[idx]! + v * hit.panR;
      }
    }

    // 3) 落下に連動する微細砂塵・細粒スライド層（rock_fall / shell_sand の立体リアリズム）
    let dustL = 0;
    let dustR = 0;
    const dcL = new DcBlocker(sr, 26);
    const dcR = new DcBlocker(sr, 26);
    const effDustLevel = spec.dustLevel * dustScale;
    const dustPeakT = Math.min(spanDur * 0.32, 0.22);
    const dustDecaySec = spanSec > 0 ? Math.max(0.05, spanDur * cascade * 0.45) : Math.max(0.12, dur * cascade * 0.45);

    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const g = dbToGain(gainStream.at(i));
      const startRamp = i < 16 ? i / 16 : 1;

      let dL = 0;
      let dR = 0;
      if (effDustLevel > 0.01) {
        let dustEnv = (1 - Math.exp(-t / 0.035)) * Math.exp(-Math.max(0, t - dustPeakT) / dustDecaySec);
        if (ampDecay > 0) {
          dustEnv *= dbToGain(-ampDecay * 0.5 * clamp(t / decayRefSec, 0, 1.5));
        }
        const nL = rng.nextBipolar();
        const nR = rng.nextBipolar();
        dustL = dustL * 0.68 + nL * 0.32;
        dustR = dustR * 0.68 + nR * 0.32;
        dL = (nL - dustL) * dustEnv * effDustLevel * amount * 0.16;
        dR = (nR - dustR) * dustEnv * effDustLevel * amount * 0.16;
      }

      out.left[i] = dcL.processSample(Math.tanh((mixL[i]! + dL) * 1.25)) * startRamp * g;
      out.right[i] = dcR.processSample(Math.tanh((mixR[i]! + dR) * 1.25)) * startRamp * g;
    }

    return out;
  },
});
