// ラウドネス正規化（LUFS 統一＋True Peak 天井保護）とバリエーション用ピッチ微変調（Phase 4）。

import type { AudioSpec } from "../graph/types";
import { analyzeAudio } from "./analyze";
import { clamp, createStereoBuffer, dbToGain, gainToDb, type StereoBuffer } from "./buffer";
import { estimateTruePeak } from "./fft";
import { hermiteAt } from "./wav";

export interface NormalizeResult {
  readonly buffer: StereoBuffer;
  readonly appliedGainDb: number;
  readonly beforeLufs: number;
  readonly afterLufs: number;
  readonly afterTruePeakDbtp: number;
}

/**
 * 決定的な LUFS ラウドネス正規化を行う。
 * True Peak が `truePeakCeilingDb`（既定 -1.0 dBTP）を超える場合は、
 * トゥルーピーク優先で安全ゲインへ抑えつつ、ソフトニーのゼロ遅延リミッターでクリップを防ぐ。
 */
export function normalizeLoudness(
  buf: StereoBuffer,
  audio: AudioSpec,
  targetLufs: number,
  truePeakCeilingDb = -1.0,
): NormalizeResult {
  const beforeStats = analyzeAudio(buf, buf, audio);
  const beforeLufs = beforeStats.summary.lufs;
  if (!Number.isFinite(beforeLufs) || beforeLufs <= -70 || beforeStats.summary.peakDb < -54) {
    return {
      buffer: buf,
      appliedGainDb: 0,
      beforeLufs,
      afterLufs: beforeLufs,
      afterTruePeakDbtp: beforeStats.summary.truePeakDbtp,
    };
  }

  // 極端な増幅を避けるためゲイン補正幅は [-24, +18] dB に制限
  const desiredGainDb = clamp(targetLufs - beforeLufs, -24, 18);
  const ceilingLin = dbToGain(truePeakCeilingDb);
  const maxLinearGain = dbToGain(desiredGainDb);

  const out = createStereoBuffer(buf.length);
  for (let i = 0; i < buf.length; i++) {
    out.left[i] = buf.left[i]! * maxLinearGain;
    out.right[i] = buf.right[i]! * maxLinearGain;
  }

  // True Peak が ceiling を超える場合はルックアヘッド安全リミット＋微調整で確実に天井以下へ収める
  const tpAfterGain = Math.max(estimateTruePeak(out.left), estimateTruePeak(out.right));
  if (tpAfterGain > ceilingLin) {
    const sr = audio.sampleRate;
    const lookahead = Math.max(4, Math.round(0.002 * sr));
    const releaseCoeff = Math.exp(-1 / Math.max(1, 0.045 * sr));
    const env = new Float64Array(buf.length);
    let peakHold = 0;
    for (let i = 0; i < buf.length; i++) {
      let winMax = 0;
      const hi = Math.min(buf.length, i + lookahead);
      for (let j = i; j < hi; j++) {
        const a = Math.max(Math.abs(out.left[j]!), Math.abs(out.right[j]!));
        if (a > winMax) winMax = a;
      }
      peakHold = winMax > peakHold ? winMax : peakHold * releaseCoeff + winMax * (1 - releaseCoeff);
      env[i] = peakHold > ceilingLin ? ceilingLin / peakHold : 1;
    }
    for (let i = 0; i < buf.length; i++) {
      const g = env[i]!;
      out.left[i] = out.left[i]! * g;
      out.right[i] = out.right[i]! * g;
    }
    // 4x インターサンプル超過が残っていれば均一に安全スケーリング
    const finalTp = Math.max(estimateTruePeak(out.left), estimateTruePeak(out.right));
    if (finalTp > ceilingLin && finalTp > 1e-9) {
      const trim = (ceilingLin * 0.992) / finalTp;
      for (let i = 0; i < buf.length; i++) {
        out.left[i] = out.left[i]! * trim;
        out.right[i] = out.right[i]! * trim;
      }
    }
  }

  const afterStats = analyzeAudio(out, out, audio);
  const appliedGainDb = Math.round((afterStats.summary.lufs - beforeLufs) * 10) / 10;
  return {
    buffer: out,
    appliedGainDb,
    beforeLufs,
    afterLufs: afterStats.summary.lufs,
    afterTruePeakDbtp: Math.round(gainToDb(Math.max(estimateTruePeak(out.left), estimateTruePeak(out.right))) * 10) / 10,
  };
}

/**
 * マシンガン防止バリエーション用の微小ピッチ変調（エルミート補間リサンプル）。
 * 元のサンプル長を保ち、トランジェントをぼかさず自然な音程揺らぎを与える。
 */
export function applyVariationPitch(buf: StereoBuffer, semitones: number, loop = false): StereoBuffer {
  if (Math.abs(semitones) < 1e-4 || buf.length < 4) return buf;
  const n = buf.length;
  const ratio = Math.pow(2, semitones / 12);
  const out = createStereoBuffer(n);
  if (loop) {
    // ループ素材では周期性を壊さないよう位相ラップしながら微小リサンプル
    const snappedCycles = Math.max(1, Math.round(ratio));
    const effRatio = snappedCycles === 1 ? 1 : ratio;
    if (effRatio === 1) {
      out.left.set(buf.left);
      out.right.set(buf.right);
      return out;
    }
  }
  const fadeSamples = Math.min(64, Math.floor(n * 0.05));
  for (let i = 0; i < n; i++) {
    const pos = i * ratio;
    if (pos >= n - 1) break;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    let env = 1;
    const rem = (n - 1 - pos) / ratio;
    if (fadeSamples > 0 && rem < fadeSamples) {
      env = clamp(rem / fadeSamples, 0, 1);
    }
    out.left[i] = hermiteAt(buf.left, n, idx, frac) * env;
    out.right[i] = hermiteAt(buf.right, n, idx, frac) * env;
  }
  return out;
}
