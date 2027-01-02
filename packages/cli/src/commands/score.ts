// segraph score <file|dir>... [--min-score <0-100>] [--variant <name>]... [--all-variants] [--jobs <N|auto>] [--json]
// 音響品質を 5 軸 0〜100 点（S/A/B/C/D）で定量採点し、CI 品質ゲートにも使える（Phase 4 / Wave 9 並列対応）。

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  renderGraph,
  validateText,
  type AudioQualityBreakdown,
  type AudioQualityGrade,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { parseJobsFlag, runInWorkerPool } from "../parallel";
import { createFsPartLoader } from "../partLoader";
import { parseVariantFlags, resolveVariantsForGraph } from "../variants";
import { collectGraphFiles } from "./render";

export interface ScoreReportEntry {
  readonly file: string;
  readonly variant?: string;
  readonly ok: boolean;
  readonly score: number;
  readonly grade: AudioQualityGrade;
  readonly breakdown: AudioQualityBreakdown;
  readonly lufs: number;
  readonly truePeakDbtp: number;
  readonly monoLossDb: number;
  readonly warnings: string[];
  readonly suggestions: string[];
  readonly error?: string;
  readonly errorIssues?: string[];
}

export interface ScoreFileOptions {
  readonly minScore?: number;
  readonly allVariants?: boolean;
  readonly variants?: readonly string[];
}

function makeErrorScoreEntry(filePath: string, message: string, errorIssues?: string[], variant?: string): ScoreReportEntry {
  return {
    file: filePath,
    ...(variant !== undefined ? { variant } : {}),
    ok: false,
    score: 0,
    grade: "D",
    breakdown: { dynamics: 0, headroom: 0, timbre: 0, resilience: 0, envelope: 0 },
    lufs: -120,
    truePeakDbtp: -120,
    monoLossDb: 0,
    warnings: [],
    suggestions: [],
    error: message,
    ...(errorIssues ? { errorIssues } : {}),
  };
}

export function scoreFileEntries(filePath: string, options: ScoreFileOptions = {}): ScoreReportEntry[] {
  const text = readFileSync(filePath, "utf8");
  const audioLoader = createFsAudioLoader(filePath);
  const partLoader = createFsPartLoader(filePath);
  const motionLoader = createFsMotionLoader(filePath);
  const hasVariantFilter = Boolean(options.allVariants) || (options.variants !== undefined && options.variants.length > 0);
  const initial = validateText(text, { audioLoader, partLoader, motionLoader, ...(hasVariantFilter ? { skipVariantCheck: true } : {}) });
  const errors = initial.issues.filter((i) => i.severity === "error");
  if (errors.length > 0 || !initial.graph) {
    return [makeErrorScoreEntry(filePath, errors[0]?.message ?? "検証エラー", errors.map((e) => formatIssue(e)))];
  }

  const parsedVars = parseVariantFlags(options.variants ?? []);
  if (parsedVars.error) {
    return [makeErrorScoreEntry(filePath, parsedVars.error)];
  }
  const resolved = resolveVariantsForGraph(
    initial.graph,
    {},
    parsedVars.variants,
    Boolean(options.allVariants),
  );
  if (resolved.error) {
    return [makeErrorScoreEntry(filePath, resolved.error)];
  }

  const entries: ScoreReportEntry[] = [];
  for (const vItem of resolved.items) {
    const hasOv = Object.keys(vItem.overrides).length > 0;
    const compiled = hasOv || vItem.durationOverride !== undefined
      ? validateText(text, {
          ...(hasOv ? { overrides: vItem.overrides } : {}),
          ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
          audioLoader,
          partLoader,
          motionLoader,
          skipParamRangeCheck: true,
          skipVariantCheck: true,
        })
      : initial;
    const vErrors = compiled.issues.filter((i) => i.severity === "error");
    if (vErrors.length > 0 || !compiled.graph) {
      entries.push(
        makeErrorScoreEntry(
          filePath,
          vErrors[0]?.message ?? "検証エラー",
          vErrors.map((e) => formatIssue(e)),
          vItem.name ?? undefined,
        ),
      );
      continue;
    }

    const graph = compiled.graph;
    const rendered = renderGraph(graph, { audioLoader });
    const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, graph.audio, {
      tonalGraph: hasActiveNoteSequencer(graph),
    });
    const evalRes = evaluateAudioScore(stats);
    const passed = options.minScore === undefined || evalRes.score >= options.minScore;
    entries.push({
      file: filePath,
      ...(vItem.name ? { variant: vItem.name } : {}),
      ok: passed,
      ...evalRes,
      lufs: stats.summary.lufs,
      truePeakDbtp: stats.summary.truePeakDbtp,
      monoLossDb: stats.summary.monoLossDb,
    });
  }
  return entries;
}

export function scoreSingleFile(filePath: string, minScore?: number): ScoreReportEntry {
  return scoreFileEntries(filePath, minScore !== undefined ? { minScore } : {})[0]!;
}

export async function runScore(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "min-score": { type: "string" },
        variant: { type: "string", multiple: true, default: [] },
        "all-variants": { type: "boolean", default: false },
        jobs: { type: "string", short: "j" },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "score",
        `引数が不正です: ${(err as Error).message}`,
        "segraph score <file|dir>... [--min-score 80] [--all-variants] [--variant <name>] [--jobs auto] [--json]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(formatCliError("E_ARGS", "score", "採点するグラフファイルまたはフォルダを指定してください。", "segraph score samples/"));
    return 1;
  }

  const parsedVariants = parseVariantFlags(parsed.values.variant);
  if (parsedVariants.error) {
    console.error(formatCliError("E_ARGS", "--variant", parsedVariants.error));
    return 1;
  }
  const allVariants = parsed.values["all-variants"];
  const rawVariantFlags = parsed.values.variant;

  const collected = collectGraphFiles(parsed.positionals);
  if (collected.error) {
    console.error(collected.error);
    return 1;
  }

  let minScore: number | undefined;
  if (parsed.values["min-score"] !== undefined) {
    const n = Number(parsed.values["min-score"]);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      console.error(formatCliError("E_ARGS", "--min-score", `--min-score は 0〜100 の数値で指定します。`));
      return 1;
    }
    minScore = n;
  }

  const jobsParsed = parseJobsFlag(parsed.values.jobs);
  if (jobsParsed.error) {
    console.error(formatCliError("E_ARGS", "--jobs", jobsParsed.error));
    return 1;
  }

  const asJson = parsed.values.json;
  const tasks = collected.files.map((filePath) => ({
    kind: "score" as const,
    filePath,
    ...(minScore !== undefined ? { minScore } : {}),
    ...(allVariants ? { allVariants: true } : {}),
    ...(rawVariantFlags.length > 0 ? { variants: rawVariantFlags } : {}),
  }));
  const nestedReports = await runInWorkerPool<ScoreReportEntry[]>(tasks, jobsParsed.jobs, async (task) => {
    if (task.kind !== "score") throw new Error("unexpected task");
    return scoreFileEntries(task.filePath, {
      ...(task.minScore !== undefined ? { minScore: task.minScore } : {}),
      ...(task.allVariants ? { allVariants: true } : {}),
      ...(task.variants ? { variants: task.variants } : {}),
    });
  });
  const reports = nestedReports.flat();

  let failed = false;
  for (const r of reports) {
    if (!r.ok) failed = true;
    if (!asJson && r.errorIssues) {
      for (const msg of r.errorIssues) console.error(msg);
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ ok: !failed, minScore: minScore ?? null, jobs: jobsParsed.jobs, results: reports }, null, 2));
    return failed ? 1 : 0;
  }

  console.log("file                                     score  grade  dyn head timb resl env   LUFS    TP      warnings");
  for (const r of reports) {
    const displayFile = r.variant ? `${r.file} [${r.variant}]` : r.file;
    const name = displayFile.length > 40 ? `...${displayFile.slice(-37)}` : displayFile.padEnd(40);
    const b = r.breakdown;
    const warnStr = r.error ? `ERR: ${r.error}` : r.warnings.length > 0 ? r.warnings.join(",") : "-";
    console.log(
      `${name} ${String(r.score).padStart(5)}    ${r.grade}    ${String(b.dynamics).padStart(3)}  ${String(b.headroom).padStart(3)}  ${String(b.timbre).padStart(3)}  ${String(b.resilience).padStart(3)}  ${String(b.envelope).padStart(3)}  ${r.lufs.toFixed(1).padStart(6)} ${r.truePeakDbtp.toFixed(1).padStart(6)}  ${warnStr}`,
    );
    for (const s of r.suggestions) {
      console.log(`    hint: ${s}`);
    }
  }
  const avg = reports.length > 0 ? Math.round(reports.reduce((a, r) => a + r.score, 0) / reports.length) : 0;
  console.log(`\n平均スコア: ${avg}/100 (${reports.length} 件${minScore !== undefined ? `, 基準 >= ${minScore}` : ""}${jobsParsed.jobs > 1 ? `, jobs=${jobsParsed.jobs}` : ""})`);
  return failed ? 1 : 0;
}
