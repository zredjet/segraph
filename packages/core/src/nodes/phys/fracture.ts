// phys.fracture — 多段破壊・破砕物理モデル（前兆ミシミシ亀裂→主破断ショック→大小破片の飛び散り＆着地バウンス。木・岩・骨は純粋正弦波ゼロの完全広帯域物理）。

import { clamp, createStereoBuffer, dbToGain, panGains, type StereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";
import { applyFlexuralDispersion, type DispersionMaterial } from "../filter/dispersion";

interface FractureSpec {
  readonly crackFreqLo: number;
  readonly crackFreqHi: number;
  readonly plankLoHz: number;
  readonly plankMidHz: number;
  readonly bodyThudHz: number;
  readonly ripDurSec: number;
  readonly ripCount: number;
  readonly ripBandLo: number;
  readonly ripBandHi: number;
  readonly debrisCount: number;
  readonly debrisFreqLo: number;
  readonly debrisFreqHi: number;
  readonly debrisTauMs: number;
  readonly gritDustAmp: number;
  readonly crackQ: number;
  // 0 = 完全無音程（木・岩・骨）、>0 = ガラス・氷・金属のみ極短非調和倍音を控えめに付与
  readonly crystalRing: number;
}

const FRACTURE_SPECS: Readonly<Record<string, FractureSpec>> = {
  wood_snap: {
    crackFreqLo: 750, crackFreqHi: 5200,
    plankLoHz: 215, plankMidHz: 820, bodyThudHz: 148,
    ripDurSec: 0.042, ripCount: 16, ripBandLo: 780, ripBandHi: 4600,
    debrisCount: 34, debrisFreqLo: 360, debrisFreqHi: 4400, debrisTauMs: 3.4,
    gritDustAmp: 0.42, crackQ: 1.65, crystalRing: 0,
  },
  bone: {
    crackFreqLo: 1050, crackFreqHi: 6800,
    plankLoHz: 260, plankMidHz: 1120, bodyThudHz: 170,
    ripDurSec: 0.026, ripCount: 10, ripBandLo: 1100, ripBandHi: 5800,
    debrisCount: 18, debrisFreqLo: 650, debrisFreqHi: 5600, debrisTauMs: 2.2,
    gritDustAmp: 0.25, crackQ: 1.55, crystalRing: 0,
  },
  rock: {
    crackFreqLo: 520, crackFreqHi: 5400,
    plankLoHz: 165, plankMidHz: 680, bodyThudHz: 105,
    ripDurSec: 0.068, ripCount: 18, ripBandLo: 420, ripBandHi: 4200,
    debrisCount: 54, debrisFreqLo: 280, debrisFreqHi: 5800, debrisTauMs: 2.6,
    gritDustAmp: 0.72, crackQ: 1.45, crystalRing: 0,
  },
  ice_crack: {
    crackFreqLo: 1600, crackFreqHi: 10500,
    plankLoHz: 420, plankMidHz: 1850, bodyThudHz: 210,
    ripDurSec: 0.055, ripCount: 14, ripBandLo: 1800, ripBandHi: 9600,
    debrisCount: 52, debrisFreqLo: 1600, debrisFreqHi: 10800, debrisTauMs: 4.2,
    gritDustAmp: 0.32, crackQ: 2.3, crystalRing: 0.34,
  },
  glass_shatter: {
    crackFreqLo: 2200, crackFreqHi: 12800,
    plankLoHz: 640, plankMidHz: 2650, bodyThudHz: 280,
    ripDurSec: 0.048, ripCount: 16, ripBandLo: 2600, ripBandHi: 11800,
    debrisCount: 68, debrisFreqLo: 2200, debrisFreqHi: 12800, debrisTauMs: 5.2,
    gritDustAmp: 0.26, crackQ: 2.7, crystalRing: 0.45,
  },
  metal_tear: {
    crackFreqLo: 900, crackFreqHi: 7800,
    plankLoHz: 290, plankMidHz: 1380, bodyThudHz: 145,
    ripDurSec: 0.075, ripCount: 14, ripBandLo: 950, ripBandHi: 6800,
    debrisCount: 24, debrisFreqLo: 950, debrisFreqHi: 8200, debrisTauMs: 5.8,
    gritDustAmp: 0.3, crackQ: 2.5, crystalRing: 0.38,
  },
};

export default defineNode({
  type: "phys.fracture",
  summary: "前兆のミシミシ亀裂→主破断ショック→大小破片の飛び散り＆着地バウンスを 1 ノードで連続合成する多段破壊物理モデル",
  inputs: {},
  params: {
    material: p.enum({
      values: ["wood_snap", "bone", "rock", "ice_crack", "glass_shatter", "metal_tear"],
      default: "wood_snap",
      doc: "破壊材質（wood_snap=木折り/箱破壊, bone=骨砕き, rock=岩崩落, ice_crack=氷亀裂, glass_shatter=ガラス破砕, metal_tear=金属裂断）",
    }),
    stress: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "主破断前のミシミシ前兆亀裂の強さ（0 で即座に破断）",
    }),
    breakAt: p.number({
      default: 0.12,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 4.0,
      unit: "s",
      animatable: false,
      doc: "主破断ショックが発生する時刻（stress=0 のときは 0s 推奨）",
    }),
    hardness: p.number({
      default: 0.72,
      min: 0.1,
      max: 1.0,
      hardMin: 0.05,
      hardMax: 1.0,
      animatable: false,
      doc: "乾燥・脆さの硬さ（高いほど乾いた鋭いパキッ、低いほど繊維質で湿った引き裂き）",
    }),
    debris: p.number({
      default: 0.7,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "破断後に飛び散り着地バウンスする破片群の豊かさ",
    }),
    size: p.number({
      default: 0.75,
      min: 0.2,
      max: 2.0,
      hardMin: 0.1,
      hardMax: 4.0,
      animatable: false,
      doc: "破壊対象の大きさ（大きいほど低く重い衝撃になる）",
    }),
    spread: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "破片散乱のステレオ広がり",
    }),
    stage: p.enum({
      values: ["all", "pre", "rupture", "debris", "dust"],
      default: "all",
      doc: "抽出するステージ（all=全ステージ合成, pre=前兆亀裂のみ, rupture=主破断のみ, debris=破片バウンスのみ, dust=砂塵ノイズのみ）",
    }),
    preGain: p.number({
      default: 1,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 4,
      animatable: false,
      doc: "前兆亀裂（Stage 1）のゲイン倍率（0 でミュート）",
    }),
    ruptureGain: p.number({
      default: 1,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 4,
      animatable: false,
      doc: "主破断ショック（Stage 2）のゲイン倍率（0 でミュート）",
    }),
    debrisGain: p.number({
      default: 1,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 4,
      animatable: false,
      doc: "破片バウンス（Stage 3）のゲイン倍率（0 でミュート）",
    }),
    dustGain: p.number({
      default: 1,
      min: 0,
      max: 2,
      hardMin: 0,
      hardMax: 4,
      animatable: false,
      doc: "微細砂塵ノイズ（Stage 4）のゲイン倍率（0 でミュート）",
    }),
    dispersion: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "主破断ショックへ掛ける弾性板曲げ波分散の強さ（0 で無効、氷・ガラス・金属板の『ピシィィン！』感）",
    }),
    spanSec: p.number({
      default: 0,
      min: 0,
      max: 5,
      hardMin: 0,
      hardMax: 15,
      unit: "s",
      animatable: false,
      doc: "破片バウンス（Stage 3）の落下・収束スパン秒数（0 で audio.duration 依存の既定挙動、>0 で尺非依存に収束時間を制御）",
    }),
    ampDecay: p.number({
      default: 0,
      min: 0,
      max: 48,
      hardMin: 0,
      hardMax: 60,
      unit: "dB",
      animatable: false,
      doc: "破片バウンス（Stage 3）の終端へ向けた減衰量（dB。0 で既定のまま、12〜24 で後半の破片再膨張を防ぎ自然に収束）",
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
    material: "wood_snap",
    stress: 0.7,
    breakAt: 0.14,
    hardness: 0.78,
    debris: 0.75,
    size: 0.8,
    seed: 11,
  },
  process(ctx) {
    const material = ctx.enum("material");
    const spec = FRACTURE_SPECS[material] ?? FRACTURE_SPECS.wood_snap!;
    const stress = clamp(ctx.number("stress").first(), 0, 1);
    const breakAt = stress <= 0.01 ? 0 : clamp(ctx.number("breakAt").first(), 0, Math.max(0, ctx.duration - 0.05));
    const hardness = clamp(ctx.number("hardness").first(), 0.05, 1.0);
    const debrisAmt = clamp(ctx.number("debris").first(), 0, 1.5);
    const size = clamp(ctx.number("size").first(), 0.1, 4.0);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const stage = ctx.enum("stage");
    const preGain = clamp(ctx.number("preGain").first(), 0, 4);
    const ruptureGain = clamp(ctx.number("ruptureGain").first(), 0, 4);
    const debrisGain = clamp(ctx.number("debrisGain").first(), 0, 4);
    const dustGain = clamp(ctx.number("dustGain").first(), 0, 4);
    const dispersion = clamp(ctx.number("dispersion").first(), 0, 1);
    const spanSec = clamp(ctx.number("spanSec").first(), 0, 15);
    const ampDecay = clamp(ctx.number("ampDecay").first(), 0, 60);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const effPre = stage === "all" || stage === "pre" ? preGain : 0;
    const effRupture = stage === "all" || stage === "rupture" ? ruptureGain : 0;
    const effDebris = stage === "all" || stage === "debris" ? debrisGain : 0;
    const effDust = stage === "all" || stage === "dust" ? dustGain : 0;
    const useDispersion = dispersion > 1e-4 && effRupture > 0;

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const ruptureTarget: StereoBuffer = useDispersion ? createStereoBuffer(total) : out;
    const rng = new Prng(seedMix(seed, 7129));
    const tau = Math.PI * 2;
    const sizePitch = clamp(Math.pow(0.75 / size, 0.42), 0.42, 1.9);

    /**
     * 低 Q 広帯域クラック＆打撃スタンプ（純粋正弦波を使わず、低 Q ZdfSvf に通した非対称広帯域ノイズ衝撃で
     * 本物の木折り・乾いた岩割れ・破片着地を刻む）。
     */
    const stampBroadbandCrack = (
      startIdx: number,
      fHz: number,
      qVal: number,
      tauSec: number,
      amp: number,
      ringAmt: number,
      panL: number,
      panR: number,
      target: StereoBuffer = out,
      stageScale = 1,
    ) => {
      const len = Math.min(total - startIdx, Math.max(12, Math.round(tauSec * 5.2 * sr)));
      if (startIdx < 0 || len <= 2) return;

      const bp = new ZdfSvf();
      bp.setParams("bandpass", clamp(fHz, 120, nyquist), clamp(qVal, 0.7, 4.5), 0, sr);
      const bp2 = new ZdfSvf();
      bp2.setParams("bandpass", clamp(fHz * (1.85 + rng.nextFloat() * 0.55), 220, nyquist), clamp(qVal * 0.85, 0.7, 3.5), 0, sr);

      const invTau = 1 / Math.max(1, tauSec * sr);
      const excTau = 1 / Math.max(2, (0.00035 + (1 - hardness) * 0.0014) * sr);
      const polarity = rng.nextFloat() < 0.5 ? 1 : -1;

      // ガラス・氷・金属のみ控えめな極短非調和倍音（木・岩・骨は ringAmt === 0）
      const w1 = ringAmt > 0.01 ? (tau * clamp(fHz * 1.12, 400, nyquist)) / sr : 0;
      const w2 = ringAmt > 0.01 ? (tau * clamp(fHz * (2.29 + rng.nextFloat() * 0.42), 600, nyquist)) / sr : 0;
      const ph1 = rng.nextFloat() * tau;
      const ph2 = rng.nextFloat() * tau;

      const effAmp = stageScale === 1 ? amp : amp * stageScale;
      const write = effAmp > 0;

      for (let k = 0; k < len; k++) {
        const rawN = rng.nextBipolar();
        if (!write) continue;
        const env = (k < 2 ? (k + 1) * 0.5 : 1) * Math.exp(-k * invTau);
        // 非対称破断インパルス（先頭数サンプルに鋭い裂断圧）＋粒状広帯域励振
        const excEnv = Math.exp(-k * excTau);
        const asym = k < 3 ? polarity * (1 - k * 0.3) * (0.75 + hardness * 0.55) : 0;
        const exc = (asym + rawN * (0.45 + excEnv * 1.25)) * (0.55 + env * 0.8);

        let body = (bp.processSample(exc) * 1.45 + bp2.processSample(exc) * 0.65) * env;
        // 乾いた極短クリック芯（数サンプルの広帯域エッジ）
        const snapEdge = excEnv * (asym * 0.38 + rawN * 0.35);

        if (ringAmt > 0.01) {
          const rEnv = Math.exp(-k * invTau * 1.25);
          const crystal = (Math.sin(w1 * k + ph1) * 0.55 + Math.sin(w2 * k + ph2) * 0.45) * rEnv * ringAmt * 0.42;
          body += crystal;
        }

        const val = (body + snapEdge) * effAmp;
        const idx = startIdx + k;
        target.left[idx] = target.left[idx]! + val * panL;
        target.right[idx] = target.right[idx]! + val * panR;
      }
    };

    // Stage 1: 前兆のミシミシ亀裂（t = 0 から breakAt へかけて繊維の張り詰め・小断裂クラスターが加速）
    if (stress > 0.01 && breakAt > 0.01) {
      const preClusters = Math.max(4, Math.round(14 * stress * (0.55 + breakAt * 3.5)));
      for (let c = 0; c < preClusters; c++) {
        // c === 0 は 0ms 付近に配置して先頭無音ゼロ
        const u = c === 0 ? 0 : 1 - Math.pow(1 - c / preClusters, 1.85);
        const baseIdx = Math.round(u * breakAt * 0.96 * sr);
        const subTicks = 1 + (rng.nextU32() % 3);
        const [pL, pR] = panGains(rng.nextBipolar() * spread * 0.55);

        for (let s = 0; s < subTicks; s++) {
          const idx = baseIdx + Math.round(s * (0.0014 + rng.nextFloat() * 0.0045) * sr);
          if (idx >= total - 8) break;
          const fHz = clamp(
            spec.crackFreqLo * Math.pow(spec.crackFreqHi / spec.crackFreqLo, rng.nextFloat()) * sizePitch,
            260,
            nyquist,
          );
          const cTau = (0.0007 + rng.nextFloat() * 0.0022) * (1.28 - hardness * 0.45);
          const amp = (0.16 + 0.44 * u * u) * stress * (s === 0 ? 1 : 0.65);
          stampBroadbandCrack(idx, fHz, spec.crackQ, cTau, amp, spec.crystalRing * 0.35, pL, pR, out, effPre);
        }
      }

      // 応力による微細な繊維軋み・石擦れノイズ（breakAt 直前にじわっと張り詰める）
      const creakLen = Math.min(total, Math.round(breakAt * sr));
      if (creakLen > 32) {
        const bpCreak = new ZdfSvf();
        bpCreak.setParams("bandpass", clamp(spec.ripBandLo * 1.4 * sizePitch, 300, nyquist), 1.3, 0, sr);
        let jitter = 0.4;
        for (let k = 0; k < creakLen; k++) {
          const u = k / creakLen;
          jitter += (rng.nextFloat() - jitter) * 0.06;
          const n = rng.nextBipolar();
          if (effPre <= 0) continue;
          const env = (k < 24 ? k / 24 : 1) * (0.15 + 0.85 * u * u) * stress * 0.16;
          const v = bpCreak.processSample(n) * env * (0.4 + jitter * 1.2) * effPre;
          out.left[k] = out.left[k]! + v;
          out.right[k] = out.right[k]! + v;
        }
      }
    }

    // Stage 2: 主破断ショック（異方性繊維引き裂き連発＋無音程板鳴りノック＋広帯域裂断バースト＋重低域ボディ衝撃）
    const breakIdx = Math.round(breakAt * sr);
    const ripSpanSec = (0.012 + (1 - hardness) * 0.026) * (0.75 + size * 0.3);
    const ripNorm = 0.72 / Math.sqrt(Math.max(4, spec.ripCount * 0.38));

    for (let r = 0; r < spec.ripCount; r++) {
      const rOff = r === 0 ? 0 : Math.pow(rng.nextFloat(), 1.35) * ripSpanSec;
      const rIdx = breakIdx + Math.round(rOff * sr);
      if (rIdx >= total - 12) continue;
      const rAmp = (r === 0 ? 1.35 : 0.42 + rng.nextFloat() * 0.72) * ripNorm;
      const [pL, pR] = panGains(rng.nextBipolar() * spread * 0.5);

      const fSnap = clamp(
        spec.crackFreqLo * Math.pow(spec.crackFreqHi / spec.crackFreqLo, rng.nextFloat()) * sizePitch,
        220,
        nyquist,
      );
      const sTau = (0.0014 + rng.nextFloat() * 0.0045) * (1.3 - hardness * 0.45);
      stampBroadbandCrack(rIdx, fSnap, spec.crackQ * 0.95, sTau, rAmp, spec.crystalRing * 0.7, pL, pR, ruptureTarget, effRupture);
    }

    // 主破断の無音程板鳴り／岩塊破壊バースト（低 Q 2 帯域フィルタノイズ衝撃＋裂断サワつき）
    const burstLen = Math.min(total - breakIdx, Math.round(spec.ripDurSec * 4.5 * (0.75 + size * 0.35) * sr));
    if (breakIdx < total && burstLen > 16) {
      const lpThud = new ZdfSvf();
      const bpPlank1 = new ZdfSvf();
      const bpPlank2 = new ZdfSvf();
      const bpRipL = new ZdfSvf();
      const bpRipR = new ZdfSvf();

      lpThud.setParams("lowpass", clamp(spec.bodyThudHz * sizePitch * 1.45, 70, 520), 0.75, 0, sr);
      bpPlank1.setParams("bandpass", clamp(spec.plankLoHz * sizePitch, 110, 1200), 1.35, 0, sr);
      bpPlank2.setParams("bandpass", clamp(spec.plankMidHz * sizePitch, 320, 4200), 1.45, 0, sr);
      bpRipL.setParams("bandpass", clamp((spec.ripBandLo + spec.ripBandHi) * 0.5 * sizePitch, 400, nyquist), 0.72, 0, sr);
      bpRipR.setParams("bandpass", clamp((spec.ripBandLo + spec.ripBandHi) * 0.54 * sizePitch, 400, nyquist), 0.72, 0, sr);

      const thudTau = Math.max(40, 0.024 * size * sr);
      const plankTau = Math.max(32, 0.018 * (1.2 - hardness * 0.35) * size * sr);
      const ripTau = Math.max(48, spec.ripDurSec * (1.25 - hardness * 0.3) * sr);
      let ripMod = 0.8;

      for (let k = 0; k < burstLen; k++) {
        const n1 = rng.nextBipolar();
        const n2 = rng.nextBipolar();
        const rModNext = rng.nextFloat();
        if (effRupture <= 0) continue;
        const atk = k < 6 ? (k + 1) / 6 : 1;
        const nL = n1;
        const nR = n1 * (1 - spread * 0.65) + n2 * (spread * 0.65);

        const thud = lpThud.processSample(n1 * 2.5) * atk * Math.exp(-k / thudTau) * (0.58 + size * 0.24);
        const plank = (bpPlank1.processSample(n1 * 2.0) * 0.85 + bpPlank2.processSample(n1 * 1.7) * 0.62) *
          atk * Math.exp(-k / plankTau) * 0.72;

        ripMod += (0.25 + rModNext * 1.25 - ripMod) * 0.08;
        const ripEnv = atk * Math.exp(-k / ripTau) * ripMod * 0.52;
        const ripL = bpRipL.processSample(nL) * ripEnv;
        const ripR = bpRipR.processSample(nR) * ripEnv;

        const idx = breakIdx + k;
        if (effRupture === 1) {
          ruptureTarget.left[idx] = ruptureTarget.left[idx]! + thud + plank + ripL;
          ruptureTarget.right[idx] = ruptureTarget.right[idx]! + thud + plank + ripR;
        } else {
          ruptureTarget.left[idx] = ruptureTarget.left[idx]! + (thud + plank + ripL) * effRupture;
          ruptureTarget.right[idx] = ruptureTarget.right[idx]! + (thud + plank + ripR) * effRupture;
        }
      }
    }

    // 主破断ステージへの物理曲げ波分散（dispersion > 0 のときのみ適用、既定 0 は完全素通し）
    if (useDispersion) {
      let dispMat: DispersionMaterial = "ice_sheet";
      let dispDist = clamp(0.6 + size * 1.5 * dispersion, 0.25, 8);
      let dispThick = clamp(0.7 + size * 0.35, 0.3, 2.5);
      let dispLow = 95;
      let dispDamp = 0.45;
      let dispRefl = 0.10 * dispersion;
      if (material === "ice_crack") {
        dispMat = "ice_sheet";
        dispDist = clamp(1.3 + size * 3.1 * dispersion, 0.5, 14);
        dispThick = clamp(0.65 + (1 - hardness) * 0.55 + size * 0.32, 0.35, 2.4);
        dispLow = 85;
        dispDamp = 0.24;
        dispRefl = 0.18 * dispersion;
      } else if (material === "glass_shatter") {
        dispMat = "glass_pane";
        dispDist = clamp(1.0 + size * 2.2 * dispersion, 0.4, 10);
        dispThick = clamp(0.55 + size * 0.28, 0.3, 2.0);
        dispLow = 135;
        dispDamp = 0.12;
        dispRefl = 0.14 * dispersion;
      } else if (material === "metal_tear") {
        dispMat = "metal_plate";
        dispDist = clamp(1.5 + size * 2.8 * dispersion, 0.5, 12);
        dispThick = clamp(0.6 + size * 0.35, 0.3, 2.2);
        dispLow = 72;
        dispDamp = 0.16;
        dispRefl = 0.22 * dispersion;
      }
      const dispersed = applyFlexuralDispersion(
        ruptureTarget,
        sr,
        {
          material: dispMat,
          distance: dispDist,
          thickness: dispThick,
          lowCutoff: dispLow,
          damping: dispDamp,
          reflections: dispRefl,
          spread: spread * 0.85,
          seed: seed + 17,
        },
        clamp(0.25 + dispersion * 0.75, 0, 1),
      );
      for (let i = 0; i < total; i++) {
        out.left[i] = out.left[i]! + dispersed.left[i]!;
        out.right[i] = out.right[i]! + dispersed.right[i]!;
      }
    }

    // Stage 3: 大小破片の飛び散り＆重力バウンス着地（完全無音程の乾いた板／石クラック）
    const remSec = Math.max(0.08, ctx.duration - breakAt);
    const hasCustomSpan = spanSec > 1e-4;
    const effSpanSec = hasCustomSpan ? Math.min(spanSec, remSec) : Math.min(0.46, remSec * 0.68);
    const decaySpanSec = hasCustomSpan ? Math.max(0.04, effSpanSec) : Math.max(0.08, Math.min(0.6, remSec));
    const maxDebrisIdx = hasCustomSpan ? Math.min(total - 10, breakIdx + Math.round(effSpanSec * sr)) : total - 10;
    const bounceTimeScale = hasCustomSpan ? clamp(effSpanSec / 0.42, 0.25, 1.35) : 1.0;
    const dCount = Math.round(spec.debrisCount * debrisAmt);
    const dNorm = 0.56 / Math.sqrt(Math.max(8, dCount * 0.34));

    for (let d = 0; d < dCount; d++) {
      const firstDropSec = hasCustomSpan
        ? Math.min(effSpanSec * 0.78, 0.012 + Math.pow(rng.nextFloat(), 1.5) * Math.max(0.01, effSpanSec * 0.72))
        : 0.016 + Math.pow(rng.nextFloat(), 1.5) * effSpanSec;
      let bt = breakIdx + Math.round(firstDropSec * sr);
      // べき乗則の破片サイズ：少数の大きい塊（低いドサ・ゴトッ）＋多数の小木片・小石（高いカッ・パチッ）
      const chunkFactor = rng.nextFloat();
      const isLarge = chunkFactor < 0.22;
      let ba = dNorm * (isLarge ? 0.8 + rng.nextFloat() * 0.65 : 0.28 + Math.pow(rng.nextFloat(), 1.5) * 0.72);
      const df = clamp(
        isLarge
          ? spec.debrisFreqLo * (0.85 + rng.nextFloat() * 1.35) * sizePitch
          : spec.debrisFreqLo * Math.pow(spec.debrisFreqHi / spec.debrisFreqLo, 0.25 + rng.nextFloat() * 0.75) * sizePitch,
        160,
        nyquist,
      );
      const dTau = clamp(
        (isLarge ? spec.debrisTauMs * 1.6 : spec.debrisTauMs * (0.35 + rng.nextFloat() * 0.95)) * 0.001,
        0.0004,
        0.016,
      );
      const [dpL, dpR] = panGains(rng.nextBipolar() * spread);
      const bounces = isLarge ? 2 + (rng.nextU32() % 3) : 1 + (rng.nextU32() % 4);

      for (let b = 0; b < bounces; b++) {
        if (bt >= maxDebrisIdx) break;
        const bf = clamp(df * (1 + b * 0.06), 160, nyquist);
        const relSec = Math.max(0, (bt - breakIdx) / sr);
        const decayGain = ampDecay > 1e-4 ? dbToGain(-ampDecay * clamp(relSec / decaySpanSec, 0, 1)) : 1.0;
        stampBroadbandCrack(
          bt,
          bf,
          isLarge ? spec.crackQ * 0.85 : spec.crackQ * 1.05,
          dTau * Math.pow(0.78, b),
          ba * decayGain,
          spec.crystalRing * 0.6,
          dpL,
          dpR,
          out,
          effDebris,
        );
        bt += Math.round((0.02 + rng.nextFloat() * 0.052) * bounceTimeScale * Math.pow(0.66, b) * sr);
        ba *= 0.54;
      }
    }

    // Stage 4: 破断後の微細砂塵・木屑・瓦礫の滑り落ち着きノイズ（生々しさの要）
    if (effDust > 0 && debrisAmt > 0.05 && spec.gritDustAmp > 0.01) {
      const dustStart = breakIdx + Math.round(0.012 * sr);
      const rawDustSec = Math.min(0.65, remSec * 0.85);
      const dustSec = hasCustomSpan ? Math.min(rawDustSec, Math.max(0.05, effSpanSec * 1.15)) : rawDustSec;
      const dustLen = Math.min(total - dustStart, Math.round(dustSec * sr));
      if (dustStart < total && dustLen > 32) {
        const bpDustL = new ZdfSvf();
        const bpDustR = new ZdfSvf();
        const hpGritL = new ZdfSvf();
        const hpGritR = new ZdfSvf();
        bpDustL.setParams("bandpass", clamp(spec.ripBandLo * 1.55 * sizePitch, 400, nyquist), 0.72, 0, sr);
        bpDustR.setParams("bandpass", clamp(spec.ripBandLo * 1.72 * sizePitch, 400, nyquist), 0.72, 0, sr);
        hpGritL.setParams("bandpass", clamp(spec.crackFreqHi * 0.78, 1800, nyquist), 0.65, 0, sr);
        hpGritR.setParams("bandpass", clamp(spec.crackFreqHi * 0.84, 1800, nyquist), 0.65, 0, sr);

        let gMod = 0.5;
        const dTauSamp = Math.max(64, dustLen * 0.34);
        for (let k = 0; k < dustLen; k++) {
          const atk = k < 48 ? k / 48 : 1;
          const tail = Math.exp(-k / dTauSamp);
          gMod += (0.15 + Math.pow(rng.nextFloat(), 1.6) * 1.5 - gMod) * 0.065;
          const n1 = rng.nextBipolar();
          const n2 = rng.nextBipolar();
          const nL = n1;
          const nR = n1 * (1 - spread * 0.78) + n2 * (spread * 0.78);
          // 極微小な砂粒・木屑のパチパチをノイズ内へ混ぜる
          const microSpike = rng.nextFloat() < 0.025 * debrisAmt ? rng.nextBipolar() * 2.4 : 0;
          const eL = (bpDustL.processSample(nL) * 0.75 + hpGritL.processSample(nL + microSpike) * 0.65);
          const eR = (bpDustR.processSample(nR) * 0.75 + hpGritR.processSample(nR + microSpike) * 0.65);
          const env = atk * tail * gMod * spec.gritDustAmp * clamp(debrisAmt, 0, 1.2) * 0.28 * effDust;
          const idx = dustStart + k;
          out.left[idx] = out.left[idx]! + eL * env;
          out.right[idx] = out.right[idx]! + eR * env;
        }
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const clickFade = Math.min(total, 16);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const startRamp = i < clickFade ? i / clickFade : 1;
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.05) * g * startRamp;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.05) * g * startRamp;
    }

    return out;
  },
});
