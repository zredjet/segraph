// 映像・スプライトシート・fxgraph (*.fx.json) タイムライン同期プレビュー＆キューマーカー管理（A1）。

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../aizome/components";
import { useAudioSnapshot, useEditor, useUi, type SyncCueMarker } from "./state";

type SyncMedia =
  | { kind: "video"; name: string; url: string }
  | { kind: "sprite"; name: string; url: string; cols: number; rows: number; fps: number }
  | { kind: "fx"; name: string; fps: number; frames: number; durationMs: number };

function parseFxJsonEvents(rawText: string, fileName: string): { media: SyncMedia; markers: SyncCueMarker[] } | null {
  try {
    const obj = JSON.parse(rawText) as Record<string, unknown>;
    const canvas = (obj.canvas && typeof obj.canvas === "object" ? obj.canvas : obj) as Record<string, unknown>;
    const fps = typeof canvas.fps === "number" && canvas.fps > 0 ? canvas.fps : 24;
    const frames = typeof canvas.frames === "number" && canvas.frames > 0 ? canvas.frames : 24;
    const durationMs = Math.round((frames / fps) * 1000);
    const markers: SyncCueMarker[] = [];
    const rawEvents = obj.events;
    if (rawEvents && typeof rawEvents === "object" && !Array.isArray(rawEvents)) {
      for (const [name, val] of Object.entries(rawEvents as Record<string, unknown>)) {
        if (typeof val === "number" && Number.isFinite(val)) {
          markers.push({ id: `fx-${name}-${val}`, label: name, timeSec: Number((val / fps).toFixed(4)) });
        }
      }
    } else if (Array.isArray(rawEvents)) {
      rawEvents.forEach((item, idx) => {
        if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          const name = typeof rec.name === "string" ? rec.name : `ev${idx + 1}`;
          const frame = typeof rec.frame === "number" ? rec.frame : 0;
          const timeSec = typeof rec.timeMs === "number" ? rec.timeMs / 1000 : frame / fps;
          markers.push({ id: `fx-${idx}`, label: name, timeSec: Number(timeSec.toFixed(4)) });
        }
      });
    }
    markers.sort((a, b) => a.timeSec - b.timeSec);
    return { media: { kind: "fx", name: fileName, fps, frames, durationMs }, markers };
  } catch {
    return null;
  }
}

export function SyncStagePanel({
  duration,
  onClose,
}: {
  duration: number;
  onClose: () => void;
}): ReactNode {
  const { ui, engine } = useEditor();
  const { syncMarkers } = useUi();
  const snap = useAudioSnapshot();

  const [media, setMedia] = useState<SyncMedia | null>(null);
  const [markerLabel, setMarkerLabel] = useState("Hit");
  const [err, setErr] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  // Blob URL 解放
  useEffect(() => {
    return () => {
      if (media && (media.kind === "video" || media.kind === "sprite")) {
        URL.revokeObjectURL(media.url);
      }
    };
  }, [media]);

  // 再生ヘッドと動画フレームをミリ秒同期
  useEffect(() => {
    if (media?.kind !== "video" || !videoRef.current) return;
    const vid = videoRef.current;
    if (Math.abs(vid.currentTime - snap.playheadSec) > 0.04) {
      try {
        vid.currentTime = Math.max(0, Math.min(vid.duration || duration, snap.playheadSec));
      } catch {
        // メタデータ未読込時は無視
      }
    }
  }, [media, snap.playheadSec, duration]);

  const handleLoadFile = async (file: File): Promise<void> => {
    setErr(null);
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".json")) {
      const txt = await file.text();
      const parsed = parseFxJsonEvents(txt, file.name);
      if (!parsed) {
        setErr("JSON を fxgraph タイムラインとして解釈できませんでした。");
        return;
      }
      setMedia(parsed.media);
      if (parsed.markers.length > 0) {
        ui.set({ syncMarkers: parsed.markers });
      }
      return;
    }
    if (/\.(mp4|webm|mov|m4v)$/.test(lower) || file.type.startsWith("video/")) {
      const url = URL.createObjectURL(file);
      setMedia({ kind: "video", name: file.name, url });
      return;
    }
    if (/\.(png|jpg|jpeg|webp|gif)$/.test(lower) || file.type.startsWith("image/")) {
      const url = URL.createObjectURL(file);
      setMedia({ kind: "sprite", name: file.name, url, cols: 8, rows: 1, fps: 24 });
      return;
    }
    setErr("対応形式: MP4 / WebM 動画・PNG スプライトシート・*.fx.json");
  };

  const addMarkerAt = (sec: number): void => {
    const cleanSec = Number(Math.max(0, Math.min(duration, sec)).toFixed(3));
    const lbl = markerLabel.trim() || `Cue ${syncMarkers.length + 1}`;
    const next: SyncCueMarker[] = [
      ...syncMarkers,
      { id: `cue-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label: lbl, timeSec: cleanSec },
    ].sort((a, b) => a.timeSec - b.timeSec);
    ui.set({ syncMarkers: next });
  };

  const removeMarker = (id: string): void => {
    ui.set({ syncMarkers: syncMarkers.filter((m) => m.id !== id) });
  };

  const totalDur = Math.max(0.05, duration);
  const spriteFrame =
    media?.kind === "sprite"
      ? Math.floor(snap.playheadSec * media.fps) % Math.max(1, media.cols * media.rows)
      : 0;

  return (
    <div className="se-sync-panel" data-testid="sync-stage-panel">
      <input
        ref={fileInputRef}
        type="file"
        accept=".mp4,.webm,.mov,.png,.jpg,.webp,.json,video/*,image/*"
        style={{ display: "none" }}
        data-testid="sync-file-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleLoadFile(f);
          e.target.value = "";
        }}
      />
      <div className="se-sync-panel__head">
        <strong className="se-mono" style={{ fontSize: 11, color: "#fbbf24" }}>
          🎬 映像 / VFX 同期ステージ
        </strong>
        <Button size="sm" variant="secondary" onClick={() => fileInputRef.current?.click()}>
          動画 / PNG / .fx.json 読込
        </Button>
        <input
          type="text"
          className="se-sync-marker-input"
          value={markerLabel}
          aria-label="キューマーカー名"
          onChange={(e) => setMarkerLabel(e.target.value)}
        />
        <Button
          size="sm"
          variant="secondary"
          data-testid="sync-add-marker-btn"
          title="現在再生位置（停止時は 100ms 刻み）にキューマーカーを打つ（レイヤータイムラインへ磁力スナップ）"
          onClick={() => addMarkerAt(snap.playing ? snap.playheadSec : Math.min(totalDur * 0.8, (syncMarkers.length + 1) * 0.12))}
        >
          + マーカー追加
        </Button>
        {syncMarkers.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => ui.set({ syncMarkers: [] })}>
            全消去
          </Button>
        )}
        <span className="se-grow" />
        <button type="button" className="se-hw-x" onClick={onClose} title="同期ステージを閉じる">
          ×
        </button>
      </div>

      {err && <div className="se-browser__status is-err">{err}</div>}

      <div className="se-sync-panel__body">
        {media?.kind === "video" && (
          <div className="se-sync-media">
            <video ref={videoRef} src={media.url} muted playsInline className="se-sync-video" />
            <span className="se-mono se-muted" style={{ fontSize: 10 }}>{media.name}</span>
          </div>
        )}
        {media?.kind === "sprite" && (
          <div className="se-sync-media">
            <div
              className="se-sync-sprite"
              style={{
                backgroundImage: `url(${media.url})`,
                backgroundSize: `${media.cols * 100}% ${media.rows * 100}%`,
                backgroundPosition: `${media.cols > 1 ? ((spriteFrame % media.cols) / (media.cols - 1)) * 100 : 0}% ${media.rows > 1 ? (Math.floor(spriteFrame / media.cols) / (media.rows - 1)) * 100 : 0}%`,
              }}
            />
            <div className="se-sync-sprite-ctrl se-mono">
              <span>{`F:${spriteFrame + 1}/${media.cols * media.rows}`}</span>
              <label>
                列
                <input
                  type="number"
                  min={1}
                  max={32}
                  value={media.cols}
                  onChange={(e) => setMedia({ ...media, cols: Math.max(1, Number(e.target.value) || 1) })}
                />
              </label>
              <label>
                FPS
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={media.fps}
                  onChange={(e) => setMedia({ ...media, fps: Math.max(1, Number(e.target.value) || 24) })}
                />
              </label>
            </div>
          </div>
        )}
        {media?.kind === "fx" && (
          <div className="se-sync-fx-badge se-mono">
            <span>{`VFX: ${media.name}`}</span>
            <span>{`${media.fps}fps · ${media.frames}f (${media.durationMs}ms)`}</span>
            <span>{`現在フレーム: ${Math.min(media.frames, Math.floor(snap.playheadSec * media.fps))}f`}</span>
          </div>
        )}

        {/* キューマーカー・タイムラインバー（クリックで即その時点から頭出し再生） */}
        <div className="se-sync-track-wrap">
          <div
            className="se-sync-track"
            data-testid="sync-cue-track"
            title="クリックで頭出し再生 / ダブルクリックでマーカー追加"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
              engine.play(frac * totalDur);
            }}
            onDoubleClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
              addMarkerAt(frac * totalDur);
            }}
          >
            {syncMarkers.map((m) => {
              const pct = Math.max(0, Math.min(100, (m.timeSec / totalDur) * 100));
              return (
                <div
                  key={m.id}
                  className="se-sync-pin"
                  style={{ left: `${pct}%` }}
                  data-testid={`sync-marker-${m.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    engine.play(m.timeSec);
                  }}
                >
                  <span className="se-sync-pin__tag se-mono">
                    {`${m.label} ${Math.round(m.timeSec * 1000)}ms`}
                    <button
                      type="button"
                      className="se-sync-pin__x"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeMarker(m.id);
                      }}
                    >
                      ×
                    </button>
                  </span>
                </div>
              );
            })}
            <div
              className="se-sync-head"
              style={{ left: `${Math.max(0, Math.min(100, (snap.playheadSec / totalDur) * 100))}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
