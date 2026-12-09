// ゲームエンジン別ワンクリック書き出しスタジオ（Godot 4 .tres / Unity / Unreal CSV / Howler / Web / WAV・OGG・MP3・LUFS 正規化）。

import { useState, type ReactNode } from "react";
import type { EditorExportCodec, EditorExportFormat, EditorExportStudioResponse } from "@segraph/core";
import { Button } from "../aizome/components";
import type { Transport } from "../sync/transport";

const FORMATS: readonly { id: EditorExportFormat; label: string; desc: string }[] = [
  { id: "godot", label: "Godot 4", desc: "AudioStreamRandomizer (.tres) + マニフェスト" },
  { id: "unity", label: "Unity", desc: "segraph-unity-manifest.json" },
  { id: "unreal", label: "Unreal", desc: "DataTable CSV + マニフェスト" },
  { id: "howler", label: "Howler.js", desc: "Web オーディオ用 Howler 定義 JSON" },
  { id: "web", label: "Web Audio", desc: "汎用 Web Audio マニフェスト JSON" },
  { id: "raw", label: "Raw のみ", desc: "音声ファイル＋基本マニフェスト" },
];

const CODECS: readonly { id: EditorExportCodec; label: string }[] = [
  { id: "wav", label: "WAV" },
  { id: "ogg", label: "OGG Vorbis" },
  { id: "mp3", label: "MP3" },
];

const LUFS_OPTIONS: readonly { value: number | null; label: string }[] = [
  { value: null, label: "正規化なし（原音）" },
  { value: -14, label: "-14 LUFS（強・アクション）" },
  { value: -16, label: "-16 LUFS（標準ゲーム SE）" },
  { value: -18, label: "-18 LUFS（UI・控えめ）" },
  { value: -22, label: "-22 LUFS（環境ループ）" },
];

export function ExportStudioModal({
  fileName,
  transport,
  onClose,
}: {
  fileName: string;
  transport: Transport;
  onClose: () => void;
}): ReactNode {
  const [format, setFormat] = useState<EditorExportFormat>("godot");
  const [codecs, setCodecs] = useState<EditorExportCodec[]>(["wav", "ogg"]);
  const [bitDepth, setBitDepth] = useState<16 | 24>(16);
  const [targetLufs, setTargetLufs] = useState<number | null>(-16);
  const [variations, setVariations] = useState<number>(3);
  const [godotPrefix, setGodotPrefix] = useState("res://audio/se");
  const [category, setCategory] = useState("se");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<EditorExportStudioResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleCodec = (c: EditorExportCodec): void => {
    setCodecs((prev) => {
      if (prev.includes(c)) {
        return prev.length > 1 ? prev.filter((x) => x !== c) : prev;
      }
      return [...prev, c];
    });
  };

  const handleExport = async (): Promise<void> => {
    if (!transport.exportStudio) {
      setError("この環境ではサーバー書き出し API を利用できません。");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await transport.exportStudio({
        format,
        codecs,
        bitDepth,
        targetLufs,
        variations,
        godotResPrefix: format === "godot" ? godotPrefix : undefined,
        category,
      });
      setResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="se-modal se-export-modal" role="dialog" aria-label="ゲームエンジン別書き出しスタジオ" data-testid="export-studio-modal">
        <div className="se-modal__head">
          <div>
            <strong>ゲームエンジン書き出しスタジオ</strong>
            <span className="se-mono se-muted" style={{ marginLeft: 8, fontSize: 11 }}>
              {fileName}
            </span>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            閉じる
          </Button>
        </div>

        <div className="se-export-body">
          <div className="se-export-row">
            <label className="se-export-lbl">出力先エンジン</label>
            <div className="se-export-formats">
              {FORMATS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`se-export-card ${format === f.id ? "is-active" : ""}`}
                  data-testid={`export-fmt-${f.id}`}
                  onClick={() => setFormat(f.id)}
                >
                  <strong>{f.label}</strong>
                  <span>{f.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="se-export-cols">
            <div className="se-export-row">
              <label className="se-export-lbl">音声コーデック</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {CODECS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`se-hw-btn ${codecs.includes(c.id) ? "is-active" : ""}`}
                    data-testid={`export-codec-${c.id}`}
                    onClick={() => toggleCodec(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
                {codecs.includes("wav") && (
                  <button
                    type="button"
                    className="se-hw-pill"
                    onClick={() => setBitDepth((d) => (d === 16 ? 24 : 16))}
                  >
                    {`${bitDepth}-bit`}
                  </button>
                )}
              </div>
            </div>

            <div className="se-export-row">
              <label className="se-export-lbl">{`連打バリエーション数 (${variations} 個)`}</label>
              <input
                type="range"
                className="se-slider"
                min={1}
                max={8}
                step={1}
                value={variations}
                data-testid="export-variations-slider"
                onChange={(e) => setVariations(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="se-export-cols">
            <div className="se-export-row">
              <label className="se-export-lbl">ラウドネス正規化 (LUFS)</label>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                {LUFS_OPTIONS.map((opt) => (
                  <button
                    key={String(opt.value)}
                    type="button"
                    className={`se-hw-btn ${targetLufs === opt.value ? "is-active" : ""}`}
                    onClick={() => setTargetLufs(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="se-export-row">
              <label className="se-export-lbl">カテゴリ / パス設定</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  className="se-browser__search"
                  value={category}
                  placeholder="カテゴリ (例: combat, ui)"
                  onChange={(e) => setCategory(e.target.value)}
                />
                {format === "godot" && (
                  <input
                    type="text"
                    className="se-browser__search"
                    value={godotPrefix}
                    placeholder="res://audio/se"
                    onChange={(e) => setGodotPrefix(e.target.value)}
                  />
                )}
              </div>
            </div>
          </div>

          {error && <div className="se-browser__status is-err">{error}</div>}

          {result && (
            <div className="se-export-result" data-testid="export-studio-result">
              <strong style={{ color: "#34d399" }}>{`✓ 書き出し完了（${result.files.length} 音声 + マニフェスト）`}</strong>
              <code className="se-mono" style={{ fontSize: 10.5 }}>{`出力先: ${result.outDir}`}</code>
              <code className="se-mono" style={{ fontSize: 10.5 }}>{`マニフェスト: ${result.manifestPath}`}</code>
              <div className="se-mono" style={{ fontSize: 10, color: "#94a3b8" }}>
                {result.files.join(", ")}
              </div>
            </div>
          )}
        </div>

        <div className="se-var-footer">
          <span className="se-muted" style={{ fontSize: 11.5 }}>
            作業フォルダ配下の <code>exports/</code> へ決定的に一括生成します。
          </span>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            data-testid="export-studio-run-btn"
            onClick={() => void handleExport()}
          >
            {busy ? "書き出し中…" : "一括書き出しを実行"}
          </Button>
        </div>
      </div>
    </div>
  );
}
