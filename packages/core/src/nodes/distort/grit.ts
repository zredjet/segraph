// distort.grit — エンベロープ＆トランジェント追従型の接触ザラつき・微細砂塵／木屑／飛沫テクスチャ注入ノード。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface GritModeSpec {
  readonly loHz: number;
  readonly hiHz: number;
  readonly qVal: number;
  readonly spikeBase: number;
  readonly ringDrive: number;
  readonly amCoeff: number;
}

const GRIT_SPECS: Readonly<Record<string, GritModeSpec>> = {
  sand_grit:      { loHz: 1450, hiHz: 7600, qVal: 0.72, spikeBase: 0.19, ringDrive: 0.25, amCoeff: 0.16 },
  splinter:       { loHz: 950,  hiHz: 5800, qVal: 1.15, spikeBase: 0.12, ringDrive: 0.35, amCoeff: 0.11 },
  spray:          { loHz: 1100, hiHz: 6800, qVal: 0.85, spikeBase: 0.14, ringDrive: 0.18, amCoeff: 0.08 },
  scrape:         { loHz: 780,  hiHz: 4600, qVal: 1.35, spikeBase: 0.1,  ringDrive: 0.42, amCoeff: 0.14 },
  air_turbulence: { loHz: 420,  hiHz: 3400, qVal: 0.65, spikeBase: 0.04, ringDrive: 0.22, amCoeff: 0.04 },
};

export default defineNode({
  type: "distort.grit",
  summary: "入力音声の音圧・トランジェントに同期して細かい砂塵・木屑・飛沫・擦れのザラつきを注入し、クリーンな音へ生々しい物理接触感を与える",
  inputs: {
    in: { doc: "ザラつき・接触微細テクスチャを付与する入力音声" },
  },
  params: {
    mode: p.enum({
      values: ["sand_grit", "splinter", "spray", "scrape", "air_turbulence"],
      default: "sand_grit",
      doc: "注入質感モード（sand_grit=細かい砂利/砂塵, splinter=木屑/破断クラックル, spray=飛沫/水しぶき, scrape=粗面擦れ, air_turbulence=空気乱流）",
    }),
    amount: p.number({
      default: 0.55,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.5,
      doc: "ザラつき注入の強さ（無音区間では自動で 0 になり背景ノイズを出さない）",
    }),
    transientBoost: p.number({
      default: 0.65,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.5,
      animatable: false,
      doc: "衝撃アタック瞬間に微細破片・ザラつきを集中させる倍率",
    }),
    tone: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ザラつき帯域の明るさ（0=低中域の泥・木屑、1=高域の細かい砂・飛沫）",
    }),
    grainRate: p.number({
      default: 0.75,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.5,
      animatable: false,
      doc: "微細接触スパイクの密度倍率",
    }),
    mix: p.number({
      default: 0.75,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と加工出力の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
  },
  example: {
    mode: "sand_grit",
    amount: 0.65,
    transientBoost: 0.8,
    tone: 0.58,
    grainRate: 0.85,
    mix: 0.8,
    seed: 17,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode");
    const spec = GRIT_SPECS[mode] ?? GRIT_SPECS.sand_grit!;
    const amtStream = ctx.number("amount");
    const transBoost = clamp(ctx.number("transientBoost").first(), 0, 2.5);
    const tone = clamp(ctx.number("tone").first(), 0, 1);
    const grainRate = clamp(ctx.number("grainRate").first(), 0.05, 2.5);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 4729));

    const toneScale = Math.pow(2, (tone - 0.5) * 1.35);
    const bp1L = new ZdfSvf();
    const bp1R = new ZdfSvf();
    const bp2L = new ZdfSvf();
    const bp2R = new ZdfSvf();

    const f1 = clamp(spec.loHz * toneScale, 180, nyquist);
    const f2 = clamp(spec.hiHz * toneScale, 420, nyquist);
    bp1L.setParams("bandpass", f1, spec.qVal, 0, sr);
    bp1R.setParams("bandpass", clamp(f1 * 1.07, 180, nyquist), spec.qVal, 0, sr);
    bp2L.setParams("bandpass", f2, 0.72, 0, sr);
    bp2R.setParams("bandpass", clamp(f2 * 0.94, 420, nyquist), 0.72, 0, sr);

    const fastAtk = 1 - Math.exp(-1 / Math.max(1, 0.0012 * sr));
    const fastRel = 1 - Math.exp(-1 / Math.max(1, 0.018 * sr));
    const slowAtk = 1 - Math.exp(-1 / Math.max(1, 0.014 * sr));
    const slowRel = 1 - Math.exp(-1 / Math.max(1, 0.095 * sr));

    let envFast = 0;
    let envSlow = 0;
    let gritAmL = 0.6;
    let gritAmR = 0.6;
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const level = Math.max(Math.abs(inL), Math.abs(inR));

      envFast += (level - envFast) * (level > envFast ? fastAtk : fastRel);
      envSlow += (level - envSlow) * (level > envSlow ? slowAtk : slowRel);

      // 入力の立ち上がり（トランジェント差分）＋持続包絡で微細ザラつきを駆動（無音では完全 0）
      const trans = Math.max(0, envFast - envSlow);
      const drive = clamp(envFast * 1.25 + trans * transBoost * 3.8, 0, 2.2);
      const amt = clamp(amtStream.at(i), 0, 2.5);
      const mix = clamp(mixStream.at(i), 0, 1);

      gritAmL += (0.15 + Math.pow(rng.nextFloat(), 1.35) * 1.75 - gritAmL) * spec.amCoeff;
      gritAmR += (0.15 + Math.pow(rng.nextFloat(), 1.35) * 1.75 - gritAmR) * spec.amCoeff;

      const spProb = spec.spikeBase * grainRate * clamp(drive * 1.4, 0, 1.5);
      const spL = rng.nextFloat() < spProb ? rng.nextBipolar() * (1.1 + rng.nextFloat() * 1.8) : 0;
      const spR = rng.nextFloat() < spProb ? rng.nextBipolar() * (1.1 + rng.nextFloat() * 1.8) : 0;

      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const excL = w1 * 0.7 + spL;
      const excR = (w1 * 0.35 + w2 * 0.65) * 0.7 + spR;

      const texL = (bp1L.processSample(excL) * 0.9 + bp2L.processSample(excL) * (0.55 + tone * 0.65)) * gritAmL;
      const texR = (bp1R.processSample(excR) * 0.9 + bp2R.processSample(excR) * (0.55 + tone * 0.65)) * gritAmR;

      // 入力波形への微小な非線形接触変調（音とザラつきを一体に馴染ませる）
      const roughL = inL * (1 + texL * spec.ringDrive * amt * 0.5) + texL * drive * amt * 0.44;
      const roughR = inR * (1 + texR * spec.ringDrive * amt * 0.5) + texR * drive * amt * 0.44;

      const wetL = Math.tanh(dcL.processSample(roughL) * 1.04);
      const wetR = Math.tanh(dcR.processSample(roughR) * 1.04);

      out.left[i] = inL * (1 - mix) + wetL * mix;
      out.right[i] = inR * (1 - mix) + wetR * mix;
    }

    return out;
  },
});
