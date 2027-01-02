// segraph validate <file> [--variant <name>] [--strict] [--json]

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { validateText } from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";

export function runValidate(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        variant: { type: "string" },
        strict: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "", `引数が不正です: ${(err as Error).message}`, "segraph validate <file> [--variant <name>] [--strict] [--json]"));
    return 1;
  }

  if (parsed.positionals.length !== 1) {
    console.error(formatCliError("E_ARGS", "", "検証するグラフファイルを 1 つ指定してください。", "segraph validate <file> [--variant <name>] [--strict] [--json]"));
    return 1;
  }

  const filePath = parsed.positionals[0]!;
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", filePath, `ファイル "${filePath}" を読み込めません。`, "パスを確認する。"));
    return 1;
  }

  const variantName = parsed.values.variant;
  const strict = parsed.values.strict;
  const result = validateText(text, {
    audioLoader: createFsAudioLoader(filePath),
    partLoader: createFsPartLoader(filePath),
    motionLoader: createFsMotionLoader(filePath),
    ...(variantName !== undefined ? { variant: variantName } : {}),
  });
  const errors = result.issues.filter((i) => i.severity === "error");
  const warnings = result.issues.filter((i) => i.severity === "warning");
  const ok = errors.length === 0 && (!strict || warnings.length === 0);

  if (parsed.values.json) {
    console.log(JSON.stringify({ ok, ...(variantName ? { variant: variantName } : {}), issues: result.issues }, null, 2));
    return ok ? 0 : 1;
  }

  for (const iss of result.issues) {
    console.log(formatIssue(iss));
  }
  const tag = variantName ? `${filePath} [${variantName}]` : filePath;
  if (ok) {
    console.log(`ok ${tag}（警告 ${warnings.length} 件）`);
    return 0;
  }
  console.log(`ng ${tag}（エラー ${errors.length} 件、警告 ${warnings.length} 件）`);
  return 1;
}
