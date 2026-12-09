// dyn.compress: ステレオリンク・ソフトニー・サイドチェイン対応コンプレッサー

import { clamp, createStereoBuffer, dbToGain, gainToDb } from "../../dsp/buffer";
import { defineNode, p } from "../define";

export default defineNode({
  type: "dyn.compress",
  summary: "ステレオリンク・コンプレッサー（サイドチェイン対応）。爆発の一体感付与・無線音圧揃え・残響ダッキング用",
  inputs: {
    in: { doc: "圧縮する入力音声" },
    sidechain: { doc: "外部トリガー信号（接続時はこの音量に応じてダッキング圧縮する）", optional: true },
  },
  params: {
    threshold: p.number({ default: -16, min: -48, max: 0, hardMin: -72, hardMax: 0, unit: "dB", animatable: false, doc: "圧縮が始まるしきい値" }),
    ratio: p.number({ default: 4, min: 1, max: 20, hardMin: 1, hardMax: 40, animatable: false, doc: "圧縮比（4 で 4:1）" }),
    attack: p.number({ default: 0.005, min: 0.0005, max: 0.2, hardMin: 0.0002, hardMax: 1.0, unit: "s", animatable: false, doc: "圧縮のアタック時間（長めで頭を残す）" }),
    release: p.number({ default: 0.08, min: 0.01, max: 1.0, hardMin: 0.005, hardMax: 3.0, unit: "s", animatable: false, doc: "圧縮のリカバリ時間" }),
    knee: p.number({ default: 4, min: 0, max: 12, hardMin: 0, hardMax: 24, unit: "dB", animatable: false, doc: "ソフトニー幅" }),
    makeup: p.number({ default: 0, min: -12, max: 24, hardMin: -24, hardMax: 36, unit: "dB", doc: "圧縮後のメイクアップゲイン" }),
  },
  example: {
    threshold: -14,
    ratio: 4.5,
    attack: 0.008,
    release: 0.09,
    makeup: 3,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const sc = ctx.inputs.sidechain ?? src;
    const out = createStereoBuffer(ctx.totalSamples);

    const threshold = ctx.number("threshold").first();
    const ratio = ctx.number("ratio").first();
    const attackSec = ctx.number("attack").first();
    const releaseSec = ctx.number("release").first();
    const knee = ctx.number("knee").first();
    const makeupStream = ctx.number("makeup");

    const sr = ctx.sampleRate;
    const atkCoeff = Math.exp(-1 / Math.max(1, attackSec * sr));
    const relCoeff = Math.exp(-1 / Math.max(1, releaseSec * sr));
    const slope = 1 - 1 / Math.max(1, ratio);
    const halfKnee = knee * 0.5;
    let grDb = 0;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const det = Math.max(Math.abs(sc.left[i]!), Math.abs(sc.right[i]!));
      const inDb = det > 1e-6 ? gainToDb(det) : -120;
      const over = inDb - threshold;

      let targetGr = 0;
      if (knee > 0.01 && over > -halfKnee && over < halfKnee) {
        const x = over + halfKnee;
        targetGr = (slope * x * x) / (2 * knee);
      } else if (over >= halfKnee) {
        targetGr = slope * over;
      }

      if (targetGr > grDb) {
        grDb = targetGr + atkCoeff * (grDb - targetGr);
      } else {
        grDb = targetGr + relCoeff * (grDb - targetGr);
      }

      const g = dbToGain(makeupStream.at(i) - clamp(grDb, 0, 72));
      out.left[i] = src.left[i]! * g;
      out.right[i] = src.right[i]! * g;
    }

    return out;
  },
});
