// UI 状態ストア（画面切替・テーマ・選択・ソロ・ゲーム内試聴設定）と React Context。

import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import type { AudioStats, DecodedAudio, ReferenceAnalysis, StereoBuffer } from "@segraph/core";
import type { AudioEngine, BgmBedLevel, MonitorMode, PlaybackSnapshot } from "../audio/engine";
import type { GraphModel } from "../model/graph";
import type { DocState, DocumentStore, EditOp } from "../sync/document";
import type { Transport } from "../sync/transport";

export type Screen = "tune" | "rack" | "graph";
export type Theme = "dark" | "light";
export type VizMode = "full" | "layers";
export type SnapshotSlot = "A" | "B" | "C" | "D";
export const SNAPSHOT_SLOTS: readonly SnapshotSlot[] = ["A", "B", "C", "D"];

export interface ReferenceAudioState {
  readonly name: string;
  readonly buffer: StereoBuffer;
  readonly sampleRate: number;
  readonly stats: AudioStats;
  readonly refAnalysis: ReferenceAnalysis;
}

export interface SyncCueMarker {
  readonly id: string;
  readonly label: string;
  readonly timeSec: number;
}

export interface UiState {
  screen: Screen;
  theme: Theme;
  selection: readonly string[];
  soloNodeId: string | null;
  compareBefore: boolean;
  monitorMode: MonitorMode;
  bgmLevel: BgmBedLevel;
  forceLoop: boolean;
  randomPitch: boolean;
  volume: number;
  vizMode: VizMode;
  autoPlayOnEdit: boolean;
  /** PC キーボード（Z..M）で 1 オクターブ試聴発音を有効にするか。 */
  keyboardPlay: boolean;
  /** 直近に発音した半音シフト（鍵盤 PAD の視覚ハイライト用）。 */
  lastPlayedSemitone: number | null;
  /** 接続中の Web MIDI 機器名（未接続時は null）。 */
  midiDevice: string | null;
  /** リファレンス WAV 比較用の読み込み済み音声（TuneScreen で重ね表示＆A/B 聴き比べ）。 */
  referenceAudio: ReferenceAudioState | null;
  /** 映像・VFX 同期キューマーカー（LayerTimeline でスナップ吸着に共有）。 */
  syncMarkers: readonly SyncCueMarker[];
  /** ファイルパスごとの A/B/C/D スナップショット（JSON テキスト）。 */
  snapshots: Record<string, Partial<Record<SnapshotSlot, string>>>;
  activeSnapshot: SnapshotSlot | null;
  /** スナップショット比較用の直近基準メトリクス（Rack 差分デルタ表示用）。 */
  snapshotBaseline: { slot: SnapshotSlot; score: number; lufs: number } | null;
}

const THEME_KEY = "segraph.editor.theme";

function loadInitialTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export class UiStore {
  private state: UiState;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly engine: AudioEngine) {
    const theme = loadInitialTheme();
    this.state = {
      screen: "tune",
      theme,
      selection: [],
      soloNodeId: null,
      compareBefore: false,
      monitorMode: "stereo",
      bgmLevel: "off",
      forceLoop: false,
      randomPitch: true,
      volume: 0.85,
      vizMode: "full",
      autoPlayOnEdit: false,
      keyboardPlay: true,
      lastPlayedSemitone: null,
      midiDevice: null,
      referenceAudio: null,
      syncMarkers: [],
      snapshots: {},
      activeSnapshot: null,
      snapshotBaseline: null,
    };
    this.applyTheme(theme);
  }

  getState = (): UiState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(patch: Partial<UiState>): void {
    const prev = this.state;
    this.state = { ...prev, ...patch };
    if (patch.theme !== undefined && patch.theme !== prev.theme) {
      this.applyTheme(patch.theme);
      try {
        localStorage.setItem(THEME_KEY, patch.theme);
      } catch {
        // ストレージ不可環境では無視
      }
    }
    if (patch.monitorMode !== undefined && patch.monitorMode !== prev.monitorMode) {
      this.engine.setMonitorMode(patch.monitorMode);
    }
    if (patch.bgmLevel !== undefined && patch.bgmLevel !== prev.bgmLevel) {
      this.engine.setBgmLevel(patch.bgmLevel);
    }
    if (patch.forceLoop !== undefined && patch.forceLoop !== prev.forceLoop) {
      this.engine.setForceLoop(patch.forceLoop);
    }
    if (patch.volume !== undefined && patch.volume !== prev.volume) {
      this.engine.setVolume(patch.volume);
    }
    if (patch.soloNodeId !== undefined && patch.soloNodeId !== prev.soloNodeId) {
      this.engine.setSoloNode(patch.soloNodeId);
    }
    if (patch.compareBefore !== undefined && patch.compareBefore !== prev.compareBefore) {
      this.engine.setCompareBefore(patch.compareBefore);
    }
    for (const listener of this.listeners) listener();
  }

  toggleSolo(nodeId: string): void {
    const next = this.state.soloNodeId === nodeId ? null : nodeId;
    this.set({ soloNodeId: next });
    if (next !== null) {
      this.engine.play(0);
    }
  }

  saveSnapshot(fileKey: string, slot: SnapshotSlot, text: string, metrics?: { score: number; lufs: number }): void {
    const key = fileKey || "__default__";
    const prev = this.state.snapshots[key] ?? {};
    this.set({
      snapshots: {
        ...this.state.snapshots,
        [key]: { ...prev, [slot]: text },
      },
      activeSnapshot: slot,
      ...(metrics ? { snapshotBaseline: { slot, ...metrics } } : {}),
    });
  }

  clearSnapshot(fileKey: string, slot: SnapshotSlot): void {
    const key = fileKey || "__default__";
    const prev = { ...(this.state.snapshots[key] ?? {}) };
    delete prev[slot];
    this.set({
      snapshots: {
        ...this.state.snapshots,
        [key]: prev,
      },
      ...(this.state.activeSnapshot === slot ? { activeSnapshot: null } : {}),
    });
  }

  private applyTheme(theme: Theme): void {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = theme;
    }
  }
}

export interface Editor {
  doc: DocumentStore;
  engine: AudioEngine;
  ui: UiStore;
}

export interface Session {
  model: GraphModel;
  assets: ReadonlyMap<string, DecodedAudio>;
  editable: boolean;
  edit(op: EditOp): string | null;
  preview(op: EditOp | null): void;
  transport: Transport;
}

export const EditorContext = createContext<Editor | null>(null);
export const SessionContext = createContext<Session | null>(null);

export function useEditor(): Editor {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error("EditorContext がありません。");
  return ctx;
}

export function useUi(): UiState {
  const { ui } = useEditor();
  return useSyncExternalStore(ui.subscribe, ui.getState, ui.getState);
}

export function useDoc(): DocState {
  const { doc } = useEditor();
  return useSyncExternalStore(doc.subscribe, doc.getState, doc.getState);
}

export function useAudioSnapshot(): PlaybackSnapshot {
  const { engine } = useEditor();
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
}

export function useSession(): Session {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("SessionContext がありません。");
  return ctx;
}

export function useValidSelection(): readonly string[] {
  const { selection } = useUi();
  const { model } = useSession();
  return useMemo(() => {
    const ids = new Set(model.nodes.map((n) => n.id));
    return selection.filter((id) => ids.has(id));
  }, [selection, model.nodes]);
}
