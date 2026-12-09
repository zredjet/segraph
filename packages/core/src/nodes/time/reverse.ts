// time.reverse — 逆再生＆リバーススウェル（吸い込み・逆残響・ホラー／魔法タメ演出用）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "time.reverse",
  summary: "入力音声を逆再生し、吸い込みスウェルやリバース残響・タメ演出を作る（末尾無音の自動トリム対応）",
  inputs: {
    in: { doc: "逆再生する入力音声" },
  },
  params: {
    start: p.number({
      default: 0,
      min: 0,
      max: 60,
      hardMin: 0,
      hardMax: 300,
      unit: "s",
      animatable: false,
      doc: "逆再生する入力区間の開始時刻",
    }),
    end: p.number({
      default: 0,
      min: 0,
      max: 60,
      hardMin: 0,
      hardMax: 300,
      unit: "s",
      animatable: false,
      doc: "逆再生する入力区間の終了時刻（0 のときは全体の末尾まで）",
    }),
    trimSilence: p.enum({
      values: ["on", "off"],
      default: "on",
      doc: "on で入力末尾の無音（-46dB 未満）を自動カットして先頭無音を防ぐ",
    }),
    swell: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      animatable: false,
      doc: "末尾へ向かって吸い込むように立ち上げるスウェル指数カーブ（0 で純粋な逆再生）",
    }),
    fadeIn: p.number({
      default: 0.005,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 5,
      unit: "s",
      animatable: false,
      doc: "逆再生先頭のクリック防止フェードイン",
    }),
    fadeOut: p.number({
      default: 0.006,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 5,
      unit: "s",
      animatable: false,
      doc: "逆再生末尾のクリック防止フェードアウト",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と逆再生音の混合比",
    }),
  },
  example: {
    trimSilence: "on",
    swell: 1.4,
    fadeIn: 0.004,
    fadeOut: 0.008,
    mix: 1,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const startSec = ctx.number("start").first();
    const endSec = ctx.number("end").first();
    const trimSilence = ctx.enum("trimSilence") === "on";
    const swell = ctx.number("swell").first();
    const fadeInSec = ctx.number("fadeIn").first();
    const fadeOutSec = ctx.number("fadeOut").first();
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const rawStart = clamp(Math.floor(startSec * sr), 0, Math.max(0, total - 1));
    const rawEnd =
      endSec > startSec + 0.001
        ? clamp(Math.floor(endSec * sr), rawStart + 1, total)
        : total;

    // 末尾無音を自動トリムすることで、減衰系 SE や残響を逆再生しても先頭無音が出ない
    // swell > 0 のときはスウェル先頭減衰を加味した閾値でトリムする
    const swellFloor = swell > 0 ? 0.22 : 1;
    let activeEnd = rawEnd;
    if (trimSilence) {
      const thresh = swell > 0 ? 0.026 : 0.006;
      let found = -1;
      for (let i = rawEnd - 1; i >= rawStart; i--) {
        if (Math.abs(src.left[i]!) >= thresh || Math.abs(src.right[i]!) >= thresh) {
          found = i + 1;
          break;
        }
      }
      if (found > rawStart + 16) {
        activeEnd = found;
      }
    }

    const revLen = Math.max(1, activeEnd - rawStart);
    const fadeInSamp = Math.min(Math.floor(revLen * 0.45), Math.round(fadeInSec * sr));
    const fadeOutSamp = Math.min(Math.floor(revLen * 0.45), Math.round(fadeOutSec * sr));

    for (let i = 0; i < total; i++) {
      const m = clamp(mixStream.at(i), 0, 1);
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;

      let revL = 0;
      let revR = 0;
      if (i < revLen) {
        const srcIdx = activeEnd - 1 - i;
        const progress = revLen > 1 ? i / (revLen - 1) : 1;
        let env = swell > 0 ? swellFloor + (1 - swellFloor) * Math.pow(progress, swell) : 1;
        if (fadeInSamp > 0 && i < fadeInSamp) {
          const u = i / fadeInSamp;
          env *= 0.5 - 0.5 * Math.cos(Math.PI * u);
        }
        if (fadeOutSamp > 0 && i >= revLen - fadeOutSamp) {
          const rem = revLen - 1 - i;
          const u = rem / fadeOutSamp;
          env *= 0.5 - 0.5 * Math.cos(Math.PI * u);
        }
        revL = src.left[srcIdx]! * env;
        revR = src.right[srcIdx]! * env;
      }

      out.left[i] = dryL * (1 - m) + revL * m;
      out.right[i] = dryR * (1 - m) + revR * m;
    }

    return out;
  },
});
