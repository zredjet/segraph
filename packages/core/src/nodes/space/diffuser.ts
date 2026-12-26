// space.diffuser — Valhalla Supermassive / Serum 2 流オールパス拡散＆フィードバック内ピッチシフト・ワープ空間 FX。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const DIFFUSER_MODES = ["shimmer", "plasma_smear", "warp_cloud", "abyss_drop", "crystal_mist"] as const;
export type DiffuserMode = (typeof DIFFUSER_MODES)[number];

class AllpassStage {
  private readonly buf: Float64Array;
  private idx = 0;

  constructor(maxSamples: number) {
    this.buf = new Float64Array(Math.max(16, maxSamples));
  }

  process(x: number, delaySamples: number, g: number): number {
    const len = this.buf.length;
    const d = clamp(delaySamples, 1, len - 3);
    let rPos = this.idx - d;
    if (rPos < 0) rPos += len;
    const i0 = Math.floor(rPos) % len;
    const i1 = (i0 + 1) % len;
    const frac = rPos - Math.floor(rPos);
    const delayed = this.buf[i0]! + (this.buf[i1]! - this.buf[i0]!) * frac;
    const w = x + delayed * g;
    this.buf[this.idx] = w;
    this.idx = (this.idx + 1) % len;
    return delayed - w * g;
  }
}

/** フィードバックループ内用の軽量デュアルヘッド・グラニュラーピッチシフター（±24 半音）。 */
class LoopPitchShifter {
  private readonly buf: Float64Array;
  private wIdx = 0;
  private phase = 0;
  private readonly winSamples: number;

  constructor(sr: number) {
    this.winSamples = Math.max(512, Math.round(sr * 0.042));
    this.buf = new Float64Array(this.winSamples * 3);
  }

  private readAt(delay: number): number {
    const len = this.buf.length;
    let rPos = this.wIdx - delay;
    while (rPos < 0) rPos += len;
    const i0 = Math.floor(rPos) % len;
    const i1 = (i0 + 1) % len;
    const f = rPos - Math.floor(rPos);
    return this.buf[i0]! + (this.buf[i1]! - this.buf[i0]!) * f;
  }

  process(x: number, semitones: number): number {
    this.buf[this.wIdx] = x;
    this.wIdx = (this.wIdx + 1) % this.buf.length;

    if (Math.abs(semitones) < 0.05) return x;
    const ratio = Math.pow(2, clamp(semitones, -24, 24) / 12);
    const step = (1 - ratio) / this.winSamples;
    this.phase = ((this.phase + step) % 1 + 1) % 1;
    const p1 = this.phase;
    const p2 = (p1 + 0.5) % 1;

    const w1 = 0.5 - 0.5 * Math.cos(Math.PI * 2 * p1);
    const w2 = 0.5 - 0.5 * Math.cos(Math.PI * 2 * p2);
    const s1 = this.readAt(4 + p1 * this.winSamples);
    const s2 = this.readAt(4 + p2 * this.winSamples);
    return s1 * w1 + s2 * w2;
  }
}

const AP_RATIOS_L = [0.17, 0.29, 0.43, 0.67, 0.83, 1.07, 1.31, 1.59];
const AP_RATIOS_R = [0.19, 0.31, 0.47, 0.71, 0.89, 1.13, 1.37, 1.67];

export default defineNode({
  type: "space.diffuser",
  summary:
    "Valhalla Supermassive / Serum 2 流の 8 段オールパス拡散＋フィードバック内ピッチシフト空間 FX。短尺で SF 金属スミア・プラズマ残像、長尺＋ピッチシフトで壮大なシマー／異次元ドローンを作る",
  inputs: {
    in: { doc: "拡散・シマー空間を通す入力音声" },
  },
  params: {
    mode: p.enum({
      values: DIFFUSER_MODES,
      default: "shimmer",
      aliases: ["preset"],
      doc: "拡散キャラクター（shimmer=高域シマー, plasma_smear=SF 金属残像, warp_cloud=渦巻雲, abyss_drop=深淵オクターブ下降, crystal_mist=高密度結晶霧）",
    }),
    size: p.number({
      default: 0.42,
      min: 0.04,
      max: 1.0,
      hardMin: 0.02,
      hardMax: 1.5,
      doc: "拡散空間のサイズ（短いほど金属スミア・長いほど壮大な雲）",
    }),
    density: p.number({
      default: 0.72,
      min: 0.1,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.96,
      doc: "8 段オールパスの拡散密度",
    }),
    feedback: p.number({
      default: 0.58,
      min: 0,
      max: 0.9,
      hardMin: 0,
      hardMax: 0.94,
      doc: "空間フィードバック残響量",
    }),
    pitchShift: p.number({
      default: 12,
      min: -24,
      max: 24,
      hardMin: -24,
      hardMax: 24,
      unit: "st",
      doc: "フィードバックループ内のピッチシフト量（+12=オクターブシマー, -12=深淵ドロップ, 0=純粋拡散）",
    }),
    pitchMix: p.number({
      default: 0.48,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "フィードバック内のピッチシフト成分比率",
    }),
    modRate: p.number({
      default: 0.65,
      min: 0.05,
      max: 8,
      hardMin: 0.02,
      hardMax: 16,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "拡散遅延のモジュレーション速度（loop=true 時は自動整数周期同期）",
    }),
    modDepth: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "拡散モジュレーションの揺らぎ深さ",
    }),
    damp: p.number({
      default: 6800,
      min: 600,
      max: 16000,
      hardMin: 300,
      hardMax: 20000,
      unit: "Hz",
      curve: "exp",
      doc: "フィードバック内の高域ダンピング周波数",
    }),
    wet: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ウェット比率",
    }),
  },
  example: {
    mode: "shimmer",
    size: 0.45,
    density: 0.75,
    feedback: 0.62,
    pitchShift: 12,
    pitchMix: 0.52,
    damp: 7200,
    wet: 0.42,
  },
  process(ctx) {
    const mode = ctx.enum("mode") as DiffuserMode;
    const sizeStream = ctx.number("size");
    const densityStream = ctx.number("density");
    const fbStream = ctx.number("feedback");
    const pitchStream = ctx.number("pitchShift");
    const pitchMixStream = ctx.number("pitchMix");
    const rawModRate = clamp(ctx.number("modRate").first(), 0.02, 16);
    const modDepthStream = ctx.number("modDepth");
    const dampStream = ctx.number("damp");
    const wetStream = ctx.number("wet");

    const src = ctx.inputs.in!;
    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const tau = Math.PI * 2;

    const modRate = ctx.loop
      ? Math.max(1, Math.round(rawModRate * dur)) / Math.max(1e-6, dur)
      : rawModRate;

    const modeBaseMs =
      mode === "plasma_smear"
        ? 11
        : mode === "crystal_mist"
          ? 24
          : mode === "warp_cloud"
            ? 38
            : mode === "abyss_drop"
              ? 44
              : 32;

    const maxApSamp = Math.ceil(((modeBaseMs * 2.8) / 1000) * sr) + 128;
    const apL = AP_RATIOS_L.map(() => new AllpassStage(maxApSamp));
    const apR = AP_RATIOS_R.map(() => new AllpassStage(maxApSamp));
    const psL = new LoopPitchShifter(sr);
    const psR = new LoopPitchShifter(sr);
    const lpL = new ZdfSvf();
    const lpR = new ZdfSvf();
    const dcL = new DcBlocker(sr, 28);
    const dcR = new DcBlocker(sr, 28);

    let fbL = 0;
    let fbR = 0;

    for (let i = 0; i < total; i++) {
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;
      const size = clamp(sizeStream.at(i), 0.02, 1.5);
      const dens = clamp(densityStream.at(i), 0, 0.96);
      const fb = clamp(fbStream.at(i), 0, 0.94);
      const pShift = clamp(pitchStream.at(i), -24, 24);
      const pMix = clamp(pitchMixStream.at(i), 0, 1);
      const mDepth = clamp(modDepthStream.at(i), 0, 1);
      const dampHz = clamp(dampStream.at(i), 300, sr * 0.43);
      const wet = clamp(wetStream.at(i), 0, 1);

      const t = i / sr;
      const modA = Math.sin(tau * modRate * t);
      const modB = Math.cos(tau * modRate * t);

      // モード特有のわずかな非対称クロスフィードバック
      const cross = mode === "warp_cloud" ? 0.45 : mode === "crystal_mist" ? 0.35 : 0.25;
      let yL = dryL + (fbL * (1 - cross) + fbR * cross) * fb;
      let yR = dryR + (fbR * (1 - cross) + fbL * cross) * fb;

      const apG = 0.22 + dens * 0.56;
      const baseSamp = (modeBaseMs * size * sr) / 1000;

      for (let s = 0; s < 8; s++) {
        const lfo = (s & 1) === 0 ? modA : modB;
        const jitter = lfo * mDepth * (0.04 + s * 0.012) * baseSamp;
        yL = apL[s]!.process(yL, Math.max(4, baseSamp * AP_RATIOS_L[s]! + jitter), apG);
        yR = apR[s]!.process(yR, Math.max(4, baseSamp * AP_RATIOS_R[s]! - jitter), apG);
      }

      const effShift = mode === "abyss_drop" && pShift > 0 ? -pShift : pShift;
      const shL = psL.process(yL, effShift);
      const shR = psR.process(yR, effShift);
      const nextL = yL * (1 - pMix) + shL * pMix;
      const nextR = yR * (1 - pMix) + shR * pMix;

      lpL.setParams("lowpass", dampHz, 0.707, 0, sr);
      lpR.setParams("lowpass", dampHz, 0.707, 0, sr);
      fbL = Math.tanh(dcL.processSample(lpL.processSample(nextL)) * 0.92);
      fbR = Math.tanh(dcR.processSample(lpR.processSample(nextR)) * 0.92);

      // モノ合算時の位相落ちを抑えつつ豊かなステレオ拡散出力
      const wetL = yL * 0.85 + yR * 0.15;
      const wetR = yR * 0.85 + yL * 0.15;
      out.left[i] = clamp(dryL * (1 - wet) + wetL * wet, -2.5, 2.5);
      out.right[i] = clamp(dryR * (1 - wet) + wetR * wet, -2.5, 2.5);
    }

    return out;
  },
});
