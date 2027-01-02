// space.radiation — 振動モード別の動的音響放射ノード（Wave 26 柱 4 / 異色案 A）。
// 位相補償付き 4 帯域 LR4 分割（モノポール / 双極子 / 四重極子 / 高域ビーミング）と
// 物体の姿勢・回転（yaw / pitch / spinRate）に応じた方向別放射・双極子表裏位相反転・
// monoSafeHz 以上限定の左右到達時間差をサンプル精度補間で計算する。

import { clamp, clampFinite, createStereoBuffer, dbToGain } from "../../dsp/buffer";
import { ZdfSvf } from "../../dsp/svf";
import { defineNode, p } from "../define";

const BUTTERWORTH_Q = Math.SQRT1_2; // 0.70710678... (LR4 = 2 段 Butterworth)

/** 1 チャンネル分の位相補償付き 4 帯域 LR4 クロスオーバー（f1 < f2 < f3、平坦合成保証）。 */
class PhaseAligned4BandLr4 {
  private readonly midLp1 = new ZdfSvf();
  private readonly midLp2 = new ZdfSvf();
  private readonly midHp1 = new ZdfSvf();
  private readonly midHp2 = new ZdfSvf();

  private readonly loLp1 = new ZdfSvf();
  private readonly loLp2 = new ZdfSvf();
  private readonly loHp1 = new ZdfSvf();
  private readonly loHp2 = new ZdfSvf();
  private readonly loApHi = new ZdfSvf();

  private readonly hiLp1 = new ZdfSvf();
  private readonly hiLp2 = new ZdfSvf();
  private readonly hiHp1 = new ZdfSvf();
  private readonly hiHp2 = new ZdfSvf();
  private readonly hiApLo = new ZdfSvf();

  configure(f1: number, f2: number, f3: number, sr: number): void {
    this.midLp1.setParams("lowpass", f2, BUTTERWORTH_Q, 0, sr);
    this.midLp2.setParams("lowpass", f2, BUTTERWORTH_Q, 0, sr);
    this.midHp1.setParams("highpass", f2, BUTTERWORTH_Q, 0, sr);
    this.midHp2.setParams("highpass", f2, BUTTERWORTH_Q, 0, sr);

    this.loLp1.setParams("lowpass", f1, BUTTERWORTH_Q, 0, sr);
    this.loLp2.setParams("lowpass", f1, BUTTERWORTH_Q, 0, sr);
    this.loHp1.setParams("highpass", f1, BUTTERWORTH_Q, 0, sr);
    this.loHp2.setParams("highpass", f1, BUTTERWORTH_Q, 0, sr);
    this.loApHi.setParams("allpass", f3, BUTTERWORTH_Q, 0, sr);

    this.hiLp1.setParams("lowpass", f3, BUTTERWORTH_Q, 0, sr);
    this.hiLp2.setParams("lowpass", f3, BUTTERWORTH_Q, 0, sr);
    this.hiHp1.setParams("highpass", f3, BUTTERWORTH_Q, 0, sr);
    this.hiHp2.setParams("highpass", f3, BUTTERWORTH_Q, 0, sr);
    this.hiApLo.setParams("allpass", f1, BUTTERWORTH_Q, 0, sr);
  }

  split(x: number, out: Float64Array): void {
    // 1 段目: f2 で低側／高側へ LR4 分割
    const low = this.midLp2.processSample(this.midLp1.processSample(x));
    const high = this.midHp2.processSample(this.midHp1.processSample(x));

    // 低側へ AP(f3) で位相補償してから f1 で B0/B1 へ分割
    const lowAligned = this.loApHi.processSample(low);
    const b0 = this.loLp2.processSample(this.loLp1.processSample(lowAligned));
    const b1 = this.loHp2.processSample(this.loHp1.processSample(lowAligned));

    // 高側へ AP(f1) で位相補償してから f3 で B2/B3 へ分割
    const highAligned = this.hiApLo.processSample(high);
    const b2 = this.hiLp2.processSample(this.hiLp1.processSample(highAligned));
    const b3 = this.hiHp2.processSample(this.hiHp1.processSample(highAligned));

    out[0] = b0;
    out[1] = b1;
    out[2] = b2;
    out[3] = b3;
  }
}

export default defineNode({
  type: "space.radiation",
  summary: "物体の姿勢・回転に応じ、振動成分（モノポール／双極子／四重極子／高域ビーミング）ごとに方向別放射・表裏位相反転・微細到来差を付与する",
  inputs: {
    in: { doc: "放射パターンを適用する入力音声" },
  },
  params: {
    yaw: p.number({
      default: 0,
      min: -360,
      max: 360,
      hardMin: -3600,
      hardMax: 3600,
      unit: "deg",
      doc: "物体の水平向き角（0=正面、90=側面ヌル、180=裏面反転。mod.motion の yaw 等と接続可）",
    }),
    pitch: p.number({
      default: 0,
      min: -180,
      max: 180,
      hardMin: -1800,
      hardMax: 1800,
      unit: "deg",
      doc: "物体の仰角（四重極子の明滅パターンに影響）",
    }),
    spinRate: p.number({
      default: 0,
      min: 0,
      max: 24,
      hardMin: 0,
      hardMax: 30,
      unit: "Hz",
      doc: "自動連続回転速度（loop: true かつ定数時は 1 周期で整数回転へ自動スナップ）",
    }),
    bodySize: p.number({
      default: 0.45,
      min: 0.05,
      max: 2.5,
      hardMin: 0.02,
      hardMax: 3.0,
      unit: "m",
      animatable: false,
      doc: "放射体の代表寸法（monoSafeHz 以上の帯域に左右微細到達時間差を付与）",
    }),
    monopoleMix: p.number({
      default: 0.9,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "低域モノポール（全方向膨張・筐体呼吸）の寄与",
    }),
    dipoleMix: p.number({
      default: 0.85,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "板の表裏双極子放射（側面ヌル＋裏面での符号反転）の強さ",
    }),
    quadrupoleMix: p.number({
      default: 0.6,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "曲げ振動の四重極子（4 葉の音色明滅）の強さ",
    }),
    beaming: p.number({
      default: 0.65,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "高域の正面指向性（鋭いほど正面以外で高域が落ちる）",
    }),
    edgeLeak: p.number({
      default: 0.22,
      min: 0.05,
      max: 0.5,
      hardMin: 0.05,
      hardMax: 0.6,
      animatable: false,
      doc: "双極子ヌル点（90°）で回り込む直交縁回折のフロア量（クリック・過度のクロスオーバーノッチを防止）",
    }),
    monoSafeHz: p.number({
      default: 140,
      min: 40,
      max: 300,
      hardMin: 30,
      hardMax: 500,
      unit: "Hz",
      animatable: false,
      doc: "この周波数未満の低域は位相反転・左右 ITD 遅延から除外しモノラル互換を保護する",
    }),
    width: p.number({
      default: 0.7,
      min: 0,
      max: 1,
      hardMin: 0,
      hardMax: 1,
      animatable: false,
      doc: "放射体サイズ由来の左右ステレオ位相差・レベル差の広がり",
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
    spinRate: 4,
    bodySize: 0.45,
    dipoleMix: 0.85,
    quadrupoleMix: 0.6,
    beaming: 0.65,
    monoSafeHz: 140,
  },
  process(ctx) {
    const src = ctx.inputs.in!;
    const sr = ctx.sampleRate;
    const total = ctx.totalSamples;
    const out = createStereoBuffer(total);

    const yawStream = ctx.number("yaw");
    const pitchStream = ctx.number("pitch");
    const spinStream = ctx.number("spinRate");
    const gainStream = ctx.number("gain");

    const monoSafeHz = clampFinite(ctx.number("monoSafeHz").first(), 30, Math.min(500, sr * 0.1));
    const f1 = monoSafeHz;
    const f2 = clamp(Math.max(f1 * 3.5, 950), f1 * 2, sr * 0.2);
    const f3 = clamp(Math.max(f2 * 3.4, 3400), f2 * 1.8, sr * 0.4);

    const splitL = new PhaseAligned4BandLr4();
    const splitR = new PhaseAligned4BandLr4();
    splitL.configure(f1, f2, f3, sr);
    splitR.configure(f1, f2, f3, sr);

    const bodySize = clampFinite(ctx.number("bodySize").first(), 0.02, 3.0);
    const monoMix = clampFinite(ctx.number("monopoleMix").first(), 0, 1);
    const dipMix = clampFinite(ctx.number("dipoleMix").first(), 0, 1);
    const quadMix = clampFinite(ctx.number("quadrupoleMix").first(), 0, 1);
    const beaming = clampFinite(ctx.number("beaming").first(), 0, 1);
    const edgeLeak = clampFinite(ctx.number("edgeLeak").first(), 0.05, 0.6);
    const width = clampFinite(ctx.number("width").first(), 0, 1);

    // 定数 spinRate + loop: true 時は 1 周期で厳密整数回転へスナップしてシームレス化
    let snappedSpinHz: number | null = null;
    if (ctx.loop && spinStream.isConstant) {
      const r = spinStream.first();
      snappedSpinHz = r > 1e-6 ? Math.max(1, Math.round(r * ctx.duration)) / ctx.duration : 0;
    }

    // 共通因果基準遅延（maxItdSamples）を B0 にも同一固定量で適用し、monoSafeHz クロスオーバーの位相差・ノッチを完全防止する
    const maxItdSamples = Math.min(Math.round(sr * 0.0025), Math.round((bodySize / (2 * 343)) * sr * width));
    const delayBufSize = Math.max(64, maxItdSamples * 2 + 32);
    const delL = new Float64Array(delayBufSize);
    const delR = new Float64Array(delayBufSize);
    const loDelL = new Float64Array(delayBufSize);
    const loDelR = new Float64Array(delayBufSize);
    const diffBufL = new Float64Array(delayBufSize);
    const diffBufR = new Float64Array(delayBufSize);
    const diffDelaySamp = Math.max(4, Math.min(delayBufSize - 4, Math.round(sr * 0.00038))); // 0.38ms 直交縁回折タップ

    const bandsL = new Float64Array(4);
    const bandsR = new Float64Array(4);
    const deg2rad = Math.PI / 180;
    let spinPhaseRad = 0;
    let writeIdx = 0;
    // 遅延読み出しの急変（ピッチ暴走）を防ぐため 1 サンプルあたりの遅延変化率を制限
    let curDelayL = maxItdSamples;
    let curDelayR = maxItdSamples;
    const maxDelaySlew = 0.08; // 最大 ±8% 遅延スルー制限（極端なピッチ暴走を防止）

    for (let i = 0; i < total; i++) {
      const spinHz = snappedSpinHz !== null ? snappedSpinHz : Math.max(0, spinStream.at(i));
      spinPhaseRad += (2 * Math.PI * spinHz) / sr;
      if (spinPhaseRad > 1e6) spinPhaseRad -= Math.floor(spinPhaseRad / (2 * Math.PI)) * 2 * Math.PI;

      const theta = yawStream.at(i) * deg2rad + spinPhaseRad;
      const phi = pitchStream.at(i) * deg2rad;

      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi);

      splitL.split(src.left[i]!, bandsL);
      splitR.split(src.right[i]!, bandsR);

      // 帯域 0（< monoSafeHz）: モノポール（位相反転なし・左右差ゼロの固定基準遅延のみで LR4 クロスオーバー平坦合成を保証）
      const g0 = 0.25 + 0.75 * monoMix;
      loDelL[writeIdx] = bandsL[0]! * g0;
      loDelR[writeIdx] = bandsR[0]! * g0;
      const loRdIdx = (writeIdx - maxItdSamples + delayBufSize) % delayBufSize;
      const loL = loDelL[loRdIdx]!;
      const loR = loDelR[loRdIdx]!;

      // 帯域 1（板の双極子）: cos(theta) で表裏位相反転＋ヌル点（90°）で直交縁回折タップを滑らか合成
      const dipDirect = (1 - dipMix) + dipMix * cosT;
      const dipQuad = dipMix * edgeLeak * Math.sqrt(Math.max(0, 1 - cosT * cosT));

      // 帯域 2（曲げ四重極子）: 4 葉明滅（クロスオーバー急峻ノッチを避けるため非負ベース＋有符号変調を穏やかに合成）
      const y2 = 0.5 * (3 * cosT * cosT - 1) * cosP + 0.5 * Math.sin(2 * theta) * sinP;
      const g2 = (1 - quadMix) + quadMix * (edgeLeak + (1 - edgeLeak) * y2);

      // 帯域 3（高域ビーミング）: 正面指向性
      const frontBeam = Math.pow(Math.max(0, cosT), 1 + 2.5 * beaming);
      const g3 = (1 - beaming) + beaming * (edgeLeak + (1 - edgeLeak) * frontBeam);

      // 直交回折タップ（0.38ms 遅延）を B1 に供給して 90° ヌルの滑らかな音色移行を作る
      diffBufL[writeIdx] = bandsL[1]!;
      diffBufR[writeIdx] = bandsR[1]!;
      const diffIdx = (writeIdx - diffDelaySamp + delayBufSize) % delayBufSize;
      const b1OutL = bandsL[1]! * dipDirect + diffBufL[diffIdx]! * dipQuad;
      const b1OutR = bandsR[1]! * dipDirect + diffBufR[diffIdx]! * dipQuad;

      // 放射体の向きに応じた微細ステレオレベル差（ILD）
      const ildL = 1 - 0.16 * width * sinT;
      const ildR = 1 + 0.16 * width * sinT;
      const hiSumL = (b1OutL + bandsL[2]! * g2 + bandsL[3]! * g3) * ildL;
      const hiSumR = (b1OutR + bandsR[2]! * g2 + bandsR[3]! * g3) * ildR;

      delL[writeIdx] = hiSumL;
      delR[writeIdx] = hiSumR;

      // 中高域のみへ左右対称 ITD を適用（基準オフセット maxItdSamples による完全因果遅延）
      const targetDelL = maxItdSamples + maxItdSamples * sinT;
      const targetDelR = maxItdSamples - maxItdSamples * sinT;
      curDelayL += clamp(targetDelL - curDelayL, -maxDelaySlew, maxDelaySlew);
      curDelayR += clamp(targetDelR - curDelayR, -maxDelaySlew, maxDelaySlew);

      const rdL = readFracDelay(delL, writeIdx, curDelayL, delayBufSize);
      const rdR = readFracDelay(delR, writeIdx, curDelayR, delayBufSize);

      const g = dbToGain(gainStream.at(i));
      out.left[i] = (loL + rdL) * g;
      out.right[i] = (loR + rdR) * g;

      writeIdx++;
      if (writeIdx >= delayBufSize) writeIdx = 0;
    }

    return out;
  },
});

function readFracDelay(buf: Float64Array, writeIdx: number, delaySamples: number, size: number): number {
  const d = Math.max(0, Math.min(size - 2, delaySamples));
  const pos = writeIdx - d;
  const wrapped = pos < 0 ? pos + size : pos;
  const i0 = Math.floor(wrapped) % size;
  const i1 = (i0 + 1) % size;
  const frac = wrapped - Math.floor(wrapped);
  return buf[i0]! + (buf[i1]! - buf[i0]!) * frac;
}
