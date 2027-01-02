// バリエーション量産スタジオ（3×3 試聴パッド＋Seed/ピッチ/Macro/変異展開＋選択 WAV 一括書き出し）。

import { useMemo, useState, type ReactNode } from "react";
import {
  analyzeAudio,
  encodeWav,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  renderGraph,
  setGraphParamValue,
  setNodeValue,
  validateText,
  type DecodedAudio,
  type EditorBatchExportItem,
  type ParsedMotionData,
  type StereoBuffer,
} from "@segraph/core";
import { Button } from "../aizome/components";
import type { GraphModel } from "../model/graph";
import { mutateMultipleNodes } from "../model/mutate";
import type { Transport } from "../sync/transport";
import { MiniWaveform } from "./Visualizer";

export type VariationAxis = "seed" | "pitch_timbre" | "macro_sweep" | "bold_mutate";

interface VariationPad {
  readonly index: number;
  readonly label: string;
  readonly note: string;
  readonly text: string;
  readonly buffer: StereoBuffer;
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly score: number;
  readonly grade: string;
  readonly lufs: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function buildVariationText(
  baseText: string,
  model: GraphModel,
  axis: VariationAxis,
  idx: number,
  generationSeed: number,
): { text: string; note: string } {
  let cur = baseText;
  const seedBase = generationSeed * 37 + idx * 13 + 7;

  if (idx === 0 && axis !== "macro_sweep") {
    return { text: baseText, note: "原案 (Original)" };
  }

  // 1. Seed 連打展開（全 seed param / ノード seed を決定的に振って個体差量産）
  if (axis === "seed") {
    const seedParam = model.params.find((p) => p.name === "seed" && (p.type === "int" || p.type === "number"));
    if (seedParam) {
      cur = setGraphParamValue(cur, seedParam.name, (Math.round(Number(seedParam.value) || 0) + idx * 17 + generationSeed * 7) % 9999);
    } else {
      for (const n of model.nodes) {
        if (n.def?.params.seed && n.def.params.seed.kind === "int" && (n.raw.seed === undefined || typeof n.raw.seed === "number")) {
          cur = setNodeValue(cur, n.id, "seed", (seedBase + n.id.length * 11) % 99999);
        }
      }
    }
    const subtle = mutateMultipleNodes(cur, model.nodes.filter((n) => !n.output && !n.disabled).slice(0, 3), new Set(), "subtle", seedBase);
    return { text: subtle, note: `Seed #${idx + 1}` };
  }

  // 2. ピッチ＋音色展開（ゲーム連打用の小・中・大バリエーション）
  if (axis === "pitch_timbre") {
    const pitchSteps = [0, -2, -1, 1, 2, -3, 3, -5, 5];
    const st = pitchSteps[idx] ?? 0;
    const ratio = Math.pow(2, st / 12);
    const pitchParam = model.params.find((p) => /pitch|freq/i.test(p.name) && typeof p.value === "number");
    if (pitchParam && typeof pitchParam.value === "number") {
      const lo = pitchParam.min ?? 20;
      const hi = pitchParam.max ?? 12000;
      const nextP = Math.max(lo, Math.min(hi, Number((pitchParam.value * ratio).toFixed(2))));
      cur = setGraphParamValue(cur, pitchParam.name, nextP);
    } else {
      for (const n of model.nodes) {
        const f = n.raw.freq;
        if (typeof f === "number" && n.def?.params.freq?.kind === "number") {
          const spec = n.def.params.freq;
          const nextF = Math.max(spec.hardMin ?? 20, Math.min(spec.hardMax ?? 10000, Number((f * ratio).toFixed(2))));
          cur = setNodeValue(cur, n.id, "freq", nextF);
        }
      }
    }
    const targetNodes = model.nodes.filter((n) => !n.output && !n.disabled && n.type !== "dyn.limiter");
    cur = mutateMultipleNodes(cur, targetNodes, new Set(), "subtle", seedBase + 101);
    return { text: cur, note: `${st >= 0 ? `+${st}` : st}st + 音色` };
  }

  // 3. Macro スイープ（先頭 1〜2 個の数値 params を 3×3 格子で系統展開）
  if (axis === "macro_sweep") {
    const numParams = model.params.filter((p) => (p.type === "number" || p.type === "int") && p.name !== "seed");
    const row = Math.floor(idx / 3);
    const col = idx % 3;
    const uX = col / 2; // 0, 0.5, 1
    const uY = row / 2;
    const notes: string[] = [];
    const p1 = numParams[0];
    if (p1) {
      const lo = p1.min ?? 0;
      const hi = p1.max ?? Math.max(lo + 1, Number(p1.value) * 2 || 1);
      const v = lo + (hi - lo) * (0.15 + uX * 0.7);
      const finalV = p1.type === "int" ? Math.round(v) : Number(v.toFixed(2));
      cur = setGraphParamValue(cur, p1.name, finalV);
      notes.push(`${p1.name}=${finalV}`);
    }
    const p2 = numParams[1];
    if (p2) {
      const lo = p2.min ?? 0;
      const hi = p2.max ?? Math.max(lo + 1, Number(p2.value) * 2 || 1);
      const v = lo + (hi - lo) * (0.15 + uY * 0.7);
      const finalV = p2.type === "int" ? Math.round(v) : Number(v.toFixed(2));
      cur = setGraphParamValue(cur, p2.name, finalV);
      notes.push(`${p2.name}=${finalV}`);
    }
    if (notes.length === 0) {
      const targetNodes = model.nodes.filter((n) => !n.output && !n.disabled && n.type !== "dyn.limiter");
      cur = mutateMultipleNodes(cur, targetNodes, new Set(), "subtle", seedBase + 55);
      notes.push(`Grid #${idx + 1}`);
    }
    return { text: cur, note: notes.join(" ") };
  }

  // 4. 大胆ランダム変異
  const targetNodes = model.nodes.filter((n) => !n.output && !n.disabled && n.type !== "dyn.limiter");
  cur = mutateMultipleNodes(cur, targetNodes, new Set(), "bold", seedBase + 303);
  return { text: cur, note: `Bold #${idx + 1}` };
}

export function VariationStudioPanel({
  baseText,
  baseFileName,
  model,
  assets,
  partFiles,
  motionAsset,
  editable,
  transport,
  onPreview,
  onApplyText,
  onClose,
}: {
  baseText: string;
  baseFileName: string;
  model: GraphModel;
  assets: ReadonlyMap<string, DecodedAudio>;
  partFiles?: Readonly<Record<string, string>>;
  motionAsset?: ParsedMotionData;
  editable: boolean;
  transport: Transport;
  onPreview: (buf: StereoBuffer, sr: number) => void;
  onApplyText: (nextText: string, label: string) => void;
  onClose: () => void;
}): ReactNode {
  const [axis, setAxis] = useState<VariationAxis>("seed");
  const [genTick, setGenTick] = useState(1);
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set([0, 1, 2, 3]));
  const [playingIdx, setPlayingIdx] = useState<number | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const pads = useMemo<VariationPad[]>(() => {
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
    const out: VariationPad[] = [];
    for (let i = 0; i < 9; i++) {
      try {
        const built = buildVariationText(baseText, model, axis, i, genTick);
        const v = validateText(built.text, {
          audioLoader,
          ...(partLoader ? { partLoader } : {}),
          ...(motionAsset ? { motionAsset } : {}),
        });
        const hasErr = v.issues.some((iss) => iss.severity === "error");
        if (!v.graph || hasErr) continue;
        const rendered = renderGraph(v.graph, { audioAssets });
        const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, v.graph.audio, {
          tonalGraph: hasActiveNoteSequencer(v.graph),
        });
        const sc = evaluateAudioScore(stats);
        out.push({
          index: i,
          label: `V${String(i + 1).padStart(2, "0")}`,
          note: built.note,
          text: built.text,
          buffer: rendered.buffer,
          sampleRate: v.graph.audio.sampleRate,
          channels: v.graph.audio.channels,
          score: sc.score,
          grade: sc.grade,
          lufs: stats.summary.lufs,
        });
      } catch {
        // 無効候補はスキップ
      }
    }
    return out;
  }, [baseText, model, assets, partFiles, motionAsset, axis, genTick]);

  const toggleSelect = (idx: number): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleBatchExport = async (): Promise<void> => {
    const picked = pads.filter((p) => selected.has(p.index));
    if (picked.length === 0) return;
    setExporting(true);
    setExportStatus(null);
    const stem = (baseFileName || "segraph").replace(/\.se\.json$/i, "").replace(/[^a-zA-Z0-9._-]/g, "_") || "segraph";
    try {
      if (transport.exportBatch) {
        const items: EditorBatchExportItem[] = picked.map((p) => {
          const wav = encodeWav(p.buffer, p.sampleRate, p.channels, 16);
          return {
            filename: `${stem}_${p.label.toLowerCase()}.wav`,
            wavBase64: bytesToBase64(wav),
          };
        });
        const res = await transport.exportBatch(items);
        setExportStatus(`${res.saved.length} 件の WAV を保存しました: ${res.dir}`);
      } else {
        for (const p of picked) {
          const wav = encodeWav(p.buffer, p.sampleRate, p.channels, 16);
          const copy = new Uint8Array(wav.byteLength);
          copy.set(wav);
          const url = URL.createObjectURL(new Blob([copy], { type: "audio/wav" }));
          const a = document.createElement("a");
          a.href = url;
          a.download = `${stem}_${p.label.toLowerCase()}.wav`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        }
        setExportStatus(`${picked.length} 件の WAV をダウンロードしました。`);
      }
    } catch (error) {
      setExportStatus(`書き出しエラー: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  };

  const selectedCount = pads.filter((p) => selected.has(p.index)).length;

  return (
    <div className="se-modal se-var-modal" role="dialog" aria-label="3×3 バリエーション量産スタジオ" data-testid="variation-studio">
      <div className="se-modal__head">
        <div>
          <strong>バリエーション量産スタジオ (3×3 パッド)</strong>
          <p className="se-muted" style={{ margin: "2px 0 0", fontSize: 11.5 }}>
            パッドをクリックして連打試聴し、気に入った案に ★ を付けて連番 WAV 一括書き出しまたはエディタへ適用できます。
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          閉じる
        </Button>
      </div>

      <div className="se-var-toolbar">
        <div className="se-seg" role="group" aria-label="展開軸">
          {(
            [
              ["seed", "Seed 連打"],
              ["pitch_timbre", "ピッチ＋音色"],
              ["macro_sweep", "Macro 格子"],
              ["bold_mutate", "大胆ランダム"],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              className={`se-seg__btn ${axis === id ? "is-active" : ""}`}
              data-testid={`var-axis-${id}`}
              onClick={() => setAxis(id)}
            >
              {lbl}
            </button>
          ))}
        </div>
        <Button size="sm" variant="secondary" data-testid="var-regen-btn" onClick={() => setGenTick((t) => t + 1)}>
          別パターン再生成
        </Button>
        <span className="se-grow" />
        <button
          type="button"
          className="se-hw-btn"
          onClick={() => setSelected(selectedCount === pads.length ? new Set() : new Set(pads.map((p) => p.index)))}
        >
          {selectedCount === pads.length ? "全解除" : "全選択"}
        </button>
      </div>

      <div className="se-var-grid">
        {pads.map((pad) => {
          const isSel = selected.has(pad.index);
          const isPlay = playingIdx === pad.index;
          return (
            <div
              key={`${pad.index}-${genTick}`}
              className={`se-var-pad ${isSel ? "is-picked" : ""} ${isPlay ? "is-playing" : ""}`}
              data-testid={`var-pad-${pad.index}`}
              onClick={() => {
                setPlayingIdx(pad.index);
                onPreview(pad.buffer, pad.sampleRate);
              }}
            >
              <div className="se-var-pad__head">
                <span className="se-mono se-var-pad__id">{pad.label}</span>
                <span className="se-var-pad__note">{pad.note}</span>
                <span className="se-grow" />
                <span className="se-hw-score se-mono">{`${pad.score} ${pad.grade}`}</span>
                <button
                  type="button"
                  className={`se-var-star ${isSel ? "is-on" : ""}`}
                  data-testid={`var-star-${pad.index}`}
                  title="一括 WAV 書き出し対象へ切替"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSelect(pad.index);
                  }}
                >
                  {isSel ? "★" : "☆"}
                </button>
              </div>

              <div className="se-var-pad__wave">
                <MiniWaveform buffer={pad.buffer} width={210} height={38} accent={isSel ? "#38bdf8" : "#94a3b8"} />
              </div>

              <div className="se-var-pad__foot">
                <span className="se-mono se-muted" style={{ fontSize: 10 }}>
                  {Number.isFinite(pad.lufs) ? `${pad.lufs.toFixed(1)} LUFS` : "-∞"}
                </span>
                <button
                  type="button"
                  className="se-hw-btn"
                  disabled={!editable}
                  data-testid={`var-apply-${pad.index}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onApplyText(pad.text, `バリエーション ${pad.label} (${pad.note}) を適用`);
                  }}
                >
                  エディタへ適用
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="se-var-footer">
        <span className="se-muted" style={{ fontSize: 11.5 }} data-testid="var-export-status">
          {exportStatus ?? `★ 選択中: ${selectedCount} / ${pads.length} 件`}
        </span>
        <Button
          size="sm"
          variant="primary"
          disabled={selectedCount === 0 || exporting}
          data-testid="var-export-batch-btn"
          onClick={() => void handleBatchExport()}
        >
          {exporting ? "書き出し中…" : `選択 WAV 一括書き出し (${selectedCount} 件)`}
        </Button>
      </div>
    </div>
  );
}
