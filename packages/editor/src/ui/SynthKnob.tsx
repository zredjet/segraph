// ハードウェア質感 CNC ロータリーノブ（Nano Banana 3 金属ダイヤル＋LED アーク＋Serum 流変調リング直ドラッグ＋Macro/Mod D&D＋右クリックメニュー）。

import {
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { Select } from "../aizome/components";
import type { NodeView } from "../model/graph";
import type { ModRouteDraft, ParsedModParam } from "../model/mod";

export const MOD_DRAG_MIME = "application/x-segraph-mod";
export const MACRO_DRAG_MIME = "application/x-segraph-macro";

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const toRad = (d: number): number => ((d - 90) * Math.PI) / 180;
  const x1 = cx + r * Math.cos(toRad(startDeg));
  const y1 = cy + r * Math.sin(toRad(startDeg));
  const x2 = cx + r * Math.cos(toRad(endDeg));
  const y2 = cy + r * Math.sin(toRad(endDeg));
  const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg >= startDeg ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} ${sweep} ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function formatKnobValue(v: number, unit: string | undefined, isInt: boolean, max: number): string {
  if (!Number.isFinite(v)) return "—";
  const u = unit ?? "";
  if (isInt) return `${Math.round(v)}${u}`;
  const abs = Math.abs(v);
  if (abs >= 100) return `${Math.round(v)}${u}`;
  if (abs > 0 && abs < 0.1) return `${Number(v.toFixed(3))}${u}`;
  const digits = max <= 2.5 || abs < 1 ? 2 : 1;
  return `${Number(v.toFixed(digits))}${u}`;
}

export interface SynthKnobProps {
  label: string;
  title?: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  unit?: string;
  isInt?: boolean;
  isExp?: boolean;
  disabled?: boolean;
  size?: number;
  variant?: "standard" | "macro";
  accent?: string;
  /** 静的数値以外の式 / tween / keys の場合に表示するバッジ名 */
  nonStaticKind?: string | null;
  /** すでに $macro に連動している場合の参照マクロ名 */
  macroBoundName?: string | null;
  modParsed?: ParsedModParam | null;
  canBindMod?: boolean;
  armedModId?: string | null;
  armedMacroName?: string | null;
  auxCandidates?: readonly NodeView[];
  macroCandidates?: readonly string[];
  testId?: string;
  onChange: (nextVal: number, merge?: boolean) => void;
  onCommit?: () => void;
  onReset?: () => void;
  onBindModSource?: (modId: string) => void;
  onBindMacro?: (macroName: string) => void;
  onExposeMacro?: () => void;
  onOpenAllParams?: () => void;
  onUpdateModRoute?: (routeIdx: number, patch: Partial<ModRouteDraft> | null, merge?: boolean) => void;
}

export function SynthKnob({
  label,
  title,
  value,
  defaultValue,
  min,
  max,
  unit,
  isInt = false,
  isExp = false,
  disabled = false,
  size = 44,
  variant = "standard",
  accent = "#38bdf8",
  nonStaticKind = null,
  macroBoundName = null,
  modParsed = null,
  canBindMod = false,
  armedModId = null,
  armedMacroName = null,
  auxCandidates = [],
  macroCandidates = [],
  testId,
  onChange,
  onCommit,
  onReset,
  onBindModSource,
  onBindMacro,
  onExposeMacro,
  onOpenAllParams,
  onUpdateModRoute,
}: SynthKnobProps): ReactNode {
  const [dropHot, setDropHot] = useState<"none" | "mod" | "macro">("none");
  const [popOpen, setPopOpen] = useState(false);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [editingNum, setEditingNum] = useState(false);
  const [numDraft, setNumDraft] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 1;
  const useLog = isExp && !isInt && safeMin > 0 && safeMax > safeMin;

  const toNorm = (v: number): number => {
    const c = Math.max(safeMin, Math.min(safeMax, Number.isFinite(v) ? v : defaultValue));
    if (!useLog) return (c - safeMin) / Math.max(1e-9, safeMax - safeMin);
    return (Math.log(c) - Math.log(safeMin)) / Math.max(1e-9, Math.log(safeMax) - Math.log(safeMin));
  };

  const fromNorm = (n: number): number => {
    const c = Math.max(0, Math.min(1, n));
    if (isInt) return Math.round(safeMin + c * (safeMax - safeMin));
    if (!useLog) return Number((safeMin + c * (safeMax - safeMin)).toFixed(4));
    const v = Math.exp(Math.log(safeMin) + c * (Math.log(safeMax) - Math.log(safeMin)));
    return Math.abs(v) >= 100 ? Math.round(v) : Number(v.toFixed(3));
  };

  useEffect(() => {
    if (!popOpen && !ctxOpen) return;
    const onDocDown = (ev: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setPopOpen(false);
        setCtxOpen(false);
      }
    };
    window.addEventListener("mousedown", onDocDown);
    return () => window.removeEventListener("mousedown", onDocDown);
  }, [popOpen, ctxOpen]);

  useEffect(() => {
    if (!modParsed || modParsed.routes.length === 0) {
      setPopOpen(false);
    }
  }, [modParsed]);

  const norm = toNorm(value);
  const startDeg = -135;
  const endDeg = 135;
  const curDeg = startDeg + norm * 270;
  const cx = size / 2;
  const cy = size / 2;
  const ringR = size * 0.44;
  const dialPx = Math.round(size * (variant === "macro" ? 0.74 : 0.72));
  const imgSrc = variant === "macro" ? "/synth-macro-knob.png" : "/synth-knob-cap.png";

  // Serum 風外周変調レンジアークを計算
  const modArcSpan = ((): { aDeg: number; bDeg: number } | null => {
    if (!modParsed || modParsed.routes.length === 0) return null;
    let loV = value;
    let hiV = value;
    for (const r of modParsed.routes) {
      if (r.curve === "exp" && value > 0) {
        const a = r.bipolar ? value * Math.pow(2, -Math.abs(r.amount)) : value;
        const b = value * Math.pow(2, r.amount);
        loV = Math.min(loV, a, b);
        hiV = Math.max(hiV, a, b);
      } else {
        const a = r.bipolar ? value - Math.abs(r.amount) : value;
        const b = value + r.amount;
        loV = Math.min(loV, a, b);
        hiV = Math.max(hiV, a, b);
      }
    }
    const loN = toNorm(loV);
    const hiN = toNorm(hiV);
    const aDeg = startDeg + Math.min(loN, hiN) * 270;
    const bDeg = startDeg + Math.max(loN, hiN) * 270;
    return Math.abs(bDeg - aDeg) > 1 ? { aDeg, bDeg } : null;
  })();

  const isArmedModTarget = !disabled && canBindMod && armedModId !== null && Boolean(onBindModSource);
  const isArmedMacroTarget = !disabled && canBindMod && armedMacroName !== null && Boolean(onBindMacro);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (disabled || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-knob-ignore]")) return;

    if (isArmedMacroTarget && armedMacroName && onBindMacro) {
      e.preventDefault();
      onBindMacro(armedMacroName);
      onCommit?.();
      return;
    }

    if (isArmedModTarget && armedModId && onBindModSource) {
      e.preventDefault();
      onBindModSource(armedModId);
      onCommit?.();
      return;
    }

    if (nonStaticKind) return;
    e.preventDefault();
    setPopOpen(false);
    setCtxOpen(false);
    const startY = e.clientY;
    const startNorm = norm;
    let moved = false;

    const onMove = (ev: PointerEvent): void => {
      const dy = startY - ev.clientY;
      if (Math.abs(dy) >= 1) moved = true;
      const mult = ev.shiftKey ? 0.25 : 1;
      const nextNorm = Math.max(0, Math.min(1, startNorm + (dy / 115) * mult));
      const nextVal = fromNorm(nextNorm);
      onChange(nextVal, true);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (moved) onCommit?.();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** アンバー変調ドットの上下ドラッグで先頭ルートの変調量を直接編集（クリック時はポップオーバー開閉）。 */
  const handleModDotPointerDown = (e: ReactPointerEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    if (disabled || e.button !== 0 || !modParsed || modParsed.routes.length === 0 || !onUpdateModRoute) return;
    e.preventDefault();
    const route = modParsed.routes[0]!;
    const span = route.curve === "exp" ? 4 : Math.max(0.5, safeMax - safeMin);
    const startY = e.clientY;
    const initAmt = route.amount;
    let dragged = false;

    const onMove = (ev: PointerEvent): void => {
      const dy = startY - ev.clientY;
      if (!dragged && Math.abs(dy) < 3) return;
      dragged = true;
      const mult = ev.shiftKey ? 0.25 : 1;
      const nextAmt = Math.max(-span, Math.min(span, initAmt + (dy / 100) * span * mult));
      onUpdateModRoute(0, { amount: Number(nextAmt.toFixed(3)) }, true);
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (dragged) {
        onCommit?.();
      } else {
        setCtxOpen(false);
        setPopOpen((v) => !v);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleDoubleClick = (e: ReactPointerEvent<HTMLDivElement> | ReactMouseEvent<HTMLDivElement>): void => {
    if (disabled || nonStaticKind) return;
    if ((e.target as HTMLElement).closest("[data-knob-ignore]")) return;
    e.preventDefault();
    if (onReset) onReset();
    else onChange(defaultValue, false);
    onCommit?.();
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (disabled) return;
    if ((e.target as HTMLElement).closest("[data-knob-ignore]")) return;
    e.preventDefault();
    setPopOpen(false);
    setCtxOpen((v) => !v);
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>): void => {
    if (disabled || nonStaticKind) return;
    if (!e.altKey && !e.shiftKey) return;
    e.preventDefault();
    const stepNorm = e.shiftKey ? 0.01 : 0.04;
    const dir = e.deltaY < 0 ? 1 : -1;
    onChange(fromNorm(norm + dir * stepNorm), true);
  };

  const handleDragOver = (e: ReactDragEvent<HTMLDivElement>): void => {
    if (disabled || !canBindMod) return;
    const types = Array.from(e.dataTransfer.types);
    const isMacro = types.includes(MACRO_DRAG_MIME);
    const isMod = types.includes(MOD_DRAG_MIME) || types.includes("text/plain");
    if (isMacro && onBindMacro) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "link";
      if (dropHot !== "macro") setDropHot("macro");
    } else if (isMod && onBindModSource) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "link";
      if (dropHot !== "mod") setDropHot("mod");
    }
  };

  const handleDragLeave = (): void => {
    if (dropHot !== "none") setDropHot("none");
  };

  const handleDrop = (e: ReactDragEvent<HTMLDivElement>): void => {
    setDropHot("none");
    if (disabled || !canBindMod) return;
    e.preventDefault();
    const macroName = e.dataTransfer.getData(MACRO_DRAG_MIME);
    if (macroName && onBindMacro) {
      onBindMacro(macroName);
      onCommit?.();
      return;
    }
    const modId = e.dataTransfer.getData(MOD_DRAG_MIME) || e.dataTransfer.getData("text/plain");
    if (modId && onBindModSource) {
      onBindModSource(modId);
      onCommit?.();
    }
  };

  const commitNumEdit = (): void => {
    setEditingNum(false);
    const parsed = Number(numDraft.trim());
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(safeMin, Math.min(safeMax, isInt ? Math.round(parsed) : parsed));
    onChange(clamped, false);
    onCommit?.();
  };

  const modCount = modParsed?.routes.length ?? 0;

  return (
    <div
      ref={rootRef}
      className={`se-hw-knob ${disabled ? "is-disabled" : ""} ${dropHot === "mod" ? "is-drop-hot" : ""} ${dropHot === "macro" ? "is-drop-macro" : ""} ${isArmedModTarget ? "is-armed-target" : ""} ${isArmedMacroTarget ? "is-armed-macro" : ""}`}
      data-testid={testId}
      title={
        isArmedMacroTarget
          ? `クリックでマクロ $${armedMacroName} を ${label} へ割当`
          : isArmedModTarget
            ? `クリックで ~${armedModId} を ${label} へ割当`
            : `${title ?? label}（上下ドラッグ調整 / Shift 微調整 / ダブルクリック初期化 / 右クリックメニュー）`
      }
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      onWheel={handleWheel}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="se-hw-knob__dial" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="se-hw-knob__svg" aria-hidden>
          <path d={arcPath(cx, cy, ringR, startDeg, endDeg)} fill="none" stroke="#080b11" strokeWidth={4} strokeLinecap="round" />
          <path d={arcPath(cx, cy, ringR, startDeg, endDeg)} fill="none" stroke="rgba(148,163,184,0.22)" strokeWidth={2.3} strokeLinecap="round" />
          {!nonStaticKind && norm > 0.005 && (
            <path
              d={arcPath(cx, cy, ringR, startDeg, curDeg)}
              fill="none"
              stroke={accent}
              strokeWidth={2.7}
              strokeLinecap="round"
              style={{ filter: `drop-shadow(0 0 3px ${accent})` }}
            />
          )}
          {modArcSpan && (
            <path
              d={arcPath(cx, cy, ringR + 2.8, modArcSpan.aDeg, modArcSpan.bDeg)}
              fill="none"
              stroke="#f59e0b"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          )}
        </svg>

        <img
          src={imgSrc}
          alt=""
          aria-hidden
          draggable={false}
          className="se-hw-knob__img"
          style={{
            width: dialPx,
            height: dialPx,
            transform: `rotate(${(nonStaticKind ? 0 : curDeg).toFixed(1)}deg)`,
          }}
        />
        <span className="se-hw-knob__gloss" style={{ width: dialPx, height: dialPx }} aria-hidden />

        {macroBoundName && (
          <span
            className="se-hw-macro-dot"
            data-testid={testId ? `${testId}-macro-dot` : undefined}
            title={`マクロ $${macroBoundName} に連動中`}
          >
            $
          </span>
        )}

        {modCount > 0 && (
          <button
            type="button"
            data-knob-ignore="1"
            data-testid={testId ? `${testId}-mod-dot` : undefined}
            className={`se-hw-mod-dot ${popOpen ? "is-open" : ""}`}
            title={`変調 ${modCount} 件（上下ドラッグで変調量を直調整 / クリックで詳細ポップオーバー）`}
            onPointerDown={handleModDotPointerDown}
          >
            {modCount > 1 ? modCount : ""}
          </button>
        )}
      </div>

      <span className="se-hw-knob__lbl">{label}</span>

      {editingNum ? (
        <input
          type="text"
          data-knob-ignore="1"
          className="se-hw-knob__input se-mono"
          autoFocus
          value={numDraft}
          onChange={(e) => setNumDraft(e.target.value)}
          onBlur={commitNumEdit}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") commitNumEdit();
            if (e.key === "Escape") setEditingNum(false);
          }}
        />
      ) : (
        <button
          type="button"
          data-knob-ignore="1"
          className="se-hw-knob__val se-mono"
          disabled={disabled || Boolean(nonStaticKind)}
          title={
            macroBoundName
              ? `マクロ $${macroBoundName} に連動`
              : nonStaticKind
                ? `動的式 (${nonStaticKind})`
                : "クリックして数値を直接入力"
          }
          onClick={(e) => {
            e.stopPropagation();
            if (disabled || nonStaticKind) return;
            setNumDraft(String(Number(value.toFixed(isInt ? 0 : 3))));
            setEditingNum(true);
          }}
        >
          {macroBoundName
            ? `$${macroBoundName}`
            : nonStaticKind
              ? nonStaticKind
              : formatKnobValue(value, unit, isInt, safeMax)}
        </button>
      )}

      {/* 右クリックコンテキストメニュー */}
      {ctxOpen && (
        <div
          className="se-hw-knob-ctx"
          data-knob-ignore="1"
          data-testid={testId ? `${testId}-ctx` : undefined}
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="se-hw-mod-pop__head">
            <span className="se-mono">{label}</span>
            <button type="button" className="se-hw-x" onClick={() => setCtxOpen(false)}>
              ×
            </button>
          </div>
          {canBindMod && onBindModSource && auxCandidates.length > 0 && (
            <div className="se-hw-ctx-sec">
              <span className="se-hw-ctx-lbl">変調を追加</span>
              <div className="se-hw-ctx-chips">
                {auxCandidates.slice(0, 6).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="se-hw-chip"
                    onClick={() => {
                      onBindModSource(c.id);
                      setCtxOpen(false);
                      onCommit?.();
                    }}
                  >
                    {`~${c.id}`}
                  </button>
                ))}
              </div>
            </div>
          )}
          {canBindMod && (onBindMacro || onExposeMacro) && (
            <div className="se-hw-ctx-sec">
              <span className="se-hw-ctx-lbl">マクロ連動</span>
              <div className="se-hw-ctx-chips">
                {onBindMacro &&
                  macroCandidates.slice(0, 5).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="se-hw-chip is-cyan"
                      onClick={() => {
                        onBindMacro(m);
                        setCtxOpen(false);
                        onCommit?.();
                      }}
                    >
                      {`$${m}`}
                    </button>
                  ))}
                {onExposeMacro && (
                  <button
                    type="button"
                    className="se-hw-chip is-cyan"
                    onClick={() => {
                      onExposeMacro();
                      setCtxOpen(false);
                    }}
                  >
                    + 新規マクロ公開
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="se-hw-ctx-actions">
            <button
              type="button"
              className="se-menu-item"
              onClick={() => {
                if (onReset) onReset();
                else onChange(defaultValue, false);
                setCtxOpen(false);
                onCommit?.();
              }}
            >
              デフォルト値へ初期化
            </button>
            {onOpenAllParams && (
              <button
                type="button"
                className="se-menu-item"
                onClick={() => {
                  setCtxOpen(false);
                  onOpenAllParams();
                }}
              >
                全パラメータを開く…
              </button>
            )}
          </div>
        </div>
      )}

      {/* 浮動変調ポップオーバー */}
      {popOpen && modParsed && modParsed.routes.length > 0 && onUpdateModRoute && (
        <div
          className="se-hw-mod-pop"
          data-knob-ignore="1"
          data-testid={testId ? `${testId}-mod-pop` : undefined}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="se-hw-mod-pop__head">
            <span className="se-mono">{`${label} 変調 (${modParsed.routes.length})`}</span>
            <button type="button" className="se-hw-x" onClick={() => setPopOpen(false)}>
              ×
            </button>
          </div>
          {modParsed.routes.map((r, idx) => {
            const span = r.curve === "exp" ? 4 : Math.max(0.5, safeMax - safeMin);
            return (
              <div key={`${r.mod}-${idx}`} className="se-hw-mod-pop__row">
                <div className="se-hw-mod-pop__top">
                  <span className="se-mono se-hw-mod-src">{`~${r.mod}`}</span>
                  <button
                    type="button"
                    className="se-hw-chip"
                    disabled={disabled}
                    onClick={() => onUpdateModRoute(idx, { bipolar: !r.bipolar })}
                  >
                    {r.bipolar ? "±Bi" : "+Uni"}
                  </button>
                  <button
                    type="button"
                    className="se-hw-chip"
                    disabled={disabled}
                    onClick={() => onUpdateModRoute(idx, { curve: r.curve === "exp" ? "linear" : "exp" })}
                  >
                    {r.curve === "exp" ? "Oct" : "Lin"}
                  </button>
                  <button
                    type="button"
                    className="se-hw-x"
                    disabled={disabled}
                    title="この変調を解除"
                    onClick={() => onUpdateModRoute(idx, null)}
                  >
                    ×
                  </button>
                </div>
                <div className="se-hw-mod-pop__slider">
                  <input
                    type="range"
                    className="se-slider"
                    min={-span}
                    max={span}
                    step={Number((span / 100).toPrecision(2)) || 0.01}
                    value={Math.max(-span, Math.min(span, r.amount))}
                    disabled={disabled}
                    onChange={(e) => onUpdateModRoute(idx, { amount: Number(e.target.value) }, true)}
                  />
                  <span className="se-mono">
                    {`${r.amount >= 0 ? "+" : ""}${r.amount.toFixed(2)}${r.curve === "exp" ? "oct" : ""}`}
                  </span>
                </div>
                {auxCandidates.length > 0 && (
                  <Select
                    size="sm"
                    aria-label="Aux 乗算"
                    value={r.aux ?? ""}
                    disabled={disabled}
                    options={[{ value: "", label: "Aux:なし" }, ...auxCandidates.map((c) => ({ value: c.id, label: `Aux:${c.id}` }))]}
                    onChange={(e) => onUpdateModRoute(idx, { aux: e.target.value || undefined })}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
