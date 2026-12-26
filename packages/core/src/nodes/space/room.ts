// space.room — 壁材別吸音・3D 鏡像初期反射・平行壁フラッター・距離減衰を再現する物理建築ルーム空間シミュレータ（loop: true シームレス対応）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface RoomSpec {
  readonly dimsM: readonly [number, number, number]; // [length, width, height] (m)
  readonly rt60Base: number;
  readonly wallLpHz: number;
  readonly wallHpHz: number;
  readonly earlyGain: number;
  readonly flutterBias: number;
  readonly tailGain: number;
  readonly airDampScale: number;
  readonly metallicQ: number; // >0 で金属格納庫の固有リング
}

const ROOM_SPECS: Readonly<Record<string, RoomSpec>> = {
  concrete: {
    dimsM: [9.5, 6.2, 3.8],
    rt60Base: 1.05,
    wallLpHz: 5400,
    wallHpHz: 110,
    earlyGain: 0.78,
    flutterBias: 0.85,
    tailGain: 0.54,
    airDampScale: 0.85,
    metallicQ: 0,
  },
  wood_hall: {
    dimsM: [14.0, 9.5, 6.4],
    rt60Base: 1.25,
    wallLpHz: 3600,
    wallHpHz: 85,
    earlyGain: 0.68,
    flutterBias: 0.25,
    tailGain: 0.62,
    airDampScale: 1.15,
    metallicQ: 0,
  },
  tiled_bath: {
    dimsM: [4.8, 3.6, 2.9],
    rt60Base: 0.92,
    wallLpHz: 7800,
    wallHpHz: 150,
    earlyGain: 0.92,
    flutterBias: 1.05,
    tailGain: 0.58,
    airDampScale: 0.65,
    metallicQ: 0,
  },
  cathedral_stone: {
    dimsM: [28.0, 16.5, 18.0],
    rt60Base: 2.65,
    wallLpHz: 3100,
    wallHpHz: 72,
    earlyGain: 0.62,
    flutterBias: 0.32,
    tailGain: 0.76,
    airDampScale: 1.25,
    metallicQ: 0,
  },
  cavern: {
    dimsM: [21.0, 14.0, 11.5],
    rt60Base: 2.1,
    wallLpHz: 2350,
    wallHpHz: 62,
    earlyGain: 0.56,
    flutterBias: 0.18,
    tailGain: 0.74,
    airDampScale: 1.4,
    metallicQ: 0,
  },
  metal_hangar: {
    dimsM: [24.0, 15.0, 9.2],
    rt60Base: 1.75,
    wallLpHz: 6200,
    wallHpHz: 130,
    earlyGain: 0.82,
    flutterBias: 0.95,
    tailGain: 0.64,
    airDampScale: 0.78,
    metallicQ: 4.5,
  },
  small_booth: {
    dimsM: [3.2, 2.6, 2.5],
    rt60Base: 0.28,
    wallLpHz: 3200,
    wallHpHz: 120,
    earlyGain: 0.72,
    flutterBias: 0.22,
    tailGain: 0.28,
    airDampScale: 1.3,
    metallicQ: 0,
  },
};

export default defineNode({
  type: "space.room",
  summary: "壁材別吸音・3D 鏡像初期反射・平行壁フラッター・距離減衰（直接音/残響比）を再現する物理建築ルームシミュレータ（loop: true 対応）",
  inputs: {
    in: { doc: "建築ルーム空間へ配置する入力音声" },
  },
  params: {
    material: p.enum({
      values: ["concrete", "wood_hall", "tiled_bath", "cathedral_stone", "cavern", "metal_hangar", "small_booth"],
      default: "wood_hall",
      aliases: ["preset", "room"],
      doc: "建築壁材（concrete=コンクリート, wood_hall=木造ホール, tiled_bath=タイル浴室/地下道, cathedral_stone=石造大聖堂, cavern=岩窟, metal_hangar=金属格納庫, small_booth=小部屋）",
    }),
    size: p.number({
      default: 1.0,
      min: 0.25,
      max: 4.0,
      hardMin: 0.15,
      hardMax: 6.0,
      animatable: false,
      doc: "部屋寸法の物理スケール（初期反射到達時間と残響 RT60 が連動変化）",
    }),
    distance: p.number({
      default: 2.6,
      min: 0.3,
      max: 25,
      hardMin: 0.2,
      hardMax: 60,
      unit: "m",
      animatable: false,
      doc: "音源から聴取者までの距離（遠いほど直接音が減衰＋空気吸収され、室内反射が際立つ）",
    }),
    damping: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "壁面・家具による高域吸音率（高いほど暗く落ち着いた室内音響）",
    }),
    flutter: p.number({
      default: 0.38,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "平行壁間の微細フラッター反射（コンクリート・タイル・格納庫のリアルな硬質感）",
    }),
    width: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "初期反射と拡散残響のステレオ広がり",
    }),
    mix: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ルーム空間の適用量（0=完全ドライ, 1=物理距離バランス完全適用）",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
  },
  example: {
    material: "concrete",
    size: 1.15,
    distance: 3.2,
    damping: 0.35,
    flutter: 0.58,
    width: 0.86,
    mix: 0.48,
    seed: 13,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const matName = ctx.enum("material");
    const spec = ROOM_SPECS[matName] ?? ROOM_SPECS.wood_hall!;
    const size = clamp(ctx.number("size").first(), 0.15, 6.0);
    const distance = clamp(ctx.number("distance").first(), 0.2, 60);
    const damping = clamp(ctx.number("damping").first(), 0, 1);
    const flutterAmt = clamp(ctx.number("flutter").first(), 0, 1.5);
    const width = clamp(ctx.number("width").first(), 0, 1);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0x70014001));
    const tau = Math.PI * 2;

    const L = spec.dimsM[0]! * size;
    const W = spec.dimsM[1]! * size;
    const H = spec.dimsM[2]! * size;
    const cSound = 343.0;

    // 音源と聴取者の仮想 3D 座標から 1 次（6 壁面）＋ 2 次（6 隅）の計 12 鏡像反射タップを物理算出
    const sx = L * 0.34;
    const sy = W * 0.46;
    const sz = Math.min(H * 0.48, 1.55);
    const lx = clamp(sx + distance * 0.82, L * 0.12, L * 0.92);
    const ly = W * 0.52;
    const lz = Math.min(H * 0.52, 1.62);
    const directDist = Math.max(0.25, Math.hypot(lx - sx, ly - sy, lz - sz));

    // 鏡像座標（6 枚の一次壁＋6 本の二次隅）
    const images: readonly [number, number, number, number][] = [
      [-sx, sy, sz, 1],
      [2 * L - sx, sy, sz, 1],
      [sx, -sy, sz, 1],
      [sx, 2 * W - sy, sz, 1],
      [sx, sy, -sz, 1],
      [sx, sy, 2 * H - sz, 1],
      [-sx, -sy, sz, 2],
      [-sx, 2 * W - sy, sz, 2],
      [2 * L - sx, -sy, sz, 2],
      [2 * L - sx, 2 * W - sy, sz, 2],
      [sx, -sy, 2 * H - sz, 2],
      [sx, 2 * W - sy, -sz, 2],
    ];

    const tapCount = images.length;
    const tapDelays = new Int32Array(tapCount);
    const tapGains = new Float64Array(tapCount);
    const tapPanL = new Float64Array(tapCount);
    const tapPanR = new Float64Array(tapCount);
    let maxEarlySamp = 64;
    const wallReflect = clamp(0.88 - damping * 0.38, 0.32, 0.92);

    for (let k = 0; k < tapCount; k++) {
      const [ix, iy, iz, order] = images[k]!;
      const d = Math.hypot(lx - ix, ly - iy, lz - iz) * (0.94 + rng.nextFloat() * 0.12);
      const extraDist = Math.max(0.5, d - directDist);
      const delaySamp = clamp(Math.round((extraDist / cSound) * sr), 24, Math.round(sr * 0.24));
      tapDelays[k] = delaySamp;
      if (delaySamp > maxEarlySamp) maxEarlySamp = delaySamp;
      const distAtten = clamp(directDist / Math.max(directDist, d), 0.12, 0.92);
      tapGains[k] = distAtten * Math.pow(wallReflect, order) * (k % 2 === 0 ? 1 : -1) * 0.42;
      const azim = Math.atan2(iy - ly, Math.abs(ix - lx) + 0.5) / (Math.PI * 0.5);
      const [pL, pR] = panGains(clamp(azim * width, -0.92, 0.92));
      tapPanL[k] = pL;
      tapPanR[k] = pR;
    }

    const earlyBufL = new Float64Array(maxEarlySamp + 16);
    const earlyBufR = new Float64Array(maxEarlySamp + 16);
    let earlyWr = 0;

    // 壁材吸収フィルタ（初期反射＆直接音の距離空気吸収）
    const wallCut = clamp(spec.wallLpHz * (1 - damping * 0.62), 680, nyquist);
    const earlyLpL = new ZdfSvf();
    const earlyLpR = new ZdfSvf();
    const earlyHpL = new ZdfSvf();
    const earlyHpR = new ZdfSvf();
    earlyLpL.setParams("lowpass", wallCut, 0.72, 0, sr);
    earlyLpR.setParams("lowpass", clamp(wallCut * 0.96, 650, nyquist), 0.72, 0, sr);
    earlyHpL.setParams("highpass", spec.wallHpHz, 0.707, 0, sr);
    earlyHpR.setParams("highpass", spec.wallHpHz, 0.707, 0, sr);

    const directAirCut = clamp(nyquist * Math.pow(1.6 / Math.max(1.6, distance), 0.26 * spec.airDampScale), 1800, nyquist);
    const dirLpL = new ZdfSvf();
    const dirLpR = new ZdfSvf();
    dirLpL.setParams("lowpass", directAirCut, 0.707, 0, sr);
    dirLpR.setParams("lowpass", directAirCut, 0.707, 0, sr);

    // 平行壁フラッター（幅 W と高さ H に基づく左右非対称短周期フィードバック）
    const flutDelayL = clamp(Math.round(((W * 2) / cSound) * sr), Math.round(sr * 0.008), Math.round(sr * 0.075));
    const flutDelayR = clamp(Math.round(((H * 2) / cSound) * sr), Math.round(sr * 0.007), Math.round(sr * 0.068));
    const flutBufL = new Float64Array(flutDelayL + 8);
    const flutBufR = new Float64Array(flutDelayR + 8);
    let flutWrL = 0;
    let flutWrR = 0;
    const flutLpL = new ZdfSvf();
    const flutLpR = new ZdfSvf();
    flutLpL.setParams("bandpass", clamp(wallCut * 0.58, 600, 4800), 1.35 + spec.metallicQ * 0.45, 0, sr);
    flutLpR.setParams("bandpass", clamp(wallCut * 0.64, 650, 5200), 1.35 + spec.metallicQ * 0.45, 0, sr);
    const flutFb = clamp(flutterAmt * spec.flutterBias * (0.48 - damping * 0.22), 0, 0.62);

    // 4 チャネル Hadamard 拡散残響 FDN（部屋サイズ＆壁材 RT60）
    const rt60 = clamp(spec.rt60Base * Math.pow(size, 0.65) * (1.28 - damping * 0.68), 0.12, 6.5);
    const baseMs = [23, 37, 53, 79];
    const fdnLens = baseMs.map((ms) =>
      clamp(Math.round((ms * Math.pow(size, 0.55) * (0.9 + rng.nextFloat() * 0.2) * 0.001) * sr), 96, Math.round(sr * 0.26)),
    );
    const fdnBufs = fdnLens.map((len) => new Float64Array(len + 48));
    const fdnWr = [0, 0, 0, 0];
    const fdnLp = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf(), new ZdfSvf()] as const;
    const fdnGains = [0, 0, 0, 0];
    const modPhs = [0.08, 0.34, 0.61, 0.87];
    const rawModHz = [0.32, 0.45, 0.58, 0.71];
    const modHzs = ctx.loop
      ? rawModHz.map((h) => Math.max(1, Math.round(h * ctx.duration)) / Math.max(1e-6, ctx.duration))
      : rawModHz;

    for (let c = 0; c < 4; c++) {
      const lenSec = fdnLens[c]! / sr;
      fdnGains[c] = clamp(Math.pow(10, (-3 * lenSec) / rt60), 0.12, 0.93);
      fdnLp[c]!.setParams("lowpass", clamp(wallCut * (0.95 - c * 0.09), 520, nyquist), 0.72, 0, sr);
    }
    const modAmp = 0.00045 * sr;

    // 距離に応じた直接音／残響バランス（近いほど直接音優先、遠いほど室内反射が増す）
    const distFactor = clamp(Math.log2(1 + distance / 1.8) / 3.2, 0.12, 1.0);
    const directScale = clamp(1 - distFactor * 0.42, 0.48, 1.0);
    const roomScale = 0.65 + distFactor * 0.78;

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const m = clamp(mixStream.at(i), 0, 1);

      const dirL = dirLpL.processSample(inL);
      const dirR = dirLpR.processSample(inR);

      // 1) 12 タップ 3D 鏡像初期反射
      earlyBufL[earlyWr] = inL;
      earlyBufR[earlyWr] = inR;
      let erL = 0;
      let erR = 0;
      for (let k = 0; k < tapCount; k++) {
        let rd = earlyWr - tapDelays[k]!;
        if (rd < 0) rd += earlyBufL.length;
        const sMono = (earlyBufL[rd]! + earlyBufR[rd]!) * 0.5 * tapGains[k]!;
        erL += sMono * tapPanL[k]!;
        erR += sMono * tapPanR[k]!;
      }
      earlyWr++;
      if (earlyWr >= earlyBufL.length) earlyWr = 0;

      const erFiltL = earlyHpL.processSample(earlyLpL.processSample(erL)) * spec.earlyGain;
      const erFiltR = earlyHpR.processSample(earlyLpR.processSample(erR)) * spec.earlyGain;

      // 2) 平行壁フラッター反射
      let fRdL = flutWrL - flutDelayL;
      if (fRdL < 0) fRdL += flutBufL.length;
      let fRdR = flutWrR - flutDelayR;
      if (fRdR < 0) fRdR += flutBufR.length;
      const fOutL = flutLpL.processSample(flutBufL[fRdL]!) * flutFb;
      const fOutR = flutLpR.processSample(flutBufR[fRdR]!) * flutFb;
      flutBufL[flutWrL] = inL * 0.55 + fOutR * 0.35 + fOutL * 0.65;
      flutBufR[flutWrR] = inR * 0.55 + fOutL * 0.35 + fOutR * 0.65;
      flutWrL = (flutWrL + 1) % flutBufL.length;
      flutWrR = (flutWrR + 1) % flutBufR.length;

      // 3) 4ch Hadamard 拡散残響テール（初期反射から給電して滑らかな立ち上がりに）
      const y = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const buf = fdnBufs[c]!;
        const bLen = buf.length;
        const dSamp = clamp(fdnLens[c]! + Math.sin(modPhs[c]! * tau) * modAmp, 24, bLen - 4);
        const i0 = Math.floor(dSamp);
        const frac = dSamp - i0;
        let p0 = fdnWr[c]! - i0;
        if (p0 < 0) p0 += bLen;
        let p1 = p0 - 1;
        if (p1 < 0) p1 += bLen;
        y[c] = fdnLp[c]!.processSample(buf[p0]! * (1 - frac) + buf[p1]! * frac) * fdnGains[c]!;
        modPhs[c] = modPhs[c]! + modHzs[c]! / sr;
        if (modPhs[c]! >= 1) modPhs[c] = modPhs[c]! - 1;
      }

      const h0 = 0.5 * (y[0]! + y[1]! + y[2]! + y[3]!);
      const h1 = 0.5 * (y[0]! - y[1]! + y[2]! - y[3]!);
      const h2 = 0.5 * (y[0]! + y[1]! - y[2]! - y[3]!);
      const h3 = 0.5 * (y[0]! - y[1]! - y[2]! + y[3]!);

      const sendL = erFiltL * 0.7 + inL * 0.3;
      const sendR = erFiltR * 0.7 + inR * 0.3;
      const fdnIn = [sendL * 0.45, sendR * 0.45, (sendL + sendR) * 0.32, (sendL - sendR) * 0.32];
      const hOut = [h0, h1, h2, h3];
      for (let c = 0; c < 4; c++) {
        const buf = fdnBufs[c]!;
        buf[fdnWr[c]!] = fdnIn[c]! + hOut[c]!;
        fdnWr[c] = (fdnWr[c]! + 1) % buf.length;
      }

      const rawTailL = (y[0]! + y[2]!) * 0.65;
      const rawTailR = (y[1]! - y[3]!) * 0.65;
      const tMid = (rawTailL + rawTailR) * 0.5;
      const tSide = (rawTailL - rawTailR) * 0.5 * width;

      const roomL = (erFiltL + fOutL * 0.62 + (tMid + tSide) * spec.tailGain) * roomScale;
      const roomR = (erFiltR + fOutR * 0.62 + (tMid - tSide) * spec.tailGain) * roomScale;

      const wetL = dirL * directScale + roomL;
      const wetR = dirR * directScale + roomR;

      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.11), Math.floor(nCycle * 0.25));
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
