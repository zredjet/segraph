// segraph build [segraph.config.json] [--no-cache] [--prune|--no-prune] [--codegen-out <path>] [--jobs <N|auto>] [--watch] [--strict]
// プロジェクト一括ビルド：カテゴリ別 LUFS 統一・SHA-256 キャッシュ・予算ガード・エンジン書き出し・型付きカタログ生成・古い生成物自動掃除（Phase 4 / Wave 23）。

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  applyVariationPitch,
  hasActiveNoteSequencer,
  normalizeLoudness,
  renderGraph,
  sha256Bytes,
  sha256Text,
  validateText,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import {
  CACHE_SCHEMA_VERSION,
  cacheHitValid,
  computeBuildHash,
  loadBuildCache,
  saveBuildCache,
  type BuildCacheEntry,
} from "../cache";
import {
  inferCodegenTargetFromPath,
  resolveCodegenOutputPath,
  validateCodegenOutMismatch,
  writeCodegenCatalog,
  type CodegenTarget,
} from "../codegen";
import { encodeGraphOutputs, type AudioCodec } from "../encode";
import { writeEngineExports, type ExportFormat, type ExportSoundEntry } from "../export";
import { formatCliError, formatIssue } from "../format";
import { parseJobsFlag, runInWorkerPool, type ParallelBuildUnitTask } from "../parallel";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { buildVariationPlans } from "../variants";
import { inferCategory, stemOf } from "./render";

export interface BuildUnitResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly soundId: string;
  readonly cacheEntry?: BuildCacheEntry;
  /** ワーカー内で参照したモーション依存ハッシュが事前計算値と食い違った場合は false とし、キャッシュ汚染を防ぐ。 */
  readonly cacheable?: boolean;
  readonly budgetErrors: readonly string[];
}

export async function executeBuildUnit(task: ParallelBuildUnitTask): Promise<BuildUnitResult> {
  const text = readFileSync(task.filePath, "utf8");
  const audioLoader = createFsAudioLoader(task.filePath);
  const partLoader = createFsPartLoader(task.filePath);
  const actualMotionDigests = new Map<string, string>();
  const motionLoader = createFsMotionLoader(task.filePath, {
    onLoaded: (deps) => {
      for (const d of deps) actualMotionDigests.set(d.realPath, d.sha256);
    },
  });
  const initial = validateText(text, { audioLoader, partLoader, motionLoader });
  const errors = initial.issues.filter((i) => i.severity === "error");
  if (errors.length > 0 || !initial.graph) {
    return {
      ok: false,
      soundId: task.soundId,
      error: errors.map((e) => formatIssue(e)).join("\n"),
      budgetErrors: [],
    };
  }
  const baseGraph = initial.graph;
  const plans = buildVariationPlans(baseGraph, task.overrides, task.variations, task.pitchJitter);
  const relFiles: string[] = [];
  const budgetErrors: string[] = [];
  let totalBytes = 0;
  let maxWarnCount = 0;
  let maxContractViolations = 0;
  let maxLeadingSil = 0;
  let maxMonoLoss = 0;
  let finalLufs = task.targetLufs;
  let finalTp = task.truePeakCeiling;
  let finalDuration = baseGraph.audio.duration;

  for (const plan of plans) {
    const hasOv = Object.keys(plan.overrides).length > 0;
    const compiled =
      hasOv || task.durationOverride !== undefined
        ? validateText(text, {
            ...(hasOv ? { overrides: plan.overrides } : {}),
            ...(task.durationOverride !== undefined ? { durationOverride: task.durationOverride } : {}),
            audioLoader,
            partLoader,
            motionLoader,
            skipParamRangeCheck: true,
          })
        : initial;
    if (!compiled.graph) {
      return {
        ok: false,
        soundId: task.soundId,
        error: compiled.issues.map((e) => formatIssue(e)).join("\n"),
        budgetErrors: [],
      };
    }
    const graph = compiled.graph;
    finalDuration = graph.audio.duration;
    const rendered = renderGraph(graph, { audioLoader, renderMode: "export" });
    let buf: StereoBuffer = rendered.buffer;
    let stereo: StereoBuffer = rendered.stereoBeforeMono;
    if (Math.abs(plan.pitchJitterSt) >= 1e-4) {
      buf = applyVariationPitch(buf, plan.pitchJitterSt, graph.audio.loop);
      stereo = applyVariationPitch(stereo, plan.pitchJitterSt, graph.audio.loop);
    }

    const norm = normalizeLoudness(buf, graph.audio, task.targetLufs, task.truePeakCeiling);
    const sameRef = stereo === buf;
    buf = norm.buffer;
    stereo = sameRef ? norm.buffer : normalizeLoudness(stereo, graph.audio, task.targetLufs, task.truePeakCeiling).buffer;

    const stats = analyzeAudio(buf, stereo, graph.audio, {
      tonalGraph: hasActiveNoteSequencer(graph),
    });
    finalLufs = stats.summary.lufs;
    finalTp = stats.summary.truePeakDbtp;
    maxWarnCount = Math.max(maxWarnCount, stats.warnings.length);
    const failedContracts = (rendered.partContracts ?? []).filter((c) => !c.passed).length;
    maxContractViolations = Math.max(maxContractViolations, failedContracts);
    maxLeadingSil = Math.max(maxLeadingSil, stats.summary.leadingSilenceMs);
    maxMonoLoss = Math.max(maxMonoLoss, stats.summary.monoLossDb);

    const writeRoot = task.stageDir ?? task.outDir;
    const encoded = await encodeGraphOutputs(buf, graph.audio, graph.outputs, task.codecs ? [...task.codecs] : undefined);
    for (const enc of encoded) {
      const rel = `${task.soundId}${plan.suffix}${enc.ext}`;
      const full = join(writeRoot, rel);
      writeFileSync(full, enc.bytes);
      relFiles.push(rel);
      totalBytes += enc.bytes.length;
      if (task.maxFileBytes !== undefined && enc.bytes.length > task.maxFileBytes) {
        budgetErrors.push(`${rel}: ファイルサイズ ${enc.bytes.length} B が上限 ${task.maxFileBytes} B を超過`);
      }
    }
  }

  if (task.maxLeadingSilenceMs !== undefined && !baseGraph.audio.loop && maxLeadingSil > task.maxLeadingSilenceMs) {
    budgetErrors.push(`${task.soundId}: 先頭無音 ${maxLeadingSil}ms が上限 ${task.maxLeadingSilenceMs}ms を超過`);
  }
  if (task.maxMonoLossDb !== undefined && maxMonoLoss > task.maxMonoLossDb) {
    budgetErrors.push(`${task.soundId}: Mono低下 ${maxMonoLoss}dB が上限 ${task.maxMonoLossDb}dB を超過`);
  }
  if (task.requireZeroWarnings && maxWarnCount > 0) {
    budgetErrors.push(`${task.soundId}: 音響警告が ${maxWarnCount} 件あります`);
  }
  if (task.requireZeroWarnings && maxContractViolations > 0) {
    budgetErrors.push(`${task.soundId}: 共有部品の音響契約違反が ${maxContractViolations} 件あります`);
  }

  const entry: ExportSoundEntry = {
    id: task.soundId,
    category: task.category,
    files: relFiles,
    loop: baseGraph.audio.loop,
    duration: finalDuration,
    lufs: finalLufs,
    truePeakDbtp: finalTp,
    totalBytes,
  };
  const actualMotionFingerprints = [...actualMotionDigests.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([p, h]) => `motion:${p}:${h}`);
  const motionDepsMatched =
    task.expectedMotionFingerprints === undefined ||
    (actualMotionFingerprints.length === task.expectedMotionFingerprints.length &&
      actualMotionFingerprints.every((fp, idx) => fp === task.expectedMotionFingerprints![idx]));

  return {
    ok: true,
    soundId: task.soundId,
    cacheable: motionDepsMatched,
    cacheEntry: {
      keyHash: task.cacheKeyHash,
      entry,
      outputFiles: relFiles,
      warningCount: maxWarnCount,
      contractViolationCount: maxContractViolations,
      leadingSilenceMs: maxLeadingSil,
      monoLossDb: maxMonoLoss,
    },
    budgetErrors,
  };
}

export interface BuildInputConfig {
  readonly path: string;
  readonly category?: string;
  readonly variations?: number;
  readonly pitchJitter?: number;
  readonly codec?: AudioCodec | readonly AudioCodec[];
  readonly variants?: readonly string[] | "all";
}

export interface BuildBudgetConfig {
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxLeadingSilenceMs?: number;
  readonly maxMonoLossDb?: number;
  readonly requireZeroWarnings?: boolean;
}

export interface SegraphBuildConfig {
  readonly version?: 1;
  readonly outDir: string;
  readonly format?: ExportFormat;
  readonly codec?: AudioCodec | readonly AudioCodec[];
  readonly codegen?: CodegenTarget;
  /** 型付きカタログの出力先ファイルまたはフォルダ（outDir から分離したい Vite / Next.js 等向け）。 */
  readonly codegenOut?: string;
  readonly godotResPrefix?: string;
  readonly cacheDir?: string;
  /** 前回マニフェストにあって今回消えた古い生成物を自動削除するか（既定: true）。 */
  readonly prune?: boolean;
  readonly loudness?: Readonly<Record<string, number>> & { readonly truePeakCeiling?: number };
  readonly budget?: BuildBudgetConfig;
  readonly inputs: readonly (string | BuildInputConfig)[];
}

export const DEFAULT_LOUDNESS: Readonly<Record<string, number>> = {
  ui: -16,
  combat: -14,
  explosion: -12,
  ambience: -22,
  foley: -18,
  default: -15,
};

const VALID_CODEGEN_TARGETS = new Set<string>(["ts", "gd", "cs"]);
const VALID_FORMATS = new Set<string>(["godot", "web", "howler", "unity", "unreal", "wwise", "fmod", "raw"]);
const VALID_CODECS = new Set<string>(["wav", "ogg", "mp3"]);
const MANIFEST_FILENAMES = [
  "segraph-manifest.json",
  "howler-manifest.json",
  "segraph-unity-manifest.json",
  "segraph-unreal-manifest.json",
  "segraph-wwise-manifest.json",
  "segraph-fmod-manifest.json",
] as const;
const MANIFEST_FILENAME_SET = new Set<string>(MANIFEST_FILENAMES);
const LEGACY_CODEGEN_CANDIDATES = ["se-catalog.ts", "se_catalog.gd", "SeCatalog.cs"] as const;

export function resolveBuildLoudness(config: SegraphBuildConfig): {
  readonly loudnessMap: Readonly<Record<string, number>>;
  readonly truePeakCeiling: number;
} {
  const loudnessMap: Record<string, number> = { ...DEFAULT_LOUDNESS };
  if (config.loudness) {
    for (const [k, v] of Object.entries(config.loudness)) {
      if (k !== "truePeakCeiling" && typeof v === "number" && Number.isFinite(v)) {
        loudnessMap[k] = v;
      }
    }
  }
  const tp = config.loudness?.truePeakCeiling;
  const truePeakCeiling = typeof tp === "number" && Number.isFinite(tp) ? tp : -1.0;
  return { loudnessMap, truePeakCeiling };
}

function normalizeCodecs(raw?: AudioCodec | readonly AudioCodec[]): AudioCodec[] | undefined {
  if (!raw) return undefined;
  return Array.isArray(raw) ? [...raw] : [raw as AudioCodec];
}

/** 存在する最深親ディレクトリまで realpath 正規化し、macOS の /var -> /private/var 等の差分を吸収する。 */
function canonicalizePath(p: string): string {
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

function toRelInsideDir(dir: string, targetPath: string): string | null {
  const absDir = canonicalizePath(dir);
  const absTarget = canonicalizePath(targetPath);
  const rel = relative(absDir, absTarget);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.replaceAll("\\", "/");
}

function isAutoGeneratedCodegenFile(fullPath: string): boolean {
  try {
    const head = readFileSync(fullPath, "utf8").slice(0, 120);
    return (
      head.startsWith("// Auto-generated by segraph --codegen ") ||
      head.startsWith("# Auto-generated by segraph --codegen ")
    );
  } catch {
    return false;
  }
}

/** 前回ビルドで outDir 内に生成された管理ファイル一覧を既存マニフェストから安全に収集する。 */
function collectPreviousManagedFiles(outDir: string): Set<string> {
  const prev = new Set<string>();
  let foundAnyManifest = false;

  for (const manifestName of MANIFEST_FILENAMES) {
    const full = join(outDir, manifestName);
    if (!existsSync(full)) continue;
    let parsed: unknown;
    try {
      const st = lstatSync(full);
      if (!st.isFile()) continue;
      parsed = JSON.parse(readFileSync(full, "utf8"));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    foundAnyManifest = true;
    prev.add(manifestName);
    const obj = parsed as Record<string, unknown>;

    if (typeof obj.codegenFile === "string" && obj.codegenFile.length > 0) {
      prev.add(obj.codegenFile.replaceAll("\\", "/"));
    }
    if (typeof obj.dataTableCsv === "string" && obj.dataTableCsv.length > 0) {
      prev.add(obj.dataTableCsv.replaceAll("\\", "/"));
    }
    if (typeof obj.tabDelimitedFile === "string" && obj.tabDelimitedFile.length > 0) {
      prev.add(obj.tabDelimitedFile.replaceAll("\\", "/"));
    }
    if (typeof obj.waapiImportFile === "string" && obj.waapiImportFile.length > 0) {
      prev.add(obj.waapiImportFile.replaceAll("\\", "/"));
    }
    if (typeof obj.syncScriptFile === "string" && obj.syncScriptFile.length > 0) {
      prev.add(obj.syncScriptFile.replaceAll("\\", "/"));
    }
    if (obj.format === "unity") {
      prev.add("SeGraphAudioBank.asset.json");
    }

    const sounds = obj.sounds;
    if (Array.isArray(sounds)) {
      for (const s of sounds) {
        if (!s || typeof s !== "object") continue;
        const rec = s as Record<string, unknown>;
        if (Array.isArray(rec.files)) {
          for (const f of rec.files) {
            if (typeof f === "string" && f.length > 0) prev.add(f.replaceAll("\\", "/"));
          }
        }
        if (typeof rec.godotResource === "string" && rec.godotResource.length > 0) {
          prev.add(rec.godotResource.replaceAll("\\", "/"));
        }
      }
    } else if (sounds && typeof sounds === "object") {
      for (const s of Object.values(sounds as Record<string, unknown>)) {
        if (!s || typeof s !== "object") continue;
        const rec = s as Record<string, unknown>;
        if (Array.isArray(rec.src)) {
          for (const f of rec.src) {
            if (typeof f === "string" && f.length > 0) prev.add(f.replaceAll("\\", "/"));
          }
        }
      }
    }
  }

  // 旧バージョンで生成された codegenFile 未記載の se-catalog.ts 等も自動生成ヘッダを確認できた場合のみ対象に含める
  if (foundAnyManifest) {
    for (const legacyName of LEGACY_CODEGEN_CANDIDATES) {
      const full = join(outDir, legacyName);
      try {
        if (existsSync(full) && lstatSync(full).isFile() && isAutoGeneratedCodegenFile(full)) {
          prev.add(legacyName);
        }
      } catch {
        // ignore
      }
    }
  }

  return prev;
}

/** パストラバーサルやシンボリックリンク経由の外部削除を完全に防いで outDir 内の通常ファイルのみ解決する。 */
function resolveSafePruneTarget(outDir: string, rel: string): string | null {
  if (!rel || isAbsolute(rel)) return null;
  const normalized = rel.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) return null;

  let realOut: string;
  try {
    realOut = realpathSync(outDir);
  } catch {
    return null;
  }
  const candidate = resolve(realOut, normalized);
  const back = relative(realOut, candidate);
  if (!back || back.startsWith("..") || isAbsolute(back)) return null;

  try {
    const st = lstatSync(candidate);
    if (!st.isFile()) return null;
    const realParent = realpathSync(dirname(candidate));
    const parentRel = relative(realOut, realParent);
    if (parentRel.startsWith("..") || isAbsolute(parentRel)) return null;
  } catch {
    return null;
  }
  return candidate;
}

function pruneStaleOutputs(outDir: string, previousManaged: ReadonlySet<string>, currentManaged: ReadonlySet<string>): string[] {
  const pruned: string[] = [];
  let realOut: string | null = null;
  try {
    realOut = realpathSync(outDir);
  } catch {
    realOut = null;
  }
  const candidateEmptyDirs = new Set<string>();
  for (const rel of previousManaged) {
    if (currentManaged.has(rel)) continue;
    const safePath = resolveSafePruneTarget(outDir, rel);
    if (!safePath) continue;
    try {
      unlinkSync(safePath);
      pruned.push(rel);
      if (realOut) {
        const parent = dirname(safePath);
        if (parent !== realOut) candidateEmptyDirs.add(parent);
      }
    } catch {
      // 既に削除済み・権限不足等は無視して安全に継続
    }
  }
  // outDir 配下のネストフォルダ（例: codegenFile を移動した後の空ディレクトリ）も安全に片付ける
  if (realOut && candidateEmptyDirs.size > 0) {
    const dirs = [...candidateEmptyDirs].sort((a, b) => b.length - a.length);
    for (let dir of dirs) {
      while (dir !== realOut) {
        const relDir = relative(realOut, dir);
        if (!relDir || relDir.startsWith("..") || isAbsolute(relDir)) break;
        try {
          if (readdirSync(dir).length > 0) break;
          rmdirSync(dir);
          dir = dirname(dir);
        } catch {
          break;
        }
      }
    }
  }
  pruned.sort();
  return pruned;
}

function validateCodecField(raw: unknown, loc: string): string | null {
  if (raw === undefined) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) {
    return formatCliError("E_STRUCTURE", loc, '"codec" 配列は 1 件以上指定します。', '"wav", "ogg", "mp3" のいずれかを指定する。');
  }
  for (const item of list) {
    if (typeof item !== "string" || !VALID_CODECS.has(item)) {
      return formatCliError("E_STRUCTURE", loc, `未知のコーデック "${String(item)}" です。使える値: wav, ogg, mp3。`);
    }
  }
  return null;
}

export function loadBuildConfig(configPath: string): { config?: SegraphBuildConfig; baseDir: string; error?: string } {
  const full = resolve(configPath);
  if (!existsSync(full)) {
    return {
      baseDir: dirname(full),
      error: formatCliError("E_FILE", configPath, `ビルド設定ファイル "${configPath}" が見つかりません。`, "segraph.config.json を作成するかパスを指定する。"),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(full, "utf8"));
  } catch (err) {
    return {
      baseDir: dirname(full),
      error: formatCliError("E_PARSE", configPath, `設定ファイルの JSON 構文エラー: ${(err as Error).message}`),
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", configPath, "設定ファイルは JSON オブジェクトで書きます。") };
  }
  const obj = parsed as Partial<SegraphBuildConfig>;
  if (typeof obj.outDir !== "string" || obj.outDir.trim().length === 0) {
    return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:outDir`, '"outDir"（出力フォルダ）が必須です。') };
  }
  if (obj.format !== undefined && (typeof obj.format !== "string" || !VALID_FORMATS.has(obj.format))) {
    return {
      baseDir: dirname(full),
      error: formatCliError("E_STRUCTURE", `${configPath}:format`, `未知の "format" "${String(obj.format)}" です。使える値: godot, web, howler, unity, unreal, wwise, fmod, raw。`),
    };
  }
  const codecErr = validateCodecField(obj.codec, `${configPath}:codec`);
  if (codecErr) return { baseDir: dirname(full), error: codecErr };
  if (obj.codegen !== undefined && (typeof obj.codegen !== "string" || !VALID_CODEGEN_TARGETS.has(obj.codegen))) {
    return {
      baseDir: dirname(full),
      error: formatCliError("E_STRUCTURE", `${configPath}:codegen`, `未知の "codegen" "${String(obj.codegen)}" です。使える値: ts, gd, cs。`),
    };
  }
  if (obj.codegenOut !== undefined && (typeof obj.codegenOut !== "string" || obj.codegenOut.trim().length === 0)) {
    return {
      baseDir: dirname(full),
      error: formatCliError("E_STRUCTURE", `${configPath}:codegenOut`, '"codegenOut" は空でないファイルまたはフォルダのパス文字列で書きます。'),
    };
  }
  if (obj.prune !== undefined && typeof obj.prune !== "boolean") {
    return {
      baseDir: dirname(full),
      error: formatCliError("E_STRUCTURE", `${configPath}:prune`, '"prune" は true / false で書きます。'),
    };
  }
  if (obj.loudness !== undefined) {
    if (!obj.loudness || typeof obj.loudness !== "object" || Array.isArray(obj.loudness)) {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:loudness`, '"loudness" は数値マップオブジェクトで書きます。') };
    }
    for (const [k, v] of Object.entries(obj.loudness)) {
      if (typeof v !== "number" || !Number.isFinite(v)) {
        return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:loudness.${k}`, `"loudness.${k}" は有限数値（LUFS / dBTP）で書きます。`) };
      }
    }
  }
  if (obj.budget !== undefined) {
    if (!obj.budget || typeof obj.budget !== "object" || Array.isArray(obj.budget)) {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:budget`, '"budget" はオブジェクトで書きます。') };
    }
    const b = obj.budget as Record<string, unknown>;
    for (const k of ["maxFileBytes", "maxTotalBytes", "maxLeadingSilenceMs", "maxMonoLossDb"]) {
      if (b[k] !== undefined && (typeof b[k] !== "number" || !Number.isFinite(b[k]) || (b[k] as number) < 0)) {
        return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:budget.${k}`, `"budget.${k}" は 0 以上の数値で書きます。`) };
      }
    }
    if (b.requireZeroWarnings !== undefined && typeof b.requireZeroWarnings !== "boolean") {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:budget.requireZeroWarnings`, '"budget.requireZeroWarnings" は true / false で書きます。') };
    }
  }
  if (!Array.isArray(obj.inputs) || obj.inputs.length === 0) {
    return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs`, '"inputs"（1 件以上のグラフまたはフォルダ配列）が必須です。') };
  }
  for (let i = 0; i < obj.inputs.length; i++) {
    const rawEntry = obj.inputs[i];
    if (typeof rawEntry === "string") {
      if (rawEntry.trim().length === 0) {
        return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs[${i}]`, "入力パスは空にできません。") };
      }
      continue;
    }
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs[${i}]`, "inputs 要素はパス文字列またはオブジェクトで書きます。") };
    }
    const entry = rawEntry as Partial<BuildInputConfig>;
    if (typeof entry.path !== "string" || entry.path.trim().length === 0) {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs[${i}].path`, '"path"（文字列）が必須です。') };
    }
    if (entry.variations !== undefined && (!Number.isInteger(entry.variations) || entry.variations < 1 || entry.variations > 32)) {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs[${i}].variations`, '"variations" は 1〜32 の整数で書きます。') };
    }
    if (entry.pitchJitter !== undefined && (typeof entry.pitchJitter !== "number" || !Number.isFinite(entry.pitchJitter) || entry.pitchJitter < 0 || entry.pitchJitter > 6)) {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs[${i}].pitchJitter`, '"pitchJitter" は 0〜6 の数値（半音）で書きます。') };
    }
    if (entry.category !== undefined && (typeof entry.category !== "string" || entry.category.trim().length === 0)) {
      return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs[${i}].category`, '"category" は空でない文字列で書きます。') };
    }
    if (
      entry.variants !== undefined &&
      entry.variants !== "all" &&
      (!Array.isArray(entry.variants) || entry.variants.some((v) => typeof v !== "string" || v.trim().length === 0))
    ) {
      return {
        baseDir: dirname(full),
        error: formatCliError("E_STRUCTURE", `${configPath}:inputs[${i}].variants`, '"variants" は "all" またはバリアント名（文字列）の配列で書きます。'),
      };
    }
    const entryCodecErr = validateCodecField(entry.codec, `${configPath}:inputs[${i}].codec`);
    if (entryCodecErr) return { baseDir: dirname(full), error: entryCodecErr };
  }
  return { config: obj as SegraphBuildConfig, baseDir: dirname(full) };
}

export interface ResolvedBuildItem {
  readonly filePath: string;
  readonly stem: string;
  readonly category?: string;
  readonly variations: number;
  readonly pitchJitter: number;
  readonly codecs?: AudioCodec[];
  readonly variants?: readonly string[] | "all";
}

export function expandBuildInputs(config: SegraphBuildConfig, baseDir: string): { items: ResolvedBuildItem[]; watchDirs: Set<string>; error?: string } {
  const items: ResolvedBuildItem[] = [];
  const watchDirs = new Set<string>();
  const globalCodecs = normalizeCodecs(config.codec);

  for (const rawEntry of config.inputs) {
    const entry: BuildInputConfig = typeof rawEntry === "string" ? { path: rawEntry } : rawEntry;
    const full = resolve(baseDir, entry.path);
    let st;
    try {
      st = statSync(full);
    } catch {
      return {
        items: [],
        watchDirs,
        error: formatCliError("E_FILE", entry.path, `inputs のパス "${entry.path}" が見つかりません。`),
      };
    }
    const entryCodecs = normalizeCodecs(entry.codec) ?? globalCodecs;
    const variations = entry.variations ?? 1;
    const pitchJitter = entry.pitchJitter ?? 0.45;

    if (st.isDirectory()) {
      watchDirs.add(full);
      const files = readdirSync(full)
        .filter((f) => f.endsWith(".se.json"))
        .sort()
        .map((f) => join(full, f));
      for (const f of files) {
        items.push({
          filePath: f,
          stem: stemOf(f),
          ...(entry.category ? { category: entry.category } : {}),
          variations,
          pitchJitter,
          ...(entryCodecs ? { codecs: entryCodecs } : {}),
          ...(entry.variants !== undefined ? { variants: entry.variants } : {}),
        });
      }
    } else {
      watchDirs.add(dirname(full));
      items.push({
        filePath: full,
        stem: stemOf(full),
        ...(entry.category ? { category: entry.category } : {}),
        variations,
        pitchJitter,
        ...(entryCodecs ? { codecs: entryCodecs } : {}),
        ...(entry.variants !== undefined ? { variants: entry.variants } : {}),
      });
    }
  }

  return { items, watchDirs };
}

interface BuildOnceResult {
  readonly code: number;
  readonly watchDirs: Set<string>;
  readonly outDir?: string;
  readonly cacheDir?: string;
  readonly codegenPath?: string;
}

async function runBuildOnce(
  configPath: string,
  options: { noCache: boolean; strict: boolean; jobs?: number; pruneOverride?: boolean; codegenOutOverride?: string },
): Promise<BuildOnceResult> {
  const startMs = performance.now();
  const loaded = loadBuildConfig(configPath);
  if (loaded.error || !loaded.config) {
    console.error(loaded.error);
    return { code: 1, watchDirs: new Set() };
  }
  const { config, baseDir } = loaded;
  const rawCodegenOut = options.codegenOutOverride !== undefined ? options.codegenOutOverride : config.codegenOut;
  const codegenBaseDir = options.codegenOutOverride !== undefined ? process.cwd() : baseDir;
  const effectiveCodegen: CodegenTarget | undefined =
    config.codegen ?? (rawCodegenOut ? inferCodegenTargetFromPath(rawCodegenOut) : undefined);
  if (rawCodegenOut !== undefined && effectiveCodegen === undefined) {
    console.error(
      formatCliError(
        "E_STRUCTURE",
        `${configPath}:codegenOut`,
        `codegenOut "${rawCodegenOut}" から出力言語を推定できません。`,
        '"codegen": "ts" | "gd" | "cs" を明記するか、拡張子（.ts / .gd / .cs）付きファイルパスを指定する。',
      ),
    );
    return { code: 1, watchDirs: new Set() };
  }
  if (effectiveCodegen !== undefined && rawCodegenOut !== undefined) {
    const mismatch = validateCodegenOutMismatch(effectiveCodegen, rawCodegenOut);
    if (mismatch) {
      console.error(
        formatCliError(
          "E_STRUCTURE",
          `${configPath}:codegenOut`,
          mismatch,
          `codegenOut の拡張子を "${effectiveCodegen}" に合わせるか、ディレクトリパスを指定する。`,
        ),
      );
      return { code: 1, watchDirs: new Set() };
    }
  }

  const expanded = expandBuildInputs(config, baseDir);
  if (expanded.error) {
    console.error(expanded.error);
    return { code: 1, watchDirs: expanded.watchDirs };
  }

  const outDir = resolve(baseDir, config.outDir);
  const cacheDirPath = resolve(baseDir, config.cacheDir ?? ".segraph-cache");
  const cachePath = join(cacheDirPath, "manifest.json");
  const plannedCodegenPath = effectiveCodegen
    ? resolveCodegenOutputPath(effectiveCodegen, outDir, rawCodegenOut, codegenBaseDir)
    : undefined;
  const buildMeta = {
    watchDirs: expanded.watchDirs,
    outDir,
    cacheDir: cacheDirPath,
    ...(plannedCodegenPath ? { codegenPath: plannedCodegenPath } : {}),
  };

  mkdirSync(outDir, { recursive: true });
  const shouldPrune = options.pruneOverride ?? config.prune ?? true;
  const previousManagedFiles = shouldPrune ? collectPreviousManagedFiles(outDir) : new Set<string>();
  const cache = options.noCache
    ? { version: CACHE_SCHEMA_VERSION, entries: {} as Record<string, BuildCacheEntry> }
    : loadBuildCache(cachePath);
  const nextCacheEntries: Record<string, BuildCacheEntry> = {};

  const { loudnessMap, truePeakCeiling } = resolveBuildLoudness(config);
  const budget = config.budget ?? {};
  const format: ExportFormat = config.format ?? "web";

  const exportEntries: ExportSoundEntry[] = [];
  const budgetErrors: string[] = [];
  let cachedCount = 0;
  let builtCount = 0;
  const jobs = Math.max(1, options.jobs ?? 1);

  type BuildSlot =
    | { kind: "cached"; soundId: string; hit: BuildCacheEntry; errors: string[] }
    | { kind: "pending"; soundId: string; taskIndex: number };
  const slots: BuildSlot[] = [];
  const pendingTasks: ParallelBuildUnitTask[] = [];
  const seenSoundIds = new Map<string, string>();
  const stageDir = mkdtempSync(join(outDir, ".segraph-stage-"));

  try {
    for (const item of expanded.items) {
      const text = readFileSync(item.filePath, "utf8");
      const loadedAudioDigests = new Map<string, string>();
      const loadedPartDigests = new Map<string, string>();
      const loadedMotionDigests = new Map<string, string>();
      const audioLoader = createFsAudioLoader(item.filePath, {
        onLoaded: ({ realPath, bytes }) => {
          loadedAudioDigests.set(realPath, sha256Bytes(bytes));
          expanded.watchDirs.add(dirname(realPath));
        },
      });
      const partLoader = createFsPartLoader(item.filePath, {
        onLoaded: ({ realPath, text: partText }) => {
          loadedPartDigests.set(realPath, sha256Text(partText));
          expanded.watchDirs.add(dirname(realPath));
        },
      });
      const motionLoader = createFsMotionLoader(item.filePath, {
        onLoaded: (deps) => {
          for (const d of deps) {
            loadedMotionDigests.set(d.realPath, d.sha256);
            expanded.watchDirs.add(dirname(d.realPath));
          }
        },
        onAttempted: (paths) => {
          for (const p of paths) {
            const parent = dirname(p);
            if (existsSync(parent)) expanded.watchDirs.add(parent);
          }
        },
      });
      const initial = validateText(text, { audioLoader, partLoader, motionLoader });
      const errors = initial.issues.filter((i) => i.severity === "error");
      if (errors.length > 0 || !initial.graph) {
        for (const e of errors) console.error(formatIssue(e));
        return { code: 1, ...buildMeta };
      }

      const baseGraph = initial.graph;
      const category = item.category ?? inferCategory(item.stem, baseGraph.audio.loop);
      const targetLufs = loudnessMap[category] ?? loudnessMap.default ?? -15;

      // バリアント展開リスト（variants: "all" はデフォルト＋全バリアントを展開、audio.duration 上書きも反映）
      const variantList: { name: string | null; overrides: Record<string, string>; durationOverride?: number }[] = [];
      if (item.variants === "all" && baseGraph.variants && Object.keys(baseGraph.variants).length > 0) {
        variantList.push({ name: null, overrides: {} });
        for (const [vName, ov] of Object.entries(baseGraph.variants)) {
          const durOv = baseGraph.variantAudio?.[vName]?.duration;
          variantList.push({
            name: vName,
            overrides: Object.fromEntries(Object.entries(ov).map(([k, v]) => [k, String(v)])),
            ...(durOv !== undefined ? { durationOverride: durOv } : {}),
          });
        }
      } else if (Array.isArray(item.variants) && item.variants.length > 0) {
        for (const vName of item.variants) {
          const ov = baseGraph.variants?.[vName];
          if (!ov) {
            console.error(formatCliError("E_ARGS", item.filePath, `variants."${vName}" がグラフにありません。`));
            return { code: 1, ...buildMeta };
          }
          const durOv = baseGraph.variantAudio?.[vName]?.duration;
          variantList.push({
            name: vName,
            overrides: Object.fromEntries(Object.entries(ov).map(([k, v]) => [k, String(v)])),
            ...(durOv !== undefined ? { durationOverride: durOv } : {}),
          });
        }
      } else {
        variantList.push({ name: null, overrides: {} });
      }

      for (const vItem of variantList) {
        const soundId = vItem.name ? `${item.stem}-${vItem.name}` : item.stem;
        const prevSource = seenSoundIds.get(soundId);
        if (prevSource !== undefined) {
          console.error(
            formatCliError(
              "E_ARGS",
              item.filePath,
              `同じ出力 ID "${soundId}" が重複しています（"${prevSource}" と "${item.filePath}"）。`,
              "グラフファイル名またはバリアント名が重複しないよう整理する。",
            ),
          );
          return { code: 1, ...buildMeta };
        }
        seenSoundIds.set(soundId, item.filePath);

        const externalPartFingerprints = [...loadedPartDigests.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([p, h]) => `part:${p}:${h}`);
        const externalAudioFingerprints = [...loadedAudioDigests.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([p, h]) => `wav:${p}:${h}`);
        const externalMotionFingerprints = [...loadedMotionDigests.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([p, h]) => `motion:${p}:${h}`);
        const contractFingerprints = (baseGraph.partSites ?? [])
          .filter((s) => s.contract !== undefined)
          .map((s) => `${s.siteId}:${JSON.stringify(s.contract)}`)
          .sort();
        const cacheKeyHash = computeBuildHash([
          text,
          soundId,
          category,
          String(targetLufs),
          String(truePeakCeiling),
          String(item.variations),
          String(item.pitchJitter),
          JSON.stringify(item.codecs ?? []),
          JSON.stringify(vItem.overrides),
          String(vItem.durationOverride ?? ""),
          JSON.stringify(externalPartFingerprints),
          JSON.stringify(externalAudioFingerprints),
          JSON.stringify(externalMotionFingerprints),
          JSON.stringify(contractFingerprints),
        ]);

        const hit = cache.entries[soundId];
        if (!options.noCache && cacheHitValid(hit, cacheKeyHash, outDir)) {
          const hitErrors: string[] = [];
          if (budget.maxFileBytes !== undefined) {
            for (const rel of hit!.outputFiles) {
              const sz = statSync(join(outDir, rel)).size;
              if (sz > budget.maxFileBytes) {
                hitErrors.push(`${rel}: ファイルサイズ ${sz} B が上限 ${budget.maxFileBytes} B を超過`);
              }
            }
          }
          if (budget.maxLeadingSilenceMs !== undefined && !hit!.entry.loop && hit!.leadingSilenceMs > budget.maxLeadingSilenceMs) {
            hitErrors.push(`${soundId}: 先頭無音 ${hit!.leadingSilenceMs}ms が上限 ${budget.maxLeadingSilenceMs}ms を超過`);
          }
          if (budget.maxMonoLossDb !== undefined && hit!.monoLossDb > budget.maxMonoLossDb) {
            hitErrors.push(`${soundId}: Mono低下 ${hit!.monoLossDb}dB が上限 ${budget.maxMonoLossDb}dB を超過`);
          }
          if ((budget.requireZeroWarnings || options.strict) && hit!.warningCount > 0) {
            hitErrors.push(`${soundId}: 音響警告が ${hit!.warningCount} 件あります`);
          }
          if ((budget.requireZeroWarnings || options.strict) && (hit!.contractViolationCount ?? 0) > 0) {
            hitErrors.push(`${soundId}: 共有部品の音響契約違反が ${hit!.contractViolationCount} 件あります`);
          }
          slots.push({ kind: "cached", soundId, hit: hit!, errors: hitErrors });
          continue;
        }

        const taskIndex = pendingTasks.length;
        pendingTasks.push({
          kind: "build_unit",
          filePath: item.filePath,
          soundId,
          category,
          outDir,
          stageDir,
          targetLufs,
          truePeakCeiling,
          variations: item.variations,
          pitchJitter: item.pitchJitter,
          ...(item.codecs ? { codecs: item.codecs } : {}),
          overrides: vItem.overrides,
          ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
          cacheKeyHash,
          expectedMotionFingerprints: externalMotionFingerprints,
          ...(budget.maxFileBytes !== undefined ? { maxFileBytes: budget.maxFileBytes } : {}),
          ...(budget.maxLeadingSilenceMs !== undefined ? { maxLeadingSilenceMs: budget.maxLeadingSilenceMs } : {}),
          ...(budget.maxMonoLossDb !== undefined ? { maxMonoLossDb: budget.maxMonoLossDb } : {}),
          requireZeroWarnings: Boolean(budget.requireZeroWarnings || options.strict),
        });
        slots.push({ kind: "pending", soundId, taskIndex });
      }
    }

    const builtResults =
      pendingTasks.length > 0
        ? await runInWorkerPool<BuildUnitResult>(pendingTasks, jobs, async (t) => {
            if (t.kind !== "build_unit") throw new Error("unexpected build task");
            return executeBuildUnit(t);
          })
        : [];

    const stagedRelFiles: string[] = [];
    for (const slot of slots) {
      if (slot.kind === "cached") {
        nextCacheEntries[slot.soundId] = slot.hit;
        exportEntries.push({ ...slot.hit.entry });
        budgetErrors.push(...slot.errors);
        cachedCount++;
      } else {
        const res = builtResults[slot.taskIndex]!;
        if (!res.ok || !res.cacheEntry) {
          if (res.error) console.error(res.error);
          return { code: 1, ...buildMeta };
        }
        if (res.cacheable !== false) {
          nextCacheEntries[slot.soundId] = res.cacheEntry;
        }
        exportEntries.push({ ...res.cacheEntry.entry });
        stagedRelFiles.push(...res.cacheEntry.outputFiles);
        budgetErrors.push(...res.budgetErrors);
        builtCount++;
      }
    }

    const totalOutBytes = exportEntries.reduce((sum, e) => sum + e.totalBytes, 0);
    if (budget.maxTotalBytes !== undefined && totalOutBytes > budget.maxTotalBytes) {
      budgetErrors.push(`合計サイズ ${totalOutBytes} B が上限 ${budget.maxTotalBytes} B を超過`);
    }

    // 予算・警告違反時は前回の有効な生成物・マニフェスト・カタログ・キャッシュを一切破壊せず失敗終了する
    if (budgetErrors.length > 0) {
      for (const msg of budgetErrors) {
        console.error(formatCliError("E_BUDGET", configPath, msg, "尺・ビットレート・コーデック・警告を見直す。"));
      }
      return { code: 1, ...buildMeta };
    }

    // 全ユニット＆予算チェック通過後に初めてステージング成果物を outDir へコミットする
    for (const rel of stagedRelFiles) {
      const srcPath = join(stageDir, rel);
      const dstPath = join(outDir, rel);
      mkdirSync(dirname(dstPath), { recursive: true });
      renameSync(srcPath, dstPath);
    }

    const codegenFileInsideOutDir = plannedCodegenPath ? toRelInsideDir(outDir, plannedCodegenPath) : null;

    const exp = writeEngineExports(exportEntries, {
      format,
      outDir,
      ...(config.godotResPrefix ? { godotResPrefix: config.godotResPrefix } : {}),
      ...(codegenFileInsideOutDir ? { codegenFile: codegenFileInsideOutDir } : {}),
    });
    let codegenPath: string | undefined;
    if (effectiveCodegen) {
      codegenPath = writeCodegenCatalog(exportEntries, effectiveCodegen, outDir, {
        ...(config.godotResPrefix ? { godotResPrefix: config.godotResPrefix } : {}),
        ...(rawCodegenOut !== undefined ? { codegenOut: rawCodegenOut, baseDir: codegenBaseDir } : {}),
      });
    }

    const currentManagedFiles = new Set<string>();
    for (const e of exportEntries) {
      for (const f of e.files) currentManagedFiles.add(f.replaceAll("\\", "/"));
      if (e.godotResource) currentManagedFiles.add(e.godotResource.replaceAll("\\", "/"));
    }
    const manifestRel = toRelInsideDir(outDir, exp.manifestPath);
    if (manifestRel) currentManagedFiles.add(manifestRel);
    for (const f of exp.extraFiles) {
      const rel = toRelInsideDir(outDir, f);
      if (rel) currentManagedFiles.add(rel);
    }
    if (codegenFileInsideOutDir) currentManagedFiles.add(codegenFileInsideOutDir);

    const prunedFiles = shouldPrune ? pruneStaleOutputs(outDir, previousManagedFiles, currentManagedFiles) : [];
    saveBuildCache(cachePath, { version: CACHE_SCHEMA_VERSION, entries: nextCacheEntries });

    const elapsedMs = Math.round(performance.now() - startMs);
    const jobsSuffix = jobs > 1 ? `, jobs=${jobs}` : "";
    console.log(
      `built ${exportEntries.length} sounds (${builtCount} rendered, ${cachedCount} cached, ${(totalOutBytes / 1024).toFixed(1)} KB) -> ${outDir} (${elapsedMs}ms${jobsSuffix})`,
    );
    console.log(`  manifest: ${exp.manifestPath}`);
    for (const f of exp.extraFiles) console.log(`  resource: ${f}`);
    if (codegenPath) console.log(`  codegen:  ${codegenPath}`);
    if (prunedFiles.length > 0) {
      const preview = prunedFiles.length <= 5 ? ` (${prunedFiles.join(", ")})` : "";
      console.log(`  pruned:   ${prunedFiles.length} stale files${preview}`);
    }

    return { code: 0, ...buildMeta };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

export async function runBuild(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "no-cache": { type: "boolean", default: false },
        prune: { type: "boolean" },
        "no-prune": { type: "boolean", default: false },
        "codegen-out": { type: "string" },
        watch: { type: "boolean", default: false },
        strict: { type: "boolean", default: false },
        jobs: { type: "string", short: "j" },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "build",
        `引数が不正です: ${(err as Error).message}`,
        "segraph build [segraph.config.json] [--no-cache] [--prune|--no-prune] [--codegen-out <path>] [--jobs <N|auto>] [--watch] [--strict]",
      ),
    );
    return 1;
  }

  if (parsed.values.prune === true && parsed.values["no-prune"]) {
    console.error(formatCliError("E_ARGS", "build", "--prune と --no-prune は同時に指定できません。"));
    return 1;
  }
  const codegenOutArg = parsed.values["codegen-out"];
  if (codegenOutArg !== undefined && codegenOutArg.trim().length === 0) {
    console.error(formatCliError("E_ARGS", "--codegen-out", "--codegen-out には空でないファイルまたはフォルダのパスを指定してください。"));
    return 1;
  }
  const pruneOverride: boolean | undefined = parsed.values["no-prune"]
    ? false
    : parsed.values.prune === true
      ? true
      : undefined;

  const jobsParsed = parseJobsFlag(parsed.values.jobs);
  if (jobsParsed.error) {
    console.error(formatCliError("E_ARGS", "--jobs", jobsParsed.error));
    return 1;
  }

  const configPath = parsed.positionals[0] ?? "segraph.config.json";
  const opts = {
    noCache: parsed.values["no-cache"],
    strict: parsed.values.strict,
    jobs: jobsParsed.jobs,
    ...(pruneOverride !== undefined ? { pruneOverride } : {}),
    ...(codegenOutArg !== undefined ? { codegenOutOverride: codegenOutArg } : {}),
  };
  const initial = await runBuildOnce(configPath, opts);
  if (!parsed.values.watch) return initial.code;

  const configFull = canonicalizePath(configPath);
  const configDir = dirname(configFull);
  const configBase = basename(configFull);
  let lastConfigText = existsSync(configFull) ? readFileSync(configFull, "utf8") : "";
  let ignoredOutDir = initial.outDir ? canonicalizePath(initial.outDir) : undefined;
  let ignoredCacheDir = initial.cacheDir ? canonicalizePath(initial.cacheDir) : undefined;
  let ignoredCodegenPath = initial.codegenPath ? canonicalizePath(initial.codegenPath) : undefined;

  const isBuildOutputEvent = (dir: string, filename: string | null | undefined): boolean => {
    if (!filename) return false;
    const base = basename(filename);
    if (MANIFEST_FILENAME_SET.has(base) || base.startsWith(".segraph-stage-")) return true;
    // segraph build は .se.json を書き出さないため、outDir が入力ディレクトリと重なっても .se.json 編集を握りつぶさない
    if (base.endsWith(".se.json")) return false;
    const full = canonicalizePath(join(dir, filename));
    if (ignoredCodegenPath && full === ignoredCodegenPath) return true;
    if (ignoredCacheDir && (full === ignoredCacheDir || toRelInsideDir(ignoredCacheDir, full) !== null)) return true;
    if (ignoredOutDir && full !== configFull && toRelInsideDir(ignoredOutDir, full) !== null) return true;
    return false;
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let queued = false;
  const inputWatchers = new Map<string, FSWatcher>();

  const scheduleTrigger = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(trigger, 160);
  };

  const syncInputWatchers = (dirs: ReadonlySet<string>): void => {
    for (const [dir, w] of inputWatchers) {
      if (!dirs.has(dir)) {
        w.close();
        inputWatchers.delete(dir);
      }
    }
    for (const dir of dirs) {
      if (inputWatchers.has(dir) || !existsSync(dir)) continue;
      const w = watch(dir, (_ev, filename) => {
        const name = filename ? String(filename) : null;
        if (!name && running) return;
        if (name && !/\.(se\.json|wav|glb|gltf|bin|motion\.json)$/i.test(name)) return;
        if (isBuildOutputEvent(dir, name)) return;
        scheduleTrigger();
      });
      inputWatchers.set(dir, w);
    }
  };

  const trigger = (): void => {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    console.log("\n[build --watch] 変更を検知 — 再ビルド中...");
    runBuildOnce(configPath, {
      noCache: false,
      strict: opts.strict,
      jobs: opts.jobs,
      ...(opts.pruneOverride !== undefined ? { pruneOverride: opts.pruneOverride } : {}),
      ...(opts.codegenOutOverride !== undefined ? { codegenOutOverride: opts.codegenOutOverride } : {}),
    })
      .then((res) => {
        if (res.outDir) ignoredOutDir = canonicalizePath(res.outDir);
        if (res.cacheDir) ignoredCacheDir = canonicalizePath(res.cacheDir);
        ignoredCodegenPath = res.codegenPath ? canonicalizePath(res.codegenPath) : undefined;
        // 失敗リロード時は既存の監視ディレクトリ（モーション依存先など）を維持し、ファイル修復で自動復帰できるようにする
        if (res.code === 0 && res.watchDirs.size > 0) {
          syncInputWatchers(res.watchDirs);
        } else if (res.watchDirs.size > 0) {
          syncInputWatchers(new Set([...inputWatchers.keys(), ...res.watchDirs]));
        }
      })
      .catch((err) => {
        console.error(formatCliError("E_DSP", configPath, `ビルドエラー: ${(err as Error).message}`));
      })
      .finally(() => {
        running = false;
        if (queued) {
          queued = false;
          trigger();
        }
      });
  };

  const configWatcher = watch(configDir, (_ev, filename) => {
    const name = filename ? String(filename) : null;
    if (name && name !== configBase) return;
    if (!name) {
      try {
        const cur = existsSync(configFull) ? readFileSync(configFull, "utf8") : "";
        if (cur === lastConfigText) return;
        lastConfigText = cur;
      } catch {
        return;
      }
    } else if (existsSync(configFull)) {
      try {
        lastConfigText = readFileSync(configFull, "utf8");
      } catch {
        // 読み取り一時競合は後続ビルドへ委ねる
      }
    }
    scheduleTrigger();
  });
  syncInputWatchers(initial.watchDirs);

  const watchSummary = [configFull, ...initial.watchDirs];
  console.log(`\n[build --watch] 監視中（Ctrl+C で終了）: ${watchSummary.join(", ")}`);

  await new Promise<void>((resolveStop) => {
    const stop = (): void => {
      configWatcher.close();
      for (const w of inputWatchers.values()) w.close();
      inputWatchers.clear();
      if (timer) clearTimeout(timer);
      resolveStop();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
