// JSON 文字列の一部だけを最小差分で書き換える。未編集行は 1 バイトも変えない。

import type { JsonValue } from "../graph/types";
import type { CstArray, CstMember, CstNode, CstObject } from "./cst";

/** 値を 1 行で書く。 */
export function formatValue(value: JsonValue): string {
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`JSON に書けない数値です: ${value}`);
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(formatValue).join(", ")}]`;
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  return `{ ${entries.map(([key, child]) => `${JSON.stringify(key)}: ${formatValue(child)}`).join(", ")} }`;
}

function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

function indentAt(text: string, pos: number): string {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  let end = lineStart;
  while (text[end] === " " || text[end] === "\t") end++;
  return text.slice(lineStart, end);
}

function newlineOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function isMultiline(text: string, object: CstObject): boolean {
  const first = object.members[0];
  return first !== undefined && text.slice(object.start, first.keyStart).includes("\n");
}

/** 値を丸ごと置き換える。 */
export function replaceValue(text: string, node: CstNode, value: JsonValue): string {
  return splice(text, node.start, node.end, formatValue(value));
}

function collectPatches(
  text: string,
  node: CstNode,
  value: JsonValue,
  edits: { start: number; end: number; insert: string }[],
): void {
  if (node.kind === "array") {
    if (Array.isArray(value) && value.length === node.items.length) {
      node.items.forEach((item, index) => collectPatches(text, item, value[index]!, edits));
      return;
    }
  } else if (node.kind === "object") {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const keys = Object.keys(value);
      if (keys.length === node.members.length && node.members.every((member, index) => member.key === keys[index])) {
        for (const member of node.members) collectPatches(text, member.value, value[member.key]!, edits);
        return;
      }
    }
  } else if (typeof value !== "object" || value === null) {
    if (JSON.parse(text.slice(node.start, node.end)) === value) return;
  }
  edits.push({ start: node.start, end: node.end, insert: formatValue(value) });
}

/** 配列やオブジェクトの形が同じなら、変わった葉の値だけを最小差分で書き換える。 */
export function patchValue(text: string, node: CstNode, value: JsonValue): string {
  const edits: { start: number; end: number; insert: string }[] = [];
  collectPatches(text, node, value, edits);
  let result = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result = splice(result, edit.start, edit.end, edit.insert);
  }
  return result;
}

/** キーの名前を変える。 */
export function renameKey(text: string, member: CstMember, key: string): string {
  return splice(text, member.keyStart, member.keyEnd, JSON.stringify(key));
}

export interface InsertOptions {
  /** 追加する位置（0 で先頭）。省略すると末尾。 */
  index?: number;
  /** 空オブジェクトに追加するとき複数行形式にする。 */
  multiline?: boolean;
}

function insertEntry(
  text: string,
  object: CstObject,
  entry: (indent: string) => string,
  options: InsertOptions,
): string {
  const count = object.members.length;
  const index = Math.min(options.index ?? count, count);
  const newline = newlineOf(text);

  if (count === 0) {
    const indent = indentAt(text, object.start);
    if (!options.multiline) return splice(text, object.start, object.end, `{ ${entry(indent)} }`);
    return splice(text, object.start, object.end, `{${newline}${indent}  ${entry(`${indent}  `)}${newline}${indent}}`);
  }

  if (isMultiline(text, object)) {
    if (index === count) {
      const last = object.members[count - 1]!;
      const indent = indentAt(text, last.keyStart);
      return splice(text, last.value.end, last.value.end, `,${newline}${indent}${entry(indent)}`);
    }
    const next = object.members[index]!;
    const indent = indentAt(text, next.keyStart);
    return splice(text, next.keyStart, next.keyStart, `${entry(indent)},${newline}${indent}`);
  }

  if (index === count) {
    const last = object.members[count - 1]!;
    return splice(text, last.value.end, last.value.end, `, ${entry(indentAt(text, last.keyStart))}`);
  }
  const next = object.members[index]!;
  return splice(text, next.keyStart, next.keyStart, `${entry(indentAt(text, next.keyStart))}, `);
}

export function insertMember(
  text: string,
  object: CstObject,
  key: string,
  value: JsonValue,
  options: InsertOptions = {},
): string {
  const entry = `${JSON.stringify(key)}: ${formatValue(value)}`;
  return insertEntry(text, object, () => entry, options);
}

export function insertRawMember(
  text: string,
  object: CstObject,
  key: string,
  raw: string,
  fromIndent: string,
  options: InsertOptions = {},
): string {
  return insertEntry(
    text,
    object,
    (indent) => {
      const lines = raw.split("\n");
      const moved = lines.map((line, index) =>
        index > 0 && line.startsWith(fromIndent) ? indent + line.slice(fromIndent.length) : line,
      );
      return `${JSON.stringify(key)}: ${moved.join("\n")}`;
    },
    options,
  );
}

export function lineIndent(text: string, pos: number): string {
  return indentAt(text, pos);
}

export function appendItem(text: string, array: CstArray, value: JsonValue): string {
  const last = array.items[array.items.length - 1];
  if (!last) return splice(text, array.start, array.end, `[${formatValue(value)}]`);
  const first = array.items[0]!;
  const multiline = text.slice(array.start, first.start).includes("\n");
  const separator = multiline ? `,${newlineOf(text)}${indentAt(text, last.start)}` : ", ";
  return splice(text, last.end, last.end, `${separator}${formatValue(value)}`);
}

export function removeItem(text: string, array: CstArray, index: number): string {
  const item = array.items[index];
  if (!item) return text;
  const count = array.items.length;
  if (count === 1) return splice(text, array.start, array.end, "[]");
  if (index < count - 1) return splice(text, item.start, array.items[index + 1]!.start, "");
  return splice(text, array.items[index - 1]!.end, item.end, "");
}

export function removeMember(text: string, object: CstObject, index: number): string {
  const member = object.members[index];
  if (!member) return text;
  const count = object.members.length;
  if (count === 1) return splice(text, object.start, object.end, "{}");
  if (index < count - 1) {
    return splice(text, member.keyStart, object.members[index + 1]!.keyStart, "");
  }
  return splice(text, object.members[index - 1]!.value.end, member.value.end, "");
}
