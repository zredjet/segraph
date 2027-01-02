// CLI 用 WAV ファイルローダー（相対パス解決・任意ルート境界ガード・キャッシュ・依存追跡・E_AUDIO_FILE 用エラー生成）。

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { decodeWav, type AudioFileLoadResult, type AudioFileLoader, type DecodedAudio } from "@segraph/core";
import { canonicalizeExistingAncestor, isPathInsideDir } from "./partLoader";

export interface FsAudioLoaderOptions {
  /** 読み込みを許可する上位ルートディレクトリ（エディタサーバー等で指定時は絶対パス・`..`・シンボリックリンク脱出を遮断）。 */
  readonly rootBoundaryDir?: string;
  /** WAV が正常に読み込まれたときに通知されるコールバック（ビルドキャッシュ・watch 追跡用）。 */
  readonly onLoaded?: (info: { readonly relPath: string; readonly realPath: string; readonly bytes: Uint8Array }) => void;
}

export function createFsAudioLoader(graphFilePath: string, options: FsAudioLoaderOptions = {}): AudioFileLoader {
  const rawBaseDir = dirname(resolve(graphFilePath));
  const baseDir = existsSync(rawBaseDir) ? realpathSync(rawBaseDir) : canonicalizeExistingAncestor(rawBaseDir);
  const boundary = options.rootBoundaryDir ? canonicalizeExistingAncestor(options.rootBoundaryDir) : undefined;
  const cache = new Map<string, AudioFileLoadResult>();

  return (relPath: string): AudioFileLoadResult => {
    const cached = cache.get(relPath);
    if (cached) return cached;

    if (boundary && isAbsolute(relPath)) {
      const res: AudioFileLoadResult = {
        ok: false,
        message: `音声ファイルパスに絶対パス（"${relPath}"）は指定できません。`,
        hint: "ワークスペース配下の相対パスで指定する。",
      };
      cache.set(relPath, res);
      return res;
    }

    const fullPath = isAbsolute(relPath) ? relPath : resolve(baseDir, relPath);
    if (boundary && !isPathInsideDir(fullPath, boundary)) {
      const res: AudioFileLoadResult = {
        ok: false,
        message: `音声ファイル "${relPath}" が許可されたワークスペース外を指しています。`,
        hint: "ワークスペース配下の WAV ファイルを相対パスで指定する。",
      };
      cache.set(relPath, res);
      return res;
    }

    let realPath: string;
    let bytes: Uint8Array;
    try {
      realPath = realpathSync(fullPath);
      if (boundary && !isPathInsideDir(realPath, boundary)) {
        const res: AudioFileLoadResult = {
          ok: false,
          message: `音声ファイル "${relPath}" の実体パスが許可されたワークスペース外を指しています。`,
          hint: "ワークスペース外へのシンボリックリンク参照を避ける。",
        };
        cache.set(relPath, res);
        return res;
      }
      bytes = new Uint8Array(readFileSync(realPath));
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

    options.onLoaded?.({ relPath, realPath, bytes });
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
