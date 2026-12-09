// phys.ballistic — 実銃・散弾銃・狙撃弾・大砲・弓矢を N 波衝撃波・銃口爆風・機関部金属リコイル・屋外スラップ反射＆空薬莢まで一体合成する物理発砲エンジン。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface BallisticSpec {
  readonly nWaveMs: number;
  readonly nWaveLevel: number;
  readonly blastSubHz: number;
  readonly blastBarkHz: number;
  readonly blastDecayMs: number;
  readonly blastLevel: number;
  readonly snapHz: number;
  readonly snapDecayMs: number;
  readonly mechEventsMs: readonly number[];
  readonly mechPitchHz: number;
  readonly mechLevel: number;
  readonly hasCasing: boolean;
  readonly casingStartMs: number;
  readonly casingBaseHz: number;
  readonly tailDecayMs: number;
  readonly tailCutHz: number;
  readonly tailLevel: number;
  readonly isBow: boolean;
}

const BALLISTIC_SPECS: Readonly<Record<string, BallisticSpec>> = {
  pistol: {
    nWaveMs: 1.4,
    nWaveLevel: 0.82,
    blastSubHz: 118,
    blastBarkHz: 680,
    blastDecayMs: 36,
    blastLevel: 0.92,
    snapHz: 2650,
    snapDecayMs: 14,
    mechEventsMs: [0.5, 16, 48],
    mechPitchHz: 2450,
    mechLevel: 0.72,
    hasCasing: true,
    casingStartMs: 250,
    casingBaseHz: 4250,
    tailDecayMs: 210,
    tailCutHz: 2400,
    tailLevel: 0.56,
    isBow: false,
  },
  rifle: {
    nWaveMs: 1.8,
    nWaveLevel: 1.18,
    blastSubHz: 88,
    blastBarkHz: 520,
    blastDecayMs: 52,
    blastLevel: 1.15,
    snapHz: 2150,
    snapDecayMs: 19,
    mechEventsMs: [0.4, 21, 64],
    mechPitchHz: 1920,
    mechLevel: 0.78,
    hasCasing: true,
    casingStartMs: 295,
    casingBaseHz: 3580,
    tailDecayMs: 360,
    tailCutHz: 1950,
    tailLevel: 0.74,
    isBow: false,
  },
  shotgun: {
    nWaveMs: 2.6,
    nWaveLevel: 0.95,
    blastSubHz: 62,
    blastBarkHz: 360,
    blastDecayMs: 82,
    blastLevel: 1.38,
    snapHz: 1650,
    snapDecayMs: 28,
    mechEventsMs: [0.6, 28, 86],
    mechPitchHz: 1380,
    mechLevel: 0.68,
    hasCasing: true,
    casingStartMs: 340,
    casingBaseHz: 2650,
    tailDecayMs: 440,
    tailCutHz: 1550,
    tailLevel: 0.84,
    isBow: false,
  },
  sniper_crack: {
    nWaveMs: 1.3,
    nWaveLevel: 1.42,
    blastSubHz: 72,
    blastBarkHz: 440,
    blastDecayMs: 68,
    blastLevel: 1.24,
    snapHz: 2850,
    snapDecayMs: 22,
    mechEventsMs: [0.3, 24, 72],
    mechPitchHz: 1750,
    mechLevel: 0.62,
    hasCasing: true,
    casingStartMs: 380,
    casingBaseHz: 3120,
    tailDecayMs: 560,
    tailCutHz: 1650,
    tailLevel: 0.92,
    isBow: false,
  },
  cannon: {
    nWaveMs: 7.5,
    nWaveLevel: 1.12,
    blastSubHz: 42,
    blastBarkHz: 195,
    blastDecayMs: 210,
    blastLevel: 1.55,
    snapHz: 860,
    snapDecayMs: 65,
    mechEventsMs: [1.0, 44],
    mechPitchHz: 520,
    mechLevel: 0.58,
    hasCasing: false,
    casingStartMs: 0,
    casingBaseHz: 1800,
    tailDecayMs: 820,
    tailCutHz: 980,
    tailLevel: 1.05,
    isBow: false,
  },
  bow_release: {
    nWaveMs: 3.2,
    nWaveLevel: 0.35,
    blastSubHz: 145,
    blastBarkHz: 480,
    blastDecayMs: 48,
    blastLevel: 0.42,
    snapHz: 1850,
    snapDecayMs: 18,
    mechEventsMs: [0.6, 12],
    mechPitchHz: 860,
    mechLevel: 0.85,
    hasCasing: false,
    casingStartMs: 0,
    casingBaseHz: 2200,
    tailDecayMs: 140,
    tailCutHz: 2200,
    tailLevel: 0.25,
    isBow: true,
  },
};

interface CasingBounce {
  readonly startIdx: number;
  readonly amp: number;
  readonly panL: number;
  readonly panR: number;
  readonly pitchScale: number;
  readonly decaySamples: number;
}

export default defineNode({
  type: "phys.ballistic",
  summary: "超音速 N 波クラック・銃口ガス膨張爆風・ボルト/スライド金属リコイル・屋外スラップ反射・空薬莢バウンドを一体合成する物理発砲エンジン",
  inputs: {},
  params: {
    model: p.enum({
      values: ["pistol", "rifle", "shotgun", "sniper_crack", "cannon", "bow_release"],
      default: "rifle",
      doc: "発砲モデル（pistol=拳銃, rifle=ライフル, shotgun=散弾銃, sniper_crack=狙撃銃, cannon=大砲, bow_release=強弓の弦弾き＆矢飛翔）",
    }),
    caliber: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.2,
      hardMin: 0.25,
      hardMax: 3.5,
      animatable: false,
      doc: "口径・質量スケール（大きいほど低く重く長い爆風になる）",
    }),
    crack: p.number({
      default: 0.92,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "超音速 N 波・鋭利マズルクラックの強さ",
    }),
    mech: p.number({
      default: 0.78,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "機関部（撃鉄・ボルト・スライド・弓弦）の硬質な機械リコイル量",
    }),
    casing: p.number({
      default: 0.68,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "発砲後に硬い地面へ跳ねる真鍮空薬莢バウンド音の強さ",
    }),
    tail: p.number({
      default: 0.74,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "屋外スラップバック反射・遠景爆風ロールの量",
    }),
    distance: p.number({
      default: 3.5,
      min: 0.5,
      max: 120,
      hardMin: 0.3,
      hardMax: 300,
      unit: "m",
      animatable: false,
      doc: "射手からの聴取距離（近いほど機械音とサブ圧が明瞭、遠いほど N 波先行＋空気吸収）",
    }),
    spread: p.number({
      default: 0.58,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "スラップバック反射と空薬莢バウンドのステレオ広がり",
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
      doc: "出力ゲイン",
    }),
  },
  example: {
    model: "rifle",
    caliber: 1.05,
    crack: 0.96,
    mech: 0.82,
    casing: 0.78,
    tail: 0.76,
    distance: 3.0,
    spread: 0.6,
    seed: 29,
  },
  process(ctx) {
    const modelName = ctx.enum("model");
    const spec = BALLISTIC_SPECS[modelName] ?? BALLISTIC_SPECS.rifle!;
    const caliber = clamp(ctx.number("caliber").first(), 0.25, 3.5);
    const crackAmt = clamp(ctx.number("crack").first(), 0, 2.0);
    const mechAmt = clamp(ctx.number("mech").first(), 0, 2.0);
    const casingAmt = clamp(ctx.number("casing").first(), 0, 2.0);
    const tailAmt = clamp(ctx.number("tail").first(), 0, 2.0);
    const distance = clamp(ctx.number("distance").first(), 0.3, 300);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0xba11157c));
    const tau = Math.PI * 2;

    const invCal = 1 / Math.pow(caliber, 0.45);
    const distNorm = clamp(Math.log2(1 + distance / 3.5) / 5.2, 0, 1);
    const nearFactor = clamp(1 - distNorm * 0.85, 0.12, 1.0);
    // 遠距離では超音速 N 波がマズルブラストより数〜数十 ms 先行到達
    const blastDelaySamples = spec.isBow ? 0 : Math.round(sr * (distNorm * 0.022));

    // 銃口爆風用フィルタ（胸圧サブ・火薬バーク・鋭利スナップ）
    const subLp = new ZdfSvf();
    const barkBp = new ZdfSvf();
    const snapBp = new ZdfSvf();
    const airLp = new ZdfSvf();
    subLp.setParams("lowpass", clamp(spec.blastSubHz * invCal, 32, 260), 1.05, 0, sr);
    barkBp.setParams("bandpass", clamp(spec.blastBarkHz * invCal, 120, 1800), 1.05, 0, sr);
    snapBp.setParams("bandpass", clamp(spec.snapHz * invCal, 550, 6200), 1.35, 0, sr);
    airLp.setParams("lowpass", clamp(nyquist * (1 - distNorm * 0.72), 1400, nyquist), 0.707, 0, sr);

    // 機関部（スライド／ボルト／撃鉄）3 モード鋼フィルタ
    const mechModes = [new ZdfSvf(), new ZdfSvf(), new ZdfSvf()] as const;
    const mechRatios = [1.0, 2.14, 3.68];
    for (let m = 0; m < 3; m++) {
      mechModes[m]!.setParams("bandpass", clamp(spec.mechPitchHz * mechRatios[m]! * (0.94 + rng.nextFloat() * 0.12), 260, nyquist), 14 + m * 6, 0, sr);
    }

    // 弓弦＆矢羽根フィルタ（bow_release 専用）
    const bowWhooshBp = new ZdfSvf();
    bowWhooshBp.setParams("bandpass", 1650, 2.2, 0, sr);

    // 屋外スラップバック反射タップ（6 本・距離連動＆漸次ローパス）
    const slapCount = 6;
    const slapDelays = new Int32Array(slapCount);
    const slapGains = new Float64Array(slapCount);
    const slapPanL = new Float64Array(slapCount);
    const slapPanR = new Float64Array(slapCount);
    let maxSlapDelay = 0;
    for (let s = 0; s < slapCount; s++) {
      const ms = (18 + s * 29 + rng.nextFloat() * 24) * (0.75 + caliber * 0.32);
      const d = Math.max(32, Math.round((ms * 0.001) * sr));
      slapDelays[s] = d;
      if (d > maxSlapDelay) maxSlapDelay = d;
      slapGains[s] = Math.pow(0.76, s) * (0.72 + rng.nextFloat() * 0.4);
      const [pL, pR] = panGains((s % 2 === 0 ? -1 : 1) * (0.3 + rng.nextFloat() * 0.55) * spread);
      slapPanL[s] = pL;
      slapPanR[s] = pR;
    }
    const slapBuf = new Float64Array(maxSlapDelay + 16);
    let slapWr = 0;
    const tailLpL = new ZdfSvf();
    const tailLpR = new ZdfSvf();
    const tailCut = clamp(spec.tailCutHz * (1 - distNorm * 0.35), 420, 4800);
    tailLpL.setParams("lowpass", tailCut, 0.72, 0, sr);
    tailLpR.setParams("lowpass", clamp(tailCut * 0.94, 380, 4600), 0.72, 0, sr);

    // 空薬莢の重力加速バウンド予定表（最大 6 回バウンド）
    const bounces: CasingBounce[] = [];
    if (spec.hasCasing && casingAmt > 0.01) {
      let tMs = spec.casingStartMs * (0.88 + rng.nextFloat() * 0.24);
      let gapMs = 112 + rng.nextFloat() * 38;
      let amp = 1.0;
      const basePan = (rng.nextFloat() > 0.35 ? 1 : -1) * (0.28 + rng.nextFloat() * 0.42) * spread;
      for (let b = 0; b < 6; b++) {
        const idx = Math.round((tMs * 0.001) * sr);
        if (idx >= total - 32) break;
        const [pL, pR] = panGains(clamp(basePan + rng.nextBipolar() * 0.14 * spread, -0.9, 0.9));
        bounces.push({
          startIdx: idx,
          amp: amp * (0.78 + rng.nextFloat() * 0.35),
          panL: pL,
          panR: pR,
          pitchScale: 0.96 + rng.nextFloat() * 0.08,
          decaySamples: Math.max(48, Math.round(sr * (0.042 - b * 0.004))),
        });
        tMs += gapMs;
        gapMs *= 0.62 + rng.nextFloat() * 0.08;
        amp *= 0.64;
      }
    }
    const brassRatios = [1.0, 1.51, 2.26, 3.08];

    const nWaveSamp = Math.max(16, Math.round((spec.nWaveMs * 0.001) * sr * Math.pow(caliber, 0.35)));
    const blastTau = Math.max(32, (spec.blastDecayMs * 0.001) * sr * Math.pow(caliber, 0.45));
    const snapTau = Math.max(16, (spec.snapDecayMs * 0.001) * sr * Math.pow(caliber, 0.3));
    const tailTau = Math.max(64, (spec.tailDecayMs * 0.001) * sr * Math.pow(caliber, 0.35));

    const mechIndices = spec.mechEventsMs.map((ms) => Math.round((ms * 0.001) * sr * (0.9 + rng.nextFloat() * 0.2)));

    const dcL = new DcBlocker(sr, 22);
    const dcR = new DcBlocker(sr, 22);

    let subPhase = 0;
    let bowPhase = 0;
    let tailNoiseL = 0;
    let tailNoiseR = 0;

    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const n1 = rng.nextBipolar();
      const n2 = rng.nextBipolar();

      // クリック防止の先頭 12 サンプル滑らか立ち上げ
      const startRamp = i < 12 ? i / 12 : 1;

      // 1) 超音速 N 波バリスティック・クラック（非対称急上昇→線形降下→希薄波スナップ＋高域空気裂断）
      let nWave = 0;
      if (i < nWaveSamp) {
        const u = i / nWaveSamp;
        const nShape = u < 0.14 ? u / 0.14 : u < 0.86 ? 1 - ((u - 0.14) / 0.72) * 1.92 : -0.92 * (1 - (u - 0.86) / 0.14);
        nWave = (nShape * 0.52 + n1 * Math.exp(-u * 2.8) * 0.82) * spec.nWaveLevel * crackAmt * startRamp;
      }

      // 2) 銃口ガス膨張ブラスト（締まった胸圧サブ＋熱い中域火薬バーク＋鋭利マズルスナップ）
      let blastMono = 0;
      const bi = i - blastDelaySamples;
      if (bi >= 0) {
        const bRamp = bi < 10 ? bi / 10 : 1;
        const bEnv = Math.exp(-bi / blastTau) * bRamp;
        const sEnv = Math.exp(-bi / snapTau) * bRamp;
        const subHz = clamp(spec.blastSubHz * invCal * (1 + 1.65 * Math.exp(-bi / (sr * 0.01))), 30, 380);
        subPhase += subHz / sr;
        if (subPhase >= 1) subPhase -= Math.floor(subPhase);
        const subPunch = Math.sin(subPhase * tau) * Math.exp(-bi / (blastTau * 0.52)) * 0.36;
        const gasSub = subLp.processSample(n1) * bEnv * 0.68;
        const gasBark = barkBp.processSample(n1) * bEnv * 2.35;
        const gasSnap = snapBp.processSample(n2) * sEnv * (2.65 + crackAmt * 1.15);
        const rawBlast = (subPunch + gasSub + gasBark + gasSnap) * spec.blastLevel;
        // 非対称衝撃波飽和（正圧側を押し出しつつ中〜高域バークの鮮明さを維持）
        blastMono = Math.tanh(rawBlast * 1.28 + rawBlast * rawBlast * 0.1) * 0.94;
      }

      // 3) 機関部（撃鉄・スライド・ボルト）または強弓弦弾き＆矢飛翔
      let mechExc = 0;
      for (let e = 0; e < mechIndices.length; e++) {
        const dt = i - mechIndices[e]!;
        if (dt >= 0 && dt < Math.round(sr * 0.012)) {
          const eRamp = dt < 4 ? dt / 4 : 1;
          mechExc += n2 * eRamp * Math.exp(-dt / (sr * 0.0024)) * (e === 0 ? 0.8 : e === 1 ? 1.1 : 0.88);
        }
      }
      let mechSig = 0;
      for (let m = 0; m < 3; m++) {
        mechSig += mechModes[m]!.processSample(mechExc) * (m === 0 ? 1.0 : m === 1 ? 0.88 : 0.68);
      }
      mechSig *= spec.mechLevel * mechAmt * nearFactor * 2.15;

      // 強弓モデル：張力弦スナップ＋矢羽根の空気切り裂き
      let bowSigL = 0;
      let bowSigR = 0;
      if (spec.isBow) {
        const t = i / sr;
        const strHz = clamp(128 * invCal * (1 + 0.55 * Math.exp(-t / 0.014)), 55, 420);
        bowPhase += strHz / sr;
        if (bowPhase >= 1) bowPhase -= Math.floor(bowPhase);
        const strEnv = Math.exp(-t / 0.075) * startRamp;
        const stringSnap = (Math.sin(bowPhase * tau) + 0.45 * Math.sin(bowPhase * tau * 2.02) + 0.22 * Math.sin(bowPhase * tau * 3.05)) * strEnv * 0.85;
        const arrowEnv = Math.exp(-Math.pow((t - 0.055) / 0.052, 2));
        const arrowWhoosh = bowWhooshBp.processSample(n1 * 0.6 + n2 * 0.4) * arrowEnv * 1.35;
        bowSigL = stringSnap + arrowWhoosh * (1 + 0.25 * spread);
        bowSigR = stringSnap + arrowWhoosh * (1 - 0.25 * spread);
      }

      // 4) 屋外スラップバック反射＆遠景爆風ロール
      const slapIn = blastMono * 0.85 + nWave * 0.45;
      slapBuf[slapWr] = slapIn;
      let slapL = 0;
      let slapR = 0;
      for (let s = 0; s < slapCount; s++) {
        let rd = slapWr - slapDelays[s]!;
        if (rd < 0) rd += slapBuf.length;
        const v = slapBuf[rd]! * slapGains[s]!;
        slapL += v * slapPanL[s]!;
        slapR += v * slapPanR[s]!;
      }
      slapWr++;
      if (slapWr >= slapBuf.length) slapWr = 0;

      tailNoiseL = tailNoiseL * 0.72 + n1 * 0.28;
      tailNoiseR = tailNoiseR * 0.72 + n2 * 0.28;
      const tailEnv = bi > 0 ? (1 - Math.exp(-bi / (sr * 0.018))) * Math.exp(-bi / tailTau) : 0;
      const rollL = tailLpL.processSample(slapL * 0.75 + tailNoiseL * tailEnv * 0.85) * spec.tailLevel * tailAmt;
      const rollR = tailLpR.processSample(slapR * 0.75 + tailNoiseR * tailEnv * 0.85) * spec.tailLevel * tailAmt;

      // 5) 真鍮空薬莢の多段バウンドチリン音
      let casingL = 0;
      let casingR = 0;
      for (let b = 0; b < bounces.length; b++) {
        const bn = bounces[b]!;
        const dt = i - bn.startIdx;
        if (dt >= 0 && dt < bn.decaySamples * 5) {
          const env = (dt < 6 ? dt / 6 : 1) * Math.exp(-dt / bn.decaySamples);
          const tB = dt / sr;
          let brass = 0;
          for (let m = 0; m < brassRatios.length; m++) {
            const f = clamp(spec.casingBaseHz * bn.pitchScale * brassRatios[m]!, 800, nyquist);
            const mEnv = Math.exp(-dt / (bn.decaySamples * (1 - m * 0.14)));
            brass += Math.sin(tau * f * tB) * mEnv * (m === 0 ? 0.55 : m === 1 ? 0.45 : m === 2 ? 0.3 : 0.18);
          }
          // 地面接触マイクロクリック
          const tap = dt < 28 ? n2 * Math.exp(-dt / 8) * 0.42 : 0;
          const v = (brass + tap) * env * bn.amp * casingAmt * nearFactor * 0.18;
          casingL += v * bn.panL;
          casingR += v * bn.panR;
        }
      }

      const directCore = airLp.processSample(nWave + blastMono) * (spec.isBow ? 0.45 : 1.0);
      const rawL = directCore + mechSig + bowSigL + rollL * 0.62 + casingL;
      const rawR = directCore + mechSig + bowSigR + rollR * 0.62 + casingR;

      out.left[i] = dcL.processSample(Math.tanh(rawL * 1.12)) * g;
      out.right[i] = dcR.processSample(Math.tanh(rawR * 1.12)) * g;
    }

    return out;
  },
});
