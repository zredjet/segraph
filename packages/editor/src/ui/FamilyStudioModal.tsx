// Sound Family Studio モーダル（Wave 25）：2D 判別マトリクス試聴盤 ＋ プロジェクト横断パラメータ表（CST 一括編集）。

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  decodeWav,
  type EditorFamilyMatrixResponse,
  type EditorFamilyWorkspaceResponse,
  type StereoBuffer,
} from "@segraph/core";
import { Button } from "../aizome/components";
import type { Transport } from "../sync/transport";

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function FamilyStudioModal({
  transport,
  currentFileName,
  onPreviewBuffer,
  onSwitchFile,
  onClose,
}: {
  transport: Transport;
  currentFileName: string;
  onPreviewBuffer: (buf: StereoBuffer, sr: number) => void;
  onSwitchFile: (fileName: string) => void;
  onClose: () => void;
}): ReactNode {
  const [tab, setTab] = useState<"matrix" | "table">("matrix");
  const [workspace, setWorkspace] = useState<EditorFamilyWorkspaceResponse | null>(null);
  const [selectedFamily, setSelectedFamily] = useState<string>("");
  const [matrix, setMatrix] = useState<EditorFamilyMatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // 横断パラメータ表の選択状態
  const [checkedFiles, setCheckedFiles] = useState<Set<string>>(new Set());
  const [targetParam, setTargetParam] = useState<string>("");
  const [batchExpr, setBatchExpr] = useState<string>("*1.1");
  const [applying, setApplying] = useState(false);
  const [matrixReloadKey, setMatrixReloadKey] = useState(0);

  const dialogRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const wsReqIdRef = useRef(0);
  const initializedChecksRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const loadWorkspace = async (refreshMatrix = false): Promise<void> => {
    if (!transport.familyWorkspace) {
      setError("この環境では Sound Family API を利用できません。");
      setLoading(false);
      return;
    }
    const reqId = ++wsReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const ws = await transport.familyWorkspace();
      if (!mountedRef.current || reqId !== wsReqIdRef.current) return;
      setWorkspace(ws);
      const validFiles = new Set(ws.tableRows.map((r) => r.file));
      if (!initializedChecksRef.current) {
        initializedChecksRef.current = true;
        setCheckedFiles(validFiles);
      } else {
        setCheckedFiles((prev) => {
          const kept = new Set<string>();
          for (const f of prev) if (validFiles.has(f)) kept.add(f);
          return kept;
        });
      }
      const firstParam = ws.tableRows.flatMap((r) => Object.keys(r.params))[0] ?? "";
      setTargetParam((prev) => prev || firstParam);
      if (ws.families.length > 0) {
        setSelectedFamily((prev) => (ws.families.some((f) => f.file === prev) ? prev : ws.families[0]!.file));
        if (refreshMatrix) setMatrixReloadKey((k) => k + 1);
      } else {
        setSelectedFamily("");
        setMatrix(null);
        setTab("table");
      }
    } catch (e) {
      if (!mountedRef.current || reqId !== wsReqIdRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && reqId === wsReqIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadWorkspace(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedFamily || !transport.familyMatrix) return;
    let alive = true;
    setMatrix(null);
    setMatrixLoading(true);
    setError(null);
    transport
      .familyMatrix(selectedFamily)
      .then((res) => {
        if (alive) setMatrix(res);
      })
      .catch((e) => {
        if (alive) {
          setMatrix(null);
          setError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (alive) setMatrixLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedFamily, matrixReloadKey, transport]);

  const allParamNames = useMemo(() => {
    if (!workspace) return [];
    const set = new Set<string>();
    for (const r of workspace.tableRows) {
      for (const k of Object.keys(r.params)) set.add(k);
    }
    return [...set].sort();
  }, [workspace]);

  const handleAuditionCell = (wavBase64: string, cellId?: string): void => {
    if (!wavBase64) return;
    try {
      const bytes = base64ToUint8(wavBase64);
      const dec = decodeWav(bytes);
      if (dec.ok) {
        onPreviewBuffer({ left: dec.audio.left, right: dec.audio.right, length: dec.audio.length }, dec.audio.sampleRate);
      } else {
        setError(`セル ${cellId ?? ""} の WAV 再生に失敗しました: ${dec.error}`);
      }
    } catch (e) {
      setError(`セル ${cellId ?? ""} の音声デコードに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleBatchApply = async (): Promise<void> => {
    if (!transport.familyBatchParam || !targetParam || checkedFiles.size === 0 || !batchExpr.trim()) return;
    setApplying(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await transport.familyBatchParam({
        files: [...checkedFiles],
        param: targetParam,
        expr: batchExpr.trim(),
        clamp: true,
      });
      setStatusMsg(`✓ ${res.updated.length} ファイルを CST 最小差分で更新しました（対象外 ${res.skipped.length} 件）`);
      await loadWorkspace(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(false);
    }
  };

  const toggleFileCheck = (file: string): void => {
    setCheckedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });
  };

  const hMap = useMemo(() => {
    const m = new Map<string, number>();
    if (matrix) for (const item of matrix.horizontalMargins) m.set(`${item.row}:${item.col}`, item.distance);
    return m;
  }, [matrix]);

  const vMap = useMemo(() => {
    const m = new Map<string, number>();
    if (matrix) for (const item of matrix.verticalMargins) m.set(`${item.row}:${item.col}`, item.distance);
    return m;
  }, [matrix]);

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="se-modal se-audit-modal"
        style={{ maxWidth: 960, width: "94vw" }}
        role="dialog"
        aria-modal="true"
        aria-label="Sound Family Studio（2D 判別マトリクス＆横断パラメータ表）"
        data-testid="family-studio-modal"
      >
        <div className="se-modal__head">
          <div>
            <strong>Sound Family Studio</strong>
            <span className="se-mono se-muted" style={{ marginLeft: 8, fontSize: 10.5 }}>
              {workspace?.dir ?? ""}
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
              className={`se-seg__btn ${tab === "matrix" ? "is-active" : ""}`}
              data-testid="family-tab-matrix"
              onClick={() => setTab("matrix")}
            >
              2D 判別マトリクス
            </button>
            <button
              type="button"
              className={`se-seg__btn ${tab === "table" ? "is-active" : ""}`}
              data-testid="family-tab-table"
              onClick={() => setTab("table")}
            >
              横断パラメータ表 (CST)
            </button>
          </div>
          {tab === "matrix" && workspace && workspace.families.length > 0 && (
            <select
              className="se-browser__search"
              style={{ maxWidth: 260 }}
              value={selectedFamily}
              onChange={(e) => setSelectedFamily(e.target.value)}
            >
              {workspace.families.map((f) => (
                <option key={f.file} value={f.file}>
                  {`${f.name} (${f.rows}×${f.cols}) — ${f.file}`}
                </option>
              ))}
            </select>
          )}
          <span className="se-grow" />
          <Button size="sm" variant="secondary" disabled={loading} onClick={() => void loadWorkspace(true)}>
            再読込
          </Button>
        </div>

        {error && <div className="se-browser__status is-err">{error}</div>}
        {statusMsg && <div className="se-browser__status" style={{ color: "#34d399" }}>{statusMsg}</div>}

        {loading ? (
          <p className="se-empty">ワークスペースの Sound Family とパラメータ表を読み込んでいます…</p>
        ) : tab === "matrix" ? (
          <div className="se-audit-list" style={{ padding: 12 }}>
            {!workspace || workspace.families.length === 0 ? (
              <p className="se-empty">
                このフォルダには <code>*.family.json</code> がありません。横断パラメータ表タブで既存 SE の一括調整を行えます。
              </p>
            ) : matrixLoading || !matrix ? (
              <p className="se-empty">2D マトリクスの全セルをレンダリング＆聴感距離解析しています…</p>
            ) : (
              <div>
                <div className="se-mono" style={{ fontSize: 11.5, marginBottom: 10, display: "flex", gap: 14, flexWrap: "wrap" }}>
                  <span>{`平均スコア: ${matrix.avgScore}`}</span>
                  <span>{`最小隣接判別距離: ${matrix.minAdjacentMargin.toFixed(3)} (閾値 ${matrix.threshold})`}</span>
                  <span style={{ color: matrix.ok ? "#34d399" : "#f87171" }}>
                    {matrix.ok ? "✓ 全セル契約・判別合格" : `⚠ 衝突 ${matrix.collisions.length} 件`}
                  </span>
                </div>

                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
                    <thead>
                      <tr>
                        <th style={{ padding: 6, border: "1px solid #334155", background: "#141c2d" }}>
                          {`${matrix.rowAxisLabel} \\ ${matrix.colAxisLabel}`}
                        </th>
                        {matrix.colHeaders.map((col, ci) => (
                          <th key={col.id} colSpan={ci < matrix.colHeaders.length - 1 ? 2 : 1} style={{ padding: 6, border: "1px solid #334155", background: "#141c2d" }}>
                            {col.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {matrix.rowHeaders.map((row, ri) => (
                        <Fragment key={row.id}>
                          <tr>
                            <th style={{ padding: 6, border: "1px solid #334155", background: "#141c2d", textAlign: "left" }}>
                              {row.label}
                            </th>
                            {matrix.colHeaders.map((col, ci) => {
                              const cell = matrix.cells.find((x) => x.rowIndex === ri && x.colIndex === ci);
                              const rightDist = hMap.get(`${ri}:${ci}`);
                              return (
                                <Fragment key={`${row.id}-${col.id}`}>
                                  <td style={{ padding: 4 }}>
                                    {cell && (
                                      <button
                                        type="button"
                                        data-testid={`family-cell-${cell.cellId}`}
                                        onClick={() => handleAuditionCell(cell.wavBase64, cell.cellId)}
                                        style={{
                                          width: "100%",
                                          textAlign: "left",
                                          padding: "8px 10px",
                                          borderRadius: 6,
                                          border: `1px solid ${cell.contractPassed ? "#334155" : "#ef4444"}`,
                                          background: "#161f33",
                                          color: "#e2e8f0",
                                          cursor: "pointer",
                                        }}
                                      >
                                        <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                                          <strong>{cell.cellId}</strong>
                                          <span className="se-mono" style={{ color: "#38bdf8" }}>{`${cell.grade} ${cell.score}`}</span>
                                        </div>
                                        <div className="se-mono" style={{ fontSize: 10.5, color: "#94a3b8", marginTop: 2 }}>
                                          {`${cell.lufs.toFixed(1)}LUFS · ${Math.round(cell.centroidHz)}Hz · A:${cell.attackMs.toFixed(0)}ms`}
                                        </div>
                                        <div style={{ fontSize: 10.5, marginTop: 2, color: cell.contractPassed ? "#4ade80" : "#f87171" }}>
                                          {cell.contractPassed ? "▶ 試聴 / 契約OK" : `⚠ 契約違反 (${cell.contractViolations.length})`}
                                        </div>
                                      </button>
                                    )}
                                  </td>
                                  {ci < matrix.colHeaders.length - 1 && (
                                    <td style={{ padding: 2, textAlign: "center", width: 46 }}>
                                      {rightDist !== undefined && (
                                        <span
                                          className="se-mono"
                                          style={{
                                            fontSize: 10,
                                            padding: "2px 4px",
                                            borderRadius: 4,
                                            color: rightDist < matrix.threshold ? "#f87171" : rightDist < matrix.threshold * 1.65 ? "#fbbf24" : "#4ade80",
                                          }}
                                        >
                                          {rightDist.toFixed(2)}
                                        </span>
                                      )}
                                    </td>
                                  )}
                                </Fragment>
                              );
                            })}
                          </tr>
                          {ri < matrix.rowHeaders.length - 1 && (
                            <tr>
                              <td style={{ textAlign: "center", fontSize: 10, color: "#64748b" }}>↕</td>
                              {matrix.colHeaders.map((col, ci) => {
                                const downDist = vMap.get(`${ri}:${ci}`);
                                return (
                                  <Fragment key={`gap-v-${ri}-${col.id}`}>
                                    <td style={{ textAlign: "center", padding: 2 }}>
                                      {downDist !== undefined && (
                                        <span
                                          className="se-mono"
                                          style={{
                                            fontSize: 10,
                                            color: downDist < matrix.threshold ? "#f87171" : downDist < matrix.threshold * 1.65 ? "#fbbf24" : "#4ade80",
                                          }}
                                        >
                                          {`↕ ${downDist.toFixed(2)}`}
                                        </span>
                                      )}
                                    </td>
                                    {ci < matrix.colHeaders.length - 1 && <td />}
                                  </Fragment>
                                );
                              })}
                            </tr>
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>

                {matrix.collisions.length > 0 && (
                  <div style={{ marginTop: 12, padding: 10, borderRadius: 6, background: "#2a1215", border: "1px solid #7f1d1d", fontSize: 11.5 }}>
                    <strong style={{ color: "#f87171" }}>聴感衝突ペアと分離ヒント:</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {matrix.collisions.slice(0, 4).map((c) => (
                        <li key={`${c.cellA}-${c.cellB}`}>{`${c.cellA} ↔ ${c.cellB} (d=${c.distance.toFixed(3)}): ${c.advice}`}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="se-audit-list" style={{ padding: 12 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
              <span className="se-muted" style={{ fontSize: 11.5 }}>一括相対編集:</span>
              <select
                className="se-browser__search"
                style={{ maxWidth: 180 }}
                value={targetParam}
                data-testid="family-batch-param-select"
                onChange={(e) => setTargetParam(e.target.value)}
              >
                {allParamNames.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="se-browser__search se-mono"
                style={{ maxWidth: 140 }}
                value={batchExpr}
                placeholder="+0.1 / *1.15 / 0.5"
                data-testid="family-batch-expr-input"
                onChange={(e) => setBatchExpr(e.target.value)}
              />
              <Button
                size="sm"
                variant="primary"
                disabled={applying || !targetParam || checkedFiles.size === 0 || !batchExpr.trim()}
                data-testid="family-batch-apply-btn"
                onClick={() => void handleBatchApply()}
              >
                {applying ? "適用中…" : `選択 ${checkedFiles.size} 件へ CST 一括適用`}
              </Button>
            </div>

            {workspace && workspace.tableRows.length > 0 ? (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
                  <thead>
                    <tr>
                      <th style={{ padding: 6, border: "1px solid #334155", background: "#141c2d" }}>選択</th>
                      <th style={{ padding: 6, border: "1px solid #334155", background: "#141c2d", textAlign: "left" }}>SE ファイル</th>
                      <th style={{ padding: 6, border: "1px solid #334155", background: "#141c2d" }}>尺(s)</th>
                      {allParamNames.slice(0, 8).map((p) => (
                        <th key={p} style={{ padding: 6, border: "1px solid #334155", background: "#141c2d" }}>
                          {p}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {workspace.tableRows.map((row) => (
                      <tr key={row.file} style={{ background: row.file === currentFileName ? "#1b2842" : undefined }}>
                        <td style={{ padding: 6, border: "1px solid #263248", textAlign: "center" }}>
                          <input
                            type="checkbox"
                            checked={checkedFiles.has(row.file)}
                            onChange={() => toggleFileCheck(row.file)}
                          />
                        </td>
                        <td style={{ padding: 6, border: "1px solid #263248" }}>
                          <button
                            type="button"
                            className="se-link-btn"
                            style={{ background: "none", border: "none", color: "#7dd3fc", cursor: "pointer", padding: 0 }}
                            onClick={() => {
                              onSwitchFile(row.file);
                              onClose();
                            }}
                          >
                            {row.name}
                          </button>
                        </td>
                        <td className="se-mono" style={{ padding: 6, border: "1px solid #263248", textAlign: "right" }}>
                          {row.duration.toFixed(2)}
                        </td>
                        {allParamNames.slice(0, 8).map((p) => (
                          <td key={p} className="se-mono" style={{ padding: 6, border: "1px solid #263248", textAlign: "right" }}>
                            {row.params[p] !== undefined ? String(row.params[p]!.value) : "—"}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="se-empty">作業フォルダに *.se.json が見つかりません。</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
