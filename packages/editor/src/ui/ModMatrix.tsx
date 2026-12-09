// Serum 流 Mod Matrix コマンドセンター（LFO/MSEG 変調ルート＋Macro $連動の一覧・Mute/Bypass・Shape カーブ・検索フィルタ・一括解除）。

import { useMemo, useRef, useState, type ReactNode } from "react";
import { setNodeValue, type JsonValue, type NumberParamSpec } from "@segraph/core";
import { Badge, Button, Select } from "../aizome/components";
import {
  collectModMatrixRows,
  defaultModAmountForSpec,
  modSourceCandidates,
  parseModParam,
  serializeModParam,
  type ModMatrixRow,
  type ModRouteDraft,
} from "../model/mod";
import { useEditor, useSession } from "./state";

interface MacroBindingRow {
  readonly macroName: string;
  readonly nodeId: string;
  readonly paramName: string;
  readonly expr: string;
  readonly inModBase: boolean;
  readonly fallbackValue: number;
}

function collectMacroBindings(
  nodes: ReturnType<typeof useSession>["model"]["nodes"],
  params: ReturnType<typeof useSession>["model"]["params"],
): MacroBindingRow[] {
  const paramMap = new Map<string, number>();
  for (const p of params) {
    if (typeof p.value === "number") paramMap.set(p.name, p.value);
  }
  const out: MacroBindingRow[] = [];
  const refRe = /\$([a-z][a-zA-Z0-9_]*)/g;
  for (const node of nodes) {
    if (node.output || !node.def) continue;
    for (const [pName, spec] of Object.entries(node.def.params)) {
      if (spec.kind !== "number" && spec.kind !== "int") continue;
      const raw = node.raw[pName];
      let expr: string | null = null;
      let inModBase = false;
      if (typeof raw === "string" && raw.includes("$")) {
        expr = raw;
      } else if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
        const b = (raw as Record<string, JsonValue>).base;
        if (typeof b === "string" && b.includes("$")) {
          expr = b;
          inModBase = true;
        }
      }
      if (!expr) continue;
      const seen = new Set<string>();
      refRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = refRe.exec(expr)) !== null) {
        const mName = m[1]!;
        if (seen.has(mName)) continue;
        seen.add(mName);
        const directMacro = expr.trim() === `$${mName}` ? paramMap.get(mName) : undefined;
        out.push({
          macroName: mName,
          nodeId: node.id,
          paramName: pName,
          expr,
          inModBase,
          fallbackValue: directMacro ?? spec.default,
        });
      }
    }
  }
  return out;
}

export function ModMatrixPanel({
  onClose,
  embedded = false,
}: {
  onClose?: () => void;
  embedded?: boolean;
}): ReactNode {
  const { ui } = useEditor();
  const { model, editable, edit } = useSession();

  const [sectionFilter, setSectionFilter] = useState<"all" | "mod" | "macro">("all");
  const [query, setQuery] = useState("");
  const mutedAmountsRef = useRef<Map<string, number>>(new Map());

  const rows = useMemo(() => collectModMatrixRows(model), [model]);
  const macroBindings = useMemo(
    () => collectMacroBindings(model.nodes, model.params),
    [model.nodes, model.params],
  );
  const allSources = useMemo(() => modSourceCandidates(model.nodes, ""), [model.nodes]);

  const normQ = query.trim().toLowerCase();
  const visibleRows = useMemo(() => {
    if (sectionFilter === "macro") return [];
    if (!normQ) return rows;
    return rows.filter((r) =>
      `${r.route.mod} ${r.nodeId} ${r.paramName} ${r.route.aux ?? ""}`.toLowerCase().includes(normQ),
    );
  }, [rows, sectionFilter, normQ]);

  const visibleMacros = useMemo(() => {
    if (sectionFilter === "mod") return [];
    if (!normQ) return macroBindings;
    return macroBindings.filter((b) =>
      `$${b.macroName} ${b.nodeId} ${b.paramName} ${b.expr}`.toLowerCase().includes(normQ),
    );
  }, [macroBindings, sectionFilter, normQ]);

  // 新規ルート追加フォーム状態
  const targetNodes = useMemo(
    () =>
      model.nodes.filter(
        (n) =>
          !n.output &&
          n.def &&
          Object.values(n.def.params).some((s) => s.kind === "number" && s.animatable !== false),
      ),
    [model.nodes],
  );
  const [newSource, setNewSource] = useState(() => allSources[0]?.id ?? "");
  const [newTarget, setNewTarget] = useState(() => targetNodes[0]?.id ?? "");
  const targetNodeObj = targetNodes.find((n) => n.id === newTarget) ?? targetNodes[0];
  const targetParams = useMemo(() => {
    if (!targetNodeObj?.def) return [] as { name: string; spec: NumberParamSpec }[];
    return Object.entries(targetNodeObj.def.params)
      .filter((entry): entry is [string, NumberParamSpec] => entry[1].kind === "number" && entry[1].animatable !== false)
      .map(([name, spec]) => ({ name, spec }));
  }, [targetNodeObj]);
  const [newParam, setNewParam] = useState("");
  const effectiveSource = allSources.some((s) => s.id === newSource) ? newSource : (allSources[0]?.id ?? "");
  const effectiveTarget = targetNodeObj?.id ?? "";
  const effectiveParam = targetParams.some((p) => p.name === newParam) ? newParam : (targetParams[0]?.name ?? "");

  const updateRow = (row: ModMatrixRow, patch: Partial<ModRouteDraft> | null, merge = false): void => {
    const nextRoutes =
      patch === null
        ? row.parsed.routes.filter((_, idx) => idx !== row.routeIndex)
        : row.parsed.routes.map((r, idx) => (idx === row.routeIndex ? { ...r, ...patch } : r));
    const serialized = serializeModParam({ ...row.parsed, routes: nextRoutes });
    edit({
      label: `Mod Matrix: ${row.nodeId}.${row.paramName}`,
      node: row.nodeId,
      ...(merge ? { mergeKey: `mod:${row.nodeId}:${row.paramName}:${row.routeIndex}` } : {}),
      apply: (text) => setNodeValue(text, row.nodeId, row.paramName, serialized),
    });
  };

  const toggleMuteRow = (row: ModMatrixRow): void => {
    const key = `${row.nodeId}.${row.paramName}.${row.routeIndex}`;
    const isMuted = Math.abs(row.route.amount) < 1e-6;
    if (isMuted) {
      const restored = mutedAmountsRef.current.get(key) ?? defaultModAmountForSpec(row.spec).amount;
      mutedAmountsRef.current.delete(key);
      updateRow(row, { amount: restored });
    } else {
      mutedAmountsRef.current.set(key, row.route.amount);
      updateRow(row, { amount: 0 });
    }
  };

  const handleUnlinkMacro = (binding: MacroBindingRow): void => {
    if (!editable) return;
    const node = model.nodes.find((n) => n.id === binding.nodeId);
    if (!node) return;
    const raw = node.raw[binding.paramName];
    if (binding.inModBase && typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const nextObj: Record<string, JsonValue> = {
        ...(raw as Record<string, JsonValue>),
        base: binding.fallbackValue,
      };
      edit({
        label: `Macro 連動解除: $${binding.macroName} → ${binding.nodeId}.${binding.paramName}`,
        node: binding.nodeId,
        apply: (text) => setNodeValue(text, binding.nodeId, binding.paramName, nextObj),
      });
    } else {
      edit({
        label: `Macro 連動解除: $${binding.macroName} → ${binding.nodeId}.${binding.paramName}`,
        node: binding.nodeId,
        apply: (text) => setNodeValue(text, binding.nodeId, binding.paramName, binding.fallbackValue),
      });
    }
  };

  const handleAddRoute = (): void => {
    if (!editable || !effectiveSource || !effectiveTarget || !effectiveParam || effectiveSource === effectiveTarget) return;
    const node = model.nodes.find((n) => n.id === effectiveTarget);
    const specEntry = targetParams.find((p) => p.name === effectiveParam);
    if (!node || !specEntry) return;

    const raw = node.raw[effectiveParam];
    const existing = parseModParam(raw, specEntry.spec.default);
    const defaults = defaultModAmountForSpec(specEntry.spec);
    const addedRoute: ModRouteDraft = {
      mod: effectiveSource,
      amount: defaults.amount,
      source: "wave",
      curve: defaults.curve,
      bipolar: true,
      shape: 1,
    };
    const next = existing
      ? { ...existing, routes: [...existing.routes, addedRoute] }
      : { base: raw !== undefined ? raw : specEntry.spec.default, routes: [addedRoute] };

    edit({
      label: `変調追加: ${effectiveSource} → ${effectiveTarget}.${effectiveParam}`,
      node: effectiveTarget,
      apply: (text) => setNodeValue(text, effectiveTarget, effectiveParam, serializeModParam(next)),
    });
  };

  return (
    <div
      className={embedded ? "se-hw-matrix-embed" : "se-floating-panel se-floating-panel--matrix"}
      role={embedded ? undefined : "dialog"}
      aria-label="Mod Matrix"
      data-testid="mod-matrix"
    >
      <div className="se-floating-panel__head">
        <strong>Mod Matrix</strong>
        <div className="se-seg">
          <button
            type="button"
            className={`se-seg__btn ${sectionFilter === "all" ? "is-active" : ""}`}
            onClick={() => setSectionFilter("all")}
          >
            {`すべて (${rows.length + macroBindings.length})`}
          </button>
          <button
            type="button"
            className={`se-seg__btn ${sectionFilter === "mod" ? "is-active" : ""}`}
            onClick={() => setSectionFilter("mod")}
          >
            {`LFO/MSEG (${rows.length})`}
          </button>
          <button
            type="button"
            className={`se-seg__btn ${sectionFilter === "macro" ? "is-active" : ""}`}
            data-testid="mod-filter-macro"
            onClick={() => setSectionFilter("macro")}
          >
            {`Macro $ (${macroBindings.length})`}
          </button>
        </div>
        <input
          type="search"
          className="se-matrix-search"
          placeholder="ルート・ノード・Macro 検索…"
          aria-label="Mod Matrix フィルタ"
          data-testid="mod-matrix-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="se-grow" />
        <Badge tone={rows.length + macroBindings.length > 0 ? "primary" : "neutral"}>
          {`${rows.length} MOD / ${macroBindings.length} $`}
        </Badge>
        {!embedded && onClose && <Button size="sm" variant="ghost" iconStart="x" aria-label="閉じる" onClick={onClose} />}
      </div>

      {editable && allSources.length > 0 && targetNodes.length > 0 && (
        <div className="se-matrix-add">
          <Select
            size="sm"
            aria-label="変調元ノード"
            value={effectiveSource}
            options={allSources.map((n) => ({ value: n.id, label: `${n.id} (${n.type})` }))}
            onChange={(e) => setNewSource(e.target.value)}
          />
          <span className="se-matrix-arrow">→</span>
          <Select
            size="sm"
            aria-label="変調先ノード"
            value={effectiveTarget}
            options={targetNodes.map((n) => ({ value: n.id, label: n.id }))}
            onChange={(e) => setNewTarget(e.target.value)}
          />
          <Select
            size="sm"
            aria-label="変調先パラメータ"
            value={effectiveParam}
            options={targetParams.map((p) => ({ value: p.name, label: p.name }))}
            onChange={(e) => setNewParam(e.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            iconStart="plus"
            disabled={!effectiveSource || !effectiveTarget || !effectiveParam || effectiveSource === effectiveTarget}
            onClick={handleAddRoute}
          >
            追加
          </Button>
        </div>
      )}

      <div className="se-floating-panel__body">
        {visibleRows.length === 0 && visibleMacros.length === 0 ? (
          <p className="se-empty">
            {normQ
              ? `「${query}」に一致する変調ルート・Macro 連動がありません。`
              : "変調ルートがありません。上のフォームまたは各パラメータ横の「+ Mod」／ノブのドラッグ割当から接続できます。"}
          </p>
        ) : (
          <>
            {visibleRows.map((row) => {
              const span =
                row.route.curve === "exp"
                  ? 4
                  : Math.max(0.5, (row.spec.max ?? row.spec.hardMax ?? 1) - (row.spec.min ?? row.spec.hardMin ?? 0));
              const sources = modSourceCandidates(model.nodes, row.nodeId);
              const isMuted = Math.abs(row.route.amount) < 1e-6;
              return (
                <div
                  key={`${row.nodeId}.${row.paramName}.${row.routeIndex}`}
                  className={`se-matrix-row ${isMuted ? "is-muted" : ""}`}
                >
                  <div className="se-matrix-row__top">
                    <button
                      type="button"
                      className={`se-tiny-btn ${isMuted ? "is-muted-on" : ""}`}
                      disabled={!editable}
                      data-testid={`mod-mute-${row.nodeId}-${row.paramName}-${row.routeIndex}`}
                      title={isMuted ? "ミュート解除（元の変調量へ復帰）" : "このルートを一時ミュート (amount=0)"}
                      onClick={() => toggleMuteRow(row)}
                    >
                      {isMuted ? "OFF" : "ON"}
                    </button>
                    <Select
                      size="sm"
                      aria-label="変調元"
                      value={row.route.mod}
                      disabled={!editable}
                      options={sources.map((s) => ({ value: s.id, label: s.id }))}
                      onChange={(e) => updateRow(row, { mod: e.target.value })}
                    />
                    <span className="se-matrix-arrow">→</span>
                    <button
                      type="button"
                      className="se-matrix-target"
                      title="このノードを選択"
                      onClick={() => ui.set({ selection: [row.nodeId] })}
                    >
                      <strong className="se-mono">{row.nodeId}</strong>
                      <span>.{row.paramName}</span>
                    </button>
                    <button
                      type="button"
                      className="se-tiny-btn"
                      disabled={!editable}
                      title="双極 (±) / 単極 (+) 切替"
                      onClick={() => updateRow(row, { bipolar: !row.route.bipolar })}
                    >
                      {row.route.bipolar ? "±Bi" : "+Uni"}
                    </button>
                    <button
                      type="button"
                      className="se-tiny-btn"
                      disabled={!editable}
                      title="線形 / オクターブ(Exp) 切替"
                      onClick={() => updateRow(row, { curve: row.route.curve === "exp" ? "linear" : "exp" })}
                    >
                      {row.route.curve === "exp" ? "Oct" : "Lin"}
                    </button>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconStart="x"
                      disabled={!editable}
                      aria-label="変調を削除"
                      onClick={() => updateRow(row, null)}
                    />
                  </div>
                  <div className="se-matrix-row__bot">
                    <span className="se-caption">量</span>
                    <input
                      type="range"
                      className="se-slider"
                      min={-span}
                      max={span}
                      step={Number((span / 100).toPrecision(2)) || 0.01}
                      value={Math.max(-span, Math.min(span, row.route.amount))}
                      disabled={!editable}
                      onChange={(e) => updateRow(row, { amount: Number(e.target.value) }, true)}
                    />
                    <span className="se-mono se-matrix-val">
                      {row.route.amount >= 0 ? `+${row.route.amount.toFixed(2)}` : row.route.amount.toFixed(2)}
                      {row.route.curve === "exp" ? "oct" : ""}
                    </span>
                    <span className="se-caption" title="変調カーブの非線形ガンマ (shape)">
                      曲
                    </span>
                    <input
                      type="range"
                      className="se-slider se-matrix-shape"
                      min={0.25}
                      max={4}
                      step={0.05}
                      value={Math.max(0.25, Math.min(4, row.route.shape))}
                      disabled={!editable}
                      data-testid={`mod-shape-${row.nodeId}-${row.paramName}-${row.routeIndex}`}
                      onChange={(e) => updateRow(row, { shape: Number(e.target.value) }, true)}
                    />
                    <span className="se-mono se-caption">{row.route.shape.toFixed(2)}</span>
                    <Select
                      size="sm"
                      aria-label="Aux 乗算ソース"
                      value={row.route.aux ?? ""}
                      disabled={!editable}
                      options={[{ value: "", label: "Aux: なし" }, ...sources.map((s) => ({ value: s.id, label: `Aux: ${s.id}` }))]}
                      onChange={(e) => updateRow(row, { aux: e.target.value || undefined })}
                    />
                  </div>
                </div>
              );
            })}

            {visibleMacros.length > 0 && (
              <div className="se-mod-macro-list" data-testid="mod-matrix-macros">
                <div className="se-mod-macro-head se-mono">
                  {`MACRO $ 連動一覧 (${visibleMacros.length})`}
                </div>
                {visibleMacros.map((b) => (
                  <div
                    key={`${b.macroName}:${b.nodeId}:${b.paramName}`}
                    className="se-mod-macro-row"
                    data-testid={`macro-binding-${b.macroName}-${b.nodeId}-${b.paramName}`}
                  >
                    <span className="se-mod-macro-tag se-mono">{`$${b.macroName}`}</span>
                    <span className="se-matrix-arrow">→</span>
                    <button
                      type="button"
                      className="se-matrix-target"
                      onClick={() => ui.set({ selection: [b.nodeId] })}
                    >
                      <strong className="se-mono">{b.nodeId}</strong>
                      <span>.{b.paramName}</span>
                    </button>
                    <code className="se-mod-macro-expr se-mono" title={b.expr}>
                      {b.expr}
                    </code>
                    <span className="se-grow" />
                    <button
                      type="button"
                      className="se-tiny-btn"
                      disabled={!editable}
                      data-testid={`macro-unlink-${b.macroName}-${b.nodeId}-${b.paramName}`}
                      title={`式を解除して定数 (${b.fallbackValue}) へ固定`}
                      onClick={() => handleUnlinkMacro(b)}
                    >
                      解除
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
