// segraph explore <file.se.json> [--count <N>] [--seed <S>] [--out <dir>] [--apply <rank>] [--json]
// params の安全な min..max 範囲内で決定的に複数バリエーションを探索・採点・比較 HTML 出力し、気に入った案を CST 最小差分で元グラフへ適用する。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  encodeWav,
  exploreGraphParams,
  renderAudioSheetRgba,
  setGraphParamValue,
  type AudioQualityGrade,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { formatCliError } from "../format";
import { encodePng } from "../png";
import { stemOf } from "./render";

export interface ExploreCandidate {
  readonly id: number;
  readonly rank: number;
  readonly params: Record<string, number>;
  readonly score: number;
  readonly grade: AudioQualityGrade;
  readonly lufs: number;
  readonly centroidHz: number;
  readonly monoLossDb: number;
  readonly warnings: readonly string[];
  readonly wavFile: string;
  readonly sheetFile: string;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildExploreHtml(stem: string, candidates: readonly ExploreCandidate[], wavDataUris: ReadonlyMap<number, string>): string {
  const cards = candidates
    .map((c) => {
      const paramList = Object.entries(c.params)
        .map(([k, v]) => `<span><code>${escapeHtml(k)}</code>=${escapeHtml(String(v))}</span>`)
        .join(" ");
      const src = wavDataUris.get(c.id) ?? "";
      return `
      <div class="card">
        <div class="head">
          <strong>#${c.rank}（案 ${c.id}）</strong>
          <span class="badge grade-${c.grade}">Score ${c.score} ${c.grade}</span>
        </div>
        <div class="meta">LUFS ${c.lufs.toFixed(1)} | 重心 ${Math.round(c.centroidHz)}Hz | Mono低下 ${c.monoLossDb.toFixed(1)}dB | 警告 ${c.warnings.length}件</div>
        <div class="params">${paramList}</div>
        <audio controls preload="none" src="${src}"></audio>
        <div class="cmd">適用: <code>segraph explore &lt;file&gt; --apply ${c.rank}</code></div>
      </div>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>segraph explore — ${escapeHtml(stem)}</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f1420; color: #e6ecf5; padding: 24px; }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p.sub { margin: 0 0 20px; color: #94a3b8; font-size: 13px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }
  .card { background: #182133; border: 1px solid #29364f; border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
  .head { display: flex; justify-content: space-between; align-items: center; }
  .badge { font-size: 12px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #1f4e45; color: #7ef2d4; }
  .badge.grade-B, .badge.grade-C { background: #4a3a18; color: #fcd34d; }
  .badge.grade-D { background: #4e1f26; color: #fda4af; }
  .meta { font-size: 12px; color: #94a3b8; }
  .params { display: flex; flex-wrap: wrap; gap: 6px; font-size: 12px; }
  .params span { background: #0f172a; padding: 2px 6px; border-radius: 5px; border: 1px solid #26334a; }
  audio { width: 100%; height: 34px; }
  .cmd { font-size: 11px; color: #64748b; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
</style>
</head>
<body>
  <h1>segraph explore: ${escapeHtml(stem)}</h1>
  <p class="sub">安全な params 範囲内で自動探索・採点した ${candidates.length} パターン（上位順）。外部通信ゼロの単一 HTML です。</p>
  <div class="grid">${cards}</div>
</body>
</html>`;
}

export function runExplore(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        count: { type: "string", default: "6" },
        seed: { type: "string", default: "1" },
        out: { type: "string" },
        apply: { type: "string" },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "explore",
        `引数が不正です: ${(err as Error).message}`,
        "segraph explore <file.se.json> [--count 6] [--seed 1] [--out out/explore] [--apply 1] [--json]",
      ),
    );
    return 1;
  }

  const filePath = parsed.positionals[0];
  if (!filePath || parsed.positionals.length !== 1) {
    console.error(
      formatCliError("E_ARGS", "explore", "探索するグラフファイルを 1 つ指定してください。", "segraph explore samples/slash-fire.se.json --count 6"),
    );
    return 1;
  }

  const count = Number(parsed.values.count);
  if (!Number.isInteger(count) || count < 2 || count > 24) {
    console.error(formatCliError("E_ARGS", "--count", "--count は 2〜24 の整数で指定します。"));
    return 1;
  }
  const exploreSeed = Number(parsed.values.seed);
  if (!Number.isInteger(exploreSeed) || exploreSeed < 0) {
    console.error(formatCliError("E_ARGS", "--seed", "--seed は 0 以上の整数で指定します。"));
    return 1;
  }
  let applyRank: number | undefined;
  if (parsed.values.apply !== undefined) {
    const r = Number(parsed.values.apply);
    if (!Number.isInteger(r) || r < 1 || r > count) {
      console.error(formatCliError("E_ARGS", "--apply", `--apply は 1〜${count} の順位番号で指定します。`));
      return 1;
    }
    applyRank = r;
  }

  let origText: string;
  try {
    origText = readFileSync(filePath, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", filePath, `ファイル "${filePath}" を読み込めません。`));
    return 1;
  }

  const audioLoader = createFsAudioLoader(filePath);
  const partLoader = createFsPartLoader(filePath);
  const motionLoader = createFsMotionLoader(filePath);
  const explored = exploreGraphParams(origText, { count, seed: exploreSeed, audioLoader, partLoader, motionLoader });
  if (!explored.ok) {
    console.error(formatCliError("E_ARGS", filePath, explored.error ?? "探索に失敗しました。"));
    return 1;
  }

  const stem = stemOf(filePath);
  const outDir = resolve(parsed.values.out ?? join("out", `${stem}-explore`));
  mkdirSync(outDir, { recursive: true });

  const candidates: ExploreCandidate[] = [];
  const wavDataUris = new Map<number, string>();
  for (const item of explored.candidates) {
    const wavBytes = encodeWav(item.rendered.buffer, item.sampleRate, item.channels, 16);
    const rgba = renderAudioSheetRgba(`${stem} [案 ${item.id}]`, item.rendered.buffer, item.stats, item.rendered.markers);
    const sheetBytes = encodePng(rgba.width, rgba.height, rgba.data);
    const wavFile = join(outDir, `${stem}.cand-${item.rank}.wav`);
    const sheetFile = join(outDir, `${stem}.cand-${item.rank}.sheet.png`);
    writeFileSync(wavFile, wavBytes);
    writeFileSync(sheetFile, sheetBytes);
    wavDataUris.set(item.id, `data:audio/wav;base64,${Buffer.from(wavBytes).toString("base64")}`);
    candidates.push({
      id: item.id,
      rank: item.rank,
      params: item.params,
      score: item.score,
      grade: item.grade,
      lufs: item.stats.summary.lufs,
      centroidHz: item.stats.summary.centroidHz,
      monoLossDb: item.stats.summary.monoLossDb,
      warnings: item.stats.warnings.map((w) => w.code),
      wavFile,
      sheetFile,
    });
  }

  const htmlPath = join(outDir, "explore.html");
  writeFileSync(htmlPath, buildExploreHtml(stem, candidates, wavDataUris), "utf8");

  let appliedCandidate: ExploreCandidate | undefined;
  if (applyRank !== undefined) {
    appliedCandidate = candidates.find((c) => c.rank === applyRank);
    if (!appliedCandidate) {
      console.error(formatCliError("E_ARGS", "--apply", `順位 #${applyRank} の候補が見つかりません。`));
      return 1;
    }
    let nextText = origText;
    for (const [k, v] of Object.entries(appliedCandidate.params)) {
      nextText = setGraphParamValue(nextText, k, v);
    }
    writeFileSync(filePath, nextText, "utf8");
  }

  if (parsed.values.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          file: filePath,
          outDir,
          htmlPath,
          appliedRank: appliedCandidate?.rank ?? null,
          candidates,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  console.log(`explored ${filePath} -> ${outDir} (${candidates.length} 案, seed=${exploreSeed})`);
  console.log(`  board: ${htmlPath}`);
  console.log("");
  console.log("rank  id  score grade  LUFS    centroid  mono  params");
  for (const c of candidates) {
    const pStr = Object.entries(c.params)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ");
    console.log(
      `#${String(c.rank).padEnd(4)}  ${String(c.id).padStart(2)}  ${String(c.score).padStart(5)}   ${c.grade}   ${c.lufs.toFixed(1).padStart(6)}  ${`${Math.round(c.centroidHz)}Hz`.padStart(8)}  ${c.monoLossDb.toFixed(1).padStart(4)}  ${pStr}`,
    );
  }
  if (appliedCandidate) {
    console.log(`\n適用済み: 順位 #${appliedCandidate.rank}（案 ${appliedCandidate.id}）を ${filePath} へ CST 最小差分で反映しました。`);
  } else {
    console.log(`\n気に入った案を反映: segraph explore ${filePath} --count ${count} --seed ${exploreSeed} --apply 1`);
  }
  return 0;
}
