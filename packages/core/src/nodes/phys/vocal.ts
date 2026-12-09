// phys.vocal — 声帯・仮声帯グロウル・動的フォルマント声道による発声物理モデル（モンスター咆哮・獣・幽霊の囁き・鳥獣・虫鳴き用）。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface VocalCharacterSpec {
  // vowel=0 (閉じ) → vowel=0.5 (開き/咆哮) → vowel=1 (鋭い叫び) の 4 フォルマント周波数
  readonly fLow: readonly [number, number, number, number];
  readonly fMid: readonly [number, number, number, number];
  readonly fHigh: readonly [number, number, number, number];
  readonly q: readonly [number, number, number, number];
  readonly amps: readonly [number, number, number, number];
  readonly voiceWeight: number;
  readonly breathBias: number;
  readonly glottalSharp: number;
}

const CHARACTER_SPECS: Readonly<Record<string, VocalCharacterSpec>> = {
  monster: {
    fLow: [240, 620, 1450, 2350],
    fMid: [540, 1020, 2050, 2900],
    fHigh: [720, 1580, 2550, 3450],
    q: [5.5, 7.0, 9.0, 10.5],
    amps: [1.0, 0.85, 0.55, 0.35],
    voiceWeight: 1.0,
    breathBias: 0.25,
    glottalSharp: 2.2,
  },
  beast: {
    fLow: [340, 860, 1850, 2850],
    fMid: [680, 1320, 2450, 3350],
    fHigh: [880, 2100, 3050, 4100],
    q: [6.0, 7.5, 9.5, 11.0],
    amps: [1.0, 0.9, 0.6, 0.38],
    voiceWeight: 1.0,
    breathBias: 0.2,
    glottalSharp: 2.6,
  },
  human: {
    fLow: [310, 870, 2240, 3250],   // u/o
    fMid: [730, 1090, 2440, 3400],  // a
    fHigh: [290, 2290, 3010, 3850], // i/e
    q: [7.5, 9.5, 12.0, 14.0],
    amps: [1.0, 0.78, 0.48, 0.28],
    voiceWeight: 1.0,
    breathBias: 0.1,
    glottalSharp: 1.8,
  },
  ghost: {
    fLow: [360, 920, 2100, 3400],
    fMid: [640, 1420, 2650, 3900],
    fHigh: [420, 2350, 3350, 4600],
    q: [9.0, 11.5, 14.0, 16.0],
    amps: [0.85, 1.0, 0.72, 0.48],
    voiceWeight: 0.32,
    breathBias: 0.88,
    glottalSharp: 1.3,
  },
  bird: {
    fLow: [920, 2100, 3400, 4800],
    fMid: [1350, 2750, 4200, 5800],
    fHigh: [1850, 3550, 5200, 6900],
    q: [10.0, 12.0, 14.0, 15.0],
    amps: [1.0, 0.8, 0.5, 0.3],
    voiceWeight: 1.0,
    breathBias: 0.12,
    glottalSharp: 1.6,
  },
  insect: {
    fLow: [1200, 2650, 4400, 6400],
    fMid: [1650, 3400, 5400, 7600],
    fHigh: [2200, 4450, 6800, 9200],
    q: [12.0, 14.0, 16.0, 18.0],
    amps: [0.75, 1.0, 0.85, 0.65],
    voiceWeight: 0.9,
    breathBias: 0.28,
    glottalSharp: 3.1,
  },
};

function lerp3(a: number, b: number, c: number, u: number): number {
  const t = clamp(u, 0, 1);
  return t < 0.5 ? a + (b - a) * (t * 2) : b + (c - b) * ((t - 0.5) * 2);
}

export default defineNode({
  type: "phys.vocal",
  summary: "声帯パルス・仮声帯グロウル・気息ノイズ・動的フォルマント声道による発声物理モデル（モンスター咆哮・獣・幽霊・鳥虫用）",
  inputs: {},
  params: {
    character: p.enum({
      values: ["monster", "beast", "human", "ghost", "bird", "insect"],
      default: "monster",
      doc: "発声体キャラクター（monster=巨大怪獣, beast=獣の唸り, human=人声母音, ghost=幽霊の囁き, bird=鳥の鳴き声, insect=甲虫/異星虫）",
    }),
    pitch: p.number({
      default: 105,
      min: 30,
      max: 2800,
      hardMin: 20,
      hardMax: 6000,
      unit: "Hz",
      curve: "exp",
      doc: "声帯の基本周波数（アニメーションで咆哮のうねりや鳴き声の抑揚を描く）",
    }),
    vowel: p.number({
      default: 0.42,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "口開き・母音モーフ（0=閉じ/う〜お, 0.5=開き/あ〜咆哮, 1=鋭い叫び/い〜え）",
    }),
    throat: p.number({
      default: 1.0,
      min: 0.4,
      max: 2.2,
      hardMin: 0.25,
      hardMax: 3.5,
      animatable: false,
      doc: "声道サイズ（大きいほど巨大で低いフォルマント、小さいほど小動物・高音寄り）",
    }),
    growl: p.number({
      default: 0.55,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "仮声帯の粗いうなり・嗄れ変調の強さ",
    }),
    growlRate: p.number({
      default: 30,
      min: 8,
      max: 120,
      hardMin: 4,
      hardMax: 240,
      unit: "Hz",
      curve: "exp",
      doc: "グロウルうなりの脈動周波数",
    }),
    breath: p.number({
      default: 0.25,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "気息・息漏れノイズの比率（上げるほど嘶きや囁きになる）",
    }),
    bifurcation: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "仮声帯の非線形周期倍化・カオス分岐（ライオン・熊・恐竜級の胸を震わす『ゴォォォッ！』唸りグリット）",
    }),
    mucus: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "濡れた喉・口腔の粘膜クリック＆唾液ラトル（生々しい獣・クリーチャーの湿り気と生体質感）",
    }),
    chest: p.number({
      default: 0,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "巨大胸郭（55〜180Hz 共鳴）＋鼻腔カップリングの追加肉体質量感",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "声帯ゆらぎ・気息ノイズの種",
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
    character: "monster",
    pitch: { keys: [[0, 140, "outQuad"], [0.22, 92, "inOutQuad"], [0.65, 62]], curve: "exp" },
    vowel: { keys: [[0, 0.15, "outQuad"], [0.18, 0.72, "inOutQuad"], [0.7, 0.25]] },
    throat: 1.35,
    growl: 0.72,
    growlRate: 28,
    breath: 0.3,
    seed: 14,
  },
  process(ctx) {
    const character = ctx.enum("character");
    const spec = CHARACTER_SPECS[character] ?? CHARACTER_SPECS.monster!;
    const pitchStream = ctx.number("pitch");
    const vowelStream = ctx.number("vowel");
    const throat = ctx.number("throat").first();
    const growlStream = ctx.number("growl");
    const growlRateStream = ctx.number("growlRate");
    const breathStream = ctx.number("breath");
    const bifStream = ctx.number("bifurcation");
    const mucusStream = ctx.number("mucus");
    const chestStream = ctx.number("chest");
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x70ca1001));
    const bioRng = new Prng(seedMix(seed, 0x70ca1b10));

    const formants = Array.from({ length: 4 }, () => new ZdfSvf());
    const formantComp = new Float64Array(4);
    const formantPanL = new Float64Array(4);
    const formantPanR = new Float64Array(4);
    const panOffsets = [0, -0.18, 0.22, -0.24];
    for (let f = 0; f < 4; f++) {
      const [gL, gR] = panGains(panOffsets[f]!);
      formantPanL[f] = gL;
      formantPanR[f] = gR;
    }

    const chestLp = new ZdfSvf();
    const chestResBp = new ZdfSvf();
    const nasalBp = new ZdfSvf();
    const mucusBp = new ZdfSvf();
    const breathHp = new ZdfSvf();
    breathHp.setParams("highpass", 650, 0.707, 0, sr);
    mucusBp.setParams("bandpass", 2450, 2.2, 0, sr);
    const dcL = new DcBlocker(sr, 22);
    const dcR = new DcBlocker(sr, 22);

    let phase = 0;
    let subPhase = 0;
    let sub3Phase = 0;
    let growlPhase = 0;
    let jitterState = 0;
    let breathState = 0;
    let prevSource = 0;
    let chaosX = 0.37;
    let cycleCount = 0;
    let mucusEnv = 0;
    let mucusPan = 0;
    const tau = Math.PI * 2;
    const updateStride = 16;

    for (let i = 0; i < total; i++) {
      const basePitch = clamp(pitchStream.at(i), 20, nyquist * 0.5);
      const vowel = clamp(vowelStream.at(i), 0, 1);
      const growl = clamp(growlStream.at(i), 0, 1);
      const growlHz = clamp(growlRateStream.at(i), 4, 240);
      const breath = clamp(breathStream.at(i), 0, 1);
      const bif = clamp(bifStream.at(i), 0, 1);
      const mucus = clamp(mucusStream.at(i), 0, 1);
      const chestAmt = clamp(chestStream.at(i), 0, 1);
      const g = dbToGain(gainStream.at(i));

      if (i % updateStride === 0) {
        const invThroat = 1 / Math.max(0.25, throat);
        for (let f = 0; f < 4; f++) {
          const baseF = lerp3(spec.fLow[f]!, spec.fMid[f]!, spec.fHigh[f]!, vowel);
          const freq = clamp(baseF * invThroat, 70, nyquist);
          const q = clamp(spec.q[f]! * (1 - breath * 0.2), 2.5, 24);
          formants[f]!.setParams("bandpass", freq, q, 0, sr);
          // 狭帯域フォルマントのエネルギー正規化（中高域フォルマントが埋もれないよう周波数補正）
          const hiLift = Math.pow(Math.max(1, freq / 320), 0.32);
          formantComp[f] = clamp(Math.sqrt((q * 1100) / Math.max(120, freq)), 1.5, 10) * 0.58 * hiLift;
        }
        chestLp.setParams("lowpass", clamp(basePitch * 2.2, 90, 520), 0.85, 0, sr);
        if (chestAmt > 0) {
          chestResBp.setParams("bandpass", clamp(105 * invThroat, 48, 220), 2.4, 0, sr);
          nasalBp.setParams("bandpass", clamp(1180 * invThroat, 420, 2600), 3.6, 0, sr);
        }
      }

      const rawNoise = prng.nextBipolar();
      jitterState = jitterState * 0.97 + rawNoise * 0.03;
      breathState = breathState * 0.55 + rawNoise * 0.45;

      // 仮声帯グロウル変調（不規則なうなり・周期倍増グリット）
      const growlLfo = Math.sin(growlPhase * tau + jitterState * 4.5);
      const pitchJitter = 1 + jitterState * (0.04 + growl * 0.14) + growlLfo * growl * 0.08;
      const instPitch = clamp(basePitch * pitchJitter, 18, nyquist * 0.5);

      phase += instPitch / sr;
      let wrapped = false;
      if (phase >= 1) {
        phase -= Math.floor(phase);
        wrapped = true;
      }
      subPhase += (instPitch * 0.5) / sr;
      if (subPhase >= 1) subPhase -= Math.floor(subPhase);
      growlPhase += growlHz / sr;
      if (growlPhase >= 1) growlPhase -= Math.floor(growlPhase);

      // Rosenberg 型非対称声門パルス（滑らかに開き、閉鎖エッジで豊富な倍音を生む）
      const openRatio = 0.58;
      let glottal: number;
      if (phase < openRatio) {
        const u = phase / openRatio;
        glottal = 0.5 * (1 - Math.cos(Math.PI * u));
      } else {
        const u = (phase - openRatio) / (1 - openRatio);
        glottal = Math.cos(Math.PI * 0.5 * u);
      }
      // 閉鎖直後の鋭いエッジ強調（高次倍音の張り）
      const glottalDeriv = Math.tanh((glottal - 0.38) * spec.glottalSharp);
      const subGrit = Math.sin(subPhase * tau) * growl * 0.42;
      const growlAm = 1 - growl * 0.45 * (0.5 - 0.5 * growlLfo);

      let voiced = (glottalDeriv + subGrit) * growlAm * spec.voiceWeight;

      // Wave 8: 非線形仮声帯カオス分岐（周期倍化 1/2 & 1/3 交代＋ロジスティック写像グリット）
      if (bif > 0) {
        sub3Phase += (instPitch / 3) / sr;
        if (sub3Phase >= 1) sub3Phase -= Math.floor(sub3Phase);
        if (wrapped) {
          cycleCount++;
          const rChaos = 3.55 + bif * 0.42;
          chaosX = clamp(rChaos * chaosX * (1 - chaosX), 0.02, 0.98);
        }
        // 偶数/奇数声門周期での振幅・波形非対称（ライオン・熊・恐竜のリアルな「ゴォォォッ！」唸り）
        const altGain = cycleCount % 2 === 0 ? 1 + bif * 0.38 : 1 - bif * (0.28 + chaosX * 0.44);
        const sub3Wave = Math.sin(sub3Phase * tau + chaosX * 1.4) * 0.48 + Math.tanh(Math.sin(subPhase * tau * 1.5) * 2.4) * 0.35;
        voiced = voiced * altGain + sub3Wave * bif * spec.voiceWeight * (0.6 + growl * 0.55);
      }

      const breathAmt = clamp(breath * (0.65 + spec.breathBias * 0.8), 0, 1.2);
      const aspirated = breathHp.processSample(breathState) * breathAmt * (0.75 + 0.35 * Math.abs(glottalDeriv));

      const rawSource = Math.tanh((voiced + aspirated) * 1.15);
      // 唇放射の +6dB/oct 微分フィルタ（F2/F3/F4 の母音・咆哮エッジをリアルに押し出す）
      const source = (rawSource - 0.84 * prevSource) * 2.15 + rawSource * 0.35;
      prevSource = rawSource;

      let sumL = 0;
      let sumR = 0;
      for (let f = 0; f < 4; f++) {
        const y = formants[f]!.processSample(source) * spec.amps[f]! * formantComp[f]!;
        sumL += y * formantPanL[f]!;
        sumR += y * formantPanR[f]!;
      }

      // Wave 8: 濡れた喉・口腔粘膜ラトル＆唾液マイクロ破裂（声門気流に連動）
      let mucusL = 0;
      let mucusR = 0;
      if (mucus > 0) {
        const flowDrive = clamp(Math.abs(voiced) + breathAmt * 0.55, 0.15, 1.8);
        const prob = ((55 + mucus * 165) * flowDrive) / sr;
        if (bioRng.nextFloat() < prob) {
          mucusEnv = Math.min(1.4, mucusEnv + 0.45 + bioRng.nextFloat() * 0.75);
          mucusPan = bioRng.nextBipolar() * 0.48;
          const mFreq = clamp(1250 + bioRng.nextFloat() * 3400, 600, nyquist * 0.8);
          mucusBp.setParams("bandpass", mFreq, 2.4 + bioRng.nextFloat() * 2.8, 0, sr);
        }
        mucusEnv *= Math.exp(-1 / (sr * 0.0032));
        const mSig = mucusBp.processSample(bioRng.nextBipolar()) * mucusEnv * mucus * 0.42;
        const [mpL, mpR] = panGains(mucusPan);
        mucusL = mSig * mpL;
        mucusR = mSig * mpR;
      }

      // 胸郭の低域共振をモノラル芯としてバランス良く添える（chest>0 で巨大胸郭＋鼻腔カップリングを追加）
      let chest = chestLp.processSample(voiced) * (character === "ghost" ? 0.05 : 0.16);
      if (chestAmt > 0) {
        const thoracic = chestResBp.processSample(voiced) * chestAmt * 0.85;
        const nasal = nasalBp.processSample(source) * chestAmt * 0.14;
        chest += thoracic + nasal;
      }

      const wetL = dcL.processSample(Math.tanh((sumL + chest + mucusL) * 2.15)) * g;
      const wetR = dcR.processSample(Math.tanh((sumR + chest + mucusR) * 2.15)) * g;

      out.left[i] = wetL;
      out.right[i] = wetR;
    }

    return out;
  },
});
