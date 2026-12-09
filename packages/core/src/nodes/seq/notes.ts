// seq.notes: ノートシーケンサ（UI・コイン・ジングル・連打）

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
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

function oscSample(wave: string, phase: number, dt: number, duty: number): number {
  switch (wave) {
    case "sine":
      return Math.sin(phase * Math.PI * 2);
    case "triangle": {
      const p0 = (phase + 0.25) % 1;
      return 1 - 4 * Math.abs(p0 - 0.5);
    }
    case "saw":
      return 2 * phase - 1 - polyBlep(phase, dt);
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
      return y - (2 * d - 1);
    }
    default:
      return 0;
  }
}

export default defineNode({
  type: "seq.notes",
  summary: "音名・時刻・長さの列からメロディやアルペジオを合成する。コイン・UI 決定・エラー音・ファンファーレ用",
  inputs: {},
  params: {
    notes: p.notes({ minCount: 1, maxCount: 64, doc: "ノート配列（{ at, freq, dur, gain?, release?, pan? }）" }),
    wave: p.enum({ values: ["sine", "triangle", "saw", "square", "pulse", "fm_bell"], default: "triangle", doc: "波形の種類（fm_bell は金属・鐘系の 2-OP FM チャイム）" }),
    duty: p.number({ default: 0.5, min: 0.05, max: 0.95, hardMin: 0.01, hardMax: 0.99, animatable: false, doc: "パルス幅（pulse のとき）" }),
    brightness: p.number({ default: 0.65, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "倍音の明るさ（1 で原波形、低いほど柔らかい）" }),
    attack: p.number({ default: 0.003, min: 0, max: 0.2, hardMin: 0, hardMax: 5, unit: "s", animatable: false, doc: "各ノートの立ち上がり時間" }),
    decay: p.number({ default: 0.15, min: 0.005, max: 3.0, hardMin: 0.001, hardMax: 15, unit: "s", animatable: false, doc: "各ノートの減衰時間" }),
    sustain: p.number({ default: 0.2, min: 0, max: 1, hardMin: 0, hardMax: 1, animatable: false, doc: "ノート持続中の音量比" }),
    release: p.number({ default: 0.06, min: 0.002, max: 3.0, hardMin: 0.001, hardMax: 15, unit: "s", animatable: false, doc: "ノート終了後の余韻時間" }),
    fmIndex: p.number({ default: 0, min: 0, max: 10, hardMin: 0, hardMax: 24, animatable: false, doc: "FM 倍音の深さ（0 で無効、上げると鐘・クリスタル的な倍音が付く）" }),
    fmRatio: p.number({ default: 2.0, min: 0.5, max: 8, hardMin: 0.1, hardMax: 16, animatable: false, doc: "FM モジュレータ比（fm_bell または fmIndex > 0 のとき）" }),
    vibratoRate: p.number({ default: 5.5, min: 0.5, max: 20, hardMin: 0.1, hardMax: 40, unit: "Hz", animatable: false, doc: "ビブラートの揺れ速度" }),
    vibratoDepth: p.number({ default: 0, min: 0, max: 100, hardMin: 0, hardMax: 400, unit: "c", animatable: false, doc: "ビブラートの深さ（セント、0 で無効）" }),
    glide: p.number({ default: 0, min: 0, max: 0.5, hardMin: 0, hardMax: 3.0, unit: "s", animatable: false, doc: "前ノート音程からのポルタメント滑走時間（0 で無効）" }),
    poly: p.bool({ default: true, doc: "複数ノートの重なりを許す（false で単音切替）" }),
    gain: p.number({ default: 0, min: -48, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "全体ゲイン" }),
  },
  example: {
    wave: "triangle",
    notes: [
      { at: 0, freq: "note('B5')", dur: 0.075 },
      { at: 0.07, freq: "note('E6')", dur: 0.32 },
    ],
    attack: 0.002,
    decay: 0.25,
    sustain: 0.15,
    release: 0.08,
  },
  process(ctx) {
    const out = createStereoBuffer(ctx.totalSamples);
    const notes = ctx.notes("notes");
    const wave = ctx.enum("wave");
    const duty = ctx.number("duty").first();
    const brightness = ctx.number("brightness").first();
    const attack = ctx.number("attack").first();
    const decay = ctx.number("decay").first();
    const sustain = ctx.number("sustain").first();
    const release = ctx.number("release").first();
    const fmIndexRaw = ctx.number("fmIndex").first();
    const fmRatio = ctx.number("fmRatio").first();
    const vibratoRate = ctx.number("vibratoRate").first();
    const vibratoDepth = ctx.number("vibratoDepth").first();
    const glide = ctx.number("glide").first();
    const poly = ctx.bool("poly");
    const gainStream = ctx.number("gain");

    const isFmBell = wave === "fm_bell";
    const effectiveFmIndex = isFmBell ? (fmIndexRaw > 0 ? fmIndexRaw : 4.2) : fmIndexRaw;
    const effectiveFmRatio = isFmBell && fmRatio === 2.0 ? 2.756 : fmRatio;
    const hasEnhanced = isFmBell || effectiveFmIndex > 0 || vibratoDepth > 0 || glide > 0;

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.45;
    const sorted = [...notes].sort((a, b) => a.at - b.at);
    const cycles = ctx.loop ? 3 : 1;
    const tau = Math.PI * 2;

    for (let c = 0; c < cycles; c++) {
      const cycleOffset = c * ctx.duration;
      for (let idx = 0; idx < sorted.length; idx++) {
        const ev = sorted[idx]!;
        const startSec = cycleOffset + ev.at;
        let effectiveDur = ev.dur;
        if (!poly && idx + 1 < sorted.length) {
          const nextStart = cycleOffset + sorted[idx + 1]!.at;
          effectiveDur = Math.max(0.002, Math.min(effectiveDur, nextStart - startSec));
        }
        const noteRelease = ev.release ?? release;
        const totalNoteSec = effectiveDur + noteRelease;
        const startIdx = Math.max(0, Math.round(startSec * sr));
        const endIdx = Math.min(ctx.totalSamples, Math.round((startSec + totalNoteSec) * sr));
        if (startIdx >= endIdx) continue;

        const f = clamp(ev.freq, 20, nyquist);
        const prevF = glide > 0 && idx > 0 ? clamp(sorted[idx - 1]!.freq, 20, nyquist) : f;
        const dt = f / sr;
        const noteGain = dbToGain(ev.gain);
        const [pL, pR] = ev.pan !== undefined ? panGains(ev.pan) : [1, 1];

        // brightness による 1 次ローパス係数（1.0 で素通し）
        const cutoff = clamp(f * (1.2 + Math.pow(brightness, 2) * 28), 80, nyquist);
        const lpfAlpha = brightness >= 0.995 ? 1 : 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
        let lpfState = 0;
        let phase = 0;
        let modPhase = 0;

        for (let i = startIdx; i < endIdx; i++) {
          const localS = (i - startIdx) / sr;
          let env = 0;
          if (localS < effectiveDur) {
            if (attack > 0 && localS < attack) {
              env = localS / attack;
            } else {
              const afterAtk = localS - attack;
              if (decay > 0 && afterAtk < decay) {
                const u = afterAtk / decay;
                env = sustain + (1 - sustain) * Math.pow(1 - u, 2.2);
              } else {
                env = sustain;
              }
            }
          } else {
            // ノート終了時点のレベルから滑らかに 0 へリリース
            let endLevel = sustain;
            if (attack > 0 && effectiveDur < attack) {
              endLevel = effectiveDur / attack;
            } else if (decay > 0 && effectiveDur - attack < decay) {
              const u = (effectiveDur - attack) / decay;
              endLevel = sustain + (1 - sustain) * Math.pow(1 - u, 2.2);
            }
            const relU = clamp((localS - effectiveDur) / Math.max(1e-6, noteRelease), 0, 1);
            env = endLevel * Math.pow(1 - relU, 2.2);
          }

          if (!hasEnhanced) {
            let y = oscSample(wave, phase, dt, duty);
            lpfState += lpfAlpha * (y - lpfState);
            y = lpfState * env * noteGain;
            out.left[i] = out.left[i]! + y * pL;
            out.right[i] = out.right[i]! + y * pR;

            phase += dt;
            if (phase >= 1) phase -= 1;
          } else {
            let curF = f;
            if (glide > 0 && prevF !== f && localS < glide) {
              const gu = 1 - Math.pow(1 - localS / glide, 2);
              curF = prevF * Math.pow(f / prevF, gu);
            }
            if (vibratoDepth > 0) {
              // 立ち上がり直後の音程感を守るため 35ms で滑らかにビブラートを導入
              const vibFade = clamp(localS / 0.035, 0, 1);
              const vibCents = Math.sin(tau * vibratoRate * localS) * vibratoDepth * vibFade;
              curF = clamp(curF * Math.pow(2, vibCents / 1200), 20, nyquist);
            }
            const curDt = curF / sr;
            let y: number;
            if (effectiveFmIndex > 0) {
              const fmEnv = Math.exp(-localS / Math.max(0.02, decay * 0.65));
              const mod = Math.sin(modPhase * tau) * effectiveFmIndex * fmEnv;
              if (isFmBell) {
                y = Math.sin(phase * tau + mod);
              } else {
                const phMod = (((phase + mod / tau) % 1) + 1) % 1;
                y = oscSample(wave, phMod, curDt, duty);
              }
              modPhase += (curF * effectiveFmRatio) / sr;
              if (modPhase >= 1) modPhase -= Math.floor(modPhase);
            } else {
              y = oscSample(wave, phase, curDt, duty);
            }
            lpfState += lpfAlpha * (y - lpfState);
            y = lpfState * env * noteGain;
            out.left[i] = out.left[i]! + y * pL;
            out.right[i] = out.right[i]! + y * pR;

            phase += curDt;
            if (phase >= 1) phase -= Math.floor(phase);
          }
        }
      }
    }

    for (let i = 0; i < ctx.totalSamples; i++) {
      const g = dbToGain(gainStream.at(i));
      out.left[i] = out.left[i]! * g;
      out.right[i] = out.right[i]! * g;
    }

    return out;
  },
});
