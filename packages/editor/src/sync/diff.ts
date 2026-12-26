// 外部変更（AI や別ツールによるファイル更新）の差分を人間向けの日本語サマリーにする。

import { getNodeDef, getRawNodeParamValue, resolveCanonicalParamName, type JsonObject, type JsonValue } from "@segraph/core";
import { shortLabel } from "../model/labels";

export interface Changes {
  lines: string[];
  nodes: string[];
}

const MAX_LINES = 4;

const AUDIO_LABELS: Record<string, string> = {
  duration: "長さ (s)",
  sampleRate: "サンプルレート",
  channels: "チャンネル数",
  loop: "ループ",
};

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function section(root: JsonObject, key: string): JsonObject {
  const value = root[key];
  return isObject(value) ? value : {};
}

function same(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function brief(value: JsonValue | undefined): string | null {
  if (typeof value === "number") return String(Number(value.toFixed(4)));
  if (typeof value === "boolean") return value ? "オン" : "オフ";
  if (typeof value === "string") return value.length <= 24 ? value : null;
  return null;
}

function changed(subject: string, before: JsonValue | undefined, after: JsonValue | undefined): string {
  const from = brief(before);
  const to = brief(after);
  return from !== null && to !== null ? `${subject}が ${from} → ${to} になりました。` : `${subject}が変わりました。`;
}

function paramValue(entry: JsonValue | undefined): JsonValue | undefined {
  return isObject(entry) ? entry.value : entry;
}

export function describeChanges(beforeText: string, afterText: string): Changes {
  let before: JsonValue;
  let after: JsonValue;
  try {
    before = JSON.parse(beforeText) as JsonValue;
    after = JSON.parse(afterText) as JsonValue;
  } catch {
    return { lines: [], nodes: [] };
  }
  if (!isObject(before) || !isObject(after)) return { lines: [], nodes: [] };

  const lines: string[] = [];
  const nodes: string[] = [];

  const oldNodes = section(before, "nodes");
  const newNodes = section(after, "nodes");
  for (const [id, node] of Object.entries(newNodes)) {
    const old = oldNodes[id];
    if (old === undefined) {
      lines.push(`ノード ${id} が追加されました。`);
      nodes.push(id);
      continue;
    }
    if (same(old, node) || !isObject(old) || !isObject(node)) {
      if (!same(old, node)) nodes.push(id);
      continue;
    }
    nodes.push(id);
    if (old.type !== node.type) {
      lines.push(`${id} の種類が ${String(old.type)} → ${String(node.type)} になりました。`);
      continue;
    }
    const def = getNodeDef(String(node.type));
    const canonicalKeys = new Set<string>();
    for (const k of [...Object.keys(old), ...Object.keys(node)]) {
      canonicalKeys.add((def && resolveCanonicalParamName(def, k)) ?? k);
    }
    for (const key of canonicalKeys) {
      if (key === "comment") {
        if (!same(old.comment, node.comment)) lines.push(`${id} のコメントが変わりました。`);
        continue;
      }
      if (key === "disabled") {
        if (!same(old.disabled, node.disabled)) {
          lines.push(`${id} のバイパスが ${node.disabled === true ? "オン" : "オフ"} になりました。`);
        }
        continue;
      }
      const input = def?.inputs[key];
      const param = def?.params[key];
      const oldVal = param ? getRawNodeParamValue(old, key, param) : old[key];
      const newVal = param ? getRawNodeParamValue(node, key, param) : node[key];
      if (same(oldVal, newVal)) continue;
      const label = input ? shortLabel(input.doc) : param ? shortLabel(param.doc) : key;
      if (input) {
        const from = typeof oldVal === "string" ? oldVal : "未接続";
        const to = typeof newVal === "string" ? newVal : "未接続";
        lines.push(`${id}.${key} の接続が ${from} → ${to} になりました。`);
        continue;
      }
      const fallback = param && "default" in param ? (param.default as JsonValue) : undefined;
      lines.push(changed(`${id} の${label}`, oldVal ?? fallback, newVal ?? fallback));
    }
  }
  for (const id of Object.keys(oldNodes)) {
    if (newNodes[id] === undefined) lines.push(`ノード ${id} が削除されました。`);
  }

  const oldParams = section(before, "params");
  const newParams = section(after, "params");
  for (const [name, entry] of Object.entries(newParams)) {
    const old = oldParams[name];
    const label = isObject(entry) && typeof entry.label === "string" ? `調整値「${entry.label}」` : `調整値 $${name}`;
    if (old === undefined) lines.push(`${label}が追加されました。`);
    else if (!same(paramValue(old), paramValue(entry))) lines.push(changed(label, paramValue(old), paramValue(entry)));
    else if (!same(old, entry)) lines.push(`${label}の設定が変わりました。`);
  }
  for (const name of Object.keys(oldParams)) {
    if (newParams[name] === undefined) lines.push(`調整値 $${name} が削除されました。`);
  }

  const oldAudio = section(before, "audio");
  const newAudio = section(after, "audio");
  for (const key of new Set([...Object.keys(oldAudio), ...Object.keys(newAudio)])) {
    if (!same(oldAudio[key], newAudio[key])) {
      lines.push(changed(`音声設定の${AUDIO_LABELS[key] ?? key}`, oldAudio[key], newAudio[key]));
    }
  }
  if (!same(before.description, after.description)) lines.push("説明が変わりました。");
  if (lines.length === 0 && !same(before.layout, after.layout)) lines.push("ノードの配置が変わりました。");
  if (lines.length === 0) lines.push("整形のみ変更されました（グラフ内容は同じ）。");

  if (lines.length > MAX_LINES) {
    const rest = lines.length - (MAX_LINES - 1);
    lines.splice(MAX_LINES - 1, rest, `ほか ${rest} 件の変更があります。`);
  }
  return { lines, nodes };
}
