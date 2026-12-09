// phys.crunch — 荷重で硬い粒・殻・枝・氷殻が噛み合って『ザリッ・ザクッ・バリッ！』と潰れる瞬間を専用合成する噛み込み・踏み砕き物理モデル。

import { clamp, createStereoBuffer, dbToGain, panGains } from "../../dsp/buffer";
import { Prng, seedMix } from "../../dsp/prng";
import { DcBlocker, ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

interface CrunchSpec {
  readonly sweepStartHz: number;
  readonly sweepEndHz: number;
  readonly bodyLoHz: number;
  readonly bodyMidHz: number;
  readonly lpCutHz: number;
  readonly qVal: number;
  readonly burstClicks: number;
  readonly clickTauMs: number;
  readonly ratchetMinMs: number;
  readonly ratchetMaxMs: number;
  readonly sustainRate: number;
  readonly thumpHz: number;
  readonly thumpLevel: number;
  readonly squeak: boolean;
}

const CRUNCH_SPECS: Readonly<Record<string, CrunchSpec>> = {
  gravel_bite:   { sweepStartHz: 4100, sweepEndHz: 1080, bodyLoHz: 740,  bodyMidHz: 2350, lpCutHz: 7200,  qVal: 1.75, burstClicks: 28, clickTauMs: 1.55, ratchetMinMs: 2.4, ratchetMaxMs: 8.8,  sustainRate: 340, thumpHz: 165, thumpLevel: 0.58, squeak: false },
  crust_snow:    { sweepStartHz: 3400, sweepEndHz: 920,  bodyLoHz: 620,  bodyMidHz: 1950, lpCutHz: 6800,  qVal: 1.55, burstClicks: 34, clickTauMs: 1.85, ratchetMinMs: 2.0, ratchetMaxMs: 7.2,  sustainRate: 420, thumpHz: 130, thumpLevel: 0.55, squeak: true  },
  dry_leaves:    { sweepStartHz: 5800, sweepEndHz: 1650, bodyLoHz: 1250, bodyMidHz: 3900, lpCutHz: 10500, qVal: 1.35, burstClicks: 36, clickTauMs: 1.9,  ratchetMinMs: 1.8, ratchetMaxMs: 6.5,  sustainRate: 390, thumpHz: 145, thumpLevel: 0.28, squeak: false },
  bone_crush:    { sweepStartHz: 4600, sweepEndHz: 980,  bodyLoHz: 480,  bodyMidHz: 1850, lpCutHz: 7600,  qVal: 1.95, burstClicks: 18, clickTauMs: 2.4,  ratchetMinMs: 3.5, ratchetMaxMs: 11.0, sustainRate: 180, thumpHz: 155, thumpLevel: 0.72, squeak: false },
  wood_splinter: { sweepStartHz: 4200, sweepEndHz: 860,  bodyLoHz: 440,  bodyMidHz: 1680, lpCutHz: 7800,  qVal: 1.85, burstClicks: 22, clickTauMs: 2.6,  ratchetMinMs: 3.2, ratchetMaxMs: 10.5, sustainRate: 220, thumpHz: 150, thumpLevel: 0.68, squeak: false },
  shell_crunch:  { sweepStartHz: 6200, sweepEndHz: 1750, bodyLoHz: 1150, bodyMidHz: 3600, lpCutHz: 10800, qVal: 2.1,  burstClicks: 26, clickTauMs: 1.35, ratchetMinMs: 2.2, ratchetMaxMs: 7.5,  sustainRate: 280, thumpHz: 195, thumpLevel: 0.42, squeak: false },
};

export default defineNode({
  type: "phys.crunch",
  summary: "荷重で砂利・凍雪・落ち葉・骨・木片・甲殻が噛み合って『ザリッ・ザクッ・バリッ！』と潰れる瞬間を専用合成する噛み込み物理モデル",
  inputs: {},
  params: {
    material: p.enum({
      values: ["gravel_bite", "crust_snow", "dry_leaves", "bone_crush", "wood_splinter", "shell_crunch"],
      default: "gravel_bite",
      doc: "噛み砕き材質（gravel_bite=砂利のザリッ噛み込み, crust_snow=凍雪ザクッ, dry_leaves=落ち葉＆小枝バリッ, bone_crush=骨粉砕, wood_splinter=木片潰れ, shell_crunch=甲殻パリッ）",
    }),
    force: p.number({
      default: 0.9,
      min: 0,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      doc: "踏み込み・圧潰荷重（急上昇する瞬間に下降噛み込みアバランチを発火。keys や env.curve からの mod 変調で連続歩行にも同期可能）",
    }),
    bite: p.number({
      default: 0.9,
      min: 0.1,
      max: 1.5,
      hardMin: 0,
      hardMax: 2.0,
      animatable: false,
      doc: "噛み込み瞬間の歯切れ・下降スウィープ咬合の強さ",
    }),
    coarseness: p.number({
      default: 0.8,
      min: 0.2,
      max: 1.5,
      hardMin: 0.1,
      hardMax: 2.5,
      animatable: false,
      doc: "粒・破片の粗さ（大きいほど角張った粗いゴリッ・ザリッ、小さいほど細密なサクッ）",
    }),
    spread: p.number({
      default: 0.42,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "破片と噛み込み音のステレオ広がり",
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
    material: "gravel_bite",
    force: { keys: [[0, 1.0, "outQuad"], [0.16, 0.35, "inQuad"], [0.34, 0.04], [0.42, 0.95, "outQuad"], [0.64, 0.04]] },
    bite: 0.95,
    coarseness: 0.85,
    spread: 0.42,
    seed: 17,
  },
  process(ctx) {
    const material = ctx.enum("material");
    const spec = CRUNCH_SPECS[material] ?? CRUNCH_SPECS.gravel_bite!;
    const forceStream = ctx.number("force");
    const biteAmt = clamp(ctx.number("bite").first(), 0, 2.0);
    const coarse = clamp(ctx.number("coarseness").first(), 0.1, 2.5);
    const spread = clamp(ctx.number("spread").first(), 0, 1);
    const seed = ctx.int("seed");
    const gainStream = ctx.number("gain");

    const sr = ctx.sampleRate;
    const nyquist = sr * 0.44;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);
    const rng = new Prng(seedMix(seed, 5279));
    const tau = Math.PI * 2;
    const coarsePitch = clamp(Math.pow(0.8 / coarse, 0.42), 0.48, 1.85);
    const coarseTau = clamp(Math.pow(coarse / 0.8, 0.42), 0.5, 2.0);

    const stampBiteClick = (
      startIdx: number,
      fHz: number,
      tauSec: number,
      amp: number,
      panL: number,
      panR: number,
      qOverride?: number,
    ) => {
      const len = Math.min(total - startIdx, Math.max(10, Math.round(tauSec * 4.8 * sr)));
      if (startIdx < 0 || len <= 2) return;
      const bp = new ZdfSvf();
      bp.setParams("bandpass", clamp(fHz, 160, nyquist), qOverride ?? spec.qVal, 0, sr);
      const invTau = 1 / Math.max(1, tauSec * sr);
      const pol = rng.nextFloat() < 0.5 ? 1 : -1;
      for (let k = 0; k < len; k++) {
        const env = (k < 2 ? (k + 1) * 0.5 : 1) * Math.exp(-k * invTau);
        const n = rng.nextBipolar();
        const shock = k < 3 ? pol * (1 - k * 0.3) * 0.72 + n * 0.5 : 0;
        const val = (shock * 0.36 + bp.processSample(shock * 1.65 + n * (0.35 + env * 0.95)) * env * 1.48) * amp;
        const idx = startIdx + k;
        out.left[idx] = out.left[idx]! + val * panL;
        out.right[idx] = out.right[idx]! + val * panR;
      }
    };

    // 1) 荷重の立ち上がり（踏み込み開始・圧潰イベント）を検出して、下降スウィープ型の「ザリッ！」噛み込み雪崩を打つ
    const triggerBiteEvent = (startIdx: number, strength: number) => {
      const s = clamp(strength, 0.15, 1.8);
      const spanSec = (0.042 + 0.025 * coarse) * clamp(0.85 + s * 0.2, 0.7, 1.3);
      const numClicks = Math.max(6, Math.round(spec.burstClicks * clamp(biteAmt, 0.25, 1.8) * (0.65 + s * 0.4)));
      const norm = (0.84 * biteAmt * s) / Math.sqrt(Math.max(8, numClicks * 0.3));

      // (a) 圧密地面／基材の無音程衝撃ボディ
      const thudLen = Math.min(total - startIdx, Math.round(0.048 * sr));
      if (spec.thumpLevel > 0.01 && thudLen > 8) {
        const lpT = new ZdfSvf();
        lpT.setParams("lowpass", clamp(spec.thumpHz * coarsePitch * 1.2, 65, 420), 0.78, 0, sr);
        const decS = Math.max(32, 0.018 * sr);
        for (let k = 0; k < thudLen; k++) {
          const env = (k < 6 ? (k + 1) / 6 : 1) * Math.exp(-k / decS);
          const v = lpT.processSample(rng.nextBipolar() * 2.5) * env * spec.thumpLevel * s * 0.62;
          const idx = startIdx + k;
          out.left[idx] = out.left[idx]! + v;
          out.right[idx] = out.right[idx]! + v;
        }
      }

      // (b) 噛み合いロックの下降スウィープ石／破片クリック列（高→中域へ締まり込む「ザ・リ・ッ！」）
      for (let c = 0; c < numClicks; c++) {
        const u = c === 0 ? 0 : Math.pow(c / numClicks, 1.15);
        const jitter = c === 0 ? 0 : rng.nextBipolar() * 0.0025;
        const idx = startIdx + Math.max(0, Math.round((u * spanSec + jitter) * sr));
        if (idx >= total - 10) continue;

        const sweepHz = spec.sweepStartHz * Math.pow(spec.sweepEndHz / spec.sweepStartHz, u);
        const fHz = clamp(sweepHz * coarsePitch * (0.76 + rng.nextFloat() * 0.5), 240, nyquist);
        const cTau = clamp(spec.clickTauMs * 0.001 * coarseTau * (0.55 + u * 0.85) * (0.65 + rng.nextFloat() * 0.7), 0.00045, 0.009);
        const ratchet = c % 3 === 0 ? 1.5 : 0.55 + rng.nextFloat() * 0.72;
        const [pL, pR] = panGains(rng.nextBipolar() * spread);
        stampBiteClick(idx, fHz, cTau, norm * ratchet, pL, pR);
      }

      // (c) 凍雪専用の圧縮雪きしみ（crust_snow）
      if (spec.squeak) {
        const sqStart = startIdx + Math.round(0.014 * sr);
        const sqLen = Math.min(total - sqStart, Math.round(0.068 * sr));
        if (sqLen > 16) {
          let ph = 0;
          const f0 = 640 + rng.nextFloat() * 320;
          for (let k = 0; k < sqLen; k++) {
            const u = k / sqLen;
            ph += (tau * f0 * (1 + 0.32 * Math.sin(u * Math.PI) + rng.nextBipolar() * 0.05)) / sr;
            const v = Math.sin(ph) * Math.sin(u * Math.PI) ** 1.4 * 0.16 * s;
            const idx = sqStart + k;
            out.left[idx] = out.left[idx]! + v;
            out.right[idx] = out.right[idx]! + v;
          }
        }
      }
    };

    // 先頭から荷重が立っていれば 0ms で即時噛み込みイベント発火（先頭無音ゼロ）
    let prevForce = forceStream.at(0);
    let cooldown = 0;
    if (prevForce > 0.15) {
      triggerBiteEvent(0, prevForce);
      cooldown = Math.round(sr * 0.075);
    }

    const stepCheck = Math.max(8, Math.round(sr * 0.004));
    for (let i = stepCheck; i < total - 24; i += stepCheck) {
      const fNow = clamp(forceStream.at(i), 0, 2.0);
      if (cooldown > 0) {
        cooldown -= stepCheck;
      } else if (fNow > 0.25 && fNow - prevForce > 0.14) {
        triggerBiteEvent(i, fNow);
        cooldown = Math.round(sr * 0.09);
      }
      prevForce = fNow;
    }

    // 2) 持続圧潰中の粗大 stick-slip ラチェット摩擦層＋間欠噛み込みクリック
    const bp1L = new ZdfSvf();
    const bp1R = new ZdfSvf();
    const bp2L = new ZdfSvf();
    const bp2R = new ZdfSvf();
    const lpL = new ZdfSvf();
    const lpR = new ZdfSvf();
    bp1L.setParams("bandpass", clamp(spec.bodyLoHz * coarsePitch, 180, nyquist), 1.2, 0, sr);
    bp1R.setParams("bandpass", clamp(spec.bodyLoHz * coarsePitch * 1.08, 180, nyquist), 1.2, 0, sr);
    bp2L.setParams("bandpass", clamp(spec.bodyMidHz * coarsePitch, 360, nyquist), 1.1, 0, sr);
    bp2R.setParams("bandpass", clamp(spec.bodyMidHz * coarsePitch * 0.93, 360, nyquist), 1.1, 0, sr);
    lpL.setParams("lowpass", clamp(spec.lpCutHz * coarsePitch, 2200, nyquist), 0.707, 0, sr);
    lpR.setParams("lowpass", clamp(spec.lpCutHz * coarsePitch, 2200, nyquist), 0.707, 0, sr);

    let rHold = 0.8;
    let rLeft = 0;
    let nextClick = Math.round(sr * 0.01);

    for (let i = 0; i < total; i++) {
      const f = clamp(forceStream.at(i), 0, 2.0);
      if (f < 0.015) continue;

      if (rLeft <= 0) {
        rHold = 0.18 + Math.pow(rng.nextFloat(), 1.45) * 1.85;
        const rMs = spec.ratchetMinMs + rng.nextFloat() * (spec.ratchetMaxMs - spec.ratchetMinMs);
        rLeft = Math.max(24, Math.round(rMs * 0.001 * coarseTau * sr));
      }
      rLeft--;

      const w1 = rng.nextBipolar();
      const w2 = rng.nextBipolar();
      const spL = rng.nextFloat() < 0.09 ? rng.nextBipolar() * 2.2 : 0;
      const spR = rng.nextFloat() < 0.09 ? rng.nextBipolar() * 2.2 : 0;
      const inL = w1 * 0.68 + spL;
      const inR = (w1 * (1 - spread * 0.75) + w2 * (spread * 0.75)) * 0.68 + spR;

      const env = f * rHold * 0.36;
      out.left[i] = out.left[i]! + lpL.processSample(bp1L.processSample(inL) * 1.25 + bp2L.processSample(inL) * 0.95) * env;
      out.right[i] = out.right[i]! + lpR.processSample(bp1R.processSample(inR) * 1.25 + bp2R.processSample(inR) * 0.95) * env;

      if (i >= nextClick) {
        const fHz = clamp(
          spec.sweepEndHz * Math.pow(spec.sweepStartHz / spec.sweepEndHz, rng.nextFloat()) * coarsePitch,
          240,
          nyquist,
        );
        const cTau = clamp(spec.clickTauMs * 0.0009 * coarseTau * (0.45 + rng.nextFloat() * 0.95), 0.0004, 0.006);
        const [pL, pR] = panGains(rng.nextBipolar() * spread);
        stampBiteClick(i, fHz, cTau, 0.24 * f * (0.4 + rng.nextFloat() * 0.9), pL, pR);
        const u = Math.max(1e-4, rng.nextFloat());
        nextClick = i + Math.max(16, Math.round((-Math.log(u) / Math.max(18, spec.sustainRate * f)) * sr));
      }
    }

    const dcL = new DcBlocker(sr);
    const dcR = new DcBlocker(sr);
    const clickFade = ctx.loop ? 0 : Math.min(total, 16);
    for (let i = 0; i < total; i++) {
      const g = dbToGain(gainStream.at(i));
      const ramp = clickFade > 0 && i < clickFade ? i / clickFade : 1;
      out.left[i] = Math.tanh(dcL.processSample(out.left[i]!) * 1.1) * g * ramp;
      out.right[i] = Math.tanh(dcR.processSample(out.right[i]!) * 1.1) * g * ramp;
    }

    return out;
  },
});
