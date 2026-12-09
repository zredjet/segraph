// pitch.resonator — ポリフォニック和音導波管レゾネーター（任意の風・石・声・ノイズを和音クリスタル／金属ハープへ共鳴変換）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

const CHORD_INTERVALS: Readonly<Record<string, readonly number[]>> = {
  major: [0, 4, 7, 12],
  minor: [0, 3, 7, 12],
  maj7: [0, 4, 7, 11, 12],
  min7: [0, 3, 7, 10, 12],
  sus4: [0, 5, 7, 12],
  dim: [0, 3, 6, 9, 12],
  fifth: [0, 7, 12, 19],
  pentatonic: [0, 2, 4, 7, 9, 12],
  octave: [0, 12, 24],
};

function readWaveguide(buf: Float64Array, writeIdx: number, delaySamp: number): number {
  const len = buf.length;
  const pos = ((writeIdx - delaySamp) % len + len) % len;
  const i0 = Math.floor(pos);
  const i1 = (i0 + 1) % len;
  const frac = pos - i0;
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

export default defineNode({
  type: "pitch.resonator",
  summary: "任意の入力音（風・打撃・声・ノイズ）を指定コードの共鳴弦バンクへ通し、神秘的な和音クリスタルや金属ハープへ変身させる",
  inputs: {
    in: { doc: "共鳴体を励振する入力音声" },
  },
  params: {
    chord: p.enum({
      values: ["major", "minor", "maj7", "min7", "sus4", "dim", "fifth", "pentatonic", "octave"],
      default: "maj7",
      doc: "共鳴和音タイプ（maj7=神秘的, min7=哀愁, sus4=浮遊感, dim=不穏・ホラー, fifth=壮大, pentatonic=東洋/幻想）",
    }),
    rootFreq: p.number({
      default: 261.63,
      min: 55,
      max: 1760,
      hardMin: 35,
      hardMax: 4000,
      unit: "Hz",
      curve: "exp",
      doc: "和音のルート周波数（アニメーションで共鳴コード全体が滑らかに上下する）",
    }),
    decay: p.number({
      default: 0.65,
      min: 0.05,
      max: 4.0,
      hardMin: 0.02,
      hardMax: 12.0,
      unit: "s",
      animatable: false,
      doc: "各共鳴弦の残響減衰時間（RT60 目安）",
    }),
    brightness: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "共鳴ループの明るさ（高いほど金属ハープ／ガラス、低いほど温かい木胴）",
    }),
    detune: p.number({
      default: 5,
      min: 0,
      max: 40,
      hardMin: 0,
      hardMax: 80,
      unit: "cents",
      animatable: false,
      doc: "和音各弦の微小デチューン幅（自然な広がりとコーラス感）",
    }),
    spread: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "和音ボイスの左右ステレオ配置の広さ",
    }),
    mix: p.number({
      default: 0.78,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と和音共鳴音の混合比",
    }),
  },
  example: {
    chord: "maj7",
    rootFreq: 293.66,
    decay: 0.85,
    brightness: 0.72,
    detune: 6,
    spread: 0.75,
    mix: 0.82,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const chord = ctx.enum("chord");
    const intervals = CHORD_INTERVALS[chord] ?? CHORD_INTERVALS.maj7!;
    const rootStream = ctx.number("rootFreq");
    const decaySec = Math.max(0.02, ctx.number("decay").first());
    const bright = clamp(ctx.number("brightness").first(), 0, 1);
    const detune = ctx.number("detune").first();
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const numStrings = intervals.length;
    const maxDelay = Math.ceil(sr / 28) + 16;
    const lines = Array.from({ length: numStrings }, () => new Float64Array(maxDelay));
    const dampLps = Array.from({ length: numStrings }, () => new ZdfSvf());
    const panL = new Float64Array(numStrings);
    const panR = new Float64Array(numStrings);
    const ratios = new Float64Array(numStrings);
    const writeIdxs = new Int32Array(numStrings);

    for (let s = 0; s < numStrings; s++) {
      const semi = intervals[s]!;
      const normPos = numStrings === 1 ? 0 : (s / (numStrings - 1)) * 2 - 1;
      const centsOff = normPos * detune;
      ratios[s] = Math.pow(2, (semi + centsOff / 100) / 12);
      const [gL, gR] = panGains(normPos * spread * 0.72);
      panL[s] = gL;
      panR[s] = gR;
    }

    const dcL = new DcBlocker(sr, 22);
    const dcR = new DcBlocker(sr, 22);
    const normVoice = 0.65 / Math.sqrt(numStrings);
    const updateStride = 16;

    const curDelays = new Float64Array(numStrings);
    const curFbs = new Float64Array(numStrings);

    for (let i = 0; i < total; i++) {
      const rootHz = clamp(rootStream.at(i), 35, 4000);
      if (i % updateStride === 0) {
        for (let s = 0; s < numStrings; s++) {
          const f = clamp(rootHz * ratios[s]!, 32, nyquist * 0.6);
          const delaySamp = clamp(sr / f, 4, maxDelay - 6);
          curDelays[s] = delaySamp;
          // RT60 = decaySec となる 1 周あたり減衰係数（発散防止のため上限 0.9965）
          const cyclesInDecay = Math.max(1, decaySec * f);
          curFbs[s] = clamp(Math.pow(0.001, 1 / cyclesInDecay), 0.25, 0.9965);
          const lpCut = clamp(f * (2.5 + bright * 14), 600, nyquist);
          dampLps[s]!.setParams("lowpass", lpCut, 0.707, 0, sr);
        }
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mono = 0.5 * (inL + inR);
      const m = clamp(mixStream.at(i), 0, 1);

      let sumL = 0;
      let sumR = 0;
      for (let s = 0; s < numStrings; s++) {
        const line = lines[s]!;
        const wIdx = writeIdxs[s]!;
        const delayed = readWaveguide(line, wIdx, curDelays[s]!);
        const damped = dampLps[s]!.processSample(delayed);
        const nextVal = Math.tanh((mono * 0.42 + damped * curFbs[s]!) * 1.05);
        line[wIdx] = nextVal;
        writeIdxs[s] = (wIdx + 1) % maxDelay;

        sumL += nextVal * panL[s]!;
        sumR += nextVal * panR[s]!;
      }

      const wetL = dcL.processSample(sumL * normVoice);
      const wetR = dcR.processSample(sumR * normVoice);
      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;
    }

    return out;
  },
});
