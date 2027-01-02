// ノード定義駆動インスペクタ（設計の柱 4：全 30 ノードの入力・パラメータ UI を getNodeDef から自動生成）。

import { useEffect, useState, type ReactNode } from "react";
import {
  addGraphParam,
  addNode,
  connectInput,
  duplicateNodes,
  getRawNodeParamValue,
  removeNode,
  renameNode,
  setNodeValue,
  toggleNodeDisabled,
  toggleNodeMonitorOnly,
  type JsonObject,
  type JsonValue,
  type NumberParamSpec,
  type ParamSpec,
  type StringParamSpec,
} from "@segraph/core";
import { Badge, Button, Select, Switch, TextField } from "../aizome/components";
import { classifyParamValue, type NodeView } from "../model/graph";
import { categoryColor, categoryLabel, nodeCategory, shortLabel } from "../model/labels";
import {
  defaultModAmountForSpec,
  modSourceCandidates,
  parseModParam,
  serializeModParam,
  type ModRouteDraft,
} from "../model/mod";
import { mutateNodeParams, type MutateMode } from "../model/mutate";
import { AdsrCurveEditor, AnimCurveEditor } from "./CurveEditor";
import {
  CorpusVisualizer,
  DualFilterVisualizer,
  FunctionCvVisualizer,
  InteractiveEqVisualizer,
  MsegCurveEditor,
  NoteSeqEditor,
  StepSequencerEditor,
  StutterVisualizer,
  SubharmonicVisualizer,
  VectorPadEditor,
  WaveShaperVisualizer,
  WavetableVisualizer,
  WestCoastVisualizer,
  ZPlaneVisualizer,
} from "./SynthVisualizers";
import { useDoc, useEditor, useSession, useUi } from "./state";

export function Inspector({ selection }: { selection: readonly string[] }): ReactNode {
  const { model } = useSession();

  if (selection.length === 0) {
    return (
      <aside className="se-side se-side--inspector" data-testid="inspector">
        <div className="se-panel__head">
          <h2>インスペクタ</h2>
        </div>
        <p className="se-empty">
          ノードをクリックすると、ノード定義から自動生成されたパラメータをここで編集できます。
          <br />
          <br />
          ショートカット: <code>S</code> ソロ試聴 / <code>M</code> バイパス / <code>Space</code> 再生
        </p>
      </aside>
    );
  }

  if (selection.length > 1) {
    return <MultiSelectionInspector selection={selection} />;
  }

  const node = model.nodes.find((n) => n.id === selection[0]);
  if (!node) return null;

  return <SingleNodeInspector key={node.id} node={node} />;
}

function MultiSelectionInspector({ selection }: { selection: readonly string[] }): ReactNode {
  const { ui } = useEditor();
  const { model, editable, edit } = useSession();
  const hasOutput = selection.some((id) => model.nodes.find((n) => n.id === id)?.output);

  return (
    <aside className="se-side se-side--inspector" data-testid="inspector">
      <div className="se-panel__head">
        <h2>{selection.length} 個のノードを選択中</h2>
      </div>
      <div className="se-panel__body">
        <div className="se-row-2">
          <Button
            size="sm"
            iconStart="copy"
            disabled={!editable || hasOutput}
            onClick={() => {
              let nextIds: string[] = [];
              edit({
                label: "選択ノードの複製",
                apply: (text) => {
                  const res = duplicateNodes(text, selection);
                  nextIds = res.ids;
                  return res.text;
                },
              });
              if (nextIds.length > 0) ui.set({ selection: nextIds });
            }}
          >
            複製
          </Button>
          <Button
            size="sm"
            variant="danger"
            iconStart="trash"
            disabled={!editable}
            onClick={() => {
              edit({
                label: "選択ノードの削除",
                apply: (text) => {
                  let cur = text;
                  for (const id of selection) cur = removeNode(cur, id);
                  return cur;
                },
              });
              ui.set({ selection: [] });
            }}
          >
            削除
          </Button>
        </div>
      </div>
    </aside>
  );
}

function SingleNodeInspector({ node }: { node: NodeView }): ReactNode {
  const { ui } = useEditor();
  const doc = useDoc();
  const { model, editable, edit } = useSession();
  const { soloNodeId } = useUi();

  const [idDraft, setIdDraft] = useState(node.id);
  const [idError, setIdError] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState(node.comment);
  const [mutateSeed, setMutateSeed] = useState(1);

  const runMutate = (mode: MutateMode): void => {
    const seed = mutateSeed;
    setMutateSeed((s) => s + 1);
    edit({
      label: `${node.id} を${mode === "bold" ? "大胆変異" : "微変異"}`,
      node: node.id,
      apply: (text) => mutateNodeParams(text, node, mode, seed),
    });
  };

  useEffect(() => {
    setIdDraft(node.id);
    setIdError(null);
  }, [node.id]);

  useEffect(() => {
    setCommentDraft(node.comment);
  }, [node.comment]);

  const def = node.def;
  const isSolo = soloNodeId === node.id;
  const color = categoryColor(node.type);
  const connectableSources = model.nodes.filter((n) => !n.output && n.id !== node.id).map((n) => n.id);
  const nodeIssues = model.issues.filter((i) => i.path === `nodes.${node.id}` || i.path.startsWith(`nodes.${node.id}.`));

  const commitRename = (): void => {
    const trimmed = idDraft.trim();
    if (trimmed === node.id) {
      setIdError(null);
      return;
    }
    const err = edit({
      label: `ノード ${node.id} の改名`,
      node: node.id,
      apply: (text) => renameNode(text, node.id, trimmed),
    });
    if (err !== null) {
      setIdError(err);
    } else {
      setIdError(null);
      ui.set({ selection: [trimmed], ...(isSolo ? { soloNodeId: trimmed } : {}) });
    }
  };

  return (
    <aside className="se-side se-side--inspector" data-testid="inspector">
      <div className="se-panel__head" style={{ borderTop: `3px solid ${color}` }}>
        <Badge>{categoryLabel(nodeCategory(node.type))}</Badge>
        <code className="se-mono">{node.type}</code>
        <span className="se-grow" />
        <Button
          size="sm"
          variant={isSolo ? "primary" : "secondary"}
          onClick={() => ui.toggleSolo(node.id)}
          title="このノード単体をソロ試聴 (S)"
          data-testid="inspector-solo"
        >
          S ソロ
        </Button>
      </div>

      <div className="se-panel__body">
        {def && <p className="se-caption">{def.summary}</p>}

        <div className="se-inspector-top">
          <TextField
            size="sm"
            label="ノード ID"
            value={idDraft}
            error={idError ?? undefined}
            disabled={!editable}
            onChange={(e) => setIdDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => !e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === "Enter" && commitRename()}
          />

          <div className="se-inspector-actions">
            {!node.output && (
              <>
                <Switch
                  label="バイパス (M)"
                  checked={node.disabled}
                  disabled={!editable}
                  onChange={() =>
                    edit({
                      label: `${node.id} のバイパス切替`,
                      node: node.id,
                      apply: (text) => toggleNodeDisabled(text, node.id),
                    })
                  }
                />
                <Switch
                  label="試聴専用 (Soft-Proof)"
                  checked={node.monitorOnly}
                  disabled={!editable}
                  onChange={() =>
                    edit({
                      label: `${node.id} のソフトプルーフ専用切替`,
                      node: node.id,
                      apply: (text) => toggleNodeMonitorOnly(text, node.id),
                    })
                  }
                />
              </>
            )}
            <span className="se-grow" />
            {!node.output && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!editable}
                  title="Smart Mutate（安全範囲で微変異）"
                  data-testid="inspector-mutate-subtle"
                  onClick={() => runMutate("subtle")}
                >
                  変異
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!editable}
                  title="Smart Mutate（バンク・型も含め大胆変異）"
                  data-testid="inspector-mutate-bold"
                  onClick={() => runMutate("bold")}
                >
                  大胆
                </Button>
              </>
            )}
            {!node.output && (
              <Button
                size="sm"
                variant="ghost"
                iconStart="copy"
                disabled={!editable}
                title="複製"
                onClick={() => {
                  let created: string | null = null;
                  edit({
                    label: `${node.id} の複製`,
                    apply: (text) => {
                      const res = duplicateNodes(text, [node.id]);
                      created = res.ids[0] ?? null;
                      return res.text;
                    },
                  });
                  if (created) ui.set({ selection: [created] });
                }}
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              iconStart="trash"
              disabled={!editable}
              title="削除"
              onClick={() => {
                edit({
                  label: `${node.id} の削除`,
                  apply: (text) => removeNode(text, node.id),
                });
                ui.set({ selection: [], ...(isSolo ? { soloNodeId: null } : {}) });
              }}
            />
          </div>
        </div>

        {nodeIssues.length > 0 && (
          <div className="se-inspector-issues">
            {nodeIssues.map((iss, idx) => (
              <div key={idx} className={`se-issue-mini is-${iss.severity}`}>
                <strong>{iss.code}</strong>: {iss.message}
                {iss.hint && <div className="se-issue-mini__hint">修正方法: {iss.hint}</div>}
              </div>
            ))}
          </div>
        )}

        {(node.type === "env.adsr" || node.type === "env.decay") && (
          <AdsrCurveEditor node={node} duration={model.audio.duration} />
        )}

        {node.type === "osc.wavetable" && <WavetableVisualizer node={node} />}

        {node.type === "osc.vector" && <VectorPadEditor node={node} />}

        {node.type === "osc.westcoast" && <WestCoastVisualizer node={node} />}

        {node.type === "osc.subharmonic" && <SubharmonicVisualizer node={node} />}

        {node.type === "env.curve" && <MsegCurveEditor node={node} duration={model.audio.duration} />}

        {node.type === "mod.step" && <StepSequencerEditor node={node} />}

        {node.type === "mod.function" && <FunctionCvVisualizer node={node} />}

        {(node.type === "filter.dual" || node.type === "filter.exotic") && <DualFilterVisualizer node={node} />}

        {(node.type === "filter.eq3" || node.type === "filter.biquad") && <InteractiveEqVisualizer node={node} />}

        {node.type === "filter.zplane" && <ZPlaneVisualizer node={node} />}

        {node.type === "filter.corpus" && <CorpusVisualizer node={node} />}

        {node.type === "time.stutter" && <StutterVisualizer node={node} duration={model.audio.duration} />}

        {node.type === "seq.notes" && <NoteSeqEditor node={node} duration={model.audio.duration} />}

        {node.type === "distort.shaper" && <WaveShaperVisualizer node={node} />}

        <TextField
          size="sm"
          label="コメント"
          placeholder="このノードの役割メモ"
          value={commentDraft}
          disabled={!editable}
          onChange={(e) => setCommentDraft(e.target.value)}
          onBlur={() => {
            if (commentDraft !== node.comment) {
              edit({
                label: `${node.id} のコメント変更`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, "comment", commentDraft.trim() || undefined),
              });
            }
          }}
        />

        {def && Object.keys(def.inputs).length > 0 && (
          <div className="se-inspector-section">
            <h3>入力ポート</h3>
            {Object.entries(def.inputs).map(([inName, inSpec]) => {
              const cur = node.inputs[inName] ?? "";
              return (
                <Select
                  key={inName}
                  size="sm"
                  label={
                    <span>
                      {shortLabel(inSpec.doc)} <code className="se-param-id">{inName}</code>
                      {inSpec.optional && <span className="se-opt">任意</span>}
                    </span>
                  }
                  value={cur}
                  disabled={!editable}
                  options={[
                    { value: "", label: "（未接続）" },
                    ...connectableSources.map((id) => ({ value: id, label: id })),
                  ]}
                  onChange={(e) => {
                    const src = e.target.value || null;
                    edit({
                      label: `${node.id}.${inName} の接続変更`,
                      node: node.id,
                      apply: (text) => connectInput(text, node.id, inName, src),
                    });
                  }}
                />
              );
            })}
          </div>
        )}

        {def && Object.keys(def.params).length > 0 && (
          <div className="se-inspector-section">
            <h3>パラメータ</h3>
            {Object.entries(def.params).map(([pName, pSpec]) => (
              <ParamField
                key={`${node.id}.${pName}`}
                nodeId={node.id}
                name={pName}
                spec={pSpec}
                rawValue={getRawNodeParamValue(node.raw, pName, pSpec)}
                editable={editable}
                audioFiles={doc.audioFiles}
              />
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}

function ParamField({
  nodeId,
  name,
  spec,
  rawValue,
  editable,
  audioFiles,
}: {
  nodeId: string;
  name: string;
  spec: ParamSpec;
  rawValue: JsonValue | undefined;
  editable: boolean;
  audioFiles: Record<string, { key: string; sampleRate: number; channels: number; duration: number } | { error: string }>;
}): ReactNode {
  const { edit } = useSession();
  const isOverridden = rawValue !== undefined;

  const setVal = (val: JsonValue | undefined, merge = false): void => {
    edit({
      label: `${nodeId}.${name} の変更`,
      node: nodeId,
      ...(merge ? { mergeKey: `node:${nodeId}:${name}` } : {}),
      apply: (text) => setNodeValue(text, nodeId, name, val),
    });
  };

  const labelNode = (
    <span className="se-pfield__lbl">
      <span>{shortLabel(spec.doc)}</span>
      <code className="se-param-id">{name}</code>
      {isOverridden && (
        <button
          type="button"
          className="se-reset-btn"
          disabled={!editable}
          title="既定値に戻す"
          onClick={() => setVal(undefined)}
        >
          戻す
        </button>
      )}
    </span>
  );

  if (spec.kind === "enum") {
    const val = typeof rawValue === "string" ? rawValue : spec.default;
    return (
      <div className="se-pfield">
        <Select
          size="sm"
          label={labelNode}
          value={val}
          disabled={!editable}
          options={spec.values}
          onChange={(e) => setVal(e.target.value)}
        />
      </div>
    );
  }

  if (spec.kind === "bool") {
    if (typeof rawValue === "string") {
      return (
        <div className="se-pfield">
          <TextField
            size="sm"
            label={labelNode}
            value={rawValue}
            disabled={!editable}
            onChange={(e) => setVal(e.target.value)}
          />
        </div>
      );
    }
    const checked = typeof rawValue === "boolean" ? rawValue : spec.default;
    return (
      <div className="se-pfield">
        <div className="se-pfield__head">{labelNode}</div>
        <Switch checked={checked} disabled={!editable} onChange={(next) => setVal(next)} aria-label={name} />
      </div>
    );
  }

  if (spec.kind === "file") {
    return <FileParamEditor labelNode={labelNode} rawValue={rawValue} editable={editable} audioFiles={audioFiles} onChange={setVal} />;
  }

  if (spec.kind === "string") {
    return <StringParamEditor labelNode={labelNode} spec={spec} rawValue={rawValue} editable={editable} onChange={setVal} />;
  }

  if (spec.kind === "notes") {
    return <NotesParamEditor labelNode={labelNode} rawValue={rawValue} editable={editable} onChange={setVal} />;
  }

  if (spec.kind === "int") {
    return <IntParamEditor labelNode={labelNode} spec={spec} rawValue={rawValue} editable={editable} onChange={setVal} />;
  }

  return (
    <NumberParamEditor
      nodeId={nodeId}
      paramName={name}
      labelNode={labelNode}
      spec={spec}
      rawValue={rawValue}
      editable={editable}
      onChange={setVal}
    />
  );
}

function NumberParamEditor({
  nodeId,
  paramName,
  labelNode,
  spec,
  rawValue,
  editable,
  onChange,
}: {
  nodeId: string;
  paramName: string;
  labelNode: ReactNode;
  spec: NumberParamSpec;
  rawValue: JsonValue | undefined;
  editable: boolean;
  onChange: (val: JsonValue | undefined, merge?: boolean) => void;
}): ReactNode {
  const { model, edit } = useSession();
  const kind = classifyParamValue(rawValue);
  const isAnimCurve = kind === "tween" || kind === "keys";
  const modParsed = kind === "mod" ? parseModParam(rawValue, spec.default) : null;
  const isComplex = kind === "expr" || isAnimCurve;
  const [textMode, setTextMode] = useState(isComplex);
  const [modPickerOpen, setModPickerOpen] = useState(false);
  const [macroPickerOpen, setMacroPickerOpen] = useState(false);
  const [draft, setDraft] = useState(() =>
    rawValue === undefined ? String(spec.default) : typeof rawValue === "string" ? rawValue : JSON.stringify(rawValue),
  );
  const [parseErr, setParseErr] = useState<string | null>(null);

  useEffect(() => {
    setTextMode(kind === "expr" || kind === "tween" || kind === "keys");
    setDraft(rawValue === undefined ? String(spec.default) : typeof rawValue === "string" ? rawValue : JSON.stringify(rawValue));
    setParseErr(null);
  }, [rawValue, kind, spec.default]);

  const baseRaw = modParsed ? modParsed.base : rawValue;
  const numVal = typeof baseRaw === "number" ? baseRaw : spec.default;
  const min = spec.min ?? spec.hardMin ?? 0;
  const max = spec.max ?? spec.hardMax ?? Math.max(min + 1, spec.default * 2 || 1);
  const useLog = spec.curve === "exp" && min > 0 && max > min;
  const canAnimate = spec.animatable !== false;

  const toSlider = (v: number): number => {
    const clamped = Math.max(min, Math.min(max, v));
    if (!useLog) return clamped;
    return (Math.log(clamped) - Math.log(min)) / (Math.log(max) - Math.log(min));
  };

  const toNorm01 = (v: number): number => {
    if (useLog) return Math.max(0, Math.min(1, toSlider(v)));
    return Math.max(0, Math.min(1, (v - min) / Math.max(1e-9, max - min)));
  };

  const fromSlider = (s: number): number => {
    if (!useLog) return Number(s.toFixed(4));
    const v = Math.exp(Math.log(min) + s * (Math.log(max) - Math.log(min)));
    return v >= 100 ? Math.round(v) : Number(v.toFixed(3));
  };

  const updateBaseNumeric = (nextNum: number, merge = true): void => {
    if (modParsed) {
      onChange(serializeModParam({ ...modParsed, base: nextNum }), merge);
    } else {
      onChange(nextNum, merge);
    }
  };

  const candidates = modSourceCandidates(model.nodes, nodeId);

  const attachModSource = (sourceId: string): void => {
    const defaults = defaultModAmountForSpec(spec);
    const newRoute: ModRouteDraft = {
      mod: sourceId,
      amount: defaults.amount,
      source: "wave",
      curve: defaults.curve,
      bipolar: true,
      shape: 1,
    };
    const next = modParsed
      ? { ...modParsed, routes: [...modParsed.routes, newRoute] }
      : { base: rawValue !== undefined ? rawValue : spec.default, routes: [newRoute] };
    onChange(serializeModParam(next));
    setModPickerOpen(false);
  };

  const createAndAttachMod = (nodeType: "mod.cv" | "env.curve"): void => {
    const defaults = defaultModAmountForSpec(spec);
    edit({
      label: `${nodeType} を作成して ${nodeId}.${paramName} に変調接続`,
      node: nodeId,
      apply: (text) => {
        const created = addNode(text, nodeType);
        let cur = created.text;
        if (nodeType === "env.curve") {
          cur = setNodeValue(cur, created.id, "preset", "ramp_down");
        }
        const newRoute: ModRouteDraft = {
          mod: created.id,
          amount: defaults.amount,
          source: "wave",
          curve: defaults.curve,
          bipolar: nodeType === "mod.cv",
          shape: 1,
        };
        const next = modParsed
          ? { ...modParsed, routes: [...modParsed.routes, newRoute] }
          : { base: rawValue !== undefined ? rawValue : spec.default, routes: [newRoute] };
        return setNodeValue(cur, nodeId, paramName, serializeModParam(next));
      },
    });
    setModPickerOpen(false);
  };

  const updateModRoute = (idx: number, patch: Partial<ModRouteDraft> | null, merge = false): void => {
    if (!modParsed) return;
    const nextRoutes =
      patch === null
        ? modParsed.routes.filter((_, k) => k !== idx)
        : modParsed.routes.map((r, k) => (k === idx ? { ...r, ...patch } : r));
    onChange(serializeModParam({ ...modParsed, routes: nextRoutes }), merge);
  };

  const numericGraphParams = model.params.filter((gp) => gp.type === "number" || gp.type === "int");

  const bindMacroParam = (gpName: string, isNormalizedMacro: boolean): void => {
    const lo = Number(min.toPrecision(3));
    const hi = Number(max.toPrecision(3));
    const expr = isNormalizedMacro
      ? useLog && lo > 0
        ? `round(${lo} * pow(${Number((hi / lo).toPrecision(3))}, $${gpName}))`
        : `lerp($${gpName}, ${lo}, ${hi})`
      : `$${gpName}`;
    onChange(expr);
    setMacroPickerOpen(false);
  };

  const createAndBindMacro = (): void => {
    const used = new Set(model.params.map((gp) => gp.name));
    let idx = 1;
    while (used.has(`macro${idx}`)) idx++;
    const macroName = `macro${idx}`;
    const initNorm = Math.round(toNorm01(numVal) * 100) / 100;
    const lo = Number(min.toPrecision(3));
    const hi = Number(max.toPrecision(3));
    const expr =
      useLog && lo > 0
        ? `round(${lo} * pow(${Number((hi / lo).toPrecision(3))}, $${macroName}))`
        : `lerp($${macroName}, ${lo}, ${hi})`;

    edit({
      label: `Macro $${macroName} を作成して ${nodeId}.${paramName} に割当`,
      node: nodeId,
      apply: (text) => {
        const withParam = addGraphParam(text, macroName, {
          type: "number",
          value: initNorm,
          min: 0,
          max: 1,
          label: `Macro ${idx} (${paramName})`,
        });
        return setNodeValue(withParam, nodeId, paramName, expr);
      },
    });
    setMacroPickerOpen(false);
  };

  // スライダー上の変調レンジ帯（0..100%）
  const modBarRange = (() => {
    if (!modParsed || modParsed.routes.length === 0) return null;
    let loV = numVal;
    let hiV = numVal;
    for (const r of modParsed.routes) {
      if (r.curve === "exp" && numVal > 0) {
        const a = r.bipolar ? numVal * Math.pow(2, -Math.abs(r.amount)) : numVal;
        const b = numVal * Math.pow(2, r.amount);
        loV = Math.min(loV, a, b);
        hiV = Math.max(hiV, a, b);
      } else {
        const a = r.bipolar ? numVal - Math.abs(r.amount) : numVal;
        const b = numVal + r.amount;
        loV = Math.min(loV, a, b);
        hiV = Math.max(hiV, a, b);
      }
    }
    const leftPct = toNorm01(loV) * 100;
    const rightPct = toNorm01(hiV) * 100;
    return { left: Math.min(leftPct, rightPct), width: Math.max(2, Math.abs(rightPct - leftPct)) };
  })();

  const commitDraft = (): void => {
    const t = draft.trim();
    if (t === "") {
      onChange(undefined);
      setParseErr(null);
      return;
    }
    if (t.startsWith("{")) {
      try {
        const obj = JSON.parse(t) as JsonValue;
        onChange(obj);
        setParseErr(null);
      } catch {
        setParseErr("JSON の形式を確認してください。");
      }
      return;
    }
    const asNum = Number(t);
    if (!Number.isNaN(asNum) && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(t)) {
      onChange(asNum);
    } else {
      onChange(t);
    }
    setParseErr(null);
  };

  return (
    <div className="se-pfield">
      <div className="se-pfield__head">
        {labelNode}
        <div className="se-pfield__btns">
          {canAnimate && (
            <button
              type="button"
              className={`se-tiny-btn ${modParsed ? "is-mod-on" : ""}`}
              disabled={!editable}
              title="LFO / MSEG などのノードで変調（+Mod）"
              onClick={() => {
                setMacroPickerOpen(false);
                setModPickerOpen((v) => !v);
              }}
            >
              {modParsed ? `Mod(${modParsed.routes.length})` : "+Mod"}
            </button>
          )}
          <button
            type="button"
            className="se-tiny-btn"
            disabled={!editable}
            title="Macro (params) に紐づけて調整画面から一括操作"
            onClick={() => {
              setModPickerOpen(false);
              setMacroPickerOpen((v) => !v);
            }}
          >
            Macro
          </button>
          {canAnimate && !isAnimCurve && !modParsed && (
            <button
              type="button"
              className="se-tiny-btn"
              disabled={!editable}
              title="時間カーブ（tween）へ変換して直接ドラッグ編集"
              onClick={() => {
                const startVal = numVal;
                const endVal = useLog ? Math.max(min, Math.round(startVal * 0.35)) : Math.max(min, Number((startVal * 0.4).toFixed(3)));
                onChange({
                  from: startVal,
                  to: endVal,
                  start: 0,
                  end: Number(Math.max(0.05, model.audio.duration * 0.6).toFixed(3)),
                  ease: "outExpo",
                  curve: useLog && startVal > 0 && endVal > 0 ? "exp" : "linear",
                });
              }}
            >
              カーブ
            </button>
          )}
          <button
            type="button"
            className="se-tiny-btn"
            title="式・JSON 編集モード切替"
            onClick={() => setTextMode((v) => !v)}
          >
            {textMode ? "UI" : "式"}
          </button>
        </div>
      </div>

      {modPickerOpen && editable && (
        <div className="se-mod-picker" data-testid={`mod-picker-${paramName}`}>
          <div className="se-mod-picker__quick">
            <Button size="sm" variant="primary" iconStart="plus" onClick={() => createAndAttachMod("mod.cv")}>
              LFO を作って接続
            </Button>
            <Button size="sm" variant="secondary" iconStart="plus" onClick={() => createAndAttachMod("env.curve")}>
              MSEG を作って接続
            </Button>
          </div>
          {candidates.length > 0 && (
            <div className="se-mod-picker__list">
              {candidates.slice(0, 8).map((c) => (
                <button key={c.id} type="button" className="se-palette-chip" onClick={() => attachModSource(c.id)}>
                  {c.id} ({c.type})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {macroPickerOpen && editable && (
        <div className="se-mod-picker" data-testid={`macro-picker-${paramName}`}>
          <div className="se-mod-picker__quick">
            <Button size="sm" variant="primary" iconStart="plus" onClick={createAndBindMacro}>
              新規 Macro を作成＆割当
            </Button>
          </div>
          {numericGraphParams.length > 0 && (
            <div className="se-mod-picker__list">
              {numericGraphParams.map((gp) => (
                <button
                  key={gp.name}
                  type="button"
                  className="se-palette-chip"
                  onClick={() => bindMacroParam(gp.name, gp.min === 0 && gp.max === 1)}
                >
                  ${gp.name}
                  {gp.label ? ` (${gp.label})` : ""}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {isAnimCurve && rawValue !== undefined && (
        <AnimCurveEditor
          nodeId={nodeId}
          paramName={paramName}
          spec={spec}
          rawValue={rawValue}
          duration={model.audio.duration}
          editable={editable}
        />
      )}

      {textMode ? (
        <div className="se-pfield__expr">
          <TextField
            size="sm"
            value={draft}
            disabled={!editable}
            error={parseErr ?? undefined}
            fieldClassName="se-mono"
            placeholder='数値 / "$pitch" / {"from":180,"to":45,...}'
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => !e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === "Enter" && commitDraft()}
          />
        </div>
      ) : (
        <div className="se-pfield__slider-wrap">
          <div className="se-pfield__slider-row">
            <div className="se-slider-box">
              <input
                type="range"
                className="se-slider"
                min={useLog ? 0 : min}
                max={useLog ? 1 : max}
                step={useLog ? 0.005 : Number(((max - min) / 200).toPrecision(2)) || 0.01}
                value={toSlider(numVal)}
                disabled={!editable}
                onChange={(e) => updateBaseNumeric(fromSlider(Number(e.target.value)), true)}
              />
              {modBarRange && (
                <div className="se-mod-bar" aria-hidden>
                  <div className="se-mod-bar__fill" style={{ left: `${modBarRange.left}%`, width: `${modBarRange.width}%` }} />
                </div>
              )}
            </div>
            <input
              type="number"
              className="se-num-inline"
              value={numVal}
              step={Number(((max - min) / 100).toPrecision(2)) || 0.01}
              disabled={!editable}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) updateBaseNumeric(n, true);
              }}
            />
            {spec.unit && <span className="se-unit">{spec.unit}</span>}
          </div>

          {modParsed && modParsed.routes.length > 0 && (
            <div className="se-mod-routes" data-testid={`mod-routes-${paramName}`}>
              {modParsed.routes.map((route, idx) => {
                const amtSpan = route.curve === "exp" ? 4 : Math.max(0.5, max - min);
                return (
                  <div key={`${route.mod}-${idx}`} className="se-mod-card">
                    <div className="se-mod-card__top">
                      <span className="se-mod-badge">~</span>
                      <Select
                        size="sm"
                        aria-label="変調元ノード"
                        value={route.mod}
                        disabled={!editable}
                        options={candidates.map((c) => ({ value: c.id, label: c.id }))}
                        onChange={(e) => updateModRoute(idx, { mod: e.target.value })}
                      />
                      <button
                        type="button"
                        className="se-tiny-btn"
                        disabled={!editable}
                        title="双極 (±) / 単極 (+) 切替"
                        onClick={() => updateModRoute(idx, { bipolar: !route.bipolar })}
                      >
                        {route.bipolar ? "±Bi" : "+Uni"}
                      </button>
                      <button
                        type="button"
                        className="se-tiny-btn"
                        disabled={!editable}
                        title="線形 / オクターブ(Exp) 切替"
                        onClick={() => updateModRoute(idx, { curve: route.curve === "exp" ? "linear" : "exp" })}
                      >
                        {route.curve === "exp" ? "Oct" : "Lin"}
                      </button>
                      <button
                        type="button"
                        className="se-tiny-btn"
                        disabled={!editable}
                        title="この変調を削除"
                        onClick={() => updateModRoute(idx, null)}
                      >
                        ×
                      </button>
                    </div>
                    <div className="se-mod-card__bot">
                      <input
                        type="range"
                        className="se-slider"
                        min={-amtSpan}
                        max={amtSpan}
                        step={Number((amtSpan / 100).toPrecision(2)) || 0.01}
                        value={Math.max(-amtSpan, Math.min(amtSpan, route.amount))}
                        disabled={!editable}
                        onChange={(e) => updateModRoute(idx, { amount: Number(e.target.value) }, true)}
                      />
                      <span className="se-mono se-mod-amt">
                        {route.amount >= 0 ? `+${route.amount.toFixed(2)}` : route.amount.toFixed(2)}
                        {route.curve === "exp" ? "oct" : ""}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function IntParamEditor({
  labelNode,
  spec,
  rawValue,
  editable,
  onChange,
}: {
  labelNode: ReactNode;
  spec: Extract<ParamSpec, { kind: "int" }>;
  rawValue: JsonValue | undefined;
  editable: boolean;
  onChange: (val: JsonValue | undefined, merge?: boolean) => void;
}): ReactNode {
  const isExpr = typeof rawValue === "string";
  const [exprMode, setExprMode] = useState(isExpr);
  const [draft, setDraft] = useState(() => (rawValue === undefined ? String(spec.default) : String(rawValue)));

  useEffect(() => {
    setExprMode(typeof rawValue === "string");
    setDraft(rawValue === undefined ? String(spec.default) : String(rawValue));
  }, [rawValue, spec.default]);

  const intVal = typeof rawValue === "number" ? Math.round(rawValue) : spec.default;
  const intMin = spec.min ?? spec.hardMin ?? 0;
  const intMax = spec.max ?? spec.hardMax ?? Math.max(intMin + 100, spec.default * 2 || 100);

  return (
    <div className="se-pfield">
      <div className="se-pfield__head">
        {labelNode}
        <button type="button" className="se-tiny-btn" onClick={() => setExprMode((v) => !v)}>
          {exprMode ? "数値" : "$式"}
        </button>
      </div>
      {exprMode ? (
        <TextField
          size="sm"
          value={draft}
          disabled={!editable}
          fieldClassName="se-mono"
          placeholder='例: "$seed + 1"'
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const t = draft.trim();
            if (/^-?\d+$/.test(t)) onChange(Number(t));
            else if (t !== "") onChange(t);
          }}
        />
      ) : (
        <div className="se-pfield__slider-row">
          <input
            type="range"
            className="se-slider"
            min={intMin}
            max={Math.min(intMax, intMin + 1000)}
            step={1}
            value={Math.max(intMin, Math.min(intMax, intVal))}
            disabled={!editable}
            onChange={(e) => onChange(Math.round(Number(e.target.value)), true)}
          />
          <input
            type="number"
            className="se-num-inline"
            value={intVal}
            step={1}
            disabled={!editable}
            onChange={(e) => {
              const n = Math.round(Number(e.target.value));
              if (Number.isFinite(n)) onChange(n, true);
            }}
          />
        </div>
      )}
    </div>
  );
}

function FileParamEditor({
  labelNode,
  rawValue,
  editable,
  audioFiles,
  onChange,
}: {
  labelNode: ReactNode;
  rawValue: JsonValue | undefined;
  editable: boolean;
  audioFiles: Record<string, { key: string; sampleRate: number; channels: number; duration: number } | { error: string }>;
  onChange: (val: JsonValue | undefined) => void;
}): ReactNode {
  const cur = typeof rawValue === "string" ? rawValue : "";
  const [draft, setDraft] = useState(cur);
  useEffect(() => setDraft(cur), [cur]);
  const info = audioFiles[cur];

  return (
    <div className="se-pfield">
      <TextField
        size="sm"
        label={labelNode}
        value={draft}
        disabled={!editable}
        fieldClassName="se-mono"
        placeholder="assets/voice-sample.wav"
        error={info && "error" in info ? info.error : undefined}
        description={
          info && "key" in info ? `${info.sampleRate}Hz / ${info.channels}ch / ${info.duration.toFixed(2)}s` : undefined
        }
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft.trim() !== cur) onChange(draft.trim());
        }}
      />
    </div>
  );
}

function StringParamEditor({
  labelNode,
  spec,
  rawValue,
  editable,
  onChange,
}: {
  labelNode: ReactNode;
  spec: StringParamSpec;
  rawValue: JsonValue | undefined;
  editable: boolean;
  onChange: (val: JsonValue | undefined) => void;
}): ReactNode {
  const cur = typeof rawValue === "string" ? rawValue : spec.default;
  const [draft, setDraft] = useState(cur);
  useEffect(() => setDraft(cur), [cur]);
  const err = spec.validate && draft.trim().length > 0 ? spec.validate(draft.trim()) : null;

  const commit = (): void => {
    const trimmed = draft.trim();
    if (trimmed === cur.trim()) return;
    if (spec.validate && trimmed.length > 0 && spec.validate(trimmed)) return;
    onChange(trimmed.length === 0 && spec.default === "" ? undefined : trimmed);
  };

  return (
    <div className="se-pfield">
      <TextField
        size="sm"
        label={labelNode}
        value={draft}
        disabled={!editable}
        fieldClassName="se-mono"
        placeholder={spec.placeholder ?? "テキスト / 数式"}
        error={err ?? undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === "Enter") {
            commit();
          }
        }}
      />
    </div>
  );
}

function NotesParamEditor({
  labelNode,
  rawValue,
  editable,
  onChange,
}: {
  labelNode: ReactNode;
  rawValue: JsonValue | undefined;
  editable: boolean;
  onChange: (val: JsonValue | undefined) => void;
}): ReactNode {
  const notes = Array.isArray(rawValue)
    ? rawValue.filter((x): x is JsonObject => typeof x === "object" && x !== null && !Array.isArray(x))
    : [];

  const updateNote = (index: number, key: string, rawStr: string): void => {
    const next = notes.map((n, i) => {
      if (i !== index) return n;
      const copy: JsonObject = { ...n };
      const t = rawStr.trim();
      if (t === "" && (key === "gain" || key === "release" || key === "pan")) {
        delete copy[key];
      } else {
        const asNum = Number(t);
        copy[key] = !Number.isNaN(asNum) && /^-?\d+(\.\d+)?$/.test(t) ? asNum : t;
      }
      return copy;
    });
    onChange(next);
  };

  return (
    <div className="se-pfield">
      <div className="se-pfield__head">
        {labelNode}
        <Button
          size="sm"
          variant="ghost"
          iconStart="plus"
          disabled={!editable}
          onClick={() => {
            const last = notes[notes.length - 1];
            const lastAt = typeof last?.at === "number" ? last.at : 0;
            onChange([...notes, { at: Number((lastAt + 0.08).toFixed(3)), freq: 880, dur: 0.1 }]);
          }}
        >
          音追加
        </Button>
      </div>
      <div className="se-notes-list">
        {notes.map((ev, idx) => (
          <div key={idx} className="se-note-row">
            <input
              className="se-note-cell"
              title="開始時刻 (s)"
              value={String(ev.at ?? 0)}
              disabled={!editable}
              onChange={(e) => updateNote(idx, "at", e.target.value)}
            />
            <input
              className="se-note-cell se-note-cell--wide"
              title="周波数 (Hz または式)"
              value={String(ev.freq ?? 440)}
              disabled={!editable}
              onChange={(e) => updateNote(idx, "freq", e.target.value)}
            />
            <input
              className="se-note-cell"
              title="長さ (s)"
              value={String(ev.dur ?? 0.1)}
              disabled={!editable}
              onChange={(e) => updateNote(idx, "dur", e.target.value)}
            />
            <button
              type="button"
              className="se-tiny-btn"
              disabled={!editable || notes.length <= 1}
              title="この音を削除"
              onClick={() => onChange(notes.filter((_, i) => i !== idx))}
            >
              ×
            </button>
          </div>
        ))}
        <div className="se-note-cols">
          <span>at(s)</span>
          <span>freq(Hz/式)</span>
          <span>dur(s)</span>
          <span />
        </div>
      </div>
    </div>
  );
}
