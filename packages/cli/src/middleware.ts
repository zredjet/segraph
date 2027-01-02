// 所有権宣言＆3 者比較つき Wwise / FMOD 差分同期＆下流コンテキスト抽出エンジン（Wave 25）。
// 既存 Wwise (.wwu) / FMOD Studio (Metadata/*.xml) をゼロ依存のスタックベース XML パーサで読み取り専用解析し、
// 人間の手動設定（バス・空間・イベント）を破壊しない差分同期計画・逆引き影響分析・段階的到達ステータス・下流ソフトプルーフ文脈を生成する。

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  sha256Bytes,
  sha256Text,
  type DownstreamBusProfile,
  type DownstreamContextFile,
} from "@segraph/core";
import type { ExportSoundEntry } from "./export";
import { canonicalizeExistingAncestor, isPathInsideDir } from "./partLoader";

export type MiddlewareTarget = "wwise" | "fmod";
export type FieldOwner = "segraph" | "middleware" | "shared";

export interface MiddlewareOwnershipPolicy {
  readonly audioFiles: FieldOwner;
  readonly variants: FieldOwner;
  readonly loopPoints: FieldOwner;
  readonly markers: FieldOwner;
  readonly busRouting: FieldOwner;
  readonly spatialization: FieldOwner;
  readonly events: FieldOwner;
  readonly volumeDb: FieldOwner;
}

export const DEFAULT_OWNERSHIP_POLICY: MiddlewareOwnershipPolicy = {
  audioFiles: "segraph",
  variants: "segraph",
  loopPoints: "segraph",
  markers: "segraph",
  busRouting: "middleware",
  spatialization: "middleware",
  events: "middleware",
  volumeDb: "shared",
};

const VALID_OWNERS = new Set<string>(["segraph", "middleware", "shared"]);

export function validateOwnershipOverrides(raw: unknown): {
  overrides: Partial<MiddlewareOwnershipPolicy>;
  error?: string;
} {
  if (raw === undefined) return { overrides: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { overrides: {}, error: "middleware.ownership はオブジェクトで指定してください。" };
  }
  const overrides: Partial<Record<keyof MiddlewareOwnershipPolicy, FieldOwner>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Object.hasOwn(DEFAULT_OWNERSHIP_POLICY, k)) {
      return { overrides: {}, error: `middleware.ownership に未知のキー "${k}" があります。` };
    }
    if (typeof v !== "string" || !VALID_OWNERS.has(v)) {
      return {
        overrides: {},
        error: `middleware.ownership.${k} は "segraph" / "middleware" / "shared" のいずれかで指定してください。`,
      };
    }
    overrides[k as keyof MiddlewareOwnershipPolicy] = v as FieldOwner;
  }
  return { overrides };
}

export interface ObservedMiddlewareSound {
  readonly id: string;
  readonly guid?: string;
  readonly name: string;
  readonly audioFiles: readonly string[];
  readonly busName: string;
  readonly volumeDb: number;
  readonly loop: boolean;
  readonly spatialized: boolean;
  /** このサウンド（または親コンテナ）を参照しているイベント名一覧（逆引き影響分析）。 */
  readonly referencedByEvents: readonly string[];
  readonly sourceFile: string;
}

export interface ObservedMiddlewareProject {
  readonly target: MiddlewareTarget;
  readonly projectDir: string;
  readonly projectId: string;
  readonly sounds: ReadonlyMap<string, ObservedMiddlewareSound>;
  readonly buses: ReadonlyMap<string, DownstreamBusProfile>;
  readonly scannedFiles: number;
  /** プロジェクト内から参照関係を確認できたか（空プロジェクトや未確認範囲の明示用）。 */
  readonly referenceCoverage: "verified" | "partial" | "none";
}

export interface SyncBaselineEntry {
  readonly soundId: string;
  readonly segraphHash: string;
  readonly segraphFiles: readonly string[];
  readonly segraphLoop: boolean;
  /** 前回同期時点の segraph 側出力 LUFS（実測ラウドネス基準、3-Way 音量競合比較用）。 */
  readonly segraphVolumeDb: number;
  readonly middlewareVolumeDb: number;
  readonly middlewareBus: string;
  readonly middlewareSpatialized: boolean;
  readonly middlewareLoop: boolean;
  readonly middlewareAudioFiles?: readonly string[];
  readonly deliveredFileHashes?: Readonly<Record<string, string>>;
}

export interface SyncBaselineState {
  readonly version: 1;
  readonly target: MiddlewareTarget;
  readonly projectId?: string;
  readonly entries: Record<string, SyncBaselineEntry>;
}

export type SyncBaselineLoadResult =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly state: SyncBaselineState }
  | { readonly status: "corrupt"; readonly error: string };

export type SyncStageState = "verified" | "unverified" | "pending";

export interface SoundLifecycleStages {
  readonly rendered: SyncStageState;
  readonly imported: SyncStageState;
  readonly referenced: SyncStageState;
  readonly built: SyncStageState;
  readonly observed: SyncStageState;
  readonly approved: SyncStageState;
}

export interface SyncFieldConflict {
  readonly field: keyof MiddlewareOwnershipPolicy;
  readonly baseValue: string;
  readonly segraphValue: string;
  readonly middlewareValue: string;
  readonly message: string;
}

export type SyncActionKind =
  | "create"
  | "update"
  | "unchanged"
  | "conflict"
  | "orphan_referenced"
  | "orphan_unreferenced";

export interface SyncSoundPlanItem {
  readonly soundId: string;
  readonly action: SyncActionKind;
  readonly updatedFiles: readonly string[];
  readonly preservedManualFields: readonly string[];
  readonly impactedEvents: readonly string[];
  readonly conflicts: readonly SyncFieldConflict[];
  readonly stages: SoundLifecycleStages;
  readonly note?: string;
}

export interface MiddlewareSyncPlan {
  readonly target: MiddlewareTarget;
  readonly ownership: MiddlewareOwnershipPolicy;
  readonly referenceCoverage: "verified" | "partial" | "none";
  readonly summary: {
    readonly createCount: number;
    readonly updateCount: number;
    readonly unchangedCount: number;
    readonly conflictCount: number;
    readonly orphanReferencedCount: number;
    readonly orphanUnreferencedCount: number;
    readonly totalImpactedEvents: number;
    readonly totalPreservedManualFields: number;
  };
  readonly items: readonly SyncSoundPlanItem[];
  readonly downstreamContext: DownstreamContextFile;
}

// ---- ゼロ依存スタックベース XML 構造パーサ ----------------------------------------------------

interface XmlNode {
  readonly tag: string;
  readonly tagLower: string;
  readonly attrs: Record<string, string>;
  readonly children: XmlNode[];
  text: string;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of raw.matchAll(attrRe)) {
    const key = m[1]!.toLowerCase();
    const val = m[2] !== undefined ? m[2] : (m[3] ?? "");
    attrs[key] = decodeXmlEntities(val);
  }
  return attrs;
}

/**
 * 入れ子要素・自己完結タグ・任意属性順序・コメント/CDATA/PI を正しく扱う軽量スタックベース XML パーサ。
 * 非貪欲正規表現による親子の取り違えや兄弟タグ跨ぎ誤読を完全に防止する。
 */
function parseXmlTree(xml: string): XmlNode {
  const root: XmlNode = { tag: "#root", tagLower: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let i = 0;
  const n = xml.length;

  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      stack[stack.length - 1]!.text += decodeXmlEntities(xml.slice(i));
      break;
    }
    if (lt > i) {
      stack[stack.length - 1]!.text += decodeXmlEntities(xml.slice(i, lt));
    }

    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const content = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      stack[stack.length - 1]!.text += content;
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }

    // クォート内の '>' を飛ばしてタグ終端を検出
    let j = lt + 1;
    let quote: string | null = null;
    while (j < n) {
      const ch = xml[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    if (j >= n) break;

    const inner = xml.slice(lt + 1, j).trim();
    i = j + 1;
    if (!inner) continue;

    if (inner.startsWith("/")) {
      const closeTag = inner.slice(1).trim().toLowerCase();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s]!.tagLower === closeTag) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;
    const sp = body.search(/[\s/]/);
    const tag = sp < 0 ? body : body.slice(0, sp);
    const attrRaw = sp < 0 ? "" : body.slice(sp + 1);
    const node: XmlNode = {
      tag,
      tagLower: tag.toLowerCase(),
      attrs: parseXmlAttrs(attrRaw),
      children: [],
      text: "",
    };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

function findDirectChild(node: XmlNode, tagLower: string): XmlNode | undefined {
  return node.children.find((c) => c.tagLower === tagLower);
}

function findAllDescendants(node: XmlNode, tagLower: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of node.children) {
    if (c.tagLower === tagLower) out.push(c);
    findAllDescendants(c, tagLower, out);
  }
  return out;
}

function collectFilesByExt(projectRoot: string, ext: string): string[] {
  const realRoot = canonicalizeExistingAncestor(projectRoot);
  const visitedDirs = new Set<string>();
  const out: string[] = [];

  const walk = (dir: string): void => {
    let realDir: string;
    try {
      realDir = realpathSync(dir);
    } catch {
      return;
    }
    if (!isPathInsideDir(realDir, realRoot)) return;
    if (visitedDirs.has(realDir)) return;
    visitedDirs.add(realDir);

    let names: string[];
    try {
      names = readdirSync(realDir).sort();
    } catch {
      return;
    }

    for (const name of names) {
      const full = join(realDir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (name === ".git" || name === "node_modules" || name === ".cache") continue;
        walk(full);
      } else if (st.isFile() && name.toLowerCase().endsWith(ext)) {
        try {
          const realFile = realpathSync(full);
          if (isPathInsideDir(realFile, realRoot)) out.push(realFile);
        } catch {
          // 無視
        }
      }
    }
  };

  walk(projectRoot);
  return out;
}

function stripExtAndDirs(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .pop()!
    .replace(/\.(wav|ogg|mp3)$/i, "");
}

function normalizeSoundIdKey(raw: string): string {
  return stripExtAndDirs(raw)
    .replace(/_v\d+$/i, "")
    .replace(/_\d{2}$/, "");
}

function computeProjectId(target: MiddlewareTarget, projectDir: string): string {
  const real = canonicalizeExistingAncestor(projectDir);
  return `${target}:${sha256Text(real).slice(0, 12)}`;
}

// ---- Wwise .wwu 読み取り専用スキャナ ----------------------------------------------------------

function readWwiseDirectProps(node: XmlNode): Map<string, string> {
  const props = new Map<string, string>();
  const propList = findDirectChild(node, "propertylist");
  if (!propList) return props;
  for (const ch of propList.children) {
    if (ch.tagLower !== "property") continue;
    const pName = ch.attrs.name;
    const pVal = ch.attrs.value;
    if (pName && pVal !== undefined) props.set(pName.toLowerCase(), pVal);
  }
  return props;
}

function readWwiseDirectBusRef(node: XmlNode): string | undefined {
  const refList = findDirectChild(node, "referencelist");
  if (!refList) return undefined;
  for (const ref of refList.children) {
    if (ref.tagLower === "reference" && ref.attrs.name?.toLowerCase() === "outputbus") {
      const objRef = findDirectChild(ref, "objectref");
      if (objRef?.attrs.name) return objRef.attrs.name;
    }
  }
  return undefined;
}

function readWwiseDirectComment(node: XmlNode): string {
  const c = findDirectChild(node, "comment");
  return c ? c.text.trim() : "";
}

/**
 * ローカル Wwise プロジェクト配下の `.wwu`（Work Unit XML）を読み取り専用で走査する。
 * 入れ子 Bus / RandomSequenceContainer / Sound の直属プロパティと、GUID/名前ベースの親コンテナ経由 Event 参照を正確に抽出する。
 */
export function scanWwiseProject(projectDir: string): ObservedMiddlewareProject {
  const absDir = resolve(projectDir);
  const projectId = computeProjectId("wwise", absDir);
  const wwuFiles = collectFilesByExt(absDir, ".wwu");
  const sounds = new Map<string, ObservedMiddlewareSound>();
  const buses = new Map<string, DownstreamBusProfile>();

  const eventsByTargetGuid = new Map<string, Set<string>>();
  const eventsByTargetName = new Map<string, Set<string>>();
  const trees: Array<{ file: string; root: XmlNode }> = [];

  for (const file of wwuFiles) {
    let xml: string;
    try {
      xml = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    trees.push({ file, root: parseXmlTree(xml) });
  }

  // パス 1: Event 参照（GUID・名前両対応）と入れ子 Bus 定義を全ツリーから抽出
  const addEventRef = (map: Map<string, Set<string>>, key: string | undefined, evName: string): void => {
    if (!key) return;
    let s = map.get(key);
    if (!s) {
      s = new Set();
      map.set(key, s);
    }
    s.add(evName);
  };

  for (const { root } of trees) {
    for (const ev of findAllDescendants(root, "event")) {
      const evName = ev.attrs.name;
      if (!evName) continue;
      for (const objRef of findAllDescendants(ev, "objectref")) {
        if (objRef.attrs.id) addEventRef(eventsByTargetGuid, objRef.attrs.id.toLowerCase(), evName);
        if (objRef.attrs.name) {
          addEventRef(eventsByTargetName, objRef.attrs.name, evName);
          addEventRef(eventsByTargetName, normalizeSoundIdKey(objRef.attrs.name), evName);
        }
      }
    }

    for (const bus of findAllDescendants(root, "bus")) {
      const busName = bus.attrs.name;
      if (!busName) continue;
      const props = readWwiseDirectProps(bus);
      const rawVol = props.get("busvolume") ?? props.get("volume");
      const rawHp = props.get("highpass");
      const rawLp = props.get("lowpass");
      const volDb = rawVol !== undefined && Number.isFinite(Number(rawVol)) ? Number(rawVol) : 0;
      const hpPct = rawHp !== undefined && Number.isFinite(Number(rawHp)) ? Number(rawHp) : 0;
      const lpPct = rawLp !== undefined && Number.isFinite(Number(rawLp)) ? Number(rawLp) : 0;
      buses.set(busName, {
        busName,
        volumeDb: volDb,
        ...(hpPct > 0 ? { highpassHz: Math.round(20 * Math.pow(2, (hpPct / 100) * 8)) } : {}),
        ...(lpPct > 0 ? { lowpassHz: Math.round(20000 * Math.pow(2, -(lpPct / 100) * 6)) } : {}),
        source: "wwise",
      });
    }
  }

  // パス 2: Actor-Mixer 階層を再帰走査し、親コンテナのイベント参照・OutputBus を子孫へ継承
  const lookupDirectEvents = (node: XmlNode, name: string): Set<string> => {
    const out = new Set<string>();
    const guid = node.attrs.id?.toLowerCase();
    if (guid) {
      for (const e of eventsByTargetGuid.get(guid) ?? []) out.add(e);
    }
    for (const e of eventsByTargetName.get(name) ?? []) out.add(e);
    for (const e of eventsByTargetName.get(normalizeSoundIdKey(name)) ?? []) out.add(e);
    return out;
  };

  const collectAudioFiles = (node: XmlNode): string[] => {
    const files: string[] = [];
    for (const af of findAllDescendants(node, "audiofile")) {
      const t = af.text.trim();
      if (t) files.push(t.replace(/\\/g, "/"));
    }
    return [...new Set(files)].sort();
  };

  const walkAudioTree = (
    node: XmlNode,
    file: string,
    inheritedEvents: ReadonlySet<string>,
    inheritedBus: string,
  ): void => {
    const tag = node.tagLower;
    const isContainer = tag === "randomsequencecontainer" || tag === "switchcontainer" || tag === "blendcontainer" || tag === "actormixer";
    const isSound = tag === "sound";

    if (isContainer || isSound) {
      const name = node.attrs.name ?? "";
      const directBus = readWwiseDirectBusRef(node);
      const effectiveBus = directBus ?? inheritedBus;
      const evSet = new Set<string>(inheritedEvents);
      if (name) {
        for (const e of lookupDirectEvents(node, name)) evSet.add(e);
      }

      if (name && (tag === "randomsequencecontainer" || isSound)) {
        const props = readWwiseDirectProps(node);
        const comment = readWwiseDirectComment(node);
        const taggedMatch = comment.match(/\bsegraph:([^\s]+)/);
        const id = taggedMatch ? taggedMatch[1]! : normalizeSoundIdKey(name);
        const rawVol = props.get("volume");
        const volDb = rawVol !== undefined && Number.isFinite(Number(rawVol)) ? Number(rawVol) : 0;
        const rawLoop = props.get("isloopingenabled");
        const loop = rawLoop ? rawLoop.toLowerCase() === "true" : false;
        const rawSpatial = props.get("3dspatialization");
        const spatialized = rawSpatial ? rawSpatial !== "0" && rawSpatial.toLowerCase() !== "false" : false;
        const audioFiles = collectAudioFiles(node);

        const prev = sounds.get(id);
        if (prev) {
          sounds.set(id, {
            ...prev,
            audioFiles: [...new Set([...prev.audioFiles, ...audioFiles])].sort(),
            referencedByEvents: [...new Set([...prev.referencedByEvents, ...evSet])].sort(),
          });
        } else {
          sounds.set(id, {
            id,
            ...(node.attrs.id ? { guid: node.attrs.id } : {}),
            name,
            audioFiles,
            busName: effectiveBus,
            volumeDb: volDb,
            loop,
            spatialized,
            referencedByEvents: [...evSet].sort(),
            sourceFile: file,
          });
        }
      }

      for (const ch of node.children) {
        walkAudioTree(ch, file, evSet, effectiveBus);
      }
      return;
    }

    for (const ch of node.children) {
      walkAudioTree(ch, file, inheritedEvents, inheritedBus);
    }
  };

  for (const { file, root } of trees) {
    walkAudioTree(root, file, new Set(), "Master Audio Bus");
  }

  return {
    target: "wwise",
    projectDir: absDir,
    projectId,
    sounds,
    buses,
    scannedFiles: wwuFiles.length,
    referenceCoverage: wwuFiles.length === 0 ? "none" : eventsByTargetGuid.size > 0 || eventsByTargetName.size > 0 ? "verified" : "partial",
  };
}

// ---- FMOD Studio Metadata/*.xml 読み取り専用スキャナ ------------------------------------------

function readFmodProp(obj: XmlNode, propName: string): string | undefined {
  const target = propName.toLowerCase();
  for (const ch of obj.children) {
    if (ch.tagLower === "property" && ch.attrs.name?.toLowerCase() === target) {
      const val = findDirectChild(ch, "value");
      return (val ? val.text : ch.text).trim();
    }
  }
  return undefined;
}

function readFmodRelDestinations(obj: XmlNode, relName?: string): string[] {
  const out: string[] = [];
  const target = relName?.toLowerCase();
  for (const ch of obj.children) {
    if (ch.tagLower !== "relationship") continue;
    if (target && ch.attrs.name?.toLowerCase() !== target) continue;
    for (const dst of ch.children) {
      if (dst.tagLower === "destination") {
        const id = dst.text.trim();
        if (id) out.push(id);
      }
    }
  }
  return out;
}

/**
 * ローカル FMOD Studio プロジェクト配下の `Metadata/*.xml` を GUID ベースの関係グラフで読み取り専用走査する。
 * AudioFile / MixerGroup / Event / EventMixerMaster を正しく紐付け、架空サウンド ID の水増しや兄弟オブジェクト間の音量誤読を防ぐ。
 */
export function scanFmodProject(projectDir: string): ObservedMiddlewareProject {
  const absDir = resolve(projectDir);
  const projectId = computeProjectId("fmod", absDir);
  const metaDir = existsSync(join(absDir, "Metadata")) ? join(absDir, "Metadata") : absDir;
  const xmlFiles = collectFilesByExt(metaDir, ".xml");

  const sounds = new Map<string, ObservedMiddlewareSound>();
  const buses = new Map<string, DownstreamBusProfile>();

  const audioFileByGuid = new Map<string, { assetPath: string; file: string }>();
  const groupNameByGuid = new Map<string, string>();
  const objectByGuid = new Map<string, { obj: XmlNode; file: string }>();
  const eventNodes: Array<{ obj: XmlNode; file: string }> = [];

  for (const file of xmlFiles) {
    let xml: string;
    try {
      xml = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const root = parseXmlTree(xml);
    for (const obj of findAllDescendants(root, "object")) {
      const cls = obj.attrs.class;
      const guid = obj.attrs.id;
      if (!cls || !guid) continue;
      objectByGuid.set(guid, { obj, file });

      if (cls === "AudioFile") {
        const assetPath = readFmodProp(obj, "assetPath");
        if (assetPath) audioFileByGuid.set(guid, { assetPath: assetPath.replace(/\\/g, "/"), file });
      } else if (cls === "MixerGroup" || cls === "MixerBus") {
        const bName = readFmodProp(obj, "name") ?? guid;
        const volRaw = readFmodProp(obj, "volume");
        const volDb = volRaw !== undefined && Number.isFinite(Number(volRaw)) ? Number(volRaw) : 0;
        groupNameByGuid.set(guid, bName);
        buses.set(bName, { busName: bName, volumeDb: volDb, source: "fmod" });
      } else if (cls === "Event") {
        eventNodes.push({ obj, file });
      }
    }
  }

  // 各 Event から到達可能な全オブジェクト（EventMixer / Track / SingleSound / MultiSound / AudioFile）を GUID で辿る
  const eventsByAudioGuid = new Map<string, Set<string>>();
  const metaByAudioGuid = new Map<string, { busName: string; volumeDb: number; loop: boolean; spatialized: boolean }>();

  for (const { obj: evObj } of eventNodes) {
    const evName = readFmodProp(evObj, "name");
    if (!evName) continue;

    // Event 内の全参照先オブジェクトを BFS 収集
    const visited = new Set<string>();
    const queue: XmlNode[] = [evObj];
    if (evObj.attrs.id) visited.add(evObj.attrs.id);

    let busName = "Master";
    let evVolDb = 0;
    let evLoop = false;
    let evSpatial = false;
    const linkedAudioGuids = new Set<string>();

    while (queue.length > 0) {
      const cur = queue.shift()!;
      const cls = cur.attrs.class ?? "";
      if (cls === "EventMixerMaster") {
        const vRaw = readFmodProp(cur, "volume");
        if (vRaw !== undefined && Number.isFinite(Number(vRaw))) evVolDb = Number(vRaw);
      } else if (cls === "SpatialiserEffect") {
        evSpatial = true;
      } else if (cls === "LoopRegion" || (cls === "SingleSound" && readFmodProp(cur, "looping") === "true")) {
        evLoop = true;
      }

      if (cls === "EventMixer") {
        for (const gId of readFmodRelDestinations(cur, "output")) {
          if (groupNameByGuid.has(gId)) busName = groupNameByGuid.get(gId)!;
        }
      }

      for (const dst of readFmodRelDestinations(cur)) {
        if (audioFileByGuid.has(dst)) {
          linkedAudioGuids.add(dst);
          continue;
        }
        if (groupNameByGuid.has(dst) && cls === "Event") {
          busName = groupNameByGuid.get(dst)!;
        }
        if (!visited.has(dst)) {
          visited.add(dst);
          const next = objectByGuid.get(dst);
          if (next) queue.push(next.obj);
        }
      }
    }

    for (const aGuid of linkedAudioGuids) {
      let evSet = eventsByAudioGuid.get(aGuid);
      if (!evSet) {
        evSet = new Set();
        eventsByAudioGuid.set(aGuid, evSet);
      }
      evSet.add(evName);
      if (!metaByAudioGuid.has(aGuid)) {
        metaByAudioGuid.set(aGuid, { busName, volumeDb: evVolDb, loop: evLoop, spatialized: evSpatial });
      }
    }
  }

  // AudioFile 実体から ObservedMiddlewareSound を構築（Event 名からの架空サウンド水増しを行わない）
  for (const [guid, info] of audioFileByGuid) {
    const id = normalizeSoundIdKey(info.assetPath);
    const meta = metaByAudioGuid.get(guid);
    const evs = [...(eventsByAudioGuid.get(guid) ?? [])].sort();
    const prev = sounds.get(id);
    if (prev) {
      sounds.set(id, {
        ...prev,
        audioFiles: [...new Set([...prev.audioFiles, info.assetPath])].sort(),
        referencedByEvents: [...new Set([...prev.referencedByEvents, ...evs])].sort(),
      });
    } else {
      sounds.set(id, {
        id,
        guid,
        name: stripExtAndDirs(info.assetPath),
        audioFiles: [info.assetPath],
        busName: meta?.busName ?? "Master",
        volumeDb: meta?.volumeDb ?? 0,
        loop: meta?.loop ?? false,
        spatialized: meta?.spatialized ?? false,
        referencedByEvents: evs,
        sourceFile: info.file,
      });
    }
  }

  return {
    target: "fmod",
    projectDir: absDir,
    projectId,
    sounds,
    buses,
    scannedFiles: xmlFiles.length,
    referenceCoverage: xmlFiles.length === 0 ? "none" : eventNodes.length > 0 ? "verified" : "partial",
  };
}

// ---- 3 者比較ベースライン読み書き＆差分同期計画 ------------------------------------------------

export function defaultSyncStatePath(configBaseDir: string, target: MiddlewareTarget, projectDir: string): string {
  const pid = sha256Text(canonicalizeExistingAncestor(projectDir)).slice(0, 10);
  return resolve(join(configBaseDir, `.segraph-sync-${target}-${pid}.json`));
}

export function loadSyncBaseline(
  statePath: string,
  expectedTarget?: MiddlewareTarget,
  expectedProjectId?: string,
): SyncBaselineLoadResult {
  if (!existsSync(statePath)) return { status: "missing" };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(statePath, "utf8"));
  } catch (err) {
    return {
      status: "corrupt",
      error: `同期ベースライン "${statePath}" の JSON が破損しています: ${(err as Error).message}`,
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { status: "corrupt", error: `同期ベースライン "${statePath}" のルートがオブジェクトではありません。` };
  }
  const obj = raw as Partial<SyncBaselineState>;
  if (obj.version !== 1 || (obj.target !== "wwise" && obj.target !== "fmod") || !obj.entries || typeof obj.entries !== "object" || Array.isArray(obj.entries)) {
    return { status: "corrupt", error: `同期ベースライン "${statePath}" のスキーマ形式が不正です。` };
  }
  if (expectedTarget && obj.target !== expectedTarget) {
    return {
      status: "corrupt",
      error: `同期ベースライン "${statePath}" は target="${obj.target}" 用ですが、--target ${expectedTarget} が指定されました。`,
    };
  }
  if (expectedProjectId && obj.projectId && obj.projectId !== expectedProjectId) {
    return {
      status: "corrupt",
      error: `同期ベースライン "${statePath}" は別プロジェクト（${obj.projectId}）用です。対象プロジェクト専用の --state を使用してください。`,
    };
  }
  return {
    status: "ok",
    state: {
      version: 1,
      target: obj.target,
      ...(obj.projectId ? { projectId: obj.projectId } : {}),
      entries: { ...obj.entries },
    },
  };
}

export function saveSyncBaseline(statePath: string, state: SyncBaselineState): void {
  const dir = dirname(statePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    renameSync(tmpPath, statePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      // 無視
    }
    throw err;
  }
}

function computeEntrySignature(entry: ExportSoundEntry): string {
  return (
    entry.contentSha256 ??
    sha256Text(
      JSON.stringify({
        id: entry.id,
        files: [...entry.files].sort(),
        loop: entry.loop,
        duration: Number(entry.duration.toFixed(6)),
        lufs: Number(entry.lufs.toFixed(2)),
        totalBytes: entry.totalBytes,
      }),
    )
  );
}

function entrySegraphVolumeDb(entry: ExportSoundEntry): number {
  return Number.isFinite(entry.lufs) ? Number(entry.lufs.toFixed(2)) : 0;
}

function findObservedSound(
  observed: ObservedMiddlewareProject,
  entryId: string,
): { matchedKey: string; sound: ObservedMiddlewareSound } | undefined {
  const exact = observed.sounds.get(entryId);
  if (exact) return { matchedKey: entryId, sound: exact };
  const norm = normalizeSoundIdKey(entryId);
  const byNorm = observed.sounds.get(norm);
  if (byNorm) return { matchedKey: norm, sound: byNorm };
  const cleaned = entryId.replace(/[^a-zA-Z0-9_-]+/g, "_");
  const byClean = observed.sounds.get(cleaned);
  if (byClean) return { matchedKey: cleaned, sound: byClean };
  return undefined;
}

function verifyDeliveredAudioOnDisk(
  targetAudioDir: string | undefined,
  files: readonly string[],
  expectedHashes: Readonly<Record<string, string>> | undefined,
): boolean {
  if (!targetAudioDir) return true;
  if (files.length === 0) return false;
  const realRoot = canonicalizeExistingAncestor(targetAudioDir);
  for (const rel of files) {
    const full = resolve(realRoot, rel);
    if (!isPathInsideDir(full, realRoot) || !existsSync(full)) return false;
    if (expectedHashes && Object.hasOwn(expectedHashes, rel)) {
      try {
        const actual = sha256Bytes(new Uint8Array(readFileSync(full)));
        if (actual !== expectedHashes[rel]) return false;
      } catch {
        return false;
      }
    }
  }
  return true;
}

/**
 * 所有権宣言＋3 者比較（前回同期ベースライン・現在 segraph・現在ミドルウェア）に基づき、
 * 差分同期計画・逆引き影響分析・段階的到達ステータス・下流ソフトプルーフ文脈を構築する。
 */
export function planMiddlewareSync(
  segraphEntries: readonly ExportSoundEntry[],
  observed: ObservedMiddlewareProject,
  baseline: SyncBaselineState | null,
  policyOverrides: Partial<MiddlewareOwnershipPolicy> = {},
  options: { readonly targetAudioDir?: string } = {},
): MiddlewareSyncPlan {
  const ownership: MiddlewareOwnershipPolicy = {
    ...DEFAULT_OWNERSHIP_POLICY,
    ...policyOverrides,
  };

  const items: SyncSoundPlanItem[] = [];
  const matchedObservedKeys = new Set<string>();
  const contextSounds: Record<string, { busName: string; volumeDb?: number; events: readonly string[]; spatialized?: boolean }> = {};
  const contextBuses: Record<string, DownstreamBusProfile> = {};
  for (const [bName, prof] of observed.buses) {
    contextBuses[bName] = prof;
  }

  for (const entry of segraphEntries) {
    const sig = computeEntrySignature(entry);
    const matched = findObservedSound(observed, entry.id);
    if (matched) matchedObservedKeys.add(matched.matchedKey);
    const obs = matched?.sound;
    const base = baseline?.entries[entry.id];
    const segraphVolDb = entrySegraphVolumeDb(entry);

    if (!obs) {
      items.push({
        soundId: entry.id,
        action: "create",
        updatedFiles: ownership.audioFiles === "middleware" ? [] : [...entry.files],
        preservedManualFields: ownership.audioFiles === "middleware" ? ["audioFiles(middleware-owned)"] : [],
        impactedEvents: [],
        conflicts: [],
        stages: {
          rendered: "verified",
          imported: "pending",
          referenced: "unverified",
          built: "unverified",
          observed: "unverified",
          approved: "unverified",
        },
        note: "ミドルウェア側に未登録のため新規取り込み対象",
      });
      continue;
    }

    const conflicts: SyncFieldConflict[] = [];
    const preservedManualFields: string[] = [];

    // middleware 所有項目の保護を明示記録
    if (ownership.busRouting === "middleware") preservedManualFields.push(`busRouting=${obs.busName}`);
    if (ownership.spatialization === "middleware") preservedManualFields.push(`spatialization=${obs.spatialized}`);
    if (ownership.events === "middleware" && obs.referencedByEvents.length > 0) {
      preservedManualFields.push(`events(${obs.referencedByEvents.length})`);
    }

    // shared 項目（volumeDb）の 3 者比較（segraph 実測 LUFS 変化 vs ミドルウェア手動 Volume 変化）
    if (ownership.volumeDb === "shared") {
      if (base) {
        const segChanged = Math.abs(segraphVolDb - base.segraphVolumeDb) > 0.05;
        const mwChanged = Math.abs(obs.volumeDb - base.middlewareVolumeDb) > 0.05;
        if (segChanged && mwChanged) {
          conflicts.push({
            field: "volumeDb",
            baseValue: `segraph ${base.segraphVolumeDb} LUFS / MW ${base.middlewareVolumeDb} dB`,
            segraphValue: `${segraphVolDb} LUFS`,
            middlewareValue: `${obs.volumeDb} dB`,
            message: `"${entry.id}" の音量が segraph 側（${base.segraphVolumeDb} -> ${segraphVolDb} LUFS）とミドルウェア側（${base.middlewareVolumeDb} -> ${obs.volumeDb} dB）の双方で変更されています。`,
          });
        } else if (mwChanged) {
          preservedManualFields.push(`volumeDb=${obs.volumeDb}dB`);
        }
      } else if (Math.abs(obs.volumeDb) > 0.05) {
        preservedManualFields.push(`volumeDb=${obs.volumeDb}dB`);
      }
    } else if (ownership.volumeDb === "middleware") {
      preservedManualFields.push(`volumeDb=${obs.volumeDb}dB`);
    }

    // loopPoints が shared の場合の 3 者比較
    if (ownership.loopPoints === "shared" && base) {
      const segLoopChanged = entry.loop !== base.segraphLoop;
      const mwLoopChanged = obs.loop !== base.middlewareLoop;
      if (segLoopChanged && mwLoopChanged && entry.loop !== obs.loop) {
        conflicts.push({
          field: "loopPoints",
          baseValue: String(base.segraphLoop),
          segraphValue: String(entry.loop),
          middlewareValue: String(obs.loop),
          message: `"${entry.id}" のループ設定が双方で競合しています。`,
        });
      }
    }

    // audioFiles の所有権チェック
    const deliveredOk = verifyDeliveredAudioOnDisk(options.targetAudioDir, entry.files, base?.deliveredFileHashes);
    const segAudioChanged = !base || base.segraphHash !== sig || obs.audioFiles.length === 0 || !deliveredOk;
    let audioNeedsUpdate = false;
    if (ownership.audioFiles === "middleware") {
      preservedManualFields.push("audioFiles(middleware-owned)");
    } else if (ownership.audioFiles === "shared" && base) {
      const prevMwFiles = (base.middlewareAudioFiles ?? []).join("|");
      const curMwFiles = obs.audioFiles.join("|");
      const mwAudioChanged = prevMwFiles.length > 0 && prevMwFiles !== curMwFiles;
      if (segAudioChanged && mwAudioChanged) {
        conflicts.push({
          field: "audioFiles",
          baseValue: prevMwFiles,
          segraphValue: entry.files.join(", "),
          middlewareValue: obs.audioFiles.join(", "),
          message: `"${entry.id}" の音声ファイル参照が segraph 側とミドルウェア側の双方で変更されています。`,
        });
      } else if (segAudioChanged) {
        audioNeedsUpdate = true;
      }
    } else if (segAudioChanged) {
      audioNeedsUpdate = true;
    }

    const loopChanged = ownership.loopPoints === "segraph" && obs.loop !== entry.loop;

    let action: SyncActionKind;
    if (conflicts.length > 0) {
      action = "conflict";
    } else if (audioNeedsUpdate || loopChanged) {
      action = "update";
    } else {
      action = "unchanged";
    }

    contextSounds[entry.id] = {
      busName: obs.busName,
      volumeDb: obs.volumeDb,
      events: obs.referencedByEvents,
      spatialized: obs.spatialized,
    };
    if (!contextBuses[obs.busName]) {
      contextBuses[obs.busName] = {
        busName: obs.busName,
        volumeDb: 0,
        ...(obs.spatialized ? { forceMono: true } : {}),
        source: observed.target,
      };
    }

    const importVerified = action === "unchanged" && deliveredOk && obs.audioFiles.length > 0;
    items.push({
      soundId: entry.id,
      action,
      updatedFiles:
        ownership.audioFiles === "middleware"
          ? []
          : action === "update" || action === "conflict"
            ? [...entry.files]
            : [],
      preservedManualFields,
      impactedEvents: obs.referencedByEvents,
      conflicts,
      stages: {
        rendered: "verified",
        imported: importVerified ? "verified" : "pending",
        referenced:
          obs.referencedByEvents.length > 0
            ? "verified"
            : observed.referenceCoverage === "verified"
              ? "pending"
              : "unverified",
        built: "unverified",
        observed: "unverified",
        approved: "unverified",
      },
    });
  }

  // segraph 側に存在しない既存ミドルウェア素材（安全削除ガード：参照イベントがあれば絶対削除禁止）
  for (const [sid, obs] of observed.sounds) {
    if (matchedObservedKeys.has(sid)) continue;
    const hasRefs = obs.referencedByEvents.length > 0;
    const cannotProveUnreferenced = !hasRefs && observed.referenceCoverage !== "verified";
    items.push({
      soundId: sid,
      action: hasRefs ? "orphan_referenced" : "orphan_unreferenced",
      updatedFiles: [],
      preservedManualFields: hasRefs ? [`events(${obs.referencedByEvents.length})`] : [],
      impactedEvents: obs.referencedByEvents,
      conflicts: [],
      stages: {
        rendered: "unverified",
        imported: "verified",
        referenced: hasRefs ? "verified" : cannotProveUnreferenced ? "unverified" : "pending",
        built: "unverified",
        observed: "unverified",
        approved: "unverified",
      },
      note: hasRefs
        ? `イベント（${obs.referencedByEvents.join(", ")}）から参照中のため自動削除を禁止`
        : cannotProveUnreferenced
          ? "参照解析カバレッジが部分的なため未参照を断定できません（手動確認必須）"
          : "segraph 側に該当定義なし（手動確認後に整理可能）",
    });
  }

  const uniqueEvents = new Set<string>();
  let preservedTotal = 0;
  let createCount = 0;
  let updateCount = 0;
  let unchangedCount = 0;
  let conflictCount = 0;
  let orphanReferencedCount = 0;
  let orphanUnreferencedCount = 0;

  for (const it of items) {
    for (const ev of it.impactedEvents) uniqueEvents.add(ev);
    preservedTotal += it.preservedManualFields.length;
    if (it.action === "create") createCount++;
    else if (it.action === "update") updateCount++;
    else if (it.action === "unchanged") unchangedCount++;
    else if (it.action === "conflict") conflictCount++;
    else if (it.action === "orphan_referenced") orphanReferencedCount++;
    else if (it.action === "orphan_unreferenced") orphanUnreferencedCount++;
  }

  return {
    target: observed.target,
    ownership,
    referenceCoverage: observed.referenceCoverage,
    summary: {
      createCount,
      updateCount,
      unchangedCount,
      conflictCount,
      orphanReferencedCount,
      orphanUnreferencedCount,
      totalImpactedEvents: uniqueEvents.size,
      totalPreservedManualFields: preservedTotal,
    },
    items,
    downstreamContext: {
      version: 1,
      source: observed.target,
      projectName: basename(observed.projectDir),
      buses: contextBuses,
      sounds: contextSounds,
    },
  };
}

function validateSafeRelFile(rel: string): string | null {
  if (!rel || isAbsolute(rel) || rel.includes("\\") || rel.includes("\0")) {
    return `不正な相対ファイルパス "${rel}" です。`;
  }
  const segs = rel.split("/");
  if (segs.some((s) => s.length === 0 || s === "." || s === "..")) {
    return `相対パス "${rel}" に許可されないセグメントが含まれています。`;
  }
  return null;
}

/**
 * 同期計画のうち変更・新規対象のみの音声ファイルを安全ドロップイン先へコピーし、ベースライン状態を更新する。
 * 競合がある場合は resolveConflict 未指定ならコピーを行わず中断する。
 * 既存ベースラインは別サウンド分を保持したままマージ更新し、コピー元不在・パス脱出・シンボリックリンク上書きはすべて事前拒否する。
 */
export function applyMiddlewareDropInSync(
  plan: MiddlewareSyncPlan,
  segraphEntries: readonly ExportSoundEntry[],
  observed: ObservedMiddlewareProject,
  sourceAudioDir: string,
  targetAudioDir: string,
  statePath: string,
  resolveConflict?: "segraph" | "middleware",
  previousBaseline: SyncBaselineState | null = null,
): { ok: boolean; copiedFiles: string[]; skippedConflicts: string[]; error?: string } {
  if (plan.summary.conflictCount > 0 && !resolveConflict) {
    return {
      ok: false,
      copiedFiles: [],
      skippedConflicts: plan.items.filter((i) => i.action === "conflict").map((i) => i.soundId),
      error: `共有項目に ${plan.summary.conflictCount} 件の競合があるため適用を中断しました。--resolve-conflicts segraph|middleware で方針を明示してください。`,
    };
  }

  mkdirSync(targetAudioDir, { recursive: true });
  const srcRootReal = canonicalizeExistingAncestor(sourceAudioDir);
  const dstRootReal = canonicalizeExistingAncestor(targetAudioDir);
  const entryMap = new Map(segraphEntries.map((e) => [e.id, e]));

  // フェーズ 1: 全コピー予定ファイルの事前検証（パス境界・コピー元存在・シンボリックリンク拒否）
  const plannedCopies: Array<{ soundId: string; rel: string; src: string; dst: string }> = [];
  for (const item of plan.items) {
    const entry = entryMap.get(item.soundId);
    if (!entry) continue;
    const allowCopyByOwner = plan.ownership.audioFiles !== "middleware";
    const shouldCopy =
      allowCopyByOwner &&
      (item.action === "create" ||
        item.action === "update" ||
        (item.action === "conflict" && resolveConflict === "segraph"));
    if (!shouldCopy) continue;

    for (const rel of entry.files) {
      const relErr = validateSafeRelFile(rel);
      if (relErr) {
        return { ok: false, copiedFiles: [], skippedConflicts: [], error: relErr };
      }
      const src = resolve(srcRootReal, rel);
      const dst = resolve(dstRootReal, rel);
      if (!isPathInsideDir(src, srcRootReal)) {
        return { ok: false, copiedFiles: [], skippedConflicts: [], error: `コピー元 "${rel}" がソースディレクトリ外を指しています。` };
      }
      if (!isPathInsideDir(dst, dstRootReal)) {
        return { ok: false, copiedFiles: [], skippedConflicts: [], error: `コピー先 "${rel}" がドロップイン先ディレクトリ外を指しています。` };
      }
      if (!existsSync(src)) {
        return { ok: false, copiedFiles: [], skippedConflicts: [], error: `コピー元音声ファイルが見つかりません: ${src}` };
      }
      const srcReal = realpathSync(src);
      if (!isPathInsideDir(srcReal, srcRootReal)) {
        return { ok: false, copiedFiles: [], skippedConflicts: [], error: `コピー元 "${rel}" のシンボリックリンク先がソース外を指しています。` };
      }
      if (existsSync(dst)) {
        const dstLstat = lstatSync(dst);
        if (dstLstat.isSymbolicLink()) {
          return { ok: false, copiedFiles: [], skippedConflicts: [], error: `コピー先 "${dst}" がシンボリックリンクのため上書きを拒否しました。` };
        }
      }
      plannedCopies.push({ soundId: entry.id, rel, src: srcReal, dst });
    }
  }

  // フェーズ 2: コピー実行＆実バイト SHA-256 記録
  const copiedFiles: string[] = [];
  const copiedHashesBySound = new Map<string, Record<string, string>>();
  for (const op of plannedCopies) {
    const parentReal = canonicalizeExistingAncestor(dirname(op.dst));
    if (!isPathInsideDir(parentReal, dstRootReal)) {
      return { ok: false, copiedFiles, skippedConflicts: [], error: `コピー先親フォルダ "${parentReal}" がドロップイン先外を指しています。` };
    }
    mkdirSync(dirname(op.dst), { recursive: true });
    copyFileSync(op.src, op.dst);
    copiedFiles.push(op.rel);
    const bytes = new Uint8Array(readFileSync(op.dst));
    let rec = copiedHashesBySound.get(op.soundId);
    if (!rec) {
      rec = {};
      copiedHashesBySound.set(op.soundId, rec);
    }
    rec[op.rel] = sha256Bytes(bytes);
  }

  // フェーズ 3: 既存ベースラインを保持したまま対象サウンドのみマージ更新
  const nextEntries: Record<string, SyncBaselineEntry> = {
    ...(previousBaseline?.entries ?? {}),
  };

  for (const item of plan.items) {
    const entry = entryMap.get(item.soundId);
    if (!entry) continue;
    const obs = findObservedSound(observed, entry.id)?.sound;
    const prevBase = previousBaseline?.entries[entry.id];
    const keptMiddlewareOnConflict = item.action === "conflict" && resolveConflict === "middleware";
    const deliveredHashes = copiedHashesBySound.get(entry.id) ?? prevBase?.deliveredFileHashes;

    // conflict を middleware 優先で解決し音声コピーをスキップした場合、未コピーの新 segraphHash を書き込まず前回ハッシュを維持する
    nextEntries[entry.id] = {
      soundId: entry.id,
      segraphHash: keptMiddlewareOnConflict && prevBase ? prevBase.segraphHash : computeEntrySignature(entry),
      segraphFiles: keptMiddlewareOnConflict && prevBase ? prevBase.segraphFiles : [...entry.files],
      segraphLoop: keptMiddlewareOnConflict && prevBase ? prevBase.segraphLoop : entry.loop,
      segraphVolumeDb: entrySegraphVolumeDb(entry),
      middlewareVolumeDb: obs?.volumeDb ?? 0,
      middlewareBus: obs?.busName ?? "Master",
      middlewareSpatialized: obs?.spatialized ?? false,
      middlewareLoop: obs?.loop ?? entry.loop,
      ...(obs ? { middlewareAudioFiles: [...obs.audioFiles] } : {}),
      ...(deliveredHashes ? { deliveredFileHashes: deliveredHashes } : {}),
    };
  }

  saveSyncBaseline(statePath, {
    version: 1,
    target: plan.target,
    projectId: observed.projectId,
    entries: nextEntries,
  });

  return { ok: true, copiedFiles, skippedConflicts: [] };
}
