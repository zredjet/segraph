// Web Worker: @segraph/core の決定的 DSP レンダリング＆音響解析をメインスレッドからオフロードする。

import {
  analyzeAudio,
  hasActiveNoteSequencer,
  renderGraph,
  validateText,
  type AudioStats,
  type DecodedAudio,
  type ParsedMotionData,
  type RenderOutput,
  type StereoBuffer,
} from "@segraph/core";

export interface DspWorkerRequest {
  readonly id: number;
  readonly text: string;
  readonly audioAssets: Readonly<Record<string, DecodedAudio>>;
  readonly partFiles?: Readonly<Record<string, string>>;
  readonly motionAsset?: ParsedMotionData;
  readonly motionError?: string;
}

export interface DspWorkerSuccess {
  readonly ok: true;
  readonly id: number;
  readonly buffer: StereoBuffer;
  readonly stereoBeforeMono: StereoBuffer;
  readonly layers: RenderOutput["layers"];
  readonly markers: RenderOutput["markers"];
  readonly nodeTimings: RenderOutput["nodeTimings"];
  readonly nodeBuffers: [string, StereoBuffer][];
  readonly stats: AudioStats;
  readonly renderMs: number;
}

export interface DspWorkerFailure {
  readonly ok: false;
  readonly id: number;
  readonly error: string;
}

export type DspWorkerResponse = DspWorkerSuccess | DspWorkerFailure;

interface WorkerScopeLike {
  onmessage: ((ev: MessageEvent<DspWorkerRequest>) => void) | null;
  postMessage(message: DspWorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = globalThis as unknown as WorkerScopeLike;

function collectTransfers(
  buf: StereoBuffer,
  stereoBeforeMono: StereoBuffer | undefined,
  layers: RenderOutput["layers"],
  nodeBuffers: [string, StereoBuffer][],
): Transferable[] {
  const seen = new Set<ArrayBufferLike>();
  const list: Transferable[] = [];
  const addBuf = (b: StereoBuffer | undefined): void => {
    if (!b) return;
    if (!seen.has(b.left.buffer)) {
      seen.add(b.left.buffer);
      list.push(b.left.buffer);
    }
    if (!seen.has(b.right.buffer)) {
      seen.add(b.right.buffer);
      list.push(b.right.buffer);
    }
  };
  addBuf(buf);
  addBuf(stereoBeforeMono);
  for (const l of layers) addBuf(l.buffer);
  for (const [, nb] of nodeBuffers) addBuf(nb);
  return list;
}

workerSelf.onmessage = (ev: MessageEvent<DspWorkerRequest>): void => {
  const { id, text, audioAssets, partFiles, motionAsset, motionError } = ev.data;
  const t0 = performance.now();
  try {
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
    const motionLoader = !motionAsset && motionError ? () => ({ ok: false as const, message: motionError }) : undefined;
    const validated = validateText(text, {
      audioLoader,
      ...(partLoader ? { partLoader } : {}),
      ...(motionAsset ? { motionAsset } : {}),
      ...(motionLoader ? { motionLoader } : {}),
    });
    const firstErr = validated.issues.find((iss) => iss.severity === "error");
    if (!validated.graph || firstErr) {
      workerSelf.postMessage({ ok: false, id, error: firstErr?.message ?? "コンパイルエラー" });
      return;
    }
    const output = renderGraph(validated.graph, { captureAllNodes: true, profile: true, audioAssets });
    const stats = analyzeAudio(output.buffer, output.stereoBeforeMono, validated.graph.audio, {
      tonalGraph: hasActiveNoteSequencer(validated.graph),
    });
    const nodeBuffers: [string, StereoBuffer][] = output.nodeBuffers ? [...output.nodeBuffers.entries()] : [];
    const renderMs = Math.round((performance.now() - t0) * 10) / 10;
    const msg: DspWorkerSuccess = {
      ok: true,
      id,
      buffer: output.buffer,
      stereoBeforeMono: output.stereoBeforeMono,
      layers: output.layers,
      markers: output.markers,
      nodeTimings: output.nodeTimings,
      nodeBuffers,
      stats,
      renderMs,
    };
    const transfers = collectTransfers(output.buffer, output.stereoBeforeMono, output.layers, nodeBuffers);
    workerSelf.postMessage(msg, transfers);
  } catch (error) {
    workerSelf.postMessage({
      ok: false,
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
