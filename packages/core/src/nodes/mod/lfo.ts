// mod.lfo: トレモロ・オートパン・フィルタ揺らぎ（非周期ランダム乱流を含む LFO モジュレータ）

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function smoothNoise1D(x: number, seed: number, period: number | null): number {
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = f * f * (3 - 2 * f);
  const wrap = (k: number): number => {
    if (period === null || period < 1) return k;
    return ((k % period) + period) % period;
  };
  const v0 = (seedMix(seed, wrap(i0)) / 4294967296) * 2 - 1;
  const v1 = (seedMix(seed, wrap(i0 + 1)) / 4294967296) * 2 - 1;
  return v0 + (v1 - v0) * u;
}

export default defineNode({
  type: "mod.lfo",
  summary: "LFO モジュレータ（トレモロ / オートパン / フィルタ揺らぎ）。非周期ランダム乱流（random）で風・炎の自然な揺らぎも作れる",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    target: p.enum({ values: ["gain", "pan", "filter"], default: "gain", doc: "変調対象（gain=トレモロ, pan=左右揺れ, filter=ローパス揺らぎ）" }),
    wave: p.enum({ values: ["sine", "triangle", "square", "saw", "random"], default: "sine", doc: "LFO 波形（random は滑らかな非周期乱流）" }),
    rate: p.number({ default: 6, min: 0.2, max: 40, hardMin: 0.05, hardMax: 120, unit: "Hz", curve: "exp", doc: "変調速度" }),
    depth: p.number({ default: 0.5, min: 0, max: 1, hardMin: 0, hardMax: 1, doc: "変調の深さ" }),
    filterFreq: p.number({ default: 1800, min: 100, max: 12000, hardMin: 40, hardMax: 18000, unit: "Hz", curve: "exp", doc: "中心カットオフ（target=filter のとき）" }),
    phase: p.number({ default: 0, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "初期位相（0〜1）" }),
    seed: p.int({ default: 0, min: 0, max: 999999, doc: "random 波形の乱数の種" }),
  },
  example: {
    target: "filter",
    wave: "random",
    rate: 8,
    depth: 0.55,
    filterFreq: 1600,
    seed: 3,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const out = createStereoBuffer(ctx.totalSamples);
    const target = ctx.enum("target");
    const wave = ctx.enum("wave");
    const rateStream = ctx.number("rate");
    const depthStream = ctx.number("depth");
    const filterFreqStream = ctx.number("filterFreq");
    const initPhase = ctx.number("phase").first();
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const tau = Math.PI * 2;
    const svfL = target === "filter" ? new ZdfSvf() : null;
    const svfR = target === "filter" ? new ZdfSvf() : null;

    // loop 時はランダム乱流も整数周期に丸めて継ぎ目を完全に一致させる
    const randomPeriod = ctx.loop && rateStream.isConstant
      ? Math.max(1, Math.round(rateStream.first() * ctx.duration))
      : null;

    let phase = initPhase;
    let randPos = initPhase * 4;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const rate = clamp(rateStream.at(i), 0.05, 120);
      const depth = clamp(depthStream.at(i), 0, 1);

      let lfo = 0;
      if (wave === "random") {
        if (ctx.loop && randomPeriod !== null) {
          const tCycle = (i % ctx.numSamples) / ctx.numSamples;
          lfo = smoothNoise1D(tCycle * randomPeriod + initPhase * randomPeriod, seed, randomPeriod);
        } else {
          lfo = smoothNoise1D(randPos, seed, null);
          randPos += rate / sr;
        }
      } else {
        const pWrap = phase - Math.floor(phase);
        if (wave === "sine") lfo = Math.sin(pWrap * tau);
        else if (wave === "triangle") lfo = 1 - 4 * Math.abs(((pWrap + 0.25) % 1) - 0.5);
        else if (wave === "square") lfo = pWrap < 0.5 ? 1 : -1;
        else lfo = 2 * pWrap - 1;
        phase += rate / sr;
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;

      if (target === "gain") {
        // 0..1 変調（depth 1 で 0〜1、depth 0 で常に 1）
        const g = 1 - depth * 0.5 * (1 - lfo);
        out.left[i] = inL * g;
        out.right[i] = inR * g;
      } else if (target === "pan") {
        const [pL, pR] = panGains(clamp(lfo * depth, -1, 1));
        out.left[i] = inL * pL;
        out.right[i] = inR * pR;
      } else {
        const baseF = filterFreqStream.at(i);
        // depth 1 で ±1.8 オクターブのカットオフ揺らぎ
        const f = clamp(baseF * Math.pow(2, lfo * depth * 1.8), 30, sr * 0.44);
        svfL!.setParams("lowpass", f, 1.2, 0, sr);
        svfR!.setParams("lowpass", f, 1.2, 0, sr);
        out.left[i] = svfL!.processSample(inL);
        out.right[i] = svfR!.processSample(inR);
      }
    }

    return out;
  },
});
