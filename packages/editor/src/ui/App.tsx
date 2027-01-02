// segraph ローカル GUI エディタのルート画面（Aizome 2 画面構成：調整 / グラフ）。

import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ErrorInfo, type ReactNode } from "react";
import { autoFixGraphText, decodeWav, evaluateAudioScore, morphGraphTexts, type AudioFileEntry, type DecodedAudio, type Issue } from "@segraph/core";
import { Alert, Badge, Button, Icon } from "../aizome/components";
import { attachMidiController } from "../audio/midi";
import { buildModel, issueNode, type GraphModel } from "../model/graph";
import type { DocState, EditOp, Notice } from "../sync/document";
import type { Transport } from "../sync/transport";
import { ExportStudioModal } from "./ExportStudioModal";
import { ExpressiveLabModal } from "./ExpressiveLabModal";
import { FamilyStudioModal } from "./FamilyStudioModal";
import { GraphScreen } from "./GraphScreen";
import { HistoryDrawer } from "./HistoryDrawer";
import { NewFileModal } from "./NewFileModal";
import { PackAuditModal } from "./PackAuditModal";
import { PatchBrowserDrawer } from "./PatchBrowserDrawer";
import { RackScreen } from "./RackScreen";
import {
  EditorContext,
  SNAPSHOT_SLOTS,
  SessionContext,
  useAudioSnapshot,
  useEditor,
  useUi,
  type Editor,
  type Session,
  type SnapshotSlot,
} from "./state";
import { TuneScreen } from "./TuneScreen";

/** グラフ内の `audio.load` が参照する WAV をサーバーから取得・デコードしてキャッシュする。 */
function useAudioAssets(transport: Transport, entries: Record<string, AudioFileEntry>): ReadonlyMap<string, DecodedAudio> {
  const [cache] = useState(() => new Map<string, DecodedAudio>());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    for (const entry of Object.values(entries)) {
      if (!("key" in entry) || cache.has(entry.key)) continue;
      const { key } = entry;
      transport.audio(key).then(
        (bytes) => {
          const decoded = decodeWav(bytes);
          if (decoded.ok) {
            cache.set(key, decoded.audio);
            if (!cancelled) setTick((c) => c + 1);
          }
        },
        () => undefined,
      );
    }
    return () => {
      cancelled = true;
    };
  }, [cache, entries, transport]);

  return useMemo(() => {
    const out = new Map<string, DecodedAudio>();
    for (const [relPath, entry] of Object.entries(entries)) {
      if (!("key" in entry)) continue;
      const asset = cache.get(entry.key);
      if (asset) out.set(relPath, asset);
    }
    return out;
    // tick でデコード完了時の再計算を駆動
  }, [cache, entries, tick]);
}

export function App({ editor, transport }: { editor: Editor; transport: Transport }): ReactNode {
  const doc = useSyncExternalStore(editor.doc.subscribe, editor.doc.getState, editor.doc.getState);
  const [draft, setDraft] = useState<EditOp | null>(null);

  const text = useMemo(() => {
    if (!draft || !doc.editable) return doc.text;
    try {
      return draft.apply(doc.text);
    } catch {
      return doc.text;
    }
  }, [draft, doc.text, doc.editable]);

  const assets = useAudioAssets(transport, doc.audioFiles);
  const beforeEntries = useMemo(() => doc.beforeExternalAudioFiles ?? {}, [doc.beforeExternalAudioFiles]);
  const beforeAssets = useAudioAssets(transport, beforeEntries);

  const model = useMemo(
    () => (text === "" ? null : buildModel(text, doc.audioFiles, assets, doc.partFiles, doc.motionAsset, doc.motionError)),
    [text, doc.audioFiles, assets, doc.partFiles, doc.motionAsset, doc.motionError],
  );
  const beforeModel = useMemo(
    () =>
      doc.beforeExternalText !== null
        ? buildModel(
            doc.beforeExternalText,
            doc.beforeExternalAudioFiles ?? doc.audioFiles,
            doc.beforeExternalAudioFiles ? beforeAssets : assets,
            doc.beforeExternalPartFiles ?? doc.partFiles,
            doc.beforeExternalMotionAsset ?? doc.motionAsset,
            doc.motionError,
          )
        : null,
    [
      doc.beforeExternalText,
      doc.beforeExternalAudioFiles,
      doc.beforeExternalPartFiles,
      doc.beforeExternalMotionAsset,
      doc.audioFiles,
      beforeAssets,
      assets,
      doc.partFiles,
      doc.motionAsset,
      doc.motionError,
    ],
  );

  // 比較スナップショットが消えたら比較モード解除
  useEffect(() => {
    if (doc.beforeExternalText === null && editor.ui.getState().compareBefore) {
      editor.ui.set({ compareBefore: false });
    }
  }, [doc.beforeExternalText, editor.ui]);

  // ソロ対象ノードがグラフから消えたら解除
  useEffect(() => {
    const solo = editor.ui.getState().soloNodeId;
    if (solo !== null && model && !model.nodes.some((n) => n.id === solo)) {
      editor.ui.set({ soloNodeId: null });
    }
  }, [model, editor.ui]);

  // 検証通過グラフを DSP レンダリング（ブラウザでは Web Worker 非同期・SSR では同期）
  useLayoutEffect(() => {
    if (model?.compiled) {
      editor.engine.setGraphAsync(text, model.compiled, assets, doc.partFiles, doc.motionAsset, doc.motionError);
    }
  }, [editor.engine, text, model?.compiled, assets, doc.partFiles, doc.motionAsset, doc.motionError]);

  // Web MIDI 機器を自動検出してリアルタイム音階・ベロシティ試聴に対応
  useEffect(() => {
    const ctrl = attachMidiController({
      onNoteOn: (semi, vel) => {
        editor.engine.triggerPitchedOneShot(semi, vel);
        editor.ui.set({ lastPlayedSemitone: semi });
      },
      onStatus: (deviceName) => {
        editor.ui.set({ midiDevice: deviceName });
      },
    });
    return () => ctrl.dispose();
  }, [editor.engine, editor.ui]);

  useLayoutEffect(() => {
    editor.engine.setBeforeGraph(beforeModel?.compiled ?? null, doc.beforeExternalAudioFiles ? beforeAssets : assets);
  }, [editor.engine, beforeModel?.compiled, doc.beforeExternalAudioFiles, beforeAssets, assets]);

  const edit = useCallback(
    (op: EditOp): string | null => {
      setDraft(null);
      try {
        editor.doc.edit(op);
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    [editor.doc],
  );

  const session = useMemo<Session | null>(
    () => (model ? { model, assets, editable: doc.editable, edit, preview: setDraft, transport } : null),
    [model, assets, doc.editable, edit, transport],
  );

  return (
    <EditorContext.Provider value={editor}>
      <div className="se-app" data-phase={doc.phase} data-sync={doc.sync}>
        <TopBar doc={doc} model={model} assets={assets} transport={transport} onPreview={setDraft} />
        <Banners doc={doc} hasContent={model !== null} />
        {session ? (
          <SessionContext.Provider value={session}>
            <EditorErrorBoundary
              resetKey={`${doc.path}:${doc.text.length}`}
              canUndo={doc.canUndo && doc.editable}
              onUndo={() => {
                editor.ui.set({ selection: [] });
                editor.doc.undo();
              }}
            >
              <Screens key={doc.path} />
            </EditorErrorBoundary>
          </SessionContext.Provider>
        ) : (
          <main className="se-main">{doc.phase === "loading" && <p className="se-empty">読み込んでいます…</p>}</main>
        )}
        <Notices notices={doc.notices} canCompare={doc.beforeExternalText !== null} />
      </div>
    </EditorContext.Provider>
  );
}

interface ErrorBoundaryProps {
  resetKey: string;
  canUndo: boolean;
  onUndo: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

class EditorErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[segraph editor] 画面描画エラー:", error, info.componentStack);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <main className="se-main" style={{ padding: 24, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ maxWidth: 520, width: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
          <Alert tone="danger" title="エディタ画面の描画中にエラーが発生しました">
            <p style={{ margin: "4px 0 8px" }}>{this.state.error.message}</p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button size="sm" variant="primary" onClick={() => this.setState({ error: null })}>
                再表示
              </Button>
              {this.props.canUndo && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    this.props.onUndo();
                    this.setState({ error: null });
                  }}
                >
                  直前の編集を元に戻す
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => window.location.reload()}>
                ページを再読み込み
              </Button>
            </div>
          </Alert>
        </div>
      </main>
    );
  }
}

function Screens(): ReactNode {
  const { screen } = useUi();
  if (screen === "tune") return <TuneScreen />;
  if (screen === "rack") return <RackScreen />;
  return <GraphScreen />;
}

const PC_PIANO_KEYS: Readonly<Record<string, number>> = {
  z: 0,
  s: 1,
  x: 2,
  d: 3,
  c: 4,
  v: 5,
  g: 6,
  b: 7,
  h: 8,
  n: 9,
  j: 10,
  m: 11,
  ",": 12,
};

function TopBar({
  doc,
  model,
  assets,
  transport,
  onPreview,
}: {
  doc: DocState;
  model: GraphModel | null;
  assets: ReadonlyMap<string, DecodedAudio>;
  transport: Transport;
  onPreview: (op: EditOp | null) => void;
}): ReactNode {
  const { ui, doc: store, engine } = useEditor();
  const { screen, theme, randomPitch, keyboardPlay, snapshots, activeSnapshot } = useUi();
  const audioSnap = useAudioSnapshot();
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [familyOpen, setFamilyOpen] = useState(false);
  const [labOpen, setLabOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [morphOpen, setMorphOpen] = useState(false);
  const [morphT, setMorphT] = useState(0.5);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const fileKey = doc.path || "__default__";
  const fileSnaps = snapshots[fileKey] ?? {};

  const errors = model?.errors.length ?? 0;
  const warnings = model?.warnings.length ?? 0;
  const bundle = useMemo(() => engine.getCurrent(), [engine, audioSnap.version]);
  const qualityScore = useMemo(() => (bundle ? evaluateAudioScore(bundle.stats) : null), [bundle]);
  const audioWarningsCount = bundle?.stats.warnings.length ?? 0;

  const handleSnapshotClick = (slot: SnapshotSlot, overwrite: boolean): void => {
    if (!doc.text) return;
    const saved = fileSnaps[slot];
    const curMetrics =
      qualityScore && bundle ? { score: qualityScore.score, lufs: bundle.stats.summary.lufs } : undefined;
    if (!saved || overwrite) {
      ui.saveSnapshot(fileKey, slot, doc.text, curMetrics);
      return;
    }
    if (!doc.editable) return;
    if (curMetrics) {
      ui.set({ snapshotBaseline: { slot: activeSnapshot ?? slot, ...curMetrics } });
    }
    store.edit({
      label: `スナップショット ${slot} を復元`,
      apply: () => saved,
    });
    ui.set({ activeSnapshot: slot });
  };

  const handleAutoFix = useCallback(() => {
    if (!doc.editable || !doc.text) return;
    const assetRecord: Record<string, DecodedAudio> = {};
    for (const [k, v] of assets) assetRecord[k] = v;
    const audioLoader = (relPath: string) => {
      const hit = assetRecord[relPath];
      return hit ? ({ ok: true, audio: hit } as const) : ({ ok: false, message: `音声が見つかりません: ${relPath}` } as const);
    };
    const partLoader =
      Object.keys(doc.partFiles).length > 0
        ? (relPath: string) => {
            const hit = doc.partFiles[relPath];
            return hit !== undefined
              ? ({ ok: true, text: hit, resolvedKey: relPath } as const)
              : ({ ok: false, message: `外部部品が見つかりません: ${relPath}` } as const);
          }
        : undefined;
    const res = autoFixGraphText(doc.text, {
      audioAssets: assetRecord,
      audioLoader,
      ...(partLoader ? { partLoader } : {}),
      ...(doc.motionAsset ? { motionAsset: doc.motionAsset } : {}),
    });
    if (res.changed && !res.error) {
      store.edit({
        label: `音響警告を自動修復 (${res.actions.length} 件)`,
        apply: () => res.text,
      });
    }
  }, [assets, doc.editable, doc.motionAsset, doc.partFiles, doc.text, store]);

  // グローバルキーボードショートカット（Space 再生 / R 連打 / Cmd+Z Undo / Cmd+Shift+Z Redo / ? ヘルプ）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const hasOpenDialog = typeof document !== "undefined" && document.querySelector('[role="dialog"]') !== null;
      if (hasOpenDialog || target?.closest('[role="dialog"]')) return;
      const inText =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        if (inText) return;
        event.preventDefault();
        if (event.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || inText) return;

      if (event.key === " " || event.code === "Space") {
        if (target?.closest('button, a, [role="switch"]')) return;
        event.preventDefault();
        engine.togglePlay();
        return;
      }
      if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        engine.triggerOneShot(randomPitch);
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      // Rack 画面では Z..M / , で 1 オクターブ PC 鍵盤演奏
      if (screen === "rack" && keyboardPlay && !event.repeat) {
        const semi = PC_PIANO_KEYS[event.key.toLowerCase()];
        if (semi !== undefined) {
          event.preventDefault();
          engine.triggerPitchedOneShot(semi);
          ui.set({ lastPlayedSemitone: semi });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [store, engine, ui, randomPitch, screen, keyboardPlay]);

  const syncText = !doc.editable
    ? "編集不可"
    : doc.sync === "synced"
      ? "同期済み"
      : doc.sync === "saving"
        ? "書き込み中…"
        : "接続切断";

  return (
    <header className="se-bar">
      <span className="se-bar__brand">segraph</span>

      <div className="se-bar__tabs" role="group" aria-label="画面切替">
        <button
          type="button"
          className="se-bar__tab"
          aria-pressed={screen === "tune"}
          data-testid="tab-tune"
          onClick={() => ui.set({ screen: "tune" })}
        >
          調整
        </button>
        <button
          type="button"
          className="se-bar__tab"
          aria-pressed={screen === "rack"}
          data-testid="tab-rack"
          onClick={() => ui.set({ screen: "rack" })}
        >
          シンセ
        </button>
        <button
          type="button"
          className="se-bar__tab"
          aria-pressed={screen === "graph"}
          data-testid="tab-graph"
          onClick={() => ui.set({ screen: "graph" })}
        >
          グラフ
        </button>
      </div>

      <span className="se-bar__rule" />

      <div className="se-bar__file-wrap">
        {doc.files.length > 1 ? (
          <button
            type="button"
            className="se-bar__file-btn"
            aria-haspopup="menu"
            aria-expanded={fileMenuOpen}
            onClick={() => setFileMenuOpen((v) => !v)}
          >
            <span className="se-mono">{doc.name}</span>
            <Icon name="chevron-down" size={14} />
          </button>
        ) : (
          <span className="se-bar__file se-mono">{doc.name}</span>
        )}
        {fileMenuOpen && (
          <div className="se-popover se-popover--start" role="menu">
            {doc.files.map((name) => (
              <button
                key={name}
                type="button"
                className={`se-menu-item se-mono ${name === doc.name ? "is-active" : ""}`}
                onClick={() => {
                  setFileMenuOpen(false);
                  if (name === doc.name) return;
                  engine.stop();
                  ui.set({ selection: [], soloNodeId: null, compareBefore: false, activeSnapshot: null });
                  void store.switchFile(name);
                }}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>

      {transport.catalog && (
        <button
          type="button"
          className="se-bar__file-btn"
          data-testid="open-browser-btn"
          onClick={() => setBrowserOpen(true)}
          title="サンプル・プリセット・作業ファイルを検索して即試聴"
        >
          ブラウザ
        </button>
      )}

      {transport.createFile && (
        <button type="button" className="se-bar__file-btn" onClick={() => setNewOpen(true)} title="新しい SE グラフを作成">
          <Icon name="plus" size={14} />
          新規
        </button>
      )}

      {model?.description && <span className="se-bar__desc">{model.description}</span>}

      <span className="se-grow" />

      {doc.text && (
        <div className="se-snap-bar" role="group" aria-label="A/B/C/D スナップショット比較" data-testid="snap-bar">
          {SNAPSHOT_SLOTS.map((slot) => {
            const saved = fileSnaps[slot];
            const isSaved = saved !== undefined;
            const isActive = activeSnapshot === slot;
            const isCurrent = isSaved && saved === doc.text;
            return (
              <button
                key={slot}
                type="button"
                className={`se-snap-btn ${isSaved ? "is-saved" : ""} ${isActive ? "is-active" : ""} ${isCurrent ? "is-current" : ""}`}
                data-testid={`snap-${slot}`}
                title={
                  isSaved
                    ? `スナップショット ${slot} を復元（Shift+クリックで現在状態を上書き保存）`
                    : `現在の音をスナップショット ${slot} に保存`
                }
                onClick={(e) => handleSnapshotClick(slot, e.shiftKey)}
              >
                {slot}
              </button>
            );
          })}
          {activeSnapshot && fileSnaps[activeSnapshot] !== doc.text && (
            <button
              type="button"
              className="se-tiny-btn"
              data-testid="snap-overwrite"
              title={`スナップショット ${activeSnapshot} を現在の状態で上書き`}
              onClick={() =>
                ui.saveSnapshot(
                  fileKey,
                  activeSnapshot,
                  doc.text,
                  qualityScore && bundle ? { score: qualityScore.score, lufs: bundle.stats.summary.lufs } : undefined,
                )
              }
            >
              上書
            </button>
          )}
          {fileSnaps.A && fileSnaps.B && (
            <div className="se-bar__popwrap">
              <button
                type="button"
                className={`se-tiny-btn se-snap-morph-btn ${morphOpen ? "is-active" : ""}`}
                data-testid="snap-morph-btn"
                title="スナップショット A と B の中間音を 0〜100% で連続モーフィング"
                onClick={() => {
                  const next = !morphOpen;
                  setMorphOpen(next);
                  if (!next) onPreview(null);
                }}
              >
                A↔B
              </button>
              {morphOpen && (
                <div className="se-popover se-popover--end se-snap-morph-pop" role="dialog" aria-label="A↔B モーフィング" data-testid="snap-morph-pop">
                  <div className="se-hw-mod-pop__head">
                    <span className="se-mono">{`A ↔ B モーフ (${Math.round(morphT * 100)}%)`}</span>
                    <button
                      type="button"
                      className="se-hw-x"
                      onClick={() => {
                        setMorphOpen(false);
                        onPreview(null);
                      }}
                    >
                      ×
                    </button>
                  </div>
                  <div className="se-snap-morph-slider">
                    <span className="se-mono">A</span>
                    <input
                      type="range"
                      className="se-slider"
                      min={0}
                      max={1}
                      step={0.01}
                      value={morphT}
                      data-testid="snap-morph-slider"
                      onChange={(e) => {
                        const t = Number(e.target.value);
                        setMorphT(t);
                        const snapA = fileSnaps.A!;
                        const snapB = fileSnaps.B!;
                        onPreview({
                          label: `A↔B モーフ (${Math.round(t * 100)}%)`,
                          apply: () => morphGraphTexts(snapA, snapB, t),
                        });
                      }}
                      onPointerUp={() => {
                        if (ui.getState().autoPlayOnEdit) engine.requestAutoAudition();
                      }}
                    />
                    <span className="se-mono">B</span>
                  </div>
                  <div className="se-snap-morph-acts">
                    <Button size="sm" variant="secondary" onClick={() => engine.play(0)}>
                      ▶ 試聴
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!doc.editable}
                      data-testid="snap-morph-apply"
                      onClick={() => {
                        const snapA = fileSnaps.A!;
                        const snapB = fileSnaps.B!;
                        const pct = Math.round(morphT * 100);
                        onPreview(null);
                        store.edit({
                          label: `スナップショット A↔B モーフ (${pct}%) を適用`,
                          apply: () => morphGraphTexts(snapA, snapB, morphT),
                        });
                        setMorphOpen(false);
                      }}
                    >
                      この中間音を適用
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="se-bar__group">
        <button
          type="button"
          className="se-bar__icon"
          aria-label="元に戻す"
          title="元に戻す (Cmd/Ctrl+Z)"
          disabled={!doc.canUndo || !doc.editable}
          onClick={() => store.undo()}
        >
          <Icon name="undo" size={17} />
        </button>
        <button
          type="button"
          className="se-bar__icon"
          aria-label="やり直す"
          title="やり直す (Cmd/Ctrl+Shift+Z)"
          disabled={!doc.canRedo || !doc.editable}
          onClick={() => store.redo()}
        >
          <Icon name="redo" size={17} />
        </button>
        <button
          type="button"
          className="se-bar__file-btn"
          data-testid="open-history-btn"
          title="ビジュアル編集履歴タイムライン（過去時点の即試聴・A/B退避・復元）"
          disabled={!doc.text}
          onClick={() => setHistoryOpen(true)}
        >
          履歴
        </button>
      </div>

      <div className="se-bar__popwrap">
        {model && errors + warnings > 0 ? (
          <button
            type="button"
            className={`se-bar__status is-clickable ${errors > 0 ? "is-error" : "is-warn"}`}
            data-testid="validation"
            onClick={() => setProblemsOpen((v) => !v)}
          >
            <Icon name={errors > 0 ? "alert-circle" : "alert-triangle"} size={15} />
            {errors > 0 ? `エラー ${errors} 件` : `警告 ${warnings} 件`}
          </button>
        ) : (
          <span className="se-bar__status" data-testid="validation">
            <Icon name="check-circle" size={15} />
            検証 OK
          </span>
        )}
        {problemsOpen && model && (
          <ProblemsPopover issues={model.issues} model={model} onClose={() => setProblemsOpen(false)} />
        )}
      </div>

      {qualityScore && (
        <span
          className={`se-bar__score is-grade-${qualityScore.grade.toLowerCase()}`}
          data-testid="quality-score"
          title={`音響品質スコア ${qualityScore.score}/100 (Grade ${qualityScore.grade}) — Dyn:${qualityScore.breakdown.dynamics} Head:${qualityScore.breakdown.headroom} Timb:${qualityScore.breakdown.timbre} Resl:${qualityScore.breakdown.resilience} Env:${qualityScore.breakdown.envelope}`}
        >
          {qualityScore.score} {qualityScore.grade}
        </span>
      )}

      {audioWarningsCount > 0 && doc.editable && (
        <button
          type="button"
          className="se-bar__file-btn se-bar__fix-btn"
          data-testid="auto-fix"
          title={`音響警告 ${audioWarningsCount} 件を CST 最小差分で安全に自動修復`}
          onClick={handleAutoFix}
        >
          自動修復 ({audioWarningsCount})
        </button>
      )}

      <span className="se-bar__status" data-testid="sync">
        <span className={`se-bar__dot is-${doc.sync}`} />
        {syncText}
      </span>

      {doc.text && (
        <button
          type="button"
          className="se-bar__file-btn"
          data-testid="open-lab-btn"
          title="表現ラボ（反実仮想プローブ・モーション同期・表面/リズム逆設計）"
          onClick={() => setLabOpen(true)}
        >
          表現ラボ
        </button>
      )}

      {transport.familyWorkspace && (
        <button
          type="button"
          className="se-bar__file-btn"
          data-testid="open-family-btn"
          title="Sound Family Studio（2D 判別マトリクス試聴盤・横断パラメータ表 CST 一括編集）"
          onClick={() => setFamilyOpen(true)}
        >
          ファミリー
        </button>
      )}

      {transport.auditWorkspace && (
        <button
          type="button"
          className="se-bar__file-btn"
          data-testid="open-audit-btn"
          title="作業フォルダ全 SE の音量バランス＆品質を一括監査・LUFS 揃え"
          onClick={() => setAuditOpen(true)}
        >
          監査
        </button>
      )}

      {transport.exportStudio ? (
        <button
          type="button"
          className="se-bar__file-btn"
          data-testid="open-export-btn"
          title="ゲームエンジン別一括書き出し（Godot 4 .tres / Unity / Unreal / Howler / WAV・OGG・MP3・LUFS 正規化）"
          onClick={() => setExportOpen(true)}
        >
          <Icon name="download" size={14} />
          書出
        </button>
      ) : (
        <button
          type="button"
          className="se-bar__file-btn"
          title="現在の音声を WAV として保存"
          onClick={() => engine.downloadWav(doc.name || "sound.se.json")}
        >
          <Icon name="download" size={15} />
          WAV
        </button>
      )}

      <button
        type="button"
        className="se-bar__icon"
        aria-label="ショートカット一覧"
        title="ショートカット一覧 (?)"
        onClick={() => setShortcutsOpen((v) => !v)}
      >
        ?
      </button>

      <button
        type="button"
        className="se-bar__icon"
        aria-label={theme === "dark" ? "ライトテーマへ" : "ダークテーマへ"}
        onClick={() => ui.set({ theme: theme === "dark" ? "light" : "dark" })}
      >
        <Icon name={theme === "dark" ? "sun" : "moon"} size={17} />
      </button>

      {newOpen && (
        <NewFileModal
          currentName={doc.name}
          transport={transport}
          onCreate={async (req) => {
            const err = await store.createFile(req);
            if (err === null) {
              engine.stop();
              ui.set({ selection: [], soloNodeId: null, compareBefore: false });
            }
            return err;
          }}
          onClose={() => setNewOpen(false)}
        />
      )}

      {browserOpen && (
        <PatchBrowserDrawer
          transport={transport}
          editable={doc.editable}
          currentFileName={doc.name}
          onPreviewBuffer={(buf, sr) => engine.previewBuffer(buf, sr)}
          onSwitchWorkspaceFile={(fileName) => {
            engine.stop();
            ui.set({ selection: [], soloNodeId: null, compareBefore: false, activeSnapshot: null });
            void store.switchFile(fileName);
          }}
          onLoadTextIntoCurrent={(nextText, label) => {
            store.edit({ label, apply: () => nextText });
            setTimeout(() => engine.play(0), 40);
          }}
          onCreatedFile={(newName) => {
            engine.stop();
            ui.set({ selection: [], soloNodeId: null, compareBefore: false, activeSnapshot: null });
            void store.switchFile(newName);
          }}
          onClose={() => setBrowserOpen(false)}
        />
      )}

      {historyOpen && (
        <HistoryDrawer
          entries={store.getHistory()}
          assets={assets}
          partFiles={doc.partFiles}
          motionAsset={doc.motionAsset}
          editable={doc.editable}
          onPreviewBuffer={(buf, sr) => engine.previewBuffer(buf, sr)}
          onRestoreText={(nextText, label) => {
            store.edit({ label, apply: () => nextText });
            engine.requestAutoAudition();
          }}
          onSaveToSnapshot={(slot, snapText) => {
            ui.saveSnapshot(fileKey, slot, snapText);
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      {labOpen && (
        <ExpressiveLabModal
          transport={transport}
          model={model}
          text={doc.text}
          docRevision={doc.revision}
          assets={assets}
          partFiles={doc.partFiles}
          motionAsset={doc.motionAsset}
          editable={doc.editable}
          bundle={bundle}
          onPreviewBuffer={(buf, sr) => engine.previewBuffer(buf, sr)}
          onApplyEdit={(op) => {
            store.edit(op);
            engine.requestAutoAudition();
          }}
          onSelectNode={(nodeId) => {
            ui.set({ selection: [nodeId], screen: "graph" });
          }}
          onClose={() => setLabOpen(false)}
        />
      )}

      {familyOpen && (
        <FamilyStudioModal
          transport={transport}
          currentFileName={doc.name}
          onPreviewBuffer={(buf, sr) => engine.previewBuffer(buf, sr)}
          onSwitchFile={(fileName) => {
            engine.stop();
            ui.set({ selection: [], soloNodeId: null, compareBefore: false, activeSnapshot: null });
            void store.switchFile(fileName);
          }}
          onClose={() => setFamilyOpen(false)}
        />
      )}

      {auditOpen && (
        <PackAuditModal
          transport={transport}
          currentFileName={doc.name}
          onPreviewBuffer={(buf, sr) => engine.previewBuffer(buf, sr)}
          onSwitchFile={(fileName) => {
            engine.stop();
            ui.set({ selection: [], soloNodeId: null, compareBefore: false, activeSnapshot: null });
            void store.switchFile(fileName);
          }}
          onClose={() => setAuditOpen(false)}
        />
      )}

      {exportOpen && (
        <ExportStudioModal
          fileName={doc.name || "sound.se.json"}
          transport={transport}
          onClose={() => setExportOpen(false)}
        />
      )}

      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
    </header>
  );
}

function ProblemsPopover({ issues, model, onClose }: { issues: Issue[]; model: GraphModel; onClose: () => void }): ReactNode {
  const { ui } = useEditor();
  const ids = new Set(model.nodes.map((n) => n.id));
  return (
    <div className="se-popover se-popover--end se-problems" role="dialog" aria-label="検証の問題">
      <div className="se-problems__head">
        <strong>検証メッセージ（{issues.length} 件）</strong>
        <Button size="sm" variant="ghost" iconStart="x" onClick={onClose} />
      </div>
      <div className="se-problems__list">
        {issues.map((iss, idx) => {
          const nid = issueNode(iss);
          return (
            <div key={idx} className="se-problem">
              <div className="se-problem__top">
                <Badge tone={iss.severity === "error" ? "danger" : "neutral"}>{iss.code}</Badge>
                <code className="se-mono">{iss.path}</code>
              </div>
              <p>{iss.message}</p>
              {iss.hint && <p className="se-problem__hint">修正方法: {iss.hint}</p>}
              {nid && ids.has(nid) && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    ui.set({ screen: "graph", selection: [nid] });
                    onClose();
                  }}
                >
                  {nid} を開く
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Banners({ doc, hasContent }: { doc: DocState; hasContent: boolean }): ReactNode {
  const snap = useAudioSnapshot();
  const kept = hasContent ? "直前に読めた内容を表示しています。" : "";
  const items: ReactNode[] = [];

  if (doc.phase === "unreachable") {
    items.push(
      <Alert key="unreachable" tone="danger" title="ローカルサーバーに接続できません">
        `segraph editor` が起動しているか確認してから再読み込みしてください。
      </Alert>,
    );
  }
  if (doc.phase === "missing") {
    items.push(
      <Alert key="missing" tone="danger" title="ファイルが見つかりません">
        対象ファイルが削除・移動されました。{kept}戻ると自動で再読み込みします。
      </Alert>,
    );
  }
  if (doc.broken) {
    items.push(
      <Alert key="broken" tone="danger" title="JSON 構文エラー">
        {doc.broken.line} 行 {doc.broken.column} 列に構文エラーがあります。{kept}修正されると自動で復帰します。
      </Alert>,
    );
  }
  if (snap.error) {
    items.push(
      <Alert key="dsp" tone="danger" title="DSP レンダリングエラー">
        {snap.error}
      </Alert>,
    );
  }
  return items.length > 0 ? <div className="se-banners">{items}</div> : null;
}

function Notices({ notices, canCompare }: { notices: Notice[]; canCompare: boolean }): ReactNode {
  const { doc, ui, engine } = useEditor();
  const { compareBefore } = useUi();
  if (notices.length === 0) return null;

  return (
    <div className="se-notices">
      {notices.map((n) => {
        if (n.kind !== "external") {
          return (
            <div key={n.id} className="se-notice-card">
              <Alert
                tone={n.kind === "conflict" ? "warning" : "danger"}
                title={n.kind === "conflict" ? "書き込みが競合しました" : n.title}
                onClose={() => doc.dismissNotice(n.id)}
              >
                {n.lines.join(" ")}
              </Alert>
            </div>
          );
        }
        return (
          <div key={n.id} className="se-notice-ext" role="status" data-testid="external-notice">
            <Icon name="info" size={18} />
            <div className="se-notice-ext__body">
              <strong>ファイルが外部で変更されました</strong>
              {n.lines.map((line, i) => (
                <span key={i}>{line}</span>
              ))}
              {canCompare && (
                <div className="se-notice-ext__actions">
                  <Button
                    size="sm"
                    variant={compareBefore ? "primary" : "secondary"}
                    onClick={() => {
                      ui.set({ compareBefore: !compareBefore });
                      engine.play(0);
                    }}
                  >
                    {compareBefore ? "変更後を聴く" : "変更前と聴き比べ"}
                  </Button>
                </div>
              )}
            </div>
            <Button size="sm" variant="ghost" iconStart="x" aria-label="閉じる" onClick={() => doc.dismissNotice(n.id)} />
          </div>
        );
      })}
    </div>
  );
}

const SHORTCUTS = [
  ["Space", "再生 / 停止"],
  ["R", "連打試聴（±ピッチ揺らぎ対応）"],
  ["Z S X D C V G B H N J M ,", "1 オクターブ PC 鍵盤演奏（シンセ画面）"],
  ["ノブ上下ドラッグ / Shift", "パラメータ調整 / 0.25× 微調整"],
  ["ノブ右クリック", "変調追加・マクロ公開・初期化メニュー"],
  ["変調アンバー点 ドラッグ", "変調量をその場で直接調整（クリックで詳細）"],
  ["Cmd / Ctrl + Z / Shift+Z", "元に戻す / やり直す"],
  ["S / M（グラフ画面）", "選択中ノードのソロ試聴 / バイパス"],
  ["F（グラフ画面）", "グラフ全体を表示"],
  ["ノードを辺へドロップ（グラフ）", "ケーブルの間へ自動割り込み挿入"],
  ["Cmd / Ctrl + K / D（グラフ）", "ノード検索ジャンプ / 複製"],
  ["Delete / Backspace", "選択中ノードを削除"],
  ["?", "ショートカット一覧の開閉"],
] as const;

function ShortcutsModal({ onClose }: { onClose: () => void }): ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="se-modal se-modal--sm" role="dialog" aria-label="キーボードショートカット">
        <div className="se-modal__head">
          <h2>キーボードショートカット</h2>
          <Button size="sm" variant="ghost" iconStart="x" onClick={onClose} />
        </div>
        <div className="se-modal__body">
          {SHORTCUTS.map(([keys, desc]) => (
            <div key={keys} className="se-shortcut-row">
              <kbd className="se-kbd">{keys}</kbd>
              <span>{desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
