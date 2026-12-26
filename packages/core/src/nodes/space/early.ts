// space.early — 鏡像法（Image-Source Method）による 3D 部屋の物理初期反射シミュレータ。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { defineNode, p } from "../define";

interface RoomDims {
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
  readonly baseAbsorb: number;
}

const ROOM_PRESETS: Readonly<Record<string, RoomDims>> = {
  booth: { lx: 2.4, ly: 2.8, lz: 2.4, baseAbsorb: 0.48 },
  corridor: { lx: 2.2, ly: 14.0, lz: 3.1, baseAbsorb: 0.22 },
  chamber: { lx: 6.2, ly: 8.5, lz: 4.4, baseAbsorb: 0.26 },
  hall: { lx: 15.0, ly: 22.0, lz: 10.5, baseAbsorb: 0.3 },
  cockpit: { lx: 1.5, ly: 1.9, lz: 1.4, baseAbsorb: 0.24 },
  cave: { lx: 9.4, ly: 13.8, lz: 6.7, baseAbsorb: 0.16 },
};

function readRingLin(buf: Float64Array, writeIdx: number, delaySamp: number): number {
  const len = buf.length;
  const pos = ((writeIdx - delaySamp) % len + len) % len;
  const i0 = Math.floor(pos);
  const i1 = (i0 + 1) % len;
  const frac = pos - i0;
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

export default defineNode({
  type: "space.early",
  summary: "鏡像法（Image-Source Method）で 3D 部屋の 1〜2 次初期反射を精密計算し、残響で濁らせずに実在の空間距離感を与える",
  inputs: {
    in: { doc: "初期反射を付与する入力音声" },
  },
  params: {
    room: p.enum({
      values: ["booth", "corridor", "chamber", "hall", "cockpit", "cave"],
      default: "chamber",
      aliases: ["preset"],
      doc: "空間の幾何形状（booth=録音ブース, corridor=廊下, chamber=石室/部屋, hall=大ホール, cockpit=操縦席/小箱, cave=洞窟）",
    }),
    size: p.number({
      default: 1.0,
      min: 0.3,
      max: 3.0,
      hardMin: 0.2,
      hardMax: 8.0,
      animatable: false,
      doc: "部屋寸法の倍率（小さいほどタイトな箱鳴り、大きいほど広い反射間隔）",
    }),
    absorption: p.number({
      default: 0.35,
      min: 0.05,
      max: 0.95,
      hardMin: 0.02,
      hardMax: 0.98,
      animatable: false,
      doc: "壁材の吸音率（低いほど硬い石/金属の鮮明な反射、高いほど柔らかい布/木）",
    }),
    distance: p.number({
      default: 0.4,
      min: 0.05,
      max: 1.0,
      hardMin: 0.02,
      hardMax: 1.0,
      animatable: false,
      doc: "音源と聴取者の距離感（大きいほど反射が濃く奥へ引く）",
    }),
    stereoWidth: p.number({
      default: 0.8,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "鏡像反射のステレオ方位広がり",
    }),
    mix: p.number({
      default: 0.48,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "直接音と初期反射の混合比",
    }),
  },
  example: {
    room: "corridor",
    size: 1.0,
    absorption: 0.28,
    distance: 0.5,
    stereoWidth: 0.85,
    mix: 0.5,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const roomName = ctx.enum("room");
    const preset = ROOM_PRESETS[roomName] ?? ROOM_PRESETS.chamber!;
    const size = clamp(ctx.number("size").first(), 0.2, 8.0);
    const absorb = clamp(ctx.number("absorption").first(), 0.02, 0.98);
    const distNorm = clamp(ctx.number("distance").first(), 0.02, 1.0);
    const width = clamp(ctx.number("stereoWidth").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const lx = preset.lx * size;
    const ly = preset.ly * size;
    const lz = preset.lz * size;
    const effAbsorb = clamp(absorb * 0.75 + preset.baseAbsorb * 0.25, 0.04, 0.96);
    const wallRefl = 1 - effAbsorb;

    // 音源と聴取者の 3D 座標（非対称位置に置くことで規則的なフラッターを回避）
    const sx = lx * 0.37;
    const sy = ly * (0.5 - distNorm * 0.24);
    const sz = lz * 0.46;

    const rx = lx * 0.61;
    const ry = ly * (0.5 + distNorm * 0.24);
    const rz = lz * 0.52;

    const directDist = Math.max(0.35, Math.hypot(rx - sx, ry - sy, rz - sz));
    const speedOfSound = 343.0;

    interface EarlyTap {
      delaySamp: number;
      gain: number;
      panL: number;
      panR: number;
      order: number;
      polarity: number;
    }

    const taps: EarlyTap[] = [];
    let maxDelaySamp = 16;

    // 1 次・2 次の鏡像音源をすべて列挙（最大 26 反射）
    const mirrorCoord = (sCoord: number, len: number, n: number): number => {
      return n % 2 === 0 ? n * len + sCoord : (n + 1) * len - sCoord;
    };

    for (let nx = -2; nx <= 2; nx++) {
      for (let ny = -2; ny <= 2; ny++) {
        for (let nz = -2; nz <= 2; nz++) {
          const order = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
          if (order === 0 || order > 2) continue;

          const mx = mirrorCoord(sx, lx, nx);
          const my = mirrorCoord(sy, ly, ny);
          const mz = mirrorCoord(sz, lz, nz);
          const dx = mx - rx;
          const dy = my - ry;
          const dz = mz - rz;
          const dist = Math.hypot(dx, dy, dz);
          const relTimeSec = Math.max(0.0005, (dist - directDist) / speedOfSound);
          const dSamp = clamp(relTimeSec * sr, 1, sr * 0.6);
          if (dSamp > maxDelaySamp) maxDelaySamp = Math.ceil(dSamp);

          const gain = Math.pow(wallRefl, order) * (directDist / Math.max(directDist, dist));
          // 方位角から左右パンを算出
          const azim = Math.atan2(dx, Math.max(0.05, Math.abs(dy)));
          const pan = clamp(Math.sin(azim) * width, -1, 1);
          const [panL, panR] = panGains(pan);
          const polarity = (order % 2 === 1 ? -1 : 1);

          taps.push({ delaySamp: dSamp, gain, panL, panR, order, polarity });
        }
      }
    }

    let energySum = 0;
    for (const tp of taps) energySum += tp.gain * tp.gain;
    const normGain = 1 / Math.sqrt(Math.max(0.5, energySum));

    // 1 次・2 次反射ごとの壁吸音ローパス係数
    const cut1 = clamp(16000 * (1 - effAbsorb * 0.72), 900, sr * 0.44);
    const cut2 = clamp(10000 * (1 - effAbsorb * 0.84), 500, sr * 0.42);
    const a1 = 1 - Math.exp((-2 * Math.PI * cut1) / sr);
    const a2 = 1 - Math.exp((-2 * Math.PI * cut2) / sr);

    const bufLen = maxDelaySamp + 16;
    const bufM = new Float64Array(bufLen);
    let writeIdx = 0;

    let lp1L = 0;
    let lp1R = 0;
    let lp2L = 0;
    let lp2R = 0;

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mono = 0.5 * (inL + inR);
      const mix = clamp(mixStream.at(i), 0, 1);

      bufM[writeIdx] = mono;

      let o1L = 0;
      let o1R = 0;
      let o2L = 0;
      let o2R = 0;

      for (let k = 0; k < taps.length; k++) {
        const tp = taps[k]!;
        const sVal = readRingLin(bufM, writeIdx, tp.delaySamp) * tp.gain * tp.polarity;
        if (tp.order === 1) {
          o1L += sVal * tp.panL;
          o1R += sVal * tp.panR;
        } else {
          o2L += sVal * tp.panL;
          o2R += sVal * tp.panR;
        }
      }

      lp1L += a1 * (o1L - lp1L);
      lp1R += a1 * (o1R - lp1R);
      lp2L += a2 * (o2L - lp2L);
      lp2R += a2 * (o2R - lp2R);

      const wetL = (lp1L + lp2L) * normGain;
      const wetR = (lp1R + lp2R) * normGain;

      const dryScale = 1 - mix * (0.2 + distNorm * 0.45);
      out.left[i] = inL * dryScale + wetL * mix;
      out.right[i] = inR * dryScale + wetR * mix;

      writeIdx = (writeIdx + 1) % bufLen;
    }

    return out;
  },
});
