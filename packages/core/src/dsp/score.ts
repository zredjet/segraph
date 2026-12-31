// 音響品質スコア評価（0〜100 点・5 軸・ランク S/A/B/C/D、Phase 4）。
// `segraph score` と `segraph audit` の両方で共通に使う純粋関数。

import type { AudioStats } from "./analyze";
import { clamp } from "./buffer";

export type AudioQualityGrade = "S" | "A" | "B" | "C" | "D";

export interface AudioQualityBreakdown {
  /** ダイナミクス・ラウドネス適正（0〜20） */
  dynamics: number;
  /** ヘッドルーム・クリップ耐性・DC 健全性（0〜20） */
  headroom: number;
  /** 帯域バランス・明瞭さ（0〜20） */
  timbre: number;
  /** モノラル・小型スピーカー再生耐性（0〜20） */
  resilience: number;
  /** 時間エンベロープ（先頭無音・終端・ループ継ぎ目）（0〜20） */
  envelope: number;
}

export interface AudioQualityScore {
  score: number;
  grade: AudioQualityGrade;
  breakdown: AudioQualityBreakdown;
  warnings: string[];
  suggestions: string[];
}

function toGrade(score: number): AudioQualityGrade {
  if (score >= 90) return "S";
  if (score >= 80) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  return "D";
}

export function evaluateAudioScore(stats: AudioStats): AudioQualityScore {
  const s = stats.summary;
  const warnCodes = new Set(stats.warnings.map((w) => w.code));
  const suggestions: string[] = [];

  if (warnCodes.has("W_SILENT")) {
    return {
      score: 0,
      grade: "D",
      breakdown: { dynamics: 0, headroom: 0, timbre: 0, resilience: 0, envelope: 0 },
      warnings: stats.warnings.map((w) => w.code),
      suggestions: ["出力がほぼ無音です。音源・エンベロープ・ミキサー接続とゲインを確認する。"],
    };
  }

  // 1. ダイナミクス・ラウドネス（0〜20）
  let dynamics = 20;
  if (s.lufs < -28) {
    dynamics -= Math.min(10, Math.round((-28 - s.lufs) * 0.8));
    suggestions.push(`音量が小さめです（LUFS ${s.lufs}）。--normalize またはゲイン調整を検討する。`);
  } else if (s.lufs > -7) {
    dynamics -= Math.min(10, Math.round((s.lufs + 7) * 1.5));
    suggestions.push(`音圧を詰めすぎています（LUFS ${s.lufs}）。余韻やアタックの抜けを保つため少し下げる。`);
  }
  if (!stats.audio.loop && s.crestDb < 6) {
    dynamics -= 6;
    suggestions.push(`Crest Factor が低めです（${s.crestDb}dB）。リミッターや歪みで潰れすぎていないか確認する。`);
  } else if (s.crestDb > 26) {
    dynamics -= 4;
    suggestions.push(`ピークと平均の差が極端です（Crest ${s.crestDb}dB）。dyn.compress で一体感を整える。`);
  }
  dynamics = clamp(Math.round(dynamics), 0, 20);

  // 2. ヘッドルーム・DC（0〜20）
  let headroom = 20;
  if (warnCodes.has("W_CLIPPING")) {
    headroom -= 14;
    suggestions.push(`クリップ／トゥルーピーク超過（TP ${s.truePeakDbtp}dBTP）。dyn.limiter（ceiling: -1.5）を置く。`);
  } else if (s.truePeakDbtp > -0.6) {
    headroom -= 3;
    suggestions.push(`True Peak が上限に近いです（${s.truePeakDbtp}dBTP）。圧縮書き出し時の歪み防止に -1.0dBTP 以下を推奨。`);
  }
  if (warnCodes.has("W_DC_OFFSET")) {
    headroom -= 8;
    suggestions.push(`DC オフセット（${s.dcOffset}）。dyn.limiter（dcBlock: true）を通す。`);
  }
  headroom = clamp(Math.round(headroom), 0, 20);

  // 3. 帯域バランス・明瞭さ（0〜20）
  let timbre = 20;
  if (warnCodes.has("W_HARSH")) {
    timbre -= 10;
    suggestions.push("2〜6kHz に刺さるピークがあります。filter.eq3 / filter.biquad の peak カットで整える。");
  }
  if (warnCodes.has("W_MUDDY")) {
    timbre -= 9;
    suggestions.push("200〜600Hz がこもり気味です。ハイパスや 300〜450Hz の軽いカットで輪郭を出す。");
  }
  if (warnCodes.has("W_SUB_ONLY")) {
    timbre -= 10;
    suggestions.push("低域のみに偏っています。distort.drive や中域アタック層を追加して視認性を上げる。");
  }
  if (warnCodes.has("W_TONAL_REPEAT")) {
    timbre -= 7;
    const atStr = s.tonalSpikeTimesMs.length > 0 ? ` @${s.tonalSpikeTimesMs.map((t) => `${t}ms`).join(",")}` : "";
    suggestions.push(
      `非調性 SE 内に孤立狭帯域ピーク（${s.tonalSpikeHz ?? "?"}Hz, +${s.tonalSpikeProminenceDb}dB×${s.tonalSpikeRepeatCount}${atStr}）が反復しています。phys.modal の tonality を下げるか spectral.soothe / grain.scatter の pitchSpread で抑える。`,
    );
  } else if (
    s.tonalSpikeHz !== null &&
    s.tonalSpikeRepeatCount >= 2 &&
    s.tonalSpikeProminenceDb >= 18.0 &&
    !s.tonalSpikeIsMusical
  ) {
    // 音楽的なチャイム・メロディ（多くのアクティブスライスに明確な音程がある純音系）は除外しつつ、
    // 破片・環境ループなど非調性フォーリー内の突出狭帯域スパイク反復を flatness < 0.12 や loop: true でも捕捉する（Wave 21）
    const activeSlices = stats.slices.filter((sl) => sl.rmsDb > -48);
    const pitchedSliceCount = activeSlices.filter((sl) => sl.pitchHz !== null).length;
    const pitchedSliceRatio = activeSlices.length > 0 ? pitchedSliceCount / activeSlices.length : 0;
    const maxSliceFlatness = stats.slices.reduce((mx, sl) => Math.max(mx, sl.flatness), 0);
    const isBroadbandOrFoley =
      !stats.audio.loop
        ? s.flatness >= 0.12 ||
          (pitchedSliceRatio <= 0.25 && (s.dominantPitchHz === null || s.tonalSpikeProminenceDb >= 20.0 || maxSliceFlatness >= 0.1))
        : pitchedSliceRatio <= 0.2 && s.dominantPitchHz === null && s.tonalSpikeProminenceDb >= 20.0;
    if (isBroadbandOrFoley) {
      timbre -= s.tonalSpikeRepeatCount >= 3 || s.tonalSpikeProminenceDb >= 21.0 ? 4 : 2;
      const atStr = s.tonalSpikeTimesMs.length > 0 ? ` @${s.tonalSpikeTimesMs.map((t) => `${t}ms`).join(",")}` : "";
      suggestions.push(
        `広帯域／非調性 SE 内に孤立狭帯域ピーク反復（${s.tonalSpikeHz}Hz, +${s.tonalSpikeProminenceDb}dB×${s.tonalSpikeRepeatCount}${atStr}）が見られます。意図しない音程化・木琴化・単一モードうなりなら phys.modal の tonality を下げるか spectral.soothe で抑える。`,
      );
    }
  }
  timbre = clamp(Math.round(timbre), 0, 20);

  // 4. 再生環境耐性（0〜20）
  let resilience = 20;
  if (warnCodes.has("W_PHASE_CANCEL")) {
    resilience -= 12;
    suggestions.push(`モノラル化で ${s.monoLossDb}dB 減衰します。space.width（monoBelow: 160, haasMs: 0）で改善する。`);
  } else if (s.monoLossDb > 1.5) {
    resilience -= Math.min(5, Math.round((s.monoLossDb - 1.5) * 2.5));
  }
  if (s.phoneLossDb > 10) {
    resilience -= Math.min(8, Math.round((s.phoneLossDb - 10) * 1.2));
    suggestions.push(`小型スピーカー減衰が大きめです（PhoneLoss ${s.phoneLossDb}dB）。中高域の倍音を補強する。`);
  } else if (s.phoneLossDb > 7.5) {
    resilience -= 2;
  }
  resilience = clamp(Math.round(resilience), 0, 20);

  // 5. 時間エンベロープ・継ぎ目（0〜20）
  let envelope = 20;
  if (!stats.audio.loop) {
    if (warnCodes.has("W_LEADING_SILENCE")) {
      envelope -= 10;
      suggestions.push(`先頭無音が ${s.leadingSilenceMs}ms あります。0 秒から発音開始して操作遅延をなくす。`);
    } else if (s.leadingSilenceMs > 2.0) {
      envelope -= 2;
    }
    if (warnCodes.has("W_CLICK_START")) {
      envelope -= 7;
      suggestions.push("先頭クリックの恐れがあります。attack を 0.002s 以上にする。");
    }
    if (warnCodes.has("W_CLICK_END")) {
      envelope -= 9;
      suggestions.push("末尾がブツ切れしています。dyn.limiter の fadeOut を 0.05〜0.08s に設定する。");
    }
    if (warnCodes.has("W_TAIL_RESURGENCE")) {
      envelope -= 7;
      const atStr = s.tailResurgenceTimeMs !== null ? ` (@${s.tailResurgenceTimeMs}ms)` : "";
      suggestions.push(
        `後半${atStr}で包絡が +${s.tailResurgenceDb}dB 再膨張しています。phys.debris / phys.fracture の spanSec / ampDecay / dust や env.decay でテールを主ピークより低く収束させる。`,
      );
    } else if (
      s.tailResurgenceTimeMs !== null &&
      stats.audio.duration >= 0.45 &&
      !(s.dominantPitchHz !== null && s.flatness < 0.1)
    ) {
      const peakDiff = s.tailResurgencePeakDiffDb ?? -99;
      if (s.tailResurgenceContinuous && s.tailResurgenceDb >= 10.0 && peakDiff >= -10.0) {
        envelope -= s.tailResurgenceDb >= 15.0 ? 5 : 3;
        suggestions.push(
          `後半（@${s.tailResurgenceTimeMs}ms 付近）で連続テールが +${s.tailResurgenceDb}dB 再膨張しています（主ピーク比 ${peakDiff}dB）。phys.debris / phys.fracture の spanSec / ampDecay や env.decay で収束を整える。`,
        );
      } else if (
        s.tailResurgenceDb >= 12.0 &&
        peakDiff >= -12.0 &&
        s.tailResurgenceTimeMs >= Math.min(stats.audio.duration * 1000 * 0.4, s.activeDurationMs * 0.45)
      ) {
        envelope -= s.tailResurgenceDb >= 18.0 ? 3 : 2;
        suggestions.push(
          `後半（@${s.tailResurgenceTimeMs}ms 付近）で +${s.tailResurgenceDb}dB の再ピークがあります（主ピーク比 ${peakDiff}dB）。単発 SE で意図しない破片塊なら phys.fracture / phys.debris の spanSec / ampDecay で抑える。`,
        );
      }
    }
  } else {
    if (warnCodes.has("W_LOOP_SEAM")) {
      envelope -= 14;
      suggestions.push("ループ継ぎ目に不連続があります。周期同期（t 式・整数 rate・fadeOut: 0）を見直す。");
    } else if (stats.loopSeam) {
      if (stats.loopSeam.sampleJump > 0.05) envelope -= 2;
      if (stats.loopSeam.rmsDiffDb > 2.2) envelope -= 2;
    }
  }
  envelope = clamp(Math.round(envelope), 0, 20);

  const score = clamp(dynamics + headroom + timbre + resilience + envelope, 0, 100);
  return {
    score,
    grade: toGrade(score),
    breakdown: { dynamics, headroom, timbre, resilience, envelope },
    warnings: stats.warnings.map((w) => w.code),
    suggestions,
  };
}
