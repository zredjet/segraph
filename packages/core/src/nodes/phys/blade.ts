// phys.blade — 剣戟・抜刀・鍔迫り合い・刃擦れ・斬撃ウィップを物理合成する脱電子音・高アタック刃物＆金属接触エンジン。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface BladeSpec {
  // 7 組の非調和ベース比（各ベースに近接デチューン相棒を持たせ計 14 密結合モードで生々しい鋼うなりを形成）
  readonly ratios: readonly number[];
  readonly modeWeights: readonly number[];
  readonly shockMs: number;
  readonly shockLevel: number;
  readonly chatterOffsetsMs: readonly number[];
  readonly modeMixLevel: number;
  readonly bendCents: number; // 強打直後の非線形たわみピッチ上振れ量
  readonly scrapeLevel: number;
  readonly slideDir: number; // +1 = 抜刀上昇, -1 = 斬撃/激突下降, 0 = 押し擦り揺らぎ
  readonly slideSpan: number;
  readonly whooshLevel: number;
  readonly whooshLoHz: number;
  readonly whooshHiHz: number;
  readonly guardBodyHz: number;
  readonly guardLevel: number;
  readonly shimmerHz: number;
  readonly sparkRate: number;
  readonly decayScale: number;
}

const BLADE_SPECS: Readonly<Record<string, BladeSpec>> = {
  katana_draw: {
    ratios: [1.0, 1.54, 2.31, 3.24, 4.48, 5.92, 7.85],
    modeWeights: [0.68, 0.92, 1.0, 0.9, 0.72, 0.48, 0.28],
    shockMs: 9.0,
    shockLevel: 0.78,
    chatterOffsetsMs: [0, 19],
    modeMixLevel: 0.88,
    bendCents: 0.018,
    scrapeLevel: 1.25,
    slideDir: 1,
    slideSpan: 0.46,
    whooshLevel: 0.72,
    whooshLoHz: 420,
    whooshHiHz: 3100,
    guardBodyHz: 330,
    guardLevel: 0.85,
    shimmerHz: 6.4,
    sparkRate: 46,
    decayScale: 0.92,
  },
  steel_clash: {
    ratios: [1.0, 1.46, 2.14, 2.94, 4.08, 5.42, 7.25],
    modeWeights: [0.92, 1.0, 0.96, 0.84, 0.66, 0.44, 0.24],
    shockMs: 11.5,
    shockLevel: 1.75,
    chatterOffsetsMs: [0, 3.4, 8.2],
    modeMixLevel: 0.78,
    bendCents: 0.036,
    scrapeLevel: 0.68,
    slideDir: -1,
    slideSpan: 0.2,
    whooshLevel: 0.42,
    whooshLoHz: 260,
    whooshHiHz: 2300,
    guardBodyHz: 275,
    guardLevel: 1.38,
    shimmerHz: 8.6,
    sparkRate: 68,
    decayScale: 0.78,
  },
  parry_ring: {
    ratios: [1.0, 1.62, 2.44, 3.38, 4.72, 6.28, 8.4],
    modeWeights: [0.76, 0.94, 1.0, 0.88, 0.7, 0.48, 0.26],
    shockMs: 9.5,
    shockLevel: 1.55,
    chatterOffsetsMs: [0, 4.1, 9.6],
    modeMixLevel: 0.92,
    bendCents: 0.032,
    scrapeLevel: 0.48,
    slideDir: 1,
    slideSpan: 0.16,
    whooshLevel: 0.36,
    whooshLoHz: 350,
    whooshHiHz: 3200,
    guardBodyHz: 360,
    guardLevel: 0.95,
    shimmerHz: 9.8,
    sparkRate: 52,
    decayScale: 1.02,
  },
  dagger_slice: {
    ratios: [1.0, 1.72, 2.74, 3.92, 5.42, 7.15, 9.5],
    modeWeights: [0.55, 0.82, 0.92, 0.82, 0.62, 0.4, 0.22],
    shockMs: 6.5,
    shockLevel: 0.68,
    chatterOffsetsMs: [0, 2.8],
    modeMixLevel: 0.56,
    bendCents: 0.022,
    scrapeLevel: 0.36,
    slideDir: -1,
    slideSpan: 0.34,
    whooshLevel: 1.52,
    whooshLoHz: 520,
    whooshHiHz: 4400,
    guardBodyHz: 430,
    guardLevel: 0.52,
    shimmerHz: 11.5,
    sparkRate: 24,
    decayScale: 0.46,
  },
  heavy_cleave: {
    ratios: [1.0, 1.38, 2.06, 2.84, 3.88, 5.12, 6.8],
    modeWeights: [1.0, 0.96, 0.86, 0.72, 0.54, 0.36, 0.18],
    shockMs: 15.0,
    shockLevel: 1.58,
    chatterOffsetsMs: [0, 5.2, 12.4],
    modeMixLevel: 0.72,
    bendCents: 0.042,
    scrapeLevel: 0.54,
    slideDir: -1,
    slideSpan: 0.28,
    whooshLevel: 1.48,
    whooshLoHz: 105,
    whooshHiHz: 1450,
    guardBodyHz: 162,
    guardLevel: 1.55,
    shimmerHz: 4.8,
    sparkRate: 36,
    decayScale: 0.76,
  },
  blade_scrape: {
    ratios: [1.0, 1.56, 2.38, 3.32, 4.64, 6.18, 8.2],
    modeWeights: [0.72, 0.92, 1.0, 0.86, 0.68, 0.46, 0.26],
    shockMs: 8.0,
    shockLevel: 0.62,
    chatterOffsetsMs: [0, 6.0],
    modeMixLevel: 0.7,
    bendCents: 0.015,
    scrapeLevel: 1.58,
    slideDir: 0,
    slideSpan: 0.38,
    whooshLevel: 0.26,
    whooshLoHz: 340,
    whooshHiHz: 2500,
    guardBodyHz: 300,
    guardLevel: 0.82,
    shimmerHz: 7.2,
    sparkRate: 96,
    decayScale: 0.68,
  },
};

export default defineNode({
  type: "phys.blade",
  summary: "広帯域硬鋼激突ショック・3 連チャタリング・非線形たわみ 14 密結合モード・刃擦れ・空力風切りを一体合成する剣戟・抜刀・刃物物理エンジン",
  inputs: {},
  params: {
    model: p.enum({
      values: ["katana_draw", "steel_clash", "parry_ring", "dagger_slice", "heavy_cleave", "blade_scrape"],
      default: "steel_clash",
      doc: "刃物モデル（katana_draw=抜刀, steel_clash=剣戟激突, parry_ring=受け流し弾き, dagger_slice=短剣斬撃, heavy_cleave=大剣一閃, blade_scrape=鍔迫り合い刃擦れ）",
    }),
    intensity: p.number({
      default: 0.95,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "接触圧・振り抜きの勢い（アニメーションで抜刀速度・鍔迫り合い押し込み・連撃を制御）",
    }),
    pitch: p.number({
      default: 820,
      min: 220,
      max: 4200,
      hardMin: 120,
      hardMax: 7200,
      unit: "Hz",
      curve: "exp",
      doc: "鋼ブレードの基本共振周波数（大剣は低く、日本刀・短剣は高い）",
    }),
    edge: p.number({
      default: 0.74,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "刃先の鋭さ・広帯域硬鋼アタック＆高次エッジバイトの強さ",
    }),
    slide: p.number({
      default: 0.56,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1.5,
      animatable: false,
      doc: "刃同士の接触点滑走によるピッチ滑空と擦り摩擦の深さ",
    }),
    whoosh: p.number({
      default: 0.45,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "刃先エッジの渦離脱風切り（シュッ／ヒュン）成分の量",
    }),
    decay: p.number({
      default: 0.78,
      min: 0.08,
      max: 3.5,
      hardMin: 0.04,
      hardMax: 6.0,
      unit: "s",
      animatable: false,
      doc: "鋼ブレード余韻の減衰時間",
    }),
    spread: p.number({
      default: 0.62,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "鋼の回転シマー・モード定位のステレオ広がり",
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
    model: "steel_clash",
    intensity: { keys: [[0, 1.0, "outExpo"], [0.14, 0.38, "outQuad"], [0.52, 0.05]] },
    pitch: 780,
    edge: 0.82,
    slide: 0.62,
    whoosh: 0.38,
    decay: 0.85,
    spread: 0.65,
    seed: 17,
  },
  process(ctx) {
    const modelName = ctx.enum("model");
    const spec = BLADE_SPECS[modelName] ?? BLADE_SPECS.steel_clash!;
    const intStream = ctx.number("intensity");
    const pitchStream = ctx.number("pitch");
    const edge = clamp(ctx.number("edge").first(), 0, 1.5);
    const slide = clamp(ctx.number("slide").first(), 0, 1.5);
    const whooshAmt = clamp(ctx.number("whoosh").first(), 0, 2.0);
    const decaySec = clamp(ctx.number("decay").first(), 0.04, 6.0) * spec.decayScale;
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.42;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 0xb1ade009));
    const tau = Math.PI * 2;

    // 7 ベース比 × 2 近接うなりペア = 14 密結合モード（単純正弦波の電子音感を排除し実鍛造鋼の粗いうなりを形成）
    const numModes = spec.ratios.length * 2;
    const y1L = new Float64Array(numModes);
    const y2L = new Float64Array(numModes);
    const y1R = new Float64Array(numModes);
    const y2R = new Float64Array(numModes);
    const c1L = new Float64Array(numModes);
    const c2L = new Float64Array(numModes);
    const c1R = new Float64Array(numModes);
    const c2R = new Float64Array(numModes);
    const b0Arr = new Float64Array(numModes);

    const modeRatioArr = new Float64Array(numModes);
    const modeWeightArr = new Float64Array(numModes);
    const modeStereoDetune = new Float64Array(numModes);
    const modePanL = new Float64Array(numModes);
    const modePanR = new Float64Array(numModes);
    const modeRotPhase = new Float64Array(numModes);

    for (let k = 0; k < spec.ratios.length; k++) {
      const baseR = spec.ratios[k]! * (1 + rng.nextBipolar() * 0.028);
      // ペア 0（主モード）とペア 1（わずかにデチューンした粗い副モード：リアル鍛造鋼の不均一さ）
      const twinOffset = 1 + (0.0085 + rng.nextFloat() * 0.017) * (k % 2 === 0 ? 1 : -1);
      for (let pair = 0; pair < 2; pair++) {
        const m = k * 2 + pair;
        modeRatioArr[m] = pair === 0 ? baseR : baseR * twinOffset;
        modeWeightArr[m] = spec.modeWeights[k]! * (pair === 0 ? 1.0 : 0.76);
        modeStereoDetune[m] = 1 + (m % 2 === 0 ? 1 : -1) * (0.004 + rng.nextFloat() * 0.009) * spread;
        const pan = ((m % 2 === 0 ? -1 : 1) * (0.14 + (k / spec.ratios.length) * 0.44)) * spread;
        const [pL, pR] = panGains(pan);
        modePanL[m] = pL;
        modePanR[m] = pR;
        modeRotPhase[m] = rng.nextFloat() * tau;
      }
    }

    // 広帯域硬鋼激突ショック専用フィルタ（電子音感のない爆裂金属クラッシュアタックの核）
    const anvilLoBp = new ZdfSvf();
    const anvilMidBp = new ZdfSvf();
    const anvilHiBp = new ZdfSvf();
    anvilLoBp.setParams("bandpass", clamp(spec.guardBodyHz * 1.15, 120, 620), 1.05, 0, sr);
    anvilMidBp.setParams("bandpass", 1750, 0.95, 0, sr);
    anvilHiBp.setParams("bandpass", 4900, 1.1, 0, sr);

    // 鍔・柄の低中域金属ボディ共鳴（センター重心を支えモノラル耐性を高める）
    const guardBp1 = new ZdfSvf();
    const guardBp2 = new ZdfSvf();
    guardBp1.setParams("bandpass", clamp(spec.guardBodyHz, 85, 1200), 3.6, 0, sr);
    guardBp2.setParams("bandpass", clamp(spec.guardBodyHz * 2.15, 170, 2600), 4.8, 0, sr);

    // 刃擦れスティックスリップ（広帯域金属グリット＋高域バイト）
    const scrapeBp1 = new ZdfSvf();
    const scrapeBp2 = new ZdfSvf();
    const sparkBp = new ZdfSvf();
    sparkBp.setParams("bandpass", 4400, 1.25, 0, sr);

    // 空力ブレード風切り（ダイポール圧力うねり＋エッジ渦離脱ウィップ）
    const airLowLp = new ZdfSvf();
    const vortexBp = new ZdfSvf();
    const vortexBpR = new ZdfSvf();
    airLowLp.setParams("lowpass", clamp(spec.whooshLoHz * 0.65, 90, 480), 0.9, 0, sr);

    const dcL = new DcBlocker(sr, 24);
    const dcR = new DcBlocker(sr, 24);

    const shockSamples = Math.max(32, Math.round((spec.shockMs * 0.001) * sr));
    const shockTau = Math.max(10, shockSamples * 0.34);
    const chatterIndices = spec.chatterOffsetsMs.map((ms) =>
      Math.round((ms * 0.001) * sr * (ms === 0 ? 1 : 0.88 + rng.nextFloat() * 0.24)),
    );

    let slipPhase = 0;
    let slipVel = 0;
    let sparkEnv = 0;
    let sparkPan = 0;
    let prevInt = 0;
    let reHitTimer = 0;
    let reHitAmp = 0;
    let bendEnv = 1.0;
    let airNoiseL = 0;
    let airNoiseR = 0;
    let slideProgress = 0;
    const updateStride = 16;

    for (let i = 0; i < total; i++) {
      const t = i / sr;
      const u = total > 1 ? i / (total - 1) : 0;
      const inten = clamp(intStream.at(i), 0, 2.0);
      const basePitch = clamp(pitchStream.at(i), 120, nyquist * 0.4);
      const g = dbToGain(gainStream.at(i));

      // アニメーション急上昇（連撃・弾き返し）を検知し、その場でも爆裂アタック＋たわみベンドを再発火！
      const dInt = Math.max(0, inten - prevInt) * sr * 0.012;
      prevInt = inten;
      if (dInt > 0.12 && reHitTimer <= 0) {
        reHitTimer = shockSamples;
        reHitAmp = clamp(dInt * 1.1, 0.55, 1.35);
        bendEnv = Math.min(1.2, bendEnv + 0.85);
      }
      bendEnv *= Math.exp(-1 / (sr * 0.032));

      slideProgress = clamp(slideProgress + (inten * 0.95) / Math.max(sr * 0.14, total * 0.62), 0, 1);
      const slideShift =
        spec.slideDir > 0
          ? 1 - spec.slideSpan * 0.35 + slideProgress * spec.slideSpan
          : spec.slideDir < 0
            ? 1 + spec.slideSpan * 0.25 - slideProgress * spec.slideSpan
            : 1 + Math.sin(u * tau * 1.5 + 0.4) * spec.slideSpan * 0.4;
      // 強打直後の非線形鋼たわみピッチ上振れ（電子音的な固定サイン感を根絶）
      const nlBend = 1 + spec.bendCents * bendEnv;
      const pitchMul = (1 + (slideShift - 1) * slide) * nlBend;

      if (i % updateStride === 0) {
        for (let m = 0; m < numModes; m++) {
          const k = m >> 1;
          const fBase = basePitch * modeRatioArr[m]! * pitchMul;
          const fL = clamp(fBase, 90, nyquist);
          const fR = clamp(fBase * modeStereoDetune[m]!, 90, nyquist);
          // 鍛造鋼らしい締まった自然減衰（副ペアはやや速く減衰させ生々しい倍音遷移を作る）
          const pairScale = m % 2 === 0 ? 1.0 : 0.68;
          const modeRt60 = clamp((decaySec * pairScale) / (1 + k * (0.62 - edge * 0.14)), 0.035, 3.8);
          const r = Math.exp(-6.907755 / (modeRt60 * sr));
          const wL = (tau * fL) / sr;
          const wR = (tau * fR) / sr;
          c1L[m] = 2 * r * Math.cos(wL);
          c2L[m] = r * r;
          c1R[m] = 2 * r * Math.cos(wR);
          c2R[m] = r * r;
          b0Arr[m] = (1 - r) * 2.1 * Math.sin(wL) * (0.52 + 0.48 * clamp(1400 / Math.max(380, fL), 0.32, 1.3));
        }

        const scrapeHz = clamp(basePitch * (1.75 + edge * 1.1) * pitchMul, 420, 6200);
        scrapeBp1.setParams("bandpass", scrapeHz, 1.45 + edge * 0.8, 0, sr);
        scrapeBp2.setParams("bandpass", clamp(scrapeHz * 2.35, 900, 9600), 1.65, 0, sr);

        const vortexEnv = Math.sin(Math.min(1, u * 1.45) * Math.PI);
        const vortexHz = clamp(
          spec.whooshLoHz + (spec.whooshHiHz - spec.whooshLoHz) * Math.pow(clamp(inten * 0.72 + vortexEnv * 0.42, 0, 1), 1.3),
          140,
          5600,
        );
        const vQ = modelName === "dagger_slice" ? 2.4 : modelName === "heavy_cleave" ? 1.35 : 1.8;
        vortexBp.setParams("bandpass", vortexHz, vQ, 0, sr);
        vortexBpR.setParams("bandpass", clamp(vortexHz * 1.07, 150, 5800), vQ, 0, sr);
      }

      const rawN1 = rng.nextBipolar();
      const rawN2 = rng.nextBipolar();

      // 1) 広帯域硬鋼激突ショック＆3 連マイクロチャタリング（刃と刃が噛み合う爆裂アタック）
      let shockExc = 0;
      for (let c = 0; c < chatterIndices.length; c++) {
        const dt = i - chatterIndices[c]!;
        if (dt >= 0 && dt < shockSamples) {
          const ramp = dt < 8 ? dt / 8 : 1;
          const cWeight = c === 0 ? 1.0 : c === 1 ? 0.64 : 0.42;
          // 硬質クリックパルス＋非対称ノイズ衝撃で金属の硬い衝突瞬間をダイレクトに刻む
          const impulse = dt < 16 ? (1 - dt / 16) * (c % 2 === 0 ? 1 : -0.85) * 0.72 : 0;
          shockExc += (rawN1 * 0.85 + impulse) * ramp * Math.exp(-dt / (shockTau * (c === 0 ? 1.0 : 0.65))) * cWeight;
        }
      }
      if (reHitTimer > 0) {
        const dt = shockSamples - reHitTimer;
        const ramp = dt < 8 ? dt / 8 : 1;
        const impulse = dt < 14 ? (1 - dt / 14) * 0.68 : 0;
        shockExc += (rawN2 * 0.85 + impulse) * ramp * Math.exp(-dt / (shockTau * 0.85)) * reHitAmp;
        reHitTimer--;
      }
      // intensity === 0 の無音・待機区間では初期ショックを完全抑制し、バリアント切替・遅延発火時の誤スパイクを防ぐ（Wave 22）
      const intenGate = inten <= 1e-4 ? 0 : inten < 0.01 ? (inten - 1e-4) / (0.01 - 1e-4) : 1;
      shockExc *= spec.shockLevel * (0.58 + inten * 0.62) * intenGate;

      // ダイレクト広帯域硬鋼アタック音（モード共振器を通さず直接ミックスし、圧倒的な硬さ・生々しさを与える）
      const anvilLo = anvilLoBp.processSample(shockExc) * 1.35;
      const anvilMid = anvilMidBp.processSample(shockExc) * (1.55 + edge * 0.65);
      const anvilHi = anvilHiBp.processSample(shockExc * (0.7 + rawN2 * 0.3)) * (1.25 + edge * 0.95);
      const directShock = Math.tanh((anvilLo + anvilMid + anvilHi) * 1.45) * 0.95;

      // 2) 非線形スティックスリップ刃擦れ（鋸歯状エッジ摩擦＋広帯域金属グリット）
      const scrapeActive =
        modelName === "katana_draw"
          ? Math.exp(-Math.pow((t - 0.14) / 0.14, 2))
          : modelName === "blade_scrape"
            ? clamp(inten, 0, 1.5)
            : Math.exp(-t / Math.max(0.06, decaySec * 0.26)) * clamp(inten, 0, 1.5);
      const slipRate = clamp(basePitch * (0.28 + slide * 0.48) * (0.65 + inten * 0.55), 80, 2600);
      slipPhase += (slipRate * (1 + rawN2 * 0.42)) / sr;
      if (slipPhase >= 1) {
        slipPhase -= Math.floor(slipPhase);
        slipVel = 0.72 + rng.nextFloat() * 0.58;
      }
      slipVel *= 0.9;
      const stickSlip = ((slipPhase * 2 - 1) * 0.36 + rawN1 * 0.64) * (0.42 + slipVel * 0.92);
      const scrapeRaw = scrapeBp1.processSample(stickSlip) * 1.15 + scrapeBp2.processSample(stickSlip) * (0.62 + edge * 0.55);
      const scrapeSignal = scrapeRaw * scrapeActive * spec.scrapeLevel * (0.4 + slide * 0.78);

      // 微細火花マイクロバースト（接触・強擦過中のみ発火。intensity=0 時は初期ショック窓でも抑止）
      const sparkGate = scrapeActive > 0.22 || (i < shockSamples * 2 && inten > 1e-4) || reHitTimer > 0;
      const sparkProb = sparkGate
        ? (spec.sparkRate * (0.2 + edge * 0.85) * clamp(scrapeActive + (i < shockSamples * 2 ? 1.1 : 0), 0, 1.6)) / sr
        : 0;
      if (sparkProb > 0 && rng.nextFloat() < sparkProb) {
        sparkEnv = Math.min(0.7, sparkEnv + (0.22 + rng.nextFloat() * 0.32) * edge);
        sparkPan = rng.nextBipolar() * spread * 0.65;
      }
      sparkEnv *= Math.exp(-1 / (sr * 0.002));
      const sparkRaw = sparkBp.processSample(rawN2) * sparkEnv * 0.18;
      const [spL, spR] = panGains(sparkPan);

      // 3) 14 密結合鍛造鋼モード（微細粗さ変調＋回転シマーで電子音感を払拭）
      const modalExc = Math.tanh(shockExc * 0.85) * 18.0 + scrapeSignal * 5.2 + sparkRaw * 1.2;
      const gritMod = 1 + rawN1 * 0.08 * clamp(scrapeActive + bendEnv * 0.8, 0, 1);
      let steelL = 0;
      let steelR = 0;
      for (let m = 0; m < numModes; m++) {
        const inp = modalExc * b0Arr[m]!;
        const vL = c1L[m]! * y1L[m]! - c2L[m]! * y2L[m]! + inp;
        y2L[m] = y1L[m]!;
        y1L[m] = vL;
        const vR = c1R[m]! * y1R[m]! - c2R[m]! * y2R[m]! + inp;
        y2R[m] = y1R[m]!;
        y1R[m] = vR;

        const w = modeWeightArr[m]! * (m >= 8 ? 0.38 + edge * 0.56 : 1.0);
        const shimmer = 1 + Math.sin(t * spec.shimmerHz * tau + modeRotPhase[m]!) * 0.22 * spread;
        const invShimmer = 2 - shimmer;
        steelL += (vL * modePanL[m]! * shimmer + vR * modePanR[m]! * 0.24) * w * 0.26;
        steelR += (vR * modePanR[m]! * invShimmer + vL * modePanL[m]! * 0.24) * w * 0.26;
      }
      steelL *= spec.modeMixLevel * gritMod;
      steelR *= spec.modeMixLevel * gritMod;

      // 4) 鍔・柄・ブレード根元の低中域ボディ（センター芯）
      const guardExc = shockExc * 2.2 + scrapeSignal * 0.32;
      const guardBody = (guardBp1.processSample(guardExc) * 1.28 + guardBp2.processSample(guardExc) * 0.82) * spec.guardLevel;

      // 5) 空力ブレード風切り（低域ダイポール大気変位＋刃先エッジ渦離脱ウィップ）
      airNoiseL = airNoiseL * 0.65 + rawN1 * 0.35;
      airNoiseR = airNoiseR * 0.65 + rawN2 * 0.35;
      const whooshProfile =
        modelName === "katana_draw"
          ? Math.exp(-Math.pow((t - 0.2) / 0.14, 2))
          : Math.exp(-Math.pow((t - 0.055) / Math.max(0.048, decaySec * 0.24), 2));
      const wGain = whooshAmt * spec.whooshLevel * clamp(inten, 0, 1.5) * whooshProfile;
      const airPressure = airLowLp.processSample((airNoiseL + airNoiseR) * 0.5) * 1.65;
      const vL = vortexBp.processSample(airNoiseL) * 1.35;
      const vR = vortexBpR.processSample(airNoiseR) * 1.35;
      const wMid = (vL + vR) * 0.5;
      const wSide = (vL - vR) * 0.5 * spread;
      const whooshL = (airPressure + wMid + wSide) * wGain;
      const whooshR = (airPressure + wMid - wSide) * wGain;

      const startRamp = i < 12 ? i / 12 : 1;
      const mixL = (directShock * 1.35 + steelL * 1.65 + guardBody * 0.85 + scrapeSignal * 0.62 + sparkRaw * spL + whooshL) * startRamp;
      const mixR = (directShock * 1.35 + steelR * 1.65 + guardBody * 0.85 + scrapeSignal * 0.62 + sparkRaw * spR + whooshR) * startRamp;

      out.left[i] = dcL.processSample(Math.tanh(mixL * 1.18)) * g;
      out.right[i] = dcR.processSample(Math.tanh(mixR * 1.18)) * g;
    }

    return out;
  },
});
