// phys.organic — 生体組織・粘性・湿潤インパクト物理モデル（肉厚ヒット・スライム・ぬめり・甲殻粉砕・呼吸・心音）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "phys.organic",
  summary: "斬撃・打撃の肉厚ヒット、スライム／沼のぬめり、甲殻粉砕、呼吸、心音を合成する生体・粘性物理モデル",
  inputs: {},
  params: {
    model: p.enum({
      values: ["flesh_hit", "slime", "squelch", "shell_crush", "breath", "heartbeat"],
      default: "flesh_hit",
      doc: "生体モデル（flesh_hit=重い肉厚ヒット, slime=スライム/粘液, squelch=ぬめり/圧搾, shell_crush=甲殻/硬皮粉砕, breath=生物の息遣い, heartbeat=鼓動）",
    }),
    wetness: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "湿り気・粘液ピチャ音・吸い付き気泡の強さ",
    }),
    weight: p.number({
      default: 0.75,
      min: 0.2,
      max: 1.5,
      hardMin: 0.1,
      hardMax: 2.5,
      animatable: false,
      doc: "体格・肉厚の重さ（大きいほど低く重い胴衝撃になる）",
    }),
    intensity: p.number({
      default: 0.9,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "衝撃・動きの勢い（アニメーションで呼吸や粘液のうねりを制御）",
    }),
    viscosity: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "粘性（低いほど水っぽい、高いほどドロッと粘り気がある）",
    }),
    spread: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "飛沫・気泡のステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "全体ゲイン",
    }),
  },
  example: {
    model: "flesh_hit",
    wetness: 0.7,
    weight: 0.85,
    intensity: 1.0,
    viscosity: 0.5,
    seed: 17,
  },
  process(ctx) {
    const model = ctx.enum("model");
    const wetStream = ctx.number("wetness");
    const weight = clamp(ctx.number("weight").first(), 0.1, 2.5);
    const intStream = ctx.number("intensity");
    const visc = clamp(ctx.number("viscosity").first(), 0, 1);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 5347));
    const tau = Math.PI * 2;
    const wPitch = clamp(Math.pow(0.75 / weight, 0.42), 0.45, 1.8);

    const stampWetPop = (startIdx: number, fStart: number, fEnd: number, durSec: number, amp: number, panL: number, panR: number) => {
      const len = Math.min(total - startIdx, Math.max(12, Math.round(durSec * sr)));
      if (startIdx < 0 || len <= 4) return;
      let ph = 0;
      for (let k = 0; k < len; k++) {
        const u = k / len;
        const f = clamp(fStart * Math.pow(Math.max(0.1, fEnd / Math.max(40, fStart)), u), 50, nyquist);
        ph += (tau * f) / sr;
        const env = Math.sin(u * Math.PI) * Math.exp(-u * 2.4);
        const val = (Math.sin(ph) * 0.7 + Math.sin(ph * 2.02) * 0.25 + rng.nextBipolar() * 0.22) * env * amp;
        const idx = startIdx + k;
        out.left[idx] = out.left[idx]! + val * panL;
        out.right[idx] = out.right[idx]! + val * panR;
      }
    };

    if (model === "flesh_hit" || model === "shell_crush") {
      // 1) 重厚・非音程の肉体衝撃ボディ（ドンッという鈍い体腔ショック）
      const thudLen = Math.min(total, Math.round((0.11 + weight * 0.06) * sr));
      const lp = new ZdfSvf();
      const slapBp = new ZdfSvf();
      lp.setParams("lowpass", clamp(145 * wPitch, 55, 320), 0.85, 0, sr);
      slapBp.setParams("bandpass", clamp(920 * wPitch, 320, 2800), 0.85, 0, sr);
      const decSamp = Math.max(48, (0.032 + weight * 0.022) * sr);
      for (let i = 0; i < thudLen; i++) {
        const inten = clamp(intStream.at(i), 0, 2);
        const env = (i < 6 ? (i + 1) / 6 : 1) * Math.exp(-i / decSamp);
        const slapEnv = Math.exp(-i / Math.max(16, 0.0065 * sr));
        const n = rng.nextBipolar();
        const impulse = i < 120 ? Math.sin((i / 120) * Math.PI) * 0.45 : 0;
        const body = (lp.processSample(n * 2.5 + impulse) * env * (0.95 + weight * 0.35)) +
          (slapBp.processSample(n) * slapEnv * 0.72);
        out.left[i] = body * inten;
        out.right[i] = body * inten;
      }

      // 2) shell_crush 専用の硬質キチン甲殻クラック群（0〜110ms にバキバキッと連続粉砕）
      if (model === "shell_crush") {
        const crackCount = 34;
        for (let c = 0; c < crackCount; c++) {
          const tSec = c === 0 ? 0.001 : Math.pow(rng.nextFloat(), 1.35) * 0.13;
          const idx = Math.round(tSec * sr);
          const fHz = clamp((1300 + rng.nextFloat() * 6800) * wPitch, 400, nyquist);
          const cTau = 0.0007 + rng.nextFloat() * 0.0024;
          const cLen = Math.min(total - idx, Math.round(cTau * 4.5 * sr));
          const [pL, pR] = panGains(rng.nextBipolar() * spread);
          const amp = (0.34 + rng.nextFloat() * 0.42) / Math.sqrt(crackCount * 0.25);
          const w = (tau * fHz) / sr;
          for (let k = 0; k < cLen; k++) {
            const env = Math.exp(-k / (cTau * sr));
            const sig = (rng.nextBipolar() * 0.85 + Math.cos(w * k) * 0.55) * env * amp;
            const pos = idx + k;
            out.left[pos] = out.left[pos]! + sig * pL;
            out.right[pos] = out.right[pos]! + sig * pR;
          }
        }
      }

      // 3) 湿潤スプラッシュ＆粘液リップル（wetness に応じた生々しい肉感・粘着音）
      const wet0 = clamp(wetStream.at(0), 0, 1.5);
      const popCount = Math.round(14 + wet0 * 28);
      for (let pIdx = 0; pIdx < popCount; pIdx++) {
        const offSec = 0.004 + Math.pow(rng.nextFloat(), 1.25) * (0.14 + visc * 0.12);
        const startIdx = Math.round(offSec * sr);
        const fA = clamp((240 + rng.nextFloat() * 980) * (1.25 - visc * 0.5), 110, 2800);
        const fB = clamp(fA * (rng.nextFloat() > 0.4 ? 1.85 : 0.48), 90, 4200);
        const dur = 0.012 + rng.nextFloat() * (0.022 + visc * 0.025);
        const [pL, pR] = panGains(rng.nextBipolar() * spread);
        const wAmt = clamp(wetStream.at(Math.min(total - 1, startIdx)), 0, 1.5);
        stampWetPop(startIdx, fA, fB, dur, (0.22 * wAmt) / Math.sqrt(Math.max(4, popCount * 0.28)), pL, pR);
      }
    } else if (model === "slime" || model === "squelch") {
      // 連続粘液うねりフォルマント＋吸着ポップ群
      const f1L = new ZdfSvf();
      const f1R = new ZdfSvf();
      const f2L = new ZdfSvf();
      const f2R = new ZdfSvf();
      let wander1 = 0.5;
      let wander2 = 0.5;

      for (let i = 0; i < total; i++) {
        const inten = clamp(intStream.at(i), 0, 2);
        const wet = clamp(wetStream.at(i), 0, 1.5);
        const n1 = rng.nextBipolar();
        const n2 = rng.nextBipolar();
        wander1 += (rng.nextFloat() - wander1) * (0.004 - visc * 0.0022);
        wander2 += (rng.nextFloat() - wander2) * (0.007 - visc * 0.003);

        if (i % 16 === 0) {
          const base1 = model === "squelch" ? 260 : 340;
          const base2 = model === "squelch" ? 950 : 1280;
          const hz1 = clamp((base1 + wander1 * 720) * wPitch * (1.15 - visc * 0.35), 110, 2600);
          const hz2 = clamp((base2 + wander2 * 1650) * wPitch * (1.15 - visc * 0.35), 280, 5200);
          const q = 2.6 + visc * 2.8;
          f1L.setParams("bandpass", hz1, q, 0, sr);
          f1R.setParams("bandpass", clamp(hz1 * 1.07, 110, 2600), q, 0, sr);
          f2L.setParams("bandpass", hz2, q * 0.85, 0, sr);
          f2R.setParams("bandpass", clamp(hz2 * 0.94, 280, 5200), q * 0.85, 0, sr);
        }

        const nL = n1;
        const nR = n1 * (1 - spread * 0.72) + n2 * (spread * 0.72);
        const amp = inten * (0.45 + wet * 0.65) * 0.85;
        out.left[i] = (f1L.processSample(nL) * 1.45 + f2L.processSample(nL) * 0.95) * amp;
        out.right[i] = (f1R.processSample(nR) * 1.45 + f2R.processSample(nR) * 0.95) * amp;
      }

      // 粘着リップ＆気泡破裂の連鎖
      const rate = (model === "slime" ? 28 : 22) * (1.3 - visc * 0.55);
      let cursor = 0;
      while (cursor < total - 32) {
        const inten = clamp(intStream.at(cursor), 0, 2);
        const wet = clamp(wetStream.at(cursor), 0, 1.5);
        if (inten * wet > 0.04) {
          const fA = clamp((200 + rng.nextFloat() * 820) * wPitch * (1.2 - visc * 0.4), 90, 2400);
          const fB = clamp(fA * (rng.nextFloat() > 0.35 ? 2.1 : 0.45), 80, 4200);
          const dur = 0.015 + rng.nextFloat() * (0.028 + visc * 0.03);
          const [pL, pR] = panGains(rng.nextBipolar() * spread);
          stampWetPop(cursor, fA, fB, dur, 0.34 * inten * wet, pL, pR);
        }
        const u = Math.max(1e-4, rng.nextFloat());
        cursor += Math.max(48, Math.round((-Math.log(u) / Math.max(2, rate)) * sr));
      }
    } else if (model === "breath") {
      // 声帯・気道摩擦のリアル呼吸（非音程フォルマント乱流＋湿り喉ノイズ）
      const f1L = new ZdfSvf();
      const f1R = new ZdfSvf();
      const f2L = new ZdfSvf();
      const f2R = new ZdfSvf();
      const airL = new ZdfSvf();
      const airR = new ZdfSvf();
      for (let i = 0; i < total; i++) {
        const u = ctx.loop ? (i % ctx.numSamples) / ctx.numSamples : i / Math.max(1, total - 1);
        const inten = clamp(intStream.at(i), 0, 2);
        const wet = clamp(wetStream.at(i), 0, 1.5);
        const breathArc = Math.sin(u * Math.PI) ** 0.75 * 0.85 + 0.15;

        if (i % 16 === 0) {
          const hz1 = clamp((420 + breathArc * 260) * wPitch, 180, 1600);
          const hz2 = clamp((1350 + breathArc * 680) * wPitch, 480, 4200);
          f1L.setParams("bandpass", hz1, 2.4, 0, sr);
          f1R.setParams("bandpass", clamp(hz1 * 1.04, 180, 1600), 2.4, 0, sr);
          f2L.setParams("bandpass", hz2, 3.0, 0, sr);
          f2R.setParams("bandpass", clamp(hz2 * 0.97, 480, 4200), 3.0, 0, sr);
          airL.setParams("bandpass", clamp(3200 * wPitch, 1200, nyquist), 1.1, 0, sr);
          airR.setParams("bandpass", clamp(3400 * wPitch, 1200, nyquist), 1.1, 0, sr);
        }

        const n1 = rng.nextBipolar();
        const n2 = rng.nextBipolar();
        const nL = n1;
        const nR = n1 * (1 - spread * 0.55) + n2 * (spread * 0.55);
        const env = inten * breathArc * 0.72;
        out.left[i] = (f1L.processSample(nL) * 1.4 + f2L.processSample(nL) * 1.05 + airL.processSample(nL) * (0.45 + wet * 0.45)) * env;
        out.right[i] = (f1R.processSample(nR) * 1.4 + f2R.processSample(nR) * 1.05 + airR.processSample(nR) * (0.45 + wet * 0.45)) * env;
      }
    } else {
      // heartbeat: 胸壁越しに響く生々しい S1（ドッ）・S2（クン）弁閉鎖音
      const beatPeriod = clamp(ctx.loop ? ctx.duration : Math.min(ctx.duration, 0.85), 0.3, 2.0);
      const numBeats = Math.max(1, Math.floor(ctx.duration / beatPeriod));
      const cycles = ctx.loop ? 3 : 1;
      for (let c = 0; c < cycles; c++) {
        for (let b = 0; b < numBeats; b++) {
          const baseSec = c * ctx.duration + b * beatPeriod;
          const valves = [
            { off: 0, hz: 54 * wPitch, dec: 0.085, amp: 1.05 },
            { off: beatPeriod * 0.27, hz: 68 * wPitch, dec: 0.062, amp: 0.76 },
          ];
          for (const v of valves) {
            const s0 = Math.round((baseSec + v.off) * sr);
            const len = Math.min(total - s0, Math.round(v.dec * 5 * sr));
            if (s0 < 0 || len <= 8) continue;
            const lp = new ZdfSvf();
            lp.setParams("lowpass", clamp(v.hz * 2.2, 60, 280), 0.9, 0, sr);
            let ph = 0;
            for (let k = 0; k < len; k++) {
              const t = k / sr;
              const f = v.hz * (1 + 0.55 * Math.exp(-t / 0.018));
              ph += (tau * f) / sr;
              const env = (k < 48 ? k / 48 : 1) * Math.exp(-t / v.dec);
              const sig = (Math.sin(ph) * 0.8 + lp.processSample(rng.nextBipolar() * 1.4) * 0.5) * env * v.amp;
              const idx = s0 + k;
              const inten = clamp(intStream.at(idx), 0, 2);
              out.left[idx] = out.left[idx]! + sig * inten;
              out.right[idx] = out.right[idx]! + sig * inten;
            }
          }
        }
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.1) * g;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.1) * g;
    }

    return out;
  },
});
