// space.mic — 実録マイク＆フィールド収音物理モデル（ガンマイク・コンデンサー・ダイナミック・リボン・コンタクト・フィールド収音）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface MicSpec {
  readonly hpHz: number;
  readonly lpHz: number;
  readonly presHz: number;
  readonly presDb: number;
  readonly presQ: number;
  readonly bodyHz: number;
  readonly bodyDb: number;
  readonly proxGain: number;
  readonly slewMax: number;
  readonly groundDelayMs: number;
  readonly groundLevel: number;
  readonly toneCutHz: number;
}

const MIC_SPECS: Readonly<Record<string, MicSpec>> = {
  shotgun: {
    hpHz: 75, lpHz: 15500, presHz: 3400, presDb: 3.2, presQ: 1.2,
    bodyHz: 240, bodyDb: 1.2, proxGain: 0.75, slewMax: 0.55,
    groundDelayMs: 3.4, groundLevel: 0.14, toneCutHz: 2200,
  },
  condenser: {
    hpHz: 35, lpHz: 18500, presHz: 7200, presDb: 2.8, presQ: 0.9,
    bodyHz: 160, bodyDb: 0.8, proxGain: 1.0, slewMax: 0.85,
    groundDelayMs: 2.2, groundLevel: 0.08, toneCutHz: 3400,
  },
  dynamic: {
    hpHz: 85, lpHz: 12200, presHz: 4200, presDb: 4.5, presQ: 1.45,
    bodyHz: 210, bodyDb: 2.2, proxGain: 1.2, slewMax: 0.38,
    groundDelayMs: 1.8, groundLevel: 0.07, toneCutHz: 1600,
  },
  ribbon: {
    hpHz: 45, lpHz: 8800, presHz: 1800, presDb: 1.4, presQ: 0.9,
    bodyHz: 145, bodyDb: 3.2, proxGain: 1.35, slewMax: 0.3,
    groundDelayMs: 2.8, groundLevel: 0.11, toneCutHz: 1400,
  },
  contact: {
    hpHz: 55, lpHz: 6800, presHz: 1150, presDb: 5.5, presQ: 2.2,
    bodyHz: 280, bodyDb: 4.0, proxGain: 0.5, slewMax: 0.45,
    groundDelayMs: 0.8, groundLevel: 0.18, toneCutHz: 1100,
  },
  field: {
    hpHz: 50, lpHz: 16800, presHz: 4800, presDb: 1.6, presQ: 0.85,
    bodyHz: 190, bodyDb: 0.6, proxGain: 0.65, slewMax: 0.7,
    groundDelayMs: 4.6, groundLevel: 0.16, toneCutHz: 2800,
  },
};

export default defineNode({
  type: "space.mic",
  summary: "ガンマイク・コンデンサー・ダイナミック・リボン・コンタクト・フィールド収音の距離・軸外減衰・近接効果・プリアンプ質感・空気感を再現する",
  inputs: {
    in: { doc: "マイク収音を通す入力音声" },
  },
  params: {
    model: p.enum({
      values: ["shotgun", "condenser", "dynamic", "ribbon", "contact", "field"],
      default: "shotgun",
      aliases: ["preset"],
      doc: "マイク種別（shotgun=屋外フォーリー用ガンマイク, condenser=精密スタジオ, dynamic=肉厚パンチ, ribbon=温かい高域丸み, contact=密着振動ピックアップ, field=屋外ステレオ収音）",
    }),
    distance: p.number({
      default: 0.75,
      min: 0.05,
      max: 10.0,
      hardMin: 0.03,
      hardMax: 30.0,
      unit: "m",
      curve: "exp",
      doc: "音源とマイクの距離（近いほど近接低域ブースト、遠いほど空気吸収＆地面反射が増す）",
    }),
    offAxis: p.number({
      default: 0.18,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "マイク軸からのズレ角度（0=正面、上げるほど指向性による自然な高域丸みが出る）",
    }),
    proximity: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "近接効果（近距離収音時の胸に響く低域の厚み）の強さ",
    }),
    preamp: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "マイクプリアンプの微細トランス飽和＆過渡丸み（デジタル無菌感を消す）",
    }),
    roomTone: p.number({
      default: 0.18,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ごく自然な収録現場の空気感フロア（静寂にリアリティを与える）",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "乱数の種（空気感フロア用）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とマイク収音出力の混合比",
    }),
  },
  example: {
    model: "shotgun",
    distance: 0.85,
    offAxis: 0.2,
    proximity: 0.5,
    preamp: 0.38,
    roomTone: 0.15,
    seed: 5,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const model = ctx.enum("model");
    const spec = MIC_SPECS[model] ?? MIC_SPECS.shotgun!;
    const distStream = ctx.number("distance");
    const offAxisStream = ctx.number("offAxis");
    const proximity = clamp(ctx.number("proximity").first(), 0, 1.5);
    const preamp = clamp(ctx.number("preamp").first(), 0, 1.5);
    const roomTone = clamp(ctx.number("roomTone").first(), 0, 1);
    const seed = ctx.int("seed");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 2819));

    const hpL = new ZdfSvf();
    const hpR = new ZdfSvf();
    const proxL = new ZdfSvf();
    const proxR = new ZdfSvf();
    const bodyL = new ZdfSvf();
    const bodyR = new ZdfSvf();
    const presL = new ZdfSvf();
    const presR = new ZdfSvf();
    const lpL = new ZdfSvf();
    const lpR = new ZdfSvf();
    const airToneL = new ZdfSvf();
    const airToneR = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    hpL.setParams("highpass", spec.hpHz, 0.707, 0, sr);
    hpR.setParams("highpass", spec.hpHz, 0.707, 0, sr);
    bodyL.setParams("peak", spec.bodyHz, 1.1, spec.bodyDb, sr);
    bodyR.setParams("peak", spec.bodyHz, 1.1, spec.bodyDb, sr);
    airToneL.setParams("lowpass", clamp(spec.toneCutHz, 300, nyquist), 0.707, 0, sr);
    airToneR.setParams("lowpass", clamp(spec.toneCutHz * 1.05, 300, nyquist), 0.707, 0, sr);

    // 屋外／床面の極短反射用リングバッファ（2〜6ms の自然な地面バウンス）
    const gDelayL = Math.max(4, Math.round(spec.groundDelayMs * 0.001 * sr));
    const gDelayR = Math.max(4, Math.round(spec.groundDelayMs * 1.12 * 0.001 * sr));
    const gBufLen = Math.max(gDelayL, gDelayR) + 16;
    const gBufL = new Float64Array(gBufLen);
    const gBufR = new Float64Array(gBufLen);
    let gWrite = 0;

    // 振動板・プリアンプの微細スルー制限状態
    let slewL = 0;
    let slewR = 0;
    const maxStep = clamp(spec.slewMax * (1.15 - preamp * 0.45), 0.14, 1.5);
    const preDrive = 1 + preamp * 1.65;
    const invPre = 1 / Math.tanh(preDrive);
    const toneAmp = roomTone > 0 ? dbToGain(-60 + roomTone * 16) : 0;
    const tailFadeSamp = ctx.loop ? 0 : Math.min(Math.round(sr * 0.045), Math.floor(total * 0.15));

    // ピンクノイズ簡易 3 ポール状態（自然なルームトーン用）
    let pL0 = 0;
    let pL1 = 0;
    let pR0 = 0;
    let pR1 = 0;

    for (let i = 0; i < total; i++) {
      const dist = clamp(distStream.at(i), 0.03, 30);
      const offAxis = clamp(offAxisStream.at(i), 0, 1);
      const mix = clamp(mixStream.at(i), 0, 1);

      if (i % 16 === 0) {
        // 近接効果（距離 0.5m 未満で自然に低域が増す）
        const proxFactor = clamp((0.6 - dist) / 0.55, 0, 1);
        const proxDb = proxFactor * spec.proxGain * proximity * 6.5;
        proxL.setParams("lowshelf", 125, 0.707, proxDb, sr);
        proxR.setParams("lowshelf", 125, 0.707, proxDb, sr);

        // 軸外角度＋距離による自然な高域吸収とプレゼンス変化
        const presDb = spec.presDb * (1 - offAxis * 0.75);
        presL.setParams("peak", spec.presHz, spec.presQ, presDb, sr);
        presR.setParams("peak", spec.presHz, spec.presQ, presDb, sr);

        const airCut = clamp(
          spec.lpHz * Math.pow(0.28, offAxis * 0.85) * Math.pow(1 / (1 + Math.max(0, dist - 0.6) * 0.22), 0.65),
          900,
          nyquist,
        );
        lpL.setParams("lowpass", airCut, 0.707, 0, sr);
        lpR.setParams("lowpass", airCut, 0.707, 0, sr);
      }

      const inL = src.left[i]!;
      const inR = src.right[i]!;

      // 地面・周囲の極短バウンス（距離に応じてわずかに増加）
      const gAmt = spec.groundLevel * clamp(0.45 + dist * 0.38, 0.2, 1.35);
      const gReadL = gBufL[(gWrite - gDelayL + gBufLen) % gBufLen]!;
      const gReadR = gBufR[(gWrite - gDelayR + gBufLen) % gBufLen]!;
      gBufL[gWrite] = inL;
      gBufR[gWrite] = inR;
      gWrite = (gWrite + 1) % gBufLen;

      let yL = inL + gReadL * gAmt;
      let yR = inR + gReadR * gAmt;

      // カプセル帯域特性
      yL = lpL.processSample(presL.processSample(bodyL.processSample(proxL.processSample(hpL.processSample(yL)))));
      yR = lpR.processSample(presR.processSample(bodyR.processSample(proxR.processSample(hpR.processSample(yR)))));

      // 微細スルー丸み＋非対称トランス飽和（デジタル特有の硬さをほぐす）
      const dL = clamp(yL - slewL, -maxStep, maxStep);
      const dR = clamp(yR - slewR, -maxStep, maxStep);
      slewL += dL;
      slewR += dR;

      if (preamp > 0.01) {
        const b = 0.08 * preamp;
        yL = dcL.processSample((Math.tanh((slewL + b * slewL * slewL) * preDrive) * invPre));
        yR = dcR.processSample((Math.tanh((slewR + b * slewR * slewR) * preDrive) * invPre));
      } else {
        yL = slewL;
        yR = slewR;
      }

      // 距離減衰（極端に小さくなり過ぎない実用カーブ）
      const distAtten = clamp(1 / Math.pow(Math.max(0.7, dist), 0.32), 0.25, 1.15);
      yL *= distAtten;
      yR *= distAtten;

      // ごく自然な現場の空気感フロア（ワンショット末尾は滑らかにフェードアウトしてブツ切れ防止）
      if (toneAmp > 0) {
        const wL = rng.nextBipolar();
        const wR = rng.nextBipolar();
        pL0 = 0.985 * pL0 + 0.045 * wL;
        pL1 = 0.88 * pL1 + 0.18 * wL;
        pR0 = 0.985 * pR0 + 0.045 * wR;
        pR1 = 0.88 * pR1 + 0.18 * wR;
        let tailEnv = 1;
        if (tailFadeSamp > 0 && i >= total - tailFadeSamp) {
          tailEnv = (total - 1 - i) / tailFadeSamp;
        }
        yL += airToneL.processSample(pL0 + pL1 * 0.5) * toneAmp * tailEnv;
        yR += airToneR.processSample(pR0 + pR1 * 0.5) * toneAmp * tailEnv;
      }

      out.left[i] = inL * (1 - mix) + yL * mix;
      out.right[i] = inR * (1 - mix) + yR * mix;
    }

    // loop=true 時は最終周の継ぎ目を直前プリロール周へ滑らかに接続（非ループ素材には一切影響なし）
    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.025), Math.floor(nCycle * 0.2));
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
        const bridge = 24;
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
