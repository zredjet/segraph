// audio.load: 既存 WAV 音声ファイルの読み込み・トリム・リサンプル・速度／逆再生加工（フォーリー／ボイス加工用）

import { createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "audio.load",
  summary: "既存の WAV 音声を読み込み、トリム・速度変更・逆再生を行って後段のエフェクトへ流す（フォーリー／ボイス加工用）",
  inputs: {},
  params: {
    file: p.file({ doc: "グラフファイルからの相対 WAV パス（--audio 指定時は上書き）" }),
    start: p.number({ default: 0, min: 0, max: 10, hardMin: 0, hardMax: 120, unit: "s", animatable: false, doc: "読み込み開始位置のトリム" }),
    speed: p.number({ default: 1.0, min: 0.25, max: 4.0, hardMin: 0.1, hardMax: 8.0, animatable: false, doc: "再生速度倍率（ピッチと尺が同時に変化）" }),
    reverse: p.bool({ default: false, doc: "逆再生する" }),
    loopAudio: p.bool({ default: false, doc: "入力 WAV を末尾から先頭へ繰り返し再生する" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    file: "assets/voice-sample.wav",
    start: 0,
    speed: 1.0,
    reverse: false,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const asset = ctx.audioAsset("file");
    if (!asset || asset.length === 0) return out;

    const startSec = ctx.number("start").first();
    const speed = ctx.number("speed").first();
    const reverse = ctx.bool("reverse");
    const loopAudio = ctx.bool("loopAudio");
    const gainStream = ctx.number("gain");

    const srcSr = asset.sampleRate;
    const dstSr = ctx.sampleRate;
    const srcLen = asset.length;
    const startSample = Math.min(srcLen - 1, Math.max(0, startSec * srcSr));
    const availLen = Math.max(1, srcLen - startSample);
    const step = (srcSr / dstSr) * speed;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const inCycle = ctx.loop ? i % ctx.numSamples : i;
      let offset = inCycle * step;
      if (loopAudio) {
        offset = offset % availLen;
      } else if (offset >= availLen) {
        continue;
      }
      const pos = reverse ? (srcLen - 1 - offset) : (startSample + offset);
      if (pos < 0 || pos >= srcLen) continue;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const g = dbToGain(gainStream.at(i));
      out.left[i] = hermiteAt(asset.left, srcLen, idx, frac) * g;
      out.right[i] = hermiteAt(asset.right, srcLen, idx, frac) * g;
    }

    return out;
  },
});
