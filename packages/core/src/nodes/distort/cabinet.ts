// distort.cabinet — アンプ／キャビネット／実機スピーカー物理再現（ギターキャビ・拡声器・ブラウン管・携帯機・インターホン・蓄音機）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface CabinetSpec {
  readonly hpHz: number;
  readonly lpHz: number;
  readonly p1Hz: number;
  readonly p1Q: number;
  readonly p1Db: number;
  readonly p2Hz: number;
  readonly p2Q: number;
  readonly p2Db: number;
  readonly boxDelayMs: number;
  readonly boxFb: number;
  readonly tubeBias: number;
}

const CABINET_SPECS: Readonly<Record<string, CabinetSpec>> = {
  guitar_cab: { hpHz: 85, lpHz: 4600, p1Hz: 145, p1Q: 1.5, p1Db: 4.5, p2Hz: 2400, p2Q: 1.8, p2Db: 5.5, boxDelayMs: 1.6, boxFb: 0.24, tubeBias: 0.12 },
  megaphone: { hpHz: 520, lpHz: 3400, p1Hz: 1150, p1Q: 2.8, p1Db: 9.0, p2Hz: 2550, p2Q: 3.4, p2Db: 7.5, boxDelayMs: 0.9, boxFb: 0.42, tubeBias: 0.26 },
  crt_tv: { hpHz: 190, lpHz: 5800, p1Hz: 460, p1Q: 2.1, p1Db: 5.5, p2Hz: 2900, p2Q: 2.4, p2Db: 4.0, boxDelayMs: 1.15, boxFb: 0.3, tubeBias: 0.1 },
  handheld: { hpHz: 440, lpHz: 5200, p1Hz: 1650, p1Q: 3.2, p1Db: 8.5, p2Hz: 3700, p2Q: 3.6, p2Db: 5.5, boxDelayMs: 0.55, boxFb: 0.34, tubeBias: 0.18 },
  intercom: { hpHz: 380, lpHz: 2900, p1Hz: 920, p1Q: 2.6, p1Db: 7.5, p2Hz: 2100, p2Q: 3.0, p2Db: 6.0, boxDelayMs: 0.85, boxFb: 0.38, tubeBias: 0.22 },
  phonograph: { hpHz: 320, lpHz: 2500, p1Hz: 740, p1Q: 3.4, p1Db: 9.5, p2Hz: 1750, p2Q: 3.8, p2Db: 6.5, boxDelayMs: 1.45, boxFb: 0.45, tubeBias: 0.16 },
};

export default defineNode({
  type: "distort.cabinet",
  summary: "真空管ドライブと実機スピーカーの箱鳴り・帯域特性を再現する（ギターキャビ・拡声器・ブラウン管・携帯機・インターホン・蓄音機）",
  inputs: {
    in: { doc: "スピーカー／アンプを通す入力音声" },
  },
  params: {
    model: p.enum({
      values: ["guitar_cab", "megaphone", "crt_tv", "handheld", "intercom", "phonograph"],
      default: "megaphone",
      doc: "実機モデル（guitar_cab=ギターアンプ, megaphone=拡声器, crt_tv=ブラウン管TV, handheld=携帯ゲーム機, intercom=館内放送/無線, phonograph=蓄音機）",
    }),
    drive: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "アンプ段の非対称オーバードライブ量",
    }),
    resonance: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "スピーカー筐体の箱鳴り・ホーン共鳴の強さ",
    }),
    brightness: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "マイク位置の明るさ（高いほどオンアクシスで鋭い高域）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とキャビネット音の混合比",
    }),
    outputGain: p.number({
      default: 0,
      min: -24,
      max: 12,
      hardMin: -48,
      hardMax: 24,
      unit: "dB",
      doc: "出力メイクアップゲイン",
    }),
  },
  example: {
    model: "megaphone",
    drive: 0.58,
    resonance: 0.72,
    brightness: 0.55,
    mix: 1,
    outputGain: -2,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const model = ctx.enum("model");
    const spec = CABINET_SPECS[model] ?? CABINET_SPECS.megaphone!;
    const driveStream = ctx.number("drive");
    const resAmt = clamp(ctx.number("resonance").first(), 0, 1.5);
    const bright = clamp(ctx.number("brightness").first(), 0, 1);
    const mixStream = ctx.number("mix");
    const outGainStream = ctx.number("outputGain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const hpL = new ZdfSvf();
    const hpR = new ZdfSvf();
    const lpL = new ZdfSvf();
    const lpR = new ZdfSvf();
    const p1L = new ZdfSvf();
    const p1R = new ZdfSvf();
    const p2L = new ZdfSvf();
    const p2R = new ZdfSvf();
    const dcL = new DcBlocker(sr, 24);
    const dcR = new DcBlocker(sr, 24);

    const lpHz = clamp(spec.lpHz * (0.65 + bright * 0.85), 800, nyquist);
    hpL.setParams("highpass", clamp(spec.hpHz, 30, nyquist * 0.4), 0.78, 0, sr);
    hpR.setParams("highpass", clamp(spec.hpHz, 30, nyquist * 0.4), 0.78, 0, sr);
    lpL.setParams("lowpass", lpHz, 0.78, 0, sr);
    lpR.setParams("lowpass", lpHz, 0.78, 0, sr);
    p1L.setParams("peak", clamp(spec.p1Hz, 80, nyquist), spec.p1Q, spec.p1Db * (0.4 + resAmt * 0.75), sr);
    p1R.setParams("peak", clamp(spec.p1Hz, 80, nyquist), spec.p1Q, spec.p1Db * (0.4 + resAmt * 0.75), sr);
    p2L.setParams("peak", clamp(spec.p2Hz, 120, nyquist), spec.p2Q, spec.p2Db * (0.4 + resAmt * 0.75), sr);
    p2R.setParams("peak", clamp(spec.p2Hz, 120, nyquist), spec.p2Q, spec.p2Db * (0.4 + resAmt * 0.75), sr);

    // 筐体内部の短距離反射コム
    const boxDelay = Math.max(4, Math.round((spec.boxDelayMs / 1000) * sr));
    const boxL = new Float64Array(boxDelay);
    const boxR = new Float64Array(boxDelay);
    const fb = clamp(spec.boxFb * resAmt, 0, 0.72);
    let boxIdx = 0;

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const drv = clamp(driveStream.at(i), 0, 1.5);
      const m = clamp(mixStream.at(i), 0, 1);
      const og = dbToGain(outGainStream.at(i));

      const preGain = 1 + drv * 6.5;
      const bias = spec.tubeBias * drv;
      const satL = Math.tanh(inL * preGain + bias) - Math.tanh(bias);
      const satR = Math.tanh(inR * preGain + bias) - Math.tanh(bias);

      const eqL = lpL.processSample(p2L.processSample(p1L.processSample(hpL.processSample(dcL.processSample(satL)))));
      const eqR = lpR.processSample(p2R.processSample(p1R.processSample(hpR.processSample(dcR.processSample(satR)))));

      const prevBoxL = boxL[boxIdx]!;
      const prevBoxR = boxR[boxIdx]!;
      const wetL = Math.tanh((eqL + prevBoxL * fb) * 0.85);
      const wetR = Math.tanh((eqR + prevBoxR * fb) * 0.85);
      boxL[boxIdx] = wetL;
      boxR[boxIdx] = wetR;
      boxIdx = (boxIdx + 1) % boxDelay;

      out.left[i] = (inL * (1 - m) + wetL * m) * og;
      out.right[i] = (inR * (1 - m) + wetR * m) * og;
    }

    return out;
  },
});
