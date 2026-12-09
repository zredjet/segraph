// phys.pipe — 導波管共鳴管＋気流励振物理モデル（角笛・笛・木管リード・蒸気噴出・火炎ジェット・ホイッスル用）。

import { clamp, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function readDelayHermite(buf: Float64Array, writeIdx: number, delaySamples: number): number {
  const len = buf.length;
  const pos = writeIdx - delaySamples;
  const wrapped = ((pos % len) + len) % len;
  const i1 = Math.floor(wrapped);
  const frac = wrapped - i1;
  const i0 = (i1 - 1 + len) % len;
  const i2 = (i1 + 1) % len;
  const i3 = (i1 + 2) % len;

  const y0 = buf[i0]!;
  const y1 = buf[i1]!;
  const y2 = buf[i2]!;
  const y3 = buf[i3]!;

  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

export default defineNode({
  type: "phys.pipe",
  summary: "エアジェット／リード／リップ励振と導波管共鳴管による物理モデル（角笛・笛・蒸気噴出・火炎放射・ホイッスル用）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["horn", "flute", "reed", "steam", "flame", "whistle"],
      default: "horn",
      doc: "共鳴管・気流モデル（horn=戦角笛/金管, flute=横笛, reed=木管リード, steam=高圧蒸気, flame=火炎ジェット, whistle=笛鳴り/警笛）",
    }),
    freq: p.number({
      default: 220,
      min: 45,
      max: 4500,
      hardMin: 30,
      hardMax: 9000,
      unit: "Hz",
      curve: "exp",
      doc: "共鳴管の基本周波数（steam/flame ではノズル共鳴ピッチ）",
    }),
    blow: p.number({
      default: 0.72,
      min: 0,
      max: 1.4,
      hardMin: 0,
      hardMax: 2.0,
      doc: "吹奏圧・噴射圧（アニメーションで立ち上がりや強弱、吹き込みの割れを描く）",
    }),
    turbulence: p.number({
      default: 0.32,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "気流ノイズ・息のザラつき量",
    }),
    brightness: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "管壁・ベル反射の明るさ（高いほど金属ラッパ・鋭い噴射音）",
    }),
    flutter: p.number({
      default: 0.14,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "気流の脈動・フラッタータンギング量",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "気流乱流の乱数種",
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
    model: "horn",
    freq: { from: 130, to: 146.8, start: 0, end: 0.14, ease: "outQuad", curve: "exp" },
    blow: { keys: [[0, 0.2, "outQuad"], [0.12, 0.92, "inOutQuad"], [0.65, 0.75, "inQuad"], [0.95, 0.0]] },
    turbulence: 0.26,
    brightness: 0.62,
    flutter: 0.18,
    seed: 7,
  },
  process(ctx) {
    const model = ctx.enum("model");
    const freqStream = ctx.number("freq");
    const blowStream = ctx.number("blow");
    const turbStream = ctx.number("turbulence");
    const brightStream = ctx.number("brightness");
    const flutterStream = ctx.number("flutter");
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0xb1be0001));

    // 最大 30Hz に対応できる導波管リングバッファ
    const maxDelay = Math.ceil(sr / 24) + 16;
    const bore = new Float64Array(maxDelay);
    const jetBuf = new Float64Array(Math.max(64, Math.ceil(maxDelay * 0.5)));

    const reflLp = new ZdfSvf();
    const radFilter = new ZdfSvf();
    const nozzleBp = new ZdfSvf();
    const nozzleBpR = new ZdfSvf();
    const dcL = new DcBlocker(sr, 24);
    const dcR = new DcBlocker(sr, 24);

    let writeIdx = 0;
    let jetWriteIdx = 0;
    let flutterPhase = 0;
    let lipPhase = 0;
    let flameLfo = 0;
    let prevOutL = 0;
    let prevOutR = 0;
    const tau = Math.PI * 2;
    const updateStride = 16;

    for (let i = 0; i < total; i++) {
      const f = clamp(freqStream.at(i), 30, nyquist * 0.5);
      const blow = clamp(blowStream.at(i), 0, 2.0);
      const turb = clamp(turbStream.at(i), 0, 1);
      const bright = clamp(brightStream.at(i), 0, 1);
      const flutter = clamp(flutterStream.at(i), 0, 1);
      const g = dbToGain(gainStream.at(i));

      if (i % updateStride === 0) {
        const lpCut = clamp(f * (2.2 + bright * 11.5), 250, nyquist);
        reflLp.setParams("lowpass", lpCut, 0.72, 0, sr);
        if (model === "steam") {
          nozzleBp.setParams("bandpass", clamp(f * 3.8, 600, nyquist), 1.4, 0, sr);
          nozzleBpR.setParams("bandpass", clamp(f * 4.15, 650, nyquist), 1.4, 0, sr);
          radFilter.setParams("highpass", 420, 0.707, 0, sr);
        } else if (model === "flame") {
          nozzleBp.setParams("bandpass", clamp(f * 1.4, 140, 2200), 1.1, 0, sr);
          nozzleBpR.setParams("bandpass", clamp(f * 1.55, 160, 2400), 1.1, 0, sr);
          radFilter.setParams("lowpass", clamp(700 + bright * 4200, 300, nyquist), 0.75, 0, sr);
        } else {
          nozzleBp.setParams("bandpass", clamp(f * 2.4, 400, nyquist), 1.8, 0, sr);
          nozzleBpR.setParams("bandpass", clamp(f * 2.55, 420, nyquist), 1.8, 0, sr);
          radFilter.setParams("highshelf", clamp(f * 3.2, 400, nyquist), 0.707, (bright - 0.5) * 8, sr);
        }
      }

      const nL = prng.nextBipolar();
      const nR = prng.nextBipolar();
      // モノラル芯を保つため L/R 乱流を緩やかに相関させる
      const corrR = nL * 0.78 + nR * 0.22;

      flutterPhase += (13.5 + turb * 9) / sr;
      if (flutterPhase >= 1) flutterPhase -= 1;
      flameLfo = flameLfo * 0.994 + nL * 0.006;

      const modBlow = blow * (1 + flutter * 0.28 * Math.sin(flutterPhase * tau));
      const delaySamples = clamp(sr / f - 1.5, 4, maxDelay - 6);
      const boreReturn = readDelayHermite(bore, writeIdx, delaySamples);
      const filteredReturn = reflLp.processSample(boreReturn);

      let boreInject = 0;
      let directL = 0;
      let directR = 0;

      if (model === "horn") {
        // 金管・戦角笛: リップ振動パルス + 導波管フィードバックで太いブラス倍音を生成
        lipPhase += (f * (1 + flameLfo * 0.06)) / sr;
        if (lipPhase >= 1) lipPhase -= 1;
        const lipPulse = Math.tanh(Math.sin(lipPhase * tau) * (1.6 + modBlow * 2.2) + Math.sin(lipPhase * tau * 2) * 0.45);
        const breathNoise = nL * (0.06 + turb * 0.22) * modBlow;
        boreInject = Math.tanh((lipPulse * 0.55 * modBlow + breathNoise + filteredReturn * 0.74) * 1.1);
        directL = boreInject * 0.72 + nozzleBp.processSample(nL * modBlow) * turb * 0.18;
        directR = boreInject * 0.72 + nozzleBpR.processSample(corrR * modBlow) * turb * 0.18;
      } else if (model === "flute" || model === "whistle") {
        // 横笛・ホイッスル: エアジェット遅延＋3次非線形（x - x^3）による自励発振
        const jetDelay = clamp(delaySamples * (model === "whistle" ? 0.28 : 0.34), 2, jetBuf.length - 5);
        const breathIn = modBlow * (model === "whistle" ? 0.72 : 0.65) + nL * (0.14 + turb * (model === "whistle" ? 0.2 : 0.42)) * modBlow;
        const jetIn = breathIn - filteredReturn * (model === "whistle" ? 0.55 : 0.48);
        jetBuf[jetWriteIdx] = jetIn;
        const jetDelayed = readDelayHermite(jetBuf, jetWriteIdx, jetDelay);
        const x = clamp(jetDelayed * 1.35, -1.25, 1.25);
        const jetNonlin = x - 0.34 * x * x * x;
        boreInject = Math.tanh(jetNonlin * 0.62 + filteredReturn * (model === "whistle" ? 0.88 : 0.82));
        const edgeL = nozzleBp.processSample(nL * modBlow) * (0.12 + turb * 0.35);
        const edgeR = nozzleBpR.processSample(corrR * modBlow) * (0.12 + turb * 0.35);
        directL = boreInject * 0.82 + edgeL;
        directR = boreInject * 0.82 + edgeR;
      } else if (model === "reed") {
        // 木管リード: 圧力差によるリード開閉クランプ（奇数次倍音が豊かなクラリネット／オーボエ的響き）
        const deltaP = modBlow * 0.85 - filteredReturn * 0.88;
        const reedRefl = clamp(0.75 - 0.55 * deltaP, -0.9, 0.9);
        const breath = nL * (0.08 + turb * 0.24) * modBlow;
        boreInject = Math.tanh((modBlow * 0.42 + filteredReturn * reedRefl + breath) * 1.2);
        // 管端の反転反射で奇数倍音構造を作る
        bore[writeIdx] = -boreInject;
        directL = boreInject * 0.85 + nozzleBp.processSample(nL * modBlow) * turb * 0.14;
        directR = boreInject * 0.85 + nozzleBpR.processSample(corrR * modBlow) * turb * 0.14;
      } else if (model === "steam") {
        // 高圧蒸気噴出: 管内共鳴を伴う鋭い高圧エアジェット
        const jetL = nL * modBlow;
        const jetR = corrR * modBlow;
        boreInject = Math.tanh((jetL * 0.45 + filteredReturn * (0.52 + bright * 0.22)) * 1.1);
        const hissL = nozzleBp.processSample(jetL) * (1.25 + turb * 0.9);
        const hissR = nozzleBpR.processSample(jetR) * (1.25 + turb * 0.9);
        directL = boreInject * 0.48 + hissL * 0.65;
        directR = boreInject * 0.48 + hissR * 0.65;
      } else {
        // flame: 脈動する低域燃焼乱流＋共鳴ダクトうねり
        const surge = 0.55 + 0.45 * Math.tanh(flameLfo * 18);
        const rawL = nL * modBlow * surge;
        const rawR = corrR * modBlow * surge;
        boreInject = Math.tanh((rawL * 0.55 + filteredReturn * 0.62) * 1.15);
        const roarL = nozzleBp.processSample(rawL) * (1.45 + turb * 0.8);
        const roarR = nozzleBpR.processSample(rawR) * (1.45 + turb * 0.8);
        directL = boreInject * 0.52 + roarL * 0.72;
        directR = boreInject * 0.52 + roarR * 0.72;
      }

      if (model !== "reed") {
        bore[writeIdx] = boreInject;
      }
      writeIdx = (writeIdx + 1) % maxDelay;
      jetWriteIdx = (jetWriteIdx + 1) % jetBuf.length;

      // 管口放射の微小ハイパス特性＋ステレオ微差
      const radL = radFilter.processSample(directL);
      const radR = directR + (radL - directL) * 0.85;
      const outL = dcL.processSample(Math.tanh((radL * 0.88 + prevOutL * 0.12) * 1.1)) * g;
      const outR = dcR.processSample(Math.tanh((radR * 0.88 + prevOutR * 0.12) * 1.1)) * g;
      prevOutL = radL;
      prevOutR = radR;

      out.left[i] = outL;
      out.right[i] = outR;
    }

    return out;
  },
});
