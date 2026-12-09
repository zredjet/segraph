// プロ音響診断モーダル（2D リサージュ位相ベクトルスコープ ＋ 2048-pt 対数 FFT アナライザ ＋ ループシーム拡大鏡）。

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  computeMagnitudeSpectrum,
  createStereoBuffer,
  hzToNoteString,
  type AudioStats,
  type StereoBuffer,
} from "@segraph/core";
import { Button } from "../aizome/components";

type MeterTab = "scope_fft" | "loop_seam";

const MIN_F = 30;
const MAX_F = 16000;
const LOG_MIN = Math.log(MIN_F);
const LOG_MAX = Math.log(MAX_F);

function computeAvgSpectrumDb(buf: StereoBuffer, sampleRate: number, fftSize = 2048): { freqs: Float64Array; db: Float64Array } {
  const half = fftSize >> 1;
  const freqs = new Float64Array(half + 1);
  const accum = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) freqs[k] = (k * sampleRate) / fftSize;

  const frames = 8;
  const mono = new Float64Array(buf.length);
  for (let i = 0; i < buf.length; i++) mono[i] = (buf.left[i]! + buf.right[i]!) * 0.5;
  const win = new Float64Array(fftSize);
  for (let k = 0; k < fftSize; k++) win[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / fftSize));

  let count = 0;
  for (let f = 0; f < frames; f++) {
    const center = Math.floor(((f + 0.5) / frames) * mono.length);
    const mag = computeMagnitudeSpectrum(mono, center, fftSize, win);
    for (let k = 0; k <= half; k++) {
      const m = mag[k] ?? 0;
      accum[k] = accum[k]! + m * m;
    }
    count++;
  }
  const db = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) {
    const rms = Math.sqrt(accum[k]! / Math.max(1, count));
    db[k] = Math.max(-90, Math.min(6, 20 * Math.log10(Math.max(1e-6, rms))));
  }
  return { freqs, db };
}

function buildSeamPreviewBuffer(buf: StereoBuffer, sampleRate: number): StereoBuffer {
  const halfSamples = Math.min(Math.floor(buf.length / 2), Math.round(sampleRate * 0.25));
  const segLen = Math.max(64, halfSamples * 2);
  const repeats = 3;
  const out = createStereoBuffer(segLen * repeats);
  for (let r = 0; r < repeats; r++) {
    const base = r * segLen;
    // 末尾 halfSamples
    const tailStart = Math.max(0, buf.length - halfSamples);
    for (let i = 0; i < halfSamples; i++) {
      out.left[base + i] = buf.left[tailStart + i] ?? 0;
      out.right[base + i] = buf.right[tailStart + i] ?? 0;
    }
    // 先頭 halfSamples
    for (let i = 0; i < halfSamples; i++) {
      out.left[base + halfSamples + i] = buf.left[i] ?? 0;
      out.right[base + halfSamples + i] = buf.right[i] ?? 0;
    }
  }
  // 全体の始端・終端だけ 4ms フェードして試聴クリック防止
  const fade = Math.min(Math.round(sampleRate * 0.004), Math.floor(out.length / 6));
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    out.left[i] = out.left[i]! * w;
    out.right[i] = out.right[i]! * w;
    out.left[out.length - 1 - i] = out.left[out.length - 1 - i]! * w;
    out.right[out.length - 1 - i] = out.right[out.length - 1 - i]! * w;
  }
  return out;
}

export function ProMetersModal({
  buffer,
  sampleRate,
  loop,
  stats,
  referenceBuffer = null,
  referenceSampleRate = 48000,
  initialTab = "scope_fft",
  onPreviewBuffer,
  onClose,
}: {
  buffer: StereoBuffer;
  sampleRate: number;
  loop: boolean;
  stats: AudioStats | null;
  referenceBuffer?: StereoBuffer | null;
  referenceSampleRate?: number;
  initialTab?: MeterTab;
  onPreviewBuffer: (buf: StereoBuffer, sr: number) => void;
  onClose: () => void;
}): ReactNode {
  const [tab, setTab] = useState<MeterTab>(initialTab);
  const [hoverFft, setHoverFft] = useState<{ x: number; hz: number; db: number; note: string } | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement>(null);
  const fftCanvasRef = useRef<HTMLCanvasElement>(null);
  const seamCanvasRef = useRef<HTMLCanvasElement>(null);

  const curSpec = useMemo(() => computeAvgSpectrumDb(buffer, sampleRate, 2048), [buffer, sampleRate]);
  const refSpec = useMemo(
    () => (referenceBuffer ? computeAvgSpectrumDb(referenceBuffer, referenceSampleRate, 2048) : null),
    [referenceBuffer, referenceSampleRate],
  );

  // 相関 φ と L/R バランス
  const stereoInfo = useMemo(() => {
    let dot = 0;
    let eL = 0;
    let eR = 0;
    const step = Math.max(1, Math.floor(buffer.length / 4096));
    for (let i = 0; i < buffer.length; i += step) {
      const l = buffer.left[i]!;
      const r = buffer.right[i]!;
      dot += l * r;
      eL += l * l;
      eR += r * r;
    }
    const corr = eL > 1e-12 && eR > 1e-12 ? Math.max(-1, Math.min(1, dot / Math.sqrt(eL * eR))) : 1;
    const bal = eL + eR > 1e-12 ? (eR - eL) / (eL + eR) : 0;
    return { corr, bal };
  }, [buffer]);

  // ループシーム不連続量（末尾サンプル vs 先頭サンプル）
  const seamStats = useMemo(() => {
    const n = buffer.length;
    if (n < 4) return { jumpDb: -120, rmsJumpDb: 0 };
    const dL = Math.abs((buffer.left[n - 1] ?? 0) - (buffer.left[0] ?? 0));
    const dR = Math.abs((buffer.right[n - 1] ?? 0) - (buffer.right[0] ?? 0));
    const jump = Math.max(dL, dR);
    const jumpDb = jump > 1e-6 ? 20 * Math.log10(jump) : -120;
    const win = Math.min(Math.floor(n / 4), Math.round(sampleRate * 0.025));
    let eHead = 0;
    let eTail = 0;
    for (let i = 0; i < win; i++) {
      eHead += buffer.left[i]! * buffer.left[i]! + buffer.right[i]! * buffer.right[i]!;
      const ti = n - 1 - i;
      eTail += buffer.left[ti]! * buffer.left[ti]! + buffer.right[ti]! * buffer.right[ti]!;
    }
    const rmsH = Math.sqrt(eHead / Math.max(1, win * 2));
    const rmsT = Math.sqrt(eTail / Math.max(1, win * 2));
    const rmsJumpDb = rmsH > 1e-5 && rmsT > 1e-5 ? Math.abs(20 * Math.log10(rmsH / rmsT)) : 0;
    return { jumpDb, rmsJumpDb };
  }, [buffer, sampleRate]);

  // 2D リサージュ位相スコープ描画
  useEffect(() => {
    if (tab !== "scope_fft") return;
    const canvas = scopeCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const size = 240;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#070b13";
    ctx.fillRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.43;

    // ガイド円・M/S 軸（45° 回転リサージュ）
    ctx.strokeStyle = "rgba(148,163,184,0.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx - r * 0.707, cy - r * 0.707);
    ctx.lineTo(cx + r * 0.707, cy + r * 0.707);
    ctx.moveTo(cx + r * 0.707, cy - r * 0.707);
    ctx.lineTo(cx - r * 0.707, cy + r * 0.707);
    ctx.stroke();

    ctx.font = "9px 'IBM Plex Mono', monospace";
    ctx.fillStyle = "#64748b";
    ctx.fillText("M (+)", cx - 12, 12);
    ctx.fillText("L", 12, 22);
    ctx.fillText("R", size - 20, 22);
    ctx.fillText("S (-)", size - 32, cy - 4);

    // ノーマライズしてドット散布
    let peak = 0.05;
    const step = Math.max(1, Math.floor(buffer.length / 2600));
    for (let i = 0; i < buffer.length; i += step) {
      peak = Math.max(peak, Math.abs(buffer.left[i]!), Math.abs(buffer.right[i]!));
    }
    const scale = r / (peak * 1.15);

    ctx.fillStyle = "rgba(56, 189, 248, 0.42)";
    for (let i = 0; i < buffer.length; i += step) {
      const l = buffer.left[i]!;
      const rVal = buffer.right[i]!;
      // X = Side (R - L), Y = Mid (L + R)
      const side = (rVal - l) * 0.7071;
      const mid = (l + rVal) * 0.7071;
      const px = cx + side * scale;
      const py = cy - mid * scale;
      ctx.fillRect(px, py, 1.5, 1.5);
    }
    ctx.restore();
  }, [tab, buffer]);

  // 高解像度 2048-pt 対数 FFT スペクトラム描画
  useEffect(() => {
    if (tab !== "scope_fft") return;
    const canvas = fftCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = 520;
    const H = 240;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#070b13";
    ctx.fillRect(0, 0, W, H);

    const padL = 36;
    const padR = 10;
    const padT = 14;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xOfHz = (hz: number): number =>
      padL + Math.max(0, Math.min(1, (Math.log(Math.max(MIN_F, hz)) - LOG_MIN) / (LOG_MAX - LOG_MIN))) * plotW;
    const yOfDb = (db: number): number =>
      padT + Math.max(0, Math.min(1, (0 - db) / 84)) * plotH;

    // 周波数・dB グリッド
    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.lineWidth = 1;
    ctx.font = "9.5px 'IBM Plex Mono', monospace";
    ctx.fillStyle = "#64748b";
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = xOfHz(f);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x - 8, H - 6);
    }
    for (const d of [0, -18, -36, -54, -72]) {
      const y = yOfDb(d);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(`${d}`, 4, y + 3);
    }

    const drawCurve = (spec: { freqs: Float64Array; db: Float64Array }, stroke: string, fill: string | null) => {
      ctx.beginPath();
      let started = false;
      for (let k = 1; k < spec.freqs.length; k++) {
        const hz = spec.freqs[k]!;
        if (hz < MIN_F || hz > MAX_F) continue;
        const x = xOfHz(hz);
        const y = yOfDb(spec.db[k]!);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      if (fill && started) {
        ctx.lineTo(padL + plotW, padT + plotH);
        ctx.lineTo(padL, padT + plotH);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
      }
    };

    if (refSpec) {
      drawCurve(refSpec, "rgba(245, 158, 11, 0.88)", "rgba(245, 158, 11, 0.12)");
    }
    drawCurve(curSpec, "#38bdf8", "rgba(56, 189, 248, 0.16)");

    // 最大ピーク 3 点に自動周波数＆音名タグ
    let topK = 1;
    let topDb = -90;
    for (let k = 2; k < curSpec.freqs.length - 1; k++) {
      const hz = curSpec.freqs[k]!;
      if (hz < 45 || hz > 12000) continue;
      if (curSpec.db[k]! > topDb) {
        topDb = curSpec.db[k]!;
        topK = k;
      }
    }
    if (topDb > -75) {
      const hz = curSpec.freqs[topK]!;
      const px = xOfHz(hz);
      const py = yOfDb(topDb);
      ctx.fillStyle = "#f472b6";
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      const note = hzToNoteString(hz);
      ctx.fillStyle = "#fbcfe8";
      ctx.fillText(`PK ${Math.round(hz)}Hz ${note}`, Math.min(W - 115, px + 6), Math.max(14, py - 4));
    }

    if (hoverFft) {
      ctx.strokeStyle = "rgba(226, 232, 240, 0.45)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoverFft.x, padT);
      ctx.lineTo(hoverFft.x, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }, [tab, curSpec, refSpec, hoverFft]);

  // ループシーム拡大鏡描画（末尾 80ms + 先頭 80ms）
  useEffect(() => {
    if (tab !== "loop_seam") return;
    const canvas = seamCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = 760;
    const H = 220;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#070b13";
    ctx.fillRect(0, 0, W, H);

    const halfMs = 80;
    const halfN = Math.min(Math.floor(buffer.length / 2), Math.max(32, Math.round((halfMs / 1000) * sampleRate)));
    const midX = W / 2;
    const midY = H / 2;
    const ampH = H * 0.42;

    // 背景網掛け（左=末尾、右=先頭）
    ctx.fillStyle = "rgba(167, 139, 250, 0.06)";
    ctx.fillRect(0, 0, midX, H);
    ctx.fillStyle = "rgba(56, 189, 248, 0.06)";
    ctx.fillRect(midX, 0, midX, H);

    // ゼロ線
    ctx.strokeStyle = "rgba(148,163,184,0.2)";
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(W, midY);
    ctx.stroke();

    // 波形プロット（末尾 halfN → 先頭 halfN）
    const totalPts = halfN * 2;
    const drawCh = (arr: Float64Array, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let px = 0; px < W; px++) {
        const idx = Math.floor((px / W) * totalPts);
        const sIdx = idx < halfN ? Math.max(0, buffer.length - halfN + idx) : Math.min(buffer.length - 1, idx - halfN);
        const y = midY - Math.max(-1, Math.min(1, arr[sIdx] ?? 0)) * ampH;
        if (px === 0) ctx.moveTo(px, y);
        else ctx.lineTo(px, y);
      }
      ctx.stroke();
    };
    drawCh(buffer.right, "rgba(167, 139, 250, 0.65)");
    drawCh(buffer.left, "#38bdf8");

    // 中央シームライン
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.8;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(midX, 0);
    ctx.lineTo(midX, H);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = "10px 'IBM Plex Mono', monospace";
    ctx.fillStyle = "#c4b5fd";
    ctx.fillText(`← 末尾 -${halfMs}ms`, 10, 16);
    ctx.fillStyle = "#7dd3fc";
    ctx.fillText(`先頭 +${halfMs}ms →`, W - 102, 16);
    ctx.fillStyle = "#fbbf24";
    ctx.fillText("SEAM 0ms", midX + 6, 16);

    ctx.restore();
  }, [tab, buffer, sampleRate]);

  const handleFftMove = (e: ReactMouseEvent<HTMLCanvasElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 520;
    const padL = 36;
    const plotW = 520 - padL - 10;
    if (x < padL || x > padL + plotW) {
      setHoverFft(null);
      return;
    }
    const frac = (x - padL) / plotW;
    const hz = Math.exp(LOG_MIN + frac * (LOG_MAX - LOG_MIN));
    const bin = Math.max(1, Math.min(curSpec.db.length - 1, Math.round((hz * 2048) / sampleRate)));
    setHoverFft({ x, hz, db: curSpec.db[bin]!, note: hzToNoteString(hz) });
  };

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="se-modal se-pro-meters" role="dialog" aria-label="プロ音響診断（位相スコープ・FFT・ループシーム）" data-testid="pro-meters-modal">
        <div className="se-modal__head">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <strong>プロ音響診断アナライザ</strong>
            <div className="se-seg">
              <button
                type="button"
                className={`se-seg__btn ${tab === "scope_fft" ? "is-active" : ""}`}
                data-testid="meters-tab-fft"
                onClick={() => setTab("scope_fft")}
              >
                2D 位相スコープ ＋ FFT
              </button>
              <button
                type="button"
                className={`se-seg__btn ${tab === "loop_seam" ? "is-active" : ""}`}
                data-testid="meters-tab-seam"
                onClick={() => setTab("loop_seam")}
              >
                {`ループシーム拡大鏡${loop ? " (LOOP)" : ""}`}
              </button>
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            閉じる
          </Button>
        </div>

        {tab === "scope_fft" ? (
          <div className="se-meters-grid">
            <div className="se-meters-card">
              <div className="se-meters-card__head">
                <span className="se-mono">2D VECTORSCOPE (M/S)</span>
                <span className="se-mono" style={{ color: stereoInfo.corr < 0 ? "#f43f5e" : "#34d399" }}>
                  {`φ ${stereoInfo.corr >= 0 ? "+" : ""}${stereoInfo.corr.toFixed(2)}`}
                </span>
              </div>
              <canvas ref={scopeCanvasRef} className="se-meters-canvas" style={{ width: 240, height: 240 }} data-testid="vectorscope-canvas" />
              <div className="se-meters-card__foot se-mono">
                <span>{`L/R Bal: ${stereoInfo.bal >= 0 ? `R+${Math.round(stereoInfo.bal * 100)}%` : `L+${Math.round(-stereoInfo.bal * 100)}%`}`}</span>
                {stats && <span>{`Mono損: ${stats.summary.monoLossDb.toFixed(1)}dB`}</span>}
              </div>
            </div>

            <div className="se-meters-card" style={{ flex: 1 }}>
              <div className="se-meters-card__head">
                <span className="se-mono">
                  {`LOG FFT SPECTRUM (2048-pt)${refSpec ? " · アンバー=参考WAV" : ""}`}
                </span>
                <span className="se-mono" style={{ color: "#7dd3fc" }}>
                  {hoverFft ? `${Math.round(hoverFft.hz)}Hz (${hoverFft.note}) · ${hoverFft.db.toFixed(1)}dB` : "カーソルで周波数・音名表示"}
                </span>
              </div>
              <canvas
                ref={fftCanvasRef}
                className="se-meters-canvas"
                style={{ width: "100%", height: 240 }}
                data-testid="fft-canvas"
                onMouseMove={handleFftMove}
                onMouseLeave={() => setHoverFft(null)}
              />
              <div className="se-meters-card__foot se-mono">
                {stats && (
                  <>
                    <span>{`重心: ${Math.round(stats.summary.centroidHz)}Hz`}</span>
                    <span>{`LUFS: ${stats.summary.lufs.toFixed(1)}`}</span>
                    <span>{`TP: ${stats.summary.truePeakDbtp.toFixed(1)} dBTP`}</span>
                  </>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="se-seam-view" data-testid="loop-seam-view">
            <div className="se-meters-card__head">
              <span className="se-mono">LOOP SEAM INSPECTOR（末尾 80ms ｜ 先頭 80ms 突き合わせ）</span>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="se-delta-pill">{`境界段差 ${seamStats.jumpDb > -90 ? `${seamStats.jumpDb.toFixed(1)}dB` : "-∞"}`}</span>
                <span className="se-delta-pill">{`RMS 差 ${seamStats.rmsJumpDb.toFixed(1)}dB`}</span>
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="seam-preview-btn"
                  onClick={() => onPreviewBuffer(buildSeamPreviewBuffer(buffer, sampleRate), sampleRate)}
                >
                  ▶ 継ぎ目前後 0.5s を 3 連試聴
                </Button>
              </div>
            </div>
            <canvas ref={seamCanvasRef} className="se-meters-canvas" style={{ width: "100%", height: 220 }} data-testid="seam-canvas" />
            <p className="se-muted" style={{ margin: "4px 0 0", fontSize: 11.5 }}>
              中央のアンバー線（SEAM 0ms）で波形が急峻に途切れているとループ時にプチッというクリック音が出ます。
              <code>audio.loop: true</code> とループ対応ノードを使うと自動で連続化されます。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
