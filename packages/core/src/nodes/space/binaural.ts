// space.binaural — 3D バイノーラル定位（方位角・仰角・距離の動的制御＋ITD 両耳時間差＋頭部影＋耳介ピンナフィルタ）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function readRing(buf: Float64Array, writeIdx: number, delaySamp: number): number {
  const len = buf.length;
  const pos = ((writeIdx - delaySamp) % len + len) % len;
  const i0 = Math.floor(pos);
  const i1 = (i0 + 1) % len;
  const frac = pos - i0;
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}

export default defineNode({
  type: "space.binaural",
  summary: "方位角・仰角・距離を動的制御し、ITD 両耳時間差・頭部影ローパス・耳介ピンナフィルタで 3D 立体定位する（背後・頭上・耳元の囁き用）",
  inputs: {
    in: { doc: "3D 定位させる入力音声" },
  },
  params: {
    azimuth: p.number({
      default: 0,
      min: -180,
      max: 180,
      hardMin: -720,
      hardMax: 720,
      unit: "deg",
      doc: "水平方位角（0=正面, -90=左, +90=右, ±180=背後。アニメーションで旋回・回り込みを描ける）",
    }),
    elevation: p.number({
      default: 0,
      min: -90,
      max: 90,
      hardMin: -90,
      hardMax: 90,
      unit: "deg",
      doc: "垂直仰角（0=耳の高さ, +90=真上, -90=真下）",
    }),
    distance: p.number({
      default: 1.5,
      min: 0.3,
      max: 25,
      hardMin: 0.2,
      hardMax: 80,
      unit: "m",
      doc: "聴取者からの距離（近いほど近接感・ITD/ILD 差が濃く、遠いほど減衰＆空気吸収）",
    }),
    itdStrength: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "両耳時間差（ITD）の強さ（下げるとモノラル互換性がさらに高まる）",
    }),
    rearDamp: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "背後（±90〜180°）に回り込んだときの高域遮蔽の強さ",
    }),
  },
  example: {
    azimuth: { from: -135, to: 110, start: 0, end: 0.8, ease: "inOutQuad" },
    elevation: { keys: [[0, -10], [0.4, 55], [0.8, 0]] },
    distance: { keys: [[0, 6.0], [0.4, 0.9], [0.8, 4.5]] },
    itdStrength: 0.75,
    rearDamp: 0.65,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const azStream = ctx.number("azimuth");
    const elStream = ctx.number("elevation");
    const distStream = ctx.number("distance");
    const itdStrength = clamp(ctx.number("itdStrength").first(), 0, 1.5);
    const rearDamp = clamp(ctx.number("rearDamp").first(), 0, 1);

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    // 最大 ITD ≈ 0.7ms + マージン
    const ringLen = Math.max(64, Math.ceil(0.003 * sr) + 8);
    const ringL = new Float64Array(ringLen);
    const ringR = new Float64Array(ringLen);

    // 頭部影（対側耳のローパス）＋背後遮蔽＋耳介ピンナ仰角ノッチ
    const shadowL = new ZdfSvf();
    const shadowR = new ZdfSvf();
    const pinnaL = new ZdfSvf();
    const pinnaR = new ZdfSvf();
    const distLp = new ZdfSvf();
    const lowMonoLp = new ZdfSvf();
    lowMonoLp.setParams("lowpass", 150, 0.707, 0, sr);

    const headRadiusM = 0.0875;
    const speedOfSound = 343;
    let writeIdx = 0;
    const updateStride = 16;

    // 平滑化状態
    let curDelayL = 1;
    let curDelayR = 1;
    let curGainL = 1;
    let curGainR = 1;

    for (let i = 0; i < total; i++) {
      const azRad = (azStream.at(i) * Math.PI) / 180;
      const elDeg = clamp(elStream.at(i), -90, 90);
      const elRad = (elDeg * Math.PI) / 180;
      const dist = clamp(distStream.at(i), 0.2, 80);

      // 水平投影角度（頭上 ±90° では左右差が自然に 0 へ収束）
      const sinLat = clamp(Math.sin(azRad) * Math.cos(elRad), -1, 1);
      const theta = Math.asin(sinLat);
      // Woodworth ITD 式（最大約 0.65ms * itdStrength）
      const itdSec = (headRadiusM / speedOfSound) * (Math.abs(theta) + Math.abs(sinLat)) * itdStrength * 0.72;
      const itdSamp = clamp(itdSec * sr, 0, ringLen - 4);

      const targetDelayL = sinLat > 0 ? 1 + itdSamp : 1;
      const targetDelayR = sinLat < 0 ? 1 + itdSamp : 1;

      // ILD（頭部影による左右音圧差 + 距離減衰）
      const nearFactor = clamp(1.2 / Math.max(0.35, dist), 0.12, 1.35);
      const distAtten = clamp(1.4 / (0.65 + dist * 0.55), 0.14, 1.25);
      const sideBias = sinLat * (0.42 + 0.18 * clamp(nearFactor, 0, 1));
      const targetGainL = clamp(1 - sideBias, 0.22, 1.25) * distAtten;
      const targetGainR = clamp(1 + sideBias, 0.22, 1.25) * distAtten;

      curDelayL += (targetDelayL - curDelayL) * 0.04;
      curDelayR += (targetDelayR - curDelayR) * 0.04;
      curGainL += (targetGainL - curGainL) * 0.04;
      curGainR += (targetGainR - curGainR) * 0.04;

      if (i % updateStride === 0) {
        // 背後（cos(az) < 0）での高域減衰
        const rearFactor = clamp(-Math.cos(azRad) * Math.cos(elRad), 0, 1) * rearDamp;
        const farL = clamp(sinLat, 0, 1);
        const farR = clamp(-sinLat, 0, 1);
        const cutL = clamp(17000 * Math.pow(0.14, farL * 0.72 + rearFactor * 0.45), 900, nyquist);
        const cutR = clamp(17000 * Math.pow(0.14, farR * 0.72 + rearFactor * 0.45), 900, nyquist);
        shadowL.setParams("lowpass", cutL, 0.65, 0, sr);
        shadowR.setParams("lowpass", cutR, 0.65, 0, sr);

        // 耳介ピンナ仰角ノッチ（-45° で ~5.8kHz → 0° で ~7.6kHz → +60° で ~10.5kHz）
        const pinnaHz = clamp(7600 + elDeg * 42, 4200, nyquist * 0.92);
        const pinnaGainDb = -6.5 + (elDeg / 90) * 3.0;
        pinnaL.setParams("peak", pinnaHz, 3.2, pinnaGainDb, sr);
        pinnaR.setParams("peak", pinnaHz * 1.03, 3.2, pinnaGainDb, sr);

        // 距離による空気高域吸収
        const airCut = clamp(18000 * Math.exp(-Math.max(0, dist - 1.2) * 0.065), 1800, nyquist);
        distLp.setParams("lowpass", airCut, 0.707, 0, sr);
      }

      const mono = 0.5 * (src.left[i]! + src.right[i]!);
      const airSig = distLp.processSample(mono);
      const lowMono = lowMonoLp.processSample(airSig);
      const hiSig = airSig - lowMono;

      ringL[writeIdx] = hiSig;
      ringR[writeIdx] = hiSig;

      const delL = readRing(ringL, writeIdx, curDelayL);
      const delR = readRing(ringR, writeIdx, curDelayR);

      const shapedL = pinnaL.processSample(shadowL.processSample(delL)) * curGainL + lowMono * distAtten;
      const shapedR = pinnaR.processSample(shadowR.processSample(delR)) * curGainR + lowMono * distAtten;

      out.left[i] = shapedL;
      out.right[i] = shapedR;

      writeIdx = (writeIdx + 1) % ringLen;
    }

    return out;
  },
});
