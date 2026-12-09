// dyn.subgen — サブハーモニック・エンハンサー（爆発・巨大足音・重打撃へ胸に響くオクターブ下重低音を自動補強）。

import { clamp, createStereoBuffer } from "../../dsp/buffer";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "dyn.subgen",
  summary: "入力の低域から 1〜2 オクターブ下の重低音サブハーモニックを位相追従生成してモノラル芯で補強する（爆発・重打撃・ボス足音用）",
  inputs: {
    in: { doc: "重低音を補強する入力音声" },
  },
  params: {
    crossover: p.number({
      default: 130,
      min: 50,
      max: 320,
      hardMin: 35,
      hardMax: 500,
      unit: "Hz",
      curve: "exp",
      animatable: false,
      doc: "サブ生成の抽出対象とする低域上限周波数",
    }),
    oct1: p.number({
      default: 0.75,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.5,
      doc: "1 オクターブ下（÷2）サブハーモニックの量",
    }),
    oct2: p.number({
      default: 0.2,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.5,
      doc: "2 オクターブ下（÷4）超重低音の量",
    }),
    tightness: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "低域エンベロープ追従のタイトさ（高いほど余計なボワつきを抑えて締める）",
    }),
    drive: p.number({
      default: 0.28,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "サブ層へ倍音サチュレーションを加え、スマホ等でも低音の迫力を感じさせる量",
    }),
    mix: p.number({
      default: 0.6,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "原音へ重ねるサブハーモニックの強さ（原音の芯を保ったまま加算ブレンド）",
    }),
  },
  example: {
    crossover: 140,
    oct1: 0.85,
    oct2: 0.25,
    tightness: 0.7,
    drive: 0.35,
    mix: 0.65,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const crossover = ctx.number("crossover").first();
    const oct1Stream = ctx.number("oct1");
    const oct2Stream = ctx.number("oct2");
    const tightness = clamp(ctx.number("tightness").first(), 0, 1);
    const drive = clamp(ctx.number("drive").first(), 0, 1);
    const mixStream = ctx.number("mix");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    // 抽出バンド（35Hz〜crossover）のバンド限定フィルタ
    const extractLp1 = new ZdfSvf();
    const extractLp2 = new ZdfSvf();
    const extractHp = new ZdfSvf();
    extractLp1.setParams("lowpass", crossover, 0.707, 0, sr);
    extractLp2.setParams("lowpass", crossover, 0.707, 0, sr);
    extractHp.setParams("highpass", 32, 0.707, 0, sr);

    // 分周矩形波を滑らかな重低音サイン寄り波形へ整えるローパス
    const sub1Lp1 = new ZdfSvf();
    const sub1Lp2 = new ZdfSvf();
    sub1Lp1.setParams("lowpass", clamp(crossover * 0.62, 35, 220), 0.78, 0, sr);
    sub1Lp2.setParams("lowpass", clamp(crossover * 0.62, 35, 220), 0.78, 0, sr);

    const sub2Lp1 = new ZdfSvf();
    const sub2Lp2 = new ZdfSvf();
    sub2Lp1.setParams("lowpass", clamp(crossover * 0.38, 28, 130), 0.78, 0, sr);
    sub2Lp2.setParams("lowpass", clamp(crossover * 0.38, 28, 130), 0.78, 0, sr);

    // 26Hz 未満の超低周波直流成分をカットしてヘッドルームを守る
    const subHp = new ZdfSvf();
    subHp.setParams("highpass", 26, 0.707, 0, sr);
    const dc = new DcBlocker(sr, 22);

    const atkSec = 0.002 + (1 - tightness) * 0.012;
    const relSec = 0.025 + (1 - tightness) * 0.16;
    const atkCoeff = 1 - Math.exp(-1 / (atkSec * sr));
    const relCoeff = 1 - Math.exp(-1 / (relSec * sr));

    let prevLow = 0;
    let flip1 = 1;
    let flip2 = 1;
    let env = 0;

    for (let i = 0; i < total; i++) {
      const inL = src.left[i]!;
      const inR = src.right[i]!;
      const mono = 0.5 * (inL + inR);

      const lowBand = extractHp.processSample(extractLp2.processSample(extractLp1.processSample(mono)));

      // ゼロ交差フリップフロップ分周（立ち上がりエッジごとに符号反転 → ÷2、さらに ÷2 で ÷4）
      if (prevLow <= 0 && lowBand > 0) {
        flip1 = -flip1;
        if (flip1 > 0) {
          flip2 = -flip2;
        }
      }
      prevLow = lowBand;

      const absLow = Math.abs(lowBand);
      env = absLow > env ? env + (absLow - env) * atkCoeff : env + (absLow - env) * relCoeff;

      const s1 = sub1Lp2.processSample(sub1Lp1.processSample(flip1 * env));
      const s2 = sub2Lp2.processSample(sub2Lp1.processSample(flip2 * env));

      const o1 = clamp(oct1Stream.at(i), 0, 2.5);
      const o2 = clamp(oct2Stream.at(i), 0, 2.5);
      const m = clamp(mixStream.at(i), 0, 1);

      let sub = (s1 * o1 + s2 * o2) * 1.65;
      if (drive > 0) {
        const drv = 1 + drive * 3.8;
        sub = Math.tanh(sub * drv) / Math.tanh(drv * 0.75);
      }
      sub = dc.processSample(subHp.processSample(sub));

      // 原音を保ちながらモノラル芯でサブを補強（位相破壊ゼロ）
      out.left[i] = inL + sub * m;
      out.right[i] = inR + sub * m;
    }

    return out;
  },
});
