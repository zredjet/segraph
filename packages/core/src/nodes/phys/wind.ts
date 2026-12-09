// phys.wind — 非同期多層ステレオ重厚風エンジン（22〜88Hz 大気圧サブ塊＋左右移動する 2 系統地形轟風＋非同期滑走 4 声エオリアン渦鳴り＋高域表面シアー鞭風。loop: true 自動シームレス）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface WindEnvSpec {
  readonly subCutHz: number;
  readonly subLevel: number;
  readonly bodyLoHz: number;
  readonly bodyHiHz: number;
  readonly bodyLevel: number;
  readonly howlBaseHz: readonly [number, number, number, number];
  readonly howlQ: number;
  readonly howlLevel: number;
  readonly shearHz: number;
  readonly shearLevel: number;
  readonly buffetRate: number;
}

const WIND_ENV_SPECS: Readonly<Record<string, WindEnvSpec>> = {
  gale:     { subCutHz: 74,  subLevel: 1.45, bodyLoHz: 115, bodyHiHz: 420, bodyLevel: 1.05, howlBaseHz: [215, 340, 520, 820],   howlQ: 3.4, howlLevel: 0.72, shearHz: 2800, shearLevel: 0.42, buffetRate: 2.8 },
  canyon:   { subCutHz: 62,  subLevel: 1.38, bodyLoHz: 95,  bodyHiHz: 340, bodyLevel: 0.96, howlBaseHz: [175, 290, 445, 680],   howlQ: 5.2, howlLevel: 0.95, shearHz: 1950, shearLevel: 0.28, buffetRate: 2.1 },
  blizzard: { subCutHz: 82,  subLevel: 1.25, bodyLoHz: 145, bodyHiHz: 520, bodyLevel: 0.95, howlBaseHz: [310, 495, 760, 1180],  howlQ: 4.8, howlLevel: 0.92, shearHz: 4200, shearLevel: 0.68, buffetRate: 3.2 },
  forest:   { subCutHz: 78,  subLevel: 0.92, bodyLoHz: 165, bodyHiHz: 580, bodyLevel: 0.85, howlBaseHz: [260, 410, 650, 1020],  howlQ: 2.2, howlLevel: 0.48, shearHz: 3400, shearLevel: 0.85, buffetRate: 2.4 },
  eaves:    { subCutHz: 68,  subLevel: 1.05, bodyLoHz: 130, bodyHiHz: 390, bodyLevel: 0.82, howlBaseHz: [380, 590, 920, 1460],  howlQ: 7.4, howlLevel: 1.05, shearHz: 2600, shearLevel: 0.34, buffetRate: 2.2 },
  vacuum:   { subCutHz: 54,  subLevel: 1.55, bodyLoHz: 85,  bodyHiHz: 290, bodyLevel: 1.08, howlBaseHz: [140, 225, 355, 560],   howlQ: 3.8, howlLevel: 0.64, shearHz: 1450, shearLevel: 0.22, buffetRate: 1.7 },
};

export default defineNode({
  type: "phys.wind",
  summary: "大気圧サブ塊・左右移動する 2 系統轟風・非同期 4 声エオリアン渦鳴り・高域シアー鞭風を幾重にも重ねる重厚風物理エンジン（loop: true シームレス対応）",
  inputs: {},
  params: {
    environment: p.enum({
      values: ["gale", "canyon", "blizzard", "forest", "eaves", "vacuum"],
      default: "gale",
      doc: "風の環境（gale=重厚暴風, canyon=峡谷唸り風, blizzard=吹雪, forest=木立を揺らす風, eaves=軒先・隙間風, vacuum=低圧深淵風）",
    }),
    intensity: p.number({
      default: 0.92,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "風の勢い（アニメーションで突風の襲来・静まりを描く）",
    }),
    weight: p.number({
      default: 1.05,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "22〜120Hz の大気圧サブ轟音・バフェッティングの重厚さ",
    }),
    howl: p.number({
      default: 0.8,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "非同期 4 声エオリアン渦鳴り（ヒュー・ゴーの重なり）の豊かさ",
    }),
    turbulence: p.number({
      default: 0.85,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.0,
      animatable: false,
      doc: "突風のうねり深さ・左右移動コントラスト・乱流の荒さ",
    }),
    spread: p.number({
      default: 0.78,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "各風レイヤーのステレオ移動・配置の広さ",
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
    environment: "gale",
    intensity: 0.95,
    weight: 1.15,
    howl: 0.85,
    turbulence: 0.9,
    spread: 0.8,
    seed: 44,
  },
  process(ctx) {
    const envName = ctx.enum("environment");
    const spec = WIND_ENV_SPECS[envName] ?? WIND_ENV_SPECS.gale!;
    const intStream = ctx.number("intensity");
    const weight = clamp(ctx.number("weight").first(), 0, 2.0);
    const howlAmt = clamp(ctx.number("howl").first(), 0, 2.0);
    const turb = clamp(ctx.number("turbulence").first(), 0.05, 2.0);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 8117));
    const tau = Math.PI * 2;

    // loop=true 時はすべての独立風ストリーム周波数を ctx.duration の整数周期にスナップしつつ、
    // 互いに異なる周期（1, 1, 2, 2, 3...）と初期位相で非同期に重なり合うようにする
    const snapHz = (targetHz: number): number => {
      if (!ctx.loop) return targetHz;
      const cycles = Math.max(1, Math.round(targetHz * ctx.duration));
      return cycles / Math.max(1e-6, ctx.duration);
    };

    // Layer 1: 大気圧サブ塊バフェッティング（周期ラップ＋境界スムージングで loop 継ぎ目 RMS を安定化）
    const buffetEnv = new Float64Array(total);
    const bRate = spec.buffetRate * (0.65 + turb * 0.55);
    if (ctx.loop && ctx.numSamples > 64) {
      const nCycle = ctx.numSamples;
      const cyc = new Float64Array(nCycle);
      let cur = Math.round(sr * (0.08 + rng.nextFloat() * 0.14));
      while (cur < nCycle) {
        const durSec = 0.18 + rng.nextFloat() * 0.42;
        const len = Math.min(nCycle, Math.round(durSec * sr));
        const peak = (0.45 + rng.nextFloat() * 0.85) * (0.65 + turb * 0.45);
        for (let k = 0; k < len; k++) {
          const u = k / len;
          const shape = Math.pow(Math.sin(u * Math.PI), 1.4) * (1.28 - 0.52 * u);
          const idx = (cur + k) % nCycle;
          cyc[idx] = Math.min(2.3, cyc[idx]! + shape * peak);
        }
        const u = Math.max(1e-4, rng.nextFloat());
        cur += Math.max(Math.round(sr * 0.1), Math.round((-Math.log(u) / Math.max(0.5, bRate)) * sr));
      }
      const sm = Math.min(Math.round(sr * 0.035), Math.floor(nCycle * 0.1));
      const edge = (cyc[0]! + cyc[nCycle - 1]!) * 0.5;
      for (let k = 0; k < sm; k++) {
        const t = k / sm;
        cyc[k] = edge * (1 - t) + cyc[k]! * t;
        cyc[nCycle - 1 - k] = edge * (1 - t) + cyc[nCycle - 1 - k]! * t;
      }
      for (let i = 0; i < total; i++) buffetEnv[i] = cyc[i % nCycle]!;
    } else {
      let cur = Math.round(sr * 0.04);
      while (cur < total - 64) {
        const durSec = 0.18 + rng.nextFloat() * 0.42;
        const len = Math.min(total - cur, Math.round(durSec * sr));
        const peak = (0.45 + rng.nextFloat() * 0.85) * (0.65 + turb * 0.45);
        for (let k = 0; k < len; k++) {
          const u = k / len;
          const shape = Math.pow(Math.sin(u * Math.PI), 1.4) * (1.28 - 0.52 * u);
          buffetEnv[cur + k] = Math.min(2.3, buffetEnv[cur + k]! + shape * peak);
        }
        const u = Math.max(1e-4, rng.nextFloat());
        cur += Math.max(Math.round(sr * 0.1), Math.round((-Math.log(u) / Math.max(0.5, bRate)) * sr));
      }
    }

    // フィルタ群：サブ大気圧(2段)、左右移動する地形轟風 A/B(2系統)、非同期エオリアン渦 4 声、高域シアー鞭風 L/R
    const sub1 = new ZdfSvf();
    const sub2 = new ZdfSvf();
    const bodyA = new ZdfSvf();
    const bodyB = new ZdfSvf();
    const howls = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf(), new ZdfSvf()] as const;
    const shearL = new ZdfSvf();
    const shearR = new ZdfSvf();

    // 各ストリームの独立周波数・独立初期位相（非同期にうねり・移動し続ける）
    const subWaveHz = snapHz(0.42);
    const bodyAHz = snapHz(0.45);
    const bodyBHz = snapHz(0.83);
    const panAHz = snapHz(0.42);
    const panBHz = snapHz(0.84);
    const howlHzs = [snapHz(0.44), snapHz(0.82), snapHz(1.24), snapHz(1.65)] as const;
    const howlPhs = [0.07, 0.34, 0.62, 0.89];
    const howlPanP = [0.15, 0.52, 0.78, 0.38];
    const howlPanHz = [snapHz(0.42), snapHz(0.42), snapHz(0.84), snapHz(0.84)] as const;
    const shearSwHz = snapHz(1.25);

    let phSub = 0.12;
    let phBodyA = 0.0;
    let phBodyB = 0.46;
    let phPanA = 0.0;
    let phPanB = 0.5;
    let phShear = 0.25;

    let turbA = 0.5;
    let turbB = 0.5;

    for (let i = 0; i < total; i++) {
      const inten = clamp(intStream.at(i), 0, 2);

      const subSw = 0.5 + 0.5 * Math.sin(phSub * tau);
      const swA = 0.32 + 0.68 * Math.pow(0.5 + 0.5 * Math.sin(phBodyA * tau), 1.45);
      const swB = 0.28 + 0.72 * Math.pow(0.5 + 0.5 * Math.sin(phBodyB * tau), 1.6);
      const shSw = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(phShear * tau), 1.35);

      turbA += (0.35 + rng.nextFloat() * 0.9 - turbA) * 0.0014;
      turbB += (0.35 + rng.nextFloat() * 0.9 - turbB) * 0.0018;

      const motionA = clamp(swA * (0.7 + turb * 0.22) + turbA * 0.25, 0.12, 1.55);
      const motionB = clamp(swB * (0.7 + turb * 0.22) + turbB * 0.25, 0.12, 1.55);

      if (i % 16 === 0) {
        // 1) サブ大気圧塊（22〜105Hz）
        const sCut = clamp(spec.subCutHz * (0.72 + subSw * 0.45 + buffetEnv[i]! * 0.22), 30, 145);
        sub1.setParams("lowpass", sCut, 0.85, 0, sr);
        sub2.setParams("lowpass", clamp(sCut * 1.18, 36, 168), 0.75, 0, sr);

        // 2) 地形轟風 A / B（異なる帯域でうねる 2 つの重厚な空気流）
        const fBA = clamp(spec.bodyLoHz + motionA * (spec.bodyHiHz - spec.bodyLoHz) * 0.82, 70, 950);
        const fBB = clamp(spec.bodyLoHz * 1.35 + motionB * (spec.bodyHiHz - spec.bodyLoHz) * 1.05, 90, 1250);
        bodyA.setParams("bandpass", fBA, 1.05, 0, sr);
        bodyB.setParams("bandpass", fBB, 1.18, 0, sr);

        // 3) 非同期 4 声エオリアン渦鳴り（それぞれ別々のタイミングでピッチ上昇＆下降！）
        for (let v = 0; v < 4; v++) {
          const arc = Math.pow(0.5 + 0.5 * Math.sin(howlPhs[v]! * tau), 1.65);
          const fH = clamp(spec.howlBaseHz[v]! * (0.72 + arc * (0.58 + turb * 0.28)), 110, 3800);
          howls[v]!.setParams("bandpass", fH, spec.howlQ * (0.85 + arc * 0.35), 0, sr);
        }

        // 4) 高域表面シアー鞭風
        const fSh = clamp(spec.shearHz * (0.68 + shSw * 0.72), 650, nyquist);
        shearL.setParams("bandpass", fSh, 0.72, 0, sr);
        shearR.setParams("bandpass", clamp(fSh * 1.09, 650, nyquist), 0.72, 0, sr);
      }

      const wSub = rng.nextBipolar();
      const wA = rng.nextBipolar();
      const wB = rng.nextBipolar();
      const wSh1 = rng.nextBipolar();
      const wSh2 = rng.nextBipolar();

      // Layer 1: 大気圧サブ塊（完全同相モノラル芯で腹に響く質量＆低 MonoLoss）
      const subGain = spec.subLevel * weight * (0.58 + buffetEnv[i]! * 0.65) * (0.72 + subSw * 0.45);
      const subSig = sub2.processSample(sub1.processSample(wSub * 3.8)) * subGain;

      // Layer 2: 左右へ移動し交差する 2 系統の地形轟風
      const bSigA = bodyA.processSample(wA * 1.9) * spec.bodyLevel * motionA * 0.75;
      const bSigB = bodyB.processSample(wB * 1.9) * spec.bodyLevel * motionB * 0.68;
      const [baL, baR] = panGains(Math.sin(phPanA * tau) * spread * 0.78);
      const [bbL, bbR] = panGains(Math.cos(phPanB * tau) * spread * 0.82);

      let sumL = subSig + bSigA * baL + bSigB * bbL;
      let sumR = subSig + bSigA * baR + bSigB * bbR;

      // Layer 3: 非同期 4 声エオリアン渦鳴り（それぞれ独立したノイズ源＆独立パン軌跡で重厚に折り重なる）
      if (howlAmt > 0.01) {
        const hScale = spec.howlLevel * howlAmt * 0.44;
        for (let v = 0; v < 4; v++) {
          const arc = Math.pow(0.5 + 0.5 * Math.sin(howlPhs[v]! * tau), 1.85);
          const hv = howls[v]!.processSample(rng.nextBipolar() * 1.65) * (0.14 + arc * 0.95) * hScale;
          const panPos = Math.sin(howlPanP[v]! * tau) * spread * 0.88;
          const [hpL, hpR] = panGains(panPos);
          sumL += hv * hpL;
          sumR += hv * hpR;
        }
      }

      // Layer 4: 高域表面シアー鞭風（突風の前縁でザァッと空気を切り裂く）
      const shGain = spec.shearLevel * (0.42 + shSw * 0.82) * 0.44;
      const shL = shearL.processSample(wSh1) * shGain;
      const shR = shearR.processSample(wSh1 * (1 - spread * 0.8) + wSh2 * (spread * 0.8)) * shGain;

      out.left[i] = (sumL + shL) * inten * 0.52;
      out.right[i] = (sumR + shR) * inten * 0.52;

      phSub += subWaveHz / sr; if (phSub >= 1) phSub -= 1;
      phBodyA += bodyAHz / sr; if (phBodyA >= 1) phBodyA -= 1;
      phBodyB += bodyBHz / sr; if (phBodyB >= 1) phBodyB -= 1;
      phPanA += panAHz / sr; if (phPanA >= 1) phPanA -= 1;
      phPanB += panBHz / sr; if (phPanB >= 1) phPanB -= 1;
      phShear += shearSwHz / sr; if (phShear >= 1) phShear -= 1;
      for (let v = 0; v < 4; v++) {
        howlPhs[v] = howlPhs[v]! + howlHzs[v]! / sr;
        if (howlPhs[v]! >= 1) howlPhs[v] = howlPhs[v]! - 1;
        howlPanP[v] = howlPanP[v]! + howlPanHz[v]! / sr;
        if (howlPanP[v]! >= 1) howlPanP[v] = howlPanP[v]! - 1;
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const clickFade = ctx.loop ? 0 : Math.min(total, 24);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const ramp = clickFade > 0 && i < clickFade ? i / clickFade : 1;
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.05) * g * ramp;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.05) * g * ramp;
    }

    if (ctx.loop && total >= ctx.numSamples * 3) {
      const nCycle = ctx.numSamples;
      const xfade = Math.min(Math.round(sr * 0.055), Math.floor(nCycle * 0.25));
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
