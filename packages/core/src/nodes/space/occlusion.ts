// space.occlusion — 壁越し・扉越し・水中・ヘルメット内・遠方の物理遮蔽＆こもりモデル（連続 amount 変調対応）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface OcclusionSpec {
  readonly minCutoff: number;
  readonly resFreq: number;
  readonly resGainDb: number;
  readonly resQ: number;
  readonly levelAtten: number;
  readonly hpHz: number;
}

const OCCLUSION_SPECS: Readonly<Record<string, OcclusionSpec>> = {
  wall: { minCutoff: 340, resFreq: 115, resGainDb: 5.5, resQ: 1.8, levelAtten: 0.45, hpHz: 28 },
  door: { minCutoff: 580, resFreq: 190, resGainDb: 4.0, resQ: 1.6, levelAtten: 0.6, hpHz: 35 },
  underwater: { minCutoff: 280, resFreq: 210, resGainDb: 6.0, resQ: 2.8, levelAtten: 0.58, hpHz: 30 },
  helmet: { minCutoff: 1150, resFreq: 680, resGainDb: 7.5, resQ: 3.4, levelAtten: 0.78, hpHz: 110 },
  distant: { minCutoff: 1550, resFreq: 420, resGainDb: -2.0, resQ: 0.9, levelAtten: 0.38, hpHz: 95 },
};

export default defineNode({
  type: "space.occlusion",
  summary: "壁越し・扉越し・水中・ヘルメット内・遠方の物理的遮蔽＆こもりを再現する（amount アニメーションで潜る・扉が開く変化を表現）",
  inputs: {
    in: { doc: "遮蔽処理する入力音声" },
  },
  params: {
    material: p.enum({
      values: ["wall", "door", "underwater", "helmet", "distant"],
      default: "underwater",
      aliases: ["preset"],
      doc: "遮蔽環境（wall=厚い壁越し, door=木扉越し, underwater=水中, helmet=宇宙服/兜内, distant=遠方空気吸収）",
    }),
    amount: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "遮蔽の強さ（0=素通し、1=完全遮蔽。アニメーションで水中突入や扉開閉を滑らかに表現）",
    }),
    resonance: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "壁・水面・ヘルメット内部の共鳴強調の強さ",
    }),
    dryLeak: p.number({
      default: 0.02,
      min: 0,
      max: 0.5,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "隙間からわずかに漏れる高域原音の比率（スマホ再生でも輪郭を残す）",
    }),
  },
  example: {
    material: "underwater",
    amount: { from: 0.05, to: 0.95, start: 0.08, end: 0.55, ease: "outQuad" },
    resonance: 0.65,
    dryLeak: 0.03,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const material = ctx.enum("material");
    const spec = OCCLUSION_SPECS[material] ?? OCCLUSION_SPECS.underwater!;
    const amtStream = ctx.number("amount");
    const resAmt = clamp(ctx.number("resonance").first(), 0, 1.5);
    const dryLeak = clamp(ctx.number("dryLeak").first(), 0, 1);

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const lp1L = new ZdfSvf();
    const lp2L = new ZdfSvf();
    const lp1R = new ZdfSvf();
    const lp2R = new ZdfSvf();
    const peakL = new ZdfSvf();
    const peakR = new ZdfSvf();
    const hpL = new ZdfSvf();
    const hpR = new ZdfSvf();

    const updateStride = 16;

    for (let i = 0; i < total; i++) {
      const amt = clamp(amtStream.at(i), 0, 1);

      if (i % updateStride === 0) {
        const cut = clamp(18000 * Math.pow(spec.minCutoff / 18000, Math.pow(amt, 0.85)), 120, nyquist);
        const q = 0.707 + (material === "underwater" ? amt * 0.45 : 0);
        lp1L.setParams("lowpass", cut, q, 0, sr);
        lp2L.setParams("lowpass", cut, 0.707, 0, sr);
        lp1R.setParams("lowpass", cut, q, 0, sr);
        lp2R.setParams("lowpass", cut, 0.707, 0, sr);

        const pGain = spec.resGainDb * amt * resAmt;
        peakL.setParams("peak", clamp(spec.resFreq, 40, nyquist), spec.resQ, pGain, sr);
        peakR.setParams("peak", clamp(spec.resFreq * 1.03, 40, nyquist), spec.resQ, pGain, sr);

        const hpCut = clamp(20 + (spec.hpHz - 20) * amt, 20, 600);
        hpL.setParams("highpass", hpCut, 0.707, 0, sr);
        hpR.setParams("highpass", hpCut, 0.707, 0, sr);
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;

      const occL = hpL.processSample(peakL.processSample(lp2L.processSample(lp1L.processSample(inL))));
      const occR = hpR.processSample(peakR.processSample(lp2R.processSample(lp1R.processSample(inR))));

      const atten = 1 - (1 - spec.levelAtten) * amt * 0.65;
      // amount=0 で完全素通し、amount>=0.08 以降は連続可変カットオフフィルタが 100% 効き、dryLeak のみ隙間漏れする
      const engage = clamp(amt * 12.5, 0, 1);
      const leak = dryLeak * engage;
      const wetL = occL * (1 - leak) + inL * leak;
      const wetR = occR * (1 - leak) + inR * leak;

      out.left[i] = (inL * (1 - engage) + wetL * engage) * atten;
      out.right[i] = (inR * (1 - engage) + wetR * engage) * atten;
    }

    return out;
  },
});
