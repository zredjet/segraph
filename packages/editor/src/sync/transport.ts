// ローカルサーバー（/api/*）との通信抽象。テストではモックに差し替える。

import type {
  ChangeEvent,
  EditorAuditItem,
  EditorAuditWorkspaceResponse,
  EditorBatchExportItem,
  EditorBatchExportResponse,
  EditorBatchParamEditRequest,
  EditorBatchParamEditResponse,
  EditorCatalogResponse,
  EditorExportStudioRequest,
  EditorExportStudioResponse,
  EditorFamilyMatrixResponse,
  EditorFamilyWorkspaceResponse,
  EditorPresetsResponse,
  EditorProbeRequest,
  EditorProbeResponse,
  EditorSurfaceInvertRequest,
  EditorSurfaceInvertResponse,
  EditorUploadWavResponse,
  GraphResponse,
} from "@segraph/core";

export type PutResult =
  | { kind: "ok"; revision: string }
  | { kind: "conflict"; file: GraphResponse | null }
  | { kind: "rejected"; message: string }
  | { kind: "offline"; message: string };

export interface CreateFileRequest {
  name: string;
  source: "current" | "preset" | "text";
  preset?: string;
  text?: string;
}

export interface Transport {
  get(): Promise<GraphResponse | null>;
  put(text: string, baseRevision: string | null): Promise<PutResult>;
  audio(key: string): Promise<Uint8Array>;
  switchFile?(file: string): Promise<GraphResponse>;
  presets?(): Promise<EditorPresetsResponse>;
  catalog?(): Promise<EditorCatalogResponse>;
  catalogItem?(id: string): Promise<{ id: string; name: string; text: string }>;
  exportBatch?(items: readonly EditorBatchExportItem[]): Promise<EditorBatchExportResponse>;
  exportStudio?(req: EditorExportStudioRequest): Promise<EditorExportStudioResponse>;
  auditWorkspace?(): Promise<EditorAuditWorkspaceResponse>;
  auditNormalize?(file: string, targetLufs: number): Promise<EditorAuditItem>;
  familyWorkspace?(): Promise<EditorFamilyWorkspaceResponse>;
  familyMatrix?(file: string): Promise<EditorFamilyMatrixResponse>;
  familyBatchParam?(req: EditorBatchParamEditRequest): Promise<EditorBatchParamEditResponse>;
  runProbe?(req: EditorProbeRequest): Promise<EditorProbeResponse>;
  invertSurface?(req: EditorSurfaceInvertRequest): Promise<EditorSurfaceInvertResponse>;
  uploadWav?(filename: string, wavBase64: string): Promise<EditorUploadWavResponse>;
  createFile?(req: CreateFileRequest): Promise<GraphResponse>;
  subscribe(onChange: (event: ChangeEvent) => void, onConnection: (connected: boolean) => void): () => void;
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string") return body.error;
  } catch {
    // 非 JSON 応答
  }
  return `サーバーが ${response.status} を返しました。`;
}

export function httpTransport(): Transport {
  return {
    async get() {
      const response = await fetch("/api/graph", { cache: "no-store" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as GraphResponse;
    },

    async put(text, baseRevision) {
      let response: Response;
      try {
        response = await fetch("/api/graph", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, baseRevision }),
        });
      } catch (error) {
        return { kind: "offline", message: error instanceof Error ? error.message : String(error) };
      }
      if (response.ok) return { kind: "ok", revision: ((await response.json()) as { revision: string }).revision };
      if (response.status === 409) {
        const body = (await response.json()) as GraphResponse | { error: string };
        return { kind: "conflict", file: "text" in body ? body : null };
      }
      if (response.status >= 500) return { kind: "offline", message: await errorMessage(response) };
      return { kind: "rejected", message: await errorMessage(response) };
    },

    async audio(key) {
      const response = await fetch(`/api/audio/${key}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return new Uint8Array(await response.arrayBuffer());
    },

    async switchFile(file) {
      const response = await fetch("/api/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as GraphResponse;
    },

    async presets() {
      const response = await fetch("/api/presets", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorPresetsResponse;
    },

    async catalog() {
      const response = await fetch("/api/catalog", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorCatalogResponse;
    },

    async catalogItem(id) {
      const response = await fetch(`/api/catalog/item?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as { id: string; name: string; text: string };
    },

    async exportBatch(items) {
      const response = await fetch("/api/export-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorBatchExportResponse;
    },

    async exportStudio(req) {
      const response = await fetch("/api/export-studio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorExportStudioResponse;
    },

    async auditWorkspace() {
      const response = await fetch("/api/audit-workspace", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorAuditWorkspaceResponse;
    },

    async auditNormalize(file, targetLufs) {
      const response = await fetch("/api/audit-normalize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file, targetLufs }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorAuditItem;
    },

    async familyWorkspace() {
      const response = await fetch("/api/family-workspace", { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorFamilyWorkspaceResponse;
    },

    async familyMatrix(file) {
      const response = await fetch(`/api/family-matrix?file=${encodeURIComponent(file)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorFamilyMatrixResponse;
    },

    async familyBatchParam(req) {
      const response = await fetch("/api/family-batch-param", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorBatchParamEditResponse;
    },

    async runProbe(req) {
      const response = await fetch("/api/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorProbeResponse;
    },

    async invertSurface(req) {
      const response = await fetch("/api/surface-invert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorSurfaceInvertResponse;
    },

    async uploadWav(filename, wavBase64) {
      const response = await fetch("/api/upload-wav", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename, wavBase64 }),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as EditorUploadWavResponse;
    },

    async createFile(req) {
      const response = await fetch("/api/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      return (await response.json()) as GraphResponse;
    },

    subscribe(onChange, onConnection) {
      const events = new EventSource("/api/events");
      events.addEventListener("open", () => onConnection(true));
      events.addEventListener("error", () => onConnection(false));
      events.addEventListener("change", (event) => {
        onChange(JSON.parse((event as MessageEvent<string>).data) as ChangeEvent);
      });
      return () => events.close();
    },
  };
}
