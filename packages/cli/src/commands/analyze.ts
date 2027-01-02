// segraph analyze <file.wav> [--out <dir>] [--suggest] [--samples-dir <dir>] [--init <out.se.json>] [--texture] [--jobs <N|auto>] [--no-cache] [--json]

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  analyzeReferenceAudio,
  autoFixGraphText,
  computeAudioSignature,
  extractTextureDna,
  generateStarterGraphFromReference,
  hasActiveNoteSequencer,
  renderAudioSheetRgba,
  renderGraph,
  scoreSignatureSimilarity,
  serializeTextureDna,
  validateText,
  type AudioSignature,
  type AudioStats,
  type SampleSimilarityMatch,
  type TextureDna,
} from "@segraph/core";
import { createFsAudioLoader, loadWavFileDirect } from "../audioLoader";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { formatCliError, formatStatsTable } from "../format";
import { parseJobsFlag, runInWorkerPool, type ParallelSignatureTask } from "../parallel";
import { encodePng } from "../png";

const SIGNATURE_CACHE_VERSION = 2;

export interface SampleSignatureResult {
  readonly signature: AudioSignature;
  readonly sha256: string;
  readonly cacheable: boolean;
}

interface SignatureCacheEntry {
  readonly sha256: string;
  readonly signature: AudioSignature;
}

interface SignatureCacheStore {
  version: number;
  engineFingerprint: string;
  entries: Record<string, SignatureCacheEntry>;
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

let cachedEngineFingerprint: string | null = null;
function getEngineFingerprint(): string {
  if (cachedEngineFingerprint !== null) return cachedEngineFingerprint;
  try {
    const selfPath = fileURLToPath(import.meta.url);
    if (selfPath.endsWith(".js") || selfPath.endsWith(".mjs")) {
      const digest = createHash("sha256").update(readFileSync(selfPath)).digest("hex").slice(0, 16);
      cachedEngineFingerprint = `v${SIGNATURE_CACHE_VERSION}:${digest}`;
      return cachedEngineFingerprint;
    }
  } catch {
    // ソース直実行や読み取り不可環境では静的バージョンへフォールバック
  }
  cachedEngineFingerprint = `v${SIGNATURE_CACHE_VERSION}:src`;
  return cachedEngineFingerprint;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isValidAudioSignature(v: unknown): v is AudioSignature {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  if (
    !isFiniteNum(r.durationSec) ||
    typeof r.isLoopLike !== "boolean" ||
    !isFiniteNum(r.lufs) ||
    !isFiniteNum(r.crestDb) ||
    !isFiniteNum(r.centroidHz) ||
    !isFiniteNum(r.flatness) ||
    typeof r.tonal !== "boolean" ||
    !(r.dominantPitchHz === null || isFiniteNum(r.dominantPitchHz)) ||
    !isFiniteNum(r.transientDensity)
  ) {
    return false;
  }
  if (!Array.isArray(r.bands) || r.bands.length !== 6) return false;
  for (let i = 0; i < 6; i++) {
    if (!isFiniteNum(r.bands[i])) return false;
  }
  return true;
}

function loadSignatureCache(cachePath: string, engineFingerprint: string): SignatureCacheStore {
  const empty: SignatureCacheStore = { version: SIGNATURE_CACHE_VERSION, engineFingerprint, entries: {} };
  if (!existsSync(cachePath)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as Partial<SignatureCacheStore>;
    if (
      parsed.version !== SIGNATURE_CACHE_VERSION ||
      parsed.engineFingerprint !== engineFingerprint ||
      !parsed.entries ||
      typeof parsed.entries !== "object" ||
      Array.isArray(parsed.entries)
    ) {
      return empty;
    }
    const validEntries: Record<string, SignatureCacheEntry> = {};
    for (const [k, raw] of Object.entries(parsed.entries)) {
      if (
        raw &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        typeof (raw as { sha256?: unknown }).sha256 === "string" &&
        isValidAudioSignature((raw as { signature?: unknown }).signature)
      ) {
        validEntries[k] = {
          sha256: (raw as { sha256: string }).sha256,
          signature: (raw as { signature: AudioSignature }).signature,
        };
      }
    }
    return { version: SIGNATURE_CACHE_VERSION, engineFingerprint, entries: validEntries };
  } catch {
    return empty;
  }
}

function saveSignatureCache(
  cachePath: string,
  engineFingerprint: string,
  activeFiles: ReadonlySet<string>,
  updatedEntries: Readonly<Record<string, SignatureCacheEntry>>,
  removedFiles: ReadonlySet<string>,
): void {
  let tmpPath = "";
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    // 並列実行時の上書き損失を抑えるため、直前のオンディスク内容を再読込してマージする
    const onDisk = loadSignatureCache(cachePath, engineFingerprint);
    const merged: Record<string, SignatureCacheEntry> = {};
    for (const [k, v] of Object.entries(onDisk.entries)) {
      if (activeFiles.has(k) && !removedFiles.has(k)) {
        merged[k] = v;
      }
    }
    for (const [k, v] of Object.entries(updatedEntries)) {
      if (activeFiles.has(k) && !removedFiles.has(k)) {
        merged[k] = v;
      }
    }
    const store: SignatureCacheStore = {
      version: SIGNATURE_CACHE_VERSION,
      engineFingerprint,
      entries: merged,
    };
    tmpPath = `${cachePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmpPath, `${JSON.stringify(store)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(tmpPath, cachePath);
    tmpPath = "";
  } catch {
    // 読み取り専用ディレクトリや競合時は孤立一時ファイルを清掃しキャッシュ保存失敗を無視して続行する
    if (tmpPath) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // 無視
      }
    }
  }
}

/** 単一サンプルグラフを描画・解析して音響シグネチャ＋ハッシュ＋キャッシュ可否を算出する（Worker Pool からも呼ばれる）。 */
export function computeSampleSignatureFromFile(filePath: string): SampleSignatureResult | null {
  try {
    const text = readFileSync(filePath, "utf8");
    const sha256 = sha256Text(text);
    const audioLoader = createFsAudioLoader(filePath);
    const partLoader = createFsPartLoader(filePath);
    const motionLoader = createFsMotionLoader(filePath);
    const comp = validateText(text, { audioLoader, partLoader, motionLoader });
    if (comp.graph && !comp.issues.some((i) => i.severity === "error")) {
      // コンパイル後のノード集合から audio.load / 外部 parts / 外部 motion 依存を厳密判定する
      const hasExternalAudio = Object.values(comp.graph.nodes).some((n) => n.type === "audio.load");
      const hasExternalParts = (comp.graph.partSites ?? []).some((s) => Boolean(s.from));
      const hasExternalMotion = Boolean(comp.graph.motion?.file);
      const rendered = renderGraph(comp.graph, { audioLoader });
      const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, comp.graph.audio, {
        tonalGraph: hasActiveNoteSequencer(comp.graph),
      });
      return {
        signature: computeAudioSignature(stats),
        sha256,
        cacheable: !hasExternalAudio && !hasExternalParts && !hasExternalMotion,
      };
    }
  } catch {
    return null;
  }
  return null;
}

async function findSimilarSamples(
  targetStats: AudioStats,
  ref: ReturnType<typeof analyzeReferenceAudio>,
  samplesDir: string,
  jobs: number,
  noCache: boolean,
  topK = 3,
): Promise<SampleSimilarityMatch[]> {
  if (!existsSync(samplesDir)) return [];
  const targetSig = computeAudioSignature(targetStats, ref);
  const files = readdirSync(samplesDir)
    .filter((f) => f.endsWith(".se.json"))
    .sort();
  const activeFileSet = new Set(files);

  const resolvedSamplesDir = resolve(samplesDir);
  const engineFingerprint = getEngineFingerprint();
  const dirKey = sha256Text(resolvedSamplesDir).slice(0, 12);
  const cachePath = join(dirname(resolvedSamplesDir), ".segraph-cache", `sample-signatures-${dirKey}.json`);
  const cache = noCache
    ? { version: SIGNATURE_CACHE_VERSION, engineFingerprint, entries: {} as Record<string, SignatureCacheEntry> }
    : loadSignatureCache(cachePath, engineFingerprint);

  const updatedEntries: Record<string, SignatureCacheEntry> = {};
  const removedFiles = new Set<string>();
  let cacheDirty = !noCache && Object.keys(cache.entries).some((k) => !activeFileSet.has(k));

  const sigByFile = new Map<string, AudioSignature>();
  const misses: { file: string; fullPath: string }[] = [];

  for (const f of files) {
    const full = join(samplesDir, f);
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    if (!noCache && Object.hasOwn(cache.entries, f)) {
      const hash = sha256Text(text);
      const cached = cache.entries[f]!;
      if (cached.sha256 === hash) {
        sigByFile.set(f, cached.signature);
        continue;
      }
    }
    misses.push({ file: f, fullPath: resolve(full) });
  }

  if (misses.length > 0) {
    const tasks: ParallelSignatureTask[] = misses.map((m) => ({ kind: "signature", filePath: m.fullPath }));
    const computed = await runInWorkerPool<SampleSignatureResult | null>(tasks, jobs, async (task) => {
      if (task.kind !== "signature") throw new Error("unexpected task");
      return computeSampleSignatureFromFile(task.filePath);
    });
    for (let i = 0; i < misses.length; i++) {
      const m = misses[i]!;
      const res = computed[i];
      if (res) {
        sigByFile.set(m.file, res.signature);
        if (!noCache) {
          if (res.cacheable) {
            // ワーカー自身が描画したテキストから算出した sha256 で記録し、TOCTOU によるキャッシュ汚染を防ぐ
            updatedEntries[m.file] = { sha256: res.sha256, signature: res.signature };
            cacheDirty = true;
          } else if (Object.hasOwn(cache.entries, m.file)) {
            removedFiles.add(m.file);
            cacheDirty = true;
          }
        }
      }
    }
  }

  if (!noCache && cacheDirty) {
    saveSignatureCache(cachePath, engineFingerprint, activeFileSet, updatedEntries, removedFiles);
  }

  const matches: SampleSimilarityMatch[] = [];
  for (const f of files) {
    const candSig = sigByFile.get(f);
    if (!candSig) continue;
    const { similarity, reasons } = scoreSignatureSimilarity(targetSig, candSig);
    matches.push({ file: join(samplesDir, f), similarity, reasons });
  }

  matches.sort((a, b) => b.similarity - a.similarity || a.file.localeCompare(b.file));
  return matches.slice(0, topK);
}

export async function runAnalyze(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        suggest: { type: "boolean", default: false },
        "samples-dir": { type: "string" },
        init: { type: "string" },
        texture: { type: "boolean", default: false },
        jobs: { type: "string", short: "j" },
        "no-cache": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        `引数が不正です: ${(err as Error).message}`,
        "segraph analyze <file.wav> [--out <dir>] [--suggest] [--samples-dir <dir>] [--init <out.se.json>] [--texture] [--jobs <N|auto>] [--no-cache] [--json]",
      ),
    );
    return 1;
  }

  const jobsParsed = parseJobsFlag(parsed.values.jobs ?? "auto");
  if (jobsParsed.error) {
    console.error(formatCliError("E_ARGS", "--jobs", jobsParsed.error));
    return 1;
  }

  if (parsed.positionals.length !== 1) {
    console.error(
      formatCliError("E_ARGS", "", "解析する WAV ファイルを 1 つ指定してください。", "segraph analyze ref.wav"),
    );
    return 1;
  }

  const wavPath = parsed.positionals[0]!;
  const loaded = loadWavFileDirect(wavPath);
  if (!loaded.ok) {
    console.error(formatCliError("E_AUDIO_FILE", wavPath, loaded.error, "16/24-bit PCM または 32-bit Float の .wav ファイルを指定する。"));
    return 1;
  }

  const audio = loaded.audio;
  const buf = { length: audio.length, left: audio.left, right: audio.right };
  const ch: 1 | 2 = audio.channels === 1 ? 1 : 2;
  const result = analyzeReferenceAudio(buf, audio.sampleRate, ch);
  const stem = basename(wavPath).replace(/\.wav$/i, "");
  let textureDna: TextureDna | undefined;
  let textureDnaJson: string | undefined;
  if (parsed.values.texture) {
    textureDna = extractTextureDna(buf, audio.sampleRate, stem);
    textureDnaJson = serializeTextureDna(textureDna);
  }

  let sheetPath: string | undefined;
  let texturePath: string | undefined;
  if (parsed.values.out !== undefined) {
    const outDir = resolve(parsed.values.out);
    try {
      mkdirSync(outDir, { recursive: true });
      const markers = result.transients
        .filter((t) => t.timeMs > 0)
        .slice(0, 8)
        .map((t) => ({ timeSec: t.timeMs / 1000, label: `T${Math.round(t.timeMs)}` }));
      const rgba = renderAudioSheetRgba(`${stem} (ref)`, buf, result.stats, markers);
      sheetPath = join(outDir, `${stem}.analyze.sheet.png`);
      writeFileSync(sheetPath, encodePng(rgba.width, rgba.height, rgba.data));
      writeFileSync(join(outDir, `${stem}.analyze.json`), `${JSON.stringify(result, null, 2)}\n`, "utf8");
      if (textureDnaJson !== undefined) {
        texturePath = join(outDir, `${stem}.texture.json`);
        writeFileSync(texturePath, `${textureDnaJson}\n`, "utf8");
      }
    } catch (err) {
      console.error(formatCliError("E_IO", outDir, `解析結果の書き出しに失敗しました: ${(err as Error).message}`));
      return 2;
    }
  }

  // --suggest: 音響的に最も近いサンプル集テンプレート上位 3 件を逆引き
  let suggestions: SampleSimilarityMatch[] | undefined;
  if (parsed.values.suggest) {
    const samplesDir = parsed.values["samples-dir"] ?? (existsSync("samples") ? "samples" : "");
    suggestions = samplesDir
      ? await findSimilarSamples(result.stats, result, samplesDir, jobsParsed.jobs, parsed.values["no-cache"], 3)
      : [];
  }

  // --init <out.se.json>: 解析結果から --strict 通過済みのスターターグラフを自動生成
  let generatedGraphPath: string | undefined;
  if (parsed.values.init !== undefined) {
    const targetPath = resolve(parsed.values.init);
    let starterText = generateStarterGraphFromReference(result, stem);
    const fixed = autoFixGraphText(starterText);
    if (!fixed.error && fixed.changed) {
      starterText = fixed.text;
    }
    try {
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, starterText, "utf8");
      generatedGraphPath = targetPath;
    } catch (err) {
      console.error(formatCliError("E_IO", targetPath, `スターターグラフの書き出しに失敗しました: ${(err as Error).message}`));
      return 2;
    }
  }

  if (parsed.values.json) {
    console.log(
      JSON.stringify(
        {
          ...result,
          ...(sheetPath ? { sheetPath } : {}),
          ...(texturePath ? { texturePath } : {}),
          ...(textureDna ? { textureDna, textureDnaJson } : {}),
          ...(suggestions ? { suggestions } : {}),
          ...(generatedGraphPath ? { generatedGraphPath } : {}),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  console.log(`analyzed ${wavPath} (${audio.sampleRate}Hz, ${audio.channels}ch, ${Math.round(audio.duration * 1000)}ms)`);
  if (sheetPath) console.log(`  sheet:   ${sheetPath}`);
  if (texturePath) console.log(`  texture: ${texturePath}`);
  if (generatedGraphPath) console.log(`  init:    ${generatedGraphPath}`);
  console.log("");
  console.log(formatStatsTable(result.stats));

  console.log("");
  console.log("上位共振ピーク（phys.modal / filter.biquad 再現の目安）:");
  if (result.resonantPeaks.length === 0) {
    console.log("  検出なし");
  } else {
    for (let i = 0; i < result.resonantPeaks.length; i++) {
      const pk = result.resonantPeaks[i]!;
      console.log(
        `  #${i + 1}  ${String(pk.freqHz.toFixed(1)).padStart(8, " ")} Hz  (${pk.note.padEnd(8, " ")})  rel ${pk.relDb.toFixed(1).padStart(6, " ")} dB  ratio ${pk.ratioToTop.toFixed(3)}x`,
      );
    }
  }

  console.log("");
  console.log("検出トランジェント発音時刻:");
  if (result.transients.length === 0) {
    console.log("  検出なし");
  } else {
    console.log(
      "  " + result.transients.map((t) => `${t.timeMs.toFixed(1)}ms (${t.peakDb.toFixed(1)}dB)`).join(", "),
    );
  }

  if (suggestions) {
    console.log("");
    console.log("類似サンプル候補（--suggest）:");
    if (suggestions.length === 0) {
      console.log("  候補サンプルが見つかりません（--samples-dir でサンプルフォルダを指定できます）");
    } else {
      suggestions.forEach((m, idx) => {
        console.log(`  #${idx + 1}  ${String(m.similarity).padStart(3)}%  ${m.file}  (${m.reasons.join(" / ")})`);
      });
      console.log(`  流用コマンド: segraph new my-se.se.json --from ${suggestions[0]!.file}`);
    }
  }

  if (textureDna && textureDnaJson) {
    const meanLow = textureDna.bandMean.slice(0, 6).reduce((a, b) => a + b, 0) / 6;
    const meanMid = textureDna.bandMean.slice(6, 15).reduce((a, b) => a + b, 0) / 9;
    const meanHigh = textureDna.bandMean.slice(15).reduce((a, b) => a + b, 0) / Math.max(1, textureDna.bandMean.length - 15);
    const meanKurt = textureDna.bandKurtosis.reduce((a, b) => a + b, 0) / Math.max(1, textureDna.bandKurtosis.length);
    console.log("");
    console.log("テクスチャ統計 DNA（--texture / spectral.texture ノード向け）:");
    console.log(
      `  ERB ${textureDna.bandCount} 帯域 / 正規化帯域平均 Low ${meanLow.toFixed(2)} / Mid ${meanMid.toFixed(2)} / High ${meanHigh.toFixed(2)} / 平均尖度 ${meanKurt.toFixed(2)}`,
    );
    console.log(`  DNA 文字列長: ${textureDnaJson.length} 文字${texturePath ? ` (${texturePath} に保存済)` : " (--out <dir> で JSON 保存可)"}`);
  }

  if (generatedGraphPath) {
    console.log("");
    console.log(`スターターグラフを生成しました: ${generatedGraphPath}`);
    console.log(`  確認: segraph render ${parsed.values.init} --strict`);
  }

  return 0;
}
