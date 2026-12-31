// 新規ファイル作成・複製モーダル（現在ファイル複製・テンプレート・Phase 1 レシピ／プリセット）。

import { useEffect, useState, type ReactNode } from "react";
import type { EditorPresetEntry } from "@segraph/core";
import { Button, Select, TextField } from "../aizome/components";
import type { CreateFileRequest, Transport } from "../sync/transport";

export function NewFileModal({
  currentName,
  transport,
  onCreate,
  onClose,
}: {
  currentName: string;
  transport: Transport;
  onCreate: (req: CreateFileRequest) => Promise<string | null>;
  onClose: () => void;
}): ReactNode {
  const [name, setName] = useState(() => `${currentName.replace(/\.se\.json$/, "")}-copy`);
  const [source, setSource] = useState<"current" | "preset">("current");
  const [presets, setPresets] = useState<EditorPresetEntry[]>([]);
  const [presetKey, setPresetKey] = useState("template:se");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    transport.presets?.().then(
      (res) => {
        setPresets(res.presets);
        if (res.presets.length > 0) setPresetKey(`${res.presets[0]!.kind}:${res.presets[0]!.name}`);
      },
      () => undefined,
    );
  }, [transport]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const err = await onCreate(
      source === "current" ? { name, source: "current" } : { name, source: "preset", preset: presetKey },
    );
    setBusy(false);
    if (err !== null) setError(err);
    else onClose();
  };

  return (
    <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="se-modal" role="dialog" aria-label="新しい SE を作成">
        <div className="se-modal__head">
          <h2>新しい SE グラフを作成</h2>
          <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" onClick={onClose} />
        </div>
        <div className="se-modal__body">
          <TextField
            label="ファイル名（同じフォルダに作成）"
            value={name}
            onChange={(e) => setName(e.target.value)}
            suffix=".se.json"
            error={error ?? undefined}
            autoFocus
          />

          <div className="se-seg">
            <button
              type="button"
              className={`se-seg__btn ${source === "current" ? "is-active" : ""}`}
              onClick={() => setSource("current")}
            >
              現在のグラフを複製
            </button>
            <button
              type="button"
              className={`se-seg__btn ${source === "preset" ? "is-active" : ""}`}
              onClick={() => setSource("preset")}
            >
              テンプレート・レシピから作成
            </button>
          </div>

          {source === "preset" && presets.length > 0 && (
            <Select
              label="テンプレート / レシピ"
              value={presetKey}
              onChange={(e) => setPresetKey(e.target.value)}
              options={presets.map((p) => ({
                value: `${p.kind}:${p.name}`,
                label: `[${p.kind === "template" ? "テンプレート" : p.kind === "recipe" ? "レシピ" : "加工"}] ${p.name} — ${p.description}`,
              }))}
            />
          )}
        </div>
        <div className="se-modal__foot">
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
          <Button variant="primary" disabled={busy || name.trim() === ""} onClick={() => void submit()}>
            作成して開く
          </Button>
        </div>
      </div>
    </div>
  );
}
