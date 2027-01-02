// ローカル GUI エディタ（packages/editor）と CLI サーバー（packages/cli）で共有する通信型。

import type { MotionAudioCorrespondence } from "./dsp/motion";
import type { DirectionProbeReport } from "./dsp/probe";
import type { RhythmInvertMode, RhythmInversionResult } from "./dsp/surface";
import type { ParsedMotionData } from "./graph/types";

export type AudioFileEntry =
  | { key: string; sampleRate: number; channels: number; duration: number }
  | { error: string };

export interface GraphResponse {
  name: string;
  path: string;
  text: string;
  revision: string;
  audioFiles: Record<string, AudioFileEntry>;
  partFiles?: Record<string, string>;
  motionAsset?: ParsedMotionData;
  motionError?: string;
  motionCorrespondence?: MotionAudioCorrespondence;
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

export type EditorExportFormat = "godot" | "web" | "howler" | "unity" | "unreal" | "wwise" | "fmod" | "raw";
export type EditorExportCodec = "wav" | "ogg" | "mp3";

export interface EditorExportStudioRequest {
  format: EditorExportFormat;
  codecs: EditorExportCodec[];
  bitDepth: 16 | 24 | "32f";
  dither?: "none" | "tpdf";
  embedMetadata?: boolean;
  ucsNaming?: boolean;
  creatorId?: string;
  exportStems?: boolean;
  targetLufs: number | null;
  variations: number;
  godotResPrefix?: string;
  category?: string;
}

export interface EditorExportStudioResponse {
  outDir: string;
  manifestPath: string;
  files: string[];
  extraFiles?: string[];
  stemsFiles?: string[];
  monitorBypassedNodes?: string[];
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

export interface EditorFamilyFileSummary {
  file: string;
  name: string;
  description: string;
  rows: number;
  cols: number;
}

export interface EditorParamTableRow {
  file: string;
  name: string;
  duration: number;
  params: Record<string, { value: number | boolean; min?: number; max?: number; unit?: string; type: string }>;
}

export interface EditorFamilyWorkspaceResponse {
  dir: string;
  families: EditorFamilyFileSummary[];
  tableRows: EditorParamTableRow[];
}

export interface EditorFamilyMatrixCell {
  cellId: string;
  rowIndex: number;
  colIndex: number;
  rowLabel: string;
  colLabel: string;
  score: number;
  grade: string;
  lufs: number;
  centroidHz: number;
  attackMs: number;
  contractPassed: boolean;
  contractViolations: string[];
  wavBase64: string;
}

export interface EditorFamilyMatrixResponse {
  file: string;
  familyName: string;
  rowAxisLabel: string;
  colAxisLabel: string;
  rowHeaders: { id: string; label: string }[];
  colHeaders: { id: string; label: string }[];
  threshold: number;
  minAdjacentMargin: number;
  avgScore: number;
  ok: boolean;
  horizontalMargins: { row: number; col: number; distance: number }[];
  verticalMargins: { row: number; col: number; distance: number }[];
  partSummaries: { partKey: string; checkedCells: number; failedCells: number; sampleViolations: string[] }[];
  collisions: { cellA: string; cellB: string; relation: string; distance: number; advice: string }[];
  cells: EditorFamilyMatrixCell[];
}

export interface EditorBatchParamEditRequest {
  files: string[];
  param: string;
  expr: string;
  clamp?: boolean;
}

export interface EditorBatchParamEditResponse {
  updated: { file: string; before: number | boolean; after: number | boolean }[];
  skipped: string[];
}

export interface EditorProbeRequest {
  probeId?: string;
  includeAbAudio?: boolean;
}

export interface EditorProbeStageDto {
  nodeId: string;
  nodeType: string;
  weightedContrastPct: number;
  signedRmsDeltaDb: number;
  diffEnergyRatio: number;
  classification: string;
}

export interface EditorProbeItemDto {
  id: string;
  intent: string;
  reachable: boolean;
  originNodes: string[];
  windowMs: [number, number];
  stages: EditorProbeStageDto[];
  finalClassification: string;
  finalContrastPct: number;
  signedLufsDeltaDb: number;
  signedCentroidDeltaHz: number;
  crushedAtNode: string | null;
  passed: boolean;
  note: string;
  baselineWavBase64?: string;
  counterfactualWavBase64?: string;
  baselineGainDb?: number;
  counterfactualGainDb?: number;
}

export interface EditorProbeResponse {
  ok: boolean;
  revision?: string;
  report: Omit<DirectionProbeReport, "probes"> & { probes: EditorProbeItemDto[] };
}

export interface EditorSurfaceInvertRequest {
  timesMs: number[];
  mode: RhythmInvertMode;
  lengthMm?: number;
  includePreviewWav?: boolean;
}

export interface EditorSurfaceInvertResponse {
  result: RhythmInversionResult;
  previewWavBase64?: string;
}
