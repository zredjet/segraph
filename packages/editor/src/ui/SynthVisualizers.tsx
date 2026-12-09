// Serum 流インスペクタ内ライブビジュアライザ（Wavetable 3D/2D ビューア＋MSEG/LFO 直接描画エディタ）。

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import {
  CORPUS_MATERIALS,
  EASE_NAMES,
  ENV_CURVE_PRESETS,
  FUNCTION_CV_MODES,
  SHAPER_MODES,
  STEP_PRESETS,
  STEP_PRESET_VALUES,
  STUTTER_MODES,
  SUBHARMONIC_MODES,
  VECTOR_ORBITS,
  WAVETABLE_FORMULA_PRESETS,
  WESTCOAST_LPG_MODES,
  ZPLANE_SHAPES,
  applyEase,
  buildStutterSchedule,
  computeMagnitudeSpectrum,
  evalShaperTransfer,
  evalVectorOrbit,
  isEaseName,
  parseNoteNameToHz,
  parseStepPattern,
  sampleCorpusPreview,
  sampleDualFilterResponse,
  sampleFunctionCvPreview,
  sampleSubharmonicPreview,
  sampleWavetablePreview,
  sampleWestCoastPreview,
  sampleZPlaneResponse,
  setNodeValue,
  validateWavetableFormula,
  type CorpusMaterial,
  type EaseName,
  type FunctionCvMode,
  type JsonObject,
  type JsonValue,
  type ShaperMode,
  type StepPreset,
  type StereoBuffer,
  type StutterMode,
  type SubharmonicMode,
  type VectorOrbit,
  type WestCoastLpgMode,
  type ZPlaneShape,
} from "@segraph/core";
import { Button, Select, TextField } from "../aizome/components";
import type { NodeView } from "../model/graph";
import { useAudioSnapshot, useEditor, useSession } from "./state";

const W = 296;
const H = 122;

function numOr(v: JsonValue | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function strOr(v: JsonValue | undefined, fallback: string): string {
  return typeof v === "string" ? v : fallback;
}

// ---- 1. Wavetable 3D + 2D ライブビューア（osc.wavetable 用） ------------------------------------

export function WavetableVisualizer({ node }: { node: NodeView }): ReactNode {
  const { editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);

  const bank = strOr(node.raw.bank, "cyber");
  const warpMode = strOr(node.raw.warpMode, "asym");
  const formula = strOr(node.raw.formula, "");
  const baseMorph = numOr(node.raw.morph, 0.35);
  const baseWarp = numOr(node.raw.warp, 0);
  const unison = numOr(node.raw.unison, 3);

  const [dragMorph, setDragMorph] = useState<number | null>(null);
  const [formulaDraft, setFormulaDraft] = useState(formula);
  const [formulaOpen, setFormulaOpen] = useState(formula.trim().length > 0);
  const morph = dragMorph ?? baseMorph;

  useEffect(() => {
    setFormulaDraft(formula);
    if (formula.trim().length > 0) setFormulaOpen(true);
  }, [formula]);

  const formulaErr = useMemo(() => {
    const t = formulaDraft.trim();
    if (!t) return null;
    return validateWavetableFormula(t);
  }, [formulaDraft]);

  const previewFormula = formulaErr ? formula : formulaDraft;

  const wt = useMemo(
    () => sampleWavetablePreview(bank, morph, warpMode, baseWarp, 112, previewFormula),
    [bank, morph, warpMode, baseWarp, previewFormula],
  );

  const commitFormula = (nextExpr: string): void => {
    const trimmed = nextExpr.trim();
    if (trimmed === formula.trim()) return;
    if (trimmed.length > 0 && validateWavetableFormula(trimmed)) return;
    edit({
      label: `${node.id}.formula の変更`,
      node: node.id,
      apply: (text) => setNodeValue(text, node.id, "formula", trimmed.length > 0 ? trimmed : undefined),
    });
  };

  // 5 フレームを奥行きずらしで 3D リボン風描画
  const framePaths = useMemo(() => {
    const padX = 14;
    const drawW = W - padX * 2;
    return wt.frames.map((pts, fIdx) => {
      const depth = fIdx / Math.max(1, wt.frames.length - 1);
      const yCenter = 32 + depth * 56;
      const amp = 14 + depth * 8;
      const xOff = (depth - 0.5) * 14;
      const segs: string[] = [];
      for (let i = 0; i < pts.length; i++) {
        const x = padX + xOff + (i / (pts.length - 1)) * drawW;
        const y = yCenter - pts[i]! * amp;
        segs.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
      }
      return segs.join(" ");
    });
  }, [wt.frames]);

  // 現在の補間＋ワープ済みアクティブ波形
  const activePath = useMemo(() => {
    const padX = 14;
    const drawW = W - padX * 2;
    const yCenter = 32 + morph * 56;
    const amp = 16 + morph * 10;
    const xOff = (morph - 0.5) * 14;
    const segs: string[] = [];
    for (let i = 0; i < wt.active.length; i++) {
      const x = padX + xOff + (i / (wt.active.length - 1)) * drawW;
      const y = yCenter - wt.active[i]! * amp;
      segs.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return segs.join(" ");
  }, [wt.active, morph]);

  const startScrubMorph = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (!editable || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const calcMorph = (clientY: number): number => {
      const norm = Math.max(0, Math.min(1, (clientY - rect.top - 16) / Math.max(1, rect.height - 32)));
      return Math.round(norm * 100) / 100;
    };
    let latest = calcMorph(e.clientY);
    setDragMorph(latest);
    preview({
      label: `${node.id}.morph の変更`,
      node: node.id,
      apply: (text) => setNodeValue(text, node.id, "morph", latest),
    });

    const onMove = (ev: PointerEvent): void => {
      latest = calcMorph(ev.clientY);
      setDragMorph(latest);
      preview({
        label: `${node.id}.morph の変更`,
        node: node.id,
        apply: (text) => setNodeValue(text, node.id, "morph", latest),
      });
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragMorph(null);
      preview(null);
      edit({
        label: `${node.id}.morph の変更`,
        node: node.id,
        apply: (text) => setNodeValue(text, node.id, "morph", latest),
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const hasFormula = formula.trim().length > 0;

  return (
    <div className="se-curve-box se-wt-box" data-testid="wavetable-visualizer">
      <div className="se-curve-box__head">
        <span>Wavetable ビューア</span>
        <span className="se-caption se-mono">
          {hasFormula ? "Formula" : bank} · {Math.round(morph * 100)}% · {warpMode} · {unison}v
        </span>
        <button
          type="button"
          className={`se-tiny-btn ${formulaOpen || hasFormula ? "is-mod-on" : ""}`}
          data-testid="wt-formula-toggle"
          title="数式でカスタム波形テーブルを直接合成 (x=位相, z=WT Pos)"
          onClick={() => setFormulaOpen((v) => !v)}
        >
          f(x,z)
        </button>
      </div>
      <svg
        ref={svgRef}
        className="se-curve-svg se-wt-svg"
        viewBox={`0 0 ${W} ${H}`}
        onPointerDown={startScrubMorph}
      >
        <title>上下ドラッグで WT Pos (morph) を直接スキャン</title>
        <rect x={0} y={0} width={W} height={H} fill="#080d17" rx={4} />
        {framePaths.map((d, idx) => (
          <path
            key={idx}
            d={d}
            fill="none"
            stroke={hasFormula ? "rgba(192, 132, 252, 0.3)" : "rgba(56, 189, 248, 0.28)"}
            strokeWidth={1.1}
          />
        ))}
        <path d={activePath} fill="none" stroke={hasFormula ? "#c084fc" : "#38bdf8"} strokeWidth={2.2} />
        <text x={8} y={H - 5} className="se-curve-lbl">
          上下ドラッグで WT Pos を直接スキャン
        </text>
      </svg>

      {formulaOpen && (
        <div className="se-wt-formula" data-testid="wt-formula-editor">
          <div className="se-wt-formula__row">
            <TextField
              size="sm"
              aria-label="Wavetable Formula (x=位相, z=WT Pos)"
              placeholder="例: sin(2*pi*x + z*3*sin(4*pi*x))"
              value={formulaDraft}
              disabled={!editable}
              fieldClassName="se-mono"
              error={formulaErr ?? wt.formulaError ?? undefined}
              onChange={(e) => setFormulaDraft(e.target.value)}
              onBlur={() => commitFormula(formulaDraft)}
              onKeyDown={(e) => {
                if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === "Enter") {
                  commitFormula(formulaDraft);
                }
              }}
            />
            {hasFormula && editable && (
              <Button
                size="sm"
                variant="ghost"
                title="数式を解除して標準バンクへ戻す"
                onClick={() => {
                  setFormulaDraft("");
                  commitFormula("");
                }}
              >
                解除
              </Button>
            )}
          </div>
          <div className="se-mseg-presets">
            {WAVETABLE_FORMULA_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={!editable}
                className={`se-palette-chip ${formula.trim() === p.formula ? "is-active" : ""}`}
                title={`${p.label}: ${p.formula}`}
                data-testid={`wt-formula-preset-${p.id}`}
                onClick={() => {
                  setFormulaDraft(p.formula);
                  commitFormula(p.formula);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- 2. Serum 流 MSEG / LFO カーブ直接描画エディタ（env.curve 用） -------------------------------

interface MsegPoint {
  time: number;
  value: number;
  ease: EaseName;
}

const MSEG_PRESET_SHAPES: readonly { id: string; label: string }[] = [
  { id: "free", label: "自由描画" },
  { id: "ramp_down", label: "Ramp↓" },
  { id: "ramp_up", label: "Ramp↑" },
  { id: "plucked", label: "Pluck" },
  { id: "wobble", label: "Wobble" },
  { id: "bounce", label: "Bounce" },
  { id: "glitch_step", label: "Glitch" },
  { id: "swell_drop", label: "Swell" },
  { id: "heartbeat", label: "Heart" },
];

const PAD_L = 30;
const PAD_R = 10;
const PAD_T = 10;
const PAD_B = 18;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

function parseMsegKeys(raw: JsonValue | undefined, duration: number): MsegPoint[] {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const obj = raw as JsonObject;
    if (Array.isArray(obj.keys)) {
      const pts: MsegPoint[] = [];
      for (const row of obj.keys) {
        if (!Array.isArray(row) || row.length < 2) continue;
        if (typeof row[0] !== "number" || typeof row[1] !== "number") continue;
        const ease: EaseName = typeof row[2] === "string" && isEaseName(row[2]) ? row[2] : "linear";
        pts.push({ time: row[0], value: row[1], ease });
      }
      if (pts.length >= 2) return pts.sort((a, b) => a.time - b.time);
    }
  }
  const d = Math.max(0.05, duration);
  return [
    { time: 0, value: 1, ease: "outExpo" },
    { time: Number((d * 0.35).toFixed(3)), value: 0.25, ease: "inOutQuad" },
    { time: Number(d.toFixed(3)), value: 0, ease: "linear" },
  ];
}

function previewPresetAt(preset: string, u: number): number {
  switch (preset) {
    case "ramp_down":
      return Math.pow(1 - u, 2.2);
    case "ramp_up":
      return Math.pow(u, 2.2);
    case "plucked":
      return u < 0.015 ? u / 0.015 : Math.pow(1 - (u - 0.015) / 0.985, 3.5);
    case "wobble":
      return 0.5 - 0.5 * Math.cos(Math.PI * 2 * u);
    case "bounce":
      return Math.min(1, Math.abs(Math.sin(Math.PI * Math.pow(u, 0.58) * 4)) * (1 - 0.62 * u));
    case "glitch_step": {
      const pat = [1, 0.15, 0.85, 0.95, 0.1, 0.65, 0.25, 1, 0.45, 0.9, 0.05, 0.78, 0.3, 0.92, 0.18, 0.6];
      return pat[Math.min(15, Math.floor(u * 16))]!;
    }
    case "swell_drop":
      return u < 0.62 ? Math.pow(u / 0.62, 2.2) : u < 0.67 ? 1 - (u - 0.62) / 0.05 : 0.85 * Math.exp(-(u - 0.67) / 0.14);
    case "heartbeat":
      return Math.min(1, Math.exp(-Math.pow((u - 0.1) / 0.065, 2)) + 0.72 * Math.exp(-Math.pow((u - 0.34) / 0.075, 2)));
    default:
      return 1;
  }
}

export function MsegCurveEditor({ node, duration }: { node: NodeView; duration: number }): ReactNode {
  const { editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);

  const preset = strOr(node.raw.preset, "free");
  const mode = strOr(node.raw.mode, "env");
  const span = Math.max(0.05, duration);

  const basePts = useMemo(() => parseMsegKeys(node.raw.level, span), [node.raw.level, span]);
  const [dragPts, setDragPts] = useState<MsegPoint[] | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const points = dragPts ?? basePts;

  const xOf = (s: number): number => PAD_L + Math.max(0, Math.min(1, s / span)) * PLOT_W;
  const yOf = (v: number): number => PAD_T + (1 - Math.max(0, Math.min(1, v))) * PLOT_H;

  const serializeKeys = (pts: readonly MsegPoint[]): JsonValue => ({
    keys: pts.map((pt, idx) =>
      idx < pts.length - 1 && pt.ease !== "linear" ? [pt.time, pt.value, pt.ease] : [pt.time, pt.value],
    ),
  });

  const commitPoints = (pts: readonly MsegPoint[]): void => {
    edit({
      label: `${node.id} MSEG カーブ編集`,
      node: node.id,
      apply: (text) => {
        let cur = setNodeValue(text, node.id, "level", serializeKeys(pts));
        if (preset !== "free") cur = setNodeValue(cur, node.id, "preset", "free");
        return cur;
      },
    });
  };

  // SVG 曲線パス
  const curvePath = useMemo(() => {
    const segs: string[] = [];
    const steps = 84;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const s = u * span;
      let val = 0;
      if (preset !== "free" && (ENV_CURVE_PRESETS as readonly string[]).includes(preset)) {
        val = previewPresetAt(preset, u);
      } else {
        // keys 補間
        if (s <= points[0]!.time) {
          val = points[0]!.value;
        } else if (s >= points[points.length - 1]!.time) {
          val = points[points.length - 1]!.value;
        } else {
          for (let k = 0; k < points.length - 1; k++) {
            const a = points[k]!;
            const b = points[k + 1]!;
            if (s >= a.time && s <= b.time) {
              const frac = b.time > a.time ? (s - a.time) / (b.time - a.time) : 0;
              const eased = applyEase(a.ease, frac);
              val = a.value + (b.value - a.value) * eased;
              break;
            }
          }
        }
      }
      segs.push(`${i === 0 ? "M" : "L"}${xOf(s).toFixed(1)},${yOf(val).toFixed(1)}`);
    }
    return segs.join(" ");
  }, [points, preset, span]);

  const fillPath = `${curvePath} L${xOf(span).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(0).toFixed(1)},${yOf(0).toFixed(1)} Z`;

  const startPointDrag = (e: ReactPointerEvent<SVGCircleElement>, idx: number): void => {
    if (!editable || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedIdx(idx);
    const rect = svgRef.current.getBoundingClientRect();
    let latest = points.map((pt) => ({ ...pt }));
    setDragPts(latest);

    const onMove = (ev: PointerEvent): void => {
      const normX = Math.max(0, Math.min(1, (ev.clientX - rect.left - PAD_L) / PLOT_W));
      const normY = 1 - Math.max(0, Math.min(1, (ev.clientY - rect.top - PAD_T) / PLOT_H));
      const loT = idx === 0 ? 0 : latest[idx - 1]!.time + 0.004;
      const hiT = idx === latest.length - 1 ? span : latest[idx + 1]!.time - 0.004;
      const nextTime = idx === 0 ? 0 : Math.round(Math.max(loT, Math.min(hiT, normX * span)) * 1000) / 1000;
      const nextVal = Math.round(normY * 100) / 100;
      latest = latest.map((pt, k) => (k === idx ? { ...pt, time: nextTime, value: nextVal } : pt));
      setDragPts(latest);
      preview({
        label: `${node.id} MSEG カーブ編集`,
        node: node.id,
        apply: (text) => setNodeValue(text, node.id, "level", serializeKeys(latest)),
      });
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragPts(null);
      preview(null);
      commitPoints(latest);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleCanvasDoubleClick = (e: ReactMouseEvent<SVGSVGElement>): void => {
    if (!editable || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const normX = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left - PAD_L) / PLOT_W));
    const normY = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top - PAD_T) / PLOT_H));
    const t = Math.round(normX * span * 1000) / 1000;
    const v = Math.round(normY * 100) / 100;
    const next = [...points, { time: t, value: v, ease: "inOutQuad" as EaseName }].sort((a, b) => a.time - b.time);
    commitPoints(next);
  };

  const activeEase = points[Math.min(selectedIdx, Math.max(0, points.length - 2))]?.ease ?? "linear";

  return (
    <div className="se-curve-box" data-testid="mseg-curve-editor">
      <div className="se-curve-box__head">
        <span>MSEG / LFO カーブ</span>
        <div className="se-seg">
          {(["env", "loop", "trigger"] as const).map((m) => (
            <button
              key={m}
              type="button"
              disabled={!editable}
              className={`se-seg__btn ${mode === m ? "is-active" : ""}`}
              onClick={() =>
                edit({
                  label: `${node.id}.mode の変更`,
                  node: node.id,
                  apply: (text) => setNodeValue(text, node.id, "mode", m),
                })
              }
            >
              {m === "env" ? "ENV" : m === "loop" ? "LFO" : "TRIG"}
            </button>
          ))}
        </div>
      </div>

      <div className="se-mseg-presets">
        {MSEG_PRESET_SHAPES.map((sh) => (
          <button
            key={sh.id}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${preset === sh.id ? "is-active" : ""}`}
            onClick={() =>
              edit({
                label: `${node.id} 形状変更 (${sh.id})`,
                node: node.id,
                apply: (text) => {
                  let cur = setNodeValue(text, node.id, "preset", sh.id);
                  if (sh.id === "free" && node.raw.level === undefined) {
                    cur = setNodeValue(cur, node.id, "level", serializeKeys(points));
                  }
                  return cur;
                },
              })
            }
          >
            {sh.label}
          </button>
        ))}
      </div>

      <svg ref={svgRef} className="se-curve-svg" viewBox={`0 0 ${W} ${H}`} onDoubleClick={handleCanvasDoubleClick}>
        <title>ダブルクリックで点を追加・ドラッグで移動（自由描画モード）</title>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        {[0, 0.5, 1].map((u) => (
          <line key={u} x1={PAD_L} y1={yOf(u)} x2={PAD_L + PLOT_W} y2={yOf(u)} stroke="rgba(148,163,184,0.16)" strokeWidth={1} />
        ))}
        <path d={fillPath} fill="rgba(245, 158, 11, 0.18)" />
        <path d={curvePath} fill="none" stroke="#f59e0b" strokeWidth={2} />

        {preset === "free" &&
          points.map((pt, idx) => (
            <circle
              key={idx}
              cx={xOf(pt.time)}
              cy={yOf(pt.value)}
              r={idx === selectedIdx ? 6 : 4.8}
              className="se-curve-handle"
              fill={idx === selectedIdx ? "#38bdf8" : "#f59e0b"}
              stroke="#080d17"
              strokeWidth={1.5}
              onPointerDown={(e) => startPointDrag(e, idx)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (!editable || points.length <= 2 || idx === 0 || idx === points.length - 1) return;
                commitPoints(points.filter((_, k) => k !== idx));
              }}
            >
              <title>{`t=${pt.time}s / v=${pt.value}（ドラッグで移動・ダブルクリックで削除）`}</title>
            </circle>
          ))}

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

      {preset === "free" && (
        <div className="se-curve-controls">
          <span className="se-caption">点 {points.length} 個（ダブルクリックで追加）</span>
          <div className="se-curve-controls__right">
            <Select
              size="sm"
              aria-label="区間イージング"
              value={activeEase}
              disabled={!editable}
              options={EASE_NAMES}
              onChange={(e) => {
                const targetIdx = Math.min(selectedIdx, Math.max(0, points.length - 2));
                const next = points.map((pt, k) => (k === targetIdx ? { ...pt, ease: e.target.value as EaseName } : pt));
                commitPoints(next);
              }}
            />
            {points.length > 2 && selectedIdx > 0 && selectedIdx < points.length - 1 && (
              <Button size="sm" variant="ghost" onClick={() => commitPoints(points.filter((_, k) => k !== selectedIdx))}>
                点削除
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- 3. ステップシーケンサー＆アルペジエータ・ビジュアルエディタ（mod.step 用） -------------------

const STEP_PRESET_LABELS: Readonly<Record<StepPreset, string>> = {
  custom: "カスタム",
  arp_up: "Arp↑",
  arp_down: "Arp↓",
  lock_on: "Lock",
  power_up: "Power↑",
  alarm_2tone: "Alarm",
  trance_gate: "Gate",
  glitch_code: "Glitch",
};

export function StepSequencerEditor({ node }: { node: NodeView }): ReactNode {
  const { editable, edit } = useSession();

  const preset = strOr(node.raw.preset, "arp_up") as StepPreset;
  const stepsRaw = strOr(node.raw.steps, "");
  const mode = strOr(node.raw.mode, "semitone") as "semitone" | "normalized";

  const values = useMemo(() => parseStepPattern(stepsRaw, preset), [stepsRaw, preset]);

  const commitSteps = (nextVals: readonly number[]): void => {
    const serialized = nextVals.map((v) => (mode === "semitone" ? Math.round(v) : Number(v.toFixed(2)))).join(", ");
    edit({
      label: `${node.id} ステップ編集`,
      node: node.id,
      apply: (text) => {
        let cur = setNodeValue(text, node.id, "steps", serialized);
        if (preset !== "custom") cur = setNodeValue(cur, node.id, "preset", "custom");
        return cur;
      },
    });
  };

  const handleBarInteract = (idx: number, e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!editable || e.button !== 0) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const normY = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const nextVal =
      mode === "semitone"
        ? Math.round(-12 + normY * 36) // -12..+24 半音
        : Number(normY.toFixed(2));
    const next = values.map((v, k) => (k === idx ? nextVal : v));
    commitSteps(next);
  };

  return (
    <div className="se-curve-box" data-testid="step-sequencer-editor">
      <div className="se-curve-box__head">
        <span>ステップシーケンサー ({values.length})</span>
        <div className="se-seg">
          {(["semitone", "normalized"] as const).map((m) => (
            <button
              key={m}
              type="button"
              disabled={!editable}
              className={`se-seg__btn ${mode === m ? "is-active" : ""}`}
              onClick={() =>
                edit({
                  label: `${node.id}.mode 変更`,
                  node: node.id,
                  apply: (text) => setNodeValue(text, node.id, "mode", m),
                })
              }
            >
              {m === "semitone" ? "半音" : "0..1"}
            </button>
          ))}
        </div>
      </div>

      <div className="se-mseg-presets">
        {STEP_PRESETS.filter((p) => p !== "custom").map((p) => (
          <button
            key={p}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${preset === p && stepsRaw.trim() === "" ? "is-active" : ""}`}
            data-testid={`step-preset-${p}`}
            onClick={() =>
              edit({
                label: `${node.id} パターン変更 (${p})`,
                node: node.id,
                apply: (text) => {
                  let cur = setNodeValue(text, node.id, "preset", p);
                  cur = setNodeValue(cur, node.id, "steps", undefined);
                  if (p === "trance_gate") cur = setNodeValue(cur, node.id, "mode", "normalized");
                  return cur;
                },
              })
            }
          >
            {STEP_PRESET_LABELS[p]}
          </button>
        ))}
      </div>

      <div className="se-step-bars" data-testid="step-bars">
        {values.map((v, idx) => {
          const pct =
            mode === "semitone"
              ? Math.max(4, Math.min(100, ((v + 12) / 36) * 100))
              : Math.max(4, Math.min(100, Math.max(0, Math.min(1, v > 1 ? v / 24 : v)) * 100));
          return (
            <div
              key={idx}
              className="se-step-col"
              data-testid={`step-bar-${idx}`}
              title={`Step ${idx + 1}: ${mode === "semitone" ? `${v >= 0 ? "+" : ""}${Math.round(v)}st` : v.toFixed(2)}（クリックで高さを設定）`}
              onPointerDown={(e) => handleBarInteract(idx, e)}
            >
              <div className="se-step-col__track">
                <div className="se-step-col__fill" style={{ height: `${pct}%` }} />
              </div>
              <span className="se-step-col__val se-mono">
                {mode === "semitone" ? (v > 0 ? `+${Math.round(v)}` : `${Math.round(v)}`) : v.toFixed(1)}
              </span>
            </div>
          );
        })}
      </div>

      <div className="se-curve-controls">
        <span className="se-caption">バーをクリックで音程／ゲート設定</span>
        <div className="se-curve-controls__right">
          <button
            type="button"
            className="se-tiny-btn"
            disabled={!editable || values.length >= 16}
            data-testid="step-add-btn"
            onClick={() => commitSteps([...values, mode === "semitone" ? 0 : 0.75])}
          >
            +Step
          </button>
          <button
            type="button"
            className="se-tiny-btn"
            disabled={!editable || values.length <= 2}
            data-testid="step-del-btn"
            onClick={() => commitSteps(values.slice(0, -1))}
          >
            -Step
          </button>
          <button
            type="button"
            className="se-tiny-btn"
            disabled={!editable}
            title="プリセットへ初期化"
            onClick={() => commitSteps([...STEP_PRESET_VALUES.arp_up])}
          >
            戻す
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- 4. Dual / Exotic フィルタ周波数特性ライブビューア（ドラッグ調整対応） -----------------------

function extractBaseNum(raw: JsonValue | undefined, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const obj = raw as JsonObject;
    if (typeof obj.base === "number" && Number.isFinite(obj.base)) return obj.base;
    if (typeof obj.from === "number" && Number.isFinite(obj.from)) return obj.from;
  }
  return fallback;
}

export function DualFilterVisualizer({ node }: { node: NodeView }): ReactNode {
  const { editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);

  const isDual = node.type === "filter.dual";
  const routing = isDual ? strOr(node.raw.routing, "parallel") : "single";
  const type1 = isDual ? strOr(node.raw.type1, "lp24") : strOr(node.raw.mode, "comb_plus");
  const freq1Base = isDual ? extractBaseNum(node.raw.freq1, 680) : extractBaseNum(node.raw.freq, 420);
  const res1Base = isDual ? extractBaseNum(node.raw.res1, 0.45) : extractBaseNum(node.raw.res, 0.55);
  const type2 = isDual ? strOr(node.raw.type2, "comb_plus") : undefined;
  const freq2Base = isDual ? extractBaseNum(node.raw.freq2, 1400) : 1400;
  const res2Base = isDual ? extractBaseNum(node.raw.res2, 0.55) : 0.5;
  const linkOffset = isDual ? extractBaseNum(node.raw.linkOffset, 0) : 0;
  const morph = isDual ? extractBaseNum(node.raw.morph, 0.5) : 0.5;

  const [dragF1, setDragF1] = useState<{ freq: number; res: number } | null>(null);
  const f1 = dragF1?.freq ?? freq1Base;
  const r1 = dragF1?.res ?? res1Base;

  const effectiveF2 =
    isDual && Math.abs(linkOffset) > 0.001
      ? Math.max(25, Math.min(16000, f1 * Math.pow(2, linkOffset / 12)))
      : freq2Base;

  const resp = useMemo(
    () =>
      sampleDualFilterResponse(
        {
          routing,
          type1,
          freq1: f1,
          res1: r1,
          ...(isDual ? { type2, freq2: freq2Base, res2: res2Base, linkOffset, morph } : {}),
        },
        72,
      ),
    [routing, type1, f1, r1, isDual, type2, freq2Base, res2Base, linkOffset, morph],
  );

  const logMin = Math.log(25);
  const logMax = Math.log(16000);
  const xOfHz = (hz: number): number =>
    PAD_L + Math.max(0, Math.min(1, (Math.log(Math.max(25, Math.min(16000, hz))) - logMin) / (logMax - logMin))) * PLOT_W;
  const yOfDb = (db: number): number => PAD_T + (1 - Math.max(0, Math.min(1, (db + 30) / 48))) * PLOT_H;

  const buildPath = (vals: readonly number[]): string =>
    vals.map((db, i) => `${i === 0 ? "M" : "L"}${xOfHz(resp.freqs[i]!).toFixed(1)},${yOfDb(db).toFixed(1)}`).join(" ");

  const path1 = useMemo(() => buildPath(resp.curve1), [resp]);
  const path2 = useMemo(() => (resp.curve2 ? buildPath(resp.curve2) : null), [resp]);
  const pathComb = useMemo(() => buildPath(resp.combined), [resp]);

  const canDragF1 = editable && (typeof node.raw[isDual ? "freq1" : "freq"] === "number" || node.raw[isDual ? "freq1" : "freq"] === undefined);

  const startDragHandle = (e: ReactPointerEvent<SVGCircleElement>): void => {
    if (!canDragF1 || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const freqKey = isDual ? "freq1" : "freq";
    const resKey = isDual ? "res1" : "res";

    const calc = (clientX: number, clientY: number): { freq: number; res: number } => {
      const nx = Math.max(0, Math.min(1, (clientX - rect.left - PAD_L) / PLOT_W));
      const ny = 1 - Math.max(0, Math.min(1, (clientY - rect.top - PAD_T) / PLOT_H));
      const freq = Math.round(Math.exp(logMin + nx * (logMax - logMin)));
      const res = Number(Math.max(0, Math.min(0.95, ny)).toFixed(2));
      return { freq, res };
    };

    let latest = calc(e.clientX, e.clientY);
    setDragF1(latest);

    const onMove = (ev: PointerEvent): void => {
      latest = calc(ev.clientX, ev.clientY);
      setDragF1(latest);
      preview({
        label: `${node.id} フィルタ特性編集`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, freqKey, latest.freq), node.id, resKey, latest.res),
      });
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragF1(null);
      preview(null);
      edit({
        label: `${node.id} フィルタ特性編集`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, freqKey, latest.freq), node.id, resKey, latest.res),
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="se-curve-box" data-testid="filter-response-visualizer">
      <div className="se-curve-box__head">
        <span>{isDual ? `Dual Filter (${routing})` : `Exotic Filter (${type1})`}</span>
        <span className="se-caption se-mono">
          {Math.round(f1)}Hz{isDual ? ` / ${Math.round(effectiveF2)}Hz` : ""}
        </span>
      </div>
      <svg ref={svgRef} className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        {[100, 1000, 10000].map((hz) => (
          <line key={hz} x1={xOfHz(hz)} y1={PAD_T} x2={xOfHz(hz)} y2={PAD_T + PLOT_H} stroke="rgba(148,163,184,0.14)" strokeWidth={1} />
        ))}
        <line x1={PAD_L} y1={yOfDb(0)} x2={PAD_L + PLOT_W} y2={yOfDb(0)} stroke="rgba(148,163,184,0.22)" strokeDasharray="3,3" strokeWidth={1} />

        <path d={path1} fill="none" stroke="rgba(56, 189, 248, 0.72)" strokeWidth={isDual ? 1.4 : 2.1} />
        {path2 && <path d={path2} fill="none" stroke="rgba(192, 132, 252, 0.75)" strokeWidth={1.4} />}
        {isDual && <path d={pathComb} fill="none" stroke="#f8fafc" strokeWidth={2.0} />}

        <circle
          cx={xOfHz(f1)}
          cy={PAD_T + (1 - Math.max(0, Math.min(1, r1))) * PLOT_H}
          r={5.5}
          className={canDragF1 ? "se-curve-handle" : undefined}
          fill="#38bdf8"
          stroke="#080d17"
          strokeWidth={1.5}
          onPointerDown={startDragHandle}
        >
          <title>{`F1: ${Math.round(f1)}Hz / Res ${r1}（ドラッグでカットオフ＆レゾナンス調整）`}</title>
        </circle>
        {isDual && (
          <circle
            cx={xOfHz(effectiveF2)}
            cy={PAD_T + (1 - Math.max(0, Math.min(1, res2Base))) * PLOT_H}
            r={4.5}
            fill="#c084fc"
            stroke="#080d17"
            strokeWidth={1.3}
          >
            <title>{`F2: ${Math.round(effectiveF2)}Hz (${type2})`}</title>
          </circle>
        )}

        <text x={xOfHz(100)} y={H - 4} textAnchor="middle" className="se-curve-lbl">
          100Hz
        </text>
        <text x={xOfHz(1000)} y={H - 4} textAnchor="middle" className="se-curve-lbl">
          1kHz
        </text>
        <text x={xOfHz(10000)} y={H - 4} textAnchor="middle" className="se-curve-lbl">
          10kHz
        </text>
        <text x={PAD_L - 4} y={yOfDb(0) + 3} textAnchor="end" className="se-curve-lbl">
          0dB
        </text>
      </svg>
    </div>
  );
}

// ---- 5. ウェーブシェイパー伝達曲線ライブビューア（distort.shaper 用） ----------------------------

export function WaveShaperVisualizer({ node }: { node: NodeView }): ReactNode {
  const rawMode = strOr(node.raw.mode, "tube");
  const mode: ShaperMode = (SHAPER_MODES as readonly string[]).includes(rawMode) ? (rawMode as ShaperMode) : "tube";
  const drive = extractBaseNum(node.raw.drive, 4.5);
  const asym = extractBaseNum(node.raw.asym, 0.15);
  const filterPos = strOr(node.raw.filterPos, "post");
  const filterMode = strOr(node.raw.filterMode, "lowpass");
  const filterFreq = extractBaseNum(node.raw.filterFreq, 3200);

  const curvePath = useMemo(() => {
    const steps = 80;
    const segs: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const xNorm = (i / steps) * 2 - 1; // -1..+1
      const yVal = evalShaperTransfer(mode, xNorm, drive, asym);
      const px = PAD_L + ((xNorm + 1) * 0.5) * PLOT_W;
      const py = PAD_T + (1 - (Math.max(-1, Math.min(1, yVal)) + 1) * 0.5) * PLOT_H;
      segs.push(`${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`);
    }
    return segs.join(" ");
  }, [mode, drive, asym]);

  const cx = PAD_L + PLOT_W * 0.5;
  const cy = PAD_T + PLOT_H * 0.5;

  return (
    <div className="se-curve-box" data-testid="waveshaper-visualizer">
      <div className="se-curve-box__head">
        <span>WaveShaper 伝達曲線</span>
        <span className="se-caption se-mono">
          {mode} · ×{drive.toFixed(1)} · {filterPos === "off" ? "Filter OFF" : `${filterPos.toUpperCase()} ${filterMode.slice(0, 2).toUpperCase()} ${Math.round(filterFreq)}Hz`}
        </span>
      </div>
      <svg className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        <line x1={cx} y1={PAD_T} x2={cx} y2={PAD_T + PLOT_H} stroke="rgba(148,163,184,0.18)" strokeWidth={1} />
        <line x1={PAD_L} y1={cy} x2={PAD_L + PLOT_W} y2={cy} stroke="rgba(148,163,184,0.18)" strokeWidth={1} />
        <line
          x1={PAD_L}
          y1={PAD_T + PLOT_H}
          x2={PAD_L + PLOT_W}
          y2={PAD_T}
          stroke="rgba(148,163,184,0.22)"
          strokeDasharray="3,3"
          strokeWidth={1}
        />
        <path d={curvePath} fill="none" stroke="#f43f5e" strokeWidth={2.2} />
        <text x={PAD_L - 4} y={PAD_T + 7} textAnchor="end" className="se-curve-lbl">
          +1
        </text>
        <text x={PAD_L - 4} y={PAD_T + PLOT_H} textAnchor="end" className="se-curve-lbl">
          -1
        </text>
        <text x={PAD_L + PLOT_W} y={H - 4} textAnchor="end" className="se-curve-lbl">
          In → Out
        </text>
      </svg>
    </div>
  );
}

// ---- 6. 2D 4 隅ベクトル X/Y ドラッグパッド（osc.vector 用） --------------------------------------

const ORBIT_LABELS: Readonly<Record<VectorOrbit, string>> = {
  manual: "手動",
  circle: "円",
  figure8: "8の字",
  diamond: "菱形",
  sweep_diag: "対角",
  spiral: "螺旋",
};

export function VectorPadEditor({ node }: { node: NodeView }): ReactNode {
  const { editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);

  const nw = strOr(node.raw.nw, "analog_saw");
  const ne = strOr(node.raw.ne, "fm_glass");
  const sw = strOr(node.raw.sw, "sub_warm");
  const se = strOr(node.raw.se, "metal_ring");
  const rawOrbit = strOr(node.raw.orbit, "circle");
  const orbit: VectorOrbit = (VECTOR_ORBITS as readonly string[]).includes(rawOrbit) ? (rawOrbit as VectorOrbit) : "circle";
  const orbitDepth = extractBaseNum(node.raw.orbitDepth, 0.65);
  const baseX = extractBaseNum(node.raw.x, 0.5);
  const baseY = extractBaseNum(node.raw.y, 0.5);

  const [dragXY, setDragXY] = useState<[number, number] | null>(null);
  const vx = dragXY ? dragXY[0] : baseX;
  const vy = dragXY ? dragXY[1] : baseY;

  const padW = 296;
  const padH = 140;
  const pL = 16;
  const pR = 16;
  const pT = 18;
  const pB = 18;
  const innerW = padW - pL - pR;
  const innerH = padH - pT - pB;

  const px = (x: number): number => pL + Math.max(0, Math.min(1, x)) * innerW;
  const py = (y: number): number => pT + (1 - Math.max(0, Math.min(1, y))) * innerH;

  const orbitPath = useMemo(() => {
    if (orbit === "manual" || orbitDepth < 0.01) return null;
    const segs: string[] = [];
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const [ox, oy] = evalVectorOrbit(orbit, i / steps, vx, vy, orbitDepth);
      segs.push(`${i === 0 ? "M" : "L"}${px(ox).toFixed(1)},${py(oy).toFixed(1)}`);
    }
    return segs.join(" ");
  }, [orbit, orbitDepth, vx, vy]);

  const canDrag =
    editable &&
    (typeof node.raw.x === "number" || node.raw.x === undefined) &&
    (typeof node.raw.y === "number" || node.raw.y === undefined);

  const startDrag = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (!canDrag || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const calc = (cx: number, cy: number): [number, number] => {
      const nx = Math.max(0, Math.min(1, (cx - rect.left - pL) / Math.max(1, rect.width - pL - pR)));
      const ny = 1 - Math.max(0, Math.min(1, (cy - rect.top - pT) / Math.max(1, rect.height - pT - pB)));
      return [Number(nx.toFixed(2)), Number(ny.toFixed(2))];
    };
    let latest = calc(e.clientX, e.clientY);
    setDragXY(latest);
    preview({
      label: `${node.id} ベクトル座標変更`,
      node: node.id,
      apply: (text) => setNodeValue(setNodeValue(text, node.id, "x", latest[0]), node.id, "y", latest[1]),
    });

    const onMove = (ev: PointerEvent): void => {
      latest = calc(ev.clientX, ev.clientY);
      setDragXY(latest);
      preview({
        label: `${node.id} ベクトル座標変更`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, "x", latest[0]), node.id, "y", latest[1]),
      });
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragXY(null);
      preview(null);
      edit({
        label: `${node.id} ベクトル座標変更`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, "x", latest[0]), node.id, "y", latest[1]),
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="se-curve-box" data-testid="vector-pad-editor">
      <div className="se-curve-box__head">
        <span>2D ベクトル X/Y パッド</span>
        <span className="se-caption se-mono">
          X:{Math.round(vx * 100)}% · Y:{Math.round(vy * 100)}%
        </span>
      </div>

      <div className="se-mseg-presets">
        {VECTOR_ORBITS.map((o) => (
          <button
            key={o}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${orbit === o ? "is-active" : ""}`}
            data-testid={`vector-orbit-${o}`}
            onClick={() =>
              edit({
                label: `${node.id}.orbit 変更 (${o})`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, "orbit", o),
              })
            }
          >
            {ORBIT_LABELS[o]}
          </button>
        ))}
      </div>

      <svg
        ref={svgRef}
        className={`se-curve-svg ${canDrag ? "se-vec-pad" : ""}`}
        viewBox={`0 0 ${padW} ${padH}`}
        onPointerDown={startDrag}
      >
        <title>{`2D ドラッグで 4 隅ブレンド中心 X=${vx}, Y=${vy} を調整`}</title>
        <rect x={pL} y={pT} width={innerW} height={innerH} rx={4} fill="#080d17" stroke="rgba(148,163,184,0.22)" strokeWidth={1} />
        <line x1={px(0.5)} y1={pT} x2={px(0.5)} y2={pT + innerH} stroke="rgba(148,163,184,0.16)" strokeDasharray="3,3" strokeWidth={1} />
        <line x1={pL} y1={py(0.5)} x2={pL + innerW} y2={py(0.5)} stroke="rgba(148,163,184,0.16)" strokeDasharray="3,3" strokeWidth={1} />

        {orbitPath && <path d={orbitPath} fill="none" stroke="rgba(192, 132, 252, 0.72)" strokeWidth={1.6} strokeDasharray="4,2" />}

        <line x1={pL} y1={py(vy)} x2={pL + innerW} y2={py(vy)} stroke="rgba(56, 189, 248, 0.25)" strokeWidth={1} />
        <line x1={px(vx)} y1={pT} x2={px(vx)} y2={pT + innerH} stroke="rgba(56, 189, 248, 0.25)" strokeWidth={1} />
        <circle cx={px(vx)} cy={py(vy)} r={6.5} fill="#38bdf8" stroke="#080d17" strokeWidth={1.6} />

        <text x={pL + 2} y={13} className="se-curve-lbl">
          {`NW:${nw}`}
        </text>
        <text x={padW - pR - 2} y={13} textAnchor="end" className="se-curve-lbl">
          {`NE:${ne}`}
        </text>
        <text x={pL + 2} y={padH - 4} className="se-curve-lbl">
          {`SW:${sw}`}
        </text>
        <text x={padW - pR - 2} y={padH - 4} textAnchor="end" className="se-curve-lbl">
          {`SE:${se}`}
        </text>
      </svg>
    </div>
  );
}

// ---- 7. 6 極 Z-Plane モーフィングフィルタ・ライブビューア（filter.zplane 用） --------------------

export function ZPlaneVisualizer({ node }: { node: NodeView }): ReactNode {
  const { editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);

  const rawA = strOr(node.raw.shapeA, "alien_throat");
  const rawB = strOr(node.raw.shapeB, "cyber_talk");
  const shapeA: ZPlaneShape = (ZPLANE_SHAPES as readonly string[]).includes(rawA) ? (rawA as ZPlaneShape) : "alien_throat";
  const shapeB: ZPlaneShape = (ZPLANE_SHAPES as readonly string[]).includes(rawB) ? (rawB as ZPlaneShape) : "cyber_talk";
  const baseMorph = extractBaseNum(node.raw.morph, 0.5);
  const baseShift = extractBaseNum(node.raw.shift, 0);
  const spread = extractBaseNum(node.raw.spread, 1);
  const qScale = extractBaseNum(node.raw.qScale, 1);

  const [dragState, setDragState] = useState<{ morph: number; shift: number } | null>(null);
  const morph = dragState?.morph ?? baseMorph;
  const shift = dragState?.shift ?? baseShift;

  const resp = useMemo(
    () => sampleZPlaneResponse({ shapeA, shapeB, morph, shift, spread, qScale }, 72),
    [shapeA, shapeB, morph, shift, spread, qScale],
  );

  const logMin = Math.log(40);
  const logMax = Math.log(14000);
  const xOfHz = (hz: number): number =>
    PAD_L + Math.max(0, Math.min(1, (Math.log(Math.max(40, Math.min(14000, hz))) - logMin) / (logMax - logMin))) * PLOT_W;
  const yOfDb = (db: number): number => PAD_T + (1 - Math.max(0, Math.min(1, (db + 26) / 48))) * PLOT_H;

  const mkPath = (vals: readonly number[]): string =>
    vals.map((db, i) => `${i === 0 ? "M" : "L"}${xOfHz(resp.freqs[i]!).toFixed(1)},${yOfDb(db).toFixed(1)}`).join(" ");

  const pathA = useMemo(() => mkPath(resp.curveA), [resp]);
  const pathB = useMemo(() => mkPath(resp.curveB), [resp]);
  const pathM = useMemo(() => mkPath(resp.morphed), [resp]);

  const canDrag =
    editable && (typeof node.raw.morph === "number" || node.raw.morph === undefined);

  const startScrub = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (!canDrag || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const calc = (cx: number, cy: number): { morph: number; shift: number } => {
      const nx = Math.max(0, Math.min(1, (cx - rect.left - PAD_L) / Math.max(1, PLOT_W)));
      const ny = 1 - Math.max(0, Math.min(1, (cy - rect.top - PAD_T) / Math.max(1, PLOT_H)));
      return { morph: Number(nx.toFixed(2)), shift: Math.round(-18 + ny * 36) };
    };
    let latest = calc(e.clientX, e.clientY);
    setDragState(latest);

    const onMove = (ev: PointerEvent): void => {
      latest = calc(ev.clientX, ev.clientY);
      setDragState(latest);
      preview({
        label: `${node.id} Z-Plane モーフ調整`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, "morph", latest.morph), node.id, "shift", latest.shift),
      });
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragState(null);
      preview(null);
      edit({
        label: `${node.id} Z-Plane モーフ調整`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, "morph", latest.morph), node.id, "shift", latest.shift),
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="se-curve-box" data-testid="zplane-visualizer">
      <div className="se-curve-box__head">
        <span>Z-Plane 6 極モーフ</span>
        <span className="se-caption se-mono">
          {`${shapeA} → ${shapeB} · ${Math.round(morph * 100)}% (${shift >= 0 ? "+" : ""}${Math.round(shift)}st)`}
        </span>
      </div>
      <svg ref={svgRef} className={`se-curve-svg ${canDrag ? "se-vec-pad" : ""}`} viewBox={`0 0 ${W} ${H}`} onPointerDown={startScrub}>
        <title>{`左右ドラッグで Morph (${Math.round(morph * 100)}%)・上下で Shift (${Math.round(shift)}st) を直接操作`}</title>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        <line x1={PAD_L} y1={yOfDb(0)} x2={PAD_L + PLOT_W} y2={yOfDb(0)} stroke="rgba(148,163,184,0.22)" strokeDasharray="3,3" strokeWidth={1} />
        <path d={pathA} fill="none" stroke="rgba(56, 189, 248, 0.45)" strokeWidth={1.2} strokeDasharray="3,2" />
        <path d={pathB} fill="none" stroke="rgba(192, 132, 252, 0.45)" strokeWidth={1.2} strokeDasharray="3,2" />
        <path d={pathM} fill="none" stroke="#fbbf24" strokeWidth={2.2} />
        <text x={PAD_L + 4} y={H - 4} className="se-curve-lbl">
          左右ドラッグ=Morph / 上下=Shift
        </text>
        <text x={PAD_L - 4} y={yOfDb(0) + 3} textAnchor="end" className="se-curve-lbl">
          0dB
        </text>
      </svg>
    </div>
  );
}

// ---- 8. West Coast コンプレックス発振器 ライブ波形＆FM/Fold スクラブ（osc.westcoast 用） ---------

const LPG_LABELS: Readonly<Record<WestCoastLpgMode, string>> = {
  off: "OFF",
  both: "LPG(両)",
  vca: "VCA",
  lp: "LP",
};

export function WestCoastVisualizer({ node }: { node: NodeView }): ReactNode {
  const { editable, edit, preview } = useSession();
  const svgRef = useRef<SVGSVGElement>(null);

  const modRatio = extractBaseNum(node.raw.modRatio, 2.0);
  const baseFmIndex = extractBaseNum(node.raw.fmIndex, 1.4);
  const baseFolds = extractBaseNum(node.raw.folds, 2.8);
  const symmetry = extractBaseNum(node.raw.symmetry, 0.12);
  const rawLpg = strOr(node.raw.lpgMode, "both");
  const lpgMode: WestCoastLpgMode = (WESTCOAST_LPG_MODES as readonly string[]).includes(rawLpg)
    ? (rawLpg as WestCoastLpgMode)
    : "both";

  const [dragState, setDragState] = useState<{ folds: number; fmIndex: number } | null>(null);
  const folds = dragState?.folds ?? baseFolds;
  const fmIndex = dragState?.fmIndex ?? baseFmIndex;

  const wavePath = useMemo(() => {
    const pts = sampleWestCoastPreview({ modRatio, fmIndex, folds, symmetry, lpgMode, samples: 120 });
    const midY = PAD_T + PLOT_H / 2;
    const amp = PLOT_H * 0.44;
    return pts
      .map((v, i) => {
        const x = PAD_L + (i / (pts.length - 1)) * PLOT_W;
        const y = midY - v * amp;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [modRatio, fmIndex, folds, symmetry, lpgMode]);

  const canDrag =
    editable &&
    (typeof node.raw.folds === "number" || node.raw.folds === undefined) &&
    (typeof node.raw.fmIndex === "number" || node.raw.fmIndex === undefined);

  const startScrub = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (!canDrag || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const calc = (cx: number, cy: number): { folds: number; fmIndex: number } => {
      const nx = Math.max(0, Math.min(1, (cx - rect.left - PAD_L) / Math.max(1, PLOT_W)));
      const ny = 1 - Math.max(0, Math.min(1, (cy - rect.top - PAD_T) / Math.max(1, PLOT_H)));
      return { folds: Number((nx * 8).toFixed(2)), fmIndex: Number((ny * 6).toFixed(2)) };
    };
    let latest = calc(e.clientX, e.clientY);
    setDragState(latest);

    const onMove = (ev: PointerEvent): void => {
      latest = calc(ev.clientX, ev.clientY);
      setDragState(latest);
      preview({
        label: `${node.id} Fold/TZFM 調整`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, "folds", latest.folds), node.id, "fmIndex", latest.fmIndex),
      });
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragState(null);
      preview(null);
      edit({
        label: `${node.id} Fold/TZFM 調整`,
        node: node.id,
        apply: (text) => setNodeValue(setNodeValue(text, node.id, "folds", latest.folds), node.id, "fmIndex", latest.fmIndex),
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="se-curve-box" data-testid="westcoast-visualizer">
      <div className="se-curve-box__head">
        <span>West Coast TZFM + Folder</span>
        <span className="se-caption se-mono">
          {`Fold:${folds.toFixed(1)} · FM:${fmIndex.toFixed(1)} · ×${modRatio.toFixed(2)}`}
        </span>
      </div>
      <div className="se-mseg-presets">
        {WESTCOAST_LPG_MODES.map((m) => (
          <button
            key={m}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${lpgMode === m ? "is-active" : ""}`}
            data-testid={`wc-lpg-${m}`}
            onClick={() =>
              edit({
                label: `${node.id}.lpgMode 変更 (${m})`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, "lpgMode", m),
              })
            }
          >
            {LPG_LABELS[m]}
          </button>
        ))}
      </div>
      <svg ref={svgRef} className={`se-curve-svg ${canDrag ? "se-vec-pad" : ""}`} viewBox={`0 0 ${W} ${H}`} onPointerDown={startScrub}>
        <title>{`左右ドラッグで Wavefold (${folds.toFixed(1)})・上下で TZFM Index (${fmIndex.toFixed(1)}) を直接操作`}</title>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        <line
          x1={PAD_L}
          y1={PAD_T + PLOT_H / 2}
          x2={PAD_L + PLOT_W}
          y2={PAD_T + PLOT_H / 2}
          stroke="rgba(148,163,184,0.22)"
          strokeDasharray="3,3"
          strokeWidth={1}
        />
        <path d={wavePath} fill="none" stroke="#f472b6" strokeWidth={2} />
        <text x={PAD_L + 4} y={H - 4} className="se-curve-lbl">
          左右ドラッグ=Fold / 上下=TZFM
        </text>
      </svg>
    </div>
  );
}

// ---- 9. 物理関数＆カオス CV ビジュアライザ（mod.function 用） --------------------------------------

const FUNCTION_MODE_LABELS: Readonly<Record<FunctionCvMode, string>> = {
  bounce_accel: "加速バウンス",
  bounce_decel: "減速バウンス",
  spring_ring: "バネ振動",
  ramp_accel: "加速ランプ",
  burst_train: "連射バースト",
  rise_fall: "Rise/Fall",
  chaos_lorenz: "Lorenz",
  random_walk: "Walk",
};

export function FunctionCvVisualizer({ node }: { node: NodeView }): ReactNode {
  const { editable, edit } = useSession();

  const rawMode = strOr(node.raw.mode, "bounce_accel");
  const mode: FunctionCvMode = (FUNCTION_CV_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as FunctionCvMode)
    : "bounce_accel";
  const gravity = numOr(node.raw.gravity, 0.65);
  const cycles = numOr(node.raw.cycles, 6);
  const damping = numOr(node.raw.damping, 0.45);
  const curve = numOr(node.raw.curve, 1.4);
  const smooth = numOr(node.raw.smooth, 0.004);
  const bipolar = typeof node.raw.bipolar === "boolean" ? node.raw.bipolar : false;
  const seed = numOr(node.raw.seed, 0);

  const { linePath, fillPath, zeroY } = useMemo(() => {
    const pts = sampleFunctionCvPreview({ mode, gravity, cycles, damping, curve, smooth, bipolar, seed, samples: 120 });
    const yOf = (v: number): number => {
      const norm = bipolar ? (v + 1) * 0.5 : v;
      return PAD_T + (1 - Math.max(0, Math.min(1, norm))) * PLOT_H;
    };
    const base = yOf(0);
    const segs = pts.map((v, i) => {
      const x = PAD_L + (i / (pts.length - 1)) * PLOT_W;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${yOf(v).toFixed(1)}`;
    });
    const line = segs.join(" ");
    const fill = `${line} L${(PAD_L + PLOT_W).toFixed(1)},${base.toFixed(1)} L${PAD_L.toFixed(1)},${base.toFixed(1)} Z`;
    return { linePath: line, fillPath: fill, zeroY: base };
  }, [mode, gravity, cycles, damping, curve, smooth, bipolar, seed]);

  return (
    <div className="se-curve-box" data-testid="function-cv-visualizer">
      <div className="se-curve-box__head">
        <span>物理関数 / カオス CV</span>
        <span className="se-caption se-mono">
          {`${FUNCTION_MODE_LABELS[mode]} · ${Math.round(cycles)}x · ${bipolar ? "±Bi" : "0..1"}`}
        </span>
      </div>
      <div className="se-mseg-presets">
        {FUNCTION_CV_MODES.map((m) => (
          <button
            key={m}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${mode === m ? "is-active" : ""}`}
            data-testid={`fn-mode-${m}`}
            onClick={() =>
              edit({
                label: `${node.id}.mode 変更 (${m})`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, "mode", m),
              })
            }
          >
            {FUNCTION_MODE_LABELS[m]}
          </button>
        ))}
      </div>
      <svg className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <title>{`物理関数 CV プレビュー: ${mode} (cycles=${cycles}, gravity=${gravity.toFixed(2)})`}</title>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        <line x1={PAD_L} y1={zeroY} x2={PAD_L + PLOT_W} y2={zeroY} stroke="rgba(148,163,184,0.22)" strokeDasharray="3,3" strokeWidth={1} />
        <path d={fillPath} fill="rgba(52, 211, 153, 0.16)" />
        <path d={linePath} fill="none" stroke="#34d399" strokeWidth={2} />
      </svg>
    </div>
  );
}

// ---- Wave 17: filter.corpus 物理共鳴リゾネータ 16 モード OLED ビジュアライザ -------------------

const CORPUS_LABELS: Readonly<Record<CorpusMaterial, string>> = {
  beam: "梁",
  marimba: "木琴",
  string: "弦",
  membrane: "膜",
  plate: "金属板",
  pipe: "管",
  tube: "空洞",
  crystal: "結晶",
};

export function CorpusVisualizer({ node }: { node: NodeView }): ReactNode {
  const { editable, edit } = useSession();
  const rawMat = typeof node.raw.material === "string" ? node.raw.material : "plate";
  const material: CorpusMaterial = (CORPUS_MATERIALS as readonly string[]).includes(rawMat)
    ? (rawMat as CorpusMaterial)
    : "plate";
  const tune = numOr(node.raw.tune, 220);
  const brightness = numOr(node.raw.brightness, 0.62);
  const inharmonic = numOr(node.raw.inharmonic, 0);
  const hitPos = numOr(node.raw.hitPos, 0.34);

  const modes = useMemo(
    () => sampleCorpusPreview(material, tune, brightness, inharmonic, hitPos),
    [material, tune, brightness, inharmonic, hitPos],
  );

  const PAD_L = 8;
  const PAD_R = 8;
  const PAD_T = 8;
  const PAD_B = 12;
  const PLOT_W = W - PAD_L - PAD_R;
  const PLOT_H = H - PAD_T - PAD_B;
  const logMin = Math.log(40);
  const logMax = Math.log(14000);

  return (
    <div className="se-curve-box" data-testid="corpus-visualizer">
      <div className="se-curve-box__head">
        <span>物理共鳴バンク (16 Modes)</span>
        <span className="se-caption se-mono">{`${CORPUS_LABELS[material]} · ${Math.round(tune)}Hz`}</span>
      </div>
      <div className="se-mseg-presets">
        {CORPUS_MATERIALS.map((m) => (
          <button
            key={m}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${material === m ? "is-active" : ""}`}
            data-testid={`corpus-mat-${m}`}
            onClick={() =>
              edit({
                label: `${node.id}.material 変更 (${m})`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, "material", m),
              })
            }
          >
            {CORPUS_LABELS[m]}
          </button>
        ))}
      </div>
      <svg className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <title>{`物理共鳴モード分布: ${material} (${Math.round(tune)}Hz)`}</title>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        {modes.map((m, idx) => {
          if (m.freqHz < 30 || m.freqHz > 16000) return null;
          const u = Math.max(0, Math.min(1, (Math.log(m.freqHz) - logMin) / (logMax - logMin)));
          const x = PAD_L + u * PLOT_W;
          const barH = Math.max(4, Math.min(1, m.amp * 1.1) * (PLOT_H - 6));
          const y = PAD_T + PLOT_H - barH;
          const col = idx === 0 ? "#f472b6" : m.decayNorm > 0.5 ? "#38bdf8" : "#a78bfa";
          return (
            <g key={idx}>
              <line x1={x} y1={PAD_T + PLOT_H} x2={x} y2={y} stroke={col} strokeWidth={idx === 0 ? 3 : 2} strokeLinecap="round" opacity={0.4 + m.decayNorm * 0.6} />
              <circle cx={x} cy={y} r={idx === 0 ? 2.6 : 1.7} fill={col} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---- Wave 17: seq.notes 用ジングル＆アルペジオ ミニピアノロール UI ----------------------------

const PIANO_NOTES = ["C5", "C#5", "D5", "D#5", "E5", "F5", "F#5", "G5", "G#5", "A5", "A#5", "B5", "C6"] as const;
const PIANO_COLS = 8;

interface NotePatternPreset {
  readonly id: string;
  readonly label: string;
  readonly notes: readonly { at: number; freq: string; dur: number }[];
}

const NOTE_SEQ_PRESETS: readonly NotePatternPreset[] = [
  {
    id: "coin",
    label: "コイン",
    notes: [
      { at: 0, freq: "note('B5')", dur: 0.075 },
      { at: 0.07, freq: "note('E6')", dur: 0.3 },
    ],
  },
  {
    id: "confirm",
    label: "決定",
    notes: [
      { at: 0, freq: "note('C5')", dur: 0.07 },
      { at: 0.06, freq: "note('G5')", dur: 0.18 },
    ],
  },
  {
    id: "arp_up",
    label: "上昇Arp",
    notes: [
      { at: 0, freq: "note('C5')", dur: 0.09 },
      { at: 0.07, freq: "note('E5')", dur: 0.09 },
      { at: 0.14, freq: "note('G5')", dur: 0.09 },
      { at: 0.21, freq: "note('C6')", dur: 0.28 },
    ],
  },
  {
    id: "fanfare",
    label: "レベルUP",
    notes: [
      { at: 0, freq: "note('C5')", dur: 0.08 },
      { at: 0.075, freq: "note('D5')", dur: 0.08 },
      { at: 0.15, freq: "note('E5')", dur: 0.08 },
      { at: 0.225, freq: "note('G5')", dur: 0.11 },
      { at: 0.33, freq: "note('C6')", dur: 0.34 },
    ],
  },
  {
    id: "sf_dim",
    label: "SF異星",
    notes: [
      { at: 0, freq: "note('C5')", dur: 0.09 },
      { at: 0.08, freq: "note('D#5')", dur: 0.09 },
      { at: 0.16, freq: "note('F#5')", dur: 0.09 },
      { at: 0.24, freq: "note('A5')", dur: 0.24 },
    ],
  },
  {
    id: "error",
    label: "エラー",
    notes: [
      { at: 0, freq: "note('D#5')", dur: 0.1 },
      { at: 0.1, freq: "note('C5')", dur: 0.2 },
    ],
  },
];

interface ParsedNoteEntry {
  at: number;
  freqHz: number;
  rawFreq: JsonValue;
  dur: number;
}

function parseRawNoteFreqHz(raw: JsonValue | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const m = /note\(\s*['"]([A-Ga-g][#b]?-?\d)['"]\s*\)/.exec(raw);
    if (m) {
      const hz = parseNoteNameToHz(m[1]!);
      if (hz) return hz;
    }
    const direct = parseNoteNameToHz(raw);
    if (direct) return direct;
  }
  return 523.25;
}

function hzToRowIndex(hz: number): number {
  const c5 = 523.25113;
  const semi = Math.round(12 * Math.log2(Math.max(40, hz) / c5));
  return Math.max(0, Math.min(PIANO_NOTES.length - 1, semi));
}

export function NoteSeqEditor({ node, duration = 0.6 }: { node: NodeView; duration?: number }): ReactNode {
  const { editable, edit } = useSession();

  const parsedNotes = useMemo<ParsedNoteEntry[]>(() => {
    const raw = node.raw.notes;
    if (!Array.isArray(raw)) return [];
    const out: ParsedNoteEntry[] = [];
    for (const item of raw) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
      const obj = item as JsonObject;
      const at = typeof obj.at === "number" ? obj.at : 0;
      const dur = typeof obj.dur === "number" ? obj.dur : 0.1;
      const freqHz = parseRawNoteFreqHz(obj.freq);
      out.push({ at, freqHz, rawFreq: obj.freq ?? freqHz, dur });
    }
    return out;
  }, [node.raw.notes]);

  const spanSec = Math.max(0.25, duration);
  const stepSec = Number((spanSec / PIANO_COLS).toFixed(3));

  const handleToggleCell = (col: number, rowFromBottom: number): void => {
    if (!editable) return;
    const targetAt = Number((col * stepSec).toFixed(3));
    const noteName = PIANO_NOTES[rowFromBottom] ?? "C5";
    const existingIdx = parsedNotes.findIndex(
      (n) => Math.abs(n.at - targetAt) < stepSec * 0.45 && hzToRowIndex(n.freqHz) === rowFromBottom,
    );
    let nextNotes: JsonObject[];
    if (existingIdx >= 0 && parsedNotes.length > 1) {
      nextNotes = parsedNotes
        .filter((_, idx) => idx !== existingIdx)
        .map((n) => ({ at: Number(n.at.toFixed(3)), freq: n.rawFreq, dur: Number(n.dur.toFixed(3)) }));
    } else if (existingIdx < 0) {
      nextNotes = [
        ...parsedNotes.map((n) => ({ at: Number(n.at.toFixed(3)), freq: n.rawFreq, dur: Number(n.dur.toFixed(3)) })),
        { at: targetAt, freq: `note('${noteName}')`, dur: Number(Math.max(0.06, stepSec * 1.1).toFixed(3)) },
      ].sort((a, b) => Number(a.at) - Number(b.at));
    } else {
      return;
    }
    edit({
      label: `${node.id} ノート編集 (${noteName})`,
      node: node.id,
      apply: (text) => setNodeValue(text, node.id, "notes", nextNotes),
    });
  };

  const PAD_L = 8;
  const PAD_T = 6;
  const PLOT_W = W - 16;
  const PLOT_H = H - 12;
  const cellW = PLOT_W / PIANO_COLS;
  const cellH = PLOT_H / PIANO_NOTES.length;

  return (
    <div className="se-curve-box" data-testid="note-seq-editor">
      <div className="se-curve-box__head">
        <span>ジングル / アルペジオ (C5–C6)</span>
        <span className="se-caption se-mono">{`${parsedNotes.length} 音`}</span>
      </div>
      <div className="se-mseg-presets">
        {NOTE_SEQ_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={!editable}
            className="se-palette-chip"
            data-testid={`note-preset-${preset.id}`}
            onClick={() =>
              edit({
                label: `${node.id} ジングルプリセット (${preset.label})`,
                node: node.id,
                apply: (text) =>
                  setNodeValue(
                    text,
                    node.id,
                    "notes",
                    preset.notes.map((n) => ({ at: n.at, freq: n.freq, dur: n.dur })),
                  ),
              })
            }
          >
            {preset.label}
          </button>
        ))}
      </div>
      <svg
        className="se-curve-svg"
        viewBox={`0 0 ${W} ${H}`}
        style={{ cursor: editable ? "pointer" : "default" }}
        onClick={(e) => {
          if (!editable) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const sx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * W;
          const sy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * H;
          const col = Math.max(0, Math.min(PIANO_COLS - 1, Math.floor((sx - PAD_L) / cellW)));
          const rowFromTop = Math.max(0, Math.min(PIANO_NOTES.length - 1, Math.floor((sy - PAD_T) / cellH)));
          const rowFromBottom = PIANO_NOTES.length - 1 - rowFromTop;
          handleToggleCell(col, rowFromBottom);
        }}
      >
        <title>{`ミニピアノロール（クリックで音符の追加・削除、現在 ${parsedNotes.length} 音）`}</title>
        <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill="#080d17" rx={3} />
        {Array.from({ length: PIANO_COLS + 1 }, (_, c) => (
          <line
            key={`c-${c}`}
            x1={PAD_L + c * cellW}
            y1={PAD_T}
            x2={PAD_L + c * cellW}
            y2={PAD_T + PLOT_H}
            stroke="rgba(148,163,184,0.14)"
            strokeWidth={1}
          />
        ))}
        {PIANO_NOTES.map((name, r) => {
          const y = PAD_T + (PIANO_NOTES.length - 1 - r) * cellH;
          const isBlack = name.includes("#");
          return (
            <rect
              key={`r-${name}`}
              x={PAD_L}
              y={y}
              width={PLOT_W}
              height={cellH}
              fill={isBlack ? "rgba(15,23,42,0.42)" : "transparent"}
              stroke="rgba(148,163,184,0.08)"
              strokeWidth={0.5}
            />
          );
        })}
        {parsedNotes.map((n, idx) => {
          const row = hzToRowIndex(n.freqHz);
          const x = PAD_L + Math.max(0, Math.min(0.96, n.at / spanSec)) * PLOT_W;
          const w = Math.max(cellW * 0.72, Math.min(PLOT_W - (x - PAD_L), (n.dur / spanSec) * PLOT_W));
          const y = PAD_T + (PIANO_NOTES.length - 1 - row) * cellH + 1;
          return (
            <rect
              key={`n-${idx}`}
              x={x}
              y={y}
              width={w}
              height={Math.max(4, cellH - 2)}
              rx={2}
              fill="#38bdf8"
              stroke="#e0f2fe"
              strokeWidth={0.8}
            />
          );
        })}
      </svg>
    </div>
  );
}

// ---- 12. FFT 重畳インタラクティブ・ドラッグ EQ ビジュアライザ（filter.eq3 / filter.biquad 用・A3） ----

const EQ_MIN_F = 30;
const EQ_MAX_F = 16000;
const EQ_LOG_MIN = Math.log(EQ_MIN_F);
const EQ_LOG_MAX = Math.log(EQ_MAX_F);

function biquadMagDbAt(
  mode: string,
  f0: number,
  q: number,
  gainDb: number,
  freqHz: number,
  sr = 48000,
): number {
  const safeF0 = Math.max(20, Math.min(sr * 0.45, f0));
  const safeQ = Math.max(0.15, Math.min(20, q));
  const w0 = (2 * Math.PI * safeF0) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * safeQ);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (mode === "lowpass") {
    b0 = (1 - cosW0) / 2;
    b1 = 1 - cosW0;
    b2 = b0;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (mode === "highpass") {
    b0 = (1 + cosW0) / 2;
    b1 = -(1 + cosW0);
    b2 = b0;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (mode === "bandpass") {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (mode === "notch") {
    b0 = 1;
    b1 = -2 * cosW0;
    b2 = 1;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (mode === "peak") {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (mode === "lowshelf") {
    const s = 2 * Math.sqrt(A) * (sinW0 / 2) * Math.sqrt(2);
    b0 = A * (A + 1 - (A - 1) * cosW0 + s);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - s);
    a0 = A + 1 + (A - 1) * cosW0 + s;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - s;
  } else if (mode === "highshelf") {
    const s = 2 * Math.sqrt(A) * (sinW0 / 2) * Math.sqrt(2);
    b0 = A * (A + 1 + (A - 1) * cosW0 + s);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - s);
    a0 = A + 1 - (A - 1) * cosW0 + s;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - s;
  }

  const w = (2 * Math.PI * freqHz) / sr;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const c2w = Math.cos(2 * w);
  const s2w = Math.sin(2 * w);

  const numRe = b0 + b1 * cw + b2 * c2w;
  const numIm = -(b1 * sw + b2 * s2w);
  const denRe = a0 + a1 * cw + a2 * c2w;
  const denIm = -(a1 * sw + a2 * s2w);

  const mag2 = (numRe * numRe + numIm * numIm) / Math.max(1e-18, denRe * denRe + denIm * denIm);
  return Math.max(-24, Math.min(24, 10 * Math.log10(Math.max(1e-12, mag2))));
}

interface EqBandDrag {
  band: "low" | "mid" | "high" | "main";
  freq: number;
  val: number;
}

export function InteractiveEqVisualizer({
  node,
  nodeBuffer = null,
}: {
  node: NodeView;
  nodeBuffer?: StereoBuffer | null;
}): ReactNode {
  const { engine } = useEditor();
  const { editable, edit, preview } = useSession();
  const snap = useAudioSnapshot();
  const svgRef = useRef<SVGSVGElement>(null);

  const isEq3 = node.type === "filter.eq3";
  const bMode = isEq3 ? "eq3" : strOr(node.raw.mode, "lowpass");
  const slope24 = !isEq3 && strOr(node.raw.slope, "12") === "24";
  const hasGainMode = bMode === "peak" || bMode === "lowshelf" || bMode === "highshelf";

  const lowFreqBase = extractBaseNum(node.raw.lowFreq, 160);
  const lowGainBase = extractBaseNum(node.raw.lowGain, 0);
  const midFreqBase = extractBaseNum(node.raw.midFreq, 1200);
  const midGainBase = extractBaseNum(node.raw.midGain, 0);
  const midQBase = extractBaseNum(node.raw.midQ, 1.0);
  const highFreqBase = extractBaseNum(node.raw.highFreq, 4500);
  const highGainBase = extractBaseNum(node.raw.highGain, 0);

  const mainFreqBase = extractBaseNum(node.raw.freq, 1200);
  const mainQBase = extractBaseNum(node.raw.q, 0.707);
  const mainGainBase = extractBaseNum(node.raw.gainDb, 0);

  const [drag, setDrag] = useState<EqBandDrag | null>(null);

  const lowFreq = drag?.band === "low" ? drag.freq : lowFreqBase;
  const lowGain = drag?.band === "low" ? drag.val : lowGainBase;
  const midFreq = drag?.band === "mid" ? drag.freq : midFreqBase;
  const midGain = drag?.band === "mid" ? drag.val : midGainBase;
  const highFreq = drag?.band === "high" ? drag.freq : highFreqBase;
  const highGain = drag?.band === "high" ? drag.val : highGainBase;

  const mainFreq = drag?.band === "main" ? drag.freq : mainFreqBase;
  const mainGain = drag?.band === "main" && hasGainMode ? drag.val : mainGainBase;
  const mainQ = drag?.band === "main" && !hasGainMode ? drag.val : mainQBase;

  const padL = 8;
  const padR = 8;
  const padT = 8;
  const padB = 14;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOfHz = (hz: number): number =>
    padL + Math.max(0, Math.min(1, (Math.log(Math.max(EQ_MIN_F, hz)) - EQ_LOG_MIN) / (EQ_LOG_MAX - EQ_LOG_MIN))) * plotW;
  const hzOfX = (x: number): number => {
    const frac = Math.max(0, Math.min(1, (x - padL) / plotW));
    return Math.exp(EQ_LOG_MIN + frac * (EQ_LOG_MAX - EQ_LOG_MIN));
  };
  const yOfDb = (db: number): number => padT + ((18 - Math.max(-18, Math.min(18, db))) / 36) * plotH;
  const dbOfY = (y: number): number => Math.max(-18, Math.min(18, 18 - ((y - padT) / plotH) * 36));
  const yOfQ = (q: number): number => {
    const norm = Math.max(0, Math.min(1, (Math.log(Math.max(0.2, q)) - Math.log(0.2)) / (Math.log(12) - Math.log(0.2))));
    return padT + (1 - norm) * plotH;
  };
  const qOfY = (y: number): number => {
    const norm = 1 - Math.max(0, Math.min(1, (y - padT) / plotH));
    return Number(Math.exp(Math.log(0.2) + norm * (Math.log(12) - Math.log(0.2))).toFixed(2));
  };

  // 背景ライブ FFT パス（nodeBuffer または全体出力バッファから 1024-pt 平均）
  const fftPath = useMemo(() => {
    const bundle = engine.getCurrent();
    const buf = nodeBuffer ?? bundle?.output.buffer ?? null;
    if (!buf || buf.length < 32) return "";
    const sr = bundle?.graph.audio.sampleRate ?? 48000;
    const fftSize = 1024;
    const half = fftSize >> 1;
    const acc = new Float64Array(half + 1);
    const mono = new Float64Array(buf.length);
    for (let i = 0; i < buf.length; i++) mono[i] = (buf.left[i]! + buf.right[i]!) * 0.5;
    const win = new Float64Array(fftSize);
    for (let k = 0; k < fftSize; k++) win[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / fftSize));
    const frames = 4;
    for (let f = 0; f < frames; f++) {
      const center = Math.floor(((f + 0.5) / frames) * mono.length);
      const mag = computeMagnitudeSpectrum(mono, center, fftSize, win);
      for (let k = 0; k <= half; k++) acc[k] = acc[k]! + (mag[k] ?? 0);
    }
    const pts: string[] = [];
    for (let k = 1; k <= half; k++) {
      const hz = (k * sr) / fftSize;
      if (hz < EQ_MIN_F || hz > EQ_MAX_F) continue;
      const db = Math.max(-72, Math.min(0, 20 * Math.log10(Math.max(1e-6, acc[k]! / frames))));
      const x = xOfHz(hz);
      const y = padT + ((0 - db) / 72) * plotH;
      pts.push(`${pts.length === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    if (pts.length === 0) return "";
    return `${pts.join(" ")} L${(padL + plotW).toFixed(1)},${(padT + plotH).toFixed(1)} L${padL.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeBuffer, engine, snap.version]);

  // 合成 EQ カーブ
  const curvePath = useMemo(() => {
    const steps = 88;
    const pts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const hz = Math.exp(EQ_LOG_MIN + u * (EQ_LOG_MAX - EQ_LOG_MIN));
      let db = 0;
      if (isEq3) {
        db += biquadMagDbAt("lowshelf", lowFreq, 0.707, lowGain, hz);
        db += biquadMagDbAt("peak", midFreq, midQBase, midGain, hz);
        db += biquadMagDbAt("highshelf", highFreq, 0.707, highGain, hz);
      } else {
        db = biquadMagDbAt(bMode, mainFreq, mainQ, mainGain, hz) * (slope24 ? 2 : 1);
      }
      const x = xOfHz(hz);
      const y = yOfDb(db);
      pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(" ");
  }, [isEq3, lowFreq, lowGain, midFreq, midGain, midQBase, highFreq, highGain, bMode, mainFreq, mainQ, mainGain, slope24]);

  const startHandleDrag = (e: ReactPointerEvent<SVGCircleElement>, band: EqBandDrag["band"]): void => {
    if (!editable || e.button !== 0 || !svgRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = svgRef.current.getBoundingClientRect();

    const clampFreq = (f: number): number => {
      const lo = band === "low" ? 40 : band === "mid" ? 200 : band === "high" ? 1500 : 40;
      const hi = band === "low" ? 600 : band === "mid" ? 6000 : band === "high" ? 14000 : 16000;
      return Math.round(Math.max(lo, Math.min(hi, f)));
    };

    const applyBand = (text: string, f: number, v: number): string => {
      if (band === "low") {
        let cur = setNodeValue(text, node.id, "lowFreq", f);
        cur = setNodeValue(cur, node.id, "lowGain", v);
        return cur;
      }
      if (band === "mid") {
        let cur = setNodeValue(text, node.id, "midFreq", f);
        cur = setNodeValue(cur, node.id, "midGain", v);
        return cur;
      }
      if (band === "high") {
        let cur = setNodeValue(text, node.id, "highFreq", f);
        cur = setNodeValue(cur, node.id, "highGain", v);
        return cur;
      }
      let cur = setNodeValue(text, node.id, "freq", f);
      cur = setNodeValue(cur, node.id, hasGainMode ? "gainDb" : "q", v);
      return cur;
    };

    const calc = (clientX: number, clientY: number): { freq: number; val: number } => {
      const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * W;
      const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * H;
      const freq = clampFreq(hzOfX(sx));
      const val = band === "main" && !hasGainMode ? qOfY(sy) : Number(dbOfY(sy).toFixed(1));
      return { freq, val };
    };

    let latest = calc(e.clientX, e.clientY);
    setDrag({ band, ...latest });

    const onMove = (ev: PointerEvent): void => {
      latest = calc(ev.clientX, ev.clientY);
      setDrag({ band, ...latest });
      preview({
        label: `${node.id} EQ カーブ調整`,
        node: node.id,
        apply: (text) => applyBand(text, latest.freq, latest.val),
      });
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDrag(null);
      preview(null);
      edit({
        label: `${node.id} EQ カーブ調整`,
        node: node.id,
        apply: (text) => applyBand(text, latest.freq, latest.val),
      });
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleWheelQ = (e: ReactWheelEvent<SVGCircleElement>, key: "midQ" | "q", curQ: number): void => {
    if (!editable) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextQ = Number(Math.max(0.25, Math.min(12, curQ * factor)).toFixed(2));
    edit({
      label: `${node.id}.${key} の変更`,
      node: node.id,
      mergeKey: `node:${node.id}:${key}`,
      apply: (text) => setNodeValue(text, node.id, key, nextQ),
    });
  };

  const zeroY = yOfDb(0);

  return (
    <div className="se-curve-box" data-testid="interactive-eq-visualizer">
      <div className="se-curve-box__head">
        <span>{isEq3 ? "インタラクティブ 3-Band EQ" : `FFT ドラッグフィルタ (${bMode})`}</span>
        <span className="se-caption se-mono">
          {isEq3
            ? `L:${lowGain >= 0 ? "+" : ""}${lowGain.toFixed(1)} M:${midGain >= 0 ? "+" : ""}${midGain.toFixed(1)} H:${highGain >= 0 ? "+" : ""}${highGain.toFixed(1)}dB`
            : `${Math.round(mainFreq)}Hz · Q=${mainQ.toFixed(2)}${hasGainMode ? ` · ${mainGain >= 0 ? "+" : ""}${mainGain.toFixed(1)}dB` : ""}`}
        </span>
      </div>

      <svg ref={svgRef} className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <title>FFT 上のバンドハンドルをドラッグで周波数・ゲイン直感調整（ホイールで Q 変更）</title>
        <rect x={padL} y={padT} width={plotW} height={plotH} fill="#080d17" rx={3} />
        {[100, 500, 1000, 4000, 10000].map((hz) => {
          const x = xOfHz(hz);
          return (
            <g key={hz}>
              <line x1={x} y1={padT} x2={x} y2={padT + plotH} stroke="rgba(148,163,184,0.12)" strokeWidth={1} />
              <text x={x} y={H - 3} textAnchor="middle" className="se-curve-lbl">
                {hz >= 1000 ? `${hz / 1000}k` : String(hz)}
              </text>
            </g>
          );
        })}
        <line x1={padL} y1={zeroY} x2={padL + plotW} y2={zeroY} stroke="rgba(148,163,184,0.28)" strokeDasharray="3,3" strokeWidth={1} />

        {/* 背景ライブ FFT スペクトラム */}
        {fftPath && <path d={fftPath} fill="rgba(56, 189, 248, 0.16)" stroke="rgba(56, 189, 248, 0.38)" strokeWidth={0.9} />}

        {/* EQ 応答曲線 */}
        <path d={curvePath} fill="none" stroke="#fbbf24" strokeWidth={2} />

        {/* ドラッグ可能ハンドル */}
        {isEq3 ? (
          <>
            <circle
              cx={xOfHz(lowFreq)}
              cy={yOfDb(lowGain)}
              r={5.5}
              className="se-curve-handle"
              data-testid="eq-handle-low"
              fill="#60a5fa"
              stroke="#080d17"
              strokeWidth={1.5}
              onPointerDown={(e) => startHandleDrag(e, "low")}
            >
              <title>{`LOW: ${Math.round(lowFreq)}Hz / ${lowGain.toFixed(1)}dB`}</title>
            </circle>
            <circle
              cx={xOfHz(midFreq)}
              cy={yOfDb(midGain)}
              r={6}
              className="se-curve-handle"
              data-testid="eq-handle-mid"
              fill="#fbbf24"
              stroke="#080d17"
              strokeWidth={1.5}
              onPointerDown={(e) => startHandleDrag(e, "mid")}
              onWheel={(e) => handleWheelQ(e, "midQ", midQBase)}
            >
              <title>{`MID: ${Math.round(midFreq)}Hz / ${midGain.toFixed(1)}dB / Q=${midQBase.toFixed(2)}（ホイールで Q）`}</title>
            </circle>
            <circle
              cx={xOfHz(highFreq)}
              cy={yOfDb(highGain)}
              r={5.5}
              className="se-curve-handle"
              data-testid="eq-handle-high"
              fill="#f472b6"
              stroke="#080d17"
              strokeWidth={1.5}
              onPointerDown={(e) => startHandleDrag(e, "high")}
            >
              <title>{`HIGH: ${Math.round(highFreq)}Hz / ${highGain.toFixed(1)}dB`}</title>
            </circle>
          </>
        ) : (
          <circle
            cx={xOfHz(mainFreq)}
            cy={hasGainMode ? yOfDb(mainGain) : yOfQ(mainQ)}
            r={6}
            className="se-curve-handle"
            data-testid="eq-handle-main"
            fill="#fbbf24"
            stroke="#080d17"
            strokeWidth={1.5}
            onPointerDown={(e) => startHandleDrag(e, "main")}
            onWheel={(e) => handleWheelQ(e, "q", mainQ)}
          >
            <title>{`${bMode}: ${Math.round(mainFreq)}Hz / Q=${mainQ.toFixed(2)}`}</title>
          </circle>
        )}
      </svg>
    </div>
  );
}

// ---- 13. サブハーモニック＆ブラーム OLED ビジュアライザ（osc.subharmonic 用・D11） -------------

const SUBH_MODE_LABELS: Readonly<Record<SubharmonicMode, string>> = {
  braaam: "Braaam",
  trautonium: "Traut",
  sub_organ: "Organ",
  mecha_hum: "Mecha",
  abyss_drop: "Abyss",
};

export function SubharmonicVisualizer({ node }: { node: NodeView }): ReactNode {
  const { editable, edit } = useSession();

  const rawMode = strOr(node.raw.mode, "braaam");
  const mode: SubharmonicMode = (SUBHARMONIC_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as SubharmonicMode)
    : "braaam";
  const freq = extractBaseNum(node.raw.freq, 165);
  const subMix = extractBaseNum(node.raw.subMix, 0.72);
  const brass = extractBaseNum(node.raw.brass, 0.62);
  const drive = extractBaseNum(node.raw.drive, 0.35);

  const previewData = useMemo(
    () => sampleSubharmonicPreview(mode, freq, subMix, brass, drive),
    [mode, freq, subMix, brass, drive],
  );

  const wavePath = useMemo(() => {
    const padX = 112;
    const drawW = W - padX - 8;
    const cy = H * 0.52;
    const amp = H * 0.34;
    const pts: string[] = [];
    for (let i = 0; i < previewData.wave.length; i++) {
      const x = padX + (i / Math.max(1, previewData.wave.length - 1)) * drawW;
      const y = cy - previewData.wave[i]! * amp;
      pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(" ");
  }, [previewData.wave]);

  return (
    <div className="se-curve-box" data-testid="subharmonic-visualizer">
      <div className="se-curve-box__head">
        <span>Subharmonic 重低音列</span>
        <span className="se-caption se-mono">{`${Math.round(freq)}Hz → ${Math.round(freq / 6)}Hz`}</span>
      </div>

      <div className="se-mseg-presets">
        {SUBHARMONIC_MODES.map((m) => (
          <button
            key={m}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${mode === m ? "is-active" : ""}`}
            data-testid={`subh-mode-${m}`}
            onClick={() =>
              edit({
                label: `${node.id}.mode を ${m} に変更`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, "mode", m),
              })
            }
          >
            {SUBH_MODE_LABELS[m]}
          </button>
        ))}
      </div>

      <svg className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <title>{`サブハーモニック分数倍音列 f/1..f/6 (${mode})`}</title>
        <rect x={0} y={0} width={W} height={H} fill="#080d17" rx={3} />
        {/* 左半分：f/1..f/6 バーグラフ */}
        {previewData.ratios.map((r, idx) => {
          const x = 8 + idx * 16;
          const barH = Math.max(4, r.amp * (H - 34));
          const y = H - 16 - barH;
          const color = idx === 0 ? "#f472b6" : idx === 1 ? "#fbbf24" : "#a78bfa";
          return (
            <g key={r.div}>
              <rect x={x} y={y} width={11} height={barH} rx={2} fill={color} opacity={0.85} />
              <text x={x + 5.5} y={H - 4} textAnchor="middle" className="se-curve-lbl">
                {`/${r.div}`}
              </text>
            </g>
          );
        })}
        <line x1={106} y1={8} x2={106} y2={H - 8} stroke="rgba(148,163,184,0.18)" strokeWidth={1} />
        {/* 右半分：合成ブラーム波形 */}
        <line x1={112} y1={H * 0.52} x2={W - 8} y2={H * 0.52} stroke="rgba(148,163,184,0.16)" strokeWidth={1} />
        <path d={wavePath} fill="none" stroke="#f472b6" strokeWidth={1.8} />
      </svg>
    </div>
  );
}

// ---- 14. マイクロスタッター発音スケジュール OLED ビジュアライザ（time.stutter 用・D12） ---------

const STUTTER_MODE_LABELS: Readonly<Record<StutterMode, string>> = {
  accel: "Accel",
  decel: "Decel",
  gate_chop: "Gate",
  reverse_burst: "Rev",
  pitch_climb: "Climb",
  cyber_freeze: "Freeze",
};

export function StutterVisualizer({ node, duration = 0.8 }: { node: NodeView; duration?: number }): ReactNode {
  const { editable, edit } = useSession();

  const rawMode = strOr(node.raw.mode, "accel");
  const mode: StutterMode = (STUTTER_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as StutterMode)
    : "accel";
  const rate = extractBaseNum(node.raw.rate, 12);
  const accel = extractBaseNum(node.raw.accel, 0.45);
  const pitchStep = extractBaseNum(node.raw.pitchStep, 0);
  const reverseProb = extractBaseNum(node.raw.reverseProb, 0.25);
  const decay = extractBaseNum(node.raw.decay, 0.2);
  const seed = numOr(node.raw.seed, 17);

  const slices = useMemo(
    () => buildStutterSchedule(duration, mode, rate, accel, pitchStep, reverseProb, decay, seed),
    [duration, mode, rate, accel, pitchStep, reverseProb, decay, seed],
  );

  const padX = 8;
  const drawW = W - padX * 2;
  const midY = H * 0.52;

  return (
    <div className="se-curve-box" data-testid="stutter-visualizer">
      <div className="se-curve-box__head">
        <span>マイクロスタッター列</span>
        <span className="se-caption se-mono">{`${slices.length} スライス · ${rate.toFixed(0)}Hz`}</span>
      </div>

      <div className="se-mseg-presets">
        {STUTTER_MODES.map((m) => (
          <button
            key={m}
            type="button"
            disabled={!editable}
            className={`se-palette-chip ${mode === m ? "is-active" : ""}`}
            data-testid={`stutter-mode-${m}`}
            onClick={() =>
              edit({
                label: `${node.id}.mode を ${m} に変更`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, "mode", m),
              })
            }
          >
            {STUTTER_MODE_LABELS[m]}
          </button>
        ))}
      </div>

      <svg className="se-curve-svg" viewBox={`0 0 ${W} ${H}`}>
        <title>{`スタッター発音スケジュール (${mode}, ${slices.length} スライス、アンバー=逆再生)`}</title>
        <rect x={0} y={0} width={W} height={H} fill="#080d17" rx={3} />
        <line x1={padX} y1={midY} x2={W - padX} y2={midY} stroke="rgba(148,163,184,0.2)" strokeWidth={1} />
        {slices.map((ev, idx) => {
          const x = padX + ev.startNorm * drawW;
          const w = Math.max(2, ev.durNorm * drawW - 1.5);
          const barH = Math.max(10, ev.amp * (H * 0.44));
          const pitchOff = Math.max(-22, Math.min(22, (ev.pitchSemi / 24) * 22));
          const y = Math.max(6, Math.min(H - 14 - barH, midY - barH * 0.5 - pitchOff));
          const fill = ev.reversed ? "rgba(245, 158, 11, 0.78)" : "rgba(56, 189, 248, 0.72)";
          const stroke = ev.reversed ? "#fde68a" : "#bae6fd";
          return (
            <rect
              key={idx}
              x={x}
              y={y}
              width={w}
              height={barH}
              rx={1.5}
              fill={fill}
              stroke={stroke}
              strokeWidth={0.6}
            />
          );
        })}
        <text x={padX} y={H - 4} className="se-curve-lbl">
          青=正再生 / 橙=逆再生（縦位置=ピッチ段差）
        </text>
      </svg>
    </div>
  );
}
