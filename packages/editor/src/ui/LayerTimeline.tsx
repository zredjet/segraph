// レイヤータイムライン（各 mix.layers 層の offset / 発音長 / ゲインをドラッグ直接編集・ソロ試聴）。

import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { setNodeValue, toggleNodeDisabled, type LayerBufferInfo } from "@segraph/core";
import { Badge, Button } from "../aizome/components";
import type { NodeView } from "../model/graph";
import { categoryColor } from "../model/labels";
import { useAudioSnapshot, useEditor, useSession, useUi } from "./state";
import { MiniWaveform } from "./Visualizer";

const SPAN_PARAM_BY_TYPE: Record<string, string> = {
  "env.adsr": "decay",
  "env.decay": "decay",
  "phys.modal": "decay",
  "phys.membrane": "decay",
  "phys.pluck": "decay",
  "grain.scatter": "end",
  "osc.westcoast": "lpgDecay",
  "noise.synth": "decay",
  "osc.karplus": "sustain",
  "seq.notes": "decay",
};

function findActiveTailSec(buf: LayerBufferInfo["buffer"], sampleRate: number, fallback: number): number {
  const thresh = 0.004; // 約 -48 dB
  for (let i = buf.length - 1; i >= 0; i--) {
    if (Math.abs(buf.left[i]!) >= thresh || Math.abs(buf.right[i]!) >= thresh) {
      return Math.max(0.02, i / sampleRate);
    }
  }
  return fallback;
}

export function LayerTimeline({
  layers,
  duration,
  sampleRate,
}: {
  layers: readonly LayerBufferInfo[];
  duration: number;
  sampleRate: number;
}): ReactNode {
  const { ui, engine } = useEditor();
  const { soloNodeId, syncMarkers } = useUi();
  const snap = useAudioSnapshot();
  const { model, editable, edit, preview } = useSession();

  const laneRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [dragOffset, setDragOffset] = useState<{ slot: number; offsetSec: number } | null>(null);
  const [dragSpan, setDragSpan] = useState<{ slot: number; valueSec: number } | null>(null);

  const mixNodes = useMemo(
    () => model.nodes.filter((n) => n.type === "mix.layers"),
    [model.nodes],
  );

  // 接続入力数が最も多い mix.layers を自動選択（複数ある場合は切替可能）
  const defaultMixId = useMemo(() => {
    let best: NodeView | undefined;
    let bestCount = -1;
    for (const m of mixNodes) {
      const cnt = Object.values(m.inputs).filter((v) => v !== null).length;
      if (cnt > bestCount) {
        best = m;
        bestCount = cnt;
      }
    }
    return best?.id ?? null;
  }, [mixNodes]);

  const [pickedMixId, setPickedMixId] = useState<string | null>(null);
  const mixNode: NodeView | undefined =
    mixNodes.find((n) => n.id === pickedMixId) ?? mixNodes.find((n) => n.id === defaultMixId) ?? mixNodes[0];

  // 選択中の mixNode の実スロットからレイヤー配列を構築（nodeBuffers も活用）
  const activeLayers = useMemo<readonly LayerBufferInfo[]>(() => {
    if (!mixNode) return layers;
    const bundle = engine.getCurrent();
    const nodeBuffers = bundle?.output.nodeBuffers;
    const slotLayers: LayerBufferInfo[] = [];
    for (let slot = 1; slot <= 16; slot++) {
      const srcId = mixNode.inputs[`in${slot}`];
      if (!srcId) continue;
      const existing = layers.find((l) => l.nodeId === srcId && l.slot === slot);
      const buf = existing?.buffer ?? nodeBuffers?.get(srcId);
      if (!buf) continue;
      const rawGain = mixNode.raw[`gain${slot}`];
      const rawOffset = mixNode.raw[`offset${slot}`];
      slotLayers.push({
        slot,
        nodeId: srcId,
        gainDb: typeof rawGain === "number" ? rawGain : existing?.gainDb ?? 0,
        offsetSec: typeof rawOffset === "number" ? rawOffset : existing?.offsetSec ?? 0,
        buffer: buf,
      });
    }
    return slotLayers.length > 0 ? slotLayers : layers;
  }, [mixNode, layers, engine, snap.version]);

  if (!mixNode || activeLayers.length === 0) {
    return (
      <div className="se-timeline-empty">
        <p className="se-empty">
          このグラフには <code>mix.layers</code> がないためレイヤータイムラインは非表示です。複数層を <code>mix.layers</code> で束ねると各層の開始オフセットと長さをドラッグ調整できます。
        </p>
      </div>
    );
  }

  const totalDur = Math.max(0.05, duration);
  const playheadPct = Math.max(0, Math.min(100, (snap.playheadSec / totalDur) * 100));

  const startOffsetDrag = (e: ReactPointerEvent<HTMLDivElement>, layer: LayerBufferInfo): void => {
    if (!editable || e.button !== 0) return;
    const lane = laneRefs.current.get(layer.slot);
    if (!lane) return;
    e.preventDefault();
    const rect = lane.getBoundingClientRect();
    const startX = e.clientX;
    const initOffset = layer.offsetSec;
    let latest = initOffset;
    setDragOffset({ slot: layer.slot, offsetSec: initOffset });

    const makeOp = (sec: number) => ({
      label: `層 #${layer.slot}（${layer.nodeId}）の開始オフセット変更`,
      node: mixNode.id,
      apply: (text: string) => setNodeValue(text, mixNode.id, `offset${layer.slot}`, sec === 0 ? undefined : sec),
    });

    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX;
      const dSec = (dx / Math.max(1, rect.width)) * totalDur;
      const step = ev.shiftKey ? 0.001 : 0.005;
      const raw = Math.max(0, Math.min(totalDur - 0.01, initOffset + dSec));
      let snapped = Math.round(raw / step) * step;
      if (!ev.shiftKey && syncMarkers.length > 0) {
        let bestDist = 0.015; // ±15ms 磁力スナップ
        for (const m of syncMarkers) {
          const dist = Math.abs(raw - m.timeSec);
          if (dist < bestDist) {
            bestDist = dist;
            snapped = m.timeSec;
          }
        }
      }
      latest = Number(Math.max(0, Math.min(totalDur - 0.01, snapped)).toFixed(4));
      setDragOffset({ slot: layer.slot, offsetSec: latest });
      preview(makeOp(latest));
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragOffset(null);
      preview(null);
      if (latest !== initOffset) edit(makeOp(latest));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startSpanDrag = (
    e: ReactPointerEvent<HTMLDivElement>,
    layer: LayerBufferInfo,
    upNode: NodeView,
    paramKey: string,
  ): void => {
    if (!editable || e.button !== 0) return;
    const lane = laneRefs.current.get(layer.slot);
    if (!lane) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = lane.getBoundingClientRect();
    const curRaw = upNode.raw[paramKey];
    const initVal = typeof curRaw === "number" ? curRaw : 0.2;
    const startX = e.clientX;
    let latest = initVal;
    setDragSpan({ slot: layer.slot, valueSec: initVal });

    const makeOp = (sec: number) => ({
      label: `${upNode.id}.${paramKey} の長さ変更`,
      node: upNode.id,
      apply: (text: string) => setNodeValue(text, upNode.id, paramKey, sec),
    });

    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX;
      const dSec = (dx / Math.max(1, rect.width)) * totalDur;
      const step = ev.shiftKey ? 0.002 : 0.01;
      const raw = Math.max(0.01, Math.min(totalDur, initVal + dSec));
      latest = Number((Math.round(raw / step) * step).toFixed(4));
      setDragSpan({ slot: layer.slot, valueSec: latest });
      preview(makeOp(latest));
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragSpan(null);
      preview(null);
      if (latest !== initVal) edit(makeOp(latest));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="se-timeline" data-testid="layer-timeline">
      <div className="se-timeline__ruler-row">
        <div className="se-timeline__label-col">
          <span>{mixNode.id}（ドラッグで開始・右端で長さ・ルーラーで頭出し）</span>
          {mixNodes.length > 1 && (
            <div className="se-tl-bus-pills">
              {mixNodes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`se-hw-pill ${m.id === mixNode.id ? "is-active" : ""}`}
                  onClick={() => setPickedMixId(m.id)}
                >
                  {m.id}
                </button>
              ))}
            </div>
          )}
        </div>
        <div
          className="se-timeline__ruler"
          style={{ cursor: "pointer" }}
          title="クリックした位置から頭出し再生"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            engine.play(frac * totalDur);
          }}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((u) => (
            <span key={u} className="se-timeline__tick" style={{ left: `${u * 100}%` }}>
              {Math.round(u * totalDur * 1000)}ms
            </span>
          ))}
          {syncMarkers.map((m) => (
            <span
              key={m.id}
              className="se-tl-cue-badge se-mono"
              style={{ left: `${Math.max(0, Math.min(100, (m.timeSec / totalDur) * 100))}%` }}
              title={`映像キュー: ${m.label} (${Math.round(m.timeSec * 1000)}ms)`}
            >
              {m.label}
            </span>
          ))}
        </div>
      </div>

      <div className="se-timeline__tracks">
        {activeLayers.map((layer) => {
          const upNode = model.nodes.find((n) => n.id === layer.nodeId);
          const isMuted = upNode?.disabled === true;
          const spanParamKey = upNode ? SPAN_PARAM_BY_TYPE[upNode.type] : undefined;
          const spanEditable =
            spanParamKey !== undefined && upNode !== undefined && (upNode.raw[spanParamKey] === undefined || typeof upNode.raw[spanParamKey] === "number");

          const offsetSec = dragOffset?.slot === layer.slot ? dragOffset.offsetSec : layer.offsetSec;
          const tailSec = findActiveTailSec(layer.buffer, sampleRate, Math.min(totalDur, offsetSec + 0.15));
          const spanSec =
            dragSpan?.slot === layer.slot
              ? Math.max(0.02, dragSpan.valueSec)
              : Math.max(0.03, tailSec - offsetSec);

          const leftPct = Math.max(0, Math.min(96, (offsetSec / totalDur) * 100));
          const widthPct = Math.max(4, Math.min(100 - leftPct, (spanSec / totalDur) * 100));

          let peak = 0;
          for (let i = 0; i < layer.buffer.length; i++) {
            peak = Math.max(peak, Math.abs(layer.buffer.left[i]!), Math.abs(layer.buffer.right[i]!));
          }
          const rawDb = peak > 1e-6 ? 20 * Math.log10(peak) : -120;
          const effDb = rawDb + layer.gainDb;
          const isSolo = soloNodeId === layer.nodeId;
          const accent = upNode ? categoryColor(upNode.type) : "#38bdf8";

          const rawGain = mixNode.raw[`gain${layer.slot}`];
          const gainIsNum = rawGain === undefined || typeof rawGain === "number";

          return (
            <div key={`${layer.slot}-${layer.nodeId}`} className={`se-tl-row ${isSolo ? "is-solo" : ""} ${isMuted ? "is-muted" : ""}`}>
              <div className="se-tl-meta">
                <div className="se-tl-meta__top">
                  <span className="se-layer-slot">#{layer.slot}</span>
                  <button
                    type="button"
                    className="se-tl-jump se-mono"
                    title="グラフ画面でこのノードを開く"
                    onClick={() => ui.set({ screen: "graph", selection: [layer.nodeId] })}
                  >
                    {layer.nodeId}
                  </button>
                  <Button
                    size="sm"
                    variant={isSolo ? "primary" : "ghost"}
                    onClick={() => ui.toggleSolo(layer.nodeId)}
                    title="この層だけソロ試聴 (S)"
                  >
                    S
                  </Button>
                  {upNode && (
                    <Button
                      size="sm"
                      variant={isMuted ? "danger" : "ghost"}
                      disabled={!editable}
                      data-testid={`tl-mute-${layer.nodeId}`}
                      onClick={() =>
                        edit({
                          label: `層 #${layer.slot}（${layer.nodeId}）ミュート切替`,
                          node: layer.nodeId,
                          apply: (text) => toggleNodeDisabled(text, layer.nodeId),
                        })
                      }
                      title="この層をミュート / バイパス (M)"
                    >
                      M
                    </Button>
                  )}
                  {syncMarkers.length > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!editable}
                      data-testid={`tl-snap-${layer.nodeId}`}
                      title="映像キューマーカーへ開始タイミングをスナップ"
                      onClick={() => {
                        const targetM =
                          syncMarkers.find((m) => m.timeSec > offsetSec + 0.002) ?? syncMarkers[0]!;
                        const nextSec = Number(Math.max(0, Math.min(totalDur - 0.01, targetM.timeSec)).toFixed(4));
                        edit({
                          label: `層 #${layer.slot} をキュー「${targetM.label}」へスナップ`,
                          node: mixNode.id,
                          apply: (text) => setNodeValue(text, mixNode.id, `offset${layer.slot}`, nextSec === 0 ? undefined : nextSec),
                        });
                      }}
                    >
                      🧲
                    </Button>
                  )}
                </div>
                <div className="se-tl-meta__bot">
                  <span>+{Math.round(offsetSec * 1000)}ms</span>
                  {gainIsNum ? (
                    <label className="se-tl-gain">
                      <span>{layer.gainDb >= 0 ? `+${layer.gainDb.toFixed(1)}` : layer.gainDb.toFixed(1)}dB</span>
                      <input
                        type="range"
                        min={-36}
                        max={12}
                        step={0.5}
                        value={Math.max(-36, Math.min(12, layer.gainDb))}
                        disabled={!editable}
                        onChange={(e) => {
                          const g = Number(e.target.value);
                          edit({
                            label: `層 #${layer.slot} ゲイン変更`,
                            node: mixNode.id,
                            mergeKey: `mix:gain${layer.slot}`,
                            apply: (text) => setNodeValue(text, mixNode.id, `gain${layer.slot}`, g),
                          });
                        }}
                      />
                    </label>
                  ) : (
                    <span>mix {layer.gainDb.toFixed(1)}dB</span>
                  )}
                  <Badge tone={effDb > 0 ? "danger" : "neutral"}>
                    {effDb > -90 ? `${effDb.toFixed(0)}dB` : "-∞"}
                  </Badge>
                </div>
              </div>

              <div
                className="se-tl-lane"
                ref={(el) => {
                  if (el) laneRefs.current.set(layer.slot, el);
                  else laneRefs.current.delete(layer.slot);
                }}
              >
                <div
                  className="se-tl-bar"
                  style={{ left: `${leftPct}%`, width: `${widthPct}%`, borderColor: accent }}
                  onPointerDown={(e) => startOffsetDrag(e, layer)}
                  title="左右ドラッグで開始オフセット調整（Shift で 1ms 刻み）"
                >
                  <MiniWaveform buffer={layer.buffer} width={360} height={36} accent={accent} />
                  {spanEditable && upNode && spanParamKey && (
                    <div
                      className="se-tl-bar__resize"
                      onPointerDown={(e) => startSpanDrag(e, layer, upNode, spanParamKey)}
                      title={`右端ドラッグで ${upNode.id}.${spanParamKey} を調整`}
                    />
                  )}
                </div>
                {syncMarkers.map((m) => (
                  <div
                    key={m.id}
                    className="se-tl-cue-line"
                    style={{ left: `${Math.max(0, Math.min(100, (m.timeSec / totalDur) * 100))}%` }}
                    title={`${m.label} (${Math.round(m.timeSec * 1000)}ms)`}
                  />
                ))}
                {snap.playing && <div className="se-tl-playhead" style={{ left: `${playheadPct}%` }} />}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
