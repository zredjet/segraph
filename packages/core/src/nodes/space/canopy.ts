// space.canopy — 近景ドライ音を濁らせず、20〜120m 先の街・森・峡谷・海・遺跡で広がり続ける遠景拡散環境キャノピーを生成する空間奥行きノード。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface CanopySpec {
  readonly baseDelaysMs: readonly [number, number, number, number];
  readonly lpHz: number;
  readonly hpHz: number;
  readonly dampRate: number;
  readonly preDelayScale: number;
  readonly modDepthMs: number;
}

const CANOPY_SPECS: Readonly<Record<string, CanopySpec>> = {
  rain_city:       { baseDelaysMs: [37, 59, 89, 131],  lpHz: 2450, hpHz: 220, dampRate: 0.72, preDelayScale: 0.85, modDepthMs: 0.6 },
  deep_forest:     { baseDelaysMs: [29, 53, 83, 127],  lpHz: 1850, hpHz: 260, dampRate: 0.65, preDelayScale: 0.75, modDepthMs: 0.9 },
  mountain_valley: { baseDelaysMs: [67, 109, 157, 223], lpHz: 1650, hpHz: 140, dampRate: 0.82, preDelayScale: 1.35, modDepthMs: 1.1 },
  open_sea:        { baseDelaysMs: [43, 73, 113, 173], lpHz: 2150, hpHz: 180, dampRate: 0.68, preDelayScale: 1.15, modDepthMs: 1.4 },
  stone_ruins:     { baseDelaysMs: [31, 61, 101, 149], lpHz: 3200, hpHz: 190, dampRate: 0.78, preDelayScale: 0.9,  modDepthMs: 0.45 },
  cavern_vast:     { baseDelaysMs: [53, 97, 149, 211], lpHz: 2100, hpHz: 110, dampRate: 0.86, preDelayScale: 1.2,  modDepthMs: 0.7 },
};

export default defineNode({
  type: "space.canopy",
  summary: "近景ドライ音の輪郭を一切濁らせずに、周囲 20〜120m 先で広がり続ける遠景拡散環境反響キャノピー（市街雨・深森・渓谷・大海・遺跡・大洞窟）を重ねる",
  inputs: {
    in: { doc: "遠景環境反響を背後に重ねる入力音声" },
  },
  params: {
    environment: p.enum({
      values: ["rain_city", "deep_forest", "mountain_valley", "open_sea", "stone_ruins", "cavern_vast"],
      default: "rain_city",
      aliases: ["preset"],
      doc: "遠景環境（rain_city=雨の市街, deep_forest=深い森, mountain_valley=山岳渓谷, open_sea=大海原, stone_ruins=石造遺跡, cavern_vast=巨大洞窟）",
    }),
    distance: p.number({
      default: 35,
      min: 5,
      max: 180,
      hardMin: 2,
      hardMax: 300,
      unit: "m",
      animatable: false,
      doc: "遠景反響帯までの仮想距離（遠いほど初期遅延が伸び、空気吸収で丸い奥行きになる）",
    }),
    decay: p.number({
      default: 1.15,
      min: 0.2,
      max: 4.0,
      hardMin: 0.1,
      hardMax: 8.0,
      unit: "s",
      animatable: false,
      doc: "遠景反響の減衰時間",
    }),
    diffusion: p.number({
      default: 0.8,
      min: 0.2,
      max: 1.0,
      hardMin: 0.1,
      hardMax: 1.0,
      animatable: false,
      doc: "反響の拡散度（高いほど個別のエコーを感じさせない滑らかな遠景の壁になる）",
    }),
    width: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "遠景キャノピーのステレオ広がり",
    }),
    wet: p.number({
      default: 0.42,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "近景ドライ音へ重ねる遠景反響キャノピーの音量比率",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
  },
  example: {
    environment: "rain_city",
    distance: 42,
    decay: 1.25,
    diffusion: 0.85,
    width: 0.88,
    wet: 0.45,
    seed: 19,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const envName = ctx.enum("environment");
    const spec = CANOPY_SPECS[envName] ?? CANOPY_SPECS.rain_city!;
    const dist = clamp(ctx.number("distance").first(), 2, 300);
    const decay = clamp(ctx.number("decay").first(), 0.1, 8.0);
    const diffusion = clamp(ctx.number("diffusion").first(), 0.1, 1.0);
    const width = clamp(ctx.number("width").first(), 0, 1);
    const wetStream = ctx.number("wet");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 4219));
    const tau = Math.PI * 2;

    // 初期遅延（音速 343m/s による遠景距離プレディレイ、最大 260ms）
    const preDelaySamp = clamp(Math.round(((dist * 0.42 * spec.preDelayScale) / 343) * sr), 32, Math.round(sr * 0.26));
    const preLen = preDelaySamp + 8;
    const preL = new Float64Array(preLen);
    const preR = new Float64Array(preLen);
    let preWr = 0;

    // 距離に応じた空気吸収プリフィルタ（遠景反響だけに適用し、近景ドライ音は完全無傷！）
    const airCut = clamp(spec.lpHz * Math.pow(35 / Math.max(8, dist), 0.32), 550, nyquist);
    const inLpL = new ZdfSvf();
    const inLpR = new ZdfSvf();
    const inHpL = new ZdfSvf();
    const inHpR = new ZdfSvf();
    inLpL.setParams("lowpass", airCut, 0.707, 0, sr);
    inLpR.setParams("lowpass", airCut, 0.707, 0, sr);
    inHpL.setParams("highpass", spec.hpHz, 0.707, 0, sr);
    inHpR.setParams("highpass", spec.hpHz, 0.707, 0, sr);

    // 4 チャネル Hadamard 拡散 FDN（素数長ディレイ＋大気揺らぎ＋帯域ダンピング）
    const fdnLens = spec.baseDelaysMs.map((ms) =>
      clamp(Math.round((ms * (0.88 + rng.nextFloat() * 0.24) * 0.001) * sr), 128, Math.round(sr * 0.35)),
    );
    const fdnBufs = fdnLens.map((len) => new Float64Array(len + 64));
    const fdnWr = [0, 0, 0, 0];
    const fdnLp = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf(), new ZdfSvf()] as const;
    const fdnGains = [0, 0, 0, 0];
    const modPhs = [0.1, 0.37, 0.64, 0.88];
    const baseModHzs = [0.27, 0.39, 0.51, 0.63];
    const modHzs = ctx.loop
      ? baseModHzs.map((h) => Math.max(1, Math.round(h * ctx.duration)) / Math.max(1e-6, ctx.duration))
      : baseModHzs;

    for (let c = 0; c < 4; c++) {
      const lenSec = fdnLens[c]! / sr;
      // RT60 = decay になるフィードバック係数（発散絶対防止のため最大 0.94）
      fdnGains[c] = clamp(Math.pow(10, (-3 * lenSec) / Math.max(0.15, decay)) * spec.dampRate * (0.72 + diffusion * 0.32), 0.1, 0.92);
      fdnLp[c]!.setParams("lowpass", clamp(airCut * (1.1 - c * 0.08), 520, nyquist), 0.707, 0, sr);
    }

    const modAmpSamp = spec.modDepthMs * 0.001 * sr;

    for (let i = 0; i < total; i++) {
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;
      const wet = clamp(wetStream.at(i), 0, 1.5);

      // 遠景帯への送出（空気吸収＋低域整理）
      const sendL = inHpL.processSample(inLpL.processSample(dryL));
      const sendR = inHpR.processSample(inLpR.processSample(dryR));

      preL[preWr] = sendL;
      preR[preWr] = sendR;
      let preRd = preWr - preDelaySamp;
      if (preRd < 0) preRd += preLen;
      const dL = preL[preRd]!;
      const dR = preR[preRd]!;
      preWr++;
      if (preWr >= preLen) preWr = 0;

      // 4 ライン FDN 読み出し（微小な屋外空気揺らぎ補間）
      const y = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const buf = fdnBufs[c]!;
        const bLen = buf.length;
        const mod = Math.sin(modPhs[c]! * tau) * modAmpSamp;
        const dSamp = clamp(fdnLens[c]! + mod, 32, bLen - 4);
        const i0 = Math.floor(dSamp);
        const frac = dSamp - i0;
        let p0 = fdnWr[c]! - i0;
        if (p0 < 0) p0 += bLen;
        let p1 = p0 - 1;
        if (p1 < 0) p1 += bLen;
        const raw = buf[p0]! * (1 - frac) + buf[p1]! * frac;
        y[c] = fdnLp[c]!.processSample(raw) * fdnGains[c]!;
        modPhs[c] = modPhs[c]! + modHzs[c]! / sr;
        if (modPhs[c]! >= 1) modPhs[c] = modPhs[c]! - 1;
      }

      // 4x4 正規直交 Hadamard 拡散行列（エネルギー保存・発散ゼロ）
      const h0 = 0.5 * (y[0]! + y[1]! + y[2]! + y[3]!);
      const h1 = 0.5 * (y[0]! - y[1]! + y[2]! - y[3]!);
      const h2 = 0.5 * (y[0]! + y[1]! - y[2]! - y[3]!);
      const h3 = 0.5 * (y[0]! - y[1]! - y[2]! + y[3]!);

      const mixDiff = diffusion;
      const fb = [
        y[0]! * (1 - mixDiff) + h0 * mixDiff,
        y[1]! * (1 - mixDiff) + h1 * mixDiff,
        y[2]! * (1 - mixDiff) + h2 * mixDiff,
        y[3]! * (1 - mixDiff) + h3 * mixDiff,
      ];

      const ins = [dL * 0.5, dR * 0.5, (dL + dR) * 0.35, (dL - dR) * 0.35];
      for (let c = 0; c < 4; c++) {
        const buf = fdnBufs[c]!;
        buf[fdnWr[c]!] = ins[c]! + fb[c]!;
        fdnWr[c] = fdnWr[c]! + 1;
        if (fdnWr[c]! >= buf.length) fdnWr[c] = 0;
      }

      // 遠景ステレオ生成（width でモノラル〜広大ステレオを連続制御）
      const rawCanopyL = (y[0]! + y[2]!) * 0.72;
      const rawCanopyR = (y[1]! - y[3]!) * 0.72;
      const mid = (rawCanopyL + rawCanopyR) * 0.5;
      const side = (rawCanopyL - rawCanopyR) * 0.5 * width;
      const canopyL = mid + side;
      const canopyR = mid - side;

      // 近景ドライ音を 100% 鮮明に保ったまま遠景キャノピーを背後へ重ねる
      out.left[i] = dryL + canopyL * wet;
      out.right[i] = dryR + canopyR * wet;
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
        const bridge = 12;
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
