// segraph sync <config|dir|file> --target wwise|fmod --project <dir> [--out <dir>] [--audio-target <dir>] [--apply] [--resolve-conflicts segraph|middleware] [--dry-run] [--json]
// 所有権宣言＆3 者比較つき Wwise / FMOD 差分同期＆逆引き影響分析＆下流ソフトプルーフ文脈出力（Wave 25）。

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  applyVariationPitch,
  hasActiveNoteSequencer,
  normalizeLoudness,
  renderGraph,
  sha256Bytes,
  validateText,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { encodeGraphOutputs, type AudioCodec } from "../encode";
import { writeEngineExports, type ExportSoundEntry } from "../export";
import { formatCliError, formatIssue } from "../format";
import {
  applyMiddlewareDropInSync,
  defaultSyncStatePath,
  loadSyncBaseline,
  planMiddlewareSync,
  scanFmodProject,
  scanWwiseProject,
  validateOwnershipOverrides,
  type MiddlewareOwnershipPolicy,
  type MiddlewareTarget,
} from "../middleware";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { buildVariationPlans } from "../variants";
import { expandBuildInputs, loadBuildConfig, resolveBuildLoudness } from "./build";
import { collectGraphFiles, inferCategory, stemOf } from "./render";

export async function runSync(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        target: { type: "string" },
        project: { type: "string" },
        out: { type: "string" },
        "audio-target": { type: "string" },
        state: { type: "string" },
        apply: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        "resolve-conflicts": { type: "string" },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "sync",
        `引数が不正です: ${(err as Error).message}`,
        "segraph sync <segraph.config.json|dir> --target wwise|fmod --project <mwDir> [--out <dir>] [--apply] [--json]",
      ),
    );
    return 1;
  }

  const targetRaw = parsed.values.target?.toLowerCase();
  if (targetRaw !== "wwise" && targetRaw !== "fmod") {
    console.error(
      formatCliError("E_ARGS", "--target", '--target には "wwise" または "fmod" を指定してください。', "--target wwise のように指定する。"),
    );
    return 1;
  }
  const target: MiddlewareTarget = targetRaw;

  const projectDir = parsed.values.project;
  if (!projectDir || !existsSync(projectDir)) {
    console.error(
      formatCliError("E_FILE", "--project", `ミドルウェアプロジェクトフォルダ "${projectDir ?? ""}" が見つかりません。`, "--project <WwiseまたはFMODプロジェクトのパス> を指定する。"),
    );
    return 1;
  }
  let projectStat;
  try {
    projectStat = statSync(projectDir);
  } catch {
    projectStat = null;
  }
  if (!projectStat || !projectStat.isDirectory()) {
    console.error(
      formatCliError("E_FILE", "--project", `"${projectDir}" はディレクトリではありません。`, "Wwise / FMOD プロジェクトのルートフォルダを指定する。"),
    );
    return 1;
  }

  const resolveConflictRaw = parsed.values["resolve-conflicts"];
  let resolveConflict: "segraph" | "middleware" | undefined;
  if (resolveConflictRaw !== undefined) {
    if (resolveConflictRaw !== "segraph" && resolveConflictRaw !== "middleware") {
      console.error(
        formatCliError("E_ARGS", "--resolve-conflicts", '--resolve-conflicts は "segraph" または "middleware" を指定してください。'),
      );
      return 1;
    }
    resolveConflict = resolveConflictRaw;
  }

  const inputArg = parsed.positionals[0] ?? "segraph.config.json";
  const outDir = resolve(parsed.values.out ?? join("out", `sync-${target}`));
  mkdirSync(outDir, { recursive: true });

  const entries: ExportSoundEntry[] = [];
  let ownershipOverrides: Partial<MiddlewareOwnershipPolicy> = {};
  let configBaseDir = process.cwd();
  const seenSoundIds = new Map<string, string>();

  // config.json または *.se.json / ディレクトリから対象サウンド群を export モード（monitorOnly バイパス）でビルド
  if (inputArg.endsWith(".json") && !inputArg.endsWith(".se.json")) {
    const loaded = loadBuildConfig(inputArg);
    if (loaded.error || !loaded.config) {
      console.error(loaded.error);
      return 1;
    }
    configBaseDir = loaded.baseDir;
    const rawMw = (loaded.config as unknown as { middleware?: { ownership?: unknown } }).middleware;
    if (rawMw?.ownership !== undefined) {
      const checkedOwner = validateOwnershipOverrides(rawMw.ownership);
      if (checkedOwner.error) {
        console.error(formatCliError("E_ARGS", "middleware.ownership", checkedOwner.error));
        return 1;
      }
      ownershipOverrides = checkedOwner.overrides;
    }

    const expanded = expandBuildInputs(loaded.config, loaded.baseDir);
    if (expanded.error) {
      console.error(expanded.error);
      return 1;
    }
    const { loudnessMap, truePeakCeiling } = resolveBuildLoudness(loaded.config);

    for (const item of expanded.items) {
      const text = readFileSync(item.filePath, "utf8");
      const audioLoader = createFsAudioLoader(item.filePath);
      const partLoader = createFsPartLoader(item.filePath);
      const motionLoader = createFsMotionLoader(item.filePath);
      const initial = validateText(text, { audioLoader, partLoader, motionLoader });
      const errs = initial.issues.filter((i) => i.severity === "error");
      if (errs.length > 0 || !initial.graph) {
        for (const e of errs) console.error(formatIssue(e));
        return 1;
      }
      const baseGraph = initial.graph;
      const category = item.category ?? inferCategory(item.stem, baseGraph.audio.loop);
      const targetLufs = loudnessMap[category] ?? loudnessMap.default ?? -16;

      // build.ts と同一仕様で名前付きバリアントを展開する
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
            return 1;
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
          console.error(formatCliError("E_ARGS", item.filePath, `同じ出力 ID "${soundId}" が重複しています（"${prevSource}" と "${item.filePath}"）。`));
          return 1;
        }
        seenSoundIds.set(soundId, item.filePath);

        const plans = buildVariationPlans(baseGraph, vItem.overrides, item.variations, item.pitchJitter);
        const relFiles: string[] = [];
        let totalBytes = 0;
        let lastLufs = targetLufs;
        let lastTp = truePeakCeiling;
        let finalDuration = vItem.durationOverride ?? baseGraph.audio.duration;
        const hashParts: string[] = [];

        for (const plan of plans) {
          const hasOv = Object.keys(plan.overrides).length > 0;
          const compiled =
            hasOv || vItem.durationOverride !== undefined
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
          if (!compiled.graph) return 1;
          const g = compiled.graph;
          finalDuration = g.audio.duration;
          const rendered = renderGraph(g, { audioLoader, renderMode: "export" });
          let buf: StereoBuffer = rendered.buffer;
          if (Math.abs(plan.pitchJitterSt) >= 1e-4) {
            buf = applyVariationPitch(buf, plan.pitchJitterSt, g.audio.loop);
          }
          buf = normalizeLoudness(buf, g.audio, targetLufs, truePeakCeiling).buffer;
          const st = analyzeAudio(buf, buf, g.audio, { tonalGraph: hasActiveNoteSequencer(g) });
          lastLufs = st.summary.lufs;
          lastTp = st.summary.truePeakDbtp;

          const codecs: AudioCodec[] = item.codecs && item.codecs.length > 0 ? item.codecs : ["wav"];
          const encoded = await encodeGraphOutputs(buf, g.audio, g.outputs, codecs, {
            wavOptions: {
              ...(g.audio.loop ? { loop: { startSample: 0, endSample: Math.max(0, g.audio.numSamples - 1) } } : {}),
              ...(rendered.markers.length > 0 ? { cues: rendered.markers } : {}),
            },
            verifyWav: true,
          });
          for (const enc of encoded) {
            const rel = `${soundId}${plan.suffix}${enc.ext}`;
            writeFileSync(join(outDir, rel), enc.bytes);
            relFiles.push(rel);
            totalBytes += enc.bytes.length;
            hashParts.push(`${rel}:${sha256Bytes(enc.bytes)}`);
          }
        }

        entries.push({
          id: soundId,
          category,
          files: relFiles,
          loop: baseGraph.audio.loop,
          duration: finalDuration,
          lufs: lastLufs,
          truePeakDbtp: lastTp,
          totalBytes,
          contentSha256: sha256Bytes(new TextEncoder().encode(hashParts.join("|"))),
        });
      }
    }
  } else {
    const collected = collectGraphFiles([inputArg]);
    if (collected.error) {
      console.error(collected.error);
      return 1;
    }
    configBaseDir = dirname(resolve(collected.files[0]!));
    for (const filePath of collected.files) {
      const text = readFileSync(filePath, "utf8");
      const audioLoader = createFsAudioLoader(filePath);
      const partLoader = createFsPartLoader(filePath);
      const motionLoader = createFsMotionLoader(filePath);
      const compiled = validateText(text, { audioLoader, partLoader, motionLoader });
      const errs = compiled.issues.filter((i) => i.severity === "error");
      if (errs.length > 0 || !compiled.graph) {
        for (const e of errs) console.error(formatIssue(e));
        return 1;
      }
      const g = compiled.graph;
      const stem = stemOf(filePath);
      const rendered = renderGraph(g, { audioLoader, renderMode: "export" });
      const st = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, g.audio, { tonalGraph: hasActiveNoteSequencer(g) });
      const encoded = await encodeGraphOutputs(rendered.buffer, g.audio, g.outputs, ["wav"], {
        wavOptions: {
          ...(g.audio.loop ? { loop: { startSample: 0, endSample: Math.max(0, g.audio.numSamples - 1) } } : {}),
          ...(rendered.markers.length > 0 ? { cues: rendered.markers } : {}),
        },
        verifyWav: true,
      });
      const relFiles: string[] = [];
      let totalBytes = 0;
      const hashParts: string[] = [];
      for (const enc of encoded) {
        const rel = `${stem}${enc.ext}`;
        writeFileSync(join(outDir, rel), enc.bytes);
        relFiles.push(rel);
        totalBytes += enc.bytes.length;
        hashParts.push(`${rel}:${sha256Bytes(enc.bytes)}`);
      }
      entries.push({
        id: stem,
        category: inferCategory(stem, g.audio.loop),
        files: relFiles,
        loop: g.audio.loop,
        duration: g.audio.duration,
        lufs: st.summary.lufs,
        truePeakDbtp: st.summary.truePeakDbtp,
        totalBytes,
        contentSha256: sha256Bytes(new TextEncoder().encode(hashParts.join("|"))),
      });
    }
  }

  // ミドルウェアプロジェクトを読み取り専用で走査して 3 者比較同期計画を作成
  const observed = target === "wwise" ? scanWwiseProject(projectDir) : scanFmodProject(projectDir);
  const statePath = parsed.values.state
    ? resolve(parsed.values.state)
    : defaultSyncStatePath(configBaseDir, target, projectDir);
  const baselineRes = loadSyncBaseline(statePath, target, observed.projectId);
  if (baselineRes.status === "corrupt") {
    console.error(formatCliError("E_FILE", statePath, baselineRes.error, "破損したベースラインファイルを修復または明示削除してから再実行する。"));
    return 1;
  }
  const baseline = baselineRes.status === "ok" ? baselineRes.state : null;

  const defaultAudioTarget =
    target === "wwise"
      ? join(resolve(projectDir), "Originals", "SFX", "segraph")
      : join(resolve(projectDir), "Assets", "segraph");
  const targetAudioDir = parsed.values["audio-target"] ? resolve(parsed.values["audio-target"]) : defaultAudioTarget;
  const plan = planMiddlewareSync(entries, observed, baseline, ownershipOverrides, {
    ...(parsed.values["audio-target"] || parsed.values.apply ? { targetAudioDir } : {}),
  });

  // 公式取り込み用成果物（WAAPI JSON / TSV または FMOD JS スクリプト）と下流ソフトプルーフ文脈を書き出す
  const expSummary = writeEngineExports(entries, { format: target, outDir });
  const contextPath = join(outDir, "downstream-context.json");
  writeFileSync(contextPath, `${JSON.stringify(plan.downstreamContext, null, 2)}\n`, "utf8");
  const planPath = join(outDir, "sync-plan.json");
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");

  let applyResult: { ok: boolean; copiedFiles: string[]; skippedConflicts: string[]; error?: string } | undefined;
  const shouldApply = parsed.values.apply && !parsed.values["dry-run"];
  if (shouldApply) {
    applyResult = applyMiddlewareDropInSync(
      plan,
      entries,
      observed,
      outDir,
      targetAudioDir,
      statePath,
      resolveConflict,
      baseline,
    );
  }

  if (parsed.values.json) {
    console.log(
      JSON.stringify(
        {
          target,
          outDir,
          statePath,
          manifestPath: expSummary.manifestPath,
          extraFiles: expSummary.extraFiles,
          downstreamContextPath: contextPath,
          planPath,
          plan,
          ...(applyResult ? { apply: applyResult } : {}),
        },
        null,
        2,
      ),
    );
    return applyResult && !applyResult.ok ? 1 : 0;
  }

  console.log(`Middleware Sync Preview (${target.toUpperCase()}) -> ${outDir}`);
  console.log(`  参照解析カバレッジ: ${plan.referenceCoverage} (走査ファイル ${observed.scannedFiles} 件)`);
  console.log(
    `  新規: ${plan.summary.createCount} / 更新: ${plan.summary.updateCount} / 変更なし: ${plan.summary.unchangedCount} / 競合: ${plan.summary.conflictCount} / 参照中孤児(削除保護): ${plan.summary.orphanReferencedCount}`,
  );
  console.log(
    `  影響イベント数: ${plan.summary.totalImpactedEvents} / 保護された手動設定: ${plan.summary.totalPreservedManualFields} 件`,
  );
  console.log(`  下流ソフトプルーフ文脈: ${contextPath}`);
  console.log(`  公式インポート成果物: ${expSummary.extraFiles.join(", ")}`);
  console.log("");

  for (const item of plan.items) {
    const tag = item.action.toUpperCase().padEnd(19);
    const evInfo = item.impactedEvents.length > 0 ? ` events=[${item.impactedEvents.join(", ")}]` : "";
    const keepInfo = item.preservedManualFields.length > 0 ? ` keep=[${item.preservedManualFields.join(", ")}]` : "";
    console.log(`  [${tag}] ${item.soundId}${evInfo}${keepInfo}`);
    for (const c of item.conflicts) {
      console.log(`      CONFLICT (${c.field}): ${c.message}`);
    }
    if (item.note) {
      console.log(`      ${item.note}`);
    }
  }

  if (applyResult) {
    console.log("");
    if (applyResult.ok) {
      console.log(`apply完了: ${applyResult.copiedFiles.length} 件の音声をドロップイン反映し、ベースラインを更新しました。`);
    } else {
      console.error(formatCliError("E_CONFLICT", "sync --apply", applyResult.error ?? "競合により中断しました。"));
      return 1;
    }
  }

  return 0;
}
