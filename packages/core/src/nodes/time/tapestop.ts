// time.tapestop — テープストップ／スピンアップ／一時スローダウン（電源ダウン・時間停止・バレットタイム用）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "time.tapestop",
  summary: "再生速度を滑らかに減速・停止・立ち上げする時間演出ノード（電源ダウン・時間停止・バレットタイム用）",
  inputs: {
    in: { doc: "速度変化させる入力音声" },
  },
  params: {
    mode: p.enum({
      values: ["stop", "start", "slowdown"],
      default: "stop",
      doc: "動作モード（stop=減速停止, start=停止から加速立ち上げ, slowdown=一時減速して復帰）",
    }),
    at: p.number({
      default: 0.12,
      min: 0,
      max: 60,
      hardMin: 0,
      hardMax: 300,
      unit: "s",
      animatable: false,
      doc: "減速または加速の開始時刻",
    }),
    time: p.number({
      default: 0.42,
      min: 0.01,
      max: 10,
      hardMin: 0.005,
      hardMax: 30,
      unit: "s",
      animatable: false,
      doc: "減速・加速にかける時間",
    }),
    curve: p.number({
      default: 1.8,
      min: 0.3,
      max: 6,
      hardMin: 0.15,
      hardMax: 10,
      animatable: false,
      doc: "速度変化カーブの急さ（1 で直線、大きいほど後半で急激に落ちる）",
    }),
    minSpeed: p.number({
      default: 0.02,
      min: 0,
      max: 0.9,
      hardMin: 0,
      hardMax: 0.98,
      animatable: false,
      doc: "最低再生速度（0 で完全停止、0.25 程度でスローモーション維持）",
    }),
    muteOnStop: p.enum({
      values: ["on", "off"],
      default: "on",
      doc: "stop モードで減速完了後に滑らかにミュートするか",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音と処理音の混合比",
    }),
  },
  example: {
    mode: "stop",
    at: 0.1,
    time: 0.45,
    curve: 1.9,
    minSpeed: 0.02,
    muteOnStop: "on",
    mix: 1,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const mode = ctx.enum("mode");
    const atSec = ctx.number("at").first();
    const timeSec = Math.max(0.005, ctx.number("time").first());
    const curve = ctx.number("curve").first();
    const minSpeed = clamp(ctx.number("minSpeed").first(), 0, 0.98);
    const muteOnStop = ctx.enum("muteOnStop") === "on";
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const startSamp = Math.round(atSec * sr);
    const spanSamp = Math.max(1, Math.round(timeSec * sr));
    const muteFadeSamp = Math.max(16, Math.round(0.015 * sr));

    let readPos = 0;

    for (let i = 0; i < total; i++) {
      let speed = 1;
      let env = 1;

      if (mode === "stop") {
        if (i < startSamp) {
          speed = 1;
        } else if (i < startSamp + spanSamp) {
          const u = (i - startSamp) / spanSamp;
          const shaped = Math.pow(u, curve);
          speed = 1 - (1 - minSpeed) * shaped;
          if (muteOnStop && i > startSamp + spanSamp - muteFadeSamp) {
            const rem = (startSamp + spanSamp - i) / muteFadeSamp;
            env = clamp(rem, 0, 1);
          }
        } else {
          speed = minSpeed;
          env = muteOnStop ? 0 : 1;
        }
      } else if (mode === "start") {
        if (i < startSamp) {
          speed = Math.max(minSpeed, 0.08);
        } else if (i < startSamp + spanSamp) {
          const u = (i - startSamp) / spanSamp;
          const shaped = 1 - Math.pow(1 - u, curve);
          speed = minSpeed + (1 - minSpeed) * shaped;
        } else {
          speed = 1;
        }
      } else {
        // slowdown: 一時的に minSpeed まで減速して再び通常速度へ戻る（バレットタイム）
        if (i >= startSamp && i < startSamp + spanSamp) {
          const u = (i - startSamp) / spanSamp;
          const dip = Math.pow(Math.sin(Math.PI * u), curve);
          speed = 1 - (1 - minSpeed) * dip;
        } else {
          speed = 1;
        }
      }

      const clampedPos = clamp(readPos, 0, Math.max(0, total - 1));
      const idx0 = Math.floor(clampedPos);
      const frac = clampedPos - idx0;
      const wetL = hermiteAt(src.left, total, idx0, frac) * env;
      const wetR = hermiteAt(src.right, total, idx0, frac) * env;
      const m = clamp(mixStream.at(i), 0, 1);

      out.left[i] = src.left[i]! * (1 - m) + wetL * m;
      out.right[i] = src.right[i]! * (1 - m) + wetR * m;

      readPos += speed;
    }

    return out;
  },
});
