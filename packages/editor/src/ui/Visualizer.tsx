// インタラクティブ音声ビジュアライザ（大型波形＋対数スペクトログラム＋6帯域推移＋ミニ波形サムネイル）。

import { memo, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { fftInPlace, hannWindow, type AudioStats, type LayerBufferInfo, type StereoBuffer } from "@segraph/core";
import { Badge, Button } from "../aizome/components";
import { useAudioSnapshot, useEditor, useUi } from "./state";

const MIN_FREQ = 30;
const MAX_FREQ = 16000;
const LOG_MIN = Math.log(MIN_FREQ);
const LOG_MAX = Math.log(MAX_FREQ);

function colormapRgb(norm: number): [number, number, number] {
  const v = Math.max(0, Math.min(1, norm));
  // Audio Sheet と一貫した深藍〜紫〜橙〜黄の知覚カラーマップ
  if (v < 0.25) {
    const u = v / 0.25;
    return [Math.round(13 + u * 35), Math.round(18 + u * 12), Math.round(30 + u * 68)];
  }
  if (v < 0.55) {
    const u = (v - 0.25) / 0.3;
    return [Math.round(48 + u * 122), Math.round(30 + u * 20), Math.round(98 + u * 34)];
  }
  if (v < 0.82) {
    const u = (v - 0.55) / 0.27;
    return [Math.round(170 + u * 78), Math.round(50 + u * 112), Math.round(132 - u * 96)];
  }
  const u = (v - 0.82) / 0.18;
  return [Math.round(248 + u * 7), Math.round(162 + u * 86), Math.round(36 + u * 164)];
}

interface SpectrogramCache {
  cols: number;
  rows: number;
  imageData: Uint8ClampedArray;
  centroids: Float32Array;
  bandCurves: Float32Array[]; // 6 bands x cols
}

function computeSpectrogram(buf: StereoBuffer, sampleRate: number, loop: boolean, cols = 360, rows = 150): SpectrogramCache {
  const fftSize = 1024;
  const half = fftSize / 2;
  const win = hannWindow(fftSize);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const imageData = new Uint8ClampedArray(cols * rows * 4);
  const centroids = new Float32Array(cols);
  const bandCurves = Array.from({ length: 6 }, () => new Float32Array(cols));
  const bandEdges: readonly [number, number][] = [
    [20, 60],
    [60, 200],
    [200, 600],
    [600, 2000],
    [2000, 6000],
    [6000, 16000],
  ];

  const rowToBin = new Float64Array(rows);
  for (let r = 0; r < rows; r++) {
    const frac = 1 - r / Math.max(1, rows - 1);
    const hz = Math.exp(LOG_MIN + frac * (LOG_MAX - LOG_MIN));
    rowToBin[r] = (hz * fftSize) / sampleRate;
  }

  const N = buf.length;
  const mags = new Float64Array(half + 1);
  const bandMax = new Float64Array(6).fill(1e-12);

  for (let c = 0; c < cols; c++) {
    const center = Math.floor(((c + 0.5) / cols) * N);
    const start = center - half;
    for (let i = 0; i < fftSize; i++) {
      const idx = start + i;
      let sample = 0;
      if (loop && N > 0) {
        const w = ((idx % N) + N) % N;
        sample = (buf.left[w]! + buf.right[w]!) * 0.5;
      } else if (idx >= 0 && idx < N) {
        sample = (buf.left[idx]! + buf.right[idx]!) * 0.5;
      }
      re[i] = sample * win[i]!;
      im[i] = 0;
    }
    fftInPlace(re, im);

    let sumMag = 0;
    let sumFreqMag = 0;
    const bEnergy = [0, 0, 0, 0, 0, 0];
    const scale = 2 / fftSize;

    for (let k = 1; k <= half; k++) {
      const m = Math.hypot(re[k]!, im[k]!) * scale;
      mags[k] = m;
      const hz = (k * sampleRate) / fftSize;
      if (hz >= 20 && hz <= 16000) {
        sumMag += m;
        sumFreqMag += hz * m;
        const p = m * m;
        for (let b = 0; b < 6; b++) {
          const [lo, hi] = bandEdges[b]!;
          if (hz >= lo && hz < hi) {
            bEnergy[b]! += p;
            break;
          }
        }
      }
    }
    centroids[c] = sumMag > 1e-9 ? sumFreqMag / sumMag : 0;
    for (let b = 0; b < 6; b++) {
      const v = Math.sqrt(bEnergy[b]!);
      bandCurves[b]![c] = v;
      if (v > bandMax[b]!) bandMax[b] = v;
    }

    for (let r = 0; r < rows; r++) {
      const bf = rowToBin[r]!;
      const b0 = Math.max(1, Math.min(half - 1, Math.floor(bf)));
      const frac = bf - b0;
      const m = mags[b0]! * (1 - frac) + mags[b0 + 1]! * frac;
      const db = 20 * Math.log10(Math.max(1e-6, m));
      const norm = (db + 78) / 72;
      const [R, G, B] = colormapRgb(norm);
      const off = (r * cols + c) * 4;
      imageData[off] = R;
      imageData[off + 1] = G;
      imageData[off + 2] = B;
      imageData[off + 3] = 255;
    }
  }

  for (let b = 0; b < 6; b++) {
    const mx = bandMax[b]!;
    for (let c = 0; c < cols; c++) {
      bandCurves[b]![c] = Math.pow(bandCurves[b]![c]! / mx, 0.55);
    }
  }

  return { cols, rows, imageData, centroids, bandCurves };
}

/** 波形＋対数スペクトログラム＋6帯域エネルギー推移の一体ビジュアライザ。 */
export function AudioVisualizer({
  buffer,
  sampleRate,
  duration,
  loop,
  markers,
  stats,
  label,
  referenceBuffer = null,
}: {
  buffer: StereoBuffer;
  sampleRate: number;
  duration: number;
  loop: boolean;
  markers: readonly { timeSec: number; label: string }[];
  stats: AudioStats | null;
  label?: string;
  referenceBuffer?: StereoBuffer | null;
}): ReactNode {
  const { engine } = useEditor();
  const snap = useAudioSnapshot();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const specOffscreenRef = useRef<HTMLCanvasElement | null>(null);
  const [hover, setHover] = useState<{ x: number; timeMs: number; freqHz: number | null } | null>(null);

  const spec = useMemo(() => computeSpectrogram(buffer, sampleRate, loop), [buffer, sampleRate, loop]);

  useEffect(() => {
    const off = document.createElement("canvas");
    off.width = spec.cols;
    off.height = spec.rows;
    const octx = off.getContext("2d");
    if (octx) {
      const img = octx.createImageData(spec.cols, spec.rows);
      img.data.set(spec.imageData);
      octx.putImageData(img, 0, 0);
    }
    specOffscreenRef.current = off;
  }, [spec]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W = Math.max(320, Math.round(rect.width));
    const H = Math.max(260, Math.round(rect.height));
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    // レイアウト比率
    const leftPad = 48;
    const rightPad = 10;
    const topPad = 20;
    const plotW = Math.max(100, W - leftPad - rightPad);
    const waveY = topPad;
    const waveH = Math.round((H - topPad - 24) * 0.34);
    const specY = waveY + waveH + 8;
    const specH = Math.round((H - topPad - 24) * 0.44);
    const bandY = specY + specH + 8;
    const bandH = Math.max(48, H - bandY - 18);

    // ベース背景（音響解析画面専用の暗色キャンバス）
    ctx.fillStyle = "#0b1019";
    ctx.fillRect(0, 0, W, H);

    // パネル枠
    ctx.fillStyle = "#101724";
    ctx.fillRect(leftPad, waveY, plotW, waveH);
    ctx.fillRect(leftPad, specY, plotW, specH);
    ctx.fillRect(leftPad, bandY, plotW, bandH);

    // 時間グリッド
    const gridCount = 8;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    ctx.font = "10px 'IBM Plex Mono', monospace";
    ctx.fillStyle = "#7c8ba1";
    ctx.textAlign = "center";
    for (let g = 0; g <= gridCount; g++) {
      const x = Math.round(leftPad + (g / gridCount) * plotW) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, waveY);
      ctx.lineTo(x, bandY + bandH);
      ctx.stroke();
      const ms = Math.round((g / gridCount) * duration * 1000);
      if (g < gridCount) {
        ctx.fillText(`${ms}ms`, x + 2, H - 5);
      }
    }

    // ---- パネル 1: 波形 (L: cyan / R: violet / RMS: amber) ----
    const midY = waveY + waveH / 2;
    const halfH = waveH / 2 - 4;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.beginPath();
    ctx.moveTo(leftPad, midY);
    ctx.lineTo(leftPad + plotW, midY);
    ctx.stroke();

    // リファレンス WAV ゴースト波形オーバーレイ（アンバー半透明）
    if (referenceBuffer && referenceBuffer.length > 0) {
      const refN = referenceBuffer.length;
      ctx.fillStyle = "rgba(245, 158, 11, 0.36)";
      for (let px = 0; px < plotW; px++) {
        const i0 = Math.floor((px / plotW) * refN);
        const i1 = Math.max(i0 + 1, Math.floor(((px + 1) / plotW) * refN));
        let mn = 0;
        let mx = 0;
        for (let i = i0; i < i1 && i < refN; i++) {
          const s = (referenceBuffer.left[i]! + referenceBuffer.right[i]!) * 0.5;
          if (s < mn) mn = s;
          if (s > mx) mx = s;
        }
        const top = midY - Math.min(1, mx) * halfH;
        const bot = midY - Math.max(-1, mn) * halfH;
        ctx.fillRect(leftPad + px, top, 1, Math.max(1, bot - top));
      }
    }

    const N = buffer.length;
    const rmsPoints: number[] = [];
    for (let px = 0; px < plotW; px++) {
      const i0 = Math.floor((px / plotW) * N);
      const i1 = Math.max(i0 + 1, Math.floor(((px + 1) / plotW) * N));
      let minL = 0;
      let maxL = 0;
      let minR = 0;
      let maxR = 0;
      let sumSq = 0;
      let clip = false;
      for (let i = i0; i < i1 && i < N; i++) {
        const l = buffer.left[i]!;
        const r = buffer.right[i]!;
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (Math.abs(l) > 1 || Math.abs(r) > 1) clip = true;
        sumSq += 0.5 * (l * l + r * r);
      }
      const x = leftPad + px;
      // R (紫)
      ctx.fillStyle = "rgba(167, 139, 250, 0.55)";
      const rTop = midY - Math.min(1, maxR) * halfH;
      const rBot = midY - Math.max(-1, minR) * halfH;
      ctx.fillRect(x, rTop, 1, Math.max(1, rBot - rTop));
      // L (シアン)
      ctx.fillStyle = clip ? "#f43f5e" : "rgba(56, 189, 248, 0.8)";
      const lTop = midY - Math.min(1, maxL) * halfH;
      const lBot = midY - Math.max(-1, minL) * halfH;
      ctx.fillRect(x, lTop, 1, Math.max(1, lBot - lTop));

      const rms = Math.sqrt(sumSq / Math.max(1, i1 - i0));
      rmsPoints.push(rms);
    }

    // RMS 包絡線
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let px = 0; px < rmsPoints.length; px++) {
      const y = midY - Math.min(1, rmsPoints[px]!) * halfH;
      if (px === 0) ctx.moveTo(leftPad + px, y);
      else ctx.lineTo(leftPad + px, y);
    }
    ctx.stroke();

    // 層オフセットマーカー
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = "rgba(251, 191, 36, 0.5)";
    ctx.fillStyle = "#fcd34d";
    ctx.textAlign = "left";
    markers.slice(0, 12).forEach((m, idx) => {
      if (duration <= 0) return;
      const mx = leftPad + (m.timeSec / duration) * plotW;
      ctx.beginPath();
      ctx.moveTo(mx, waveY);
      ctx.lineTo(mx, waveY + waveH);
      ctx.stroke();
      ctx.fillText(m.label.slice(0, 10), mx + 3, waveY + 11 + (idx % 3) * 11);
    });
    ctx.restore();

    // 左軸ラベル (WAVE)
    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "right";
    ctx.fillText("WAVE", leftPad - 6, waveY + 12);
    ctx.fillStyle = "#38bdf8";
    ctx.fillText("L", leftPad - 18, waveY + 26);
    ctx.fillStyle = "#a78bfa";
    ctx.fillText("R", leftPad - 6, waveY + 26);
    ctx.fillStyle = "#fbbf24";
    ctx.fillText("RMS", leftPad - 6, waveY + 39);

    // ---- パネル 2: 対数スペクトログラム ----
    if (specOffscreenRef.current) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(specOffscreenRef.current, leftPad, specY, plotW, specH);
    }

    // 周波数横ガイド
    const hzMarks = [60, 200, 600, 2000, 6000, 12000];
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "right";
    for (const hz of hzMarks) {
      const norm = (Math.log(hz) - LOG_MIN) / (LOG_MAX - LOG_MIN);
      const y = specY + (1 - norm) * specH;
      ctx.beginPath();
      ctx.moveTo(leftPad, y);
      ctx.lineTo(leftPad + plotW, y);
      ctx.stroke();
      ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, leftPad - 6, y + 3);
    }

    // スペクトル重心カーブ
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = "rgba(125, 211, 252, 0.85)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    let started = false;
    for (let c = 0; c < spec.cols; c++) {
      const hz = spec.centroids[c]!;
      if (hz < MIN_FREQ) continue;
      const x = leftPad + (c / Math.max(1, spec.cols - 1)) * plotW;
      const norm = Math.max(0, Math.min(1, (Math.log(hz) - LOG_MIN) / (LOG_MAX - LOG_MIN)));
      const y = specY + (1 - norm) * specH;
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // ---- パネル 3: 6 帯域エネルギー推移 ----
    const bandNames = ["AIR", "PRES", "MID", "LMID", "BASS", "SUB"];
    const bandColors = ["#f472b6", "#fbbf24", "#34d399", "#2dd4bf", "#60a5fa", "#a78bfa"];
    const laneH = bandH / 6;
    for (let i = 0; i < 6; i++) {
      const bIdx = 5 - i; // 上から Air -> Sub
      const yBase = bandY + (i + 1) * laneH - 2;
      const curve = spec.bandCurves[bIdx]!;
      ctx.fillStyle = bandColors[i]!;
      ctx.globalAlpha = 0.78;
      ctx.beginPath();
      ctx.moveTo(leftPad, yBase);
      for (let c = 0; c < spec.cols; c++) {
        const x = leftPad + (c / Math.max(1, spec.cols - 1)) * plotW;
        const h = curve[c]! * (laneH - 3);
        ctx.lineTo(x, yBase - h);
      }
      ctx.lineTo(leftPad + plotW, yBase);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.fillStyle = bandColors[i]!;
      ctx.textAlign = "right";
      ctx.fillText(bandNames[i]!, leftPad - 6, yBase - 1);
    }

    // ヘッダ情報
    ctx.fillStyle = "#cbd5e1";
    ctx.textAlign = "left";
    const title = label ?? `${Math.round(duration * 1000)}ms  |  ${sampleRate}Hz  |  ${loop ? "LOOP" : "ONESHOT"}`;
    ctx.fillText(title, leftPad, 13);
    if (stats) {
      ctx.textAlign = "right";
      ctx.fillStyle = stats.warnings.length > 0 ? "#fbbf24" : "#34d399";
      ctx.fillText(
        stats.warnings.length > 0 ? `WARN ${stats.warnings.length}` : "ALL CHECKS OK",
        leftPad + plotW,
        13,
      );
    }

    // ホバーライン
    if (hover) {
      ctx.strokeStyle = "rgba(226, 232, 240, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hover.x, waveY);
      ctx.lineTo(hover.x, bandY + bandH);
      ctx.stroke();
    }

    // 再生ヘッド
    if (snap.playing && duration > 0) {
      const px = leftPad + Math.max(0, Math.min(1, snap.playheadSec / duration)) * plotW;
      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(px, waveY);
      ctx.lineTo(px, bandY + bandH);
      ctx.stroke();
    }

    ctx.restore();
  }, [buffer, referenceBuffer, duration, sampleRate, loop, markers, stats, spec, hover, snap.playing, snap.playheadSec, label]);

  const handleMove = (e: ReactMouseEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const leftPad = 48;
    const plotW = Math.max(100, rect.width - leftPad - 10);
    if (x < leftPad || x > leftPad + plotW) {
      setHover(null);
      return;
    }
    const fracX = (x - leftPad) / plotW;
    const timeMs = Math.round(fracX * duration * 1000);
    const waveH = Math.round((rect.height - 44) * 0.34);
    const specY = 20 + waveH + 8;
    const specH = Math.round((rect.height - 44) * 0.44);
    let freqHz: number | null = null;
    if (y >= specY && y <= specY + specH) {
      const fracY = 1 - (y - specY) / specH;
      freqHz = Math.round(Math.exp(LOG_MIN + fracY * (LOG_MAX - LOG_MIN)));
    }
    setHover({ x, timeMs, freqHz });
  };

  const handleClick = (e: ReactMouseEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (!canvas || duration <= 0) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const leftPad = 48;
    const plotW = Math.max(100, rect.width - leftPad - 10);
    if (x < leftPad || x > leftPad + plotW) return;
    const sec = ((x - leftPad) / plotW) * duration;
    engine.play(sec);
  };

  return (
    <div className="se-viz-wrap">
      <canvas
        ref={canvasRef}
        className="se-viz-canvas"
        onMouseMove={handleMove}
        onMouseLeave={() => setHover(null)}
        onClick={handleClick}
        title="クリックした位置から再生"
      />
      {hover && (
        <div className="se-viz-readout">
          <span>{hover.timeMs} ms</span>
          {hover.freqHz !== null && <span>{hover.freqHz >= 1000 ? `${(hover.freqHz / 1000).toFixed(2)} kHz` : `${hover.freqHz} Hz`}</span>}
        </div>
      )}
    </div>
  );
}

/** mix.layers の各層を縦積み比較＋ワンクリック Solo 試聴できるビュー。 */
export function LayersVisualizer({
  layers,
  duration,
}: {
  layers: readonly LayerBufferInfo[];
  duration: number;
}): ReactNode {
  const { ui } = useEditor();
  const { soloNodeId } = useUi();

  if (layers.length === 0) {
    return <p className="se-empty">このグラフには mix.layers がありません。全波形ビューで確認してください。</p>;
  }

  return (
    <div className="se-layers-view">
      {layers.map((layer) => {
        let peak = 0;
        for (let i = 0; i < layer.buffer.length; i++) {
          peak = Math.max(peak, Math.abs(layer.buffer.left[i]!), Math.abs(layer.buffer.right[i]!));
        }
        const rawDb = peak > 1e-6 ? 20 * Math.log10(peak) : -120;
        const effDb = rawDb + layer.gainDb;
        const isSolo = soloNodeId === layer.nodeId;
        return (
          <div key={`${layer.slot}-${layer.nodeId}`} className={`se-layer-row ${isSolo ? "is-solo" : ""}`}>
            <div className="se-layer-meta">
              <div className="se-layer-title">
                <span className="se-layer-slot">#{layer.slot}</span>
                <span className="se-mono">{layer.nodeId}</span>
                <Button
                  size="sm"
                  variant={isSolo ? "primary" : "ghost"}
                  onClick={() => ui.toggleSolo(layer.nodeId)}
                  title="この層だけソロ試聴 (S)"
                >
                  S
                </Button>
              </div>
              <div className="se-layer-stats">
                <span>+{Math.round(layer.offsetSec * 1000)}ms</span>
                <span>mix {layer.gainDb >= 0 ? `+${layer.gainDb.toFixed(1)}` : layer.gainDb.toFixed(1)}dB</span>
                <Badge tone={effDb > 0 ? "danger" : "neutral"}>
                  eff {effDb > -90 ? `${effDb.toFixed(1)}dB` : "-∞"}
                </Badge>
              </div>
            </div>
            <div className="se-layer-wave">
              <MiniWaveform buffer={layer.buffer} width={480} height={44} />
              <span className="se-layer-dur">{Math.round(duration * 1000)}ms</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** グラフノードカードや層リストに埋め込む軽量ミニ波形サムネイル。 */
export const MiniWaveform = memo(function MiniWaveform({
  buffer,
  width = 160,
  height = 42,
  accent = "#38bdf8",
  muted = false,
}: {
  buffer: StereoBuffer | undefined;
  width?: number;
  height?: number;
  accent?: string;
  muted?: boolean;
}): ReactNode {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = "#0b1019";
    ctx.fillRect(0, 0, width, height);

    const mid = height / 2;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(width, mid);
    ctx.stroke();

    if (!buffer || buffer.length === 0) {
      ctx.restore();
      return;
    }

    const N = buffer.length;
    let peak = 0;
    for (let i = 0; i < N; i += Math.max(1, Math.floor(N / 512))) {
      peak = Math.max(peak, Math.abs(buffer.left[i]!), Math.abs(buffer.right[i]!));
    }
    const norm = peak > 1e-5 ? 1 / Math.max(0.25, peak) : 1;
    const halfH = height / 2 - 3;

    ctx.fillStyle = muted ? "rgba(148, 163, 184, 0.35)" : accent;
    for (let px = 0; px < width; px++) {
      const i0 = Math.floor((px / width) * N);
      const i1 = Math.max(i0 + 1, Math.floor(((px + 1) / width) * N));
      let lo = 0;
      let hi = 0;
      for (let i = i0; i < i1 && i < N; i++) {
        const v = (buffer.left[i]! + buffer.right[i]!) * 0.5 * norm;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const yTop = mid - Math.min(1, hi) * halfH;
      const yBot = mid - Math.max(-1, lo) * halfH;
      ctx.fillRect(px, yTop, 1, Math.max(1, yBot - yTop));
    }
    ctx.restore();
  }, [buffer, width, height, accent, muted]);

  return <canvas ref={ref} className="se-mini-wave" style={{ width, height }} />;
});
