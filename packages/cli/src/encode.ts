// 決定的音声エンコーダ（WAV 16/24/32f + 商業メタデータチャンク / Ogg Vorbis / MP3、Phase 4 / Wave 25）。
// wasm-media-encoders（libvorbis / libmp3lame の WASM ビルド）を使い、
// 固定シリアル番号・固定チャンクサイズでバイト単位の完全決定性を保証する。

import { createMp3Encoder, createOggEncoder, type WasmMediaEncoder } from "wasm-media-encoders";
import {
  encodeWav,
  inspectWavChunks,
  type AudioSpec,
  type CompiledNode,
  type StereoBuffer,
  type WavBitDepth,
  type WavDitherMode,
  type WavEncodeOptions,
} from "@segraph/core";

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

export function parseWavBitDepth(raw: string | number | undefined): WavBitDepth | undefined {
  if (raw === 16 || raw === "16") return 16;
  if (raw === 24 || raw === "24") return 24;
  if (raw === "32f" || raw === "32" || raw === 32) return "32f";
  return undefined;
}

export interface EncodeCodecOptions {
  readonly bitDepth?: WavBitDepth;
  readonly dither?: WavDitherMode;
  readonly wavOptions?: WavEncodeOptions;
  /** true のとき書き出し後に inspectWavChunks で再読込検証を行う。 */
  readonly verifyWav?: boolean;
  readonly oggQuality?: number;
  readonly mp3Bitrate?: number;
}

export async function encodeWithCodec(
  buf: StereoBuffer,
  audio: AudioSpec,
  codec: AudioCodec,
  options: EncodeCodecOptions = {},
): Promise<EncodedFile> {
  if (codec === "wav") {
    const wavOpts: WavEncodeOptions = {
      ...(options.wavOptions ?? {}),
      ...(options.dither !== undefined ? { dither: options.dither } : {}),
    };
    const bytes = encodeWav(buf, audio.sampleRate, audio.channels, options.bitDepth ?? 16, wavOpts);
    if (options.verifyWav) {
      const check = inspectWavChunks(bytes);
      if (!check.ok) {
        throw new Error(`書き出し WAV の再読込検証に失敗しました: ${check.error ?? "不明なエラー"}`);
      }
    }
    return { codec: "wav", ext: ".wav", bytes };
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

function readNodeBitDepth(wavNode: CompiledNode | undefined): WavBitDepth {
  const val = wavNode?.params.bitDepth?.kind === "enum" ? wavNode.params.bitDepth.value : "16";
  if (val === "32f") return "32f";
  if (val === "24") return 24;
  return 16;
}

function readNodeDither(wavNode: CompiledNode | undefined): WavDitherMode {
  const val = wavNode?.params.dither?.kind === "enum" ? wavNode.params.dither.value : "none";
  return val === "tpdf" ? "tpdf" : "none";
}

export interface EncodeGraphOptions {
  readonly bitDepthOverride?: WavBitDepth;
  readonly ditherOverride?: WavDitherMode;
  readonly wavOptions?: WavEncodeOptions;
  readonly verifyWav?: boolean;
}

/** グラフ内の出力ノード群（output.wav / output.ogg / output.mp3）に応じて全フォーマットを書き出す。 */
export async function encodeGraphOutputs(
  buf: StereoBuffer,
  audio: AudioSpec,
  outputs: readonly CompiledNode[],
  forcedCodecs?: readonly AudioCodec[],
  extra: EncodeGraphOptions = {},
): Promise<EncodedFile[]> {
  const files: EncodedFile[] = [];
  if (forcedCodecs && forcedCodecs.length > 0) {
    const wavNode = outputs.find((o) => o.type === "output.wav");
    const oggNode = outputs.find((o) => o.type === "output.ogg");
    const mp3Node = outputs.find((o) => o.type === "output.mp3");
    const bitDepth: WavBitDepth = extra.bitDepthOverride ?? readNodeBitDepth(wavNode);
    const dither: WavDitherMode = extra.ditherOverride ?? readNodeDither(wavNode);
    const oggQuality = oggNode?.params.quality?.kind === "const" ? oggNode.params.quality.value : 5;
    const mp3Bitrate = mp3Node?.params.bitrate?.kind === "enum" ? Number(mp3Node.params.bitrate.value) : 192;
    for (const codec of forcedCodecs) {
      files.push(
        await encodeWithCodec(buf, audio, codec, {
          bitDepth,
          dither,
          ...(extra.wavOptions ? { wavOptions: extra.wavOptions } : {}),
          ...(extra.verifyWav ? { verifyWav: true } : {}),
          oggQuality,
          mp3Bitrate,
        }),
      );
    }
    return files;
  }

  for (const outNode of outputs) {
    if (outNode.type === "output.wav") {
      const bitDepth: WavBitDepth = extra.bitDepthOverride ?? readNodeBitDepth(outNode);
      const dither: WavDitherMode = extra.ditherOverride ?? readNodeDither(outNode);
      files.push(
        await encodeWithCodec(buf, audio, "wav", {
          bitDepth,
          dither,
          ...(extra.wavOptions ? { wavOptions: extra.wavOptions } : {}),
          ...(extra.verifyWav ? { verifyWav: true } : {}),
        }),
      );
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
