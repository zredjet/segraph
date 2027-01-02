// `segraph build` 用の内容アドレス型ビルドキャッシュ（SHA-256、Phase 4）。

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExportSoundEntry } from "./export";

export const CACHE_SCHEMA_VERSION = 3;

export interface BuildCacheEntry {
  readonly keyHash: string;
  readonly entry: ExportSoundEntry;
  readonly outputFiles: readonly string[];
  readonly warningCount: number;
  readonly contractViolationCount?: number;
  readonly leadingSilenceMs: number;
  readonly monoLossDb: number;
}

export interface BuildCacheStore {
  readonly version: number;
  readonly entries: Record<string, BuildCacheEntry>;
}

export function computeBuildHash(parts: readonly (string | Uint8Array)[]): string {
  const h = createHash("sha256");
  h.update(`segraph-build-v${CACHE_SCHEMA_VERSION}\0`);
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex");
}

export function loadBuildCache(cachePath: string): BuildCacheStore {
  if (!existsSync(cachePath)) {
    return { version: CACHE_SCHEMA_VERSION, entries: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as Partial<BuildCacheStore>;
    if (parsed.version !== CACHE_SCHEMA_VERSION || !parsed.entries || typeof parsed.entries !== "object") {
      return { version: CACHE_SCHEMA_VERSION, entries: {} };
    }
    return { version: CACHE_SCHEMA_VERSION, entries: { ...parsed.entries } };
  } catch {
    return { version: CACHE_SCHEMA_VERSION, entries: {} };
  }
}

export function saveBuildCache(cachePath: string, store: BuildCacheStore): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
}

export function cacheHitValid(cacheEntry: BuildCacheEntry | undefined, keyHash: string, outDir: string): boolean {
  if (!cacheEntry || cacheEntry.keyHash !== keyHash) return false;
  return cacheEntry.outputFiles.every((rel) => existsSync(join(outDir, rel)));
}
