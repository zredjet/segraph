// segraph compare <file|dir>... [--all-variants] [--variant <name>]... [--zoom <start:end>] [--out <dir|file.png>] [--json]
// 複数バリアントまたは複数 SE の WAVE + 対数 SPEC + LTAS 帯域比＋主要指標を 1 枚の縦並び PNG へ統合比較する。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DspRenderError,
  analyzeAudio,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  renderCompareSheetRgba,
  renderGraph,
  validateText,
  type AudioStats,
  type CompareSheetEntry,
  type SheetZoomRange,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader, loadWavFileDirect } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { encodePng } from "../png";
import { parseVariantFlags, resolveVariantsForGraph } from "../variants";
import { collectGraphFiles, parseZoomFlag, stemOf } from "./render";

export interface CompareSummaryItem {
  readonly file: string;
  readonly label: string;
  readonly variant?: string;
  readonly durationMs: number;
  readonly activeDurationMs: number;
  readonly lufs: number;
  readonly peakDb: number;
  readonly truePeakDbtp: number;
  readonly crestDb: number;
  readonly centroidHz: number;
  readonly monoLossDb: number;
  readonly phoneLossDb: number;
  readonly score: number;
  readonly grade: string;
  readonly warnings: string[];
}

export function runCompare(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        variant: { type: "string", multiple: true, default: [] },
        "all-variants": { type: "boolean", default: false },
        loop: { type: "boolean", default: false },
        zoom: { type: "string" },
        out: { type: "string" },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "compare",
        `引数が不正です: ${(err as Error).message}`,
        "segraph compare <file|dir>... [--all-variants] [--variant <name>] [--loop] [--zoom 0:0.25] [--out <dir|file.png>] [--json]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(
      formatCliError(
        "E_ARGS",
        "compare",
        "比較するグラフファイル（*.se.json）、フォルダ、または WAV ファイルを指定してください。",
        "segraph compare examples/filter-dispersion.se.json --all-variants",
      ),
    );
    return 1;
  }

  const parsedVariants = parseVariantFlags(parsed.values.variant);
  if (parsedVariants.error) {
    console.error(formatCliError("E_ARGS", "--variant", parsedVariants.error));
    return 1;
  }

  let zoomRange: SheetZoomRange | undefined;
  if (parsed.values.zoom !== undefined) {
    const zp = parseZoomFlag(parsed.values.zoom);
    if (zp.error) {
      console.error(formatCliError("E_ARGS", "--zoom", zp.error, "--zoom 0:0.25 のように指定する。"));
      return 1;
    }
    zoomRange = zp.zoom;
  }

  const targetFiles: string[] = [];
  for (const pos of parsed.positionals) {
    if (pos.toLowerCase().endsWith(".wav")) {
      targetFiles.push(pos);
    } else {
      const col = collectGraphFiles([pos]);
      if (col.error) {
        console.error(col.error);
        return 1;
      }
      targetFiles.push(...col.files);
    }
  }

  // 単一グラフ指定で --variant 無指定なら自動で --all-variants 展開する（variants が定義されていれば全件比較）
  const autoAllVariants =
    parsed.values["all-variants"] ||
    (targetFiles.length === 1 && !targetFiles[0]!.toLowerCase().endsWith(".wav") && parsedVariants.variants.length === 0);

  const entries: CompareSheetEntry[] = [];
  const summaryItems: CompareSummaryItem[] = [];

  const forceLoopWav = parsed.values.loop;

  for (const filePath of targetFiles) {
    if (filePath.toLowerCase().endsWith(".wav")) {
      const loaded = loadWavFileDirect(filePath);
      if (!loaded.ok) {
        console.error(formatCliError("E_AUDIO_FILE", filePath, loaded.error));
        return 1;
      }
      const a = loaded.audio;
      const buf: StereoBuffer = { length: a.length, left: a.left, right: a.right };
      const stats: AudioStats = analyzeAudio(buf, buf, {
        duration: a.duration,
        sampleRate: a.sampleRate,
        channels: a.channels === 1 ? 1 : 2,
        loop: forceLoopWav,
        numSamples: a.length,
      });
      const score = evaluateAudioScore(stats);
      const label = basename(filePath);
      entries.push({ label, buffer: buf, stats, score });
      summaryItems.push({
        file: filePath,
        label,
        durationMs: Math.round(stats.audio.duration * 1000),
        activeDurationMs: Math.round(stats.summary.activeDurationMs),
        lufs: stats.summary.lufs,
        peakDb: stats.summary.peakDb,
        truePeakDbtp: stats.summary.truePeakDbtp,
        crestDb: stats.summary.crestDb,
        centroidHz: stats.summary.centroidHz,
        monoLossDb: stats.summary.monoLossDb,
        phoneLossDb: stats.summary.phoneLossDb,
        score: score.score,
        grade: score.grade,
        warnings: stats.warnings.map((w) => w.code),
      });
      continue;
    }

    let text: string;
    try {
      text = readFileSync(filePath, "utf8");
    } catch {
      console.error(formatCliError("E_FILE", filePath, `ファイル "${filePath}" を読み込めません。`));
      return 1;
    }
    const audioLoader = createFsAudioLoader(filePath);
    const partLoader = createFsPartLoader(filePath);
    const motionLoader = createFsMotionLoader(filePath);
    const initial = validateText(text, { audioLoader, partLoader, motionLoader, skipParamRangeCheck: true, skipVariantCheck: true });
    const initErrors = initial.issues.filter((i) => i.severity === "error");
    if (initErrors.length > 0 || !initial.graph) {
      for (const err of initErrors) console.error(formatIssue(err));
      return 1;
    }

    const useAll = autoAllVariants && initial.graph.variants !== undefined && Object.keys(initial.graph.variants).length > 0;
    const resolvedVars = resolveVariantsForGraph(
      initial.graph,
      {},
      parsedVariants.variants,
      useAll,
    );
    if (resolvedVars.error) {
      console.error(formatCliError("E_ARGS", "--variant", resolvedVars.error));
      return 1;
    }

    const baseName = stemOf(filePath);
    for (const vItem of resolvedVars.items) {
      const hasOv = Object.keys(vItem.overrides).length > 0;
      const compiled = hasOv || vItem.durationOverride !== undefined
        ? validateText(text, {
            audioLoader,
            partLoader,
            motionLoader,
            ...(hasOv ? { overrides: vItem.overrides } : {}),
            ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
            skipParamRangeCheck: true,
            skipVariantCheck: true,
          })
        : initial;
      const errs = compiled.issues.filter((i) => i.severity === "error");
      if (errs.length > 0 || !compiled.graph) {
        for (const err of errs) console.error(formatIssue(err));
        return 1;
      }
      try {
        const rendered = renderGraph(compiled.graph, { audioLoader });
        const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, compiled.graph.audio, {
          tonalGraph: hasActiveNoteSequencer(compiled.graph),
        });
        const score = evaluateAudioScore(stats);
        const label = targetFiles.length === 1
          ? (vItem.name ?? "default")
          : vItem.name
            ? `${baseName} [${vItem.name}]`
            : baseName;
        entries.push({ label, buffer: rendered.buffer, stats, score });
        summaryItems.push({
          file: filePath,
          label,
          ...(vItem.name ? { variant: vItem.name } : {}),
          durationMs: Math.round(stats.audio.duration * 1000),
          activeDurationMs: Math.round(stats.summary.activeDurationMs),
          lufs: stats.summary.lufs,
          peakDb: stats.summary.peakDb,
          truePeakDbtp: stats.summary.truePeakDbtp,
          crestDb: stats.summary.crestDb,
          centroidHz: stats.summary.centroidHz,
          monoLossDb: stats.summary.monoLossDb,
          phoneLossDb: stats.summary.phoneLossDb,
          score: score.score,
          grade: score.grade,
          warnings: stats.warnings.map((w) => w.code),
        });
      } catch (err) {
        if (err instanceof DspRenderError) {
          console.error(formatCliError(err.code, `nodes.${err.nodeId}`, err.message, err.hint));
        } else {
          console.error(formatCliError("E_DSP", filePath, `合成エラー: ${(err as Error).message}`));
        }
        return 2;
      }
    }
  }

  const title = targetFiles.length === 1 ? stemOf(targetFiles[0]!) : `${targetFiles.length} graphs`;
  const stem = targetFiles.length === 1 ? stemOf(targetFiles[0]!) : "compare";
  const outArg = parsed.values.out;
  let sheetPath: string;
  if (outArg !== undefined && outArg.toLowerCase().endsWith(".png")) {
    sheetPath = resolve(outArg);
  } else {
    const outDir = outArg !== undefined ? resolve(outArg) : resolve(join("out", stem));
    const zoomSuffix = zoomRange ? ".zoom" : "";
    sheetPath = join(outDir, `${stem}${zoomSuffix}.compare.sheet.png`);
  }

  try {
    mkdirSync(dirname(sheetPath), { recursive: true });
    const rgba = renderCompareSheetRgba(title, entries, zoomRange ? { zoom: zoomRange } : {});
    writeFileSync(sheetPath, encodePng(rgba.width, rgba.height, rgba.data));
  } catch (err) {
    console.error(formatCliError("E_IO", sheetPath, `比較シートの書き出しに失敗しました: ${(err as Error).message}`));
    return 2;
  }

  const validLufs = summaryItems.map((it) => it.lufs).filter((v) => v > -70);
  const lufsSpreadDb = validLufs.length >= 2 ? Math.round((Math.max(...validLufs) - Math.min(...validLufs)) * 10) / 10 : 0;
  const lufsSpreadWarning = validLufs.length >= 2 && lufsSpreadDb > 3.0
    ? `比較対象間のラウドネス差が ${lufsSpreadDb.toFixed(1)} LUFS あります（推奨 ±1.5〜3.0 LUFS 以内）。`
    : null;

  if (parsed.values.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          sheetPath,
          count: summaryItems.length,
          loopMode: forceLoopWav,
          lufsSpreadDb,
          ...(lufsSpreadWarning ? { lufsSpreadWarning } : {}),
          items: summaryItems,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  console.log(`compare (${summaryItems.length} items${validLufs.length >= 2 ? `, LUFS spread ${lufsSpreadDb.toFixed(1)}dB` : ""}) -> ${sheetPath}`);
  if (lufsSpreadWarning) {
    console.log(`  warning W_VARIANT_LUFS_SPREAD: ${lufsSpreadWarning}`);
  }
  console.log("");
  console.log("label                    dur     active  LUFS    TP      Centrd  Mono   Score   warnings");
  for (const it of summaryItems) {
    const lbl = it.label.slice(0, 24).padEnd(24);
    const dur = `${it.durationMs}ms`.padStart(6);
    const act = `${it.activeDurationMs}ms`.padStart(6);
    const lufs = it.lufs.toFixed(1).padStart(6);
    const tp = it.truePeakDbtp.toFixed(1).padStart(6);
    const cen = `${it.centroidHz}Hz`.padStart(7);
    const mono = `${it.monoLossDb.toFixed(1)}dB`.padStart(5);
    const sc = `${String(it.score).padStart(3)}(${it.grade})`;
    const warn = it.warnings.length > 0 ? it.warnings.join(",") : "-";
    console.log(`${lbl} ${dur}  ${act}  ${lufs}  ${tp}  ${cen}  ${mono}  ${sc}  ${warn}`);
  }

  return 0;
}
