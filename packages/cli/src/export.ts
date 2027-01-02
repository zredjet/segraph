// エンジン別書き出しフォーマット（godot / web / howler / unity / unreal / raw）。
// Godot 4 AudioStreamRandomizer (.tres)、Howler.js、Unity Bank JSON、Unreal DataTable CSV、Web Audio マニフェストを生成する。

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type ExportFormat = "godot" | "web" | "howler" | "unity" | "unreal" | "wwise" | "fmod" | "raw";

export interface ExportSoundEntry {
  /** サウンド識別子（例: "slash-fire", "impact-metal-small"）。 */
  readonly id: string;
  /** カテゴリ（ui / combat / explosion / ambience / foley など）。 */
  readonly category: string;
  /** 出力ディレクトリからの相対音声パス一覧（バリエーション時は複数）。 */
  readonly files: readonly string[];
  /** ループ再生対象か。 */
  readonly loop: boolean;
  /** 秒数。 */
  readonly duration: number;
  /** 最終 LUFS。 */
  readonly lufs: number;
  /** 最終 True Peak (dBTP)。 */
  readonly truePeakDbtp: number;
  /** 合計ファイルサイズ（バイト）。 */
  readonly totalBytes: number;
  /** ループ開始/終了サンプル情報（任意）。 */
  readonly loopPoints?: { readonly startSample: number; readonly endSample: number };
  /** キューマーカー一覧（任意）。 */
  readonly markers?: readonly { readonly timeSec: number; readonly label: string }[];
  /** UCS 分類 ID（任意）。 */
  readonly ucsCatId?: string;
  /** 出力音声の SHA-256（ミドルウェア差分同期用・任意）。 */
  readonly contentSha256?: string;
  /** Godot 4 AudioStreamRandomizer リソース相対パス（生成時のみ）。 */
  godotResource?: string;
}

export interface ExportOptions {
  readonly format: ExportFormat;
  readonly outDir: string;
  /** Godot の `res://` プレフィックス（既定: "res://audio/se"）。 */
  readonly godotResPrefix?: string;
  /** Wwise のオブジェクトルートパス（既定: "\\Actor-Mixer Hierarchy\\Default Work Unit\\Segraph"）。 */
  readonly wwiseImportRoot?: string;
  /** FMOD のイベントルートパス（既定: "event:/Segraph"）。 */
  readonly fmodEventRoot?: string;
  /** outDir 内に書き出されたコード生成ファイルの相対パス（build の自動 prune 対象追跡用）。 */
  readonly codegenFile?: string;
}

export interface ExportSummary {
  readonly manifestPath: string;
  readonly extraFiles: string[];
}

function normalizeResPrefix(raw?: string): string {
  const base = (raw ?? "res://audio/se").replace(/\/+$/, "");
  return base.startsWith("res://") ? base : `res://${base.replace(/^\/+/, "")}`;
}

function godotStreamType(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".ogg")) return "AudioStreamOggVorbis";
  if (lower.endsWith(".mp3")) return "AudioStreamMP3";
  return "AudioStreamWAV";
}

/** Godot 4 AudioStreamRandomizer (.tres) を決定的に生成する。 */
export function buildGodotRandomizerTres(files: readonly string[], resPrefix: string, loop: boolean): string {
  const cleanPrefix = resPrefix.replace(/\/+$/, "");
  const loadSteps = files.length + 1;
  const lines: string[] = [`[gd_resource type="AudioStreamRandomizer" load_steps=${loadSteps} format=3]`, ""];
  files.forEach((rel, idx) => {
    const cleanRel = rel.replaceAll("\\", "/").replace(/^\/+/, "");
    const resPath = `${cleanPrefix}/${cleanRel}`;
    const streamType = godotStreamType(rel);
    lines.push(`[ext_resource type="${streamType}" path="${resPath}" id="${idx + 1}"]`);
  });
  lines.push("");
  lines.push("[resource]");
  lines.push(`random_pitch = ${loop ? "1.0" : "1.04"}`);
  lines.push(`random_volume_offset_db = ${loop ? "0.0" : "0.8"}`);
  lines.push(`streams_count = ${files.length}`);
  files.forEach((_, idx) => {
    lines.push(`stream_${idx}/stream = ExtResource("${idx + 1}")`);
    lines.push(`stream_${idx}/weight = 1.0`);
  });
  lines.push("");
  return lines.join("\n");
}

/** 複数コーデック同時出力時（ogg+wav 等）、Godot Randomizer 用に主コーデック 1 種へ絞る。 */
function primaryCodecFiles(files: readonly string[]): string[] {
  const oggs = files.filter((f) => f.toLowerCase().endsWith(".ogg"));
  if (oggs.length > 0) return oggs;
  const wavs = files.filter((f) => f.toLowerCase().endsWith(".wav"));
  if (wavs.length > 0) return wavs;
  const mp3s = files.filter((f) => f.toLowerCase().endsWith(".mp3"));
  if (mp3s.length > 0) return mp3s;
  return [...files];
}

export function writeEngineExports(entries: ExportSoundEntry[], options: ExportOptions): ExportSummary {
  mkdirSync(options.outDir, { recursive: true });
  const extraFiles: string[] = [];

  if (options.format === "godot") {
    const prefix = normalizeResPrefix(options.godotResPrefix);
    for (const entry of entries) {
      const streams = primaryCodecFiles(entry.files);
      if (streams.length >= 2) {
        const tresRel = `${entry.id}.tres`;
        const tresFull = join(options.outDir, tresRel);
        mkdirSync(dirname(tresFull), { recursive: true });
        writeFileSync(tresFull, buildGodotRandomizerTres(streams, prefix, entry.loop), "utf8");
        entry.godotResource = tresRel;
        extraFiles.push(tresFull);
      }
    }
    const manifestPath = join(options.outDir, "segraph-manifest.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          version: 1,
          format: "godot",
          godotResPrefix: prefix,
          ...(options.codegenFile ? { codegenFile: options.codegenFile } : {}),
          sounds: entries,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    return { manifestPath, extraFiles };
  }

  if (options.format === "howler") {
    const sounds: Record<string, { src: readonly string[]; loop: boolean; volume: number; category: string; duration: number }> = {};
    for (const entry of entries) {
      sounds[entry.id] = {
        src: entry.files,
        loop: entry.loop,
        volume: 1,
        category: entry.category,
        duration: entry.duration,
      };
    }
    const manifestPath = join(options.outDir, "howler-manifest.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          version: 1,
          format: "howler",
          ...(options.codegenFile ? { codegenFile: options.codegenFile } : {}),
          sounds,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    return { manifestPath, extraFiles };
  }

  if (options.format === "unity") {
    const clips = entries.map((e) => {
      const pool = primaryCodecFiles(e.files);
      return {
        id: e.id,
        category: e.category,
        resourcePaths: pool.map((f) => f.replace(/\.[^.]+$/, "")),
        files: pool,
        loop: e.loop,
        durationSec: e.duration,
        lufs: e.lufs,
        pitchMin: e.loop ? 1.0 : 0.96,
        pitchMax: e.loop ? 1.0 : 1.04,
        volumeScale: 1.0,
      };
    });
    const bankPath = join(options.outDir, "SeGraphAudioBank.asset.json");
    writeFileSync(bankPath, `${JSON.stringify({ version: 1, format: "unity", clips }, null, 2)}\n`, "utf8");
    extraFiles.push(bankPath);

    const manifestPath = join(options.outDir, "segraph-unity-manifest.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          version: 1,
          format: "unity",
          ...(options.codegenFile ? { codegenFile: options.codegenFile } : {}),
          sounds: entries,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    return { manifestPath, extraFiles };
  }

  if (options.format === "unreal") {
    const csvEscape = (v: string): string => `"${v.replaceAll('"', '""')}"`;
    const rows = [
      "---,SoundId,Category,PrimaryFile,Variations,bLooping,DurationSec,Lufs,TruePeakDbtp,TotalBytes",
      ...entries.map((e) => {
        const pool = primaryCodecFiles(e.files);
        const rowName = e.id.replace(/[^a-zA-Z0-9_]+/g, "_");
        return [
          rowName,
          csvEscape(e.id),
          csvEscape(e.category),
          csvEscape(pool[0] ?? ""),
          csvEscape(pool.join(";")),
          e.loop ? "True" : "False",
          e.duration.toFixed(3),
          e.lufs.toFixed(2),
          e.truePeakDbtp.toFixed(2),
          String(e.totalBytes),
        ].join(",");
      }),
    ];
    const csvPath = join(options.outDir, "segraph-unreal-datatable.csv");
    writeFileSync(csvPath, `${rows.join("\n")}\n`, "utf8");
    extraFiles.push(csvPath);

    const manifestPath = join(options.outDir, "segraph-unreal-manifest.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          version: 1,
          format: "unreal",
          dataTableCsv: "segraph-unreal-datatable.csv",
          ...(options.codegenFile ? { codegenFile: options.codegenFile } : {}),
          sounds: entries,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    return { manifestPath, extraFiles };
  }

  if (options.format === "wwise") {
    const cleanTsv = (s: string): string => s.replace(/[\t\r\n]+/g, " ").trim();
    const rootPath = cleanTsv(options.wwiseImportRoot ?? "\\Actor-Mixer Hierarchy\\Default Work Unit\\Segraph").replace(/\\+$/, "");
    const tsvLines: string[] = [
      "Audio File\tObject Path\tObject Type\tNotes\tIsLoopingEnabled",
    ];
    const waapiImports: Array<{
      audioFile: string;
      objectPath: string;
      notes: string;
      "@IsLoopingEnabled": boolean;
    }> = [];

    for (const entry of entries) {
      const pool = primaryCodecFiles(entry.files);
      const catClean = entry.category.replace(/[^a-zA-Z0-9_-]+/g, "_") || "SFX";
      const idClean = entry.id.replace(/[^a-zA-Z0-9_-]+/g, "_");
      const containerPath =
        pool.length > 1
          ? `${rootPath}\\<Virtual Folder>${catClean}\\<Random Sequence Container>${idClean}`
          : `${rootPath}\\<Virtual Folder>${catClean}`;

      pool.forEach((rel, idx) => {
        const safeRel = cleanTsv(rel);
        const stemName = pool.length > 1 ? `${idClean}_${String(idx + 1).padStart(2, "0")}` : idClean;
        const objPath = cleanTsv(`${containerPath}\\<Sound SFX>${stemName}`);
        const note = cleanTsv(`segraph:${entry.id}${entry.ucsCatId ? ` ucs:${entry.ucsCatId}` : ""}`);
        tsvLines.push(`${safeRel}\t${objPath}\tSound\t${note}\t${entry.loop ? "True" : "False"}`);
        waapiImports.push({
          audioFile: safeRel,
          objectPath: objPath,
          notes: note,
          "@IsLoopingEnabled": entry.loop,
        });
      });
    }

    const tsvPath = join(options.outDir, "wwise-import.tsv");
    writeFileSync(tsvPath, `${tsvLines.join("\n")}\n`, "utf8");
    extraFiles.push(tsvPath);

    const waapiPath = join(options.outDir, "wwise-waapi-import.json");
    writeFileSync(
      waapiPath,
      `${JSON.stringify(
        {
          version: 1,
          procedure: "ak.wwise.core.audio.import",
          args: {
            importOperation: "useExisting",
            default: {
              importLanguage: "SFX",
              originalsSubFolder: "segraph",
            },
            imports: waapiImports,
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    extraFiles.push(waapiPath);

    const manifestPath = join(options.outDir, "segraph-wwise-manifest.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          version: 1,
          format: "wwise",
          wwiseImportRoot: rootPath,
          tabDelimitedFile: "wwise-import.tsv",
          waapiImportFile: "wwise-waapi-import.json",
          ...(options.codegenFile ? { codegenFile: options.codegenFile } : {}),
          sounds: entries,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    return { manifestPath, extraFiles };
  }

  if (options.format === "fmod") {
    const rawRoot = (options.fmodEventRoot ?? "Segraph").replace(/^event:\//i, "").replace(/^\/+|\/+$/g, "");
    const eventRoot = rawRoot
      .split("/")
      .map((seg) => seg.replace(/[^a-zA-Z0-9_-]+/g, "_"))
      .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..")
      .join("/") || "Segraph";
    const safeJsLiteral = (v: unknown): string =>
      JSON.stringify(v, null, 2)
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029")
        .replace(/<\/script/gi, "<\\/script");

    const fmodEntries = entries.map((e) => ({
      id: e.id.replace(/[^a-zA-Z0-9._-]+/g, "_"),
      category: e.category.replace(/[^a-zA-Z0-9_-]+/g, "_") || "SFX",
      files: primaryCodecFiles(e.files),
      loop: e.loop,
      duration: e.duration,
      lufs: e.lufs,
      ...(e.ucsCatId ? { ucsCatId: e.ucsCatId } : {}),
    }));

    const scriptLines = [
      "// Generated by segraph — FMOD Studio Scripting API safe sync script (preserves manual bus/spatial/event routing).",
      "// Place in your FMOD Studio project's Scripts/ folder or run via FMOD Studio Console.",
      `var SEGRAPH_ENTRIES = ${safeJsLiteral(fmodEntries)};`,
      `var SEGRAPH_EVENT_ROOT = ${safeJsLiteral(eventRoot)};`,
      "function segraphEnsureEventFolder(folderPath) {",
      "  var parts = folderPath.split('/').filter(function(p) { return p.length > 0; });",
      "  var parent = studio.project.workspace.masterEventFolder;",
      "  var curPath = 'event:';",
      "  for (var i = 0; i < parts.length; i++) {",
      "    curPath += '/' + parts[i];",
      "    var existing = studio.project.lookup(curPath);",
      "    if (!existing) {",
      "      existing = studio.project.create('EventFolder');",
      "      existing.name = parts[i];",
      "      existing.folder = parent;",
      "    }",
      "    parent = existing;",
      "  }",
      "  return parent;",
      "}",
      "function segraphSyncAssets(audioRootDir) {",
      "  var created = 0; var updated = 0; var preserved = 0;",
      "  for (var i = 0; i < SEGRAPH_ENTRIES.length; i++) {",
      "    var entry = SEGRAPH_ENTRIES[i];",
      "    var folderPath = SEGRAPH_EVENT_ROOT + '/' + entry.category;",
      "    var eventPath = 'event:/' + folderPath + '/' + entry.id;",
      "    var ev = studio.project.lookup(eventPath);",
      "    var isNew = false;",
      "    if (!ev) {",
      "      var folder = segraphEnsureEventFolder(folderPath);",
      "      ev = studio.project.create('Event');",
      "      ev.name = entry.id;",
      "      ev.folder = folder;",
      "      isNew = true;",
      "      created++;",
      "    } else {",
      "      // Preserve manual bus routing, spatializer, and mixer adjustments on existing events",
      "      preserved++;",
      "    }",
      "    var importedAssets = [];",
      "    for (var j = 0; j < entry.files.length; j++) {",
      "      var fullPath = audioRootDir + '/' + entry.files[j];",
      "      var asset = studio.project.importAudioFile(fullPath);",
      "      if (asset) importedAssets.push(asset);",
      "      updated++;",
      "    }",
      "    if (isNew && importedAssets.length > 0 && typeof ev.addGroupTrack === 'function') {",
      "      var track = ev.addGroupTrack('Audio 1');",
      "      if (importedAssets.length === 1) {",
      "        var single = track.addSound(ev.timeline, 'SingleSound', 0, Math.max(0.1, entry.duration || 0.5));",
      "        single.audioFile = importedAssets[0];",
      "        if (entry.loop) single.looping = true;",
      "      } else {",
      "        var multi = track.addSound(ev.timeline, 'MultiSound', 0, Math.max(0.1, entry.duration || 0.5));",
      "        if (entry.loop) multi.looping = true;",
      "        for (var k = 0; k < importedAssets.length; k++) {",
      "          var sub = studio.project.create('SingleSound');",
      "          sub.audioFile = importedAssets[k];",
      "          multi.relationships.sounds.add(sub);",
      "        }",
      "      }",
      "    }",
      "  }",
      "  console.log('[segraph] FMOD sync complete: created=' + created + ', importedFiles=' + updated + ', preservedEvents=' + preserved);",
      "}",
      "if (typeof studio !== 'undefined' && studio.menu) {",
      "  studio.menu.addMenuItem({",
      "    name: 'segraph\\\\Sync Exported Assets',",
      "    execute: function() { segraphSyncAssets(studio.project.filePath.replace(/[^/\\\\]+$/, '') + 'Assets/segraph'); }",
      "  });",
      "}",
      "",
    ];
    const scriptPath = join(options.outDir, "segraph-fmod-sync.js");
    writeFileSync(scriptPath, scriptLines.join("\n"), "utf8");
    extraFiles.push(scriptPath);

    const manifestPath = join(options.outDir, "segraph-fmod-manifest.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          version: 1,
          format: "fmod",
          fmodEventRoot: eventRoot,
          syncScriptFile: "segraph-fmod-sync.js",
          ...(options.codegenFile ? { codegenFile: options.codegenFile } : {}),
          sounds: entries,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    return { manifestPath, extraFiles };
  }

  // web / raw
  const manifestPath = join(options.outDir, "segraph-manifest.json");
  writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        version: 1,
        format: options.format,
        ...(options.codegenFile ? { codegenFile: options.codegenFile } : {}),
        sounds: entries,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return { manifestPath, extraFiles };
}
