// segraph render <file|dir>... [Phase 0-4 全オプション対応]
//   [--out <dir>] [--node <id>]... [--layers] [--set <k>=<v>]...
//   [--audio <wav|dir>] [--tail <sec>] [--strict]
//   [--variant <name[:k=v,...]>]... [--all-variants]
//   [--variations <N>] [--pitch-jitter <st>] [--normalize <lufs>]
//   [--codec <wav|ogg|mp3>]... [--export] [--format <godot|web|howler|raw>]
//   [--codegen <ts|gd>] [--godot-prefix <res://...>] [--watch]

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DOWNSTREAM_SOFT_PROOF_PRESETS,
  DspRenderError,
  analyzeAudio,
  analyzeMotionAudioCorrespondence,
  applyVariationPitch,
  classifyFailureAttribution,
  formatUcsFilename,
  getNodeDef,
  getUcsCategory,
  hasActiveNoteSequencer,
  inferUcsCategory,
  normalizeLoudness,
  renderAudioSheetRgba,
  renderGraph,
  renderLayersSheetRgba,
  sha256Bytes,
  sha256Text,
  suggest,
  validateText,
  type CompiledGraph,
  type DownstreamBusProfile,
  type DownstreamContextFile,
  type SheetZoomRange,
  type StereoBuffer,
  type WavBitDepth,
  type WavDitherMode,
  type WavEncodeOptions,
} from "@segraph/core";
import { createFsAudioLoader, loadWavFileDirect } from "../audioLoader";
import {
  inferCodegenTargetFromPath,
  validateCodegenOutMismatch,
  writeCodegenCatalog,
  type CodegenTarget,
} from "../codegen";
import { encodeGraphOutputs, encodeWithCodec, parseWavBitDepth, type AudioCodec } from "../encode";
import { writeEngineExports, type ExportFormat, type ExportSoundEntry } from "../export";
import { formatCliError, formatIssue, formatStatsTable } from "../format";
import { parseJobsFlag, runInWorkerPool } from "../parallel";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { encodePng } from "../png";
import { buildVariationPlans, parseVariantFlags, resolveVariantsForGraph } from "../variants";

export function stemOf(filePath: string): string {
  const base = basename(filePath);
  return base.endsWith(".se.json") ? base.slice(0, -".se.json".length) : base.replace(/\.json$/, "");
}

function wavStemOf(filePath: string): string {
  return basename(filePath).replace(/\.wav$/i, "");
}

export function collectGraphFiles(inputs: readonly string[]): { files: string[]; error?: string } {
  const files: string[] = [];
  for (const raw of inputs) {
    let st;
    try {
      st = statSync(raw);
    } catch {
      return { files: [], error: formatCliError("E_FILE", raw, `ファイルまたはフォルダ "${raw}" が見つかりません。`, "パスを確認する。") };
    }
    if (st.isDirectory()) {
      const entries = readdirSync(raw)
        .filter((f) => f.endsWith(".se.json"))
        .sort()
        .map((f) => join(raw, f));
      if (entries.length === 0) {
        return { files: [], error: formatCliError("E_FILE", raw, `フォルダ "${raw}" の直下に *.se.json がありません。`) };
      }
      files.push(...entries);
    } else {
      files.push(raw);
    }
  }
  const seen = new Map<string, string>();
  for (const f of files) {
    const s = stemOf(f);
    if (seen.has(s)) {
      return {
        files: [],
        error: formatCliError("E_ARGS", f, `同じ出力名 "${s}" になるグラフが複数あります（"${seen.get(s)}" と "${f}"）。`),
      };
    }
    seen.set(s, f);
  }
  return { files };
}

function collectAudioInputs(audioArg: string): { wavFiles: string[]; isDir: boolean; error?: string } {
  let st;
  try {
    st = statSync(audioArg);
  } catch {
    return {
      wavFiles: [],
      isDir: false,
      error: formatCliError("E_AUDIO_FILE", audioArg, `--audio で指定された "${audioArg}" が見つかりません。`, "実在する .wav ファイルまたはフォルダを指定する。"),
    };
  }
  if (st.isDirectory()) {
    const entries = readdirSync(audioArg)
      .filter((f) => f.toLowerCase().endsWith(".wav"))
      .sort()
      .map((f) => resolve(audioArg, f));
    if (entries.length === 0) {
      return {
        wavFiles: [],
        isDir: true,
        error: formatCliError("E_AUDIO_FILE", audioArg, `フォルダ "${audioArg}" の直下に .wav ファイルがありません。`),
      };
    }
    return { wavFiles: entries, isDir: true };
  }
  if (!audioArg.toLowerCase().endsWith(".wav")) {
    return {
      wavFiles: [],
      isDir: false,
      error: formatCliError("E_AUDIO_FILE", audioArg, `--audio に指定できるのは .wav ファイルまたはフォルダのみです（"${audioArg}"）。`),
    };
  }
  return { wavFiles: [resolve(audioArg)], isDir: false };
}

function parseTimeTokenSec(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (s.endsWith("ms")) {
    const n = Number(s.slice(0, -2));
    return Number.isFinite(n) ? n / 1000 : null;
  }
  if (s.endsWith("s")) {
    const n = Number(s.slice(0, -1));
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** `--zoom 0:0.25` / `--zoom 100ms:350ms` / `--zoom 0.25` (= 0:0.25) を解釈する。 */
export function parseZoomFlag(raw: string): { zoom?: SheetZoomRange; error?: string } {
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(":");
  let startSec: number | null;
  let endSec: number | null;
  if (colon < 0) {
    startSec = 0;
    endSec = parseTimeTokenSec(trimmed);
  } else {
    const left = trimmed.slice(0, colon).trim();
    const right = trimmed.slice(colon + 1).trim();
    startSec = left.length === 0 ? 0 : parseTimeTokenSec(left);
    endSec = parseTimeTokenSec(right);
  }
  if (startSec === null || endSec === null || startSec < 0 || endSec <= startSec) {
    return {
      error: `--zoom の値 "${raw}" が不正です。開始秒:終了秒（例: 0:0.25、0ms:250ms、または終了秒のみ 0.25）で指定します。`,
    };
  }
  return { zoom: { startSec, endSec } };
}

function parseOverrides(items: string[]): { overrides?: Record<string, string>; error?: string } {
  const overrides: Record<string, string> = {};
  for (const raw of items) {
    const eq = raw.indexOf("=");
    if (eq <= 0) {
      return {
        error: formatCliError("E_ARGS", raw, `--set の形式が不正です（"${raw}"）。`, "--set pitch=880 のように 名前=値 で書く。"),
      };
    }
    overrides[raw.slice(0, eq)] = raw.slice(eq + 1);
  }
  return { overrides };
}

const VALID_CODECS = new Set<string>(["wav", "ogg", "mp3"]);
const VALID_FORMATS = new Set<string>(["godot", "web", "howler", "unity", "unreal", "wwise", "fmod", "raw"]);
const VALID_CODEGENS = new Set<string>(["ts", "gd", "cs"]);
const VALID_DITHERS = new Set<string>(["none", "tpdf"]);

function resolveSoftProofProfile(
  rawArg: string | undefined,
  soundId: string,
): { profile?: DownstreamBusProfile; warning?: string; error?: string } {
  if (!rawArg) return {};
  if (Object.hasOwn(DOWNSTREAM_SOFT_PROOF_PRESETS, rawArg)) {
    return { profile: DOWNSTREAM_SOFT_PROOF_PRESETS[rawArg] };
  }
  if (existsSync(rawArg)) {
    try {
      const ctx = JSON.parse(readFileSync(rawArg, "utf8")) as DownstreamContextFile;
      if (ctx && ctx.version === 1 && ctx.buses && typeof ctx.buses === "object") {
        if (ctx.sounds && typeof ctx.sounds === "object" && Object.hasOwn(ctx.sounds, soundId)) {
          const soundRef = ctx.sounds[soundId]!;
          if (Object.hasOwn(ctx.buses, soundRef.busName)) {
            const baseBus = ctx.buses[soundRef.busName]!;
            return {
              profile: {
                ...baseBus,
                volumeDb: (baseBus.volumeDb ?? 0) + (soundRef.volumeDb ?? 0),
                ...(soundRef.spatialized ? { forceMono: true } : {}),
              },
            };
          }
        }
        return {
          warning: `ソフトプルーフ文脈 "${rawArg}" に "${soundId}" のバス割り当てが見つからないためソフトプルーフをスキップしました。`,
        };
      }
      return { error: `ソフトプルーフ設定 "${rawArg}" の形式が不正です。` };
    } catch (err) {
      return { error: `ソフトプルーフ設定 "${rawArg}" を読み込めません: ${(err as Error).message}` };
    }
  }
  const names = Object.keys(DOWNSTREAM_SOFT_PROOF_PRESETS).join(", ");
  return {
    error: `未知のソフトプルーフ指定 "${rawArg}" です。プリセット（${names}）または downstream-context.json のパスを指定してください。`,
  };
}

export function inferCategory(name: string, loop: boolean): string {
  if (loop || name.startsWith("ambience")) return "ambience";
  if (name.startsWith("ui") || name.includes("coin") || name.includes("chime") || name.includes("alert")) return "ui";
  if (name.startsWith("burst") || name.includes("explosion")) return "explosion";
  if (name.startsWith("foley")) return "foley";
  return "combat";
}

/** `--normalize -14` のように負数引数がスペース区切りで渡されたとき `parseArgs` の曖昧エラーを避ける。 */
export function normalizeNegativeOptionArgs(argv: readonly string[], optionNames: readonly string[]): string[] {
  const optSet = new Set(optionNames);
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i]!;
    const next = argv[i + 1];
    if (optSet.has(cur) && next !== undefined && /^-\d/.test(next)) {
      out.push(`${cur}=${next}`);
      i++;
    } else {
      out.push(cur);
    }
  }
  return out;
}

/**
 * `--layers <busNodeId>` / `--layers=<busNodeId>` の任意ノード ID 指定を
 * `--layers --layers-node <busNodeId>` へ正規化する（`--layers` 単独や `--layers file.se.json` と競合させない）。
 */
export function normalizeLayersBusArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i]!;
    if (cur.startsWith("--layers=")) {
      const val = cur.slice("--layers=".length).trim();
      out.push("--layers");
      if (val.length > 0) out.push("--layers-node", val);
      continue;
    }
    if (cur === "--layers") {
      out.push("--layers");
      const next = argv[i + 1];
      if (
        next !== undefined &&
        !next.startsWith("-") &&
        !next.endsWith(".se.json") &&
        !next.endsWith(".json") &&
        !next.includes("/") &&
        !next.includes("\\") &&
        !existsSync(next)
      ) {
        out.push("--layers-node", next);
        i++;
      }
      continue;
    }
    if (cur.startsWith("--stems=")) {
      const val = cur.slice("--stems=".length).trim();
      out.push("--stems");
      if (val.length > 0) out.push("--layers-node", val);
      continue;
    }
    if (cur === "--stems") {
      out.push("--stems");
      const next = argv[i + 1];
      if (
        next !== undefined &&
        !next.startsWith("-") &&
        !next.endsWith(".se.json") &&
        !next.endsWith(".json") &&
        !next.includes("/") &&
        !next.includes("\\") &&
        !existsSync(next)
      ) {
        out.push("--layers-node", next);
        i++;
      }
      continue;
    }
    out.push(cur);
  }
  return out;
}

async function executeRenderOnce(argv: string[], watchMode: boolean): Promise<number> {
  const normalizedArgv = normalizeNegativeOptionArgs(normalizeLayersBusArgs(argv), ["--normalize"]);
  let parsed;
  try {
    parsed = parseArgs({
      args: normalizedArgv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        node: { type: "string", multiple: true, default: [] },
        layers: { type: "boolean", default: false },
        stems: { type: "boolean", default: false },
        "layers-node": { type: "string" },
        zoom: { type: "string" },
        set: { type: "string", multiple: true, default: [] },
        audio: { type: "string" },
        tail: { type: "string" },
        strict: { type: "boolean", default: false },
        variant: { type: "string", multiple: true, default: [] },
        "all-variants": { type: "boolean", default: false },
        variations: { type: "string" },
        "pitch-jitter": { type: "string" },
        normalize: { type: "string" },
        codec: { type: "string", multiple: true, default: [] },
        "bit-depth": { type: "string" },
        dither: { type: "string" },
        metadata: { type: "boolean", default: false },
        ucs: { type: "boolean", default: false },
        "cat-id": { type: "string" },
        creator: { type: "string" },
        "source-id": { type: "string" },
        dry: { type: "boolean", default: false },
        "soft-proof": { type: "string" },
        export: { type: "boolean", default: false },
        format: { type: "string" },
        codegen: { type: "string" },
        "codegen-out": { type: "string" },
        "godot-prefix": { type: "string" },
        watch: { type: "boolean", default: false },
        profile: { type: "boolean", default: false },
        jobs: { type: "string", short: "j" },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        `引数が不正です: ${(err as Error).message}`,
        "segraph render <file|dir>... [--out <dir>] [--node <id>] [--layers] [--set k=v] [--variations N] [--normalize -14] [--export --format godot|web|howler|raw] [--strict]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(
      formatCliError("E_ARGS", "", "描画するグラフファイルまたはフォルダを指定してください。", "segraph render examples/slash.se.json"),
    );
    return 1;
  }

  const collected = collectGraphFiles(parsed.positionals);
  if (collected.error) {
    console.error(collected.error);
    return 1;
  }
  const files = collected.files;
  const targetNodes = parsed.values.node;
  const setItems = parsed.values.set;
  const outArg = parsed.values.out;
  const audioArg = parsed.values.audio;
  const tailArg = parsed.values.tail;
  const layersNodeId = parsed.values["layers-node"];
  const showLayers = parsed.values.layers || (layersNodeId !== undefined && !parsed.values.stems);
  const exportStems = parsed.values.stems;
  const ucsNaming = parsed.values.ucs;
  const embedMetadata = parsed.values.metadata || ucsNaming;
  const explicitCatId = parsed.values["cat-id"];
  const creatorId = parsed.values.creator ?? "SEGR";
  const explicitSourceId = parsed.values["source-id"];
  const dryMode = parsed.values.dry;
  const softProofArg = parsed.values["soft-proof"];

  let bitDepthOverride: WavBitDepth | undefined;
  if (parsed.values["bit-depth"] !== undefined) {
    const bd = parseWavBitDepth(parsed.values["bit-depth"]);
    if (!bd) {
      console.error(formatCliError("E_ARGS", "--bit-depth", `--bit-depth は 16 / 24 / 32f のいずれかで指定してください（実際: "${parsed.values["bit-depth"]}"）。`));
      return 1;
    }
    bitDepthOverride = bd;
  }

  let ditherOverride: WavDitherMode | undefined;
  if (parsed.values.dither !== undefined) {
    const lowerD = parsed.values.dither.toLowerCase();
    if (!VALID_DITHERS.has(lowerD)) {
      console.error(formatCliError("E_ARGS", "--dither", `--dither は none または tpdf を指定してください（実際: "${parsed.values.dither}"）。`));
      return 1;
    }
    ditherOverride = lowerD as WavDitherMode;
  }

  if (softProofArg !== undefined) {
    const spCheck = resolveSoftProofProfile(softProofArg, "");
    if (spCheck.error) {
      console.error(formatCliError("E_ARGS", "--soft-proof", spCheck.error));
      return 1;
    }
  }
  const zoomArg = parsed.values.zoom;
  let zoomRange: SheetZoomRange | undefined;
  if (zoomArg !== undefined) {
    const zp = parseZoomFlag(zoomArg);
    if (zp.error) {
      console.error(formatCliError("E_ARGS", "--zoom", zp.error, "--zoom 0:0.25 のように指定する。"));
      return 1;
    }
    zoomRange = zp.zoom;
  }
  const strict = parsed.values.strict;
  const profileMode = parsed.values.profile;
  const jobsParsed = parseJobsFlag(parsed.values.jobs);
  if (jobsParsed.error) {
    console.error(formatCliError("E_ARGS", "--jobs", jobsParsed.error));
    return 1;
  }
  const exportMode =
    parsed.values.export ||
    parsed.values.format !== undefined ||
    parsed.values.codegen !== undefined ||
    parsed.values["codegen-out"] !== undefined;
  const allGraphVariants = parsed.values["all-variants"];

  if (files.length > 1 && !exportMode && (targetNodes.length > 0 || setItems.length > 0 || audioArg !== undefined)) {
    console.error(
      formatCliError("E_ARGS", "", "--node / --set / --audio はグラフが 1 つだけのときに指定できます（一括書き出しは --export を併用）。", "ファイルを 1 つだけ指定するか --export を付ける。"),
    );
    return 1;
  }

  // 複数ファイルの通常バッチ描画＋--jobs > 1 のときは Worker Pool で並列実行して 3〜5 倍高速化
  if (files.length > 1 && jobsParsed.jobs > 1 && !exportMode && !watchMode && audioArg === undefined) {
    const commonFlags: string[] = [];
    if (showLayers) commonFlags.push("--layers");
    if (exportStems) commonFlags.push("--stems");
    if (layersNodeId !== undefined) commonFlags.push("--layers-node", layersNodeId);
    if (zoomArg !== undefined) commonFlags.push("--zoom", zoomArg);
    if (strict) commonFlags.push("--strict");
    if (profileMode) commonFlags.push("--profile");
    if (allGraphVariants) commonFlags.push("--all-variants");
    for (const v of parsed.values.variant) commonFlags.push("--variant", v);
    if (parsed.values.variations !== undefined) commonFlags.push("--variations", parsed.values.variations);
    if (parsed.values["pitch-jitter"] !== undefined) commonFlags.push("--pitch-jitter", parsed.values["pitch-jitter"]);
    if (parsed.values.normalize !== undefined) commonFlags.push("--normalize", parsed.values.normalize);
    if (parsed.values["bit-depth"] !== undefined) commonFlags.push("--bit-depth", parsed.values["bit-depth"]);
    if (parsed.values.dither !== undefined) commonFlags.push("--dither", parsed.values.dither);
    if (parsed.values.metadata) commonFlags.push("--metadata");
    if (ucsNaming) commonFlags.push("--ucs");
    if (explicitCatId !== undefined) commonFlags.push("--cat-id", explicitCatId);
    if (parsed.values.creator !== undefined) commonFlags.push("--creator", parsed.values.creator);
    if (explicitSourceId !== undefined) commonFlags.push("--source-id", explicitSourceId);
    if (dryMode) commonFlags.push("--dry");
    if (softProofArg !== undefined) commonFlags.push("--soft-proof", softProofArg);
    for (const c of parsed.values.codec) commonFlags.push("--codec", c);

    const tasks = files.map((filePath) => {
      const perFileFlags = outArg !== undefined ? ["--out", join(resolve(outArg), stemOf(filePath))] : [];
      return {
        kind: "render" as const,
        argv: [filePath, ...perFileFlags, ...commonFlags],
      };
    });
    const tBatch = performance.now();
    const resList = await runInWorkerPool<{ file: string; exitCode: number }>(tasks, jobsParsed.jobs, async (task) => {
      if (task.kind !== "render") throw new Error("unexpected task");
      const code = await executeRenderOnce([...task.argv], false);
      return { file: task.argv[0] ?? "", exitCode: code };
    });
    let pOk = 0;
    let pFail = 0;
    let maxCode = 0;
    for (const r of resList) {
      if (r.exitCode === 0) pOk++;
      else {
        pFail++;
        maxCode = Math.max(maxCode, r.exitCode);
      }
    }
    const totalMs = Math.round(performance.now() - tBatch);
    console.log(`完了: 成功 ${pOk} 件 / 失敗 ${pFail} 件 (jobs=${jobsParsed.jobs}, ${totalMs}ms)`);
    return maxCode;
  }

  let explicitTailSec: number | undefined;
  if (tailArg !== undefined) {
    const t = Number(tailArg);
    if (!Number.isFinite(t) || t < 0 || t > 15) {
      console.error(formatCliError("E_ARGS", `--tail ${tailArg}`, `--tail の値 "${tailArg}" は 0〜15 の数値（秒）で指定します。`, "--tail 0.4 のように書く。"));
      return 1;
    }
    explicitTailSec = t;
  }

  let variationCount = 1;
  if (parsed.values.variations !== undefined) {
    const n = Number(parsed.values.variations);
    if (!Number.isInteger(n) || n < 1 || n > 32) {
      console.error(formatCliError("E_ARGS", "--variations", `--variations は 1〜32 の整数で指定します（実際: "${parsed.values.variations}"）。`, "--variations 4 のように書く。"));
      return 1;
    }
    variationCount = n;
  }

  let pitchJitterMaxSt = 0.45;
  if (parsed.values["pitch-jitter"] !== undefined) {
    const st = Number(parsed.values["pitch-jitter"]);
    if (!Number.isFinite(st) || st < 0 || st > 6) {
      console.error(formatCliError("E_ARGS", "--pitch-jitter", `--pitch-jitter は 0〜6 の数値（半音）で指定します。`));
      return 1;
    }
    pitchJitterMaxSt = st;
  }

  let normalizeTargetLufs: number | undefined;
  if (parsed.values.normalize !== undefined) {
    const lufs = Number(parsed.values.normalize);
    if (!Number.isFinite(lufs) || lufs < -40 || lufs > -3) {
      console.error(formatCliError("E_ARGS", "--normalize", `--normalize は -40〜-3 の数値（LUFS）で指定します（例: --normalize -14）。`));
      return 1;
    }
    normalizeTargetLufs = lufs;
  }

  const forcedCodecs: AudioCodec[] = [];
  for (const rawCodec of parsed.values.codec) {
    const lower = rawCodec.toLowerCase();
    if (!VALID_CODECS.has(lower)) {
      console.error(formatCliError("E_ARGS", "--codec", `未知のコーデック "${rawCodec}" です。使える値: wav, ogg, mp3。`));
      return 1;
    }
    if (!forcedCodecs.includes(lower as AudioCodec)) forcedCodecs.push(lower as AudioCodec);
  }

  let exportFormat: ExportFormat = "raw";
  if (parsed.values.format !== undefined) {
    const lower = parsed.values.format.toLowerCase();
    if (!VALID_FORMATS.has(lower)) {
      console.error(formatCliError("E_ARGS", "--format", `未知のフォーマット "${parsed.values.format}" です。使える値: godot, web, howler, unity, unreal, raw。`));
      return 1;
    }
    exportFormat = lower as ExportFormat;
  }

  const codegenOutArg = parsed.values["codegen-out"];
  if (codegenOutArg !== undefined && codegenOutArg.trim().length === 0) {
    console.error(formatCliError("E_ARGS", "--codegen-out", "--codegen-out には空でないファイルまたはフォルダのパスを指定してください。"));
    return 1;
  }
  let codegenTarget: CodegenTarget | undefined;
  if (parsed.values.codegen !== undefined) {
    const lower = parsed.values.codegen.toLowerCase();
    if (!VALID_CODEGENS.has(lower)) {
      console.error(formatCliError("E_ARGS", "--codegen", `未知の --codegen "${parsed.values.codegen}" です。使える値: ts, gd, cs。`));
      return 1;
    }
    codegenTarget = lower as CodegenTarget;
  } else if (codegenOutArg !== undefined) {
    codegenTarget = inferCodegenTargetFromPath(codegenOutArg);
    if (!codegenTarget) {
      console.error(
        formatCliError(
          "E_ARGS",
          "--codegen-out",
          `--codegen-out "${codegenOutArg}" から出力言語を推定できません。`,
          "--codegen ts|gd|cs を併用するか、.ts / .gd / .cs の拡張子付きファイルパスを指定する。",
        ),
      );
      return 1;
    }
  }
  if (codegenTarget !== undefined && codegenOutArg !== undefined) {
    const mismatch = validateCodegenOutMismatch(codegenTarget, codegenOutArg);
    if (mismatch) {
      console.error(formatCliError("E_ARGS", "--codegen-out", mismatch));
      return 1;
    }
  }

  const parsedVariants = parseVariantFlags(parsed.values.variant);
  if (parsedVariants.error) {
    console.error(formatCliError("E_ARGS", "--variant", parsedVariants.error));
    return 1;
  }

  const parsedSet = parseOverrides(setItems);
  if (parsedSet.error) {
    console.error(parsedSet.error);
    return 1;
  }
  const baseOverrides = parsedSet.overrides!;
  const hasSet = Object.keys(baseOverrides).length > 0;

  let audioBatch: { wavFiles: string[]; isDir: boolean } | null = null;
  if (audioArg !== undefined) {
    const colAudio = collectAudioInputs(audioArg);
    if (colAudio.error) {
      console.error(colAudio.error);
      return 1;
    }
    audioBatch = { wavFiles: colAudio.wavFiles, isDir: colAudio.isDir };
  }

  const exportOutDir = exportMode ? resolve(outArg ?? join("out", `export-${exportFormat}`)) : null;
  const exportEntries: ExportSoundEntry[] = [];

  let exitCode = 0;
  let okCount = 0;
  let failCount = 0;

  interface RenderJob {
    readonly filePath: string;
    readonly outName: string;
    readonly outDir: string;
    readonly fileOverride?: string;
    readonly durationOverride?: number;
  }

  const jobs: RenderJob[] = [];
  if (audioBatch !== null) {
    const graphFile = files[0]!;
    const gName = stemOf(graphFile);
    const outDir = exportOutDir ?? resolve(outArg ?? join("out", audioBatch.isDir ? `${gName}-batch` : gName));
    for (const wavFile of audioBatch.wavFiles) {
      const loaded = loadWavFileDirect(wavFile);
      if (!loaded.ok) {
        console.error(formatCliError("E_AUDIO_FILE", wavFile, loaded.error));
        exitCode = Math.max(exitCode, 1);
        failCount++;
        continue;
      }
      const tailSec = explicitTailSec ?? 0.35;
      const durationOverride = Math.min(30, Math.max(0.05, loaded.audio.duration + tailSec));
      jobs.push({
        filePath: graphFile,
        outName: wavStemOf(wavFile),
        outDir,
        fileOverride: wavFile,
        durationOverride,
      });
    }
  } else {
    for (const filePath of files) {
      const name = stemOf(filePath);
      jobs.push({
        filePath,
        outName: name,
        outDir: exportOutDir ?? (outArg !== undefined ? (files.length > 1 ? join(resolve(outArg), name) : resolve(outArg)) : resolve(join("out", name))),
      });
    }
  }

  const usedOutputStemsByDir = new Map<string, Set<string>>();

  for (const job of jobs) {
    const { filePath, outName: baseName, outDir } = job;

    let text: string;
    try {
      text = readFileSync(filePath, "utf8");
    } catch {
      console.error(formatCliError("E_FILE", filePath, `ファイル "${filePath}" を読み込めません。`));
      exitCode = Math.max(exitCode, 1);
      failCount++;
      continue;
    }

    const audioLoader = createFsAudioLoader(filePath);
    const partLoader = createFsPartLoader(filePath);
    const motionLoader = createFsMotionLoader(filePath);
    const hasExplicitVariantSelection = allGraphVariants || parsedVariants.variants.length > 0;
    const initialCompiled = validateText(text, {
      ...(hasSet ? { overrides: baseOverrides } : {}),
      audioLoader,
      partLoader,
      motionLoader,
      ...(job.fileOverride !== undefined ? { fileOverride: job.fileOverride } : {}),
      ...(job.durationOverride !== undefined ? { durationOverride: job.durationOverride } : {}),
      ...(hasExplicitVariantSelection ? { skipVariantCheck: true } : {}),
    });
    const valErrors = initialCompiled.issues.filter((i) => i.severity === "error");
    const valWarnings = initialCompiled.issues.filter((i) => i.severity === "warning");

    for (const iss of valWarnings) console.log(formatIssue(iss));
    if (valErrors.length > 0 || !initialCompiled.graph) {
      for (const iss of valErrors) console.error(formatIssue(iss));
      exitCode = Math.max(exitCode, 1);
      failCount++;
      continue;
    }

    const resolvedVars = resolveVariantsForGraph(
      initialCompiled.graph,
      baseOverrides,
      parsedVariants.variants,
      allGraphVariants,
    );
    if (resolvedVars.error) {
      console.error(formatCliError("E_ARGS", "--variant", resolvedVars.error));
      exitCode = Math.max(exitCode, 1);
      failCount++;
      continue;
    }

    try {
      mkdirSync(outDir, { recursive: true });
    } catch (err) {
      console.error(formatCliError("E_IO", outDir, `出力フォルダ "${outDir}" を作成できません: ${(err as Error).message}`));
      exitCode = Math.max(exitCode, 2);
      failCount++;
      continue;
    }

    for (const variantItem of resolvedVars.items) {
      const soundId = variantItem.name ? `${baseName}-${variantItem.name}` : baseName;
      const plans = buildVariationPlans(initialCompiled.graph, variantItem.overrides, variationCount, pitchJitterMaxSt);
      const exportFilesForSound: string[] = [];
      let totalBytesForSound = 0;
      let lastLufs = -16;
      let lastTp = -1;
      let soundDuration = initialCompiled.graph.audio.duration;
      let soundLoop = initialCompiled.graph.audio.loop;

      let variantFailed = false;
      let hadStrictWarning = false;

      for (const plan of plans) {
        const hasPlanOverrides = Object.keys(plan.overrides).length > 0;
        const effectiveDurationOverride = job.durationOverride ?? variantItem.durationOverride;
        const needsRecompile = hasPlanOverrides || variantItem.durationOverride !== undefined;
        const compiled = needsRecompile
          ? validateText(text, {
              ...(hasPlanOverrides ? { overrides: plan.overrides } : {}),
              audioLoader,
              partLoader,
              motionLoader,
              ...(job.fileOverride !== undefined ? { fileOverride: job.fileOverride } : {}),
              ...(effectiveDurationOverride !== undefined ? { durationOverride: effectiveDurationOverride } : {}),
              skipParamRangeCheck: true,
              skipVariantCheck: true,
            })
          : initialCompiled;
        const planErrors = compiled.issues.filter((i) => i.severity === "error");
        const planWarnings = compiled.issues.filter((i) => i.severity === "warning");
        if (needsRecompile && planWarnings.length > 0) {
          for (const iss of planWarnings) {
            console.log(
              formatIssue({
                ...iss,
                path: variantItem.name ? `variants.${variantItem.name} -> ${iss.path}` : iss.path,
                message: variantItem.name ? `[variant:${variantItem.name}] ${iss.message}` : iss.message,
              }),
            );
          }
        }
        if (planErrors.length > 0 || !compiled.graph) {
          for (const iss of planErrors) console.error(formatIssue(iss));
          exitCode = Math.max(exitCode, 1);
          variantFailed = true;
          break;
        }
        const graph: CompiledGraph = compiled.graph;
        soundDuration = graph.audio.duration;
        soundLoop = graph.audio.loop;

        // --layers <nodeId> の事前検査
        if (layersNodeId !== undefined) {
          const lNode = graph.nodes[layersNodeId];
          const mixIds = Object.values(graph.nodes)
            .filter((n) => n.type === "mix.layers")
            .map((n) => n.id);
          if (!lNode) {
            const cand = suggest(layersNodeId, mixIds.length > 0 ? mixIds : Object.keys(graph.nodes));
            console.error(
              formatCliError(
                "E_ARGS",
                `--layers ${layersNodeId}`,
                `ノード "${layersNodeId}" はグラフに存在しません。使える mix.layers ノード: ${mixIds.join(", ") || "なし"}。`,
                cand ? `"${cand}" を使う。` : undefined,
              ),
            );
            exitCode = Math.max(exitCode, 1);
            variantFailed = true;
            break;
          }
          if (lNode.type !== "mix.layers") {
            console.error(
              formatCliError(
                "E_ARGS",
                `--layers ${layersNodeId}`,
                `ノード "${layersNodeId}" は "${lNode.type}" であり mix.layers ではありません。使える mix.layers: ${mixIds.join(", ") || "なし"}。`,
                mixIds[0] ? `"${mixIds[0]}" を指定する。` : undefined,
              ),
            );
            exitCode = Math.max(exitCode, 1);
            variantFailed = true;
            break;
          }
        }

        // --node の事前検査
        let nodeArgBad = false;
        for (const nid of targetNodes) {
          const node = graph.nodes[nid];
          if (!node) {
            const cand = suggest(nid, Object.keys(graph.nodes));
            console.error(
              formatCliError(
                "E_ARGS",
                `--node ${nid}`,
                `ノード "${nid}" はグラフに存在しません。使えるノード: ${Object.keys(graph.nodes).join(", ")}。`,
                cand ? `"${cand}" を使う。` : undefined,
              ),
            );
            nodeArgBad = true;
          } else if (getNodeDef(node.type)?.output) {
            console.error(
              formatCliError("E_ARGS", `--node ${nid}`, `出力ノード "${nid}" は --node に指定できません。`, `入力元ノード "${node.inputs.in ?? ""}" を指定する。`),
            );
            nodeArgBad = true;
          }
        }
        if (nodeArgBad) {
          exitCode = Math.max(exitCode, 1);
          variantFailed = true;
          break;
        }

        const itemName = `${soundId}${plan.suffix}`;
        const runs: { targetNodeId?: string; suffix: string; label: string; isIntermediate: boolean }[] =
          targetNodes.length > 0
            ? targetNodes.map((nid) => ({
                targetNodeId: nid,
                suffix: hasSet ? `.node.${nid}.set` : `.node.${nid}`,
                label: `${itemName} [${nid}]`,
                isIntermediate: true,
              }))
            : [
                {
                  suffix: hasSet && !variantItem.name && variationCount === 1 && !exportMode ? ".set" : "",
                  label: hasSet && !variantItem.name && variationCount === 1 ? `${itemName} (set)` : itemName,
                  isIntermediate: false,
                },
              ];

        for (const run of runs) {
          const runStartMs = performance.now();
          const renderMode: "monitor" | "export" = exportMode || dryMode ? "export" : "monitor";
          const softProofRes = renderMode === "monitor" ? resolveSoftProofProfile(softProofArg, soundId) : {};
          if (softProofRes.warning) {
            console.warn(`warning: ${softProofRes.warning}`);
          }
          let rendered;
          try {
            rendered = renderGraph(graph, {
              ...(run.targetNodeId ? { targetNodeId: run.targetNodeId } : {}),
              ...(layersNodeId !== undefined ? { layersNodeId } : {}),
              audioLoader,
              renderMode,
              ...(softProofRes.profile ? { softProof: softProofRes.profile } : {}),
              ...(exportStems && !run.isIntermediate ? { captureStems: true } : {}),
              ...(profileMode ? { profile: true } : {}),
            });
          } catch (err) {
            if (err instanceof DspRenderError) {
              console.error(formatCliError(err.code, `nodes.${err.nodeId}`, err.message, err.hint));
            } else {
              console.error(formatCliError("E_DSP", filePath, `合成中にエラーが発生しました: ${(err as Error).message}`));
            }
            exitCode = Math.max(exitCode, 2);
            variantFailed = true;
            break;
          }

          let finalBuf: StereoBuffer = rendered.buffer;
          let finalStereo: StereoBuffer = rendered.stereoBeforeMono;
          const postTransformTags: string[] = [];
          if (!run.isIntermediate && Math.abs(plan.pitchJitterSt) >= 1e-4) {
            finalBuf = applyVariationPitch(finalBuf, plan.pitchJitterSt, graph.audio.loop);
            finalStereo = applyVariationPitch(finalStereo, plan.pitchJitterSt, graph.audio.loop);
            postTransformTags.push("post:pitchJitter");
          }
          if (!run.isIntermediate && normalizeTargetLufs !== undefined) {
            const norm = normalizeLoudness(finalBuf, graph.audio, normalizeTargetLufs);
            finalBuf = norm.buffer;
            finalStereo = normalizeLoudness(finalStereo, graph.audio, normalizeTargetLufs).buffer;
            postTransformTags.push("post:normalize");
          }

          const stats = analyzeAudio(finalBuf, finalStereo, graph.audio, {
            intermediateNode: run.isIntermediate,
            tonalGraph: hasActiveNoteSequencer(graph, run.targetNodeId),
          });
          lastLufs = stats.summary.lufs;
          lastTp = stats.summary.truePeakDbtp;

          const ucsDef = explicitCatId
            ? (getUcsCategory(explicitCatId) ?? { catId: explicitCatId, category: "CUSTOM", subcategory: "CUSTOM", keywords: [] })
            : inferUcsCategory(baseName, inferCategory(soundId, graph.audio.loop), graph.description);
          const seedParam = graph.params.seed;
          const seedVal = seedParam && typeof seedParam.value === "number" ? seedParam.value : undefined;
          const wavOptions: WavEncodeOptions | undefined = embedMetadata
            ? {
                bext: {
                  description: graph.description ?? soundId,
                  originator: creatorId,
                  originatorReference: `${ucsDef.catId}-${soundId}`.slice(0, 32),
                  loudnessLufs: stats.summary.lufs,
                  maxTruePeakDbtp: stats.summary.truePeakDbtp,
                },
                ixml: {
                  project: "segraph",
                  ...(graph.description ? { note: graph.description } : {}),
                  catId: ucsDef.catId,
                  category: ucsDef.category,
                  subcategory: ucsDef.subcategory,
                  fxName: baseName,
                  creatorId,
                  sourceId: explicitSourceId ?? "Segraph",
                  graphId: baseName,
                  ...(variantItem.name ? { variant: variantItem.name } : {}),
                  ...(seedVal !== undefined ? { seed: seedVal } : {}),
                },
                ...(graph.audio.loop ? { loop: { startSample: 0, endSample: Math.max(0, graph.audio.numSamples - 1) } } : {}),
                ...(rendered.markers.length > 0 ? { cues: rendered.markers } : {}),
              }
            : undefined;

          let outputStem =
            ucsNaming && !run.isIntermediate
              ? formatUcsFilename({
                  catId: ucsDef.catId,
                  fxName: baseName,
                  creatorId,
                  sourceId: explicitSourceId ?? "Segraph",
                  ...(variantItem.name ? { variant: variantItem.name } : {}),
                  ...(variationCount > 1 ? { index: plans.indexOf(plan) + 1 } : {}),
                  ext: "",
                })
              : `${itemName}${run.suffix}`;

          // 同一出力フォルダ内での UCS 正規化名衝突を検知し、決定的短ハッシュで上書き事故を防止する
          if (ucsNaming && !run.isIntermediate) {
            let usedInDir = usedOutputStemsByDir.get(outDir);
            if (!usedInDir) {
              usedInDir = new Set<string>();
              usedOutputStemsByDir.set(outDir, usedInDir);
            }
            const stemKey = outputStem.toLowerCase();
            if (usedInDir.has(stemKey)) {
              const disambig = sha256Text(`${filePath}|${soundId}|${plan.suffix}`).slice(0, 6);
              outputStem = `${outputStem}-${disambig}`;
            }
            usedInDir.add(outputStem.toLowerCase());
          }

          const shouldVerifyWav =
            embedMetadata ||
            bitDepthOverride !== undefined ||
            ditherOverride !== undefined ||
            ucsNaming ||
            exportMode ||
            dryMode;

          try {
            const written: string[] = [];
            const encodedList = await encodeGraphOutputs(
              finalBuf,
              graph.audio,
              graph.outputs,
              forcedCodecs.length > 0 ? forcedCodecs : undefined,
              {
                ...(bitDepthOverride !== undefined ? { bitDepthOverride } : {}),
                ...(ditherOverride !== undefined ? { ditherOverride } : {}),
                ...(wavOptions ? { wavOptions } : {}),
                ...(shouldVerifyWav ? { verifyWav: true } : {}),
              },
            );
            for (const enc of encodedList) {
              const relFile = `${outputStem}${enc.ext}`;
              const fullPath = join(outDir, relFile);
              writeFileSync(fullPath, enc.bytes);
              written.push(fullPath);
              if (!run.isIntermediate) {
                exportFilesForSound.push(relFile);
                totalBytesForSound += enc.bytes.length;
              }
            }

            if (exportStems && rendered.stemsBundle && rendered.stemsBundle.stems.length > 0) {
              const stemsRootDir = join(outDir, "stems");
              const stemSubDir = join(stemsRootDir, outputStem);
              mkdirSync(stemSubDir, { recursive: true });
              const stemBitDepth: WavBitDepth = bitDepthOverride ?? 24;
              const stemEntries: Array<{
                slot: number;
                nodeId: string;
                file: string;
                offsetSec: number;
                gainDb: number;
                pan: number;
                lufs: number;
                peakDb: number;
                sha256: string;
              }> = [];
              for (const st of rendered.stemsBundle.stems) {
                const stStats = analyzeAudio(st.buffer, st.buffer, graph.audio);
                const stFile = `${String(st.slot).padStart(2, "0")}_${st.nodeId}.wav`;
                const enc = await encodeWithCodec(st.buffer, graph.audio, "wav", {
                  bitDepth: stemBitDepth,
                  ...(ditherOverride ? { dither: ditherOverride } : {}),
                  ...(wavOptions
                    ? {
                        wavOptions: {
                          ...wavOptions,
                          bext: {
                            ...wavOptions.bext,
                            description: `${soundId} [stem ${st.slot}: ${st.nodeId}]`,
                            loudnessLufs: stStats.summary.lufs,
                            maxTruePeakDbtp: stStats.summary.truePeakDbtp,
                          },
                        },
                      }
                    : {}),
                  verifyWav: true,
                });
                const stFull = join(stemSubDir, stFile);
                writeFileSync(stFull, enc.bytes);
                written.push(stFull);
                stemEntries.push({
                  slot: st.slot,
                  nodeId: st.nodeId,
                  file: `stems/${outputStem}/${stFile}`,
                  offsetSec: Number(st.offsetSec.toFixed(4)),
                  gainDb: Number(st.gainDb.toFixed(2)),
                  pan: Number(st.pan.toFixed(3)),
                  lufs: stStats.summary.lufs,
                  peakDb: stStats.summary.peakDb,
                  sha256: sha256Bytes(enc.bytes),
                });
              }
              const effectivePostMixNodes = [...rendered.stemsBundle.postMixNodes, ...postTransformTags];
              const effectivePreMasterExact = rendered.stemsBundle.preMasterSumExact && postTransformTags.length === 0;
              const stemsManifestPath = join(stemsRootDir, `${outputStem}.stems-manifest.json`);
              writeFileSync(
                stemsManifestPath,
                `${JSON.stringify(
                  {
                    version: 1,
                    soundId,
                    busNodeId: rendered.stemsBundle.busNodeId,
                    renderMode,
                    monitorBypassedNodes: rendered.monitorBypassedNodes ?? [],
                    postMixNodes: effectivePostMixNodes,
                    preMasterSumExact: effectivePreMasterExact,
                    note: effectivePreMasterExact
                      ? "全ステムの単純加算がマスター出力と一致します。"
                      : `後段処理（${effectivePostMixNodes.join(", ")}）がマスターに掛かっているため、ステムは処理前（pre-master）素材です。`,
                    stems: stemEntries,
                  },
                  null,
                  2,
                )}\n`,
                "utf8",
              );
              written.push(stemsManifestPath);
            }

            if (!exportMode) {
              const motionCorr =
                !run.isIntermediate && graph.motion
                  ? analyzeMotionAudioCorrespondence(graph.motion, finalBuf, graph.audio.sampleRate)
                  : null;
              const sheetRgba = motionCorr
                ? renderAudioSheetRgba(run.label, finalBuf, stats, rendered.markers, { motion: motionCorr })
                : renderAudioSheetRgba(run.label, finalBuf, stats, rendered.markers);
              const sheetPng = encodePng(sheetRgba.width, sheetRgba.height, sheetRgba.data);
              const sheetPath = join(outDir, `${itemName}${run.suffix}.sheet.png`);
              writeFileSync(sheetPath, sheetPng);
              written.push(sheetPath);

              if (!(hasSet && !variantItem.name && variationCount === 1 && !run.isIntermediate)) {
                const statsPath = join(outDir, `${itemName}${run.suffix}.stats.json`);
                writeFileSync(statsPath, `${JSON.stringify(stats, null, 2)}\n`, "utf8");
                written.push(statsPath);
              }
              const layersLabel = layersNodeId ? `${run.label} [${layersNodeId}]` : run.label;
              const layersFileTag = layersNodeId ? `.layers.${layersNodeId}` : ".layers";
              if (showLayers && rendered.layers.length > 0) {
                const layersRgba = renderLayersSheetRgba(layersLabel, rendered.layers, graph.audio.duration, graph.audio.sampleRate);
                const layersPath = join(outDir, `${itemName}${run.suffix}${layersFileTag}.sheet.png`);
                writeFileSync(layersPath, encodePng(layersRgba.width, layersRgba.height, layersRgba.data));
                written.push(layersPath);
              }
              if (zoomRange !== undefined) {
                const zoomSheetRgba = renderAudioSheetRgba(run.label, finalBuf, stats, rendered.markers, {
                  zoom: zoomRange,
                  ...(motionCorr ? { motion: motionCorr } : {}),
                });
                const zoomSheetPath = join(outDir, `${itemName}${run.suffix}.zoom.sheet.png`);
                writeFileSync(zoomSheetPath, encodePng(zoomSheetRgba.width, zoomSheetRgba.height, zoomSheetRgba.data));
                written.push(zoomSheetPath);
                if (showLayers && rendered.layers.length > 0) {
                  const zoomLayersRgba = renderLayersSheetRgba(
                    layersLabel,
                    rendered.layers,
                    graph.audio.duration,
                    graph.audio.sampleRate,
                    { zoom: zoomRange },
                  );
                  const zoomLayersPath = join(outDir, `${itemName}${run.suffix}.zoom${layersFileTag}.sheet.png`);
                  writeFileSync(zoomLayersPath, encodePng(zoomLayersRgba.width, zoomLayersRgba.height, zoomLayersRgba.data));
                  written.push(zoomLayersPath);
                }
              }
            }

            if (!watchMode || exportMode) {
              const elapsedMs = Math.round(performance.now() - runStartMs);
              const srcTag = job.fileOverride ? `${filePath} + ${basename(job.fileOverride)}` : filePath;
              console.log(`rendered ${srcTag}${variantItem.name ? ` [${variantItem.name}]` : ""}${plan.suffix} -> ${outDir} (${elapsedMs}ms)`);
              for (const p of written) console.log(`  out: ${p}`);
              if (!exportMode) {
                console.log("");
                console.log(formatStatsTable(stats));
                if (rendered.monitorBypassedNodes && rendered.monitorBypassedNodes.length > 0) {
                  console.log(`  [dry/export] monitorOnly バイパス: ${rendered.monitorBypassedNodes.join(", ")}`);
                }
                if (rendered.partContracts && rendered.partContracts.length > 0) {
                  const attribution = classifyFailureAttribution(rendered.partContracts, stats.warnings);
                  const failedContracts = rendered.partContracts.filter((c) => !c.passed);
                  console.log(`  音響契約検査: ${rendered.partContracts.length - failedContracts.length}/${rendered.partContracts.length} 合格 (帰属: ${attribution})`);
                  for (const fc of failedContracts) {
                    for (const v of fc.violations) {
                      console.log(`    [W_CONTRACT] ${v.message} (${v.hint})`);
                    }
                  }
                }
                if (profileMode && rendered.nodeTimings && rendered.nodeTimings.length > 0) {
                  const sorted = [...rendered.nodeTimings].sort((a, b) => b.elapsedMs - a.elapsedMs);
                  const sumMs = Math.max(0.001, sorted.reduce((acc, t) => acc + t.elapsedMs, 0));
                  console.log("");
                  console.log(`プロファイル（ノード別 DSP 処理時間・合計 ${sumMs.toFixed(1)}ms）:`);
                  for (const tm of sorted) {
                    const pct = (tm.elapsedMs / sumMs) * 100;
                    const barLen = Math.max(tm.bypassed ? 0 : 1, Math.round((pct / 100) * 20));
                    const bar = tm.bypassed ? "(bypass)" : "█".repeat(barLen);
                    console.log(
                      `  ${tm.nodeId.padEnd(16)} ${tm.type.padEnd(18)} ${tm.elapsedMs.toFixed(2).padStart(7)}ms (${pct.toFixed(1).padStart(5)}%) ${bar}`,
                    );
                  }
                }
                console.log("");
              }
            }
          } catch (err) {
            console.error(formatCliError("E_IO", outDir, `ファイルの書き出しに失敗しました: ${(err as Error).message}`));
            exitCode = Math.max(exitCode, 2);
            variantFailed = true;
            break;
          }

          const hasContractFail = Boolean(rendered.partContracts?.some((c) => !c.passed));
          if (strict && (stats.warnings.length > 0 || planWarnings.length > 0 || hasContractFail)) {
            hadStrictWarning = true;
          }
        }
        if (variantFailed) break;
      }

      if (variantFailed) {
        failCount++;
      } else {
        if (exportMode && exportFilesForSound.length > 0) {
          exportEntries.push({
            id: soundId,
            category: inferCategory(soundId, soundLoop),
            files: exportFilesForSound,
            loop: soundLoop,
            duration: soundDuration,
            lufs: lastLufs,
            truePeakDbtp: lastTp,
            totalBytes: totalBytesForSound,
          });
        }
        if (hadStrictWarning) {
          exitCode = Math.max(exitCode, 1);
          failCount++;
        } else {
          okCount++;
        }
      }
    }
  }

  if (exportMode && exportOutDir && exportEntries.length > 0) {
    const exp = writeEngineExports(exportEntries, {
      format: exportFormat,
      outDir: exportOutDir,
      ...(parsed.values["godot-prefix"] ? { godotResPrefix: parsed.values["godot-prefix"] } : {}),
    });
    console.log(`export (${exportFormat}): ${exp.manifestPath}`);
    for (const f of exp.extraFiles) console.log(`  resource: ${f}`);
    if (codegenTarget) {
      const codePath = writeCodegenCatalog(exportEntries, codegenTarget, exportOutDir, {
        ...(parsed.values["godot-prefix"] ? { godotResPrefix: parsed.values["godot-prefix"] } : {}),
        ...(codegenOutArg !== undefined ? { codegenOut: codegenOutArg } : {}),
      });
      console.log(`codegen (${codegenTarget}): ${codePath}`);
    }
  }

  if (jobs.length > 1 || (audioBatch !== null && audioBatch.wavFiles.length > 1)) {
    console.log(`完了: 成功 ${okCount} 件 / 失敗 ${failCount} 件`);
  }
  return exitCode;
}

export async function runRender(argv: string[]): Promise<number> {
  const isWatch = argv.includes("--watch");
  const initialCode = await executeRenderOnce(argv, false);
  if (!isWatch) return initialCode;

  // --watch モード: 対象ファイル・フォルダを監視し、変更があれば自動で再描画・再書き出し
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
  });
  const watchTargets = new Set<string>();
  const addGraphDepsToWatch = (graphPath: string): void => {
    try {
      const raw = JSON.parse(readFileSync(graphPath, "utf8")) as Record<string, unknown>;
      const gDir = dirname(graphPath);
      if (raw && typeof raw === "object") {
        const m = raw.motion as Record<string, unknown> | undefined;
        if (m && typeof m === "object" && typeof m.file === "string" && m.file.trim()) {
          const mDir = dirname(resolve(gDir, m.file.trim()));
          if (existsSync(mDir)) watchTargets.add(mDir);
        }
        const parts = raw.parts as Record<string, unknown> | undefined;
        if (parts && typeof parts === "object") {
          for (const pv of Object.values(parts)) {
            if (pv && typeof pv === "object" && typeof (pv as Record<string, unknown>).from === "string") {
              const pDir = dirname(resolve(gDir, String((pv as Record<string, unknown>).from)));
              if (existsSync(pDir)) watchTargets.add(pDir);
            }
          }
        }
      }
    } catch {
      // ignore
    }
  };
  for (const pos of parsed.positionals) {
    try {
      const absPos = resolve(pos);
      const st = statSync(absPos);
      if (st.isDirectory()) {
        watchTargets.add(absPos);
        for (const f of readdirSync(absPos)) {
          if (f.endsWith(".se.json")) addGraphDepsToWatch(join(absPos, f));
        }
      } else {
        watchTargets.add(dirname(absPos));
        if (absPos.endsWith(".se.json")) addGraphDepsToWatch(absPos);
      }
    } catch {
      // 無視
    }
  }

  console.log(`\n[watch] 監視中（Ctrl+C で終了）: ${[...watchTargets].join(", ")}`);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let queued = false;

  const trigger = (): void => {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    console.log(`\n[watch] 変更を検知 — 再書き出し中...`);
    executeRenderOnce(argv, true)
      .catch((err) => {
        console.error(formatCliError("E_DSP", "watch", `再描画エラー: ${(err as Error).message}`));
      })
      .finally(() => {
        running = false;
        if (queued) {
          queued = false;
          trigger();
        }
      });
  };

  const watchers = [...watchTargets].map((dir) =>
    watch(dir, (_ev, filename) => {
      if (filename) {
        const lower = String(filename).toLowerCase();
        if (
          !lower.endsWith(".se.json") &&
          !lower.endsWith(".wav") &&
          !lower.endsWith(".glb") &&
          !lower.endsWith(".gltf") &&
          !lower.endsWith(".bin") &&
          !lower.endsWith(".motion.json")
        ) {
          return;
        }
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(trigger, 160);
    }),
  );

  await new Promise<void>((resolveStop) => {
    const stop = (): void => {
      for (const w of watchers) w.close();
      if (timer) clearTimeout(timer);
      resolveStop();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
