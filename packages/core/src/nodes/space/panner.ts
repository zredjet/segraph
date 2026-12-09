// space.panner — 2D/3D 軌道（周回・通過・接近・ジグザグ・弧・カスタム座標）に沿って ITD・頭部影・距離減衰・空気吸収を連動移動させるムービング空間パンナー（loop: true 周回自動同期）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function evalTrajectory(
  trajectory: string,
  u: number,
  cycles: number,
  radius: number,
  customX: number,
  customY: number,
): readonly [number, number] {
  const tau = Math.PI * 2;
  const ang = u * cycles * tau;
  switch (trajectory) {
    case "orbit":
      return [Math.sin(ang) * radius, Math.cos(ang) * radius];
    case "flyby": {
      const s = u * 2 - 1; // -1 → +1
      return [s * radius * 2.4, Math.max(0.45, radius * 0.45)];
    }
    case "approach": {
      const y = radius * (2.6 - u * 2.25);
      return [Math.sin(u * Math.PI) * radius * 0.35, Math.max(0.35, y)];
    }
    case "zigzag":
      return [Math.sin(ang * 2) * radius * 1.1, Math.max(0.45, radius * (0.65 + 0.55 * Math.cos(ang)))];
    case "arc": {
      const a = (u - 0.5) * Math.PI * 1.15;
      return [Math.sin(a) * radius, Math.cos(a) * radius];
    }
    default:
      return [customX * radius, customY * radius];
  }
}

export default defineNode({
  type: "space.panner",
  summary: "周回・通過・接近・ジグザグ・弧・カスタム座標の 2D 軌道に沿って ITD（両耳時間差）・頭部影 LPF・距離減衰・空気吸収を連動移動させる空間パンナー（loop: true 対応）",
  inputs: {
    in: { doc: "空間軌道上を移動させる入力音声" },
  },
  params: {
    trajectory: p.enum({
      values: ["orbit", "flyby", "approach", "zigzag", "arc", "custom"],
      default: "orbit",
      doc: "移動軌道（orbit=周囲旋回, flyby=左→右高速通過, approach=遠方から接近, zigzag=蛇行接近, arc=前方弧描き, custom=x/y 自由アニメ）",
    }),
    speed: p.number({
      default: 1.0,
      min: 0.1,
      max: 6.0,
      hardMin: 0.05,
      hardMax: 16.0,
      animatable: false,
      doc: "軌道速度（loop: true の orbit / zigzag では自動的に整数周回へ同期）",
    }),
    radius: p.number({
      default: 2.4,
      min: 0.4,
      max: 25,
      hardMin: 0.2,
      hardMax: 80,
      unit: "m",
      animatable: false,
      doc: "軌道の基準半径・距離スケール",
    }),
    x: p.number({
      default: 0,
      min: -3,
      max: 3,
      hardMin: -10,
      hardMax: 10,
      doc: "custom 軌道時の正規化 X 座標（-左 / +右）",
    }),
    y: p.number({
      default: 1.0,
      min: -3,
      max: 3,
      hardMin: -10,
      hardMax: 10,
      doc: "custom 軌道時の正規化 Y 座標（+前方 / -背後）",
    }),
    itd: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "両耳時間差（ITD）＆頭部影の強さ（下げるとモノラル耐性を保ちつつ滑らかに定位）",
    }),
    airAbsorb: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "遠距離・背後通過時の高域空気吸収の強さ",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ドライ／ウェット混合比",
    }),
  },
  example: {
    trajectory: "orbit",
    speed: 1.0,
    radius: 2.2,
    itd: 0.65,
    airAbsorb: 0.6,
    mix: 1.0,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const trajectory = ctx.enum("trajectory");
    const speed = clamp(ctx.number("speed").first(), 0.05, 16);
    const radius = clamp(ctx.number("radius").first(), 0.2, 80);
    const xStream = ctx.number("x");
    const yStream = ctx.number("y");
    const itdAmt = clamp(ctx.number("itd").first(), 0, 1);
    const airAbsorb = clamp(ctx.number("airAbsorb").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const nCycle = Math.max(1, ctx.numSamples);
    const out = createStereoBuffer(total);

    const cycles = ctx.loop ? Math.max(1, Math.round(speed)) : speed;
    const maxDelaySamp = Math.max(64, Math.round(sr * 0.004));
    const bufLen = maxDelaySamp + 16;
    const delayBuf = new Float64Array(bufLen);
    let wr = 0;

    const shadowLpL = new ZdfSvf();
    const shadowLpR = new ZdfSvf();
    const airLpL = new ZdfSvf();
    const airLpR = new ZdfSvf();

    const updateStride = 16;
    let curDelayL = 4;
    let curDelayR = 4;
    let curGainL = 0.707;
    let curGainR = 0.707;

    for (let i = 0; i < total; i++) {
      const u = ctx.loop ? (i % nCycle) / nCycle : total > 1 ? i / (total - 1) : 0;
      const mono = (src.left[i]! + src.right[i]!) * 0.5;
      const sideRaw = (src.left[i]! - src.right[i]!) * 0.5;
      const m = clamp(mixStream.at(i), 0, 1);

      if (i % updateStride === 0) {
        const [px, py] = evalTrajectory(trajectory, u, cycles, radius, xStream.at(i), yStream.at(i));
        const dist = Math.max(0.35, Math.hypot(px, py));
        const sinAz = clamp(px / dist, -1, 1);
        const rearFactor = py < 0 ? clamp(-py / dist, 0, 1) : 0;

        // 穏やかな距離減衰（遠距離でも音が消え過ぎないゲーム向けカーブ）
        const distGain = clamp(1.18 / Math.pow(Math.max(0.75, dist / Math.max(0.8, radius * 0.72)), 0.52), 0.22, 1.28);

        // 左右レベル差（ILD）＋ ITD（最大 0.55ms でモノラル位相崩れを抑えつつ立体定位）
        const angle = (sinAz * 0.44 + 0.5) * Math.PI * 0.5;
        curGainL = Math.cos(angle) * distGain * 1.15;
        curGainR = Math.sin(angle) * distGain * 1.15;

        const maxItdSamp = 0.00055 * sr * itdAmt;
        const baseDelay = Math.round(maxItdSamp) + 4;
        curDelayL = clamp(baseDelay + Math.max(0, sinAz) * maxItdSamp, 1, maxDelaySamp);
        curDelayR = clamp(baseDelay + Math.max(0, -sinAz) * maxItdSamp, 1, maxDelaySamp);

        // 頭部影 LPF（反対側の耳を丸める）＋背後／遠距離の空気吸収 LPF
        const shadowCutL = clamp(nyquist * (1 - Math.max(0, sinAz) * 0.62 * itdAmt), 1800, nyquist);
        const shadowCutR = clamp(nyquist * (1 - Math.max(0, -sinAz) * 0.62 * itdAmt), 1800, nyquist);
        shadowLpL.setParams("lowpass", shadowCutL, 0.707, 0, sr);
        shadowLpR.setParams("lowpass", shadowCutR, 0.707, 0, sr);

        const distNorm = clamp(Math.log2(1 + dist / 1.8) / 4.2, 0, 1);
        const airCut = clamp(nyquist * (1 - (distNorm * 0.55 + rearFactor * 0.34) * airAbsorb), 1200, nyquist);
        airLpL.setParams("lowpass", airCut, 0.707, 0, sr);
        airLpR.setParams("lowpass", airCut, 0.707, 0, sr);
      }

      delayBuf[wr] = mono;

      const readFrac = (dSamp: number): number => {
        const i0 = Math.floor(dSamp);
        const frac = dSamp - i0;
        let p0 = wr - i0;
        if (p0 < 0) p0 += bufLen;
        let p1 = p0 - 1;
        if (p1 < 0) p1 += bufLen;
        return delayBuf[p0]! * (1 - frac) + delayBuf[p1]! * frac;
      };

      const dL = readFrac(curDelayL);
      const dR = readFrac(curDelayR);
      wr++;
      if (wr >= bufLen) wr = 0;

      // 元入力のステレオ幅も少し残しつつ軌道位置へ空間配置
      const wetL = airLpL.processSample(shadowLpL.processSample(dL * curGainL + sideRaw * 0.25));
      const wetR = airLpR.processSample(shadowLpR.processSample(dR * curGainR - sideRaw * 0.25));

      out.left[i] = src.left[i]! * (1 - m) + wetL * m;
      out.right[i] = src.right[i]! * (1 - m) + wetR * m;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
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
