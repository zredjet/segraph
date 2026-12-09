// Serum 流モジュレーション（単一 mod / 複数 mods[] / Aux）の編集用パーサ＆シリアライザ。

import type { CurveMode, JsonObject, JsonValue, NumberParamSpec } from "@segraph/core";
import type { GraphModel, NodeView } from "./graph";

export interface ModRouteDraft {
  mod: string;
  amount: number;
  source: "wave" | "env";
  curve: CurveMode;
  bipolar: boolean;
  shape: number;
  aux?: string;
}

export interface ParsedModParam {
  base: JsonValue;
  routes: ModRouteDraft[];
  min?: JsonValue;
  max?: JsonValue;
}

export interface ModMatrixRow {
  nodeId: string;
  nodeType: string;
  paramName: string;
  spec: NumberParamSpec;
  routeIndex: number;
  route: ModRouteDraft;
  parsed: ParsedModParam;
}

function isObj(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseRouteObj(obj: JsonObject): ModRouteDraft | null {
  if (typeof obj.mod !== "string" || obj.mod.length === 0) return null;
  const amount = typeof obj.amount === "number" && Number.isFinite(obj.amount) ? obj.amount : 0.25;
  const source: "wave" | "env" = obj.source === "env" ? "env" : "wave";
  const curve: CurveMode = obj.curve === "exp" ? "exp" : "linear";
  const bipolar = typeof obj.bipolar === "boolean" ? obj.bipolar : true;
  const shape = typeof obj.shape === "number" && Number.isFinite(obj.shape) ? obj.shape : 1;
  const aux = typeof obj.aux === "string" && obj.aux.length > 0 ? obj.aux : undefined;
  return { mod: obj.mod, amount, source, curve, bipolar, shape, ...(aux ? { aux } : {}) };
}

export function parseModParam(raw: JsonValue | undefined, defaultBase: number): ParsedModParam | null {
  if (!isObj(raw)) return null;
  const hasMod = typeof raw.mod === "string";
  const hasMods = Array.isArray(raw.mods);
  if (!hasMod && !hasMods) return null;

  const base: JsonValue = raw.base !== undefined ? raw.base : defaultBase;
  const routes: ModRouteDraft[] = [];

  if (hasMod) {
    const r = parseRouteObj(raw);
    if (r) routes.push(r);
  } else if (hasMods) {
    for (const item of raw.mods as JsonValue[]) {
      if (!isObj(item)) continue;
      const r = parseRouteObj(item);
      if (r) routes.push(r);
    }
  }

  return {
    base,
    routes,
    ...(raw.min !== undefined ? { min: raw.min } : {}),
    ...(raw.max !== undefined ? { max: raw.max } : {}),
  };
}

function routeToJson(r: ModRouteDraft): JsonObject {
  const out: JsonObject = {
    mod: r.mod,
    amount: Number(r.amount.toFixed(4)),
  };
  if (r.source !== "wave") out.source = r.source;
  if (r.curve !== "linear") out.curve = r.curve;
  if (!r.bipolar) out.bipolar = false;
  if (Math.abs(r.shape - 1) > 0.001) out.shape = Number(r.shape.toFixed(2));
  if (r.aux) out.aux = r.aux;
  return out;
}

export function serializeModParam(parsed: ParsedModParam): JsonValue {
  if (parsed.routes.length === 0) {
    return parsed.base;
  }
  if (parsed.routes.length === 1) {
    const r = parsed.routes[0]!;
    const out: JsonObject = {
      mod: r.mod,
      base: parsed.base,
      amount: Number(r.amount.toFixed(4)),
    };
    if (r.source !== "wave") out.source = r.source;
    if (r.curve !== "linear") out.curve = r.curve;
    if (!r.bipolar) out.bipolar = false;
    if (Math.abs(r.shape - 1) > 0.001) out.shape = Number(r.shape.toFixed(2));
    if (r.aux) out.aux = r.aux;
    if (parsed.min !== undefined) out.min = parsed.min;
    if (parsed.max !== undefined) out.max = parsed.max;
    return out;
  }
  const out: JsonObject = {
    base: parsed.base,
    mods: parsed.routes.map(routeToJson),
  };
  if (parsed.min !== undefined) out.min = parsed.min;
  if (parsed.max !== undefined) out.max = parsed.max;
  return out;
}

/** 変調元として自然なノードを優先順（mod.cv / env.curve / mod.analyze → その他）に並べる。 */
export function modSourceCandidates(nodes: readonly NodeView[], excludeNodeId: string): NodeView[] {
  const rank = (type: string): number => {
    if (type === "mod.cv" || type === "env.curve" || type === "mod.remap" || type === "mod.step" || type === "mod.function") return 0;
    if (type === "mod.analyze" || type === "mod.lfo" || type === "env.adsr" || type === "env.decay") return 1;
    return 2;
  };
  return nodes
    .filter((n) => !n.output && n.id !== excludeNodeId)
    .sort((a, b) => rank(a.type) - rank(b.type) || a.id.localeCompare(b.id));
}

/** グラフ内の全パラメータ変調ルートを Serum の Mod Matrix 形式で一覧化する。 */
export function collectModMatrixRows(model: GraphModel): ModMatrixRow[] {
  const rows: ModMatrixRow[] = [];
  for (const node of model.nodes) {
    if (!node.def) continue;
    for (const [pName, pSpec] of Object.entries(node.def.params)) {
      if (pSpec.kind !== "number" || pSpec.animatable === false) continue;
      const parsed = parseModParam(node.raw[pName], pSpec.default);
      if (!parsed) continue;
      parsed.routes.forEach((route, routeIndex) => {
        rows.push({
          nodeId: node.id,
          nodeType: node.type,
          paramName: pName,
          spec: pSpec,
          routeIndex,
          route,
          parsed,
        });
      });
    }
  }
  return rows;
}

/** パラメータ仕様から扱いやすい既定の変調幅（amount）とカーブを提案する。 */
export function defaultModAmountForSpec(spec: NumberParamSpec): { amount: number; curve: CurveMode } {
  if (spec.curve === "exp" && (spec.min ?? 0) > 0) {
    return { amount: 1.5, curve: "exp" }; // ±1.5 オクターブ
  }
  const min = spec.min ?? spec.hardMin ?? 0;
  const max = spec.max ?? spec.hardMax ?? Math.max(min + 1, spec.default * 2 || 1);
  const span = max - min;
  return { amount: Number((span * 0.35).toPrecision(2)), curve: "linear" };
}
