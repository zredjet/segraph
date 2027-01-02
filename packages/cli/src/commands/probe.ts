// segraph probe <file.se.json> [--variant <name>] [--probe <id>] [--export-ab <dir>] [--strict] [--json]
// 演出意図の反実仮想プローブ＆パラメータ直交性検査コマンド（Wave 26 柱 5）。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { encodeWav, runDirectionProbes, validateText } from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";

export function runProbe(argv: string[]): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        variant: { type: "string", short: "v" },
        probe: { type: "string", short: "p" },
        "export-ab": { type: "string" },
        strict: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "probe", `probe の引数が不正です: ${err instanceof Error ? err.message : String(err)}`));
    return 1;
  }

  if (parsed.values.help || parsed.positionals.length === 0) {
    console.log(`使い方:
  segraph probe <file.se.json> [--variant <name>] [--probe <id>] [--export-ab <dir>] [--strict] [--json]`);
    return parsed.values.help ? 0 : 1;
  }

  const filePath = resolve(parsed.positionals[0]!);
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", filePath, `ファイル "${filePath}" が見つかりません。`));
    return 1;
  }

  const audioLoader = createFsAudioLoader(filePath);
  const partLoader = createFsPartLoader(filePath);
  const motionLoader = createFsMotionLoader(filePath);
  const variant = typeof parsed.values.variant === "string" ? parsed.values.variant : undefined;
  const compileOptions = {
    audioLoader,
    partLoader,
    motionLoader,
    ...(variant ? { variant } : {}),
  };

  const compiled = validateText(text, compileOptions);
  const errs = compiled.issues.filter((i) => i.severity === "error");
  if (!compiled.graph || errs.length > 0) {
    for (const e of errs) console.error(formatIssue(e));
    return 1;
  }

  const exportAbDir = typeof parsed.values["export-ab"] === "string" ? resolve(parsed.values["export-ab"]) : null;
  const probeId = typeof parsed.values.probe === "string" ? parsed.values.probe.trim() : undefined;

  if (probeId) {
    const known = compiled.graph.direction?.probes.some((p) => p.id === probeId) ?? false;
    if (!known) {
      const avail = compiled.graph.direction?.probes.map((p) => p.id).join(", ") || "(なし)";
      console.error(
        formatCliError(
          "E_ARGS",
          "--probe",
          `プローブ ID "${probeId}" が direction.probes に見つかりません（利用可能: ${avail}）。`,
        ),
      );
      return 1;
    }
  }

  if (parsed.values.strict && (!compiled.graph.direction || compiled.graph.direction.probes.length === 0)) {
    console.error(
      formatCliError(
        "E_STRUCTURE",
        filePath,
        "--strict 指定時は direction.probes に 1 件以上の演出プローブ定義が必要です。",
      ),
    );
    return 1;
  }

  const report = runDirectionProbes(compiled.graph, text, {
    compileOptions,
    renderOptions: { audioLoader, renderMode: "export" },
    ...(probeId ? { probeId } : {}),
    includeAbAudio: Boolean(exportAbDir),
  });

  const exportedFiles: string[] = [];
  if (exportAbDir) {
    mkdirSync(exportAbDir, { recursive: true });
    for (const pr of report.probes) {
      if (!pr.abAudio) continue;
      const safeId = pr.id.replace(/[^a-zA-Z0-9_-]/g, "_");
      const baseWav = join(exportAbDir, `${safeId}.baseline.wav`);
      const cfWav = join(exportAbDir, `${safeId}.counterfactual.wav`);
      writeFileSync(baseWav, encodeWav(pr.abAudio.baseline, report.sampleRate, compiled.graph.audio.channels, 24));
      writeFileSync(cfWav, encodeWav(pr.abAudio.counterfactual, report.sampleRate, compiled.graph.audio.channels, 24));
      exportedFiles.push(baseWav, cfWav);
    }
  }

  if (parsed.values.json) {
    console.log(
      JSON.stringify(
        {
          ...report,
          probes: report.probes.map(({ abAudio, ...rest }) => ({
            ...rest,
            ...(abAudio
              ? {
                  abAudioMeta: {
                    baselineGainDb: abAudio.baselineGainDb,
                    counterfactualGainDb: abAudio.counterfactualGainDb,
                    loudnessMatched: abAudio.loudnessMatched,
                  },
                }
              : {}),
          })),
          ...(exportedFiles.length > 0 ? { exportedAbFiles: exportedFiles } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Direction Probe: ${basename(filePath)}${variant ? ` [${variant}]` : ""} (${report.probes.length} probes)`);
    for (const pr of report.probes) {
      const mark = pr.passed ? "PASS" : "WARN";
      console.log(`  [${mark}] ${pr.id}: ${pr.intent} -> 最終コントラスト ${pr.finalContrastPct}% (${pr.finalClassification}, ΔLUFS ${pr.signedLufsDeltaDb}dB)`);
      if (pr.stages.length > 0) {
        const chain = pr.stages.map((s) => `${s.nodeId}:${s.weightedContrastPct}%`).join(" -> ");
        console.log(`         経路: ${chain}`);
      }
      if (pr.crushedAtNode) console.log(`         急減箇所: ${pr.crushedAtNode}`);
    }
    if (report.orthogonalityPairs.length > 0) {
      console.log("  パラメータ直交性:");
      for (const pair of report.orthogonalityPairs) {
        console.log(`    ${pair.paramA} × ${pair.paramB}: cos=${pair.signedCosine} (|cos|=${pair.absCosine}) [${pair.status}]`);
      }
    }
    if (exportedFiles.length > 0) {
      console.log(`  音量揃え A/B WAV 書き出し: ${exportAbDir} (${exportedFiles.length} files)`);
    }
  }

  return parsed.values.strict && !report.ok ? 1 : 0;
}
