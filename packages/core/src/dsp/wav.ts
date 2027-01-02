// 決定的 PCM / IEEE Float WAV エンコーダ／デコーダ＆チャンク検証＆リサンプラ（純粋 TypeScript、依存ゼロ。SPEC 5 章・8.2・11 章・Wave 25）。
// 16-bit / 24-bit リニア PCM（任意 TPDF 決定的ディザ）および 32-bit IEEE Float WAV 書き出し、
// 商業納品向け BWF（bext v2）・iXML（UCS 含む）・smpl ループポイント・cue / LIST-adtl-labl マーカー埋め込み＆再読込検証に対応。
// options を省略した 16/24-bit 書き出しは従来の 44 バイトヘッダ出力と 100% バイト一致を維持する。

import type { DecodedAudio } from "../graph/types";
import { clamp, createStereoBuffer, type StereoBuffer } from "./buffer";
import { Prng } from "./prng";

export type WavBitDepth = 16 | 24 | "32f";
export type WavDitherMode = "none" | "tpdf";

export interface WavBextMetadata {
  readonly description?: string;
  readonly originator?: string;
  readonly originatorReference?: string;
  /** 決定性維持のため既定は固定日 `"2026-01-01"`（明示指定可）。 */
  readonly originationDate?: string;
  /** 決定性維持のため既定は固定時刻 `"00:00:00"`（明示指定可）。 */
  readonly originationTime?: string;
  readonly timeReferenceSamples?: number;
  readonly loudnessLufs?: number;
  readonly loudnessRangeLu?: number;
  readonly maxTruePeakDbtp?: number;
  readonly codingHistory?: string;
}

export interface WavIxmlMetadata {
  readonly project?: string;
  readonly note?: string;
  readonly catId?: string;
  readonly category?: string;
  readonly subcategory?: string;
  readonly fxName?: string;
  readonly creatorId?: string;
  readonly sourceId?: string;
  readonly graphId?: string;
  readonly graphHash?: string;
  readonly variant?: string;
  readonly seed?: number;
}

export interface WavLoopMetadata {
  /** ループ開始サンプル（0 始まり、inclusive）。 */
  readonly startSample: number;
  /** ループ終了サンプル（inclusive、省略時は numSamples - 1）。 */
  readonly endSample?: number;
}

export interface WavCueMarker {
  readonly timeSec: number;
  readonly label: string;
}

export interface WavEncodeOptions {
  /** 量子化時の決定的ディザ方式（16/24-bit のみ適用、既定 `"none"`）。 */
  readonly dither?: WavDitherMode;
  /** TPDF ディザの決定的シード（既定 `0x53454752`）。 */
  readonly ditherSeed?: number;
  /** BWF（Broadcast Wave Format v2）`bext` チャンク。 */
  readonly bext?: WavBextMetadata;
  /** iXML チャンク（UCS・SEGRAPH メタデータ埋め込み）。 */
  readonly ixml?: WavIxmlMetadata;
  /** `smpl` ループポイントチャンク（ループ素材自動認識用）。 */
  readonly loop?: WavLoopMetadata;
  /** `cue ` + `LIST/adtl/labl` タイムラインマーカー群。 */
  readonly cues?: readonly WavCueMarker[];
}

interface RawChunk {
  readonly id: string;
  readonly body: Uint8Array;
}

function encodeAsciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i] = code < 0x80 ? code : 0x3f; // 非 ASCII は '?'
  }
  return out;
}

function encodeUtf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      if (i + 1 < text.length) {
        const lo = text.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
          i++;
        } else {
          cp = 0xfffd;
        }
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return new Uint8Array(bytes);
}

function decodeUtf8Bytes(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += "?";
    }
  }
  return out;
}

function writeFixedAscii(dst: Uint8Array, offset: number, maxLen: number, text: string): void {
  const bytes = encodeAsciiBytes(text);
  const n = Math.min(maxLen, bytes.length);
  for (let i = 0; i < n; i++) dst[offset + i] = bytes[i]!;
}

function readTrimmedAscii(src: Uint8Array, offset: number, len: number): string {
  let end = offset + len;
  while (end > offset && src[end - 1] === 0) end--;
  let out = "";
  for (let i = offset; i < end; i++) out += String.fromCharCode(src[i]!);
  return out;
}

function xmlEscape(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
  return cleaned
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildBextChunk(meta: WavBextMetadata): RawChunk {
  const codingHistory = meta.codingHistory ? `${meta.codingHistory}\r\n` : "";
  const histBytes = encodeAsciiBytes(codingHistory);
  const body = new Uint8Array(602 + histBytes.length);
  const view = new DataView(body.buffer);

  writeFixedAscii(body, 0, 256, meta.description ?? "");
  writeFixedAscii(body, 256, 32, meta.originator ?? "segraph");
  writeFixedAscii(body, 288, 32, meta.originatorReference ?? "SEGRAPH-0001");
  writeFixedAscii(body, 320, 10, meta.originationDate ?? "2026-01-01");
  writeFixedAscii(body, 330, 8, meta.originationTime ?? "00:00:00");

  const timeRef = Math.max(0, Math.floor(meta.timeReferenceSamples ?? 0));
  view.setUint32(338, timeRef >>> 0, true);
  view.setUint32(342, Math.floor(timeRef / 0x100000000) >>> 0, true);
  view.setUint16(346, 2, true); // BWF Version 2（EBU Tech 3285 loudness fields）
  // 348..411: UMID (64 bytes, zeroed)
  const encLoudness = (v: number | undefined): number => {
    if (v === undefined || !Number.isFinite(v)) return 0x7fff; // 未設定センチネル
    return clamp(Math.round(v * 100), -32768, 32766);
  };
  view.setInt16(412, encLoudness(meta.loudnessLufs), true);
  view.setInt16(414, encLoudness(meta.loudnessRangeLu), true);
  view.setInt16(416, encLoudness(meta.maxTruePeakDbtp), true);
  view.setInt16(418, 0x7fff, true); // MaxMomentaryLoudness
  view.setInt16(420, 0x7fff, true); // MaxShortTermLoudness
  // 422..601: Reserved (180 bytes, zeroed)
  if (histBytes.length > 0) body.set(histBytes, 602);
  return { id: "bext", body };
}

function buildIxmlChunk(meta: WavIxmlMetadata): RawChunk {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<BWFXML>",
    "  <IXML_VERSION>1.50</IXML_VERSION>",
  ];
  if (meta.project) lines.push(`  <PROJECT>${xmlEscape(meta.project)}</PROJECT>`);
  if (meta.note) lines.push(`  <NOTE>${xmlEscape(meta.note)}</NOTE>`);
  if (meta.catId || meta.category || meta.subcategory || meta.fxName || meta.creatorId || meta.sourceId) {
    lines.push("  <UCS>");
    if (meta.catId) lines.push(`    <CATID>${xmlEscape(meta.catId)}</CATID>`);
    if (meta.category) lines.push(`    <CATEGORY>${xmlEscape(meta.category)}</CATEGORY>`);
    if (meta.subcategory) lines.push(`    <SUBCATEGORY>${xmlEscape(meta.subcategory)}</SUBCATEGORY>`);
    if (meta.fxName) lines.push(`    <FXNAME>${xmlEscape(meta.fxName)}</FXNAME>`);
    if (meta.creatorId) lines.push(`    <CREATORID>${xmlEscape(meta.creatorId)}</CREATORID>`);
    if (meta.sourceId) lines.push(`    <SOURCEID>${xmlEscape(meta.sourceId)}</SOURCEID>`);
    lines.push("  </UCS>");
  }
  if (meta.graphId || meta.graphHash || meta.variant !== undefined || meta.seed !== undefined) {
    lines.push("  <SEGRAPH>");
    if (meta.graphId) lines.push(`    <GRAPH_ID>${xmlEscape(meta.graphId)}</GRAPH_ID>`);
    if (meta.graphHash) lines.push(`    <GRAPH_HASH>${xmlEscape(meta.graphHash)}</GRAPH_HASH>`);
    if (meta.variant !== undefined) lines.push(`    <VARIANT>${xmlEscape(meta.variant)}</VARIANT>`);
    if (meta.seed !== undefined) lines.push(`    <SEED>${meta.seed}</SEED>`);
    lines.push("  </SEGRAPH>");
  }
  lines.push("</BWFXML>");
  const xmlText = `${lines.join("\n")}\n`;
  return { id: "iXML", body: encodeUtf8Bytes(xmlText) };
}

function buildSmplChunk(sampleRate: number, numSamples: number, loop: WavLoopMetadata): RawChunk {
  // 36B header + 1 * 24B SampleLoop = 60B
  const body = new Uint8Array(60);
  const view = new DataView(body.buffer);
  const samplePeriodNs = Math.max(1, Math.round(1_000_000_000 / Math.max(1, sampleRate)));
  const start = clamp(Math.round(loop.startSample), 0, Math.max(0, numSamples - 1));
  const end = clamp(Math.round(loop.endSample ?? Math.max(0, numSamples - 1)), start, Math.max(0, numSamples - 1));

  view.setUint32(0, 0, true); // Manufacturer
  view.setUint32(4, 0, true); // Product
  view.setUint32(8, samplePeriodNs, true); // Sample Period (ns)
  view.setUint32(12, 60, true); // MIDI Unity Note (C4)
  view.setUint32(16, 0, true); // MIDI Pitch Fraction
  view.setUint32(20, 0, true); // SMPTE Format
  view.setUint32(24, 0, true); // SMPTE Offset
  view.setUint32(28, 1, true); // Num Sample Loops
  view.setUint32(32, 0, true); // Sampler Data
  // Loop #0
  view.setUint32(36, 0, true); // Cue Point ID
  view.setUint32(40, 0, true); // Type = 0 (Forward loop)
  view.setUint32(44, start, true);
  view.setUint32(48, end, true);
  view.setUint32(52, 0, true); // Fraction
  view.setUint32(56, 0, true); // Play Count (0 = infinite)
  return { id: "smpl", body };
}

function buildCueAndLabelChunks(
  sampleRate: number,
  numSamples: number,
  cues: readonly WavCueMarker[],
): RawChunk[] {
  const valid = cues
    .filter((c) => Number.isFinite(c.timeSec) && c.timeSec >= 0)
    .map((c, idx) => ({
      id: idx + 1,
      sample: clamp(Math.round(c.timeSec * sampleRate), 0, Math.max(0, numSamples - 1)),
      label: c.label,
    }))
    .sort((a, b) => a.sample - b.sample || a.id - b.id);
  if (valid.length === 0) return [];

  // cue chunk: 4B count + N * 24B
  const cueBody = new Uint8Array(4 + valid.length * 24);
  const cueView = new DataView(cueBody.buffer);
  cueView.setUint32(0, valid.length, true);
  valid.forEach((item, idx) => {
    const off = 4 + idx * 24;
    cueView.setUint32(off, item.id, true); // Cue ID
    cueView.setUint32(off + 4, item.sample, true); // Position
    writeAscii(cueBody, off + 8, "data"); // Data Chunk ID
    cueView.setUint32(off + 12, 0, true); // Chunk Start
    cueView.setUint32(off + 16, 0, true); // Block Start
    cueView.setUint32(off + 20, item.sample, true); // Sample Offset
  });

  // LIST (adtl) with labl subchunks
  const subChunks: Uint8Array[] = [];
  let listTotal = 4; // "adtl"
  for (const item of valid) {
    const textBytes = encodeUtf8Bytes(item.label);
    const bodyLen = 4 + textBytes.length + 1; // cueId + null-terminated UTF-8
    const paddedBody = bodyLen + (bodyLen & 1);
    const sub = new Uint8Array(8 + paddedBody);
    const sv = new DataView(sub.buffer);
    writeAscii(sub, 0, "labl");
    sv.setUint32(4, bodyLen, true);
    sv.setUint32(8, item.id, true);
    sub.set(textBytes, 12);
    sub[12 + textBytes.length] = 0;
    subChunks.push(sub);
    listTotal += sub.length;
  }
  const listBody = new Uint8Array(listTotal);
  writeAscii(listBody, 0, "adtl");
  let lOff = 4;
  for (const sub of subChunks) {
    listBody.set(sub, lOff);
    lOff += sub.length;
  }

  return [
    { id: "cue ", body: cueBody },
    { id: "LIST", body: listBody },
  ];
}

export function encodeWav(
  buffer: StereoBuffer,
  sampleRate: number,
  channels: 1 | 2,
  bitDepth: WavBitDepth = 16,
  options: WavEncodeOptions = {},
): Uint8Array {
  const numSamples = buffer.length;
  const isFloat32 = bitDepth === "32f";
  const numericBits = isFloat32 ? 32 : bitDepth;
  const audioFormat = isFloat32 ? 3 : 1;
  const bytesPerSample = numericBits / 8;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  if (dataSize > 0xffffff00) {
    throw new RangeError(`WAV data size (${dataSize}) exceeds RIFF 32-bit limit.`);
  }

  // fmt チャンク（IEEE Float 等非 PCM は WAVEFORMATEX 準拠の 18 バイト cbSize=0）
  const fmtBody = new Uint8Array(isFloat32 ? 18 : 16);
  const fmtView = new DataView(fmtBody.buffer);
  fmtView.setUint16(0, audioFormat, true);
  fmtView.setUint16(2, channels, true);
  fmtView.setUint32(4, sampleRate, true);
  fmtView.setUint32(8, byteRate, true);
  fmtView.setUint16(12, blockAlign, true);
  fmtView.setUint16(14, numericBits, true);
  if (isFloat32) fmtView.setUint16(16, 0, true);

  // data チャンク本体
  const dataBody = new Uint8Array(dataSize);
  const dataView = new DataView(dataBody.buffer);
  let pos = 0;
  const L = buffer.left;
  const R = buffer.right;
  const useDither = !isFloat32 && options.dither === "tpdf";
  const ditherRng = useDither ? new Prng(options.ditherSeed ?? 0x53454752, 131) : null;
  const nextTpdf = (): number => (ditherRng ? (ditherRng.nextFloat() - ditherRng.nextFloat()) : 0);
  const safeF32 = (v: number): number => {
    if (!Number.isFinite(v)) return 0;
    const f = Math.fround(v);
    if (Number.isFinite(f)) return f;
    return v > 0 ? 3.4028234663852886e38 : -3.4028234663852886e38;
  };

  if (isFloat32) {
    for (let i = 0; i < numSamples; i++) {
      if (channels === 1) {
        dataView.setFloat32(pos, safeF32(L[i]!), true);
        pos += 4;
      } else {
        dataView.setFloat32(pos, safeF32(L[i]!), true);
        dataView.setFloat32(pos + 4, safeF32(R[i]!), true);
        pos += 8;
      }
    }
  } else if (bitDepth === 16) {
    for (let i = 0; i < numSamples; i++) {
      if (channels === 1) {
        const d = useDither ? nextTpdf() : 0;
        const s = clamp(Math.round(clamp(L[i]!, -1, 1) * 32767 + d), -32768, 32767);
        dataView.setInt16(pos, s, true);
        pos += 2;
      } else {
        const dl = useDither ? nextTpdf() : 0;
        const dr = useDither ? nextTpdf() : 0;
        const sl = clamp(Math.round(clamp(L[i]!, -1, 1) * 32767 + dl), -32768, 32767);
        const sr = clamp(Math.round(clamp(R[i]!, -1, 1) * 32767 + dr), -32768, 32767);
        dataView.setInt16(pos, sl, true);
        dataView.setInt16(pos + 2, sr, true);
        pos += 4;
      }
    }
  } else {
    for (let i = 0; i < numSamples; i++) {
      if (channels === 1) {
        const d = useDither ? nextTpdf() : 0;
        const s = clamp(Math.round(clamp(L[i]!, -1, 1) * 8388607 + d), -8388608, 8388607);
        dataBody[pos] = s & 0xff;
        dataBody[pos + 1] = (s >> 8) & 0xff;
        dataBody[pos + 2] = (s >> 16) & 0xff;
        pos += 3;
      } else {
        const dl = useDither ? nextTpdf() : 0;
        const dr = useDither ? nextTpdf() : 0;
        const sl = clamp(Math.round(clamp(L[i]!, -1, 1) * 8388607 + dl), -8388608, 8388607);
        const sr = clamp(Math.round(clamp(R[i]!, -1, 1) * 8388607 + dr), -8388608, 8388607);
        dataBody[pos] = sl & 0xff;
        dataBody[pos + 1] = (sl >> 8) & 0xff;
        dataBody[pos + 2] = (sl >> 16) & 0xff;
        dataBody[pos + 3] = sr & 0xff;
        dataBody[pos + 4] = (sr >> 8) & 0xff;
        dataBody[pos + 5] = (sr >> 16) & 0xff;
        pos += 6;
      }
    }
  }

  const hasExtraChunks =
    isFloat32 ||
    options.bext !== undefined ||
    options.ixml !== undefined ||
    options.loop !== undefined ||
    (options.cues !== undefined && options.cues.length > 0);

  // オプション無しの 16/24-bit PCM は従来の 44 + dataSize バイト形式を 100% バイト一致維持（奇数フレーム 24-bit mono 含む）
  if (!hasExtraChunks) {
    const out = new Uint8Array(44 + dataSize);
    const outView = new DataView(out.buffer);
    writeAscii(out, 0, "RIFF");
    outView.setUint32(4, 36 + dataSize, true);
    writeAscii(out, 8, "WAVE");
    writeAscii(out, 12, "fmt ");
    outView.setUint32(16, 16, true);
    out.set(fmtBody, 20);
    writeAscii(out, 36, "data");
    outView.setUint32(40, dataSize, true);
    out.set(dataBody, 44);
    return out;
  }

  const chunks: RawChunk[] = [];
  if (options.bext) chunks.push(buildBextChunk(options.bext));
  chunks.push({ id: "fmt ", body: fmtBody });
  if (isFloat32) {
    // IEEE Float WAV は RIFF 仕様上 fact チャンク（サンプルフレーム数）を伴う
    const factBody = new Uint8Array(4);
    new DataView(factBody.buffer).setUint32(0, numSamples, true);
    chunks.push({ id: "fact", body: factBody });
  }
  chunks.push({ id: "data", body: dataBody });
  if (options.loop) chunks.push(buildSmplChunk(sampleRate, numSamples, options.loop));
  if (options.cues && options.cues.length > 0) {
    chunks.push(...buildCueAndLabelChunks(sampleRate, numSamples, options.cues));
  }
  if (options.ixml) chunks.push(buildIxmlChunk(options.ixml));

  // RIFF 総サイズ算出（チャンク長が奇数の場合は 1 バイトパディング）
  let riffPayload = 4; // "WAVE"
  for (const ch of chunks) {
    if (ch.body.length > 0xffffffff) {
      throw new RangeError(`WAV chunk "${ch.id}" exceeds 32-bit size limit.`);
    }
    riffPayload += 8 + ch.body.length + (ch.body.length & 1);
  }
  if (riffPayload > 0xffffffff) {
    throw new RangeError(`WAV RIFF payload (${riffPayload}) exceeds 32-bit size limit.`);
  }
  const out = new Uint8Array(8 + riffPayload);
  const outView = new DataView(out.buffer);
  writeAscii(out, 0, "RIFF");
  outView.setUint32(4, riffPayload, true);
  writeAscii(out, 8, "WAVE");

  let off = 12;
  for (const ch of chunks) {
    writeAscii(out, off, ch.id);
    outView.setUint32(off + 4, ch.body.length, true);
    out.set(ch.body, off + 8);
    off += 8 + ch.body.length + (ch.body.length & 1);
  }

  return out;
}

function writeAscii(dst: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    dst[offset + i] = text.charCodeAt(i);
  }
}

function readAscii(src: Uint8Array, offset: number, len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(src[offset + i]!);
  }
  return out;
}

export interface WavInspectionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly audioFormat: number;
  readonly bitDepth: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly numFrames: number;
  readonly chunkIds: readonly string[];
  readonly bext?: {
    readonly description: string;
    readonly originator: string;
    readonly originatorReference: string;
    readonly originationDate: string;
    readonly originationTime: string;
    readonly version: number;
    readonly loudnessLufs: number | null;
    readonly maxTruePeakDbtp: number | null;
  };
  readonly ixml?: string;
  readonly loop?: { readonly startSample: number; readonly endSample: number };
  readonly cues: readonly { readonly id: number; readonly sample: number; readonly label: string }[];
}

/**
 * 書き出し後 WAV を再読込し、RIFF/チャンク整合性・メタデータ（bext / iXML / smpl / cue / labl）・音声デコードを検証する。
 */
export function inspectWavChunks(bytes: Uint8Array): WavInspectionResult {
  const decoded = decodeWav(bytes);
  if (!decoded.ok) {
    return {
      ok: false,
      error: decoded.error,
      audioFormat: 0,
      bitDepth: 0,
      sampleRate: 0,
      channels: 0,
      numFrames: 0,
      chunkIds: [],
      cues: [],
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declaredRiffSize = view.getUint32(4, true);
  if (declaredRiffSize < 4 || declaredRiffSize + 8 > bytes.length) {
    return {
      ok: false,
      error: `RIFF ヘッダ宣言サイズ（${declaredRiffSize}B）が不正です（実ファイル ${bytes.length}B）。`,
      audioFormat: 0,
      bitDepth: 0,
      sampleRate: decoded.audio.sampleRate,
      channels: decoded.audio.channels,
      numFrames: decoded.audio.length,
      chunkIds: [],
      cues: [],
    };
  }

  const chunkIds: string[] = [];
  let audioFormat = 0;
  let bitDepth = 0;
  let bext: WavInspectionResult["bext"];
  let ixml: string | undefined;
  let loop: WavInspectionResult["loop"];
  const cueSamples = new Map<number, number>();
  const cueLabels = new Map<number, string>();

  const failInspect = (error: string): WavInspectionResult => ({
    ok: false,
    error,
    audioFormat,
    bitDepth,
    sampleRate: decoded.audio.sampleRate,
    channels: decoded.audio.channels,
    numFrames: decoded.audio.length,
    chunkIds,
    cues: [],
  });

  let pos = 12;
  const limit = declaredRiffSize + 8;
  while (pos < limit) {
    if (pos + 8 > limit) {
      return failInspect(`チャンクヘッダが RIFF 終端（${limit}B）途中で途切れています。`);
    }
    const id = readAscii(bytes, pos, 4);
    const size = view.getUint32(pos + 4, true);
    const bodyStart = pos + 8;
    if (bodyStart + size > limit) {
      return failInspect(`チャンク "${id}" の宣言サイズ（${size}B）が RIFF 境界（${limit}B）を超過しています。`);
    }
    const bodyEnd = bodyStart + size;
    chunkIds.push(id);

    if (id === "fmt ") {
      if (size < 16) return failInspect(`fmt チャンクが短すぎます（${size}B）。`);
      audioFormat = view.getUint16(bodyStart, true);
      bitDepth = view.getUint16(bodyStart + 14, true);
      if (audioFormat === 0xfffe && size >= 40) {
        audioFormat = view.getUint16(bodyStart + 24, true);
      }
    } else if (id === "bext" && size >= 602) {
      const version = view.getUint16(bodyStart + 346, true);
      const lv = view.getInt16(bodyStart + 412, true);
      const tp = view.getInt16(bodyStart + 416, true);
      bext = {
        description: readTrimmedAscii(bytes, bodyStart, 256),
        originator: readTrimmedAscii(bytes, bodyStart + 256, 32),
        originatorReference: readTrimmedAscii(bytes, bodyStart + 288, 32),
        originationDate: readTrimmedAscii(bytes, bodyStart + 320, 10),
        originationTime: readTrimmedAscii(bytes, bodyStart + 330, 8),
        version,
        loudnessLufs: version >= 2 && lv !== 0x7fff ? lv / 100 : null,
        maxTruePeakDbtp: version >= 2 && tp !== 0x7fff ? tp / 100 : null,
      };
    } else if (id === "iXML" && bodyEnd > bodyStart) {
      ixml = decodeUtf8Bytes(bytes.subarray(bodyStart, bodyEnd)).replace(/\0+$/, "");
    } else if (id === "smpl" && size >= 60) {
      const numLoops = view.getUint32(bodyStart + 28, true);
      if (numLoops >= 1) {
        loop = {
          startSample: view.getUint32(bodyStart + 44, true),
          endSample: view.getUint32(bodyStart + 48, true),
        };
      }
    } else if (id === "cue " && size >= 4) {
      const count = view.getUint32(bodyStart, true);
      for (let i = 0; i < count; i++) {
        const off = bodyStart + 4 + i * 24;
        if (off + 24 > bodyEnd) return failInspect("cue チャンクが途中で途切れています。");
        const cueId = view.getUint32(off, true);
        const sample = view.getUint32(off + 20, true);
        cueSamples.set(cueId, sample);
      }
    } else if (id === "LIST" && size >= 4 && readAscii(bytes, bodyStart, 4) === "adtl") {
      let sp = bodyStart + 4;
      while (sp < bodyEnd) {
        if (sp + 8 > bodyEnd) return failInspect("LIST/adtl サブチャンクヘッダが途切れています。");
        const subId = readAscii(bytes, sp, 4);
        const subSize = view.getUint32(sp + 4, true);
        const subBodyStart = sp + 8;
        if (subBodyStart + subSize > bodyEnd) {
          return failInspect(`LIST/adtl サブチャンク "${subId}" が親チャンク境界を超過しています。`);
        }
        const subBodyEnd = subBodyStart + subSize;
        if (subId === "labl" && subSize >= 4) {
          const cueId = view.getUint32(subBodyStart, true);
          const textBytes = bytes.subarray(subBodyStart + 4, subBodyEnd);
          cueLabels.set(cueId, decodeUtf8Bytes(textBytes).replace(/\0+$/, ""));
        }
        sp = subBodyEnd + (subSize & 1);
      }
    }

    pos = bodyEnd + (size & 1);
  }

  if (!chunkIds.includes("fmt ") || !chunkIds.includes("data")) {
    return failInspect("必須チャンク（fmt / data）が RIFF 範囲内に見つかりません。");
  }

  const cues = [...cueSamples.entries()]
    .map(([id, sample]) => ({ id, sample, label: cueLabels.get(id) ?? "" }))
    .sort((a, b) => a.sample - b.sample || a.id - b.id);

  return {
    ok: true,
    audioFormat,
    bitDepth,
    sampleRate: decoded.audio.sampleRate,
    channels: decoded.audio.channels,
    numFrames: decoded.audio.length,
    chunkIds,
    ...(bext ? { bext } : {}),
    ...(ixml !== undefined ? { ixml } : {}),
    ...(loop ? { loop } : {}),
    cues,
  };
}

export type DecodeWavResult =
  | { readonly ok: true; readonly audio: DecodedAudio }
  | { readonly ok: false; readonly error: string };

/**
 * 標準 PCM（8/16/24/32-bit int）および IEEE Float（32-bit）WAV を決定的にデコードする。
 * JUNK / LIST / bext / fact / smpl / cue / iXML 等の非音声チャンクは安全にスキップする。
 */
export function decodeWav(bytes: Uint8Array): DecodeWavResult {
  if (bytes.length < 44) {
    return { ok: false, error: "WAV ファイルのサイズが小さすぎます（44 バイト未満）。" };
  }
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") {
    return { ok: false, error: "RIFF/WAVE ヘッダが見つかりません（WAV 形式ではありません）。" };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let hasFmt = false;
  let dataOffset = -1;
  let dataSize = 0;

  while (pos + 8 <= bytes.length) {
    const chunkId = readAscii(bytes, pos, 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const bodyStart = pos + 8;
    const bodyEnd = Math.min(bytes.length, bodyStart + chunkSize);

    if (chunkId === "fmt ") {
      if (chunkSize < 16 || bodyStart + 16 > bytes.length) {
        return { ok: false, error: "fmt チャンクが壊れています。" };
      }
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
      // WAVE_FORMAT_EXTENSIBLE (0xFFFE) の場合は SubFormat GUID の先頭 2 バイトを参照
      if (audioFormat === 0xfffe && chunkSize >= 40 && bodyStart + 26 <= bytes.length) {
        audioFormat = view.getUint16(bodyStart + 24, true);
      }
      hasFmt = true;
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, bytes.length - bodyStart);
      break;
    }

    // RIFF チャンクは偶数バイト境界にパディングされる
    pos = bodyEnd + (chunkSize & 1);
  }

  if (!hasFmt) {
    return { ok: false, error: "fmt チャンクが見つかりません。" };
  }
  if (dataOffset < 0) {
    return { ok: false, error: "data チャンクが見つかりません。" };
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    return { ok: false, error: `未対応の WAV 圧縮形式（format=${audioFormat}）です。非圧縮 PCM または 32-bit Float WAV に変換してください。` };
  }
  if (channels < 1 || channels > 8) {
    return { ok: false, error: `チャンネル数（${channels}）が範囲外です（1〜8 ch に対応）。` };
  }
  if (sampleRate < 4000 || sampleRate > 192000) {
    return { ok: false, error: `サンプルレート（${sampleRate}Hz）が範囲外です。` };
  }
  if (audioFormat === 1 && bitsPerSample !== 8 && bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) {
    return { ok: false, error: `未対応の PCM ビット深度（${bitsPerSample}-bit）です。8 / 16 / 24 / 32-bit に対応します。` };
  }
  if (audioFormat === 3 && bitsPerSample !== 32 && bitsPerSample !== 64) {
    return { ok: false, error: `未対応の Float ビット深度（${bitsPerSample}-bit）です。32 / 64-bit に対応します。` };
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameBytes = bytesPerSample * channels;
  const numFrames = Math.floor(dataSize / frameBytes);
  const left = new Float64Array(numFrames);
  const right = new Float64Array(numFrames);

  const readSample = (offset: number): number => {
    if (audioFormat === 3) {
      return bitsPerSample === 32 ? view.getFloat32(offset, true) : view.getFloat64(offset, true);
    }
    if (bitsPerSample === 8) {
      return (bytes[offset]! - 128) / 128;
    }
    if (bitsPerSample === 16) {
      return view.getInt16(offset, true) / 32768;
    }
    if (bitsPerSample === 24) {
      let v = bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
      if (v & 0x800000) v |= ~0xffffff;
      return v / 8388608;
    }
    return view.getInt32(offset, true) / 2147483648;
  };

  for (let i = 0; i < numFrames; i++) {
    const base = dataOffset + i * frameBytes;
    if (channels === 1) {
      const s = readSample(base);
      left[i] = Number.isFinite(s) ? s : 0;
      right[i] = left[i]!;
    } else if (channels === 2) {
      const sl = readSample(base);
      const sr = readSample(base + bytesPerSample);
      left[i] = Number.isFinite(sl) ? sl : 0;
      right[i] = Number.isFinite(sr) ? sr : 0;
    } else {
      // 多チャンネルは均等ステレオダウンミックス
      let lSum = 0;
      let rSum = 0;
      for (let c = 0; c < channels; c++) {
        const s = readSample(base + c * bytesPerSample);
        const safe = Number.isFinite(s) ? s : 0;
        if (c % 2 === 0) lSum += safe;
        else rSum += safe;
      }
      const scale = 1 / Math.ceil(channels / 2);
      left[i] = lSum * scale;
      right[i] = rSum * scale;
    }
  }

  return {
    ok: true,
    audio: {
      sampleRate,
      channels,
      length: numFrames,
      duration: numFrames / sampleRate,
      left,
      right,
    },
  };
}

/**
 * 決定的 Catmull-Rom 3 次エルミート補間でステレオ音声をターゲットサンプルレートへ変換する。
 */
export function resampleStereo(audio: DecodedAudio, targetSampleRate: number): StereoBuffer {
  if (audio.length === 0) return createStereoBuffer(1);
  if (audio.sampleRate === targetSampleRate) {
    const out = createStereoBuffer(audio.length);
    out.left.set(audio.left);
    out.right.set(audio.right);
    return out;
  }
  const ratio = audio.sampleRate / targetSampleRate;
  const outLen = Math.max(1, Math.round(audio.length / ratio));
  const out = createStereoBuffer(outLen);
  const srcLen = audio.length;

  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    out.left[i] = hermiteAt(audio.left, srcLen, idx, frac);
    out.right[i] = hermiteAt(audio.right, srcLen, idx, frac);
  }
  return out;
}

export function hermiteAt(buf: Float64Array, len: number, idx: number, t: number): number {
  const i0 = Math.max(0, Math.min(len - 1, idx - 1));
  const i1 = Math.max(0, Math.min(len - 1, idx));
  const i2 = Math.max(0, Math.min(len - 1, idx + 1));
  const i3 = Math.max(0, Math.min(len - 1, idx + 2));
  const y0 = buf[i0]!;
  const y1 = buf[i1]!;
  const y2 = buf[i2]!;
  const y3 = buf[i3]!;
  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * t + c2) * t + c1) * t + c0;
}
