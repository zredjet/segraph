// osc.resynth — Serum 流 Audio → Wavetable FFT 再合成発振器（任意音声を複数フレーム波形テーブル化してスキャン・ワープ・ピッチ操作）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { fftInPlace, hannWindow } from "../../dsp/fft";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";
import { WAVETABLE_WARP_MODES, applyWavetablePhaseWarp, type WavetableWarpMode } from "./wavetable";

const FFT_SIZE = 1024;
const TABLE_SIZE = 512;
const MAX_HARMONICS = 48;

function extractWavetableFromAudio(
  left: Float64Array,
  right: Float64Array,
  frameCount: number,
  bright: number,
  phaseMode: string,
  seed: number,
): Float64Array[] {
  const n = left.length;
  const win = hannWindow(FFT_SIZE);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const prng = new Prng(seedMix(seed, 0x52455359));
  const tau = Math.PI * 2;

  const rawFrames: (Float64Array | null)[] = new Array(frameCount).fill(null);

  for (let f = 0; f < frameCount; f++) {
    const frac = frameCount === 1 ? 0.5 : f / (frameCount - 1);
    const center = Math.floor(frac * Math.max(1, n - 1));
    const start = center - (FFT_SIZE >> 1);
    let energy = 0;

    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = start + i;
      const sample = idx >= 0 && idx < n ? 0.5 * (left[idx]! + right[idx]!) : 0;
      const wSample = sample * win[i]!;
      re[i] = wSample;
      im[i] = 0;
      energy += wSample * wSample;
    }

    if (energy < 1e-10) {
      rawFrames[f] = null;
      continue;
    }

    fftInPlace(re, im);

    // 入力スペクトルの各帯域を 1..MAX_HARMONICS 倍音に圧縮マッピング（フォーリー／打撃も豊かなテーブル化）
    const mags = new Float64Array(MAX_HARMONICS);
    const phs = new Float64Array(MAX_HARMONICS);
    let maxMag = 1e-12;

    for (let h = 1; h <= MAX_HARMONICS; h++) {
      // 低次ほど狭く・高次ほど広い帯域を平均して滑らかなスペクトル輪郭を抽出
      const binLo = Math.max(1, Math.floor(Math.pow(h, 1.38)));
      const binHi = Math.min((FFT_SIZE >> 1) - 1, Math.max(binLo + 1, Math.floor(Math.pow(h + 1, 1.38))));
      let sumMag = 0;
      let bestBin = binLo;
      let bestM = -1;
      for (let b = binLo; b <= binHi; b++) {
        const m = Math.hypot(re[b]!, im[b]!);
        sumMag += m;
        if (m > bestM) {
          bestM = m;
          bestBin = b;
        }
      }
      const avgMag = sumMag / Math.max(1, binHi - binLo + 1);
      // bright パラメータで高次倍音傾きを調整（-1=暗く, 0=原音忠実, +1=煌めき強調）
      const tilt = Math.pow(h, bright * 0.45) / Math.pow(h, 0.25);
      const val = avgMag * tilt;
      mags[h - 1] = val;
      if (val > maxMag) maxMag = val;

      if (phaseMode === "preserve") {
        phs[h - 1] = Math.atan2(im[bestBin]!, re[bestBin]!);
      } else if (phaseMode === "random") {
        phs[h - 1] = prng.nextFloat() * tau;
      } else if (phaseMode === "min") {
        // 最小位相風の滑らかな分散（ピーク係数を下げて分厚く鳴る）
        phs[h - 1] = h * h * 0.085;
      } else {
        phs[h - 1] = 0;
      }
    }

    const table = new Float64Array(TABLE_SIZE);
    let peak = 0;
    for (let i = 0; i < TABLE_SIZE; i++) {
      const ph = (i / TABLE_SIZE) * tau;
      let y = 0;
      for (let h = 1; h <= MAX_HARMONICS; h++) {
        const a = mags[h - 1]! / maxMag;
        if (a < 0.002) continue;
        const roll = Math.cos((Math.PI * 0.5 * (h - 1)) / MAX_HARMONICS);
        y += Math.sin(ph * h + phs[h - 1]!) * a * roll;
      }
      table[i] = y;
      const ay = Math.abs(y);
      if (ay > peak) peak = ay;
    }

    const inv = peak > 1e-9 ? 0.95 / peak : 1;
    for (let i = 0; i < TABLE_SIZE; i++) table[i] = table[i]! * inv;
    rawFrames[f] = table;
  }

  // 無音フレームは最寄りの有効フレームで補完（全フレーム無音なら基本正弦波）
  const fallback = new Float64Array(TABLE_SIZE);
  for (let i = 0; i < TABLE_SIZE; i++) fallback[i] = Math.sin((i / TABLE_SIZE) * tau) * 0.95;

  const frames: Float64Array[] = [];
  for (let f = 0; f < frameCount; f++) {
    if (rawFrames[f]) {
      frames.push(rawFrames[f]!);
      continue;
    }
    let found: Float64Array | null = null;
    for (let d = 1; d < frameCount; d++) {
      if (f - d >= 0 && rawFrames[f - d]) {
        found = rawFrames[f - d]!;
        break;
      }
      if (f + d < frameCount && rawFrames[f + d]) {
        found = rawFrames[f + d]!;
        break;
      }
    }
    frames.push(found ?? fallback);
  }
  return frames;
}

function readTable(table: Float64Array, phase01: number): number {
  const pos = (phase01 - Math.floor(phase01)) * TABLE_SIZE;
  const i0 = Math.floor(pos) & (TABLE_SIZE - 1);
  const i1 = (i0 + 1) & (TABLE_SIZE - 1);
  const frac = pos - Math.floor(pos);
  return table[i0]! + (table[i1]! - table[i0]!) * frac;
}

export default defineNode({
  type: "osc.resynth",
  summary:
    "Serum の Audio→Wavetable 再合成ノード。任意の入力音（WAV・剣戟・声・物理モデル）を FFT 解析して複数フレームのウェーブテーブル化し、任意ピッチ・スキャン位置・ワープ・ユニゾンで演奏する",
  inputs: {
    in: { doc: "ウェーブテーブル化する元音声（audio.load / phys.* / noise.* など任意ノード）" },
    fmIn: { optional: true, doc: "オーディオレート FM/AM/RM 変調用の外部入力（任意）" },
  },
  params: {
    freq: p.number({
      default: 140,
      min: 20,
      max: 6000,
      hardMin: 10,
      hardMax: 14000,
      unit: "Hz",
      curve: "exp",
      doc: "再合成ピッチ周波数（アニメーションで任意のスイープ／ドロップ可能）",
    }),
    pos: p.number({
      default: 0.3,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "抽出した波形テーブルの走査位置（0=先頭〜1=末尾。フリーズ・逆走査・LFO 変調が可能）",
    }),
    frames: p.int({
      default: 12,
      min: 4,
      max: 32,
      hardMin: 2,
      hardMax: 64,
      doc: "元音声から FFT 抽出するウェーブテーブルのフレーム数",
    }),
    bright: p.number({
      default: 0.15,
      min: -1,
      max: 1,
      hardMin: -1.5,
      hardMax: 1.5,
      animatable: false,
      doc: "再合成時の高次倍音傾き（正で鋭く金属的、負で太く丸い）",
    }),
    phaseMode: p.enum({
      values: ["min", "zero", "preserve", "random"],
      default: "min",
      doc: "倍音位相モード（min=分厚い最小位相風, zero=鋭いアタック, preserve=原音位相保持, random=幻想的パッド）",
    }),
    warpMode: p.enum({
      values: WAVETABLE_WARP_MODES,
      default: "asym",
      doc: "再合成テーブルへの Serum 流 10 種位相ワープ方式",
    }),
    warp: p.number({
      default: 0,
      min: -0.85,
      max: 0.85,
      hardMin: -0.95,
      hardMax: 0.95,
      doc: "ワープ変形強度",
    }),
    fmAmount: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      doc: "fmIn 入力からのオーディオレート FM 深度",
    }),
    unison: p.int({
      default: 3,
      min: 1,
      max: 7,
      hardMin: 1,
      hardMax: 7,
      doc: "ユニゾン重ねボイス数",
    }),
    detune: p.number({
      default: 14,
      min: 0,
      max: 80,
      hardMin: 0,
      hardMax: 150,
      unit: "cents",
      doc: "ユニゾンデチューン幅",
    }),
    spread: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ユニゾンのステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "位相の乱数種",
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
    freq: { from: 260, to: 85, start: 0, end: 0.5, ease: "outExpo", curve: "exp" },
    pos: { from: 0.05, to: 0.95, start: 0, end: 0.5, ease: "inOutQuad" },
    frames: 12,
    bright: 0.25,
    warpMode: "bend",
    warp: 0.35,
    unison: 3,
    detune: 16,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const fmBuf = ctx.inputs.fmIn;
    const freqStream = ctx.number("freq");
    const posStream = ctx.number("pos");
    const frameCount = ctx.int("frames");
    const bright = clamp(ctx.number("bright").first(), -1.5, 1.5);
    const phaseMode = ctx.enum("phaseMode");
    const warpMode = ctx.enum("warpMode") as WavetableWarpMode;
    const warpStream = ctx.number("warp");
    const fmAmountStream = ctx.number("fmAmount");
    const unison = ctx.int("unison");
    const detuneStream = ctx.number("detune");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const tables = extractWavetableFromAudio(src.left, src.right, frameCount, bright, phaseMode, seed);
    const prng = new Prng(seedMix(seed, 0x52455302));

    const phases = new Float64Array(unison);
    const voiceOffsets = new Float64Array(unison);
    const panL = new Float64Array(unison);
    const panR = new Float64Array(unison);

    for (let v = 0; v < unison; v++) {
      phases[v] = v === 0 ? 0 : prng.nextFloat();
      const norm = unison === 1 ? 0 : (v / (unison - 1)) * 2 - 1;
      voiceOffsets[v] = norm;
      const [gL, gR] = panGains(norm * spread);
      panL[v] = gL;
      panR[v] = gR;
    }

    const normGain = 1 / Math.sqrt(unison);
    const snapLoopHz = ctx.loop && freqStream.isConstant && detuneStream.isConstant;
    const loopVoiceHz = new Float64Array(unison);
    if (snapLoopHz) {
      const baseConst = clamp(freqStream.first(), 10, sr * 0.45);
      const detConst = Math.max(0, detuneStream.first());
      for (let v = 0; v < unison; v++) {
        const rawHz = clamp(baseConst * Math.pow(2, (voiceOffsets[v]! * detConst) / 1200), 5, sr * 0.48);
        loopVoiceHz[v] = Math.max(1, Math.round(rawHz * ctx.duration)) / Math.max(1e-6, ctx.duration);
      }
    }

    for (let i = 0; i < total; i++) {
      const baseHz = clamp(freqStream.at(i), 10, sr * 0.45);
      const pos = clamp(posStream.at(i), 0, 1);
      const warp = clamp(warpStream.at(i), -0.95, 0.95);
      const detune = Math.max(0, detuneStream.at(i));
      const g = dbToGain(gainStream.at(i)) * normGain;
      const fmSig = fmBuf ? 0.5 * (fmBuf.left[i]! + fmBuf.right[i]!) : 0;
      const extraFm = fmBuf ? clamp(fmAmountStream.at(i), 0, 8) : 0;

      const fPos = pos * (tables.length - 1);
      const f0 = Math.min(tables.length - 1, Math.floor(fPos));
      const f1 = Math.min(tables.length - 1, f0 + 1);
      const fFrac = fPos - f0;
      const tbl0 = tables[f0]!;
      const tbl1 = tables[f1]!;

      let sumL = 0;
      let sumR = 0;
      for (let v = 0; v < unison; v++) {
        const pRaw = phases[v]!;
        const pMod = extraFm > 0 ? pRaw + fmSig * extraFm * 0.5 : pRaw;
        const pIn = pMod - Math.floor(pMod);
        const wRes = applyWavetablePhaseWarp(pIn, warpMode, warp, fmSig);
        const s0 = readTable(tbl0, wRes.phase);
        const s1 = readTable(tbl1, wRes.phase);
        const sample = (s0 + (s1 - s0) * fFrac) * wRes.envMult * wRes.postAm * wRes.postRm;
        sumL += sample * panL[v]!;
        sumR += sample * panR[v]!;

        const hz = snapLoopHz
          ? loopVoiceHz[v]!
          : clamp(baseHz * Math.pow(2, (voiceOffsets[v]! * detune) / 1200), 5, sr * 0.48);
        let nextP = pRaw + hz / sr;
        if (nextP >= 1) nextP -= Math.floor(nextP);
        phases[v] = nextP;
      }

      out.left[i] = sumL * g;
      out.right[i] = sumR * g;
    }

    return out;
  },
});
