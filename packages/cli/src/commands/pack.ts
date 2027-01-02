// segraph pack <file|dir>... --out <dir> [--name <sprite>] [--codec wav|ogg|mp3|all]
//   [--gap <ms>] [--normalize <lufs>] [--codegen ts|gd] [--strict]
// 複数 SE を 1 本の Audio Sprite 音声＋Howler.js 互換スプライト定義 JSON へ統合書き出しする（Phase 4）。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  createStereoBuffer,
  hasActiveNoteSequencer,
  normalizeLoudness,
  renderGraph,
  resampleStereo,
  validateText,
  type AudioSpec,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import {
  inferCodegenTargetFromPath,
  validateCodegenOutMismatch,
  writeCodegenCatalog,
  type CodegenTarget,
} from "../codegen";
import { encodeWithCodec, type AudioCodec } from "../encode";
import type { ExportSoundEntry } from "../export";
import { formatCliError, formatIssue } from "../format";
import { collectGraphFiles, inferCategory, normalizeNegativeOptionArgs, stemOf } from "./render";

export interface AudioSpriteManifest {
  readonly version: 1;
  readonly name: string;
  readonly sampleRate: number;
  readonly channels: 2;
  readonly gapMs: number;
  readonly totalDurationMs: number;
  readonly src: readonly string[];
  /** Howler.js 互換形式: [offsetMs, durationMs, loop] */
  readonly sprite: Readonly<Record<string, readonly [number, number, boolean]>>;
  readonly meta: Readonly<
    Record<
      string,
      {
        readonly offsetMs: number;
        readonly durationMs: number;
        readonly loop: boolean;
        readonly category: string;
        readonly lufs: number;
      }
    >
  >;
}

export async function runPack(argv: string[]): Promise<number> {
  const normalizedArgv = normalizeNegativeOptionArgs(argv, ["--normalize"]);
  let parsed;
  try {
    parsed = parseArgs({
      args: normalizedArgv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        name: { type: "string", default: "se-sprite" },
        codec: { type: "string", default: "ogg" },
        gap: { type: "string", default: "50" },
        normalize: { type: "string" },
        codegen: { type: "string" },
        "codegen-out": { type: "string" },
        strict: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "pack",
        `引数が不正です: ${(err as Error).message}`,
        "segraph pack <file|dir>... --out <dir> [--name se-sprite] [--codec wav|ogg|mp3|all] [--gap 50] [--normalize -14] [--strict]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(formatCliError("E_ARGS", "pack", "統合するグラフファイルまたはフォルダを指定してください。", "segraph pack samples/ --out out/sprite"));
    return 1;
  }

  const collected = collectGraphFiles(parsed.positionals);
  if (collected.error) {
    console.error(collected.error);
    return 1;
  }

  const gapMs = Number(parsed.values.gap);
  if (!Number.isFinite(gapMs) || gapMs < 0 || gapMs > 2000) {
    console.error(formatCliError("E_ARGS", "--gap", `--gap は 0〜2000 の数値（ms）で指定します（実際: "${parsed.values.gap}"）。`));
    return 1;
  }

  let normalizeTargetLufs: number | undefined;
  if (parsed.values.normalize !== undefined) {
    const v = Number(parsed.values.normalize);
    if (!Number.isFinite(v) || v < -40 || v > -3) {
      console.error(formatCliError("E_ARGS", "--normalize", `--normalize は -40〜-3 の数値（LUFS）で指定します。`));
      return 1;
    }
    normalizeTargetLufs = v;
  }

  const codecArg = parsed.values.codec.toLowerCase();
  const codecs: AudioCodec[] =
    codecArg === "all"
      ? ["ogg", "mp3", "wav"]
      : codecArg === "wav" || codecArg === "ogg" || codecArg === "mp3"
        ? [codecArg]
        : [];
  if (codecs.length === 0) {
    console.error(formatCliError("E_ARGS", "--codec", `未知の --codec "${parsed.values.codec}" です。使える値: wav, ogg, mp3, all。`));
    return 1;
  }

  const codegenOutArg = parsed.values["codegen-out"];
  if (codegenOutArg !== undefined && codegenOutArg.trim().length === 0) {
    console.error(formatCliError("E_ARGS", "--codegen-out", "--codegen-out には空でないファイルまたはフォルダのパスを指定してください。"));
    return 1;
  }
  let codegenArg = parsed.values.codegen?.toLowerCase();
  if (codegenArg !== undefined && codegenArg !== "ts" && codegenArg !== "gd" && codegenArg !== "cs") {
    console.error(formatCliError("E_ARGS", "--codegen", `未知の --codegen "${parsed.values.codegen}" です。使える値: ts, gd, cs。`));
    return 1;
  }
  if (codegenArg === undefined && codegenOutArg !== undefined) {
    codegenArg = inferCodegenTargetFromPath(codegenOutArg);
    if (!codegenArg) {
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
  if (codegenArg !== undefined && codegenOutArg !== undefined) {
    const mismatch = validateCodegenOutMismatch(codegenArg as CodegenTarget, codegenOutArg);
    if (mismatch) {
      console.error(formatCliError("E_ARGS", "--codegen-out", mismatch));
      return 1;
    }
  }

  const spriteName = parsed.values.name;
  const outDir = resolve(parsed.values.out ?? join("out", spriteName));
  const strict = parsed.values.strict;
  const targetSampleRate = 48000;
  const gapSamples = Math.round((gapMs / 1000) * targetSampleRate);

  interface Clip {
    readonly id: string;
    readonly buffer: StereoBuffer;
    readonly loop: boolean;
    readonly durationMs: number;
    readonly lufs: number;
    readonly category: string;
  }

  const clips: Clip[] = [];
  for (const filePath of collected.files) {
    const id = stemOf(filePath);
    const text = readFileSync(filePath, "utf8");
    const audioLoader = createFsAudioLoader(filePath);
    const partLoader = createFsPartLoader(filePath);
    const motionLoader = createFsMotionLoader(filePath);
    const compiled = validateText(text, { audioLoader, partLoader, motionLoader });
    const errors = compiled.issues.filter((i) => i.severity === "error");
    if (errors.length > 0 || !compiled.graph) {
      for (const e of errors) console.error(formatIssue(e));
      return 1;
    }
    const graph = compiled.graph;
    const rendered = renderGraph(graph, { audioLoader, renderMode: "export" });
    let buf = rendered.buffer;
    if (normalizeTargetLufs !== undefined) {
      buf = normalizeLoudness(buf, graph.audio, normalizeTargetLufs).buffer;
    }
    const stats = analyzeAudio(buf, buf, graph.audio, {
      tonalGraph: hasActiveNoteSequencer(graph),
    });
    if (strict && stats.warnings.length > 0) {
      console.error(formatCliError("E_STRICT", filePath, `${id} に音響警告が ${stats.warnings.length} 件あります（${stats.warnings.map((w) => w.code).join(", ")}）。`));
      return 1;
    }
    if (graph.audio.sampleRate !== targetSampleRate) {
      buf = resampleStereo(
        {
          sampleRate: graph.audio.sampleRate,
          channels: graph.audio.channels,
          length: buf.length,
          duration: graph.audio.duration,
          left: buf.left,
          right: buf.right,
        },
        targetSampleRate,
      );
    }
    clips.push({
      id,
      buffer: buf,
      loop: graph.audio.loop,
      durationMs: Math.round((buf.length / targetSampleRate) * 1000),
      lufs: stats.summary.lufs,
      category: inferCategory(id, graph.audio.loop),
    });
  }

  clips.sort((a, b) => a.id.localeCompare(b.id));

  let totalSamples = 0;
  for (let i = 0; i < clips.length; i++) {
    totalSamples += clips[i]!.buffer.length;
    if (i < clips.length - 1) totalSamples += gapSamples;
  }
  const combined = createStereoBuffer(Math.max(1, totalSamples));
  const sprite: Record<string, readonly [number, number, boolean]> = {};
  const meta: Record<string, { offsetMs: number; durationMs: number; loop: boolean; category: string; lufs: number }> = {};

  let cursor = 0;
  for (const clip of clips) {
    const offsetMs = Math.round((cursor / targetSampleRate) * 1000);
    combined.left.set(clip.buffer.left, cursor);
    combined.right.set(clip.buffer.right, cursor);
    sprite[clip.id] = [offsetMs, clip.durationMs, clip.loop];
    meta[clip.id] = {
      offsetMs,
      durationMs: clip.durationMs,
      loop: clip.loop,
      category: clip.category,
      lufs: clip.lufs,
    };
    cursor += clip.buffer.length + gapSamples;
  }

  mkdirSync(outDir, { recursive: true });
  const spriteAudio: AudioSpec = {
    duration: totalSamples / targetSampleRate,
    sampleRate: targetSampleRate,
    channels: 2,
    loop: false,
    numSamples: totalSamples,
  };

  const srcFiles: string[] = [];
  let totalBytes = 0;
  for (const codec of codecs) {
    const enc = await encodeWithCodec(combined, spriteAudio, codec);
    const rel = `${spriteName}${enc.ext}`;
    const full = join(outDir, rel);
    writeFileSync(full, enc.bytes);
    srcFiles.push(rel);
    totalBytes += enc.bytes.length;
    console.log(`  out: ${full} (${(enc.bytes.length / 1024).toFixed(1)} KB)`);
  }

  const manifest: AudioSpriteManifest = {
    version: 1,
    name: spriteName,
    sampleRate: targetSampleRate,
    channels: 2,
    gapMs,
    totalDurationMs: Math.round((totalSamples / targetSampleRate) * 1000),
    src: srcFiles,
    sprite,
    meta,
  };
  const manifestPath = join(outDir, `${spriteName}.sprite.json`);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`packed ${clips.length} SEs -> ${manifestPath} (${(totalBytes / 1024).toFixed(1)} KB, ${manifest.totalDurationMs}ms)`);

  if (codegenArg) {
    const entries: ExportSoundEntry[] = clips.map((c) => ({
      id: c.id,
      category: c.category,
      files: srcFiles,
      loop: c.loop,
      duration: c.durationMs / 1000,
      lufs: c.lufs,
      truePeakDbtp: -1.0,
      totalBytes,
    }));
    const codePath = writeCodegenCatalog(entries, codegenArg as CodegenTarget, outDir, {
      ...(codegenOutArg !== undefined ? { codegenOut: codegenOutArg } : {}),
    });
    console.log(`codegen (${codegenArg}): ${codePath}`);
  }
  return 0;
}
