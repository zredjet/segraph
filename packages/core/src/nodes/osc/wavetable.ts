// osc.wavetable — Serum 流マルチフレーム波形テーブル・10種ワープ・FM from B・Hyper Unison 発振器。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { defineNode, p } from "../define";
import { compileWavetableFormula, validateWavetableFormula } from "./formula";

const TABLE_SIZE = 512;
const NUM_FRAMES = 5;

export const WAVETABLE_BANKS = [
  "analog",
  "cyber",
  "glass",
  "monster",
  "acid",
  "vocal",
  "spectral",
  "metallic",
  "organic",
  "pwm_sync",
  "glitch",
  "sub_harm",
  "formant_growl",
  "crystal_bell",
] as const;

export type WavetableBankName = (typeof WAVETABLE_BANKS)[number];

export const WAVETABLE_WARP_MODES = [
  "asym",
  "sync",
  "bend",
  "mirror",
  "quantize",
  "remap",
  "pwm",
  "fm",
  "am",
  "rm",
] as const;

export type WavetableWarpMode = (typeof WAVETABLE_WARP_MODES)[number];

const BANK_CACHE = new Map<WavetableBankName, Float64Array[]>();
const FORMULA_TABLE_CACHE = new Map<string, Float64Array[]>();

function buildFormulaTables(rawFormula: string): Float64Array[] | null {
  const key = rawFormula.trim();
  if (!key) return null;
  const cached = FORMULA_TABLE_CACHE.get(key);
  if (cached) return cached;
  const compiled = compileWavetableFormula(key);
  if (!compiled.ok) return null;

  const frames: Float64Array[] = [];
  for (let f = 0; f < NUM_FRAMES; f++) {
    const z = f / (NUM_FRAMES - 1);
    const tbl = new Float64Array(TABLE_SIZE);
    let mean = 0;
    for (let i = 0; i < TABLE_SIZE; i++) {
      const x = i / TABLE_SIZE;
      const y = compiled.fn(x, z);
      tbl[i] = y;
      mean += y;
    }
    mean /= TABLE_SIZE;
    let peak = 0;
    for (let i = 0; i < TABLE_SIZE; i++) {
      const v = tbl[i]! - mean;
      tbl[i] = v;
      const av = Math.abs(v);
      if (av > peak) peak = av;
    }
    const inv = peak > 1e-6 ? 0.95 / peak : 1;
    for (let i = 0; i < TABLE_SIZE; i++) tbl[i] = tbl[i]! * inv;
    frames.push(tbl);
  }
  if (FORMULA_TABLE_CACHE.size > 128) FORMULA_TABLE_CACHE.clear();
  FORMULA_TABLE_CACHE.set(key, frames);
  return frames;
}

function buildBank(bank: WavetableBankName): Float64Array[] {
  const cached = BANK_CACHE.get(bank);
  if (cached) return cached;

  const frames: Float64Array[] = [];
  const tau = Math.PI * 2;
  const maxHarm = 28;

  for (let f = 0; f < NUM_FRAMES; f++) {
    const m = f / (NUM_FRAMES - 1); // 0..1
    const table = new Float64Array(TABLE_SIZE);
    let peak = 0;

    for (let i = 0; i < TABLE_SIZE; i++) {
      const ph = (i / TABLE_SIZE) * tau;
      let y = 0;

      for (let h = 1; h <= maxHarm; h++) {
        let amp = 0;
        let phaseOff = 0;
        switch (bank) {
          case "analog": {
            const saw = 1 / h;
            const tri = h % 2 === 1 ? 1 / (h * h) : 0;
            const sq = h % 2 === 1 ? 1 / h : 0;
            if (m < 0.33) {
              const u = m / 0.33;
              amp = (h === 1 ? 1 - u : 0) + tri * u * 1.4;
            } else if (m < 0.67) {
              const u = (m - 0.33) / 0.34;
              amp = tri * (1 - u) * 1.4 + saw * u;
            } else {
              const u = (m - 0.67) / 0.33;
              amp = saw * (1 - u) + sq * u * 0.95;
            }
            break;
          }
          case "cyber": {
            const peakH = 2 + m * 16;
            const formant = Math.exp(-Math.pow((h - peakH) / (2.0 + m * 2.5), 2));
            amp = (0.45 / Math.pow(h, 0.85)) + (formant * 0.72) / Math.sqrt(h);
            phaseOff = (h % 3) * m * 0.8;
            break;
          }
          case "glass": {
            const harmonicPeak = h === 1 ? 1.0 : Math.pow(Math.abs(Math.sin(h * (0.7 + m * 1.4))), 3) / Math.pow(h, 0.65);
            amp = harmonicPeak * (h <= 2 ? 1 : 0.35 + m * 0.85);
            break;
          }
          case "monster": {
            const f1 = 2 + m * 5;
            const f2 = 6 + (1 - m) * 10;
            const p1 = Math.exp(-Math.pow((h - f1) / 1.8, 2));
            const p2 = Math.exp(-Math.pow((h - f2) / 2.6, 2));
            amp = 0.5 / Math.pow(h, 0.9) + p1 * 0.85 + p2 * 0.55;
            phaseOff = h * 0.35;
            break;
          }
          case "acid": {
            const resH = 3 + m * 18;
            const res = 1 + 3.2 * Math.exp(-Math.pow((h - resH) / 1.9, 2));
            amp = (1 / Math.pow(h, 0.85)) * res;
            break;
          }
          case "vocal": {
            const f1 = 2.5 + Math.sin(m * Math.PI) * 3.5;
            const f2 = 5.5 + m * 13;
            const v1 = Math.exp(-Math.pow((h - f1) / 1.6, 2));
            const v2 = Math.exp(-Math.pow((h - f2) / 2.4, 2));
            amp = 0.25 / h + v1 * 0.9 + v2 * 0.65;
            break;
          }
          case "spectral": {
            // 移動コムノッチ＋位相分散のホログラフィック SF スペクトル波形
            const notch = 0.5 + 0.5 * Math.cos(h * (0.65 + m * 1.35) - m * Math.PI * 2);
            amp = (0.85 * Math.pow(notch, 1.8)) / Math.pow(h, 0.68);
            phaseOff = h * h * 0.04 * (0.5 + m);
            break;
          }
          case "metallic": {
            // 非整数ベル／刃物共鳴クラスターを強調する金属ウェーブテーブル
            const c1 = Math.exp(-Math.pow((h - (3 + m * 4)) / 1.2, 2));
            const c2 = Math.exp(-Math.pow((h - (9 + m * 6)) / 1.6, 2));
            const c3 = Math.exp(-Math.pow((h - (17 + m * 8)) / 2.2, 2));
            amp = (h === 1 ? 0.55 : 0.12 / Math.sqrt(h)) + c1 * 0.75 + c2 * 0.65 + c3 * 0.5;
            phaseOff = ((h * 7) % 11) * 0.55;
            break;
          }
          case "organic": {
            // 温かいリード・チェロ系の奇数優位→偶数混在フォルマント推移
            const oddBoost = h % 2 === 1 ? 1.0 : 0.25 + m * 0.75;
            const body = 1 + 1.4 * Math.exp(-Math.pow((h - (2.2 + m * 3.5)) / 1.7, 2));
            amp = (oddBoost * body) / Math.pow(h, 1.15 - m * 0.25);
            phaseOff = h * 0.15 * m;
            break;
          }
          case "pwm_sync": {
            // 擬似ハードシンク＋パルス幅変化の定番リード／レーザー波形
            const syncRatio = 1.4 + m * 4.2;
            const sinc = Math.abs(Math.sin((h / syncRatio) * Math.PI)) / Math.max(0.4, Math.abs((h / syncRatio) * Math.PI - Math.PI * 0.5));
            amp = (0.35 / h) + (0.9 * Math.min(1.5, sinc)) / Math.pow(h, 0.55);
            phaseOff = h * m * 0.45;
            break;
          }
          case "glitch": {
            // デジタル段差・エイリアス風の跳躍倍音クラスタ
            const bitMask = ((h * 13 + f * 7) & 3) === 0 ? 1.2 : 0.18;
            const jump = Math.exp(-Math.pow((h - (4 + ((f * 5) % 16))) / 1.4, 2));
            amp = (bitMask / Math.pow(h, 0.72)) + jump * 0.85;
            phaseOff = ((h * 3 + f * 5) % 6) * 1.05;
            break;
          }
          case "sub_harm": {
            // クリーン重低音サブ→2/3/5 次倍音＋グロウル中低域へ連続移行
            const sub = h === 1 ? 1.25 : 0;
            const lowHarm = h <= 5 ? (m * 0.75) / Math.pow(h, 0.7) : 0;
            const growl = h >= 6 && h <= 14 ? (m * m * 0.35) / Math.sqrt(h - 4) : 0;
            amp = sub + lowHarm + growl;
            break;
          }
          case "formant_growl": {
            // Serum 定番の顎が開くモンスター／ダブステップ系 3 峰グロウル
            const f1 = 2.0 + m * 4.2;
            const f2 = 6.5 + Math.pow(m, 0.8) * 11.5;
            const f3 = 18.0 - m * 5.0;
            const p1 = Math.exp(-Math.pow((h - f1) / 1.25, 2));
            const p2 = Math.exp(-Math.pow((h - f2) / 1.75, 2));
            const p3 = Math.exp(-Math.pow((h - f3) / 2.1, 2));
            amp = (0.42 / Math.pow(h, 0.78)) + p1 * 1.05 + p2 * 0.92 + p3 * 0.52;
            phaseOff = (h % 2 === 0 ? 0.8 : -0.4) * m;
            break;
          }
          case "crystal_bell": {
            // 澄んだ高次クリスタル・UI チャイム（基音＋煌びやかな高域ピーク）
            const shimmer = Math.exp(-Math.pow((h - (7 + m * 14)) / 2.2, 2));
            const octs = h === 1 || h === 2 || h === 4 || h === 8 ? 0.9 / Math.pow(h, 0.55) : 0;
            amp = octs + shimmer * (0.45 + m * 0.75) / Math.pow(h, 0.45);
            phaseOff = h * 0.22;
            break;
          }
        }
        // 高次ギブスリンギングを軽く丸める
        const rolloff = Math.cos((Math.PI * 0.5 * (h - 1)) / maxHarm);
        y += Math.sin(ph * h + phaseOff) * amp * rolloff;
      }

      table[i] = y;
      const ay = Math.abs(y);
      if (ay > peak) peak = ay;
    }

    const invPeak = peak > 1e-9 ? 0.95 / peak : 1;
    for (let i = 0; i < TABLE_SIZE; i++) table[i] = table[i]! * invPeak;
    frames.push(table);
  }

  BANK_CACHE.set(bank, frames);
  return frames;
}

function readTable(table: Float64Array, phase01: number): number {
  const pos = (phase01 - Math.floor(phase01)) * TABLE_SIZE;
  const i0 = Math.floor(pos) & (TABLE_SIZE - 1);
  const i1 = (i0 + 1) & (TABLE_SIZE - 1);
  const frac = pos - Math.floor(pos);
  return table[i0]! + (table[i1]! - table[i0]!) * frac;
}

/** Serum 流 10 種位相ワープ関数（GUI ライブビューア・osc.resynth と完全共有）。 */
export function applyWavetablePhaseWarp(
  pRaw: number,
  warpMode: WavetableWarpMode,
  warp: number,
  fmSig = 0,
): { phase: number; envMult: number; postAm: number; postRm: number } {
  const w = clamp(warp, -0.95, 0.95);
  switch (warpMode) {
    case "asym": {
      const split = 0.5 + w * 0.44;
      const phase =
        pRaw < split
          ? (pRaw / Math.max(0.02, split)) * 0.5
          : 0.5 + ((pRaw - split) / Math.max(0.02, 1 - split)) * 0.5;
      return { phase, envMult: 1, postAm: 1, postRm: 1 };
    }
    case "sync": {
      const mult = 1 + Math.abs(w) * 7.0;
      const rawSync = pRaw * mult;
      const phase = rawSync - Math.floor(rawSync);
      // 負の warp で Windowed Sync（周期端のクリックを滑らかに包む）
      const envMult = w < -0.001 ? 0.5 - 0.5 * Math.cos(Math.PI * 2 * pRaw) : 1;
      return { phase, envMult, postAm: 1, postRm: 1 };
    }
    case "bend": {
      const exp = Math.pow(4.5, -w);
      const centered = pRaw < 0.5 ? pRaw * 2 : (1 - pRaw) * 2;
      const bent = Math.pow(clamp(centered, 0, 1), exp) * 0.5;
      const phase = pRaw < 0.5 ? bent : 1 - bent;
      return { phase, envMult: 1, postAm: 1, postRm: 1 };
    }
    case "mirror": {
      const amt = Math.abs(w);
      const mirrored = pRaw < 0.5 ? pRaw * 2 : (1 - pRaw) * 2;
      const shifted = (mirrored + (w < 0 ? 0.5 : 0)) % 1;
      const phase = pRaw * (1 - amt) + shifted * amt;
      return { phase, envMult: 1, postAm: 1, postRm: 1 };
    }
    case "quantize": {
      const amt = Math.abs(w);
      if (amt < 0.005) return { phase: pRaw, envMult: 1, postAm: 1, postRm: 1 };
      const steps = Math.max(2, Math.round(2 + (1 - amt) * 30));
      const phase = Math.floor(pRaw * steps) / steps;
      return { phase, envMult: 1, postAm: 1, postRm: 1 };
    }
    case "remap": {
      const phase = pRaw + w * 0.28 * Math.sin(Math.PI * 2 * pRaw * 2);
      return { phase: phase - Math.floor(phase), envMult: 1, postAm: 1, postRm: 1 };
    }
    case "pwm": {
      const width = clamp(1 - Math.abs(w) * 0.88, 0.06, 1);
      if (pRaw < width) {
        return { phase: pRaw / width, envMult: 1, postAm: 1, postRm: 1 };
      }
      return { phase: 0, envMult: 0, postAm: 1, postRm: 1 };
    }
    case "fm": {
      const mod = fmSig !== 0 ? fmSig : Math.sin(Math.PI * 2 * pRaw * 2);
      const phase = pRaw + mod * w * 1.6;
      return { phase: phase - Math.floor(phase), envMult: 1, postAm: 1, postRm: 1 };
    }
    case "am": {
      const amt = Math.abs(w);
      const mod = fmSig !== 0 ? fmSig : Math.sin(Math.PI * 2 * pRaw * 2);
      const postAm = 1 - amt + amt * (0.5 + 0.5 * clamp(mod, -1, 1));
      return { phase: pRaw, envMult: 1, postAm, postRm: 1 };
    }
    case "rm": {
      const amt = Math.abs(w);
      const mod = fmSig !== 0 ? fmSig : Math.sin(Math.PI * 2 * pRaw * 2);
      const postRm = 1 - amt + amt * clamp(mod, -1, 1);
      return { phase: pRaw, envMult: 1, postAm: 1, postRm };
    }
  }
}

/** GUI ライブビジュアライザ用：現在バンク（またはカスタム数式）の 1 周期波形＋全フレーム俯瞰をサンプリングする。 */
export function sampleWavetablePreview(
  bank: string,
  morph: number,
  warpMode: string = "asym",
  warp = 0,
  points = 128,
  formula = "",
): { active: number[]; frames: number[][]; formulaError?: string } {
  const safeBank: WavetableBankName = (WAVETABLE_BANKS as readonly string[]).includes(bank)
    ? (bank as WavetableBankName)
    : "cyber";
  const safeMode: WavetableWarpMode = (WAVETABLE_WARP_MODES as readonly string[]).includes(warpMode)
    ? (warpMode as WavetableWarpMode)
    : "asym";
  const fErr = formula.trim() ? validateWavetableFormula(formula) : null;
  const tables = (!fErr && buildFormulaTables(formula)) || buildBank(safeBank);
  const m = clamp(morph, 0, 1);
  const fPos = m * (NUM_FRAMES - 1);
  const f0 = Math.min(NUM_FRAMES - 1, Math.floor(fPos));
  const f1 = Math.min(NUM_FRAMES - 1, f0 + 1);
  const fFrac = fPos - f0;

  const active: number[] = new Array(points);
  for (let i = 0; i < points; i++) {
    const pRaw = i / points;
    const wRes = applyWavetablePhaseWarp(pRaw, safeMode, warp, 0);
    const s0 = readTable(tables[f0]!, wRes.phase);
    const s1 = readTable(tables[f1]!, wRes.phase);
    active[i] = (s0 + (s1 - s0) * fFrac) * wRes.envMult * wRes.postAm * wRes.postRm;
  }

  const frames: number[][] = tables.map((tbl) => {
    const arr: number[] = new Array(points);
    for (let i = 0; i < points; i++) {
      const pRaw = i / points;
      const wRes = applyWavetablePhaseWarp(pRaw, safeMode, warp, 0);
      arr[i] = readTable(tbl, wRes.phase) * wRes.envMult * wRes.postAm * wRes.postRm;
    }
    return arr;
  });

  return { active, frames, ...(fErr ? { formulaError: fErr } : {}) };
}

export default defineNode({
  type: "osc.wavetable",
  summary:
    "14 バンク×10 種ワープ（Sync/Bend/Mirror/Quantize/FM from B/AM/RM）＋最大 9 声 Hyper Unison を備えた Serum 流ウェーブテーブル音源",
  inputs: {
    fmIn: { optional: true, doc: "オーディオレート FM/AM/RM 変調用の外部入力（Serum の FM from B 相当）" },
  },
  params: {
    bank: p.enum({
      values: WAVETABLE_BANKS,
      default: "cyber",
      doc: "波形テーブルバンク（14 種：analog/cyber/glass/monster/acid/vocal/spectral/metallic/organic/pwm_sync/glitch/sub_harm/formant_growl/crystal_bell）",
    }),
    formula: p.string({
      default: "",
      placeholder: "sin(tau*x) + 0.5*sin(tau*x*(2 + z*6))",
      validate: validateWavetableFormula,
      doc: "カスタム波形数式（Serum Formula 相当。空なら bank を使用。変数: x=位相0..1, z=フレーム0..1, pi, tau）",
    }),
    freq: p.number({
      default: 165,
      min: 20,
      max: 6000,
      hardMin: 10,
      hardMax: 14000,
      unit: "Hz",
      curve: "exp",
      doc: "基本周波数",
    }),
    morph: p.number({
      default: 0.35,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      doc: "5 フレーム波形間の連続モーフィング位置（WT Pos）",
    }),
    warpMode: p.enum({
      values: WAVETABLE_WARP_MODES,
      default: "asym",
      doc: "位相ワープ方式（asym=非対称曲げ, sync=ハードシンク, bend=中央曲げ, mirror=折り返し, quantize=階段化, remap=S字歪み, pwm=パルス幅, fm/am/rm=外部入力変調）",
    }),
    warp: p.number({
      default: 0,
      min: -0.85,
      max: 0.85,
      hardMin: -0.95,
      hardMax: 0.95,
      doc: "選択したワープ方式の変形強度（sync は負値でウィンドウ付きシンク）",
    }),
    fmAmount: p.number({
      default: 0,
      min: 0,
      max: 4,
      hardMin: 0,
      hardMax: 8,
      doc: "fmIn 入力からの追加オーディオレート FM 深度（他ワープ方式と併用可能）",
    }),
    unison: p.int({
      default: 3,
      min: 1,
      max: 9,
      hardMin: 1,
      hardMax: 9,
      doc: "Hyper Unison 重ねボイス数（最大 9 声）",
    }),
    detune: p.number({
      default: 14,
      min: 0,
      max: 80,
      hardMin: 0,
      hardMax: 150,
      unit: "cents",
      doc: "ユニゾンボイス間のデチューン幅",
    }),
    detuneCurve: p.enum({
      values: ["linear", "exp", "super"],
      default: "linear",
      doc: "ユニゾン配置カーブ（linear=均等, exp=中央寄り密, super=SuperSaw 型外広がり）",
    }),
    stack: p.enum({
      values: ["none", "sub", "oct_up", "fifth", "power"],
      default: "none",
      doc: "ユニゾンボイスのオクターブ／5 度スタック（sub=-1oct混在, oct_up=+1oct, fifth=+7st, power=パワーコード）",
    }),
    phaseRand: p.number({
      default: 1,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ユニゾン初期位相ランダム度（0 でアタック完全揃え、1 で豊かな位相分散）",
    }),
    spread: p.number({
      default: 0.6,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "ユニゾンのステレオ広がり",
    }),
    seed: p.int({
      default: 0,
      min: 0,
      max: 999999,
      doc: "初期位相の乱数種",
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
    bank: "cyber",
    freq: { from: 110, to: 220, start: 0, end: 0.65, ease: "inOutQuad", curve: "exp" },
    morph: { from: 0.05, to: 0.95, start: 0, end: 0.65, ease: "outQuad" },
    warpMode: "asym",
    warp: { from: -0.3, to: 0.45, start: 0, end: 0.65 },
    unison: 3,
    detune: 16,
    spread: 0.65,
    seed: 12,
  },
  process(ctx) {
    const bank = ctx.enum("bank") as WavetableBankName;
    const formula = ctx.string("formula");
    const frames = buildFormulaTables(formula) ?? buildBank(bank);
    const freqStream = ctx.number("freq");
    const morphStream = ctx.number("morph");
    const warpMode = ctx.enum("warpMode") as WavetableWarpMode;
    const warpStream = ctx.number("warp");
    const fmAmountStream = ctx.number("fmAmount");
    const unison = ctx.int("unison");
    const detuneStream = ctx.number("detune");
    const detuneCurve = ctx.enum("detuneCurve");
    const stack = ctx.enum("stack");
    const phaseRand = clamp(ctx.number("phaseRand").first(), 0, 1);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");
    const fmBuf = ctx.inputs.fmIn;

    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const prng = new Prng(seedMix(seed, 0x7a7e0001));

    const phases = new Float64Array(unison);
    const voiceOffsets = new Float64Array(unison);
    const voicePitchMult = new Float64Array(unison);
    const panL = new Float64Array(unison);
    const panR = new Float64Array(unison);

    for (let v = 0; v < unison; v++) {
      // 既定（phaseRand=1, detuneCurve=linear, stack=none）で既存回帰ハッシュと完全ビット一致
      const rnd = v === 0 ? 0 : prng.nextFloat();
      phases[v] = phaseRand === 1 ? rnd : rnd * phaseRand;
      const normPos = unison === 1 ? 0 : (v / (unison - 1)) * 2 - 1;
      if (detuneCurve === "exp") {
        voiceOffsets[v] = Math.sign(normPos) * Math.pow(Math.abs(normPos), 1.65);
      } else if (detuneCurve === "super") {
        voiceOffsets[v] = Math.sign(normPos) * Math.pow(Math.abs(normPos), 0.72);
      } else {
        voiceOffsets[v] = normPos;
      }

      let pMult = 1;
      if (stack === "sub" && v % 2 === 1) pMult = 0.5;
      else if (stack === "oct_up" && v % 2 === 1) pMult = 2.0;
      else if (stack === "fifth" && v % 3 === 2) pMult = 1.4983070768766815; // 2^(7/12)
      else if (stack === "power") {
        if (v % 3 === 1) pMult = 0.5;
        else if (v % 3 === 2) pMult = 1.4983070768766815;
      }
      voicePitchMult[v] = pMult;

      const [gL, gR] = panGains(normPos * spread);
      panL[v] = gL;
      panR[v] = gR;
    }

    const normGain = 1 / Math.sqrt(unison);
    const useLegacyFastPath =
      !ctx.loop && warpMode === "asym" && !fmBuf && stack === "none" && fmAmountStream.isConstant && fmAmountStream.first() === 0;
    const snapLoopHz = ctx.loop && freqStream.isConstant && detuneStream.isConstant;
    const loopVoiceHz = new Float64Array(unison);
    if (snapLoopHz) {
      const baseConst = clamp(freqStream.first(), 10, sr * 0.45);
      const detConst = Math.max(0, detuneStream.first());
      for (let v = 0; v < unison; v++) {
        const rawHz = clamp(baseConst * voicePitchMult[v]! * Math.pow(2, (voiceOffsets[v]! * detConst) / 1200), 5, sr * 0.48);
        loopVoiceHz[v] = Math.max(1, Math.round(rawHz * ctx.duration)) / Math.max(1e-6, ctx.duration);
      }
    }

    for (let i = 0; i < total; i++) {
      const baseHz = clamp(freqStream.at(i), 10, sr * 0.45);
      const morph = clamp(morphStream.at(i), 0, 1);
      const warp = clamp(warpStream.at(i), -0.95, 0.95);
      const detune = Math.max(0, detuneStream.at(i));
      const g = dbToGain(gainStream.at(i)) * normGain;

      const fPos = morph * (NUM_FRAMES - 1);
      const f0 = Math.min(NUM_FRAMES - 1, Math.floor(fPos));
      const f1 = Math.min(NUM_FRAMES - 1, f0 + 1);
      const fFrac = fPos - f0;
      const tbl0 = frames[f0]!;
      const tbl1 = frames[f1]!;

      let sumL = 0;
      let sumR = 0;

      if (useLegacyFastPath) {
        const split = 0.5 + warp * 0.44;
        for (let v = 0; v < unison; v++) {
          const pRaw = phases[v]!;
          const warped =
            pRaw < split
              ? (pRaw / Math.max(0.02, split)) * 0.5
              : 0.5 + ((pRaw - split) / Math.max(0.02, 1 - split)) * 0.5;
          const s0 = readTable(tbl0, warped);
          const s1 = readTable(tbl1, warped);
          const sample = s0 + (s1 - s0) * fFrac;
          sumL += sample * panL[v]!;
          sumR += sample * panR[v]!;

          const cents = voiceOffsets[v]! * detune;
          const hz = baseHz * Math.pow(2, cents / 1200);
          let nextP = pRaw + hz / sr;
          if (nextP >= 1) nextP -= Math.floor(nextP);
          phases[v] = nextP;
        }
      } else {
        const fmSig = fmBuf ? 0.5 * (fmBuf.left[i]! + fmBuf.right[i]!) : 0;
        const extraFm = fmBuf ? clamp(fmAmountStream.at(i), 0, 8) : 0;
        for (let v = 0; v < unison; v++) {
          const pRaw = phases[v]!;
          const pMod = extraFm > 0 ? pRaw + fmSig * extraFm * 0.5 : pRaw;
          const pIn = pMod - Math.floor(pMod);
          const wRes = applyWavetablePhaseWarp(pIn, warpMode, warp, fmSig);
          const s0 = readTable(tbl0, wRes.phase);
          const s1 = readTable(tbl1, wRes.phase);
          const sample = (s0 + (s1 - s0) * fFrac) * wRes.envMult * wRes.postAm * wRes.postRm;
          sumL += sample * panL[v]!;
          sumR += sample * panR[v]!;

          const hz = snapLoopHz
            ? loopVoiceHz[v]!
            : clamp(baseHz * voicePitchMult[v]! * Math.pow(2, (voiceOffsets[v]! * detune) / 1200), 5, sr * 0.48);
          let nextP = pRaw + hz / sr;
          if (nextP >= 1) nextP -= Math.floor(nextP);
          phases[v] = nextP;
        }
      }

      out.left[i] = sumL * g;
      out.right[i] = sumR * g;
    }

    return out;
  },
});
