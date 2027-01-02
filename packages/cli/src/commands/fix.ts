// segraph fix <file|dir>... [--dry-run] [--json]
// 音響警告（クリップ・DC オフセット・末尾ブツ切れ・先頭無音・位相打ち消し等）を
// @segraph/core 共有の CST 最小差分自動修復エンジンで安全に修復する（Phase 4 / Wave 9）。

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { autoFixGraphText } from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { formatCliError } from "../format";
import { collectGraphFiles } from "./render";

export interface FixFileReport {
  readonly file: string;
  readonly changed: boolean;
  readonly actions: readonly string[];
  readonly warningsBefore: readonly string[];
  readonly warningsAfter: readonly string[];
  readonly error?: string;
}

export function runFix(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "dry-run": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "fix",
        `引数が不正です: ${(err as Error).message}`,
        "segraph fix <file|dir>... [--dry-run] [--json]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(formatCliError("E_ARGS", "fix", "修復するグラフファイルまたはフォルダを指定してください。", "segraph fix my-se.se.json --dry-run"));
    return 1;
  }

  const collected = collectGraphFiles(parsed.positionals);
  if (collected.error) {
    console.error(collected.error);
    return 1;
  }

  const dryRun = parsed.values["dry-run"];
  const asJson = parsed.values.json;
  const reports: FixFileReport[] = [];
  let hadError = false;

  for (const filePath of collected.files) {
    const origText = readFileSync(filePath, "utf8");
    const audioLoader = createFsAudioLoader(filePath);
    const partLoader = createFsPartLoader(filePath);
    const motionLoader = createFsMotionLoader(filePath);
    const res = autoFixGraphText(origText, { audioLoader, partLoader, motionLoader });
    if (res.error) {
      hadError = true;
    } else if (res.changed && !dryRun) {
      writeFileSync(filePath, res.text, "utf8");
    }
    reports.push({
      file: filePath,
      changed: res.changed,
      actions: res.actions,
      warningsBefore: res.warningsBefore,
      warningsAfter: res.warningsAfter,
      ...(res.error ? { error: res.error } : {}),
    });
  }

  if (asJson) {
    console.log(JSON.stringify({ dryRun, ok: !hadError, results: reports }, null, 2));
    return hadError ? 1 : 0;
  }

  for (const r of reports) {
    if (r.error) {
      console.error(`ERR ${r.file}: ${r.error}`);
    } else if (!r.changed) {
      console.log(`OK  ${r.file} (修正不要 / 警告 ${r.warningsBefore.length} 件)`);
    } else {
      console.log(`${dryRun ? "DRY" : "FIX"} ${r.file} (警告 ${r.warningsBefore.length} -> ${r.warningsAfter.length} 件)`);
      for (const act of r.actions) console.log(`  - ${act}`);
    }
  }
  return hadError ? 1 : 0;
}
