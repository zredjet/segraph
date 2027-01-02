// モニター専用「下流バス・ソフトプルーフ層（Downstream Soft-Proof）」（純粋 TypeScript・外部依存ゼロ）。
// Wwise / FMOD / エンジン側のバス EQ・ゲイン・空間センド・ダッキング・帯域制限を試聴／Audio Sheet 時のみ模擬し、
// 書き出し（mode: "export"）時には自動バイパスしてクリーンな Dry 素材を納品する。

import { clamp, createStereoBuffer, dbToGain, type StereoBuffer } from "./buffer";
import { ZdfSvf } from "./svf";

export interface DownstreamBusProfile {
  /** バス識別名（例: "SFX_Combat", "SFX_UI", "Master_Handheld"）。 */
  readonly busName: string;
  /** ミドルウェア側のバスゲイン（dB）。 */
  readonly volumeDb?: number;
  /** ハイパスフィルタ周波数（Hz、0 または省略で無効）。 */
  readonly highpassHz?: number;
  /** ローパスフィルタ周波数（Hz、0 または省略で無効）。 */
  readonly lowpassHz?: number;
  /** 下流空間リバーブへのセンド比率（0〜1）。 */
  readonly reverbSend?: number;
  /** 下流リバーブ減衰時間（秒、0.1〜4.0）。 */
  readonly reverbDecaySec?: number;
  /** セリフ・他バスからの想定ダッキング減衰量（dB、負値例: -3）。 */
  readonly duckingDb?: number;
  /** ミドルウェア側のモノラル空間化強制（3D 音源のモノラルフォールド模擬）。 */
  readonly forceMono?: boolean;
  /** 取得元ミドルウェア（"wwise" | "fmod" | "preset"）。 */
  readonly source?: "wwise" | "fmod" | "preset";
}

export interface DownstreamContextFile {
  readonly version: 1;
  readonly source: "wwise" | "fmod" | "manual";
  readonly projectName?: string;
  /** カテゴリまたはバス名ごとの下流プロファイル。 */
  readonly buses: Readonly<Record<string, DownstreamBusProfile>>;
  /** サウンド ID ごとの割当バス名と参照イベント一覧（逆引き用）。 */
  readonly sounds: Readonly<Record<string, {
    readonly busName: string;
    readonly volumeDb?: number;
    readonly events: readonly string[];
    readonly spatialized?: boolean;
  }>>;
}

export const DOWNSTREAM_SOFT_PROOF_PRESETS: Readonly<Record<string, DownstreamBusProfile>> = {
  combat_bus: {
    busName: "SFX_Combat_Bus",
    volumeDb: -1.5,
    highpassHz: 45,
    lowpassHz: 15000,
    reverbSend: 0.18,
    reverbDecaySec: 0.65,
    duckingDb: 0,
    source: "preset",
  },
  combat_ducked: {
    busName: "SFX_Combat_Under_VO",
    volumeDb: -1.5,
    highpassHz: 60,
    lowpassHz: 14000,
    reverbSend: 0.2,
    reverbDecaySec: 0.7,
    duckingDb: -4.0,
    source: "preset",
  },
  ui_clean: {
    busName: "SFX_UI_Bus",
    volumeDb: -2.0,
    highpassHz: 80,
    lowpassHz: 16500,
    reverbSend: 0,
    duckingDb: 0,
    source: "preset",
  },
  outdoor_3d: {
    busName: "SFX_3D_Outdoor",
    volumeDb: -3.0,
    highpassHz: 55,
    lowpassHz: 11000,
    reverbSend: 0.25,
    reverbDecaySec: 1.1,
    forceMono: true,
    source: "preset",
  },
  handheld_speaker: {
    busName: "Target_Handheld_Speaker",
    volumeDb: 0,
    highpassHz: 240,
    lowpassHz: 7500,
    reverbSend: 0,
    forceMono: true,
    source: "preset",
  },
};

/**
 * 下流ミドルウェアのバス処理をモニター専用で決定論的に模擬適用する。
 * 原音バッファは変更せず新しい StereoBuffer を返す。
 */
export function applyDownstreamSoftProof(
  input: StereoBuffer,
  sampleRate: number,
  profile: DownstreamBusProfile,
): StereoBuffer {
  const n = input.length;
  const out = createStereoBuffer(n);
  const volDb = Number.isFinite(profile.volumeDb) ? profile.volumeDb! : 0;
  const duckDb = Number.isFinite(profile.duckingDb) ? profile.duckingDb! : 0;
  const gain = dbToGain(clamp(volDb + duckDb, -96, 24));
  const rawHp = Number.isFinite(profile.highpassHz) ? profile.highpassHz! : 0;
  const rawLp = Number.isFinite(profile.lowpassHz) ? profile.lowpassHz! : 0;
  const hpHz = rawHp > 10 ? clamp(rawHp, 15, sampleRate * 0.42) : 0;
  const lpHz = rawLp > 100 ? clamp(rawLp, 200, sampleRate * 0.46) : 0;
  const send = clamp(Number.isFinite(profile.reverbSend) ? profile.reverbSend! : 0, 0, 1);
  const decaySec = clamp(Number.isFinite(profile.reverbDecaySec) ? profile.reverbDecaySec! : 0.7, 0.1, 4.0);

  const hpL = hpHz > 0 ? new ZdfSvf() : null;
  const hpR = hpHz > 0 ? new ZdfSvf() : null;
  const lpL = lpHz > 0 ? new ZdfSvf() : null;
  const lpR = lpHz > 0 ? new ZdfSvf() : null;
  if (hpL && hpR) {
    hpL.setParams("highpass", hpHz, 0.707, 0, sampleRate);
    hpR.setParams("highpass", hpHz, 0.707, 0, sampleRate);
  }
  if (lpL && lpR) {
    lpL.setParams("lowpass", lpHz, 0.707, 0, sampleRate);
    lpR.setParams("lowpass", lpHz, 0.707, 0, sampleRate);
  }

  // 軽量 4 本並列フィードバック遅延（決定的 FDN 簡易リバーブ模擬）
  const delaySamples = [
    Math.max(16, Math.round(0.0297 * sampleRate)),
    Math.max(16, Math.round(0.0371 * sampleRate)),
    Math.max(16, Math.round(0.0411 * sampleRate)),
    Math.max(16, Math.round(0.0437 * sampleRate)),
  ];
  const lines = send > 1e-4 ? delaySamples.map((len) => new Float64Array(len)) : [];
  const ptrs = [0, 0, 0, 0];
  const fbGains = delaySamples.map((len) => Math.pow(10, (-3 * (len / sampleRate)) / decaySec));
  const dampState = [0, 0, 0, 0];

  for (let i = 0; i < n; i++) {
    let l = input.left[i]! * gain;
    let r = input.right[i]! * gain;

    if (profile.forceMono) {
      const m = 0.5 * (l + r);
      l = m;
      r = m;
    }

    if (hpL && hpR) {
      l = hpL.processSample(l);
      r = hpR.processSample(r);
    }
    if (lpL && lpR) {
      l = lpL.processSample(l);
      r = lpR.processSample(r);
    }

    if (send > 1e-4) {
      const monoIn = 0.5 * (l + r);
      const y0 = lines[0]![ptrs[0]!]!;
      const y1 = lines[1]![ptrs[1]!]!;
      const y2 = lines[2]![ptrs[2]!]!;
      const y3 = lines[3]![ptrs[3]!]!;

      // Hadamard 4x4 拡散フィードバック
      const h0 = 0.5 * (y0 + y1 + y2 + y3);
      const h1 = 0.5 * (y0 - y1 + y2 - y3);
      const h2 = 0.5 * (y0 + y1 - y2 - y3);
      const h3 = 0.5 * (y0 - y1 - y2 + y3);
      const hs = [h0, h1, h2, h3];

      for (let d = 0; d < 4; d++) {
        dampState[d] = dampState[d]! * 0.35 + hs[d]! * 0.65;
        lines[d]![ptrs[d]!] = monoIn * 0.45 + dampState[d]! * fbGains[d]!;
        ptrs[d] = (ptrs[d]! + 1) % delaySamples[d]!;
      }

      const wetL = 0.5 * (y0 + y2);
      const wetR = 0.5 * (y1 + y3);
      l += wetL * send;
      r += wetR * send;
    }

    out.left[i] = l;
    out.right[i] = r;
  }

  return out;
}
