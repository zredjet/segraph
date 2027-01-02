// segraph audit <file|dir|segraph.config.json>... [--min-score <n>] [--max-file-kb <kb>]
//   [--max-lead-ms <ms>] [--max-mono-loss <db>] [--max-variant-lufs-diff <db>] [--no-normalize]
//   [--variant <name>]... [--all-variants] [--strict] [--json]
// プロジェクト全体の SE 品質・予算・ラウドネス一貫性・ループシーム・再生耐性を一括監査する（Phase 4 / Wave 23）。

import { existsSync, readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  applyVariationPitch,
  encodeWav,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  normalizeLoudness,
  renderGraph,
  validateText,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { encodeGraphOutputs, type AudioCodec } from "../encode";
import { formatCliError } from "../format";
import { buildVariationPlans, parseVariantFlags, resolveVariantsForGraph } from "../variants";
import { expandBuildInputs, loadBuildConfig, resolveBuildLoudness, type BuildBudgetConfig } from "./build";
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
  readonly rawLufs?: number;
  readonly targetLufs?: number;
  readonly appliedGainDb?: number;
  readonly truePeakDbtp: number;
  readonly leadingSilenceMs: number;
  readonly monoLossDb: number;
  readonly phoneLossDb: number;
  readonly wavBytes: number;
  readonly outputBytes?: number;
  readonly warnings: string[];
  readonly warningDetails: AuditWarningDetail[];
  readonly violations: string[];
}

interface AuditTarget {
  readonly filePath: string;
  readonly configKey?: string;
  readonly categoryOverride?: string;
  readonly loudnessMap?: Readonly<Record<string, number>>;
  readonly truePeakCeiling?: number;
  readonly codecs?: readonly AudioCodec[];
  readonly variations: number;
  readonly pitchJitter: number;
  readonly configVariants?: readonly string[] | "all";
  readonly configBudget?: BuildBudgetConfig;
  readonly fromConfig: boolean;
}

function isBuildConfigFilePath(pos: string): boolean {
  if (pos.endsWith("config.json")) return true;
  if (!pos.endsWith(".json") || pos.endsWith(".se.json")) return false;
  try {
    if (!existsSync(pos) || !statSync(pos).isFile()) return false;
    const parsed = JSON.parse(readFileSync(pos, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const rec = parsed as Record<string, unknown>;
    return typeof rec.outDir === "string" && Array.isArray(rec.inputs);
  } catch {
    return false;
  }
}

function parseNonNegNumberOption(raw: string | undefined, flag: string): { value?: number; error?: string } {
  if (raw === undefined) return {};
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return { error: formatCliError("E_ARGS", flag, `${flag} は 0 以上の数値で指定してください（実際: "${raw}"）。`) };
  }
  return { value: n };
}

export async function runAudit(argv: string[]): Promise<number> {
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
        "no-normalize": { type: "boolean", default: false },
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
        "segraph audit <file|dir|segraph.config.json>... [--min-score 75] [--max-lead-ms 5] [--max-mono-loss 3] [--max-variant-lufs-diff 3.0] [--no-normalize] [--all-variants] [--variant <name>] [--strict] [--json]",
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
  const hasCliVariantSelection = allGraphVariants || parsedVariants.variants.length > 0;
  const noNormalize = parsed.values["no-normalize"];

  const minScoreParsed = parseNonNegNumberOption(parsed.values["min-score"], "--min-score");
  if (minScoreParsed.error) {
    console.error(minScoreParsed.error);
    return 1;
  }
  const minScore = minScoreParsed.value;
  if (minScore !== undefined && minScore > 100) {
    console.error(formatCliError("E_ARGS", "--min-score", "--min-score は 0〜100 の数値で指定してください。"));
    return 1;
  }

  const maxFileKbParsed = parseNonNegNumberOption(parsed.values["max-file-kb"], "--max-file-kb");
  if (maxFileKbParsed.error) {
    console.error(maxFileKbParsed.error);
    return 1;
  }
  const cliMaxFileBytes = maxFileKbParsed.value !== undefined ? maxFileKbParsed.value * 1024 : undefined;

  const maxLeadParsed = parseNonNegNumberOption(parsed.values["max-lead-ms"], "--max-lead-ms");
  if (maxLeadParsed.error) {
    console.error(maxLeadParsed.error);
    return 1;
  }
  const cliMaxLeadMs = maxLeadParsed.value;

  const maxMonoParsed = parseNonNegNumberOption(parsed.values["max-mono-loss"], "--max-mono-loss");
  if (maxMonoParsed.error) {
    console.error(maxMonoParsed.error);
    return 1;
  }
  const cliMaxMonoLoss = maxMonoParsed.value;

  const maxVariantLufsDiff =
    parsed.values["max-variant-lufs-diff"] !== undefined ? Number(parsed.values["max-variant-lufs-diff"]) : undefined;
  if (maxVariantLufsDiff !== undefined && (!Number.isFinite(maxVariantLufsDiff) || maxVariantLufsDiff <= 0)) {
    console.error(formatCliError("E_ARGS", "--max-variant-lufs-diff", "--max-variant-lufs-diff は正の数値（dB）で指定してください。"));
    return 1;
  }
  const cliStrict = parsed.values.strict;

  // segraph.config.json が渡された場合は inputs（category / variations / pitchJitter / variants / codec）・loudness・budget を設定ごとに独立保持する
  const targets: AuditTarget[] = [];
  const plainPaths: string[] = [];
  let usedConfigNormalization = false;
  const categoryTargetLufs = new Map<string, number>();
  const configTotals = new Map<string, { label: string; maxTotalBytes?: number; totalBytes: number }>();

  for (const pos of parsed.positionals) {
    if (isBuildConfigFilePath(pos)) {
      const cfg = loadBuildConfig(pos);
      if (cfg.error || !cfg.config) {
        console.error(cfg.error);
        return 1;
      }
      const config = cfg.config;
      const expanded = expandBuildInputs(config, cfg.baseDir);
      if (expanded.error) {
        console.error(expanded.error);
        return 1;
      }
      if (expanded.items.length === 0) {
        console.error(formatCliError("E_FILE", pos, `設定ファイル "${pos}" の inputs に *.se.json が 1 件も見つかりません。`));
        return 1;
      }
      const { loudnessMap, truePeakCeiling } = resolveBuildLoudness(config);
      if (!noNormalize) usedConfigNormalization = true;
      configTotals.set(pos, {
        label: pos,
        ...(config.budget?.maxTotalBytes !== undefined ? { maxTotalBytes: config.budget.maxTotalBytes } : {}),
        totalBytes: 0,
      });
      for (const item of expanded.items) {
        targets.push({
          filePath: item.filePath,
          configKey: pos,
          ...(item.category !== undefined ? { categoryOverride: item.category } : {}),
          loudnessMap,
          truePeakCeiling,
          ...(item.codecs !== undefined ? { codecs: item.codecs } : {}),
          variations: item.variations,
          pitchJitter: item.pitchJitter,
          ...(item.variants !== undefined ? { configVariants: item.variants } : {}),
          ...(config.budget ? { configBudget: config.budget } : {}),
          fromConfig: true,
        });
      }
    } else {
      plainPaths.push(pos);
    }
  }

  if (plainPaths.length > 0) {
    const collected = collectGraphFiles(plainPaths);
    if (collected.error) {
      console.error(collected.error);
      return 1;
    }
    for (const filePath of collected.files) {
      targets.push({ filePath, variations: 1, pitchJitter: 0.45, fromConfig: false });
    }
  }

  const entries: AuditEntry[] = [];
  let hasFailure = false;
  const seenConfigSoundIds = new Map<string, Map<string, string>>();

  for (const target of targets) {
    const { filePath } = target;
    const baseId = stemOf(filePath);
    const text = readFileSync(filePath, "utf8");
    const audioLoader = createFsAudioLoader(filePath);
    const useConfigAllVariants = !hasCliVariantSelection && target.configVariants === "all";
    const useConfigNamedVariants =
      !hasCliVariantSelection && Array.isArray(target.configVariants) && target.configVariants.length > 0
        ? target.configVariants.map((name) => ({ name, inlineOverrides: {} as Record<string, string> }))
        : [];
    const hasVariantFilter = hasCliVariantSelection || useConfigAllVariants || useConfigNamedVariants.length > 0;
    const partLoader = createFsPartLoader(filePath);
    const motionLoader = createFsMotionLoader(filePath);
    const initial = validateText(text, { audioLoader, partLoader, motionLoader, ...(hasVariantFilter ? { skipVariantCheck: true } : {}) });
    const initErrors = initial.issues.filter((i) => i.severity === "error");
    const initWarnings = initial.issues.filter((i) => i.severity === "warning");

    if (initErrors.length > 0 || !initial.graph) {
      hasFailure = true;
      entries.push({
        file: filePath,
        id: baseId,
        category: target.categoryOverride ?? "unknown",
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
      hasCliVariantSelection ? parsedVariants.variants : useConfigNamedVariants,
      hasCliVariantSelection ? allGraphVariants : useConfigAllVariants,
    );
    if (resolvedVars.error) {
      hasFailure = true;
      entries.push({
        file: filePath,
        id: baseId,
        category: target.categoryOverride ?? "unknown",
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

    const effectiveMaxFileBytes = cliMaxFileBytes ?? target.configBudget?.maxFileBytes;
    const effectiveMaxLeadMs = cliMaxLeadMs ?? target.configBudget?.maxLeadingSilenceMs ?? 5.0;
    const effectiveMaxMonoLoss = cliMaxMonoLoss ?? target.configBudget?.maxMonoLossDb ?? 3.0;
    const effectiveRequireZeroWarnings = cliStrict || Boolean(target.configBudget?.requireZeroWarnings);
    const needEncodedSizes =
      target.fromConfig &&
      (effectiveMaxFileBytes !== undefined || target.configBudget?.maxTotalBytes !== undefined);

    for (const vItem of resolvedVars.items) {
      const id = vItem.name ? `${baseId}-${vItem.name}` : baseId;
      if (target.configKey) {
        let seenMap = seenConfigSoundIds.get(target.configKey);
        if (!seenMap) {
          seenMap = new Map<string, string>();
          seenConfigSoundIds.set(target.configKey, seenMap);
        }
        const dupPrev = seenMap.get(id);
        if (dupPrev !== undefined) {
          hasFailure = true;
          entries.push({
            file: filePath,
            id,
            ...(vItem.name ? { variant: vItem.name } : {}),
            category: target.categoryOverride ?? "unknown",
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
            violations: [`出力 ID "${id}" が重複しています（"${dupPrev}" と "${filePath}"）`],
          });
          continue;
        }
        seenMap.set(id, filePath);
      }

      const plans = target.fromConfig
        ? buildVariationPlans(initial.graph, vItem.overrides, target.variations, target.pitchJitter)
        : [{ suffix: "", overrides: vItem.overrides, pitchJitterSt: 0 }];

      let firstErrorViolations: string[] | null = null;
      let firstErrorWarnings: AuditWarningDetail[] = [];
      let category = target.categoryOverride ?? inferCategory(baseId, initial.graph.audio.loop);
      let finalLufs = -120;
      let rawLufs: number | undefined;
      let targetLufs: number | undefined;
      let appliedGainDb: number | undefined;
      let finalTp = -120;
      let worstLeadingSilenceMs = 0;
      let worstMonoLossDb = 0;
      let worstPhoneLossDb = 0;
      let worstScore = 100;
      let worstGrade = "S";
      let totalWavBytes = 0;
      let totalOutputBytes = 0;
      let anyEncoded = false;
      let isLoop = initial.graph.audio.loop;
      const fileBudgetViolations: string[] = [];
      const mergedWarningDetails: AuditWarningDetail[] = [];
      const seenWarningKey = new Set<string>();

      const pushWarning = (w: AuditWarningDetail): void => {
        const key = `${w.source}:${w.code}:${w.path ?? ""}:${w.message}`;
        if (!seenWarningKey.has(key)) {
          seenWarningKey.add(key);
          mergedWarningDetails.push(w);
        }
      };

      for (const plan of plans) {
        const hasOv = Object.keys(plan.overrides).length > 0;
        const compiled = hasOv || vItem.durationOverride !== undefined
          ? validateText(text, {
              ...(hasOv ? { overrides: plan.overrides } : {}),
              ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
              audioLoader,
              partLoader,
              motionLoader,
              skipParamRangeCheck: true,
              skipVariantCheck: true,
            })
          : initial;
        const valErrors = compiled.issues.filter((i) => i.severity === "error");
        const valWarnings = compiled.issues.filter((i) => i.severity === "warning");

        if (valErrors.length > 0 || !compiled.graph) {
          firstErrorWarnings = valWarnings.map((w) => ({
            code: w.code,
            source: "validate" as const,
            ...(w.path ? { path: w.path } : {}),
            message: w.message,
            ...(w.hint ? { hint: w.hint } : {}),
          }));
          firstErrorViolations = valErrors.map((e) => `${e.code}${e.path ? ` (${e.path})` : ""}: ${e.message}`);
          break;
        }

        for (const w of valWarnings) {
          pushWarning({
            code: w.code,
            source: "validate" as const,
            ...(w.path ? { path: w.path } : {}),
            message: w.message,
            ...(w.hint ? { hint: w.hint } : {}),
          });
        }

        const graph = compiled.graph;
        isLoop = graph.audio.loop;
        category = target.categoryOverride ?? inferCategory(baseId, graph.audio.loop);
        const rendered = renderGraph(graph, { audioLoader, renderMode: "export" });
        let buf: StereoBuffer = rendered.buffer;
        let stereo: StereoBuffer = rendered.stereoBeforeMono;
        if (Math.abs(plan.pitchJitterSt) >= 1e-4) {
          buf = applyVariationPitch(buf, plan.pitchJitterSt, graph.audio.loop);
          stereo = applyVariationPitch(stereo, plan.pitchJitterSt, graph.audio.loop);
        }

        if (target.fromConfig && !noNormalize && target.loudnessMap) {
          targetLufs = target.loudnessMap[category] ?? target.loudnessMap.default ?? -15;
          categoryTargetLufs.set(category, targetLufs);
          const tpCeil = target.truePeakCeiling ?? -1.0;
          const norm = normalizeLoudness(buf, graph.audio, targetLufs, tpCeil);
          const sameRef = stereo === buf;
          buf = norm.buffer;
          stereo = sameRef ? norm.buffer : normalizeLoudness(stereo, graph.audio, targetLufs, tpCeil).buffer;
          rawLufs = norm.beforeLufs;
          appliedGainDb = norm.appliedGainDb;
        }

        const stats = analyzeAudio(buf, stereo, graph.audio, {
          tonalGraph: hasActiveNoteSequencer(graph),
        });
        const evalScore = evaluateAudioScore(stats);
        const wavBytes = encodeWav(buf, graph.audio.sampleRate, graph.audio.channels, 16).length;
        totalWavBytes += wavBytes;

        finalLufs = stats.summary.lufs;
        finalTp = stats.summary.truePeakDbtp;
        worstLeadingSilenceMs = Math.max(worstLeadingSilenceMs, stats.summary.leadingSilenceMs);
        worstMonoLossDb = Math.max(worstMonoLossDb, stats.summary.monoLossDb);
        worstPhoneLossDb = Math.max(worstPhoneLossDb, stats.summary.phoneLossDb);
        if (evalScore.score <= worstScore) {
          worstScore = evalScore.score;
          worstGrade = evalScore.grade;
        }
        for (const w of stats.warnings) {
          pushWarning({
            code: w.code,
            source: "audio" as const,
            message: plan.suffix ? `[${id}${plan.suffix}] ${w.message}` : w.message,
            ...(w.hint ? { hint: w.hint } : {}),
          });
        }

        if (needEncodedSizes) {
          const encoded = await encodeGraphOutputs(
            buf,
            graph.audio,
            graph.outputs,
            target.codecs ? [...target.codecs] : undefined,
          );
          anyEncoded = true;
          for (const enc of encoded) {
            totalOutputBytes += enc.bytes.length;
            if (effectiveMaxFileBytes !== undefined && enc.bytes.length > effectiveMaxFileBytes) {
              fileBudgetViolations.push(
                `${id}${plan.suffix}${enc.ext}: ${enc.codec.toUpperCase()}サイズ ${(enc.bytes.length / 1024).toFixed(1)}KB > ${(effectiveMaxFileBytes / 1024).toFixed(1)}KB`,
              );
            }
          }
        } else if (effectiveMaxFileBytes !== undefined && wavBytes > effectiveMaxFileBytes) {
          fileBudgetViolations.push(
            `WAVサイズ ${(wavBytes / 1024).toFixed(1)}KB > ${(effectiveMaxFileBytes / 1024).toFixed(1)}KB`,
          );
        }
      }

      if (firstErrorViolations !== null) {
        hasFailure = true;
        entries.push({
          file: filePath,
          id,
          ...(vItem.name ? { variant: vItem.name } : {}),
          category,
          ok: false,
          score: 0,
          grade: "D",
          lufs: -120,
          truePeakDbtp: -120,
          leadingSilenceMs: 0,
          monoLossDb: 0,
          phoneLossDb: 0,
          wavBytes: 0,
          warnings: firstErrorWarnings.map((w) => w.code),
          warningDetails: firstErrorWarnings,
          violations: firstErrorViolations,
        });
        continue;
      }

      if (target.configKey) {
        const tracker = configTotals.get(target.configKey);
        if (tracker) {
          tracker.totalBytes += anyEncoded ? totalOutputBytes : totalWavBytes;
        }
      }

      const violations: string[] = [];
      if (effectiveRequireZeroWarnings && mergedWarningDetails.length > 0) {
        const summaryTags = mergedWarningDetails.map((w) => (w.path ? `${w.code}(${w.path})` : w.code));
        violations.push(`警告 ${mergedWarningDetails.length} 件 (${summaryTags.join(", ")})`);
      }
      if (minScore !== undefined && worstScore < minScore) {
        violations.push(`スコア ${worstScore} < 基準 ${minScore}`);
      }
      if (!isLoop && worstLeadingSilenceMs > effectiveMaxLeadMs) {
        violations.push(`先頭無音 ${worstLeadingSilenceMs}ms > ${effectiveMaxLeadMs}ms`);
      }
      if (worstMonoLossDb > effectiveMaxMonoLoss) {
        violations.push(`Mono低下 ${worstMonoLossDb}dB > ${effectiveMaxMonoLoss}dB`);
      }
      violations.push(...fileBudgetViolations);

      const ok = violations.length === 0;
      if (!ok) hasFailure = true;
      entries.push({
        file: filePath,
        id,
        ...(vItem.name ? { variant: vItem.name } : {}),
        category,
        ok,
        score: worstScore,
        grade: worstGrade,
        lufs: finalLufs,
        ...(rawLufs !== undefined ? { rawLufs } : {}),
        ...(targetLufs !== undefined ? { targetLufs } : {}),
        ...(appliedGainDb !== undefined ? { appliedGainDb } : {}),
        truePeakDbtp: finalTp,
        leadingSilenceMs: worstLeadingSilenceMs,
        monoLossDb: worstMonoLossDb,
        phoneLossDb: worstPhoneLossDb,
        wavBytes: totalWavBytes,
        ...(anyEncoded ? { outputBytes: totalOutputBytes } : {}),
        warnings: mergedWarningDetails.map((w) => w.code),
        warningDetails: mergedWarningDetails,
        violations,
      });
    }
  }

  const budgetViolations: string[] = [];
  for (const tracker of configTotals.values()) {
    if (tracker.maxTotalBytes !== undefined && tracker.totalBytes > tracker.maxTotalBytes) {
      hasFailure = true;
      budgetViolations.push(
        `${tracker.label}: 合計サイズ ${(tracker.totalBytes / 1024).toFixed(1)}KB > 上限 ${(tracker.maxTotalBytes / 1024).toFixed(1)}KB`,
      );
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
  const categoryLufsSpread: Record<
    string,
    { count: number; min: number; max: number; spreadDb: number; targetLufs?: number }
  > = {};
  for (const [cat, vals] of byCat) {
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const tLufs = categoryTargetLufs.get(cat);
    categoryLufsSpread[cat] = {
      count: vals.length,
      min: Math.round(min * 10) / 10,
      max: Math.round(max * 10) / 10,
      spreadDb: Math.round((max - min) * 10) / 10,
      ...(tLufs !== undefined ? { targetLufs: tLufs } : {}),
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
          normalized: usedConfigNormalization,
          total: entries.length,
          passed: entries.filter((e) => e.ok).length,
          failed: entries.filter((e) => !e.ok).length,
          categoryLufsSpread,
          variantLufsSpread,
          variantSpreadViolations,
          budgetViolations,
          entries,
        },
        null,
        2,
      ),
    );
    return hasFailure ? 1 : 0;
  }

  const showOutputCol = entries.some((e) => e.outputBytes !== undefined);
  const sizeHeader = showOutputCol ? "OUT(KB)" : "WAV(KB)";
  console.log(`status  id                       cat        score   LUFS    Lead    Mono   Phone   ${sizeHeader}  notes`);
  for (const e of entries) {
    const st = e.ok ? "OK  " : "FAIL";
    const idCol = e.id.slice(0, 24).padEnd(24);
    const catCol = e.category.slice(0, 9).padEnd(9);
    const warnTags = e.warningDetails.map((w) => (w.path ? `${w.code}(${w.path})` : w.code));
    const note = e.violations.length > 0 ? e.violations.join(" / ") : warnTags.length > 0 ? warnTags.join(", ") : "-";
    const bytesToShow = showOutputCol && e.outputBytes !== undefined ? e.outputBytes : e.wavBytes;
    console.log(
      `${st}    ${idCol} ${catCol} ${String(e.score).padStart(3)}(${e.grade})  ${e.lufs.toFixed(1).padStart(6)}  ${e.leadingSilenceMs.toFixed(1).padStart(5)}ms  ${e.monoLossDb.toFixed(1).padStart(4)}dB  ${e.phoneLossDb.toFixed(1).padStart(5)}dB  ${(bytesToShow / 1024).toFixed(1).padStart(7)}  ${note}`,
    );
  }
  const detailEntries = entries.filter((e) => e.warningDetails.length > 0 || e.violations.length > 0);
  if (detailEntries.length > 0 || budgetViolations.length > 0) {
    console.log("\n警告・違反詳細:");
    for (const e of detailEntries) {
      for (const w of e.warningDetails) {
        const loc = w.path ? ` ${w.path}` : "";
        console.log(`  [${e.id}] warning ${w.code}${loc}: ${w.message}`);
        if (w.hint) console.log(`    修正方法: ${w.hint}`);
      }
      for (const v of e.violations) {
        // 既に warningDetails として個別表示した警告件数サマリーだけは重複省略し、予算・スコア等の違反は常に表示する
        if (e.warningDetails.length > 0 && v.startsWith("警告 ") && v.includes(" 件 (")) continue;
        console.log(`  [${e.id}] violation: ${v}`);
      }
    }
    for (const bv of budgetViolations) {
      console.log(`  [budget] violation: ${bv}`);
    }
  }
  console.log(`\nカテゴリ別 LUFS 分布${usedConfigNormalization ? "（loudness 正規化後）" : ""}:`);
  for (const [cat, info] of Object.entries(categoryLufsSpread)) {
    const targetTag = info.targetLufs !== undefined ? ` [目標 ${info.targetLufs.toFixed(1)} LUFS]` : "";
    console.log(`  ${cat.padEnd(10)} ${info.count}件  ${info.min} 〜 ${info.max} LUFS (差 ${info.spreadDb}dB)${targetTag}`);
  }
  if (Object.keys(variantLufsSpread).length > 0) {
    console.log("\nクロスバリアント LUFS ばらつき:");
    for (const [f, info] of Object.entries(variantLufsSpread)) {
      const flag = !info.ok ? "FAIL" : info.warning ? "WARN" : "OK  ";
      console.log(`  ${flag} ${f} (${info.count}種) ${info.min} 〜 ${info.max} LUFS (差 ${info.spreadDb}dB)`);
    }
  }
  const passed = entries.filter((e) => e.ok).length;
  const extraParts: string[] = [];
  if (variantSpreadViolations.length > 0) extraParts.push(`バリアント LUFS 乖離違反 ${variantSpreadViolations.length} 件`);
  if (budgetViolations.length > 0) extraParts.push(`予算違反 ${budgetViolations.length} 件`);
  const extraSuffix = extraParts.length > 0 ? `（${extraParts.join(" / ")}）` : "";
  console.log(`\n監査結果: 合格 ${passed}/${entries.length} 件${extraSuffix}`);
  return hasFailure ? 1 : 0;
}
