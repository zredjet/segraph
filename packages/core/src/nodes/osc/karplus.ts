// osc.karplus — Serum 2 / Pigments / Rings 流シンセ・ウェーブガイド物理モデリング発振器
// （内蔵 6 励振器＋外部 exciteIn＋剛性 dispersion stiffness＋連続サステイン＋ループ対応）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export const KARPLUS_EXCITERS = [
  "pick_burst",
  "mallet_felt",
  "bow_fric",
  "plasma_arc",
  "glass_tap",
  "noise_breath",
] as const;

export type KarplusExciter = (typeof KARPLUS_EXCITERS)[number];

class WaveguideVoice {
  private readonly buf: Float64Array;
  private wIdx = 0;
  private lpState = 0;
  private ap1X = 0;
  private ap1Y = 0;
  private ap2X = 0;
  private ap2Y = 0;
  private readonly dc: DcBlocker;

  constructor(sr: number) {
    // 最小 20Hz まで保持できる遅延バッファ
    const maxLen = Math.ceil(sr / 18) + 32;
    this.buf = new Float64Array(maxLen);
    this.dc = new DcBlocker(sr, 22);
  }

  processSample(
    excite: number,
    hz: number,
    damping: number,
    brightness: number,
    stiffness: number,
    position: number,
    sr: number,
  ): number {
    const len = this.buf.length;
    const delaySamp = clamp(sr / clamp(hz, 20, sr * 0.42) - 0.5, 2, len - 4);

    // 1. 遅延線から線形補間読み出し
    let rPos = this.wIdx - delaySamp;
    if (rPos < 0) rPos += len;
    const i0 = Math.floor(rPos) % len;
    const i1 = (i0 + 1) % len;
    const frac = rPos - Math.floor(rPos);
    const delayed = this.buf[i0]! + (this.buf[i1]! - this.buf[i0]!) * frac;

    // 2. 弾き位置コム（弦のピックアップ／撥弦位置の倍音キャラクター）
    const pickDelay = clamp(delaySamp * clamp(position, 0.05, 0.5), 1, len - 4);
    let pPos = this.wIdx - pickDelay;
    if (pPos < 0) pPos += len;
    const p0 = Math.floor(pPos) % len;
    const p1 = (p0 + 1) % len;
    const pFrac = pPos - Math.floor(pPos);
    const pickTap = this.buf[p0]! + (this.buf[p1]! - this.buf[p0]!) * pFrac;

    // 3. ループ内ローパス減衰（brightness が高いほど高域が残る）
    const lpCoeff = clamp(0.12 + brightness * 0.82, 0.08, 0.96);
    this.lpState += (delayed - this.lpState) * lpCoeff;

    // 4. 2 段オールパス分散フィルタ（stiffness: 0=弦 → 1=金属棒・結晶・ピアノ剛性）
    let disp = this.lpState;
    if (stiffness > 0.005) {
      const a = clamp(stiffness * 0.72, 0, 0.76);
      const y1 = a * (disp - this.ap1Y) + this.ap1X;
      this.ap1X = disp;
      this.ap1Y = y1;
      const y2 = a * (y1 - this.ap2Y) + this.ap2X;
      this.ap2X = y1;
      this.ap2Y = y2;
      disp = y2;
    }

    // 5. フィードバック減衰係数（damping が低いほど長く響く）
    const fb = clamp(0.997 - damping * 0.085, 0.86, 0.9975);
    const nextIn = Math.tanh((excite + this.dc.processSample(disp) * fb) * 1.05);
    this.buf[this.wIdx] = nextIn;
    this.wIdx = (this.wIdx + 1) % len;

    return clamp((delayed - pickTap * 0.42) * 1.15, -2, 2);
  }
}

export default defineNode({
  type: "osc.karplus",
  summary:
    "Serum 2 / Pigments / Rings 流のシンセ・ウェーブガイド物理発振器。内蔵 6 励振器または外部 exciteIn で弦・金属棒・結晶管を鳴らし、stiffness（剛性分散）と sustain（弓引き／連続励振）を自在に操る",
  inputs: {
    exciteIn: { optional: true, doc: "共鳴弦／金属管を励振する外部音声入力（noise.synth や osc.* 接続でハイブリッド合成）" },
  },
  params: {
    exciter: p.enum({
      values: KARPLUS_EXCITERS,
      default: "pick_burst",
      doc: "内蔵励振器（pick_burst/mallet_felt/bow_fric/plasma_arc/glass_tap/noise_breath）",
    }),
    freq: p.number({
      default: 220,
      min: 30,
      max: 3000,
      hardMin: 20,
      hardMax: 6000,
      unit: "Hz",
      curve: "exp",
      doc: "共鳴基本ピッチ",
    }),
    sustain: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "連続励振エネルギー（0=単発撥弦・打撃、高いほど弓引き／エネルギー持続共鳴）",
    }),
    damping: p.number({
      default: 0.24,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "共鳴の減衰の速さ（低いほど長い余韻）",
    }),
    brightness: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "高域倍音の明るさ（低いほど木・ナイロン、高いほど金属・ガラス）",
    }),
    stiffness: p.number({
      default: 0.22,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "オールパス剛性分散（0=純粋な弦、1=硬質金属バー・結晶棒の非調和な響き）",
    }),
    position: p.number({
      default: 0.24,
      min: 0.05,
      max: 0.5,
      hardMin: 0.04,
      hardMax: 0.5,
      doc: "励振／ピックアップ位置（端に近いほど鋭く、中央ほど丸く中空）",
    }),
    unison: p.int({
      default: 3,
      min: 1,
      max: 5,
      hardMin: 1,
      hardMax: 5,
      doc: "共鳴弦ボイス数（1〜5 弦）",
    }),
    detune: p.number({
      default: 9,
      min: 0,
      max: 60,
      hardMin: 0,
      hardMax: 120,
      unit: "cents",
      doc: "複数弦のデチューン幅",
    }),
    stereo: p.number({
      default: 0.62,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ定位広がり",
    }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "乱数種" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    exciter: "glass_tap",
    freq: 330,
    sustain: 0.2,
    damping: 0.18,
    brightness: 0.82,
    stiffness: 0.45,
    unison: 3,
    detune: 10,
  },
  process(ctx) {
    const exciter = ctx.enum("exciter") as KarplusExciter;
    const freqStream = ctx.number("freq");
    const sustainStream = ctx.number("sustain");
    const dampingStream = ctx.number("damping");
    const brightStream = ctx.number("brightness");
    const stiffStream = ctx.number("stiffness");
    const posStream = ctx.number("position");
    const unison = ctx.int("unison");
    const detuneStream = ctx.number("detune");
    const stereo = clamp(ctx.number("stereo").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const extBuf = ctx.inputs.exciteIn;

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const nCycle = ctx.numSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x4b415250));

    // loop=true 用の周期励振ノイズテーブル
    const loopNoise = ctx.loop ? new Float64Array(nCycle) : null;
    if (loopNoise) {
      for (let i = 0; i < nCycle; i++) loopNoise[i] = prng.nextBipolar();
    }

    const voices: WaveguideVoice[] = [];
    const voiceNorm = new Float64Array(unison);
    const panL = new Float64Array(unison);
    const panR = new Float64Array(unison);
    for (let v = 0; v < unison; v++) {
      voices.push(new WaveguideVoice(sr));
      const norm = unison === 1 ? 0 : (v / (unison - 1)) * 2 - 1;
      voiceNorm[v] = norm;
      const [gL, gR] = panGains(norm * stereo);
      panL[v] = gL;
      panR[v] = gR;
    }

    const excFlt = new ZdfSvf();
    const normGain = 0.76 / Math.sqrt(unison);

    const stepVoiceSample = (sampleIdx: number, rawN: number, effSustain: number): [number, number] => {
      const iClamped = Math.min(total - 1, Math.max(0, sampleIdx));
      const s = ctx.loop ? (sampleIdx % nCycle) / sr : sampleIdx / sr;
      const baseHz = clamp(freqStream.at(iClamped), 20, sr * 0.4);
      const damping = clamp(dampingStream.at(iClamped), 0, 1);
      const brightness = clamp(brightStream.at(iClamped), 0, 1);
      const stiffness = clamp(stiffStream.at(iClamped), 0, 1);
      const position = clamp(posStream.at(iClamped), 0.04, 0.5);
      const detune = Math.max(0, detuneStream.at(iClamped));
      const g = dbToGain(gainStream.at(iClamped)) * normGain;

      let exc = 0;
      if (extBuf) {
        exc = 0.5 * (extBuf.left[iClamped]! + extBuf.right[iClamped]!) * (0.65 + effSustain * 0.6);
      } else {
        switch (exciter) {
          case "pick_burst": {
            const burst = ctx.loop ? 0 : Math.exp(-s / 0.0045);
            excFlt.setParams("bandpass", clamp(baseHz * 5.5, 400, sr * 0.42), 1.4, 0, sr);
            exc = excFlt.processSample(rawN) * (burst * 1.45 + effSustain * 0.14);
            break;
          }
          case "mallet_felt": {
            const burst = ctx.loop ? 0 : Math.exp(-s / 0.011);
            excFlt.setParams("lowpass", clamp(baseHz * 2.8, 200, 4000), 0.9, 0, sr);
            exc = excFlt.processSample(rawN) * (burst * 1.65 + effSustain * 0.16);
            break;
          }
          case "bow_fric": {
            const ramp = ctx.loop ? 1 : clamp(s / 0.03, 0, 1);
            excFlt.setParams("bandpass", clamp(baseHz * 3.2, 300, sr * 0.4), 2.8, 0, sr);
            exc = excFlt.processSample(rawN) * ramp * (0.14 + effSustain * 0.26);
            break;
          }
          case "plasma_arc": {
            const spark = Math.abs(rawN) > 0.86 ? rawN * 1.9 : rawN * 0.25;
            const burst = ctx.loop ? 0.18 : Math.exp(-s / 0.016) * 1.2 + effSustain * 0.18;
            excFlt.setParams("highpass", clamp(baseHz * 2.2, 300, 6000), 1.2, 0, sr);
            exc = excFlt.processSample(spark) * burst;
            break;
          }
          case "glass_tap": {
            const burst = ctx.loop ? 0 : Math.exp(-s / 0.0022);
            excFlt.setParams("bandpass", clamp(baseHz * 8.5, 900, sr * 0.43), 4.2, 0, sr);
            exc = (excFlt.processSample(rawN) * 1.5 + rawN * 0.35) * (burst * 1.35 + effSustain * 0.12);
            break;
          }
          case "noise_breath": {
            excFlt.setParams("bandpass", clamp(baseHz * 2.4, 250, 5000), 1.8, 0, sr);
            const env = ctx.loop ? 1 : Math.exp(-s / 0.08) * 0.7 + 0.3;
            const shaped = excFlt.processSample(rawN);
            exc = (ctx.loop ? Math.tanh(shaped * 2.6) * 0.52 : shaped) * (0.12 + effSustain * 0.24) * env;
            break;
          }
        }
      }

      // 連続ループ励振では弦自身の非線形摩擦（弓/息の自己安定化）により 20ms 単位の急激な音量落ちを抑える
      if (ctx.loop && !extBuf) {
        exc = Math.tanh(exc * 3.2) * 0.22;
      }

      let sumL = 0;
      let sumR = 0;
      for (let v = 0; v < unison; v++) {
        const rawVHz = baseHz * Math.pow(2, (voiceNorm[v]! * detune) / 1200);
        const vHz = ctx.loop ? Math.max(20, Math.round(rawVHz * ctx.duration) / Math.max(1e-6, ctx.duration)) : rawVHz;
        const vExc = ctx.loop && loopNoise && !extBuf ? Math.tanh((exc + loopNoise[(sampleIdx + v * 7919) % nCycle]! * 0.16) * 2.2) * 0.32 : exc;
        const y = voices[v]!.processSample(vExc, vHz, damping, brightness, stiffness, position, sr);
        sumL += y * panL[v]!;
        sumR += y * panR[v]!;
      }

      return [clamp(sumL * g, -2.5, 2.5), clamp(sumR * g, -2.5, 2.5)];
    };

    if (ctx.loop) {
      // ループ時：定常ウォームアップ後、1 周期＋オーバーラップ尾部を等パワー・クロスフェードラップし継ぎ目段差ゼロを保証
      const xfLen = Math.min(Math.round(sr * 0.12), Math.floor(nCycle / 4));
      const warmLen = Math.min(nCycle, Math.round(sr * 0.45));
      for (let i = 0; i < warmLen; i++) {
        const sus = Math.max(0.35, clamp(sustainStream.at(i % nCycle), 0, 1));
        stepVoiceSample(i % nCycle, loopNoise![i % nCycle]!, sus);
      }

      const rawL = new Float64Array(nCycle + xfLen);
      const rawR = new Float64Array(nCycle + xfLen);
      for (let i = 0; i < nCycle + xfLen; i++) {
        const ci = i % nCycle;
        const sus = Math.max(0.35, clamp(sustainStream.at(ci), 0, 1));
        const [l, r] = stepVoiceSample(ci, loopNoise![ci]!, sus);
        rawL[i] = l;
        rawR[i] = r;
      }

      // [0..xfLen) に尾部 [nCycle..nCycle+xfLen) を等パワー合成（i=0 は raw[nCycle] と完全連続）
      for (let i = 0; i < xfLen; i++) {
        const u = i / Math.max(1, xfLen - 1);
        const wHead = Math.sin(u * Math.PI * 0.5);
        const wTail = Math.cos(u * Math.PI * 0.5);
        rawL[i] = rawL[i]! * wHead + rawL[nCycle + i]! * wTail;
        rawR[i] = rawR[i]! * wHead + rawR[nCycle + i]! * wTail;
      }

      for (let i = 0; i < total; i++) {
        const ci = i % nCycle;
        out.left[i] = rawL[ci]!;
        out.right[i] = rawR[ci]!;
      }
      return out;
    }

    for (let i = 0; i < total; i++) {
      const sus = clamp(sustainStream.at(i), 0, 1);
      const [l, r] = stepVoiceSample(i, prng.nextBipolar(), sus);
      out.left[i] = l;
      out.right[i] = r;
    }

    return out;
  },
});
