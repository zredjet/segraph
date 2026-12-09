// mod.envfollow — エンベロープフォロワー（入力やサイドチェインの音量包絡線でフィルタ／歪み／振幅を動的変調）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { ZdfSvf, type FilterMode } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "mod.envfollow",
  summary: "入力音声（または sidechain 信号）の音量包絡線を追跡し、フィルタ開閉・歪み・振幅をリアルタイムに動的変調する（爆発の唸り・ワウ・有機的フォーリー加工用）",
  inputs: {
    in: { doc: "変調を受ける音声" },
    sidechain: { optional: true, doc: "包絡線検出に使う外部トリガー音声（省略時は in 自身を追跡）" },
  },
  params: {
    target: p.enum({
      values: ["lowpass", "bandpass", "highpass", "drive", "gain"],
      default: "lowpass",
      doc: "変調対象（lowpass/bandpass/highpass=動的フィルタ開閉, drive=音量連動歪み, gain=動的ゲイン）",
    }),
    attack: p.number({
      default: 0.006,
      min: 0.0005,
      max: 0.2,
      hardMin: 0.0002,
      hardMax: 2.0,
      unit: "s",
      animatable: false,
      doc: "包絡線の立ち上がり追従時間",
    }),
    release: p.number({
      default: 0.12,
      min: 0.008,
      max: 1.5,
      hardMin: 0.002,
      hardMax: 5.0,
      unit: "s",
      animatable: false,
      doc: "包絡線の減衰追従時間",
    }),
    sensitivity: p.number({
      default: 2.0,
      min: 0.2,
      max: 12,
      hardMin: 0.05,
      hardMax: 40,
      doc: "包絡線検出の感度倍率",
    }),
    amount: p.number({
      default: 0.85,
      min: -1,
      max: 1,
      hardMin: -1,
      hardMax: 1,
      doc: "変調量（正で音量が大きいほど開く・増える、負で逆方向・ダッキング）",
    }),
    baseFreq: p.number({
      default: 360,
      min: 40,
      max: 12000,
      hardMin: 25,
      hardMax: 18000,
      unit: "Hz",
      curve: "exp",
      doc: "無音時の基準周波数（フィルタ系 target のとき）",
    }),
    rangeOct: p.number({
      default: 4.0,
      min: 0.2,
      max: 7.0,
      hardMin: 0.1,
      hardMax: 9.0,
      unit: "oct",
      doc: "包絡線最大時の周波数スイング幅（オクターブ）",
    }),
    q: p.number({
      default: 2.0,
      min: 0.4,
      max: 12,
      hardMin: 0.2,
      hardMax: 24,
      doc: "フィルタの共鳴 Q（フィルタ系 target のとき）",
    }),
    driveDb: p.number({
      default: 18,
      min: 0,
      max: 36,
      hardMin: 0,
      hardMax: 48,
      unit: "dB",
      doc: "最大ドライブ量（target=drive のとき）",
    }),
    mix: p.number({
      default: 1.0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音との混合比",
    }),
  },
  example: {
    target: "bandpass",
    attack: 0.005,
    release: 0.14,
    sensitivity: 2.5,
    amount: 0.9,
    baseFreq: 320,
    rangeOct: 3.8,
    q: 2.6,
    mix: 0.85,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const sc = ctx.inputs.sidechain ?? src;
    const target = ctx.enum("target");
    const attackSec = ctx.number("attack").first();
    const releaseSec = ctx.number("release").first();
    const sensStream = ctx.number("sensitivity");
    const amtStream = ctx.number("amount");
    const baseFreqStream = ctx.number("baseFreq");
    const rangeOctStream = ctx.number("rangeOct");
    const qStream = ctx.number("q");
    const driveDbStream = ctx.number("driveDb");
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const svfL = new ZdfSvf();
    const svfR = new ZdfSvf();

    const attCoeff = Math.exp(-1 / Math.max(1, attackSec * sr));
    const relCoeff = Math.exp(-1 / Math.max(1, releaseSec * sr));

    let env = 0;
    const isFilter = target === "lowpass" || target === "bandpass" || target === "highpass";

    for (let i = 0; i < total; i++) {
      const scVal = Math.max(Math.abs(sc.left[i]!), Math.abs(sc.right[i]!));
      env = scVal > env ? attCoeff * env + (1 - attCoeff) * scVal : relCoeff * env + (1 - relCoeff) * scVal;

      const normEnv = clamp(env * sensStream.at(i), 0, 1);
      const amt = clamp(amtStream.at(i), -1, 1);
      const mod = normEnv * amt;
      const m = clamp(mixStream.at(i), 0, 1);

      const inL = src.left[i]!;
      const inR = src.right[i]!;
      let wetL = inL;
      let wetR = inR;

      if (isFilter) {
        const baseF = clamp(baseFreqStream.at(i), 25, sr * 0.44);
        const oct = clamp(rangeOctStream.at(i), 0.1, 9);
        const fc = clamp(baseF * Math.pow(2, mod * oct), 25, sr * 0.44);
        const q = clamp(qStream.at(i), 0.2, 24);
        svfL.setParams(target as FilterMode, fc, q, 0, sr);
        svfR.setParams(target as FilterMode, fc, q, 0, sr);
        wetL = svfL.processSample(inL);
        wetR = svfR.processSample(inR);
      } else if (target === "drive") {
        const drvDb = Math.max(0, driveDbStream.at(i) * Math.max(0, mod));
        const drvLin = dbToGain(drvDb);
        wetL = Math.tanh(inL * drvLin);
        wetR = Math.tanh(inR * drvLin);
      } else {
        // gain: 正で包絡線に追従するゲート／エクスパンダ、負でサイドチェインダッキング
        const g = amt >= 0 ? clamp((1 - amt) + normEnv * amt, 0, 2) : clamp(1 + mod, 0.05, 1.5);
        wetL = inL * g;
        wetR = inR * g;
      }

      out.left[i] = inL * (1 - m) + wetL * m;
      out.right[i] = inR * (1 - m) + wetR * m;
    }

    return out;
  },
});
