// filter.tilt — 動的スペクトル・ティルト＆中域バイト・空気感コントゥア（位相を乱さず全体の重心・砂利のザリッ中域・高域空気感を直感彫刻）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.tilt",
  summary: "全体の明暗傾き（tiltDb）・中域の噛み込み芯（biteDb）・超高域の空気感（airDb）を動的に彫刻するスペクトル・コントゥアフィルタ",
  inputs: {
    in: { doc: "帯域バランスを彫刻する入力音声" },
  },
  params: {
    tiltDb: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      doc: "ピボット周波数基準のスペクトル傾き（負で太く重く暗く、正で鋭く軽く明るく）",
    }),
    pivotHz: p.number({
      default: 1000,
      min: 200,
      max: 4000,
      hardMin: 80,
      hardMax: 8000,
      unit: "Hz",
      animatable: false,
      doc: "ティルトの回転軸となる中心周波数",
    }),
    biteDb: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -18,
      hardMax: 18,
      unit: "dB",
      doc: "中域の噛み込み・ザリッ／バキッの芯を押し出す（または引く）ピークゲイン",
    }),
    biteHz: p.number({
      default: 1800,
      min: 300,
      max: 5500,
      hardMin: 150,
      hardMax: 9000,
      unit: "Hz",
      doc: "中域バイトの中心周波数",
    }),
    airDb: p.number({
      default: 0,
      min: -12,
      max: 12,
      hardMin: -24,
      hardMax: 18,
      unit: "dB",
      doc: "7.5kHz 以上の超高域ヒス／空気感を抑える（負）または追加する（正）シェルフ",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音との混合比",
    }),
  },
  example: {
    tiltDb: -3.5,
    pivotHz: 1100,
    biteDb: 4.5,
    biteHz: 1850,
    airDb: -4.0,
    mix: 1.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const tiltStream = ctx.number("tiltDb");
    const pivotHz = clamp(ctx.number("pivotHz").first(), 80, ctx.sampleRate * 0.42);
    const biteDbStream = ctx.number("biteDb");
    const biteHzStream = ctx.number("biteHz");
    const airDbStream = ctx.number("airDb");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const loShL = new ZdfSvf();
    const loShR = new ZdfSvf();
    const hiShL = new ZdfSvf();
    const hiShR = new ZdfSvf();
    const biteL = new ZdfSvf();
    const biteR = new ZdfSvf();
    const airL = new ZdfSvf();
    const airR = new ZdfSvf();

    const airCut = clamp(7500, 1500, nyquist);

    for (let i = 0; i < total; i++) {
      if (i % 16 === 0) {
        const tilt = clamp(tiltStream.at(i), -18, 18);
        const biteDb = clamp(biteDbStream.at(i), -18, 18);
        const biteHz = clamp(biteHzStream.at(i), 150, nyquist);
        const airDb = clamp(airDbStream.at(i), -24, 18);

        // 相補的な LowShelf(-tilt/2) + HighShelf(+tilt/2) で滑らかなスペクトル傾斜を作る
        loShL.setParams("lowshelf", pivotHz, 0.55, -tilt * 0.5, sr);
        loShR.setParams("lowshelf", pivotHz, 0.55, -tilt * 0.5, sr);
        hiShL.setParams("highshelf", pivotHz, 0.55, tilt * 0.5, sr);
        hiShR.setParams("highshelf", pivotHz, 0.55, tilt * 0.5, sr);
        biteL.setParams("peak", biteHz, 1.05, biteDb, sr);
        biteR.setParams("peak", biteHz, 1.05, biteDb, sr);
        airL.setParams("highshelf", airCut, 0.65, airDb, sr);
        airR.setParams("highshelf", airCut, 0.65, airDb, sr);
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mix = clamp(mixStream.at(i), 0, 1);

      const wL = airL.processSample(biteL.processSample(hiShL.processSample(loShL.processSample(inL))));
      const wR = airR.processSample(biteR.processSample(hiShR.processSample(loShR.processSample(inR))));

      out.left[i] = inL * (1 - mix) + wL * mix;
      out.right[i] = inR * (1 - mix) + wR * mix;
    }

    return out;
  },
});
