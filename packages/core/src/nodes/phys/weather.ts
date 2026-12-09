// phys.weather — 自然気象マクロ物理モデル（4 層リアル雨：近景多材質着弾＋地面跳ね返り 2 次飛沫＋移動雨筋＆水溜り流し水＋遠景反響雨幕、および重厚突風・雷鳴・雹・波打ち際）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

export default defineNode({
  type: "phys.weather",
  summary: "4 層リアル雨（近景多面着弾・地面跳ね返り 2 次飛沫・水溜り流し水・遠景反響雨幕）および突風・雷鳴・雹・波打ち際を物理合成する（loop: true シームレス対応）",
  inputs: {},
  params: {
    model: p.enum({
      values: ["rain_light", "rain_heavy", "wind_gust", "thunder", "hail", "surf"],
      default: "rain_heavy",
      doc: "気象モデル（rain_light=小雨, rain_heavy=豪雨, wind_gust=突風, thunder=雷鳴ロール, hail=雹の打ち付け, surf=波打ち際）",
    }),
    intensity: p.number({
      default: 0.85,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "気象の勢い（アニメーションで突風うねりや雷の波を描く）",
    }),
    density: p.number({
      default: 0.8,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.5,
      animatable: false,
      doc: "雨粒・雹・雷クラックの発生密度",
    }),
    surface: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "着弾面の硬さ（0=草木・土の柔らかい音、1=アスファルト・屋根の硬い音）",
    }),
    puddle: p.number({
      default: 0.55,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "水溜りの跳ね水・雨樋の流し水・液音飛沫の豊かさ（雨・雹・波で有効）",
    }),
    splashback: p.number({
      default: 0.72,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "地面で雨が跳ね返る 2 次クラウン飛沫＆地面スプラッシュ霧の豊かさ（雨・雹で有効）",
    }),
    farEcho: p.number({
      default: 0.68,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "20〜120m 先の街や林で反響し続ける遠景雨幕キャノピーの奥行き（雨・雹で有効）",
    }),
    weight: p.number({
      default: 0.72,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "風の重厚な低域大気圧うねり・バフェッティング量（突風・雷鳴・波で有効）",
    }),
    distance: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "現象までの距離感（0=至近距離の鮮明さ、1=遠方の重く丸い響き）",
    }),
    spread: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ広がり",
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
    model: "rain_heavy",
    intensity: 0.85,
    density: 0.9,
    surface: 0.6,
    puddle: 0.65,
    splashback: 0.78,
    farEcho: 0.72,
    weight: 0.75,
    distance: 0.3,
    spread: 0.7,
    seed: 13,
  },
  process(ctx) {
    const model = ctx.enum("model");
    const intStream = ctx.number("intensity");
    const density = clamp(ctx.number("density").first(), 0.05, 2.5);
    const surface = clamp(ctx.number("surface").first(), 0, 1);
    const puddle = clamp(ctx.number("puddle").first(), 0, 2.0);
    const splashback = clamp(ctx.number("splashback").first(), 0, 2.0);
    const farEcho = clamp(ctx.number("farEcho").first(), 0, 2.0);
    const weight = clamp(ctx.number("weight").first(), 0, 2.0);
    const distance = clamp(ctx.number("distance").first(), 0, 1);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 6481));
    const tau = Math.PI * 2;

    if (model === "rain_light" || model === "rain_heavy" || model === "hail") {
      // === 4 層リアル雨モデル ===
      // (A) 遠景拡散反響雨幕＋中景の移動する雨筋うねり＋路面スプラッシュ霧＋流れ水ベッド
      const hpL = new ZdfSvf();
      const hpR = new ZdfSvf();
      const lpL = new ZdfSvf();
      const lpR = new ZdfSvf();
      const bodyL = new ZdfSvf();
      const bodyR = new ZdfSvf();
      const mistL = new ZdfSvf();
      const mistR = new ZdfSvf();
      const flowLoL = new ZdfSvf();
      const flowLoR = new ZdfSvf();
      const flowHiL = new ZdfSvf();
      const flowHiR = new ZdfSvf();

      // 遠景反響キャノピー用の 6 タップ拡散ディレイライン（28〜185ms、空気吸収 260〜2150Hz）
      const farMax = Math.max(256, Math.round(sr * 0.22));
      const farBufL = new Float64Array(farMax);
      const farBufR = new Float64Array(farMax);
      let farWr = 0;
      const farLpL = new ZdfSvf();
      const farLpR = new ZdfSvf();
      const farHpL = new ZdfSvf();
      const farHpR = new ZdfSvf();
      farLpL.setParams("lowpass", clamp(2250 - distance * 850, 850, 3200), 0.707, 0, sr);
      farLpR.setParams("lowpass", clamp(2150 - distance * 850, 850, 3200), 0.707, 0, sr);
      farHpL.setParams("highpass", 240, 0.707, 0, sr);
      farHpR.setParams("highpass", 240, 0.707, 0, sr);
      const farTapsL = [
        Math.round(sr * 0.031), Math.round(sr * 0.067), Math.round(sr * 0.113), Math.round(sr * 0.167),
      ];
      const farTapsR = [
        Math.round(sr * 0.037), Math.round(sr * 0.079), Math.round(sr * 0.127), Math.round(sr * 0.181),
      ];

      const bedLevel = model === "rain_heavy" ? 0.44 : model === "rain_light" ? 0.24 : 0.3;
      const bedCut = clamp((model === "rain_heavy" ? 8800 : 6800) * (1.1 - distance * 0.55) * (0.78 + surface * 0.42), 1400, nyquist);
      hpL.setParams("highpass", 260 + surface * 180, 0.707, 0, sr);
      hpR.setParams("highpass", 260 + surface * 180, 0.707, 0, sr);
      lpL.setParams("lowpass", bedCut, 0.707, 0, sr);
      lpR.setParams("lowpass", bedCut, 0.707, 0, sr);
      bodyL.setParams("bandpass", 1180 + surface * 1250, 0.75, 0, sr);
      bodyR.setParams("bandpass", 1260 + surface * 1250, 0.75, 0, sr);
      // 地面跳ね返りスプラッシュ霧（2.8〜9.2kHz の繊細な弾け霧）
      mistL.setParams("bandpass", clamp(4600 + surface * 2400, 2200, nyquist), 0.65, 0, sr);
      mistR.setParams("bandpass", clamp(4950 + surface * 2400, 2200, nyquist), 0.65, 0, sr);

      // 左右を横切る雨筋うねり（loop=true 時は厳密に周期同期）
      const sheetHzL = ctx.loop ? Math.max(1, Math.round(0.55 * ctx.duration)) / Math.max(1e-6, ctx.duration) : 0.55;
      const sheetHzR = ctx.loop ? Math.max(1, Math.round(0.85 * ctx.duration)) / Math.max(1e-6, ctx.duration) : 0.85;
      let phSheetL = 0;
      let phSheetR = 0.37;

      let pL = 0;
      let pR = 0;
      let eddyL = 0.5;
      let eddyR = 0.5;
      const flowGain = (model === "rain_heavy" ? 0.44 : 0.22) * puddle * (1.1 - distance * 0.52);
      const mistGain = (model === "rain_heavy" ? 0.34 : 0.16) * splashback * (1.12 - distance * 0.58);
      const farGain = (model === "rain_heavy" ? 0.52 : 0.32) * farEcho * (0.7 + distance * 0.55);

      const readFar = (buf: Float64Array, d: number) => {
        let idx = farWr - d;
        if (idx < 0) idx += farMax;
        return buf[idx]!;
      };

      for (let i = 0; i < total; i++) {
        const inten = clamp(intStream.at(i), 0, 2);
        const sheetL = 0.76 + 0.24 * Math.sin(phSheetL * tau);
        const sheetR = 0.76 + 0.24 * Math.sin(phSheetR * tau);
        phSheetL += sheetHzL / sr;
        if (phSheetL >= 1) phSheetL -= 1;
        phSheetR += sheetHzR / sr;
        if (phSheetR >= 1) phSheetR -= 1;

        const w1 = rng.nextBipolar();
        const w2 = rng.nextBipolar();
        const nL = w1;
        const nR = w1 * (1 - spread * 0.8) + w2 * (spread * 0.8);
        pL = 0.94 * pL + 0.28 * nL;
        pR = 0.94 * pR + 0.28 * nR;

        eddyL += (0.25 + rng.nextFloat() * 1.15 - eddyL) * 0.0025;
        eddyR += (0.25 + rng.nextFloat() * 1.15 - eddyR) * 0.0025;
        if (i % 32 === 0 && flowGain > 0.01) {
          flowLoL.setParams("bandpass", clamp(500 + eddyL * 520, 260, 2200), 1.35, 0, sr);
          flowLoR.setParams("bandpass", clamp(540 + eddyR * 500, 260, 2200), 1.35, 0, sr);
          flowHiL.setParams("bandpass", clamp(1900 + eddyL * 1450, 900, nyquist), 0.95, 0, sr);
          flowHiR.setParams("bandpass", clamp(2050 + eddyR * 1380, 900, nyquist), 0.95, 0, sr);
        }

        // 地面スプラッシュ霧の極微細弾けスパイク
        const spMistL = rng.nextFloat() < 0.09 * splashback ? rng.nextBipolar() * 2.1 : 0;
        const spMistR = rng.nextFloat() < 0.09 * splashback ? rng.nextBipolar() * 2.1 : 0;

        const bedL = (lpL.processSample(hpL.processSample(pL + nL * 0.35)) + bodyL.processSample(nL) * 0.42) * sheetL;
        const bedR = (lpR.processSample(hpR.processSample(pR + nR * 0.35)) + bodyR.processSample(nR) * 0.42) * sheetR;

        // 遠景拡散反響キャノピー（28〜181ms の多点遅延＋緩やかな交差帰還＋空気吸収 LPF）
        let echoL = 0;
        let echoR = 0;
        if (farGain > 0.01) {
          const sumL = (readFar(farBufL, farTapsL[0]!) * 0.38 - readFar(farBufR, farTapsL[1]!) * 0.3 +
            readFar(farBufL, farTapsL[2]!) * 0.24 + readFar(farBufR, farTapsL[3]!) * 0.18);
          const sumR = (readFar(farBufR, farTapsR[0]!) * 0.38 + readFar(farBufL, farTapsR[1]!) * 0.3 -
            readFar(farBufR, farTapsR[2]!) * 0.24 + readFar(farBufL, farTapsR[3]!) * 0.18);
          echoL = farHpL.processSample(farLpL.processSample(sumL));
          echoR = farHpR.processSample(farLpR.processSample(sumR));
          farBufL[farWr] = bedL * 0.72 + echoR * 0.34;
          farBufR[farWr] = bedR * 0.72 - echoL * 0.34;
        } else {
          farBufL[farWr] = 0;
          farBufR[farWr] = 0;
        }
        farWr++;
        if (farWr >= farMax) farWr = 0;

        const waterL = flowGain > 0.01
          ? (flowLoL.processSample(nL) * 0.9 + flowHiL.processSample(nL) * 0.75) * flowGain * eddyL
          : 0;
        const waterR = flowGain > 0.01
          ? (flowLoR.processSample(nR) * 0.9 + flowHiR.processSample(nR) * 0.75) * flowGain * eddyR
          : 0;
        const sprayL = mistGain > 0.01 ? mistL.processSample(nL * 0.6 + spMistL) * mistGain * sheetL : 0;
        const sprayR = mistGain > 0.01 ? mistR.processSample(nR * 0.6 + spMistR) * mistGain * sheetR : 0;

        out.left[i] = (bedL * bedLevel + echoL * farGain + waterL + sprayL) * inten;
        out.right[i] = (bedR * bedLevel + echoR * farGain + waterR + sprayR) * inten;
      }

      // (B) 近景の多材質個別雨粒着弾＋地面跳ね返り 2 次リバウンド飛沫（5〜26ms 遅れのクラウン跳ね水滴！）
      const dropRate = (model === "rain_heavy" ? 420 : model === "hail" ? 280 : 155) * density;
      const dropNorm = (model === "hail" ? 0.44 : 0.3) * (1.15 - distance * 0.58) / Math.sqrt(Math.max(0.5, density));
      let cursor = 0;
      while (cursor < total - 24) {
        const inten = clamp(intStream.at(cursor), 0, 2);
        if (inten > 0.03) {
          const isHail = model === "hail";
          // ランダムな微細着弾面（硬舗装 / 葉・土 / 軒・硬質）を混ぜて単調さを完全排除
          const surfRoll = rng.nextFloat();
          const isLeaf = !isHail && surfRoll < (1 - surface) * 0.52;
          const isHardRoof = isHail || surfRoll > 0.78 - surface * 0.3;

          const f0 = isHail
            ? clamp(1600 + rng.nextFloat() * 6400, 600, nyquist)
            : isLeaf
              ? clamp(420 + rng.nextFloat() * 1950, 280, 3200)
              : isHardRoof
                ? clamp(1500 + rng.nextFloat() * 5800, 600, nyquist)
                : clamp(780 + rng.nextFloat() * 4400, 340, nyquist);
          const dTau = isHail
            ? 0.0005 + rng.nextFloat() * 0.0014
            : isLeaf
              ? 0.0012 + rng.nextFloat() * 0.0036
              : 0.00055 + rng.nextFloat() * 0.002;
          const dLen = Math.min(total - cursor, Math.max(8, Math.round(dTau * 4.5 * sr)));
          const basePan = rng.nextBipolar() * spread;
          const [pL2, pR2] = panGains(basePan);
          const vel = 0.28 + Math.pow(rng.nextFloat(), 1.55) * 1.45;
          const amp = dropNorm * vel * inten;
          const bp = new ZdfSvf();
          bp.setParams("bandpass", f0, isHail ? 1.85 : isHardRoof ? 1.5 : 1.15, 0, sr);
          for (let k = 0; k < dLen; k++) {
            const t = k / sr;
            const env = (k < 2 ? (k + 1) * 0.5 : 1) * Math.exp(-t / dTau);
            const n = rng.nextBipolar();
            const snap = k < 3 ? n * (isHardRoof ? 1.15 : 0.72) : 0;
            const drop = (snap * 0.42 + bp.processSample(snap + n) * 1.38) * env * amp;
            const idx = cursor + k;
            out.left[idx] = out.left[idx]! + drop * pL2;
            out.right[idx] = out.right[idx]! + drop * pR2;
          }

          // 地面で弾け返る 2 次リバウンド飛沫（大粒着弾の 5〜26ms 後に 2〜4 個の微細跳ね水滴が周囲へ着地）
          if (splashback > 0.05 && vel > 0.78 && rng.nextFloat() < 0.42 * clamp(splashback, 0, 1.5)) {
            const rebCount = 2 + (rng.nextU32() % 3);
            for (let rb = 0; rb < rebCount; rb++) {
              const rbOff = Math.round((0.005 + rng.nextFloat() * 0.022) * sr);
              const rbIdx = cursor + rbOff;
              if (rbIdx >= total - 12) break;
              const rbHz = clamp(2400 + rng.nextFloat() * 7600, 1400, nyquist);
              const rbTau = 0.00028 + rng.nextFloat() * 0.00085;
              const rbLen = Math.min(total - rbIdx, Math.max(6, Math.round(rbTau * 4.5 * sr)));
              const rbAmp = amp * (0.28 + rng.nextFloat() * 0.28) * clamp(splashback, 0.2, 1.4);
              const [rpL, rpR] = panGains(clamp(basePan + rng.nextBipolar() * 0.22 * spread, -1, 1));
              const bpRb = new ZdfSvf();
              bpRb.setParams("bandpass", rbHz, 1.45, 0, sr);
              for (let k = 0; k < rbLen; k++) {
                const env = (k < 2 ? (k + 1) * 0.5 : 1) * Math.exp(-(k / sr) / rbTau);
                const n = rng.nextBipolar();
                const val = (bpRb.processSample(n * 1.5) * 1.35 + (k < 2 ? n * 0.45 : 0)) * env * rbAmp;
                const idx = rbIdx + k;
                out.left[idx] = out.left[idx]! + val * rpL;
                out.right[idx] = out.right[idx]! + val * rpR;
              }
            }
          }
        }
        const u = Math.max(1e-4, rng.nextFloat());
        cursor += Math.max(6, Math.round((-Math.log(u) / Math.max(10, dropRate)) * sr));
      }

      // (C) 水溜り着弾スプラッシュ＆微細ミンナート気泡群
      if (puddle > 0.02) {
        const splashRate = (model === "rain_heavy" ? 125 : model === "rain_light" ? 45 : 70) * density * clamp(puddle, 0.2, 1.8);
        const splashNorm = (0.34 * puddle * (1.15 - distance * 0.58)) / Math.sqrt(Math.max(0.5, density * puddle));
        let sCur = 0;
        while (sCur < total - 32) {
          const inten = clamp(intStream.at(sCur), 0, 2);
          if (inten > 0.03) {
            const [spL, spR] = panGains(rng.nextBipolar() * spread);
            const relCycle = ctx.loop && ctx.numSamples > 64 ? sCur % ctx.numSamples : 999999;
            const nearSeam = ctx.loop && (relCycle < Math.round(sr * 0.028) || relCycle > ctx.numSamples - Math.round(sr * 0.028));
            const splashScale = nearSeam ? 0.55 : (0.35 + Math.pow(rng.nextFloat(), 1.5) * 1.35);
            const amp = splashNorm * splashScale * inten;

            const spTau = 0.003 + rng.nextFloat() * 0.009;
            const spLen = Math.min(total - sCur, Math.max(16, Math.round(spTau * 4.5 * sr)));
            const bpSp = new ZdfSvf();
            bpSp.setParams("bandpass", clamp(1100 + rng.nextFloat() * 3800, 600, nyquist), 1.15, 0, sr);
            for (let k = 0; k < spLen; k++) {
              const env = (k < 4 ? (k + 1) * 0.25 : 1) * Math.exp(-(k / sr) / spTau);
              const val = bpSp.processSample(rng.nextBipolar() * 1.8) * env * amp * 0.85;
              const idx = sCur + k;
              out.left[idx] = out.left[idx]! + val * spL;
              out.right[idx] = out.right[idx]! + val * spR;
            }

            if (rng.nextFloat() < 0.62) {
              const bStart = sCur + Math.round((0.001 + rng.nextFloat() * 0.005) * sr);
              const bTau = 0.006 + rng.nextFloat() * 0.014;
              const bLen = Math.min(total - bStart, Math.round(bTau * 4.2 * sr));
              if (bStart < total && bLen > 8) {
                const fBub = clamp(520 + Math.pow(rng.nextFloat(), 1.4) * 2100, 320, 4200);
                const rise = 14 + rng.nextFloat() * 18;
                let ph = 0;
                for (let k = 0; k < bLen; k++) {
                  const t = k / sr;
                  ph += (tau * clamp(fBub * (1 + rise * t), 200, nyquist)) / sr;
                  const env = (k < 6 ? k / 6 : 1) * Math.exp(-t / bTau);
                  const val = Math.sin(ph) * env * amp * 0.42;
                  const idx = bStart + k;
                  out.left[idx] = out.left[idx]! + val * spL;
                  out.right[idx] = out.right[idx]! + val * spR;
                }
              }
            }
          }
          const u = Math.max(1e-4, rng.nextFloat());
          sCur += Math.max(12, Math.round((-Math.log(u) / Math.max(6, splashRate)) * sr));
        }
      }
    } else if (model === "wind_gust" || model === "surf") {
      // 突風うねり／波打ち際（重厚 28〜115Hz 大気圧バフェッティング＋構造低域唸り＋中域渦鳴り＋高域飛沫泡）
      const sub1 = new ZdfSvf();
      const sub2 = new ZdfSvf();
      const groanL = new ZdfSvf();
      const groanR = new ZdfSvf();
      const loL = new ZdfSvf();
      const loR = new ZdfSvf();
      const howlL = new ZdfSvf();
      const howlR = new ZdfSvf();
      const foamL = new ZdfSvf();
      const foamR = new ZdfSvf();

      let gustState = 0.5;
      let buffetState = 0.4;
      let phSwell = 0;
      let phDeep = 0.23;
      const swellHz = ctx.loop
        ? Math.max(1, Math.round((model === "surf" ? 0.45 : 0.65) * ctx.duration)) / Math.max(1e-6, ctx.duration)
        : (model === "surf" ? 0.55 : 0.75);
      const deepHz = ctx.loop
        ? Math.max(1, Math.round(1.15 * ctx.duration)) / Math.max(1e-6, ctx.duration)
        : 1.15;

      const buffetEnv = new Float64Array(total);
      if (weight > 0.02) {
        const bRate = (model === "wind_gust" ? 2.6 : 1.5) * density;
        if (ctx.loop && ctx.numSamples > 64) {
          const nCycle = ctx.numSamples;
          const cycBuf = new Float64Array(nCycle);
          let cur = Math.round(sr * 0.05);
          while (cur < nCycle) {
            const bDurSec = 0.14 + rng.nextFloat() * 0.34;
            const bLen = Math.min(nCycle, Math.round(bDurSec * sr));
            const bPeak = (0.45 + rng.nextFloat() * 0.85) * weight;
            for (let k = 0; k < bLen; k++) {
              const u = k / bLen;
              const shape = Math.pow(Math.sin(u * Math.PI), 1.4) * (1.25 - 0.5 * u);
              const idx = (cur + k) % nCycle;
              cycBuf[idx] = Math.min(2.2, cycBuf[idx]! + shape * bPeak);
            }
            const u = Math.max(1e-4, rng.nextFloat());
            cur += Math.max(Math.round(sr * 0.08), Math.round((-Math.log(u) / Math.max(0.5, bRate)) * sr));
          }
          for (let i = 0; i < total; i++) buffetEnv[i] = cycBuf[i % nCycle]!;
        } else {
          let cur = Math.round(sr * 0.05);
          while (cur < total - 64) {
            const bDurSec = 0.14 + rng.nextFloat() * 0.34;
            const bLen = Math.min(total - cur, Math.round(bDurSec * sr));
            const bPeak = (0.45 + rng.nextFloat() * 0.85) * weight;
            for (let k = 0; k < bLen; k++) {
              const u = k / bLen;
              const shape = Math.pow(Math.sin(u * Math.PI), 1.4) * (1.25 - 0.5 * u);
              buffetEnv[cur + k] = Math.min(2.2, buffetEnv[cur + k]! + shape * bPeak);
            }
            const u = Math.max(1e-4, rng.nextFloat());
            cur += Math.max(Math.round(sr * 0.08), Math.round((-Math.log(u) / Math.max(0.5, bRate)) * sr));
          }
        }
      }

      for (let i = 0; i < total; i++) {
        const inten = clamp(intStream.at(i), 0, 2);
        const swell = 0.4 + 0.6 * Math.pow(0.5 + 0.5 * Math.sin(phSwell * tau), 1.5);
        const deepWave = 0.55 + 0.45 * Math.sin(phDeep * tau);
        gustState += (0.5 + 0.5 * rng.nextBipolar() - gustState) * 0.0008;
        buffetState += (0.35 + 0.65 * rng.nextFloat() - buffetState) * 0.0022;
        const motion = clamp(swell * 0.76 + gustState * 0.35, 0.1, 1.38);
        const press = clamp((0.55 + buffetEnv[i]! * 0.75) * deepWave * (0.65 + buffetState * 0.55), 0.15, 2.2);

        if (i % 16 === 0) {
          const subCut = clamp(52 + motion * 46 + weight * 18, 34, 150);
          sub1.setParams("lowpass", subCut, 0.85, 0, sr);
          sub2.setParams("lowpass", clamp(subCut * 1.15, 40, 175), 0.75, 0, sr);

          const gHz = clamp(120 + motion * 135, 85, 360);
          groanL.setParams("bandpass", gHz, 1.55, 0, sr);
          groanR.setParams("bandpass", clamp(gHz * 1.04, 85, 360), 1.55, 0, sr);

          const loCut = clamp((model === "surf" ? 210 : 165) + motion * 230, 70, 820);
          loL.setParams("lowpass", loCut, 0.8, 0, sr);
          loR.setParams("lowpass", loCut, 0.8, 0, sr);

          const hHz = clamp((model === "surf" ? 520 : 360) + motion * (model === "surf" ? 1200 : 920), 150, 4200);
          const hQ = model === "wind_gust" ? 2.4 + surface * 2.2 : 1.0;
          howlL.setParams("bandpass", hHz, hQ, 0, sr);
          howlR.setParams("bandpass", clamp(hHz * 1.07, 150, 4200), hQ, 0, sr);

          const fCut = clamp((2200 + motion * 4600) * (1.1 - distance * 0.5), 600, nyquist);
          foamL.setParams("bandpass", fCut, 0.78, 0, sr);
          foamR.setParams("bandpass", clamp(fCut * 0.94, 600, nyquist), 0.78, 0, sr);
        }

        const w1 = rng.nextBipolar();
        const w2 = rng.nextBipolar();
        const nL = w1;
        const nR = w1 * (1 - spread * 0.75) + w2 * (spread * 0.75);

        const subPressure = sub2.processSample(sub1.processSample(w1 * 3.8)) * weight * press * (model === "wind_gust" ? 1.45 : 1.05);
        const groanGain = weight * (0.65 + motion * 0.55) * (model === "wind_gust" ? 0.95 : 0.55);

        const sL = subPressure +
          groanL.processSample(nL * 1.5) * groanGain +
          loL.processSample(nL) * 1.45 * motion +
          howlL.processSample(nL) * (model === "wind_gust" ? 0.95 : 0.82) * motion +
          foamL.processSample(nL) * (model === "surf" ? (0.85 + puddle * 0.45) * motion : 0.34 * motion);
        const sR = subPressure +
          groanR.processSample(nR * 1.5) * groanGain +
          loR.processSample(nR) * 1.45 * motion +
          howlR.processSample(nR) * (model === "wind_gust" ? 0.95 : 0.82) * motion +
          foamR.processSample(nR) * (model === "surf" ? (0.85 + puddle * 0.45) * motion : 0.34 * motion);

        out.left[i] = sL * inten * 0.54;
        out.right[i] = sR * inten * 0.54;

        phSwell += swellHz / sr;
        if (phSwell >= 1) phSwell -= 1;
        phDeep += deepHz / sr;
        if (phDeep >= 1) phDeep -= 1;
      }
    } else {
      // thunder: 放電裂断スナップ＋多重雲反射の対流重低音ロール
      const subL = new ZdfSvf();
      const subR = new ZdfSvf();
      const midL = new ZdfSvf();
      const midR = new ZdfSvf();
      const hiL = new ZdfSvf();
      const hiR = new ZdfSvf();

      const echoCount = Math.max(4, Math.round(7 * density));
      const echoes: { center: number; width: number; amp: number; panL: number; panR: number }[] = [];
      for (let e = 0; e < echoCount; e++) {
        const u = ctx.loop
          ? 0.14 + ((e + 0.5) / echoCount) * 0.72 + rng.nextBipolar() * 0.04
          : (e === 0 ? 0.04 : 0.08 + Math.pow(e / echoCount, 1.15) * 0.72 + rng.nextBipolar() * 0.04);
        const [pL2, pR2] = panGains(rng.nextBipolar() * spread);
        echoes.push({
          center: clamp(u, 0.02, 0.88),
          width: 0.05 + rng.nextFloat() * 0.12 + distance * 0.06,
          amp: (e === 0 ? 1.15 : 0.45 + rng.nextFloat() * 0.65) * Math.pow(0.86, e),
          panL: pL2,
          panR: pR2,
        });
      }

      const subCut = clamp(175 - distance * 70, 70, 230);
      const midCut = clamp(980 - distance * 580, 220, 1400);
      const hiCut = clamp(4200 * (1 - distance * 0.78), 550, 6200);
      subL.setParams("lowpass", subCut, 0.85, 0, sr);
      subR.setParams("lowpass", subCut, 0.85, 0, sr);
      midL.setParams("bandpass", midCut, 0.85, 0, sr);
      midR.setParams("bandpass", clamp(midCut * 1.06, 220, 1400), 0.85, 0, sr);
      hiL.setParams("bandpass", hiCut, 0.9, 0, sr);
      hiR.setParams("bandpass", clamp(hiCut * 0.94, 550, 6200), 0.9, 0, sr);

      const subWeight = 1.85 + weight * 1.35;
      for (let i = 0; i < total; i++) {
        const u = ctx.loop ? (i % ctx.numSamples) / ctx.numSamples : i / Math.max(1, total - 1);
        const inten = clamp(intStream.at(i), 0, 2);

        let rollL = 0;
        let rollR = 0;
        for (let e = 0; e < echoes.length; e++) {
          const ec = echoes[e]!;
          let diff = u - ec.center;
          if (ctx.loop) {
            if (diff > 0.5) diff -= 1;
            else if (diff < -0.5) diff += 1;
          }
          const d = diff / ec.width;
          const bump = Math.exp(-d * d) * ec.amp;
          rollL += bump * ec.panL;
          rollR += bump * ec.panR;
        }
        const crackEnv = ctx.loop ? 0 : (1 - distance) * Math.exp(-u / 0.06) * 1.1;

        const w1 = rng.nextBipolar();
        const w2 = rng.nextBipolar();
        const nL = w1;
        const nR = w1 * (1 - spread * 0.7) + w2 * (spread * 0.7);

        const sL = (subL.processSample(w1) * subWeight + midL.processSample(nL) * 1.15) * rollL + hiL.processSample(nL) * crackEnv;
        const sR = (subR.processSample(w1) * subWeight + midR.processSample(nR) * 1.15) * rollR + hiR.processSample(nR) * crackEnv;
        out.left[i] = sL * inten * 0.62;
        out.right[i] = sR * inten * 0.62;
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.05) * g;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.05) * g;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.045), Math.floor(nCycle * 0.25));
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
        const bridge = 8;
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
