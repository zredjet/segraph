// space.doppler — 物理ドップラー通過ノード（通過ピッチシフト＋距離減衰＋空気高域吸収＋ステレオパン連動）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "space.doppler",
  summary: "音源が目の前を通過する物理ドップラーノード。伝播遅延ピッチ変化・距離減衰・空気高域吸収・左右パンを 1 ノードで同期させ、矢・魔法弾・斬撃・飛翔体の迫力を出す",
  inputs: {
    in: { doc: "通過させる音源" },
  },
  params: {
    motion: p.enum({
      values: ["leftToRight", "rightToLeft", "approach", "recede", "custom"],
      default: "leftToRight",
      doc: "移動軌道（custom のときは pos パラメータのアニメーションで自在に制御）",
    }),
    pos: p.number({
      default: 0,
      min: -1,
      max: 1,
      hardMin: -2,
      hardMax: 2,
      doc: "custom 時の現在位置（-1 左遠方 → 0 目の前最接近 → +1 右遠方）",
    }),
    span: p.number({
      default: 26,
      min: 2,
      max: 120,
      hardMin: 0.5,
      hardMax: 300,
      unit: "m",
      animatable: false,
      doc: "片側の移動距離（大きいほど高速通過になりドップラーピッチ変化が強い）",
    }),
    minDist: p.number({
      default: 3.0,
      min: 0.5,
      max: 20,
      hardMin: 0.2,
      hardMax: 60,
      unit: "m",
      animatable: false,
      doc: "最接近距離（小さいほど通過瞬間のピッチ急落と音量ピークが鋭い）",
    }),
    rolloff: p.number({
      default: 0.75,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 3,
      animatable: false,
      doc: "距離による音量減衰の強さ（0 で一定、1 で物理逆距離減衰）",
    }),
    airAbsorb: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "遠方での空気高域吸収の強さ（近いほど鮮明・遠いほどこもる）",
    }),
    panWidth: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "左右ステレオパン移動の広さ",
    }),
    speedOfSound: p.number({
      default: 343,
      min: 100,
      max: 1000,
      hardMin: 60,
      hardMax: 2000,
      animatable: false,
      doc: "音速（小さい値にするほど誇張された映画的ドップラーになる）",
    }),
  },
  example: {
    motion: "leftToRight",
    span: 32,
    minDist: 2.6,
    rolloff: 0.7,
    airAbsorb: 0.6,
    panWidth: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const motion = ctx.enum("motion");
    const posStream = ctx.number("pos");
    const span = ctx.number("span").first();
    const minDist = ctx.number("minDist").first();
    const rolloff = ctx.number("rolloff").first();
    const airAbsorb = ctx.number("airAbsorb").first();
    const panWidth = ctx.number("panWidth").first();
    const cSound = ctx.number("speedOfSound").first();

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const num = ctx.numSamples;
    const out = createStereoBuffer(total);
    const lpfL = new ZdfSvf();
    const lpfR = new ZdfSvf();

    // i=0 時点の伝播遅延を基準オフセットにすることで先頭無音をゼロに保ちつつ物理ドップラーシフトを正確に再現する
    const maxDist = Math.hypot(span, minDist);
    const initPos =
      motion === "leftToRight" || motion === "approach"
        ? -1
        : motion === "rightToLeft"
          ? 1
          : motion === "recede"
            ? 0
            : clamp(posStream.at(0), -2, 2);
    const initDist = Math.hypot(initPos * span, minDist);
    const initDelaySamples = ((initDist - minDist) / cSound) * sr;

    for (let i = 0; i < total; i++) {
      const cycIdx = ctx.loop ? i % num : i;
      const u = num > 1 ? cycIdx / (num - 1) : 0;

      let pNorm: number;
      if (motion === "leftToRight") {
        pNorm = -1 + 2 * u;
      } else if (motion === "rightToLeft") {
        pNorm = 1 - 2 * u;
      } else if (motion === "approach") {
        pNorm = -1 + u;
      } else if (motion === "recede") {
        pNorm = u;
      } else {
        pNorm = clamp(posStream.at(i), -2, 2);
      }

      const x = pNorm * span;
      const dist = Math.hypot(x, minDist);
      // 伝播遅延（最接近で 0、遠方で大きくなる）→ 読み出し位置シフトが物理ドップラーになる
      const propDelaySamples = ((dist - minDist) / cSound) * sr;
      const readPos = ctx.loop
        ? (((i + initDelaySamples - propDelaySamples) % total) + total) % total
        : clamp(i + (initDelaySamples - propDelaySamples), 0, total - 1);

      const idx = Math.floor(readPos);
      const frac = readPos - idx;
      let sL = hermiteAt(src.left, total, idx, frac);
      let sR = hermiteAt(src.right, total, idx, frac);

      // 空気高域吸収（遠いほどローパスが閉じる）
      if (airAbsorb > 0.001) {
        const normExtraDist = clamp((dist - minDist) / Math.max(1, maxDist - minDist), 0, 1);
        const cutoff = clamp(18000 * Math.pow(0.06 + (1 - airAbsorb) * 0.94, normExtraDist), 450, sr * 0.44);
        lpfL.setParams("lowpass", cutoff, 0.707, 0, sr);
        lpfR.setParams("lowpass", cutoff, 0.707, 0, sr);
        sL = lpfL.processSample(sL);
        sR = lpfR.processSample(sR);
      }

      // 距離減衰＋ステレオパン
      const distGain = Math.pow(minDist / Math.max(minDist, dist), rolloff);
      const pan = clamp((x / Math.max(0.001, dist)) * panWidth, -1, 1);
      const [gL, gR] = panGains(pan);
      const monoIn = 0.5 * (sL + sR);
      // 元のステレオ感も残しつつ移動定位を明確にする
      const mixL = sL * 0.45 + monoIn * 0.55;
      const mixR = sR * 0.45 + monoIn * 0.55;
      out.left[i] = mixL * distGain * gL;
      out.right[i] = mixR * distGain * gR;
    }

    return out;
  },
});
