// phys.cloth — 布・羽ばたき・革・紙・鞭の非線形張力スナップ＆空気変位物理モデル。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface ClothSpec {
  readonly airHz: number;
  readonly airQ: number;
  readonly airLevel: number;
  readonly rubHz: number;
  readonly rubQ: number;
  readonly rubLevel: number;
  readonly snapLevel: number;
  readonly snapHz: number;
  readonly snapDecay: number;
  readonly crinkleDensity: number;
}

const CLOTH_SPECS: Readonly<Record<string, ClothSpec>> = {
  fabric: { airHz: 240, airQ: 1.1, airLevel: 0.72, rubHz: 2400, rubQ: 1.2, rubLevel: 0.75, snapLevel: 0.35, snapHz: 620, snapDecay: 0.028, crinkleDensity: 12 },
  wing: { airHz: 145, airQ: 1.35, airLevel: 1.05, rubHz: 1650, rubQ: 1.0, rubLevel: 0.65, snapLevel: 0.55, snapHz: 340, snapDecay: 0.045, crinkleDensity: 8 },
  paper: { airHz: 420, airQ: 1.0, airLevel: 0.32, rubHz: 4200, rubQ: 1.5, rubLevel: 0.85, snapLevel: 0.45, snapHz: 1850, snapDecay: 0.014, crinkleDensity: 42 },
  leather: { airHz: 210, airQ: 1.4, airLevel: 0.58, rubHz: 1250, rubQ: 2.2, rubLevel: 0.78, snapLevel: 0.68, snapHz: 480, snapDecay: 0.025, crinkleDensity: 14 },
  whip: { airHz: 340, airQ: 1.4, airLevel: 0.75, rubHz: 3200, rubQ: 1.1, rubLevel: 0.6, snapLevel: 1.45, snapHz: 2200, snapDecay: 0.008, crinkleDensity: 10 },
  flag: { airHz: 195, airQ: 1.2, airLevel: 0.88, rubHz: 2100, rubQ: 1.1, rubLevel: 0.68, snapLevel: 0.72, snapHz: 520, snapDecay: 0.032, crinkleDensity: 24 },
};

export default defineNode({
  type: "phys.cloth",
  summary: "布・羽ばたき・紙・革・鞭・旗のはためきを空気変位＋非線形張力スナップ＋繊維摩擦で合成する物理モデル",
  inputs: {},
  params: {
    material: p.enum({
      values: ["fabric", "wing", "paper", "leather", "whip", "flag"],
      default: "wing",
      doc: "素材・挙動（fabric=マント/衣服, wing=鳥/竜の羽ばたき, paper=紙めくり/書簡, leather=革装備, whip=鞭の超音速クラック, flag=風にはためく旗）",
    }),
    intensity: p.number({
      default: 0.85,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "振り・はためきの勢い（アニメーションで強弱や緩急を描く）",
    }),
    size: p.number({
      default: 0.6,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.0,
      animatable: false,
      doc: "布や翼の大きさ（大きいほど低く重い空気の押し出しになる）",
    }),
    crispness: p.number({
      default: 0.6,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "張り・パリパリ感・高域摩擦の鋭さ",
    }),
    flaps: p.int({
      default: 1,
      min: 1,
      max: 8,
      hardMin: 1,
      hardMax: 16,
      doc: "羽ばたき・振りの回数（flag は連続はためき）",
    }),
    spread: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "空気流と繊維のステレオ広がり",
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
    material: "wing",
    intensity: 0.9,
    size: 0.8,
    crispness: 0.55,
    flaps: 2,
    seed: 21,
  },
  process(ctx) {
    const material = ctx.enum("material");
    const spec = CLOTH_SPECS[material] ?? CLOTH_SPECS.wing!;
    const intStream = ctx.number("intensity");
    const size = clamp(ctx.number("size").first(), 0.05, 2.0);
    const crisp = clamp(ctx.number("crispness").first(), 0, 1);
    const flaps = clamp(ctx.int("flaps"), 1, 16);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const nCycle = ctx.numSamples;
    const out = createStereoBuffer(total);
    const tau = Math.PI * 2;

    const sizePitch = clamp(Math.pow(0.6 / size, 0.52), 0.42, 2.1);
    const rng = new Prng(seedMix(seed, 5419));

    const airL = new ZdfSvf();
    const airR = new ZdfSvf();
    const rubL = new ZdfSvf();
    const rubR = new ZdfSvf();
    const snapFlt = new ZdfSvf();

    const flapPeriodSec = material === "flag"
      ? Math.max(0.12, ctx.duration / Math.max(2, flaps * 2))
      : ctx.duration / Math.max(1, flaps);

    // 連続空気変位＋繊維摩擦層
    let lowStateL = 0;
    let lowStateR = 0;
    for (let i = 0; i < total; i++) {
      const s = ctx.loop ? (i % nCycle) / sr : i / sr;
      const inten = clamp(intStream.at(i), 0, 2);

      // フラップ位相 u ∈ [0, 1)
      const flapIdx = Math.floor(s / flapPeriodSec);
      const u = (s - flapIdx * flapPeriodSec) / flapPeriodSec;

      let velEnv: number;
      if (material === "whip") {
        // 急速加速し 0.46 でピークを迎え、以降は収束
        velEnv = u < 0.46
          ? 0.25 + 0.75 * Math.pow(u / 0.46, 1.8)
          : Math.exp(-(u - 0.46) / 0.14);
      } else if (material === "flag") {
        // 連続的な風のうねり＋不規則フラッター
        velEnv = 0.45 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(u * tau), 1.4);
      } else {
        // 0ms から立ち上がる羽ばたき／振りアーチ（先頭無音ゼロ）
        const rise = u < 0.28 ? 0.35 + 0.65 * Math.sin((u / 0.28) * Math.PI * 0.5) : Math.exp(-(u - 0.28) / 0.26);
        velEnv = clamp(rise, 0, 1);
      }

      if (i % 16 === 0) {
        const aHz = clamp(spec.airHz * sizePitch * (0.7 + velEnv * 1.15), 55, 2400);
        const rHz = clamp(spec.rubHz * (0.75 + crisp * 0.65) * (0.8 + velEnv * 0.55), 300, nyquist);
        airL.setParams("bandpass", aHz, spec.airQ, 0, sr);
        airR.setParams("bandpass", clamp(aHz * 1.06, 55, 2400), spec.airQ, 0, sr);
        rubL.setParams("bandpass", rHz, spec.rubQ, 0, sr);
        rubR.setParams("bandpass", clamp(rHz * 1.08, 300, nyquist), spec.rubQ, 0, sr);
      }

      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const nL = w1;
      const nR = w1 * (1 - spread * 0.72) + w2 * (spread * 0.72);

      // 空気変位の低域うねり
      lowStateL += (nL - lowStateL) * 0.12;
      lowStateR += (nR - lowStateR) * 0.12;

      const airSigL = (airL.processSample(nL) * 1.8 + lowStateL * 0.55) * spec.airLevel;
      const airSigR = (airR.processSample(nR) * 1.8 + lowStateR * 0.55) * spec.airLevel;
      const rubSigL = rubL.processSample(nL) * spec.rubLevel * (0.45 + crisp * 0.85);
      const rubSigR = rubR.processSample(nR) * spec.rubLevel * (0.45 + crisp * 0.85);

      const env = velEnv * inten;
      out.left[i] = (airSigL + rubSigL) * env;
      out.right[i] = (airSigR + rubSigR) * env;
    }

    // 非線形張力スナップ＆紙／布のパリパリ衝動群
    const cycles = ctx.loop ? 3 : 1;
    const totalFlaps = material === "flag" ? Math.max(2, flaps * 2) : flaps;
    for (let c = 0; c < cycles; c++) {
      const cycleOff = c * ctx.duration;
      for (let fl = 0; fl < totalFlaps; fl++) {
        const fRng = new Prng(seedMix(seed, (c * 97 + fl + 1) * 4327));
        const flapStartSec = cycleOff + fl * flapPeriodSec;

        // メイン張力スナップ（whip は超音速クラック、wing/flag は頂点バサッ）
        const snapPos = material === "whip" ? 0.44 : material === "paper" ? 0.18 : 0.24;
        const snapStart = Math.round((flapStartSec + flapPeriodSec * snapPos) * sr);
        const snapLen = Math.min(total - snapStart, Math.round(spec.snapDecay * 5.5 * sr));
        if (snapStart >= 0 && snapLen > 4) {
          const [spL, spR] = panGains(fRng.nextBipolar() * 0.4 * spread);
          const sHz = clamp(spec.snapHz * sizePitch * (0.88 + fRng.nextFloat() * 0.24), 120, nyquist);
          snapFlt.setParams("bandpass", sHz, material === "whip" ? 0.7 : 1.8, 0, sr);
          let ph = 0;
          for (let k = 0; k < snapLen; k++) {
            const t = k / sr;
            const env = (k < 4 ? k / 4 : 1) * Math.exp(-t / spec.snapDecay);
            const instF = sHz * (1 + 1.8 * Math.exp(-t / Math.max(0.002, spec.snapDecay * 0.35)));
            ph += (tau * instF) / sr;
            const crackNoise = fRng.nextBipolar();
            const crack = material === "whip"
              ? (crackNoise * 1.45 + Math.sin(ph) * 0.65) * env * spec.snapLevel
              : (snapFlt.processSample(crackNoise) * 1.5 + Math.sin(ph) * 0.45) * env * spec.snapLevel;
            const idx = snapStart + k;
            const inten = clamp(intStream.at(idx), 0, 2);
            out.left[idx] = out.left[idx]! + crack * spL * inten;
            out.right[idx] = out.right[idx]! + crack * spR * inten;
          }
        }

        // 紙・革・布の微細クリンクル（折れ目・繊維の張り）
        const crCount = Math.round(spec.crinkleDensity * (0.4 + crisp * 0.9) * flapPeriodSec);
        for (let cr = 0; cr < crCount; cr++) {
          const cStart = Math.round((flapStartSec + fRng.nextFloat() * flapPeriodSec * 0.85) * sr);
          const cTau = 0.004 + fRng.nextFloat() * 0.011;
          const cLen = Math.min(total - cStart, Math.round(cTau * 4 * sr));
          if (cStart < 0 || cLen <= 2) continue;
          const cf = clamp(1200 + fRng.nextFloat() * 5400, 300, nyquist);
          const [cpL, cpR] = panGains(fRng.nextBipolar() * spread);
          const w = (tau * cf) / sr;
          const cAmp = (0.22 + crisp * 0.25) / Math.sqrt(Math.max(3, crCount * 0.35));
          for (let k = 0; k < cLen; k++) {
            const env = Math.exp(-k / (cTau * sr));
            const sVal = (Math.sin(w * k) + 0.6 * fRng.nextBipolar()) * env * cAmp;
            const idx = cStart + k;
            out.left[idx] = out.left[idx]! + sVal * cpL;
            out.right[idx] = out.right[idx]! + sVal * cpR;
          }
        }
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.05) * g;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.05) * g;
    }

    return out;
  },
});
