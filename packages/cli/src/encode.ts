// 決定的音声エンコーダ（WAV / Ogg Vorbis / MP3、Phase 4）。
// wasm-media-encoders（libvorbis / libmp3lame の WASM ビルド）を使い、
// 固定シリアル番号・固定チャンクサイズでバイト単位の完全決定性を保証する。

import { createMp3Encoder, createOggEncoder, type WasmMediaEncoder } from "wasm-media-encoders";
import { encodeWav, type AudioSpec, type CompiledNode, type StereoBuffer } from "@segraph/core";

export type AudioCodec = "wav" | "ogg" | "mp3";

export interface EncodedFile {
  readonly codec: AudioCodec;
  readonly ext: ".wav" | ".ogg" | ".mp3";
  readonly bytes: Uint8Array;
}

const FIXED_OGG_SERIAL = 0x53454752; // "SEGR"
const CHUNK_SAMPLES = 4096;

type Mp3Bitrate = 96 | 128 | 160 | 192 | 256 | 320;
const VALID_MP3_BITRATES = new Set<number>([96, 128, 160, 192, 256, 320]);

let cachedOgg: Promise<WasmMediaEncoder<"audio/ogg">> | null = null;
let cachedMp3: Promise<WasmMediaEncoder<"audio/mpeg">> | null = null;

function getOggEncoder(): Promise<WasmMediaEncoder<"audio/ogg">> {
  if (!cachedOgg) cachedOgg = createOggEncoder();
  return cachedOgg;
}

function getMp3Encoder(): Promise<WasmMediaEncoder<"audio/mpeg">> {
  if (!cachedMp3) cachedMp3 = createMp3Encoder();
  return cachedMp3;
}

function toFloat32Channels(buf: StereoBuffer, channels: 1 | 2): Float32Array[] {
  const n = buf.length;
  const l = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = buf.left[i]!;
    l[i] = v < -1 ? -1 : v > 1 ? 1 : v;
  }
  if (channels === 1) return [l];
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = buf.right[i]!;
    r[i] = v < -1 ? -1 : v > 1 ? 1 : v;
  }
  return [l, r];
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export async function encodeOgg(
  buf: StereoBuffer,
  sampleRate: number,
  channels: 1 | 2,
  quality = 5,
): Promise<Uint8Array> {
  const enc = await getOggEncoder();
  const clampedQ = Math.max(-1, Math.min(10, quality));
  enc.configure({
    channels,
    sampleRate,
    vbrQuality: clampedQ,
    oggSerialNo: FIXED_OGG_SERIAL,
  });
  const chs = toFloat32Channels(buf, channels);
  const n = buf.length;
  const chunks: Uint8Array[] = [];
  for (let off = 0; off < n; off += CHUNK_SAMPLES) {
    const end = Math.min(n, off + CHUNK_SAMPLES);
    const slice = chs.map((c) => c.subarray(off, end));
    const data = enc.encode(slice);
    if (data.length > 0) chunks.push(new Uint8Array(data));
  }
  const tail = enc.finalize();
  if (tail.length > 0) chunks.push(new Uint8Array(tail));
  return concatChunks(chunks);
}

export async function encodeMp3(
  buf: StereoBuffer,
  sampleRate: number,
  channels: 1 | 2,
  bitrate = 192,
): Promise<Uint8Array> {
  const enc = await getMp3Encoder();
  const safeRate = (VALID_MP3_BITRATES.has(bitrate) ? bitrate : 192) as Mp3Bitrate;
  enc.configure({
    channels,
    sampleRate,
    bitrate: safeRate,
  });
  const chs = toFloat32Channels(buf, channels);
  const n = buf.length;
  const chunks: Uint8Array[] = [];
  for (let off = 0; off < n; off += CHUNK_SAMPLES) {
    const end = Math.min(n, off + CHUNK_SAMPLES);
    const slice = chs.map((c) => c.subarray(off, end));
    const data = enc.encode(slice);
    if (data.length > 0) chunks.push(new Uint8Array(data));
  }
  const tail = enc.finalize();
  if (tail.length > 0) chunks.push(new Uint8Array(tail));
  return concatChunks(chunks);
}

export async function encodeWithCodec(
  buf: StereoBuffer,
  audio: AudioSpec,
  codec: AudioCodec,
  options: { bitDepth?: 16 | 24; oggQuality?: number; mp3Bitrate?: number } = {},
): Promise<EncodedFile> {
  if (codec === "wav") {
    return {
      codec: "wav",
      ext: ".wav",
      bytes: encodeWav(buf, audio.sampleRate, audio.channels, options.bitDepth ?? 16),
    };
  }
  if (codec === "ogg") {
    return {
      codec: "ogg",
      ext: ".ogg",
      bytes: await encodeOgg(buf, audio.sampleRate, audio.channels, options.oggQuality ?? 5),
    };
  }
  return {
    codec: "mp3",
    ext: ".mp3",
    bytes: await encodeMp3(buf, audio.sampleRate, audio.channels, options.mp3Bitrate ?? 192),
  };
}

/** グラフ内の出力ノード群（output.wav / output.ogg / output.mp3）に応じて全フォーマットを書き出す。 */
export async function encodeGraphOutputs(
  buf: StereoBuffer,
  audio: AudioSpec,
  outputs: readonly CompiledNode[],
  forcedCodecs?: readonly AudioCodec[],
): Promise<EncodedFile[]> {
  const files: EncodedFile[] = [];
  if (forcedCodecs && forcedCodecs.length > 0) {
    const wavNode = outputs.find((o) => o.type === "output.wav");
    const oggNode = outputs.find((o) => o.type === "output.ogg");
    const mp3Node = outputs.find((o) => o.type === "output.mp3");
    const bitDepth: 16 | 24 = wavNode?.params.bitDepth?.kind === "enum" && wavNode.params.bitDepth.value === "24" ? 24 : 16;
    const oggQuality = oggNode?.params.quality?.kind === "const" ? oggNode.params.quality.value : 5;
    const mp3Bitrate = mp3Node?.params.bitrate?.kind === "enum" ? Number(mp3Node.params.bitrate.value) : 192;
    for (const codec of forcedCodecs) {
      files.push(await encodeWithCodec(buf, audio, codec, { bitDepth, oggQuality, mp3Bitrate }));
    }
    return files;
  }

  for (const outNode of outputs) {
    if (outNode.type === "output.wav") {
      const bitDepth: 16 | 24 = outNode.params.bitDepth?.kind === "enum" && outNode.params.bitDepth.value === "24" ? 24 : 16;
      files.push(await encodeWithCodec(buf, audio, "wav", { bitDepth }));
    } else if (outNode.type === "output.ogg") {
      const oggQuality = outNode.params.quality?.kind === "const" ? outNode.params.quality.value : 5;
      files.push(await encodeWithCodec(buf, audio, "ogg", { oggQuality }));
    } else if (outNode.type === "output.mp3") {
      const mp3Bitrate = outNode.params.bitrate?.kind === "enum" ? Number(outNode.params.bitrate.value) : 192;
      files.push(await encodeWithCodec(buf, audio, "mp3", { mp3Bitrate }));
    }
  }
  return files;
}
