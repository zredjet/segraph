// distort.tape — 磁気テープ物理エミュレーション（ヒステリシス飽和・ワウ＆フラッター・ヘッドバンプ・ドロップアウト・テープヒス）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function readDelayLin(buf: Float64Array, writeIdx: number, delaySamp: number): number {
  const len = buf.length;
  const pos = ((writeIdx - delaySamp) % len + len) % len;
  const i0 = Math.floor(pos);
  const i1 = (i0 + 1) % len;
  const frac = pos - i0;
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

export default defineNode({
  type: "distort.tape",
  summary: "磁気飽和・ワウ＆フラッター速度揺らぎ・低域ヘッドバンプ・ドロップアウト・ヒスで温かいアナログ／ホラー／VHS 質感を作る",
  inputs: {
    in: { doc: "テープ加工する入力音声" },
  },
  params: {
    drive: p.number({
      default: 0.45,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "磁気ヒステリシス飽和の強さ（上げるほど太く丸いアナログ倍音が増える）",
    }),
    wow: p.number({
      default: 0.28,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "低速ピッチ揺らぎ（ワウ：ホラー・懐古・不安定なテープ走行感）",
    }),
    flutter: p.number({
      default: 0.22,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      doc: "高速微細揺らぎ（フラッター：カセット／VHS らしいザラついた煌めき）",
    }),
    warmth: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ヘッドバンプ低域補強と高域ロールオフによる温かみ",
    }),
    dropout: p.number({
      default: 0.15,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "テープ劣化による突発的な音量・高域ドロップアウトの強さ",
    }),
    hiss: p.number({
      default: 0.14,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "アナログテープヒス雑音量（入力に連動して自然に減衰）",
    }),
    mix: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音とテープ処理音の混合比",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "ワウ・ドロップアウト・ヒスの乱数種",
    }),
  },
  example: {
    drive: 0.55,
    wow: 0.38,
    flutter: 0.28,
    warmth: 0.55,
    dropout: 0.22,
    hiss: 0.16,
    mix: 1,
    seed: 19,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const driveStream = ctx.number("drive");
    const wowStream = ctx.number("wow");
    const flutterStream = ctx.number("flutter");
    const warmth = clamp(ctx.number("warmth").first(), 0, 1);
    const dropout = clamp(ctx.number("dropout").first(), 0, 1);
    const hiss = clamp(ctx.number("hiss").first(), 0, 1);
    const mixStream = ctx.number("mix");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x7a9e0001));

    // 最大揺らぎ ~12ms の遅延ライン（先頭無音ゼロのため初期遅延は最小限に抑え、徐々に揺らぎへ移行）
    const ringLen = Math.max(256, Math.ceil(0.025 * sr));
    const ringL = new Float64Array(ringLen);
    const ringR = new Float64Array(ringLen);

    const bumpL = new ZdfSvf();
    const bumpR = new ZdfSvf();
    const lpL = new ZdfSvf();
    const lpR = new ZdfSvf();
    const hissBp = new ZdfSvf();
    const dcL = new DcBlocker(sr, 22);
    const dcR = new DcBlocker(sr, 22);

    bumpL.setParams("peak", 88, 1.4, warmth * 4.5, sr);
    bumpR.setParams("peak", 88, 1.4, warmth * 4.5, sr);
    const baseCut = clamp(15500 * Math.pow(0.22, warmth), 2200, nyquist);
    lpL.setParams("lowpass", baseCut, 0.707, 0, sr);
    lpR.setParams("lowpass", baseCut, 0.707, 0, sr);
    hissBp.setParams("bandpass", 5200, 0.85, 0, sr);

    const tau = Math.PI * 2;
    const wowFreq = 0.85 + prng.nextFloat() * 0.9;
    const flutterFreq = 7.5 + prng.nextFloat() * 5.5;
    let wowPhase = prng.nextFloat();
    let flutterPhase = prng.nextFloat();
    let magStateL = 0;
    let magStateR = 0;
    let env = 0;
    let dropGain = 1;
    let dropTimer = Math.round((0.08 + prng.nextFloat() * 0.2) * sr);
    let dropHold = 0;
    let writeIdx = 0;

    const atkCoeff = 1 - Math.exp(-1 / (0.005 * sr));
    const relCoeff = 1 - Math.exp(-1 / (0.14 * sr));
    const rampSamples = Math.max(1, Math.round(0.012 * sr));

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const drv = clamp(driveStream.at(i), 0, 1.5);
      const wow = clamp(wowStream.at(i), 0, 1.5);
      const flt = clamp(flutterStream.at(i), 0, 1.5);
      const m = clamp(mixStream.at(i), 0, 1);

      ringL[writeIdx] = inL;
      ringR[writeIdx] = inR;

      // 先頭 12ms で遅延中心を 0→基準値へ立ち上げて先頭無音をゼロにする
      const ramp = Math.min(1, i / rampSamples);
      const modMs =
        (Math.sin(wowPhase * tau) * 3.4 * wow + Math.sin(flutterPhase * tau) * 0.45 * flt) * ramp;
      const baseMs = (3.8 * wow + 0.6 * flt) * ramp;
      const delaySamp = clamp(((baseMs + modMs) / 1000) * sr, 0, ringLen - 4);

      const delL = readDelayLin(ringL, writeIdx, delaySamp);
      const delR = readDelayLin(ringR, writeIdx, delaySamp);

      // 磁気ヒステリシス風の非対称ソフト飽和（過去磁化 magState が僅かに残る）
      const gain = 1 + drv * 3.8;
      const bias = drv * 0.14;
      const hL = Math.tanh(delL * gain + magStateL * 0.22 * drv + bias) - Math.tanh(bias);
      const hR = Math.tanh(delR * gain + magStateR * 0.22 * drv + bias) - Math.tanh(bias);
      magStateL = magStateL * 0.88 + hL * 0.12;
      magStateR = magStateR * 0.88 + hR * 0.12;

      const norm = 1 / Math.max(0.7, Math.tanh(gain * 0.72));
      let wetL = lpL.processSample(bumpL.processSample(dcL.processSample(hL * norm)));
      let wetR = lpR.processSample(bumpR.processSample(dcR.processSample(hR * norm)));

      // テープドロップアウト（突発的な瞬断・レベル落ち）
      if (dropout > 0.01) {
        if (dropHold > 0) {
          dropHold--;
          dropGain += (1 - dropout * 0.72 - dropGain) * 0.025;
        } else {
          dropGain += (1 - dropGain) * 0.015;
          dropTimer--;
          if (dropTimer <= 0) {
            if (prng.nextFloat() < 0.35 + dropout * 0.5) {
              dropHold = Math.round((0.012 + prng.nextFloat() * 0.045) * sr);
            }
            dropTimer = Math.round((0.07 + prng.nextFloat() * (0.28 - dropout * 0.16)) * sr);
          }
        }
        wetL *= dropGain;
        wetR *= dropGain;
      }

      // 入力連動ヒス（無音時は自然に消えてクリックを出さない）
      const lvl = Math.max(Math.abs(inL), Math.abs(inR));
      env = lvl > env ? env + (lvl - env) * atkCoeff : env + (lvl - env) * relCoeff;
      if (hiss > 0.001) {
        const nL = prng.nextBipolar();
        const nR = nL * 0.7 + prng.nextBipolar() * 0.3;
        const hAmt = hiss * 0.045 * clamp(env * 3.5, 0, 1);
        wetL += hissBp.processSample(nL) * hAmt;
        wetR += hissBp.processSample(nR) * hAmt;
      }

      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;

      wowPhase += wowFreq / sr;
      if (wowPhase >= 1) wowPhase -= 1;
      flutterPhase += flutterFreq / sr;
      if (flutterPhase >= 1) flutterPhase -= 1;
      writeIdx = (writeIdx + 1) % ringLen;
    }

    return out;
  },
});
