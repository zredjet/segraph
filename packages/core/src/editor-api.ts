// ローカル GUI エディタ（packages/editor）と CLI サーバー（packages/cli）で共有する通信型。

export type AudioFileEntry =
  | { key: string; sampleRate: number; channels: number; duration: number }
  | { error: string };

export interface GraphResponse {
  name: string;
  path: string;
  text: string;
  revision: string;
  audioFiles: Record<string, AudioFileEntry>;
  files: string[];
}

export interface ChangeEvent {
  revision: string | null;
  audioRevision: string;
  file?: string;
}

export interface EditorPresetEntry {
  name: string;
  kind: "recipe" | "preset" | "template";
  description: string;
}

export interface EditorPresetsResponse {
  presets: EditorPresetEntry[];
}

export interface EditorCatalogEntry {
  id: string;
  name: string;
  kind: "sample" | "recipe" | "preset" | "workspace";
  category: string;
  description: string;
  tags: string[];
}

export interface EditorCatalogResponse {
  items: EditorCatalogEntry[];
}

export interface EditorBatchExportItem {
  filename: string;
  wavBase64: string;
}

export interface EditorBatchExportResponse {
  dir: string;
  saved: string[];
}

export type EditorExportFormat = "godot" | "web" | "howler" | "unity" | "unreal" | "raw";
export type EditorExportCodec = "wav" | "ogg" | "mp3";

export interface EditorExportStudioRequest {
  format: EditorExportFormat;
  codecs: EditorExportCodec[];
  bitDepth: 16 | 24;
  targetLufs: number | null;
  variations: number;
  godotResPrefix?: string;
  category?: string;
}

export interface EditorExportStudioResponse {
  outDir: string;
  manifestPath: string;
  files: string[];
}

export interface EditorAuditItem {
  file: string;
  name: string;
  description: string;
  loop: boolean;
  durationMs: number;
  lufs: number;
  peakDb: number;
  truePeakDbtp: number;
  monoLossDb: number;
  phoneLossDb: number;
  score: number;
  grade: string;
  warningCount: number;
  error?: string;
}

export interface EditorAuditWorkspaceResponse {
  dir: string;
  items: EditorAuditItem[];
}

export interface EditorUploadWavResponse {
  relPath: string;
  sampleRate: number;
  channels: number;
  duration: number;
}
