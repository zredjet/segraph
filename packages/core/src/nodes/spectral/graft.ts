// spectral.graft — 聴覚マスキング駆動・ハイブリッド生体移植ノード（Wave 26 柱 2）。
// 入力 in（移植先合成ボディ）の ERB マスキング閾値面を予測し、donor（実録フォーリー）のうち
// 元素材バレが露出する帯域・時刻だけを選択的に脱骨（スペクトル平滑化・除去）しつつ、
// オンセット直後の超短アタック保護窓と境界包絡縫合により自然な一体感を作る。

import { clamp, clampFinite, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import {
  analyzeStft,
  computeErbBandEnergies,
  computeErbMaskingThresholds,
  getErbFilterBank,
  synthesizeStft,
} from "../../dsp/erb";
import { defineNode, p } from "../define";

/** 信号全体の全局所オンセット位置（サンプル番号）をエネルギー急上昇から検出する（複数打撃・ループ対応）。 */
function detectOnsetSamples(
  left: Float64Array,
  right: Float64Array,
  sampleRate: number,
  loop = false,
): number[] {
  const len = left.length;
  if (len === 0) return [];
  const winSamp = Math.max(8, Math.round(sampleRate * 0.002)); // 2ms 窓
  const minGap = Math.max(winSamp * 4, Math.round(sampleRate * 0.025)); // 25ms デバウンス

  let globalPeak = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
    if (a > globalPeak) globalPeak = a;
  }
  if (globalPeak < 1e-6) return [];

  const thresh = globalPeak * 0.14;
  const onsets: number[] = [];
  // loop: true 時は周期末尾のエネルギー履歴で prevE を初期化し、持続信号での t=0 誤検出を防ぐ
  let prevE = 0;
  if (loop && len > winSamp * 4) {
    const preStart = Math.max(0, len - winSamp * 8);
    for (let pos = preStart; pos < len; pos += winSamp) {
      let e = 0;
      const end = Math.min(len, pos + winSamp);
      for (let i = pos; i < end; i++) {
        const a = 0.5 * (Math.abs(left[i]!) + Math.abs(right[i]!));
        if (a > e) e = a;
      }
      prevE = prevE * 0.65 + e * 0.35;
    }
  }
  let lastOnset = -minGap;

  for (let pos = 0; pos < len; pos += winSamp) {
    let e = 0;
    const end = Math.min(len, pos + winSamp);
    for (let i = pos; i < end; i++) {
      const a = 0.5 * (Math.abs(left[i]!) + Math.abs(right[i]!));
      if (a > e) e = a;
    }
    if (e >= thresh && e > prevE * 1.85 && pos - lastOnset >= minGap) {
      // 窓内で実際に立ち上がる正確なサンプルを精細探索
      let refined = pos;
      for (let i = Math.max(0, pos - winSamp); i < end; i++) {
        const a = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
        if (a >= e * 0.25) {
          refined = i;
          break;
        }
      }
      onsets.push(refined);
      lastOnset = refined;
    }
    prevE = prevE * 0.65 + e * 0.35;
  }

  // 非ループ時のみ、先頭にすでに大きなアタックがあるのに見逃された場合を救済
  if (!loop && onsets.length === 0) {
    for (let i = 0; i < Math.min(len, Math.round(sampleRate * 0.05)); i++) {
      if (Math.max(Math.abs(left[i]!), Math.abs(right[i]!)) >= thresh) {
        onsets.push(i);
        break;
      }
    }
  }
  return onsets;
}

/** 対数スペクトル包絡を移動平均で平滑化し、鋭い共振ピーク（元素材バレ）を白色化除去するための逆ゲインをステレオパワー基準で算出する。 */
function computeDeboneGainStereo(
  reL: Float64Array,
  imL: Float64Array,
  reR: Float64Array,
  imR: Float64Array,
  base: number,
  half: number,
  floor: number,
  outRatio: Float64Array,
): void {
  const mags = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) {
    const pL = reL[base + k]! * reL[base + k]! + imL[base + k]! * imL[base + k]!;
    const pR = reR[base + k]! * reR[base + k]! + imR[base + k]! * imR[base + k]!;
    mags[k] = Math.sqrt(0.5 * (pL + pR)) + floor;
  }
  const winHalf = 10;
  for (let k = 0; k <= half; k++) {
    const lo = Math.max(0, k - winHalf);
    const hi = Math.min(half, k + winHalf);
    let logSum = 0;
    for (let j = lo; j <= hi; j++) logSum += Math.log(mags[j]!);
    const smoothMag = Math.exp(logSum / (hi - lo + 1));
    // 共振ピーク（mags[k] > smoothMag）だけを抑え、谷の過剰ブーストは +6dB（2.0x）で安全クランプ
    outRatio[k] = clamp(smoothMag / mags[k]!, 0.06, 2.0);
  }
}

export default defineNode({
  type: "spectral.graft",
  summary: "移植先ボディ(in)の ERB マスキング閾値を予測し、実録フォーリー(donor)の元素材バレ帯域だけを選択脱骨しつつ生アタックと境界包絡を縫合移植する",
  inputs: {
    in: { doc: "移植先の合成共鳴体・ボディ信号（disabled 時はここが素通しされる）" },
    donor: { doc: "アタック・微細揺らぎを移植する実録フォーリー側信号" },
  },
  params: {
    attackProtectMs: p.number({
      default: 7,
      min: 0,
      max: 30,
      hardMin: 0,
      hardMax: 60,
      unit: "ms",
      animatable: false,
      doc: "オンセット直後に実録アタックを脱骨せず時間領域で保護する窓幅",
    }),
    attackMix: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "保護窓内での実録アタック保持率",
    }),
    deboneDepth: p.number({
      default: 0.8,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "マスキング閾値を超過して露出する donor 共鳴の選択的脱骨（白色化・除去）強度",
    }),
    maskMarginDb: p.number({
      default: 3,
      min: -12,
      max: 18,
      hardMin: -24,
      hardMax: 24,
      unit: "dB",
      animatable: false,
      doc: "移植先 in の ERB マスキング閾値に対する露出判定マージン（低いほど厳しく脱骨）",
    }),
    stitchStrength: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "過渡→持続移行窓（5〜40ms）で donor の微細 ERB 包絡揺らぎを in へ縫合する強さ",
    }),
    residualMix: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "脱骨後の無色微細励振／残差のブレンド量",
    }),
    gain: p.number({
      default: 0,
      min: -48,
      max: 12,
      hardMin: -96,
      hardMax: 24,
      unit: "dB",
      doc: "出力ゲイン",
    }),
  },
  example: {
    attackProtectMs: 7,
    attackMix: 0.85,
    deboneDepth: 0.8,
    maskMarginDb: 3,
    stitchStrength: 0.45,
    residualMix: 0.35,
  },
  process(ctx) {
    const target = ctx.inputs.in!;
    const donor = ctx.inputs.donor!;
    const sr = ctx.sampleRate;
    const workLen = ctx.loop ? ctx.numSamples : ctx.totalSamples;
    const out = createStereoBuffer(ctx.totalSamples);

    const srcOff = ctx.loop ? ctx.numSamples * 2 : 0;
    const tgtL = new Float64Array(workLen);
    const tgtR = new Float64Array(workLen);
    const donL = new Float64Array(workLen);
    const donR = new Float64Array(workLen);

    let tgtPeak = 0;
    let donPeak = 0;
    for (let i = 0; i < workLen; i++) {
      const idx = Math.min(target.length - 1, srcOff + i);
      const tl = target.left[idx]!;
      const tr = target.right[idx]!;
      const dl = donor.left[idx]!;
      const dr = donor.right[idx]!;
      tgtL[i] = tl;
      tgtR[i] = tr;
      donL[i] = dl;
      donR[i] = dr;
      const tp = Math.max(Math.abs(tl), Math.abs(tr));
      const dp = Math.max(Math.abs(dl), Math.abs(dr));
      if (tp > tgtPeak) tgtPeak = tp;
      if (dp > donPeak) donPeak = dp;
    }

    const gainStream = ctx.number("gain");

    // 明示的な無音アイデンティティ（donor 無音なら in をそのまま返す、in 無音なら安全減衰 donor を返す）
    if (donPeak < 1e-8) {
      for (let i = 0; i < ctx.totalSamples; i++) {
        const g = dbToGain(gainStream.at(i));
        out.left[i] = target.left[i]! * g;
        out.right[i] = target.right[i]! * g;
      }
      return out;
    }

    const attackProtectMs = clampFinite(ctx.number("attackProtectMs").first(), 0, 60);
    const attackMix = clampFinite(ctx.number("attackMix").first(), 0, 1);
    const deboneDepth = clampFinite(ctx.number("deboneDepth").first(), 0, 1);
    const maskMarginLin = Math.pow(10, clampFinite(ctx.number("maskMarginDb").first(), -24, 24) / 10);
    const stitchStrength = clampFinite(ctx.number("stitchStrength").first(), 0, 1);
    const residualMix = clampFinite(ctx.number("residualMix").first(), 0, 1);

    const fftSize = sr > 48000 ? 2048 : 1024;
    const hop = fftSize >> 2;
    const bank = getErbFilterBank(fftSize, sr);
    const B = bank.bandCount;
    const stride = bank.half + 1;

    // 時間領域オンセット保護マスク（全オンセット直後 0..attackProtectMs で滑らかに立ち上げ・減衰、loop 時は円環ラップ）
    const onsets = detectOnsetSamples(donL, donR, sr, ctx.loop);
    const attackMask = new Float64Array(workLen);
    const stitchMask = new Float64Array(workLen);
    const atkSamp = Math.round((attackProtectMs / 1000) * sr);
    const fadeSamp = Math.max(8, Math.round(sr * 0.004));
    const stitchStart = Math.round(sr * 0.005);
    const stitchEnd = Math.round(sr * 0.042);

    for (const oPos of onsets) {
      if (atkSamp > 0) {
        const span = atkSamp + fadeSamp;
        for (let dt = 0; dt < span; dt++) {
          const rawI = oPos + dt;
          if (!ctx.loop && rawI >= workLen) break;
          const idx = ctx.loop ? rawI % workLen : rawI;
          const w = dt <= atkSamp ? 1 : 0.5 * (1 + Math.cos((Math.PI * (dt - atkSamp)) / fadeSamp));
          if (w > attackMask[idx]!) attackMask[idx] = w;
        }
      }
      const stitchSpan = Math.max(1, stitchEnd - stitchStart);
      for (let dt = 0; dt < stitchSpan; dt++) {
        const rawI = oPos + stitchStart + dt;
        if (!ctx.loop && rawI >= workLen) break;
        const idx = ctx.loop ? rawI % workLen : rawI;
        const u = dt / stitchSpan;
        const w = Math.sin(Math.PI * u);
        if (w > stitchMask[idx]!) stitchMask[idx] = w;
      }
    }

    // 2 パス STFT 解析（-n+hop フレーミング・loop 周期対応）
    const stftTgtL = analyzeStft(tgtL, fftSize, hop, ctx.loop);
    const stftTgtR = analyzeStft(tgtR, fftSize, hop, ctx.loop);
    const stftDonL = analyzeStft(donL, fftSize, hop, ctx.loop);
    const stftDonR = analyzeStft(donR, fftSize, hop, ctx.loop);
    const T = stftTgtL.numFrames;

    const reTmp = new Float64Array(fftSize);
    const imTmp = new Float64Array(fftSize);
    const bandsTmpL = new Float64Array(B);
    const bandsTmpR = new Float64Array(B);
    const tgtBands = new Float64Array(B);
    const donBands = new Float64Array(B);
    const maskThresh = new Float64Array(B);
    const prevMask = new Float64Array(B);
    const deboneRatio = new Float64Array(stride);
    const fwdDecay = Math.exp(-hop / Math.max(1, sr * 0.025)); // 25ms 順向マスキング時定数
    const absFloor = Math.max(tgtPeak, donPeak) * 1e-4;

    const computeStereoErb = (
      sL: { re: Float64Array; im: Float64Array },
      sR: { re: Float64Array; im: Float64Array },
      off: number,
      outBands: Float64Array,
    ): void => {
      for (let k = 0; k <= bank.half; k++) {
        reTmp[k] = sL.re[off + k]!;
        imTmp[k] = sL.im[off + k]!;
      }
      computeErbBandEnergies(reTmp, imTmp, bank, bandsTmpL);
      for (let k = 0; k <= bank.half; k++) {
        reTmp[k] = sR.re[off + k]!;
        imTmp[k] = sR.im[off + k]!;
      }
      computeErbBandEnergies(reTmp, imTmp, bank, bandsTmpR);
      for (let b = 0; b < B; b++) {
        outBands[b] = 0.5 * (bandsTmpL[b]! + bandsTmpR[b]!);
      }
    };

    const prevDonEnv = new Float64Array(B);

    // ループ時は 1 周ぶん順向マスキング履歴および donor 包絡履歴をプリウォームして境界を連続化
    if (ctx.loop && T > 0) {
      for (let f = 0; f < T; f++) {
        const off = f * stride;
        computeStereoErb(stftTgtL, stftTgtR, off, tgtBands);
        computeErbMaskingThresholds(tgtBands, f > 0 ? prevMask : null, fwdDecay, maskThresh);
        prevMask.set(maskThresh);
        computeStereoErb(stftDonL, stftDonR, off, donBands);
        for (let b = 0; b < B; b++) {
          const envNow = Math.sqrt(Math.max(0, donBands[b]!));
          prevDonEnv[b] = f === 0 ? envNow : prevDonEnv[b]! * 0.65 + envNow * 0.35;
        }
      }
    }

    for (let f = 0; f < T; f++) {
      const off = f * stride;
      const rawCenter = stftTgtL.frameStarts[f]! + (fftSize >> 1);
      const center = ctx.loop ? ((rawCenter % workLen) + workLen) % workLen : clamp(rawCenter, 0, workLen - 1);
      const stW = stitchMask[center]! * stitchStrength;

      // 1) target のパワー平均ステレオ ERB とマスキング閾値面 M(b, t) を算出
      computeStereoErb(stftTgtL, stftTgtR, off, tgtBands);
      computeErbMaskingThresholds(tgtBands, f > 0 || ctx.loop ? prevMask : null, fwdDecay, maskThresh);
      prevMask.set(maskThresh);

      // 2) donor のパワー平均ステレオ ERB を算出
      computeStereoErb(stftDonL, stftDonR, off, donBands);

      // 3) 露出帯域（donor > targetMask * margin）のみ選択的脱骨＋減衰、非露出帯域は微細揺らぎ保持
      computeDeboneGainStereo(stftDonL.re, stftDonL.im, stftDonR.re, stftDonR.im, off, bank.half, absFloor, deboneRatio);
      const donBandScale = new Float64Array(B);
      const donBandExposure = new Float64Array(B);
      const tgtStitchScale = new Float64Array(B);
      for (let b = 0; b < B; b++) {
        const dE = donBands[b]!;
        const mE = maskThresh[b]! * maskMarginLin + absFloor * absFloor;
        // 露出度（0 = 完全にマスク内、1 = 強く露出して元素材バレの恐れあり）
        const exposure = dE > mE ? clamp((dE - mE) / (dE + mE), 0, 1) : 0;
        donBandExposure[b] = exposure;
        // 露出帯域ほど強く減衰＋脱骨を適用（target 無音時は安全に減衰）
        const atten = tgtPeak < 1e-6 ? 0.5 : 1 - exposure * deboneDepth * 0.78;
        donBandScale[b] = clamp(atten, 0.08, 1.0);

        // 境界窓（5..42ms）での微細 ERB 包絡揺らぎ転写（安全クランプ ±3.5dB でコーラス酔いを防止）
        const envNow = Math.sqrt(Math.max(0, dE));
        const envSmooth = prevDonEnv[b]! * 0.65 + envNow * 0.35;
        prevDonEnv[b] = envSmooth;
        const microFluct = envSmooth > absFloor ? clamp((envNow - envSmooth) / (envSmooth + absFloor), -0.35, 0.35) : 0;
        tgtStitchScale[b] = 1 + microFluct * stW * 0.65;
      }

      // ビンごとに target（位相保持＋微細縫合）と donor（露出度に応じた選択脱骨残差）を更新
      for (let k = 0; k <= bank.half; k++) {
        let dScale = 0;
        let tScale = 0;
        let binExp = 0;
        for (let b = 0; b < B; b++) {
          const w = bank.weights[b]![k]!;
          if (w > 1e-12) {
            const w2 = w * w;
            dScale += w2 * donBandScale[b]!;
            tScale += w2 * tgtStitchScale[b]!;
            binExp += w2 * donBandExposure[b]!;
          }
        }
        const effDepth = deboneDepth * clamp(binExp, 0, 1);
        const deboneG = 1 - effDepth + effDepth * deboneRatio[k]!;
        const dg = dScale * deboneG;
        stftDonL.re[off + k] = stftDonL.re[off + k]! * dg;
        stftDonL.im[off + k] = stftDonL.im[off + k]! * dg;
        stftDonR.re[off + k] = stftDonR.re[off + k]! * dg;
        stftDonR.im[off + k] = stftDonR.im[off + k]! * dg;

        stftTgtL.re[off + k] = stftTgtL.re[off + k]! * tScale;
        stftTgtL.im[off + k] = stftTgtL.im[off + k]! * tScale;
        stftTgtR.re[off + k] = stftTgtR.re[off + k]! * tScale;
        stftTgtR.im[off + k] = stftTgtR.im[off + k]! * tScale;
      }
    }

    const bodyL = synthesizeStft(stftTgtL);
    const bodyR = synthesizeStft(stftTgtR);
    const resL = synthesizeStft(stftDonL);
    const resR = synthesizeStft(stftDonR);

    // 時間領域で保護アタック窓を合成（STFT 窓端による t=0 アタック劣化を完全回避）
    const outCycleL = new Float64Array(workLen);
    const outCycleR = new Float64Array(workLen);
    for (let i = 0; i < workLen; i++) {
      const aW = attackMask[i]! * attackMix;
      const graftedL = bodyL[i]! + resL[i]! * residualMix;
      const graftedR = bodyR[i]! + resR[i]! * residualMix;
      outCycleL[i] = graftedL * (1 - aW * 0.45) + donL[i]! * aW;
      outCycleR[i] = graftedR * (1 - aW * 0.45) + donR[i]! * aW;
    }

    if (ctx.loop) {
      for (let c = 0; c < 3; c++) {
        const base = c * ctx.numSamples;
        for (let i = 0; i < ctx.numSamples && base + i < ctx.totalSamples; i++) {
          const g = dbToGain(gainStream.at(base + i));
          out.left[base + i] = outCycleL[i]! * g;
          out.right[base + i] = outCycleR[i]! * g;
        }
      }
    } else {
      for (let i = 0; i < ctx.totalSamples; i++) {
        const g = dbToGain(gainStream.at(i));
        out.left[i] = outCycleL[i]! * g;
        out.right[i] = outCycleR[i]! * g;
      }
    }

    return out;
  },
});
