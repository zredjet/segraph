// サブグラフ部品化（parts）の検証・外部ハッシュ固定参照・音響契約解析・展開・フラット化ロジック（SPEC Phase 3 / Wave 25）。
// 同一ファイル内のインライン部品と、外部 *.se.json への SHA-256 固定参照（from / part / sha256 / contract）を統一的に扱う。

import { getNodeDef } from "../nodes/registry";
import { findMember, parseCst } from "../edit/cst";
import { patchValue } from "../edit/patch";
import { hashCanonicalJson, matchesSha256Prefix } from "./hash";
import { parseJson } from "./json";
import { suggest } from "./suggest";
import {
  IDENT_RE,
  type AcousticBandName,
  type GraphParamDef,
  type GraphParamType,
  type Issue,
  type IssueCode,
  type JsonObject,
  type JsonValue,
  type PartContractSpec,
  type PartFileLoader,
  type PartSiteInfo,
} from "./types";

export const PART_PREFIX = "part.";

const INLINE_PART_KEYS = new Set(["label", "comment", "inputs", "params", "nodes", "out", "layout", "contract"]);
const EXTERNAL_PART_KEYS = new Set(["from", "part", "sha256", "label", "comment", "contract"]);
const CONTRACT_KEYS = new Set([
  "peakDb",
  "rmsDb",
  "maxLeadingSilenceMs",
  "maxDurationMs",
  "dominantBands",
  "maxDcOffset",
  "maxMonoLossDb",
]);
const VALID_BANDS = new Set<AcousticBandName>(["sub", "bass", "lowMid", "mid", "presence", "air"]);
const PART_RESERVED = new Set(["type", "comment", "disabled"]);

export interface ParsedPartDef {
  name: string;
  label: string;
  comment: string;
  inputs: string[];
  params: Record<string, GraphParamDef>;
  nodes: Record<string, JsonObject>;
  out: string;
  contract?: PartContractSpec;
  /** 外部参照で解決された場合の参照元ファイル（相対パス）。 */
  from?: string;
  /** 外部参照元の部品名。 */
  sourcePart?: string;
  /** 外部参照部品の正規化 SHA-256（64 桁 hex）。 */
  sha256?: string;
}

export interface ParsePartsOptions {
  /** 外部 *.se.json を読み込むローダー（省略時は外部参照がある場合にエラー報告）。 */
  readonly partLoader?: PartFileLoader;
  /** 循環検出用の現在ファイル識別キー。 */
  readonly currentKey?: string;
  /** 循環検出スタック（`${fileKey}#${partName}`）。 */
  readonly activeStack?: readonly string[];
  /** true のとき sha256 不一致をエラーにせず、解析結果へ実測 sha256 を格納する（`part lock` プレビュー用）。 */
  readonly allowHashMismatch?: boolean;
}

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNum(v: JsonValue | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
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

/** 部品の機能本体（layout / comment / label を除く）から正規化 SHA-256（64 桁 hex）を算出する。 */
export function computePartSha256(rawPart: JsonObject): string {
  const functional: JsonObject = {
    inputs: rawPart.inputs ?? [],
    params: rawPart.params ?? {},
    nodes: rawPart.nodes ?? {},
    out: rawPart.out ?? "",
  };
  return hashCanonicalJson(functional);
}

/** 相対パーツパスの構文安全性を検証する（絶対パス・URL・バックスラッシュ禁止、.se.json 必須）。 */
export function validateExternalPartPath(relPath: string): string | null {
  if (relPath.trim().length === 0) return "参照先パスが空です。";
  if (relPath.includes("\\")) return 'パス区切りには "/" を使ってください。';
  if (relPath.startsWith("/") || /^[a-zA-Z]:/.test(relPath) || relPath.includes("://")) {
    return "絶対パスや URL は指定できません。グラフファイルからの相対パスを書いてください。";
  }
  if (!relPath.toLowerCase().endsWith(".se.json")) {
    return '外部部品の参照先は "*.se.json" ファイルである必要があります。';
  }
  return null;
}

/** 2 つの相対パスを POSIX 形式で結合・正規化する（コア内での外部パーツ連鎖参照用）。 */
export function joinRelativePosix(baseFile: string, relTarget: string): string {
  const baseParts = baseFile.split("/");
  baseParts.pop(); // ファイル名部分を除去
  const targetParts = relTarget.split("/");
  const stack: string[] = [];
  for (const seg of [...baseParts, ...targetParts]) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else {
        stack.push("..");
      }
    } else {
      stack.push(seg);
    }
  }
  return stack.join("/");
}

/** `contract` 音響契約オブジェクトを解析・検証する。 */
export function parsePartContract(raw: JsonValue | undefined, path: string, issues: Issue[]): PartContractSpec | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_STRUCTURE", path, '"contract" はオブジェクトで書きます。');
    return undefined;
  }
  for (const k of Object.keys(raw)) {
    if (!CONTRACT_KEYS.has(k)) {
      const cand = suggest(k, CONTRACT_KEYS);
      addIssue(
        issues,
        "error",
        "E_UNKNOWN_KEY",
        `${path}.${k}`,
        `音響契約 "contract" に未知のキー "${k}" があります。`,
        cand ? `"${cand}" を使う。` : undefined,
      );
    }
  }

  let peakDb: readonly [number, number] | undefined;
  if (Object.hasOwn(raw, "peakDb")) {
    const v = raw.peakDb;
    if (!Array.isArray(v) || v.length !== 2 || !isFiniteNum(v[0]) || !isFiniteNum(v[1]) || v[0] > v[1]) {
      addIssue(issues, "error", "E_TYPE", `${path}.peakDb`, '"peakDb" は [minDb, maxDb]（min <= max）の 2 要素数値配列で書きます。');
    } else {
      peakDb = [v[0], v[1]];
    }
  }

  let rmsDb: readonly [number, number] | undefined;
  if (Object.hasOwn(raw, "rmsDb")) {
    const v = raw.rmsDb;
    if (!Array.isArray(v) || v.length !== 2 || !isFiniteNum(v[0]) || !isFiniteNum(v[1]) || v[0] > v[1]) {
      addIssue(issues, "error", "E_TYPE", `${path}.rmsDb`, '"rmsDb" は [minDb, maxDb]（min <= max）の 2 要素数値配列で書きます。');
    } else {
      rmsDb = [v[0], v[1]];
    }
  }

  let maxLeadingSilenceMs: number | undefined;
  if (Object.hasOwn(raw, "maxLeadingSilenceMs")) {
    if (!isFiniteNum(raw.maxLeadingSilenceMs) || raw.maxLeadingSilenceMs < 0) {
      addIssue(issues, "error", "E_RANGE", `${path}.maxLeadingSilenceMs`, '"maxLeadingSilenceMs" は 0 以上の数値（ms）で書きます。');
    } else {
      maxLeadingSilenceMs = raw.maxLeadingSilenceMs;
    }
  }

  let maxDurationMs: number | undefined;
  if (Object.hasOwn(raw, "maxDurationMs")) {
    if (!isFiniteNum(raw.maxDurationMs) || raw.maxDurationMs <= 0) {
      addIssue(issues, "error", "E_RANGE", `${path}.maxDurationMs`, '"maxDurationMs" は正の数値（ms）で書きます。');
    } else {
      maxDurationMs = raw.maxDurationMs;
    }
  }

  let dominantBands: AcousticBandName[] | undefined;
  if (Object.hasOwn(raw, "dominantBands")) {
    const v = raw.dominantBands;
    if (!Array.isArray(v) || v.length === 0) {
      addIssue(issues, "error", "E_TYPE", `${path}.dominantBands`, '"dominantBands" は帯域名の 1 要素以上配列で書きます。');
    } else {
      const list: AcousticBandName[] = [];
      for (let i = 0; i < v.length; i++) {
        const item = v[i];
        if (typeof item !== "string" || !VALID_BANDS.has(item as AcousticBandName)) {
          const cand = typeof item === "string" ? suggest(item, VALID_BANDS) : undefined;
          addIssue(
            issues,
            "error",
            "E_TYPE",
            `${path}.dominantBands[${i}]`,
            `未知の帯域名 "${String(item)}" です。使える値: sub, bass, lowMid, mid, presence, air。`,
            cand ? `"${cand}" を使う。` : undefined,
          );
        } else {
          list.push(item as AcousticBandName);
        }
      }
      if (list.length > 0) dominantBands = list;
    }
  }

  let maxDcOffset: number | undefined;
  if (Object.hasOwn(raw, "maxDcOffset")) {
    if (!isFiniteNum(raw.maxDcOffset) || raw.maxDcOffset < 0 || raw.maxDcOffset > 1) {
      addIssue(issues, "error", "E_RANGE", `${path}.maxDcOffset`, '"maxDcOffset" は 0〜1 の数値で書きます。');
    } else {
      maxDcOffset = raw.maxDcOffset;
    }
  }

  let maxMonoLossDb: number | undefined;
  if (Object.hasOwn(raw, "maxMonoLossDb")) {
    if (!isFiniteNum(raw.maxMonoLossDb) || raw.maxMonoLossDb < 0) {
      addIssue(issues, "error", "E_RANGE", `${path}.maxMonoLossDb`, '"maxMonoLossDb" は 0 以上の数値（dB）で書きます。');
    } else {
      maxMonoLossDb = raw.maxMonoLossDb;
    }
  }

  return {
    ...(peakDb ? { peakDb } : {}),
    ...(rmsDb ? { rmsDb } : {}),
    ...(maxLeadingSilenceMs !== undefined ? { maxLeadingSilenceMs } : {}),
    ...(maxDurationMs !== undefined ? { maxDurationMs } : {}),
    ...(dominantBands ? { dominantBands } : {}),
    ...(maxDcOffset !== undefined ? { maxDcOffset } : {}),
    ...(maxMonoLossDb !== undefined ? { maxMonoLossDb } : {}),
  };
}

function mergeContracts(base?: PartContractSpec, override?: PartContractSpec): PartContractSpec | undefined {
  if (!base && !override) return undefined;
  return {
    ...(base ?? {}),
    ...(override ?? {}),
  };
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

function parseInlinePartObject(
  partName: string,
  rawPart: JsonObject,
  pPath: string,
  issues: Issue[],
): ParsedPartDef | null {
  for (const k of Object.keys(rawPart)) {
    if (!INLINE_PART_KEYS.has(k)) {
      const cand = suggest(k, INLINE_PART_KEYS);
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
  const contract = parsePartContract(rawPart.contract, `${pPath}.contract`, issues);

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
    return null;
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
    return null;
  }

  return {
    name: partName,
    label,
    comment,
    inputs,
    params,
    nodes,
    out,
    ...(contract ? { contract } : {}),
    sha256: computePartSha256(rawPart),
  };
}

function resolveExternalPartRef(
  localName: string,
  rawRef: JsonObject,
  pPath: string,
  issues: Issue[],
  options: ParsePartsOptions,
): ParsedPartDef | null {
  for (const k of Object.keys(rawRef)) {
    if (!EXTERNAL_PART_KEYS.has(k)) {
      const cand = suggest(k, EXTERNAL_PART_KEYS);
      addIssue(
        issues,
        "error",
        "E_UNKNOWN_KEY",
        `${pPath}.${k}`,
        `外部部品参照 "${localName}" に未知のキー "${k}" があります。`,
        cand ? `"${cand}" を使う。` : undefined,
      );
    }
  }

  const fromRaw = rawRef.from;
  if (typeof fromRaw !== "string") {
    addIssue(issues, "error", "E_TYPE", `${pPath}.from`, '"from" は参照元 *.se.json の相対パス文字列で書きます。');
    return null;
  }
  const pathErr = validateExternalPartPath(fromRaw);
  if (pathErr) {
    addIssue(issues, "error", "E_PART_FILE", `${pPath}.from`, pathErr);
    return null;
  }

  const sourcePart = typeof rawRef.part === "string" && rawRef.part.length > 0 ? rawRef.part : localName;
  if (!IDENT_RE.test(sourcePart)) {
    addIssue(issues, "error", "E_NAME", `${pPath}.part`, `参照元部品名 "${sourcePart}" が命名規則に合いません。`);
    return null;
  }

  const expectedHash = rawRef.sha256;
  if (expectedHash !== undefined && typeof expectedHash !== "string") {
    addIssue(issues, "error", "E_TYPE", `${pPath}.sha256`, '"sha256" は 8〜64 桁の 16 進文字列で書きます。');
    return null;
  }
  if (typeof expectedHash === "string" && !/^[0-9a-fA-F]{8,64}$/.test(expectedHash.trim())) {
    addIssue(issues, "error", "E_PART_HASH", `${pPath}.sha256`, `不正な sha256 形式 "${expectedHash}" です（8〜64 桁の 16 進数）。`);
    return null;
  }

  const refContract = parsePartContract(rawRef.contract, `${pPath}.contract`, issues);

  if (!options.partLoader) {
    addIssue(
      issues,
      "error",
      "E_PART_FILE",
      `${pPath}.from`,
      `外部部品 "${fromRaw}#${sourcePart}" を解決するための partLoader が利用できません。`,
      "CLI またはローカルエディタ経由で実行するか、`segraph part flatten` で自己完結化する。",
    );
    return null;
  }

  const loadPath = options.currentKey ? joinRelativePosix(options.currentKey, fromRaw) : fromRaw;
  const loaded = options.partLoader(loadPath);
  if (!loaded.ok) {
    addIssue(issues, "error", "E_PART_FILE", `${pPath}.from`, loaded.message, loaded.hint);
    return null;
  }

  const targetKey = loaded.resolvedKey ?? loadPath;
  const stackToken = `${targetKey}#${sourcePart}`;
  const activeStack = options.activeStack ?? [];
  const cycleIdx = activeStack.indexOf(stackToken);
  if (cycleIdx >= 0) {
    const cyclePath = [...activeStack.slice(cycleIdx), stackToken].join(" -> ");
    addIssue(
      issues,
      "error",
      "E_CYCLE",
      `${pPath}.from`,
      `外部部品の参照に循環があります: ${cyclePath}`,
      "共有部品間の循環参照を解消する。",
    );
    return null;
  }

  const parsedTarget = parseJson(loaded.text);
  const parseErr = parsedTarget.issues.find((i) => i.severity === "error");
  if (parseErr || !isObject(parsedTarget.value)) {
    addIssue(
      issues,
      "error",
      parseErr ? parseErr.code : "E_PART_FILE",
      `${pPath}.from`,
      parseErr
        ? `参照先ファイル "${fromRaw}" に構文エラーがあります: ${parseErr.message}`
        : `参照先ファイル "${fromRaw}" を JSON オブジェクトとして読めません。`,
    );
    return null;
  }
  const targetPartsRaw = parsedTarget.value.parts;
  if (!isObject(targetPartsRaw) || !Object.hasOwn(targetPartsRaw, sourcePart)) {
    const available = isObject(targetPartsRaw) ? Object.keys(targetPartsRaw) : [];
    const cand = suggest(sourcePart, available);
    addIssue(
      issues,
      "error",
      "E_BAD_REF",
      `${pPath}.part`,
      `参照先 "${fromRaw}" に部品 "${sourcePart}" が見つかりません。`,
      cand ? `"${cand}" を使う。` : available.length > 0 ? `利用可能な部品: ${available.join(", ")}` : undefined,
    );
    return null;
  }

  const targetRawPart = targetPartsRaw[sourcePart];
  if (!isObject(targetRawPart)) {
    addIssue(issues, "error", "E_STRUCTURE", `${pPath}.part`, `参照先 "${fromRaw}#${sourcePart}" の部品定義がオブジェクトではありません。`);
    return null;
  }

  const nextStack = [...activeStack, stackToken];
  let resolved: ParsedPartDef | null = null;
  if (Object.hasOwn(targetRawPart, "from")) {
    // 連鎖参照の解決（sourcePart を基準名として引き継ぐ）
    resolved = resolveExternalPartRef(sourcePart, targetRawPart, `${pPath}(${fromRaw}#${sourcePart})`, issues, {
      ...options,
      currentKey: loadPath,
      activeStack: nextStack,
    });
  } else {
    resolved = parseInlinePartObject(sourcePart, targetRawPart, `${pPath}(${fromRaw}#${sourcePart})`, issues);
  }
  if (!resolved) return null;

  const actualHash = resolved.sha256 ?? computePartSha256(targetRawPart);
  if (expectedHash !== undefined && !matchesSha256Prefix(expectedHash, actualHash)) {
    if (!options.allowHashMismatch) {
      addIssue(
        issues,
        "error",
        "E_PART_HASH",
        `${pPath}.sha256`,
        `外部部品 "${fromRaw}#${sourcePart}" のハッシュが固定値と一致しません（期待: ${expectedHash} / 実測: ${actualHash.slice(0, 16)}）。`,
        `変更内容を確認のうえ "sha256": "${actualHash.slice(0, 16)}" へ更新するか、\`segraph part lock\` を実行する。`,
      );
      return null;
    }
  }

  return {
    ...resolved,
    name: localName,
    label: typeof rawRef.label === "string" ? rawRef.label : resolved.label,
    comment: typeof rawRef.comment === "string" ? rawRef.comment : resolved.comment,
    contract: mergeContracts(resolved.contract, refContract),
    from: fromRaw,
    sourcePart,
    sha256: actualHash,
  };
}

/** ルートの `parts` セクションを解析・検証して辞書で返す（インライン＋外部ハッシュ固定参照対応）。 */
export function parsePartsSection(
  rawParts: JsonValue | undefined,
  issues: Issue[],
  options: ParsePartsOptions = {},
): Record<string, ParsedPartDef> {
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

    if (Object.hasOwn(rawPart, "from")) {
      const resolved = resolveExternalPartRef(partName, rawPart, pPath, issues, options);
      if (resolved) result[partName] = resolved;
    } else {
      const parsed = parseInlinePartObject(partName, rawPart, pPath, issues);
      if (parsed) result[partName] = parsed;
    }
  }

  return result;
}

/** 部品内の値に含まれる `$paramName` 参照を、1 パス置換で使用箇所の上書き値または部品既定値へ置換する。 */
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
    // 1 パス正規表現置換により、呼び出し元から渡された式内の $param 名が後続の部品ローカル引数に捕捉されるのを防ぐ
    return value.replace(/\$([a-zA-Z0-9_]+)/g, (match, pName: string) => {
      if (!partParamNames.has(pName) || !Object.hasOwn(bindings, pName)) return match;
      const bound = bindings[pName]!;
      return typeof bound === "number"
        ? bound < 0
          ? `(${bound})`
          : String(bound)
        : typeof bound === "string"
          ? `(${bound})`
          : String(bound);
    });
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

/** 部品定義側の mod / aux 参照だけを展開先 ID へリライトする（呼び出し元から差し込まれた mod 参照は捕捉しない）。 */
function rewritePartInternalModRefs(value: JsonValue, rewriteRef: (ref: string) => string): JsonValue {
  if (!isObject(value) || (typeof value.mod !== "string" && !Array.isArray(value.mods))) {
    return value;
  }
  const nextObj: JsonObject = { ...value };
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
  return nextObj;
}

/**
 * `nodes` 内の `type: "part.<name>"` ノードを通常の組み込みノード群へ展開する。
 * 展開後の出力ノードは元の使用ノード ID（`siteId`）をそのまま引き継ぐため、下流の配線・`--node`・`--layers`・音響契約検査がすべて自然に動く。
 */
export function expandPartNodes(
  rawNodes: JsonObject,
  parts: Readonly<Record<string, ParsedPartDef>>,
  issues: Issue[],
  outSites?: PartSiteInfo[],
): JsonObject {
  const expanded: JsonObject = {};
  const partNames = Object.keys(parts);
  const rootIds = new Set(Object.keys(rawNodes));
  const claimedExpandedIds = new Set<string>();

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

    const partHasMonitorParamOrInput = Object.hasOwn(part.params, "monitorOnly") || part.inputs.includes("monitorOnly");
    const allowed = new Set(["type", "comment", "disabled", "monitorOnly", ...part.inputs, ...Object.keys(part.params)]);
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

    if (Object.hasOwn(rawNode, "disabled") && typeof rawNode.disabled !== "boolean") {
      addIssue(issues, "error", "E_TYPE", `${sitePath}.disabled`, '"disabled" は true / false で書きます。');
    }
    if (!partHasMonitorParamOrInput && Object.hasOwn(rawNode, "monitorOnly") && typeof rawNode.monitorOnly !== "boolean") {
      addIssue(issues, "error", "E_TYPE", `${sitePath}.monitorOnly`, '"monitorOnly" は true / false で書きます。');
    }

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

    const bindings: Record<string, JsonValue> = {};
    const partParamNames = new Set(Object.keys(part.params));
    for (const [pName, pDef] of Object.entries(part.params)) {
      bindings[pName] = Object.hasOwn(rawNode, pName) ? rawNode[pName]! : pDef.value;
    }

    const firstInput = part.inputs.length > 0 ? inputWireMap.get(part.inputs[0]!) : undefined;
    const siteMonitorOnly = !partHasMonitorParamOrInput && rawNode.monitorOnly === true;

    if (outSites) {
      outSites.push({
        siteId,
        partName,
        ...(part.contract ? { contract: part.contract } : {}),
        ...(part.from ? { from: part.from } : {}),
        ...(part.sourcePart ? { sourcePart: part.sourcePart } : {}),
        ...(part.sha256 ? { sha256: part.sha256 } : {}),
        ...(rawNode.disabled === true ? { disabled: true } : {}),
        ...(siteMonitorOnly ? { monitorOnly: true, bypassSource: firstInput ?? "" } : {}),
      });
    }

    if (rawNode.disabled === true) {
      if (firstInput !== undefined) {
        expanded[siteId] = { type: "filter.eq3", in: firstInput, disabled: true };
      } else {
        expanded[siteId] = { type: "osc.basic", disabled: true };
      }
      continue;
    }

    const idFor = (innerId: string): string => (innerId === part.out ? siteId : `${siteId}__${innerId}`);
    const rewriteRef = (ref: string): string =>
      inputWireMap.has(ref) ? inputWireMap.get(ref)! : Object.hasOwn(part.nodes, ref) ? idFor(ref) : ref;

    // 展開後 ID が既存のルートノード ID または他サイト展開 ID と衝突しないことを事前検証
    let hasCollision = false;
    for (const innerId of Object.keys(part.nodes)) {
      if (innerId === part.out) continue;
      const genId = idFor(innerId);
      if (rootIds.has(genId) || claimedExpandedIds.has(genId)) {
        addIssue(
          issues,
          "error",
          "E_NAME",
          sitePath,
          `部品 "${siteId}" の展開ノード ID "${genId}" が既存ノード ID と衝突しています。`,
          `ノード "${genId}" または "${siteId}" を別名へ変更する。`,
        );
        hasCollision = true;
      } else {
        claimedExpandedIds.add(genId);
      }
    }
    if (hasCollision) continue;

    for (const [innerId, innerRaw] of Object.entries(part.nodes)) {
      const innerType = typeof innerRaw.type === "string" ? innerRaw.type : "";
      const innerDef = getNodeDef(innerType);
      const outObj: JsonObject = {};

      for (const [k, v] of Object.entries(innerRaw)) {
        if (k === "type" || k === "comment" || k === "disabled" || k === "monitorOnly") {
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
        // 部品定義側の内部 mod 参照を先にリライトしてから呼び出し元パラメータを差し込むことで、
        // 呼び出し元の { "mod": "ctrl" } が部品内部ノードに誤捕捉されるのを防ぐ
        const preRewritten = rewritePartInternalModRefs(v, rewriteRef);
        outObj[k] = substitutePartValue(preRewritten, bindings, partParamNames);
      }
      expanded[idFor(innerId)] = outObj;
    }
  }

  return expanded;
}

/** グラフ内の外部参照 `parts` をすべてインライン部品定義へ展開した自己完結 JSON 文字列を生成する（CST 最小差分対応）。 */
export function flattenExternalPartsText(
  text: string,
  partLoader: PartFileLoader,
): { ok: true; text: string; flattenedParts: string[] } | { ok: false; issues: Issue[] } {
  const parsed = parseJson(text);
  if (parsed.issues.some((i) => i.severity === "error") || !isObject(parsed.value)) {
    return { ok: false, issues: parsed.issues };
  }
  const issues: Issue[] = [...parsed.issues];
  const rawParts = parsed.value.parts;
  if (!isObject(rawParts)) {
    return { ok: true, text, flattenedParts: [] };
  }
  const resolved = parsePartsSection(rawParts, issues, { partLoader });
  if (issues.some((i) => i.severity === "error")) {
    return { ok: false, issues };
  }

  const inlineMap = new Map<string, JsonObject>();
  const flattenedParts: string[] = [];
  for (const [name, rawEntry] of Object.entries(rawParts)) {
    const def = resolved[name];
    if (isObject(rawEntry) && Object.hasOwn(rawEntry, "from") && def) {
      const paramObj: JsonObject = {};
      for (const [pk, pd] of Object.entries(def.params)) {
        paramObj[pk] = {
          type: pd.type,
          value: pd.value,
          ...(pd.min !== undefined ? { min: pd.min } : {}),
          ...(pd.max !== undefined ? { max: pd.max } : {}),
          ...(pd.unit !== undefined ? { unit: pd.unit } : {}),
          ...(pd.label !== undefined ? { label: pd.label } : {}),
        };
      }
      const inlineObj: JsonObject = {
        label: def.label,
        ...(def.comment ? { comment: def.comment } : {}),
        ...(def.inputs.length > 0 ? { inputs: def.inputs } : {}),
        ...(Object.keys(paramObj).length > 0 ? { params: paramObj } : {}),
        ...(def.contract ? { contract: def.contract as unknown as JsonValue } : {}),
        nodes: def.nodes,
        out: def.out,
      };
      inlineMap.set(name, inlineObj);
      flattenedParts.push(name);
    }
  }

  if (flattenedParts.length === 0) {
    return { ok: true, text, flattenedParts: [] };
  }

  // CST 最小差分で対象 parts.<name> のみを差し替える（未編集行をそのまま保持）
  let curText = text;
  for (const name of flattenedParts) {
    const cst = parseCst(curText);
    if (cst?.kind !== "object") break;
    const partsObj = findMember(cst, "parts")?.value;
    if (partsObj?.kind !== "object") break;
    const targetMember = findMember(partsObj, name);
    if (!targetMember) continue;
    curText = patchValue(curText, targetMember.value, inlineMap.get(name)!);
  }
  return { ok: true, text: curText, flattenedParts };
}
