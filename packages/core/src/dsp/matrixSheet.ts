// 2D 判別マトリクス Audio Sheet PNG ラスタライザ（純粋 TypeScript・外部依存ゼロ・完全決定的・Wave 25）。
// サウンドファミリーの行軸 × 列軸セルをグリッド描画し、ミニ波形・6 帯域バー・スコア・契約合否・
// 隣接セル間の聴感判別マージン（緑/黄/赤ヒートマップ）と衝突分離ヒントを 1 枚の PNG へ凝縮する。

import type { FamilyMatrixCellReport, FamilyMatrixReport } from "../family/family";
import { clamp } from "./buffer";
import type { RgbaImage } from "./sheet";

type Rgb = readonly [number, number, number];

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

class MiniCanvas {
  readonly data: Uint8Array;
  constructor(readonly width: number, readonly height: number, bg: Rgb) {
    this.data = new Uint8Array(width * height * 4);
    this.fillRect(0, 0, width, height, bg);
  }
  setPx(x: number, y: number, c: Rgb): void {
    const xi = x | 0;
    const yi = y | 0;
    if (xi < 0 || xi >= this.width || yi < 0 || yi >= this.height) return;
    const idx = (yi * this.width + xi) * 4;
    this.data[idx] = c[0];
    this.data[idx + 1] = c[1];
    this.data[idx + 2] = c[2];
    this.data[idx + 3] = 255;
  }
  fillRect(x: number, y: number, w: number, h: number, c: Rgb): void {
    const x0 = Math.max(0, x | 0);
    const y0 = Math.max(0, y | 0);
    const x1 = Math.min(this.width, (x + w) | 0);
    const y1 = Math.min(this.height, (y + h) | 0);
    for (let py = y0; py < y1; py++) {
      let idx = (py * this.width + x0) * 4;
      for (let px = x0; px < x1; px++) {
        this.data[idx] = c[0];
        this.data[idx + 1] = c[1];
        this.data[idx + 2] = c[2];
        this.data[idx + 3] = 255;
        idx += 4;
      }
    }
  }
  strokeRect(x: number, y: number, w: number, h: number, c: Rgb): void {
    this.fillRect(x, y, w, 1, c);
    this.fillRect(x, y + h - 1, w, 1, c);
    this.fillRect(x, y, 1, h, c);
    this.fillRect(x + w - 1, y, 1, h, c);
  }
  drawText(x: number, y: number, text: string, c: Rgb, scale = 1): void {
    let cx = x | 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      const glyph = FONT_5X7[ch] ?? FONT_5X7[" "]!;
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row]!;
        for (let col = 0; col < 5; col++) {
          if ((bits >> (4 - col)) & 1) {
            this.fillRect(cx + col * scale, y + row * scale, scale, scale, c);
          }
        }
      }
      cx += 6 * scale;
    }
  }
}

function toAscii(raw: string, maxLen: number): string {
  const cleaned = raw.replace(/[^\x20-\x7e]/g, "").trim() || "item";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 2)}..` : cleaned;
}

function marginColor(distance: number, threshold: number): Rgb {
  if (distance < threshold) return [239, 68, 68]; // red: collision
  if (distance < threshold * 1.65) return [245, 158, 11]; // amber: close
  return [34, 197, 94]; // green: clear separation
}

const BAND_COLORS: readonly Rgb[] = [
  [129, 140, 248], // sub
  [56, 189, 248], // bass
  [45, 212, 191], // lowMid
  [163, 230, 53], // mid
  [251, 191, 36], // presence
  [244, 114, 182], // air
];

function drawCellCard(
  cv: MiniCanvas,
  x: number,
  y: number,
  w: number,
  h: number,
  cell: FamilyMatrixCellReport,
): void {
  const hasContractFail = cell.partContracts.some((p) => !p.passed);
  const border: Rgb = hasContractFail
    ? [239, 68, 68]
    : cell.stats.warnings.length > 0
      ? [245, 158, 11]
      : [51, 65, 85];
  cv.fillRect(x, y, w, h, [20, 26, 38]);
  cv.strokeRect(x, y, w, h, border);

  // 上部ヘッダー行（セル名＋スコア＋契約バッジ）
  cv.fillRect(x + 1, y + 1, w - 2, 22, [27, 35, 50]);
  cv.drawText(x + 8, y + 8, toAscii(cell.cellId, Math.floor((w - 110) / 6)), [226, 232, 240], 1);

  const scoreBadge = `${cell.score.grade}:${cell.score.score}`;
  const scoreCol: Rgb = cell.score.score >= 85 ? [34, 197, 94] : cell.score.score >= 70 ? [245, 158, 11] : [239, 68, 68];
  cv.fillRect(x + w - 98, y + 4, 44, 15, [15, 23, 42]);
  cv.drawText(x + w - 94, y + 8, scoreBadge, scoreCol, 1);

  const contractTxt = hasContractFail ? "FAIL" : cell.partContracts.length > 0 ? "CTR" : "OK";
  const contractCol: Rgb = hasContractFail ? [248, 113, 113] : [56, 189, 248];
  cv.fillRect(x + w - 50, y + 4, 42, 15, [15, 23, 42]);
  cv.drawText(x + w - 44, y + 8, contractTxt, contractCol, 1);

  // ミニ波形パネル
  const wfX = x + 8;
  const wfY = y + 28;
  const wfW = Math.max(40, w - 16);
  const wfH = Math.max(26, Math.floor((h - 68) * 0.58));
  cv.fillRect(wfX, wfY, wfW, wfH, [12, 17, 27]);
  const midY = wfY + Math.floor(wfH / 2);
  cv.fillRect(wfX, midY, wfW, 1, [30, 41, 59]);

  const buf = cell.buffer;
  const n = buf.length;
  if (n > 0) {
    for (let px = 0; px < wfW; px++) {
      const s0 = Math.floor((px / wfW) * n);
      const s1 = Math.max(s0 + 1, Math.floor(((px + 1) / wfW) * n));
      let mn = 1;
      let mx = -1;
      for (let s = s0; s < s1 && s < n; s++) {
        const v = 0.5 * (buf.left[s]! + buf.right[s]!);
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      const yTop = clamp(Math.round(midY - mx * (wfH * 0.45)), wfY + 1, wfY + wfH - 2);
      const yBot = clamp(Math.round(midY - mn * (wfH * 0.45)), wfY + 1, wfY + wfH - 2);
      cv.fillRect(wfX + px, Math.min(yTop, yBot), 1, Math.max(1, Math.abs(yBot - yTop) + 1), [56, 189, 248]);
    }
  }

  // 6 帯域 LTAS ミニバー
  const bY = wfY + wfH + 6;
  const bH = Math.max(18, h - (bY - y) - 24);
  const bVals = [
    cell.stats.summary.bands.sub,
    cell.stats.summary.bands.bass,
    cell.stats.summary.bands.lowMid,
    cell.stats.summary.bands.mid,
    cell.stats.summary.bands.presence,
    cell.stats.summary.bands.air,
  ];
  const barGap = 4;
  const barW = Math.max(8, Math.floor((wfW - barGap * 5) / 6));
  for (let b = 0; b < 6; b++) {
    const bx = wfX + b * (barW + barGap);
    cv.fillRect(bx, bY, barW, bH, [15, 23, 42]);
    const fillH = Math.max(1, Math.round(clamp(bVals[b]! * 1.4, 0, 1) * bH));
    cv.fillRect(bx, bY + bH - fillH, barW, fillH, BAND_COLORS[b]!);
  }

  // 下部数値指標行
  const statY = y + h - 16;
  const info = `${cell.stats.summary.lufs.toFixed(1)}LUFS  ${Math.round(cell.stats.summary.centroidHz)}Hz  A:${cell.stats.summary.attackMs.toFixed(0)}ms`;
  cv.drawText(x + 8, statY, toAscii(info, Math.floor((w - 16) / 6)), [148, 163, 184], 1);
}

/** 2D 判別マトリクス PNG（RGBA バッファ）を決定的に描画する。 */
export function renderFamilyMatrixSheetRgba(report: FamilyMatrixReport): RgbaImage {
  const rows = Math.max(1, report.rowAxis.entries.length);
  const cols = Math.max(1, report.colAxis.entries.length);

  const headerH = 52;
  const colHeaderH = 28;
  const rowHeaderW = 136;
  const padR = 20;
  const hGap = 36; // 横方向の判別マージンバー幅
  const vGap = 24; // 縦方向の判別マージンバー高さ
  const footerH = 168;

  const baseWidth = 1280;
  const cellW = Math.max(160, Math.floor((baseWidth - rowHeaderW - padR - Math.max(0, cols - 1) * hGap) / cols));
  // 6 列以上でも右側が見切れないよう必要幅へ動的に拡張
  const width = Math.max(baseWidth, rowHeaderW + cols * cellW + Math.max(0, cols - 1) * hGap + padR);
  const cellH = rows <= 3 ? 148 : rows <= 4 ? 124 : 108;
  const gridH = rows * cellH + Math.max(0, rows - 1) * vGap;
  const height = headerH + colHeaderH + gridH + 16 + footerH;

  const cv = new MiniCanvas(width, height, [11, 15, 25]);

  // ヘッダーバー
  cv.fillRect(0, 0, width, headerH, [18, 24, 38]);
  cv.fillRect(0, headerH - 1, width, 1, [51, 65, 85]);
  cv.drawText(16, 12, toAscii(`FAMILY MATRIX: ${report.familyName}`, 56), [241, 245, 249], 2);
  const warnCellCount = report.cells.filter((c) => c.stats.warnings.length > 0).length;
  const failPartCount = report.partSummaries.filter((p) => p.failedCells > 0).length;
  const statusStr = report.ok
    ? "PASS"
    : `ALERT (${report.collisions.length} COL / ${failPartCount} CTR / ${warnCellCount} WARN)`;
  const statusCol: Rgb = report.ok ? [34, 197, 94] : [239, 68, 68];
  const badgeText = `${rows}x${cols}  AVG:${report.avgScore}  MIN-DIST:${report.minAdjacentMargin.toFixed(2)}  ${statusStr}`;
  cv.drawText(16, 36, toAscii(badgeText, 120), statusCol, 1);

  const gridLeft = rowHeaderW;
  const gridTop = headerH + colHeaderH;

  // 列ヘッダー（colAxis）
  for (let c = 0; c < cols; c++) {
    const colE = report.colAxis.entries[c];
    if (!colE) continue;
    const cx = gridLeft + c * (cellW + hGap);
    cv.fillRect(cx, headerH + 4, cellW, 20, [22, 30, 46]);
    cv.drawText(cx + 8, headerH + 11, toAscii(`${report.colAxis.id}: ${colE.id}`, Math.floor((cellW - 16) / 6)), [125, 211, 252], 1);
  }

  // 行ヘッダー（rowAxis）＋ 各セルカード
  for (let r = 0; r < rows; r++) {
    const rowE = report.rowAxis.entries[r];
    if (!rowE) continue;
    const ry = gridTop + r * (cellH + vGap);
    cv.fillRect(12, ry, rowHeaderW - 20, cellH, [18, 25, 39]);
    cv.strokeRect(12, ry, rowHeaderW - 20, cellH, [38, 49, 68]);
    cv.drawText(20, ry + 14, toAscii(report.rowAxis.id, 16), [148, 163, 184], 1);
    cv.drawText(20, ry + 32, toAscii(rowE.id, 16), [251, 191, 36], 1);

    for (let c = 0; c < cols; c++) {
      const cell = report.cells.find((x) => x.rowIndex === r && x.colIndex === c);
      if (!cell) continue;
      const cx = gridLeft + c * (cellW + hGap);
      drawCellCard(cv, cx, ry, cellW, cellH, cell);
    }
  }

  // 横方向の隣接判別マージンバー
  for (const hm of report.horizontalMargins) {
    const gx = gridLeft + hm.col * (cellW + hGap) + cellW + 4;
    const gy = gridTop + hm.row * (cellH + vGap) + Math.floor(cellH / 2) - 18;
    const col = marginColor(hm.distance, report.threshold);
    cv.fillRect(gx, gy, hGap - 8, 36, [15, 23, 42]);
    cv.strokeRect(gx, gy, hGap - 8, 36, col);
    cv.drawText(gx + 2, gy + 14, hm.distance.toFixed(2), col, 1);
  }

  // 縦方向の隣接判別マージンバー
  for (const vm of report.verticalMargins) {
    const gx = gridLeft + vm.col * (cellW + hGap) + Math.floor(cellW / 2) - 24;
    const gy = gridTop + vm.row * (cellH + vGap) + cellH + 3;
    const col = marginColor(vm.distance, report.threshold);
    cv.fillRect(gx, gy, 48, vGap - 6, [15, 23, 42]);
    cv.strokeRect(gx, gy, 48, vGap - 6, col);
    cv.drawText(gx + 10, gy + 6, vm.distance.toFixed(2), col, 1);
  }

  // フッター診断パネル（左: 共有部品の契約帰属 / 右: 聴感衝突 Top 4）
  const footY = gridTop + gridH + 12;
  const halfW = Math.floor((width - 36) / 2);
  cv.fillRect(12, footY, halfW, footerH - 12, [17, 23, 36]);
  cv.strokeRect(12, footY, halfW, footerH - 12, [45, 58, 80]);
  cv.drawText(22, footY + 10, "SHARED PART CONTRACTS (ATTRIBUTION)", [125, 211, 252], 1);
  if (report.partSummaries.length === 0) {
    cv.drawText(22, footY + 30, "No acoustic contracts declared on parts.", [148, 163, 184], 1);
  } else {
    report.partSummaries.slice(0, 6).forEach((ps, idx) => {
      const col: Rgb = ps.failedCells > 0 ? [248, 113, 113] : [74, 222, 128];
      const line = `${ps.failedCells > 0 ? "FAIL" : "PASS"} ${ps.partName} (${ps.checkedCells - ps.failedCells}/${ps.checkedCells})`;
      cv.drawText(22, footY + 28 + idx * 18, toAscii(line, 92), col, 1);
    });
  }

  const rightX = 24 + halfW;
  cv.fillRect(rightX, footY, halfW, footerH - 12, [17, 23, 36]);
  cv.strokeRect(rightX, footY, halfW, footerH - 12, [45, 58, 80]);
  cv.drawText(rightX + 10, footY + 10, `DISCRIMINATION COLLISIONS (< ${report.threshold.toFixed(2)})`, [251, 191, 36], 1);
  if (report.collisions.length === 0) {
    cv.drawText(rightX + 10, footY + 30, "OK: All cell pairs cleanly separated above threshold.", [74, 222, 128], 1);
  } else {
    report.collisions.slice(0, 6).forEach((colItem, idx) => {
      const line = `${colItem.distance.toFixed(2)}  ${colItem.cellA} <-> ${colItem.cellB} [${colItem.relation}]`;
      cv.drawText(rightX + 10, footY + 28 + idx * 18, toAscii(line, 92), [248, 113, 113], 1);
    });
  }

  return { width, height, data: cv.data };
}
