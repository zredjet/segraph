// 決定的 PCM WAV エンコーダ／デコーダ＆リサンプラ（純粋 TypeScript、依存ゼロ。SPEC 5 章・8.2・11 章）。
// 16-bit または 24-bit リニア PCM 書き出し、8/16/24/32-bit PCM & 32-bit Float WAV 読み込みに対応。

import type { DecodedAudio } from "../graph/types";
import { clamp, createStereoBuffer, type StereoBuffer } from "./buffer";

export function encodeWav(
  buffer: StereoBuffer,
  sampleRate: number,
  channels: 1 | 2,
  bitDepth: 16 | 24 = 16,
): Uint8Array {
  const numSamples = buffer.length;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const fileSize = 44 + dataSize;

  const out = new Uint8Array(fileSize);
  const view = new DataView(out.buffer);

  // RIFF ヘッダ
  writeAscii(out, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(out, 8, "WAVE");

  // fmt チャンク
  writeAscii(out, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt サイズ
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // data チャンク
  writeAscii(out, 36, "data");
  view.setUint32(40, dataSize, true);

  let pos = 44;
  const L = buffer.left;
  const R = buffer.right;

  if (bitDepth === 16) {
    for (let i = 0; i < numSamples; i++) {
      if (channels === 1) {
        const s = Math.round(clamp(L[i]!, -1, 1) * 32767);
        view.setInt16(pos, s, true);
        pos += 2;
      } else {
        const sl = Math.round(clamp(L[i]!, -1, 1) * 32767);
        const sr = Math.round(clamp(R[i]!, -1, 1) * 32767);
        view.setInt16(pos, sl, true);
        view.setInt16(pos + 2, sr, true);
        pos += 4;
      }
    }
  } else {
    for (let i = 0; i < numSamples; i++) {
      if (channels === 1) {
        const s = Math.round(clamp(L[i]!, -1, 1) * 8388607);
        out[pos] = s & 0xff;
        out[pos + 1] = (s >> 8) & 0xff;
        out[pos + 2] = (s >> 16) & 0xff;
        pos += 3;
      } else {
        const sl = Math.round(clamp(L[i]!, -1, 1) * 8388607);
        const sr = Math.round(clamp(R[i]!, -1, 1) * 8388607);
        out[pos] = sl & 0xff;
        out[pos + 1] = (sl >> 8) & 0xff;
        out[pos + 2] = (sl >> 16) & 0xff;
        out[pos + 3] = sr & 0xff;
        out[pos + 4] = (sr >> 8) & 0xff;
        out[pos + 5] = (sr >> 16) & 0xff;
        pos += 6;
      }
    }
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

export type DecodeWavResult =
  | { readonly ok: true; readonly audio: DecodedAudio }
  | { readonly ok: false; readonly error: string };

/**
 * 標準 PCM（8/16/24/32-bit int）および IEEE Float（32-bit）WAV を決定的にデコードする。
 * JUNK / LIST / bext / fact 等の非音声チャンクは安全にスキップする。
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
