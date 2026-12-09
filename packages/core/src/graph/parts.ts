// サブグラフ部品化（parts）の検証・展開ロジック（SPEC Phase 3）。
// `parts.<name>` で定義されたサブグラフを、`type: "part.<name>"` の使用箇所へ決定的に展開する。

import { getNodeDef } from "../nodes/registry";
import { suggest } from "./suggest";
import {
  IDENT_RE,
  type GraphParamDef,
  type GraphParamType,
  type Issue,
  type IssueCode,
  type JsonObject,
  type JsonValue,
} from "./types";

export const PART_PREFIX = "part.";

const PART_KEYS = new Set(["label", "comment", "inputs", "params", "nodes", "out", "layout"]);
const PART_RESERVED = new Set(["type", "comment", "disabled"]);

export interface ParsedPartDef {
  name: string;
  label: string;
  comment: string;
  inputs: string[];
  params: Record<string, GraphParamDef>;
  nodes: Record<string, JsonObject>;
  out: string;
}

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function addIssue(
  issues: Issue[],
  severity: "error" | "warning",
  code: IssueCode,
  path: string,
  message: string,
  hint?: string,
): void {
  issues.push({ severity, code, path, message, ...(hint ? { hint } : {}) });
}

function parsePartParam(
  partName: string,
  paramName: string,
  raw: JsonValue,
  issues: Issue[],
): GraphParamDef | null {
  const path = `parts.${partName}.params.${paramName}`;
  if (!IDENT_RE.test(paramName)) {
    addIssue(issues, "error", "E_NAME", path, `部品 "${partName}" のパラメータ名 "${paramName}" が命名規則に合いません。`);
    return null;
  }
  if (PART_RESERVED.has(paramName)) {
    addIssue(issues, "error", "E_NAME", path, `部品のパラメータ名に "${paramName}" は使えません。`);
    return null;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { name: paramName, type: "number", value: raw };
  }
  if (typeof raw === "boolean") {
    return { name: paramName, type: "bool", value: raw };
  }
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_TYPE", path, `部品パラメータ "${paramName}" は数値・真偽値・定義オブジェクトで書きます。`);
    return null;
  }
  const type = raw.type;
  if (type !== "number" && type !== "int" && type !== "bool") {
    addIssue(issues, "error", "E_TYPE", `${path}.type`, '部品パラメータの type は "number", "int", "bool" のいずれかです。');
    return null;
  }
  const value = raw.value;
  if (type === "bool") {
    if (typeof value !== "boolean") {
      addIssue(issues, "error", "E_TYPE", `${path}.value`, 'bool 型パラメータの value は true / false です。');
      return null;
    }
  } else {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      addIssue(issues, "error", "E_TYPE", `${path}.value`, `${type} 型パラメータの value は数値で書きます。`);
      return null;
    }
    if (type === "int" && !Number.isInteger(value)) {
      addIssue(issues, "error", "E_TYPE", `${path}.value`, "int 型パラメータの value は整数で書きます。");
      return null;
    }
  }
  return {
    name: paramName,
    type: type as GraphParamType,
    value,
    ...(typeof raw.min === "number" ? { min: raw.min } : {}),
    ...(typeof raw.max === "number" ? { max: raw.max } : {}),
    ...(typeof raw.unit === "string" ? { unit: raw.unit } : {}),
    ...(typeof raw.label === "string" ? { label: raw.label } : {}),
  };
}

/** ルートの `parts` セクションを解析・検証して辞書で返す。 */
export function parsePartsSection(rawParts: JsonValue | undefined, issues: Issue[]): Record<string, ParsedPartDef> {
  const result: Record<string, ParsedPartDef> = {};
  if (rawParts === undefined) return result;
  if (!isObject(rawParts)) {
    addIssue(issues, "error", "E_STRUCTURE", "parts", '"parts" はオブジェクトで書きます。');
    return result;
  }

  for (const [partName, rawPart] of Object.entries(rawParts)) {
    const pPath = `parts.${partName}`;
    if (!IDENT_RE.test(partName)) {
      addIssue(issues, "error", "E_NAME", pPath, `部品名 "${partName}" は命名規則に合いません。`, "英小文字始まりの英数字と _ で書く。");
    }
    if (!isObject(rawPart)) {
      addIssue(issues, "error", "E_STRUCTURE", pPath, `部品 "${partName}" はオブジェクトで書きます。`);
      continue;
    }

    for (const k of Object.keys(rawPart)) {
      if (!PART_KEYS.has(k)) {
        const cand = suggest(k, PART_KEYS);
        addIssue(
          issues,
          "error",
          "E_UNKNOWN_KEY",
          `${pPath}.${k}`,
          `部品 "${partName}" に未知のキー "${k}" があります。`,
          cand ? `"${cand}" を使う。` : undefined,
        );
      }
    }

    const label = typeof rawPart.label === "string" ? rawPart.label : partName;
    const comment = typeof rawPart.comment === "string" ? rawPart.comment : "";

    const inputs: string[] = [];
    if (Object.hasOwn(rawPart, "inputs")) {
      if (!Array.isArray(rawPart.inputs)) {
        addIssue(issues, "error", "E_TYPE", `${pPath}.inputs`, '"inputs" は文字列配列で書きます。');
      } else {
        const seen = new Set<string>();
        for (let i = 0; i < rawPart.inputs.length; i++) {
          const inp = rawPart.inputs[i];
          if (typeof inp !== "string" || !IDENT_RE.test(inp) || PART_RESERVED.has(inp)) {
            addIssue(issues, "error", "E_NAME", `${pPath}.inputs[${i}]`, `部品入力名 "${String(inp)}" が不正です。`);
            continue;
          }
          if (!seen.has(inp)) {
            seen.add(inp);
            inputs.push(inp);
          }
        }
      }
    }

    const params: Record<string, GraphParamDef> = {};
    if (Object.hasOwn(rawPart, "params")) {
      if (!isObject(rawPart.params)) {
        addIssue(issues, "error", "E_STRUCTURE", `${pPath}.params`, '部品の "params" はオブジェクトで書きます。');
      } else {
        for (const [k, v] of Object.entries(rawPart.params)) {
          if (inputs.includes(k)) {
            addIssue(issues, "error", "E_NAME", `${pPath}.params.${k}`, `パラメータ "${k}" は同じ部品の入力名と重複しています。`);
            continue;
          }
          const parsed = parsePartParam(partName, k, v, issues);
          if (parsed) params[k] = parsed;
        }
      }
    }

    const nodes: Record<string, JsonObject> = {};
    if (!Object.hasOwn(rawPart, "nodes") || !isObject(rawPart.nodes)) {
      addIssue(issues, "error", "E_STRUCTURE", `${pPath}.nodes`, `部品 "${partName}" に "nodes" オブジェクトがありません。`);
      continue;
    }
    for (const [innerId, rawInner] of Object.entries(rawPart.nodes)) {
      const innerPath = `${pPath}.nodes.${innerId}`;
      if (!IDENT_RE.test(innerId)) {
        addIssue(issues, "error", "E_NAME", innerPath, `部品内ノード ID "${innerId}" が命名規則に合いません。`);
      }
      if (inputs.includes(innerId)) {
        addIssue(issues, "error", "E_NAME", innerPath, `部品内ノード ID "${innerId}" が部品入力名と重複しています。`);
      }
      if (!isObject(rawInner)) {
        addIssue(issues, "error", "E_STRUCTURE", innerPath, `部品内ノード "${innerId}" はオブジェクトで書きます。`);
        continue;
      }
      const t = rawInner.type;
      if (typeof t === "string") {
        if (t.startsWith("output.") || getNodeDef(t)?.output) {
          addIssue(issues, "error", "E_OUTPUT", `${innerPath}.type`, `部品 "${partName}" の中に出力ノード（${t}）は置けません。`);
          continue;
        }
        if (t.startsWith(PART_PREFIX)) {
          addIssue(issues, "error", "E_UNKNOWN_TYPE", `${innerPath}.type`, `部品 "${partName}" の中から別の部品（${t}）は呼び出せません。`);
          continue;
        }
      }
      nodes[innerId] = rawInner;
    }

    const out = rawPart.out;
    if (typeof out !== "string" || !Object.hasOwn(nodes, out)) {
      addIssue(
        issues,
        "error",
        "E_BAD_REF",
        `${pPath}.out`,
        `部品 "${partName}" の出力ノード "out"（${JSON.stringify(out)}）が部品内 nodes に見つかりません。`,
        Object.keys(nodes).length > 0 ? `"out": "${Object.keys(nodes)[Object.keys(nodes).length - 1]}" のように指定する。` : undefined,
      );
      continue;
    }

    result[partName] = { name: partName, label, comment, inputs, params, nodes, out };
  }

  return result;
}

/** 部品内の値に含まれる `$paramName` 参照を、使用箇所の上書き値または部品既定値へ置換する。 */
function substitutePartValue(
  value: JsonValue,
  bindings: Readonly<Record<string, JsonValue>>,
  partParamNames: ReadonlySet<string>,
): JsonValue {
  if (typeof value === "string") {
    if (value.startsWith("$")) {
      const exactName = value.slice(1);
      if (partParamNames.has(exactName) && Object.hasOwn(bindings, exactName)) {
        return bindings[exactName]!;
      }
    }
    // 式内の `$paramName` を置換
    let replaced = value;
    for (const pName of partParamNames) {
      if (!Object.hasOwn(bindings, pName)) continue;
      const re = new RegExp(`\\$${pName}(?![a-zA-Z0-9_])`, "g");
      if (!re.test(replaced)) continue;
      const bound = bindings[pName]!;
      const exprSnippet =
        typeof bound === "number"
          ? bound < 0
            ? `(${bound})`
            : String(bound)
          : typeof bound === "string"
            ? `(${bound})`
            : String(bound);
      replaced = replaced.replace(re, () => exprSnippet);
    }
    return replaced;
  }
  if (Array.isArray(value)) {
    return value.map((item) => substitutePartValue(item, bindings, partParamNames));
  }
  if (isObject(value)) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = substitutePartValue(v, bindings, partParamNames);
    }
    return out;
  }
  return value;
}

/**
 * `nodes` 内の `type: "part.<name>"` ノードを通常の組み込みノード群へ展開する。
 * 展開後の出力ノードは元の使用ノード ID（`siteId`）をそのまま引き継ぐため、下流の配線・`--node`・`--layers` がすべて自然に動く。
 */
export function expandPartNodes(
  rawNodes: JsonObject,
  parts: Readonly<Record<string, ParsedPartDef>>,
  issues: Issue[],
): JsonObject {
  const expanded: JsonObject = {};
  const partNames = Object.keys(parts);

  for (const [siteId, rawNode] of Object.entries(rawNodes)) {
    if (!isObject(rawNode) || typeof rawNode.type !== "string" || !rawNode.type.startsWith(PART_PREFIX)) {
      expanded[siteId] = rawNode;
      continue;
    }

    const partName = rawNode.type.slice(PART_PREFIX.length);
    const part = parts[partName];
    const sitePath = `nodes.${siteId}`;
    if (!part) {
      const cand = suggest(partName, partNames);
      addIssue(
        issues,
        "error",
        "E_UNKNOWN_TYPE",
        `${sitePath}.type`,
        `未定義の部品 "${rawNode.type}" です。${partNames.length > 0 ? `定義済み部品: ${partNames.map((n) => `part.${n}`).join(", ")}。` : "このファイルには parts 定義がありません。"}`,
        cand ? `"part.${cand}" を使う。` : "parts セクションに部品を定義するか `segraph part import` で取り込む。",
      );
      continue;
    }

    // 使用ノードの未知キー検査
    const allowed = new Set(["type", "comment", "disabled", ...part.inputs, ...Object.keys(part.params)]);
    for (const key of Object.keys(rawNode)) {
      if (!allowed.has(key)) {
        const cand = suggest(key, [...part.inputs, ...Object.keys(part.params)]);
        addIssue(
          issues,
          "error",
          "E_UNKNOWN_KEY",
          `${sitePath}.${key}`,
          `部品ノード "${siteId}"（part.${partName}）に "${key}" というキーはありません。`,
          cand ? `"${cand}" を使う。` : undefined,
        );
      }
    }

    // 入力配線マップを構築
    const inputWireMap = new Map<string, string>();
    for (const inName of part.inputs) {
      const val = rawNode[inName];
      if (val === undefined) {
        addIssue(
          issues,
          "error",
          "E_MISSING_INPUT",
          `${sitePath}.${inName}`,
          `部品ノード "${siteId}"（part.${partName}）の必須入力 "${inName}" がつながっていません。`,
          `"${inName}": "<ノードID>" を指定する。`,
        );
      } else if (typeof val !== "string") {
        addIssue(issues, "error", "E_TYPE", `${sitePath}.${inName}`, `入力 "${inName}" にはノード ID を文字列で書きます。`);
      } else {
        inputWireMap.set(inName, val);
      }
    }

    // パラメータ束縛を構築（上書き値があれば優先、なければ部品の既定値）
    const bindings: Record<string, JsonValue> = {};
    const partParamNames = new Set(Object.keys(part.params));
    for (const [pName, pDef] of Object.entries(part.params)) {
      bindings[pName] = Object.hasOwn(rawNode, pName) ? rawNode[pName]! : pDef.value;
    }

    // バイパス（disabled: true）の場合は主入力素通しまたは無音ノードに置換
    if (rawNode.disabled === true) {
      const firstInput = part.inputs.length > 0 ? inputWireMap.get(part.inputs[0]!) : undefined;
      if (firstInput !== undefined) {
        expanded[siteId] = { type: "filter.eq3", in: firstInput, disabled: true };
      } else {
        expanded[siteId] = { type: "osc.basic", disabled: true };
      }
      continue;
    }

    // 内部ノードを展開（out ノードだけ siteId をそのまま使い、他は `${siteId}__${innerId}`）
    const idFor = (innerId: string): string => (innerId === part.out ? siteId : `${siteId}__${innerId}`);
    for (const [innerId, innerRaw] of Object.entries(part.nodes)) {
      const innerType = typeof innerRaw.type === "string" ? innerRaw.type : "";
      const innerDef = getNodeDef(innerType);
      const outObj: JsonObject = {};

      for (const [k, v] of Object.entries(innerRaw)) {
        if (k === "type" || k === "comment" || k === "disabled") {
          outObj[k] = v;
          continue;
        }
        if (innerDef && Object.hasOwn(innerDef.inputs, k) && typeof v === "string") {
          if (inputWireMap.has(v)) {
            outObj[k] = inputWireMap.get(v)!;
          } else if (Object.hasOwn(part.nodes, v)) {
            outObj[k] = idFor(v);
          } else {
            outObj[k] = v;
          }
          continue;
        }
        const sub = substitutePartValue(v, bindings, partParamNames);
        const rewriteRef = (ref: string): string =>
          inputWireMap.has(ref) ? inputWireMap.get(ref)! : Object.hasOwn(part.nodes, ref) ? idFor(ref) : ref;
        if (isObject(sub) && (typeof sub.mod === "string" || Array.isArray(sub.mods))) {
          const nextObj: JsonObject = { ...sub };
          if (typeof nextObj.mod === "string") nextObj.mod = rewriteRef(nextObj.mod);
          if (typeof nextObj.aux === "string") nextObj.aux = rewriteRef(nextObj.aux);
          if (Array.isArray(nextObj.mods)) {
            nextObj.mods = nextObj.mods.map((item) => {
              if (!isObject(item)) return item;
              const copy: JsonObject = { ...item };
              if (typeof copy.mod === "string") copy.mod = rewriteRef(copy.mod);
              if (typeof copy.aux === "string") copy.aux = rewriteRef(copy.aux);
              return copy;
            });
          }
          outObj[k] = nextObj;
        } else {
          outObj[k] = sub;
        }
      }
      expanded[idFor(innerId)] = outObj;
    }
  }

  return expanded;
}
