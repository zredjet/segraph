// osc.basic: 基本波形発振器（PolyBLEP アンチエイリアス・FM 対応）

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { defineNode, p } from "../define";

function polyBlep(t: number, dt: number): number {
  if (dt <= 0) return 0;
  if (t < dt) {
    const u = t / dt;
    return u + u - u * u - 1;
  }
  if (t > 1 - dt) {
    const u = (t - 1) / dt;
    return u * u + u + u + 1;
  }
  return 0;
}

function sampleWave(wave: string, phase: number, dt: number, duty: number): number {
  switch (wave) {
    case "sine":
      return Math.sin(phase * Math.PI * 2);
    case "triangle": {
      // 0..1 位相からゼロ平均・ピーク ±1 の三角波（位相 0 で 0 から上昇）
      const p0 = (phase + 0.25) % 1;
      return 1 - 4 * Math.abs(p0 - 0.5);
    }
    case "saw": {
      let y = 2 * phase - 1;
      y -= polyBlep(phase, dt);
      return y;
    }
    case "square": {
      let y = phase < 0.5 ? 1 : -1;
      y += polyBlep(phase, dt);
      y -= polyBlep((phase + 0.5) % 1, dt);
      return y;
    }
    case "pulse": {
      const d = clamp(duty, 0.01, 0.99);
      let y = phase < d ? 1 : -1;
      y += polyBlep(phase, dt);
      y -= polyBlep((phase - d + 1) % 1, dt);
      // DC バイアスを打ち消して [-1, 1] 付近へ整える
      return y - (2 * d - 1);
    }
    default:
      return 0;
  }
}

export default defineNode({
  type: "osc.basic",
  summary: "基本波形発振器（sine / triangle / saw / square / pulse）。PolyBLEP アンチエイリアスと FM 入力に対応",
  inputs: {
    fm: { doc: "周波数変調（FM）入力信号", optional: true },
  },
  params: {
    wave: p.enum({ values: ["sine", "triangle", "saw", "square", "pulse"], default: "sine", doc: "波形の種類" }),
    freq: p.number({ default: 440, min: 20, max: 8000, hardMin: 1, hardMax: 22000, unit: "Hz", curve: "exp", doc: "基本周波数" }),
    duty: p.number({ default: 0.5, min: 0.05, max: 0.95, hardMin: 0.01, hardMax: 0.99, doc: "パルス幅（pulse のとき）" }),
    phase: p.number({ default: 0, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "初期位相（0〜1 で 1 周期）" }),
    fmDepth: p.number({ default: 0, min: 0, max: 4000, hardMin: 0, hardMax: 20000, unit: "Hz", doc: "FM 変調の深さ（fm 接続時）" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    wave: "sine",
    freq: { from: 180, to: 42, start: 0, end: 0.09, ease: "outExpo", curve: "exp" },
    gain: -3,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const wave = ctx.enum("wave");
    const freqStream = ctx.number("freq");
    const dutyStream = ctx.number("duty");
    const initPhase = ctx.number("phase").first();
    const fmDepthStream = ctx.number("fmDepth");
    const gainStream = ctx.number("gain");
    const fm = ctx.inputs.fm ?? null;

    const sr = ctx.sampleRate;
    const nyquistLimit = sr * 0.45;
    let phL = ((initPhase % 1) + 1) % 1;
    let phR = phL;

    for (let i = 0; i < ctx.totalSamples; i++) {
      const baseFreq = freqStream.at(i);
      const duty = dutyStream.at(i);
      const g = dbToGain(gainStream.at(i));

      if (fm === null) {
        const f = clamp(baseFreq, 0, nyquistLimit);
        const dt = f / sr;
        const y = sampleWave(wave, phL, dt, duty) * g;
        out.left[i] = y;
        out.right[i] = y;
        phL += dt;
        if (phL >= 1) phL -= Math.floor(phL);
      } else {
        const depth = fmDepthStream.at(i);
        const fL = clamp(baseFreq + fm.left[i]! * depth, 0, nyquistLimit);
        const fR = clamp(baseFreq + fm.right[i]! * depth, 0, nyquistLimit);
        const dtL = fL / sr;
        const dtR = fR / sr;
        out.left[i] = sampleWave(wave, phL, dtL, duty) * g;
        out.right[i] = sampleWave(wave, phR, dtR, duty) * g;
        phL += dtL;
        phR += dtR;
        if (phL >= 1) phL -= Math.floor(phL);
        if (phR >= 1) phR -= Math.floor(phR);
      }
    }
    return out;
  },
});
