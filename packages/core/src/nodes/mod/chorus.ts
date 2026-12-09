// mod.chorus — ステレオ・マルチボイスコーラス／フランジャー（魔法オーラ・光輝・シンセ厚み・ダーク空間用）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { hermiteAt } from "../../dsp/wav";
import { defineNode, p } from "../define";

export default defineNode({
  type: "mod.chorus",
  summary: "複数位相の変調ディレイで豊かな厚みとステレオ広がりを作るコーラス／フランジャー（短い delayMs でフランジャー、10〜24ms でコーラス）",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    voices: p.int({
      default: 4,
      min: 2,
      max: 6,
      hardMin: 1,
      hardMax: 8,
      doc: "重ねる変調ボイス数",
    }),
    rate: p.number({
      default: 1.2,
      min: 0.1,
      max: 12,
      hardMin: 0.05,
      hardMax: 30,
      unit: "Hz",
      curve: "exp",
      doc: "揺れの速度（loop 時は自動で整数周期に同期）",
    }),
    delayMs: p.number({
      default: 12,
      min: 1.5,
      max: 35,
      hardMin: 0.5,
      hardMax: 60,
      unit: "ms",
      animatable: false,
      doc: "中心ディレイ時間（1.5〜4ms でフランジャー、10〜24ms でコーラス）",
    }),
    depthMs: p.number({
      default: 4.5,
      min: 0.2,
      max: 15,
      hardMin: 0,
      hardMax: 25,
      unit: "ms",
      doc: "ディレイ揺らぎの深さ",
    }),
    feedback: p.number({
      default: 0.18,
      min: -0.8,
      max: 0.8,
      hardMin: -0.92,
      hardMax: 0.92,
      doc: "帰還量（上げるほどフランジャー的な金属うねりが強まる）",
    }),
    spread: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "各ボイスの左右ステレオ配置幅",
    }),
    tone: p.number({
      default: 8500,
      min: 1000,
      max: 18000,
      hardMin: 300,
      hardMax: 20000,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "ウェット音のローパス（アナログ BBD 風の温かみ調整）",
    }),
    mix: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とコーラス音の混合比",
    }),
  },
  example: {
    voices: 4,
    rate: 1.5,
    delayMs: 13,
    depthMs: 4.5,
    feedback: 0.15,
    spread: 0.85,
    mix: 0.48,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const voices = ctx.int("voices");
    const rateStream = ctx.number("rate");
    const delayMs = ctx.number("delayMs").first();
    const depthStream = ctx.number("depthMs");
    const fbStream = ctx.number("feedback");
    const spread = ctx.number("spread").first();
    const toneHz = ctx.number("tone").first();
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const maxDelaySamp = Math.max(64, Math.ceil(((delayMs + 30) / 1000) * sr) + 8);
    const bufL = new Float64Array(maxDelaySamp);
    const bufR = new Float64Array(maxDelaySamp);

    const out = createStereoBuffer(total);
    const lpfL = new ZdfSvf();
    const lpfR = new ZdfSvf();
    lpfL.setParams("lowpass", clamp(toneHz, 300, sr * 0.44), 0.707, 0, sr);
    lpfR.setParams("lowpass", clamp(toneHz, 300, sr * 0.44), 0.707, 0, sr);

    // 各ボイスの初期位相とパンを均等分散
    const voicePhases = new Float64Array(voices);
    const voicePanL = new Float64Array(voices);
    const voicePanR = new Float64Array(voices);
    for (let v = 0; v < voices; v++) {
      voicePhases[v] = v / voices;
      const pan = voices === 1 ? 0 : ((v / (voices - 1)) * 2 - 1) * spread;
      const [gL, gR] = panGains(pan);
      voicePanL[v] = gL;
      voicePanR[v] = gR;
    }
    const voiceNorm = 1 / Math.sqrt(voices);

    // loop 時は整数周期へスナップして継ぎ目ゼロにする
    const snappedLoopRate =
      ctx.loop && rateStream.isConstant
        ? Math.max(1, Math.round(rateStream.first() * ctx.duration)) / ctx.duration
        : null;

    let writeIdx = 0;
    let phase = 0;
    let prevWetL = 0;
    let prevWetR = 0;
    const tau = Math.PI * 2;

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const fb = clamp(fbStream.at(i), -0.92, 0.92);
      const depthSamp = Math.min((depthStream.at(i) / 1000) * sr, ((delayMs - 0.3) / 1000) * sr);
      const baseSamp = (delayMs / 1000) * sr;

      bufL[writeIdx] = Math.tanh(inL + prevWetL * fb);
      bufR[writeIdx] = Math.tanh(inR + prevWetR * fb);

      let sumL = 0;
      let sumR = 0;
      for (let v = 0; v < voices; v++) {
        const lfo = Math.sin((phase + voicePhases[v]!) * tau);
        const dSamp = clamp(baseSamp + lfo * Math.max(0, depthSamp), 1, maxDelaySamp - 3);
        let rPos = writeIdx - dSamp;
        if (rPos < 0) rPos += maxDelaySamp;
        const idx = Math.floor(rPos);
        const frac = rPos - idx;
        // 循環境界を安全に扱うため 4 点エルミートを手動計算
        const i0 = (idx - 1 + maxDelaySamp) % maxDelaySamp;
        const i1 = idx % maxDelaySamp;
        const i2 = (idx + 1) % maxDelaySamp;
        const i3 = (idx + 2) % maxDelaySamp;
        const sL = hermite4(bufL[i0]!, bufL[i1]!, bufL[i2]!, bufL[i3]!, frac);
        const sR = hermite4(bufR[i0]!, bufR[i1]!, bufR[i2]!, bufR[i3]!, frac);
        const mono = 0.5 * (sL + sR);
        sumL += (sL * 0.4 + mono * 0.6) * voicePanL[v]!;
        sumR += (sR * 0.4 + mono * 0.6) * voicePanR[v]!;
      }

      const wetL = lpfL.processSample(sumL * voiceNorm);
      const wetR = lpfR.processSample(sumR * voiceNorm);
      prevWetL = wetL;
      prevWetR = wetR;

      const m = clamp(mixStream.at(i), 0, 1);
      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;

      writeIdx++;
      if (writeIdx >= maxDelaySamp) writeIdx = 0;
      const rate = snappedLoopRate ?? clamp(rateStream.at(i), 0.05, 30);
      phase += rate / sr;
      if (phase >= 1) phase -= Math.floor(phase);
    }

    // hermiteAt の参照保持（未使用警告回避不要だが明示的にローカル hermite4 を使用）
    void hermiteAt;
    return out;
  },
});

function hermite4(y0: number, y1: number, y2: number, y3: number, t: number): number {
  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * t + c2) * t + c1) * t + c0;
}
