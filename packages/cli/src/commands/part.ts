// segraph part list <file> [--json]
// segraph part import <target.se.json> <source.se.json> <partName> [--as <alias>] [--force]
// segraph part flatten <file.se.json> [--out <out.se.json>]
// segraph part lock <file|dir> [--apply] [--json]
// segraph part extract <dir> [--min-nodes <2|3>] [--json]

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  EditError,
  computePartSha256,
  findMember,
  flattenExternalPartsText,
  importPart,
  insertMember,
  matchesSha256Prefix,
  parseCst,
  parseJson,
  parsePartsSection,
  patchValue,
  suggest,
  suggestSharedPartCandidates,
  validateText,
  type JsonObject,
  type JsonValue,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";

interface PartSummary {
  name: string;
  type: string;
  label: string;
  comment: string;
  inputs: string[];
  params: string[];
  nodes: number;
  from?: string;
  sourcePart?: string;
  sha256?: string;
  hasContract: boolean;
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
    const isExt = typeof raw.from === "string";
    const label = typeof raw.label === "string" ? raw.label : name;
    const comment = typeof raw.comment === "string" ? raw.comment : "";
    const inputs = Array.isArray(raw.inputs) ? raw.inputs.filter((x): x is string => typeof x === "string") : [];
    const params = isObject(raw.params) ? Object.keys(raw.params) : [];
    const nodes = isObject(raw.nodes) ? Object.keys(raw.nodes).length : 0;
    const sha256 = isExt
      ? (typeof raw.sha256 === "string" ? raw.sha256 : undefined)
      : computePartSha256(raw).slice(0, 16);
    list.push({
      name,
      type: `part.${name}`,
      label,
      comment,
      inputs,
      params,
      nodes,
      ...(isExt ? { from: raw.from as string } : {}),
      ...(isExt && typeof raw.part === "string" ? { sourcePart: raw.part } : {}),
      ...(sha256 ? { sha256 } : {}),
      hasContract: isObject(raw.contract),
    });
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
    const extTag = part.from ? ` -> ${part.from}#${part.sourcePart ?? part.name}` : "";
    const hashTag = part.sha256 ? ` @${part.sha256}` : "";
    const ctrTag = part.hasContract ? " [contract]" : "";
    const ins = part.inputs.length > 0 ? `入力[${part.inputs.join(", ")}]` : part.from ? "外部参照" : "音源";
    const ps = part.params.length > 0 ? `params[${part.params.join(", ")}]` : "paramsなし";
    console.log(`  ${part.type.padEnd(20)} ${part.label} (${ins} / ${ps} / ${part.nodes}ノード)${extTag}${hashTag}${ctrTag}`);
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

  const checked = validateText(imported.text, {
    audioLoader: createFsAudioLoader(target),
    partLoader: createFsPartLoader(target),
    motionLoader: createFsMotionLoader(target),
  });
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

function runFlatten(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { out: { type: "string" } },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "part flatten", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const file = parsed.positionals[0];
  if (!file) {
    console.error(formatCliError("E_ARGS", "part flatten", "対象グラフファイルを指定してください。", "segraph part flatten <file.se.json> [--out <out.se.json>]"));
    return 1;
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", file, `ファイル "${file}" を読み込めません。`));
    return 1;
  }
  const res = flattenExternalPartsText(text, createFsPartLoader(file));
  if (!res.ok) {
    for (const iss of res.issues) console.error(formatIssue(iss));
    return 1;
  }
  const outPath = parsed.values.out ?? file;
  writeFileSync(outPath, res.text, "utf8");
  console.log(`flattened ${res.flattenedParts.length} external part(s) [${res.flattenedParts.join(", ") || "none"}] -> ${outPath}`);
  return 0;
}

function runLock(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        apply: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "part lock", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const target = parsed.positionals[0];
  if (!target || !existsSync(target)) {
    console.error(formatCliError("E_FILE", target ?? "", "対象ファイルまたはフォルダを指定してください。"));
    return 1;
  }
  const files = statSync(target).isDirectory()
    ? readdirSync(target).filter((f) => f.endsWith(".se.json")).sort().map((f) => join(target, f))
    : [target];

  const updates: Array<{ file: string; part: string; from: string; expected?: string; actual: string; status: "ok" | "stale" | "unpinned" }> = [];
  for (const file of files) {
    let curText = readFileSync(file, "utf8");
    const jsonRes = parseJson(curText);
    if (!isObject(jsonRes.value) || !isObject(jsonRes.value.parts)) continue;
    const rawParts = jsonRes.value.parts;
    const issues: ReturnType<typeof validateText>["issues"] = [];
    const resolved = parsePartsSection(rawParts, issues, {
      partLoader: createFsPartLoader(file),
      allowHashMismatch: true,
    });
    const loadErr = issues.find((i) => i.severity === "error");
    if (loadErr) {
      console.error(formatIssue(loadErr));
      return 1;
    }

    let modified = false;
    for (const [pName, rawEntry] of Object.entries(rawParts)) {
      if (!isObject(rawEntry) || typeof rawEntry.from !== "string") continue;
      const def = resolved[pName];
      if (!def?.sha256) continue;
      const expected = typeof rawEntry.sha256 === "string" ? rawEntry.sha256 : undefined;
      const shortActual = def.sha256.slice(0, 16);
      const status = !expected ? "unpinned" : matchesSha256Prefix(expected, def.sha256) ? "ok" : "stale";
      updates.push({ file, part: pName, from: rawEntry.from, ...(expected ? { expected } : {}), actual: shortActual, status });

      if (parsed.values.apply && status !== "ok") {
        const cst = parseCst(curText);
        if (cst?.kind === "object") {
          const partsNode = findMember(cst, "parts")?.value;
          if (partsNode?.kind === "object") {
            const pNode = findMember(partsNode, pName)?.value;
            if (pNode?.kind === "object") {
              const shaMember = findMember(pNode, "sha256");
              if (shaMember) {
                curText = patchValue(curText, shaMember.value, shortActual);
                modified = true;
              } else {
                curText = insertMember(curText, pNode, "sha256", shortActual);
                modified = true;
              }
            }
          }
        }
      }
    }
    if (modified) writeFileSync(file, curText, "utf8");
  }

  if (parsed.values.json) {
    console.log(JSON.stringify({ applied: parsed.values.apply, updates }, null, 2));
    return 0;
  }
  if (updates.length === 0) {
    console.log("外部参照部品は見つかりませんでした。");
    return 0;
  }
  for (const u of updates) {
    console.log(`  [${u.status.toUpperCase().padEnd(8)}] ${u.file} part.${u.part} (${u.from}): ${u.expected ?? "(unpinned)"} -> ${u.actual}`);
  }
  return 0;
}

function runExtract(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "min-nodes": { type: "string" },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "part extract", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const dir = parsed.positionals[0];
  if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(formatCliError("E_FILE", dir ?? "", "既存の *.se.json が入ったフォルダを指定してください。"));
    return 1;
  }
  const minNodes = parsed.values["min-nodes"] ? Math.max(2, Math.min(3, Number(parsed.values["min-nodes"]) || 2)) : 2;
  const graphs = readdirSync(dir)
    .filter((f) => f.endsWith(".se.json"))
    .sort()
    .map((f) => ({ file: join(dir, f), text: readFileSync(join(dir, f), "utf8") }));
  const candidates = suggestSharedPartCandidates(graphs, minNodes);

  if (parsed.values.json) {
    console.log(JSON.stringify({ dir, scanned: graphs.length, candidates }, null, 2));
    return 0;
  }
  console.log(`共通部品（parts）抽出候補（走査 ${graphs.length} ファイル / 候補 ${candidates.length} 件）:`);
  for (const c of candidates.slice(0, 12)) {
    console.log(`  ${c.suggestedPartName.padEnd(28)} (${c.occurrenceCount} ファイル) : ${c.signature}`);
  }
  return 0;
}

export function runPart(argv: string[]): number {
  const [sub, ...rest] = argv;
  if (sub === "list") return runList(rest);
  if (sub === "import") return runImport(rest);
  if (sub === "flatten") return runFlatten(rest);
  if (sub === "lock") return runLock(rest);
  if (sub === "extract") return runExtract(rest);
  console.error(
    formatCliError(
      "E_ARGS",
      sub ?? "part",
      sub ? `part に未知のサブコマンド "${sub}" です。` : "part のサブコマンド（list / import / flatten / lock / extract）を指定してください。",
      "segraph part list <file> または segraph part flatten <file>",
    ),
  );
  return 1;
}
