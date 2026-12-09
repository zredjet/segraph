// segraph part list <file> [--json]
// segraph part import <target.se.json> <source.se.json> <partName> [--as <alias>] [--force]

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { EditError, importPart, parseJson, suggest, validateText, type JsonObject, type JsonValue } from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";

interface PartSummary {
  name: string;
  type: string;
  label: string;
  comment: string;
  inputs: string[];
  params: string[];
  nodes: number;
}

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readParts(text: string, file: string): PartSummary[] | null {
  const parsed = parseJson(text);
  if (!isObject(parsed.value)) {
    console.error(
      formatCliError("E_PARSE", file, `${file} を JSON オブジェクトとして読めません。`, "`segraph validate` で構文を確認する。"),
    );
    return null;
  }
  const rawParts = parsed.value.parts;
  if (rawParts === undefined) return [];
  if (!isObject(rawParts)) {
    console.error(formatCliError("E_TYPE", `${file}:parts`, '"parts" がオブジェクトではありません。'));
    return null;
  }
  const list: PartSummary[] = [];
  for (const [name, raw] of Object.entries(rawParts)) {
    if (!isObject(raw)) continue;
    const label = typeof raw.label === "string" ? raw.label : name;
    const comment = typeof raw.comment === "string" ? raw.comment : "";
    const inputs = Array.isArray(raw.inputs) ? raw.inputs.filter((x): x is string => typeof x === "string") : [];
    const params = isObject(raw.params) ? Object.keys(raw.params) : [];
    const nodes = isObject(raw.nodes) ? Object.keys(raw.nodes).length : 0;
    list.push({ name, type: `part.${name}`, label, comment, inputs, params, nodes });
  }
  return list;
}

function runList(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: "boolean", default: false } },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "part list", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const file = parsed.positionals[0];
  if (!file || parsed.positionals.length > 1) {
    console.error(
      formatCliError(
        "E_ARGS",
        "part list",
        "グラフファイルを 1 つ指定してください。",
        "segraph part list skills/segraph/parts/common.se.json [--json]",
      ),
    );
    return 1;
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", file, `ファイル "${file}" を読み込めません。`, "パスを確認する。"));
    return 1;
  }
  const parts = readParts(text, file);
  if (parts === null) return 1;
  if (parsed.values.json) {
    console.log(JSON.stringify(parts, null, 2));
    return 0;
  }
  if (parts.length === 0) {
    console.log(`${file} に部品（parts）はありません。`);
    return 0;
  }
  for (const part of parts) {
    const ins = part.inputs.length > 0 ? `入力[${part.inputs.join(", ")}]` : "音源";
    const ps = part.params.length > 0 ? `params[${part.params.join(", ")}]` : "paramsなし";
    console.log(`  ${part.type.padEnd(20)} ${part.label} (${ins} / ${ps} / ${part.nodes}ノード)`);
    if (part.comment) console.log(`    ${part.comment}`);
  }
  return 0;
}

function runImport(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        as: { type: "string" },
        force: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "part import", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const [target, source, partName] = parsed.positionals;
  if (!target || !source || !partName || parsed.positionals.length > 3) {
    console.error(
      formatCliError(
        "E_ARGS",
        "part import",
        "取り込み先・取り込み元・部品名の 3 つを指定してください。",
        "segraph part import <target.se.json> <source.se.json> <partName> [--as <別名>] [--force]",
      ),
    );
    return 1;
  }

  let targetText: string;
  let sourceText: string;
  try {
    targetText = readFileSync(target, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", target, `取り込み先 "${target}" を読み込めません。`));
    return 1;
  }
  try {
    sourceText = readFileSync(source, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", source, `取り込み元 "${source}" を読み込めません。`));
    return 1;
  }

  const sourceParts = readParts(sourceText, source);
  if (sourceParts === null) return 1;
  const normalized = partName.startsWith("part.") ? partName.slice("part.".length) : partName;
  if (!sourceParts.some((p) => p.name === normalized)) {
    const names = sourceParts.map((p) => p.name);
    const near = suggest(normalized, names);
    console.error(
      formatCliError(
        "E_ARGS",
        partName,
        `${source} に部品 "${normalized}" がありません。${names.length > 0 ? `利用可能: ${names.join(", ")}。` : ""}`,
        near ? `"${near}" を使う。` : `segraph part list ${source} で確認する。`,
      ),
    );
    return 1;
  }

  let imported: ReturnType<typeof importPart>;
  try {
    imported = importPart(targetText, sourceText, normalized, {
      ...(parsed.values.as !== undefined ? { as: parsed.values.as } : {}),
      ...(parsed.values.force ? { overwrite: true } : {}),
    });
  } catch (err) {
    if (err instanceof EditError) {
      console.error(formatCliError(err.code, target, err.message));
      return 1;
    }
    throw err;
  }

  const checked = validateText(imported.text, { audioLoader: createFsAudioLoader(target) });
  const errors = checked.issues.filter((i) => i.severity === "error");
  if (errors.length > 0) {
    for (const issue of checked.issues) console.error(formatIssue(issue));
    console.error(
      formatCliError(
        "E_VALIDATE",
        target,
        `部品取り込み後に検証エラー（${errors.length} 件）が出たため ${target} は変更していません。`,
      ),
    );
    return 1;
  }

  try {
    writeFileSync(target, imported.text, "utf8");
  } catch (err) {
    console.error(formatCliError("E_IO", target, `書き込めません: ${(err as Error).message}`));
    return 2;
  }

  const aliasNote = imported.name !== normalized ? ` (別名 part.${imported.name})` : "";
  const extra = imported.addedParams.length > 0 ? ` [引き継ぎ params: ${imported.addedParams.join(", ")}]` : "";
  console.log(`imported part.${normalized}${aliasNote} <- ${source} -> ${target}${extra}`);
  console.log(`  使い方: nodes に "type": "part.${imported.name}" を追加して接続`);
  return 0;
}

export function runPart(argv: string[]): number {
  const [sub, ...rest] = argv;
  if (sub === "list") return runList(rest);
  if (sub === "import") return runImport(rest);
  console.error(
    formatCliError(
      "E_ARGS",
      sub ?? "part",
      sub ? `part に未知のサブコマンド "${sub}" です。` : "part のサブコマンド（list / import）を指定してください。",
      "segraph part list <file> または segraph part import <target> <source> <partName>",
    ),
  );
  return 1;
}
