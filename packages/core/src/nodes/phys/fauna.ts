// phys.fauna — 鳥の二声管シリンクス・コオロギ翅ヤスリ・蝉鼓膜・蛙鳴嚢・フクロウ共鳴による自然生態アンビエンス物理エンジン（loop: true 自動シームレス）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

function snapLoopHz(hz: number, duration: number, isLoop: boolean): number {
  if (!isLoop || duration <= 1e-6) return hz;
  return Math.max(1, Math.round(hz * duration)) / duration;
}

interface BirdAgent {
  nextIdx: number;
  age: number;
  phraseDurSamp: number;
  syllables: number;
  baseHz: number;
  sweepHz: number;
  trillHz: number;
  panL: number;
  panR: number;
  amp: number;
  phase: number;
}

interface InsectAgent {
  carrierHz: number;
  toothHz: number;
  chirpHz: number;
  chirpPh: number;
  phase: number;
  toothPh: number;
  panL: number;
  panR: number;
  amp: number;
}

interface FrogAgent {
  nextIdx: number;
  age: number;
  durSamp: number;
  pulseHz: number;
  f1Hz: number;
  f2Hz: number;
  phase: number;
  panL: number;
  panR: number;
  amp: number;
  f1: ZdfSvf;
  f2: ZdfSvf;
}

export default defineNode({
  type: "phys.fauna",
  summary: "小鳥のさえずり・猛禽遠鳴き・夜のコオロギ・夏の蝉時雨・湿地の蛙合唱・フクロウを物理発声モデルで合成する自然生態エンジン（loop: true 自動シームレス）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["songbird_forest", "crow_hawk", "night_crickets", "summer_cicadas", "marsh_frogs", "owl_twilight"],
      default: "songbird_forest",
      doc: "生態モデル（songbird_forest=朝の森の小鳥, crow_hawk=カラス/猛禽遠鳴き, night_crickets=夜のコオロギ＆鈴虫, summer_cicadas=夏の蝉時雨, marsh_frogs=湿地のカエル合唱, owl_twilight=夕暮れ〜夜のフクロウ）",
    }),
    density: p.number({
      default: 0.85,
      min: 0.15,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.0,
      animatable: false,
      doc: "生息密度・鳴き個体数",
    }),
    activity: p.number({
      default: 0.88,
      min: 0.1,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "鳴きの活発さ・音量エネルギー",
    }),
    distance: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "距離感（高いほど高域が減衰して森の奥行き・遠鳴きになる）",
    }),
    spread: p.number({
      default: 0.82,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "自然空間のステレオ広がり",
    }),
    seed: p.int({ default: 31, min: 0, max: 999999, doc: "乱数シード" }),
    gain: p.number({ default: 0, min: -24, max: 12, hardMin: -96, hardMax: 24, unit: "dB", doc: "出力ゲイン" }),
  },
  example: {
    model: "songbird_forest",
    density: 0.9,
    activity: 0.92,
    distance: 0.32,
    spread: 0.82,
    seed: 31,
  },
  process(ctx) {
    const modelName = ctx.enum("model");
    const density = clamp(ctx.number("density").at(0), 0.05, 2.0);
    const distance = clamp(ctx.number("distance").at(0), 0, 1);
    const spread = clamp(ctx.number("spread").at(0), 0, 1);
    const seed = ctx.int("seed");

    const activityStream = ctx.number("activity");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.46;
    const total = ctx.totalSamples;
    const dur = ctx.duration;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0xf40a8813));
    const tau = Math.PI * 2;

    // 1) 鳥・カラス・フクロウ用エージェント
    const birdCount = Math.max(2, Math.min(8, Math.round(4 * density + 1)));
    const birds: BirdAgent[] = [];
    for (let b = 0; b < birdCount; b++) {
      const [pL, pR] = panGains((rng.nextFloat() * 2 - 1) * 0.78 * spread);
      const isOwl = modelName === "owl_twilight";
      const isCrow = modelName === "crow_hawk";
      birds.push({
        nextIdx: Math.round((0.12 + rng.nextFloat() * 0.62) * sr),
        age: 999999,
        phraseDurSamp: Math.round((isOwl ? 0.52 : isCrow ? 0.34 : 0.24) * sr),
        syllables: isOwl ? 2 : isCrow ? 1 : 2 + (b % 3),
        baseHz: isOwl ? 345 + rng.nextFloat() * 115 : isCrow ? 640 + rng.nextFloat() * 340 : 2300 + rng.nextFloat() * 2100,
        sweepHz: isOwl ? -42 : isCrow ? -260 - rng.nextFloat() * 180 : (rng.nextFloat() > 0.45 ? 1 : -1) * (650 + rng.nextFloat() * 950),
        trillHz: isOwl ? 4.5 : isCrow ? 38 : 22 + rng.nextFloat() * 22,
        panL: pL,
        panR: pR,
        amp: 0.42 + rng.nextFloat() * 0.48,
        phase: 0,
      });
    }

    // 2) コオロギ・蝉用エージェント
    const insectCount = Math.max(4, Math.min(12, Math.round(6 * density + 2)));
    const insects: InsectAgent[] = [];
    for (let k = 0; k < insectCount; k++) {
      const [pL, pR] = panGains((rng.nextFloat() * 2 - 1) * 0.84 * spread);
      const isCicada = modelName === "summer_cicadas";
      insects.push({
        carrierHz: isCicada ? 3600 + rng.nextFloat() * 2900 : 4100 + rng.nextFloat() * 1150,
        toothHz: snapLoopHz(isCicada ? 88 + rng.nextFloat() * 44 : 26 + rng.nextFloat() * 14, dur, ctx.loop),
        chirpHz: snapLoopHz(isCicada ? 0.25 + rng.nextFloat() * 0.45 : 1.1 + rng.nextFloat() * 1.4, dur, ctx.loop),
        chirpPh: rng.nextFloat() * tau,
        phase: rng.nextFloat(),
        toothPh: rng.nextFloat(),
        panL: pL,
        panR: pR,
        amp: 0.32 + rng.nextFloat() * 0.48,
      });
    }

    // 3) カエル合唱用エージェント
    const frogCount = Math.max(3, Math.min(8, Math.round(4 * density + 1)));
    const frogs: FrogAgent[] = [];
    for (let f = 0; f < frogCount; f++) {
      const [pL, pR] = panGains((rng.nextFloat() * 2 - 1) * 0.78 * spread);
      const f1 = new ZdfSvf();
      const f2 = new ZdfSvf();
      const f1Hz = 280 + rng.nextFloat() * 290;
      const f2Hz = 920 + rng.nextFloat() * 880;
      f1.setParams("bandpass", f1Hz, 4.8, 0, sr);
      f2.setParams("bandpass", f2Hz, 5.2, 0, sr);
      frogs.push({
        nextIdx: Math.round((0.14 + rng.nextFloat() * 0.65) * sr),
        age: 999999,
        durSamp: Math.round((0.16 + rng.nextFloat() * 0.14) * sr),
        pulseHz: 46 + rng.nextFloat() * 42,
        f1Hz,
        f2Hz,
        phase: 0,
        panL: pL,
        panR: pR,
        amp: 0.48 + rng.nextFloat() * 0.42,
        f1,
        f2,
      });
    }

    // 環境の自然な林間・草原・湿地エアベッド（ループ継ぎ目の RMS 安定と実在感）
    const envAirL = new ZdfSvf();
    const envAirR = new ZdfSvf();
    const distLpL = new ZdfSvf();
    const distLpR = new ZdfSvf();
    const crowF1L = new ZdfSvf();
    const crowF1R = new ZdfSvf();
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);

    const airFreq = modelName === "marsh_frogs" ? 680 : modelName === "summer_cicadas" ? 1450 : 950;
    envAirL.setParams("bandpass", airFreq, 0.72, 0, sr);
    envAirR.setParams("bandpass", airFreq * 1.12, 0.72, 0, sr);
    const distCut = clamp(12800 - distance * 8800, 2200, nyquist * 0.9);
    distLpL.setParams("lowpass", distCut, 0.707, 0, sr);
    distLpR.setParams("lowpass", distCut, 0.707, 0, sr);
    crowF1L.setParams("bandpass", 1250, 2.4, 0, sr);
    crowF1R.setParams("bandpass", 1360, 2.4, 0, sr);

    let eventRng = new Prng(seedMix(seed, 0xfa01e777));
    const owlDuskCarHz = snapLoopHz(4350, dur, ctx.loop);
    const owlDuskModHz = snapLoopHz(18, dur, ctx.loop);

    for (let i = 0; i < total; i++) {
      if (ctx.loop && ctx.numSamples > 0 && i % ctx.numSamples === 0) {
        eventRng = new Prng(seedMix(seed, 0xfa01e777));
        const safeWin = Math.max(0.25, dur - 0.62);
        for (let b = 0; b < birdCount; b++) {
          const slot = (b + 0.15 + eventRng.nextFloat() * 0.7) / Math.max(1, birdCount);
          birds[b]!.nextIdx = i + Math.round((0.18 + slot * safeWin) * sr);
        }
        for (let f = 0; f < frogCount; f++) {
          const slot = (f + 0.15 + eventRng.nextFloat() * 0.7) / Math.max(1, frogCount);
          frogs[f]!.nextIdx = i + Math.round((0.18 + slot * safeWin) * sr);
        }
      }

      const t = i / sr;
      const activity = clamp(activityStream.at(i), 0, 2.0);
      const g = dbToGain(gainStream.at(i));
      const n1 = rng.nextBipolar();
      const n2 = rng.nextBipolar();

      // 穏やかな自然空間の葉擦れ・夜気ベッド
      const bedAmp = modelName === "summer_cicadas" ? 0.14 : 0.19;
      let sumL = envAirL.processSample(n1) * bedAmp;
      let sumR = envAirR.processSample(n2) * bedAmp;

      if (modelName === "songbird_forest" || modelName === "crow_hawk" || modelName === "owl_twilight") {
        const isOwl = modelName === "owl_twilight";
        const isCrow = modelName === "crow_hawk";
        const cyclePos = ctx.loop && ctx.numSamples > 0 ? i % ctx.numSamples : 0;
        const endGuardSec = isOwl ? 0.64 : 0.36;
        const nearSeam = ctx.loop && ctx.numSamples > 0 && (cyclePos < Math.round(sr * 0.16) || cyclePos > ctx.numSamples - Math.round(sr * endGuardSec));
        for (let b = 0; b < birdCount; b++) {
          const ag = birds[b]!;
          if (i >= ag.nextIdx) {
            const gapSec = (isOwl ? 0.95 : isCrow ? 0.85 : 0.42) / Math.max(0.35, density);
            ag.nextIdx = i + Math.round((gapSec * (0.65 + eventRng.nextFloat() * 0.95)) * sr);
            if (!nearSeam) {
              ag.age = 0;
              ag.phraseDurSamp = Math.round(((isOwl ? 0.46 : isCrow ? 0.30 : 0.20) * (0.8 + eventRng.nextFloat() * 0.45)) * sr);
            }
          }
          if (ag.age < ag.phraseDurSamp) {
            const u = ag.age / ag.phraseDurSamp;
            const sylU = (u * ag.syllables) % 1;
            const sylEnv = Math.sin(sylU * Math.PI);
            const phraseEnv = Math.sin(u * Math.PI);
            const env = Math.pow(Math.max(0, sylEnv), isOwl ? 1.2 : 0.7) * Math.pow(Math.max(0, phraseEnv), 0.45);
            const fInst = clamp(
              ag.baseHz + ag.sweepHz * sylU + (isOwl ? 0 : Math.sin(u * ag.trillHz * tau) * ag.baseHz * 0.08),
              160,
              nyquist * 0.82,
            );
            ag.phase += fInst / sr;
            if (ag.phase >= 1) ag.phase -= Math.floor(ag.phase);

            let sig = 0;
            if (isOwl) {
              // 息混じりの柔らかく澄んだフクロウのホー音
              sig = (Math.sin(ag.phase * tau) * 0.85 + Math.sin(ag.phase * tau * 2) * 0.1 + n1 * 0.08) * env * 0.55;
            } else if (isCrow) {
              // カラス・猛禽の嗄れた非線形声帯ノイズ
              const rasp = Math.tanh(Math.sin(ag.phase * tau) * 2.6 + Math.sin(ag.phase * tau * 0.5) * 0.85);
              sig = (rasp * 0.72 + (b % 2 === 0 ? n1 : n2) * 0.25) * env * 0.45;
            } else {
              // 小鳥のシリンクス（純音＋2次倍音＋速いFMチャープ）
              sig = (Math.sin(ag.phase * tau) * 0.8 + Math.sin(ag.phase * tau * 2) * 0.22) * env * 0.46;
            }
            const v = sig * ag.amp;
            sumL += v * ag.panL;
            sumR += v * ag.panR;
            ag.age++;
          }
        }
        if (isCrow) {
          sumL = sumL * 0.45 + crowF1L.processSample(sumL) * 1.15;
          sumR = sumR * 0.45 + crowF1R.processSample(sumR) * 1.15;
        }
        if (isOwl) {
          // 夕暮れの微かな虫音を薄く添えて夜の空気感を深める（cos 偶対称＋ループ周期同期で継ぎ目 RMS を一致）
          const dusk = Math.sin(t * owlDuskCarHz * tau) * Math.pow(0.5 + 0.5 * Math.cos(t * owlDuskModHz * tau), 4) * 0.045;
          sumL += dusk * 0.85;
          sumR += dusk * 1.15;
        }
      } else if (modelName === "night_crickets" || modelName === "summer_cicadas") {
        const isCicada = modelName === "summer_cicadas";
        const scale = 1 / Math.sqrt(insectCount);
        for (let k = 0; k < insectCount; k++) {
          const ag = insects[k]!;
          ag.phase += ag.carrierHz / sr;
          if (ag.phase >= 1) ag.phase -= Math.floor(ag.phase);
          ag.toothPh += ag.toothHz / sr;
          if (ag.toothPh >= 1) ag.toothPh -= Math.floor(ag.toothPh);

          const chirpCycle = 0.5 + 0.5 * Math.sin(t * ag.chirpHz * tau + ag.chirpPh);
          let sig = 0;
          if (isCicada) {
            // 蝉時雨：高密度な鼓膜バズの重層うねり
            const swell = 0.35 + 0.65 * Math.pow(chirpCycle, 1.5);
            const buzz = Math.tanh((Math.sin(ag.phase * tau) + 0.55 * Math.sin(ag.phase * tau * 1.48)) * 1.6);
            const tymbal = 0.45 + 0.55 * Math.sin(ag.toothPh * tau);
            sig = (buzz * tymbal + (k % 2 === 0 ? n1 : n2) * 0.14) * swell * 0.36;
          } else {
            // コオロギ・鈴虫：明確なリズミカル翅ヤスリパルス列
            const gate = chirpCycle > 0.42 ? Math.pow((chirpCycle - 0.42) / 0.58, 0.7) : 0;
            const toothPulse = Math.pow(Math.max(0, Math.sin(ag.toothPh * tau)), 3.2);
            const wing = Math.sin(ag.phase * tau) * 0.82 + Math.sin(ag.phase * tau * 2) * 0.18;
            sig = wing * toothPulse * gate * 0.58;
          }
          const v = sig * ag.amp * scale;
          sumL += v * ag.panL;
          sumR += v * ag.panR;
        }
      } else {
        // marsh_frogs: 湿地のカエル合唱（鳴嚢フォルマント共鳴）
        const scale = 1 / Math.sqrt(frogCount);
        const cyclePosF = ctx.loop && ctx.numSamples > 0 ? i % ctx.numSamples : 0;
        const nearSeamF = ctx.loop && ctx.numSamples > 0 && (cyclePosF < Math.round(sr * 0.14) || cyclePosF > ctx.numSamples - Math.round(sr * 0.32));
        for (let f = 0; f < frogCount; f++) {
          const ag = frogs[f]!;
          if (i >= ag.nextIdx) {
            const gapSec = 0.52 / Math.max(0.35, density);
            ag.nextIdx = i + Math.round((gapSec * (0.6 + eventRng.nextFloat() * 1.1)) * sr);
            if (!nearSeamF) {
              ag.age = 0;
              ag.durSamp = Math.round((0.15 + eventRng.nextFloat() * 0.13) * sr);
            }
          }
          if (ag.age < ag.durSamp) {
            const u = ag.age / ag.durSamp;
            const env = Math.sin(u * Math.PI);
            const instPulse = ag.pulseHz * (0.85 + 0.35 * u);
            ag.phase += instPulse / sr;
            if (ag.phase >= 1) ag.phase -= Math.floor(ag.phase);
            // 鳴嚢を弾く短いインパルス列
            const glottal = ag.phase < 0.22 ? Math.sin((ag.phase / 0.22) * Math.PI) : 0;
            const exc = (glottal * 1.45 - 0.15) * env;
            const croak = (ag.f1.processSample(exc) * 1.35 + ag.f2.processSample(exc) * 0.85) * 0.72;
            const v = croak * ag.amp * scale;
            sumL += v * ag.panL;
            sumR += v * ag.panR;
            ag.age++;
          }
        }
      }

      const dL = distLpL.processSample(sumL * activity);
      const dR = distLpR.processSample(sumR * activity);
      const startRamp = !ctx.loop && i < 32 ? i / 32 : 1;
      out.left[i] = dcL.processSample(Math.tanh(dL * 1.25)) * startRamp * g;
      out.right[i] = dcR.processSample(Math.tanh(dR * 1.25)) * startRamp * g;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.12), Math.floor(nCycle * 0.25));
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
        const bridge = 16;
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
