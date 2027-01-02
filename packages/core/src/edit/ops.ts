// グラフファイル（*.se.json）への CST 最小差分編集操作。
// すべての関数は「元の JSON 文字列 → 書き換えた JSON 文字列」の純粋関数で、未編集行は 1 バイトも変えない。

import { IDENT_RE, type JsonObject, type JsonValue } from "../graph/types";
import type { RhythmInversionResult } from "../dsp/surface";
import { PART_PREFIX, parsePartsSection, type ParsedPartDef } from "../graph/parts";
import { resolveCanonicalParamName, type InputSpec, type NodeDef, type ParamSpec } from "../nodes/define";
import { getNodeDef } from "../nodes/registry";
import { findMember, parseCst, valueOf, type CstMember, type CstNode, type CstObject } from "./cst";
import { formatValue, insertMember, insertRawMember, lineIndent, patchValue, removeMember, replaceValue } from "./patch";

export type EditErrorCode =
  | "E_EDIT_FILE"
  | "E_EDIT_TARGET"
  | "E_EDIT_NAME"
  | "E_EDIT_CYCLE"
  | "E_EDIT_CONFLICT";

export class EditError extends Error {
  constructor(
    readonly code: EditErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "EditError";
  }
}

const TOP_ORDER = ["version", "description", "audio", "params", "vars", "parts", "variants", "motion", "direction", "nodes", "layout"];
const AUDIO_ORDER = ["duration", "sampleRate", "channels", "loop"];
const PARAM_ORDER = ["type", "value", "min", "max", "unit", "label"];

type SpanEdit = { start: number; end: number; insert: string };

function root(text: string): CstObject {
  const cst = parseCst(text);
  if (cst?.kind !== "object") throw new EditError("E_EDIT_FILE", "ファイルが JSON のオブジェクトとして読めません。");
  return cst;
}

function section(text: string, key: string): CstObject | undefined {
  const value = findMember(root(text), key)?.value;
  return value?.kind === "object" ? value : undefined;
}

function nodesObj(text: string): CstObject {
  const value = section(text, "nodes");
  if (!value) throw new EditError("E_EDIT_FILE", '"nodes" がありません。');
  return value;
}

function nodeMember(text: string, id: string): CstMember & { value: CstObject } {
  const member = findMember(nodesObj(text), id);
  if (member?.value.kind !== "object") throw new EditError("E_EDIT_TARGET", `ノード "${id}" がありません。`);
  return member as CstMember & { value: CstObject };
}

function stringAt(text: string, node: CstNode | undefined): string | undefined {
  return node?.kind === "string" ? (valueOf(text, node) as string) : undefined;
}

/** ParsedPartDef を GUI・CST 編集でそのまま扱える仮想 NodeDef に変換する。 */
export function partToNodeDef(part: ParsedPartDef): NodeDef {
  const inputs: Record<string, InputSpec> = {};
  for (const name of part.inputs) {
    inputs[name] = { doc: `部品入力 ${name}` };
  }
  const params: Record<string, ParamSpec> = {};
  for (const [name, pDef] of Object.entries(part.params)) {
    if (pDef.type === "bool") {
      params[name] = { kind: "bool", default: pDef.value === true, doc: pDef.label ?? name };
    } else if (pDef.type === "int") {
      params[name] = {
        kind: "int",
        default: typeof pDef.value === "number" ? Math.round(pDef.value) : 0,
        min: pDef.min ?? 0,
        max: pDef.max ?? 999,
        hardMin: -1_000_000,
        hardMax: 1_000_000,
        doc: pDef.label ?? name,
      };
    } else {
      params[name] = {
        kind: "number",
        default: typeof pDef.value === "number" ? pDef.value : 0,
        min: pDef.min ?? 0,
        max: pDef.max ?? 1,
        hardMin: -1_000_000,
        hardMax: 1_000_000,
        ...(pDef.unit ? { unit: pDef.unit } : {}),
        animatable: false,
        doc: pDef.label ?? name,
      };
    }
  }
  return {
    type: `${PART_PREFIX}${part.name}`,
    summary: part.comment || `部品「${part.label}」`,
    inputs,
    params,
  };
}

function resolveTypeDef(text: string, type: string | undefined): NodeDef | undefined {
  if (type === undefined) return undefined;
  const builtin = getNodeDef(type);
  if (builtin) return builtin;
  if (!type.startsWith(PART_PREFIX)) return undefined;
  const partName = type.slice(PART_PREFIX.length);
  const partsSec = section(text, "parts");
  const member = findMember(partsSec, partName);
  if (!member || member.value.kind !== "object") return undefined;
  const parsed = parsePartsSection({ [partName]: valueOf(text, member.value) as JsonValue }, []);
  const def = parsed[partName];
  return def ? partToNodeDef(def) : undefined;
}

function defOf(text: string, node: CstObject): NodeDef | undefined {
  const type = stringAt(text, findMember(node, "type")?.value);
  return resolveTypeDef(text, type);
}

function isOutputType(type: string | undefined): boolean {
  if (type === undefined) return false;
  return getNodeDef(type)?.output === true || type.startsWith("output.");
}

function insertIndex(object: CstObject, order: readonly string[], key: string): number {
  const rank = (name: string): number => {
    const idx = order.indexOf(name);
    return idx < 0 ? order.length - 1.5 : idx;
  };
  const mine = rank(key);
  const idx = object.members.findIndex((member) => rank(member.key) > mine);
  return idx < 0 ? object.members.length : idx;
}

function nodeKeyOrder(def: NodeDef | undefined): string[] {
  return ["type", ...Object.keys(def?.inputs ?? {}), ...Object.keys(def?.params ?? {}), "disabled", "monitorOnly", "comment"];
}

function setMember(
  text: string,
  object: CstObject,
  order: readonly string[],
  key: string,
  value: JsonValue | undefined,
): string {
  const idx = object.members.findLastIndex((member) => member.key === key);
  if (value === undefined) return idx < 0 ? text : removeMember(text, object, idx);
  if (idx >= 0) return patchValue(text, object.members[idx]!.value, value);
  return insertMember(text, object, key, value, { index: insertIndex(object, order, key) });
}

function applyEdits(text: string, edits: readonly SpanEdit[]): string {
  const dedup = new Map<string, SpanEdit>();
  for (const edit of edits) {
    const key = `${edit.start}:${edit.end}`;
    const prev = dedup.get(key);
    if (prev && prev.insert !== edit.insert) {
      throw new EditError("E_EDIT_CONFLICT", `重複する編集範囲 (${edit.start}..${edit.end}) で矛盾した置換が指定されました。`);
    }
    dedup.set(key, edit);
  }
  const sorted = [...dedup.values()].sort((a, b) => b.start - a.start || b.end - a.end);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.end > sorted[i - 1]!.start) {
      throw new EditError("E_EDIT_CONFLICT", `編集範囲が重なっています (${sorted[i]!.start}..${sorted[i]!.end} と ${sorted[i - 1]!.start}..${sorted[i - 1]!.end})。`);
    }
  }
  let result = text;
  for (const edit of sorted) {
    result = result.slice(0, edit.start) + edit.insert + result.slice(edit.end);
  }
  return result;
}

function sliceWithEdits(text: string, start: number, end: number, edits: readonly SpanEdit[]): string {
  const local = edits
    .filter((e) => e.start >= start && e.end <= end)
    .map((e) => ({ start: e.start - start, end: e.end - start, insert: e.insert }));
  return applyEdits(text.slice(start, end), local);
}

function checkNewName(kind: string, name: string, used: CstObject | undefined): void {
  if (!IDENT_RE.test(name)) {
    throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" は使えません。英小文字で始め、英数字と _ だけにしてください。`);
  }
  if (findMember(used, name)) {
    throw new EditError("E_EDIT_NAME", `${kind}の名前 "${name}" はすでに使われています。`);
  }
}

function freshNodeId(type: string, used: CstObject): string {
  const base = type.slice(type.indexOf(".") + 1);
  if (!findMember(used, base)) return base;
  for (let n = 2; ; n++) {
    const cand = `${base}${n}`;
    if (!findMember(used, cand)) return cand;
  }
}

// ---- ノード編集 ----------------------------------------------------------------------------------

/** ノードの入力・パラメータ・disabled・comment を書き換える。value === undefined でキー削除（既定値に戻す）。 */
export function setNodeValue(text: string, nodeId: string, key: string, value: JsonValue | undefined): string {
  const node = nodeMember(text, nodeId).value;
  if (key === "type") {
    throw new EditError("E_EDIT_TARGET", "ノードの type は変えられません。別のノードを追加してください。");
  }
  const def = defOf(text, node);
  const canDisable = def === undefined || !def.output;
  const canonicalParam = def !== undefined ? resolveCanonicalParamName(def, key) : undefined;
  const known =
    key === "comment" ||
    ((key === "disabled" || key === "monitorOnly") && canDisable) ||
    def === undefined ||
    Object.hasOwn(def.inputs, key) ||
    canonicalParam !== undefined;
  if (!known && value !== undefined) {
    throw new EditError("E_EDIT_TARGET", `${def!.type} に "${key}" というキーはありません。`);
  }
  const targetKey = canonicalParam ?? key;
  const normalized = (targetKey === "disabled" || targetKey === "monitorOnly") && value === false ? undefined : value;
  let curText = text;
  // 別名キーが既に書かれていた場合は重複を防ぐため削除してから正規キーへ書き戻す
  if (def !== undefined && canonicalParam !== undefined) {
    const aliases = def.params[canonicalParam]?.aliases ?? [];
    for (const alias of aliases) {
      const curNode = nodeMember(curText, nodeId).value;
      if (findMember(curNode, alias) !== undefined) {
        curText = setMember(curText, curNode, nodeKeyOrder(def), alias, undefined);
      }
    }
  }
  const latestNode = nodeMember(curText, nodeId).value;
  return setMember(curText, latestNode, nodeKeyOrder(def), targetKey, normalized);
}

/** 出力以外のノードの disabled（バイパス）を反転する。 */
export function toggleNodeDisabled(text: string, nodeId: string): string {
  const node = nodeMember(text, nodeId).value;
  const def = defOf(text, node);
  if (def?.output) throw new EditError("E_EDIT_TARGET", "出力ノードはバイパスできません。");
  const cur = findMember(node, "disabled")?.value;
  const isDisabled = cur !== undefined && valueOf(text, cur) === true;
  return setNodeValue(text, nodeId, "disabled", isDisabled ? undefined : true);
}

/** 出力以外のノードの monitorOnly（下流ソフトプルーフ専用：書き出し時自動バイパス）を反転する。 */
export function toggleNodeMonitorOnly(text: string, nodeId: string): string {
  const node = nodeMember(text, nodeId).value;
  const def = defOf(text, node);
  if (def?.output) throw new EditError("E_EDIT_TARGET", "出力ノードには monitorOnly を設定できません。");
  const cur = findMember(node, "monitorOnly")?.value;
  const isMon = cur !== undefined && valueOf(text, cur) === true;
  return setNodeValue(text, nodeId, "monitorOnly", isMon ? undefined : true);
}

function inputKeysForNode(text: string, all: CstObject, node: CstObject): string[] {
  const def = defOf(text, node);
  if (def) return Object.keys(def.inputs);
  const t = stringAt(text, findMember(node, "type")?.value);
  if (!t || !t.startsWith(PART_PREFIX)) return [];
  const nodeIds = new Set(all.members.map((m) => m.key));
  const keys: string[] = [];
  for (const m of node.members) {
    if (m.key === "type" || m.key === "comment" || m.key === "disabled" || m.key === "monitorOnly") continue;
    const s = stringAt(text, m.value);
    if (s !== undefined && nodeIds.has(s)) keys.push(m.key);
  }
  return keys;
}

function dependsOn(text: string, from: string, target: string): boolean {
  const all = nodesObj(text);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = findMember(all, id)?.value;
    if (node?.kind !== "object") continue;
    for (const input of inputKeysForNode(text, all, node)) {
      const source = stringAt(text, findMember(node, input)?.value);
      if (source !== undefined) stack.push(source);
    }
  }
  return false;
}

/** 入力ポートをつなぐ。sourceId === null で接続を外す。 */
export function connectInput(text: string, nodeId: string, input: string, sourceId: string | null): string {
  const node = nodeMember(text, nodeId).value;
  const def = defOf(text, node);
  if (!def || !Object.hasOwn(def.inputs, input)) {
    throw new EditError("E_EDIT_TARGET", `ノード "${nodeId}" に "${input}" という入力はありません。`);
  }
  if (sourceId === null) return setMember(text, node, nodeKeyOrder(def), input, undefined);
  const source = nodeMember(text, sourceId).value;
  if (isOutputType(stringAt(text, findMember(source, "type")?.value))) {
    throw new EditError("E_EDIT_TARGET", `"${sourceId}" は出力ノードなので入力につなげません。`);
  }
  if (dependsOn(text, sourceId, nodeId)) {
    throw new EditError("E_EDIT_CYCLE", `"${sourceId}" を "${nodeId}.${input}" につなぐと循環になります。`);
  }
  return setMember(text, node, nodeKeyOrder(def), input, sourceId);
}

export interface AddNodeOptions {
  id?: string;
  values?: Record<string, JsonValue>;
}

/** ノードを追加する。出力ノードより前に挿入する。 */
export function addNode(text: string, type: string, options: AddNodeOptions = {}): { text: string; id: string } {
  const def = resolveTypeDef(text, type);
  if (!def) throw new EditError("E_EDIT_TARGET", `"${type}" という種類のノードはありません。`);
  const all = nodesObj(text);
  const id = options.id ?? freshNodeId(type, all);
  if (options.id !== undefined) checkNewName("ノード", id, all);

  const rawValues = options.values ?? {};
  const values: Record<string, JsonValue> = {};
  const order = nodeKeyOrder(def);
  for (const [key, val] of Object.entries(rawValues)) {
    const canonical = resolveCanonicalParamName(def, key);
    const effectiveKey = canonical ?? key;
    if (key === "type" || !order.includes(effectiveKey)) {
      throw new EditError("E_EDIT_TARGET", `${type} に "${key}" というキーはありません。`);
    }
    if (Object.hasOwn(values, effectiveKey)) {
      throw new EditError("E_EDIT_TARGET", `${type} で "${effectiveKey}" と別名 "${key}" が重複しています。`);
    }
    values[effectiveKey] = val;
  }
  const node: Record<string, JsonValue> = { type };
  // 必須パラメータ（notes / file）が未指定なら妥当な最小値を補う
  for (const [pName, pSpec] of Object.entries(def.params)) {
    if (Object.hasOwn(values, pName)) continue;
    if (pSpec.kind === "notes") {
      node[pName] = [{ at: 0, freq: 523.25, dur: 0.12 }];
    } else if (pSpec.kind === "file") {
      node[pName] = "assets/voice-sample.wav";
    }
  }
  for (const key of order) {
    if (key !== "type" && Object.hasOwn(values, key)) node[key] = values[key]!;
  }

  let index = all.members.length;
  if (!isOutputType(type)) {
    const firstOutput = all.members.findIndex(
      (m) => m.value.kind === "object" && isOutputType(stringAt(text, findMember(m.value, "type")?.value)),
    );
    if (firstOutput >= 0) index = firstOutput;
  }
  return { text: insertMember(text, all, id, node, { index, multiline: true }), id };
}

/** ノードを削除する。下流からの入力参照・mod/aux・direction.probes・layout エントリも掃除する。 */
export function removeNode(text: string, nodeId: string): string {
  const all = nodesObj(text);
  const idx = all.members.findLastIndex((member) => member.key === nodeId);
  if (idx < 0) throw new EditError("E_EDIT_TARGET", `ノード "${nodeId}" がありません。`);
  let result = removeMember(text, all, idx);

  for (;;) {
    let changed = false;
    for (const member of nodesObj(result).members) {
      if (member.value.kind !== "object") continue;
      const curAll = nodesObj(result);
      const input = inputKeysForNode(result, curAll, member.value).find(
        (name) => stringAt(result, findMember(member.value, name)?.value) === nodeId,
      );
      if (input === undefined) continue;
      result = setMember(result, member.value, [], input, undefined);
      changed = true;
      break;
    }
    if (!changed) break;
  }

  // 下流パラメータ内の { "mod": nodeId } / mods[] / aux 参照を掃除する
  for (;;) {
    let changed = false;
    for (const member of nodesObj(result).members) {
      if (member.value.kind !== "object") continue;
      const inputKeys = new Set(inputKeysForNode(result, nodesObj(result), member.value));
      for (const pMem of member.value.members) {
        if (pMem.key === "type" || pMem.key === "comment" || inputKeys.has(pMem.key)) continue;
        if (pMem.value.kind !== "object") continue;
        const rawObj = valueOf(result, pMem.value);
        if (typeof rawObj !== "object" || rawObj === null || Array.isArray(rawObj)) continue;
        const rec = rawObj as Record<string, JsonValue>;
        let touched = false;
        if (rec.mod === nodeId) {
          const fallback = rec.base !== undefined ? rec.base : undefined;
          result = setMember(result, member.value, [], pMem.key, fallback);
          touched = true;
        } else if (rec.aux === nodeId) {
          const copy = { ...rec };
          delete copy.aux;
          result = patchValue(result, pMem.value, copy);
          touched = true;
        } else if (Array.isArray(rec.mods)) {
          const filtered = rec.mods
            .filter((item) => !(typeof item === "object" && item !== null && !Array.isArray(item) && (item as JsonObject).mod === nodeId))
            .map((item) => {
              if (typeof item === "object" && item !== null && !Array.isArray(item) && (item as JsonObject).aux === nodeId) {
                const c = { ...(item as JsonObject) };
                delete c.aux;
                return c;
              }
              return item;
            });
          if (JSON.stringify(filtered) !== JSON.stringify(rec.mods)) {
            if (filtered.length === 0) {
              const fallback = rec.base !== undefined ? rec.base : undefined;
              result = setMember(result, member.value, [], pMem.key, fallback);
            } else {
              result = patchValue(result, pMem.value, { ...rec, mods: filtered });
            }
            touched = true;
          }
        }
        if (touched) {
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
    if (!changed) break;
  }

  // direction.probes[].intervention.{mute,bypass} から削除済みノードを除去し、空介入になったプローブも掃除する
  const dirSec = section(result, "direction");
  const probesMem = findMember(dirSec, "probes");
  if (dirSec && probesMem?.value.kind === "array") {
    const rawProbes = valueOf(result, probesMem.value);
    if (Array.isArray(rawProbes)) {
      let dirty = false;
      const nextProbes: JsonValue[] = [];
      for (const item of rawProbes) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) {
          nextProbes.push(item);
          continue;
        }
        const pr = { ...(item as JsonObject) };
        if (typeof pr.intervention === "object" && pr.intervention !== null && !Array.isArray(pr.intervention)) {
          const inv = { ...(pr.intervention as JsonObject) };
          for (const k of ["mute", "bypass"] as const) {
            if (Array.isArray(inv[k])) {
              const nextArr = (inv[k] as JsonValue[]).filter((x) => x !== nodeId);
              if (nextArr.length !== (inv[k] as JsonValue[]).length) {
                dirty = true;
                if (nextArr.length > 0) inv[k] = nextArr;
                else delete inv[k];
              }
            }
          }
          const hasAny =
            (Array.isArray(inv.mute) && inv.mute.length > 0) ||
            (Array.isArray(inv.bypass) && inv.bypass.length > 0) ||
            (typeof inv.set === "object" && inv.set !== null && !Array.isArray(inv.set) && Object.keys(inv.set).length > 0);
          if (!hasAny) {
            dirty = true;
            continue;
          }
          pr.intervention = inv;
        }
        nextProbes.push(pr);
      }
      if (dirty) {
        result = setMember(result, dirSec, [], "probes", nextProbes.length > 0 ? nextProbes : undefined);
      }
    }
  }

  return removeLayoutEntry(result, nodeId);
}

/** ノード ID を変更し、下流の入力参照と layout キーも追従させる。 */
export function renameNode(text: string, oldId: string, newId: string): string {
  if (oldId === newId) return text;
  const all = nodesObj(text);
  const target = nodeMember(text, oldId);
  checkNewName("ノード", newId, all);

  const edits: SpanEdit[] = [{ start: target.keyStart, end: target.keyEnd, insert: JSON.stringify(newId) }];
  for (const member of all.members) {
    if (member.value.kind !== "object") continue;
    const inputSet = new Set(inputKeysForNode(text, all, member.value));
    for (const input of inputSet) {
      const source = findMember(member.value, input)?.value;
      if (source && stringAt(text, source) === oldId) {
        edits.push({ start: source.start, end: source.end, insert: JSON.stringify(newId) });
      }
    }
    // トップレベル入力（spectral.vocoder / distort.ringmod の "mod" 等）は上で処理済みのため、
    // パラメータ値内部の { "mod": oldId } / mods[].mod / aux 参照のみを再帰的に追従する
    const collectParamModRefs = (node: CstNode): void => {
      if (node.kind === "array") {
        for (const item of node.items) collectParamModRefs(item);
        return;
      }
      if (node.kind !== "object") return;
      for (const m of node.members) {
        if ((m.key === "mod" || m.key === "aux") && m.value.kind === "string" && stringAt(text, m.value) === oldId) {
          edits.push({ start: m.value.start, end: m.value.end, insert: JSON.stringify(newId) });
        } else {
          collectParamModRefs(m.value);
        }
      }
    };
    for (const pm of member.value.members) {
      if (pm.key === "type" || pm.key === "comment" || inputSet.has(pm.key)) continue;
      if (pm.value.kind === "object" || pm.value.kind === "array") {
        collectParamModRefs(pm.value);
      }
    }
  }
  const pos = findMember(section(text, "layout"), oldId);
  if (pos) edits.push({ start: pos.keyStart, end: pos.keyEnd, insert: JSON.stringify(newId) });
  const dirSec = section(text, "direction");
  const probesArr = findMember(dirSec, "probes")?.value;
  if (probesArr?.kind === "array") {
    for (const pr of probesArr.items) {
      if (pr.kind !== "object") continue;
      const inv = findMember(pr, "intervention")?.value;
      if (inv?.kind !== "object") continue;
      for (const k of ["mute", "bypass"] as const) {
        const arr = findMember(inv, k)?.value;
        if (arr?.kind !== "array") continue;
        for (const item of arr.items) {
          if (item.kind === "string" && stringAt(text, item) === oldId) {
            edits.push({ start: item.start, end: item.end, insert: JSON.stringify(newId) });
          }
        }
      }
    }
  }
  return applyEdits(text, edits);
}

/** 選択ノードを複製する。選択内の配線は複製先同士に張り替え、出力ノードは複製不可。 */
export function duplicateNodes(text: string, nodeIds: readonly string[]): { text: string; ids: string[] } {
  const unique = [...new Set(nodeIds)];
  if (unique.length === 0) throw new EditError("E_EDIT_TARGET", "複製するノードを選んでください。");
  const all = nodesObj(text);
  const selected = new Set(unique);
  for (const id of unique) {
    const member = nodeMember(text, id);
    if (isOutputType(stringAt(text, findMember(member.value, "type")?.value))) {
      throw new EditError("E_EDIT_TARGET", `出力ノード（${id}）は複製できません。`);
    }
  }
  const ordered = all.members.filter(
    (m): m is CstMember & { value: CstObject } => selected.has(m.key) && m.value.kind === "object",
  );
  const taken = new Set(all.members.map((m) => m.key));
  const idMap = new Map<string, string>();
  for (const member of ordered) {
    const base = member.key.replace(/\d+$/, "") || member.key;
    let id = "";
    for (let n = 2; ; n++) {
      const cand = `${base}${n}`;
      if (!taken.has(cand)) {
        id = cand;
        break;
      }
    }
    taken.add(id);
    idMap.set(member.key, id);
  }

  const built = ordered.map((member) => {
    const def = defOf(text, member.value);
    const edits: SpanEdit[] = [];
    for (const input of Object.keys(def?.inputs ?? {})) {
      const source = findMember(member.value, input)?.value;
      const sourceId = stringAt(text, source);
      const mapped = sourceId === undefined ? undefined : idMap.get(sourceId);
      if (source && mapped !== undefined) {
        edits.push({ start: source.start, end: source.end, insert: JSON.stringify(mapped) });
      }
    }
    return {
      oldId: member.key,
      id: idMap.get(member.key)!,
      raw: sliceWithEdits(text, member.value.start, member.value.end, edits),
      indent: lineIndent(text, member.keyStart),
    };
  });

  const lastSelected = all.members.reduce((last, m, idx) => (selected.has(m.key) ? idx : last), -1);
  const firstOutput = all.members.findIndex(
    (m) => m.value.kind === "object" && isOutputType(stringAt(text, findMember(m.value, "type")?.value)),
  );
  let index = lastSelected + 1;
  if (firstOutput >= 0 && index > firstOutput) index = firstOutput;

  let result = text;
  for (const entry of built) {
    result = insertRawMember(result, nodesObj(result), entry.id, entry.raw, entry.indent, { index, multiline: true });
    index++;
  }

  const layout = section(text, "layout");
  const positions: Record<string, [number, number]> = {};
  for (const entry of built) {
    const posNode = findMember(layout, entry.oldId)?.value;
    const value = posNode ? valueOf(text, posNode) : undefined;
    if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") {
      positions[entry.id] = [value[0] + 36, value[1] + 36];
    }
  }
  if (Object.keys(positions).length > 0) result = setLayout(result, positions);
  return { text: result, ids: built.map((e) => e.id) };
}

/** 既存の接続線の間に新しいノードを 1 つ挟み込む。 */
export function insertNodeOnEdge(
  text: string,
  targetId: string,
  inputName: string,
  type: string,
): { text: string; id: string } {
  const target = nodeMember(text, targetId).value;
  const targetDef = defOf(text, target);
  if (!targetDef || !Object.hasOwn(targetDef.inputs, inputName)) {
    throw new EditError("E_EDIT_TARGET", `ノード "${targetId}" に "${inputName}" という入力はありません。`);
  }
  const sourceId = stringAt(text, findMember(target, inputName)?.value);
  if (sourceId === undefined) {
    throw new EditError("E_EDIT_TARGET", `ノード "${targetId}.${inputName}" には線がつながっていません。`);
  }
  const newDef = resolveTypeDef(text, type);
  if (!newDef) throw new EditError("E_EDIT_TARGET", `"${type}" という種類のノードはありません。`);
  if (newDef.output) throw new EditError("E_EDIT_TARGET", "出力ノードは線の間に挟めません。");
  const newInput = Object.hasOwn(newDef.inputs, "in") ? "in" : Object.keys(newDef.inputs)[0];
  if (newInput === undefined) {
    throw new EditError("E_EDIT_TARGET", `"${type}" には入力がないため線の間に挟めません。`);
  }

  const layout = section(text, "layout");
  const posOf = (id: string): [number, number] | null => {
    const posNode = findMember(layout, id)?.value;
    const value = posNode ? valueOf(text, posNode) : undefined;
    return Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number"
      ? [value[0], value[1]]
      : null;
  };
  const sourcePos = posOf(sourceId);
  const targetPos = posOf(targetId);

  const added = addNode(text, type, { values: { [newInput]: sourceId } });
  let result = connectInput(added.text, targetId, inputName, added.id);
  if (sourcePos && targetPos) {
    result = setLayout(result, {
      [added.id]: [Math.round((sourcePos[0] + targetPos[0]) / 2), Math.round((sourcePos[1] + targetPos[1]) / 2)],
    });
  }
  return { text: result, id: added.id };
}

/** 直列接続された 2 つの FX ノード（firstId → secondId）の順序を最小差分で入れ替える。 */
export function swapChainNodes(text: string, firstId: string, secondId: string): string {
  if (firstId === secondId) return text;
  const firstNode = nodeMember(text, firstId).value;
  const secondNode = nodeMember(text, secondId).value;
  const firstDef = defOf(text, firstNode);
  const secondDef = defOf(text, secondNode);
  if (!firstDef || !secondDef) throw new EditError("E_EDIT_TARGET", "入れ替え対象ノードの定義が見つかりません。");
  if (firstDef.output || secondDef.output) throw new EditError("E_EDIT_TARGET", "出力ノードは入れ替えできません。");

  const mainInputOf = (def: NodeDef): string | undefined =>
    Object.hasOwn(def.inputs, "in") ? "in" : Object.keys(def.inputs)[0];
  const inA = mainInputOf(firstDef);
  const inB = mainInputOf(secondDef);
  if (!inA || !inB) throw new EditError("E_EDIT_TARGET", "入力ポートのないノードは直列入れ替えできません。");

  const prevId = stringAt(text, findMember(firstNode, inA)?.value);
  const bSrc = stringAt(text, findMember(secondNode, inB)?.value);
  if (!prevId || bSrc !== firstId) {
    throw new EditError("E_EDIT_TARGET", `"${firstId}" → "${secondId}" が直列に接続されていないため入れ替えできません。`);
  }

  // secondId の出力を受け取っている下流入力（firstId / secondId 以外）を収集
  const downstreamRefs: { nodeId: string; inputKey: string }[] = [];
  for (const m of nodesObj(text).members) {
    if (m.key === firstId || m.key === secondId || m.value.kind !== "object") continue;
    const d = defOf(text, m.value);
    if (!d) continue;
    for (const k of Object.keys(d.inputs)) {
      if (stringAt(text, findMember(m.value, k)?.value) === secondId) {
        downstreamRefs.push({ nodeId: m.key, inputKey: k });
      }
    }
  }

  let cur = setNodeValue(text, secondId, inB, prevId);
  cur = setNodeValue(cur, firstId, inA, secondId);
  for (const ref of downstreamRefs) {
    cur = setNodeValue(cur, ref.nodeId, ref.inputKey, firstId);
  }
  return cur;
}

/** 出力（または最終リミッター）の直前に FX ノードを 1 クリックで自動配線挿入する。 */
export function insertFxBeforeOutput(text: string, type: string): { text: string; id: string } {
  const nodes = nodesObj(text);
  let outId: string | null = null;
  let outSource: string | null = null;
  for (const m of nodes.members) {
    if (m.value.kind !== "object") continue;
    const t = stringAt(text, findMember(m.value, "type")?.value);
    if (isOutputType(t)) {
      outId = m.key;
      outSource = stringAt(text, findMember(m.value, "in")?.value) ?? null;
      break;
    }
  }
  if (!outId || !outSource) {
    throw new EditError("E_EDIT_TARGET", "出力ノードまたはその接続元が見つかりません。");
  }
  // 出力直前が dyn.limiter なら、リミッターの直前に挿入して安全天井を保つ
  const tailMember = findMember(nodes, outSource);
  if (tailMember?.value.kind === "object") {
    const tailType = stringAt(text, findMember(tailMember.value, "type")?.value);
    const tailIn = stringAt(text, findMember(tailMember.value, "in")?.value);
    if (tailType === "dyn.limiter" && tailIn) {
      return insertNodeOnEdge(text, outSource, "in", type);
    }
  }
  return insertNodeOnEdge(text, outId, "in", type);
}

/**
 * 新規音源ノード（osc.* / noise.* / phys.* 等）を追加し、既存の mix.layers の空きスロットまたは
 * 出力直前の新規 mix.layers へ自動合流して即座に発音できるようにする（CST 最小差分）。
 */
export function addSourceToMix(
  text: string,
  type: string,
  options: AddNodeOptions = {},
): { text: string; id: string; mixId: string | null } {
  const added = addNode(text, type, options);
  let cur = added.text;
  const newId = added.id;

  // 1. 既存の mix.layers に空きスロット（in1..in16）があればそこへ合流
  const nodes = nodesObj(cur);
  for (let idx = nodes.members.length - 1; idx >= 0; idx--) {
    const m = nodes.members[idx]!;
    if (m.value.kind !== "object") continue;
    const t = stringAt(cur, findMember(m.value, "type")?.value);
    if (t !== "mix.layers") continue;
    for (let slot = 1; slot <= 16; slot++) {
      const inKey = `in${slot}`;
      if (!findMember(m.value, inKey)) {
        cur = setNodeValue(cur, m.key, inKey, newId);
        cur = setNodeValue(cur, m.key, `gain${slot}`, -4);
        return { text: cur, id: newId, mixId: m.key };
      }
    }
  }

  // 2. mix.layers が無ければ出力（または末尾リミッター）の直前に mix.layers を自動生成して合流
  let outId: string | null = null;
  let outSource: string | null = null;
  for (const m of nodes.members) {
    if (m.value.kind !== "object") continue;
    const t = stringAt(cur, findMember(m.value, "type")?.value);
    if (isOutputType(t)) {
      outId = m.key;
      outSource = stringAt(cur, findMember(m.value, "in")?.value) ?? null;
      break;
    }
  }
  if (!outId || !outSource) {
    return { text: cur, id: newId, mixId: null };
  }

  // 出力直前が dyn.limiter ならその手前に挟む
  let targetId = outId;
  let prevSource = outSource;
  const tailMember = findMember(nodes, outSource);
  if (tailMember?.value.kind === "object") {
    const tailType = stringAt(cur, findMember(tailMember.value, "type")?.value);
    const tailIn = stringAt(cur, findMember(tailMember.value, "in")?.value);
    if (tailType === "dyn.limiter" && tailIn) {
      targetId = outSource;
      prevSource = tailIn;
    }
  }

  const mixAdded = addNode(cur, "mix.layers", {
    values: { in1: prevSource, gain1: 0, in2: newId, gain2: -4 },
  });
  cur = connectInput(mixAdded.text, targetId, "in", mixAdded.id);
  return { text: cur, id: newId, mixId: mixAdded.id };
}

export interface FxChainStepSpec {
  readonly type: string;
  readonly values?: Readonly<Record<string, JsonValue>>;
}

/** 複数の FX ノードを出力（または末尾 dyn.limiter）直前へ順番通り 1 回で連続挿入する（CST 最小差分）。 */
export function insertFxChainBeforeOutput(
  text: string,
  steps: readonly FxChainStepSpec[],
): { text: string; ids: string[] } {
  let cur = text;
  const ids: string[] = [];
  for (const step of steps) {
    const ins = insertFxBeforeOutput(cur, step.type);
    cur = ins.text;
    ids.push(ins.id);
    if (step.values) {
      for (const [k, v] of Object.entries(step.values)) {
        cur = setNodeValue(cur, ins.id, k, v);
      }
    }
  }
  return { text: cur, ids };
}

/** 音源ノードを複製し、既存 mix.layers の空きスロット（または自動生成 mix.layers）へ即座に合流させる。 */
export function duplicateSourceToMix(
  text: string,
  nodeId: string,
): { text: string; id: string; mixId: string | null } {
  const dup = duplicateNodes(text, [nodeId]);
  const newId = dup.ids[0]!;
  let cur = dup.text;

  // 1. 既存の mix.layers の空きスロットを探して合流
  const nodes = nodesObj(cur);
  for (let idx = nodes.members.length - 1; idx >= 0; idx--) {
    const m = nodes.members[idx]!;
    if (m.value.kind !== "object") continue;
    const t = stringAt(cur, findMember(m.value, "type")?.value);
    if (t !== "mix.layers") continue;
    for (let slot = 1; slot <= 16; slot++) {
      const inKey = `in${slot}`;
      if (!findMember(m.value, inKey)) {
        cur = setNodeValue(cur, m.key, inKey, newId);
        cur = setNodeValue(cur, m.key, `gain${slot}`, -4);
        return { text: cur, id: newId, mixId: m.key };
      }
    }
  }

  // 2. mix.layers が無ければ出力（または末尾リミッター）手前に挟む
  let outId: string | null = null;
  let outSource: string | null = null;
  for (const m of nodes.members) {
    if (m.value.kind !== "object") continue;
    const t = stringAt(cur, findMember(m.value, "type")?.value);
    if (isOutputType(t)) {
      outId = m.key;
      outSource = stringAt(cur, findMember(m.value, "in")?.value) ?? null;
      break;
    }
  }
  if (!outId || !outSource) return { text: cur, id: newId, mixId: null };

  let targetId = outId;
  let prevSource = outSource;
  const tailMember = findMember(nodes, outSource);
  if (tailMember?.value.kind === "object") {
    const tailType = stringAt(cur, findMember(tailMember.value, "type")?.value);
    const tailIn = stringAt(cur, findMember(tailMember.value, "in")?.value);
    if (tailType === "dyn.limiter" && tailIn) {
      targetId = outSource;
      prevSource = tailIn;
    }
  }

  const mixAdded = addNode(cur, "mix.layers", {
    values: { in1: prevSource, gain1: 0, in2: newId, gain2: -4 },
  });
  cur = connectInput(mixAdded.text, targetId, "in", mixAdded.id);
  return { text: cur, id: newId, mixId: mixAdded.id };
}

/**
 * 既存ノードの type をホットスワップする（下流からの接続・共通入力・互換パラメータを自動維持し、非互換パラメータを除去）。
 * CST 最小差分で書き換えるため、他ノードや未変更行には一切触れない。
 */
export function swapNodeType(text: string, nodeId: string, newType: string): string {
  const member = nodeMember(text, nodeId);
  const newDef = resolveTypeDef(text, newType);
  if (!newDef) {
    throw new EditError("E_EDIT_TARGET", `未知のノード型 "${newType}" です。`);
  }
  const typeMember = findMember(member.value, "type");
  const oldType = stringAt(text, typeMember?.value);
  if (oldType === newType) return text;

  // 既存メンバーのスナップショットを採取
  const entries: Array<{ key: string; value: JsonValue }> = [];
  const presentKeys = new Set<string>();
  for (const m of member.value.members) {
    presentKeys.add(m.key);
    entries.push({ key: m.key, value: valueOf(text, m.value) as JsonValue });
  }

  let cur = typeMember
    ? patchValue(text, typeMember.value, newType)
    : insertMember(text, member.value, "type", newType, { index: 0 });

  let transferredMix: JsonValue | undefined;
  let transferredWet: JsonValue | undefined;

  const clampBounds = (val: number, lo: number | undefined, hi: number | undefined): number => {
    let out = val;
    if (lo !== undefined && out < lo) out = lo;
    if (hi !== undefined && out > hi) out = hi;
    return out;
  };

  const claimedCanonicals = new Set<string>();
  const removeRawKey = (rawKey: string): void => {
    const curNode = nodeMember(cur, nodeId).value;
    if (findMember(curNode, rawKey) !== undefined) {
      cur = setMember(cur, curNode, nodeKeyOrder(newDef), rawKey, undefined);
    }
  };

  for (const { key, value } of entries) {
    if (key === "type" || key === "disabled" || key === "comment" || (key === "monitorOnly" && !newDef.output)) continue;
    if (key in newDef.inputs) continue;

    const canonicalKey = resolveCanonicalParamName(newDef, key);
    const spec = canonicalKey ? newDef.params[canonicalKey] : undefined;
    if (!spec || !canonicalKey) {
      if (key === "mix" && "wet" in newDef.params && !presentKeys.has("wet")) {
        transferredWet = value;
      } else if (key === "wet" && "mix" in newDef.params && !presentKeys.has("mix")) {
        transferredMix = value;
      }
      removeRawKey(key);
      continue;
    }

    const isAlias = key !== canonicalKey;
    if (isAlias && (presentKeys.has(canonicalKey) || claimedCanonicals.has(canonicalKey))) {
      removeRawKey(key);
      continue;
    }

    let valid = true;
    let nextValue: JsonValue = value;
    if (spec.kind === "number") {
      if (typeof value === "number" && Number.isFinite(value)) {
        nextValue = clampBounds(value, spec.hardMin, spec.hardMax);
      } else if (spec.animatable !== false && (typeof value === "string" || (typeof value === "object" && value !== null))) {
        // 式・カーブ・モジュレーション定義をそのまま保持
      } else {
        valid = false;
      }
    } else if (spec.kind === "int") {
      if (typeof value === "number" && Number.isFinite(value)) {
        nextValue = clampBounds(Math.round(value), spec.hardMin, spec.hardMax);
      } else {
        valid = false;
      }
    } else if (spec.kind === "bool") {
      if (typeof value !== "boolean") valid = false;
    } else if (spec.kind === "enum") {
      if (typeof value !== "string" || !spec.values.includes(value)) valid = false;
    } else if (spec.kind === "string") {
      if (typeof value !== "string" || (spec.validate && spec.validate(value) !== null)) valid = false;
    } else if (spec.kind === "file") {
      if (typeof value !== "string") valid = false;
    } else if (spec.kind === "notes") {
      if (!Array.isArray(value)) valid = false;
    }

    if (!valid) {
      removeRawKey(key);
      continue;
    }

    claimedCanonicals.add(canonicalKey);
    if (isAlias || nextValue !== value) {
      cur = setNodeValue(cur, nodeId, canonicalKey, nextValue);
    }
  }

  if (transferredWet !== undefined) {
    const wetSpec = newDef.params.wet;
    if (wetSpec?.kind === "number") {
      if (typeof transferredWet === "number" && Number.isFinite(transferredWet)) {
        cur = setNodeValue(cur, nodeId, "wet", clampBounds(transferredWet, wetSpec.hardMin, wetSpec.hardMax));
      } else if (wetSpec.animatable !== false) {
        cur = setNodeValue(cur, nodeId, "wet", transferredWet);
      }
    }
  }
  if (transferredMix !== undefined) {
    const mixSpec = newDef.params.mix;
    if (mixSpec?.kind === "number") {
      if (typeof transferredMix === "number" && Number.isFinite(transferredMix)) {
        cur = setNodeValue(cur, nodeId, "mix", clampBounds(transferredMix, mixSpec.hardMin, mixSpec.hardMax));
      } else if (mixSpec.animatable !== false) {
        cur = setNodeValue(cur, nodeId, "mix", transferredMix);
      }
    }
  }

  return cur;
}

// ---- params 編集 --------------------------------------------------------------------------------

function paramMember(text: string, name: string): CstMember {
  const member = findMember(section(text, "params"), name);
  if (!member) throw new EditError("E_EDIT_TARGET", `params に "${name}" がありません。`);
  return member;
}

/** params の値を書き換える。長い書き方なら value のみを最小差分で更新する。 */
export function setGraphParamValue(text: string, name: string, value: number | boolean): string {
  const member = paramMember(text, name);
  if (member.value.kind !== "object") return patchValue(text, member.value, value);
  return setMember(text, member.value, PARAM_ORDER, "value", value);
}

/** params に項目を 1 つ追加する。 */
export function addGraphParam(text: string, name: string, definition: JsonValue): string {
  let result = text;
  if (!section(result, "params")) {
    const top = root(result);
    if (findMember(top, "params")) throw new EditError("E_EDIT_FILE", '"params" がオブジェクトではありません。');
    result = insertMember(result, top, "params", {}, { index: insertIndex(top, TOP_ORDER, "params"), multiline: true });
  }
  const params = section(result, "params")!;
  checkNewName("params ", name, params);
  return insertMember(result, params, name, definition, { multiline: true });
}

/** params から 1 つ削除する。空になれば params キー自体を消し、direction / variants の参照も掃除する。 */
export function removeGraphParam(text: string, name: string): string {
  const params = section(text, "params");
  const idx = params?.members.findLastIndex((member) => member.key === name) ?? -1;
  if (!params || idx < 0) throw new EditError("E_EDIT_TARGET", `params に "${name}" がありません。`);
  let result =
    params.members.length > 1
      ? removeMember(text, params, idx)
      : (() => {
          const top = root(text);
          return removeMember(
            text,
            top,
            top.members.findLastIndex((member) => member.key === "params"),
          );
        })();

  // direction.orthogonality / direction.probes[].intervention.set の参照を掃除
  const dirSec = section(result, "direction");
  if (dirSec) {
    const orthoMem = findMember(dirSec, "orthogonality");
    if (orthoMem?.value.kind === "array") {
      const arr = valueOf(result, orthoMem.value);
      if (Array.isArray(arr) && arr.includes(name)) {
        const nextOrtho = arr.filter((x) => x !== name);
        result = setMember(result, dirSec, [], "orthogonality", nextOrtho.length > 0 ? nextOrtho : undefined);
      }
    }
    const dirSec2 = section(result, "direction");
    const probesMem = findMember(dirSec2, "probes");
    if (dirSec2 && probesMem?.value.kind === "array") {
      const rawProbes = valueOf(result, probesMem.value);
      if (Array.isArray(rawProbes)) {
        let dirty = false;
        const nextProbes: JsonValue[] = [];
        for (const item of rawProbes) {
          if (typeof item !== "object" || item === null || Array.isArray(item)) {
            nextProbes.push(item);
            continue;
          }
          const pr = { ...(item as JsonObject) };
          if (typeof pr.intervention === "object" && pr.intervention !== null && !Array.isArray(pr.intervention)) {
            const inv = { ...(pr.intervention as JsonObject) };
            if (typeof inv.set === "object" && inv.set !== null && !Array.isArray(inv.set) && Object.hasOwn(inv.set, name)) {
              dirty = true;
              const nextSet = { ...(inv.set as JsonObject) };
              delete nextSet[name];
              if (Object.keys(nextSet).length > 0) inv.set = nextSet;
              else delete inv.set;
            }
            const hasAny =
              (Array.isArray(inv.mute) && inv.mute.length > 0) ||
              (Array.isArray(inv.bypass) && inv.bypass.length > 0) ||
              (typeof inv.set === "object" && inv.set !== null && !Array.isArray(inv.set) && Object.keys(inv.set).length > 0);
            if (!hasAny) {
              dirty = true;
              continue;
            }
            pr.intervention = inv;
          }
          nextProbes.push(pr);
        }
        if (dirty) {
          result = setMember(result, dirSec2, [], "probes", nextProbes.length > 0 ? nextProbes : undefined);
        }
      }
    }
  }

  // variants.<v>.<name> の上書きキーも掃除
  const varSec = section(result, "variants");
  if (varSec) {
    for (const vMem of varSec.members) {
      if (vMem.value.kind === "object" && findMember(vMem.value, name)) {
        const curVarSec = section(result, "variants")!;
        const curV = findMember(curVarSec, vMem.key)?.value;
        if (curV?.kind === "object") {
          result = setMember(result, curV, [], name, undefined);
        }
      }
    }
  }
  return result;
}

export interface GraphParamMeta {
  label?: string;
  min?: number;
  max?: number;
  unit?: string;
}

/** params の label / min / max / unit を更新する。短い書き方なら長い書き方へ昇格する。 */
export function setGraphParamMeta(text: string, name: string, meta: GraphParamMeta): string {
  const keys = ["min", "max", "unit", "label"] as const;
  const member = paramMember(text, name);
  if (member.value.kind !== "object") {
    if (keys.every((k) => meta[k] === undefined)) return text;
    const value = valueOf(text, member.value) as JsonValue;
    const type = typeof value === "boolean" ? "bool" : "number";
    const def: Record<string, JsonValue> = { type, value };
    for (const k of keys) if (meta[k] !== undefined) def[k] = meta[k]!;
    return replaceValue(text, member.value, def);
  }
  let result = text;
  for (const k of keys) {
    const cur = paramMember(result, name).value as CstObject;
    result = setMember(result, cur, PARAM_ORDER, k, meta[k]);
  }
  return result;
}

function collectStrings(node: CstNode, out: CstNode[]): void {
  if (node.kind === "string") out.push(node);
  else if (node.kind === "array") for (const item of node.items) collectStrings(item, out);
  else if (node.kind === "object") {
    for (const member of node.members) {
      if (member.key !== "type" && member.key !== "comment") collectStrings(member.value, out);
    }
  }
}

/** params の名前を変更し、全ノード内の `$名前` 参照を追従させる。 */
export function renameGraphParam(text: string, oldName: string, newName: string): string {
  if (oldName === newName) return text;
  const target = paramMember(text, oldName);
  checkNewName("params ", newName, section(text, "params"));

  const edits: SpanEdit[] = [{ start: target.keyStart, end: target.keyEnd, insert: JSON.stringify(newName) }];
  const reference = new RegExp(`\\$${oldName}(?![a-zA-Z0-9_])`, "g");
  const strings: CstNode[] = [];
  collectStrings(nodesObj(text), strings);
  const varsSec = section(text, "vars");
  if (varsSec) collectStrings(varsSec, strings);
  for (const node of strings) {
    const before = valueOf(text, node) as string;
    const after = before.replace(reference, `$${newName}`);
    if (after !== before) edits.push({ start: node.start, end: node.end, insert: JSON.stringify(after) });
  }
  // variants.<v>.<oldName> キーも追従
  const variantsSec = section(text, "variants");
  if (variantsSec) {
    for (const vMem of variantsSec.members) {
      if (vMem.value.kind !== "object") continue;
      const hit = findMember(vMem.value, oldName);
      if (hit) edits.push({ start: hit.keyStart, end: hit.keyEnd, insert: JSON.stringify(newName) });
    }
  }
  // direction.orthogonality および direction.probes[].intervention.set のパラメータ参照も追従
  const dirSec = section(text, "direction");
  const orthoArr = findMember(dirSec, "orthogonality")?.value;
  if (orthoArr?.kind === "array") {
    for (const item of orthoArr.items) {
      if (item.kind === "string" && stringAt(text, item) === oldName) {
        edits.push({ start: item.start, end: item.end, insert: JSON.stringify(newName) });
      }
    }
  }
  const probesArr = findMember(dirSec, "probes")?.value;
  if (probesArr?.kind === "array") {
    for (const pr of probesArr.items) {
      if (pr.kind !== "object") continue;
      const inv = findMember(pr, "intervention")?.value;
      const setObj = inv?.kind === "object" ? findMember(inv, "set")?.value : undefined;
      if (setObj?.kind === "object") {
        const hit = findMember(setObj, oldName);
        if (hit) edits.push({ start: hit.keyStart, end: hit.keyEnd, insert: JSON.stringify(newName) });
      }
    }
  }
  return applyEdits(text, edits);
}

/** phys.surface ノードへ invertRhythmToSurface の解（lengthMm / teethSpec / posMm keys / pressure keys）を CST 最小差分で書き戻す。 */
export function setSurfaceFromInversion(
  text: string,
  nodeId: string,
  inverted: RhythmInversionResult,
): string {
  let out = text;
  out = setNodeValue(out, nodeId, "lengthMm", inverted.lengthMm);
  out = setNodeValue(out, nodeId, "autoScan", false);
  out = setNodeValue(out, nodeId, "direction", "forward");
  out = setNodeValue(out, nodeId, "teethSpec", inverted.teethSpec);
  out = setNodeValue(out, nodeId, "posMm", {
    keys: inverted.posKeys.map(([t, x]) => [t, x]),
  });
  if (inverted.pressureKeys.length >= 2) {
    out = setNodeValue(out, nodeId, "pressure", {
      keys: inverted.pressureKeys.map(([t, p]) => [t, p]),
    });
  }
  return out;
}

/** params 参照を現在の定数値に展開する（削除前の安全操作用）。 */
export function inlineGraphParam(text: string, name: string): string {
  const member = paramMember(text, name);
  const valueNode = member.value.kind === "object" ? findMember(member.value, "value")?.value : member.value;
  if (!valueNode) throw new EditError("E_EDIT_TARGET", `params "${name}" に value がありません。`);
  const value = valueOf(text, valueNode) as JsonValue;
  const inExpr = typeof value === "number" ? (value < 0 ? `(${value})` : String(value)) : null;
  const whole = `$${name}`;
  const reference = new RegExp(`\\$${name}(?![a-zA-Z0-9_])`, "g");
  const strings: CstNode[] = [];
  collectStrings(nodesObj(text), strings);
  const edits: SpanEdit[] = [];
  for (const node of strings) {
    const before = valueOf(text, node) as string;
    if (before === whole) {
      edits.push({ start: node.start, end: node.end, insert: formatValue(value) });
    } else if (inExpr !== null) {
      const after = before.replace(reference, () => inExpr);
      if (after !== before) edits.push({ start: node.start, end: node.end, insert: JSON.stringify(after) });
    }
  }
  return applyEdits(text, edits);
}

// ---- audio・description・layout 編集 ------------------------------------------------------------

/** `audio` セクションの項目を最小差分で更新する。 */
export function setAudioValue(
  text: string,
  key: "duration" | "sampleRate" | "channels" | "loop",
  value: number | boolean,
): string {
  const audio = section(text, "audio");
  if (!audio) throw new EditError("E_EDIT_FILE", '"audio" がありません。');
  return setMember(text, audio, AUDIO_ORDER, key, value);
}

/** トップレベルの `description` を更新（空文字や undefined なら削除）。 */
export function setDescription(text: string, value: string | undefined): string {
  const normalized = value === undefined || value === "" ? undefined : value;
  return setMember(text, root(text), TOP_ORDER, "description", normalized);
}

/** 指定ノードの GUI 位置だけを `layout` に最小差分で書き込む。 */
export function setLayout(text: string, positions: Readonly<Record<string, readonly [number, number]>>): string {
  const entries = Object.entries(positions);
  if (entries.length === 0) return text;
  let result = text;
  if (!section(result, "layout")) {
    const top = root(result);
    if (findMember(top, "layout")) throw new EditError("E_EDIT_FILE", '"layout" がオブジェクトではありません。');
    result = insertMember(result, top, "layout", {}, { index: insertIndex(top, TOP_ORDER, "layout") });
  }
  for (const [id, [x, y]] of entries) {
    const layout = section(result, "layout")!;
    const rounded: JsonValue = [Math.round(x), Math.round(y)];
    const idx = layout.members.findLastIndex((m) => m.key === id);
    result = idx >= 0 ? patchValue(result, layout.members[idx]!.value, rounded) : insertMember(result, layout, id, rounded);
  }
  return result;
}

/** `layout` から 1 ノードの位置を消す。空になったら `layout` キーごと消す。 */
export function removeLayoutEntry(text: string, nodeId: string): string {
  const layout = section(text, "layout");
  const idx = layout?.members.findLastIndex((m) => m.key === nodeId) ?? -1;
  if (!layout || idx < 0) return text;
  if (layout.members.length > 1) return removeMember(text, layout, idx);
  const top = root(text);
  return removeMember(
    text,
    top,
    top.members.findLastIndex((m) => m.key === "layout"),
  );
}

/** `layout` をすべて消して自動配置に戻す。 */
export function clearLayout(text: string): string {
  const top = root(text);
  const idx = top.members.findLastIndex((m) => m.key === "layout");
  return idx < 0 ? text : removeMember(text, top, idx);
}

// ---- 部品（parts）の取り込み --------------------------------------------------------------------

export interface ImportPartOptions {
  /** 取り込み先での部品名（省略時は元の名前）。 */
  as?: string;
  /** 既存部品を強制上書きするか。 */
  overwrite?: boolean;
}

export interface ImportPartResult {
  text: string;
  name: string;
  addedParams: string[];
}

/**
 * 別ファイル（sourceText）の `parts.<partName>` を CST 最小差分で targetText へ取り込む。
 * 部品内から参照されているトップレベル `params` が targetText に無い場合は自動で引き継ぐ。
 */
export function importPart(
  targetText: string,
  sourceText: string,
  partName: string,
  options: ImportPartOptions = {},
): ImportPartResult {
  const srcParts = section(sourceText, "parts");
  const srcMember = findMember(srcParts, partName);
  if (!srcMember || srcMember.value.kind !== "object") {
    throw new EditError("E_EDIT_TARGET", `取り込み元に部品 "${partName}" がありません。`);
  }
  const nextName = options.as ?? partName;
  if (!IDENT_RE.test(nextName)) {
    throw new EditError("E_EDIT_NAME", `部品名 "${nextName}" は英小文字始まりの英数字と _ だけにしてください。`);
  }

  let result = targetText;
  const existingParts = section(result, "parts");
  const existingMember = findMember(existingParts, nextName);
  if (existingMember && !options.overwrite) {
    throw new EditError(
      "E_EDIT_NAME",
      `取り込み先に部品 "${nextName}" がすでにあります。--as で別名を指定するか --force で上書きしてください。`,
    );
  }

  // 部品内から参照している外部 $param 名を抽出（部品自身の params は除外）
  const ownParamNames = new Set(
    (findMember(srcMember.value, "params")?.value.kind === "object"
      ? (findMember(srcMember.value, "params")!.value as CstObject).members.map((m) => m.key)
      : []),
  );
  const innerStrings: CstNode[] = [];
  const innerNodes = findMember(srcMember.value, "nodes")?.value;
  if (innerNodes) collectStrings(innerNodes, innerStrings);
  const referenced = new Set<string>();
  const refRe = /\$([a-z][a-zA-Z0-9_]*)/g;
  for (const sNode of innerStrings) {
    const str = valueOf(sourceText, sNode) as string;
    let m: RegExpExecArray | null;
    refRe.lastIndex = 0;
    while ((m = refRe.exec(str)) !== null) {
      const pName = m[1]!;
      if (!ownParamNames.has(pName)) referenced.add(pName);
    }
  }

  // 不足している外部 params を sourceText から引き継ぐ
  const addedParams: string[] = [];
  const srcParams = section(sourceText, "params");
  for (const pName of referenced) {
    if (findMember(section(result, "params"), pName)) continue;
    const srcParamMember = findMember(srcParams, pName);
    if (!srcParamMember) continue;
    const rawDef = valueOf(sourceText, srcParamMember.value) as JsonValue;
    result = addGraphParam(result, pName, rawDef);
    addedParams.push(pName);
  }

  const rawPartText = sourceText.slice(srcMember.value.start, srcMember.value.end);
  const fromIndent = lineIndent(sourceText, srcMember.keyStart);

  if (!section(result, "parts")) {
    const top = root(result);
    result = insertMember(result, top, "parts", {}, { index: insertIndex(top, TOP_ORDER, "parts"), multiline: true });
  }
  const targetParts = section(result, "parts")!;
  const existingIdx = targetParts.members.findLastIndex((m) => m.key === nextName);
  if (existingIdx >= 0) {
    result = removeMember(result, targetParts, existingIdx);
    const reloadedParts = section(result, "parts")!;
    result = insertRawMember(result, reloadedParts, nextName, rawPartText, fromIndent, {
      index: existingIdx,
      multiline: true,
    });
  } else {
    result = insertRawMember(result, targetParts, nextName, rawPartText, fromIndent, { multiline: true });
  }

  return { text: result, name: nextName, addedParams };
}

// ---- Wave 17: スナップショット補間 / Macro バインド / 2 音源モーフ / 既存ノードの辺スプライス ----

function roundClean(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const abs = Math.abs(v);
  if (abs >= 100) return Number(v.toFixed(2));
  if (abs >= 1) return Number(v.toFixed(3));
  return Number(v.toFixed(4));
}

function clampOpt(v: number, lo: number | undefined, hi: number | undefined): number {
  let out = v;
  if (lo !== undefined && out < lo) out = lo;
  if (hi !== undefined && out > hi) out = hi;
  return out;
}

/**
 * 2 つのグラフテキスト（スナップショット A / B）の共通数値パラメータを割合 t (0..1) で連続補間する。
 * CST 最小差分で textA を基準に補間するため、未変更行やコメント・レイアウトが保たれる。
 */
export function morphGraphTexts(textA: string, textB: string, t: number): string {
  const alpha = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  if (alpha <= 0.0005) return textA;
  if (alpha >= 0.9995) return textB;

  let cur = textA;

  // 1. params の数値補間
  const paramsA = section(textA, "params");
  const paramsB = section(textB, "params");
  if (paramsA && paramsB) {
    for (const mA of paramsA.members) {
      const mB = findMember(paramsB, mA.key);
      if (!mB) continue;
      const rawA = valueOf(textA, mA.value);
      const rawB = valueOf(textB, mB.value);
      const isObjA = typeof rawA === "object" && rawA !== null && !Array.isArray(rawA);
      const isObjB = typeof rawB === "object" && rawB !== null && !Array.isArray(rawB);
      const valA = isObjA ? (rawA as Record<string, JsonValue>).value : rawA;
      const valB = isObjB ? (rawB as Record<string, JsonValue>).value : rawB;
      if (typeof valA !== "number" || typeof valB !== "number") continue;
      if (valA === valB) continue;
      const isInt = isObjA && (rawA as Record<string, JsonValue>).type === "int";
      const min = isObjA && typeof (rawA as Record<string, JsonValue>).min === "number" ? ((rawA as Record<string, JsonValue>).min as number) : undefined;
      const max = isObjA && typeof (rawA as Record<string, JsonValue>).max === "number" ? ((rawA as Record<string, JsonValue>).max as number) : undefined;
      const interp = clampOpt(valA + (valB - valA) * alpha, min, max);
      cur = setGraphParamValue(cur, mA.key, isInt ? Math.round(interp) : roundClean(interp));
    }
  }

  // 2. 共通 ID・同一 type ノードの数値パラメータおよび mod base/amount を補間
  const nodesA = section(textA, "nodes");
  const nodesB = section(textB, "nodes");
  if (nodesA && nodesB) {
    for (const mA of nodesA.members) {
      if (mA.value.kind !== "object") continue;
      const mB = findMember(nodesB, mA.key);
      if (!mB || mB.value.kind !== "object") continue;
      const typeA = stringAt(textA, findMember(mA.value, "type")?.value);
      const typeB = stringAt(textB, findMember(mB.value, "type")?.value);
      if (!typeA || typeA !== typeB) continue;
      const def = resolveTypeDef(cur, typeA);
      if (!def) continue;

      for (const [pName, spec] of Object.entries(def.params)) {
        if (spec.kind !== "number" && spec.kind !== "int") continue;
        if (pName === "seed") continue;
        const pA = findMember(mA.value, pName);
        const pB = findMember(mB.value, pName);
        if (!pA && !pB) continue;
        const vA = pA ? valueOf(textA, pA.value) : spec.default;
        const vB = pB ? valueOf(textB, pB.value) : spec.default;

        if (typeof vA === "number" && typeof vB === "number") {
          if (Math.abs(vA - vB) < 1e-9) continue;
          const interp = clampOpt(vA + (vB - vA) * alpha, spec.hardMin, spec.hardMax);
          cur = setNodeValue(cur, mA.key, pName, spec.kind === "int" ? Math.round(interp) : roundClean(interp));
          continue;
        }

        // 単一 mod オブジェクト同士の base / amount 補間
        if (
          spec.kind === "number" &&
          typeof vA === "object" &&
          vA !== null &&
          !Array.isArray(vA) &&
          typeof vB === "object" &&
          vB !== null &&
          !Array.isArray(vB)
        ) {
          const objA = vA as Record<string, JsonValue>;
          const objB = vB as Record<string, JsonValue>;
          if (typeof objA.mod === "string" && objA.mod === objB.mod) {
            const nextObj: Record<string, JsonValue> = { ...objA };
            let changed = false;
            if (typeof objA.base === "number" && typeof objB.base === "number" && objA.base !== objB.base) {
              nextObj.base = roundClean(clampOpt(objA.base + (objB.base - objA.base) * alpha, spec.hardMin, spec.hardMax));
              changed = true;
            }
            if (typeof objA.amount === "number" && typeof objB.amount === "number" && objA.amount !== objB.amount) {
              nextObj.amount = roundClean(objA.amount + (objB.amount - objA.amount) * alpha);
              changed = true;
            }
            if (changed) {
              cur = setNodeValue(cur, mA.key, pName, nextObj);
            }
          }
        }
      }
    }
  }

  return cur;
}

/**
 * グラフの Macro パラメータ（$macroName）を任意ノードの数値パラメータへドラッグ割当する（CST 最小差分）。
 * 現在の Macro 値で現在のノブ値を維持しつつ、Macro 全域でスムーズに可変する clamp(remap(...)) 式を書き込む。
 */
export function bindMacroToNodeParam(
  text: string,
  macroName: string,
  nodeId: string,
  paramName: string,
  sweepFraction = 0.45,
): string {
  const pMember = paramMember(text, macroName);
  const rawMacro = valueOf(text, pMember.value);
  let mVal = 0.5;
  let mMin = 0;
  let mMax = 1;
  if (typeof rawMacro === "number") {
    mVal = rawMacro;
    mMin = Math.min(0, rawMacro);
    mMax = Math.max(1, rawMacro);
  } else if (typeof rawMacro === "object" && rawMacro !== null && !Array.isArray(rawMacro)) {
    const o = rawMacro as Record<string, JsonValue>;
    if (typeof o.value === "number") mVal = o.value;
    if (typeof o.min === "number") mMin = o.min;
    if (typeof o.max === "number") mMax = o.max;
    if (mMax <= mMin) mMax = mMin + 1;
  } else {
    throw new EditError("E_EDIT_TARGET", `マクロ "${macroName}" は数値パラメータである必要があります。`);
  }

  const nMember = nodeMember(text, nodeId);
  const def = defOf(text, nMember.value);
  const spec = def?.params[paramName];
  if (!spec || spec.kind !== "number") {
    throw new EditError("E_EDIT_TARGET", `${nodeId}.${paramName} は数値パラメータではないためマクロ割当できません。`);
  }
  if (spec.animatable === false) {
    throw new EditError("E_EDIT_TARGET", `${nodeId}.${paramName} は動的式に非対応のためマクロ割当できません。`);
  }

  const existingMember = findMember(nMember.value, paramName);
  const rawVal = existingMember ? valueOf(text, existingMember.value) : spec.default;
  const isModObj =
    typeof rawVal === "object" &&
    rawVal !== null &&
    !Array.isArray(rawVal) &&
    (typeof (rawVal as Record<string, JsonValue>).mod === "string" ||
      Array.isArray((rawVal as Record<string, JsonValue>).mods));

  const curBase = isModObj
    ? typeof (rawVal as Record<string, JsonValue>).base === "number"
      ? ((rawVal as Record<string, JsonValue>).base as number)
      : spec.default
    : typeof rawVal === "number"
      ? rawVal
      : spec.default;

  const sMin = spec.min ?? spec.hardMin ?? 0;
  const sMax = spec.max ?? spec.hardMax ?? Math.max(sMin + 1, curBase * 2 || 1);
  const hardLo = spec.hardMin ?? sMin;
  const hardHi = spec.hardMax ?? sMax;

  const normM = Math.max(0, Math.min(1, (mVal - mMin) / Math.max(1e-6, mMax - mMin)));
  const frac = Math.max(0.05, Math.min(1, sweepFraction));
  const sweep = Math.max(1e-4, (sMax - sMin) * frac);
  let loT = clampOpt(curBase - normM * sweep, hardLo, hardHi);
  let hiT = clampOpt(curBase + (1 - normM) * sweep, hardLo, hardHi);
  if (Math.abs(hiT - loT) < 1e-5) {
    loT = sMin;
    hiT = sMax;
  }

  const expr = `clamp(remap($${macroName}, ${roundClean(mMin)}, ${roundClean(mMax)}, ${roundClean(loT)}, ${roundClean(hiT)}), ${roundClean(hardLo)}, ${roundClean(hardHi)})`;

  if (isModObj) {
    const nextMod: Record<string, JsonValue> = { ...(rawVal as Record<string, JsonValue>), base: expr };
    return setNodeValue(text, nodeId, paramName, nextMod);
  }
  return setNodeValue(text, nodeId, paramName, expr);
}

/**
 * 2 つの音源ノード（srcA / srcB）を spectral.morph または mix.morph で 1 クリック統合配線する（CST 最小差分）。
 * 既存の mix.layers で両音源が合流していれば、srcA 側をモーフ出力へ差し替え、srcB 側の重複スロットを整理する。
 */
export function morphTwoSources(
  text: string,
  srcA: string,
  srcB: string,
  mode: "spectral" | "mix" = "spectral",
): { text: string; id: string } {
  if (srcA === srcB) {
    throw new EditError("E_EDIT_TARGET", "同一ノード同士はモーフィングできません。");
  }
  nodeMember(text, srcA);
  nodeMember(text, srcB);

  const morphType = mode === "spectral" ? "spectral.morph" : "mix.morph";
  const values: Record<string, JsonValue> =
    mode === "spectral"
      ? { in: srcA, in2: srcB, mode: "blend", morph: 0.5, phaseMix: 0.45 }
      : { in1: srcA, in2: srcB, mode: "equal_power", pos: 0.5 };

  const added = addNode(text, morphType, { values });
  let cur = added.text;
  const morphId = added.id;

  // srcA を受け取っている mix.layers や下流ノードの入力を morphId へ付け替える
  const nodes = nodesObj(cur);
  const rewires: { nodeId: string; key: string; val: JsonValue | undefined }[] = [];

  for (const m of nodes.members) {
    if (m.key === morphId || m.value.kind !== "object") continue;
    const d = defOf(cur, m.value);
    if (!d) continue;
    if (d.type === "mix.layers") {
      let sawA = false;
      let bSlot: number | null = null;
      for (let slot = 1; slot <= 16; slot++) {
        const inKey = `in${slot}`;
        const v = stringAt(cur, findMember(m.value, inKey)?.value);
        if (v === srcA) {
          rewires.push({ nodeId: m.key, key: inKey, val: morphId });
          sawA = true;
        } else if (v === srcB) {
          bSlot = slot;
        }
      }
      if (sawA && bSlot !== null) {
        rewires.push({ nodeId: m.key, key: `in${bSlot}`, val: undefined });
        rewires.push({ nodeId: m.key, key: `gain${bSlot}`, val: undefined });
        rewires.push({ nodeId: m.key, key: `offset${bSlot}`, val: undefined });
      }
      continue;
    }

    for (const k of Object.keys(d.inputs)) {
      if (stringAt(cur, findMember(m.value, k)?.value) === srcA) {
        rewires.push({ nodeId: m.key, key: k, val: morphId });
      }
    }
  }

  for (const r of rewires) {
    cur = setNodeValue(cur, r.nodeId, r.key, r.val);
  }
  return { text: cur, id: morphId };
}

/**
 * 既存の FX / 処理ノードを既存ケーブル（prevSource → targetId.inputName）の間へドラッグ割り込み挿入する。
 * 循環接続になる場合は EditError を投げる。
 */
export function spliceNodeIntoEdge(
  text: string,
  nodeId: string,
  targetId: string,
  inputName: string,
): string {
  if (nodeId === targetId) {
    throw new EditError("E_EDIT_TARGET", "自分自身の入力へは割り込みできません。");
  }
  const node = nodeMember(text, nodeId).value;
  const nodeDef = defOf(text, node);
  if (!nodeDef || nodeDef.output) {
    throw new EditError("E_EDIT_TARGET", `"${nodeId}" は辺へ割り込み挿入できないノードです。`);
  }
  const primaryIn = Object.hasOwn(nodeDef.inputs, "in") ? "in" : Object.keys(nodeDef.inputs)[0];
  if (!primaryIn) {
    throw new EditError("E_EDIT_TARGET", `"${nodeId}" には入力ポートがないため辺へ割り込みできません。`);
  }

  const target = nodeMember(text, targetId).value;
  const targetDef = defOf(text, target);
  if (!targetDef || !Object.hasOwn(targetDef.inputs, inputName)) {
    throw new EditError("E_EDIT_TARGET", `"${targetId}" に入力ポート "${inputName}" がありません。`);
  }
  const prevSource = stringAt(text, findMember(target, inputName)?.value);
  if (!prevSource) {
    throw new EditError("E_EDIT_TARGET", `${targetId}.${inputName} は未接続です。`);
  }
  if (prevSource === nodeId) return text;

  // 循環チェック：prevSource の上流に nodeId がある場合はエラー
  const nodes = nodesObj(text);
  const visited = new Set<string>();
  const stack: string[] = [prevSource];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === nodeId) {
      throw new EditError("E_EDIT_CYCLE", `"${nodeId}" をこの辺へ割り込ませると循環接続になります。`);
    }
    if (visited.has(id)) continue;
    visited.add(id);
    const m = findMember(nodes, id);
    if (!m || m.value.kind !== "object") continue;
    const d = defOf(text, m.value);
    if (!d) continue;
    for (const k of Object.keys(d.inputs)) {
      const src = stringAt(text, findMember(m.value, k)?.value);
      if (src) stack.push(src);
    }
  }

  // もし nodeId が別の直列位置に居た場合は、元の下流を元の入力元へ繋ぎ直してからスプライスする
  const oldInSrc = stringAt(text, findMember(node, primaryIn)?.value);
  let cur = text;
  if (oldInSrc) {
    const oldRefs: { id: string; key: string }[] = [];
    for (const m of nodes.members) {
      if (m.key === nodeId || m.value.kind !== "object") continue;
      const d = defOf(text, m.value);
      if (!d) continue;
      for (const k of Object.keys(d.inputs)) {
        if (stringAt(text, findMember(m.value, k)?.value) === nodeId) {
          oldRefs.push({ id: m.key, key: k });
        }
      }
    }
    for (const ref of oldRefs) {
      cur = setNodeValue(cur, ref.id, ref.key, oldInSrc);
    }
  }

  cur = setNodeValue(cur, nodeId, primaryIn, prevSource);
  cur = setNodeValue(cur, targetId, inputName, nodeId);
  return cur;
}

/**
 * 出力（または末尾 dyn.limiter）直前へ並列 FX センド（Dry + Wet）または 2 帯域スプリット（Low Clean + High FX）を 1 クリック挿入する。
 */
export function insertParallelFxSplit(
  text: string,
  mode: "parallel_send" | "multiband_split",
  fxType = "distort.shaper",
): { text: string; ids: string[] } {
  const nodes = nodesObj(text);
  let outId: string | null = null;
  let outSource: string | null = null;
  for (const m of nodes.members) {
    if (m.value.kind !== "object") continue;
    const t = stringAt(text, findMember(m.value, "type")?.value);
    if (isOutputType(t)) {
      outId = m.key;
      outSource = stringAt(text, findMember(m.value, "in")?.value) ?? null;
      break;
    }
  }
  if (!outId || !outSource) {
    throw new EditError("E_EDIT_TARGET", "出力ノードまたはその接続元が見つかりません。");
  }

  let targetId = outId;
  let upstreamId = outSource;
  const tailMember = findMember(nodes, outSource);
  if (tailMember?.value.kind === "object") {
    const tailType = stringAt(text, findMember(tailMember.value, "type")?.value);
    const tailIn = stringAt(text, findMember(tailMember.value, "in")?.value);
    if (tailType === "dyn.limiter" && tailIn) {
      targetId = outSource;
      upstreamId = tailIn;
    }
  }

  let cur = text;
  const ids: string[] = [];

  if (mode === "parallel_send") {
    const fx = addNode(cur, fxType, { values: { in: upstreamId } });
    cur = fx.text;
    ids.push(fx.id);
    const mix = addNode(cur, "mix.layers", {
      values: { in1: upstreamId, gain1: 0, in2: fx.id, gain2: -6 },
    });
    cur = connectInput(mix.text, targetId, "in", mix.id);
    ids.push(mix.id);
    return { text: cur, ids };
  }

  // multiband_split: Low (<320Hz) をクリーン維持し、High (>=320Hz) のみへ FX を掛けて再合流
  const lowFlt = addNode(cur, "filter.biquad", {
    values: { in: upstreamId, mode: "lowpass", freq: 320, q: 0.707, slope: "24" },
  });
  cur = lowFlt.text;
  ids.push(lowFlt.id);

  const highFlt = addNode(cur, "filter.biquad", {
    values: { in: upstreamId, mode: "highpass", freq: 320, q: 0.707, slope: "24" },
  });
  cur = highFlt.text;
  ids.push(highFlt.id);

  const highFx = addNode(cur, fxType, { values: { in: highFlt.id } });
  cur = highFx.text;
  ids.push(highFx.id);

  const sumMix = addNode(cur, "mix.layers", {
    values: { in1: lowFlt.id, gain1: 0, in2: highFx.id, gain2: -1.5 },
  });
  cur = connectInput(sumMix.text, targetId, "in", sumMix.id);
  ids.push(sumMix.id);
  return { text: cur, ids };
}
