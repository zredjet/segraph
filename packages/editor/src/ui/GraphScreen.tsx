// 「グラフ（Graph）」画面 — React Flow + 各ノード小型波形サムネイル + S ソロ試聴 + M バイパス + ノード定義駆動インスペクタ。

import {
  Background,
  BackgroundVariant,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  NODE_LIST,
  addNode,
  autoLayout,
  clearLayout,
  connectInput,
  duplicateNodes,
  insertNodeOnEdge,
  isLoopFriendlyNode,
  matchesNodeQuery,
  normalizeSearchText,
  partToNodeDef,
  removeNode,
  scoreNodeQuery,
  setLayout,
  spliceNodeIntoEdge,
  toggleNodeDisabled,
  type NodeDef,
  type ParsedPartDef,
  type StereoBuffer,
} from "@segraph/core";
import { Badge, Button, TextField } from "../aizome/components";
import { issueNode, relatedNodeIds, type FlowHighlight, type NodeView } from "../model/graph";
import { CATEGORY_ORDER, categoryColor, categoryLabel, nodeCategory, shortLabel, shortSummary } from "../model/labels";
import { collectModMatrixRows } from "../model/mod";
import { AuditionBar } from "./AuditionBar";
import { Inspector } from "./Inspector";
import { ModMatrixPanel } from "./ModMatrix";
import { useAudioSnapshot, useDoc, useEditor, useSession, useUi, useValidSelection } from "./state";
import { MiniWaveform } from "./Visualizer";

function isImeComposing(e: ReactKeyboardEvent | KeyboardEvent): boolean {
  const native = "nativeEvent" in e ? e.nativeEvent : e;
  return native.isComposing || e.key === "Process" || native.keyCode === 229;
}

const NODE_WIDTH = 178;
const COLUMN_GAP = 54;
const ROW_GAP = 24;

function shownInputs(view: NodeView, spare = false): string[] {
  let spared = !spare;
  return Object.entries(view.def?.inputs ?? {}).flatMap(([name, spec]) => {
    if (!spec.optional || view.inputs[name] !== null) return [name];
    if (spared) return [];
    spared = true;
    return [name];
  });
}

function nodeHeight(inputCount: number): number {
  return 44 + (inputCount > 0 ? inputCount * 18 + 6 : 0) + 52;
}

interface CardData extends Record<string, unknown> {
  view: NodeView;
}

type CardNode = Node<CardData, "se">;

interface GraphViewContextValue {
  nodeBuffers: ReadonlyMap<string, StereoBuffer> | undefined;
  nodeTimings: ReadonlyMap<string, { elapsedMs: number; pct: number }> | undefined;
  showProfile: boolean;
  soloNodeId: string | null;
  changed: ReadonlySet<string>;
  failed: ReadonlySet<string>;
  flow: FlowHighlight;
  hasSelection: boolean;
  connecting: boolean;
  editable: boolean;
  onSolo: (id: string) => void;
  onBypass: (id: string) => void;
}

const GraphViewContext = createContext<GraphViewContextValue | null>(null);

function computeBufferLevel(buf: StereoBuffer | undefined): { peakDb: number; pct: number; clipping: boolean; silent: boolean } {
  if (!buf || buf.length === 0) return { peakDb: -Infinity, pct: 0, clipping: false, silent: true };
  let peak = 0;
  const step = Math.max(1, Math.floor(buf.length / 2048));
  for (let i = 0; i < buf.length; i += step) {
    const a = Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!));
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return { peakDb: -Infinity, pct: 0, clipping: false, silent: true };
  const peakDb = 20 * Math.log10(peak);
  const pct = Math.max(2, Math.min(100, ((peakDb + 54) / 54) * 100));
  return { peakDb, pct, clipping: peak >= 0.99, silent: false };
}

const SeNodeCard = memo(function SeNodeCard({ data, selected }: NodeProps<CardNode>): ReactNode {
  const ctx = useContext(GraphViewContext);
  if (!ctx) return null;
  const { view } = data;
  const accent = categoryColor(view.type);
  const inputs = shownInputs(view, ctx.connecting);
  const buf = ctx.nodeBuffers?.get(view.id);
  const level = useMemo(() => computeBufferLevel(buf), [buf]);
  const isSolo = ctx.soloNodeId === view.id;
  const isChanged = ctx.changed.has(view.id);
  const isFailed = ctx.failed.has(view.id);
  const isRelated = !ctx.hasSelection || selected || ctx.flow.upstream.has(view.id) || ctx.flow.downstream.has(view.id);
  const timing = ctx.showProfile ? ctx.nodeTimings?.get(view.id) : undefined;
  const heatClass = !timing ? "" : timing.pct >= 35 ? "is-hot" : timing.pct >= 15 ? "is-warm" : "is-cool";

  return (
    <div
      className={`se-node ${selected ? "is-selected" : ""} ${view.disabled ? "is-disabled" : ""} ${isSolo ? "is-solo" : ""} ${isFailed ? "is-error" : ""} ${!isRelated ? "is-dimmed" : ""}`}
      style={{ width: NODE_WIDTH, borderTopColor: accent }}
      data-testid={`node-${view.id}`}
    >
      <div className="se-node__head">
        <div className="se-node__titles">
          <span className="se-node__id">{view.id}</span>
          <span className="se-node__type">{view.type}</span>
        </div>
        <div className="se-node__quick">
          <button
            type="button"
            className={`se-node__pill ${isSolo ? "is-on" : ""}`}
            title="ソロ試聴 (S)"
            onClick={(e) => {
              e.stopPropagation();
              ctx.onSolo(view.id);
            }}
          >
            S
          </button>
          {!view.output && (
            <button
              type="button"
              className={`se-node__pill ${view.disabled ? "is-bypass" : ""}`}
              disabled={!ctx.editable}
              title="バイパス (M)"
              onClick={(e) => {
                e.stopPropagation();
                ctx.onBypass(view.id);
              }}
            >
              M
            </button>
          )}
        </div>
      </div>

      {(isChanged || isFailed || timing || view.monitorOnly) && (
        <div className="se-node__flags">
          {view.monitorOnly && <Badge tone="primary">SOFT-PROOF</Badge>}
          {isFailed && <Badge tone="danger">エラー</Badge>}
          {isChanged && <Badge tone="primary">変更</Badge>}
          {timing && (
            <span className={`se-node__timing ${heatClass}`} title={`計算時間 ${timing.elapsedMs.toFixed(2)}ms (${timing.pct.toFixed(0)}%)`}>
              {timing.elapsedMs.toFixed(1)}ms ({Math.round(timing.pct)}%)
            </span>
          )}
        </div>
      )}

      {(inputs.length > 0 || view.modEdges.length > 0) && (
        <div className="se-node__inputs">
          {inputs.map((inName) => {
            const spec = view.def?.inputs[inName];
            const connected = view.inputs[inName] !== null;
            return (
              <div key={inName} className={`se-node__port ${connected ? "" : "is-open"}`}>
                <Handle
                  type="target"
                  position={Position.Left}
                  id={inName}
                  className="se-handle se-handle--in"
                />
                <span>{inName}</span>
                {spec?.optional && <span className="se-port-opt">?</span>}
              </div>
            );
          })}
          {[...new Map(view.modEdges.map((m) => [m.param, m])).values()].map((m) => {
            const srcs = view.modEdges.filter((x) => x.param === m.param).map((x) => x.source).join(", ");
            return (
              <div key={`mod:${m.param}`} className="se-node__port" title={`変調: ${srcs} → ${m.param}`}>
                <Handle
                  type="target"
                  position={Position.Left}
                  id={`mod:${m.param}`}
                  className="se-handle se-handle--in"
                />
                <span style={{ color: "#f59e0b" }}>~{m.param}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="se-node__wave">
        <MiniWaveform buffer={buf} width={NODE_WIDTH - 14} height={36} accent={accent} muted={view.disabled} />
      </div>

      <div
        className={`se-node__meter ${level.clipping ? "is-clip" : ""} ${level.silent ? "is-silent" : ""}`}
        data-testid={`node-meter-${view.id}`}
        title={level.silent ? "信号なし (-∞ dB)" : `ピークレベル ${level.peakDb.toFixed(1)} dB`}
      >
        <div className="se-node__meter-track">
          <div
            className={`se-node__meter-fill ${level.clipping ? "is-clip" : level.peakDb > -6 ? "is-hot" : ""}`}
            style={{ width: `${view.disabled ? 0 : level.pct.toFixed(1)}%` }}
          />
        </div>
        <span className="se-node__meter-db se-mono">
          {view.disabled ? "BYP" : level.silent ? "-∞" : `${level.peakDb >= 0 ? "+" : ""}${level.peakDb.toFixed(0)}dB`}
        </span>
      </div>

      {!view.output && (
        <Handle type="source" position={Position.Right} id="out" className="se-handle se-handle--out" />
      )}
    </div>
  );
});

const NODE_TYPES = { se: SeNodeCard };
const FIT_VIEW_OPTIONS = { padding: 0.16 };
const PRO_OPTIONS = { hideAttribution: true };
const MINIMAP_STYLE = { background: "var(--surface)", border: "1px solid var(--border)" };
const miniMapNodeColor = (n: Node): string => categoryColor((n.data as CardData).view.type);

export function GraphScreen(): ReactNode {
  const selection = useValidSelection();
  return (
    <main className="se-main">
      <ReactFlowProvider>
        <GraphStage selection={selection} />
      </ReactFlowProvider>
      <Inspector selection={selection} />
    </main>
  );
}

function GraphStage({ selection }: { selection: readonly string[] }): ReactNode {
  const { ui, engine } = useEditor();
  const doc = useDoc();
  const uiState = useUi();
  const snap = useAudioSnapshot();
  const { model, editable, edit } = useSession();
  const flow = useReactFlow<CardNode>();

  const [connecting, setConnecting] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [paletteInitialQuery, setPaletteInitialQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [showProfile, setShowProfile] = useState(true);
  const modRouteCount = useMemo(() => collectModMatrixRows(model).length, [model]);
  const [edgePopup, setEdgePopup] = useState<{ source: string; target: string; input: string } | null>(null);
  const [dropEdgeTarget, setDropEdgeTarget] = useState<{ edgeId: string; nodeId: string; source: string; target: string; input: string } | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const dragMovedRef = useRef<Record<string, [number, number]>>({});

  const selectedSet = useMemo(() => new Set(selection), [selection]);
  const flowHighlight = useMemo(() => relatedNodeIds(model.nodes, selection), [model.nodes, selection]);

  const shapeKey = JSON.stringify([
    model.nodes.map((n) => [n.id, shownInputs(n).length + n.modEdges.length, Object.values(n.inputs), n.modEdges]),
    model.layout,
  ]);
  const positions = useMemo(() => {
    const heights = new Map(model.nodes.map((n) => [n.id, nodeHeight(shownInputs(n).length + n.modEdges.length)]));
    return autoLayout(
      model.nodes.map((n) => ({
        id: n.id,
        inputs: [
          ...Object.values(n.inputs).filter((x): x is string => x !== null),
          ...n.modEdges.map((m) => m.source),
        ],
      })),
      model.layout,
      {
        size: (id) => [NODE_WIDTH, heights.get(id) ?? 110],
        columnGap: COLUMN_GAP,
        rowGap: ROW_GAP,
      },
    );
    // shapeKey が変化したときだけ再計算する
  }, [shapeKey]);

  const [dragPositions, setDragPositions] = useState<Record<string, { x: number; y: number }>>({});
  const nodeIdsRef = useRef<ReadonlySet<string>>(new Set());
  nodeIdsRef.current = useMemo(() => new Set(model.nodes.map((n) => n.id)), [model.nodes]);

  const rfNodes = useMemo<CardNode[]>(
    () =>
      model.nodes.map((view) => {
        const drag = dragPositions[view.id];
        const pos = positions[view.id] ?? [0, 0];
        return {
          id: view.id,
          type: "se",
          position: drag ?? { x: pos[0], y: pos[1] },
          selected: selectedSet.has(view.id),
          data: { view },
        };
      }),
    [model.nodes, positions, dragPositions, selectedSet],
  );

  const rfEdges = useMemo<Edge[]>(() => {
    const out: Edge[] = [];
    for (const node of model.nodes) {
      for (const [inName, src] of Object.entries(node.inputs)) {
        if (!src) continue;
        const active =
          selection.length === 0 ||
          selectedSet.has(node.id) ||
          selectedSet.has(src) ||
          flowHighlight.upstream.has(node.id) ||
          flowHighlight.downstream.has(src);
        const edgeId = `${src}->${node.id}:${inName}`;
        const isDropHot = dropEdgeTarget?.edgeId === edgeId;
        out.push({
          id: edgeId,
          source: src,
          sourceHandle: "out",
          target: node.id,
          targetHandle: inName,
          animated: isDropHot || (snap.playing && active),
          style: {
            stroke: isDropHot ? "#f59e0b" : active ? "var(--primary)" : "var(--border-strong)",
            strokeWidth: isDropHot ? 3.5 : active ? 2 : 1.5,
            strokeDasharray: isDropHot ? "6 3" : undefined,
            opacity: isDropHot ? 1 : active ? 1 : 0.35,
          },
        });
      }
      for (const m of node.modEdges) {
        const active =
          selection.length === 0 ||
          selectedSet.has(node.id) ||
          selectedSet.has(m.source) ||
          flowHighlight.upstream.has(node.id) ||
          flowHighlight.downstream.has(m.source);
        out.push({
          id: `${m.source}~>${node.id}:${m.param}`,
          source: m.source,
          sourceHandle: "out",
          target: node.id,
          targetHandle: `mod:${m.param}`,
          animated: snap.playing && active,
          style: {
            stroke: active ? "#f59e0b" : "var(--border-strong)",
            strokeWidth: active ? 1.8 : 1.2,
            strokeDasharray: "5 3",
            opacity: active ? 0.92 : 0.32,
          },
        });
      }
    }
    return out;
  }, [model.nodes, selection.length, selectedSet, flowHighlight, snap.playing, dropEdgeTarget]);

  /** ドラッグ中ノードの中心点が既存ケーブルの中点に近ければ割り込み候補辺を返す。 */
  const findSpliceCandidate = useCallback(
    (nodeId: string, pos: { x: number; y: number }) => {
      if (!editable) return null;
      const dragged = model.nodes.find((n) => n.id === nodeId);
      if (!dragged || dragged.output || !dragged.def) return null;
      const hasInput = Object.keys(dragged.def.inputs).length > 0;
      if (!hasInput) return null;

      const cx = pos.x + NODE_WIDTH * 0.5;
      const cy = pos.y + 56;
      let best: { edgeId: string; nodeId: string; source: string; target: string; input: string; dist: number } | null = null;

      for (const targetNode of model.nodes) {
        if (targetNode.id === nodeId) continue;
        const tPos = positions[targetNode.id];
        if (!tPos) continue;
        for (const [inName, srcId] of Object.entries(targetNode.inputs)) {
          if (!srcId || srcId === nodeId) continue;
          const sPos = positions[srcId];
          if (!sPos) continue;
          const sx = sPos[0] + NODE_WIDTH;
          const sy = sPos[1] + 54;
          const tx = tPos[0];
          const ty = tPos[1] + 54;
          // 線分 (sx,sy)-(tx,ty) への最短距離を計算
          const vx = tx - sx;
          const vy = ty - sy;
          const lenSq = vx * vx + vy * vy;
          if (lenSq < 100) continue;
          const t = Math.max(0.15, Math.min(0.85, ((cx - sx) * vx + (cy - sy) * vy) / lenSq));
          const px = sx + t * vx;
          const py = sy + t * vy;
          const dist = Math.hypot(cx - px, cy - py);
          if (dist < 38 && (!best || dist < best.dist)) {
            best = { edgeId: `${srcId}->${targetNode.id}:${inName}`, nodeId, source: srcId, target: targetNode.id, input: inName, dist };
          }
        }
      }
      return best;
    },
    [editable, model.nodes, positions],
  );

  const onNodeDrag = useCallback(
    (_e: unknown, node: CardNode) => {
      if (!editable) return;
      const hit = findSpliceCandidate(node.id, node.position);
      setDropEdgeTarget((prev) => (prev?.edgeId === hit?.edgeId ? prev : hit));
    },
    [editable, findSpliceCandidate],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<CardNode>[]) => {
      let hasPos = false;
      const posPatch: Record<string, { x: number; y: number }> = {};
      let nextSel: Set<string> | null = null;

      for (const ch of changes) {
        if (ch.type === "position" && ch.position) {
          hasPos = true;
          posPatch[ch.id] = ch.position;
          dragMovedRef.current[ch.id] = [Math.round(ch.position.x), Math.round(ch.position.y)];
        } else if (ch.type === "select") {
          if (!nextSel) nextSel = new Set(ui.getState().selection);
          if (ch.selected) nextSel.add(ch.id);
          else nextSel.delete(ch.id);
        }
      }

      if (hasPos) {
        setDragPositions((prev) => ({ ...prev, ...posPatch }));
      }
      if (nextSel) {
        const cur = ui.getState().selection;
        const valid = nodeIdsRef.current;
        const next = [...nextSel].filter((id) => valid.has(id));
        if (next.length !== cur.length || next.some((id, i) => cur[i] !== id)) {
          ui.set({ selection: next });
        }
      }
    },
    [ui],
  );

  const onNodeDragStop = useCallback(() => {
    const moved = dragMovedRef.current;
    dragMovedRef.current = {};
    setDragPositions({});
    const splice = dropEdgeTarget;
    setDropEdgeTarget(null);
    if (!editable || Object.keys(moved).length === 0) return;

    if (splice) {
      const err = edit({
        label: `${splice.nodeId} を ${splice.source} → ${splice.target} へ自動割り込み`,
        node: splice.nodeId,
        apply: (text) => {
          const spliced = spliceNodeIntoEdge(text, splice.nodeId, splice.target, splice.input);
          return setLayout(spliced, moved);
        },
      });
      if (err) setNoticeMsg(err);
      else setNoticeMsg(`${splice.nodeId} を ${splice.source} → ${splice.target} の間へ自動挿入しました`);
      return;
    }

    edit({
      label: "ノード配置の移動",
      apply: (text) => setLayout(text, moved),
    });
  }, [editable, edit, dropEdgeTarget]);

  const onConnectStart = useCallback(() => setConnecting(true), []);
  const onConnectEnd = useCallback(() => setConnecting(false), []);
  const onEdgeClick = useCallback(
    (_e: unknown, edge: Edge) => {
      if (!editable || !edge.targetHandle || edge.targetHandle.startsWith("mod:")) return;
      setEdgePopup({ source: edge.source, target: edge.target, input: edge.targetHandle });
    },
    [editable],
  );
  const onPaneClick = useCallback(() => {
    setAddOpen(false);
    setEdgePopup(null);
  }, []);

  const onConnect = useCallback(
    (conn: Connection) => {
      if (!editable || !conn.source || !conn.target || !conn.targetHandle) return;
      const err = edit({
        label: `${conn.target}.${conn.targetHandle} の接続`,
        node: conn.target,
        apply: (text) => connectInput(text, conn.target!, conn.targetHandle!, conn.source!),
      });
      if (err !== null) {
        setNoticeMsg(err);
        setTimeout(() => setNoticeMsg(null), 3500);
      }
    },
    [editable, edit],
  );

  const onSolo = useCallback((id: string) => ui.toggleSolo(id), [ui]);
  const onBypass = useCallback(
    (id: string) => {
      if (!editable) return;
      edit({
        label: `${id} のバイパス切替`,
        node: id,
        apply: (text) => toggleNodeDisabled(text, id),
      });
    },
    [editable, edit],
  );

  // グラフ画面キーボードショートカット（S ソロ / M バイパス / F 全体表示 / Cmd+D 複製 / Cmd+K 検索 / Delete 削除）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return;
      if (typeof document !== "undefined" && document.querySelector('[role="dialog"]') !== null) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setAddOpen(false);
        setSearchOpen((v) => !v);
        return;
      }
      const target = e.target as HTMLElement | null;
      const inInput =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      if (inInput) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        if (!editable || selection.length === 0) return;
        e.preventDefault();
        let ids: string[] = [];
        const err = edit({
          label: "ノードの複製",
          apply: (text) => {
            const res = duplicateNodes(text, selection);
            ids = res.ids;
            return res.text;
          },
        });
        if (err) setNoticeMsg(err);
        else if (ids.length > 0) ui.set({ selection: ids });
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === "s" && selection.length === 1) {
        e.preventDefault();
        onSolo(selection[0]!);
      } else if (k === "m" && selection.length === 1) {
        const node = model.nodes.find((n) => n.id === selection[0]);
        if (node && !node.output) {
          e.preventDefault();
          onBypass(node.id);
        }
      } else if (k === "f") {
        e.preventDefault();
        void flow.fitView({ padding: 0.16, duration: 180 });
      } else if (e.key === "/" && editable) {
        e.preventDefault();
        setSearchOpen(false);
        setPaletteInitialQuery("");
        setAddOpen(true);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selection.length > 0 && editable) {
        e.preventDefault();
        edit({
          label: "ノードの削除",
          apply: (text) => {
            let cur = text;
            for (const id of selection) cur = removeNode(cur, id);
            return cur;
          },
        });
        ui.set({ selection: [] });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, edit, flow, model.nodes, onBypass, onSolo, selection, ui]);

  const bundle = engine.getCurrent();
  const changedSet = useMemo(() => new Set(doc.changedNodes), [doc.changedNodes]);
  const failedSet = useMemo(() => {
    const s = new Set<string>();
    for (const iss of model.errors) {
      const id = issueNode(iss);
      if (id) s.add(id);
    }
    return s;
  }, [model.errors]);

  const timingMap = useMemo(() => {
    const list = bundle?.output.nodeTimings;
    if (!list || list.length === 0) return undefined;
    const totalMs = list.reduce((acc, t) => acc + t.elapsedMs, 0) || 1;
    const map = new Map<string, { elapsedMs: number; pct: number }>();
    for (const t of list) {
      map.set(t.nodeId, { elapsedMs: t.elapsedMs, pct: (t.elapsedMs / totalMs) * 100 });
    }
    return map;
  }, [bundle?.output.nodeTimings]);

  const graphCtxValue = useMemo<GraphViewContextValue>(
    () => ({
      nodeBuffers: bundle?.output.nodeBuffers,
      nodeTimings: timingMap,
      showProfile,
      soloNodeId: uiState.soloNodeId,
      changed: changedSet,
      failed: failedSet,
      flow: flowHighlight,
      hasSelection: selection.length > 0,
      connecting,
      editable,
      onSolo,
      onBypass,
    }),
    [bundle?.output.nodeBuffers, timingMap, showProfile, uiState.soloNodeId, changedSet, failedSet, flowHighlight, selection.length, connecting, editable, onSolo, onBypass],
  );

  const handleAddNode = (type: string): void => {
    let createdId = "";
    const err = edit({
      label: `ノード ${type} の追加`,
      apply: (text) => {
        const res = addNode(text, type);
        createdId = res.id;
        return res.text;
      },
    });
    setAddOpen(false);
    if (err) {
      setNoticeMsg(err);
      setTimeout(() => setNoticeMsg(null), 3500);
    } else if (createdId) {
      ui.set({ selection: [createdId] });
    }
  };

  return (
    <section className="se-stage se-graph-stage" data-testid="graph-stage">
      <div className="se-stage__head">
        <Button
          size="sm"
          variant="primary"
          iconStart="plus"
          disabled={!editable}
          onClick={() => {
            setSearchOpen(false);
            setMatrixOpen(false);
            setPaletteInitialQuery("");
            setAddOpen((v) => !v);
          }}
          data-testid="add-node-btn"
        >
          ノードを追加
        </Button>
        <Button
          size="sm"
          variant="secondary"
          iconStart="search"
          onClick={() => {
            setAddOpen(false);
            setMatrixOpen(false);
            setSearchOpen(true);
          }}
          title="グラフ内ノード検索 (Cmd/Ctrl+K)"
          data-testid="search-node-btn"
        >
          検索
        </Button>
        <Button
          size="sm"
          variant={matrixOpen ? "primary" : "secondary"}
          iconStart="layers"
          onClick={() => {
            setAddOpen(false);
            setSearchOpen(false);
            setMatrixOpen((v) => !v);
          }}
          title="Mod Matrix（グラフ内の全変調ルートを一覧・一括調整）"
          data-testid="mod-matrix-btn"
        >
          Mod Matrix{modRouteCount > 0 ? ` (${modRouteCount})` : ""}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!editable || Object.keys(model.layout).length === 0}
          onClick={() => edit({ label: "自動整列", apply: (text) => clearLayout(text) })}
          title="手動配置をリセットして自動整列"
        >
          自動整列
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void flow.fitView({ padding: 0.16, duration: 180 })} title="全体表示 (F)">
          全体表示
        </Button>
        <Button
          size="sm"
          variant={showProfile ? "secondary" : "ghost"}
          onClick={() => setShowProfile((v) => !v)}
          title="各ノードの DSP 処理時間と負荷比率を表示切替"
          data-testid="toggle-profile-btn"
        >
          負荷表示
        </Button>
        <span className="se-grow" />
        <span className="se-caption">{model.nodes.length} ノード</span>
      </div>

      {noticeMsg && <div className="se-graph-toast">{noticeMsg}</div>}

      <div className="se-graph-canvas">
        <GraphViewContext.Provider value={graphCtxValue}>
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onConnect={onConnect}
            onConnectStart={onConnectStart}
            onConnectEnd={onConnectEnd}
            onEdgeClick={onEdgeClick}
            onPaneClick={onPaneClick}
            fitView
            fitViewOptions={FIT_VIEW_OPTIONS}
            minZoom={0.25}
            maxZoom={2}
            proOptions={PRO_OPTIONS}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--border)" />
            <MiniMap
              nodeColor={miniMapNodeColor}
              maskColor="rgba(11, 16, 25, 0.65)"
              style={MINIMAP_STYLE}
            />
          </ReactFlow>
        </GraphViewContext.Provider>

        {addOpen && (
          <NodePaletteModal
            parts={model.parts}
            initialQuery={paletteInitialQuery}
            onPick={handleAddNode}
            onClose={() => {
              setAddOpen(false);
              setPaletteInitialQuery("");
            }}
          />
        )}

        {matrixOpen && <ModMatrixPanel onClose={() => setMatrixOpen(false)} />}

        {searchOpen && (
          <QuickSearchModal
            nodes={model.nodes}
            parts={model.parts}
            editable={editable}
            onPick={(id) => {
              ui.set({ selection: [id] });
              const target = rfNodes.find((n) => n.id === id);
              if (target) void flow.setCenter(target.position.x + NODE_WIDTH / 2, target.position.y + 60, { zoom: 1.1, duration: 200 });
              setSearchOpen(false);
            }}
            onOpenPalette={(q) => {
              setSearchOpen(false);
              setPaletteInitialQuery(q);
              setAddOpen(true);
            }}
            onClose={() => setSearchOpen(false)}
          />
        )}

        {edgePopup && (
          <EdgeActionModal
            source={edgePopup.source}
            target={edgePopup.target}
            input={edgePopup.input}
            onDisconnect={() => {
              edit({
                label: `${edgePopup.target}.${edgePopup.input} の接続解除`,
                node: edgePopup.target,
                apply: (text) => connectInput(text, edgePopup.target, edgePopup.input, null),
              });
              setEdgePopup(null);
            }}
            onInsert={(type) => {
              let insertedId = "";
              const err = edit({
                label: `${type} を線の間に挿入`,
                apply: (text) => {
                  const res = insertNodeOnEdge(text, edgePopup.target, edgePopup.input, type);
                  insertedId = res.id;
                  return res.text;
                },
              });
              setEdgePopup(null);
              if (err) setNoticeMsg(err);
              else if (insertedId) ui.set({ selection: [insertedId] });
            }}
            onClose={() => setEdgePopup(null)}
          />
        )}
      </div>

      <AuditionBar compact />
    </section>
  );
}

function NodePaletteModal({
  parts,
  initialQuery = "",
  onPick,
  onClose,
}: {
  parts: Record<string, ParsedPartDef>;
  initialQuery?: string;
  onPick: (type: string) => void;
  onClose: () => void;
}): ReactNode {
  const [query, setQuery] = useState(initialQuery);
  const [selectedCat, setSelectedCat] = useState<string>("all");
  const [loopOnly, setLoopOnly] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const allDefs = useMemo<NodeDef[]>(
    () => [...NODE_LIST, ...Object.values(parts).map(partToNodeDef)],
    [parts],
  );

  const hasQuery = query.trim().length > 0;

  const { grouped, flatItems, unfilteredCount } = useMemo(() => {
    const map = new Map<string, { def: NodeDef; score: number }[]>();
    let allMatched = 0;
    for (const def of allDefs) {
      const score = scoreNodeQuery(def, query);
      if (score <= 0) continue;
      allMatched++;
      const cat = nodeCategory(def.type);
      if (selectedCat !== "all" && cat !== selectedCat) continue;
      if (loopOnly && !isLoopFriendlyNode(def)) continue;
      const list = map.get(cat) ?? [];
      list.push({ def, score });
      map.set(cat, list);
    }
    const groups = CATEGORY_ORDER.filter((cat) => map.has(cat)).map((cat) => {
      const scored = map.get(cat)!;
      if (hasQuery) scored.sort((a, b) => b.score - a.score);
      return { cat, topScore: scored[0]?.score ?? 0, items: scored.map((s) => s.def) };
    });
    if (hasQuery) {
      groups.sort((a, b) => b.topScore - a.topScore);
    }
    const flat = groups.flatMap((g) => g.items);
    return { grouped: groups, flatItems: flat, unfilteredCount: allMatched };
  }, [allDefs, query, hasQuery, selectedCat, loopOnly]);

  const safeActiveIdx = flatItems.length === 0 ? -1 : Math.max(0, Math.min(activeIdx, flatItems.length - 1));
  const activeDef = safeActiveIdx >= 0 ? flatItems[safeActiveIdx] : undefined;

  useEffect(() => {
    setActiveIdx(0);
  }, [query, selectedCat, loopOnly]);

  useEffect(() => {
    if (safeActiveIdx < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-palette-idx="${safeActiveIdx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [safeActiveIdx]);

  useEffect(() => {
    const onWinKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !isImeComposing(e)) onClose();
    };
    window.addEventListener("keydown", onWinKey);
    return () => window.removeEventListener("keydown", onWinKey);
  }, [onClose]);

  const availableCats = useMemo(() => {
    const present = new Set(allDefs.map((d) => nodeCategory(d.type)));
    return CATEGORY_ORDER.filter((c) => present.has(c));
  }, [allDefs]);

  let renderIdx = 0;

  return (
    <div className="se-floating-panel se-floating-panel--palette" role="dialog" aria-label="ノードを追加">
      <div className="se-floating-panel__head">
        <TextField
          size="sm"
          icon="search"
          placeholder="ノード検索（例: 剣, 波, 発振器, フィルター, ループ）"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              if (flatItems.length > 0) setActiveIdx((i) => Math.min(flatItems.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              if (flatItems.length > 0) setActiveIdx((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" && activeDef) {
              e.preventDefault();
              onPick(activeDef.type);
            }
          }}
          suffix={
            query ? (
              <button
                type="button"
                className="se-input-clear"
                aria-label="検索をクリア"
                onClick={() => setQuery("")}
              >
                ×
              </button>
            ) : undefined
          }
          autoFocus
        />
        <Button size="sm" variant="ghost" iconStart="x" aria-label="閉じる" onClick={onClose} />
      </div>
      <div className="se-palette-filters">
        <div className="se-palette-chips" role="group" aria-label="カテゴリ絞り込み">
          <button
            type="button"
            className={`se-palette-chip ${selectedCat === "all" ? "is-active" : ""}`}
            onClick={() => setSelectedCat("all")}
          >
            すべて
          </button>
          <button
            type="button"
            className={`se-palette-chip ${loopOnly ? "is-loop-active" : ""}`}
            onClick={() => setLoopOnly((v) => !v)}
            title="loop: true のシームレスループに適したノードだけ表示"
          >
            LOOP
          </button>
          {availableCats.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`se-palette-chip ${selectedCat === cat ? "is-active" : ""}`}
              onClick={() => setSelectedCat(selectedCat === cat ? "all" : cat)}
            >
              {categoryLabel(cat)}
            </button>
          ))}
        </div>
        <div className="se-palette-count">
          {flatItems.length} / {allDefs.length} ノード（↑↓ 選択 / Enter で追加）
        </div>
      </div>
      <div className="se-floating-panel__body" ref={listRef}>
        {grouped.map(({ cat, items }) => (
          <div key={cat} className="se-palette-group">
            <div className="se-palette-group__title">{categoryLabel(cat)} ({items.length})</div>
            {items.map((def) => {
              const idx = renderIdx++;
              const isActive = idx === safeActiveIdx;
              return (
                <button
                  key={def.type}
                  type="button"
                  data-palette-idx={idx}
                  className={`se-palette-item ${isActive ? "is-active" : ""}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => onPick(def.type)}
                >
                  <span className="se-palette-dot" style={{ background: categoryColor(def.type) }} />
                  <div className="se-palette-item__text">
                    <div className="se-palette-item__head">
                      <strong className="se-mono">{def.type}</strong>
                      {isLoopFriendlyNode(def) && <span className="se-palette-loop">LOOP</span>}
                    </div>
                    <span>{shortSummary(def.summary)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        ))}
        {grouped.length === 0 && (
          <div className="se-palette-empty">
            <p className="se-empty">一致するノードがありません。</p>
            {(selectedCat !== "all" || loopOnly) && unfilteredCount > 0 && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setSelectedCat("all");
                  setLoopOnly(false);
                }}
              >
                絞り込みを解除して全カテゴリから {unfilteredCount} 件を表示
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function QuickSearchModal({
  nodes,
  parts,
  editable,
  onPick,
  onOpenPalette,
  onClose,
}: {
  nodes: readonly NodeView[];
  parts: Record<string, ParsedPartDef>;
  editable: boolean;
  onPick: (id: string) => void;
  onOpenPalette: (query: string) => void;
  onClose: () => void;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = normalizeSearchText(query).trim();
    if (!q) return [...nodes];
    const terms = q.split(/\s+/).filter(Boolean);
    const scored: { node: NodeView; score: number }[] = [];
    for (const n of nodes) {
      const idNorm = normalizeSearchText(n.id);
      const typeNorm = normalizeSearchText(n.type);
      const commentNorm = normalizeSearchText(n.comment);
      const catNorm = normalizeSearchText(categoryLabel(nodeCategory(n.type)));
      const defScore = n.def ? scoreNodeQuery(n.def, query) : 0;
      const metaText = `${idNorm}\n${typeNorm}\n${commentNorm}\n${catNorm}\n${normalizeSearchText(n.def?.summary ?? "")}`;

      const metaMatches = terms.every((t) => metaText.includes(t));
      if (!metaMatches && defScore === 0) {
        // 複合語（例: "blizz 風"）でも ID/コメント＋定義の組み合わせで一致させる
        const allOk = terms.every((t) => metaText.includes(t) || (n.def ? matchesNodeQuery(n.def, t) : false));
        if (!allOk) continue;
      }

      let score = defScore;
      if (idNorm === q) score += 200;
      else if (idNorm.startsWith(q)) score += 120;
      else if (idNorm.includes(q)) score += 80;
      if (typeNorm.includes(q)) score += 60;
      if (commentNorm.includes(q)) score += 45;
      if (catNorm.includes(q)) score += 30;
      if (score === 0) score = 10;
      scored.push({ node: n, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.node);
  }, [nodes, query]);

  const catalogMatchCount = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return 0;
    let count = 0;
    for (const def of NODE_LIST) if (matchesNodeQuery(def, trimmed)) count++;
    for (const p of Object.values(parts)) if (matchesNodeQuery(partToNodeDef(p), trimmed)) count++;
    return count;
  }, [parts, query]);

  const safeActiveIdx = filtered.length === 0 ? -1 : Math.max(0, Math.min(activeIdx, filtered.length - 1));
  const activeNode = safeActiveIdx >= 0 ? filtered[safeActiveIdx] : undefined;

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (safeActiveIdx < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-jump-idx="${safeActiveIdx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [safeActiveIdx]);

  useEffect(() => {
    const onWinKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !isImeComposing(e)) onClose();
    };
    window.addEventListener("keydown", onWinKey);
    return () => window.removeEventListener("keydown", onWinKey);
  }, [onClose]);

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="se-modal se-modal--sm" role="dialog" aria-label="グラフ内ノード検索">
        <div className="se-modal__head">
          <h2>グラフ内ノード検索</h2>
          <Button size="sm" variant="ghost" iconStart="x" aria-label="閉じる" onClick={onClose} />
        </div>
        <div className="se-modal__body">
          <TextField
            size="sm"
            icon="search"
            placeholder="ID・種類・カテゴリ・用途で検索（例: 発振器, 風, filter）"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (filtered.length > 0) setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (filtered.length > 0) setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && activeNode) {
                e.preventDefault();
                onPick(activeNode.id);
              }
            }}
            suffix={
              query ? (
                <button
                  type="button"
                  className="se-input-clear"
                  aria-label="検索をクリア"
                  onClick={() => setQuery("")}
                >
                  ×
                </button>
              ) : undefined
            }
            autoFocus
          />
          <div className="se-search-meta">
            <span>
              {filtered.length} / {nodes.length} ノード（↑↓ 選択 / Enter でジャンプ）
            </span>
          </div>
          <div className="se-jump-list" ref={listRef}>
            {filtered.map((n, idx) => (
              <button
                key={n.id}
                type="button"
                data-jump-idx={idx}
                className={`se-palette-item ${idx === safeActiveIdx ? "is-active" : ""}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => onPick(n.id)}
              >
                <span className="se-palette-dot" style={{ background: categoryColor(n.type) }} />
                <div className="se-palette-item__text">
                  <div className="se-palette-item__head">
                    <strong className="se-mono">{n.id}</strong>
                    <span className="se-mono">{n.type}</span>
                  </div>
                  <span>{n.comment || (n.def ? shortSummary(n.def.summary) : categoryLabel(nodeCategory(n.type)))}</span>
                </div>
              </button>
            ))}
            {filtered.length === 0 && (
              <p className="se-empty">グラフ内に「{query.trim()}」と一致するノードがありません。</p>
            )}
          </div>
          {editable && query.trim().length > 0 && catalogMatchCount > 0 && (
            <div className="se-search-handoff">
              <Button size="sm" variant="secondary" iconStart="plus" onClick={() => onOpenPalette(query.trim())}>
                「{query.trim()}」を新規ノード追加パレットで探す（{catalogMatchCount} 件）
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function EdgeActionModal({
  source,
  target,
  input,
  onDisconnect,
  onInsert,
  onClose,
}: {
  source: string;
  target: string;
  input: string;
  onDisconnect: () => void;
  onInsert: (type: string) => void;
  onClose: () => void;
}): ReactNode {
  const processors = useMemo(
    () => NODE_LIST.filter((d) => !d.output && Object.keys(d.inputs).length > 0),
    [],
  );
  return (
    <div className="se-floating-panel se-floating-panel--edge" role="dialog" aria-label="接続の操作">
      <div className="se-floating-panel__head">
        <span className="se-mono">
          {source} → {target}.{input}
        </span>
        <Button size="sm" variant="ghost" iconStart="x" onClick={onClose} />
      </div>
      <div className="se-floating-panel__body">
        <Button size="sm" variant="danger" iconStart="trash" onClick={onDisconnect}>
          この接続を外す
        </Button>
        <div className="se-palette-group__title" style={{ marginTop: 10 }}>
          間にノードを挟む
        </div>
        {processors.map((def) => (
          <button key={def.type} type="button" className="se-palette-item" onClick={() => onInsert(def.type)}>
            <span className="se-palette-dot" style={{ background: categoryColor(def.type) }} />
            <div className="se-palette-item__text">
              <strong className="se-mono">{def.type}</strong>
              <span>{shortLabel(def.summary)}</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
