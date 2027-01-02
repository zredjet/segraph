// ビジュアル編集履歴タイムラインドロワー（任意時点の即試聴・スナップショット A/B 退避・復元）。

import { useMemo, useState, type ReactNode } from "react";
import {
  analyzeAudio,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  renderGraph,
  validateText,
  type DecodedAudio,
  type ParsedMotionData,
  type StereoBuffer,
} from "@segraph/core";
import { Button } from "../aizome/components";
import type { HistorySnapshot } from "../sync/document";
import type { SnapshotSlot } from "./state";

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function HistoryDrawer({
  entries,
  assets,
  partFiles,
  motionAsset,
  editable,
  onPreviewBuffer,
  onRestoreText,
  onSaveToSnapshot,
  onClose,
}: {
  entries: readonly HistorySnapshot[];
  assets?: ReadonlyMap<string, DecodedAudio>;
  partFiles?: Readonly<Record<string, string>>;
  motionAsset?: ParsedMotionData;
  editable: boolean;
  onPreviewBuffer: (buf: StereoBuffer, sr: number) => void;
  onRestoreText: (text: string, label: string) => void;
  onSaveToSnapshot: (slot: SnapshotSlot, text: string) => void;
  onClose: () => void;
}): ReactNode {
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [scores, setScores] = useState<Record<string, string>>({});
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // 最新が上に来るよう逆順表示
  const ordered = useMemo(() => [...entries].reverse(), [entries]);

  const handlePlay = (item: HistorySnapshot): void => {
    setErrMsg(null);
    try {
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
      const v = validateText(item.text, {
        audioLoader,
        ...(partLoader ? { partLoader } : {}),
        ...(motionAsset ? { motionAsset } : {}),
      });
      if (!v.graph || v.issues.some((i) => i.severity === "error")) {
        setErrMsg("この履歴時点は検証エラーを含むため試聴できません。");
        return;
      }
      const rendered = renderGraph(v.graph, { audioAssets });
      const st = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, v.graph.audio, {
        tonalGraph: hasActiveNoteSequencer(v.graph),
      });
      const sc = evaluateAudioScore(st);
      setScores((prev) => ({ ...prev, [item.id]: `${sc.score} ${sc.grade}` }));
      setPlayingId(item.id);
      onPreviewBuffer(rendered.buffer, v.graph.audio.sampleRate);
    } catch (e) {
      setErrMsg(`試聴エラー: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="se-browser-backdrop" onClick={onClose}>
      <aside
        className="se-browser-drawer"
        role="dialog"
        aria-label="ビジュアル編集履歴タイムライン"
        data-testid="history-drawer"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="se-browser__head">
          <div>
            <strong>ビジュアル履歴タイムライン</strong>
            <span className="se-muted" style={{ marginLeft: 8, fontSize: 11 }}>
              {ordered.length} ステップ
            </span>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            閉じる
          </Button>
        </div>

        <div className="se-browser__controls">
          <p className="se-muted" style={{ margin: 0, fontSize: 11.5 }}>
            過去の任意の編集状態を壊さずにその場で試聴し、気に入った時点をスナップショット A/B へ退避したり即復元できます。
          </p>
        </div>

        {errMsg && <div className="se-browser__status is-err">{errMsg}</div>}

        <div className="se-browser__list">
          {ordered.map((item) => {
            const isCur = item.kind === "current";
            const isPlay = playingId === item.id;
            return (
              <div
                key={item.id}
                className={`se-browser__row ${isCur ? "is-current" : ""} ${isPlay ? "is-playing" : ""}`}
                data-testid={`history-item-${item.id}`}
              >
                <button
                  type="button"
                  className={`se-browser__play ${isPlay ? "is-on" : ""}`}
                  data-testid={`history-play-${item.id}`}
                  title="この時点の音をその場で試聴"
                  onClick={() => handlePlay(item)}
                >
                  ▶
                </button>
                <div className="se-browser__meta">
                  <div className="se-browser__title">
                    <span>{item.label}</span>
                    {isCur && <span className="se-browser__kind is-workspace">現在</span>}
                    {item.kind === "future" && <span className="se-browser__kind">Redo</span>}
                    {scores[item.id] && <span className="se-hw-score se-mono">{scores[item.id]}</span>}
                  </div>
                  <p className="se-browser__desc se-mono">{formatTime(item.time)}</p>
                </div>
                <div className="se-browser__acts">
                  <button
                    type="button"
                    className="se-hw-pill"
                    title="スナップショット A へ退避"
                    onClick={() => onSaveToSnapshot("A", item.text)}
                  >
                    →A
                  </button>
                  <button
                    type="button"
                    className="se-hw-pill"
                    title="スナップショット B へ退避"
                    onClick={() => onSaveToSnapshot("B", item.text)}
                  >
                    →B
                  </button>
                  {!isCur && (
                    <button
                      type="button"
                      className="se-hw-btn"
                      disabled={!editable}
                      data-testid={`history-restore-${item.id}`}
                      onClick={() => {
                        onRestoreText(item.text, `履歴「${item.label}」へ復元`);
                        onClose();
                      }}
                    >
                      復元
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </aside>
    </div>
  );
}
