// 表現ラボ モーダル（Wave 26）：反実仮想プローブ（A/B 試聴付き）・モーション同期・表面＆リズム逆設計（CST 適用）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  addSourceToMix,
  analyzeMotionAudioCorrespondence,
  decodeWav,
  invertRhythmToSurface,
  runDirectionProbes,
  setSurfaceFromInversion,
  type DecodedAudio,
  type EditorProbeItemDto,
  type EditorProbeResponse,
  type EditorSurfaceInvertResponse,
  type ParsedMotionData,
  type RhythmInvertMode,
  type StereoBuffer,
} from "@segraph/core";
import { Button } from "../aizome/components";
import type { RenderedBundle } from "../audio/engine";
import type { GraphModel } from "../model/graph";
import type { EditOp } from "../sync/document";
import type { Transport } from "../sync/transport";

type LabTab = "probe" | "motion" | "surface";

interface LocalProbeAudio {
  baseline: StereoBuffer;
  counterfactual: StereoBuffer;
  sampleRate: number;
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function classificationTone(cls: string): string {
  if (cls === "preserved" || cls === "amplified") return "#34d399";
  if (cls === "attenuated" || cls === "redistributed") return "#fbbf24";
  if (cls === "unobservable" || cls === "unreachable") return "#fb7185";
  return "#94a3b8";
}

function classificationLabel(cls: string): string {
  switch (cls) {
    case "preserved":
      return "生存 (preserved)";
    case "amplified":
      return "増幅 (amplified)";
    case "attenuated":
      return "減衰 (attenuated)";
    case "redistributed":
      return "再配分 (redistributed)";
    case "unobservable":
      return "観測不可 (unobservable)";
    case "unreachable":
      return "到達不能 (unreachable)";
    default:
      return cls;
  }
}

function parseTimesMsInput(raw: string): number[] | null {
  const parts = raw
    .split(/[\s,、]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length < 2 || parts.length > 64) return null;
  const nums: number[] = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isFinite(n) || n < 0 || n > 10000) return null;
    nums.push(n);
  }
  return nums;
}

export function ExpressiveLabModal({
  transport,
  model,
  text,
  docRevision,
  assets,
  partFiles,
  motionAsset,
  editable,
  bundle,
  onPreviewBuffer,
  onApplyEdit,
  onSelectNode,
  onClose,
}: {
  transport: Transport;
  model: GraphModel | null;
  text: string;
  docRevision?: string;
  assets?: ReadonlyMap<string, DecodedAudio>;
  partFiles?: Readonly<Record<string, string>>;
  motionAsset?: ParsedMotionData;
  editable: boolean;
  bundle: RenderedBundle | null;
  onPreviewBuffer: (buf: StereoBuffer, sr: number) => void;
  onApplyEdit: (op: EditOp) => void;
  onSelectNode: (nodeId: string) => void;
  onClose: () => void;
}): ReactNode {
  const hasProbes = (model?.compiled?.direction?.probes.length ?? 0) > 0;
  const hasMotion = model?.compiled?.motion !== undefined;
  const surfaceNodes = useMemo(
    () => (model?.nodes ?? []).filter((n) => n.type === "phys.surface"),
    [model],
  );
  const motionNodes = useMemo(
    () => (model?.nodes ?? []).filter((n) => n.type === "mod.motion"),
    [model],
  );

  const [tab, setTab] = useState<LabTab>(() => {
    if (hasProbes) return "probe";
    if (hasMotion) return "motion";
    return surfaceNodes.length > 0 ? "surface" : "probe";
  });

  // Tab 1: Probe
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResp, setProbeResp] = useState<EditorProbeResponse | null>(null);
  const [localProbeAudio, setLocalProbeAudio] = useState<Map<string, LocalProbeAudio>>(() => new Map());

  // Tab 3: Surface Invert
  const [timesInput, setTimesInput] = useState("0, 120, 210, 280, 330");
  const [invertMode, setInvertMode] = useState<RhythmInvertMode>("uniform_teeth_accel");
  const [lengthMmText, setLengthMmText] = useState("200");
  const [targetSurfaceId, setTargetSurfaceId] = useState<string>(() => surfaceNodes[0]?.id ?? "__new__");
  const [invertLoading, setInvertLoading] = useState(false);
  const [invertError, setInvertError] = useState<string | null>(null);
  const [invertResp, setInvertResp] = useState<EditorSurfaceInvertResponse | null>(null);
  const [applyStatus, setApplyStatus] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const docRevisionRef = useRef(docRevision);
  docRevisionRef.current = docRevision;
  const probeReqIdRef = useRef(0);
  const invertReqIdRef = useRef(0);

  useEffect(() => {
    if (surfaceNodes.length > 0 && targetSurfaceId !== "__new__" && !surfaceNodes.some((n) => n.id === targetSurfaceId)) {
      setTargetSurfaceId(surfaceNodes[0]!.id);
    }
  }, [surfaceNodes, targetSurfaceId]);

  // グラフ本文・リビジョンが変わったら旧プローブ結果と進行中リクエストを無効化する
  useEffect(() => {
    probeReqIdRef.current++;
    setProbeResp(null);
    setLocalProbeAudio(new Map());
    setProbeError(null);
  }, [text, docRevision]);

  // ダイアログ初回マウント時のみフォーカスし、再生や状態更新によるフォーカス奪取を防ぐ
  useEffect(() => {
    mountedRef.current = true;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const handleRunProbe = async (): Promise<void> => {
    const reqId = ++probeReqIdRef.current;
    const revAtStart = docRevisionRef.current;
    setProbeLoading(true);
    setProbeError(null);
    try {
      if (transport.runProbe) {
        const res = await transport.runProbe({ includeAbAudio: true });
        if (!mountedRef.current || reqId !== probeReqIdRef.current) return;
        if (res.revision && docRevisionRef.current && res.revision !== docRevisionRef.current) {
          setProbeError("グラフが計測中に更新されました。もう一度プローブを実行してください。");
          return;
        }
        if (revAtStart && docRevisionRef.current && revAtStart !== docRevisionRef.current) return;
        setProbeResp(res);
        setLocalProbeAudio(new Map());
      } else if (model?.compiled) {
        const audioAssets: Record<string, DecodedAudio> = {};
        if (assets) {
          for (const [k, v] of assets) audioAssets[k] = v;
        }
        const audioLoader = (relPath: string) => {
          const hit = audioAssets[relPath];
          return hit ? ({ ok: true, audio: hit } as const) : ({ ok: false, message: `音声が見つかりません: ${relPath}` } as const);
        };
        const partLoader =
          partFiles && Object.keys(partFiles).length > 0
            ? (relPath: string) => {
                const hit = partFiles[relPath];
                return hit !== undefined
                  ? ({ ok: true, text: hit, resolvedKey: relPath } as const)
                  : ({ ok: false, message: `外部部品が見つかりません: ${relPath}` } as const);
              }
            : undefined;
        const rep = runDirectionProbes(model.compiled, text, {
          compileOptions: {
            audioLoader,
            ...(partLoader ? { partLoader } : {}),
            ...(motionAsset ? { motionAsset } : {}),
          },
          renderOptions: { audioAssets, audioLoader, renderMode: "export" },
          includeAbAudio: true,
        });
        if (!mountedRef.current || reqId !== probeReqIdRef.current) return;
        const audioMap = new Map<string, LocalProbeAudio>();
        const dtoProbes: EditorProbeItemDto[] = rep.probes.map((p) => {
          if (p.abAudio) {
            audioMap.set(p.id, {
              baseline: p.abAudio.baseline,
              counterfactual: p.abAudio.counterfactual,
              sampleRate: model.compiled!.audio.sampleRate,
            });
          }
          return {
            id: p.id,
            intent: p.intent,
            reachable: p.reachable,
            originNodes: [...p.originNodes],
            windowMs: [p.windowMs[0], p.windowMs[1]],
            stages: p.stages.map((s) => ({
              nodeId: s.nodeId,
              nodeType: s.nodeType,
              weightedContrastPct: s.weightedContrastPct,
              signedRmsDeltaDb: s.signedRmsDeltaDb,
              diffEnergyRatio: s.diffEnergyRatio,
              classification: s.classification,
            })),
            finalClassification: p.finalClassification,
            finalContrastPct: p.finalContrastPct,
            signedLufsDeltaDb: p.signedLufsDeltaDb,
            signedCentroidDeltaHz: p.signedCentroidDeltaHz,
            crushedAtNode: p.crushedAtNode,
            passed: p.passed,
            note: p.note,
            ...(p.abAudio
              ? { baselineGainDb: p.abAudio.baselineGainDb, counterfactualGainDb: p.abAudio.counterfactualGainDb }
              : {}),
          };
        });
        setLocalProbeAudio(audioMap);
        setProbeResp({ ok: rep.ok, report: { ...rep, probes: dtoProbes } });
      } else {
        setProbeError("有効なコンパイル済みグラフがありません。");
      }
    } catch (e) {
      if (!mountedRef.current || reqId !== probeReqIdRef.current) return;
      setProbeError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && reqId === probeReqIdRef.current) {
        setProbeLoading(false);
      }
    }
  };

  const playProbeAudio = (probe: EditorProbeItemDto, kind: "baseline" | "counterfactual"): void => {
    const b64 = kind === "baseline" ? probe.baselineWavBase64 : probe.counterfactualWavBase64;
    if (b64) {
      const dec = decodeWav(base64ToUint8(b64));
      if (dec.ok) {
        onPreviewBuffer({ length: dec.audio.length, left: dec.audio.left, right: dec.audio.right }, dec.audio.sampleRate);
      }
      return;
    }
    const local = localProbeAudio.get(probe.id);
    if (local) {
      onPreviewBuffer(kind === "baseline" ? local.baseline : local.counterfactual, local.sampleRate);
    }
  };

  // Tab 2: Live Motion-Audio Correspondence
  const motionCorr = useMemo(() => {
    const motion = model?.compiled?.motion;
    if (!motion || !bundle) return null;
    return analyzeMotionAudioCorrespondence(motion, bundle.output.buffer, model.compiled!.audio.sampleRate);
  }, [model?.compiled, bundle]);

  const motionSvgPoints = useMemo(() => {
    const motion = model?.compiled?.motion;
    if (!motion || !bundle || !motionCorr) return null;
    const W = 680;
    const H = 128;
    const durMs = Math.max(1, model.compiled!.audio.duration * 1000);
    const buf = bundle.output.buffer;
    const curve = motionCorr.velocityCurve;
    const bins = Math.max(2, curve.length);
    const speedPts: string[] = [];
    const rmsPts: string[] = [`0,${H}`];
    let maxRms = 1e-6;
    const rmsArr = new Float64Array(bins);
    for (let i = 0; i < bins; i++) {
      const s0 = Math.floor((i / bins) * buf.length);
      const s1 = Math.max(s0 + 1, Math.floor(((i + 1) / bins) * buf.length));
      let sum = 0;
      for (let s = s0; s < s1 && s < buf.length; s++) {
        const v = 0.5 * (buf.left[s]! + buf.right[s]!);
        sum += v * v;
      }
      rmsArr[i] = Math.sqrt(sum / Math.max(1, s1 - s0));
      if (rmsArr[i]! > maxRms) maxRms = rmsArr[i]!;
    }
    for (let i = 0; i < bins; i++) {
      const x = ((i / Math.max(1, bins - 1)) * W).toFixed(1);
      const spd = Math.max(0, Math.min(1, curve[i] ?? 0));
      const sy = (H - 8 - spd * (H - 20)).toFixed(1);
      speedPts.push(`${x},${sy}`);
      const ry = (H - (rmsArr[i]! / maxRms) * (H - 22)).toFixed(1);
      rmsPts.push(`${x},${ry}`);
    }
    rmsPts.push(`${W},${H}`);
    const impactXs = motionCorr.contactCandidateTimesMs.map((tMs) => ({
      timeMs: tMs,
      x: Math.max(2, Math.min(W - 2, (tMs / durMs) * W)),
    }));
    return { W, H, speedPolyline: speedPts.join(" "), rmsPolygon: rmsPts.join(" "), impactXs };
  }, [model?.compiled, bundle, motionCorr]);

  // Tab 3: Surface Inversion
  const parsedLengthMm = (): number => {
    const n = Number(lengthMmText);
    return Number.isFinite(n) ? Math.max(10, Math.min(2000, n)) : 200;
  };

  const handleRunInvert = async (): Promise<void> => {
    const times = parseTimesMsInput(timesInput);
    if (!times) {
      setInvertResp(null);
      setInvertError("打撃時刻はカンマまたは空白区切りで 2〜64 個の数値（0〜10000 ms）を入力してください。");
      return;
    }
    const lenMm = parsedLengthMm();
    setLengthMmText(String(lenMm));
    const reqId = ++invertReqIdRef.current;
    setInvertLoading(true);
    setInvertError(null);
    setInvertResp(null);
    setApplyStatus(null);
    try {
      if (transport.invertSurface) {
        const res = await transport.invertSurface({
          timesMs: times,
          mode: invertMode,
          lengthMm: lenMm,
          includePreviewWav: true,
        });
        if (!mountedRef.current || reqId !== invertReqIdRef.current) return;
        setInvertResp(res);
      } else {
        const inv = invertRhythmToSurface(times, { mode: invertMode, lengthMm: lenMm });
        if (!mountedRef.current || reqId !== invertReqIdRef.current) return;
        if (!inv.ok) {
          setInvertResp(null);
          setInvertError(inv.error);
          return;
        }
        setInvertResp({ result: inv.result });
      }
    } catch (e) {
      if (!mountedRef.current || reqId !== invertReqIdRef.current) return;
      setInvertResp(null);
      setInvertError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && reqId === invertReqIdRef.current) {
        setInvertLoading(false);
      }
    }
  };

  const handleApplySurface = (): void => {
    if (!invertResp || !editable || !text) return;
    const invResult = invertResp.result;
    const useNew = targetSurfaceId === "__new__" || !surfaceNodes.some((n) => n.id === targetSurfaceId);
    const chosenId = targetSurfaceId;
    try {
      let appliedNodeId = chosenId;
      onApplyEdit({
        label: useNew ? "新規 phys.surface へ表面・リズム逆設計を適用" : `表面・リズム逆設計を ${chosenId} へ適用`,
        ...(useNew ? {} : { node: chosenId }),
        apply: (curText) => {
          if (useNew) {
            const added = addSourceToMix(curText, "phys.surface", { values: { lengthMm: invResult.lengthMm } });
            appliedNodeId = added.id;
            return setSurfaceFromInversion(added.text, added.id, invResult);
          }
          return setSurfaceFromInversion(curText, chosenId, invResult);
        },
      });
      setApplyStatus(`ノード "${appliedNodeId}" に ${invResult.teethMm.length} 本の歯列と軌跡キーを適用しました。`);
    } catch (e) {
      setInvertError(e instanceof Error ? e.message : String(e));
    }
  };

  const failedProbeCount = probeResp ? probeResp.report.probes.filter((p) => !p.passed).length : 0;

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="se-modal se-audit-modal"
        style={{ maxWidth: 920, width: "94vw" }}
        role="dialog"
        aria-modal="true"
        aria-label="表現ラボ（反実仮想プローブ・モーション同期・表面逆設計）"
        data-testid="expressive-lab-modal"
      >
        <div className="se-modal__head">
          <div>
            <strong>表現ラボ (Expressive SE Lab)</strong>
            <span className="se-mono se-muted" style={{ marginLeft: 8, fontSize: 10.5 }}>
              Wave 26 — Counterfactual Probe / Motion Sync / Surface Inversion
            </span>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            閉じる
          </Button>
        </div>

        <div className="se-var-toolbar">
          <div className="se-seg">
            <button
              type="button"
              className={`se-seg__btn ${tab === "probe" ? "is-active" : ""}`}
              data-testid="expr-tab-probe"
              onClick={() => setTab("probe")}
            >
              {`反実仮想プローブ (${model?.compiled?.direction?.probes.length ?? 0})`}
            </button>
            <button
              type="button"
              className={`se-seg__btn ${tab === "motion" ? "is-active" : ""}`}
              data-testid="expr-tab-motion"
              onClick={() => setTab("motion")}
            >
              {`モーション同期 ${hasMotion ? "●" : ""}`}
            </button>
            <button
              type="button"
              className={`se-seg__btn ${tab === "surface" ? "is-active" : ""}`}
              data-testid="expr-tab-surface"
              onClick={() => setTab("surface")}
            >
              表面・リズム逆設計
            </button>
          </div>
        </div>

        <div className="se-modal__body" style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: "72vh", overflowY: "auto" }}>
          {tab === "probe" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span className="se-muted" style={{ fontSize: 12 }}>
                  各演出意図（direction.probes）の介入前 A・介入後 B を段ごとに比較し、最終出力まで聴感差が生存しているか検証します。
                </span>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={probeLoading || !model?.compiled}
                  data-testid="expr-run-probe"
                  onClick={() => void handleRunProbe()}
                >
                  {probeLoading ? "計測中…" : "プローブ実行 (A/B 試聴付き)"}
                </Button>
              </div>

              {probeError && (
                <div className="se-mono" style={{ color: "#fb7185", fontSize: 12, padding: "6px 10px", background: "rgba(251,113,133,0.1)", borderRadius: 6 }}>
                  {probeError}
                </div>
              )}

              {!hasProbes && !probeResp && (
                <div className="se-muted" style={{ fontSize: 12, padding: 12, border: "1px dashed rgba(148,163,184,0.3)", borderRadius: 8 }}>
                  現在のグラフには <code>direction.probes</code> が定義されていません。JSON に{" "}
                  <code>{`"direction": { "probes": [{ "id": "...", "intent": "...", "intervention": { "mute": ["nodeId"] } }] }`}</code>{" "}
                  を追加すると、演出意図の生存・被覆・直交性を自動診断できます。
                </div>
              )}

              {probeResp && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="expr-probe-results">
                  <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
                    <strong style={{ color: probeResp.ok ? "#34d399" : "#fb7185" }}>
                      {probeResp.ok ? "ALL PROBES PASSED" : "NEEDS ATTENTION"}
                    </strong>
                    <span className="se-mono se-muted">
                      {`プローブ ${probeResp.report.probes.length} 件 / 要確認 ${failedProbeCount} 件`}
                    </span>
                  </div>

                  {probeResp.report.probes.map((p) => {
                    const hasAudio = Boolean(p.baselineWavBase64 || localProbeAudio.has(p.id));
                    return (
                      <div
                        key={p.id}
                        style={{
                          border: "1px solid rgba(148,163,184,0.25)",
                          borderRadius: 8,
                          padding: 10,
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                          <div>
                            <strong className="se-mono">{p.id}</strong>
                            <span style={{ marginLeft: 8, fontSize: 12 }}>{p.intent}</span>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span
                              className="se-mono"
                              style={{
                                fontSize: 11,
                                padding: "2px 8px",
                                borderRadius: 999,
                                border: `1px solid ${classificationTone(p.finalClassification)}`,
                                color: classificationTone(p.finalClassification),
                              }}
                            >
                              {classificationLabel(p.finalClassification)}
                            </span>
                            {hasAudio && (
                              <>
                                <Button size="sm" variant="secondary" onClick={() => playProbeAudio(p, "baseline")}>
                                  ▶ A (基準)
                                </Button>
                                <Button size="sm" variant="secondary" onClick={() => playProbeAudio(p, "counterfactual")}>
                                  ▶ B (介入)
                                </Button>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="se-mono se-muted" style={{ fontSize: 11, display: "flex", gap: 14, flexWrap: "wrap" }}>
                          <span>{`コントラスト: ${p.finalContrastPct.toFixed(1)}%`}</span>
                          <span>{`ΔLUFS: ${p.signedLufsDeltaDb >= 0 ? "+" : ""}${p.signedLufsDeltaDb.toFixed(2)} dB`}</span>
                          <span>{`Δ重心: ${p.signedCentroidDeltaHz >= 0 ? "+" : ""}${p.signedCentroidDeltaHz.toFixed(0)} Hz`}</span>
                          <span>{`窓: ${p.windowMs[0].toFixed(0)}–${p.windowMs[1].toFixed(0)} ms`}</span>
                          {p.crushedAtNode && <span style={{ color: "#fb7185" }}>{`消失地点: ${p.crushedAtNode}`}</span>}
                        </div>

                        {p.stages.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            {p.stages.map((st) => (
                              <div key={st.nodeId} style={{ display: "grid", gridTemplateColumns: "150px 1fr 90px", alignItems: "center", gap: 8, fontSize: 11 }}>
                                <span className="se-mono" title={st.nodeType}>
                                  {st.nodeId}
                                </span>
                                <div style={{ height: 8, background: "rgba(148,163,184,0.18)", borderRadius: 4, overflow: "hidden" }}>
                                  <div
                                    style={{
                                      width: `${Math.max(2, Math.min(100, st.weightedContrastPct))}%`,
                                      height: "100%",
                                      background: classificationTone(st.classification),
                                    }}
                                  />
                                </div>
                                <span className="se-mono" style={{ textAlign: "right", color: classificationTone(st.classification) }}>
                                  {`${st.weightedContrastPct.toFixed(1)}%`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {probeResp.report.orthogonalityPairs.length > 0 && (
                    <div style={{ border: "1px solid rgba(148,163,184,0.22)", borderRadius: 8, padding: 10 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>パラメータ間 直交性（知覚スケール別役割分離）</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        {probeResp.report.orthogonalityPairs.map((o) => (
                          <div key={`${o.paramA}:${o.paramB}`} className="se-mono" style={{ fontSize: 11, display: "flex", justifyContent: "space-between", gap: 8 }}>
                            <span>{`${o.paramA} ↔ ${o.paramB}`}</span>
                            <span style={{ color: o.status === "orthogonal" ? "#34d399" : o.status === "correlated" ? "#fbbf24" : "#fb7185" }}>
                              {`cos=${o.signedCosine.toFixed(2)} (|cos|=${o.absCosine.toFixed(2)}) [${o.status}]`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === "motion" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {!model?.compiled?.motion ? (
                <div className="se-muted" style={{ fontSize: 12, padding: 12, border: "1px dashed rgba(148,163,184,0.3)", borderRadius: 8 }}>
                  現在のグラフにはトップレベル <code>motion</code> セクション（<code>file</code> または <code>inlineKeys</code>）がありません。
                  glTF / GLB アニメーションまたはインラインキーフレームを紐づけると、ボーン速度・接触候補と音声エンベロープの対応関係を確認できます。
                </div>
              ) : (
                <>
                  <div className="se-mono" style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 11.5 }}>
                    <span>{`ソース: ${model.compiled.motion.file || "inlineKeys"}`}</span>
                    <span>{`トラック: ${model.compiled.motion.track}`}</span>
                    <span>{`空間: ${model.compiled.motion.space}`}</span>
                    {motionCorr && (
                      <>
                        <span>{`動作ピーク: ${motionCorr.motionPeakTimeMs.toFixed(1)} ms`}</span>
                        <span>{`音ピーク: ${motionCorr.audioPeakTimeMs.toFixed(1)} ms`}</span>
                        <span>{`ラグ: ${motionCorr.motionPeakLagMs >= 0 ? "+" : ""}${motionCorr.motionPeakLagMs.toFixed(1)} ms`}</span>
                        <span>{`接触候補: ${motionCorr.contactCandidateTimesMs.length} 箇所`}</span>
                      </>
                    )}
                  </div>

                  {motionSvgPoints && (
                    <div style={{ border: "1px solid rgba(148,163,184,0.22)", borderRadius: 8, padding: 8, background: "rgba(15,23,42,0.45)" }}>
                      <svg viewBox={`0 0 ${motionSvgPoints.W} ${motionSvgPoints.H}`} style={{ width: "100%", height: 136, display: "block" }}>
                        <polygon points={motionSvgPoints.rmsPolygon} fill="rgba(52,211,153,0.24)" stroke="rgba(52,211,153,0.65)" strokeWidth={1.2} />
                        <polyline points={motionSvgPoints.speedPolyline} fill="none" stroke="#38bdf8" strokeWidth={2} />
                        {motionSvgPoints.impactXs.map((imp, idx) => (
                          <g key={idx}>
                            <line x1={imp.x} y1={4} x2={imp.x} y2={motionSvgPoints.H - 4} stroke="#fbbf24" strokeDasharray="3 3" strokeWidth={1.4} />
                            <circle cx={imp.x} cy={10} r={3.2} fill="#fbbf24" />
                          </g>
                        ))}
                      </svg>
                      <div className="se-mono se-muted" style={{ fontSize: 10.5, display: "flex", gap: 14, marginTop: 4 }}>
                        <span style={{ color: "#38bdf8" }}>━━ 正規化ボーン速度</span>
                        <span style={{ color: "#34d399" }}>▆ 音声 RMS エンベロープ</span>
                        <span style={{ color: "#fbbf24" }}>┊ 接触候補</span>
                      </div>
                    </div>
                  )}

                  {motionNodes.length > 0 && (
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className="se-muted" style={{ fontSize: 11.5 }}>グラフ内の mod.motion ノード:</span>
                      {motionNodes.map((n) => (
                        <Button
                          key={n.id}
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            onSelectNode(n.id);
                            onClose();
                          }}
                        >
                          {n.id}
                        </Button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "surface" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 220px 110px", gap: 8, alignItems: "end" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                  <span>打撃リズム時刻（ms・カンマ区切り・昇順）</span>
                  <input
                    type="text"
                    className="se-browser__search"
                    value={timesInput}
                    data-testid="expr-surface-times"
                    onChange={(e) => {
                      setTimesInput(e.target.value);
                      setInvertResp(null);
                      setApplyStatus(null);
                    }}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                  <span>物理逆設計モード</span>
                  <select
                    className="se-browser__search"
                    value={invertMode}
                    data-testid="expr-surface-mode"
                    onChange={(e) => {
                      setInvertMode(e.target.value as RhythmInvertMode);
                      setInvertResp(null);
                      setApplyStatus(null);
                    }}
                  >
                    <option value="uniform_teeth_accel">均等歯列＋加減速軌跡</option>
                    <option value="worn_teeth_const">定速走査＋不均一摩耗歯列</option>
                    <option value="stalling_resistance">抵抗区間失速＋圧力上昇</option>
                    <option value="missing_tooth">等間隔格子＋欠損歯推定</option>
                  </select>
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                  <span>全長 (mm)</span>
                  <input
                    type="number"
                    className="se-browser__search"
                    min={10}
                    max={2000}
                    value={lengthMmText}
                    onChange={(e) => {
                      setLengthMmText(e.target.value);
                      setInvertResp(null);
                      setApplyStatus(null);
                    }}
                    onBlur={() => setLengthMmText(String(parsedLengthMm()))}
                  />
                </label>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={invertLoading}
                  data-testid="expr-run-invert"
                  onClick={() => void handleRunInvert()}
                >
                  {invertLoading ? "逆設計中…" : "リズムから表面を逆設計"}
                </Button>
                {invertResp?.previewWavBase64 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const dec = decodeWav(base64ToUint8(invertResp.previewWavBase64!));
                      if (dec.ok) {
                        onPreviewBuffer({ length: dec.audio.length, left: dec.audio.left, right: dec.audio.right }, dec.audio.sampleRate);
                      }
                    }}
                  >
                    ▶ プレビュー試聴
                  </Button>
                )}
                <select
                  className="se-browser__search"
                  style={{ maxWidth: 220 }}
                  value={targetSurfaceId}
                  onChange={(e) => setTargetSurfaceId(e.target.value)}
                >
                  {surfaceNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {`適用先: ${n.id} (phys.surface)`}
                    </option>
                  ))}
                  <option value="__new__">新規 phys.surface ノードを作成</option>
                </select>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!invertResp || !editable}
                  data-testid="expr-apply-surface"
                  onClick={handleApplySurface}
                >
                  グラフへ適用 (CST)
                </Button>
              </div>

              {invertError && (
                <div className="se-mono" style={{ color: "#fb7185", fontSize: 12 }}>
                  {invertError}
                </div>
              )}
              {applyStatus && (
                <div className="se-mono" style={{ color: "#34d399", fontSize: 12 }}>
                  {applyStatus}
                </div>
              )}

              {invertResp && (
                <div
                  style={{ border: "1px solid rgba(148,163,184,0.22)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}
                  data-testid="expr-invert-result"
                >
                  <div className="se-mono" style={{ fontSize: 11.5, display: "flex", gap: 14, flexWrap: "wrap" }}>
                    <span>{`モード: ${invertResp.result.mode}`}</span>
                    <span>{`全長: ${invertResp.result.lengthMm.toFixed(1)} mm`}</span>
                    <span>{`歯数: ${invertResp.result.teethMm.length} 本`}</span>
                    <span>{`最大交差誤差: ${invertResp.result.maxErrorMs.toFixed(2)} ms`}</span>
                  </div>
                  <div className="se-muted" style={{ fontSize: 11.5 }}>{invertResp.result.summary}</div>
                  <svg viewBox="0 0 640 88" style={{ width: "100%", height: 88, background: "rgba(15,23,42,0.45)", borderRadius: 6 }}>
                    <line x1={12} y1={74} x2={628} y2={74} stroke="rgba(148,163,184,0.35)" strokeWidth={1} />
                    {invertResp.result.teethMm.map((posMm, idx) => {
                      const x = 12 + (posMm / Math.max(1, invertResp.result.lengthMm)) * 616;
                      return (
                        <g key={idx}>
                          <rect x={x - 3} y={24} width={6} height={50} rx={2} fill="#a78bfa" />
                        </g>
                      );
                    })}
                  </svg>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
