// *.se.json 文字列をコンパイルし、画面が描画しやすい GraphModel に整理する。

import {
  PART_PREFIX,
  getNodeDef,
  parseJson,
  parsePartsSection,
  partToNodeDef,
  validateParsedJson,
  type AudioFileEntry,
  type CompiledGraph,
  type DecodedAudio,
  type GraphParamType,
  type Issue,
  type JsonObject,
  type JsonValue,
  type NodeDef,
  type ParsedMotionData,
  type ParsedPartDef,
} from "@segraph/core";

export interface ParamView {
  name: string;
  type: GraphParamType;
  value: number | boolean;
  min?: number;
  max?: number;
  unit?: string;
  label?: string;
  isShort: boolean;
}

export interface ModEdgeView {
  param: string;
  source: string;
}

export interface NodeView {
  id: string;
  type: string;
  def: NodeDef | undefined;
  disabled: boolean;
  monitorOnly: boolean;
  comment: string;
  inputs: Record<string, string | null>;
  modEdges: ModEdgeView[];
  raw: JsonObject;
  output: boolean;
}

export interface AudioView {
  duration: number;
  sampleRate: number;
  channels: 1 | 2;
  loop: boolean;
}

export interface GraphModel {
  text: string;
  description: string;
  audio: AudioView;
  params: ParamView[];
  parts: Record<string, ParsedPartDef>;
  nodes: NodeView[];
  layout: Record<string, readonly [number, number]>;
  issues: Issue[];
  errors: Issue[];
  warnings: Issue[];
  compiled: CompiledGraph | null;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 問題（Issue）のパスから対象ノード ID を抽出する（例: `nodes.whooshFlt.freq` -> `"whooshFlt"`）。 */
export function issueNode(issue: Issue): string | null {
  const m = /^nodes\.([a-zA-Z0-9_]+)/.exec(issue.path);
  return m ? m[1]! : null;
}

export interface FlowHighlight {
  upstream: ReadonlySet<string>;
  downstream: ReadonlySet<string>;
}

/** 選択ノードの上流・下流ノード集合を求める（グラフ視認性用）。 */
export function relatedNodeIds(nodes: readonly NodeView[], selected: readonly string[]): FlowHighlight {
  const upstream = new Set<string>();
  const downstream = new Set<string>();
  if (selected.length === 0) return { upstream, downstream };

  const allUpstream = (n: NodeView): string[] => {
    const srcs: string[] = [];
    for (const src of Object.values(n.inputs)) if (src) srcs.push(src);
    for (const m of n.modEdges) if (m.source) srcs.push(m.source);
    return srcs;
  };

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const consumers = new Map<string, string[]>();
  for (const n of nodes) {
    for (const src of allUpstream(n)) {
      let list = consumers.get(src);
      if (!list) {
        list = [];
        consumers.set(src, list);
      }
      list.push(n.id);
    }
  }

  const upStack = [...selected];
  while (upStack.length > 0) {
    const id = upStack.pop()!;
    const n = byId.get(id);
    if (!n) continue;
    for (const src of allUpstream(n)) {
      if (!upstream.has(src)) {
        upstream.add(src);
        upStack.push(src);
      }
    }
  }

  const downStack = [...selected];
  while (downStack.length > 0) {
    const id = downStack.pop()!;
    for (const dst of consumers.get(id) ?? []) {
      if (!downstream.has(dst)) {
        downstream.add(dst);
        downStack.push(dst);
      }
    }
  }
  return { upstream, downstream };
}

export function buildModel(
  text: string,
  audioFiles: Record<string, AudioFileEntry>,
  decodedAssets: ReadonlyMap<string, DecodedAudio>,
  partFiles?: Readonly<Record<string, string>>,
  motionAsset?: ParsedMotionData,
  motionError?: string,
): GraphModel | null {
  const parsed = parseJson(text);
  if (!isObject(parsed.value)) return null;
  const root = parsed.value;

  const partLoader =
    partFiles && Object.keys(partFiles).length > 0
      ? (relPath: string) => {
          const hit = partFiles[relPath];
          return hit !== undefined
            ? ({ ok: true, text: hit, resolvedKey: relPath } as const)
            : ({ ok: false, message: `外部部品 "${relPath}" が読み込まれていません。` } as const);
        }
      : undefined;

  const motionLoader =
    !motionAsset && motionError
      ? () => ({ ok: false as const, message: motionError })
      : undefined;

  const compiledResult = validateParsedJson(parsed, {
    ...(partLoader ? { partLoader } : {}),
    ...(motionAsset ? { motionAsset } : {}),
    ...(motionLoader ? { motionLoader } : {}),
    audioLoader: (relPath) => {
      const decoded = decodedAssets.get(relPath);
      if (decoded) return { ok: true, audio: decoded };
      const entry = audioFiles[relPath];
      if (entry && "error" in entry) {
        return { ok: false, message: entry.error };
      }
      // 読み込み中または未指定の仮メタデータ
      if (entry && "key" in entry) {
        return {
          ok: true,
          audio: {
            sampleRate: entry.sampleRate,
            channels: entry.channels,
            length: Math.max(1, Math.round(entry.duration * entry.sampleRate)),
            duration: entry.duration,
            left: new Float64Array(Math.max(1, Math.round(entry.duration * entry.sampleRate))),
            right: new Float64Array(Math.max(1, Math.round(entry.duration * entry.sampleRate))),
          },
        };
      }
      return { ok: false, message: `音声ファイル "${relPath}" が読み込まれていません。` };
    },
  });

  const description = typeof root.description === "string" ? root.description : "";

  const rawAudio = isObject(root.audio) ? root.audio : {};
  const audio: AudioView = {
    duration: typeof rawAudio.duration === "number" && Number.isFinite(rawAudio.duration) ? rawAudio.duration : 0.5,
    sampleRate: typeof rawAudio.sampleRate === "number" && Number.isFinite(rawAudio.sampleRate) ? rawAudio.sampleRate : 48000,
    channels: rawAudio.channels === 1 ? 1 : 2,
    loop: rawAudio.loop === true,
  };

  const params: ParamView[] = [];
  if (isObject(root.params)) {
    for (const [name, entry] of Object.entries(root.params)) {
      if (typeof entry === "number" || typeof entry === "boolean") {
        params.push({
          name,
          type: typeof entry === "boolean" ? "bool" : "number",
          value: entry,
          isShort: true,
        });
      } else if (isObject(entry)) {
        const type: GraphParamType =
          entry.type === "int" || entry.type === "bool" || entry.type === "number" ? entry.type : "number";
        const value =
          typeof entry.value === "number" || typeof entry.value === "boolean"
            ? entry.value
            : type === "bool"
              ? false
              : 0;
        params.push({
          name,
          type,
          value,
          ...(typeof entry.min === "number" ? { min: entry.min } : {}),
          ...(typeof entry.max === "number" ? { max: entry.max } : {}),
          ...(typeof entry.unit === "string" ? { unit: entry.unit } : {}),
          ...(typeof entry.label === "string" ? { label: entry.label } : {}),
          isShort: false,
        });
      }
    }
  }

  const parts = parsePartsSection(root.parts, [], partLoader ? { partLoader, allowHashMismatch: true } : {});

  const nodes: NodeView[] = [];
  if (isObject(root.nodes)) {
    for (const [id, raw] of Object.entries(root.nodes)) {
      if (!isObject(raw)) continue;
      const type = typeof raw.type === "string" ? raw.type : "";
      let def: NodeDef | undefined = getNodeDef(type);
      if (!def && type.startsWith(PART_PREFIX)) {
        const pDef = parts[type.slice(PART_PREFIX.length)];
        if (pDef) def = partToNodeDef(pDef);
      }
      const inputs: Record<string, string | null> = {};
      if (def) {
        for (const inName of Object.keys(def.inputs)) {
          const val = raw[inName];
          inputs[inName] = typeof val === "string" ? val : null;
        }
      }
      const modEdges: ModEdgeView[] = [];
      if (def) {
        const seenMod = new Set<string>();
        const pushModEdge = (param: string, source: string): void => {
          const key = `${param}\0${source}`;
          if (source.length > 0 && !seenMod.has(key)) {
            seenMod.add(key);
            modEdges.push({ param, source });
          }
        };
        for (const pName of Object.keys(def.params)) {
          const pv = raw[pName];
          if (!isObject(pv)) continue;
          if (typeof pv.mod === "string") pushModEdge(pName, pv.mod);
          if (typeof pv.aux === "string") pushModEdge(pName, pv.aux);
          if (Array.isArray(pv.mods)) {
            for (const item of pv.mods) {
              if (!isObject(item)) continue;
              if (typeof item.mod === "string") pushModEdge(pName, item.mod);
              if (typeof item.aux === "string") pushModEdge(pName, item.aux);
            }
          }
        }
      }
      nodes.push({
        id,
        type,
        def,
        disabled: raw.disabled === true,
        monitorOnly: raw.monitorOnly === true,
        comment: typeof raw.comment === "string" ? raw.comment : "",
        inputs,
        modEdges,
        raw,
        output: def?.output === true || type.startsWith("output."),
      });
    }
  }

  const layout: Record<string, readonly [number, number]> = {};
  if (isObject(root.layout)) {
    for (const [id, pos] of Object.entries(root.layout)) {
      if (Array.isArray(pos) && pos.length === 2 && typeof pos[0] === "number" && typeof pos[1] === "number") {
        layout[id] = [pos[0], pos[1]];
      }
    }
  }

  const errors = compiledResult.issues.filter((i) => i.severity === "error");
  const warnings = compiledResult.issues.filter((i) => i.severity === "warning");

  return {
    text,
    description,
    audio,
    params,
    parts,
    nodes,
    layout,
    issues: compiledResult.issues,
    errors,
    warnings,
    compiled: errors.length === 0 ? (compiledResult.graph ?? null) : null,
  };
}

/** 値が定数数値・式・アニメーション・変調のどれか判定する（インスペクタ用）。 */
export function classifyParamValue(val: JsonValue | undefined): "default" | "const" | "expr" | "tween" | "keys" | "mod" {
  if (val === undefined) return "default";
  if (typeof val === "number") return "const";
  if (typeof val === "string") return "expr";
  if (isObject(val)) {
    if ("mod" in val || "mods" in val) return "mod";
    if ("keys" in val) return "keys";
    if ("from" in val || "to" in val) return "tween";
  }
  return "const";
}
