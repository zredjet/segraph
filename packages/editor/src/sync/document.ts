// 開いている *.se.json の同期・楽観ロック・Undo/Redo・外部変更ビフォーアフター保持。

import {
  parseJson,
  type AudioFileEntry,
  type ChangeEvent,
  type GraphResponse,
  type MotionAudioCorrespondence,
  type ParsedMotionData,
} from "@segraph/core";
import { describeChanges } from "./diff";
import type { CreateFileRequest, Transport } from "./transport";

export interface EditOp {
  label: string;
  apply(text: string): string;
  mergeKey?: string;
  node?: string;
}

export type Notice =
  | { id: number; kind: "external"; lines: string[] }
  | { id: number; kind: "conflict"; lines: string[] }
  | { id: number; kind: "error"; title: string; lines: string[] };

export interface DocState {
  phase: "loading" | "ready" | "missing" | "unreachable";
  name: string;
  path: string;
  text: string;
  revision?: string;
  audioFiles: Record<string, AudioFileEntry>;
  partFiles: Record<string, string>;
  motionAsset?: ParsedMotionData;
  motionError?: string;
  motionCorrespondence?: MotionAudioCorrespondence;
  broken: { line: number; column: number } | null;
  editable: boolean;
  sync: "synced" | "saving" | "offline";
  canUndo: boolean;
  canRedo: boolean;
  notices: Notice[];
  changedNodes: readonly string[];
  files: readonly string[];
  /** 外部変更が入る直前のグラフ本文・資産（ビフォーアフター聴き比べ用）。 */
  beforeExternalText: string | null;
  beforeExternalAudioFiles: Record<string, AudioFileEntry> | null;
  beforeExternalPartFiles: Record<string, string> | null;
  beforeExternalMotionAsset?: ParsedMotionData;
}

export interface HistorySnapshot {
  readonly id: string;
  readonly label: string;
  readonly time: number;
  readonly text: string;
  readonly kind: "initial" | "past" | "current" | "future";
}

interface HistoryEntry {
  before: string;
  after: string;
  label: string;
  mergeKey: string | undefined;
  time: number;
}

export interface DocumentOptions {
  now?: () => number;
  retryMs?: number;
}

const MERGE_MS = 1000;

export class DocumentStore {
  private state: DocState = {
    phase: "loading",
    name: "",
    path: "",
    text: "",
    audioFiles: {},
    partFiles: {},
    broken: null,
    editable: false,
    sync: "synced",
    canUndo: false,
    canRedo: false,
    notices: [],
    changedNodes: [],
    files: [],
    beforeExternalText: null,
    beforeExternalAudioFiles: null,
    beforeExternalPartFiles: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly retryMs: number;

  private base: { text: string; revision: string } | null = null;
  private seenRevision: string | null | undefined;
  private audioRevision: string | undefined;
  private pending: EditOp[] = [];
  private text = "";
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private writing = false;
  private offline = false;
  private checking = false;
  private latestEvent: ChangeEvent | null = null;
  private recheck = false;
  private nextNoticeId = 1;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;
  private readonly writeWaiters: (() => void)[] = [];
  private readonly idleWaiters: (() => void)[] = [];

  constructor(
    private readonly transport: Transport,
    options: DocumentOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.retryMs = options.retryMs ?? 2000;
  }

  getState = (): DocState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async start(): Promise<void> {
    await this.reload();
    this.unsubscribe = this.transport.subscribe(
      (event) => void this.onChange(event),
      (connected) => {
        if (connected === !this.offline) return;
        this.offline = !connected;
        this.publish();
        if (connected) void this.flush();
      },
    );
  }

  stop(): void {
    this.unsubscribe?.();
    clearTimeout(this.retryTimer);
  }

  edit(op: EditOp): void {
    if (!this.state.editable) return;
    const before = this.text;
    const after = op.apply(before);
    if (after === before) return;
    const time = this.now();
    const last = this.past[this.past.length - 1];
    if (last && op.mergeKey !== undefined && last.mergeKey === op.mergeKey && last.after === before && time - last.time < MERGE_MS) {
      last.after = after;
      last.time = time;
    } else {
      this.past.push({ before, after, label: op.label, mergeKey: op.mergeKey, time });
    }
    this.future = [];
    this.pending.push(op);
    this.text = after;
    this.publish({
      beforeExternalText: null,
      beforeExternalAudioFiles: null,
      beforeExternalPartFiles: null,
      beforeExternalMotionAsset: undefined,
    });
    void this.flush();
  }

  async switchFile(name: string): Promise<void> {
    if (!this.transport.switchFile || name === this.state.name) return;
    await this.settled();
    try {
      const next = await this.transport.switchFile(name);
      this.offline = false;
      this.accept(next);
    } catch (error) {
      this.publish({
        notices: this.notice({
          kind: "error",
          title: "ファイルを切り替えられませんでした",
          lines: [error instanceof Error ? error.message : String(error)],
        }),
      });
    }
  }

  async createFile(req: CreateFileRequest): Promise<string | null> {
    if (!this.transport.createFile) return "この環境ではファイルを作成できません。";
    await this.settled();
    try {
      const next = await this.transport.createFile(req);
      this.offline = false;
      this.accept(next);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  undo(): void {
    if (!this.state.editable) return;
    const entry = this.past.pop();
    if (!entry) return;
    this.future.push(entry);
    this.restore("元に戻す操作", entry.after, entry.before);
  }

  redo(): void {
    if (!this.state.editable) return;
    const entry = this.future.pop();
    if (!entry) return;
    this.past.push({ ...entry, mergeKey: undefined });
    this.restore("やり直す操作", entry.before, entry.after);
  }

  /** ビジュアル履歴タイムライン用：初期状態・過去の各ステップ・未来の Redo 分を時系列で返す。 */
  getHistory(): readonly HistorySnapshot[] {
    const out: HistorySnapshot[] = [];
    if (this.past.length > 0) {
      out.push({
        id: "initial",
        label: "初期状態（開いた時点）",
        time: this.past[0]!.time,
        text: this.past[0]!.before,
        kind: "initial",
      });
      this.past.forEach((entry, idx) => {
        out.push({
          id: `past-${idx}`,
          label: entry.label,
          time: entry.time,
          text: entry.after,
          kind: idx === this.past.length - 1 ? "current" : "past",
        });
      });
    } else if (this.text) {
      out.push({
        id: "current",
        label: "現在（未変更）",
        time: this.now(),
        text: this.text,
        kind: "current",
      });
    }
    for (let i = this.future.length - 1; i >= 0; i--) {
      const entry = this.future[i]!;
      out.push({
        id: `future-${this.future.length - 1 - i}`,
        label: entry.label,
        time: entry.time,
        text: entry.after,
        kind: "future",
      });
    }
    return out;
  }

  dismissNotice(id: number): void {
    const notice = this.state.notices.find((candidate) => candidate.id === id);
    if (!notice) return;
    this.state = {
      ...this.state,
      notices: this.state.notices.filter((candidate) => candidate.id !== id),
      changedNodes: notice.kind === "external" ? [] : this.state.changedNodes,
      beforeExternalText: notice.kind === "external" ? null : this.state.beforeExternalText,
      beforeExternalAudioFiles: notice.kind === "external" ? null : this.state.beforeExternalAudioFiles,
      beforeExternalPartFiles: notice.kind === "external" ? null : this.state.beforeExternalPartFiles,
      beforeExternalMotionAsset: notice.kind === "external" ? undefined : this.state.beforeExternalMotionAsset,
    };
    this.emit();
  }

  async settled(): Promise<void> {
    while (this.writing || this.checking) await new Promise<void>((done) => this.idleWaiters.push(done));
  }

  private restore(label: string, from: string, to: string): void {
    this.pending.push({
      label,
      apply: (text) => {
        if (text !== from) throw new Error("ファイルが外部で変更されたため、それより前には戻れません。");
        return to;
      },
    });
    this.text = to;
    this.publish();
    void this.flush();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private publish(patch: Partial<DocState> = {}): void {
    const phase = patch.phase ?? this.state.phase;
    const broken = patch.broken !== undefined ? patch.broken : this.state.broken;
    this.state = {
      ...this.state,
      ...patch,
      text: this.text,
      editable: phase === "ready" && broken === null,
      sync: this.offline ? "offline" : this.writing || this.pending.length > 0 ? "saving" : "synced",
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
    };
    this.emit();
    if (!this.writing) wake(this.writeWaiters);
    if (!this.writing && !this.checking) wake(this.idleWaiters);
  }

  private notice(
    notice:
      | Omit<Extract<Notice, { kind: "external" }>, "id">
      | Omit<Extract<Notice, { kind: "conflict" }>, "id">
      | Omit<Extract<Notice, { kind: "error" }>, "id">,
  ): Notice[] {
    const others = this.state.notices.filter((candidate) => candidate.kind !== notice.kind);
    return [...others, { ...notice, id: this.nextNoticeId++ } as Notice];
  }

  private async reload(): Promise<void> {
    let file: GraphResponse | null;
    try {
      file = await this.transport.get();
    } catch {
      this.offline = true;
      this.publish(this.base ? {} : { phase: "unreachable" });
      return;
    }
    this.offline = false;
    this.accept(file);
  }

  private async onChange(event: ChangeEvent): Promise<void> {
    this.latestEvent = event;
    if (this.checking) {
      this.recheck = true;
      return;
    }
    this.checking = true;
    try {
      do {
        this.recheck = false;
        while (this.writing) await new Promise<void>((done) => this.writeWaiters.push(done));
        const latest = this.latestEvent;
        const fileChanged = latest.file !== undefined && this.state.name !== "" && latest.file !== this.state.name;
        if (!fileChanged && latest.revision === this.seenRevision && latest.audioRevision === this.audioRevision) {
          continue;
        }
        await this.reload();
        if (!this.offline) this.audioRevision = latest.audioRevision;
      } while (this.recheck);
    } finally {
      this.checking = false;
      this.publish();
    }
  }

  private accept(file: GraphResponse | null): void {
    if (file === null) {
      this.seenRevision = null;
      this.pending = [];
      this.past = [];
      this.future = [];
      this.text = this.base?.text ?? "";
      this.publish({ phase: "missing", broken: null });
      return;
    }
    const files = file.files ?? (file.name ? [file.name] : []);
    const switched = this.state.path !== "" && file.path !== this.state.path;
    if (!switched && file.revision === this.seenRevision) {
      this.publish({
        phase: "ready",
        name: file.name,
        path: file.path,
        revision: file.revision,
        audioFiles: file.audioFiles,
        partFiles: file.partFiles ?? {},
        motionAsset: file.motionAsset,
        motionError: file.motionError,
        motionCorrespondence: file.motionCorrespondence,
        files,
      });
      return;
    }
    this.rebase(file, switched);
  }

  private rebase(file: GraphResponse, switched = false): void {
    const previous = switched ? undefined : this.base?.text;
    const previousAudioFiles = switched ? null : this.state.audioFiles;
    const previousPartFiles = switched ? null : this.state.partFiles;
    const previousMotionAsset = switched ? undefined : this.state.motionAsset;
    const files = file.files ?? (file.name ? [file.name] : []);
    this.seenRevision = file.revision;
    this.past = [];
    this.future = [];
    if (switched) this.pending = [];

    const parsed = parseJson(file.text);
    if (parsed.value === undefined) {
      const [line, column] = (parsed.issues[0]?.path ?? "1:1").split(":").map(Number);
      const dropped = this.pending;
      this.pending = [];
      this.text = switched ? "" : (this.base?.text ?? "");
      if (switched) this.base = null;
      this.publish({
        phase: "ready",
        name: file.name,
        path: file.path,
        revision: file.revision,
        audioFiles: file.audioFiles,
        partFiles: file.partFiles ?? {},
        motionAsset: file.motionAsset,
        motionError: file.motionError,
        motionCorrespondence: file.motionCorrespondence,
        files,
        broken: { line: line || 1, column: column || 1 },
        ...(switched
          ? {
              notices: [],
              changedNodes: [],
              beforeExternalText: null,
              beforeExternalAudioFiles: null,
              beforeExternalPartFiles: null,
              beforeExternalMotionAsset: undefined,
            }
          : {}),
        notices:
          dropped.length > 0
            ? this.notice({
                kind: "conflict",
                lines: [
                  "同じタイミングでファイルが外部変更されました。",
                  `JSON として読めないため、${dropped.map((op) => op.label).join("、")}を取り消しました。`,
                ],
              })
            : switched
              ? []
              : this.state.notices,
      });
      return;
    }

    this.base = { text: file.text, revision: file.revision };
    let text = file.text;
    const kept: EditOp[] = [];
    const failures: string[] = [];
    for (const op of this.pending) {
      try {
        const next = op.apply(text);
        if (next === text) continue;
        text = next;
        kept.push(op);
      } catch (error) {
        const gone = op.node !== undefined && !nodeExists(text, op.node);
        const reason = gone ? `${op.node} が削除されたため、` : "";
        const detail = gone || !(error instanceof Error) ? "" : `（${error.message}）`;
        failures.push(`${reason}${op.label}を取り消しました${detail}。`);
      }
    }
    this.pending = kept;
    this.text = text;

    let notices = switched ? [] : this.state.notices;
    let changedNodes = switched ? [] : this.state.changedNodes;
    let beforeExternalText = switched ? null : this.state.beforeExternalText;
    let beforeExternalAudioFiles = switched ? null : this.state.beforeExternalAudioFiles;
    let beforeExternalPartFiles = switched ? null : this.state.beforeExternalPartFiles;
    let beforeExternalMotionAsset = switched ? undefined : this.state.beforeExternalMotionAsset;
    if (previous !== undefined && previous !== file.text) {
      const changes = describeChanges(previous, file.text);
      notices = this.notice({ kind: "external", lines: changes.lines });
      changedNodes = changes.nodes;
      beforeExternalText = previous;
      beforeExternalAudioFiles = previousAudioFiles;
      beforeExternalPartFiles = previousPartFiles;
      beforeExternalMotionAsset = previousMotionAsset;
      this.state = { ...this.state, notices };
    }
    if (failures.length > 0) {
      notices = this.notice({ kind: "conflict", lines: ["同じタイミングでファイルが外部変更されました。", ...failures] });
    }
    this.publish({
      phase: "ready",
      name: file.name,
      path: file.path,
      revision: file.revision,
      audioFiles: file.audioFiles,
      partFiles: file.partFiles ?? {},
      motionAsset: file.motionAsset,
      motionError: file.motionError,
      motionCorrespondence: file.motionCorrespondence,
      files,
      broken: null,
      notices,
      changedNodes,
      beforeExternalText,
      beforeExternalAudioFiles,
      beforeExternalPartFiles,
      beforeExternalMotionAsset,
    });
    void this.flush();
  }

  private async flush(): Promise<void> {
    if (this.writing || this.pending.length === 0 || !this.base || !this.state.editable) return;
    clearTimeout(this.retryTimer);
    this.writing = true;
    this.publish();
    try {
      while (this.pending.length > 0 && this.base && this.state.editable) {
        const text = this.text;
        const count = this.pending.length;
        const result = await this.transport.put(text, this.base.revision);
        if (result.kind === "ok") {
          this.base = { text, revision: result.revision };
          this.seenRevision = result.revision;
          this.pending.splice(0, count);
          this.offline = false;
          this.publish({ revision: result.revision });
        } else if (result.kind === "conflict") {
          this.offline = false;
          this.accept(result.file);
        } else if (result.kind === "rejected") {
          const labels = this.pending.map((op) => op.label).join("、");
          this.pending = [];
          this.past = [];
          this.future = [];
          this.text = this.base.text;
          this.publish({
            notices: this.notice({
              kind: "error",
              title: "変更を書き込めませんでした",
              lines: [`${labels}を取り消しました。${result.message}`],
            }),
          });
        } else {
          this.offline = true;
          this.retryTimer = setTimeout(() => void this.flush(), this.retryMs);
          break;
        }
      }
    } finally {
      this.writing = false;
      this.publish();
    }
  }
}

function wake(waiters: (() => void)[]): void {
  for (const done of waiters.splice(0)) done();
}

function nodeExists(text: string, id: string): boolean {
  const json = parseJson(text).value;
  if (typeof json !== "object" || json === null || Array.isArray(json)) return false;
  const nodes = json.nodes;
  return typeof nodes === "object" && nodes !== null && !Array.isArray(nodes) && Object.hasOwn(nodes, id);
}
