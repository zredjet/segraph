// CLI / Editor 用 モーションファイルローダー（.glb / .gltf + 外部 .bin / *.motion.json）。
// 境界チェック・シンボリックリンク拒否・事前サイズ上限・集約バッファ上限・全依存ハッシュ収集を一元管理する。

import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  MAX_GLB_BYTES,
  parseGlbBinary,
  parseGltfJsonWithBuffers,
  parseMotionJson,
  sha256Bytes,
  type MotionFileLoadResult,
  type MotionFileLoader,
} from "@segraph/core";
import { MAX_JSON_BYTES, MAX_MOTION_BYTES, readBoundedBytes, readBoundedUtf8, resolveSafeRelativeUri } from "./boundedFile";
import { canonicalizeExistingAncestor } from "./partLoader";

export interface MotionDependencyInfo {
  readonly relPath: string;
  readonly realPath: string;
  readonly sha256: string;
}

export const MAX_GLTF_BUFFERS = 32;

export interface FsMotionLoaderOptions {
  readonly rootBoundaryDir?: string;
  readonly rejectSymlinks?: boolean;
  readonly onLoaded?: (deps: readonly MotionDependencyInfo[]) => void;
  /** 読込・解析の成否に関わらず参照を試みたパスを通知（ウォッチ復帰用）。 */
  readonly onAttempted?: (paths: readonly string[]) => void;
}

function decodeDataUriBase64(uri: string, maxBytes: number): { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly error: string } {
  const comma = uri.indexOf(",");
  if (comma < 0) return { ok: false, error: "data URI の形式が不正です。" };
  const meta = uri.slice(5, comma).toLowerCase();
  if (!meta.includes(";base64")) {
    return { ok: false, error: "glTF data URI は base64 形式のみ対応しています。" };
  }
  const b64 = uri.slice(comma + 1).trim();
  const estBytes = Math.ceil((b64.length * 3) / 4);
  if (estBytes > maxBytes) {
    return { ok: false, error: `埋め込み data URI サイズが上限（${maxBytes} B）を超えています。` };
  }
  try {
    const buf = Buffer.from(b64, "base64");
    if (buf.byteLength > maxBytes) {
      return { ok: false, error: `埋め込み data URI サイズが上限（${maxBytes} B）を超えています。` };
    }
    return { ok: true, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
  } catch {
    return { ok: false, error: "埋め込み base64 data URI のデコードに失敗しました。" };
  }
}

export function createFsMotionLoader(graphFilePath: string, options: FsMotionLoaderOptions = {}): MotionFileLoader {
  const rawBaseDir = dirname(resolve(graphFilePath));
  const baseDir = existsSync(rawBaseDir) ? realpathSync(rawBaseDir) : canonicalizeExistingAncestor(rawBaseDir);
  const boundary = options.rootBoundaryDir ? canonicalizeExistingAncestor(options.rootBoundaryDir) : undefined;
  const rejectSymlinks = options.rejectSymlinks ?? Boolean(boundary);
  const cache = new Map<string, MotionFileLoadResult>();

  return (relPath, loadOpts): MotionFileLoadResult => {
    const cacheKey = `${relPath}|${loadOpts?.space ?? "world"}|${loadOpts?.animation ?? ""}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    if (
      isAbsolute(relPath) ||
      relPath.startsWith("/") ||
      relPath.includes("\\") ||
      relPath.includes("\0") ||
      relPath.includes("://") ||
      /^[a-zA-Z]:/.test(relPath)
    ) {
      const res: MotionFileLoadResult = {
        ok: false,
        message: `モーションパス "${relPath}" は安全な相対パスで指定してください。`,
      };
      cache.set(cacheKey, res);
      return res;
    }

    const fullPath = resolve(baseDir, relPath);
    options.onAttempted?.([fullPath]);
    const deps: MotionDependencyInfo[] = [];
    const symlinkCheckRoot = boundary ?? baseDir;

    if (/\.motion\.json$/i.test(relPath)) {
      const readRes = readBoundedUtf8(fullPath, {
        maxBytes: MAX_JSON_BYTES,
        ...(boundary ? { rootBoundaryDir: boundary } : {}),
        symlinkCheckRoot,
        rejectSymlinks,
      });
      if (!readRes.ok) {
        const res: MotionFileLoadResult = { ok: false, message: readRes.error };
        cache.set(cacheKey, res);
        return res;
      }
      const parsed = parseMotionJson(readRes.data, relPath);
      if (!parsed.ok) {
        const res: MotionFileLoadResult = { ok: false, message: parsed.error };
        cache.set(cacheKey, res);
        return res;
      }
      deps.push({ relPath, realPath: readRes.realPath, sha256: parsed.data.sha256 });
      options.onLoaded?.(deps);
      const res: MotionFileLoadResult = {
        ok: true,
        data: {
          ...parsed.data,
          dependencies: deps.map((d) => ({ path: d.realPath, sha256: d.sha256 })),
        },
      };
      cache.set(cacheKey, res);
      return res;
    }

    if (/\.glb$/i.test(relPath)) {
      const readRes = readBoundedBytes(fullPath, {
        maxBytes: MAX_MOTION_BYTES,
        ...(boundary ? { rootBoundaryDir: boundary } : {}),
        symlinkCheckRoot,
        rejectSymlinks,
      });
      if (!readRes.ok) {
        const res: MotionFileLoadResult = { ok: false, message: readRes.error };
        cache.set(cacheKey, res);
        return res;
      }
      const parsed = parseGlbBinary(readRes.data, relPath, loadOpts);
      if (!parsed.ok) {
        const res: MotionFileLoadResult = { ok: false, message: parsed.error };
        cache.set(cacheKey, res);
        return res;
      }
      deps.push({ relPath, realPath: readRes.realPath, sha256: parsed.data.sha256 });
      options.onLoaded?.(deps);
      const res: MotionFileLoadResult = {
        ok: true,
        data: {
          ...parsed.data,
          dependencies: deps.map((d) => ({ path: d.realPath, sha256: d.sha256 })),
        },
      };
      cache.set(cacheKey, res);
      return res;
    }

    if (/\.gltf$/i.test(relPath)) {
      const readRes = readBoundedUtf8(fullPath, {
        maxBytes: MAX_JSON_BYTES,
        ...(boundary ? { rootBoundaryDir: boundary } : {}),
        symlinkCheckRoot,
        rejectSymlinks,
      });
      if (!readRes.ok) {
        const res: MotionFileLoadResult = { ok: false, message: readRes.error };
        cache.set(cacheKey, res);
        return res;
      }
      let gltfJson: unknown;
      try {
        gltfJson = JSON.parse(readRes.data);
      } catch {
        const res: MotionFileLoadResult = { ok: false, message: `${relPath}: glTF JSON の解析に失敗しました。` };
        cache.set(cacheKey, res);
        return res;
      }
      if (typeof gltfJson !== "object" || gltfJson === null || Array.isArray(gltfJson)) {
        const res: MotionFileLoadResult = { ok: false, message: `${relPath}: glTF JSON ルートはオブジェクトである必要があります。` };
        cache.set(cacheKey, res);
        return res;
      }

      const gltfDir = dirname(readRes.realPath);
      const jsonHash = createHash("sha256").update(readRes.data).digest("hex");
      deps.push({ relPath, realPath: readRes.realPath, sha256: jsonHash });

      const combinedHash = createHash("sha256");
      combinedHash.update(readRes.data);
      combinedHash.update("\0");

      const buffersRaw = (gltfJson as { buffers?: unknown }).buffers;
      const buffersSpec = Array.isArray(buffersRaw) ? buffersRaw : [];
      if (buffersSpec.length > MAX_GLTF_BUFFERS) {
        const res: MotionFileLoadResult = {
          ok: false,
          message: `${relPath}: glTF buffers 数（${buffersSpec.length}）が上限（${MAX_GLTF_BUFFERS}）を超えています。`,
        };
        cache.set(cacheKey, res);
        return res;
      }
      const resolvedBuffers: Uint8Array[] = [];
      let totalBinBytes = 0;

      for (let bi = 0; bi < buffersSpec.length; bi++) {
        const bSpec = buffersSpec[bi];
        const uri =
          typeof bSpec === "object" && bSpec !== null && !Array.isArray(bSpec) && typeof (bSpec as Record<string, unknown>).uri === "string"
            ? ((bSpec as Record<string, unknown>).uri as string)
            : "";
        if (!uri) {
          const res: MotionFileLoadResult = { ok: false, message: `${relPath}: buffers[${bi}].uri がありません。` };
          cache.set(cacheKey, res);
          return res;
        }
        const remaining = MAX_GLB_BYTES - totalBinBytes;
        if (uri.startsWith("data:")) {
          const dec = decodeDataUriBase64(uri, remaining);
          if (!dec.ok) {
            const res: MotionFileLoadResult = { ok: false, message: `${relPath}: ${dec.error}` };
            cache.set(cacheKey, res);
            return res;
          }
          totalBinBytes += dec.bytes.byteLength;
          resolvedBuffers.push(dec.bytes);
          combinedHash.update(dec.bytes);
          combinedHash.update("\0");
        } else {
          const safeUri = resolveSafeRelativeUri(gltfDir, uri, boundary);
          if (!safeUri.ok) {
            const res: MotionFileLoadResult = { ok: false, message: `${relPath}: ${safeUri.error}` };
            cache.set(cacheKey, res);
            return res;
          }
          options.onAttempted?.([safeUri.fullPath]);
          const binRead = readBoundedBytes(safeUri.fullPath, {
            maxBytes: remaining,
            ...(boundary ? { rootBoundaryDir: boundary } : {}),
            symlinkCheckRoot: boundary ?? gltfDir,
            rejectSymlinks,
          });
          if (!binRead.ok) {
            const res: MotionFileLoadResult = { ok: false, message: `${relPath} -> ${uri}: ${binRead.error}` };
            cache.set(cacheKey, res);
            return res;
          }
          totalBinBytes += binRead.size;
          resolvedBuffers.push(binRead.data);
          const bHash = sha256Bytes(binRead.data);
          deps.push({ relPath: uri, realPath: binRead.realPath, sha256: bHash });
          combinedHash.update(binRead.data);
          combinedHash.update("\0");
        }
      }

      const parsed = parseGltfJsonWithBuffers(gltfJson, resolvedBuffers, relPath, combinedHash.digest("hex"), loadOpts);
      if (!parsed.ok) {
        const res: MotionFileLoadResult = { ok: false, message: parsed.error };
        cache.set(cacheKey, res);
        return res;
      }
      options.onLoaded?.(deps);
      const res: MotionFileLoadResult = {
        ok: true,
        data: {
          ...parsed.data,
          dependencies: deps.map((d) => ({ path: d.realPath, sha256: d.sha256 })),
        },
      };
      cache.set(cacheKey, res);
      return res;
    }

    const res: MotionFileLoadResult = {
      ok: false,
      message: `未対応のモーション拡張子 "${relPath}" です（.glb / .gltf / .motion.json）。`,
    };
    cache.set(cacheKey, res);
    return res;
  };
}
