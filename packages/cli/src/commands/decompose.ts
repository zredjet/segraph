// segraph decompose <wav...> [--ref-tap <tap.wav>] [--strokes --length-mm <mm> --speed-prior constant|energy_proportional]
//                            [--swap-check <graph.se.json>] [--init <out.se.json>] [--out <dir>] [--json]

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeReciprocalStrokes,
  buildDecomposedStarterGraph,
  decodeWav,
  decomposeFoleyRecordings,
  encodeWav,
  renderGraph,
  resampleBufferToRate,
  runComponentSwapCheck,
  validateText,
  type StereoBuffer,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { MAX_JSON_BYTES, MAX_WAV_BYTES, readBoundedBytes, readBoundedUtf8 } from "../boundedFile";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";

function toPosixRel(fromDir: string, targetFile: string): string {
  return relative(fromDir, targetFile).split("\\").join("/");
}

function loadBoundedWav(
  filePath: string,
): { readonly ok: true; readonly buffer: StereoBuffer; readonly sampleRate: number } | { readonly ok: false; readonly error: string } {
  const read = readBoundedBytes(filePath, { maxBytes: MAX_WAV_BYTES, rejectSymlinks: true });
  if (!read.ok) return read;
  const dec = decodeWav(read.data);
  if (!dec.ok) return { ok: false, error: `${filePath}: ${dec.error}` };
  return {
    ok: true,
    buffer: { left: dec.audio.left, right: dec.audio.right, length: dec.audio.length },
    sampleRate: dec.audio.sampleRate,
  };
}

export function runDecompose(argv: string[]): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "ref-tap": { type: "string" },
        strokes: { type: "boolean", default: false },
        "length-mm": { type: "string" },
        "speed-prior": { type: "string" },
        "swap-check": { type: "string" },
        init: { type: "string" },
        out: { type: "string", short: "o" },
        "max-modes": { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "decompose", `decompose の引数が不正です: ${err instanceof Error ? err.message : String(err)}`));
    return 1;
  }

  if (parsed.values.help || parsed.positionals.length === 0) {
    console.log(`使い方:
  segraph decompose <wav...> [--ref-tap <tap.wav>] [--init <out.se.json>] [--out <dir>] [--json]
  segraph decompose <scrape.wav> --strokes [--length-mm 300] [--speed-prior constant|energy_proportional] [--json]
  segraph decompose <real.wav> --swap-check <graph.se.json> [--out <dir>] [--json]`);
    return parsed.values.help ? 0 : 1;
  }

  const jsonMode = Boolean(parsed.values.json);
  const wavPaths = parsed.positionals.map((p) => resolve(p));

  // モード A: 往復録音による表面＆速度同時推定 (--strokes)
  if (parsed.values.strokes) {
    const loaded = loadBoundedWav(wavPaths[0]!);
    if (!loaded.ok) {
      console.error(formatCliError("E_AUDIO_FILE", wavPaths[0]!, loaded.error));
      return 1;
    }
    let lenMm = 300;
    if (parsed.values["length-mm"] !== undefined) {
      lenMm = Number(parsed.values["length-mm"]);
      if (!Number.isFinite(lenMm) || lenMm < 10 || lenMm > 5000) {
        console.error(formatCliError("E_ARGS", "--length-mm", "--length-mm は 10〜5000 の有限数値で指定してください。"));
        return 1;
      }
    }
    const priorRaw = parsed.values["speed-prior"] ?? "constant";
    if (priorRaw !== "constant" && priorRaw !== "energy_proportional") {
      console.error(formatCliError("E_ARGS", "--speed-prior", '--speed-prior は "constant" または "energy_proportional" を指定してください。'));
      return 1;
    }
    const res = analyzeReciprocalStrokes(loaded.buffer, loaded.sampleRate, {
      lengthMm: lenMm,
      speedPrior: priorRaw,
    });
    if (!res.ok) {
      console.error(formatCliError("E_DECOMPOSE", wavPaths[0]!, res.error));
      return 1;
    }
    if (jsonMode) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`往復表面・速度推定 (${basename(wavPaths[0]!)})`);
      console.log(`  検出ストローク数: ${res.strokeCount} / 信頼度: ${res.confidence} / 粗さ推定: ${res.roughnessEstimate}`);
      console.log(`  位置固定ディフェクト (${res.defectsMm.length} 点): ${res.defectsSpec || "(なし)"}`);
      console.log(`  ${res.ambiguityNote}`);
    }
    return 0;
  }

  // モード B: 要素交換ブラインド診断 (--swap-check <graph.se.json>)
  if (typeof parsed.values["swap-check"] === "string") {
    const realLoaded = loadBoundedWav(wavPaths[0]!);
    if (!realLoaded.ok) {
      console.error(formatCliError("E_AUDIO_FILE", wavPaths[0]!, realLoaded.error));
      return 1;
    }
    const graphPath = resolve(parsed.values["swap-check"]);
    const graphRead = readBoundedUtf8(graphPath, { maxBytes: MAX_JSON_BYTES, rejectSymlinks: true });
    if (!graphRead.ok) {
      console.error(formatCliError("E_FILE", graphPath, graphRead.error));
      return 1;
    }
    const graphText = graphRead.data;
    const audioLoader = createFsAudioLoader(graphPath);
    const partLoader = createFsPartLoader(graphPath);
    const motionLoader = createFsMotionLoader(graphPath);
    const comp = validateText(graphText, { audioLoader, partLoader, motionLoader });
    const err = comp.issues.find((i) => i.severity === "error");
    if (!comp.graph || err) {
      console.error(formatIssue(err ?? { severity: "error", code: "E_STRUCTURE", path: "", message: "グラフの検証に失敗しました。" }));
      return 1;
    }
    const rendered = renderGraph(comp.graph, { audioLoader, renderMode: "export" });
    const realMatched = resampleBufferToRate(realLoaded.buffer, realLoaded.sampleRate, comp.graph.audio.sampleRate);
    const report = runComponentSwapCheck(realMatched, rendered.buffer, comp.graph.audio.sampleRate);

    const writtenWavs: string[] = [];
    if (typeof parsed.values.out === "string") {
      const outDir = resolve(parsed.values.out);
      mkdirSync(outDir, { recursive: true });
      for (const v of report.variants) {
        const wavPath = join(outDir, `${v.id}.wav`);
        writeFileSync(wavPath, encodeWav(v.buffer, report.sampleRate, 2, "32f"));
        writtenWavs.push(wavPath);
      }
    }

    if (jsonMode) {
      console.log(
        JSON.stringify(
          {
            sampleRate: report.sampleRate,
            baselineDistance: report.baselineDistance,
            primaryGapDriver: report.primaryGapDriver,
            variants: report.variants.map(({ buffer: _b, ...rest }) => rest),
            writtenWavs,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`要素交換診断: ${basename(wavPaths[0]!)} vs ${basename(graphPath)}`);
      console.log(`  最大ギャップ要因: ${report.primaryGapDriver}`);
      for (const v of report.variants) {
        console.log(`  - ${v.label}: 実録距離 ${v.distanceToReal}（改善 ${v.improvementPct >= 0 ? "+" : ""}${v.improvementPct}%）`);
      }
    }
    return 0;
  }

  // モード C: 段階的実録フォーリー分解（Level 1 / Level 2 / Level 3）
  const takes: { buffer: StereoBuffer; sampleRate: number }[] = [];
  for (const p of wavPaths) {
    const loaded = loadBoundedWav(p);
    if (!loaded.ok) {
      console.error(formatCliError("E_AUDIO_FILE", p, loaded.error));
      return 1;
    }
    takes.push({ buffer: loaded.buffer, sampleRate: loaded.sampleRate });
  }

  let refTap: { buffer: StereoBuffer; sampleRate: number } | undefined;
  if (typeof parsed.values["ref-tap"] === "string") {
    const refTapPath = resolve(parsed.values["ref-tap"]);
    const loaded = loadBoundedWav(refTapPath);
    if (!loaded.ok) {
      console.error(formatCliError("E_AUDIO_FILE", refTapPath, loaded.error));
      return 1;
    }
    refTap = { buffer: loaded.buffer, sampleRate: loaded.sampleRate };
  }

  let maxModes = 14;
  if (parsed.values["max-modes"] !== undefined) {
    maxModes = Number(parsed.values["max-modes"]);
    if (!Number.isInteger(maxModes) || maxModes < 1 || maxModes > 24) {
      console.error(formatCliError("E_ARGS", "--max-modes", "--max-modes は 1〜24 の整数で指定してください。"));
      return 1;
    }
  }
  const decomp = decomposeFoleyRecordings(takes, {
    ...(refTap ? { refTap } : {}),
    maxModes,
  });

  const stemName = basename(wavPaths[0]!).replace(/\.wav$/i, "").replace(/[^a-zA-Z0-9._-]/g, "_") || "foley";
  const initPath = typeof parsed.values.init === "string" ? resolve(parsed.values.init) : null;
  const outDir = typeof parsed.values.out === "string"
    ? resolve(parsed.values.out)
    : initPath
      ? join(dirname(initPath), "assets")
      : resolve("out", `decompose-${stemName}`);

  mkdirSync(outDir, { recursive: true });
  const attackPath = join(outDir, `${stemName}.attack.wav`);
  const bodyPath = join(outDir, `${stemName}.body.wav`);
  const residualPath = join(outDir, `${stemName}.residual.wav`);
  const metaPath = join(outDir, `${stemName}.decompose.json`);

  // 32-bit float WAV 書き出しで量子化誤差・クリップを極小化
  writeFileSync(attackPath, encodeWav(decomp.attack, decomp.sampleRate, 2, "32f"));
  writeFileSync(bodyPath, encodeWav(decomp.body, decomp.sampleRate, 2, "32f"));
  writeFileSync(residualPath, encodeWav(decomp.residual, decomp.sampleRate, 2, "32f"));

  let excitationPath: string | undefined;
  if (decomp.excitation) {
    excitationPath = join(outDir, `${stemName}.excitation.wav`);
    writeFileSync(excitationPath, encodeWav(decomp.excitation, decomp.sampleRate, 2, "32f"));
  }

  writeFileSync(
    metaPath,
    `${JSON.stringify(
      {
        level: decomp.level,
        hash: decomp.hash,
        sampleRate: decomp.sampleRate,
        length: decomp.length,
        modalEnergyRatio: decomp.modalEnergyRatio,
        modalConfidence: decomp.modalConfidence,
        ...(decomp.deconvConfidence !== undefined ? { deconvConfidence: decomp.deconvConfidence } : {}),
        onsetTimesMs: decomp.onsetTimesMs,
        customModesSpec: decomp.customModesSpec,
        modes: decomp.modes,
        inMemoryReconError: decomp.inMemoryReconError,
        notes: decomp.notes,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  if (initPath) {
    mkdirSync(dirname(initPath), { recursive: true });
    const initDir = dirname(initPath);
    const starterText = buildDecomposedStarterGraph(decomp, {
      attackRel: toPosixRel(initDir, attackPath),
      residualRel: toPosixRel(initDir, residualPath),
      ...(excitationPath ? { excitationRel: toPosixRel(initDir, excitationPath) } : {}),
    });
    // 書き出し前にエラー 0 件で検証通過することを確認してからディスクへ保存する
    const check = validateText(starterText, { audioLoader: createFsAudioLoader(initPath) });
    const firstErr = check.issues.find((i) => i.severity === "error");
    if (firstErr) {
      console.error(formatIssue(firstErr));
      return 1;
    }
    writeFileSync(initPath, `${starterText}\n`, "utf8");
  }

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          level: decomp.level,
          hash: decomp.hash,
          sampleRate: decomp.sampleRate,
          modesCount: decomp.modes.length,
          modalEnergyRatio: decomp.modalEnergyRatio,
          modalConfidence: decomp.modalConfidence,
          ...(decomp.deconvConfidence !== undefined ? { deconvConfidence: decomp.deconvConfidence } : {}),
          inMemoryReconError: decomp.inMemoryReconError,
          customModesSpec: decomp.customModesSpec,
          files: {
            attack: attackPath,
            body: bodyPath,
            residual: residualPath,
            ...(excitationPath ? { excitation: excitationPath } : {}),
            meta: metaPath,
            ...(initPath ? { initGraph: initPath } : {}),
          },
          notes: decomp.notes,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`decompose Level ${decomp.level} (${stemName}) -> ${outDir}`);
    console.log(`  共振モード: ${decomp.modes.length} 本 / 共振エネルギー比: ${(decomp.modalEnergyRatio * 100).toFixed(1)}% / 信頼度: ${decomp.modalConfidence}`);
    console.log(`  メモリ内完全再構成誤差: ${decomp.inMemoryReconError.toExponential(2)} (32f WAV 書き出し済み)`);
    if (initPath) console.log(`  スターターグラフ生成・検証OK: ${initPath}`);
    for (const n of decomp.notes) console.log(`  note: ${n}`);
  }
  return 0;
}
