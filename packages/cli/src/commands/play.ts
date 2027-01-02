// segraph play <file|dir>... [--variant <name>]... [--all-variants] [--set k=v]... [--node <id>] [--loop] [--repeat <N>] [--variations <N>] [--ab <before>] [--dry-run] [--json]
// SPEC 15 章「OS ネイティブ簡易再生コマンド」：外部依存ゼロで macOS(afplay) / Linux(paplay/aplay) / Windows(PowerShell) から即座に試聴する。

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import {
  DspRenderError,
  analyzeAudio,
  applyVariationPitch,
  createStereoBuffer,
  decodeWav,
  encodeWav,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  renderGraph,
  validateText,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { buildVariationPlans, parseVariantFlags, resolveVariantsForGraph } from "../variants";
import { collectGraphFiles, stemOf } from "./render";

export interface NativePlayerCommand {
  readonly bin: string;
  readonly args: readonly string[];
}

export function resolveNativePlayer(wavPath: string, platform: NodeJS.Platform = process.platform): NativePlayerCommand {
  if (platform === "darwin") {
    return { bin: "afplay", args: [wavPath] };
  }
  if (platform === "win32") {
    const escaped = wavPath.replace(/'/g, "''");
    return {
      bin: "powershell",
      args: ["-NoProfile", "-Command", `(New-Object Media.SoundPlayer '${escaped}').PlaySync()`],
    };
  }
  // Linux 等: paplay が使えれば優先、なければ aplay
  const hasPaplay = spawnSync("which", ["paplay"], { encoding: "utf8" }).status === 0;
  return hasPaplay ? { bin: "paplay", args: [wavPath] } : { bin: "aplay", args: ["-q", wavPath] };
}

function concatRepeatBuffer(buf: StereoBuffer, times: number): StereoBuffer {
  if (times <= 1) return buf;
  const out = createStereoBuffer(buf.length * times);
  for (let r = 0; r < times; r++) {
    out.left.set(buf.left, r * buf.length);
    out.right.set(buf.right, r * buf.length);
  }
  return out;
}

function renderToStereo(
  filePath: string,
  overrides: Record<string, string>,
  targetNode: string | undefined,
  durationOverride?: number,
): { buffer: StereoBuffer; stereoBeforeMono: StereoBuffer; sampleRate: number; duration: number; loop: boolean; channels: 1 | 2; label: string; tonalGraph?: boolean; error?: string } {
  if (filePath.toLowerCase().endsWith(".wav")) {
    const bytes = new Uint8Array(readFileSync(filePath));
    const dec = decodeWav(bytes);
    if (!dec.ok) {
      return {
        buffer: createStereoBuffer(1),
        stereoBeforeMono: createStereoBuffer(1),
        sampleRate: 48000,
        duration: 0,
        loop: false,
        channels: 2,
        label: basename(filePath),
        error: dec.error,
      };
    }
    const buf = createStereoBuffer(dec.audio.length);
    buf.left.set(dec.audio.left);
    buf.right.set(dec.audio.right);
    return {
      buffer: buf,
      stereoBeforeMono: buf,
      sampleRate: dec.audio.sampleRate,
      duration: dec.audio.length / dec.audio.sampleRate,
      loop: false,
      channels: dec.audio.channels === 1 ? 1 : 2,
      label: basename(filePath),
    };
  }

  const text = readFileSync(filePath, "utf8");
  const audioLoader = createFsAudioLoader(filePath);
  const partLoader = createFsPartLoader(filePath);
  const motionLoader = createFsMotionLoader(filePath);
  const compiled = validateText(text, {
    audioLoader,
    partLoader,
    motionLoader,
    overrides,
    ...(durationOverride !== undefined ? { durationOverride } : {}),
    skipParamRangeCheck: true,
    skipVariantCheck: true,
  });
  const errors = compiled.issues.filter((i) => i.severity === "error");
  if (errors.length > 0 || !compiled.graph) {
    return {
      buffer: createStereoBuffer(1),
      stereoBeforeMono: createStereoBuffer(1),
      sampleRate: 48000,
      duration: 0,
      loop: false,
      channels: 2,
      label: stemOf(filePath),
      error: errors.map((e) => formatIssue(e)).join("\n"),
    };
  }
  const graph = compiled.graph;
  const rendered = renderGraph(graph, { audioLoader, ...(targetNode ? { targetNodeId: targetNode } : {}) });
  return {
    buffer: rendered.buffer,
    stereoBeforeMono: rendered.stereoBeforeMono,
    sampleRate: graph.audio.sampleRate,
    duration: graph.audio.duration,
    loop: graph.audio.loop,
    channels: graph.audio.channels,
    label: stemOf(filePath),
    tonalGraph: hasActiveNoteSequencer(graph, targetNode),
  };
}

export function runPlay(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        set: { type: "string", multiple: true, default: [] },
        variant: { type: "string", multiple: true, default: [] },
        "all-variants": { type: "boolean", default: false },
        node: { type: "string" },
        loop: { type: "boolean", default: false },
        repeat: { type: "string" },
        variations: { type: "string" },
        "pitch-jitter": { type: "string" },
        ab: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "play",
        `引数が不正です: ${(err as Error).message}`,
        "segraph play <file|dir>... [--variant <name>] [--all-variants] [--set k=v] [--node <id>] [--loop] [--repeat 3] [--variations 4] [--ab before.wav] [--dry-run]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(
      formatCliError("E_ARGS", "play", "再生するグラフファイル（*.se.json）または WAV ファイルを指定してください。", "segraph play samples/combat-sword-clash-parry.se.json"),
    );
    return 1;
  }

  const parsedVariants = parseVariantFlags(parsed.values.variant);
  if (parsedVariants.error) {
    console.error(formatCliError("E_ARGS", "--variant", parsedVariants.error));
    return 1;
  }
  const allGraphVariants = parsed.values["all-variants"];

  const overrides: Record<string, string> = {};
  for (const raw of parsed.values.set) {
    const eq = raw.indexOf("=");
    if (eq <= 0) {
      console.error(formatCliError("E_ARGS", "--set", `--set の形式が不正です（"${raw}"）。`, "--set pitch=880 のように 名前=値 で書く。"));
      return 1;
    }
    overrides[raw.slice(0, eq)] = raw.slice(eq + 1);
  }

  let repeatCount = parsed.values.loop ? 3 : 1;
  if (parsed.values.repeat !== undefined) {
    const r = Number(parsed.values.repeat);
    if (!Number.isInteger(r) || r < 1 || r > 16) {
      console.error(formatCliError("E_ARGS", "--repeat", "--repeat は 1〜16 の整数で指定します。"));
      return 1;
    }
    repeatCount = r;
  }

  let variationCount = 1;
  if (parsed.values.variations !== undefined) {
    const v = Number(parsed.values.variations);
    if (!Number.isInteger(v) || v < 1 || v > 16) {
      console.error(formatCliError("E_ARGS", "--variations", "--variations は 1〜16 の整数で指定します。"));
      return 1;
    }
    variationCount = v;
  }

  const pitchJitter = parsed.values["pitch-jitter"] !== undefined ? Number(parsed.values["pitch-jitter"]) : 0.45;
  if (!Number.isFinite(pitchJitter) || pitchJitter < 0 || pitchJitter > 6) {
    console.error(formatCliError("E_ARGS", "--pitch-jitter", "--pitch-jitter は 0〜6 の数値（半音）で指定します。"));
    return 1;
  }

  const targetFiles: string[] = [];
  for (const pos of parsed.positionals) {
    if (pos.toLowerCase().endsWith(".wav")) {
      targetFiles.push(pos);
    } else {
      const col = collectGraphFiles([pos]);
      if (col.error) {
        console.error(col.error);
        return 1;
      }
      targetFiles.push(...col.files);
    }
  }

  const dryRun = parsed.values["dry-run"];
  const asJson = parsed.values.json;
  const abFile = parsed.values.ab;
  const targetNode = parsed.values.node;
  const tmpDir = mkdtempSync(join(tmpdir(), "segraph-play-"));

  const items: Array<{
    file: string;
    variant?: string;
    label: string;
    durationSec: number;
    lufs: number;
    score: number;
    grade: string;
    player: string;
  }> = [];

  try {
    const playOne = (wavPath: string, caption: string): boolean => {
      const cmd = resolveNativePlayer(wavPath);
      if (dryRun) return true;
      if (!asJson) process.stdout.write(`▶ ${caption} ... `);
      const res = spawnSync(cmd.bin, [...cmd.args], { stdio: "inherit" });
      if (res.error || res.status !== 0) {
        if (!asJson) console.log("FAILED");
        console.error(
          formatCliError(
            "E_PLAY",
            cmd.bin,
            `オーディオ再生コマンド "${cmd.bin}" の実行に失敗しました（${res.error?.message ?? `exit ${res.status}`}）。`,
            "macOS は afplay、Linux は paplay / aplay が利用可能か確認する。",
          ),
        );
        return false;
      }
      if (!asJson) console.log("done");
      return true;
    };

    if (abFile) {
      const refRes = renderToStereo(abFile, {}, undefined);
      if (refRes.error) {
        console.error(refRes.error);
        return 1;
      }
      const refBuf = concatRepeatBuffer(refRes.buffer, repeatCount);
      const refWav = join(tmpDir, "ab-before.wav");
      writeFileSync(refWav, encodeWav(refBuf, refRes.sampleRate, refRes.channels, 16));
      const refStats = analyzeAudio(
        refRes.buffer,
        refRes.stereoBeforeMono,
        {
          duration: refRes.duration,
          sampleRate: refRes.sampleRate,
          channels: refRes.channels,
          loop: refRes.loop,
          numSamples: refRes.buffer.length,
        },
        { tonalGraph: refRes.tonalGraph },
      );
      const refScore = evaluateAudioScore(refStats);
      const player = resolveNativePlayer(refWav).bin;
      items.push({
        file: abFile,
        label: `[A: Before] ${refRes.label}`,
        durationSec: refBuf.length / refRes.sampleRate,
        lufs: refStats.summary.lufs,
        score: refScore.score,
        grade: refScore.grade,
        player,
      });
      if (!playOne(refWav, `[A: Before] ${refRes.label} (LUFS ${refStats.summary.lufs.toFixed(1)}, Score ${refScore.score} ${refScore.grade})`)) {
        return 1;
      }
    }

    let idx = 0;
    for (const filePath of targetFiles) {
      const isWav = filePath.toLowerCase().endsWith(".wav");
      let variantItems: Array<{ name: string | null; overrides: Readonly<Record<string, string>>; durationOverride?: number }> = [
        { name: null, overrides },
      ];
      let baseGraph = null;
      if (!isWav) {
        const baseText = readFileSync(filePath, "utf8");
        const baseComp = validateText(baseText, {
          audioLoader: createFsAudioLoader(filePath),
          partLoader: createFsPartLoader(filePath),
          motionLoader: createFsMotionLoader(filePath),
          overrides,
          skipParamRangeCheck: true,
          skipVariantCheck: true,
        });
        const baseErrs = baseComp.issues.filter((i) => i.severity === "error");
        if (baseErrs.length > 0 || !baseComp.graph) {
          console.error(baseErrs.map((e) => formatIssue(e)).join("\n"));
          return 1;
        }
        baseGraph = baseComp.graph;
        const resolvedVars = resolveVariantsForGraph(
          baseGraph,
          overrides,
          parsedVariants.variants,
          allGraphVariants,
        );
        if (resolvedVars.error) {
          console.error(formatCliError("E_ARGS", "--variant", resolvedVars.error));
          return 1;
        }
        variantItems = resolvedVars.items;
      }

      for (const vItem of variantItems) {
        const plans: Array<{ index: number; suffix: string; overrides: Readonly<Record<string, string>>; pitchJitterSt: number }> =
          variationCount > 1 && baseGraph
            ? buildVariationPlans(baseGraph, vItem.overrides, variationCount, pitchJitter)
            : [{ index: 0, suffix: "", overrides: vItem.overrides, pitchJitterSt: 0 }];

        for (const plan of plans) {
          const effOverrides: Record<string, string> = { ...plan.overrides };
          let res;
          try {
            res = renderToStereo(filePath, effOverrides, targetNode, vItem.durationOverride);
          } catch (err) {
            if (err instanceof DspRenderError) {
              console.error(formatCliError(err.code, err.nodeId, err.message, err.hint));
              return 1;
            }
            throw err;
          }
          if (res.error) {
            console.error(res.error);
            return 1;
          }

          let buf = res.buffer;
          let stereo = res.stereoBeforeMono;
          if (plan.pitchJitterSt !== 0) {
            buf = applyVariationPitch(buf, plan.pitchJitterSt, res.loop);
            stereo = applyVariationPitch(stereo, plan.pitchJitterSt, res.loop);
          }
          const stats = analyzeAudio(
            buf,
            stereo,
            {
              duration: res.duration,
              sampleRate: res.sampleRate,
              channels: res.channels,
              loop: res.loop,
              numSamples: buf.length,
            },
            { intermediateNode: targetNode !== undefined, tonalGraph: res.tonalGraph },
          );
          const sc = evaluateAudioScore(stats);
          const playBuf = concatRepeatBuffer(buf, repeatCount);
          const wavPath = join(tmpDir, `play-${idx++}.wav`);
          writeFileSync(wavPath, encodeWav(playBuf, res.sampleRate, res.channels, 16));
          const varTag = vItem.name ? ` [${vItem.name}]` : "";
          const tag = `${abFile ? "[B: After] " : ""}${res.label}${varTag}${plan.suffix}${targetNode ? ` (node:${targetNode})` : ""}${repeatCount > 1 ? ` x${repeatCount}` : ""}`;
          const player = resolveNativePlayer(wavPath).bin;
          items.push({
            file: filePath,
            ...(vItem.name ? { variant: vItem.name } : {}),
            label: tag,
            durationSec: playBuf.length / res.sampleRate,
            lufs: stats.summary.lufs,
            score: sc.score,
            grade: sc.grade,
            player,
          });
          if (!playOne(wavPath, `${tag} (${(playBuf.length / res.sampleRate).toFixed(2)}s | LUFS ${stats.summary.lufs.toFixed(1)} | Score ${sc.score} ${sc.grade})`)) {
            return 1;
          }
        }
      }
    }

    if (asJson) {
      console.log(JSON.stringify({ ok: true, dryRun, count: items.length, items }, null, 2));
    }
    return 0;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
