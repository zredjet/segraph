// segraph analyze <file.wav> [--out <dir>] [--suggest] [--samples-dir <dir>] [--init <out.se.json>] [--json]

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  analyzeReferenceAudio,
  autoFixGraphText,
  computeAudioSignature,
  generateStarterGraphFromReference,
  hasActiveNoteSequencer,
  renderAudioSheetRgba,
  renderGraph,
  scoreSignatureSimilarity,
  validateText,
  type AudioStats,
  type SampleSimilarityMatch,
} from "@segraph/core";
import { createFsAudioLoader, loadWavFileDirect } from "../audioLoader";
import { formatCliError, formatStatsTable } from "../format";
import { encodePng } from "../png";
import { stemOf } from "./render";

function findSimilarSamples(
  targetStats: AudioStats,
  ref: ReturnType<typeof analyzeReferenceAudio>,
  samplesDir: string,
  topK = 3,
): SampleSimilarityMatch[] {
  if (!existsSync(samplesDir)) return [];
  const targetSig = computeAudioSignature(targetStats, ref);
  const files = readdirSync(samplesDir)
    .filter((f) => f.endsWith(".se.json"))
    .sort();

  const matches: SampleSimilarityMatch[] = [];
  const outBase = resolve(dirname(resolve(samplesDir)), "out");

  for (const f of files) {
    const full = join(samplesDir, f);
    const stem = stemOf(full);
    let candStats: AudioStats | null = null;

    // 既存 out/<stem>/<stem>.stats.json があれば高速再利用、なければその場で描画解析
    const cachedStatsPath = join(outBase, stem, `${stem}.stats.json`);
    if (existsSync(cachedStatsPath)) {
      try {
        candStats = JSON.parse(readFileSync(cachedStatsPath, "utf8")) as AudioStats;
      } catch {
        candStats = null;
      }
    }
    if (!candStats) {
      try {
        const text = readFileSync(full, "utf8");
        const audioLoader = createFsAudioLoader(full);
        const comp = validateText(text, { audioLoader });
        if (comp.graph && !comp.issues.some((i) => i.severity === "error")) {
          const rendered = renderGraph(comp.graph, { audioLoader });
          candStats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, comp.graph.audio, {
            tonalGraph: hasActiveNoteSequencer(comp.graph),
          });
        }
      } catch {
        candStats = null;
      }
    }
    if (!candStats) continue;

    const candSig = computeAudioSignature(candStats);
    const { similarity, reasons } = scoreSignatureSimilarity(targetSig, candSig);
    matches.push({ file: join(samplesDir, f), similarity, reasons });
  }

  matches.sort((a, b) => b.similarity - a.similarity || a.file.localeCompare(b.file));
  return matches.slice(0, topK);
}

export function runAnalyze(argv: string[]): number {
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
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        `引数が不正です: ${(err as Error).message}`,
        "segraph analyze <file.wav> [--out <dir>] [--suggest] [--samples-dir <dir>] [--init <out.se.json>] [--json]",
      ),
    );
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
  let sheetPath: string | undefined;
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
    } catch (err) {
      console.error(formatCliError("E_IO", outDir, `解析結果の書き出しに失敗しました: ${(err as Error).message}`));
      return 2;
    }
  }

  // --suggest: 音響的に最も近いサンプル集テンプレート上位 3 件を逆引き
  let suggestions: SampleSimilarityMatch[] | undefined;
  if (parsed.values.suggest) {
    const samplesDir = parsed.values["samples-dir"] ?? (existsSync("samples") ? "samples" : "");
    suggestions = samplesDir ? findSimilarSamples(result.stats, result, samplesDir, 3) : [];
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
  if (sheetPath) console.log(`  sheet: ${sheetPath}`);
  if (generatedGraphPath) console.log(`  init:  ${generatedGraphPath}`);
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

  if (generatedGraphPath) {
    console.log("");
    console.log(`スターターグラフを生成しました: ${generatedGraphPath}`);
    console.log(`  確認: segraph render ${parsed.values.init} --strict`);
  }

  return 0;
}
