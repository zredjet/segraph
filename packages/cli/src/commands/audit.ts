// segraph audit <file|dir|segraph.config.json>... [--min-score <n>] [--max-file-kb <kb>]
//   [--max-lead-ms <ms>] [--max-mono-loss <db>] [--variant <name>]... [--all-variants] [--strict] [--json]
// プロジェクト全体の SE 品質・予算・ラウドネス一貫性・ループシーム・再生耐性を一括監査する（Phase 4）。

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  encodeWav,
  evaluateAudioScore,
  renderGraph,
  validateText,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError } from "../format";
import { parseVariantFlags, resolveVariantsForGraph } from "../variants";
import { loadBuildConfig } from "./build";
import { collectGraphFiles, inferCategory, stemOf } from "./render";

export interface AuditWarningDetail {
  readonly code: string;
  readonly source: "validate" | "audio";
  readonly path?: string;
  readonly message: string;
  readonly hint?: string;
}

export interface AuditEntry {
  readonly file: string;
  readonly id: string;
  readonly variant?: string;
  readonly category: string;
  readonly ok: boolean;
  readonly score: number;
  readonly grade: string;
  readonly lufs: number;
  readonly truePeakDbtp: number;
  readonly leadingSilenceMs: number;
  readonly monoLossDb: number;
  readonly phoneLossDb: number;
  readonly wavBytes: number;
  readonly warnings: string[];
  readonly warningDetails: AuditWarningDetail[];
  readonly violations: string[];
}

export function runAudit(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "min-score": { type: "string" },
        "max-file-kb": { type: "string" },
        "max-lead-ms": { type: "string" },
        "max-mono-loss": { type: "string" },
        "max-variant-lufs-diff": { type: "string" },
        variant: { type: "string", multiple: true, default: [] },
        "all-variants": { type: "boolean", default: false },
        strict: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "audit",
        `引数が不正です: ${(err as Error).message}`,
        "segraph audit <file|dir|segraph.config.json>... [--min-score 75] [--max-lead-ms 5] [--max-mono-loss 3] [--max-variant-lufs-diff 3.0] [--all-variants] [--variant <name>] [--strict] [--json]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(formatCliError("E_ARGS", "audit", "監査するグラフ・フォルダ・または segraph.config.json を指定してください。", "segraph audit samples/ --strict"));
    return 1;
  }

  const parsedVariants = parseVariantFlags(parsed.values.variant);
  if (parsedVariants.error) {
    console.error(formatCliError("E_ARGS", "--variant", parsedVariants.error));
    return 1;
  }
  const allGraphVariants = parsed.values["all-variants"];

  let minScore = parsed.values["min-score"] !== undefined ? Number(parsed.values["min-score"]) : undefined;
  let maxFileBytes = parsed.values["max-file-kb"] !== undefined ? Number(parsed.values["max-file-kb"]) * 1024 : undefined;
  let maxLeadMs = parsed.values["max-lead-ms"] !== undefined ? Number(parsed.values["max-lead-ms"]) : 5.0;
  let maxMonoLoss = parsed.values["max-mono-loss"] !== undefined ? Number(parsed.values["max-mono-loss"]) : 3.0;
  const maxVariantLufsDiff =
    parsed.values["max-variant-lufs-diff"] !== undefined ? Number(parsed.values["max-variant-lufs-diff"]) : undefined;
  if (maxVariantLufsDiff !== undefined && (!Number.isFinite(maxVariantLufsDiff) || maxVariantLufsDiff <= 0)) {
    console.error(formatCliError("E_ARGS", "--max-variant-lufs-diff", "--max-variant-lufs-diff は正の数値（dB）で指定してください。"));
    return 1;
  }
  let requireZeroWarnings = parsed.values.strict;

  // segraph.config.json が渡された場合は inputs と budget を引き継ぐ
  const inputPaths: string[] = [];
  for (const pos of parsed.positionals) {
    if (pos.endsWith("config.json")) {
      const cfg = loadBuildConfig(pos);
      if (cfg.error || !cfg.config) {
        console.error(cfg.error);
        return 1;
      }
      if (cfg.config.budget?.maxFileBytes !== undefined && maxFileBytes === undefined) {
        maxFileBytes = cfg.config.budget.maxFileBytes;
      }
      if (cfg.config.budget?.maxLeadingSilenceMs !== undefined && parsed.values["max-lead-ms"] === undefined) {
        maxLeadMs = cfg.config.budget.maxLeadingSilenceMs;
      }
      if (cfg.config.budget?.maxMonoLossDb !== undefined && parsed.values["max-mono-loss"] === undefined) {
        maxMonoLoss = cfg.config.budget.maxMonoLossDb;
      }
      if (cfg.config.budget?.requireZeroWarnings) {
        requireZeroWarnings = true;
      }
      for (const raw of cfg.config.inputs) {
        const p = typeof raw === "string" ? raw : raw.path;
        inputPaths.push(p.startsWith("/") ? p : `${cfg.baseDir}/${p}`);
      }
    } else {
      inputPaths.push(pos);
    }
  }

  const collected = collectGraphFiles(inputPaths);
  if (collected.error) {
    console.error(collected.error);
    return 1;
  }

  const entries: AuditEntry[] = [];
  let hasFailure = false;

  for (const filePath of collected.files) {
    const baseId = stemOf(filePath);
    const text = readFileSync(filePath, "utf8");
    const audioLoader = createFsAudioLoader(filePath);
    const hasVariantFilter = allGraphVariants || parsedVariants.variants.length > 0;
    const initial = validateText(text, { audioLoader, ...(hasVariantFilter ? { skipVariantCheck: true } : {}) });
    const initErrors = initial.issues.filter((i) => i.severity === "error");
    const initWarnings = initial.issues.filter((i) => i.severity === "warning");

    if (initErrors.length > 0 || !initial.graph) {
      hasFailure = true;
      entries.push({
        file: filePath,
        id: baseId,
        category: "unknown",
        ok: false,
        score: 0,
        grade: "D",
        lufs: -120,
        truePeakDbtp: -120,
        leadingSilenceMs: 0,
        monoLossDb: 0,
        phoneLossDb: 0,
        wavBytes: 0,
        warnings: initWarnings.map((w) => w.code),
        warningDetails: initWarnings.map((w) => ({
          code: w.code,
          source: "validate" as const,
          ...(w.path ? { path: w.path } : {}),
          message: w.message,
          ...(w.hint ? { hint: w.hint } : {}),
        })),
        violations: initErrors.map((e) => `${e.code}${e.path ? ` (${e.path})` : ""}: ${e.message}`),
      });
      continue;
    }

    const resolvedVars = resolveVariantsForGraph(
      initial.graph,
      {},
      parsedVariants.variants,
      allGraphVariants,
    );
    if (resolvedVars.error) {
      hasFailure = true;
      entries.push({
        file: filePath,
        id: baseId,
        category: "unknown",
        ok: false,
        score: 0,
        grade: "D",
        lufs: -120,
        truePeakDbtp: -120,
        leadingSilenceMs: 0,
        monoLossDb: 0,
        phoneLossDb: 0,
        wavBytes: 0,
        warnings: [],
        warningDetails: [],
        violations: [resolvedVars.error],
      });
      continue;
    }

    for (const vItem of resolvedVars.items) {
      const id = vItem.name ? `${baseId}-${vItem.name}` : baseId;
      const hasOv = Object.keys(vItem.overrides).length > 0;
      const compiled = hasOv || vItem.durationOverride !== undefined
        ? validateText(text, {
            ...(hasOv ? { overrides: vItem.overrides } : {}),
            ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
            audioLoader,
            skipParamRangeCheck: true,
            skipVariantCheck: true,
          })
        : initial;
      const valErrors = compiled.issues.filter((i) => i.severity === "error");
      const valWarnings = compiled.issues.filter((i) => i.severity === "warning");

      if (valErrors.length > 0 || !compiled.graph) {
        hasFailure = true;
        entries.push({
          file: filePath,
          id,
          ...(vItem.name ? { variant: vItem.name } : {}),
          category: "unknown",
          ok: false,
          score: 0,
          grade: "D",
          lufs: -120,
          truePeakDbtp: -120,
          leadingSilenceMs: 0,
          monoLossDb: 0,
          phoneLossDb: 0,
          wavBytes: 0,
          warnings: valWarnings.map((w) => w.code),
          warningDetails: valWarnings.map((w) => ({
            code: w.code,
            source: "validate" as const,
            ...(w.path ? { path: w.path } : {}),
            message: w.message,
            ...(w.hint ? { hint: w.hint } : {}),
          })),
          violations: valErrors.map((e) => `${e.code}${e.path ? ` (${e.path})` : ""}: ${e.message}`),
        });
        continue;
      }

      const graph = compiled.graph;
      const rendered = renderGraph(graph, { audioLoader });
      const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, graph.audio);
      const evalScore = evaluateAudioScore(stats);
      const wavBytes = encodeWav(rendered.buffer, graph.audio.sampleRate, graph.audio.channels, 16).length;

      const warningDetails: AuditWarningDetail[] = [
        ...valWarnings.map((w) => ({
          code: w.code,
          source: "validate" as const,
          ...(w.path ? { path: w.path } : {}),
          message: w.message,
          ...(w.hint ? { hint: w.hint } : {}),
        })),
        ...stats.warnings.map((w) => ({
          code: w.code,
          source: "audio" as const,
          message: w.message,
          ...(w.hint ? { hint: w.hint } : {}),
        })),
      ];

      const violations: string[] = [];
      if (requireZeroWarnings && warningDetails.length > 0) {
        const summaryTags = warningDetails.map((w) => (w.path ? `${w.code}(${w.path})` : w.code));
        violations.push(`警告 ${warningDetails.length} 件 (${summaryTags.join(", ")})`);
      }
      if (minScore !== undefined && evalScore.score < minScore) {
        violations.push(`スコア ${evalScore.score} < 基準 ${minScore}`);
      }
      if (!graph.audio.loop && stats.summary.leadingSilenceMs > maxLeadMs) {
        violations.push(`先頭無音 ${stats.summary.leadingSilenceMs}ms > ${maxLeadMs}ms`);
      }
      if (stats.summary.monoLossDb > maxMonoLoss) {
        violations.push(`Mono低下 ${stats.summary.monoLossDb}dB > ${maxMonoLoss}dB`);
      }
      if (maxFileBytes !== undefined && wavBytes > maxFileBytes) {
        violations.push(`WAVサイズ ${(wavBytes / 1024).toFixed(1)}KB > ${(maxFileBytes / 1024).toFixed(1)}KB`);
      }

      const ok = violations.length === 0;
      if (!ok) hasFailure = true;
      entries.push({
        file: filePath,
        id,
        ...(vItem.name ? { variant: vItem.name } : {}),
        category: inferCategory(id, graph.audio.loop),
        ok,
        score: evalScore.score,
        grade: evalScore.grade,
        lufs: stats.summary.lufs,
        truePeakDbtp: stats.summary.truePeakDbtp,
        leadingSilenceMs: stats.summary.leadingSilenceMs,
        monoLossDb: stats.summary.monoLossDb,
        phoneLossDb: stats.summary.phoneLossDb,
        wavBytes,
        warnings: warningDetails.map((w) => w.code),
        warningDetails,
        violations,
      });
    }
  }

  // カテゴリ別 LUFS ばらつきレポート
  const byCat = new Map<string, number[]>();
  for (const e of entries) {
    if (e.lufs > -70) {
      const list = byCat.get(e.category) ?? [];
      list.push(e.lufs);
      byCat.set(e.category, list);
    }
  }
  const categoryLufsSpread: Record<string, { count: number; min: number; max: number; spreadDb: number }> = {};
  for (const [cat, vals] of byCat) {
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    categoryLufsSpread[cat] = {
      count: vals.length,
      min: Math.round(min * 10) / 10,
      max: Math.round(max * 10) / 10,
      spreadDb: Math.round((max - min) * 10) / 10,
    };
  }

  // 単一グラフ内のクロスバリアント LUFS 乖離チェック（Wave 21）
  const byFile = new Map<string, AuditEntry[]>();
  for (const e of entries) {
    const list = byFile.get(e.file) ?? [];
    list.push(e);
    byFile.set(e.file, list);
  }
  const variantLufsSpread: Record<
    string,
    { count: number; min: number; max: number; spreadDb: number; ok: boolean; warning?: string }
  > = {};
  const variantSpreadViolations: string[] = [];
  for (const [f, list] of byFile) {
    if (list.length < 2) continue;
    const vals = list.map((e) => e.lufs).filter((v) => v > -70);
    if (vals.length < 2) continue;
    const min = Math.round(Math.min(...vals) * 10) / 10;
    const max = Math.round(Math.max(...vals) * 10) / 10;
    const spreadDb = Math.round((max - min) * 10) / 10;
    const exceeded = maxVariantLufsDiff !== undefined && spreadDb > maxVariantLufsDiff;
    const advisoryThreshold = maxVariantLufsDiff ?? 3.0;
    const warnMsg =
      spreadDb > advisoryThreshold
        ? `W_VARIANT_LUFS_SPREAD: ${f} のバリアント間ラウドネス差が ${spreadDb.toFixed(1)} LUFS（${min} 〜 ${max} LUFS、基準 <= ${advisoryThreshold.toFixed(1)} LUFS）`
        : undefined;
    if (exceeded) {
      hasFailure = true;
      variantSpreadViolations.push(warnMsg!);
    }
    variantLufsSpread[f] = {
      count: vals.length,
      min,
      max,
      spreadDb,
      ok: !exceeded,
      ...(warnMsg ? { warning: warnMsg } : {}),
    };
  }

  if (parsed.values.json) {
    console.log(
      JSON.stringify(
        {
          ok: !hasFailure,
          total: entries.length,
          passed: entries.filter((e) => e.ok).length,
          failed: entries.filter((e) => !e.ok).length,
          categoryLufsSpread,
          variantLufsSpread,
          variantSpreadViolations,
          entries,
        },
        null,
        2,
      ),
    );
    return hasFailure ? 1 : 0;
  }

  console.log("status  id                       cat        score   LUFS    Lead    Mono   Phone   WAV(KB)  notes");
  for (const e of entries) {
    const st = e.ok ? "OK  " : "FAIL";
    const idCol = e.id.slice(0, 24).padEnd(24);
    const catCol = e.category.slice(0, 9).padEnd(9);
    const warnTags = e.warningDetails.map((w) => (w.path ? `${w.code}(${w.path})` : w.code));
    const note = e.violations.length > 0 ? e.violations.join(" / ") : warnTags.length > 0 ? warnTags.join(", ") : "-";
    console.log(
      `${st}    ${idCol} ${catCol} ${String(e.score).padStart(3)}(${e.grade})  ${e.lufs.toFixed(1).padStart(6)}  ${e.leadingSilenceMs.toFixed(1).padStart(5)}ms  ${e.monoLossDb.toFixed(1).padStart(4)}dB  ${e.phoneLossDb.toFixed(1).padStart(5)}dB  ${(e.wavBytes / 1024).toFixed(1).padStart(7)}  ${note}`,
    );
  }
  const detailEntries = entries.filter((e) => e.warningDetails.length > 0 || e.violations.length > 0);
  if (detailEntries.length > 0) {
    console.log("\n警告・違反詳細:");
    for (const e of detailEntries) {
      for (const w of e.warningDetails) {
        const loc = w.path ? ` ${w.path}` : "";
        console.log(`  [${e.id}] warning ${w.code}${loc}: ${w.message}`);
        if (w.hint) console.log(`    直し方: ${w.hint}`);
      }
      if (e.warningDetails.length === 0) {
        for (const v of e.violations) {
          console.log(`  [${e.id}] violation: ${v}`);
        }
      }
    }
  }
  console.log("\nカテゴリ別 LUFS 分布:");
  for (const [cat, info] of Object.entries(categoryLufsSpread)) {
    console.log(`  ${cat.padEnd(10)} ${info.count}件  ${info.min} 〜 ${info.max} LUFS (差 ${info.spreadDb}dB)`);
  }
  if (Object.keys(variantLufsSpread).length > 0) {
    console.log("\nクロスバリアント LUFS ばらつき:");
    for (const [f, info] of Object.entries(variantLufsSpread)) {
      const flag = !info.ok ? "FAIL" : info.warning ? "WARN" : "OK  ";
      console.log(`  ${flag} ${f} (${info.count}種) ${info.min} 〜 ${info.max} LUFS (差 ${info.spreadDb}dB)`);
    }
  }
  const passed = entries.filter((e) => e.ok).length;
  console.log(`\n監査結果: 合格 ${passed}/${entries.length} 件${variantSpreadViolations.length > 0 ? `（バリアント LUFS 乖離違反 ${variantSpreadViolations.length} 件）` : ""}`);
  return hasFailure ? 1 : 0;
}
