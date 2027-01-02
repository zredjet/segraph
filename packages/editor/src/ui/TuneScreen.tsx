// 「調整（Tune）」画面 — 大型波形＆スペクトログラム＋ゲーム内試聴バー＋音響診断＋params スライダー。

import { useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import {
  analyzeReferenceAudio,
  computeAudioSignature,
  decodeWav,
  diffAudioStats,
  evaluateAudioScore,
  exploreGraphParams,
  generateStarterGraphFromReference,
  scoreSignatureSimilarity,
  type AudioStats,
  type DecodedAudio,
  type ExploredGraphCandidate,
  type GraphParamType,
  type ParsedMotionData,
} from "@segraph/core";
import {
  addGraphParam,
  inlineGraphParam,
  removeGraphParam,
  setAudioValue,
  setDescription,
  setGraphParamMeta,
  setGraphParamValue,
} from "@segraph/core/edit";
import { Alert, Badge, Button, Icon, Select, Switch, TextField } from "../aizome/components";
import type { ParamView } from "../model/graph";
import { AuditionBar } from "./AuditionBar";
import { LayerTimeline } from "./LayerTimeline";
import { ProMetersModal } from "./ProMetersModal";
import { SyncStagePanel } from "./SyncStagePanel";
import { useAudioSnapshot, useDoc, useEditor, useSession, useUi } from "./state";
import { AudioVisualizer } from "./Visualizer";

const BAND_META = [
  { key: "sub", label: "SUB", color: "#a78bfa" },
  { key: "bass", label: "BASS", color: "#60a5fa" },
  { key: "lowMid", label: "LMID", color: "#2dd4bf" },
  { key: "mid", label: "MID", color: "#34d399" },
  { key: "presence", label: "PRES", color: "#fbbf24" },
  { key: "air", label: "AIR", color: "#f472b6" },
] as const;

export function TuneScreen(): ReactNode {
  const { engine, ui } = useEditor();
  const doc = useDoc();
  const { model, assets, editable, edit, preview } = useSession();
  const uiState = useUi();
  const snap = useAudioSnapshot();

  const bundle = engine.getCurrent();
  const mainBundle = engine.getMainBundle();
  const beforeBundle = engine.getBeforeBundle();
  const activeBuf = engine.getActiveBuffer();
  const stats = bundle?.stats ?? null;
  const refInputRef = useRef<HTMLInputElement>(null);
  const [refDragOver, setRefDragOver] = useState(false);
  const [refError, setRefError] = useState<string | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [metersOpen, setMetersOpen] = useState<"scope_fft" | "loop_seam" | null>(null);

  const loadReferenceFile = async (file: File): Promise<void> => {
    setRefError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeWav(bytes);
      if (!decoded.ok) {
        setRefError(`参考 WAV を読み込めません: ${decoded.error}`);
        return;
      }
      const refBuf = {
        left: decoded.audio.left,
        right: decoded.audio.right,
        length: decoded.audio.length,
      };
      const ch: 1 | 2 = decoded.audio.channels === 1 ? 1 : 2;
      const refAnalysis = analyzeReferenceAudio(refBuf, decoded.audio.sampleRate, ch);
      ui.set({
        referenceAudio: {
          name: file.name,
          buffer: refBuf,
          sampleRate: decoded.audio.sampleRate,
          stats: refAnalysis.stats,
          refAnalysis,
        },
      });
    } catch (err) {
      setRefError(`WAV 読込失敗: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const refCompare = useMemo(() => {
    const ref = uiState.referenceAudio;
    if (!ref || !stats) return null;
    const diff = diffAudioStats(ref.stats, stats);
    const sigRef = computeAudioSignature(ref.stats, ref.refAnalysis);
    const sigCur = computeAudioSignature(stats);
    const sim = scoreSignatureSimilarity(sigRef, sigCur);
    return {
      ref,
      similarityPct: Math.max(0, Math.min(100, Math.round(sim.similarity))),
      lufsDelta: diff.lufsDelta,
      centroidDelta: diff.centroidHzDelta,
      durDeltaMs: Math.round((stats.audio.duration - ref.stats.audio.duration) * 1000),
    };
  }, [uiState.referenceAudio, stats]);

  const abDelta = useMemo(() => {
    if (!mainBundle || !beforeBundle) return null;
    const diff = diffAudioStats(beforeBundle.stats, mainBundle.stats);
    const scBefore = evaluateAudioScore(beforeBundle.stats).score;
    const scAfter = evaluateAudioScore(mainBundle.stats).score;
    return {
      lufsDelta: diff.lufsDelta,
      centroidDelta: diff.centroidHzDelta,
      monoDelta: diff.monoLossDbDelta,
      scoreDelta: scAfter - scBefore,
    };
  }, [mainBundle, beforeBundle]);

  return (
    <main className="se-main">
      <section
        className={`se-stage ${refDragOver ? "is-ref-drop" : ""}`}
        onDragOver={(e: ReactDragEvent<HTMLElement>) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            if (!refDragOver) setRefDragOver(true);
          }
        }}
        onDragLeave={() => setRefDragOver(false)}
        onDrop={(e: ReactDragEvent<HTMLElement>) => {
          setRefDragOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f && /\.wav$/i.test(f.name)) {
            e.preventDefault();
            void loadReferenceFile(f);
          }
        }}
      >
        <input
          ref={refInputRef}
          type="file"
          accept=".wav,audio/wav"
          style={{ display: "none" }}
          data-testid="ref-wav-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void loadReferenceFile(f);
            e.target.value = "";
          }}
        />
        <div className="se-stage__head">
          <div className="se-seg">
            <button
              type="button"
              className={`se-seg__btn ${uiState.vizMode === "full" ? "is-active" : ""}`}
              onClick={() => ui.set({ vizMode: "full" })}
            >
              波形・スペクトログラム
            </button>
            <button
              type="button"
              className={`se-seg__btn ${uiState.vizMode === "layers" ? "is-active" : ""}`}
              onClick={() => ui.set({ vizMode: "layers" })}
            >
              レイヤータイムライン ({bundle?.output.layers.length ?? 0})
            </button>
          </div>
          {uiState.compareBefore && (
            <Badge tone="primary" dot>
              外部変更前を表示中
            </Badge>
          )}
          {uiState.soloNodeId && (
            <Badge tone="primary" dot>
              SOLO: {uiState.soloNodeId}
            </Badge>
          )}
          {abDelta && (
            <div className="se-delta-bar" title="外部変更前 (Before) との音響差分デルタ">
              <span className="se-delta-pill">
                Score {abDelta.scoreDelta >= 0 ? `+${abDelta.scoreDelta}` : abDelta.scoreDelta}
              </span>
              <span className="se-delta-pill">
                LUFS {abDelta.lufsDelta >= 0 ? `+${abDelta.lufsDelta.toFixed(1)}` : abDelta.lufsDelta.toFixed(1)}
              </span>
              <span className="se-delta-pill">
                重心 {abDelta.centroidDelta >= 0 ? `+${Math.round(abDelta.centroidDelta)}` : Math.round(abDelta.centroidDelta)}Hz
              </span>
            </div>
          )}
          <span className="se-grow" />
          <Button
            size="sm"
            variant={syncOpen || uiState.syncMarkers.length > 0 ? "primary" : "ghost"}
            data-testid="sync-stage-btn"
            title="動画・スプライトシート・fxgraph (.fx.json) のタイムライン同期＆キューマーカー設定"
            onClick={() => setSyncOpen((v) => !v)}
          >
            {uiState.syncMarkers.length > 0 ? `映像同期 (${uiState.syncMarkers.length})` : "映像同期"}
          </Button>
          {bundle && activeBuf && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="pro-meters-btn"
              title="2D リサージュ位相スコープ・2048-pt 対数 FFT・ループシーム拡大鏡"
              onClick={() => setMetersOpen(bundle.graph.audio.loop ? "loop_seam" : "scope_fft")}
            >
              診断/シーム
            </Button>
          )}
          <Button
            size="sm"
            variant={uiState.referenceAudio ? "primary" : "ghost"}
            data-testid="ref-wav-btn"
            title="ローカルの参考 WAV を読み込んで波形重ね合わせ＆A/B 聴き比べ（画面へドロップも可）"
            onClick={() => refInputRef.current?.click()}
          >
            参考 WAV
          </Button>
          {bundle && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => engine.downloadWav(doc.path || "segraph")}
              title="現在表示中の音声を WAV として保存"
              data-testid="download-wav-btn"
            >
              WAV 保存
            </Button>
          )}
          {bundle && (
            <span className="se-caption">
              DSP {bundle.renderMs.toFixed(1)} ms
            </span>
          )}
        </div>

        {refError && (
          <div className="se-ref-strip is-err">
            <span>{refError}</span>
            <button type="button" className="se-hw-x" onClick={() => setRefError(null)}>
              ×
            </button>
          </div>
        )}

        {refCompare && (
          <div className="se-ref-strip" data-testid="ref-compare-strip">
            <span className="se-ref-strip__name se-mono">{`参考: ${refCompare.ref.name}`}</span>
            <Button
              size="sm"
              variant="secondary"
              data-testid="ref-play-btn"
              onClick={() => engine.previewBuffer(refCompare.ref.buffer, refCompare.ref.sampleRate)}
            >
              ▶ 参考音を聴く
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => engine.play(0)}
            >
              ▶ 現在音を聴く
            </Button>
            <span className="se-delta-pill">{`類似度 ${refCompare.similarityPct}%`}</span>
            <span className="se-delta-pill">{`ΔLUFS ${refCompare.lufsDelta >= 0 ? "+" : ""}${refCompare.lufsDelta.toFixed(1)}`}</span>
            <span className="se-delta-pill">{`Δ重心 ${refCompare.centroidDelta >= 0 ? "+" : ""}${Math.round(refCompare.centroidDelta)}Hz`}</span>
            <span className="se-delta-pill">{`Δ長 ${refCompare.durDeltaMs >= 0 ? "+" : ""}${refCompare.durDeltaMs}ms`}</span>
            <span className="se-grow" />
            {editable && (
              <Button
                size="sm"
                variant="secondary"
                data-testid="ref-starter-btn"
                title="参考 WAV の周波数・包絡・共振解析からシンセテンプレートグラフを自動生成（Undo 可能）"
                onClick={() => {
                  const stem = refCompare.ref.name.replace(/\.wav$/i, "");
                  const generated = generateStarterGraphFromReference(refCompare.ref.refAnalysis, stem);
                  edit({
                    label: `参考 WAV (${refCompare.ref.name}) からスターター生成`,
                    apply: () => generated,
                  });
                }}
              >
                参考音からスターター生成
              </Button>
            )}
            <button
              type="button"
              className="se-hw-x"
              title="リファレンス比較を閉じる"
              onClick={() => ui.set({ referenceAudio: null })}
            >
              ×
            </button>
          </div>
        )}

        {syncOpen && (
          <SyncStagePanel
            duration={bundle?.graph.audio.duration ?? model.audio.duration}
            onClose={() => setSyncOpen(false)}
          />
        )}

        <div className="se-stage__viz">
          {bundle && activeBuf ? (
            uiState.vizMode === "layers" ? (
              <LayerTimeline
                layers={bundle.output.layers}
                duration={bundle.graph.audio.duration}
                sampleRate={bundle.graph.audio.sampleRate}
              />
            ) : (
              <AudioVisualizer
                buffer={activeBuf}
                referenceBuffer={uiState.referenceAudio?.buffer ?? null}
                sampleRate={bundle.graph.audio.sampleRate}
                duration={bundle.graph.audio.duration}
                loop={bundle.graph.audio.loop}
                markers={bundle.output.markers}
                stats={uiState.soloNodeId ? null : stats}
                label={
                  uiState.soloNodeId
                    ? `SOLO: ${uiState.soloNodeId}  |  ${Math.round(bundle.graph.audio.duration * 1000)}ms`
                    : undefined
                }
              />
            )
          ) : (
            <div className="se-stage__placeholder">
              {snap.error ? (
                <Alert tone="danger" title="合成エラー">
                  {snap.error}
                </Alert>
              ) : (
                <p className="se-empty">検証エラーを解消すると波形と試聴が表示されます。</p>
              )}
            </div>
          )}
        </div>

        <AuditionBar />

        {stats && <DiagnosticsStrip stats={stats} />}

        {metersOpen && bundle && activeBuf && (
          <ProMetersModal
            buffer={activeBuf}
            sampleRate={bundle.graph.audio.sampleRate}
            loop={bundle.graph.audio.loop}
            stats={stats}
            referenceBuffer={uiState.referenceAudio?.buffer ?? null}
            referenceSampleRate={uiState.referenceAudio?.sampleRate ?? 48000}
            initialTab={metersOpen}
            onPreviewBuffer={(buf, sr) => engine.previewBuffer(buf, sr)}
            onClose={() => setMetersOpen(null)}
          />
        )}
      </section>

      <aside className="se-side">
        <ParamsPanel
          params={model.params}
          editable={editable}
          autoPlay={uiState.autoPlayOnEdit}
          onAutoPlayChange={(v) => ui.set({ autoPlayOnEdit: v })}
          onEdit={(op, shouldPlay) => {
            edit(op);
            if (shouldPlay && uiState.autoPlayOnEdit) {
              setTimeout(() => engine.play(0), 20);
            }
          }}
          onPreview={preview}
        />

        <ExplorePanel
          text={doc.text}
          assets={assets}
          partFiles={doc.partFiles}
          motionAsset={doc.motionAsset}
          hasNumericParams={model.params.some((p) => p.type === "number" || p.type === "int")}
          editable={editable}
          onPreviewCandidate={(c) => engine.previewBuffer(c.rendered.buffer, c.sampleRate)}
          onApplyCandidate={(c) => {
            edit({
              label: `Explore 候補 #${c.rank} を適用`,
              apply: (text) => {
                let next = text;
                for (const [k, v] of Object.entries(c.params)) {
                  next = setGraphParamValue(next, k, v);
                }
                return next;
              },
            });
            setTimeout(() => engine.play(0), 25);
          }}
        />

        <AudioSettingsPanel />
      </aside>
    </main>
  );
}

function ExplorePanel({
  text,
  assets,
  partFiles,
  motionAsset,
  hasNumericParams,
  editable,
  onPreviewCandidate,
  onApplyCandidate,
}: {
  text: string;
  assets: ReadonlyMap<string, DecodedAudio>;
  partFiles?: Readonly<Record<string, string>>;
  motionAsset?: ParsedMotionData;
  hasNumericParams: boolean;
  editable: boolean;
  onPreviewCandidate: (c: ExploredGraphCandidate) => void;
  onApplyCandidate: (c: ExploredGraphCandidate) => void;
}): ReactNode {
  const [seed, setSeed] = useState(1);
  const [candidates, setCandidates] = useState<readonly ExploredGraphCandidate[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const runExploreNow = (nextSeed: number): void => {
    setErr(null);
    const audioAssets: Record<string, DecodedAudio> = {};
    for (const [k, v] of assets) audioAssets[k] = v;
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
    const res = exploreGraphParams(text, {
      count: 6,
      seed: nextSeed,
      audioAssets,
      audioLoader,
      ...(partLoader ? { partLoader } : {}),
      ...(motionAsset ? { motionAsset } : {}),
    });
    if (!res.ok) {
      setErr(res.error ?? "探索に失敗しました");
      setCandidates([]);
      return;
    }
    setCandidates(res.candidates);
  };

  if (!hasNumericParams) return null;

  return (
    <section className="se-panel se-explore-panel" data-testid="explore-panel">
      <div className="se-panel__head">
        <h2>安全探索 (Explore)</h2>
        <div className="se-explore-actions">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              runExploreNow(seed);
              setSeed((s) => s + 1);
            }}
            data-testid="explore-run-btn"
          >
            {candidates.length > 0 ? `再探索 (#${seed})` : "6案を探索"}
          </Button>
          {candidates.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setCandidates([])}>
              閉じる
            </Button>
          )}
        </div>
      </div>

      {err && <Alert tone="danger">{err}</Alert>}

      {candidates.length === 0 ? (
        <p className="se-caption">params の安全範囲内で 6 パターンを自動生成・採点し、聴き比べて 1 クリック適用できます。</p>
      ) : (
        <div className="se-explore-list">
          {candidates.map((c) => (
            <div key={c.id} className="se-explore-card">
              <div className="se-explore-card__head">
                <strong>
                  #{c.rank} (案{c.id})
                </strong>
                <Badge tone={c.score >= 85 ? "primary" : c.score >= 70 ? "neutral" : "danger"}>
                  {c.score} {c.grade}
                </Badge>
                <span className="se-caption">{c.stats.summary.lufs.toFixed(1)} LUFS</span>
                <span className="se-grow" />
                <Button size="sm" variant="ghost" onClick={() => onPreviewCandidate(c)}>
                  ▶
                </Button>
                <Button size="sm" variant="primary" disabled={!editable} onClick={() => onApplyCandidate(c)}>
                  適用
                </Button>
              </div>
              <div className="se-explore-card__params">
                {Object.entries(c.params).map(([k, v]) => (
                  <span key={k} className="se-explore-param">
                    {k}={v}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function DiagnosticsStrip({ stats }: { stats: AudioStats }): ReactNode {
  const s = stats.summary;
  return (
    <div className="se-diag" data-testid="diagnostics">
      <div className="se-diag__metrics">
        <MetricCell label="実効尺" value={`${Math.round(s.activeDurationMs)}ms`} sub={`/ ${Math.round(stats.audio.duration * 1000)}ms`} />
        <MetricCell label="Attack" value={`${s.attackMs.toFixed(1)}ms`} sub={`先頭無音 ${s.leadingSilenceMs.toFixed(1)}ms`} />
        <MetricCell label="LUFS" value={`${s.lufs.toFixed(1)}`} sub={`Crest ${s.crestDb.toFixed(1)}dB`} />
        <MetricCell
          label="Peak / TP"
          value={`${s.peakDb.toFixed(1)}dB`}
          sub={`${s.truePeakDbtp.toFixed(1)}dBTP`}
          warn={s.truePeakDbtp > -0.3}
        />
        <MetricCell label="重心 / 音程" value={`${Math.round(s.centroidHz)}Hz`} sub={s.dominantNote ?? `Flat ${s.flatness.toFixed(2)}`} />
        <MetricCell
          label="再生耐性"
          value={`Mono -${s.monoLossDb.toFixed(1)}dB`}
          sub={`Phone -${s.phoneLossDb.toFixed(1)}dB`}
          warn={s.monoLossDb > 3 || s.phoneLossDb > 12}
        />
      </div>

      <div className="se-diag__bottom">
        <div className="se-ltas">
          {BAND_META.map((b) => {
            const pct = Math.round((s.bands[b.key] ?? 0) * 100);
            return (
              <div key={b.key} className="se-ltas__item">
                <span className="se-ltas__lbl" style={{ color: b.color }}>
                  {b.label}
                </span>
                <div className="se-ltas__track">
                  <div className="se-ltas__fill" style={{ width: `${Math.min(100, pct)}%`, background: b.color }} />
                </div>
                <span className="se-ltas__pct">{pct}%</span>
              </div>
            );
          })}
        </div>

        <div className="se-warnings">
          {stats.warnings.length === 0 ? (
            <div className="se-warn-ok">
              <Icon name="check-circle" size={15} />
              <span>音響警告なし（クリッピング・位相・クリック・無音検査すべて通過）</span>
            </div>
          ) : (
            stats.warnings.map((w, idx) => (
              <div key={`${w.code}-${idx}`} className="se-warn-item">
                <Badge tone="danger">{w.code}</Badge>
                <div className="se-warn-item__body">
                  <span>{w.message}</span>
                  {w.hint && <span className="se-warn-item__hint">修正方法: {w.hint}</span>}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function MetricCell({ label, value, sub, warn = false }: { label: string; value: string; sub: string; warn?: boolean }): ReactNode {
  return (
    <div className={`se-metric ${warn ? "is-warn" : ""}`}>
      <span className="se-metric__lbl">{label}</span>
      <span className="se-metric__val">{value}</span>
      <span className="se-metric__sub">{sub}</span>
    </div>
  );
}

function ParamsPanel({
  params,
  editable,
  autoPlay,
  onAutoPlayChange,
  onEdit,
  onPreview,
}: {
  params: readonly ParamView[];
  editable: boolean;
  autoPlay: boolean;
  onAutoPlayChange: (v: boolean) => void;
  onEdit: (op: { label: string; apply(text: string): string; mergeKey?: string }, shouldPlay: boolean) => void;
  onPreview: (op: { label: string; apply(text: string): string } | null) => void;
}): ReactNode {
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newType, setNewType] = useState<GraphParamType>("number");
  const [newMin, setNewMin] = useState("0");
  const [newMax, setNewMax] = useState("1");
  const [newVal, setNewVal] = useState("0.5");
  const [newUnit, setNewUnit] = useState("");
  const [addErr, setAddErr] = useState<string | null>(null);

  const commitAdd = (): void => {
    setAddErr(null);
    const trimmed = newName.trim();
    if (!/^[a-z][a-zA-Z0-9_]*$/.test(trimmed)) {
      setAddErr("名前は英小文字始まり（英数字と _ のみ）にしてください。");
      return;
    }
    const def =
      newType === "bool"
        ? { type: "bool", value: newVal === "true", ...(newLabel.trim() ? { label: newLabel.trim() } : {}) }
        : {
            type: newType,
            value: newType === "int" ? Math.round(Number(newVal) || 0) : Number(newVal) || 0,
            min: Number(newMin) || 0,
            max: Number(newMax) || 1,
            ...(newUnit.trim() ? { unit: newUnit.trim() } : {}),
            ...(newLabel.trim() ? { label: newLabel.trim() } : {}),
          };
    try {
      onEdit(
        {
          label: `調整値 $${trimmed} の追加`,
          apply: (text) => addGraphParam(text, trimmed, def),
        },
        false,
      );
      setAdding(false);
      setNewName("");
      setNewLabel("");
      setNewUnit("");
    } catch (err) {
      setAddErr(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="se-panel" data-testid="params-panel">
      <div className="se-panel__head">
        <h2>調整パラメータ（params）</h2>
        <span className="se-caption">{params.length} 件</span>
        <span className="se-grow" />
        <Button size="sm" variant="ghost" iconStart="plus" disabled={!editable} onClick={() => setAdding((v) => !v)}>
          追加
        </Button>
      </div>

      <div className="se-panel__body">
        <div className="se-autoplay-row">
          <Switch label="変更したら自動で試聴再生" checked={autoPlay} onChange={onAutoPlayChange} />
        </div>

        {adding && (
          <div className="se-subcard">
            <TextField
              size="sm"
              label="ID（$名前）"
              placeholder="例: punch"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              error={addErr ?? undefined}
            />
            <div className="se-row-2">
              <TextField size="sm" label="表示名" placeholder="例: パンチ" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
              <Select
                size="sm"
                label="型"
                value={newType}
                onChange={(e) => setNewType(e.target.value as GraphParamType)}
                options={["number", "int", "bool"]}
              />
            </div>
            {newType !== "bool" && (
              <div className="se-row-4">
                <TextField size="sm" label="初期値" value={newVal} onChange={(e) => setNewVal(e.target.value)} />
                <TextField size="sm" label="min" value={newMin} onChange={(e) => setNewMin(e.target.value)} />
                <TextField size="sm" label="max" value={newMax} onChange={(e) => setNewMax(e.target.value)} />
                <TextField size="sm" label="単位" placeholder="Hz" value={newUnit} onChange={(e) => setNewUnit(e.target.value)} />
              </div>
            )}
            <div className="se-row-end">
              <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                閉じる
              </Button>
              <Button size="sm" variant="primary" onClick={commitAdd}>
                追加
              </Button>
            </div>
          </div>
        )}

        {params.length === 0 ? (
          <p className="se-empty">このグラフには params がありません。「追加」からスライダーを作成できます。</p>
        ) : (
          <div className="se-param-list">
            {params.map((param) => (
              <ParamSliderRow
                key={param.name}
                param={param}
                editable={editable}
                onEdit={onEdit}
                onPreview={onPreview}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function ParamSliderRow({
  param,
  editable,
  onEdit,
  onPreview,
}: {
  param: ParamView;
  editable: boolean;
  onEdit: (op: { label: string; apply(text: string): string; mergeKey?: string }, shouldPlay: boolean) => void;
  onPreview: (op: { label: string; apply(text: string): string } | null) => void;
}): ReactNode {
  const [editingMeta, setEditingMeta] = useState(false);
  const [metaLabel, setMetaLabel] = useState(param.label ?? "");
  const [metaMin, setMetaMin] = useState(param.min !== undefined ? String(param.min) : "");
  const [metaMax, setMetaMax] = useState(param.max !== undefined ? String(param.max) : "");
  const [metaUnit, setMetaUnit] = useState(param.unit ?? "");

  if (param.type === "bool") {
    const checked = param.value === true;
    return (
      <div className="se-param-row" data-testid={`param-${param.name}`}>
        <Switch
          label={
            <span>
              {param.label ?? param.name} <code className="se-param-id">${param.name}</code>
            </span>
          }
          checked={checked}
          disabled={!editable}
          onChange={(next) =>
            onEdit(
              {
                label: `調整値 $${param.name} の変更`,
                apply: (text) => setGraphParamValue(text, param.name, next),
                mergeKey: `param:${param.name}`,
              },
              true,
            )
          }
        />
      </div>
    );
  }

  const numVal = typeof param.value === "number" ? param.value : 0;
  const min = param.min ?? (numVal < 0 ? numVal * 2 : 0);
  const max = param.max ?? (numVal === 0 ? 1 : Math.max(min + 1, numVal * 2));
  const step = param.type === "int" ? 1 : Number(((max - min) / 200).toPrecision(2)) || 0.01;
  const isSeed = param.name === "seed" && param.type === "int";

  const commitNum = (next: number, play: boolean): void => {
    const clean = param.type === "int" ? Math.round(next) : Number(next.toFixed(4));
    onPreview(null);
    onEdit(
      {
        label: `調整値 $${param.name} の変更`,
        apply: (text) => setGraphParamValue(text, param.name, clean),
        mergeKey: `param:${param.name}`,
      },
      play,
    );
  };

  return (
    <div className="se-param-row" data-testid={`param-${param.name}`}>
      <div className="se-param-row__head">
        <span className="se-param-row__title">
          <strong>{param.label ?? param.name}</strong>
          <code className="se-param-id">${param.name}</code>
        </span>
        <div className="se-param-row__actions">
          {isSeed && (
            <Button
              size="sm"
              variant="ghost"
              iconStart="shuffle"
              disabled={!editable}
              title="別の個体差（seed + 1）を試す"
              onClick={() => commitNum((numVal + 1) % (max + 1), true)}
            />
          )}
          <input
            type="number"
            className="se-num-inline"
            value={numVal}
            step={step}
            disabled={!editable}
            aria-label={`${param.name} の数値`}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) commitNum(n, false);
            }}
          />
          {param.unit && <span className="se-unit">{param.unit}</span>}
          <button
            type="button"
            className="se-tiny-btn"
            title="範囲・ラベル設定"
            onClick={() => {
              setMetaLabel(param.label ?? "");
              setMetaMin(param.min !== undefined ? String(param.min) : "");
              setMetaMax(param.max !== undefined ? String(param.max) : "");
              setMetaUnit(param.unit ?? "");
              setEditingMeta((v) => !v);
            }}
          >
            ⋯
          </button>
        </div>
      </div>

      <input
        type="range"
        className="se-slider"
        min={min}
        max={max}
        step={step}
        value={Math.max(min, Math.min(max, numVal))}
        disabled={!editable}
        aria-label={param.label ?? param.name}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (!Number.isFinite(n)) return;
          commitNum(n, false);
        }}
        onPointerUp={(e) => {
          const n = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(n)) commitNum(n, true);
        }}
      />

      <div className="se-param-row__bounds">
        <span>{min}</span>
        <span>{max}{param.unit ? ` ${param.unit}` : ""}</span>
      </div>

      {editingMeta && (
        <div className="se-subcard">
          <div className="se-row-2">
            <TextField size="sm" label="表示名" value={metaLabel} onChange={(e) => setMetaLabel(e.target.value)} />
            <TextField size="sm" label="単位" value={metaUnit} onChange={(e) => setMetaUnit(e.target.value)} />
          </div>
          <div className="se-row-2">
            <TextField size="sm" label="min" value={metaMin} onChange={(e) => setMetaMin(e.target.value)} />
            <TextField size="sm" label="max" value={metaMax} onChange={(e) => setMetaMax(e.target.value)} />
          </div>
          <div className="se-row-between">
            <Button
              size="sm"
              variant="danger"
              disabled={!editable}
              onClick={() => {
                onEdit(
                  {
                    label: `調整値 $${param.name} の削除`,
                    apply: (text) => removeGraphParam(inlineGraphParam(text, param.name), param.name),
                  },
                  false,
                );
                setEditingMeta(false);
              }}
            >
              展開して削除
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!editable}
              onClick={() => {
                onEdit(
                  {
                    label: `調整値 $${param.name} の設定変更`,
                    apply: (text) =>
                      setGraphParamMeta(text, param.name, {
                        ...(metaLabel.trim() ? { label: metaLabel.trim() } : {}),
                        ...(metaUnit.trim() ? { unit: metaUnit.trim() } : {}),
                        ...(metaMin.trim() !== "" && Number.isFinite(Number(metaMin)) ? { min: Number(metaMin) } : {}),
                        ...(metaMax.trim() !== "" && Number.isFinite(Number(metaMax)) ? { max: Number(metaMax) } : {}),
                      }),
                  },
                  false,
                );
                setEditingMeta(false);
              }}
            >
              保存
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function AudioSettingsPanel(): ReactNode {
  const { model, editable, edit } = useSession();
  const [desc, setDesc] = useState(model.description);

  // 外部変更・ファイル切替に同期
  if (desc !== model.description && document.activeElement?.getAttribute("data-field") !== "description") {
    setDesc(model.description);
  }

  return (
    <section className="se-panel">
      <div className="se-panel__head">
        <h2>基本設定（audio）</h2>
      </div>
      <div className="se-panel__body">
        <div className="se-row-2">
          <TextField
            size="sm"
            type="number"
            label="長さ (s)"
            step={0.05}
            min={0.02}
            max={30}
            value={model.audio.duration}
            disabled={!editable}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 0.01 && n <= 30) {
                edit({
                  label: "長さの変更",
                  apply: (text) => setAudioValue(text, "duration", Number(n.toFixed(4))),
                  mergeKey: "audio:duration",
                });
              }
            }}
          />
          <Select
            size="sm"
            label="サンプルレート"
            value={String(model.audio.sampleRate)}
            disabled={!editable}
            options={[
              { value: "48000", label: "48000 Hz" },
              { value: "44100", label: "44100 Hz" },
              { value: "24000", label: "24000 Hz" },
              { value: "22050", label: "22050 Hz" },
            ]}
            onChange={(e) =>
              edit({
                label: "サンプルレートの変更",
                apply: (text) => setAudioValue(text, "sampleRate", Number(e.target.value)),
              })
            }
          />
        </div>
        <div className="se-row-2">
          <Select
            size="sm"
            label="チャンネル"
            value={String(model.audio.channels)}
            disabled={!editable}
            options={[
              { value: "2", label: "2ch ステレオ" },
              { value: "1", label: "1ch モノラル" },
            ]}
            onChange={(e) =>
              edit({
                label: "チャンネル数の変更",
                apply: (text) => setAudioValue(text, "channels", Number(e.target.value)),
              })
            }
          />
          <div className="se-switch-box">
            <Switch
              label="ループ素材"
              checked={model.audio.loop}
              disabled={!editable}
              onChange={(checked) =>
                edit({
                  label: "ループ設定の変更",
                  apply: (text) => setAudioValue(text, "loop", checked),
                })
              }
            />
          </div>
        </div>
        <TextField
          size="sm"
          label="説明（description）"
          data-field="description"
          value={desc}
          disabled={!editable}
          onChange={(e) => setDesc(e.target.value)}
          onBlur={() => {
            if (desc !== model.description) {
              edit({
                label: "説明の変更",
                apply: (text) => setDescription(text, desc.trim()),
              });
            }
          }}
        />
      </div>
    </section>
  );
}
