// distort.air — 大音圧・近接衝撃の空気非線形＆N 波ショックフロント・スルーレート制限シェイパー。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "distort.air",
  summary: "爆発・銃声・近接打撃で生じる空気の非線形圧縮（N 波ショックフロント）と大音圧スルー制限を再現し、生の空気圧を生む",
  inputs: {
    in: { doc: "空気非線形衝撃を掛ける入力音声" },
  },
  params: {
    pressure: p.number({
      default: 0.65,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "音圧ショックの強さ（正圧側の急峻圧縮と負圧側の粘り強い膨張を生む）",
    }),
    crack: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "波面急峻化（Burgers 非線形移流による爆発・銃声の『バチン！』とした空気裂き感）",
    }),
    slew: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "大音圧時の空気／振動板スルー制限（デジタル的な尖りを重い物理的叩きつけへ変える）",
    }),
    distance: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "伝搬距離による大気分子の高域吸収（0=至近距離の鋭い衝撃波、1=遠方の重厚な圧力波）",
    }),
    mix: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と空気非線形出力の混合比",
    }),
  },
  example: {
    pressure: 0.78,
    crack: 0.55,
    slew: 0.4,
    distance: 0.22,
    mix: 0.9,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const pressStream = ctx.number("pressure");
    const crackStream = ctx.number("crack");
    const slewAmt = clamp(ctx.number("slew").first(), 0, 1);
    const distStream = ctx.number("distance");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const airLpL = new ZdfSvf();
    const airLpR = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    let prevInL = 0;
    let prevInR = 0;
    let slewStateL = 0;
    let slewStateR = 0;

    // 物理スルーレート上限（立ち上がりより立下りがわずかに緩やかな非対称 N 波特性）
    const maxRise = clamp(1.35 - slewAmt * 1.12, 0.14, 2.0);
    const maxFall = maxRise * 0.84;

    const shapeShock = (x: number, dx: number, pVal: number, cVal: number): number => {
      // 1) 1 次元 Burgers 移流項に相当する波面急峻化（振幅×時間微分の正側加速）
      const steepened = x + clamp(x * dx * cVal * 2.2, -0.55, 0.55);
      // 2) 非対称 N 波音圧飽和（正圧ピークは硬く鋭く、負圧希薄相は丸く粘る）
      const drive = 1 + pVal * 2.6;
      const d = steepened * drive;
      const shaped = d >= 0
        ? Math.tanh(d * 1.18) * 0.94
        : Math.tanh(d * 0.82) * 1.06;
      const comp = 1 / Math.pow(drive, 0.45);
      return shaped * comp;
    };

    for (let i = 0; i < total; i++) {
      const pVal = clamp(pressStream.at(i), 0, 2.0);
      const cVal = clamp(crackStream.at(i), 0, 1.5);
      const dist = clamp(distStream.at(i), 0, 1);
      const mix = clamp(mixStream.at(i), 0, 1);

      if (i % 16 === 0) {
        const airCut = clamp(18500 * Math.pow(0.08, Math.pow(dist, 1.15)), 750, nyquist);
        airLpL.setParams("lowpass", airCut, 0.707, 0, sr);
        airLpR.setParams("lowpass", airCut, 0.707, 0, sr);
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const dxL = inL - prevInL;
      const dxR = inR - prevInR;
      prevInL = inL;
      prevInR = inR;

      let yL = shapeShock(inL, dxL, pVal, cVal);
      let yR = shapeShock(inR, dxR, pVal, cVal);

      if (slewAmt > 0.01) {
        const diffL = yL - slewStateL;
        slewStateL += diffL >= 0 ? Math.min(diffL, maxRise) : Math.max(diffL, -maxFall);
        const diffR = yR - slewStateR;
        slewStateR += diffR >= 0 ? Math.min(diffR, maxRise) : Math.max(diffR, -maxFall);
        yL = slewStateL;
        yR = slewStateR;
      }

      yL = airLpL.processSample(dcL.processSample(yL));
      yR = airLpR.processSample(dcR.processSample(yR));

      out.left[i] = inL * (1 - mix) + yL * mix;
      out.right[i] = inR * (1 - mix) + yR * mix;
    }

    return out;
  },
});
