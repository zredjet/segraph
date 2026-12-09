// CLI 用 WAV ファイルローダー（相対パス解決・キャッシュ・E_AUDIO_FILE 用エラー生成）。

import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { decodeWav, type AudioFileLoadResult, type AudioFileLoader, type DecodedAudio } from "@segraph/core";

export function createFsAudioLoader(graphFilePath: string): AudioFileLoader {
  const baseDir = dirname(resolve(graphFilePath));
  const cache = new Map<string, AudioFileLoadResult>();

  return (relPath: string): AudioFileLoadResult => {
    const cached = cache.get(relPath);
    if (cached) return cached;

    const fullPath = isAbsolute(relPath) ? relPath : resolve(baseDir, relPath);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(readFileSync(fullPath));
    } catch {
      const res: AudioFileLoadResult = {
        ok: false,
        message: `音声ファイル "${relPath}"（解決先: ${fullPath}）が見つかりません。`,
        hint: "グラフファイルのあるフォルダからの相対パスか、--audio で実在する WAV を指定する。",
      };
      cache.set(relPath, res);
      return res;
    }

    const decoded = decodeWav(bytes);
    if (!decoded.ok) {
      const res: AudioFileLoadResult = {
        ok: false,
        message: `音声ファイル "${relPath}" を WAV として読み込めません: ${decoded.error}`,
        hint: "16-bit または 24-bit PCM（あるいは 32-bit Float）の標準 WAV ファイルを用意する。",
      };
      cache.set(relPath, res);
      return res;
    }

    const res: AudioFileLoadResult = { ok: true, audio: decoded.audio };
    cache.set(relPath, res);
    return res;
  };
}

export function loadWavFileDirect(wavPath: string): { ok: true; audio: DecodedAudio } | { ok: false; error: string } {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(wavPath));
  } catch {
    return { ok: false, error: `WAV ファイル "${wavPath}" を読み込めません。` };
  }
  const decoded = decodeWav(bytes);
  if (!decoded.ok) {
    return { ok: false, error: `WAV ファイル "${wavPath}" の解析に失敗しました: ${decoded.error}` };
  }
  return { ok: true, audio: decoded.audio };
}
