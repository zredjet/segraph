// Audio Sheet RGBA ラスタライザ（1200×760 固定、完全決定的、純粋 TypeScript。SPEC 11.1）。
// 外部フォントや Canvas 2D を一切使わず、埋め込み 5×7 ビットマップフォントで文字を描く。

import { diffAudioStats, isSustainedMusicalTone, type AudioStats } from "./analyze";
import { clamp, gainToDb, type StereoBuffer } from "./buffer";
import { computeMagnitudeSpectrumInto, hannWindow } from "./fft";
import type { MotionAudioCorrespondence } from "./motion";
import type { LayerBufferInfo } from "./render";
import type { AudioQualityScore } from "./score";

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface SheetZoomRange {
  readonly startSec: number;
  readonly endSec: number;
}

export interface SheetRenderOptions {
  /** 表示する時間範囲（秒）。省略時は全体 [0, duration]。 */
  readonly zoom?: SheetZoomRange;
  /** motion セクションが有効なグラフのみ下部に動作レーンを追加描画（未指定時は 1200×760 バイト完全一致）。 */
  readonly motion?: MotionAudioCorrespondence;
}

export interface CompareSheetEntry {
  readonly label: string;
  readonly buffer: StereoBuffer;
  readonly stats: AudioStats;
  readonly score: AudioQualityScore;
}

// 5×7 ビットマップフォント（ASCII 印字可能文字の必要セット。各要素 7 行、下位 5 bit が左右）
const FONT_5X7: Readonly<Record<string, readonly number[]>> = {
  " ": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  "3": [0x1e, 0x01, 0x01, 0x0e, 0x01, 0x01, 0x1e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
  c: [0x00, 0x00, 0x0e, 0x10, 0x10, 0x11, 0x0e],
  d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
  e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  f: [0x06, 0x08, 0x1c, 0x08, 0x08, 0x08, 0x08],
  g: [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x0e],
  h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
  i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x11, 0x11],
  n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
  o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  p: [0x00, 0x00, 0x1e, 0x11, 0x1e, 0x10, 0x10],
  q: [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x01],
  r: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
  s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  t: [0x08, 0x08, 0x1c, 0x08, 0x08, 0x09, 0x06],
  u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
  v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  w: [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a],
  x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  y: [0x00, 0x00, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ",": [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
  ":": [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  "+": [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  "/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  "|": [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  "(": [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ")": [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  "[": [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
  "]": [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
  "%": [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  "#": [0x0a, 0x1f, 0x0a, 0x0a, 0x1f, 0x0a, 0x00],
  "_": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  "=": [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
  "!": [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  "<": [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
  ">": [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
};

type Rgb = readonly [number, number, number];

class Canvas {
  readonly data: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
    bg: Rgb,
  ) {
    this.data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      this.data[p] = bg[0];
      this.data[p + 1] = bg[1];
      this.data[p + 2] = bg[2];
      this.data[p + 3] = 255;
    }
  }

  pixel(x: number, y: number, c: Rgb, alpha = 1): void {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return;
    const p = (iy * this.width + ix) * 4;
    if (alpha >= 1) {
      this.data[p] = c[0];
      this.data[p + 1] = c[1];
      this.data[p + 2] = c[2];
      this.data[p + 3] = 255;
    } else if (alpha > 0) {
      const inv = 1 - alpha;
      this.data[p] = Math.round(this.data[p]! * inv + c[0] * alpha);
      this.data[p + 1] = Math.round(this.data[p + 1]! * inv + c[1] * alpha);
      this.data[p + 2] = Math.round(this.data[p + 2]! * inv + c[2] * alpha);
      this.data[p + 3] = 255;
    }
  }

  fillRect(x: number, y: number, w: number, h: number, c: Rgb, alpha = 1): void {
    const x0 = Math.max(0, x | 0);
    const y0 = Math.max(0, y | 0);
    const x1 = Math.min(this.width, (x + w) | 0);
    const y1 = Math.min(this.height, (y + h) | 0);
    if (x0 >= x1 || y0 >= y1 || alpha <= 0) return;
    const data = this.data;
    const width = this.width;
    const r = c[0];
    const g = c[1];
    const b = c[2];
    if (alpha >= 1) {
      for (let yy = y0; yy < y1; yy++) {
        let p = (yy * width + x0) * 4;
        for (let xx = x0; xx < x1; xx++) {
          data[p] = r;
          data[p + 1] = g;
          data[p + 2] = b;
          data[p + 3] = 255;
          p += 4;
        }
      }
    } else {
      const inv = 1 - alpha;
      for (let yy = y0; yy < y1; yy++) {
        let p = (yy * width + x0) * 4;
        for (let xx = x0; xx < x1; xx++) {
          data[p] = Math.round(data[p]! * inv + r * alpha);
          data[p + 1] = Math.round(data[p + 1]! * inv + g * alpha);
          data[p + 2] = Math.round(data[p + 2]! * inv + b * alpha);
          data[p + 3] = 255;
          p += 4;
        }
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, c: Rgb, alpha = 1): void {
    this.hLine(x, x + w - 1, y, c, alpha);
    this.hLine(x, x + w - 1, y + h - 1, c, alpha);
    this.vLine(x, y, y + h - 1, c, alpha);
    this.vLine(x + w - 1, y, y + h - 1, c, alpha);
  }

  hLine(x0: number, x1: number, y: number, c: Rgb, alpha = 1, dashed = false): void {
    const a = Math.min(x0, x1) | 0;
    const b = Math.max(x0, x1) | 0;
    for (let x = a; x <= b; x++) {
      if (dashed && ((x >> 2) & 1) === 1) continue;
      this.pixel(x, y, c, alpha);
    }
  }

  vLine(x: number, y0: number, y1: number, c: Rgb, alpha = 1, dashed = false): void {
    const a = Math.min(y0, y1) | 0;
    const b = Math.max(y0, y1) | 0;
    for (let y = a; y <= b; y++) {
      if (dashed && ((y >> 2) & 1) === 1) continue;
      this.pixel(x, y, c, alpha);
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, c: Rgb, alpha = 1): void {
    let ax = x0 | 0;
    let ay = y0 | 0;
    const bx = x1 | 0;
    const by = y1 | 0;
    const dx = Math.abs(bx - ax);
    const dy = -Math.abs(by - ay);
    const sx = ax < bx ? 1 : -1;
    const sy = ay < by ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.pixel(ax, ay, c, alpha);
      if (ax === bx && ay === by) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        ax += sx;
      }
      if (e2 <= dx) {
        err += dx;
        ay += sy;
      }
    }
  }

  text(str: string, x: number, y: number, c: Rgb, scale = 1): void {
    let cx = x | 0;
    const cy = y | 0;
    for (let idx = 0; idx < str.length; idx++) {
      const ch = str[idx]!;
      const glyph = FONT_5X7[ch] ?? FONT_5X7[ch.toUpperCase()] ?? FONT_5X7[" "]!;
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row]!;
        for (let col = 0; col < 5; col++) {
          if ((bits & (1 << (4 - col))) !== 0) {
            if (scale === 1) {
              this.pixel(cx + col, cy + row, c);
            } else {
              this.fillRect(cx + col * scale, cy + row * scale, scale, scale, c);
            }
          }
        }
      }
      cx += 6 * scale;
    }
  }

  textRight(str: string, rightX: number, y: number, c: Rgb, scale = 1): void {
    const w = str.length * 6 * scale;
    this.text(str, rightX - w, y, c, scale);
  }
}

function writeMagmaPair(data: Uint8Array, p: number, uRaw: number): void {
  const u = clamp(uRaw, 0, 1);
  let r: number;
  let g: number;
  let b: number;
  if (u <= 0.18) {
    const f = u / 0.18;
    r = Math.round(16 + (34 - 16) * f);
    g = Math.round(20 + (24 - 20) * f);
    b = Math.round(30 + (78 - 30) * f);
  } else if (u <= 0.38) {
    const f = (u - 0.18) / (0.38 - 0.18);
    r = Math.round(34 + (96 - 34) * f);
    g = Math.round(24 + (32 - 24) * f);
    b = Math.round(78 + (128 - 78) * f);
  } else if (u <= 0.58) {
    const f = (u - 0.38) / (0.58 - 0.38);
    r = Math.round(96 + (186 - 96) * f);
    g = Math.round(32 + (56 - 32) * f);
    b = Math.round(128 + (118 - 128) * f);
  } else if (u <= 0.78) {
    const f = (u - 0.58) / (0.78 - 0.58);
    r = Math.round(186 + (242 - 186) * f);
    g = Math.round(56 + (126 - 56) * f);
    b = Math.round(118 + (56 - 118) * f);
  } else if (u <= 0.92) {
    const f = (u - 0.78) / (0.92 - 0.78);
    r = Math.round(242 + (252 - 242) * f);
    g = Math.round(126 + (206 - 126) * f);
    b = Math.round(56 + (98 - 56) * f);
  } else {
    const f = (u - 0.92) / (1.0 - 0.92);
    r = Math.round(252 + (255 - 252) * f);
    g = Math.round(206 + (250 - 206) * f);
    b = Math.round(98 + (224 - 98) * f);
  }
  data[p] = r;
  data[p + 1] = g;
  data[p + 2] = b;
  data[p + 3] = 255;
  data[p + 4] = r;
  data[p + 5] = g;
  data[p + 6] = b;
  data[p + 7] = 255;
}

// Aizome ダークパレット
const COL_BG: Rgb = [16, 20, 28];
const COL_PANEL: Rgb = [22, 27, 38];
const COL_BORDER: Rgb = [46, 56, 74];
const COL_GRID: Rgb = [36, 44, 60];
const COL_TEXT: Rgb = [224, 232, 244];
const COL_MUTED: Rgb = [138, 152, 176];
const COL_CYAN: Rgb = [72, 188, 248];
const COL_VIOLET: Rgb = [168, 134, 252];
const COL_AMBER: Rgb = [250, 190, 72];
const COL_GREEN: Rgb = [76, 214, 140];
const COL_RED: Rgb = [248, 86, 96];

const BAND_COLORS: readonly Rgb[] = [
  [126, 108, 250], // Sub 20-60
  [72, 156, 250],  // Bass 60-200
  [64, 208, 196],  // LMid 200-600
  [124, 216, 110], // Mid 600-2k
  [248, 188, 72],  // Pres 2k-6k
  [248, 108, 136], // Air 6k-16k
];

const BAND_LABELS = ["SUB", "BASS", "LMID", "MID", "PRES", "AIR"] as const;

function formatTimeMsLabel(sec: number, viewDurSec: number): string {
  const ms = sec * 1000;
  return viewDurSec < 0.1 ? `${ms.toFixed(1)}ms` : `${Math.round(ms)}ms`;
}

export function renderAudioSheetRgba(
  name: string,
  buffer: StereoBuffer,
  stats: AudioStats,
  markers: readonly { timeSec: number; label: string }[] = [],
  options: SheetRenderOptions = {},
): RgbaImage {
  const W = 1200;
  const H = options.motion ? 876 : 760;
  const cv = new Canvas(W, H, COL_BG);

  const sr = stats.audio.sampleRate;
  const dur = stats.audio.duration;
  const n = buffer.length;
  const mono = new Float64Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (buffer.left[i]! + buffer.right[i]!);

  const viewStart = options.zoom ? clamp(options.zoom.startSec, 0, Math.max(0, dur - 0.002)) : 0;
  const viewEnd = options.zoom ? clamp(options.zoom.endSec, Math.min(dur, viewStart + 0.002), dur) : dur;
  const viewDur = Math.max(1e-6, viewEnd - viewStart);
  const isZoomed = options.zoom !== undefined && (viewStart > 1e-6 || viewEnd < dur - 1e-6);
  const startSamp = clamp(Math.floor(viewStart * sr), 0, Math.max(0, n - 1));
  const endSamp = clamp(Math.ceil(viewEnd * sr), startSamp + 1, n);
  const viewSamples = Math.max(1, endSamp - startSamp);

  // =========================================================================
  // ヘッダーバー（y: 0..42）
  // =========================================================================
  cv.fillRect(0, 0, W, 42, [20, 25, 36]);
  cv.hLine(0, W - 1, 42, COL_BORDER);

  const metaStr = `${Math.round(dur * 1000)}ms | ${sr}Hz | ${stats.audio.channels}ch | ${stats.audio.loop ? "LOOP" : "ONESHOT"}`;
  const zoomTag = isZoomed ? `ZOOM ${formatTimeMsLabel(viewStart, viewDur)}-${formatTimeMsLabel(viewEnd, viewDur)}` : "";
  const zoomTagW = isZoomed ? zoomTag.length * 6 + 14 : 0;
  const zoomTagX = W - 134 - zoomTagW;
  const headerRightLimitX = isZoomed ? zoomTagX - 14 : W - 136;
  const metaW = metaStr.length * 6;
  const maxTitleChars = Math.max(12, Math.floor((headerRightLimitX - metaW - 32) / 12));
  const rawTitle = `SEGRAPH  ${name}`;
  const headerTitle = rawTitle.length > maxTitleChars ? `${rawTitle.slice(0, Math.max(10, maxTitleChars - 2))}..` : rawTitle;
  cv.text(headerTitle, 16, 14, COL_TEXT, 2);

  const metaX = Math.min(Math.max(420, 16 + headerTitle.length * 12 + 16), Math.max(16, headerRightLimitX - metaW));
  cv.text(metaStr, metaX, 17, COL_MUTED, 1);

  if (isZoomed) {
    cv.fillRect(zoomTagX, 10, zoomTagW, 22, COL_CYAN, 0.18);
    cv.strokeRect(zoomTagX, 10, zoomTagW, 22, COL_CYAN, 0.8);
    cv.text(zoomTag, zoomTagX + 7, 17, COL_CYAN, 1);
  }

  const warnCount = stats.warnings.length;
  const badgeCol = warnCount === 0 ? COL_GREEN : stats.warnings.some((w) => w.code === "W_CLIPPING" || w.code === "W_SILENT") ? COL_RED : COL_AMBER;
  const badgeText = warnCount === 0 ? "OK 0 WARN" : `WARN ${warnCount}`;
  cv.fillRect(W - 122, 10, 108, 22, badgeCol, 0.2);
  cv.strokeRect(W - 122, 10, 108, 22, badgeCol, 0.85);
  cv.text(badgeText, W - 110, 17, badgeCol, 1);

  // 共通プロット領域（左メインカラム）
  const px = 82;
  const pw = 838;

  // =========================================================================
  // パネル 1：波形 & エンベロープ（y: 54..206）
  // =========================================================================
  const wy = 54;
  const wh = 152;
  cv.fillRect(px, wy, pw, wh, COL_PANEL);
  cv.strokeRect(px, wy, pw, wh, COL_BORDER);
  cv.text("WAVE", 10, wy + 8, COL_MUTED, 1);
  cv.text("L", 10, wy + 24, COL_CYAN, 1);
  cv.text("R", 22, wy + 24, COL_VIOLET, 1);
  cv.text("RMS", 10, wy + 38, COL_AMBER, 1);

  const wMid = wy + Math.floor(wh / 2);
  const wHalf = Math.floor(wh / 2) - 8;

  // 振幅グリッド（0dB / -6dB / -18dB）
  cv.hLine(px + 1, px + pw - 2, wMid, COL_GRID);
  for (const [amp, label] of [[1.0, "0dB"], [0.5, "-6"], [0.125, "-18"]] as const) {
    const dy = Math.round(amp * wHalf);
    cv.hLine(px + 1, px + pw - 2, wMid - dy, COL_GRID, 0.8, true);
    cv.hLine(px + 1, px + pw - 2, wMid + dy, COL_GRID, 0.8, true);
    cv.textRight(label, px - 6, wMid - dy - 3, COL_MUTED, 1);
  }

  // 列ごとの波形 min/max と RMS
  let prevRmsY = wMid;
  for (let col = 0; col < pw; col++) {
    const s0 = startSamp + Math.floor((col * viewSamples) / pw);
    const s1 = Math.max(s0 + 1, startSamp + Math.floor(((col + 1) * viewSamples) / pw));
    let minL = 1;
    let maxL = -1;
    let minR = 1;
    let maxR = -1;
    let sq = 0;
    let clipped = false;
    for (let i = s0; i < s1 && i < n; i++) {
      const l = buffer.left[i]!;
      const r = buffer.right[i]!;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (Math.abs(l) > 1.0 || Math.abs(r) > 1.0) clipped = true;
      sq += 0.5 * (l * l + r * r);
    }
    const rms = Math.sqrt(sq / Math.max(1, s1 - s0));
    const x = px + col;

    // R 波形（紫）
    const yR0 = wMid - Math.round(clamp(maxR, -1, 1) * wHalf);
    const yR1 = wMid - Math.round(clamp(minR, -1, 1) * wHalf);
    cv.vLine(x, yR0, yR1, COL_VIOLET, 0.55);

    // L 波形（シアン）
    const yL0 = wMid - Math.round(clamp(maxL, -1, 1) * wHalf);
    const yL1 = wMid - Math.round(clamp(minL, -1, 1) * wHalf);
    cv.vLine(x, yL0, yL1, COL_CYAN, 0.8);

    // クリップ箇所を赤ハイライト
    if (clipped) {
      cv.vLine(x, wy + 2, wy + 9, COL_RED, 1);
      cv.vLine(x, wy + wh - 10, wy + wh - 3, COL_RED, 1);
    }

    // RMS 包絡線（上側）
    const rmsY = wMid - Math.round(clamp(rms, 0, 1) * wHalf);
    if (col > 0) cv.line(x - 1, prevRmsY, x, rmsY, COL_AMBER, 0.9);
    prevRmsY = rmsY;
  }

  // レイヤー／ノート開始マーカー（X/Y 2D 矩形衝突判定＋左右逃がし＋リーダー線で密集時も重なり完全回避）
  const visibleMarkers = markers
    .filter((mk) => mk.timeSec >= viewStart - 1e-6 && mk.timeSec <= viewEnd + 1e-6)
    .sort((a, b) => a.timeSec - b.timeSec);
  const numLanes = 9;
  const lanePitch = 15;
  const pillH = 12;
  const padX = 4;
  const padY = 2;
  const placedRects: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  const drawnLineX = new Set<number>();

  const rectOverlaps = (x0: number, y0: number, x1: number, y1: number): boolean => {
    for (const r of placedRects) {
      if (!(x1 + padX <= r.x0 || x0 >= r.x1 + padX || y1 + padY <= r.y0 || y0 >= r.y1 + padY)) {
        return true;
      }
    }
    return false;
  };

  for (const mk of visibleMarkers) {
    const mx = px + Math.round(((mk.timeSec - viewStart) / viewDur) * pw);
    if (mx > px + 1 && mx < px + pw - 2) {
      if (!drawnLineX.has(mx)) {
        cv.vLine(mx, wy + 1, wy + wh - 2, COL_AMBER, 0.55, true);
        drawnLineX.add(mx);
      }
      const text = mk.label.slice(0, 12);
      const pillW = text.length * 6 + 6;
      const minX = px + 3;
      const maxX = px + pw - pillW - 3;
      const rightX = clamp(mx + 4, minX, maxX);
      const leftX = mx - pillW - 4;

      let chosenX = rightX;
      let chosenY = wy + 4;
      let placed = false;

      // 1) まず縦破線の右隣で空きレーンを探す
      for (let lane = 0; lane < numLanes; lane++) {
        const y0 = wy + 4 + lane * lanePitch;
        if (!rectOverlaps(rightX, y0, rightX + pillW, y0 + pillH)) {
          chosenX = rightX;
          chosenY = y0;
          placed = true;
          break;
        }
      }
      // 2) 右隣が全段埋まっていれば左隣で空きレーンを探す
      if (!placed && leftX >= minX) {
        for (let lane = 0; lane < numLanes; lane++) {
          const y0 = wy + 4 + lane * lanePitch;
          if (!rectOverlaps(leftX, y0, leftX + pillW, y0 + pillH)) {
            chosenX = leftX;
            chosenY = y0;
            placed = true;
            break;
          }
        }
      }
      // 3) それでも埋まっていれば既存ピルの右端・左端基準で全レーン探索し、mx に最も近い空き座標を選ぶ
      if (!placed) {
        let bestDist = Infinity;
        for (let lane = 0; lane < numLanes; lane++) {
          const y0 = wy + 4 + lane * lanePitch;
          const candidates = new Set<number>([rightX]);
          if (leftX >= minX) candidates.add(leftX);
          for (const r of placedRects) {
            if (Math.abs(r.y0 - y0) < pillH + padY) {
              const rx = r.x1 + padX;
              if (rx <= maxX) candidates.add(rx);
              const lxCand = r.x0 - pillW - padX;
              if (lxCand >= minX) candidates.add(lxCand);
            }
          }
          for (const cx of candidates) {
            const clampedX = clamp(cx, minX, maxX);
            if (!rectOverlaps(clampedX, y0, clampedX + pillW, y0 + pillH)) {
              const dist = Math.abs(clampedX + pillW * 0.5 - mx) + lane * 4;
              if (dist < bestDist) {
                bestDist = dist;
                chosenX = clampedX;
                chosenY = y0;
                placed = true;
              }
            }
          }
        }
      }

      placedRects.push({ x0: chosenX, y0: chosenY, x1: chosenX + pillW, y1: chosenY + pillH });

      // アンカー縦線とピルが離れている場合はリーダー線で結ぶ
      const midPillY = chosenY + Math.floor(pillH / 2);
      if (chosenX > mx + 4) {
        cv.hLine(mx, chosenX, midPillY, COL_AMBER, 0.55);
      } else if (chosenX + pillW < mx - 4) {
        cv.hLine(chosenX + pillW, mx, midPillY, COL_AMBER, 0.55);
      }
      cv.fillRect(chosenX, chosenY, pillW, pillH, [14, 18, 28], 0.9);
      cv.strokeRect(chosenX, chosenY, pillW, pillH, COL_AMBER, 0.55);
      cv.text(text, chosenX + 3, chosenY + 3, COL_AMBER, 1);
    }
  }

  // =========================================================================
  // パネル 2：対数周波数スペクトログラム（y: 218..538, 30Hz〜16kHz）
  // =========================================================================
  const sy = 218;
  const sh = 320;
  cv.fillRect(px, sy, pw, sh, COL_PANEL);
  cv.strokeRect(px, sy, pw, sh, COL_BORDER);
  cv.text("SPEC", 10, sy + 6, COL_MUTED, 1);
  cv.text("Hz", 10, sy + 18, COL_MUTED, 1);

  // ズーム時は短窓 STFT へ自動適応し、トランジェントや曲げ波分散の時間分解能を高める
  const fftSize = !isZoomed ? 1024 : viewDur <= 0.12 ? 256 : viewDur <= 0.35 ? 512 : 1024;
  const win = hannWindow(fftSize);
  const binHz = sr / fftSize;
  const fMin = 30;
  const fMax = Math.min(16000, sr * 0.45);
  const logMin = Math.log(fMin);
  const logMax = Math.log(fMax);

  // STFT の時間列を 2px 幅（419 列）で計算して描画（十分高精細かつ高速）
  const specCols = Math.floor(pw / 2);
  const bandTimeline = Array.from({ length: 6 }, () => new Float64Array(specCols));
  const centroidCols = new Float64Array(specCols);
  const magBins = (fftSize >> 1) + 1;
  const fftRe = new Float64Array(fftSize);
  const fftIm = new Float64Array(fftSize);
  const magBuf = new Float64Array(magBins);
  const specRows = sh - 2;
  const rowB0 = new Int32Array(specRows);
  const rowBFrac = new Float64Array(specRows);
  for (let row = 0; row < specRows; row++) {
    const frac = 1 - row / (sh - 3);
    const freq = Math.exp(logMin + frac * (logMax - logMin));
    const bf = freq / binHz;
    const b0 = clamp(Math.floor(bf), 1, magBins - 2);
    rowB0[row] = b0;
    rowBFrac[row] = bf - b0;
  }
  const cvData = cv.data;
  const rowStrideBytes = W * 4;

  for (let sc = 0; sc < specCols; sc++) {
    const centerSample = clamp(Math.floor(startSamp + ((sc + 0.5) / specCols) * viewSamples), 0, Math.max(0, n - 1));
    const mag = computeMagnitudeSpectrumInto(mono, centerSample, fftSize, win, fftRe, fftIm, magBuf, stats.audio.loop);

    // 重心と 6 帯域パワー
    let wFreq = 0;
    let mSum = 0;
    let bp0 = 0;
    let bp1 = 0;
    let bp2 = 0;
    let bp3 = 0;
    let bp4 = 0;
    let bp5 = 0;
    for (let b = 1; b < magBins; b++) {
      const f = b * binHz;
      if (f < 20 || f > 16000) continue;
      const m = mag[b]!;
      const p = m * m;
      wFreq += f * m;
      mSum += m;
      if (f < 60) bp0 += p;
      else if (f < 200) bp1 += p;
      else if (f < 600) bp2 += p;
      else if (f < 2000) bp3 += p;
      else if (f < 6000) bp4 += p;
      else bp5 += p;
    }
    centroidCols[sc] = mSum > 1e-5 ? wFreq / mSum : 0;
    bandTimeline[0]![sc] = Math.sqrt(bp0);
    bandTimeline[1]![sc] = Math.sqrt(bp1);
    bandTimeline[2]![sc] = Math.sqrt(bp2);
    bandTimeline[3]![sc] = Math.sqrt(bp3);
    bandTimeline[4]![sc] = Math.sqrt(bp4);
    bandTimeline[5]![sc] = Math.sqrt(bp5);

    // 縦軸ピクセルを対数周波数へ写像して Magma 描画
    const x0 = px + sc * 2;
    let pixOff = (sy + 1) * rowStrideBytes + x0 * 4;
    for (let row = 0; row < specRows; row++) {
      const b0 = rowB0[row]!;
      const bFrac = rowBFrac[row]!;
      const m = mag[b0]! * (1 - bFrac) + mag[b0 + 1]! * bFrac;
      const db = gainToDb(m);
      const norm = clamp((db + 80) / 76, 0, 1);
      writeMagmaPair(cvData, pixOff, norm);
      pixOff += rowStrideBytes;
    }
  }

  // 周波数目盛り線とラベル
  const freqTicks: readonly (readonly [number, string])[] = [
    [60, "60"],
    [125, "125"],
    [250, "250"],
    [500, "500"],
    [1000, "1k"],
    [2000, "2k"],
    [4000, "4k"],
    [8000, "8k"],
    [16000, "16k"],
  ];
  for (const [f, label] of freqTicks) {
    if (f < fMin || f > fMax) continue;
    const frac = (Math.log(f) - logMin) / (logMax - logMin);
    const yy = sy + 1 + Math.round((1 - frac) * (sh - 3));
    cv.hLine(px + 1, px + pw - 2, yy, [255, 255, 255], 0.14, true);
    cv.textRight(label, px - 6, yy - 3, COL_MUTED, 1);
  }

  // スペクトル重心曲線オーバーレイ（シアン点線）
  let prevCx = -1;
  let prevCy = -1;
  for (let sc = 0; sc < specCols; sc++) {
    const cf = centroidCols[sc]!;
    if (cf >= fMin && cf <= fMax) {
      const frac = (Math.log(cf) - logMin) / (logMax - logMin);
      const cx = px + sc * 2;
      const cy = sy + 1 + Math.round((1 - frac) * (sh - 3));
      if (prevCx >= 0 && sc % 2 === 0) {
        cv.line(prevCx, prevCy, cx, cy, COL_CYAN, 0.85);
      }
      prevCx = cx;
      prevCy = cy;
    } else {
      prevCx = -1;
    }
  }

  // =========================================================================
  // パネル 3：6 帯域エネルギー推移（y: 550..726）
  // =========================================================================
  const by = 550;
  const bh = 176;
  cv.fillRect(px, by, pw, bh, COL_PANEL);
  cv.strokeRect(px, by, pw, bh, COL_BORDER);
  cv.text("BANDS", 8, by + 6, COL_MUTED, 1);

  const rowH = Math.floor((bh - 8) / 6);
  for (let k = 0; k < 6; k++) {
    // 上が高域（Air）、下が低域（Sub）になるよう反転表示
    const bandIdx = 5 - k;
    const ry = by + 4 + k * rowH;
    cv.textRight(BAND_LABELS[bandIdx]!, px - 6, ry + Math.floor((rowH - 7) / 2), BAND_COLORS[bandIdx]!, 1);
    cv.hLine(px + 1, px + pw - 2, ry + rowH - 1, COL_GRID, 0.5);

    const series = bandTimeline[bandIdx]!;
    const colRgb = BAND_COLORS[bandIdx]!;
    for (let sc = 0; sc < specCols; sc++) {
      const db = gainToDb(series[sc]!);
      const u = clamp((db + 72) / 68, 0, 1);
      const barH = Math.round(u * (rowH - 4));
      if (barH > 0) {
        const x0 = px + sc * 2;
        cv.fillRect(x0, ry + rowH - 2 - barH, 2, barH, colRgb, 0.3 + u * 0.7);
      }
    }
  }

  // 共通下部時間軸（ms）
  const timeTicks = 8;
  for (let ti = 0; ti <= timeTicks; ti++) {
    const frac = ti / timeTicks;
    const tx = px + Math.round(frac * pw);
    cv.vLine(tx, wy + 1, wy + wh - 2, COL_GRID, 0.45, true);
    cv.vLine(tx, by + 1, by + bh - 2, COL_GRID, 0.45, true);
    const tickSec = viewStart + frac * viewDur;
    const msLabel = formatTimeMsLabel(tickSec, viewDur);
    const lx = ti === timeTicks ? tx - msLabel.length * 6 : tx - Math.floor((msLabel.length * 6) / 2);
    cv.text(msLabel, Math.max(px, lx), by + bh + 8, COL_MUTED, 1);
  }

  // =========================================================================
  // 右サイドバー：LTAS・環境耐性・指標・警告（x: 936..1186）
  // =========================================================================
  const rx = 936;
  const rw = 250;

  // --- Box 1: LTAS 帯域バランス ---
  const b1y = 54;
  const b1h = 152;
  cv.fillRect(rx, b1y, rw, b1h, COL_PANEL);
  cv.strokeRect(rx, b1y, rw, b1h, COL_BORDER);
  cv.text("BAND BALANCE (LTAS)", rx + 10, b1y + 10, COL_TEXT, 1);

  const bandVals = [
    stats.summary.bands.sub,
    stats.summary.bands.bass,
    stats.summary.bands.lowMid,
    stats.summary.bands.mid,
    stats.summary.bands.presence,
    stats.summary.bands.air,
  ];
  for (let k = 0; k < 6; k++) {
    const idx = 5 - k;
    const yRow = b1y + 28 + k * 19;
    const pct = Math.round(bandVals[idx]! * 100);
    cv.text(BAND_LABELS[idx]!, rx + 10, yRow + 3, BAND_COLORS[idx]!, 1);
    const barX = rx + 48;
    const barMax = 150;
    cv.fillRect(barX, yRow + 2, barMax, 10, [30, 36, 50]);
    const bw = Math.round(clamp(bandVals[idx]!, 0, 1) * barMax);
    if (bw > 0) cv.fillRect(barX, yRow + 2, bw, 10, BAND_COLORS[idx]!, 0.9);
    cv.textRight(`${pct}%`, rx + rw - 10, yRow + 3, COL_TEXT, 1);
  }

  // --- Box 2: 再生環境耐性（Stereo / Mono / Phone） ---
  const b2y = 218;
  const b2h = 132;
  cv.fillRect(rx, b2y, rw, b2h, COL_PANEL);
  cv.strokeRect(rx, b2y, rw, b2h, COL_BORDER);
  cv.text("PLAYBACK RESILIENCE", rx + 10, b2y + 10, COL_TEXT, 1);

  const envRows: readonly (readonly [string, number, Rgb])[] = [
    ["STEREO", stats.summary.stereoRmsDb, COL_CYAN],
    ["MONO", stats.summary.monoRmsDb, stats.summary.monoLossDb > 3 ? COL_RED : COL_GREEN],
    ["PHONE", stats.summary.phoneRmsDb, stats.summary.phoneLossDb > 12 ? COL_AMBER : COL_VIOLET],
  ];
  for (let i = 0; i < envRows.length; i++) {
    const [label, dbVal, col] = envRows[i]!;
    const yr = b2y + 32 + i * 24;
    cv.text(label, rx + 10, yr + 3, COL_MUTED, 1);
    const bx = rx + 58;
    const bwMax = 122;
    cv.fillRect(bx, yr + 2, bwMax, 10, [30, 36, 50]);
    const norm = clamp((dbVal + 60) / 60, 0, 1);
    cv.fillRect(bx, yr + 2, Math.round(norm * bwMax), 10, col, 0.9);
    cv.textRight(`${dbVal.toFixed(1)}dB`, rx + rw - 10, yr + 3, COL_TEXT, 1);
  }
  cv.text(
    `MonoLoss:${stats.summary.monoLossDb.toFixed(1)}dB Phone:${stats.summary.phoneLossDb.toFixed(1)}dB`,
    rx + 10,
    b2y + 110,
    COL_MUTED,
    1,
  );

  // --- Box 3: 主要音響指標 ---
  const b3y = 362;
  const b3h = 196;
  cv.fillRect(rx, b3y, rw, b3h, COL_PANEL);
  cv.strokeRect(rx, b3y, rw, b3h, COL_BORDER);
  cv.text("METRICS", rx + 10, b3y + 10, COL_TEXT, 1);

  const metricsRows: readonly (readonly [string, string])[] = [
    ["LeadSil", `${stats.summary.leadingSilenceMs.toFixed(1)} ms`],
    ["Attack", `${stats.summary.attackMs.toFixed(1)} ms`],
    ["Active", `${stats.summary.activeDurationMs.toFixed(0)} ms`],
    ["LUFS", `${stats.summary.lufs.toFixed(1)} LUFS`],
    ["Peak/TP", `${stats.summary.peakDb.toFixed(1)} / ${stats.summary.truePeakDbtp.toFixed(1)} dB`],
    ["Crest", `${stats.summary.crestDb.toFixed(1)} dB`],
    ["Centroid", `${stats.summary.centroidHz} Hz`],
    ["Flatness", `${stats.summary.flatness.toFixed(3)}`],
    ["Pitch", stats.summary.dominantNote ? `${stats.summary.dominantNote}` : "-"],
    ["DC Off", `${stats.summary.dcOffset.toFixed(4)}`],
  ];
  for (let i = 0; i < metricsRows.length; i++) {
    const [k, v] = metricsRows[i]!;
    const yr = b3y + 28 + i * 16;
    cv.text(k, rx + 10, yr, COL_MUTED, 1);
    cv.textRight(v, rx + rw - 10, yr, COL_TEXT, 1);
  }

  // --- Box 4: 警告一覧 ---
  const b4y = 570;
  const b4h = 156;
  cv.fillRect(rx, b4y, rw, b4h, COL_PANEL);
  cv.strokeRect(rx, b4y, rw, b4h, COL_BORDER);
  cv.text("WARNINGS", rx + 10, b4y + 10, COL_TEXT, 1);

  if (stats.warnings.length === 0) {
    cv.fillRect(rx + 10, b4y + 30, rw - 20, 22, COL_GREEN, 0.16);
    cv.strokeRect(rx + 10, b4y + 30, rw - 20, 22, COL_GREEN, 0.6);
    cv.text("ALL CHECKS PASSED", rx + 24, b4y + 37, COL_GREEN, 1);
    if (stats.loopSeam) {
      cv.text(`SeamJump: ${stats.loopSeam.sampleJump}`, rx + 10, b4y + 66, COL_MUTED, 1);
      cv.text(`SeamRms:  ${stats.loopSeam.rmsDiffDb} dB`, rx + 10, b4y + 82, COL_MUTED, 1);
      cv.text(`SeamSpec: ${stats.loopSeam.spectralDiff}`, rx + 10, b4y + 98, COL_MUTED, 1);
    }
  } else {
    for (let i = 0; i < Math.min(5, stats.warnings.length); i++) {
      const w = stats.warnings[i]!;
      const yr = b4y + 28 + i * 24;
      const wc = w.code === "W_CLIPPING" || w.code === "W_SILENT" ? COL_RED : COL_AMBER;
      cv.fillRect(rx + 10, yr, rw - 20, 19, wc, 0.16);
      cv.strokeRect(rx + 10, yr, rw - 20, 19, wc, 0.7);
      cv.text(w.code, rx + 16, yr + 6, wc, 1);
    }
  }

  if (options.motion) {
    const mot = options.motion;
    const my = 758;
    const mh = 104;
    cv.fillRect(px, my, pw, mh, COL_PANEL);
    cv.strokeRect(px, my, pw, mh, COL_BORDER);
    cv.text("MOTION", 14, my + 12, COL_CYAN, 1);
    const trkShort = mot.trackName.replace(/[^ -~]/g, "?").slice(0, 10);
    cv.text(trkShort, 14, my + 28, COL_MUTED, 1);
    cv.text(`LAG:${mot.motionPeakLagMs >= 0 ? "+" : ""}${mot.motionPeakLagMs}ms`, 14, my + 44, COL_AMBER, 1);

    const curve = mot.velocityCurve;
    if (curve.length >= 2) {
      let prevX = -1;
      let prevY = my + mh - 12;
      for (let c = 0; c < curve.length; c++) {
        const tSec = (c / (curve.length - 1)) * dur;
        if (tSec < viewStart || tSec > viewEnd) continue;
        const x = px + Math.round(((tSec - viewStart) / viewDur) * (pw - 2)) + 1;
        const y = my + mh - 12 - Math.round(clamp(curve[c]!, 0, 1) * (mh - 26));
        if (prevX >= px) {
          cv.line(prevX, prevY, x, y, COL_CYAN, 0.95);
        }
        prevX = x;
        prevY = y;
      }
    }
    for (const cMs of mot.contactCandidateTimesMs) {
      const cSec = cMs / 1000;
      if (cSec < viewStart || cSec > viewEnd) continue;
      const cx = px + Math.round(((cSec - viewStart) / viewDur) * (pw - 2)) + 1;
      cv.vLine(cx, my + 4, my + mh - 4, COL_AMBER, 0.85, true);
      cv.text("HIT", Math.min(px + pw - 22, cx + 3), my + 8, COL_AMBER, 1);
    }

    cv.fillRect(rx, my, rw, mh, COL_PANEL);
    cv.strokeRect(rx, my, rw, mh, COL_BORDER);
    cv.text("MOTION CORRESPONDENCE", rx + 10, my + 10, COL_TEXT, 1);
    cv.text(`MOT PK: ${mot.motionPeakTimeMs}ms | AUD: ${mot.audioPeakTimeMs}ms`, rx + 10, my + 28, COL_MUTED, 1);
    cv.text(`LAG: ${mot.motionPeakLagMs >= 0 ? "+" : ""}${mot.motionPeakLagMs}ms (NO AUTO-ALIGN)`, rx + 10, my + 44, COL_CYAN, 1);
    cv.text(`UNVOICED: ${mot.unvoicedMotionWindows.length} | STATIC-AUD: ${mot.staticAudioWindows.length}`, rx + 10, my + 60, COL_AMBER, 1);
    const conveyTxt = (mot.conveyBySound.length > 0 ? mot.conveyBySound.join(",") : "n/a")
      .replace(/[^ -~]/g, "?")
      .slice(0, 28);
    cv.text(`BY SND: ${conveyTxt}`, rx + 10, my + 78, COL_GREEN, 1);
  }

  return { width: W, height: H, data: cv.data };
}

/** --layers 用：ミキサー入力層を同一時間軸で縦積み比較する PNG 用 RGBA 画像を作る。 */
export function renderLayersSheetRgba(
  name: string,
  layers: readonly LayerBufferInfo[],
  duration: number,
  sampleRate: number,
  options: SheetRenderOptions = {},
): RgbaImage {
  const W = 1200;
  const rowH = 124;
  const count = Math.max(1, layers.length);
  const H = 64 + count * rowH + 28;
  const cv = new Canvas(W, H, COL_BG);

  const viewStart = options.zoom ? clamp(options.zoom.startSec, 0, Math.max(0, duration - 0.002)) : 0;
  const viewEnd = options.zoom ? clamp(options.zoom.endSec, Math.min(duration, viewStart + 0.002), duration) : duration;
  const viewDur = Math.max(1e-6, viewEnd - viewStart);
  const isZoomed = options.zoom !== undefined && (viewStart > 1e-6 || viewEnd < duration - 1e-6);

  cv.fillRect(0, 0, W, 42, [20, 25, 36]);
  cv.hLine(0, W - 1, 42, COL_BORDER);
  const metaSuffix = isZoomed ? ` | ZOOM ${formatTimeMsLabel(viewStart, viewDur)}-${formatTimeMsLabel(viewEnd, viewDur)}` : "";
  const layersMetaStr = `${layers.length} layers | ${Math.round(duration * 1000)}ms | ${sampleRate}Hz${metaSuffix}`;
  const layersMetaW = layersMetaStr.length * 6;
  const maxLayersTitleChars = Math.max(16, Math.floor((W - 16 - layersMetaW - 32) / 12));
  const rawLayersTitle = `SEGRAPH LAYERS  ${name}`;
  const layersTitle = rawLayersTitle.length > maxLayersTitleChars
    ? `${rawLayersTitle.slice(0, Math.max(14, maxLayersTitleChars - 2))}..`
    : rawLayersTitle;
  cv.text(layersTitle, 16, 14, COL_TEXT, 2);
  const layersMetaX = Math.min(Math.max(520, 16 + layersTitle.length * 12 + 16), Math.max(16, W - 16 - layersMetaW));
  cv.text(layersMetaStr, layersMetaX, 17, isZoomed ? COL_CYAN : COL_MUTED, 1);

  const px = 148;
  const pw = W - px - 24;
  const palette: readonly Rgb[] = [COL_CYAN, COL_AMBER, COL_VIOLET, COL_GREEN, [248, 120, 160], [110, 210, 210], [230, 170, 110], [170, 190, 240]];

  for (let idx = 0; idx < layers.length; idx++) {
    const layer = layers[idx]!;
    const y0 = 54 + idx * rowH;
    const h = rowH - 12;
    const colRgb = palette[idx % palette.length]!;
    cv.fillRect(px, y0, pw, h, COL_PANEL);
    cv.strokeRect(px, y0, pw, h, COL_BORDER);

    // 左ラベル
    cv.text(`#${layer.slot} ${layer.nodeId.slice(0, 16)}`, 14, y0 + 16, colRgb, 1);
    cv.text(`off: ${Math.round(layer.offsetSec * 1000)}ms`, 14, y0 + 32, COL_MUTED, 1);

    // ピーク算出（生出力＋ミックスゲイン適用後の実効ピークを併記）
    const buf = layer.buffer;
    const n = buf.length;
    const startSamp = clamp(Math.floor(viewStart * sampleRate), 0, Math.max(0, n - 1));
    const endSamp = clamp(Math.ceil(viewEnd * sampleRate), startSamp + 1, n);
    const viewSamples = Math.max(1, endSamp - startSamp);
    let pk = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!));
      if (a > pk) pk = a;
    }
    const rawPkDb = gainToDb(pk);
    const effPkDb = rawPkDb + layer.gainDb;
    const gSign = layer.gainDb >= 0 ? "+" : "";
    cv.text(`pk:  ${rawPkDb.toFixed(1)}dB`, 14, y0 + 48, COL_MUTED, 1);
    cv.text(`mix: ${gSign}${layer.gainDb.toFixed(1)}dB`, 14, y0 + 64, COL_MUTED, 1);
    cv.text(`eff: ${effPkDb.toFixed(1)}dB`, 14, y0 + 80, effPkDb > 0 ? COL_AMBER : COL_TEXT, 1);

    const midY = y0 + Math.floor(h / 2);
    const half = Math.floor(h / 2) - 6;
    cv.hLine(px + 1, px + pw - 2, midY, COL_GRID);

    for (let col = 0; col < pw; col++) {
      const s0 = startSamp + Math.floor((col * viewSamples) / pw);
      const s1 = Math.max(s0 + 1, startSamp + Math.floor(((col + 1) * viewSamples) / pw));
      let minV = 1;
      let maxV = -1;
      for (let i = s0; i < s1 && i < n; i++) {
        const m = 0.5 * (buf.left[i]! + buf.right[i]!);
        if (m < minV) minV = m;
        if (m > maxV) maxV = m;
      }
      const yTop = midY - Math.round(clamp(maxV, -1, 1) * half);
      const yBot = midY - Math.round(clamp(minV, -1, 1) * half);
      cv.vLine(px + col, yTop, yBot, colRgb, 0.85);
    }

    if (layer.offsetSec > 0 && layer.offsetSec >= viewStart && layer.offsetSec <= viewEnd) {
      const ox = px + Math.round(((layer.offsetSec - viewStart) / viewDur) * pw);
      cv.vLine(ox, y0 + 1, y0 + h - 2, COL_AMBER, 0.8, true);
    }
  }

  // 下部時間軸
  const footY = 54 + count * rowH + 6;
  for (let ti = 0; ti <= 8; ti++) {
    const frac = ti / 8;
    const tx = px + Math.round(frac * pw);
    const lbl = formatTimeMsLabel(viewStart + frac * viewDur, viewDur);
    cv.text(lbl, Math.min(W - lbl.length * 6 - 4, Math.max(px, tx - Math.floor((lbl.length * 6) / 2))), footY, COL_MUTED, 1);
  }

  return { width: W, height: H, data: cv.data };
}

/** segraph diff 用：Before vs After の差分スペクトログラム＋RMS 重ね＋指標デルタシート（1200×760）。 */
export function renderDiffSheetRgba(
  labelA: string,
  bufA: StereoBuffer,
  statsA: AudioStats,
  labelB: string,
  bufB: StereoBuffer,
  statsB: AudioStats,
): RgbaImage {
  const W = 1200;
  const H = 760;
  const cv = new Canvas(W, H, COL_BG);
  const diff = diffAudioStats(statsA, statsB);

  // ヘッダーバー
  cv.fillRect(0, 0, W, 42, [20, 25, 36]);
  cv.hLine(0, W - 1, 42, COL_BORDER);
  cv.text("SEGRAPH DIFF", 16, 14, COL_TEXT, 2);
  cv.text(`A: ${labelA.slice(0, 28)}  ->  B: ${labelB.slice(0, 28)}`, 240, 17, COL_MUTED, 1);

  const px = 82;
  const pw = 838;
  const maxDur = Math.max(0.01, statsA.audio.duration, statsB.audio.duration);
  const srA = statsA.audio.sampleRate;
  const srB = statsB.audio.sampleRate;

  const monoA = new Float64Array(bufA.length);
  for (let i = 0; i < bufA.length; i++) monoA[i] = 0.5 * (bufA.left[i]! + bufA.right[i]!);
  const monoB = new Float64Array(bufB.length);
  for (let i = 0; i < bufB.length; i++) monoB[i] = 0.5 * (bufB.left[i]! + bufB.right[i]!);

  // パネル 1：Before(シアン) vs After(アンバー) RMS 包絡重ね合わせ（y: 54..214）
  const wy = 54;
  const wh = 160;
  cv.fillRect(px, wy, pw, wh, COL_PANEL);
  cv.strokeRect(px, wy, pw, wh, COL_BORDER);
  cv.text("RMS", 10, wy + 8, COL_MUTED, 1);
  cv.text("A(PRE)", 10, wy + 24, COL_CYAN, 1);
  cv.text("B(NEW)", 10, wy + 38, COL_AMBER, 1);

  for (const [dbMark, lbl] of [[0, "0dB"], [-12, "-12"], [-24, "-24"], [-48, "-48"]] as const) {
    const u = clamp((dbMark + 60) / 60, 0, 1);
    const y = wy + wh - 8 - Math.round(u * (wh - 16));
    cv.hLine(px + 1, px + pw - 2, y, COL_GRID, 0.8, true);
    cv.textRight(lbl, px - 6, y - 3, COL_MUTED, 1);
  }

  const colRmsY = (mono: Float64Array, sr: number, col: number): number => {
    const t0 = (col / pw) * maxDur;
    const t1 = ((col + 1) / pw) * maxDur;
    const s0 = Math.floor(t0 * sr);
    const s1 = Math.min(mono.length, Math.max(s0 + 1, Math.floor(t1 * sr)));
    if (s0 >= mono.length) return wy + wh - 8;
    let sq = 0;
    for (let i = s0; i < s1; i++) sq += mono[i]! * mono[i]!;
    const db = gainToDb(Math.sqrt(sq / Math.max(1, s1 - s0)));
    const u = clamp((db + 60) / 60, 0, 1);
    return wy + wh - 8 - Math.round(u * (wh - 16));
  };

  let prevYA = wy + wh - 8;
  let prevYB = wy + wh - 8;
  for (let col = 0; col < pw; col++) {
    const yA = colRmsY(monoA, srA, col);
    const yB = colRmsY(monoB, srB, col);
    if (col > 0) {
      cv.line(px + col - 1, prevYA, px + col, yA, COL_CYAN, 0.85);
      cv.line(px + col - 1, prevYB, px + col, yB, COL_AMBER, 0.9);
    }
    prevYA = yA;
    prevYB = yB;
  }

  // パネル 2：差分スペクトログラム（B - A：青=減少, 黒=変化なし, 橙=増加）（y: 226..724）
  const sy = 226;
  const sh = 498;
  cv.fillRect(px, sy, pw, sh, COL_PANEL);
  cv.strokeRect(px, sy, pw, sh, COL_BORDER);
  cv.text("SPEC", 10, sy + 8, COL_MUTED, 1);
  cv.text("DIFF", 10, sy + 20, COL_MUTED, 1);
  cv.text("+dB", 10, sy + 42, COL_AMBER, 1);
  cv.text("-dB", 10, sy + 56, COL_CYAN, 1);

  const fftSize = 1024;
  const win = hannWindow(fftSize);
  const fMin = 30;
  const fMax = Math.min(16000, Math.min(srA, srB) * 0.45);
  const logMin = Math.log(fMin);
  const logMax = Math.log(fMax);
  const specCols = Math.floor(pw / 2);
  const magBins = (fftSize >> 1) + 1;
  const fftRe = new Float64Array(fftSize);
  const fftIm = new Float64Array(fftSize);
  const magBufA = new Float64Array(magBins);
  const magBufB = new Float64Array(magBins);
  const binHzA = srA / fftSize;
  const binHzB = srB / fftSize;
  const diffRows = sh - 2;
  const rowBinA = new Int32Array(diffRows);
  const rowBinB = new Int32Array(diffRows);
  for (let row = 0; row < diffRows; row++) {
    const fracY = 1 - row / (sh - 2);
    const freq = Math.exp(logMin + fracY * (logMax - logMin));
    rowBinA[row] = Math.min(magBins - 1, Math.max(1, Math.round(freq / binHzA)));
    rowBinB[row] = Math.min(magBins - 1, Math.max(1, Math.round(freq / binHzB)));
  }
  const cvData = cv.data;
  const rowStrideBytes = W * 4;

  for (let sc = 0; sc < specCols; sc++) {
    const tSec = ((sc + 0.5) / specCols) * maxDur;
    const idxA = Math.floor(tSec * srA);
    const idxB = Math.floor(tSec * srB);
    const magA = idxA < monoA.length ? computeMagnitudeSpectrumInto(monoA, idxA, fftSize, win, fftRe, fftIm, magBufA, statsA.audio.loop) : null;
    const magB = idxB < monoB.length ? computeMagnitudeSpectrumInto(monoB, idxB, fftSize, win, fftRe, fftIm, magBufB, statsB.audio.loop) : null;
    const x0 = px + sc * 2;
    let pixOff = (sy + 1) * rowStrideBytes + x0 * 4;

    for (let row = 0; row < diffRows; row++) {
      const dbA = magA ? clamp(gainToDb(magA[rowBinA[row]!]!), -80, 0) : -80;
      const dbB = magB ? clamp(gainToDb(magB[rowBinB[row]!]!), -80, 0) : -80;
      const deltaDb = dbB - dbA;

      let r: number;
      let g: number;
      let b: number;
      if (Math.abs(deltaDb) < 1.5) {
        r = 22;
        g = 27;
        b = 38;
      } else if (deltaDb > 0) {
        const u = clamp(deltaDb / 24, 0, 1);
        r = Math.round(22 + u * 230);
        g = Math.round(27 + u * 135);
        b = Math.round(38 + u * 16);
      } else {
        const u = clamp(-deltaDb / 24, 0, 1);
        r = Math.round(22 + u * 30);
        g = Math.round(27 + u * 145);
        b = Math.round(38 + u * 210);
      }
      cvData[pixOff] = r;
      cvData[pixOff + 1] = g;
      cvData[pixOff + 2] = b;
      cvData[pixOff + 3] = 255;
      cvData[pixOff + 4] = r;
      cvData[pixOff + 5] = g;
      cvData[pixOff + 6] = b;
      cvData[pixOff + 7] = 255;
      pixOff += rowStrideBytes;
    }
  }

  for (const fTick of [60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) {
    if (fTick < fMin || fTick > fMax) continue;
    const frac = (Math.log(fTick) - logMin) / (logMax - logMin);
    const y = sy + sh - 1 - Math.round(frac * (sh - 2));
    cv.hLine(px + 1, px + pw - 2, y, [100, 120, 150], 0.35, true);
    const lbl = fTick >= 1000 ? `${fTick / 1000}k` : `${fTick}`;
    cv.textRight(lbl, px - 6, y - 3, COL_MUTED, 1);
  }

  for (let ti = 0; ti <= 8; ti++) {
    const frac = ti / 8;
    const tx = px + Math.round(frac * pw);
    const lbl = `${Math.round(frac * maxDur * 1000)}ms`;
    cv.text(lbl, Math.min(px + pw - lbl.length * 6, Math.max(px, tx - Math.floor((lbl.length * 6) / 2))), 736, COL_MUTED, 1);
  }

  // 右サイドバー：指標デルタ＆帯域デルタ
  const rx = 936;
  const rw = 250;
  cv.fillRect(rx, 54, rw, 356, COL_PANEL);
  cv.strokeRect(rx, 54, rw, 356, COL_BORDER);
  cv.text("METRIC DELTAS (B - A)", rx + 10, 64, COL_TEXT, 1);

  const fmtD = (v: number, unit: string, digits = 1): string => `${v >= 0 ? "+" : ""}${v.toFixed(digits)}${unit}`;
  const dRows: readonly (readonly [string, string, number])[] = [
    ["Dur", fmtD(diff.durationMsDelta, "ms", 0), diff.durationMsDelta],
    ["Active", fmtD(diff.activeDurationMsDelta, "ms", 0), diff.activeDurationMsDelta],
    ["Attack", fmtD(diff.attackMsDelta, "ms", 1), diff.attackMsDelta],
    ["LUFS", fmtD(diff.lufsDelta, " LU", 1), diff.lufsDelta],
    ["Peak", fmtD(diff.peakDbDelta, " dB", 1), diff.peakDbDelta],
    ["TruePk", fmtD(diff.truePeakDbtpDelta, " dB", 1), diff.truePeakDbtpDelta],
    ["Crest", fmtD(diff.crestDbDelta, " dB", 1), diff.crestDbDelta],
    ["Centrd", fmtD(diff.centroidHzDelta, " Hz", 0), diff.centroidHzDelta],
    ["MonoLs", fmtD(diff.monoLossDbDelta, " dB", 1), diff.monoLossDbDelta],
    ["PhonLs", fmtD(diff.phoneLossDbDelta, " dB", 1), diff.phoneLossDbDelta],
  ];

  for (let i = 0; i < dRows.length; i++) {
    const [k, v, raw] = dRows[i]!;
    const yr = 90 + i * 28;
    cv.text(k, rx + 10, yr, COL_MUTED, 1);
    const col = Math.abs(raw) < 0.05 ? COL_MUTED : raw > 0 ? COL_AMBER : COL_CYAN;
    cv.textRight(v, rx + rw - 10, yr, col, 1);
  }

  // 帯域デルタ
  cv.fillRect(rx, 424, rw, 180, COL_PANEL);
  cv.strokeRect(rx, 424, rw, 180, COL_BORDER);
  cv.text("BAND DELTAS (%pt)", rx + 10, 434, COL_TEXT, 1);
  const bDeltas = [
    diff.bandsDelta.sub,
    diff.bandsDelta.bass,
    diff.bandsDelta.lowMid,
    diff.bandsDelta.mid,
    diff.bandsDelta.presence,
    diff.bandsDelta.air,
  ];
  for (let i = 0; i < 6; i++) {
    const bIdx = 5 - i;
    const yr = 460 + i * 22;
    const pct = Math.round(bDeltas[bIdx]! * 100);
    cv.text(BAND_LABELS[bIdx]!, rx + 10, yr, BAND_COLORS[bIdx]!, 1);
    const sign = pct >= 0 ? "+" : "";
    cv.textRight(`${sign}${pct}%`, rx + rw - 10, yr, pct === 0 ? COL_MUTED : pct > 0 ? COL_AMBER : COL_CYAN, 1);
  }

  // 警告の増減
  cv.fillRect(rx, 616, rw, 108, COL_PANEL);
  cv.strokeRect(rx, 616, rw, 108, COL_BORDER);
  cv.text("WARNINGS DIFF", rx + 10, 626, COL_TEXT, 1);
  if (diff.warningsAdded.length === 0 && diff.warningsResolved.length === 0) {
    cv.text("NO WARNING CHANGES", rx + 10, 654, COL_MUTED, 1);
  } else {
    let wyCursor = 648;
    for (const r of diff.warningsResolved.slice(0, 2)) {
      cv.text(`- ${r} (FIXED)`, rx + 10, wyCursor, COL_GREEN, 1);
      wyCursor += 18;
    }
    for (const a of diff.warningsAdded.slice(0, 2)) {
      cv.text(`+ ${a} (NEW)`, rx + 10, wyCursor, COL_RED, 1);
      wyCursor += 18;
    }
  }

  return { width: W, height: H, data: cv.data };
}

/**
 * `segraph compare` 用：複数バリアントまたは複数 SE の WAVE + 対数 SPEC + LTAS 帯域比＋主要指標を
 * 同一時間軸で縦並び比較する PNG 用 RGBA 画像を生成する（完全決定的）。
 */
export function renderCompareSheetRgba(
  title: string,
  entries: readonly CompareSheetEntry[],
  options: SheetRenderOptions = {},
): RgbaImage {
  const W = 1280;
  const rowH = 204;
  const count = Math.max(1, entries.length);
  const H = 56 + count * rowH + 28;
  const cv = new Canvas(W, H, COL_BG);

  const maxDur = Math.max(0.02, ...entries.map((e) => e.stats.audio.duration));
  const viewStart = options.zoom ? clamp(options.zoom.startSec, 0, Math.max(0, maxDur - 0.002)) : 0;
  const viewEnd = options.zoom ? clamp(options.zoom.endSec, Math.min(maxDur, viewStart + 0.002), maxDur) : maxDur;
  const viewDur = Math.max(1e-6, viewEnd - viewStart);
  const isZoomed = options.zoom !== undefined && (viewStart > 1e-6 || viewEnd < maxDur - 1e-6);

  // ヘッダーバー（y: 0..42）
  cv.fillRect(0, 0, W, 42, [20, 25, 36]);
  cv.hLine(0, W - 1, 42, COL_BORDER);
  const activeLufs = entries.map((e) => e.stats.summary.lufs).filter((v) => v > -70);
  const lufsSpreadDb = activeLufs.length >= 2 ? Math.round((Math.max(...activeLufs) - Math.min(...activeLufs)) * 10) / 10 : null;
  const spreadTag = lufsSpreadDb !== null ? `LUFS dB ${lufsSpreadDb.toFixed(1)}` : "";
  const spreadTagW = spreadTag !== "" ? spreadTag.length * 6 + 14 : 0;
  const zoomTag = isZoomed ? `ZOOM ${formatTimeMsLabel(viewStart, viewDur)}-${formatTimeMsLabel(viewEnd, viewDur)}` : "";
  const zoomTagW = isZoomed ? zoomTag.length * 6 + 14 : 0;
  const zoomTagX = W - 16 - zoomTagW;
  const spreadTagX = (isZoomed ? zoomTagX - 10 : W - 16) - spreadTagW;
  const rightLimitX =
    spreadTag !== ""
      ? spreadTagX - 12
      : isZoomed
        ? zoomTagX - 14
        : W - 16;
  const metaStr = `${entries.length} variants | timeline ${Math.round(maxDur * 1000)}ms`;
  const metaW = metaStr.length * 6;
  const maxTitleChars = Math.max(16, Math.floor((rightLimitX - metaW - 32) / 12));
  const rawTitle = `SEGRAPH COMPARE  ${title}`;
  const headerTitle = rawTitle.length > maxTitleChars
    ? `${rawTitle.slice(0, Math.max(14, maxTitleChars - 2))}..`
    : rawTitle;
  cv.text(headerTitle, 16, 14, COL_TEXT, 2);
  const metaX = Math.min(Math.max(520, 16 + headerTitle.length * 12 + 16), Math.max(16, rightLimitX - metaW));
  cv.text(metaStr, metaX, 17, COL_MUTED, 1);

  if (spreadTag !== "" && lufsSpreadDb !== null) {
    const spCol = lufsSpreadDb > 3.0 ? COL_AMBER : COL_GREEN;
    cv.fillRect(spreadTagX, 10, spreadTagW, 22, spCol, 0.16);
    cv.strokeRect(spreadTagX, 10, spreadTagW, 22, spCol, 0.8);
    cv.text(spreadTag, spreadTagX + 7, 17, spCol, 1);
  }
  if (isZoomed) {
    cv.fillRect(zoomTagX, 10, zoomTagW, 22, COL_CYAN, 0.18);
    cv.strokeRect(zoomTagX, 10, zoomTagW, 22, COL_CYAN, 0.8);
    cv.text(zoomTag, zoomTagX + 7, 17, COL_CYAN, 1);
  }

  const infoX = 12;
  const infoW = 190;
  const px = 212;
  const pw = 804;
  const ltasX = 1026;
  const ltasW = 242;
  const waveH = 62;
  const specGap = 6;
  const specH = 122;
  const palette: readonly Rgb[] = [COL_CYAN, COL_AMBER, COL_VIOLET, COL_GREEN, [248, 120, 160], [110, 210, 210]];
  const fftSize = !isZoomed ? 1024 : viewDur <= 0.12 ? 256 : viewDur <= 0.35 ? 512 : 1024;
  const win = hannWindow(fftSize);

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx]!;
    const s = entry.stats.summary;
    const sr = entry.stats.audio.sampleRate;
    const dur = entry.stats.audio.duration;
    const buf = entry.buffer;
    const n = buf.length;
    const accent = palette[idx % palette.length]!;
    const y0 = 52 + idx * rowH;
    const cardH = rowH - 14;

    // 左：バリアント情報＆主要スコアカード
    cv.fillRect(infoX, y0, infoW, cardH, COL_PANEL);
    cv.strokeRect(infoX, y0, infoW, cardH, COL_BORDER);
    cv.fillRect(infoX, y0, 3, cardH, accent, 0.9);

    const lbl = entry.label.length > 26 ? `${entry.label.slice(0, 24)}..` : entry.label;
    cv.text(lbl, infoX + 10, y0 + 10, accent, 1);

    const scoreCol = entry.score.score >= 90 ? COL_GREEN : entry.score.score >= 80 ? COL_CYAN : entry.score.score >= 70 ? COL_AMBER : COL_RED;
    const scoreTag = `${entry.score.score} (${entry.score.grade})`;
    cv.fillRect(infoX + 10, y0 + 24, 62, 16, scoreCol, 0.2);
    cv.strokeRect(infoX + 10, y0 + 24, 62, 16, scoreCol, 0.8);
    cv.text(scoreTag, infoX + 16, y0 + 29, scoreCol, 1);

    const warnCount = entry.stats.warnings.length;
    const wCol = warnCount === 0 ? COL_GREEN : COL_AMBER;
    const wTag = warnCount === 0 ? "OK 0W" : `${warnCount} WARN`;
    cv.fillRect(infoX + 78, y0 + 24, 54, 16, wCol, 0.16);
    cv.strokeRect(infoX + 78, y0 + 24, 54, 16, wCol, 0.75);
    cv.text(wTag, infoX + 85, y0 + 29, wCol, 1);

    cv.text(`DUR  ${Math.round(dur * 1000)}ms (act ${Math.round(s.activeDurationMs)})`, infoX + 10, y0 + 50, COL_TEXT, 1);
    cv.text(`LUFS ${s.lufs.toFixed(1)} | TP ${s.truePeakDbtp.toFixed(1)}`, infoX + 10, y0 + 66, COL_MUTED, 1);
    cv.text(`PEAK ${s.peakDb.toFixed(1)}dB | CR ${s.crestDb.toFixed(1)}`, infoX + 10, y0 + 82, COL_MUTED, 1);
    cv.text(`CENT ${s.centroidHz}Hz | FL ${s.flatness.toFixed(2)}`, infoX + 10, y0 + 98, COL_MUTED, 1);
    cv.text(`ATK  ${s.attackMs.toFixed(1)}ms | LD ${s.leadingSilenceMs.toFixed(1)}`, infoX + 10, y0 + 114, COL_MUTED, 1);
    cv.text(`MONO ${s.monoLossDb.toFixed(1)} | PH ${s.phoneLossDb.toFixed(1)}`, infoX + 10, y0 + 130, s.monoLossDb > 2.5 ? COL_AMBER : COL_MUTED, 1);
    if (s.tailResurgenceDb >= 3.0 && s.tailResurgenceTimeMs !== null && (s.tailResurgenceContinuous || entry.stats.warnings.some((w) => w.code === "W_TAIL_RESURGENCE"))) {
      cv.text(`RESURGE +${s.tailResurgenceDb.toFixed(1)}dB @${s.tailResurgenceTimeMs}`, infoX + 10, y0 + 148, COL_AMBER, 1);
    } else if (s.tonalSpikeHz !== null && s.tonalSpikeRepeatCount >= 2 && !isSustainedMusicalTone(entry.stats)) {
      cv.text(`SPIKE ${s.tonalSpikeHz}Hz x${s.tonalSpikeRepeatCount}`, infoX + 10, y0 + 148, COL_AMBER, 1);
    } else if (warnCount > 0) {
      cv.text(entry.stats.warnings.map((w) => w.code).join(",").slice(0, 26), infoX + 10, y0 + 148, COL_AMBER, 1);
    } else if (s.tailResurgenceDb >= 3.0 && s.tailResurgenceTimeMs !== null) {
      cv.text(`BOUNCE +${s.tailResurgenceDb.toFixed(1)}dB @${s.tailResurgenceTimeMs}`, infoX + 10, y0 + 148, COL_MUTED, 1);
    } else {
      cv.text("CLEAN ENVELOPE", infoX + 10, y0 + 148, COL_GREEN, 1);
    }
    if (s.dominantNote) {
      cv.text(`PITCH ${s.dominantNote}`, infoX + 10, y0 + 166, COL_CYAN, 1);
    }

    // 中央上：WAVE（共通時間軸）
    const wy = y0;
    cv.fillRect(px, wy, pw, waveH, COL_PANEL);
    cv.strokeRect(px, wy, pw, waveH, COL_BORDER);
    const wMid = wy + Math.floor(waveH / 2);
    const wHalf = Math.floor(waveH / 2) - 4;
    cv.hLine(px + 1, px + pw - 2, wMid, COL_GRID);

    let prevRmsY = wMid;
    for (let col = 0; col < pw; col++) {
      const t0 = viewStart + (col / pw) * viewDur;
      const t1 = viewStart + ((col + 1) / pw) * viewDur;
      const x = px + col;
      if (t0 >= dur) {
        cv.vLine(x, wy + 1, wy + waveH - 2, [10, 13, 20], 0.45);
        continue;
      }
      const s0 = clamp(Math.floor(t0 * sr), 0, Math.max(0, n - 1));
      const s1 = clamp(Math.ceil(t1 * sr), s0 + 1, n);
      let minL = 1;
      let maxL = -1;
      let minR = 1;
      let maxR = -1;
      let sq = 0;
      for (let i = s0; i < s1; i++) {
        const l = buf.left[i]!;
        const r = buf.right[i]!;
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        sq += 0.5 * (l * l + r * r);
      }
      const rms = Math.sqrt(sq / Math.max(1, s1 - s0));
      cv.vLine(x, wMid - Math.round(clamp(maxR, -1, 1) * wHalf), wMid - Math.round(clamp(minR, -1, 1) * wHalf), COL_VIOLET, 0.5);
      cv.vLine(x, wMid - Math.round(clamp(maxL, -1, 1) * wHalf), wMid - Math.round(clamp(minL, -1, 1) * wHalf), COL_CYAN, 0.8);
      const rmsY = wMid - Math.round(clamp(rms, 0, 1) * wHalf);
      if (col > 0) cv.line(x - 1, prevRmsY, x, rmsY, COL_AMBER, 0.85);
      prevRmsY = rmsY;
    }

    // 中央下：対数スペクトログラム（共通時間軸）
    const sy = wy + waveH + specGap;
    cv.fillRect(px, sy, pw, specH, COL_PANEL);
    cv.strokeRect(px, sy, pw, specH, COL_BORDER);

    const mono = new Float64Array(n);
    for (let i = 0; i < n; i++) mono[i] = 0.5 * (buf.left[i]! + buf.right[i]!);
    const binHz = sr / fftSize;
    const fMin = 30;
    const fMax = Math.min(16000, sr * 0.45);
    const logMin = Math.log(fMin);
    const logMax = Math.log(fMax);
    const specCols = Math.floor(pw / 2);
    const centroidYs = new Int32Array(specCols);
    centroidYs.fill(-1);
    const magBins = (fftSize >> 1) + 1;
    const fftRe = new Float64Array(fftSize);
    const fftIm = new Float64Array(fftSize);
    const magBuf = new Float64Array(magBins);
    const specRows = specH - 2;
    const rowB0 = new Int32Array(specRows);
    const rowBFrac = new Float64Array(specRows);
    for (let row = 0; row < specRows; row++) {
      const fracY = 1 - row / (specH - 3);
      const freq = Math.exp(logMin + fracY * (logMax - logMin));
      const bf = freq / binHz;
      const b0 = clamp(Math.floor(bf), 1, magBins - 2);
      rowB0[row] = b0;
      rowBFrac[row] = bf - b0;
    }
    const cvData = cv.data;
    const rowStrideBytes = W * 4;

    for (let sc = 0; sc < specCols; sc++) {
      const tSec = viewStart + ((sc + 0.5) / specCols) * viewDur;
      const x0 = px + sc * 2;
      if (tSec >= dur) {
        cv.fillRect(x0, sy + 1, 2, specH - 2, [12, 15, 22]);
        continue;
      }
      const center = clamp(Math.floor(tSec * sr), 0, Math.max(0, n - 1));
      const mag = computeMagnitudeSpectrumInto(mono, center, fftSize, win, fftRe, fftIm, magBuf, entry.stats.audio.loop);
      let wF = 0;
      let mS = 0;
      for (let b = 1; b < magBins; b++) {
        const f = b * binHz;
        if (f < fMin || f > fMax) continue;
        const m = mag[b]!;
        wF += f * m;
        mS += m;
      }
      if (mS > 1e-4) {
        const cen = clamp(wF / mS, fMin, fMax);
        const frac = (Math.log(cen) - logMin) / (logMax - logMin);
        centroidYs[sc] = sy + specH - 2 - Math.round(frac * (specH - 3));
      }
      let pixOff = (sy + 1) * rowStrideBytes + x0 * 4;
      for (let row = 0; row < specRows; row++) {
        const b0 = rowB0[row]!;
        const bFrac = rowBFrac[row]!;
        const m = mag[b0]! * (1 - bFrac) + mag[b0 + 1]! * bFrac;
        const db = gainToDb(m);
        writeMagmaPair(cvData, pixOff, (db + 80) / 76);
        pixOff += rowStrideBytes;
      }
    }

    // 周波数ガイド（250Hz / 1k / 4k）＋スペクトル重心線
    for (const fTick of [250, 1000, 4000]) {
      if (fTick < fMin || fTick > fMax) continue;
      const frac = (Math.log(fTick) - logMin) / (logMax - logMin);
      const y = sy + specH - 1 - Math.round(frac * (specH - 2));
      cv.hLine(px + 1, px + pw - 2, y, [110, 130, 165], 0.3, true);
    }
    for (let sc = 1; sc < specCols; sc++) {
      const yA = centroidYs[sc - 1]!;
      const yB = centroidYs[sc]!;
      if (yA > 0 && yB > 0) {
        cv.line(px + (sc - 1) * 2, yA, px + sc * 2, yB, [120, 235, 255], 0.65);
      }
    }

    // 短いバリアントの終端ラインを WAVE + SPEC 縦断表示
    if (dur > viewStart && dur < viewEnd - 1e-4) {
      const endX = px + Math.round(((dur - viewStart) / viewDur) * pw);
      cv.vLine(endX, wy + 1, sy + specH - 2, accent, 0.7, true);
    }

    // 右：LTAS 6 帯域バー＋簡易再生耐性バー
    cv.fillRect(ltasX, y0, ltasW, cardH, COL_PANEL);
    cv.strokeRect(ltasX, y0, ltasW, cardH, COL_BORDER);
    cv.text("LTAS BAND BALANCE", ltasX + 10, y0 + 10, COL_TEXT, 1);
    const bandVals = [s.bands.sub, s.bands.bass, s.bands.lowMid, s.bands.mid, s.bands.presence, s.bands.air];
    for (let bi = 0; bi < 6; bi++) {
      const bIdx = 5 - bi;
      const by = y0 + 28 + bi * 18;
      const v = bandVals[bIdx]!;
      cv.text(BAND_LABELS[bIdx]!, ltasX + 10, by + 2, BAND_COLORS[bIdx]!, 1);
      cv.fillRect(ltasX + 48, by + 1, 146, 10, [26, 33, 48]);
      cv.fillRect(ltasX + 48, by + 1, Math.round(clamp(v, 0, 1) * 146), 10, BAND_COLORS[bIdx]!, 0.9);
      cv.textRight(`${Math.round(v * 100)}%`, ltasX + ltasW - 8, by + 2, COL_TEXT, 1);
    }

    // 下部：Stereo / Mono / Phone バー
    cv.hLine(ltasX + 10, ltasX + ltasW - 10, y0 + 140, COL_GRID);
    const resRows: readonly (readonly [string, number, Rgb])[] = [
      ["ST", s.stereoRmsDb, COL_CYAN],
      ["MN", s.monoRmsDb, COL_GREEN],
      ["PH", s.phoneRmsDb, COL_VIOLET],
    ];
    for (let ri = 0; ri < 3; ri++) {
      const [rl, dbVal, rCol] = resRows[ri]!;
      const ry = y0 + 147 + ri * 14;
      const norm = clamp((dbVal + 60) / 60, 0, 1);
      cv.text(rl, ltasX + 10, ry + 1, COL_MUTED, 1);
      cv.fillRect(ltasX + 32, ry + 1, 148, 8, [26, 33, 48]);
      cv.fillRect(ltasX + 32, ry + 1, Math.round(norm * 148), 8, rCol, 0.85);
      cv.textRight(`${dbVal.toFixed(1)}`, ltasX + ltasW - 8, ry + 1, COL_MUTED, 1);
    }
  }

  // 下部共通時間軸
  const axisY = H - 18;
  for (let ti = 0; ti <= 8; ti++) {
    const frac = ti / 8;
    const tx = px + Math.round(frac * pw);
    const lbl = formatTimeMsLabel(viewStart + frac * viewDur, viewDur);
    cv.text(lbl, Math.min(px + pw - lbl.length * 6, Math.max(px, tx - Math.floor((lbl.length * 6) / 2))), axisY, COL_MUTED, 1);
  }

  return { width: W, height: H, data: cv.data };
}
