// CLI 用 外部部品（parts.<name>.from）ファイルローダー（相対パス解決・ルート境界ガード・キャッシュ・依存追跡・E_PART_FILE 用エラー生成）。

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { PartFileLoadResult, PartFileLoader } from "@segraph/core";

export interface FsPartLoaderOptions {
  /** 読み込みを許可する上位ルートディレクトリ（指定時はシンボリックリンク解決後も境界外への脱出を禁止）。 */
  readonly rootBoundaryDir?: string;
  /** 外部部品が正常に読み込まれたときに通知されるコールバック（ビルドキャッシュ・watch 追跡用）。 */
  readonly onLoaded?: (info: { readonly relPath: string; readonly realPath: string; readonly text: string }) => void;
}

/** 存在する最深親ディレクトリまで realpath 正規化し、macOS の /var -> /private/var 差分を吸収する。 */
export function canonicalizeExistingAncestor(p: string): string {
  const abs = resolve(p);
  const missing: string[] = [];
  let cur = abs;
  while (true) {
    try {
      const real = realpathSync(cur);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      missing.push(basename(cur));
      cur = parent;
    }
  }
}

export function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const rel = relative(rootDir, targetPath);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel));
}

export function createFsPartLoader(graphFilePath: string, options: FsPartLoaderOptions = {}): PartFileLoader {
  const rawBaseDir = dirname(resolve(graphFilePath));
  const baseDir = existsSync(rawBaseDir) ? realpathSync(rawBaseDir) : canonicalizeExistingAncestor(rawBaseDir);
  const boundary = options.rootBoundaryDir ? canonicalizeExistingAncestor(options.rootBoundaryDir) : undefined;
  const cache = new Map<string, PartFileLoadResult>();

  return (relPath: string): PartFileLoadResult => {
    const cached = cache.get(relPath);
    if (cached) return cached;

    if (isAbsolute(relPath)) {
      const res: PartFileLoadResult = {
        ok: false,
        message: `外部部品のパスに絶対パス（"${relPath}"）は指定できません。`,
        hint: "グラフファイルからの相対パス（例: ../shared/weapons.se.json）で指定する。",
      };
      cache.set(relPath, res);
      return res;
    }

    const fullPath = resolve(baseDir, relPath);
    if (boundary && !isPathInsideDir(fullPath, boundary)) {
      const res: PartFileLoadResult = {
        ok: false,
        message: `外部部品 "${relPath}" が許可されたプロジェクトルート外を指しています。`,
        hint: "プロジェクト配下の共有 *.se.json を相対パスで指定する。",
      };
      cache.set(relPath, res);
      return res;
    }

    let realPath: string;
    let text: string;
    try {
      realPath = realpathSync(fullPath);
      if (boundary && !isPathInsideDir(realPath, boundary)) {
        const res: PartFileLoadResult = {
          ok: false,
          message: `外部部品 "${relPath}" の実体パスがプロジェクトルート外を指しています。`,
          hint: "プロジェクト外へのシンボリックリンク参照を避ける。",
        };
        cache.set(relPath, res);
        return res;
      }
      text = readFileSync(realPath, "utf8");
    } catch {
      const res: PartFileLoadResult = {
        ok: false,
        message: `外部部品ファイル "${relPath}"（解決先: ${fullPath}）が見つかりません。`,
        hint: "グラフファイルからの相対パスを確認し、実在する *.se.json を指定する。",
      };
      cache.set(relPath, res);
      return res;
    }

    options.onLoaded?.({ relPath, realPath, text });
    const res: PartFileLoadResult = { ok: true, text, resolvedKey: realPath };
    cache.set(relPath, res);
    return res;
  };
}
