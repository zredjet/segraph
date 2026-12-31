// ADSR エンベロープ＆周波数・パラメータカーブの直接ドラッグ編集 UI（Phase 3）。

import { useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  EASE_NAMES,
  applyEase,
  interpolateValue,
  isEaseName,
  setNodeValue,
  type CurveMode,
  type EaseName,
  type JsonObject,
  type JsonValue,
  type NumberParamSpec,
} from "@segraph/core";
import { Button, Select } from "../aizome/components";
import type { NodeView } from "../model/graph";
import { useSession } from "./state";

const W = 296;
const H = 112;
const PAD_L = 34;
const PAD_R = 10;
const PAD_T = 10;
const PAD_B = 18;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

function roundSec(s: number): number {
  return Math.max(0, Math.round(s * 1000) / 1000);
}

function roundNum(v: number): number {
  if (Math.abs(v) >= 100) return Math.round(v);
  if (Math.abs(v) >= 10) return Math.round(v * 10) / 10;
  return Math.round(v * 1000) / 1000;
}

function numOr(val: JsonValue | undefined, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

// ---- 1. ADSR / env.decay 直接ドラッグ編集 ---------------------------------------------------------

export function AdsrCurveEditor({
  node,
  duration,
}: {
  node: NodeView;
  duration: number;
}): ReactNode {
  const { editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);
  const isDecayOnly = node.type === "env.decay";

  const baseStart = isDecayOnly ? 0 : numOr(node.raw.start, 0);
  const baseAttack = numOr(node.raw.attack, isDecayOnly ? 0.002 : 0.005);
  const baseHold = isDecayOnly ? 0 : numOr(node.raw.hold, 0);
  const baseDecay = numOr(node.raw.decay, isDecayOnly ? 0.12 : 0.15);
  const baseSustain = isDecayOnly ? 0 : numOr(node.raw.sustain, 0);
  const baseSusTime = isDecayOnly ? 0 : numOr(node.raw.sustainTime, 0);
  const baseRelease = isDecayOnly ? 0 : numOr(node.raw.release, 0.05);
  const curveExp = numOr(node.raw.curve, isDecayOnly ? 2.5 : 2.0);

  const [dragState, setDragState] = useState<{
    start: number;
    attack: number;
    decay: number;
    sustain: number;
    release: number;
  } | null>(null);

  const start = dragState?.start ?? baseStart;
  const attack = dragState?.attack ?? baseAttack;
  const decay = dragState?.decay ?? baseDecay;
  const sustain = dragState?.sustain ?? baseSustain;
  const release = dragState?.release ?? baseRelease;

  const span = Math.max(0.05, duration);
  const xOf = (s: number): number => PAD_L + Math.max(0, Math.min(1, s / span)) * PLOT_W;
  const yOf = (amp: number): number => PAD_T + (1 - Math.max(0, Math.min(1, amp))) * PLOT_H;

  const tAtt = start + attack;
  const tHold = tAtt + baseHold;
  const tDec = tHold + decay;
  const tSus = tDec + baseSusTime;
  const tRel = tSus + release;

  // エンベロープ曲線を 80 点で描画
  const pathPts: string[] = [];
  const samples = 80;
  for (let i = 0; i <= samples; i++) {
    const s = (i / samples) * span;
    let amp = 0;
    if (s < start) {
      amp = 0;
    } else if (s < tAtt) {
      amp = attack > 1e-6 ? (s - start) / attack : 1;
    } else if (s < tHold) {
      amp = 1;
    } else if (s < tDec) {
      const u = decay > 1e-6 ? (s - tHold) / decay : 1;
      amp = sustain + (1 - sustain) * Math.pow(Math.max(0, 1 - u), curveExp);
    } else if (s < tSus) {
      amp = sustain;
    } else if (s < tRel) {
      const u = release > 1e-6 ? (s - tSus) / release : 1;
      amp = sustain * Math.pow(Math.max(0, 1 - u), curveExp);
    } else {
      amp = 0;
    }
    pathPts.push(`${i === 0 ? "M" : "L"} ${xOf(s).toFixed(1)} ${yOf(amp).toFixed(1)}`);
  }
  const curvePath = pathPts.join(" ");
  const fillPath = `${curvePath} L ${xOf(span).toFixed(1)} ${yOf(0).toFixed(1)} L ${xOf(0).toFixed(1)} ${yOf(0).toFixed(1)} Z`;

  const startHandleDrag = (
    e: ReactPointerEvent<SVGCircleElement>,
    handle: "attack" | "decay" | "release",
  ): void => {
    if (!editable || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = svgRef.current.getBoundingClientRect();
    let latest = { start, attack, decay, sustain, release };
    setDragState(latest);

    const buildOp = (st: typeof latest) => ({
      label: `${node.id} エンベロープ調整`,
      node: node.id,
      apply: (text: string) => {
        let cur = text;
        if (handle === "attack") cur = setNodeValue(cur, node.id, "attack", st.attack);
        else if (handle === "decay") {
          cur = setNodeValue(cur, node.id, "decay", st.decay);
          if (!isDecayOnly) cur = setNodeValue(cur, node.id, "sustain", st.sustain);
        } else if (handle === "release" && !isDecayOnly) {
          cur = setNodeValue(cur, node.id, "release", st.release);
        }
        return cur;
      },
    });

    const onMove = (ev: PointerEvent): void => {
      const normX = Math.max(0, Math.min(1, (ev.clientX - rect.left - PAD_L) / PLOT_W));
      const normY = 1 - Math.max(0, Math.min(1, (ev.clientY - rect.top - PAD_T) / PLOT_H));
      const sec = normX * span;
      if (handle === "attack") {
        latest = { ...latest, attack: roundSec(Math.max(0.0005, sec - latest.start)) };
      } else if (handle === "decay") {
        const nextDec = roundSec(Math.max(0.005, sec - (latest.start + latest.attack + baseHold)));
        const nextSus = isDecayOnly ? 0 : Math.round(normY * 100) / 100;
        latest = { ...latest, decay: nextDec, sustain: nextSus };
      } else if (handle === "release") {
        const nextRel = roundSec(Math.max(0.002, sec - (latest.start + latest.attack + baseHold + latest.decay + baseSusTime)));
        latest = { ...latest, release: nextRel };
      }
      setDragState(latest);
      preview(buildOp(latest));
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragState(null);
      preview(null);
      edit(buildOp(latest));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="se-curve-box" data-testid="adsr-curve">
      <div className="se-curve-box__head">
        <span>エンベロープ直接編集</span>
        <span className="se-caption">
          A:{Math.round(attack * 1000)}ms D:{Math.round(decay * 1000)}ms
          {!isDecayOnly && ` S:${Math.round(sustain * 100)}% R:${Math.round(release * 1000)}ms`}
        </span>
      </div>
      <svg ref={svgRef} className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#0b1019" rx={3} />
        {[0, 0.5, 1].map((u) => (
          <line
            key={u}
            x1={PAD_L}
            y1={yOf(u)}
            x2={PAD_L + PLOT_W}
            y2={yOf(u)}
            stroke="rgba(148,163,184,0.16)"
            strokeWidth={1}
          />
        ))}
        <path d={fillPath} fill="rgba(251, 191, 36, 0.16)" />
        <path d={curvePath} fill="none" stroke="#fbbf24" strokeWidth={2} />

        {/* Attack 頂点ハンドル */}
        <circle
          cx={xOf(tAtt)}
          cy={yOf(1)}
          r={5.5}
          className="se-curve-handle"
          fill="#fbbf24"
          onPointerDown={(e) => startHandleDrag(e, "attack")}
        >
          <title>Attack ドラッグ調整</title>
        </circle>

        {/* Decay / Sustain 屈曲点ハンドル */}
        <circle
          cx={xOf(tDec)}
          cy={yOf(sustain)}
          r={5.5}
          className="se-curve-handle"
          fill="#38bdf8"
          onPointerDown={(e) => startHandleDrag(e, "decay")}
        >
          <title>{isDecayOnly ? "Decay 長さドラッグ調整" : "Decay 時間 / Sustain レベル ドラッグ調整"}</title>
        </circle>

        {/* Release 終端ハンドル */}
        {!isDecayOnly && (
          <circle
            cx={xOf(tRel)}
            cy={yOf(0)}
            r={5.5}
            className="se-curve-handle"
            fill="#a78bfa"
            onPointerDown={(e) => startHandleDrag(e, "release")}
          >
            <title>Release ドラッグ調整</title>
          </circle>
        )}

        <text x={PAD_L - 4} y={yOf(1) + 3} textAnchor="end" className="se-curve-lbl">
          1.0
        </text>
        <text x={PAD_L - 4} y={yOf(0) + 3} textAnchor="end" className="se-curve-lbl">
          0
        </text>
        <text x={PAD_L} y={H - 4} textAnchor="start" className="se-curve-lbl">
          0ms
        </text>
        <text x={PAD_L + PLOT_W} y={H - 4} textAnchor="end" className="se-curve-lbl">
          {Math.round(span * 1000)}ms
        </text>
      </svg>
    </div>
  );
}

// ---- 2. 周波数・パラメータ tween / keys 直接カーブ編集 -----------------------------------------

interface CurveKeyPoint {
  time: number;
  value: number;
  ease: EaseName;
}

function parseCurveFromRaw(
  raw: JsonValue,
  duration: number,
  defaultCurve: CurveMode,
): { kind: "tween" | "keys"; points: CurveKeyPoint[]; curve: CurveMode } | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const obj = raw as JsonObject;
  const curve: CurveMode = obj.curve === "exp" || obj.curve === "linear" ? obj.curve : defaultCurve;

  if ("keys" in obj && Array.isArray(obj.keys)) {
    const pts: CurveKeyPoint[] = [];
    for (const item of obj.keys) {
      if (!Array.isArray(item) || item.length < 2) return null;
      if (typeof item[0] !== "number" || typeof item[1] !== "number") return null;
      const ease: EaseName = typeof item[2] === "string" && isEaseName(item[2]) ? item[2] : "linear";
      pts.push({ time: item[0], value: item[1], ease });
    }
    return pts.length >= 2 ? { kind: "keys", points: pts, curve } : null;
  }

  if (typeof obj.from === "number" && typeof obj.to === "number") {
    const start = typeof obj.start === "number" ? obj.start : 0;
    const end = typeof obj.end === "number" ? obj.end : duration;
    const ease: EaseName = typeof obj.ease === "string" && isEaseName(obj.ease) ? obj.ease : "linear";
    return {
      kind: "tween",
      points: [
        { time: start, value: obj.from, ease },
        { time: end, value: obj.to, ease: "linear" },
      ],
      curve,
    };
  }
  return null;
}

function serializeCurve(kind: "tween" | "keys", points: readonly CurveKeyPoint[], curve: CurveMode): JsonValue {
  if (kind === "tween" && points.length === 2) {
    const a = points[0]!;
    const b = points[1]!;
    return {
      from: roundNum(a.value),
      to: roundNum(b.value),
      start: roundSec(a.time),
      end: roundSec(Math.max(a.time + 0.005, b.time)),
      ease: a.ease,
      curve,
    };
  }
  return {
    keys: points.map((pt, i) =>
      i < points.length - 1 ? [roundSec(pt.time), roundNum(pt.value), pt.ease] : [roundSec(pt.time), roundNum(pt.value)],
    ),
    curve,
  };
}

export function AnimCurveEditor({
  nodeId,
  paramName,
  spec,
  rawValue,
  duration,
  editable,
}: {
  nodeId: string;
  paramName: string;
  spec: NumberParamSpec;
  rawValue: JsonValue;
  duration: number;
  editable: boolean;
}): ReactNode {
  const { edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);
  const parsed = parseCurveFromRaw(rawValue, duration, spec.curve ?? "linear");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [dragPoints, setDragPoints] = useState<CurveKeyPoint[] | null>(null);

  if (!parsed) return null;

  const points = dragPoints ?? parsed.points;
  const curve = parsed.curve;
  const minVal = Math.min(spec.min ?? spec.hardMin ?? 0, ...points.map((p) => p.value));
  const maxVal = Math.max(spec.max ?? spec.hardMax ?? 1, ...points.map((p) => p.value));
  const useLog = curve === "exp" && minVal > 0 && maxVal > minVal;
  const span = Math.max(0.05, duration, ...points.map((p) => p.time));

  const xOf = (t: number): number => PAD_L + Math.max(0, Math.min(1, t / span)) * PLOT_W;
  const yOf = (v: number): number => {
    let norm: number;
    if (useLog) {
      const clamped = Math.max(minVal, Math.min(maxVal, v));
      norm = (Math.log(clamped) - Math.log(minVal)) / (Math.log(maxVal) - Math.log(minVal));
    } else {
      norm = maxVal > minVal ? (v - minVal) / (maxVal - minVal) : 0.5;
    }
    return PAD_T + (1 - Math.max(0, Math.min(1, norm))) * PLOT_H;
  };
  const valFromY = (normY: number): number => {
    const n = Math.max(0, Math.min(1, normY));
    let v: number;
    if (useLog) {
      v = Math.exp(Math.log(minVal) + n * (Math.log(maxVal) - Math.log(minVal)));
    } else {
      v = minVal + n * (maxVal - minVal);
    }
    const lo = spec.hardMin ?? (useLog ? 0.001 : -1e9);
    const hi = spec.hardMax ?? 1e9;
    return roundNum(Math.max(lo, Math.min(hi, v)));
  };

  const evalAt = (s: number): number => {
    if (s <= points[0]!.time) return points[0]!.value;
    const last = points[points.length - 1]!;
    if (s >= last.time) return last.value;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]!;
      const b = points[i + 1]!;
      if (s >= a.time && s <= b.time) {
        const seg = Math.max(1e-6, b.time - a.time);
        const u = (s - a.time) / seg;
        const easedU = applyEase(a.ease, u);
        const safeCurve: CurveMode = curve === "exp" && a.value > 0 && b.value > 0 ? "exp" : "linear";
        return interpolateValue(a.value, b.value, easedU, safeCurve);
      }
    }
    return last.value;
  };

  const pathPts: string[] = [];
  for (let i = 0; i <= 72; i++) {
    const s = (i / 72) * span;
    pathPts.push(`${i === 0 ? "M" : "L"} ${xOf(s).toFixed(1)} ${yOf(evalAt(s)).toFixed(1)}`);
  }

  const commitPoints = (nextKind: "tween" | "keys", nextPts: CurveKeyPoint[], nextCurve: CurveMode): void => {
    edit({
      label: `${nodeId}.${paramName} カーブ変更`,
      node: nodeId,
      apply: (text) => setNodeValue(text, nodeId, paramName, serializeCurve(nextKind, nextPts, nextCurve)),
    });
  };

  const onPointDown = (e: ReactPointerEvent<SVGCircleElement>, idx: number): void => {
    if (!editable || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedIdx(idx);
    const rect = svgRef.current.getBoundingClientRect();
    let latest = points.map((p) => ({ ...p }));
    setDragPoints(latest);

    const onMove = (ev: PointerEvent): void => {
      const normX = Math.max(0, Math.min(1, (ev.clientX - rect.left - PAD_L) / PLOT_W));
      const normY = 1 - Math.max(0, Math.min(1, (ev.clientY - rect.top - PAD_T) / PLOT_H));
      const prevTime = idx > 0 ? latest[idx - 1]!.time + 0.005 : 0;
      const nextTime = idx < latest.length - 1 ? latest[idx + 1]!.time - 0.005 : span;
      const clampedT = roundSec(Math.max(prevTime, Math.min(nextTime, normX * span)));
      const nextV = valFromY(normY);
      latest = latest.map((pt, i) => (i === idx ? { ...pt, time: clampedT, value: nextV } : pt));
      setDragPoints(latest);
      preview({
        label: `${nodeId}.${paramName} カーブプレビュー`,
        node: nodeId,
        apply: (text) => setNodeValue(text, nodeId, paramName, serializeCurve(parsed.kind, latest, curve)),
      });
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragPoints(null);
      preview(null);
      commitPoints(parsed.kind, latest, curve);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const onDoubleClick = (e: ReactMouseEvent<SVGSVGElement>): void => {
    if (!editable || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left - PAD_L) / PLOT_W));
    const normY = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top - PAD_T) / PLOT_H));
    const newPt: CurveKeyPoint = { time: roundSec(normX * span), value: valFromY(normY), ease: "outQuad" };
    const next = [...points, newPt].sort((a, b) => a.time - b.time);
    setSelectedIdx(next.indexOf(newPt));
    commitPoints("keys", next, curve);
  };

  const safeIdx = Math.min(selectedIdx, points.length - 1);
  const activePt = points[safeIdx]!;

  return (
    <div className="se-curve-box" data-testid={`curve-${paramName}`}>
      <svg
        ref={svgRef}
        className="se-curve-svg"
        viewBox={`0 0 ${W} ${H}`}
        onDoubleClick={onDoubleClick}
      >
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#0b1019" rx={3} />
        <line x1={PAD_L} y1={PAD_T + PLOT_H / 2} x2={PAD_L + PLOT_W} y2={PAD_T + PLOT_H / 2} stroke="rgba(148,163,184,0.14)" />
        <path d={pathPts.join(" ")} fill="none" stroke="#38bdf8" strokeWidth={2} />
        {points.map((pt, idx) => (
          <circle
            key={idx}
            cx={xOf(pt.time)}
            cy={yOf(pt.value)}
            r={idx === safeIdx ? 6 : 4.5}
            className="se-curve-handle"
            fill={idx === safeIdx ? "#fbbf24" : "#38bdf8"}
            stroke="#0b1019"
            strokeWidth={1.5}
            onPointerDown={(e) => onPointDown(e, idx)}
          >
            <title>{`${Math.round(pt.time * 1000)}ms: ${pt.value}${spec.unit ?? ""}`}</title>
          </circle>
        ))}
        <text x={PAD_L - 4} y={PAD_T + 6} textAnchor="end" className="se-curve-lbl">
          {roundNum(maxVal)}
        </text>
        <text x={PAD_L - 4} y={PAD_T + PLOT_H} textAnchor="end" className="se-curve-lbl">
          {roundNum(minVal)}
        </text>
        <text x={PAD_L} y={H - 4} textAnchor="start" className="se-curve-lbl">
          0ms
        </text>
        <text x={PAD_L + PLOT_W} y={H - 4} textAnchor="end" className="se-curve-lbl">
          {Math.round(span * 1000)}ms
        </text>
      </svg>

      <div className="se-curve-controls">
        <span className="se-caption">
          点#{safeIdx + 1}: {Math.round(activePt.time * 1000)}ms / {activePt.value}
          {spec.unit ?? ""}
        </span>
        <div className="se-curve-controls__right">
          {safeIdx < points.length - 1 && (
            <Select
              size="sm"
              value={activePt.ease}
              disabled={!editable}
              options={EASE_NAMES}
              onChange={(e) => {
                const next = points.map((p, i) => (i === safeIdx ? { ...p, ease: e.target.value as EaseName } : p));
                commitPoints(parsed.kind, next, curve);
              }}
            />
          )}
          <button
            type="button"
            className="se-tiny-btn"
            disabled={!editable || (curve === "linear" && points.some((p) => p.value <= 0))}
            title="線形 / 対数（exp）補間を切替"
            onClick={() => commitPoints(parsed.kind, points, curve === "exp" ? "linear" : "exp")}
          >
            {curve}
          </button>
          {points.length > 2 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!editable}
              onClick={() => {
                const next = points.filter((_, i) => i !== safeIdx);
                setSelectedIdx(Math.max(0, safeIdx - 1));
                commitPoints("keys", next, curve);
              }}
            >
              点削除
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
