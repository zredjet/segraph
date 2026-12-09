// space.graindelay — Output Portal / Soundtoys Crystallizer 流 フィードバック・グラニュラーディレイ FX（ピッチシフト・逆再生・スプレイ・結晶スパイラル残響）。

import { clamp, createStereoBuffer, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface DelayGrain {
  active: boolean;
  age: number;
  len: number;
  readPos: number;
  rate: number;
  panL: number;
  panR: number;
}

const MAX_GRAINS = 40;

export default defineNode({
  type: "space.graindelay",
  summary:
    "Output Portal / Soundtoys Crystallizer 流のフィードバック・グラニュラーディレイ FX。入力を微小グレインへ刻みながらピッチシフト・逆再生・スプレイ拡散し、フィードバックで結晶スパイラル残響や異次元エコーを作る",
  inputs: {
    in: { doc: "グラニュラーディレイを通す入力音声" },
  },
  params: {
    delayTime: p.number({
      default: 0.16,
      min: 0.02,
      max: 1.2,
      hardMin: 0.01,
      hardMax: 2.0,
      unit: "s",
      curve: "exp",
      doc: "基準ディレイタイム",
    }),
    grainSize: p.number({
      default: 0.065,
      min: 0.012,
      max: 0.35,
      hardMin: 0.008,
      hardMax: 0.5,
      unit: "s",
      curve: "exp",
      animatable: false,
      doc: "1 粒あたりのグレイン長",
    }),
    density: p.number({
      default: 18,
      min: 3,
      max: 48,
      hardMin: 2,
      hardMax: 80,
      unit: "Hz",
      animatable: false,
      doc: "1 秒あたりのグレイン発生密度（loop=true 時は自動整数周期同期）",
    }),
    pitchShift: p.number({
      default: 12,
      min: -24,
      max: 24,
      hardMin: -24,
      hardMax: 24,
      unit: "st",
      doc: "グレイン再生ピッチシフト量（+12=オクターブ結晶上昇, +7=5 度ハーモニー, -12=深淵オクターブ下降）",
    }),
    reverseProb: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "逆再生（リバース）グレインの出現確率",
    }),
    spray: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "読み出しディレイ位置のランダム拡散（スプレイ）量",
    }),
    feedback: p.number({
      default: 0.48,
      min: 0,
      max: 0.88,
      hardMin: 0,
      hardMax: 0.92,
      doc: "フィードバック量（ピッチシフトと組み合わせるとスパイラル上昇／下降残響になる）",
    }),
    damp: p.number({
      default: 7500,
      min: 600,
      max: 16000,
      hardMin: 300,
      hardMax: 20000,
      unit: "Hz",
      curve: "exp",
      doc: "フィードバック内の高域ダンピング周波数",
    }),
    stereo: p.number({
      default: 0.72,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "グレインごとのステレオ定位広がり",
    }),
    wet: p.number({
      default: 0.48,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "ウェット比率",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "グレイン配置・逆再生・定位の乱数種",
    }),
  },
  example: {
    delayTime: 0.14,
    grainSize: 0.068,
    density: 20,
    pitchShift: 12,
    reverseProb: 0.4,
    spray: 0.22,
    feedback: 0.52,
    damp: 7800,
    stereo: 0.78,
    wet: 0.48,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const delayStream = ctx.number("delayTime");
    const grainSizeSec = clamp(ctx.number("grainSize").first(), 0.008, 0.5);
    const rawDensity = clamp(ctx.number("density").first(), 2, 80);
    const pitchStream = ctx.number("pitchShift");
    const reverseProb = clamp(ctx.number("reverseProb").first(), 0, 1);
    const spray = clamp(ctx.number("spray").first(), 0, 1);
    const fbStream = ctx.number("feedback");
    const dampStream = ctx.number("damp");
    const stereo = clamp(ctx.number("stereo").first(), 0, 1);
    const wetStream = ctx.number("wet");
    const seed = ctx.int("seed");

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const dur = Math.max(1e-6, ctx.duration);
    const out = createStereoBuffer(total);
    if (total === 0) return out;

    const tau = Math.PI * 2;
    const prng = new Prng(seedMix(seed, 0x64a17de1));

    const grainSamp = Math.max(128, Math.round(grainSizeSec * sr));
    const effDensity = ctx.loop
      ? Math.max(2, Math.round(rawDensity * dur)) / dur
      : rawDensity;
    const spawnInterval = Math.max(24, sr / effDensity);

    // ピッチ上昇（最大 4 倍速）や最大ディレイ 2.0s + スプレイでも安全に収まるリングバッファ
    const ringLen = Math.ceil(sr * 2.4) + grainSamp * 5 + 512;
    const ringL = new Float64Array(ringLen);
    const ringR = new Float64Array(ringLen);

    const grains: DelayGrain[] = [];
    for (let g = 0; g < MAX_GRAINS; g++) {
      grains.push({ active: false, age: 0, len: grainSamp, readPos: 0, rate: 1, panL: 0.707, panR: 0.707 });
    }

    const lpL = new ZdfSvf();
    const lpR = new ZdfSvf();
    const dcL = new DcBlocker(sr, 28);
    const dcR = new DcBlocker(sr, 28);

    const expectedOverlap = Math.max(1, grainSizeSec * effDensity);
    const grainNorm = 1 / Math.sqrt(expectedOverlap * 0.52);

    let writeIdx = 0;
    let spawnTimer = 0;
    let fbL = 0;
    let fbR = 0;

    const readRing = (buf: Float64Array, pos: number): number => {
      let p = pos % ringLen;
      if (p < 0) p += ringLen;
      const i0 = Math.floor(p);
      const i1 = (i0 + 1) % ringLen;
      const frac = p - i0;
      return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
    };

    const spawnGrain = (delaySamp: number, semitones: number): void => {
      let slot: DelayGrain | null = null;
      for (let g = 0; g < MAX_GRAINS; g++) {
        if (!grains[g]!.active) {
          slot = grains[g]!;
          break;
        }
      }
      if (!slot) return;

      const ratio = Math.pow(2, clamp(semitones, -24, 24) / 12);
      const isRev = prng.nextFloat() < reverseProb;
      const spraySamp = spray * prng.nextFloat() * Math.min(sr * 0.32, delaySamp * 0.75 + grainSamp);

      // 順再生・逆再生ともに writeIdx を追い越さない安全オフセットを計算
      const safeMargin = isRev
        ? Math.max(16, grainSamp * 0.15)
        : Math.max(16, grainSamp * Math.max(0, ratio - 1) + 16);
      const baseDelay = clamp(delaySamp + spraySamp + safeMargin, safeMargin, ringLen - grainSamp * Math.max(1, ratio) - 32);

      let startPos = writeIdx - baseDelay;
      if (startPos < 0) startPos += ringLen;

      const pan = prng.nextBipolar() * stereo;
      const [pL, pR] = panGains(pan);

      slot.active = true;
      slot.age = 0;
      slot.len = grainSamp;
      slot.readPos = startPos;
      slot.rate = isRev ? -ratio : ratio;
      slot.panL = pL;
      slot.panR = pR;
    };

    const stepSample = (
      dryL: number,
      dryR: number,
      delaySec: number,
      semitones: number,
      fb: number,
      dampHz: number,
    ): [number, number] => {
      ringL[writeIdx] = dryL + fbL * fb;
      ringR[writeIdx] = dryR + fbR * fb;

      const delaySamp = clamp(delaySec * sr, 32, sr * 2.0);
      spawnTimer -= 1;
      if (spawnTimer <= 0) {
        spawnGrain(delaySamp, semitones);
        const jitter = ctx.loop ? 1 : 0.85 + prng.nextFloat() * 0.3;
        spawnTimer += spawnInterval * jitter;
      }

      let sumL = 0;
      let sumR = 0;
      for (let g = 0; g < MAX_GRAINS; g++) {
        const gr = grains[g]!;
        if (!gr.active) continue;
        const u = gr.age / gr.len;
        const env = 0.5 - 0.5 * Math.cos(tau * u);
        const sL = readRing(ringL, gr.readPos);
        const sR = readRing(ringR, gr.readPos);
        // ステレオ像とモノラル互換性を両立するパニング合成
        const mono = (sL + sR) * 0.5;
        const gL = (sL * (1 - stereo * 0.4) + mono * stereo * 0.4) * gr.panL * 1.414;
        const gR = (sR * (1 - stereo * 0.4) + mono * stereo * 0.4) * gr.panR * 1.414;
        sumL += gL * env;
        sumR += gR * env;

        gr.readPos += gr.rate;
        if (gr.readPos < 0) gr.readPos += ringLen;
        else if (gr.readPos >= ringLen) gr.readPos -= ringLen;

        gr.age += 1;
        if (gr.age >= gr.len) gr.active = false;
      }

      const wetL = sumL * grainNorm;
      const wetR = sumR * grainNorm;

      lpL.setParams("lowpass", dampHz, 0.707, 0, sr);
      lpR.setParams("lowpass", dampHz, 0.707, 0, sr);
      fbL = Math.tanh(dcL.processSample(lpL.processSample(wetL * 0.88 + wetR * 0.12)) * 0.92);
      fbR = Math.tanh(dcR.processSample(lpR.processSample(wetR * 0.88 + wetL * 0.12)) * 0.92);

      writeIdx = (writeIdx + 1) % ringLen;
      return [wetL, wetR];
    };

    if (ctx.loop) {
      // loop=true では renderGraph が 3 周プリロールするため、先頭 2 周でフィードバックを完全定常化し、
      // 最終 1 周（nCycle）に対して終端継続を等パワーオーバーラップラップした完全周期バッファを全 3 周へ展開する
      const nCycle = ctx.numSamples;
      const cycleBase = total - nCycle;

      // 先頭 2 周分（0 .. cycleBase - 1）をそのまま流してディレイ・フィードバック・グレインを定常化
      for (let i = 0; i < cycleBase; i++) {
        stepSample(
          src.left[i]!,
          src.right[i]!,
          clamp(delayStream.at(i), 0.01, 2.0),
          clamp(pitchStream.at(i), -24, 24),
          clamp(fbStream.at(i), 0, 0.92),
          clamp(dampStream.at(i), 300, sr * 0.43),
        );
      }

      // 最終 1 周をレンダリング
      const wetBufL = new Float64Array(nCycle);
      const wetBufR = new Float64Array(nCycle);
      for (let i = 0; i < nCycle; i++) {
        const sIdx = cycleBase + i;
        const [wL, wR] = stepSample(
          src.left[sIdx]!,
          src.right[sIdx]!,
          clamp(delayStream.at(sIdx), 0.01, 2.0),
          clamp(pitchStream.at(sIdx), -24, 24),
          clamp(fbStream.at(sIdx), 0, 0.92),
          clamp(dampStream.at(sIdx), 300, sr * 0.43),
        );
        wetBufL[i] = wL;
        wetBufR[i] = wR;
      }

      // 1 周期終端の継続サンプルを先頭へ等パワーオーバーラップラップ
      const xfadeLen = Math.min(Math.round(sr * Math.max(0.08, grainSizeSec * 1.6)), nCycle >> 2);
      for (let k = 0; k < xfadeLen; k++) {
        const sIdx = cycleBase + k;
        const [tailL, tailR] = stepSample(
          src.left[sIdx]!,
          src.right[sIdx]!,
          clamp(delayStream.at(sIdx), 0.01, 2.0),
          clamp(pitchStream.at(sIdx), -24, 24),
          clamp(fbStream.at(sIdx), 0, 0.92),
          clamp(dampStream.at(sIdx), 300, sr * 0.43),
        );
        const t = k / Math.max(1, xfadeLen);
        const gHead = Math.sin(t * Math.PI * 0.5);
        const gTail = Math.cos(t * Math.PI * 0.5);
        wetBufL[k] = wetBufL[k]! * gHead + tailL * gTail;
        wetBufR[k] = wetBufR[k]! * gHead + tailR * gTail;
      }

      const cycL = new Float64Array(nCycle);
      const cycR = new Float64Array(nCycle);
      for (let i = 0; i < nCycle; i++) {
        const sIdx = cycleBase + i;
        const wet = clamp(wetStream.at(sIdx), 0, 1);
        cycL[i] = clamp(src.left[sIdx]! * (1 - wet) + wetBufL[i]! * wet, -2.5, 2.5);
        cycR[i] = clamp(src.right[sIdx]! * (1 - wet) + wetBufR[i]! * wet, -2.5, 2.5);
      }
      for (let i = 0; i < total; i++) {
        out.left[i] = cycL[i % nCycle]!;
        out.right[i] = cycR[i % nCycle]!;
      }
      return out;
    }

    for (let i = 0; i < total; i++) {
      const dryL = src.left[i]!;
      const dryR = src.right[i]!;
      const [wetL, wetR] = stepSample(
        dryL,
        dryR,
        clamp(delayStream.at(i), 0.01, 2.0),
        clamp(pitchStream.at(i), -24, 24),
        clamp(fbStream.at(i), 0, 0.92),
        clamp(dampStream.at(i), 300, sr * 0.43),
      );
      const wet = clamp(wetStream.at(i), 0, 1);
      out.left[i] = clamp(dryL * (1 - wet) + wetL * wet, -2.5, 2.5);
      out.right[i] = clamp(dryR * (1 - wet) + wetR * wet, -2.5, 2.5);
    }

    return out;
  },
});
