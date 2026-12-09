// space.shimmer — 帰還ループ内にピッチシフターと拡散変調を内蔵したシマー＆深淵ダークリバーブ。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker } from "../../dsp/svf";
import { defineNode, p } from "../define";

function readRingLin(buf: Float64Array, writeIdx: number, delaySamp: number): number {
  const len = buf.length;
  const pos = ((writeIdx - delaySamp) % len + len) % len;
  const i0 = Math.floor(pos);
  const i1 = (i0 + 1) % len;
  const frac = pos - i0;
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

class DualHeadPitchShifter {
  private readonly buf: Float64Array;
  private readonly winSamp: number;
  private writeIdx = 0;
  private phase = 0;

  constructor(sr: number) {
    this.winSamp = Math.max(256, Math.round(sr * 0.048));
    this.buf = new Float64Array(this.winSamp * 2 + 16);
  }

  process(x: number, ratio: number): number {
    const len = this.buf.length;
    this.buf[this.writeIdx] = x;

    // 2 ヘッドの Hann クロスフェード（w1 + w2 = 1 で振幅リップルゼロ）
    const p1 = this.phase;
    const p2 = p1 >= 0.5 ? p1 - 0.5 : p1 + 0.5;
    const d1 = 2 + p1 * this.winSamp;
    const d2 = 2 + p2 * this.winSamp;

    const w1 = 0.5 * (1 - Math.cos(Math.PI * 2 * p1));
    const w2 = 1 - w1;

    const y = readRingLin(this.buf, this.writeIdx, d1) * w1 + readRingLin(this.buf, this.writeIdx, d2) * w2;

    this.writeIdx = (this.writeIdx + 1) % len;
    this.phase += (1 - ratio) / this.winSamp;
    this.phase = ((this.phase % 1) + 1) % 1;
    return y;
  }
}

export default defineNode({
  type: "space.shimmer",
  summary: "帰還ループ内にオクターブ／5 度ピッチシフターと拡散モジュレーションを内蔵した天界魔法・ワープ・深淵ホラー向けシマーリバーブ",
  inputs: {
    in: { doc: "シマー残響を掛ける入力音声" },
  },
  params: {
    decay: p.number({
      default: 2.2,
      min: 0.2,
      max: 12,
      hardMin: 0.05,
      hardMax: 30,
      unit: "s",
      animatable: false,
      doc: "残響の減衰時間（RT60 目安）",
    }),
    pitch: p.number({
      default: 12,
      min: -12,
      max: 24,
      hardMin: -24,
      hardMax: 24,
      unit: "st",
      animatable: false,
      doc: "帰還シマーのピッチシフト量（+12=天界オクターブ、+7=神秘5度、-12=深淵ダーク）",
    }),
    shimmer: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ピッチシフト帰還の割合（上げるほど上昇／下降の倍音雲が膨らむ）",
    }),
    size: p.number({
      default: 0.72,
      min: 0.2,
      max: 1.0,
      hardMin: 0.1,
      hardMax: 1.0,
      animatable: false,
      doc: "残響空間のサイズ感",
    }),
    damp: p.number({
      default: 0.3,
      min: 0,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.99,
      animatable: false,
      doc: "高域ダンピング（高いほど温かく、低いほど煌びやか）",
    }),
    modDepth: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "残響拡散モジュレーションの揺らぎ量",
    }),
    mix: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とシマー残響の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種（拡散ディレイ長とモジュレーション位相の決定性シード）",
    }),
  },
  example: {
    decay: 2.4,
    pitch: 12,
    shimmer: 0.6,
    size: 0.75,
    damp: 0.28,
    mix: 0.48,
    seed: 7,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const decay = clamp(ctx.number("decay").first(), 0.05, 30);
    const pitchSt = clamp(ctx.number("pitch").first(), -24, 24);
    const shimmerStream = ctx.number("shimmer");
    const size = clamp(ctx.number("size").first(), 0.1, 1.0);
    const damp = clamp(ctx.number("damp").first(), 0, 0.99);
    const modDepth = clamp(ctx.number("modDepth").first(), 0, 1);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 3307));

    // 4 チャンネル Hadamard FDN（互いに素な遅延時間）
    const baseMs = [29.3, 37.1, 43.7, 53.9];
    const scale = 0.55 + size * 0.95;
    const delays: Float64Array[] = [];
    const baseLens: number[] = [];
    const modRates: number[] = [];
    const modPhases: number[] = [];
    const writeIdxs = [0, 0, 0, 0];
    const lpStates = [0, 0, 0, 0];
    const hpStates = [0, 0, 0, 0];

    for (let ch = 0; ch < 4; ch++) {
      const dSamp = Math.max(64, Math.round(((baseMs[ch]! * scale) + rng.nextBipolar() * 2.1) * 0.001 * sr));
      baseLens.push(dSamp);
      delays.push(new Float64Array(dSamp + 128));
      modRates.push(0.28 + ch * 0.17 + rng.nextFloat() * 0.15);
      modPhases.push(rng.nextFloat() * Math.PI * 2);
    }

    const avgDelaySec = (baseLens[0]! + baseLens[1]! + baseLens[2]! + baseLens[3]!) / (4 * sr);
    // RT60 相当の帰還ゲイン（発散防止のため 0.965 上限）
    const fbGain = clamp(Math.pow(10, (-3 * avgDelaySec) / decay), 0.1, 0.965);
    const pitchRatio = Math.pow(2, pitchSt / 12);

    const dampCutoff = clamp(15000 * Math.pow(1 - damp * 0.92, 2.2), 450, sr * 0.42);
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * dampCutoff) / sr);
    const hpAlpha = 1 - Math.exp((-2 * Math.PI * 125) / sr);

    const shifterL = new DualHeadPitchShifter(sr);
    const shifterR = new DualHeadPitchShifter(sr);
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const modAmpSamp = modDepth * 0.0018 * sr;
    const tau = Math.PI * 2;

    const taps = [0, 0, 0, 0];

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const shimAmt = clamp(shimmerStream.at(i), 0, 1);
      const mix = clamp(mixStream.at(i), 0, 1);

      // 4 ライン読み出し（微小モジュレーション付き）
      for (let ch = 0; ch < 4; ch++) {
        const mod = modAmpSamp > 0 ? Math.sin(modPhases[ch]!) * modAmpSamp : 0;
        taps[ch] = readRingLin(delays[ch]!, writeIdxs[ch]!, baseLens[ch]! + mod);
        modPhases[ch] = modPhases[ch]! + (tau * modRates[ch]!) / sr;
        if (modPhases[ch]! >= tau) modPhases[ch] = modPhases[ch]! - tau;
      }

      const t0 = taps[0]!;
      const t1 = taps[1]!;
      const t2 = taps[2]!;
      const t3 = taps[3]!;

      // 正規直交 Hadamard 混合（エネルギー保存）
      const h0 = 0.5 * (t0 + t1 + t2 + t3);
      const h1 = 0.5 * (t0 - t1 + t2 - t3);
      const h2 = 0.5 * (t0 + t1 - t2 - t3);
      const h3 = 0.5 * (t0 - t1 - t2 + t3);

      // 帰還バス上でデュアルヘッド・ピッチシフトを実行
      const busL = 0.5 * (h0 + h2);
      const busR = 0.5 * (h1 + h3);
      const shiftedL = shifterL.process(busL, pitchRatio);
      const shiftedR = shifterR.process(busR, pitchRatio);

      // ピッチシフト成分と通常拡散成分をブレンド
      const sMix = shimAmt * 0.72;
      const keep = 1 - sMix * 0.45;
      const ret = [
        h0 * keep + shiftedL * sMix,
        h1 * keep + shiftedR * sMix,
        h2 * keep + shiftedL * sMix,
        h3 * keep + shiftedR * sMix,
      ];

      const inj = [inL * 0.5, inR * 0.5, inL * 0.5, inR * 0.5];

      for (let ch = 0; ch < 4; ch++) {
        // ダンピング LPF ＋ 低域濁り防止 HPF ＋ 安全ソフト飽和
        let x = ret[ch]! * fbGain;
        lpStates[ch] = lpStates[ch]! + lpAlpha * (x - lpStates[ch]!);
        x = lpStates[ch]!;
        hpStates[ch] = hpStates[ch]! + hpAlpha * (x - hpStates[ch]!);
        x = x - hpStates[ch]!;
        const toWrite = Math.tanh((inj[ch]! + x) * 0.92) / 0.92;
        const buf = delays[ch]!;
        buf[writeIdxs[ch]!] = toWrite;
        writeIdxs[ch] = (writeIdxs[ch]! + 1) % buf.length;
      }

      const wetL = dcL.processSample(0.62 * (t0 + t2) + 0.28 * (t1 - t3));
      const wetR = dcR.processSample(0.62 * (t1 + t3) + 0.28 * (t2 - t0));

      out.left[i] = inL * (1 - mix) + wetL * mix;
      out.right[i] = inR * (1 - mix) + wetR * mix;
    }

    return out;
  },
});
