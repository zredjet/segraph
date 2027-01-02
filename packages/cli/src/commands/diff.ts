// segraph diff <before(.wav|.se.json)> <after(.wav|.se.json)> [--variant <name>] [--before-variant <name>] [--after-variant <name>] [--out <dir>] [--json]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DspRenderError,
  analyzeAudio,
  diffAudioStats,
  hasActiveNoteSequencer,
  renderDiffSheetRgba,
  renderGraph,
  validateText,
  type AudioStats,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader, loadWavFileDirect } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { encodePng } from "../png";
import { parseVariantFlags, resolveVariantsForGraph } from "../variants";

interface LoadedTarget {
  readonly label: string;
  readonly buffer: StereoBuffer;
  readonly stats: AudioStats;
}

function loadDiffTarget(
  inputPath: string,
  variantRaw: string | undefined,
): { ok: true; data: LoadedTarget } | { ok: false; code: number } {
  if (inputPath.toLowerCase().endsWith(".wav")) {
    const loaded = loadWavFileDirect(inputPath);
    if (!loaded.ok) {
      console.error(formatCliError("E_AUDIO_FILE", inputPath, loaded.error));
      return { ok: false, code: 1 };
    }
    const a = loaded.audio;
    const buf: StereoBuffer = { length: a.length, left: a.left, right: a.right };
    const stats = analyzeAudio(buf, buf, {
      duration: a.duration,
      sampleRate: a.sampleRate,
      channels: a.channels === 1 ? 1 : 2,
      loop: false,
      numSamples: a.length,
    });
    return { ok: true, data: { label: basename(inputPath), buffer: buf, stats } };
  }

  let text: string;
  try {
    text = readFileSync(inputPath, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", inputPath, `ファイル "${inputPath}" を読み込めません。`));
    return { ok: false, code: 1 };
  }
  const loader = createFsAudioLoader(inputPath);
  const partLoader = createFsPartLoader(inputPath);
  const motionLoader = createFsMotionLoader(inputPath);
  const initial = validateText(text, { audioLoader: loader, partLoader, motionLoader, skipParamRangeCheck: true, skipVariantCheck: true });
  const initErrors = initial.issues.filter((i) => i.severity === "error");
  if (initErrors.length > 0 || !initial.graph) {
    for (const err of initErrors) console.error(formatIssue(err));
    return { ok: false, code: 1 };
  }

  let compiledGraph = initial.graph;
  let variantLabel = "";
  if (variantRaw !== undefined && variantRaw !== "default") {
    const pv = parseVariantFlags([variantRaw]);
    if (pv.error) {
      console.error(formatCliError("E_ARGS", "--variant", pv.error));
      return { ok: false, code: 1 };
    }
    const resolved = resolveVariantsForGraph(initial.graph, {}, pv.variants, false);
    if (resolved.error || resolved.items.length === 0) {
      console.error(formatCliError("E_ARGS", "--variant", resolved.error ?? `バリアント "${variantRaw}" を解決できません。`));
      return { ok: false, code: 1 };
    }
    const vItem = resolved.items[0]!;
    const hasOv = Object.keys(vItem.overrides).length > 0;
    const recompiled = validateText(text, {
      audioLoader: loader,
      partLoader,
      motionLoader,
      ...(hasOv ? { overrides: vItem.overrides } : {}),
      ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
      skipParamRangeCheck: true,
      skipVariantCheck: true,
    });
    const reErrs = recompiled.issues.filter((i) => i.severity === "error");
    if (reErrs.length > 0 || !recompiled.graph) {
      for (const err of reErrs) console.error(formatIssue(err));
      return { ok: false, code: 1 };
    }
    compiledGraph = recompiled.graph;
    variantLabel = vItem.name ? `[${vItem.name}]` : "";
  }

  try {
    const rendered = renderGraph(compiledGraph, { audioLoader: loader });
    const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, compiledGraph.audio, {
      tonalGraph: hasActiveNoteSequencer(compiledGraph),
    });
    return { ok: true, data: { label: `${basename(inputPath)}${variantLabel}`, buffer: rendered.buffer, stats } };
  } catch (err) {
    if (err instanceof DspRenderError) {
      console.error(formatCliError(err.code, `nodes.${err.nodeId}`, err.message, err.hint));
    } else {
      console.error(formatCliError("E_DSP", inputPath, `合成エラー: ${(err as Error).message}`));
    }
    return { ok: false, code: 2 };
  }
}

export function runDiff(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        variant: { type: "string", multiple: true, default: [] },
        "before-variant": { type: "string" },
        "after-variant": { type: "string" },
        out: { type: "string" },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        `引数が不正です: ${(err as Error).message}`,
        "segraph diff <before> <after> [--variant <name>] [--before-variant <name>] [--after-variant <name>] [--out <dir>] [--json]",
      ),
    );
    return 1;
  }

  const varFlags = parsed.values.variant;
  const beforeVarOpt = parsed.values["before-variant"];
  const afterVarOpt = parsed.values["after-variant"];

  let pathA: string;
  let pathB: string;
  let varA: string | undefined;
  let varB: string | undefined;

  if (parsed.positionals.length === 1 && (beforeVarOpt !== undefined || afterVarOpt !== undefined || varFlags.length >= 1)) {
    // 同一グラフ内のバリアント比較ショートカット:
    // segraph diff ice.se.json --variant thin_snap --variant glacier_split
    // または segraph diff ice.se.json --variant glacier_split (default vs glacier_split)
    pathA = parsed.positionals[0]!;
    pathB = parsed.positionals[0]!;
    if (beforeVarOpt !== undefined || afterVarOpt !== undefined) {
      varA = beforeVarOpt;
      varB = afterVarOpt;
    } else if (varFlags.length >= 2) {
      varA = varFlags[0];
      varB = varFlags[1];
    } else {
      varA = undefined;
      varB = varFlags[0];
    }
  } else if (parsed.positionals.length === 2) {
    [pathA, pathB] = parsed.positionals as [string, string];
    if (varFlags.length >= 2) {
      varA = beforeVarOpt ?? varFlags[0];
      varB = afterVarOpt ?? varFlags[1];
    } else if (varFlags.length === 1) {
      varA = beforeVarOpt ?? varFlags[0];
      varB = afterVarOpt ?? varFlags[0];
    } else {
      varA = beforeVarOpt;
      varB = afterVarOpt;
    }
  } else {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        "比較する 2 つのファイル（.wav または .se.json）を指定してください（同一グラフ内比較は 1 ファイル + --variant 指定も可）。",
        "segraph diff before.wav after.se.json [--variant <name>] --out out/diff",
      ),
    );
    return 1;
  }

  const targetA = loadDiffTarget(pathA, varA);
  if (!targetA.ok) return targetA.code;
  const targetB = loadDiffTarget(pathB, varB);
  if (!targetB.ok) return targetB.code;

  const diff = diffAudioStats(targetA.data.stats, targetB.data.stats);
  let sheetPath: string | undefined;

  if (parsed.values.out !== undefined) {
    const outDir = resolve(parsed.values.out);
    try {
      mkdirSync(outDir, { recursive: true });
      const rgba = renderDiffSheetRgba(
        targetA.data.label,
        targetA.data.buffer,
        targetA.data.stats,
        targetB.data.label,
        targetB.data.buffer,
        targetB.data.stats,
      );
      sheetPath = join(outDir, "diff.sheet.png");
      writeFileSync(sheetPath, encodePng(rgba.width, rgba.height, rgba.data));
      writeFileSync(join(outDir, "diff.json"), `${JSON.stringify(diff, null, 2)}\n`, "utf8");
    } catch (err) {
      console.error(formatCliError("E_IO", outDir, `差分シートの書き出しに失敗しました: ${(err as Error).message}`));
      return 2;
    }
  }

  if (parsed.values.json) {
    console.log(
      JSON.stringify(
        {
          before: pathA,
          ...(varA ? { beforeVariant: varA } : {}),
          after: pathB,
          ...(varB ? { afterVariant: varB } : {}),
          diff,
          ...(sheetPath ? { sheetPath } : {}),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  const fmt = (v: number, unit: string, d = 1): string => `${v >= 0 ? "+" : ""}${v.toFixed(d)}${unit}`;
  const tagA = varA && !pathA.toLowerCase().endsWith(".wav") ? `${pathA} [${varA}]` : pathA;
  const tagB = varB && !pathB.toLowerCase().endsWith(".wav") ? `${pathB} [${varB}]` : pathB;
  console.log(`diff ${tagA} -> ${tagB}`);
  if (sheetPath) console.log(`  sheet: ${sheetPath}`);
  console.log("");
  console.log(
    `デルタ: Dur ${fmt(diff.durationMsDelta, "ms", 0)} | Active ${fmt(diff.activeDurationMsDelta, "ms", 0)} | ` +
      `Attack ${fmt(diff.attackMsDelta, "ms")} | LUFS ${fmt(diff.lufsDelta, "LU")} | ` +
      `Peak ${fmt(diff.peakDbDelta, "dB")} | TP ${fmt(diff.truePeakDbtpDelta, "dB")} | ` +
      `Crest ${fmt(diff.crestDbDelta, "dB")} | 重心 ${fmt(diff.centroidHzDelta, "Hz", 0)} | ` +
      `Mono低下 ${fmt(diff.monoLossDbDelta, "dB")} | Phone低下 ${fmt(diff.phoneLossDbDelta, "dB")}`,
  );
  const bp = (x: number): string => `${x >= 0 ? "+" : ""}${Math.round(x * 100)}%pt`;
  console.log(
    `帯域差: Sub ${bp(diff.bandsDelta.sub)} | Bass ${bp(diff.bandsDelta.bass)} | LowMid ${bp(diff.bandsDelta.lowMid)} | ` +
      `Mid ${bp(diff.bandsDelta.mid)} | Pres ${bp(diff.bandsDelta.presence)} | Air ${bp(diff.bandsDelta.air)}`,
  );
  if (diff.warningsResolved.length > 0) {
    console.log(`解消した警告: ${diff.warningsResolved.join(", ")}`);
  }
  if (diff.warningsAdded.length > 0) {
    console.log(`増えた警告:   ${diff.warningsAdded.join(", ")}`);
  }
  if (diff.warningsResolved.length === 0 && diff.warningsAdded.length === 0) {
    console.log("警告の変化: なし");
  }

  return 0;
}
