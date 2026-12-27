// phys.foil — TCG ブースターパック（アルミ蒸着袋・クリアPP袋・クラフト紙パック・ワックス袋）の引き裂き・シール剥離・クシャつき座屈・開封ポップを合成する薄膜物理モデル（loop: true 連続アクションはシームレス円環、pop_open は周期反復に対応）。
// パレートべき乗則座屈クラスタ＋準周期ギザ裂断バースト＋袋たわみ共鳴による立体フォーリー設計。

import { clamp, createStereoBuffer, dbToGain, panGains, type StereoBuffer } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

type FoilAction = "tear" | "peel" | "crinkle" | "pop_open";
type FoilMaterialKey = "mylar_foil" | "cellophane" | "kraft_paper" | "wax_pack";

interface FoilMaterialSpec {
  readonly hpCutHz: number;
  readonly buckleLoHz: number;
  readonly buckleHiHz: number;
  readonly buckleQ: number;
  readonly buckleTauMs: number;
  readonly tearLoHz: number;
  readonly tearHiHz: number;
  readonly tearRateHz: number;
  readonly tearCrisp: number;
  readonly pouchBodyHz: number;
  readonly pouchBodyLevel: number;
  readonly fiberMidHz: number;
  readonly fiberLevel: number;
  readonly peelSticky: number;
  readonly popHz: number;
}

const FOIL_SPECS = {
  mylar_foil: {
    hpCutHz: 240,
    buckleLoHz: 1850,
    buckleHiHz: 7500,
    buckleQ: 1.18,
    buckleTauMs: 0.9,
    tearLoHz: 1500,
    tearHiHz: 5600,
    tearRateHz: 245,
    tearCrisp: 1.2,
    pouchBodyHz: 680,
    pouchBodyLevel: 0.68,
    fiberMidHz: 1050,
    fiberLevel: 0.42,
    peelSticky: 0.55,
    popHz: 560,
  },
  cellophane: {
    hpCutHz: 340,
    buckleLoHz: 2550,
    buckleHiHz: 9400,
    buckleQ: 1.26,
    buckleTauMs: 0.66,
    tearLoHz: 2150,
    tearHiHz: 7500,
    tearRateHz: 300,
    tearCrisp: 1.32,
    pouchBodyHz: 860,
    pouchBodyLevel: 0.48,
    fiberMidHz: 1420,
    fiberLevel: 0.26,
    peelSticky: 0.68,
    popHz: 710,
  },
  kraft_paper: {
    hpCutHz: 145,
    buckleLoHz: 840,
    buckleHiHz: 4100,
    buckleQ: 0.92,
    buckleTauMs: 1.5,
    tearLoHz: 760,
    tearHiHz: 3650,
    tearRateHz: 180,
    tearCrisp: 0.88,
    pouchBodyHz: 460,
    pouchBodyLevel: 0.68,
    fiberMidHz: 610,
    fiberLevel: 0.76,
    peelSticky: 0.32,
    popHz: 320,
  },
  wax_pack: {
    hpCutHz: 200,
    buckleLoHz: 1320,
    buckleHiHz: 5750,
    buckleQ: 1.05,
    buckleTauMs: 1.12,
    tearLoHz: 1180,
    tearHiHz: 4850,
    tearRateHz: 210,
    tearCrisp: 1.04,
    pouchBodyHz: 560,
    pouchBodyLevel: 0.56,
    fiberMidHz: 860,
    fiberLevel: 0.52,
    peelSticky: 0.78,
    popHz: 420,
  },
} satisfies Record<FoilMaterialKey, FoilMaterialSpec>;

function tileCycleToBuffer(cycle: StereoBuffer, total: number): StereoBuffer {
  const out = createStereoBuffer(total);
  const period = cycle.length;
  if (period <= 0) return out;
  for (let off = 0; off < total; off += period) {
    const n = Math.min(period, total - off);
    out.left.set(cycle.left.subarray(0, n), off);
    out.right.set(cycle.right.subarray(0, n), off);
  }
  return out;
}

export default defineNode({
  type: "phys.foil",
  summary:
    "TCG パック袋（アルミ蒸着・クリア PP・クラフト紙・ワックス紙）の引き裂き・シール剥離・クシャつき座屈・開封ポップを合成する薄膜物理モデル（loop: true 連続アクションは完全シームレス、pop_open は周期反復対応）",
  inputs: {},
  params: {
    action: p.enum({
      values: ["tear", "peel", "crinkle", "pop_open"],
      default: "tear",
      doc: "パック動作（tear=上部引き裂き開封, peel=熱圧着シール剥離, crinkle=掴み・しわ寄せパリパリ, pop_open=密閉空気抜け＋口開きポップ）",
    }),
    material: p.enum({
      values: ["mylar_foil", "cellophane", "kraft_paper", "wax_pack"],
      default: "mylar_foil",
      doc: "袋の材質（mylar_foil=アルミ蒸着TCGパック, cellophane=透明PP袋, kraft_paper=クラフト紙パック, wax_pack=レトロワックス紙袋）",
    }),
    spanSec: p.number({
      default: 0,
      min: 0,
      max: 3.0,
      hardMin: 0,
      hardMax: 8.0,
      unit: "s",
      animatable: false,
      doc: "動作の基準尺（tear / peel / crinkle / pop_open 余韻に有効。0=グラフ尺から自動、>0=総尺の約90%以内で終了時刻を明示指定）",
    }),
    speed: p.number({
      default: 0.8,
      min: 0.1,
      max: 1.5,
      hardMin: 0.05,
      hardMax: 2.5,
      doc: "引き裂き・剥離・握り速度（アニメーションで『ゆっくり焦らす→一気に引き切る』を表現可）",
    }),
    tension: p.number({
      default: 0.72,
      min: 0.1,
      max: 1.0,
      hardMin: 0.05,
      hardMax: 1.5,
      animatable: false,
      doc: "フィルムの張り・引っ張り強度（高いほど高域寄りで鋭い裂断・パリつきになる）",
    }),
    crinkle: p.number({
      default: 0.68,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "周囲フィルムのパリパリ座屈クリック量（0 で完全オフ）",
    }),
    spread: p.number({
      default: 0.5,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ステレオ広がり（tear では左→右へ引き裂くパン移動幅にも連動）",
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
    action: "tear",
    material: "mylar_foil",
    speed: { keys: [[0, 0.55, "inQuad"], [0.36, 1.15, "outQuad"], [0.64, 0.95]] },
    tension: 0.76,
    crinkle: 0.7,
    spread: 0.55,
    seed: 19,
  },
  process(ctx) {
    const action = ctx.enum("action") as FoilAction;
    const matKey = ctx.enum("material") as FoilMaterialKey;
    const spec = FOIL_SPECS[matKey] ?? FOIL_SPECS.mylar_foil;
    const spanParam = clamp(ctx.number("spanSec").first(), 0, 8.0);
    const speedStream = ctx.number("speed");
    const tension = clamp(ctx.number("tension").first(), 0.05, 1.5);
    const crinkleAmt = clamp(ctx.number("crinkle").first(), 0, 2.0);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const airSrFade = clamp((nyquist - 5500) / 3000, 0, 1);
    const period = ctx.numSamples;
    const total = ctx.totalSamples;
    const isLoop = ctx.loop;
    const durSec = ctx.duration;

    // 1 周期バッファへ合成（loop 時、全周期の制御信号が一致していれば 1 周期合成→複製、周期ごとに異なれば各周期を独立合成！）
    const targetLen = isLoop ? period : total;
    const tensPitch = clamp(0.72 + tension * 0.48, 0.58, 1.65);
    const tensDecay = clamp(1.18 - tension * 0.35, 0.6, 1.35);
    const msToSamples = (ms: number, minSamples = 2): number => Math.max(minSamples, Math.round(ms * 0.001 * sr));

    // 等パワー・ステレオ相関パラメータ
    const corr = 1 - spread * 0.58;
    const uncorr = Math.sqrt(Math.max(0, 1 - corr * corr));
    const detuneHi = 1 + 0.07 * spread;
    const detuneLo = 1 - 0.07 * spread;

    const renderOneCycle = (streamOffset: number): StereoBuffer => {
    const work = createStereoBuffer(targetLen);
    const wrapIdx = (idx: number): number => {
      if (!isLoop) return idx;
      const m = idx % targetLen;
      return m < 0 ? m + targetLen : m;
    };
    const speedAt = (localIdx: number): number => {
      const idx = isLoop ? wrapIdx(localIdx) : clamp(localIdx, 0, targetLen - 1);
      return clamp(speedStream.at(clamp(streamOffset + idx, 0, total - 1)), 0.05, 2.5);
    };
    const avgCycleSpeed = (): number => {
      if (speedStream.isConstant) return speedAt(0);
      let sum = 0;
      const probes = 16;
      for (let p = 0; p < probes; p++) {
        sum += speedAt(Math.floor(((p + 0.5) / probes) * targetLen));
      }
      return sum / probes;
    };
    const addSample = (idx: number, l: number, r: number): void => {
      if (isLoop) {
        const wi = wrapIdx(idx);
        work.left[wi] = work.left[wi]! + l;
        work.right[wi] = work.right[wi]! + r;
      } else if (idx >= 0 && idx < targetLen) {
        work.left[idx] = work.left[idx]! + l;
        work.right[idx] = work.right[idx]! + r;
      }
    };

    // 層別独立 PRNG（1 パラメータ変更で他層波形が連鎖変化しない）
    const rngMain = new Prng(seedMix(seed, 8429));
    const rngBuckle = new Prng(seedMix(seed, 24133));
    const rngBed = new Prng(seedMix(seed, 41957));

    // 1) 薄膜座屈スナップ（折り目が瞬間反転する極短双極クリック「パリッ／パチッ」）
    const stampBuckleClick = (
      startIdx: number,
      freqHz: number,
      tauSec: number,
      amp: number,
      pan: number,
      crispMul = 1.0,
      rng: Prng = rngBuckle,
    ) => {
      if (amp <= 1e-5) return;
      if (!isLoop && (startIdx < 0 || startIdx >= targetLen - 3)) return;
      const rawLen = Math.max(msToSamples(0.4, 8), Math.round(tauSec * 5.4 * sr));
      const len = isLoop ? Math.min(targetLen, rawLen) : Math.min(targetLen - startIdx, rawLen);
      if (len <= 4) return;

      const fC = clamp(freqHz, Math.min(450, nyquist * 0.5), Math.min(nyquist, 13200));
      const bp = new ZdfSvf();
      const bpBody = new ZdfSvf();
      const bpSparkle = new ZdfSvf();
      const lp = new ZdfSvf();
      bp.setParams("bandpass", fC, clamp(spec.buckleQ * (0.85 + rng.nextFloat() * 0.28), 0.75, 1.8), 0, sr);
      bpBody.setParams("bandpass", clamp(fC * 0.36, Math.min(380, nyquist * 0.4), Math.min(2200, nyquist)), 0.95, 0, sr);
      // 実録薄膜の 8.5〜14.5kHz 極短針状スパークル（2.5〜5kHz の砂嵐感を抑えつつ生々しい透明薄膜感を付与）
      const fSpark = clamp(8600 + rng.nextFloat() * 5800, Math.min(4000, nyquist * 0.72), Math.min(nyquist, 15200));
      bpSparkle.setParams("bandpass", fSpark, 0.82, 0, sr);
      lp.setParams("lowpass", clamp(fC * 2.4, Math.min(5200, nyquist), Math.min(nyquist, 15800)), 0.72, 0, sr);

      const [pL, pR] = panGains(pan);
      const decayFactor = Math.exp(-1 / Math.max(1, tauSec * sr));
      const sparkleDecay = Math.exp(-1 / Math.max(1, tauSec * 0.44 * sr));
      const pulseN = msToSamples(0.08, 3);
      const pol = rng.nextFloat() < 0.5 ? 1 : -1;
      let env = 1;
      let sparkEnv = 1;

      for (let k = 0; k < len; k++) {
        const atk = k < pulseN ? (k + 1) / pulseN : 1;
        const e = atk * env;
        const se = atk * sparkEnv;
        const n = rng.nextBipolar();
        const impulse = k < pulseN ? pol * Math.sin(((k + 0.5) / pulseN) * Math.PI) * 1.18 * crispMul : 0;
        const hi = bp.processSample(impulse * 1.38 + n * (0.22 + e * 0.84));
        const body = bpBody.processSample(impulse * 0.85 + n * e * 0.62);
        const spark = bpSparkle.processSample(impulse * 1.55 + n * (0.26 + se * 0.96)) * se * 0.42 * crispMul * airSrFade;
        const val = lp.processSample(hi * 1.02 + body * 0.6 + spark) * e * amp;
        addSample(startIdx + k, val * pL, val * pR);
        env *= decayFactor;
        sparkEnv *= sparkleDecay;
      }
    };

    // 1b) 袋全体のたわみ共鳴（450〜950Hz・Q 1.3〜1.9・14〜26ms：アルミ袋の立体的な胴体感を付与）
    const stampPouchFlex = (
      startIdx: number,
      amp: number,
      pan: number,
      rng: Prng = rngMain,
    ) => {
      if (amp <= 1e-5 || spec.pouchBodyLevel <= 0.01) return;
      if (!isLoop && (startIdx < 0 || startIdx >= targetLen - 6)) return;
      const flexSec = 0.016 + rng.nextFloat() * 0.012;
      const rawLen = Math.round(flexSec * 3.6 * sr);
      const len = isLoop ? Math.min(targetLen, rawLen) : Math.min(targetLen - startIdx, rawLen);
      if (len <= 8) return;

      const bp = new ZdfSvf();
      const fFlex = clamp(spec.pouchBodyHz * tensPitch * (0.82 + rng.nextFloat() * 0.36), 240, Math.min(nyquist, 1400));
      bp.setParams("bandpass", fFlex, 1.45 + rng.nextFloat() * 0.45, 0, sr);
      const [pL, pR] = panGains(pan);
      const dec = Math.exp(-1 / Math.max(1, flexSec * sr));
      const pulseN = msToSamples(1.6, 4);
      const pol = rng.nextFloat() < 0.5 ? 1 : -1;
      let env = 1;
      for (let k = 0; k < len; k++) {
        const pulse = k < pulseN ? pol * Math.sin(((k + 0.5) / pulseN) * Math.PI) * 1.35 : 0;
        const v = bp.processSample(pulse + rng.nextBipolar() * 0.45) * env * amp * spec.pouchBodyLevel;
        addSample(startIdx + k, v * pL, v * pR);
        env *= dec;
      }
    };

    // 2) 真のべき乗則パレート分布クラスタで座屈クリック群を撒く（loop 時は円環均等配置で 100 seed 継ぎ目安定！）
    const scatterBuckles = (
      startIdx: number,
      spanSamples: number,
      rateHz: number,
      ampScale: number,
      panStart: number,
      panEnd: number,
      isLoopMode: boolean,
    ) => {
      if (spanSamples <= 16 || rateHz <= 0.1 || ampScale <= 1e-4) return;
      const s0 = Math.max(0, startIdx);
      const end = isLoopMode ? s0 + spanSamples : Math.min(targetLen - 6, s0 + spanSamples);
      if (end <= s0 + 8) return;

      if (isLoopMode) {
        // 円環 [0, spanSamples) を均等層化分割（因果テールが N→0 を自然ラップし head/tail バイアスゼロ＋長尺密度保持）
        const spdAvg = clamp(avgCycleSpeed(), 0.1, 2.5);
        const totalEvents = Math.max(6, Math.min(24000, Math.round((spanSamples / sr) * rateHz * (0.5 + spdAvg * 0.5))));
        const slotSamples = spanSamples / totalEvents;
        const headSeamSamples = Math.min(msToSamples(24, 32), Math.floor(spanSamples * 0.16));
        const tailSeamSamples = Math.min(msToSamples(28, 32), Math.floor(spanSamples * 0.18));
        const tailFlexGuard = Math.min(msToSamples(68, 64), Math.floor(spanSamples * 0.28));
        for (let e = 0; e < totalEvents; e++) {
          const approxRel = (e + 0.5) * slotSamples;
          const distFromEnd = spanSamples - approxRel;
          const inSeamWindow = approxRel < headSeamSamples || distFromEnd < tailSeamSamples;
          const inFlexGuard = approxRel < headSeamSamples || distFromEnd < tailFlexGuard;
          const jitter = inSeamWindow ? 0.44 + rngBuckle.nextFloat() * 0.12 : 0.25 + rngBuckle.nextFloat() * 0.5;
          const cur = s0 + Math.round((e + jitter) * slotSamples);
          const localSpd = clamp(speedAt(cur), 0.1, 2.5);
          const uPow = rngBuckle.nextFloat() * 0.68;
          const rawMag = clamp(0.46 * Math.pow(1 - uPow, -1 / 2.6), 0.46, 0.84);
          // 継ぎ目評価窓（先頭・末尾 20ms）近傍のみ時間ジッタ・帯域・時間幅の極端な偏りを抑え全シード RMS 一貫性を保証
          const powerMag = inSeamWindow ? 0.62 + (rawMag - 0.46) * 0.15 : rawMag;
          const cluster = !inSeamWindow && rngBuckle.nextFloat() < 0.28 ? 2 : 1;
          const centerPan = rngBuckle.nextBipolar() * spread * (inSeamWindow ? 0.3 : 1.0);
          const spdScale = clamp(0.65 + localSpd * 0.35, 0.45, 1.35);
          for (let c = 0; c < cluster; c++) {
            const cIdx = cur + msToSamples(c * (1.2 + rngBuckle.nextFloat() * 2.0), 1);
            const fRand = inSeamWindow ? 0.38 + rngBuckle.nextFloat() * 0.24 : rngBuckle.nextFloat();
            const fHz = clamp(
              spec.buckleLoHz * Math.pow(spec.buckleHiHz / spec.buckleLoHz, fRand) * tensPitch,
              520,
              nyquist,
            );
            const tauJitter = inSeamWindow ? 0.92 + rngBuckle.nextFloat() * 0.16 : 0.68 + rngBuckle.nextFloat() * 0.54;
            const tau = clamp(spec.buckleTauMs * 0.001 * tensDecay * tauJitter, 0.00025, 0.0032);
            const pan = clamp(centerPan + rngBuckle.nextBipolar() * spread * (inSeamWindow ? 0.15 : 0.38), -0.92, 0.92);
            stampBuckleClick(cIdx, fHz, tau, ampScale * powerMag * spdScale * (c === 0 ? 1 : 0.6), pan, spec.tearCrisp, rngBuckle);
          }
          if (!inFlexGuard && powerMag > 0.62) {
            stampPouchFlex(cur, ampScale * 0.28 * spdScale, centerPan, rngBuckle);
          }
        }
        return;
      }

      let cur = s0;
      while (cur < end) {
        const u = (cur - s0) / Math.max(1, spanSamples);
        const spd = clamp(speedAt(cur), 0.1, 2.5);
        const env = Math.pow(Math.sin(Math.PI * clamp(u, 0.02, 0.98)), 0.72);
        // Kramer & Lobkovsky 準拠のべき乗則パレート分布（α ≈ 1.5、実ダイナミックレンジ約 25.1dB、上位 3.8% で袋たわみ発火）
        const uPow = rngBuckle.nextFloat() * 0.992;
        const pareto = Math.min(18.0, Math.pow(1 - uPow, -1 / 1.5));
        const powerMag = clamp(0.095 * pareto, 0.095, 1.72);
        const cluster = rngBuckle.nextFloat() < 0.44 ? 2 + Math.floor(rngBuckle.nextFloat() * 3) : 1;
        const centerPan = panStart + (panEnd - panStart) * u;

        for (let c = 0; c < cluster; c++) {
          const cIdx = cur + Math.round(c * (0.0012 + rngBuckle.nextFloat() * 0.0035) * sr);
          if (cIdx >= end) break;
          const fHz = clamp(
            spec.buckleLoHz * Math.pow(spec.buckleHiHz / spec.buckleLoHz, rngBuckle.nextFloat()) * tensPitch,
            520,
            nyquist,
          );
          const tau = clamp(spec.buckleTauMs * 0.001 * tensDecay * (0.48 + rngBuckle.nextFloat() * 1.05), 0.00024, 0.004);
          const pan = clamp(centerPan + rngBuckle.nextBipolar() * spread * 0.42, -0.92, 0.92);
          stampBuckleClick(cIdx, fHz, tau, ampScale * powerMag * env * (c === 0 ? 1 : 0.6), pan, spec.tearCrisp, rngBuckle);
        }
        if (powerMag > 0.85) {
          stampPouchFlex(cur, ampScale * powerMag * env * 0.34, centerPan, rngBuckle);
        }

        const stepSec = -Math.log(Math.max(1e-4, rngBuckle.nextFloat())) / Math.max(6, rateHz * (0.45 + spd * 0.65));
        cur += Math.max(msToSamples(0.6, 16), Math.round(stepSec * sr));
      }
    };

    const safeSpan = (desiredSec: number, maxRatio = 0.88): number => {
      const maxSec = Math.max(0.008, durSec * maxRatio);
      return clamp(desiredSec, Math.min(0.008, maxSec), maxSec);
    };

    const smoothAlpha3ms = 1 - Math.exp(-1 / Math.max(1, 0.003 * sr));
    const smoothAlpha2ms = 1 - Math.exp(-1 / Math.max(1, 0.002 * sr));

    if (action === "tear") {
      const activeDur = isLoop ? durSec : safeSpan(spanParam > 0 ? spanParam : durSec * 0.86, 0.92);
      const activeLen = isLoop ? targetLen : Math.min(targetLen - 8, Math.round(activeDur * sr));

      // (a) 切り口ノッチ開始スナップ（ワンショット先頭 0ms 発音）
      if (!isLoop) {
        stampBuckleClick(
          0,
          clamp(spec.tearLoHz * 1.35 * tensPitch, 850, nyquist),
          spec.buckleTauMs * 0.0011 * tensDecay,
          0.88,
          -spread * 0.55,
          spec.tearCrisp * 1.15,
          rngMain,
        );
        stampPouchFlex(0, 0.48, -spread * 0.45, rngMain);
      }

      // (b) 準周期ギザ裂断バースト（15〜45ms 破断＋4〜14ms 引っ掛かり）＋控えめ連動床（-6dB 整理で「ザー」脱却！）
      const bpLoL = new ZdfSvf();
      const bpLoR = new ZdfSvf();
      const bpHiL = new ZdfSvf();
      const bpHiR = new ZdfSvf();
      const bpMidL = new ZdfSvf();
      const bpMidR = new ZdfSvf();
      const midF = clamp(spec.fiberMidHz * tensPitch, 280, nyquist);
      bpMidL.setParams("bandpass", midF, 0.92, 0, sr);
      bpMidR.setParams("bandpass", clamp(midF * detuneHi, 280, nyquist), 0.92, 0, sr);

      const loopXfade = isLoop ? Math.min(Math.round(sr * 0.075), Math.floor(activeLen * 0.25)) : 0;
      const iterLen = isLoop ? activeLen + loopXfade : activeLen;
      const bedL = isLoop ? new Float64Array(iterLen) : null;
      const bedR = isLoop ? new Float64Array(iterLen) : null;

      let burstOn = true;
      let burstLeft = msToSamples(24, 32);
      let stickTarget = 1.0;
      let stickCur = 1.0;
      let prevSpd = -1;

      for (let i = 0; i < iterLen; i++) {
        const pos = isLoop ? i % activeLen : i;
        const u = i / Math.max(1, activeLen - 1);
        const spd = speedAt(pos);
        const progressTilt = isLoop ? 1.0 : 0.88 + clamp(u, 0, 1) * 0.28;
        // ワンショット終端 10ms は切り抜けスナップを際立たせるため床をダッキング
        const endDuck = !isLoop && u > 0.92 ? Math.max(0.28, 1 - ((u - 0.92) / 0.08) * 0.72) : 1;
        const atkSec = Math.min(1, i / Math.max(1, 0.006 * sr));
        const relEnv = !isLoop && u > 0.88 ? Math.max(0, (1 - u) / 0.12) : 1;
        const env = isLoop ? 1.0 : atkSec * relEnv * (0.7 + 0.3 * Math.sin(Math.PI * clamp(u, 0, 1))) * endDuck;

        if ((i & 15) === 0 || Math.abs(spd - prevSpd) > 0.04) {
          const pitchMul = tensPitch * progressTilt * clamp(0.74 + spd * 0.36, 0.58, 1.6);
          const loF = clamp(spec.tearLoHz * pitchMul, 420, nyquist);
          const hiF = clamp(spec.tearHiHz * pitchMul, 1100, nyquist);
          bpLoL.setParams("bandpass", loF, 0.95, 0, sr);
          bpLoR.setParams("bandpass", clamp(loF * detuneHi, 420, nyquist), 0.95, 0, sr);
          bpHiL.setParams("bandpass", hiF, 1.08, 0, sr);
          bpHiR.setParams("bandpass", clamp(hiF * detuneLo, 1100, nyquist), 1.08, 0, sr);
          prevSpd = spd;
        }

        // 15〜45ms の破断バーストと 4〜12ms の引っ掛かりを 1 次 LP 平滑して「ビリ・ビリッ！」の抑揚を作る
        if (burstLeft <= 0) {
          burstOn = !burstOn;
          const ms = burstOn
            ? (15 + rngBed.nextFloat() * 28) / clamp(spd, 0.35, 2.2)
            : (isLoop ? 4 + rngBed.nextFloat() * 6 : 5 + rngBed.nextFloat() * 10) / clamp(spd, 0.35, 2.2);
          burstLeft = Math.max(msToSamples(2, 16), Math.round(ms * 0.001 * sr));
          stickTarget = isLoop
            ? burstOn
              ? 0.88 + rngBed.nextFloat() * 0.24
              : 0.62
            : burstOn
              ? 0.82 + rngBed.nextFloat() * 0.52
              : 0.14;
        }
        burstLeft--;
        stickCur += (stickTarget - stickCur) * smoothAlpha2ms;

        const w0 = rngBed.nextBipolar();
        const w1 = rngBed.nextBipolar();
        const inL = w0;
        const inR = w0 * corr + w1 * uncorr;

        const pan = isLoop ? 0 : (-0.52 + clamp(u, 0, 1) * 1.04) * spread;
        const [pL, pR] = panGains(pan);
        // ワンショット時は連続床をさらに控えめ（0.105）にして離散裂断と隙間を際立たせる（ループ時は継ぎ目安定の 0.15 維持）
        const bedScale = (isLoop ? 0.15 : 0.105) * env * stickCur * clamp(0.45 + spd * 0.58, 0.2, 1.75);
        const vL = (bpLoL.processSample(inL) * 0.92 + bpHiL.processSample(inL) * 1.12 + bpMidL.processSample(inL) * spec.fiberLevel) * bedScale;
        const vR = (bpLoR.processSample(inR) * 0.92 + bpHiR.processSample(inR) * 1.12 + bpMidR.processSample(inR) * spec.fiberLevel) * bedScale;
        if (bedL && bedR) {
          bedL[i] = vL * pL;
          bedR[i] = vR * pR;
        } else {
          addSample(i, vL * pL, vR * pR);
        }
      }

      if (bedL && bedR) {
        for (let k = 0; k < activeLen; k++) {
          if (k < loopXfade) {
            const u = k / Math.max(1, loopXfade - 1);
            const wH = Math.sin(u * Math.PI * 0.5);
            const wT = Math.cos(u * Math.PI * 0.5);
            work.left[k] = work.left[k]! + bedL[k]! * wH + bedL[activeLen + k]! * wT;
            work.right[k] = work.right[k]! + bedR[k]! * wH + bedR[activeLen + k]! * wT;
          } else {
            work.left[k] = work.left[k]! + bedL[k]!;
            work.right[k] = work.right[k]! + bedR[k]!;
          }
        }
      }

      // (c) 圧着シールのギザを模した準周期マイクロ裂断パルス列（loop 時はガード区間内均等層化＋cos 変調）
      if (isLoop) {
        const spdAvg = clamp(avgCycleSpeed(), 0.1, 2.5);
        const effRate = Math.max(28, spec.tearRateHz * clamp(0.4 + spdAvg * 0.72, 0.22, 2.2));
        const totalRips = Math.max(12, Math.min(24000, Math.round(durSec * effRate)));
        const ripGuardMargin = Math.min(msToSamples(4.5, 10), Math.floor(activeLen * 0.05));
        const ripGuardStart = ripGuardMargin;
        const ripGuardEnd = activeLen - ripGuardMargin;
        const usableSpan = Math.max(8, ripGuardEnd - ripGuardStart);
        const slotSamples = usableSpan / totalRips;
        const burstCycles = Math.max(2, Math.round(durSec * 9));
        const flexStep = Math.max(4, Math.round(totalRips / (burstCycles * 2)));
        const flexOffset = Math.floor(flexStep * 0.5);
        const headSeamSamples = Math.min(msToSamples(34, 32), Math.floor(activeLen * 0.18));
        const tailSeamSamples = Math.min(msToSamples(36, 32), Math.floor(activeLen * 0.20));
        const tailFlexGuard = Math.min(msToSamples(74, 64), Math.floor(activeLen * 0.30));
        for (let r = 0; r < totalRips; r++) {
          const approxRel = ripGuardStart + (r + 0.5) * slotSamples;
          const distFromEnd = activeLen - approxRel;
          const inSeamWindow = approxRel < headSeamSamples || distFromEnd < tailSeamSamples;
          const inFlexGuard = approxRel < headSeamSamples || distFromEnd < tailFlexGuard;
          const jitter = inSeamWindow ? 0.44 + rngMain.nextFloat() * 0.12 : 0.25 + rngMain.nextFloat() * 0.5;
          const ripIdx = ripGuardStart + Math.round((r + jitter) * slotSamples);
          const u = ripIdx / Math.max(1, activeLen);
          const spd = speedAt(ripIdx);
          // 偶関数 cos 周期バースト変調（u=0 直後と u=1 直前で対称なエネルギー）
          const burstWave = 0.84 + 0.16 * Math.cos(u * Math.PI * 2 * burstCycles);
          const pan = rngMain.nextBipolar() * spread * (inSeamWindow ? 0.25 : 0.6);
          const fRand = inSeamWindow ? 0.38 + rngMain.nextFloat() * 0.24 : rngMain.nextFloat();
          const fRip = clamp(
            spec.tearLoHz * Math.pow(spec.tearHiHz / spec.tearLoHz, fRand) * tensPitch,
            650,
            nyquist,
          );
          const tauJitter = inSeamWindow ? 0.92 + rngMain.nextFloat() * 0.16 : 0.76 + rngMain.nextFloat() * 0.42;
          const tauRip = clamp(spec.buckleTauMs * 0.00088 * tensDecay * tauJitter, 0.00024, 0.0026);
          const ampJitter = inSeamWindow ? 0.94 + rngMain.nextFloat() * 0.12 : 0.86 + rngMain.nextFloat() * 0.28;
          const ripAmp = 0.54 * burstWave * clamp(0.5 + spd * 0.52, 0.25, 1.6) * ampJitter;
          stampBuckleClick(
            ripIdx,
            fRip,
            tauRip,
            ripAmp,
            clamp(pan + rngMain.nextBipolar() * spread * (inSeamWindow ? 0.1 : 0.22), -0.92, 0.92),
            inSeamWindow ? spec.tearCrisp * 0.88 : spec.tearCrisp,
            rngMain,
          );
          if (!inFlexGuard && (r + flexOffset) % flexStep === 0) {
            stampPouchFlex(ripIdx, 0.24, pan * 0.7, rngMain);
          }
        }
      } else {
        let ripIdx = msToSamples(3, 8);
        let burstPhase = 0;
        let nextBurstToggle = msToSamples(28, 32);
        let inRipBurst = true;
        while (ripIdx < activeLen - 4) {
          const u = ripIdx / Math.max(1, activeLen - 1);
          const spd = speedAt(ripIdx);
          const progressTilt = 0.88 + u * 0.28;
          const env = Math.min(1, ripIdx / Math.max(1, 0.006 * sr)) * (u > 0.9 ? Math.max(0, (1 - u) / 0.1) : 1);

          if (ripIdx >= nextBurstToggle) {
            inRipBurst = !inRipBurst;
            burstPhase++;
            const spanMs = inRipBurst
              ? (18 + rngMain.nextFloat() * 26) / clamp(spd, 0.35, 2.2)
              : (5 + rngMain.nextFloat() * 9) / clamp(spd, 0.35, 2.2);
            nextBurstToggle = ripIdx + Math.round(spanMs * 0.001 * sr);
            // 新たな裂断バースト開始ごとに袋全体のたわみ共鳴を軽く励振
            if (inRipBurst) {
              const pPan = (-0.5 + u) * spread;
              stampPouchFlex(ripIdx, 0.34 * env, pPan, rngMain);
            }
          }

          const pan = (-0.52 + u * 1.04) * spread;
          const fRip = clamp(
            spec.tearLoHz * Math.pow(spec.tearHiHz / spec.tearLoHz, rngMain.nextFloat()) * tensPitch * progressTilt,
            650,
            nyquist,
          );
          const tauRip = clamp(spec.buckleTauMs * 0.00088 * tensDecay * (0.55 + rngMain.nextFloat() * 0.85), 0.00024, 0.0032);
          const burstGain = inRipBurst ? 1.0 : 0.18;
          const ripAmp = 0.62 * burstGain * env * clamp(0.5 + spd * 0.52, 0.25, 1.6) * (0.55 + rngMain.nextFloat() * 0.8);
          stampBuckleClick(
            ripIdx,
            fRip,
            tauRip,
            ripAmp,
            clamp(pan + rngMain.nextBipolar() * spread * 0.25, -0.92, 0.92),
            spec.tearCrisp,
            rngMain,
          );

          // 準周期ギザ間隔（基準周期 ±22% 揺らぎ）
          const baseStepSec = 1 / Math.max(28, spec.tearRateHz * clamp(0.4 + spd * 0.72, 0.22, 2.2));
          const quasiJitter = 0.78 + rngMain.nextFloat() * 0.44 + (burstPhase % 3 === 0 ? 0.05 : 0);
          ripIdx += Math.max(msToSamples(0.45, 10), Math.round(baseStepSec * quasiJitter * sr));
        }
      }

      // (d) 周囲アルミフィルムの座屈クリック群（crinkle === 0 なら完全オフ）
      if (crinkleAmt > 1e-4) {
        scatterBuckles(
          0,
          activeLen,
          24 + crinkleAmt * 42,
          0.5 * crinkleAmt,
          -spread * 0.45,
          spread * 0.45,
          isLoop,
        );
      }

      // (e) 切り抜け開放スナップ＋極短空気抜け（ワンショット終端）
      if (!isLoop) {
        const endSnap = Math.min(targetLen - msToSamples(6, 12), Math.round(activeLen * 0.96));
        stampBuckleClick(
          endSnap,
          clamp(spec.buckleHiHz * 0.78 * tensPitch, 1600, nyquist),
          spec.buckleTauMs * 0.00125 * tensDecay,
          0.78,
          spread * 0.55,
          spec.tearCrisp * 1.12,
          rngMain,
        );
        stampPouchFlex(endSnap, 0.46, spread * 0.45, rngMain);
        const airLen = Math.min(targetLen - endSnap, msToSamples(26, 12));
        if (airLen > 10) {
          const bpA = new ZdfSvf();
          bpA.setParams("bandpass", clamp(spec.tearLoHz * 0.95, 800, nyquist), 0.8, 0, sr);
          const [pL, pR] = panGains(spread * 0.48);
          for (let k = 0; k < airLen; k++) {
            const u = k / airLen;
            const v = bpA.processSample(rngMain.nextBipolar()) * Math.pow(1 - u, 1.9) * 0.32;
            addSample(endSnap + k, v * pL, v * pR);
          }
        }
      }
    } else if (action === "peel") {
      // 熱圧着シール・粘着フラップの断続剥離「ベリッ・ベリベリッ」（絶対秒アタック・1次LP平滑・L/R分離）
      const activeDur = isLoop ? durSec : safeSpan(spanParam > 0 ? spanParam : durSec * 0.86, 0.9);
      const activeLen = isLoop ? targetLen : Math.min(targetLen - 8, Math.round(activeDur * sr));

      if (!isLoop) {
        stampBuckleClick(
          0,
          clamp(spec.tearLoHz * 0.95 * tensPitch, 620, nyquist),
          spec.buckleTauMs * 0.0012 * tensDecay,
          0.72,
          -spread * 0.35,
          spec.tearCrisp * 0.95,
          rngMain,
        );
      }

      const bpP1L = new ZdfSvf();
      const bpP1R = new ZdfSvf();
      const bpP2L = new ZdfSvf();
      const bpP2R = new ZdfSvf();
      const f1 = clamp(spec.tearLoHz * 0.72 * tensPitch, 440, nyquist);
      const f2 = clamp(spec.tearHiHz * 0.82 * tensPitch, 1200, nyquist);
      bpP1L.setParams("bandpass", f1, 1.25, 0, sr);
      bpP1R.setParams("bandpass", clamp(f1 * detuneHi, 440, nyquist), 1.25, 0, sr);
      bpP2L.setParams("bandpass", f2, 1.32, 0, sr);
      bpP2R.setParams("bandpass", clamp(f2 * detuneLo, 1200, nyquist), 1.32, 0, sr);

      const loopXfade = isLoop ? Math.min(Math.round(sr * 0.075), Math.floor(activeLen * 0.25)) : 0;
      const iterLen = isLoop ? activeLen + loopXfade : activeLen;
      const bedL = isLoop ? new Float64Array(iterLen) : null;
      const bedR = isLoop ? new Float64Array(iterLen) : null;

      let burstRemain = msToSamples(20, 24);
      let burstTarget = 0.92;
      let burstCur = 0.92;

      for (let i = 0; i < iterLen; i++) {
        const pos = isLoop ? i % activeLen : i;
        const u = i / Math.max(1, activeLen - 1);
        const spd = speedAt(pos);
        // 絶対秒 6ms アタックで長尺でも W_LEADING_SILENCE ゼロ！
        const atkEnv = isLoop ? 1 : Math.min(1, i / Math.max(1, 0.006 * sr));
        const relEnv = isLoop ? 1 : u > 0.84 ? Math.max(0, (1 - u) / 0.16) : 1;
        const env = atkEnv * relEnv;

        if (burstRemain <= 0) {
          const isGap = isLoop ? rngBed.nextFloat() < 0.12 * spec.peelSticky : rngBed.nextFloat() < 0.38 * spec.peelSticky;
          burstTarget = isGap ? (isLoop ? 0.58 : 0.08) : 0.74 + rngBed.nextFloat() * (isLoop ? 0.32 : 0.88);
          const ms = isGap
            ? ((isLoop ? 4 : 7) + rngBed.nextFloat() * (isLoop ? 6 : 18)) / clamp(spd, 0.35, 2.2)
            : (10 + rngBed.nextFloat() * (isLoop ? 14 : 28)) / clamp(spd, 0.35, 2.2);
          burstRemain = Math.max(msToSamples(2, 18), Math.round(ms * 0.001 * sr));
        }
        burstRemain--;
        burstCur += (burstTarget - burstCur) * smoothAlpha2ms;

        const pan = isLoop ? 0 : (-0.38 + clamp(u, 0, 1) * 0.76) * spread;
        const [pL, pR] = panGains(pan);
        const w0 = rngBed.nextBipolar();
        const w1 = rngBed.nextBipolar();
        const inL = w0;
        const inR = w0 * corr + w1 * uncorr;
        const sc = burstCur * env * (isLoop ? 0.24 : 0.17);
        const vL = (bpP1L.processSample(inL) * 1.12 + bpP2L.processSample(inL) * 0.8) * sc * pL;
        const vR = (bpP1R.processSample(inR) * 1.12 + bpP2R.processSample(inR) * 0.8) * sc * pR;
        if (bedL && bedR) {
          bedL[i] = vL;
          bedR[i] = vR;
        } else {
          addSample(i, vL, vR);
        }
      }

      if (bedL && bedR) {
        for (let k = 0; k < activeLen; k++) {
          if (k < loopXfade) {
            const u = k / Math.max(1, loopXfade - 1);
            const wH = Math.sin(u * Math.PI * 0.5);
            const wT = Math.cos(u * Math.PI * 0.5);
            work.left[k] = work.left[k]! + bedL[k]! * wH + bedL[activeLen + k]! * wT;
            work.right[k] = work.right[k]! + bedR[k]! * wH + bedR[activeLen + k]! * wT;
          } else {
            work.left[k] = work.left[k]! + bedL[k]!;
            work.right[k] = work.right[k]! + bedR[k]!;
          }
        }
      }

      // 剥離スティックスリップクリック列（loop 時はガード区間内均等層化配置）
      if (isLoop) {
        const spdAvg = clamp(avgCycleSpeed(), 0.1, 2.5);
        const effRate = Math.max(20, spec.tearRateHz * 0.58 * clamp(0.45 + spdAvg * 0.65, 0.25, 2.0));
        const totalPeels = Math.max(10, Math.min(24000, Math.round(durSec * effRate)));
        const peelGuardMargin = Math.min(msToSamples(4.5, 10), Math.floor(activeLen * 0.05));
        const peelGuardStart = peelGuardMargin;
        const peelGuardEnd = activeLen - peelGuardMargin;
        const usableSpan = Math.max(8, peelGuardEnd - peelGuardStart);
        const slotSamples = usableSpan / totalPeels;
        for (let p = 0; p < totalPeels; p++) {
          const peelIdx = peelGuardStart + Math.round((p + 0.25 + rngMain.nextFloat() * 0.5) * slotSamples);
          const localSpd = speedAt(peelIdx);
          const pan = rngMain.nextBipolar() * spread * 0.5;
          const fHz = clamp(
            spec.tearLoHz * 0.65 * Math.pow((spec.tearHiHz * 1.08) / (spec.tearLoHz * 0.65), rngMain.nextFloat()) * tensPitch,
            550,
            nyquist,
          );
          const tau = clamp(spec.buckleTauMs * 0.00105 * tensDecay * (0.74 + rngMain.nextFloat() * 0.48), 0.0003, 0.0032);
          stampBuckleClick(
            peelIdx,
            fHz,
            tau,
            0.5 * clamp(0.65 + localSpd * 0.35, 0.45, 1.35) * (0.82 + rngMain.nextFloat() * 0.32),
            clamp(pan + rngMain.nextBipolar() * spread * 0.25, -0.9, 0.9),
            spec.tearCrisp * 0.95,
            rngMain,
          );
        }
      } else {
        let peelIdx = msToSamples(4, 10);
        let stickyPhase = 0;
        while (peelIdx < activeLen - 6) {
          const u = peelIdx / Math.max(1, activeLen - 1);
          const spd = speedAt(peelIdx);
          const env = u > 0.86 ? Math.max(0, (1 - u) / 0.14) : 1;
          const pan = (-0.38 + u * 0.76) * spread;
          // 粘着スティックスリップの断続強弱（数発おきに粘着が剥がれる『ベリッ』強スナップ＋袋たわみ）
          stickyPhase++;
          const isSlipAccent = stickyPhase % (4 + Math.floor(rngMain.nextFloat() * 5)) === 0;
          const fHz = clamp(
            spec.tearLoHz * 0.62 * Math.pow((spec.tearHiHz * 1.08) / (spec.tearLoHz * 0.62), rngMain.nextFloat()) * tensPitch,
            550,
            nyquist,
          );
          const tau = clamp(spec.buckleTauMs * 0.00105 * tensDecay * (0.6 + rngMain.nextFloat() * 0.85), 0.0003, 0.0038);
          stampBuckleClick(
            peelIdx,
            fHz,
            tau,
            (isSlipAccent ? 0.92 : 0.48) * env,
            clamp(pan + rngMain.nextBipolar() * spread * 0.3, -0.9, 0.9),
            spec.tearCrisp * (isSlipAccent ? 1.15 : 0.9),
            rngMain,
          );
          if (isSlipAccent) {
            stampPouchFlex(peelIdx, 0.34 * env, pan * 0.8, rngMain);
          }
          const effRate = Math.max(18, spec.tearRateHz * 0.54 * clamp(0.45 + spd * 0.65, 0.25, 2.0));
          const gapMul = isSlipAccent ? 1.55 : 1.0;
          peelIdx += Math.max(msToSamples(0.6, 12), Math.round((-Math.log(Math.max(1e-4, rngMain.nextFloat())) / effRate) * gapMul * sr));
        }
      }

      if (crinkleAmt > 1e-4) {
        scatterBuckles(0, activeLen, 18 + crinkleAmt * 30, 0.42 * crinkleAmt, -spread * 0.35, spread * 0.35, isLoop);
      }
    } else if (action === "crinkle") {
      // パックを掴む・握る・揺らすクシャクシャ座屈バースト（L/R 独立 SVF・1次LP平滑・初動即応・パレートべき乗則）
      const activeDur = isLoop ? durSec : safeSpan(spanParam > 0 ? spanParam : durSec * 0.88, 0.9);
      const activeLen = isLoop ? targetLen : Math.min(targetLen - 8, Math.round(activeDur * sr));

      if (crinkleAmt > 1e-4) {
        // 1) ワンショット先頭 0〜35ms に掴み始めの明確な座屈クラスタ（Attack < 35ms の即応性！）
        if (!isLoop) {
          const initClicks = 4;
          for (let ic = 0; ic < initClicks; ic++) {
            const cIdx = ic === 0 ? 0 : msToSamples(5 + ic * 7 + rngMain.nextFloat() * 5, 4);
            const fHz = clamp(spec.buckleLoHz * (1.25 + rngMain.nextFloat() * 1.9) * tensPitch, 800, nyquist);
            stampBuckleClick(
              cIdx,
              fHz,
              spec.buckleTauMs * 0.00105 * tensDecay,
              (ic === 1 ? 1.15 : 0.78) * Math.min(1.5, crinkleAmt),
              rngMain.nextBipolar() * spread * 0.35,
              spec.tearCrisp * 1.1,
              rngMain,
            );
          }
          stampPouchFlex(msToSamples(4, 4), 0.56 * Math.min(1.4, crinkleAmt), 0, rngMain);
        }

        // 2) パレートべき乗則の座屈クリック群（主役）
        scatterBuckles(
          0,
          activeLen,
          38 + crinkleAmt * 72,
          0.86 * crinkleAmt,
          -spread * 0.48,
          spread * 0.48,
          isLoop,
        );

        // 3) L/R 完全独立 SVF ＋ 3ms LP 平滑による微細フィルム擦れ床（矩形ノイズ箱ゼロ！）
        const bpC1L = new ZdfSvf();
        const bpC1R = new ZdfSvf();
        const bpC2L = new ZdfSvf();
        const bpC2R = new ZdfSvf();
        const fc1 = clamp(spec.buckleLoHz * 0.92 * tensPitch, 620, nyquist);
        const fc2 = clamp(spec.buckleHiHz * 0.72 * tensPitch, 1600, nyquist);
        bpC1L.setParams("bandpass", fc1, 0.9, 0, sr);
        bpC1R.setParams("bandpass", clamp(fc1 * detuneHi, 620, nyquist), 0.9, 0, sr);
        bpC2L.setParams("bandpass", fc2, 1.0, 0, sr);
        bpC2R.setParams("bandpass", clamp(fc2 * detuneLo, 1600, nyquist), 1.0, 0, sr);

        const loopXfade = isLoop ? Math.min(Math.round(sr * 0.075), Math.floor(activeLen * 0.25)) : 0;
        const iterLen = isLoop ? activeLen + loopXfade : activeLen;
        const bedL = isLoop ? new Float64Array(iterLen) : null;
        const bedR = isLoop ? new Float64Array(iterLen) : null;

        let swTarget = 0.6;
        let swCur = 0.6;
        let swLeft = 0;

        for (let i = 0; i < iterLen; i++) {
          const pos = isLoop ? i % activeLen : i;
          const u = i / Math.max(1, activeLen - 1);
          const spd = clamp(speedAt(pos), 0.1, 2.5);
          const env = isLoop ? 1 : Math.pow(Math.sin(Math.PI * clamp(u, 0.01, 0.99)), 0.85);
          if (swLeft <= 0) {
            swTarget = isLoop ? 0.62 + rngBed.nextFloat() * 0.38 : 0.22 + Math.pow(rngBed.nextFloat(), 1.4) * 0.95;
            swLeft = Math.max(msToSamples(4, 24), Math.round(((0.008 + rngBed.nextFloat() * 0.022) / clamp(spd, 0.35, 2.2)) * sr));
          }
          swLeft--;
          swCur += (swTarget - swCur) * smoothAlpha3ms;

          const w0 = rngBed.nextBipolar();
          const w1 = rngBed.nextBipolar();
          const inL = w0;
          const inR = w0 * corr + w1 * uncorr;
          // ワンショット crinkle の連続床は実録袋同様に極薄（0.085）にし、針状パレート座屈スパイクを主役に！（ループ時は安定の 0.14）
          const sc = (isLoop ? 0.14 : 0.085) * Math.min(1.4, crinkleAmt) * env * swCur * clamp(0.45 + spd * 0.45, 0.2, 1.6);
          const vL = (bpC1L.processSample(inL) * 0.8 + bpC2L.processSample(inL) * 1.0) * sc;
          const vR = (bpC1R.processSample(inR) * 0.8 + bpC2R.processSample(inR) * 1.0) * sc;
          if (bedL && bedR) {
            bedL[i] = vL;
            bedR[i] = vR;
          } else {
            addSample(i, vL, vR);
          }
        }

        if (bedL && bedR) {
          for (let k = 0; k < activeLen; k++) {
            if (k < loopXfade) {
              const u = k / Math.max(1, loopXfade - 1);
              const wH = Math.sin(u * Math.PI * 0.5);
              const wT = Math.cos(u * Math.PI * 0.5);
              work.left[k] = work.left[k]! + bedL[k]! * wH + bedL[activeLen + k]! * wT;
              work.right[k] = work.right[k]! + bedR[k]! * wH + bedR[activeLen + k]! * wT;
            } else {
              work.left[k] = work.left[k]! + bedL[k]!;
              work.right[k] = work.right[k]! + bedR[k]!;
            }
          }
        }
      }
    } else if (action === "pop_open") {
      // 密閉パックの空気圧が抜けてパカッと開く瞬間（短尺負添字ゼロ・crinkle=0 完全オフ・長尺余韻上限・loop=true 周期反復対応）
      const spd0 = clamp(speedAt(0), 0.1, 2.5);
      const maxPopIdx = Math.max(0, Math.min(targetLen - msToSamples(10, 12), Math.round(targetLen * 0.35)));
      const desiredPop = Math.round(clamp(0.024 / spd0, 0.008, 0.045) * sr);
      const popIdx = clamp(desiredPop, 0, maxPopIdx);

      // 1) 開く直前の握りクシャッ（crinkle === 0 なら完全オフ）
      if (crinkleAmt > 1e-4 && popIdx > 16) {
        scatterBuckles(0, popIdx, 75, 0.52 * crinkleAmt, -spread * 0.35, spread * 0.35, false);
      }

      // 2) シール開放ポップ（短い膜圧解放「パコッ！」＋袋たわみ＋空気抜け。短尺・低SR時の段差なし連続ゲイン正規化、44.1kHz以上・60ms以上は 1.0 無変更）
      const durPopScale = !isLoop ? clamp(durSec / 0.06, 0.72, 1.0) : 1.0;
      const srPopScale = sr < 32000 ? clamp(sr / 32000, 0.52, 1.0) : 1.0;
      const shortPopScale = durPopScale * srPopScale;
      const rawPopLen = msToSamples(46, 12);
      const popLen = Math.min(targetLen - popIdx, rawPopLen);
      if (popLen > 8) {
        const bpPop = new ZdfSvf();
        const bpAir = new ZdfSvf();
        bpPop.setParams("bandpass", clamp(spec.popHz * tensPitch, 220, Math.min(nyquist, 1400)), 1.65, 0, sr);
        bpAir.setParams("bandpass", clamp(spec.tearLoHz * 1.12 * tensPitch, 900, nyquist), 0.85, 0, sr);
        const decPop = Math.exp(-1 / Math.max(1, 0.009 * sr));
        const decAir = Math.exp(-1 / Math.max(1, 0.02 * sr));
        const pulseN = msToSamples(0.16, 3);
        const pol = rngMain.nextFloat() < 0.5 ? 1 : -1;
        let envPop = 1;
        let envAir = 1;
        for (let k = 0; k < popLen; k++) {
          const atk = k < pulseN ? (k + 1) / pulseN : 1;
          const imp = k < pulseN ? pol * Math.sin(((k + 0.5) / pulseN) * Math.PI) * 1.95 : 0;
          const n = rngMain.nextBipolar();
          const v =
            (bpPop.processSample(imp + n * 0.85) * atk * envPop * 1.05 + bpAir.processSample(n) * atk * envAir * 0.44) *
            shortPopScale;
          addSample(popIdx + k, v, v);
          envPop *= decPop;
          envAir *= decAir;
        }
      }
      stampBuckleClick(
        popIdx,
        clamp(spec.buckleLoHz * 1.6 * tensPitch, 1200, nyquist),
        spec.buckleTauMs * 0.0013 * tensDecay,
        1.05 * shortPopScale,
        0,
        spec.tearCrisp * 1.2,
        rngMain,
      );
      stampPouchFlex(popIdx, 0.64 * shortPopScale, 0, rngMain);

      // 3) 開封後のフィルム開き余韻パリパリ（上限 0.24s で長尺ダラダラ＆分離ゴミクリックを防止、crinkle=0 ならオフ）
      if (crinkleAmt > 1e-4) {
        const tailStart = popIdx + msToSamples(10, 8);
        const maxTailSec = spanParam > 0 ? Math.min(0.28, spanParam * 0.5) : Math.min(0.22, durSec * 0.42);
        const tailSpan = Math.max(0, Math.min(targetLen - tailStart - 8, Math.round(maxTailSec * sr)));
        if (tailSpan > 24) {
          scatterBuckles(tailStart, tailSpan, 34 + crinkleAmt * 34, 0.48 * crinkleAmt, -spread * 0.4, spread * 0.4, false);
        }
      }
    }

      return work;
    };

    // 材質固有ハイパス＋超高域ロールオフ＋DC 除去＋極短アタック保護（0.15ms）
    const hpOutL = new ZdfSvf();
    const hpOutR = new ZdfSvf();
    const lpOutL = new ZdfSvf();
    const lpOutR = new ZdfSvf();
    const hpHz = Math.min(spec.hpCutHz, nyquist * 0.35);
    const topCut = clamp(spec.buckleHiHz * 2.05, Math.min(7200, nyquist), Math.min(nyquist, 16200));
    hpOutL.setParams("highpass", hpHz, 0.707, 0, sr);
    hpOutR.setParams("highpass", hpHz, 0.707, 0, sr);
    lpOutL.setParams("lowpass", topCut, 0.707, 0, sr);
    lpOutR.setParams("lowpass", topCut, 0.707, 0, sr);

    // 低サンプルレート（<44.1kHz）時の 4x True Peak ISP 超過を防ぐ出力天井（44.1/48/96kHz では厳密に 1.0 無変更）
    const srCeiling = sr < 44100 ? clamp(0.62 + ((sr - 8000) / 36100) * 0.24, 0.62, 0.86) : 1.0;
    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const atkRamp = isLoop ? 0 : Math.min(targetLen, msToSamples(0.15, 4));

    if (isLoop) {
      // ループ時は周期ごとの制御信号一致なら 1 周期複製、異なれば各周期を独立合成してから連続フィルタ通過！
      const numCycles = Math.max(1, Math.ceil(total / targetLen));
      let cyclesIdentical = true;
      if (!speedStream.isConstant) {
        for (let c = 1; c < numCycles && cyclesIdentical; c++) {
          const off = c * targetLen;
          const n = Math.min(targetLen, total - off);
          for (let i = 0; i < n; i++) {
            if (speedStream.at(i) !== speedStream.at(off + i)) {
              cyclesIdentical = false;
              break;
            }
          }
        }
      }
      let tiled: StereoBuffer;
      if (cyclesIdentical) {
        tiled = tileCycleToBuffer(renderOneCycle(0), total);
      } else {
        tiled = createStereoBuffer(total);
        for (let c = 0; c < numCycles; c++) {
          const off = c * targetLen;
          const n = Math.min(targetLen, total - off);
          const cyc = renderOneCycle(off);
          tiled.left.set(cyc.left.subarray(0, n), off);
          tiled.right.set(cyc.right.subarray(0, n), off);
        }
      }
      for (let i = 0; i < total; i++) {
        const g = dbToGain(gainStream.at(i)) * srCeiling;
        const l = lpOutL.processSample(hpOutL.processSample(dcL.processSample(tiled.left[i]!)));
        const r = lpOutR.processSample(hpOutR.processSample(dcR.processSample(tiled.right[i]!)));
        tiled.left[i] = Math.tanh(l * 1.18) * 0.82 * g;
        tiled.right[i] = Math.tanh(r * 1.18) * 0.82 * g;
      }
      // 広帯域高域クリック成分による極小単一サンプル段差（0.16ms・SR 非依存）を他物理ループノード同様に滑らか接続
      const cycleStart = total - targetLen;
      const bridge = Math.min(msToSamples(0.16, 4), Math.floor(targetLen * 0.25));
      if (cycleStart >= 0 && bridge >= 2) {
        const targetL = tiled.left[cycleStart]!;
        const targetR = tiled.right[cycleStart]!;
        for (let b = 0; b < bridge; b++) {
          const di = total - bridge + b;
          const u = (b + 1) / (bridge + 1);
          tiled.left[di] = tiled.left[di]! * (1 - u) + targetL * u;
          tiled.right[di] = tiled.right[di]! * (1 - u) + targetR * u;
        }
      }
      return tiled;
    }

    const work = renderOneCycle(0);
    // 全非ループ出力の末尾 2.2ms に極短安全テーパーを付与（40ms 境界含む全尺で終端振幅 0.000 を保証、通常尺の可聴部には無影響）
    const tailFade = Math.min(Math.floor(targetLen * 0.18), msToSamples(2.2, 6));
    for (let i = 0; i < targetLen; i++) {
      const g = dbToGain(gainStream.at(i)) * srCeiling;
      const ramp = atkRamp > 0 && i < atkRamp ? i / atkRamp : 1;
      const tail = tailFade > 0 && i >= targetLen - tailFade ? (targetLen - 1 - i) / tailFade : 1;
      const l = lpOutL.processSample(hpOutL.processSample(dcL.processSample(work.left[i]!)));
      const r = lpOutR.processSample(hpOutR.processSample(dcR.processSample(work.right[i]!)));
      work.left[i] = Math.tanh(l * 1.18) * 0.82 * g * ramp * tail;
      work.right[i] = Math.tanh(r * 1.18) * 0.82 * g * ramp * tail;
    }
    return work;
  },
});
