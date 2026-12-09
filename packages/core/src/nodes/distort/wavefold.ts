// distort.wavefold — ウェーブフォルダ＆非対称シェイパー（金属・レーザー・West-Coast 倍音折り返し歪み用）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function foldSample(x: number, shape: string): number {
  if (shape === "triangle") {
    // 鋭い三角波折り返し（高次倍音が際立つレーザー・金属歪み）
    const shifted = x + 1;
    const period = 4;
    const mod = ((shifted % period) + period) % period;
    return mod <= 2 ? mod - 1 : 3 - mod;
  }
  if (shape === "serge") {
    // 多段ウェーブマルチプライヤ風の有機的な倍音折り返し
    const s1 = Math.sin(x * Math.PI * 0.5);
    const s2 = Math.sin(x * Math.PI * 1.15) * 0.42;
    return Math.tanh((s1 + s2) * 1.15);
  }
  // sine: 滑らかで深い Buchla 型サイン折り返し
  return Math.sin(x * Math.PI * 0.5);
}

export default defineNode({
  type: "distort.wavefold",
  summary: "波形を何度も折り返して金属的・SF 的・有機的な倍音を生成する 2x オーバーサンプリング・ウェーブフォルダ",
  inputs: {
    in: { doc: "折り返し歪みをかける入力音声" },
  },
  params: {
    shape: p.enum({
      values: ["sine", "triangle", "serge"],
      default: "sine",
      doc: "折り返し形状（sine=滑らかで深い倍音, triangle=鋭角レーザー/金属, serge=多段ウェーブマルチプライヤ）",
    }),
    drive: p.number({
      default: 3.4,
      min: 1,
      max: 18,
      hardMin: 0.5,
      hardMax: 32,
      doc: "折り返しドライブ倍率（上げるほど折り返し回数と高次倍音が増える）",
    }),
    symmetry: p.number({
      default: 0,
      min: -0.9,
      max: 0.9,
      hardMin: -1,
      hardMax: 1,
      doc: "非対称バイアス（0 以外にすると偶数次倍音が加わり太く唸る）",
    }),
    tone: p.number({
      default: 9200,
      min: 400,
      max: 18000,
      hardMin: 150,
      hardMax: 20000,
      unit: "Hz",
      curve: "exp",
      doc: "折り返し後の高域ロールオフ LPF",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と折り返し音の混合比",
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
    shape: "sine",
    drive: { from: 1.5, to: 6.5, start: 0, end: 0.45, ease: "outQuad" },
    symmetry: 0.25,
    tone: 8200,
    mix: 0.85,
    outputGain: -2,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const shape = ctx.enum("shape");
    const driveStream = ctx.number("drive");
    const symStream = ctx.number("symmetry");
    const toneStream = ctx.number("tone");
    const mixStream = ctx.number("mix");
    const outGainStream = ctx.number("outputGain");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const toneL = new ZdfSvf();
    const toneR = new ZdfSvf();
    const dcL = new DcBlocker(sr, 20);
    const dcR = new DcBlocker(sr, 20);

    let prevInL = 0;
    let prevInR = 0;
    const updateStride = 16;

    for (let i = 0; i < total; i++) {
      if (i % updateStride === 0) {
        const tHz = clamp(toneStream.at(i), 150, sr * 0.44);
        toneL.setParams("lowpass", tHz, 0.707, 0, sr);
        toneR.setParams("lowpass", tHz, 0.707, 0, sr);
      }

      const drv = clamp(driveStream.at(i), 0.5, 32);
      const sym = clamp(symStream.at(i), -1, 1);
      const mix = clamp(mixStream.at(i), 0, 1);
      const og = dbToGain(outGainStream.at(i));

      const inL = src.left[i]!;
      const inR = src.right[i]!;

      // 2x オーバーサンプリング折り返し（中点補間 → 折り返し → 平均）でエイリアシングを抑制
      const midL = 0.5 * (prevInL + inL);
      const midR = 0.5 * (prevInR + inR);
      prevInL = inL;
      prevInR = inR;

      const fL = 0.5 * (foldSample(midL * drv + sym, shape) + foldSample(inL * drv + sym, shape));
      const fR = 0.5 * (foldSample(midR * drv + sym, shape) + foldSample(inR * drv + sym, shape));

      const wetL = toneL.processSample(dcL.processSample(fL));
      const wetR = toneR.processSample(dcR.processSample(fR));

      out.left[i] = (inL * (1 - mix) + wetL * mix) * og;
      out.right[i] = (inR * (1 - mix) + wetR * mix) * og;
    }

    return out;
  },
});
