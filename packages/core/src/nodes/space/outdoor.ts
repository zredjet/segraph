// space.outdoor — 屋外音響伝播＆開放環境モデル（地面 1 次反射干渉・ISO 9613 準拠空気高域吸収・林／街壁／峡谷の遠景スラップ反射・微風揺らぎ）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface TerrainSpec {
  readonly groundReflect: number;
  readonly groundLpHz: number;
  readonly scatterTaps: number;
  readonly scatterMinMs: number;
  readonly scatterMaxMs: number;
  readonly scatterLpHz: number;
  readonly scatterGain: number;
  readonly slapDecay: number;
}

const TERRAIN_SPECS: Readonly<Record<string, TerrainSpec>> = {
  open_field: { groundReflect: 0.24, groundLpHz: 2600, scatterTaps: 6,  scatterMinMs: 42, scatterMaxMs: 165, scatterLpHz: 2200, scatterGain: 0.14, slapDecay: 1.9 },
  forest:     { groundReflect: 0.18, groundLpHz: 1850, scatterTaps: 14, scatterMinMs: 18, scatterMaxMs: 185, scatterLpHz: 2900, scatterGain: 0.34, slapDecay: 1.45 },
  street:     { groundReflect: 0.42, groundLpHz: 7800, scatterTaps: 12, scatterMinMs: 14, scatterMaxMs: 145, scatterLpHz: 5200, scatterGain: 0.38, slapDecay: 1.3 },
  canyon:     { groundReflect: 0.45, groundLpHz: 6400, scatterTaps: 14, scatterMinMs: 38, scatterMaxMs: 280, scatterLpHz: 3400, scatterGain: 0.46, slapDecay: 1.05 },
  courtyard:  { groundReflect: 0.38, groundLpHz: 6800, scatterTaps: 10, scatterMinMs: 12, scatterMaxMs: 95,  scatterLpHz: 4800, scatterGain: 0.35, slapDecay: 1.35 },
  snowfield:  { groundReflect: 0.1,  groundLpHz: 950,  scatterTaps: 6,  scatterMinMs: 35, scatterMaxMs: 140, scatterLpHz: 1250, scatterGain: 0.12, slapDecay: 2.2 },
};

export default defineNode({
  type: "space.outdoor",
  summary: "地面 1 次反射・距離と湿度による空気高域吸収・林／街壁／峡谷の遠景スラップ反射で、室内リバーブでは出ない屋外の開放空間を再現する",
  inputs: {
    in: { doc: "屋外空間へ配置する入力音声" },
  },
  params: {
    terrain: p.enum({
      values: ["open_field", "forest", "street", "canyon", "courtyard", "snowfield"],
      default: "open_field",
      aliases: ["preset"],
      doc: "屋外地形（open_field=草原/広場, forest=森/林, street=街路, canyon=峡谷, courtyard=中庭, snowfield=雪原）",
    }),
    distance: p.number({
      default: 4.0,
      min: 0.5,
      max: 120,
      hardMin: 0.2,
      hardMax: 300,
      unit: "m",
      doc: "音源からマイクまでの距離（遠いほど空気高域吸収と遠景反射比率が増す）",
    }),
    height: p.number({
      default: 1.2,
      min: 0.1,
      max: 5.0,
      hardMin: 0.05,
      hardMax: 15.0,
      unit: "m",
      animatable: false,
      doc: "音源／収音点の地上高（地面反射の遅延時間と干渉帯域を決める）",
    }),
    humidity: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "大気湿度（乾燥ほど高域が遠くまで落ちやすく、湿潤ほど中広域が伸びる）",
    }),
    reflection: p.number({
      default: 0.65,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "林・街壁・崖からの遠景開放スラップ反射の強さ",
    }),
    mix: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と屋外伝播出力の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種（地形反射タップ配置の決定性シード）",
    }),
  },
  example: {
    terrain: "forest",
    distance: 6.5,
    height: 1.4,
    humidity: 0.5,
    reflection: 0.75,
    mix: 0.88,
    seed: 11,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const terrain = ctx.enum("terrain");
    const spec = TERRAIN_SPECS[terrain] ?? TERRAIN_SPECS.open_field!;
    const distStream = ctx.number("distance");
    const height = clamp(ctx.number("height").first(), 0.05, 15.0);
    const humidity = clamp(ctx.number("humidity").first(), 0, 1);
    const reflAmt = clamp(ctx.number("reflection").first(), 0, 2.0);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 3571));

    // 最大ディレイライン（320ms）
    const maxDelay = Math.max(256, Math.round(sr * 0.34));
    const bufL = new Float64Array(maxDelay);
    const bufR = new Float64Array(maxDelay);
    let wr = 0;

    // 距離空気吸収フィルタ（2 段カスケード ZdfSvf LPF で自然な高域減衰）
    const air1L = new ZdfSvf();
    const air1R = new ZdfSvf();
    const air2L = new ZdfSvf();
    const air2R = new ZdfSvf();

    // 地面反射インピーダンスフィルタ（草地・雪原は柔らかく、舗装路は硬く反射）
    const gndL = new ZdfSvf();
    const gndR = new ZdfSvf();
    gndL.setParams("lowpass", clamp(spec.groundLpHz, 450, nyquist), 0.707, 0, sr);
    gndR.setParams("lowpass", clamp(spec.groundLpHz, 450, nyquist), 0.707, 0, sr);

    // 遠景スラップ反射（林・街壁・崖）フィルタ＆タップ配置
    const scatLpL = new ZdfSvf();
    const scatLpR = new ZdfSvf();
    const scatHpL = new ZdfSvf();
    const scatHpR = new ZdfSvf();
    scatLpL.setParams("lowpass", clamp(spec.scatterLpHz, 650, nyquist), 0.707, 0, sr);
    scatLpR.setParams("lowpass", clamp(spec.scatterLpHz * 0.96, 650, nyquist), 0.707, 0, sr);
    scatHpL.setParams("highpass", 180, 0.707, 0, sr);
    scatHpR.setParams("highpass", 180, 0.707, 0, sr);

    interface Tap {
      delaySamp: number;
      gainL: number;
      gainR: number;
      sign: number;
    }
    const taps: Tap[] = [];
    for (let t = 0; t < spec.scatterTaps; t++) {
      const u = t / Math.max(1, spec.scatterTaps - 1);
      const ms = spec.scatterMinMs + Math.pow(u, 1.15) * (spec.scatterMaxMs - spec.scatterMinMs) + rng.nextFloat() * 7;
      const delaySamp = clamp(Math.round(ms * 0.001 * sr), 64, maxDelay - 4);
      const decay = Math.exp(-u * spec.slapDecay) / Math.sqrt(Math.max(3, spec.scatterTaps * 0.5));
      const [pL, pR] = panGains(rng.nextBipolar() * 0.85);
      taps.push({
        delaySamp,
        gainL: decay * pL,
        gainR: decay * pR,
        sign: t % 2 === 0 ? 1 : -1,
      });
    }

    const readLinear = (buf: Float64Array, delaySamples: number): number => {
      const d = clamp(delaySamples, 1, maxDelay - 3);
      const i0 = Math.floor(d);
      const frac = d - i0;
      let p0 = wr - i0;
      if (p0 < 0) p0 += maxDelay;
      let p1 = p0 - 1;
      if (p1 < 0) p1 += maxDelay;
      return buf[p0]! * (1 - frac) + buf[p1]! * frac;
    };

    let breezeDrift = 0;

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const dist = clamp(distStream.at(i), 0.2, 300);
      const mix = clamp(mixStream.at(i), 0, 1);

      // 微風のゆるやかなゆらぎ（遠景スラップ反射へ自然な空気感）
      breezeDrift += (rng.nextBipolar() - breezeDrift) * 0.0005;

      if (i % 16 === 0) {
        // ISO 9613 風の空気高域吸収（距離が伸びるほど高域カットオフが滑らかに低下、低湿度ほど強い）
        const dryPenalty = 1.25 - humidity * 0.42;
        const airCut = clamp(18500 / (1 + Math.pow(dist * 0.062 * dryPenalty, 1.12)), 950, nyquist);
        air1L.setParams("lowpass", airCut, 0.707, 0, sr);
        air1R.setParams("lowpass", airCut, 0.707, 0, sr);
        air2L.setParams("lowpass", clamp(airCut * 1.45, 1300, nyquist), 0.707, 0, sr);
        air2R.setParams("lowpass", clamp(airCut * 1.45, 1300, nyquist), 0.707, 0, sr);
      }

      // 空気吸収を通した直接音（遅延 0ms を維持して先頭無音・アタック遅延ゼロ）
      const dirL = air2L.processSample(air1L.processSample(inL));
      const dirR = air2R.processSample(air1R.processSample(inR));

      bufL[wr] = dirL;
      bufR[wr] = dirR;

      // 1) 地面 1 次反射干渉（経路差 Δd = sqrt(d^2 + (2h)^2) - d）
      const pathDiff = Math.sqrt(dist * dist + 4 * height * height) - dist;
      const gndDelaySamp = clamp((pathDiff / 343) * sr, 4, sr * 0.03);
      const gL = gndL.processSample(readLinear(bufL, gndDelaySamp)) * spec.groundReflect;
      const gR = gndR.processSample(readLinear(bufR, gndDelaySamp)) * spec.groundReflect;

      // 2) 遠景地形スラップ反射（距離が遠いほど相対反射レベルが増す自然な遠近感）
      let scL = 0;
      let scR = 0;
      const distScatBoost = clamp(0.6 + Math.log10(1 + dist * 0.35) * 0.75, 0.5, 1.8);
      for (let t = 0; t < taps.length; t++) {
        const tp = taps[t]!;
        const modDelay = tp.delaySamp + breezeDrift * (3 + t * 0.8);
        const sMono = (readLinear(bufL, modDelay) + readLinear(bufR, modDelay)) * 0.5 * tp.sign;
        scL += sMono * tp.gainL;
        scR += sMono * tp.gainR;
      }
      const scatGain = spec.scatterGain * reflAmt * distScatBoost;
      const envL = scatHpL.processSample(scatLpL.processSample(scL)) * scatGain;
      const envR = scatHpR.processSample(scatLpR.processSample(scR)) * scatGain;

      // 全体レベルを直接音＋反射で大きく暴れさせないよう穏やかに正規化
      const norm = 1 / (1 + spec.groundReflect * 0.35 + scatGain * 0.2);
      const wetL = (dirL + gL + envL) * norm;
      const wetR = (dirR + gR + envR) * norm;

      out.left[i] = inL * (1 - mix) + wetL * mix;
      out.right[i] = inR * (1 - mix) + wetR * mix;

      wr++;
      if (wr >= maxDelay) wr = 0;
    }

    return out;
  },
});
