// CLI / Editor 共通の境界・シンボリックリンク・事前サイズ上限付きファイル読込ヘルパー（Wave 26）。
// readFileSync の前に statSync で通常ファイル・サイズ上限を検証し、巨大ファイル OOM やシンボリックリンク脱出を防ぐ。

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { canonicalizeExistingAncestor, isPathInsideDir } from "./partLoader";

export const MAX_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_WAV_BYTES = 32 * 1024 * 1024;
export const MAX_MOTION_BYTES = 16 * 1024 * 1024;

export interface BoundedReadOptions {
  readonly maxBytes: number;
  readonly rootBoundaryDir?: string;
  /** rejectSymlinks 時に中間ディレクトリのシンボリックリンク検査を開始する基準ディレクトリ（省略時は rootBoundaryDir）。 */
  readonly symlinkCheckRoot?: string;
  readonly rejectSymlinks?: boolean;
}

export type BoundedReadResult<T> =
  | { readonly ok: true; readonly data: T; readonly realPath: string; readonly size: number }
  | { readonly ok: false; readonly error: string };

/** targetPath までの（rootDir から先の）未解決セグメントにシンボリックリンクが含まれるか検査する。 */
export function hasSymlinkSegment(targetPath: string, rootDir?: string): boolean {
  const abs = resolve(targetPath);
  if (rootDir) {
    const rawRoot = resolve(rootDir);
    const canonRoot = canonicalizeExistingAncestor(rootDir);
    const relFromRaw = relative(rawRoot, abs);
    const relFromCanon = relative(canonRoot, abs);
    let base: string | null = null;
    let rel: string | null = null;
    if (relFromRaw !== "" && !relFromRaw.startsWith("..") && !isAbsolute(relFromRaw)) {
      base = canonRoot;
      rel = relFromRaw;
    } else if (relFromCanon !== "" && !relFromCanon.startsWith("..") && !isAbsolute(relFromCanon)) {
      base = canonRoot;
      rel = relFromCanon;
    }
    if (base !== null && rel !== null) {
      let cur = base;
      for (const seg of rel.split(sep)) {
        if (!seg || seg === ".") continue;
        cur = join(cur, seg);
        try {
          if (lstatSync(cur).isSymbolicLink()) return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  }
  let cur = abs;
  while (true) {
    try {
      const lst = lstatSync(cur);
      if (lst.isSymbolicLink()) return true;
    } catch {
      return false;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/** 単一ファイル記述子（fd）で O_NOFOLLOW + fstat + 上限+1バイト読込を行い TOCTOU と OOM を同時に防止する。 */
export function readBoundedBytes(
  filePath: string,
  options: BoundedReadOptions,
): BoundedReadResult<Uint8Array> {
  const abs = resolve(filePath);
  const boundary = options.rootBoundaryDir ? canonicalizeExistingAncestor(options.rootBoundaryDir) : undefined;

  if (boundary) {
    const canonCandidate = canonicalizeExistingAncestor(abs);
    if (!isPathInsideDir(canonCandidate, boundary)) {
      return { ok: false, error: `パス "${filePath}" が許可されたワークスペース境界外を指しています。` };
    }
  }

  if (options.rejectSymlinks) {
    const checkRoot = options.symlinkCheckRoot ?? options.rootBoundaryDir;
    try {
      if (lstatSync(abs).isSymbolicLink() || (checkRoot && hasSymlinkSegment(abs, checkRoot))) {
        return { ok: false, error: `シンボリックリンク "${filePath}" の読み込みはセキュリティ上拒否されました。` };
      }
    } catch {
      return { ok: false, error: `ファイル "${filePath}" が見つかりません。` };
    }
  }

  let realPath: string;
  try {
    realPath = realpathSync(abs);
  } catch {
    return { ok: false, error: `ファイル "${filePath}" が見つかりません。` };
  }

  if (boundary && !isPathInsideDir(realPath, boundary)) {
    return { ok: false, error: `ファイル "${filePath}" の実体が許可されたワークスペース境界外を指しています。` };
  }

  const noFollowFlag = options.rejectSymlinks && typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let fd: number;
  try {
    fd = openSync(abs, constants.O_RDONLY | noFollowFlag);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP") {
      return { ok: false, error: `シンボリックリンク "${filePath}" の読み込みはセキュリティ上拒否されました。` };
    }
    return { ok: false, error: `ファイル "${filePath}" を開けません。` };
  }

  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      return { ok: false, error: `"${filePath}" は通常ファイルではありません。` };
    }
    if (st.size > options.maxBytes) {
      return {
        ok: false,
        error: `ファイル "${filePath}" のサイズ（${st.size} B）が上限（${options.maxBytes} B）を超えています。`,
      };
    }

    // fstat 後にファイルサイズが増えても maxBytes + 1 バイトで確実に打ち切る
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkSize = Math.min(65536, Math.max(4096, options.maxBytes + 1));
    const tmp = Buffer.allocUnsafe(chunkSize);
    while (true) {
      const remaining = options.maxBytes + 1 - total;
      const toRead = Math.min(tmp.length, remaining);
      const n = readSync(fd, tmp, 0, toRead, null);
      if (n <= 0) break;
      total += n;
      if (total > options.maxBytes) {
        return {
          ok: false,
          error: `ファイル "${filePath}" のサイズが上限（${options.maxBytes} B）を超えています。`,
        };
      }
      chunks.push(Buffer.from(tmp.subarray(0, n)));
    }

    const joined = Buffer.concat(chunks, total);
    return {
      ok: true,
      data: new Uint8Array(joined.buffer, joined.byteOffset, joined.byteLength),
      realPath,
      size: total,
    };
  } catch (err) {
    return { ok: false, error: `ファイル "${filePath}" の読み込みに失敗しました: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
  }
}

export function readBoundedUtf8(
  filePath: string,
  options: BoundedReadOptions,
): BoundedReadResult<string> {
  const res = readBoundedBytes(filePath, options);
  if (!res.ok) return res;
  return {
    ok: true,
    data: Buffer.from(res.data.buffer, res.data.byteOffset, res.data.byteLength).toString("utf8"),
    realPath: res.realPath,
    size: res.size,
  };
}

/** .gltf 外部 URI 等の安全な相対パス検証（URL スキーム・%2e%2e 脱出・ドライブ指定・境界外脱出を拒否）。 */
export function resolveSafeRelativeUri(
  baseDir: string,
  rawUri: string,
  rootBoundaryDir?: string,
): { readonly ok: true; readonly fullPath: string } | { readonly ok: false; readonly error: string } {
  if (!rawUri.trim()) return { ok: false, error: "外部 URI が空です。" };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUri)) {
    return { ok: false, error: `外部 URI "${rawUri}" に URL スキームは使用できません。` };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawUri);
  } catch {
    return { ok: false, error: `外部 URI "${rawUri}" のパーセントエンコードが不正です。` };
  }
  if (
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    isAbsolute(decoded) ||
    decoded.startsWith("/") ||
    /^[a-zA-Z]:/.test(decoded) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)
  ) {
    return { ok: false, error: `外部 URI "${rawUri}" に不正なパス文字またはスキームが含まれています。` };
  }
  const fullPath = resolve(baseDir, decoded);
  // rootBoundaryDir 未指定時も baseDir を境界とし、%2e%2e/ 等による上位ディレクトリ脱出を遮断する
  const boundary = canonicalizeExistingAncestor(rootBoundaryDir ?? baseDir);
  const canon = canonicalizeExistingAncestor(fullPath);
  if (!isPathInsideDir(canon, boundary)) {
    return { ok: false, error: `外部 URI "${rawUri}" が許可されたディレクトリ境界外を指しています。` };
  }
  return { ok: true, fullPath };
}
