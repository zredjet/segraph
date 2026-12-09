// segraph build [segraph.config.json] [--no-cache] [--watch] [--strict]
// プロジェクト一括ビルド：カテゴリ別 LUFS 統一・SHA-256 キャッシュ・予算ガード・エンジン書き出し・型付きカタログ生成（Phase 4）。

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  applyVariationPitch,
  normalizeLoudness,
  renderGraph,
  validateText,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { cacheHitValid, computeBuildHash, loadBuildCache, saveBuildCache, type BuildCacheEntry } from "../cache";
import { writeCodegenCatalog, type CodegenTarget } from "../codegen";
import { encodeGraphOutputs, type AudioCodec } from "../encode";
import { writeEngineExports, type ExportFormat, type ExportSoundEntry } from "../export";
import { formatCliError, formatIssue } from "../format";
import { parseJobsFlag, runInWorkerPool, type ParallelBuildUnitTask } from "../parallel";
import { buildVariationPlans } from "../variants";
import { inferCategory, stemOf } from "./render";

export interface BuildUnitResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly soundId: string;
  readonly cacheEntry?: BuildCacheEntry;
  readonly budgetErrors: readonly string[];
}

export async function executeBuildUnit(task: ParallelBuildUnitTask): Promise<BuildUnitResult> {
  const text = readFileSync(task.filePath, "utf8");
  const audioLoader = createFsAudioLoader(task.filePath);
  const initial = validateText(text, { audioLoader });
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
    const rendered = renderGraph(graph, { audioLoader });
    let buf: StereoBuffer = rendered.buffer;
    let stereo: StereoBuffer = rendered.stereoBeforeMono;
    if (Math.abs(plan.pitchJitterSt) >= 1e-4) {
      buf = applyVariationPitch(buf, plan.pitchJitterSt, graph.audio.loop);
      stereo = applyVariationPitch(stereo, plan.pitchJitterSt, graph.audio.loop);
    }

    const norm = normalizeLoudness(buf, graph.audio, task.targetLufs, task.truePeakCeiling);
    buf = norm.buffer;
    stereo = normalizeLoudness(stereo, graph.audio, task.targetLufs, task.truePeakCeiling).buffer;

    const stats = analyzeAudio(buf, stereo, graph.audio);
    finalLufs = stats.summary.lufs;
    finalTp = stats.summary.truePeakDbtp;
    maxWarnCount = Math.max(maxWarnCount, stats.warnings.length);
    maxLeadingSil = Math.max(maxLeadingSil, stats.summary.leadingSilenceMs);
    maxMonoLoss = Math.max(maxMonoLoss, stats.summary.monoLossDb);

    const encoded = await encodeGraphOutputs(buf, graph.audio, graph.outputs, task.codecs ? [...task.codecs] : undefined);
    for (const enc of encoded) {
      const rel = `${task.soundId}${plan.suffix}${enc.ext}`;
      const full = join(task.outDir, rel);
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
  return {
    ok: true,
    soundId: task.soundId,
    cacheEntry: {
      keyHash: task.cacheKeyHash,
      entry,
      outputFiles: relFiles,
      warningCount: maxWarnCount,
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
  readonly godotResPrefix?: string;
  readonly cacheDir?: string;
  readonly loudness?: Readonly<Record<string, number>> & { readonly truePeakCeiling?: number };
  readonly budget?: BuildBudgetConfig;
  readonly inputs: readonly (string | BuildInputConfig)[];
}

const DEFAULT_LOUDNESS: Readonly<Record<string, number>> = {
  ui: -16,
  combat: -14,
  explosion: -12,
  ambience: -22,
  foley: -18,
  default: -15,
};

function normalizeCodecs(raw?: AudioCodec | readonly AudioCodec[]): AudioCodec[] | undefined {
  if (!raw) return undefined;
  return Array.isArray(raw) ? [...raw] : [raw as AudioCodec];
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
  if (typeof obj.outDir !== "string" || obj.outDir.length === 0) {
    return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:outDir`, '"outDir"（出力フォルダ）が必須です。') };
  }
  if (!Array.isArray(obj.inputs) || obj.inputs.length === 0) {
    return { baseDir: dirname(full), error: formatCliError("E_STRUCTURE", `${configPath}:inputs`, '"inputs"（1 件以上のグラフまたはフォルダ配列）が必須です。') };
  }
  return { config: obj as SegraphBuildConfig, baseDir: dirname(full) };
}

interface ResolvedBuildItem {
  readonly filePath: string;
  readonly stem: string;
  readonly category?: string;
  readonly variations: number;
  readonly pitchJitter: number;
  readonly codecs?: AudioCodec[];
  readonly variants?: readonly string[] | "all";
}

function expandBuildInputs(config: SegraphBuildConfig, baseDir: string): { items: ResolvedBuildItem[]; watchDirs: Set<string>; error?: string } {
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

async function runBuildOnce(
  configPath: string,
  options: { noCache: boolean; strict: boolean; jobs?: number },
): Promise<{ code: number; watchDirs: Set<string> }> {
  const startMs = performance.now();
  const loaded = loadBuildConfig(configPath);
  if (loaded.error || !loaded.config) {
    console.error(loaded.error);
    return { code: 1, watchDirs: new Set() };
  }
  const { config, baseDir } = loaded;
  const expanded = expandBuildInputs(config, baseDir);
  if (expanded.error) {
    console.error(expanded.error);
    return { code: 1, watchDirs: expanded.watchDirs };
  }

  const outDir = resolve(baseDir, config.outDir);
  mkdirSync(outDir, { recursive: true });
  const cachePath = resolve(baseDir, config.cacheDir ?? ".segraph-cache", "manifest.json");
  const cache = options.noCache ? { version: 1, entries: {} as Record<string, BuildCacheEntry> } : loadBuildCache(cachePath);
  const nextCacheEntries: Record<string, BuildCacheEntry> = {};

  const loudnessMap: Record<string, number> = { ...DEFAULT_LOUDNESS, ...(config.loudness ?? {}) };
  const truePeakCeiling = config.loudness?.truePeakCeiling ?? -1.0;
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

  for (const item of expanded.items) {
    const text = readFileSync(item.filePath, "utf8");
    const audioLoader = createFsAudioLoader(item.filePath);
    const initial = validateText(text, { audioLoader });
    const errors = initial.issues.filter((i) => i.severity === "error");
    if (errors.length > 0 || !initial.graph) {
      for (const e of errors) console.error(formatIssue(e));
      return { code: 1, watchDirs: expanded.watchDirs };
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
          return { code: 1, watchDirs: expanded.watchDirs };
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
        targetLufs,
        truePeakCeiling,
        variations: item.variations,
        pitchJitter: item.pitchJitter,
        ...(item.codecs ? { codecs: item.codecs } : {}),
        overrides: vItem.overrides,
        ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
        cacheKeyHash,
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
        return { code: 1, watchDirs: expanded.watchDirs };
      }
      nextCacheEntries[slot.soundId] = res.cacheEntry;
      exportEntries.push({ ...res.cacheEntry.entry });
      budgetErrors.push(...res.budgetErrors);
      builtCount++;
    }
  }

  const totalOutBytes = exportEntries.reduce((sum, e) => sum + e.totalBytes, 0);
  if (budget.maxTotalBytes !== undefined && totalOutBytes > budget.maxTotalBytes) {
    budgetErrors.push(`合計サイズ ${totalOutBytes} B が上限 ${budget.maxTotalBytes} B を超過`);
  }

  const exp = writeEngineExports(exportEntries, {
    format,
    outDir,
    ...(config.godotResPrefix ? { godotResPrefix: config.godotResPrefix } : {}),
  });
  let codegenPath: string | undefined;
  if (config.codegen) {
    codegenPath = writeCodegenCatalog(exportEntries, config.codegen, outDir, config.godotResPrefix);
  }
  saveBuildCache(cachePath, { version: 1, entries: nextCacheEntries });

  const elapsedMs = Math.round(performance.now() - startMs);
  const jobsSuffix = jobs > 1 ? `, jobs=${jobs}` : "";
  console.log(
    `built ${exportEntries.length} sounds (${builtCount} rendered, ${cachedCount} cached, ${(totalOutBytes / 1024).toFixed(1)} KB) -> ${outDir} (${elapsedMs}ms${jobsSuffix})`,
  );
  console.log(`  manifest: ${exp.manifestPath}`);
  for (const f of exp.extraFiles) console.log(`  resource: ${f}`);
  if (codegenPath) console.log(`  codegen:  ${codegenPath}`);

  if (budgetErrors.length > 0) {
    for (const msg of budgetErrors) {
      console.error(formatCliError("E_BUDGET", configPath, msg, "尺・ビットレート・コーデック・警告を見直す。"));
    }
    return { code: 1, watchDirs: expanded.watchDirs };
  }

  return { code: 0, watchDirs: expanded.watchDirs };
}

export async function runBuild(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "no-cache": { type: "boolean", default: false },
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
        "segraph build [segraph.config.json] [--no-cache] [--jobs <N|auto>] [--watch] [--strict]",
      ),
    );
    return 1;
  }

  const jobsParsed = parseJobsFlag(parsed.values.jobs);
  if (jobsParsed.error) {
    console.error(formatCliError("E_ARGS", "--jobs", jobsParsed.error));
    return 1;
  }

  const configPath = parsed.positionals[0] ?? "segraph.config.json";
  const opts = { noCache: parsed.values["no-cache"], strict: parsed.values.strict, jobs: jobsParsed.jobs };
  const initial = await runBuildOnce(configPath, opts);
  if (!parsed.values.watch) return initial.code;

  const watchTargets = new Set<string>([dirname(resolve(configPath)), ...initial.watchDirs]);
  console.log(`\n[build --watch] 監視中（Ctrl+C で終了）: ${[...watchTargets].join(", ")}`);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let queued = false;

  const trigger = (): void => {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    console.log("\n[build --watch] 変更を検知 — 再ビルド中...");
    runBuildOnce(configPath, { noCache: false, strict: opts.strict, jobs: opts.jobs })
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

  const watchers = [...watchTargets].map((dir) =>
    watch(dir, (_ev, filename) => {
      if (
        filename &&
        !String(filename).endsWith(".se.json") &&
        !String(filename).endsWith(".wav") &&
        !String(filename).endsWith(".json")
      ) {
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(trigger, 160);
    }),
  );

  await new Promise<void>((resolveStop) => {
    const stop = (): void => {
      for (const w of watchers) w.close();
      if (timer) clearTimeout(timer);
      resolveStop();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
