// space.plate — 4 段分散オールパス＋8 チャンネル Hadamard FDN によるスタジオ鋼板プレート・金箔プレート・スプリング・80s ゲート残響（loop: true シームレス対応）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function snapLoopHz(hz: number, duration: number, isLoop: boolean): number {
  if (!isLoop || duration <= 1e-6) return hz;
  return Math.max(1, Math.round(hz * duration)) / duration;
}

interface PlateSpec {
  readonly diffDelaysMs: readonly [number, number, number, number];
  readonly diffGains: readonly [number, number, number, number];
  readonly tankDelaysMs: readonly number[];
  readonly shelfHz: number;
  readonly shelfDb: number;
  readonly modDepthMs: number;
  readonly modRateHz: number;
  readonly springChirp: number; // >0 でスプリング特有の分散チャープ
  readonly gated: boolean;
  readonly wetScale: number;
}

const PLATE_SPECS: Readonly<Record<string, PlateSpec>> = {
  steel_plate: {
    diffDelaysMs: [4.3, 6.9, 11.4, 17.8],
    diffGains: [0.68, 0.65, 0.62, 0.58],
    tankDelaysMs: [29.3, 34.7, 41.9, 48.1, 55.7, 63.1, 71.3, 79.7],
    shelfHz: 3200,
    shelfDb: 2.2,
    modDepthMs: 0.55,
    modRateHz: 0.72,
    springChirp: 0,
    gated: false,
    wetScale: 0.85,
  },
  gold_foil: {
    diffDelaysMs: [3.1, 5.4, 9.2, 14.6],
    diffGains: [0.72, 0.68, 0.65, 0.62],
    tankDelaysMs: [24.1, 28.9, 35.3, 41.2, 47.9, 54.7, 61.9, 68.3],
    shelfHz: 2400,
    shelfDb: -1.4,
    modDepthMs: 0.82,
    modRateHz: 0.55,
    springChirp: 0,
    gated: false,
    wetScale: 0.88,
  },
  spring_tank: {
    diffDelaysMs: [1.4, 2.3, 3.7, 5.9],
    diffGains: [0.78, 0.76, 0.75, 0.73],
    tankDelaysMs: [38.7, 44.3, 52.1, 59.9, 67.3, 74.9, 83.1, 91.7],
    shelfHz: 1850,
    shelfDb: 3.0,
    modDepthMs: 0.35,
    modRateHz: 1.15,
    springChirp: 0.75,
    gated: false,
    wetScale: 0.92,
  },
  gated_80s: {
    diffDelaysMs: [3.9, 6.2, 10.7, 16.3],
    diffGains: [0.74, 0.72, 0.68, 0.64],
    tankDelaysMs: [26.7, 31.9, 37.3, 43.9, 50.3, 56.9, 64.1, 70.9],
    shelfHz: 2900,
    shelfDb: 2.6,
    modDepthMs: 0.45,
    modRateHz: 0.9,
    springChirp: 0,
    gated: true,
    wetScale: 1.02,
  },
};

// 8x8 正規化 Hadamard 変換（エネルギー保存・高速・安定）
function hadamard8InPlace(v: Float64Array): void {
  const s = 0.3535533905932738; // 1 / sqrt(8)
  const a0 = v[0]! + v[1]!;
  const a1 = v[0]! - v[1]!;
  const a2 = v[2]! + v[3]!;
  const a3 = v[2]! - v[3]!;
  const a4 = v[4]! + v[5]!;
  const a5 = v[4]! - v[5]!;
  const a6 = v[6]! + v[7]!;
  const a7 = v[6]! - v[7]!;

  const b0 = a0 + a2;
  const b1 = a1 + a3;
  const b2 = a0 - a2;
  const b3 = a1 - a3;
  const b4 = a4 + a6;
  const b5 = a5 + a7;
  const b6 = a4 - a6;
  const b7 = a5 - a7;

  v[0] = (b0 + b4) * s;
  v[1] = (b1 + b5) * s;
  v[2] = (b2 + b6) * s;
  v[3] = (b3 + b7) * s;
  v[4] = (b0 - b4) * s;
  v[5] = (b1 - b5) * s;
  v[6] = (b2 - b6) * s;
  v[7] = (b3 - b7) * s;
}

export default defineNode({
  type: "space.plate",
  summary: "鋼板プレート・金箔プレート・スプリングタンク・80s ゲート残響を高密度分散オールパスと Hadamard FDN で再現するスタジオ空間ノード（loop: true 自動シームレス）",
  inputs: {
    in: { doc: "入力信号" },
  },
  params: {
    model: p.enum({
      values: ["steel_plate", "gold_foil", "spring_tank", "gated_80s"],
      default: "steel_plate",
      aliases: ["preset"],
      doc: "プレート／タンク種類（steel_plate=EMT鋼板の艶と抜け, gold_foil=濃密ウォーム金箔, spring_tank=分散チャープのバネ残響, gated_80s=爆発的ゲートプレート）",
    }),
    decay: p.number({
      default: 1.4,
      min: 0.12,
      max: 6.0,
      hardMin: 0.05,
      hardMax: 12.0,
      unit: "s",
      animatable: false,
      doc: "残響時間 RT60（gated_80s ではゲート保持長の目安）",
    }),
    damp: p.number({
      default: 0.42,
      min: 0,
      max: 0.95,
      hardMin: 0,
      hardMax: 0.99,
      animatable: false,
      doc: "高域ダンピング（高いほど温かく暗い余韻）",
    }),
    predelay: p.number({
      default: 0.012,
      min: 0,
      max: 0.12,
      hardMin: 0,
      hardMax: 0.25,
      unit: "s",
      animatable: false,
      doc: "プリディレイ（原音のアタックを前に残す初動遅延）",
    }),
    dispersion: p.number({
      default: 0.72,
      min: 0.1,
      max: 1.0,
      hardMin: 0,
      hardMax: 1.0,
      animatable: false,
      doc: "初期拡散・分散オールパスの密度（spring_tank ではバネ特有のビヨヨン感）",
    }),
    lowCut: p.number({
      default: 160,
      min: 40,
      max: 800,
      hardMin: 20,
      hardMax: 2000,
      unit: "Hz",
      animatable: false,
      doc: "ウェット送り前のローカット周波数（低域の濁りを抑えて前に抜く）",
    }),
    width: p.number({
      default: 0.88,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "プレート残響のステレオ広がり",
    }),
    mix: p.number({ default: 0.35, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "ウェット混合比" }),
    seed: p.int({ default: 19, min: 0, max: 999999, doc: "乱数シード（微小遅延揺らぎ用）" }),
  },
  example: {
    in: "<入力ノード>",
    model: "steel_plate",
    decay: 1.25,
    damp: 0.38,
    predelay: 0.01,
    mix: 0.38,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const modelName = ctx.enum("model");
    const spec = PLATE_SPECS[modelName] ?? PLATE_SPECS.steel_plate!;
    const decay = clamp(ctx.number("decay").at(0), 0.05, 12.0);
    const damp = clamp(ctx.number("damp").at(0), 0, 0.99);
    const predelaySec = clamp(ctx.number("predelay").at(0), 0, 0.25);
    const dispersion = clamp(ctx.number("dispersion").at(0), 0, 1);
    const lowCutHz = clamp(ctx.number("lowCut").at(0), 20, 2000);
    const width = clamp(ctx.number("width").at(0), 0, 1);
    const seed = ctx.int("seed");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.46;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0x91a7e551));
    const tau = Math.PI * 2;

    // プリディレイ
    const preSamp = Math.max(1, Math.round(predelaySec * sr));
    const preBufL = new Float32Array(preSamp + 2);
    const preBufR = new Float32Array(preSamp + 2);
    let preIdx = 0;

    // 入力ローカット＆プレート固有トーンシェルフ
    const hpInL = new ZdfSvf();
    const hpInR = new ZdfSvf();
    const toneL = new ZdfSvf();
    const toneR = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    hpInL.setParams("highpass", clamp(lowCutHz, 20, nyquist * 0.5), 0.707, 0, sr);
    hpInR.setParams("highpass", clamp(lowCutHz, 20, nyquist * 0.5), 0.707, 0, sr);
    toneL.setParams("highshelf", clamp(spec.shelfHz, 400, nyquist * 0.8), 0.75, spec.shelfDb, sr);
    toneR.setParams("highshelf", clamp(spec.shelfHz, 400, nyquist * 0.8), 0.75, spec.shelfDb, sr);

    // 4 段カスケード分散オールパス（L/R 独立）
    const diffBufL: Float32Array[] = [];
    const diffBufR: Float32Array[] = [];
    const diffIdx = new Int32Array(4);
    const diffG = new Float64Array(4);
    for (let s = 0; s < 4; s++) {
      const lenL = Math.max(8, Math.round((spec.diffDelaysMs[s]! * 0.001) * sr));
      const lenR = Math.max(8, Math.round(((spec.diffDelaysMs[s]! * 1.07 + 0.3) * 0.001) * sr));
      diffBufL.push(new Float32Array(lenL));
      diffBufR.push(new Float32Array(lenR));
      diffG[s] = clamp(spec.diffGains[s]! * (0.35 + dispersion * 0.65), 0.05, 0.84);
    }

    // 8 チャンネル Hadamard FDN プレートタンク
    const tankLines: Float32Array[] = [];
    const tankBaseLen = new Float64Array(8);
    const tankWrite = new Int32Array(8);
    const tankGain = new Float64Array(8);
    const tankLp = new Float64Array(8);
    const tankModPh = new Float64Array(8);
    const tankModHz = new Float64Array(8);
    const modDepthSamp = (spec.modDepthMs * 0.001) * sr;

    // gated_80s では内部タンクは濃厚に伸ばし、出力ゲートで鋭く切る
    const effRt60 = spec.gated ? Math.max(1.4, decay * 2.2) : decay;

    for (let c = 0; c < 8; c++) {
      const jitter = 1 + (rng.nextFloat() - 0.5) * 0.025;
      const baseSamp = Math.max(32, Math.round(spec.tankDelaysMs[c]! * 0.001 * sr * jitter));
      const bufSize = baseSamp + Math.ceil(modDepthSamp) + 8;
      tankLines.push(new Float32Array(bufSize));
      tankBaseLen[c] = baseSamp;
      // RT60 から各遅延長に対応する正確な帰還ゲインを計算
      tankGain[c] = clamp(Math.pow(10, (-3 * (baseSamp / sr)) / Math.max(0.06, effRt60)), 0.15, 0.992);
      tankModPh[c] = rng.nextFloat() * tau;
      tankModHz[c] = snapLoopHz(spec.modRateHz * (0.85 + c * 0.06), dur, ctx.loop);
    }

    // スプリング残響用の追加分散オールパス（直列 2 段）
    const sprLen = Math.max(12, Math.round(0.0018 * sr));
    const sprBuf1 = new Float32Array(sprLen);
    const sprBuf2 = new Float32Array(sprLen + 5);
    let sprIdx1 = 0;
    let sprIdx2 = 0;

    const dampCoeff = clamp(0.08 + damp * 0.72, 0.05, 0.88);
    const fdnVec = new Float64Array(8);

    // gated_80s 用エンベロープゲート
    let inEnv = 0;
    let gateHoldSamp = 0;
    const gateHoldMax = Math.max(128, Math.round(clamp(decay * 0.35, 0.06, 0.65) * sr));
    let gateGain = 1;

    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mix = clamp(mixStream.at(i), 0, 1);

      // プリディレイ＋ローカット
      const fInL = hpInL.processSample(inL);
      const fInR = hpInR.processSample(inR);
      const pOutL = preBufL[preIdx]!;
      const pOutR = preBufR[preIdx]!;
      preBufL[preIdx] = fInL;
      preBufR[preIdx] = fInR;
      preIdx = (preIdx + 1) % preSamp;

      // 4 段分散オールパス通過
      let dL = pOutL;
      let dR = pOutR;
      for (let s = 0; s < 4; s++) {
        const gAp = diffG[s]!;
        const bL = diffBufL[s]!;
        const bR = diffBufR[s]!;
        const iL = diffIdx[s]! % bL.length;
        const iR = diffIdx[s]! % bR.length;
        const zL = bL[iL]!;
        const zR = bR[iR]!;
        const wL = dL + zL * gAp;
        const wR = dR + zR * gAp;
        bL[iL] = wL;
        bR[iR] = wR;
        dL = zL - wL * gAp;
        dR = zR - wR * gAp;
        diffIdx[s] = diffIdx[s]! + 1;
      }

      // スプリング特有の分散チャープ
      if (spec.springChirp > 0) {
        const sg = 0.68 * spec.springChirp;
        const z1 = sprBuf1[sprIdx1]!;
        const w1 = dL + z1 * sg;
        sprBuf1[sprIdx1] = w1;
        dL = z1 - w1 * sg;
        sprIdx1 = (sprIdx1 + 1) % sprBuf1.length;

        const z2 = sprBuf2[sprIdx2]!;
        const w2 = dR + z2 * sg;
        sprBuf2[sprIdx2] = w2;
        dR = z2 - w2 * sg;
        sprIdx2 = (sprIdx2 + 1) % sprBuf2.length;
      }

      // 8 チャンネル FDN 読み出し＋高域ダンピング
      for (let c = 0; c < 8; c++) {
        const line = tankLines[c]!;
        const len = line.length;
        const mod = Math.sin(t * tankModHz[c]! * tau + tankModPh[c]!) * modDepthSamp;
        let rPos = tankWrite[c]! - (tankBaseLen[c]! + mod);
        while (rPos < 0) rPos += len;
        const r0 = Math.floor(rPos) % len;
        const r1 = (r0 + 1) % len;
        const frac = rPos - Math.floor(rPos);
        const raw = line[r0]! * (1 - frac) + line[r1]! * frac;
        tankLp[c] = tankLp[c]! * dampCoeff + raw * (1 - dampCoeff);
        fdnVec[c] = tankLp[c]! * tankGain[c]!;
      }

      hadamard8InPlace(fdnVec);

      // 入力注入＆書き戻し
      const injL = dL * 0.38;
      const injR = dR * 0.38;
      for (let c = 0; c < 8; c++) {
        const line = tankLines[c]!;
        const wi = tankWrite[c]!;
        const inj = c % 2 === 0 ? injL : injR;
        line[wi] = Math.tanh(fdnVec[c]! + inj);
        tankWrite[c] = (wi + 1) % line.length;
      }

      // 8 チャンネルからステレオ合成（同相和＋ワイド差分）
      let wetL = (fdnVec[0]! + fdnVec[2]! - fdnVec[4]! + fdnVec[6]!) * 0.45;
      let wetR = (fdnVec[1]! - fdnVec[3]! + fdnVec[5]! + fdnVec[7]!) * 0.45;

      // ステレオ幅調整（MonoLoss 保護）
      const mid = (wetL + wetR) * 0.5;
      const side = (wetL - wetR) * 0.5 * width;
      wetL = toneL.processSample(mid + side) * spec.wetScale;
      wetR = toneR.processSample(mid - side) * spec.wetScale;

      if (spec.gated) {
        const lvl = Math.max(Math.abs(inL), Math.abs(inR));
        inEnv = lvl > inEnv ? inEnv * 0.6 + lvl * 0.4 : inEnv * 0.996;
        if (inEnv > 0.035) {
          gateHoldSamp = gateHoldMax;
        } else if (gateHoldSamp > 0) {
          gateHoldSamp--;
        }
        const targetG = gateHoldSamp > 0 ? 1 : 0;
        const slew = targetG > gateGain ? 0.08 : 0.0028;
        gateGain += (targetG - gateGain) * slew;
        wetL *= gateGain;
        wetR *= gateGain;
      }

      const dryG = Math.cos(mix * Math.PI * 0.5);
      const wetG = Math.sin(mix * Math.PI * 0.5);
      out.left[i] = dcL.processSample(inL * dryG + wetL * wetG);
      out.right[i] = dcR.processSample(inR * dryG + wetR * wetG);
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.09), Math.floor(nCycle * 0.2));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      const cycleStart = total - nCycle;
      if (xfade > 8 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = k / (xfade - 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
        const bridge = 16;
        const targetL = out.left[cycleStart]!;
        const targetR = out.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          out.left[di] = out.left[di]! * (1 - u) + targetL * u;
          out.right[di] = out.right[di]! * (1 - u) + targetR * u;
        }
      }
    }

    return out;
  },
});
