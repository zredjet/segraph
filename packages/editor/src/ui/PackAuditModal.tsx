// フォルダ横断「サウンドパック音量バランス＆品質監査ボード」（C10）。

import { useEffect, useState, type ReactNode } from "react";
import { renderGraph, validateText, type EditorAuditItem, type StereoBuffer } from "@segraph/core";
import { Button } from "../aizome/components";
import type { Transport } from "../sync/transport";

const TARGET_LUFS_PRESETS = [-14, -16, -18, -22] as const;

export function PackAuditModal({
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
  const [items, setItems] = useState<EditorAuditItem[]>([]);
  const [dir, setDir] = useState("");
  const [loading, setLoading] = useState(true);
  const [targetLufs, setTargetLufs] = useState<number>(-16);
  const [busyFile, setBusyFile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAudit = async (): Promise<void> => {
    if (!transport.auditWorkspace) {
      setError("この環境ではフォルダ監査 API を利用できません。");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await transport.auditWorkspace();
      setDir(res.dir);
      setItems(res.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePreviewFile = async (item: EditorAuditItem): Promise<void> => {
    if (!transport.catalogItem) return;
    setBusyFile(item.file);
    try {
      const res = await transport.catalogItem(`workspace:${item.name}`);
      const v = validateText(res.text);
      if (v.graph) {
        const rendered = renderGraph(v.graph);
        onPreviewBuffer(rendered.buffer, v.graph.audio.sampleRate);
      }
    } catch {
      // 試聴不可は無視
    } finally {
      setBusyFile(null);
    }
  };

  const handleNormalize = async (item: EditorAuditItem): Promise<void> => {
    if (!transport.auditNormalize) return;
    setBusyFile(item.file);
    setError(null);
    try {
      const updated = await transport.auditNormalize(item.file, targetLufs);
      setItems((prev) => prev.map((x) => (x.file === updated.file ? updated : x)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyFile(null);
    }
  };

  // LUFS バー計算（-36..-4 LUFS を 0..100% にマップ）
  const lufsToPct = (lufs: number): number => Math.max(2, Math.min(100, ((lufs + 36) / 32) * 100));
  const targetPct = lufsToPct(targetLufs);

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="se-modal se-audit-modal" role="dialog" aria-label="サウンドパック音量＆品質監査ボード" data-testid="pack-audit-modal">
        <div className="se-modal__head">
          <div>
            <strong>サウンドパック音量＆品質監査ボード</strong>
            <span className="se-mono se-muted" style={{ marginLeft: 8, fontSize: 10.5 }}>
              {dir}
            </span>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            閉じる
          </Button>
        </div>

        <div className="se-var-toolbar">
          <span className="se-muted" style={{ fontSize: 11.5 }}>目標ラウドネス基準線:</span>
          <div className="se-seg">
            {TARGET_LUFS_PRESETS.map((v) => (
              <button
                key={v}
                type="button"
                className={`se-seg__btn ${targetLufs === v ? "is-active" : ""}`}
                onClick={() => setTargetLufs(v)}
              >
                {`${v} LUFS`}
              </button>
            ))}
          </div>
          <span className="se-grow" />
          <Button size="sm" variant="secondary" disabled={loading} onClick={() => void loadAudit()}>
            再計測
          </Button>
        </div>

        {error && <div className="se-browser__status is-err">{error}</div>}

        <div className="se-audit-list">
          {loading ? (
            <p className="se-empty">作業フォルダ内の全 .se.json をレンダリング監査しています…</p>
          ) : items.length === 0 ? (
            <p className="se-empty">対象ファイルが見つかりません。</p>
          ) : (
            items.map((item) => {
              const delta = item.lufs > -90 ? item.lufs - targetLufs : 0;
              const outOfSpec = Math.abs(delta) > 3.5;
              const isCur = item.file === currentFileName;
              const isBusy = busyFile === item.file;
              return (
                <div
                  key={item.file}
                  className={`se-audit-row ${isCur ? "is-current" : ""} ${item.error ? "is-err" : ""}`}
                  data-testid={`audit-row-${item.name}`}
                >
                  <button
                    type="button"
                    className="se-browser__play"
                    disabled={isBusy || Boolean(item.error)}
                    title="その場で試聴"
                    onClick={() => void handlePreviewFile(item)}
                  >
                    ▶
                  </button>
                  <div className="se-audit-name">
                    <span className="se-mono">{item.name}</span>
                    <span className="se-muted" style={{ fontSize: 10 }}>
                      {item.error ?? `${item.durationMs}ms · Mono -${item.monoLossDb}dB · Phone -${item.phoneLossDb}dB`}
                    </span>
                  </div>
                  <div className="se-audit-bar-wrap" title={`実測 ${item.lufs} LUFS（目標 ${targetLufs} LUFS と ${delta >= 0 ? "+" : ""}${delta.toFixed(1)} dB）`}>
                    <div className="se-audit-bar-track">
                      <div
                        className={`se-audit-bar-fill ${outOfSpec ? "is-warn" : ""}`}
                        style={{ width: `${item.lufs > -90 ? lufsToPct(item.lufs) : 0}%` }}
                      />
                      <div className="se-audit-target-line" style={{ left: `${targetPct}%` }} />
                    </div>
                    <span className={`se-mono se-audit-lufs ${outOfSpec ? "is-warn" : ""}`}>
                      {item.lufs > -90 ? `${item.lufs.toFixed(1)} LUFS` : "無音"}
                    </span>
                  </div>
                  <span className="se-hw-score se-mono">{`${item.score} ${item.grade}`}</span>
                  <div className="se-browser__acts">
                    <button
                      type="button"
                      className="se-hw-btn"
                      disabled={isBusy || Boolean(item.error) || Math.abs(delta) < 0.8}
                      data-testid={`audit-norm-${item.name}`}
                      title={`目標 ${targetLufs} LUFS へ CST ゲイン補正を適用`}
                      onClick={() => void handleNormalize(item)}
                    >
                      {`${targetLufs}へ補正`}
                    </button>
                    <button
                      type="button"
                      className="se-hw-pill"
                      onClick={() => {
                        onSwitchFile(item.file);
                        onClose();
                      }}
                    >
                      開く
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
