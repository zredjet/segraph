// オプションの fxgraph 連携ブリッジ（*.fx.json / *.sheet.json のイベント＆尺読み込み、Phase 4）。
// segraph 単体完結を保ちつつ、fxgraph の VFX タイムラインに SE 発音ポイントを合わせて確認できる。

import { readFileSync } from "node:fs";
import { basename } from "node:path";

export interface FxSyncEvent {
  readonly name: string;
  readonly frame: number;
  readonly timeMs: number;
}

export interface FxSyncTimeline {
  readonly source: string;
  readonly fps: number;
  readonly frames: number;
  readonly durationMs: number;
  readonly events: readonly FxSyncEvent[];
}

export function loadFxTimeline(filePath: string): { timeline?: FxSyncTimeline; error?: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    return { error: `fxgraph ファイル "${filePath}" を JSON として読めません: ${(err as Error).message}` };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: `fxgraph ファイル "${filePath}" がオブジェクトではありません。` };
  }
  const obj = raw as Record<string, unknown>;
  const canvas = (obj.canvas && typeof obj.canvas === "object" ? obj.canvas : obj) as Record<string, unknown>;
  const fps = typeof canvas.fps === "number" && canvas.fps > 0 ? canvas.fps : 24;
  const frames = typeof canvas.frames === "number" && canvas.frames > 0 ? canvas.frames : 24;
  const durationMs = Math.round((frames / fps) * 1000);

  const events: FxSyncEvent[] = [];
  const rawEvents = obj.events;
  if (rawEvents && typeof rawEvents === "object" && !Array.isArray(rawEvents)) {
    for (const [name, val] of Object.entries(rawEvents as Record<string, unknown>)) {
      if (typeof val === "number" && Number.isFinite(val)) {
        events.push({ name, frame: val, timeMs: Math.round((val / fps) * 1000) });
      }
    }
  } else if (Array.isArray(rawEvents)) {
    for (const item of rawEvents) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name : "event";
        const frame = typeof rec.frame === "number" ? rec.frame : 0;
        const timeMs = typeof rec.timeMs === "number" ? rec.timeMs : Math.round((frame / fps) * 1000);
        events.push({ name, frame, timeMs });
      }
    }
  }
  events.sort((a, b) => a.timeMs - b.timeMs);

  return {
    timeline: {
      source: basename(filePath),
      fps,
      frames,
      durationMs,
      events,
    },
  };
}
