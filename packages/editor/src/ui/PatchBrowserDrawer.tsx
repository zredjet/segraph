// 即試聴付きパッチ＆サンプル・ブラウザ（93 種サンプル＋レシピ＋プリセット＋作業フォルダの検索＆クリック試聴）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  analyzeAudio,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  renderGraph,
  validateText,
  type EditorCatalogEntry,
  type StereoBuffer,
} from "@segraph/core";
import { Button } from "../aizome/components";
import type { Transport } from "../sync/transport";

const CATEGORIES = ["すべて", "シンセ", "打撃/戦闘", "魔法/SF", "UI/ジングル", "環境/物理", "ループ"] as const;

interface CachedPreview {
  readonly text: string;
  readonly buffer: StereoBuffer;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly score: number;
  readonly grade: string;
}

export function PatchBrowserDrawer({
  transport,
  editable,
  currentFileName,
  onPreviewBuffer,
  onSwitchWorkspaceFile,
  onLoadTextIntoCurrent,
  onCreatedFile,
  onClose,
}: {
  transport: Transport;
  editable: boolean;
  currentFileName: string;
  onPreviewBuffer: (buf: StereoBuffer, sr: number) => void;
  onSwitchWorkspaceFile: (fileName: string) => void;
  onLoadTextIntoCurrent: (text: string, label: string) => void;
  onCreatedFile: (fileName: string) => void;
  onClose: () => void;
}): ReactNode {
  const [items, setItems] = useState<readonly EditorCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<string>("すべて");
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [metaById, setMetaById] = useState<Record<string, { score: number; grade: string; durationMs: number }>>({});
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const cacheRef = useRef<Map<string, CachedPreview>>(new Map());

  useEffect(() => {
    let alive = true;
    if (!transport.catalog) {
      setLoading(false);
      setError("この接続モードではカタログ一覧を利用できません。");
      return;
    }
    setLoading(true);
    transport
      .catalog()
      .then((res) => {
        if (!alive) return;
        setItems(res.items);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [transport]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (category !== "すべて" && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [items, category, query]);

  const loadItemText = async (entry: EditorCatalogEntry): Promise<string | null> => {
    const cached = cacheRef.current.get(entry.id);
    if (cached) return cached.text;
    if (!transport.catalogItem) return null;
    const res = await transport.catalogItem(entry.id);
    return res.text;
  };

  const handlePrelisten = async (entry: EditorCatalogEntry): Promise<void> => {
    setStatusMsg(null);
    const cached = cacheRef.current.get(entry.id);
    if (cached) {
      setPlayingId(entry.id);
      onPreviewBuffer(cached.buffer, cached.sampleRate);
      return;
    }
    setBusyId(entry.id);
    try {
      const text = await loadItemText(entry);
      if (!text) return;
      const v = validateText(text);
      const hasErr = v.issues.some((i) => i.severity === "error");
      if (!v.graph || hasErr) {
        setStatusMsg(`試聴不可 (${entry.name}): 外部 WAV 参照または検証エラー`);
        return;
      }
      const rendered = renderGraph(v.graph);
      const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, v.graph.audio, {
        tonalGraph: hasActiveNoteSequencer(v.graph),
      });
      const sc = evaluateAudioScore(stats);
      const item: CachedPreview = {
        text,
        buffer: rendered.buffer,
        sampleRate: v.graph.audio.sampleRate,
        durationMs: Math.round(v.graph.audio.duration * 1000),
        score: sc.score,
        grade: sc.grade,
      };
      cacheRef.current.set(entry.id, item);
      setMetaById((prev) => ({ ...prev, [entry.id]: { score: sc.score, grade: sc.grade, durationMs: item.durationMs } }));
      setPlayingId(entry.id);
      onPreviewBuffer(item.buffer, item.sampleRate);
    } catch (err) {
      setStatusMsg(`試聴エラー: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenOrApply = async (entry: EditorCatalogEntry): Promise<void> => {
    if (entry.kind === "workspace") {
      onSwitchWorkspaceFile(`${entry.name}.se.json`);
      onClose();
      return;
    }
    if (!editable) return;
    setBusyId(entry.id);
    try {
      const text = await loadItemText(entry);
      if (!text) return;
      onLoadTextIntoCurrent(text, `パッチ読込: ${entry.name}`);
      onClose();
    } catch (err) {
      setStatusMsg(`読込エラー: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleForkNew = async (entry: EditorCatalogEntry): Promise<void> => {
    if (!transport.createFile) return;
    setBusyId(entry.id);
    try {
      const text = await loadItemText(entry);
      if (!text) return;
      const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
      const safeBase = entry.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const newName = `${safeBase}-${stamp}.se.json`;
      await transport.createFile({ name: newName, source: "text", text });
      onCreatedFile(newName);
      onClose();
    } catch (err) {
      setStatusMsg(`新規作成エラー: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="se-browser-backdrop" onClick={onClose}>
      <aside
        className="se-browser-drawer"
        role="dialog"
        aria-label="パッチ＆サンプル・ブラウザ"
        data-testid="patch-browser"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="se-browser__head">
          <div>
            <strong>パッチ＆サンプル・ブラウザ</strong>
            <span className="se-muted" style={{ marginLeft: 8, fontSize: 11 }}>
              {filtered.length} / {items.length} 件
            </span>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            閉じる
          </Button>
        </div>

        <div className="se-browser__controls">
          <input
            type="text"
            className="se-browser__search"
            placeholder="名前・説明・タグで検索（例: westcoast, 爆発, UI, loop…）"
            value={query}
            data-testid="patch-browser-search"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") onClose();
            }}
          />
          <div className="se-browser__cats">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                className={`se-hw-btn ${category === c ? "is-active" : ""}`}
                data-testid={`browser-cat-${c}`}
                onClick={() => setCategory(c)}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        {statusMsg && <div className="se-browser__status">{statusMsg}</div>}
        {error && <div className="se-browser__status is-err">{error}</div>}

        <div className="se-browser__list">
          {loading ? (
            <p className="se-empty">カタログを読み込んでいます…</p>
          ) : filtered.length === 0 ? (
            <p className="se-empty">該当するパッチが見つかりません。</p>
          ) : (
            filtered.map((entry) => {
              const meta = metaById[entry.id];
              const isBusy = busyId === entry.id;
              const isPlay = playingId === entry.id;
              const isCurrent = entry.kind === "workspace" && `${entry.name}.se.json` === currentFileName;
              return (
                <div
                  key={entry.id}
                  className={`se-browser__row ${isPlay ? "is-playing" : ""} ${isCurrent ? "is-current" : ""}`}
                  data-testid={`browser-item-${entry.name}`}
                >
                  <button
                    type="button"
                    className={`se-browser__play ${isPlay ? "is-on" : ""}`}
                    disabled={isBusy}
                    data-testid={`browser-play-${entry.name}`}
                    title="開いているファイルを変更せずにその場で即試聴"
                    onClick={() => void handlePrelisten(entry)}
                  >
                    {isBusy ? "…" : "▶"}
                  </button>
                  <div className="se-browser__meta">
                    <div className="se-browser__title">
                      <span className="se-mono">{entry.name}</span>
                      <span className={`se-browser__kind is-${entry.kind}`}>{entry.kind}</span>
                      <span className="se-browser__cat">{entry.category}</span>
                      {meta && (
                        <span className="se-hw-score se-mono">{`${meta.score} ${meta.grade} · ${meta.durationMs}ms`}</span>
                      )}
                    </div>
                    {entry.description && <p className="se-browser__desc">{entry.description}</p>}
                  </div>
                  <div className="se-browser__acts">
                    <button
                      type="button"
                      className="se-hw-btn"
                      disabled={isBusy || (!editable && entry.kind !== "workspace")}
                      data-testid={`browser-load-${entry.name}`}
                      title={entry.kind === "workspace" ? "このファイルへ切替" : "現在のファイルへこのパッチを読み込む（Undo 可能）"}
                      onClick={() => void handleOpenOrApply(entry)}
                    >
                      {entry.kind === "workspace" ? "開く" : "適用"}
                    </button>
                    {transport.createFile && entry.kind !== "workspace" && (
                      <button
                        type="button"
                        className="se-hw-pill"
                        disabled={isBusy}
                        title="このパッチを元に新しい .se.json を複製作成"
                        onClick={() => void handleForkNew(entry)}
                      >
                        +複製
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
