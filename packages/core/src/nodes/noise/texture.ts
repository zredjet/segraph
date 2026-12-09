// noise.texture — 現実世界の微細雑音テクスチャ音源 8 種（細かい砂利・乾砂・流れ水・木屑擦れ・布擦れ・空気粒塵・噴気・遠景ざわめき。loop: true シームレス対応）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface TextureSpec {
  readonly loHz: number;
  readonly midHz: number;
  readonly hiHz: number;
  readonly loQ: number;
  readonly midQ: number;
  readonly spikeProb: number;
  readonly spikeAmp: number;
  readonly amRate: number;
  readonly amDepth: number;
  readonly bubbles: boolean;
  readonly vocalFormants: boolean;
}

const TEXTURE_SPECS: Readonly<Record<string, TextureSpec>> = {
  fine_gravel:   { loHz: 920,  midHz: 3100, hiHz: 7800, loQ: 0.65, midQ: 0.72, spikeProb: 0.18, spikeAmp: 2.2, amRate: 0.16, amDepth: 0.82, bubbles: false, vocalFormants: false },
  dry_sand:      { loHz: 2400, midHz: 5800, hiHz: 11200, loQ: 0.58, midQ: 0.65, spikeProb: 0.28, spikeAmp: 1.5, amRate: 0.22, amDepth: 0.58, bubbles: false, vocalFormants: false },
  water_trickle: { loHz: 520,  midHz: 1650, hiHz: 4800, loQ: 1.25, midQ: 1.05, spikeProb: 0.04, spikeAmp: 1.1, amRate: 0.008, amDepth: 0.72, bubbles: true,  vocalFormants: false },
  wood_splinter: { loHz: 680,  midHz: 2250, hiHz: 6400, loQ: 1.15, midQ: 1.25, spikeProb: 0.09, spikeAmp: 2.8, amRate: 0.09, amDepth: 0.88, bubbles: false, vocalFormants: false },
  fabric_rub:    { loHz: 460,  midHz: 1850, hiHz: 5200, loQ: 0.72, midQ: 0.82, spikeProb: 0.03, spikeAmp: 0.9, amRate: 0.025, amDepth: 0.65, bubbles: false, vocalFormants: false },
  vinyl_dust:    { loHz: 1400, midHz: 4200, hiHz: 9400, loQ: 0.75, midQ: 0.85, spikeProb: 0.022, spikeAmp: 3.1, amRate: 0.04, amDepth: 0.42, bubbles: false, vocalFormants: false },
  air_hiss:      { loHz: 1200, midHz: 4600, hiHz: 10800, loQ: 0.55, midQ: 0.62, spikeProb: 0.015, spikeAmp: 0.8, amRate: 0.012, amDepth: 0.35, bubbles: false, vocalFormants: false },
  crowd_murmur:  { loHz: 340,  midHz: 920,  hiHz: 2350, loQ: 2.2,  midQ: 2.4,  spikeProb: 0.008, spikeAmp: 0.7, amRate: 0.0035, amDepth: 0.62, bubbles: false, vocalFormants: true },
};

export default defineNode({
  type: "noise.texture",
  summary: "細かい砂利・乾砂・流れ水・木屑擦れ・布擦れ・空気粒塵・噴気・遠景ざわめきなど現実の微細雑音 8 種を生成する（loop: true シームレス対応）",
  inputs: {},
  params: {
    texture: p.enum({
      values: ["fine_gravel", "dry_sand", "water_trickle", "wood_splinter", "fabric_rub", "vinyl_dust", "air_hiss", "crowd_murmur"],
      default: "fine_gravel",
      doc: "微細雑音種別（fine_gravel=細かい砂利, dry_sand=乾いた砂, water_trickle=せせらぎ/流し水, wood_splinter=木屑/繊維擦れ, fabric_rub=布擦れ, vinyl_dust=粒塵/パチパチ, air_hiss=気流ヒス, crowd_murmur=遠景ざわめき）",
    }),
    density: p.number({
      default: 0.85,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "微細イベント・粒子の発生密度（アニメーションで足音や破砕に同期可）",
    }),
    roughness: p.number({
      default: 0.7,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "ザラつき・不規則な粒立ちの強さ（高いほど荒く生々しい）",
    }),
    tone: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "音色の明るさ（0=暗く土っぽい、1=明るく細かい粒感）",
    }),
    spread: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "全体ゲイン",
    }),
  },
  example: {
    texture: "fine_gravel",
    density: 0.9,
    roughness: 0.78,
    tone: 0.58,
    spread: 0.55,
    seed: 21,
  },
  process(ctx) {
    const tex = ctx.enum("texture");
    const spec = TEXTURE_SPECS[tex] ?? TEXTURE_SPECS.fine_gravel!;
    const densStream = ctx.number("density");
    const roughStream = ctx.number("roughness");
    const toneStream = ctx.number("tone");
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 9341));
    const tau = Math.PI * 2;

    const loL = new ZdfSvf();
    const loR = new ZdfSvf();
    const midL = new ZdfSvf();
    const midR = new ZdfSvf();
    const hiL = new ZdfSvf();
    const hiR = new ZdfSvf();

    let amL = 0.65;
    let amR = 0.65;
    let driftL = 0.5;
    let driftR = 0.5;

    for (let i = 0; i < total; i++) {
      const dens = clamp(densStream.at(i), 0, 2.0);
      const rough = clamp(roughStream.at(i), 0, 1.5);
      const tone = clamp(toneStream.at(i), 0, 1);
      const toneMult = Math.pow(2, (tone - 0.5) * 1.45);

      driftL += (0.3 + rng.nextFloat() * 0.95 - driftL) * 0.0025;
      driftR += (0.3 + rng.nextFloat() * 0.95 - driftR) * 0.0025;

      if (i % 16 === 0) {
        const fLo = clamp(spec.loHz * toneMult * (0.85 + driftL * 0.25), 140, nyquist);
        const fLoR = clamp(spec.loHz * toneMult * (0.85 + driftR * 0.25) * 1.05, 140, nyquist);
        const fMid = clamp(spec.midHz * toneMult * (0.85 + driftL * 0.22), 320, nyquist);
        const fMidR = clamp(spec.midHz * toneMult * (0.85 + driftR * 0.22) * 0.95, 320, nyquist);
        const fHi = clamp(spec.hiHz * toneMult, 800, nyquist);

        loL.setParams("bandpass", fLo, spec.loQ, 0, sr);
        loR.setParams("bandpass", fLoR, spec.loQ, 0, sr);
        midL.setParams("bandpass", fMid, spec.midQ, 0, sr);
        midR.setParams("bandpass", fMidR, spec.midQ, 0, sr);
        hiL.setParams("bandpass", fHi, 0.7, 0, sr);
        hiR.setParams("bandpass", clamp(fHi * 1.04, 800, nyquist), 0.7, 0, sr);
      }

      const amTargetL = 0.2 + Math.pow(rng.nextFloat(), 1.2 + rough * 0.7) * 1.6;
      const amTargetR = 0.2 + Math.pow(rng.nextFloat(), 1.2 + rough * 0.7) * 1.6;
      amL += (amTargetL - amL) * spec.amRate;
      amR += (amTargetR - amR) * spec.amRate;

      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const nL = w1;
      const nR = w1 * (1 - spread * 0.8) + w2 * (spread * 0.8);

      const spProb = spec.spikeProb * clamp(dens, 0, 1.8) * (0.35 + rough * 0.95);
      const spL = rng.nextFloat() < spProb ? rng.nextBipolar() * spec.spikeAmp * (0.4 + rng.nextFloat() * 0.9) : 0;
      const spR = rng.nextFloat() < spProb ? rng.nextBipolar() * spec.spikeAmp * (0.4 + rng.nextFloat() * 0.9) : 0;

      const inL = nL * (0.85 - rough * 0.22) + spL;
      const inR = nR * (0.85 - rough * 0.22) + spR;

      const modL = 1 - spec.amDepth * rough * 0.5 + amL * spec.amDepth * rough * 0.55;
      const modR = 1 - spec.amDepth * rough * 0.5 + amR * spec.amDepth * rough * 0.55;

      const bodyScale = spec.vocalFormants ? 1.35 : 0.95;
      const hiWeight = 0.4 + tone * 0.85;
      const sL = (loL.processSample(inL) * bodyScale + midL.processSample(inL) * 1.05 + hiL.processSample(inL) * 0.65 * hiWeight) * modL;
      const sR = (loR.processSample(inR) * bodyScale + midR.processSample(inR) * 1.05 + hiR.processSample(inR) * 0.65 * hiWeight) * modR;

      const scale = clamp(dens, 0, 1.5) * 0.42;
      out.left[i] = sL * scale;
      out.right[i] = sR * scale;
    }

    // water_trickle 専用：流れ水の中に弾ける極細ミンナート気泡・せせらぎピチャ音
    if (spec.bubbles) {
      const bRate = 85 * clamp(densStream.first(), 0.1, 1.8);
      let cur = 0;
      while (cur < total - 24) {
        const dens = clamp(densStream.at(cur), 0, 2.0);
        if (dens > 0.03) {
          const tone = clamp(toneStream.at(cur), 0, 1);
          const f0 = clamp((420 + Math.pow(rng.nextFloat(), 1.35) * 2100) * (0.65 + tone * 0.75), 240, 4800);
          const bTau = 0.005 + rng.nextFloat() * 0.015;
          const bLen = Math.min(total - cur, Math.round(bTau * 4.2 * sr));
          const rise = 12 + rng.nextFloat() * 18;
          const amp = (0.14 + rng.nextFloat() * 0.22) * clamp(dens, 0, 1.5);
          const [pL, pR] = panGains(rng.nextBipolar() * spread);
          let ph = 0;
          for (let k = 0; k < bLen; k++) {
            const t = k / sr;
            ph += (tau * clamp(f0 * (1 + rise * t), 200, nyquist)) / sr;
            const env = (k < 6 ? k / 6 : 1) * Math.exp(-t / bTau);
            const val = Math.sin(ph) * env * amp;
            const idx = cur + k;
            out.left[idx] = out.left[idx]! + val * pL;
            out.right[idx] = out.right[idx]! + val * pR;
          }
        }
        const u = Math.max(1e-4, rng.nextFloat());
        cur += Math.max(12, Math.round((-Math.log(u) / Math.max(6, bRate)) * sr));
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const clickFade = ctx.loop ? 0 : Math.min(total, 16);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const ramp = clickFade > 0 && i < clickFade ? i / clickFade : 1;
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.1) * g * ramp;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.1) * g * ramp;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.045), Math.floor(nCycle * 0.25));
      const dstStart = total - xfade;
      const srcStart = total - nCycle - xfade;
      const cycleStart = total - nCycle;
      if (xfade > 8 && srcStart >= 0) {
        for (let k = 0; k < xfade; k++) {
          const u = k / (xfade - 1);
          const wA = Math.cos(u * Math.PI * 0.5);
          const wB = Math.sin(u * Math.PI * 0.5);
          const di = dstStart + k;
          const si = srcStart + k;
          out.left[di] = out.left[di]! * wA + out.left[si]! * wB;
          out.right[di] = out.right[di]! * wA + out.right[si]! * wB;
        }
        const bridge = 8;
        const targetL = out.left[cycleStart]!;
        const targetR = out.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          out.left[di] = out.left[di]! * (1 - u) + targetL * u;
          out.right[di] = out.right[di]! * (1 - u) + targetR * u;
        }
      }
    }

    return out;
  },
});
