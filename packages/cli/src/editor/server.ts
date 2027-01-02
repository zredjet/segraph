// `segraph editor` のローカルサーバー（127.0.0.1 限定・CST 書き戻し・SSE ライブ同期）。
// グラフの状態はファイルにしかない（設計の柱 1）。

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyzeAudio,
  applyRelativeParamEditText,
  applyVariationPitch,
  decodeWav,
  encodeWav,
  evaluateAudioScore,
  evaluateFamilyMatrix,
  formatUcsFilename,
  hasActiveNoteSequencer,
  inferUcsCategory,
  invertRhythmToSurface,
  normalizeLoudness,
  parseFamilySpec,
  parseJson,
  parsePartsSection,
  readParamTableEntry,
  renderGraph,
  runDirectionProbes,
  setNodeValue,
  validateText,
  type AudioFileEntry,
  type AudioFileLoadResult,
  type ChangeEvent,
  type DecodedAudio,
  type EditorAuditItem,
  type EditorAuditWorkspaceResponse,
  type EditorBatchExportItem,
  type EditorBatchExportResponse,
  type EditorBatchParamEditRequest,
  type EditorBatchParamEditResponse,
  type EditorCatalogEntry,
  type EditorCatalogResponse,
  type EditorExportStudioRequest,
  type EditorExportStudioResponse,
  type EditorFamilyFileSummary,
  type EditorFamilyMatrixResponse,
  type EditorFamilyWorkspaceResponse,
  type EditorParamTableRow,
  type EditorPresetEntry,
  type EditorPresetsResponse,
  type EditorProbeItemDto,
  type EditorProbeRequest,
  type EditorProbeResponse,
  type EditorSurfaceInvertRequest,
  type EditorSurfaceInvertResponse,
  type EditorUploadWavResponse,
  type GraphResponse,
  type JsonObject,
  type ParsedMotionData,
  type RhythmInvertMode,
  type WavBitDepth,
  type WavDitherMode,
  type WavEncodeOptions,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { TEMPLATES, buildTemplate, type TemplateKind } from "../commands/new";
import { encodeWithCodec, parseWavBitDepth, type AudioCodec } from "../encode";
import { writeEngineExports, type ExportFormat, type ExportSoundEntry } from "../export";
import { createFsMotionLoader } from "../motionLoader";
import { canonicalizeExistingAncestor, createFsPartLoader, isPathInsideDir } from "../partLoader";
import { EDITOR_HTML } from "./page";

const MAX_GRAPH_BYTES = 4 * 1024 * 1024;
const MAX_WAV_BYTES = 32 * 1024 * 1024;
const POLL_MS = 1000;
const DEBOUNCE_MS = 40;

interface Snapshot {
  text: string;
  revision: string;
  audioFiles: Record<string, AudioFileEntry>;
  audioRevision: string;
  audioData: Map<string, Buffer>;
  partFiles: Record<string, string>;
  motionAsset?: ParsedMotionData;
  motionError?: string;
  watched: Map<string, number>;
}

export interface EditorServerOptions {
  /** 開くグラフファイル（*.se.json）。 */
  file: string;
  /** 待ち受けるポート。0 で空きポート自動割当。 */
  port: number;
  /** バンドル（editor.js / editor.css）のフォルダ。省略時は自動検出。 */
  bundleDir?: string;
}

export interface EditorServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

interface PresetSource {
  entry: EditorPresetEntry;
  readContent(): string;
}

function hash(...parts: (string | Buffer)[]): string {
  const h = createHash("sha256");
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex").slice(0, 16);
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function findBundleDir(): string | null {
  for (const relative of ["./", "../dist/", "../../dist/"]) {
    const dir = fileURLToPath(new URL(relative, import.meta.url));
    if (existsSync(join(dir, "editor.js"))) return dir;
  }
  return null;
}

function findRepoRoot(): string | null {
  let cur = fileURLToPath(new URL(".", import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(cur, "skills", "segraph")) || existsSync(join(cur, "examples"))) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function listPresets(): PresetSource[] {
  const results: PresetSource[] = [];
  const tplDesc: Record<TemplateKind, string> = {
    se: "汎用ワンショット SE（打撃ボディ＋ノイズアタック）",
    ui: "UI 決定・通知音（2 音跳躍＋短い輝き）",
    loop: "シームレスループ環境音（ランダム乱流フィルタ付き）",
    foley: "既存 WAV フォーリー／ボイス加工のテンプレート",
    "synth-laser": "Serum 流 SF レーザー（FM from B + Allpass + Hyper + OTT）",
    "synth-growl": "Serum 流モンスター・グロウル（Formant Growl + 複数 Mod + Vowel + OTT）",
    "synth-crystal-ui": "Serum 流クリスタル UI チャイム（Crystal Bell + Reverb Filter + Hyper）",
    "synth-riser-drop": "Serum 流チャージ加速ライザー＆ドロップ（加速 LFO + Sync + OTT）",
    "synth-shield-hum": "Serum 流エネルギーシールド・ループ（Spectral WT + Phaser24 + Hyper）",
    "synth-shepard-charge": "Serum 2 流シェパード無限上昇ワープチャージ（osc.spectral + filter.dual + OTT）",
    "synth-fm-noise-glitch": "Serum 流 FM from Noise＋階段変調サイバー・グリッチ（noise.synth → fmIn + mod.remap）",
    "synth-dual-morph-magic": "Serum 流カスタム数式波形＋ステレオデュアルフィルタ魔法オーラ（Formula WT + filter.dual）",
    "synth-granular-aura": "Serum 2 流グラニュラー結晶オーラ（osc.granular + filter.dual + Hyper + OTT）",
    "synth-step-arp-ui": "ステップシーケンサー駆動レベルアップ＆ロックオン UI（mod.step + Formula WT + distort.shaper）",
    "synth-swarm-boss": "最大 16 声群発オシレータ＋Pre/Post 歪みボス咆哮（osc.swarm + distort.shaper + filter.dual）",
    "synth-vector-morph": "2D 4 隅ベクトル発振＋Z-Plane モーフ＋シマー拡散（osc.vector + filter.zplane + space.diffuser）",
    "synth-karplus-crystal": "物理ウェーブガイド結晶ハープ＋シマー拡散（osc.karplus + noise.synth + space.diffuser）",
    "synth-zplane-creature": "Z-Plane 6 極モーフィング異星クリーチャー鳴き声（osc.swarm + filter.zplane + distort.shaper）",
    "synth-westcoast-pluck": "Buchla 流 West Coast TZFM＋フォルダ＋バクトロール LPG プラック（osc.westcoast + mod.function + space.graindelay）",
    "synth-spectral-warp-magic": "STFT 和音スペクトル吸着＋シマー拡散の幻想魔法ブルーム（osc.vector + spectral.warp + space.diffuser）",
    "synth-grain-delay-crystal": "Portal / Crystallizer 風グラニュラーディレイ結晶チャイム（osc.karplus + space.graindelay + space.hyper）",
  };
  for (const kind of TEMPLATES) {
    results.push({
      entry: { name: kind, kind: "template", description: tplDesc[kind] },
      readContent: () => buildTemplate(kind),
    });
  }
  const repoRoot = findRepoRoot();
  if (!repoRoot) return results;

  const scanDir = (dir: string, kind: "recipe" | "preset", prefix: string): void => {
    if (!existsSync(dir)) return;
    let entries: string[];
    try {
      entries = readdirSync(dir)
        .filter((f) => f.endsWith(".se.json") && (prefix === "" || f.startsWith(prefix)))
        .sort();
    } catch {
      return;
    }
    for (const fileName of entries) {
      const fullPath = join(dir, fileName);
      let description = "";
      try {
        const raw = readFileSync(fullPath, "utf8");
        const parsed = parseJson(raw);
        if (parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
          const d = (parsed.value as JsonObject).description;
          if (typeof d === "string") description = d;
        }
      } catch {
        continue;
      }
      const shortName = fileName.replace(/\.se\.json$/, "");
      results.push({
        entry: { name: shortName, kind, description },
        readContent: () => readFileSync(fullPath, "utf8"),
      });
    }
  };

  const skillDir = join(repoRoot, "skills", "segraph");
  if (existsSync(join(skillDir, "recipes"))) {
    scanDir(join(skillDir, "recipes"), "recipe", "");
    scanDir(join(skillDir, "presets"), "preset", "");
  } else {
    scanDir(join(repoRoot, "examples"), "recipe", "recipe-");
    scanDir(join(repoRoot, "examples"), "preset", "foley-");
  }
  return results;
}

const BUNDLE_FILES: Record<string, string> = {
  "/editor.js": "text/javascript",
  "/editor.css": "text/css",
  "/dsp-worker.js": "text/javascript",
  "/IBMPlex-LICENSE.txt": "text/plain",
};
const FONT_FILE = /^\/IBMPlex[A-Za-z]+-[A-Za-z]+\.woff2$/;
const SYNTH_ASSET_FILES: Readonly<Record<string, string>> = {
  "/synth-chassis-metal.jpg": "image/jpeg",
  "/synth-oled-screen.jpg": "image/jpeg",
  "/synth-knob-cap.png": "image/png",
  "/synth-macro-knob.png": "image/png",
};

interface CatalogSource {
  entry: EditorCatalogEntry;
  readContent(): string;
}

function classifyCatalogItem(name: string, description: string, isLoop: boolean): { category: string; tags: string[] } {
  const hay = `${name} ${description}`.toLowerCase();
  const tags: string[] = [];
  if (isLoop || hay.includes("loop") || hay.includes("ループ")) tags.push("loop");
  if (hay.includes("synth") || hay.includes("serum") || hay.includes("westcoast") || hay.includes("zplane") || hay.includes("vector") || hay.includes("wavetable")) {
    tags.push("synth");
  }
  if (/(ui|coin|chime|bell|alert|error|confirm|jingle|arp|level|通知|決定|コイン|チャイム|ファンファーレ)/.test(hay)) {
    tags.push("ui");
  }
  if (/(sword|slash|hit|impact|punch|boom|explos|gun|cannon|shatter|perc|打撃|斬撃|爆発|銃|衝撃)/.test(hay)) {
    tags.push("impact");
  }
  if (/(laser|magic|portal|cyber|plasma|warp|alien|boss|roar|growl|beam|crystal|魔法|レーザー|異星|咆哮|SF)/i.test(hay)) {
    tags.push("sf");
  }
  if (/(wind|water|fire|rain|forest|crowd|footstep|motor|cloth|glass|wood|stone|自然|環境|足音|風|水|炎)/.test(hay)) {
    tags.push("env");
  }

  let category = "その他";
  if (isLoop || tags.includes("loop")) category = "ループ";
  else if (tags.includes("synth")) category = "シンセ";
  else if (tags.includes("ui")) category = "UI/ジングル";
  else if (tags.includes("impact")) category = "打撃/戦闘";
  else if (tags.includes("sf")) category = "魔法/SF";
  else if (tags.includes("env")) category = "環境/物理";
  return { category, tags };
}

function listCatalog(workspaceDir: string): CatalogSource[] {
  const out: CatalogSource[] = [];
  const seenIds = new Set<string>();

  const pushDir = (targetDir: string, kind: EditorCatalogEntry["kind"], prefix = ""): void => {
    if (!existsSync(targetDir)) return;
    let names: string[];
    try {
      names = readdirSync(targetDir)
        .filter((f) => f.endsWith(".se.json") && (prefix === "" || f.startsWith(prefix)))
        .sort();
    } catch {
      return;
    }
    for (const fileName of names) {
      const fullPath = join(targetDir, fileName);
      const shortName = fileName.replace(/\.se\.json$/, "");
      const id = `${kind}:${shortName}`;
      if (seenIds.has(id)) continue;
      let description = "";
      let isLoop = false;
      try {
        const raw = readFileSync(fullPath, "utf8");
        const parsed = parseJson(raw);
        if (parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
          const obj = parsed.value as JsonObject;
          if (typeof obj.description === "string") description = obj.description;
          if (obj.audio && typeof obj.audio === "object" && !Array.isArray(obj.audio)) {
            isLoop = (obj.audio as JsonObject).loop === true;
          }
        }
      } catch {
        continue;
      }
      const { category, tags } = classifyCatalogItem(shortName, description, isLoop);
      seenIds.add(id);
      out.push({
        entry: { id, name: shortName, kind, category, description, tags },
        readContent: () => readFileSync(fullPath, "utf8"),
      });
    }
  };

  pushDir(workspaceDir, "workspace");
  const repoRoot = findRepoRoot();
  if (repoRoot) {
    pushDir(join(repoRoot, "samples"), "sample");
    const skillDir = join(repoRoot, "skills", "segraph");
    if (existsSync(join(skillDir, "recipes"))) {
      pushDir(join(skillDir, "recipes"), "recipe");
      pushDir(join(skillDir, "presets"), "preset");
    } else {
      pushDir(join(repoRoot, "examples"), "recipe", "recipe-");
      pushDir(join(repoRoot, "examples"), "preset", "foley-");
    }
  }
  return out;
}

/** ワークスペース境界内に実体が存在するか realpathSync で検証して返す（脱出・シンボリックリンク脱出を遮断）。 */
function resolveInsideWorkspace(workspaceDir: string, targetPath: string): string | null {
  const realRoot = canonicalizeExistingAncestor(workspaceDir);
  const absTarget = resolve(workspaceDir, targetPath);
  if (!isPathInsideDir(absTarget, realRoot) && !isPathInsideDir(canonicalizeExistingAncestor(absTarget), realRoot)) {
    return null;
  }
  try {
    const realTarget = realpathSync(absTarget);
    return isPathInsideDir(realTarget, realRoot) ? realTarget : null;
  } catch {
    return null;
  }
}

/** グラフ内の `audio.load`（ルート nodes および展開済み parts 内）が参照する相対 WAV パスを抽出する。 */
function collectAudioPaths(value: unknown, extraParts?: Record<string, { nodes?: Record<string, JsonObject> }>): string[] {
  const paths = new Set<string>();
  const scanNodes = (nodes: unknown): void => {
    if (typeof nodes !== "object" || nodes === null || Array.isArray(nodes)) return;
    for (const raw of Object.values(nodes as Record<string, unknown>)) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const obj = raw as JsonObject;
      if (obj.type === "audio.load" && typeof obj.file === "string" && obj.file.length > 0) {
        paths.add(obj.file);
      }
    }
  };
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const root = value as JsonObject;
    scanNodes(root.nodes);
    if (typeof root.parts === "object" && root.parts !== null && !Array.isArray(root.parts)) {
      for (const p of Object.values(root.parts)) {
        if (typeof p === "object" && p !== null && !Array.isArray(p)) {
          scanNodes((p as JsonObject).nodes);
        }
      }
    }
  }
  if (extraParts) {
    for (const p of Object.values(extraParts)) {
      scanNodes(p.nodes);
    }
  }
  return [...paths].sort();
}

function load(file: string, workspaceDir?: string): Snapshot | null {
  let text: string;
  try {
    if (statSync(file).size > MAX_GRAPH_BYTES) return null;
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const watched = new Map<string, number>([[file, mtime(file)]]);
  const audioFiles: Record<string, AudioFileEntry> = {};
  const audioData = new Map<string, Buffer>();
  const partFiles: Record<string, string> = {};
  const motionDepHashes: string[] = [];
  let motionAsset: ParsedMotionData | undefined;
  let motionError: string | undefined;
  const baseDir = dirname(file);
  const boundaryDir = workspaceDir ?? baseDir;

  const parsed = parseJson(text);
  if (parsed.value !== undefined) {
    let resolvedParts: ReturnType<typeof parsePartsSection> | undefined;
    if (typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value)) {
      const rootObj = parsed.value as JsonObject;
      if (rootObj.parts !== undefined) {
        const partLoader = createFsPartLoader(file, {
          rootBoundaryDir: boundaryDir,
          onLoaded: ({ relPath, realPath, text: partText }) => {
            partFiles[relPath] = partText;
            watched.set(realPath, mtime(realPath));
          },
        });
        resolvedParts = parsePartsSection(rootObj.parts, [], { partLoader, allowHashMismatch: true });
      }
      if (typeof rootObj.motion === "object" && rootObj.motion !== null && !Array.isArray(rootObj.motion)) {
        const mObj = rootObj.motion as JsonObject;
        if (typeof mObj.file === "string" && mObj.file.trim().length > 0) {
          const motionLoader = createFsMotionLoader(file, {
            rootBoundaryDir: boundaryDir,
            rejectSymlinks: true,
            onAttempted: (paths) => {
              for (const p of paths) watched.set(p, mtime(p));
            },
            onLoaded: (deps) => {
              for (const dep of deps) {
                watched.set(dep.realPath, mtime(dep.realPath));
                motionDepHashes.push(`${dep.relPath}=${dep.sha256}`);
              }
            },
          });
          const space = mObj.space === "local" ? "local" : "world";
          const animation = typeof mObj.animation === "string" && mObj.animation.trim() ? mObj.animation.trim() : undefined;
          motionDepHashes.push(`opts:${space}:${animation ?? ""}`);
          const mRes = motionLoader(mObj.file, { space, ...(animation ? { animation } : {}) });
          if (mRes.ok) {
            motionAsset = mRes.data;
          } else {
            motionError = mRes.message;
            motionDepHashes.push(`err:${mObj.file}=${mRes.message}`);
          }
        }
      }
    }

    for (const relPath of collectAudioPaths(parsed.value, resolvedParts)) {
      if (isAbsolute(relPath) || relPath.startsWith("/") || relPath.includes("\\") || /^[a-zA-Z]+:\/\//.test(relPath)) {
        audioFiles[relPath] = { error: `音声パス "${relPath}" は相対パスで指定してください。` };
        continue;
      }
      const realAudio = resolveInsideWorkspace(boundaryDir, resolve(baseDir, relPath));
      if (!realAudio) {
        const absPath = resolve(baseDir, relPath);
        if (!existsSync(absPath)) {
          audioFiles[relPath] = { error: `音声ファイル "${relPath}" が見つかりません。` };
        } else {
          audioFiles[relPath] = { error: `音声ファイル "${relPath}" はワークスペース外のパスです。` };
        }
        continue;
      }
      watched.set(realAudio, mtime(realAudio));
      try {
        if (statSync(realAudio).size > MAX_WAV_BYTES) {
          audioFiles[relPath] = { error: `音声ファイル "${relPath}" が大きすぎます（上限 32MB）。` };
          continue;
        }
        const bytes = readFileSync(realAudio);
        const decoded = decodeWav(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        if (!decoded.ok) {
          audioFiles[relPath] = { error: decoded.error };
          continue;
        }
        const key = hash(bytes);
        audioFiles[relPath] = {
          key,
          sampleRate: decoded.audio.sampleRate,
          channels: decoded.audio.channels,
          duration: decoded.audio.duration,
        };
        audioData.set(key, bytes);
      } catch (error) {
        audioFiles[relPath] = {
          error: `音声ファイル "${relPath}" を読めません: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
  }

  const audioRevision = hash(
    ...Object.entries(audioFiles)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([p, e]) => `wav:${p}=${"key" in e ? e.key : e.error}`),
    ...Object.entries(partFiles)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([p, t]) => `part:${p}=${hash(t)}`),
    ...motionDepHashes.sort().map((s) => `motion:${s}`),
  );
  return {
    text,
    revision: hash(text),
    audioFiles,
    audioRevision,
    audioData,
    partFiles,
    ...(motionAsset ? { motionAsset } : {}),
    ...(motionError ? { motionError } : {}),
    watched,
  };
}

function writeAtomic(file: string, text: string): void {
  const temporary = join(dirname(file), `.${basename(file)}.${randomBytes(4).toString("hex")}.tmp`);
  let mode: number | undefined;
  try {
    mode = statSync(file).mode;
  } catch {
    mode = undefined;
  }
  try {
    writeFileSync(temporary, text, mode === undefined ? {} : { mode });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function readBody(request: IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) over = true;
      else chunks.push(chunk);
    });
    request.on("end", () => done(over ? null : Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => done(null));
  });
}

export async function startEditorServer(options: EditorServerOptions): Promise<EditorServer> {
  let file = resolve(options.file);
  const dir = dirname(file);
  const bundleDir = options.bundleDir ?? findBundleDir();
  let snapshot = load(file, dir);
  const clients = new Set<ServerResponse>();
  let port = options.port;

  const siblingFiles = (): string[] => {
    try {
      return readdirSync(dir)
        .filter((entry) => entry.endsWith(".se.json") && statSync(join(dir, entry)).isFile())
        .sort();
    } catch {
      return [basename(file)];
    }
  };

  const changeEvent = (): ChangeEvent => ({
    revision: snapshot?.revision ?? null,
    audioRevision: snapshot?.audioRevision ?? "",
    file: basename(file),
  });

  const send = (client: ServerResponse): void => {
    client.write(`event: change\ndata: ${JSON.stringify(changeEvent())}\n\n`);
  };

  const refresh = (forceNotify = false): void => {
    const before = changeEvent();
    snapshot = load(file, dir);
    const after = changeEvent();
    if (
      forceNotify ||
      before.revision !== after.revision ||
      before.audioRevision !== after.audioRevision ||
      before.file !== after.file
    ) {
      for (const client of clients) send(client);
    }
  };

  let debounce: NodeJS.Timeout | undefined;
  const schedule = (): void => {
    clearTimeout(debounce);
    debounce = setTimeout(() => refresh(), DEBOUNCE_MS);
  };
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(dir, (_event, name) => {
      if (name === null || name === basename(file)) {
        schedule();
        return;
      }
      const lower = String(name).toLowerCase();
      if (
        lower.endsWith(".glb") ||
        lower.endsWith(".gltf") ||
        lower.endsWith(".bin") ||
        lower.endsWith(".motion.json")
      ) {
        schedule();
      }
    });
    watcher.on("error", () => undefined);
  } catch {
    watcher = undefined;
  }
  const poll = setInterval(() => {
    const watched = snapshot?.watched ?? new Map([[file, 0]]);
    for (const [path, time] of watched) {
      if (mtime(path) !== time) {
        schedule();
        return;
      }
    }
  }, POLL_MS);

  const json = (response: ServerResponse, status: number, body: unknown): void => {
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(JSON.stringify(body));
  };

  const textRes = (response: ServerResponse, status: number, type: string, body: string): void => {
    response.writeHead(status, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    });
    response.end(body);
  };

  const graphResponse = (current: Snapshot): GraphResponse => ({
    name: basename(file),
    path: file,
    text: current.text,
    revision: current.revision,
    audioFiles: current.audioFiles,
    ...(Object.keys(current.partFiles).length > 0 ? { partFiles: current.partFiles } : {}),
    ...(current.motionAsset ? { motionAsset: current.motionAsset } : {}),
    ...(current.motionError ? { motionError: current.motionError } : {}),
    files: siblingFiles(),
  });

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
    if (!origins.some((origin) => origin === `http://${request.headers.host}`)) {
      return json(response, 403, { error: "このサーバーは 127.0.0.1 または localhost からのみ利用できます。" });
    }
    const url = new URL(request.url ?? "/", origins[0]);
    const method = request.method ?? "GET";

    if (method === "GET" && url.pathname === "/") return textRes(response, 200, "text/html", EDITOR_HTML);

    const bundleType = method === "GET" ? BUNDLE_FILES[url.pathname] : undefined;
    if (bundleType !== undefined) {
      const path = bundleDir === null ? null : join(bundleDir, url.pathname.slice(1));
      if (path === null || !existsSync(path)) {
        return json(response, 404, { error: "エディタのバンドルがありません。`pnpm build` を実行してください。" });
      }
      return textRes(response, 200, bundleType, readFileSync(path, "utf8"));
    }

    if (method === "GET" && FONT_FILE.test(url.pathname)) {
      const path = bundleDir === null ? null : join(bundleDir, url.pathname.slice(1));
      if (path === null || !existsSync(path)) {
        return json(response, 404, { error: "フォントファイルがありません。`pnpm build` を実行してください。" });
      }
      response.writeHead(200, {
        "Content-Type": "font/woff2",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(readFileSync(path));
      return;
    }

    const synthAssetType = method === "GET" ? SYNTH_ASSET_FILES[url.pathname] : undefined;
    if (synthAssetType !== undefined) {
      const path = bundleDir === null ? null : join(bundleDir, url.pathname.slice(1));
      if (path === null || !existsSync(path)) {
        return json(response, 404, { error: "シンセ外観アセットが見つかりません。`pnpm build` を実行してください。" });
      }
      response.writeHead(200, {
        "Content-Type": synthAssetType,
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(readFileSync(path));
      return;
    }

    if (method === "GET" && url.pathname === "/api/graph") {
      if (!snapshot) return json(response, 404, { error: `${basename(file)} が見つかりません。`, path: file });
      return json(response, 200, graphResponse(snapshot));
    }

    if (method === "GET" && url.pathname === "/api/presets") {
      const presets = listPresets().map((p) => p.entry);
      return json(response, 200, { presets } satisfies EditorPresetsResponse);
    }

    if (method === "GET" && url.pathname === "/api/catalog") {
      const items = listCatalog(dir).map((c) => c.entry);
      return json(response, 200, { items } satisfies EditorCatalogResponse);
    }

    if (method === "GET" && url.pathname === "/api/catalog/item") {
      const itemId = url.searchParams.get("id") ?? "";
      const hit = listCatalog(dir).find((c) => c.entry.id === itemId);
      if (!hit) return json(response, 404, { error: `カタログ項目 "${itemId}" が見つかりません。` });
      try {
        return json(response, 200, { id: hit.entry.id, name: hit.entry.name, text: hit.readContent() });
      } catch (error) {
        return json(response, 500, {
          error: `読み込みに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    if (method === "POST" && url.pathname === "/api/export-batch") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは書き出しできません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 64 * 1024 * 1024);
      let payload: { items?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { items?: unknown });
      } catch {
        payload = null;
      }
      if (!payload || !Array.isArray(payload.items) || payload.items.length === 0 || payload.items.length > 32) {
        return json(response, 400, { error: "書き出し項目は 1〜32 件の配列で指定してください。" });
      }
      const exportDir = join(dir, "exports");
      try {
        mkdirSync(exportDir, { recursive: true });
      } catch (error) {
        return json(response, 500, {
          error: `exports フォルダを作成できません: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      const saved: string[] = [];
      for (const rawItem of payload.items as EditorBatchExportItem[]) {
        const fn = typeof rawItem?.filename === "string" ? rawItem.filename.trim() : "";
        const b64 = typeof rawItem?.wavBase64 === "string" ? rawItem.wavBase64 : "";
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.wav$/.test(fn) || basename(fn) !== fn || b64.length === 0) {
          return json(response, 400, { error: `不正なファイル名またはデータです: ${fn}` });
        }
        const bytes = Buffer.from(b64, "base64");
        if (bytes.byteLength < 44 || bytes.byteLength > MAX_WAV_BYTES) {
          return json(response, 400, { error: `WAV サイズが範囲外です: ${fn}` });
        }
        const target = join(exportDir, fn);
        writeFileSync(target, bytes);
        saved.push(fn);
      }
      return json(response, 200, { dir: exportDir, saved } satisfies EditorBatchExportResponse);
    }

    if (method === "POST" && url.pathname === "/api/export-studio") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは書き出しできません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      if (!snapshot) return json(response, 404, { error: "対象グラフが開かれていません。" });
      const body = await readBody(request, 16384);
      let req: Partial<EditorExportStudioRequest> | null = null;
      try {
        req = body === null ? null : (JSON.parse(body) as Partial<EditorExportStudioRequest>);
      } catch {
        req = null;
      }
      const validFormats = new Set<ExportFormat>(["godot", "web", "howler", "unity", "unreal", "wwise", "fmod", "raw"]);
      const format: ExportFormat = req?.format && validFormats.has(req.format) ? req.format : "godot";
      const validCodecs = new Set<AudioCodec>(["wav", "ogg", "mp3"]);
      const codecs: AudioCodec[] = Array.isArray(req?.codecs)
        ? req.codecs.filter((c): c is AudioCodec => validCodecs.has(c))
        : ["wav"];
      if (codecs.length === 0) codecs.push("wav");
      const bitDepth: WavBitDepth = parseWavBitDepth(req?.bitDepth) ?? 16;
      const dither: WavDitherMode = req?.dither === "tpdf" ? "tpdf" : "none";
      const ucsNaming = req?.ucsNaming === true;
      const embedMetadata = req?.embedMetadata === true || ucsNaming;
      const creatorId = typeof req?.creatorId === "string" && req.creatorId.trim() ? req.creatorId.trim() : "SEGR";
      const exportStems = req?.exportStems === true;
      const targetLufs = typeof req?.targetLufs === "number" && Number.isFinite(req.targetLufs) ? req.targetLufs : null;
      const variations = Math.max(1, Math.min(8, Math.round(typeof req?.variations === "number" ? req.variations : 1)));
      const category = typeof req?.category === "string" && req.category.trim() ? req.category.trim() : "se";
      const godotResPrefix = typeof req?.godotResPrefix === "string" ? req.godotResPrefix.trim() : undefined;

      const snapAtStart = snapshot;
      const fileAtStart = file;
      const audioAssets: Record<string, DecodedAudio> = {};
      for (const [relPath, entry] of Object.entries(snapAtStart.audioFiles)) {
        if ("key" in entry) {
          const bytes = snapAtStart.audioData.get(entry.key);
          if (bytes) {
            const dec = decodeWav(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
            if (dec.ok) audioAssets[relPath] = dec.audio;
          }
        }
      }
      const audioLoader = (relPath: string): AudioFileLoadResult => {
        const hit = audioAssets[relPath];
        return hit ? { ok: true, audio: hit } : { ok: false, message: `音声が見つかりません: ${relPath}` };
      };

      const stem = basename(fileAtStart).replace(/\.se\.json$/i, "").replace(/[^a-zA-Z0-9._-]/g, "_") || "sound";
      const outDir = join(dir, "exports", `${stem}-${format}`);
      mkdirSync(outDir, { recursive: true });

      const writtenFiles: string[] = [];
      const stemsFiles: string[] = [];
      const monitorBypassedSet = new Set<string>();
      const partLoader = createFsPartLoader(fileAtStart, { rootBoundaryDir: dir });
      const motionLoader = createFsMotionLoader(fileAtStart, { rootBoundaryDir: dir, rejectSymlinks: true });
      let totalBytes = 0;
      let lastLufs = -16;
      let lastTp = -1.5;
      let duration = 0.5;
      let isLoop = false;

      try {
        const pitchSteps = [0, 0.35, -0.35, 0.7, -0.7, 1.0, -1.0, 0.5];
        for (let vIdx = 0; vIdx < variations; vIdx++) {
          const overrides: Record<string, string> = {};
          const parsedBase = parseJson(snapAtStart.text).value as JsonObject | undefined;
          const paramsObj = parsedBase?.params as JsonObject | undefined;
          if (paramsObj && typeof paramsObj === "object" && "seed" in paramsObj && vIdx > 0) {
            const curSeed = paramsObj.seed;
            const baseNum =
              typeof curSeed === "number"
                ? curSeed
                : typeof curSeed === "object" && curSeed !== null && !Array.isArray(curSeed) && typeof (curSeed as JsonObject).value === "number"
                  ? ((curSeed as JsonObject).value as number)
                  : 0;
            overrides.seed = String(Math.round(baseNum) + vIdx * 17);
          }
          const validated = validateText(snapAtStart.text, { audioLoader, partLoader, motionLoader, overrides });
          const err = validated.issues.find((i) => i.severity === "error");
          if (!validated.graph || err) {
            return json(response, 422, { error: err?.message ?? "グラフの検証エラーのため書き出しできません。" });
          }
          const rendered = renderGraph(validated.graph, {
            audioAssets,
            renderMode: "export",
            captureStems: exportStems && vIdx === 0,
          });
          for (const bn of rendered.monitorBypassedNodes ?? []) monitorBypassedSet.add(bn);
          let buf = rendered.buffer;
          const postTransformTags: string[] = [];
          if (vIdx > 0 && !validated.graph.audio.loop && !overrides.seed) {
            buf = applyVariationPitch(buf, pitchSteps[vIdx % pitchSteps.length]!);
            postTransformTags.push("post:pitchJitter");
          }
          if (targetLufs !== null) {
            buf = normalizeLoudness(buf, validated.graph.audio, targetLufs, -1.0).buffer;
            postTransformTags.push("post:normalize");
          }
          const stats = analyzeAudio(buf, buf, validated.graph.audio, {
            tonalGraph: hasActiveNoteSequencer(validated.graph),
          });
          lastLufs = stats.summary.lufs;
          lastTp = stats.summary.truePeakDbtp;
          duration = validated.graph.audio.duration;
          isLoop = validated.graph.audio.loop;

          const ucsDef = inferUcsCategory(stem, category, validated.graph.description);
          const wavOptions: WavEncodeOptions | undefined = embedMetadata
            ? {
                bext: {
                  description: validated.graph.description ?? stem,
                  originator: creatorId,
                  originatorReference: `${ucsDef.catId}-${stem}`.slice(0, 32),
                  loudnessLufs: stats.summary.lufs,
                  maxTruePeakDbtp: stats.summary.truePeakDbtp,
                },
                ixml: {
                  project: "segraph",
                  ...(validated.graph.description ? { note: validated.graph.description } : {}),
                  catId: ucsDef.catId,
                  category: ucsDef.category,
                  subcategory: ucsDef.subcategory,
                  fxName: stem,
                  creatorId,
                  sourceId: "Segraph",
                  graphId: stem,
                },
                ...(validated.graph.audio.loop ? { loop: { startSample: 0, endSample: Math.max(0, validated.graph.audio.numSamples - 1) } } : {}),
                ...(rendered.markers.length > 0 ? { cues: rendered.markers } : {}),
              }
            : undefined;

          const suffix = variations > 1 ? `_v${String(vIdx + 1).padStart(2, "0")}` : "";
          const baseOutName = ucsNaming
            ? formatUcsFilename({
                catId: ucsDef.catId,
                fxName: stem,
                creatorId,
                sourceId: "Segraph",
                ...(variations > 1 ? { index: vIdx + 1 } : {}),
                ext: "",
              })
            : `${stem}${suffix}`;

          for (const codec of codecs) {
            const encoded = await encodeWithCodec(buf, validated.graph.audio, codec, {
              bitDepth,
              dither: bitDepth === "32f" ? "none" : dither,
              ...(wavOptions ? { wavOptions } : {}),
              verifyWav: true,
            });
            const relFile = `${baseOutName}${encoded.ext}`;
            writeFileSync(join(outDir, relFile), encoded.bytes);
            writtenFiles.push(relFile);
            totalBytes += encoded.bytes.byteLength;
          }

          if (exportStems && vIdx === 0 && rendered.stemsBundle && rendered.stemsBundle.stems.length > 0) {
            const stemsRootDir = join(outDir, "stems");
            const stemSubDir = join(stemsRootDir, baseOutName);
            mkdirSync(stemSubDir, { recursive: true });
            for (const st of rendered.stemsBundle.stems) {
              const stStats = analyzeAudio(st.buffer, st.buffer, validated.graph.audio);
              const stWavOpts: WavEncodeOptions | undefined = wavOptions
                ? {
                    ...wavOptions,
                    bext: {
                      ...wavOptions.bext,
                      description: `${stem} [stem ${st.slot}: ${st.nodeId}]`,
                      loudnessLufs: stStats.summary.lufs,
                      maxTruePeakDbtp: stStats.summary.truePeakDbtp,
                    },
                  }
                : undefined;
              const stEnc = await encodeWithCodec(st.buffer, validated.graph.audio, "wav", {
                bitDepth,
                dither: bitDepth === "32f" ? "none" : dither,
                ...(stWavOpts ? { wavOptions: stWavOpts } : {}),
                verifyWav: true,
              });
              const stRel = `stems/${baseOutName}/${String(st.slot).padStart(2, "0")}_${st.nodeId}.wav`;
              writeFileSync(join(outDir, stRel), stEnc.bytes);
              stemsFiles.push(stRel);
            }
            const effPost = [...rendered.stemsBundle.postMixNodes, ...postTransformTags];
            const effExact = rendered.stemsBundle.preMasterSumExact && postTransformTags.length === 0;
            writeFileSync(
              join(stemsRootDir, `${baseOutName}.stems-manifest.json`),
              `${JSON.stringify(
                {
                  version: 1,
                  soundId: stem,
                  busNodeId: rendered.stemsBundle.busNodeId,
                  postMixNodes: effPost,
                  preMasterSumExact: effExact,
                  stems: stemsFiles,
                },
                null,
                2,
              )}\n`,
              "utf8",
            );
          }
        }

        const entry: ExportSoundEntry = {
          id: stem,
          category,
          files: writtenFiles,
          loop: isLoop,
          duration,
          lufs: Number.isFinite(lastLufs) ? lastLufs : -120,
          truePeakDbtp: Number.isFinite(lastTp) ? lastTp : -120,
          totalBytes,
        };
        const summary = writeEngineExports([entry], { format, outDir, godotResPrefix });
        return json(response, 200, {
          outDir,
          manifestPath: summary.manifestPath,
          files: writtenFiles,
          ...(summary.extraFiles.length > 0 ? { extraFiles: summary.extraFiles } : {}),
          ...(stemsFiles.length > 0 ? { stemsFiles } : {}),
          ...(monitorBypassedSet.size > 0 ? { monitorBypassedNodes: [...monitorBypassedSet] } : {}),
        } satisfies EditorExportStudioResponse);
      } catch (error) {
        return json(response, 500, {
          error: `書き出しに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    if (method === "GET" && url.pathname === "/api/family-workspace") {
      const families: EditorFamilyFileSummary[] = [];
      let famNames: string[] = [];
      try {
        famNames = readdirSync(dir)
          .filter((f) => f.endsWith(".family.json"))
          .sort();
      } catch {
        famNames = [];
      }
      for (const fName of famNames) {
        try {
          const safeFam = resolveInsideWorkspace(dir, fName);
          if (!safeFam) continue;
          const txt = readFileSync(safeFam, "utf8");
          const parsed = parseFamilySpec(txt);
          if (parsed.spec) {
            const rAx = parsed.spec.axes.find((a) => a.id === parsed.spec!.discrimination.rowAxis) ?? parsed.spec.axes[0];
            const cAx = parsed.spec.axes.find((a) => a.id === parsed.spec!.discrimination.colAxis) ?? parsed.spec.axes[1] ?? rAx;
            families.push({
              file: fName,
              name: parsed.spec.name,
              description: parsed.spec.description ?? "",
              rows: rAx?.entries.length ?? 0,
              cols: cAx?.entries.length ?? 0,
            });
          }
        } catch {
          // 読込不可は無視
        }
      }

      const tableRows: EditorParamTableRow[] = [];
      for (const fName of siblingFiles().slice(0, 64)) {
        try {
          const txt = readFileSync(join(dir, fName), "utf8");
          const row = readParamTableEntry(fName, fName.replace(/\.se\.json$/i, ""), txt);
          if (row) {
            tableRows.push({
              file: row.file,
              name: row.name,
              duration: row.duration,
              params: { ...row.params },
            });
          }
        } catch {
          // 無視
        }
      }
      return json(response, 200, { dir, families, tableRows } satisfies EditorFamilyWorkspaceResponse);
    }

    if (method === "GET" && url.pathname === "/api/family-matrix") {
      const fName = url.searchParams.get("file") ?? "";
      if (!fName || fName.includes("/") || fName.includes("\\") || !fName.endsWith(".family.json")) {
        return json(response, 400, { error: "有効な *.family.json ファイル名を指定してください。" });
      }
      const famPath = resolveInsideWorkspace(dir, fName);
      if (!famPath) {
        return json(response, 404, { error: `${fName} が見つからないか、ワークスペース外を指しています。` });
      }
      try {
        const famText = readFileSync(famPath, "utf8");
        const parsed = parseFamilySpec(famText);
        if (!parsed.spec) {
          return json(response, 422, { error: parsed.issues.map((i) => i.message).join("; ") });
        }
        const archPath = resolveInsideWorkspace(dir, parsed.spec.archetype);
        if (!archPath) {
          return json(response, 403, {
            error: `archetype "${parsed.spec.archetype}" がワークスペース外を指しているか見つかりません。`,
          });
        }
        const archText = readFileSync(archPath, "utf8");
        const partLoader = createFsPartLoader(famPath, { rootBoundaryDir: dir });
        const audioLoader = createFsAudioLoader(archPath, { rootBoundaryDir: dir });
        const motionLoader = createFsMotionLoader(famPath, { rootBoundaryDir: dir, rejectSymlinks: true });
        const evalRes = evaluateFamilyMatrix(parsed.spec, archText, partLoader, audioLoader, {}, { motionLoader });
        if (!evalRes.ok) {
          return json(response, 422, { error: evalRes.error });
        }
        const rep = evalRes.report;
        return json(response, 200, {
          file: fName,
          familyName: rep.familyName,
          rowAxisLabel: rep.rowAxis.label,
          colAxisLabel: rep.colAxis.label,
          rowHeaders: [...rep.rowAxis.entries],
          colHeaders: [...rep.colAxis.entries],
          threshold: rep.threshold,
          minAdjacentMargin: rep.minAdjacentMargin,
          avgScore: rep.avgScore,
          ok: rep.ok,
          horizontalMargins: [...rep.horizontalMargins],
          verticalMargins: [...rep.verticalMargins],
          partSummaries: rep.partSummaries.map((p) => ({
            partKey: p.partKey,
            checkedCells: p.checkedCells,
            failedCells: p.failedCells,
            sampleViolations: [...p.sampleViolations],
          })),
          collisions: rep.collisions.map((c) => ({
            cellA: c.cellA,
            cellB: c.cellB,
            relation: c.relation,
            distance: c.distance,
            advice: c.advice,
          })),
          cells: rep.cells.map((c) => {
            const wavBytes = encodeWav(c.buffer, c.stats.audio.sampleRate, c.stats.audio.channels, 16);
            return {
              cellId: c.cellId,
              rowIndex: c.rowIndex,
              colIndex: c.colIndex,
              rowLabel: c.rowLabel,
              colLabel: c.colLabel,
              score: c.score.score,
              grade: c.score.grade,
              lufs: c.stats.summary.lufs,
              centroidHz: c.stats.summary.centroidHz,
              attackMs: c.stats.summary.attackMs,
              contractPassed: c.partContracts.every((p) => p.passed),
              contractViolations: c.partContracts.flatMap((p) => p.violations.map((v) => v.message)),
              wavBase64: Buffer.from(wavBytes).toString("base64"),
            };
          }),
        } satisfies EditorFamilyMatrixResponse);
      } catch (err) {
        return json(response, 500, { error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (method === "POST" && url.pathname === "/api/family-batch-param") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは一括編集できません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 32768);
      let req: Partial<EditorBatchParamEditRequest> | null = null;
      try {
        req = body === null ? null : (JSON.parse(body) as Partial<EditorBatchParamEditRequest>);
      } catch {
        req = null;
      }
      if (!req || !Array.isArray(req.files) || typeof req.param !== "string" || typeof req.expr !== "string") {
        return json(response, 400, { error: "files, param, expr を指定してください。" });
      }
      const allowedSet = new Set(siblingFiles());
      const uniqueFiles = [...new Set(req.files.map((f) => String(f)))];
      const staged: Array<{ fName: string; full: string; nextText: string; before: number | boolean; after: number | boolean }> = [];
      const skipped: string[] = [];

      // 2 フェーズ検証: 全対象ファイルをメモリ上で編集・検証し、1 件でもエラーがあれば 1 ファイルも書き込まない
      for (const fName of uniqueFiles) {
        if (!allowedSet.has(fName)) {
          skipped.push(fName);
          continue;
        }
        const full = resolveInsideWorkspace(dir, fName);
        if (!full) {
          return json(response, 403, { error: `${fName}: ワークスペース外のファイルです。` });
        }
        const origText = readFileSync(full, "utf8");
        const res = applyRelativeParamEditText(origText, req.param, req.expr, req.clamp !== false);
        if (res.error) {
          return json(response, 422, { error: `${fName}: ${res.error}` });
        }
        if (!res.changed || res.before === undefined || res.after === undefined) {
          skipped.push(fName);
          continue;
        }
        const checked = validateText(res.nextText, {
          audioLoader: createFsAudioLoader(full, { rootBoundaryDir: dir }),
          partLoader: createFsPartLoader(full, { rootBoundaryDir: dir }),
          motionLoader: createFsMotionLoader(full, { rootBoundaryDir: dir, rejectSymlinks: true }),
        });
        const err = checked.issues.find((i) => i.severity === "error");
        if (err) {
          return json(response, 422, { error: `${fName}: 編集後に検証エラー（${err.message}）` });
        }
        staged.push({ fName, full, nextText: res.nextText, before: res.before, after: res.after });
      }

      const updated: { file: string; before: number | boolean; after: number | boolean }[] = [];
      const currentReal = resolveInsideWorkspace(dir, basename(file)) ?? file;
      let touchedCurrent = false;
      for (const item of staged) {
        writeAtomic(item.full, item.nextText);
        if (item.full === currentReal || item.full === file) touchedCurrent = true;
        updated.push({ file: item.fName, before: item.before, after: item.after });
      }
      if (touchedCurrent) refresh(true);
      return json(response, 200, { updated, skipped } satisfies EditorBatchParamEditResponse);
    }

    if (method === "GET" && url.pathname === "/api/audit-workspace") {
      const sibs = siblingFiles().slice(0, 48);
      const items: EditorAuditItem[] = [];
      for (const fName of sibs) {
        const full = join(dir, fName);
        const snap = load(full, dir);
        if (!snap) {
          items.push({
            file: fName,
            name: fName.replace(/\.se\.json$/i, ""),
            description: "",
            loop: false,
            durationMs: 0,
            lufs: -120,
            peakDb: -120,
            truePeakDbtp: -120,
            monoLossDb: 0,
            phoneLossDb: 0,
            score: 0,
            grade: "D",
            warningCount: 1,
            error: "ファイルを読めません",
          });
          continue;
        }
        const audioAssets: Record<string, DecodedAudio> = {};
        for (const [relPath, entry] of Object.entries(snap.audioFiles)) {
          if ("key" in entry) {
            const bytes = snap.audioData.get(entry.key);
            if (bytes) {
              const dec = decodeWav(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
              if (dec.ok) audioAssets[relPath] = dec.audio;
            }
          }
        }
        const audioLoader = (relPath: string): AudioFileLoadResult => {
          const hit = audioAssets[relPath];
          return hit ? { ok: true, audio: hit } : { ok: false, message: `音声が見つかりません: ${relPath}` };
        };
        try {
          const parsedObj = parseJson(snap.text).value as JsonObject | undefined;
          const desc = typeof parsedObj?.description === "string" ? parsedObj.description : "";
          const v = validateText(snap.text, {
            audioLoader,
            partLoader: createFsPartLoader(full, { rootBoundaryDir: dir }),
            motionLoader: createFsMotionLoader(full, { rootBoundaryDir: dir, rejectSymlinks: true }),
          });
          const firstErr = v.issues.find((i) => i.severity === "error");
          if (!v.graph || firstErr) {
            items.push({
              file: fName,
              name: fName.replace(/\.se\.json$/i, ""),
              description: desc,
              loop: false,
              durationMs: 0,
              lufs: -120,
              peakDb: -120,
              truePeakDbtp: -120,
              monoLossDb: 0,
              phoneLossDb: 0,
              score: 0,
              grade: "D",
              warningCount: v.issues.length,
              error: firstErr?.message ?? "検証エラー",
            });
            continue;
          }
          const r = renderGraph(v.graph, { audioAssets, renderMode: "export" });
          const st = analyzeAudio(r.buffer, r.stereoBeforeMono, v.graph.audio, {
            tonalGraph: hasActiveNoteSequencer(v.graph),
          });
          const sc = evaluateAudioScore(st);
          items.push({
            file: fName,
            name: fName.replace(/\.se\.json$/i, ""),
            description: desc,
            loop: v.graph.audio.loop,
            durationMs: Math.round(v.graph.audio.duration * 1000),
            lufs: Number.isFinite(st.summary.lufs) ? Number(st.summary.lufs.toFixed(1)) : -120,
            peakDb: Number.isFinite(st.summary.peakDb) ? Number(st.summary.peakDb.toFixed(1)) : -120,
            truePeakDbtp: Number.isFinite(st.summary.truePeakDbtp) ? Number(st.summary.truePeakDbtp.toFixed(1)) : -120,
            monoLossDb: Number(st.summary.monoLossDb.toFixed(1)),
            phoneLossDb: Number(st.summary.phoneLossDb.toFixed(1)),
            score: sc.score,
            grade: sc.grade,
            warningCount: st.warnings.length,
          });
        } catch (err) {
          items.push({
            file: fName,
            name: fName.replace(/\.se\.json$/i, ""),
            description: "",
            loop: false,
            durationMs: 0,
            lufs: -120,
            peakDb: -120,
            truePeakDbtp: -120,
            monoLossDb: 0,
            phoneLossDb: 0,
            score: 0,
            grade: "D",
            warningCount: 1,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return json(response, 200, { dir, items } satisfies EditorAuditWorkspaceResponse);
    }

    if (method === "POST" && url.pathname === "/api/audit-normalize") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは補正できません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 8192);
      let payload: { file?: unknown; targetLufs?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { file?: unknown; targetLufs?: unknown });
      } catch {
        payload = null;
      }
      const targetName = typeof payload?.file === "string" ? payload.file : "";
      const targetLufs = typeof payload?.targetLufs === "number" && Number.isFinite(payload.targetLufs) ? payload.targetLufs : -16;
      if (!siblingFiles().includes(targetName)) {
        return json(response, 404, { error: `${targetName} が作業フォルダに見つかりません。` });
      }
      const targetPath = join(dir, targetName);
      const snap = load(targetPath, dir);
      if (!snap) return json(response, 404, { error: "ファイルを読めません。" });
      const normAudioLoader = createFsAudioLoader(targetPath, { rootBoundaryDir: dir });
      const normPartLoader = createFsPartLoader(targetPath, { rootBoundaryDir: dir });
      const normMotionLoader = createFsMotionLoader(targetPath, { rootBoundaryDir: dir, rejectSymlinks: true });
      const v0 = validateText(snap.text, { audioLoader: normAudioLoader, partLoader: normPartLoader, motionLoader: normMotionLoader });
      if (!v0.graph) return json(response, 422, { error: "グラフに検証エラーがあります。" });
      const r0 = renderGraph(v0.graph, { audioLoader: normAudioLoader, renderMode: "export" });
      const st0 = analyzeAudio(r0.buffer, r0.stereoBeforeMono, v0.graph.audio, {
        tonalGraph: hasActiveNoteSequencer(v0.graph),
      });
      if (!Number.isFinite(st0.summary.lufs) || st0.summary.lufs < -90) {
        return json(response, 422, { error: "無音ファイルのため音量補正できません。" });
      }
      const deltaDb = Math.max(-14, Math.min(14, Number((targetLufs - st0.summary.lufs).toFixed(1))));
      // 末尾に近い gain 持ちノード（dyn.ott.outGain / mix.layers.gain1..8 / 音源.gain）へ安全に反映
      let updatedText = snap.text;
      const parsedObj = parseJson(snap.text).value as { nodes?: Record<string, JsonObject> } | undefined;
      const nodesRec = parsedObj?.nodes ?? {};
      const orderRev = [...v0.graph.order].reverse();
      let applied = false;
      for (const nid of orderRev) {
        const rawN = nodesRec[nid];
        if (!rawN || rawN.disabled === true) continue;
        const t = String(rawN.type ?? "");
        if (t === "dyn.ott" && (rawN.outGain === undefined || typeof rawN.outGain === "number")) {
          const curG = typeof rawN.outGain === "number" ? rawN.outGain : 0;
          updatedText = setNodeValue(updatedText, nid, "outGain", Math.max(-24, Math.min(18, Number((curG + deltaDb).toFixed(1)))));
          applied = true;
          break;
        }
        if (t === "mix.layers") {
          let touched = false;
          for (let s = 1; s <= 16; s++) {
            if (typeof rawN[`in${s}`] === "string" && (rawN[`gain${s}`] === undefined || typeof rawN[`gain${s}`] === "number")) {
              const curG = typeof rawN[`gain${s}`] === "number" ? (rawN[`gain${s}`] as number) : 0;
              updatedText = setNodeValue(updatedText, nid, `gain${s}`, Math.max(-48, Math.min(18, Number((curG + deltaDb).toFixed(1)))));
              touched = true;
            }
          }
          if (touched) {
            applied = true;
            break;
          }
        }
        if ((t.startsWith("osc.") || t.startsWith("phys.") || t === "seq.notes") && (rawN.gain === undefined || typeof rawN.gain === "number")) {
          const curG = typeof rawN.gain === "number" ? rawN.gain : 0;
          updatedText = setNodeValue(updatedText, nid, "gain", Math.max(-48, Math.min(12, Number((curG + deltaDb).toFixed(1)))));
          applied = true;
          break;
        }
      }
      if (applied && updatedText !== snap.text) {
        writeAtomic(targetPath, updatedText);
        if (targetPath === file) refresh(true);
      }
      const v1 = validateText(updatedText, { audioLoader: normAudioLoader, partLoader: normPartLoader, motionLoader: normMotionLoader });
      const r1 = v1.graph ? renderGraph(v1.graph, { audioLoader: normAudioLoader, renderMode: "export" }) : r0;
      const st1 = v1.graph
        ? analyzeAudio(r1.buffer, r1.stereoBeforeMono, v1.graph.audio, {
            tonalGraph: hasActiveNoteSequencer(v1.graph),
          })
        : st0;
      const sc1 = evaluateAudioScore(st1);
      const desc = typeof (parseJson(updatedText).value as JsonObject | undefined)?.description === "string"
        ? String((parseJson(updatedText).value as JsonObject).description)
        : "";
      return json(response, 200, {
        file: targetName,
        name: targetName.replace(/\.se\.json$/i, ""),
        description: desc,
        loop: v1.graph?.audio.loop ?? false,
        durationMs: Math.round((v1.graph?.audio.duration ?? 0) * 1000),
        lufs: Number(st1.summary.lufs.toFixed(1)),
        peakDb: Number(st1.summary.peakDb.toFixed(1)),
        truePeakDbtp: Number(st1.summary.truePeakDbtp.toFixed(1)),
        monoLossDb: Number(st1.summary.monoLossDb.toFixed(1)),
        phoneLossDb: Number(st1.summary.phoneLossDb.toFixed(1)),
        score: sc1.score,
        grade: sc1.grade,
        warningCount: st1.warnings.length,
      } satisfies EditorAuditItem);
    }

    if (method === "POST" && url.pathname === "/api/probe") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからはプローブを実行できません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      if (!snapshot) return json(response, 404, { error: "対象グラフが開かれていません。" });
      const body = await readBody(request, 16384);
      if (body === null) {
        return json(response, 413, { error: "リクエスト本文がサイズ上限（16KB）を超えています。" });
      }
      let req: Partial<EditorProbeRequest> = {};
      if (body.trim().length > 0) {
        try {
          const parsedBody: unknown = JSON.parse(body);
          if (typeof parsedBody !== "object" || parsedBody === null || Array.isArray(parsedBody)) {
            return json(response, 400, { error: "JSON オブジェクトを送信してください。" });
          }
          req = parsedBody as Partial<EditorProbeRequest>;
        } catch {
          return json(response, 400, { error: "リクエスト JSON の構文が不正です。" });
        }
      }
      const probeId = typeof req.probeId === "string" && req.probeId.trim() ? req.probeId.trim() : undefined;
      const includeAbAudio = req.includeAbAudio === true;
      const snapAtStart = snapshot;
      const fileAtStart = file;
      const audioAssets: Record<string, DecodedAudio> = {};
      for (const [relPath, entry] of Object.entries(snapAtStart.audioFiles)) {
        if ("key" in entry) {
          const bytes = snapAtStart.audioData.get(entry.key);
          if (bytes) {
            const dec = decodeWav(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
            if (dec.ok) audioAssets[relPath] = dec.audio;
          }
        }
      }
      const audioLoader = (relPath: string): AudioFileLoadResult => {
        const hit = audioAssets[relPath];
        return hit ? { ok: true, audio: hit } : { ok: false, message: `音声が見つかりません: ${relPath}` };
      };
      const partLoader = createFsPartLoader(fileAtStart, { rootBoundaryDir: dir });
      const motionLoader = createFsMotionLoader(fileAtStart, { rootBoundaryDir: dir, rejectSymlinks: true });
      const validated = validateText(snapAtStart.text, { audioLoader, partLoader, motionLoader });
      const firstErr = validated.issues.find((i) => i.severity === "error");
      if (!validated.graph || firstErr) {
        return json(response, 422, { error: firstErr?.message ?? "グラフに検証エラーがあります。" });
      }
      const graph = validated.graph;
      if (probeId && !(graph.direction?.probes.some((p) => p.id === probeId) ?? false)) {
        return json(response, 400, { error: `指定されたプローブ ID "${probeId}" が direction.probes に見つかりません。` });
      }
      const canAttachAudio = includeAbAudio && graph.audio.duration <= 10;
      const report = runDirectionProbes(graph, snapAtStart.text, {
        compileOptions: { audioLoader, partLoader, motionLoader },
        renderOptions: { audioAssets, audioLoader, renderMode: "export" },
        ...(probeId ? { probeId } : {}),
        includeAbAudio: canAttachAudio,
      });
      const dtoProbes: EditorProbeItemDto[] = report.probes.map((p, idx) => {
        const attachAudio = canAttachAudio && idx < 4 && p.abAudio !== undefined;
        let baselineWavBase64: string | undefined;
        let counterfactualWavBase64: string | undefined;
        if (attachAudio && p.abAudio) {
          const bWav = encodeWav(p.abAudio.baseline, graph.audio.sampleRate, graph.audio.channels, 16);
          const cWav = encodeWav(p.abAudio.counterfactual, graph.audio.sampleRate, graph.audio.channels, 16);
          baselineWavBase64 = Buffer.from(bWav).toString("base64");
          counterfactualWavBase64 = Buffer.from(cWav).toString("base64");
        }
        return {
          id: p.id,
          intent: p.intent,
          reachable: p.reachable,
          originNodes: [...p.originNodes],
          windowMs: [p.windowMs[0], p.windowMs[1]],
          stages: p.stages.map((s) => ({
            nodeId: s.nodeId,
            nodeType: s.nodeType,
            weightedContrastPct: s.weightedContrastPct,
            signedRmsDeltaDb: s.signedRmsDeltaDb,
            diffEnergyRatio: s.diffEnergyRatio,
            classification: s.classification,
          })),
          finalClassification: p.finalClassification,
          finalContrastPct: p.finalContrastPct,
          signedLufsDeltaDb: p.signedLufsDeltaDb,
          signedCentroidDeltaHz: p.signedCentroidDeltaHz,
          crushedAtNode: p.crushedAtNode,
          passed: p.passed,
          note: p.note,
          ...(baselineWavBase64 !== undefined ? { baselineWavBase64 } : {}),
          ...(counterfactualWavBase64 !== undefined ? { counterfactualWavBase64 } : {}),
          ...(attachAudio && p.abAudio ? { baselineGainDb: p.abAudio.baselineGainDb, counterfactualGainDb: p.abAudio.counterfactualGainDb } : {}),
        };
      });
      return json(response, 200, {
        ok: report.ok,
        revision: snapAtStart.revision,
        report: {
          ...report,
          probes: dtoProbes,
        },
      } satisfies EditorProbeResponse);
    }

    if (method === "POST" && url.pathname === "/api/surface-invert") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは逆設計を実行できません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 16384);
      if (body === null) {
        return json(response, 413, { error: "リクエスト本文がサイズ上限（16KB）を超えています。" });
      }
      let req: Partial<EditorSurfaceInvertRequest> | null = null;
      try {
        const parsedBody: unknown = JSON.parse(body);
        req = typeof parsedBody === "object" && parsedBody !== null && !Array.isArray(parsedBody)
          ? (parsedBody as Partial<EditorSurfaceInvertRequest>)
          : null;
      } catch {
        req = null;
      }
      if (!req || !Array.isArray(req.timesMs) || req.timesMs.length < 2 || req.timesMs.length > 64) {
        return json(response, 400, { error: "timesMs は 2〜64 個の打撃時刻配列（ms）で指定してください。" });
      }
      const timesMs: number[] = [];
      for (const rawT of req.timesMs) {
        if (typeof rawT !== "number" || !Number.isFinite(rawT) || rawT < 0 || rawT > 10000) {
          return json(response, 400, { error: "timesMs には 0〜10000 ms の有限数値を指定してください。" });
        }
        timesMs.push(rawT);
      }
      const validModes = new Set<RhythmInvertMode>([
        "uniform_teeth_accel",
        "worn_teeth_const",
        "stalling_resistance",
        "missing_tooth",
      ]);
      const mode: RhythmInvertMode =
        typeof req.mode === "string" && validModes.has(req.mode as RhythmInvertMode)
          ? (req.mode as RhythmInvertMode)
          : "uniform_teeth_accel";
      const lengthMm =
        typeof req.lengthMm === "number" && Number.isFinite(req.lengthMm)
          ? Math.max(10, Math.min(2000, req.lengthMm))
          : undefined;
      try {
        const inv = invertRhythmToSurface(timesMs, {
          mode,
          ...(lengthMm !== undefined ? { lengthMm } : {}),
        });
        if (!inv.ok) {
          return json(response, 422, { error: inv.error });
        }
        const result = inv.result;
        let previewWavBase64: string | undefined;
        const previewDur = Math.max(0.2, Math.min(5.0, result.durationSec));
        if (req.includePreviewWav === true && result.durationSec <= 5.0) {
          const previewGraph = JSON.stringify({
            version: 1,
            audio: { duration: previewDur, sampleRate: 48000, channels: 2, loop: false },
            nodes: {
              surf: {
                type: "phys.surface",
                lengthMm: result.lengthMm,
                autoScan: false,
                teethSpec: result.teethSpec,
                posMm: { keys: result.posKeys.map(([t, x]) => [t, x]) },
                pressure: { keys: result.pressureKeys.map(([t, p]) => [t, p]) },
                roughness: 0.35,
              },
              out: { type: "output.wav", in: "surf" },
            },
          });
          const vPrev = validateText(previewGraph);
          if (vPrev.graph) {
            const rPrev = renderGraph(vPrev.graph);
            const wavBytes = encodeWav(rPrev.buffer, 48000, 2, 16);
            previewWavBase64 = Buffer.from(wavBytes).toString("base64");
          }
        }
        return json(response, 200, {
          result,
          ...(previewWavBase64 !== undefined ? { previewWavBase64 } : {}),
        } satisfies EditorSurfaceInvertResponse);
      } catch (err) {
        return json(response, 422, { error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (method === "POST" && url.pathname === "/api/upload-wav") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからはアップロードできません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, MAX_WAV_BYTES * 2);
      let payload: { filename?: unknown; wavBase64?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { filename?: unknown; wavBase64?: unknown });
      } catch {
        payload = null;
      }
      const rawFn = typeof payload?.filename === "string" ? payload.filename.trim() : "dropped.wav";
      const safeStem = rawFn.replace(/\.wav$/i, "").replace(/[^a-zA-Z0-9._-]/g, "_") || "dropped";
      const finalFn = `${safeStem.slice(0, 48)}.wav`;
      const b64 = typeof payload?.wavBase64 === "string" ? payload.wavBase64 : "";
      if (!b64) return json(response, 400, { error: "WAV データが空です。" });
      const bytes = Buffer.from(b64, "base64");
      if (bytes.byteLength < 44 || bytes.byteLength > MAX_WAV_BYTES) {
        return json(response, 400, { error: "WAV ファイルサイズが範囲外です。" });
      }
      const decoded = decodeWav(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      if (!decoded.ok) {
        return json(response, 422, { error: `無効な WAV ファイルです: ${decoded.error}` });
      }
      const assetsDir = join(dir, "assets");
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, finalFn), bytes);
      refresh(true);
      return json(response, 200, {
        relPath: `assets/${finalFn}`,
        sampleRate: decoded.audio.sampleRate,
        channels: decoded.audio.channels,
        duration: decoded.audio.duration,
      } satisfies EditorUploadWavResponse);
    }

    if (method === "GET" && url.pathname.startsWith("/api/audio/")) {
      const key = url.pathname.slice("/api/audio/".length);
      const data = snapshot?.audioData.get(key);
      if (!data) return json(response, 404, { error: "その音声ファイルは現在のグラフでは使われていません。" });
      response.writeHead(200, {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(data);
      return;
    }

    if (method === "GET" && url.pathname === "/api/events") {
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });
      clients.add(response);
      send(response);
      request.on("close", () => clients.delete(response));
      return;
    }

    if (method === "POST" && url.pathname === "/api/switch") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは切り替えられません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, 4096);
      let payload: { file?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { file?: unknown });
      } catch {
        payload = null;
      }
      const nextName = payload?.file;
      if (
        typeof nextName !== "string" ||
        !nextName.endsWith(".se.json") ||
        nextName.includes("/") ||
        nextName.includes("\\") ||
        basename(nextName) !== nextName
      ) {
        return json(response, 400, { error: "同じフォルダの .se.json ファイル名を指定してください。" });
      }
      const nextPath = join(dir, nextName);
      if (!existsSync(nextPath) || !statSync(nextPath).isFile()) {
        return json(response, 404, { error: `${nextName} が見つかりません。` });
      }
      file = nextPath;
      refresh(true);
      if (!snapshot) return json(response, 404, { error: `${nextName} を読めませんでした。` });
      return json(response, 200, graphResponse(snapshot));
    }

    if (method === "POST" && url.pathname === "/api/files") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは作成できません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, MAX_GRAPH_BYTES * 2);
      let payload: { name?: unknown; source?: unknown; preset?: unknown; text?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { name?: unknown; source?: unknown; preset?: unknown; text?: unknown });
      } catch {
        payload = null;
      }
      const rawName = typeof payload?.name === "string" ? payload.name.trim() : "";
      const nextName = rawName.endsWith(".se.json") ? rawName : `${rawName}.se.json`;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.se\.json$/.test(nextName) || basename(nextName) !== nextName) {
        return json(response, 400, { error: "ファイル名は英数字・ドット・ハイフン・アンダースコアで指定してください。" });
      }
      const targetPath = join(dir, nextName);
      if (existsSync(targetPath)) {
        return json(response, 409, { error: `${nextName} はすでに存在します。` });
      }
      let content: string | null = null;
      if (payload?.source === "current") {
        content = snapshot?.text ?? null;
      } else if (payload?.source === "preset" && typeof payload.preset === "string") {
        const hit = listPresets().find(
          (p) => p.entry.name === payload!.preset || `${p.entry.kind}:${p.entry.name}` === payload!.preset,
        );
        if (hit) content = hit.readContent();
      } else if (payload?.source === "text" && typeof payload.text === "string") {
        if (parseJson(payload.text).value !== undefined) {
          content = payload.text;
        }
      }
      if (content === null) {
        return json(response, 400, { error: "複製元またはプリセットが見つかりません。" });
      }
      try {
        writeAtomic(targetPath, content);
      } catch (error) {
        return json(response, 500, {
          error: `作成できませんでした: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      file = targetPath;
      refresh(true);
      if (!snapshot) return json(response, 500, { error: `${nextName} を読めませんでした。` });
      return json(response, 200, graphResponse(snapshot));
    }

    if (method === "PUT" && url.pathname === "/api/graph") {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.includes(origin)) {
        return json(response, 403, { error: "このページからは書き込めません。" });
      }
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(response, 415, { error: "Content-Type は application/json にしてください。" });
      }
      const body = await readBody(request, MAX_GRAPH_BYTES * 2);
      let payload: { text?: unknown; baseRevision?: unknown } | null = null;
      try {
        payload = body === null ? null : (JSON.parse(body) as { text?: unknown; baseRevision?: unknown });
      } catch {
        payload = null;
      }
      if (
        payload === null ||
        typeof payload.text !== "string" ||
        !(typeof payload.baseRevision === "string" || payload.baseRevision === null)
      ) {
        return json(response, 400, { error: "本文は { text, baseRevision } の形にしてください。" });
      }
      if (Buffer.byteLength(payload.text) > MAX_GRAPH_BYTES) {
        return json(response, 413, { error: "グラフファイルが大きすぎます。" });
      }
      if (parseJson(payload.text).value === undefined) {
        return json(response, 422, { error: "JSON として読めない内容は書き込めません。" });
      }

      refresh();
      if ((snapshot?.revision ?? null) !== payload.baseRevision) {
        return json(
          response,
          409,
          snapshot ? graphResponse(snapshot) : { error: `${basename(file)} が見つかりません。`, path: file },
        );
      }
      try {
        writeAtomic(file, payload.text);
      } catch (error) {
        return json(response, 500, {
          error: `書き込めませんでした: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      refresh();
      return json(response, 200, { revision: snapshot?.revision ?? null });
    }

    return json(response, 404, { error: "指定されたパスは存在しません。" });
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) {
        json(response, 500, { error: error instanceof Error ? error.message : String(error) });
      } else {
        response.end();
      }
    });
  });

  const stopWatching = (): void => {
    clearInterval(poll);
    clearTimeout(debounce);
    watcher?.close();
  };

  try {
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(options.port, "127.0.0.1", () => {
        server.off("error", fail);
        done();
      });
    });
  } catch (error) {
    stopWatching();
    throw error;
  }
  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : options.port;

  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    close: () =>
      new Promise<void>((done) => {
        stopWatching();
        for (const client of clients) client.end();
        clients.clear();
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
