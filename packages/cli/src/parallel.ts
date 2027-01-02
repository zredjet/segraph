// node:worker_threads による外部依存ゼロの並列バッチワーカープール（--jobs N 対応）。
// バンドル済み単一ファイル（segraph.js）自身をワーカースクリプトとして起動し、複数コアで決定的に並列実行する。

import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

export interface ParallelScoreTask {
  readonly kind: "score";
  readonly filePath: string;
  readonly minScore?: number;
  readonly allVariants?: boolean;
  readonly variants?: readonly string[];
}

export interface ParallelRenderTask {
  readonly kind: "render";
  readonly argv: readonly string[];
}

export interface ParallelBuildUnitTask {
  readonly kind: "build_unit";
  readonly filePath: string;
  readonly soundId: string;
  readonly category: string;
  readonly outDir: string;
  /** 失敗時に outDir を汚染しないよう、新規書き出しを行う一時ステージングフォルダ（省略時は outDir）。 */
  readonly stageDir?: string;
  readonly targetLufs: number;
  readonly truePeakCeiling: number;
  readonly variations: number;
  readonly pitchJitter: number;
  readonly codecs?: readonly ("wav" | "ogg" | "mp3")[];
  readonly overrides: Readonly<Record<string, string>>;
  readonly durationOverride?: number;
  readonly cacheKeyHash: string;
  readonly expectedMotionFingerprints?: readonly string[];
  readonly maxFileBytes?: number;
  readonly maxLeadingSilenceMs?: number;
  readonly maxMonoLossDb?: number;
  readonly requireZeroWarnings: boolean;
}

export interface ParallelSignatureTask {
  readonly kind: "signature";
  readonly filePath: string;
}

export type WorkerTask = ParallelScoreTask | ParallelRenderTask | ParallelBuildUnitTask | ParallelSignatureTask;

export function parseJobsFlag(raw: string | undefined): { jobs: number; error?: string } {
  if (raw === undefined) return { jobs: 1 };
  if (raw === "auto") {
    return { jobs: Math.max(1, Math.min(8, availableParallelism())) };
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 16) {
    return { jobs: 1, error: `--jobs は 1〜16 の整数または "auto" で指定します（実際: "${raw}"）。` };
  }
  return { jobs: n };
}

/** 現在のモジュールが Node 実行可能な JS バンドル（segraph.js 等）であれば並列 Worker を起動できる。 */
export function canSpawnBundleWorker(): boolean {
  try {
    const p = fileURLToPath(import.meta.url);
    return p.endsWith(".js") || p.endsWith(".mjs");
  } catch {
    return false;
  }
}

export async function runInWorkerPool<TRes>(
  tasks: readonly WorkerTask[],
  jobs: number,
  fallbackSequential: (task: WorkerTask) => Promise<TRes>,
): Promise<TRes[]> {
  if (tasks.length <= 1 || jobs <= 1 || !canSpawnBundleWorker()) {
    const out: TRes[] = [];
    for (const task of tasks) {
      out.push(await fallbackSequential(task));
    }
    return out;
  }

  const workerCount = Math.min(jobs, tasks.length);
  const scriptUrl = new URL(import.meta.url);
  const results = new Array<TRes>(tasks.length);
  let nextIdx = 0;

  const runWorker = (): Promise<void> =>
    new Promise((resolvePromise, rejectPromise) => {
      const worker = new Worker(scriptUrl, { workerData: { __segraphWorker: true } });

      const dispatchNext = (): void => {
        if (nextIdx >= tasks.length) {
          worker.postMessage({ type: "shutdown" });
          return;
        }
        const index = nextIdx++;
        worker.postMessage({ type: "task", index, task: tasks[index] });
      };

      worker.on("message", (msg: { type: "result"; index: number; result: TRes } | { type: "error"; message: string }) => {
        if (msg.type === "error") {
          void worker.terminate();
          rejectPromise(new Error(msg.message));
          return;
        }
        results[msg.index] = msg.result;
        dispatchNext();
      });

      worker.on("error", (err) => {
        void worker.terminate();
        rejectPromise(err);
      });

      worker.on("exit", (code) => {
        if (code !== 0) {
          rejectPromise(new Error(`並列ワーカーが異常終了しました (code ${code})`));
        } else {
          resolvePromise();
        }
      });

      dispatchNext();
    });

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
