// segraph family <validate|matrix|materialize|impact|table> ...（Wave 25：直交スロット合成・音響契約・2D 判別マトリクス・横断パラメータ表）。

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeFamilyImpact,
  applyRelativeParamEditText,
  encodeWav,
  evaluateFamilyMatrix,
  materializeFamilyCell,
  parseFamilySpec,
  readParamTableEntry,
  renderFamilyMatrixSheetRgba,
  validateText,
  type FamilyMatrixReport,
  type PartFileLoader,
  type SoundFamilySpec,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { formatCliError, formatIssue } from "../format";
import { createFsMotionLoader } from "../motionLoader";
import { canonicalizeExistingAncestor, createFsPartLoader, isPathInsideDir } from "../partLoader";
import { encodePng } from "../png";
import { stemOf } from "./render";

function safeFamilyFileSlug(rawName: string): string {
  const slug = rawName
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "")
    .replace(/_{2,}/g, "_");
  return slug.length > 0 && slug !== "." && slug !== ".." ? slug.slice(0, 64) : "family";
}

function resolveInsideOutDir(outDir: string, fileName: string): string {
  const outReal = canonicalizeExistingAncestor(outDir);
  const full = resolve(outReal, fileName);
  if (!isPathInsideDir(full, outReal)) {
    throw new Error(`出力パス "${fileName}" が指定出力ディレクトリ外を指しています。`);
  }
  return full;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildFamilyMatrixHtml(report: FamilyMatrixReport, wavBase64ByCell: ReadonlyMap<string, string>): string {
  const cols = report.colAxis.entries;
  const rows = report.rowAxis.entries;
  const hMap = new Map(report.horizontalMargins.map((m) => [`${m.row}:${m.col}`, m.distance]));
  const vMap = new Map(report.verticalMargins.map((m) => [`${m.row}:${m.col}`, m.distance]));

  const marginBadge = (dist: number): string => {
    const cls = dist < report.threshold ? "bad" : dist < report.threshold * 1.65 ? "warn" : "ok";
    return `<span class="m-badge ${cls}">d=${dist.toFixed(2)}</span>`;
  };

  let gridHtml = `<table class="mtx"><thead><tr><th>${escapeHtml(report.rowAxis.label)} \\ ${escapeHtml(report.colAxis.label)}</th>`;
  for (let c = 0; c < cols.length; c++) {
    gridHtml += `<th>${escapeHtml(cols[c]!.label)}<div class="sub">${escapeHtml(cols[c]!.id)}</div></th>`;
    if (c < cols.length - 1) gridHtml += `<th class="gap-col">↔</th>`;
  }
  gridHtml += `</tr></thead><tbody>`;

  for (let r = 0; r < rows.length; r++) {
    gridHtml += `<tr><th>${escapeHtml(rows[r]!.label)}<div class="sub">${escapeHtml(rows[r]!.id)}</div></th>`;
    for (let c = 0; c < cols.length; c++) {
      const cell = report.cells.find((x) => x.rowIndex === r && x.colIndex === c)!;
      const b64 = wavBase64ByCell.get(cell.cellId) ?? "";
      const hasFail = cell.partContracts.some((p) => !p.passed);
      gridHtml += `<td><button type="button" class="cell ${hasFail ? "is-fail" : ""}" data-cell="${escapeHtml(cell.cellId)}" data-wav="${b64}">
        <div class="cell-top"><strong>${escapeHtml(cell.cellId)}</strong><span class="sc">${cell.score.grade} ${cell.score.score}</span></div>
        <div class="cell-meta">${cell.stats.summary.lufs.toFixed(1)} LUFS · ${Math.round(cell.stats.summary.centroidHz)}Hz · A:${cell.stats.summary.attackMs.toFixed(0)}ms</div>
        <div class="cell-ctr">${hasFail ? "⚠ 契約違反" : cell.partContracts.length > 0 ? "✓ 契約合格" : "—"}</div>
      </button></td>`;
      if (c < cols.length - 1) {
        const d = hMap.get(`${r}:${c}`) ?? 0;
        gridHtml += `<td class="gap-cell">${marginBadge(d)}</td>`;
      }
    }
    gridHtml += `</tr>`;
    if (r < rows.length - 1) {
      gridHtml += `<tr class="vgap-row"><td>↕</td>`;
      for (let c = 0; c < cols.length; c++) {
        const d = vMap.get(`${r}:${c}`) ?? 0;
        gridHtml += `<td class="gap-cell">${marginBadge(d)}</td>`;
        if (c < cols.length - 1) gridHtml += `<td></td>`;
      }
      gridHtml += `</tr>`;
    }
  }
  gridHtml += `</tbody></table>`;

  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>segraph family matrix — ${escapeHtml(report.familyName)}</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #0b0f19; color: #e2e8f0; padding: 20px; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  .meta { color: #94a3b8; font-size: 13px; margin-bottom: 16px; }
  .mtx { border-collapse: collapse; width: 100%; }
  .mtx th, .mtx td { padding: 6px; text-align: center; vertical-align: middle; }
  .mtx th { background: #141c2d; border: 1px solid #263248; font-size: 13px; }
  .sub { font-size: 11px; color: #94a3b8; font-weight: normal; }
  .cell { width: 100%; text-align: left; background: #161f33; color: #e2e8f0; border: 1px solid #334155; border-radius: 8px; padding: 10px; cursor: pointer; }
  .cell:hover { border-color: #38bdf8; background: #1b2842; }
  .cell.is-fail { border-color: #ef4444; }
  .cell-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 4px; }
  .sc { font-family: monospace; font-size: 12px; color: #38bdf8; }
  .cell-meta { font-family: monospace; font-size: 11px; color: #94a3b8; }
  .cell-ctr { font-size: 11px; margin-top: 4px; color: #4ade80; }
  .cell.is-fail .cell-ctr { color: #f87171; }
  .m-badge { display: inline-block; padding: 2px 6px; border-radius: 999px; font-family: monospace; font-size: 11px; }
  .m-badge.ok { background: #052e16; color: #4ade80; border: 1px solid #16a34a; }
  .m-badge.warn { background: #451a03; color: #fbbf24; border: 1px solid #d97706; }
  .m-badge.bad { background: #450a0a; color: #f87171; border: 1px solid #dc2626; }
  .gap-col, .gap-cell { width: 56px; }
  .panels { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 18px; }
  .panel { background: #131b2c; border: 1px solid #263248; border-radius: 8px; padding: 12px; font-size: 12.5px; }
  .panel h2 { margin: 0 0 8px; font-size: 14px; color: #7dd3fc; }
  ul { margin: 0; padding-left: 18px; }
</style></head>
<body>
  <h1>Sound Family Matrix: ${escapeHtml(report.familyName)}</h1>
  <div class="meta">平均スコア: ${report.avgScore} / 最小隣接判別距離: ${report.minAdjacentMargin.toFixed(3)}（閾値 ${report.threshold}） / 衝突: ${report.collisions.length} 件 — セルをクリックすると即試聴できます。</div>
  ${gridHtml}
  <div class="panels">
    <div class="panel">
      <h2>共有部品の音響契約サマリー</h2>
      ${report.partSummaries.length === 0 ? "<p>契約定義なし</p>" : `<ul>${report.partSummaries.map((p) => `<li><strong>${escapeHtml(p.partKey)}</strong>: ${p.checkedCells - p.failedCells}/${p.checkedCells} 合格 ${p.sampleViolations.length > 0 ? `(${escapeHtml(p.sampleViolations.join("; "))})` : ""}</li>`).join("")}</ul>`}
    </div>
    <div class="panel">
      <h2>聴感衝突ペア（距離 &lt; ${report.threshold}）</h2>
      ${report.collisions.length === 0 ? "<p>衝突なし（全セル明瞭に判別可能）</p>" : `<ul>${report.collisions.map((c) => `<li><strong>${escapeHtml(c.cellA)} ↔ ${escapeHtml(c.cellB)}</strong> (d=${c.distance.toFixed(3)}): ${escapeHtml(c.advice)}</li>`).join("")}</ul>`}
    </div>
  </div>
  <script>
    var activeAudio = null;
    document.querySelectorAll('.cell').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var b64 = btn.getAttribute('data-wav');
        if (!b64) return;
        if (activeAudio) { activeAudio.pause(); activeAudio = null; }
        activeAudio = new Audio('data:audio/wav;base64,' + b64);
        activeAudio.play();
      });
    });
  </script>
</body></html>\n`;
}

function loadFamilyAndArchetype(familyPath: string): {
  ok: true;
  spec: SoundFamilySpec;
  archetypePath: string;
  archetypeText: string;
  partLoader: PartFileLoader;
} | { ok: false; error: string } {
  let rawText: string;
  try {
    rawText = readFileSync(familyPath, "utf8");
  } catch {
    return { ok: false, error: formatCliError("E_FILE", familyPath, `ファミリー定義 "${familyPath}" を読み込めません。`) };
  }
  const parsed = parseFamilySpec(rawText);
  const errs = parsed.issues.filter((i) => i.severity === "error");
  if (errs.length > 0 || !parsed.spec) {
    return { ok: false, error: errs.map((e) => formatIssue(e)).join("\n") };
  }
  const famDir = dirname(resolve(familyPath));
  const archetypePath = resolve(famDir, parsed.spec.archetype);
  let archetypeText: string;
  try {
    archetypeText = readFileSync(archetypePath, "utf8");
  } catch {
    return {
      ok: false,
      error: formatCliError("E_FILE", parsed.spec.archetype, `原型グラフ "${parsed.spec.archetype}"（解決先: ${archetypePath}）を読み込めません。`),
    };
  }
  const partLoader = createFsPartLoader(resolve(familyPath));
  return { ok: true, spec: parsed.spec, archetypePath, archetypeText, partLoader };
}

function enumerateAllCoords(spec: SoundFamilySpec): Record<string, string>[] {
  let acc: Record<string, string>[] = [{}];
  for (const ax of spec.axes) {
    const next: Record<string, string>[] = [];
    for (const prefix of acc) {
      for (const e of ax.entries) {
        next.push({ ...prefix, [ax.id]: e.id });
      }
    }
    acc = next;
  }
  return acc;
}

function runFamilyValidate(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { json: { type: "boolean", default: false } },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "family validate", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const familyPath = parsed.positionals[0];
  if (!familyPath) {
    console.error(formatCliError("E_ARGS", "family validate", "ファミリー定義ファイル（*.family.json）を指定してください。"));
    return 1;
  }

  const loaded = loadFamilyAndArchetype(familyPath);
  if (!loaded.ok) {
    console.error(loaded.error);
    return 1;
  }
  const { spec, archetypeText, partLoader, archetypePath } = loaded;
  const audioLoader = createFsAudioLoader(archetypePath);
  const motionLoader = createFsMotionLoader(resolve(familyPath));
  const allCoords = enumerateAllCoords(spec);
  const cellErrors: Array<{ cellId: string; message: string }> = [];

  for (const coords of allCoords) {
    const mat = materializeFamilyCell(spec, archetypeText, coords, partLoader);
    if (!mat.ok) {
      cellErrors.push({ cellId: Object.values(coords).join("__"), message: mat.error });
      continue;
    }
    const v = validateText(mat.cell.text, { partLoader, audioLoader, motionLoader, skipParamRangeCheck: true, skipVariantCheck: true });
    const errs = v.issues.filter((i) => i.severity === "error");
    if (errs.length > 0) {
      cellErrors.push({ cellId: mat.cell.cellId, message: errs.map((e) => formatIssue(e)).join("\n") });
    }
  }

  const ok = cellErrors.length === 0;
  if (parsed.values.json) {
    console.log(JSON.stringify({ ok, family: spec.name, totalCells: allCoords.length, errors: cellErrors }, null, 2));
    return ok ? 0 : 1;
  }
  if (ok) {
    console.log(`ok ${familyPath}（${spec.name}: 全 ${allCoords.length} セル検証通過）`);
    return 0;
  }
  for (const ce of cellErrors) {
    console.error(`[${ce.cellId}] ${ce.message}`);
  }
  console.error(`ng ${familyPath}（${cellErrors.length}/${allCoords.length} セルでエラー）`);
  return 1;
}

function runFamilyMatrix(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        strict: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "family matrix", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const familyPath = parsed.positionals[0];
  if (!familyPath) {
    console.error(formatCliError("E_ARGS", "family matrix", "ファミリー定義ファイル（*.family.json）を指定してください。"));
    return 1;
  }
  const loaded = loadFamilyAndArchetype(familyPath);
  if (!loaded.ok) {
    console.error(loaded.error);
    return 1;
  }
  const { spec, archetypeText, partLoader, archetypePath } = loaded;
  const audioLoader = createFsAudioLoader(archetypePath);
  const motionLoader = createFsMotionLoader(resolve(familyPath));

  const evalRes = evaluateFamilyMatrix(spec, archetypeText, partLoader, audioLoader, {}, { motionLoader });
  if (!evalRes.ok) {
    console.error(formatCliError("E_DSP", familyPath, evalRes.error));
    return 1;
  }
  const { report } = evalRes;
  const familySlug = safeFamilyFileSlug(spec.name);
  const outDir = resolve(parsed.values.out ?? join("out", `family-${familySlug}`));
  mkdirSync(outDir, { recursive: true });

  const sheetRgba = renderFamilyMatrixSheetRgba(report);
  const sheetPng = encodePng(sheetRgba.width, sheetRgba.height, sheetRgba.data);
  const pngPath = resolveInsideOutDir(outDir, `${familySlug}.matrix.sheet.png`);
  writeFileSync(pngPath, sheetPng);

  const wavBase64ByCell = new Map<string, string>();
  for (const cell of report.cells) {
    const wavBytes = encodeWav(cell.buffer, cell.stats.audio.sampleRate, cell.stats.audio.channels, 16);
    wavBase64ByCell.set(cell.cellId, Buffer.from(wavBytes).toString("base64"));
  }
  const htmlPath = resolveInsideOutDir(outDir, `${familySlug}.matrix.html`);
  writeFileSync(htmlPath, buildFamilyMatrixHtml(report, wavBase64ByCell), "utf8");

  const jsonSummary = {
    familyName: report.familyName,
    description: report.description,
    rowAxis: report.rowAxis,
    colAxis: report.colAxis,
    threshold: report.threshold,
    minAdjacentMargin: report.minAdjacentMargin,
    avgScore: report.avgScore,
    ok: report.ok,
    partSummaries: report.partSummaries,
    collisions: report.collisions,
    horizontalMargins: report.horizontalMargins,
    verticalMargins: report.verticalMargins,
    cells: report.cells.map((c) => ({
      cellId: c.cellId,
      rowIndex: c.rowIndex,
      colIndex: c.colIndex,
      coords: c.coords,
      score: c.score.score,
      grade: c.score.grade,
      lufs: c.stats.summary.lufs,
      centroidHz: c.stats.summary.centroidHz,
      attackMs: c.stats.summary.attackMs,
      warnings: c.stats.warnings.map((w) => w.code),
      partContracts: c.partContracts,
      attribution: c.attribution,
    })),
    outputs: { pngPath, htmlPath },
  };
  const jsonPath = resolveInsideOutDir(outDir, `${familySlug}.matrix.json`);
  writeFileSync(jsonPath, `${JSON.stringify(jsonSummary, null, 2)}\n`, "utf8");

  if (parsed.values.json) {
    console.log(JSON.stringify(jsonSummary, null, 2));
  } else {
    console.log(`Sound Family Matrix: ${report.familyName} (${report.rowAxis.entries.length}×${report.colAxis.entries.length})`);
    console.log(`  平均スコア: ${report.avgScore} / 最小隣接判別距離: ${report.minAdjacentMargin.toFixed(3)}（閾値 ${report.threshold}）`);
    console.log(`  PNG:  ${pngPath}`);
    console.log(`  HTML: ${htmlPath}`);
    console.log(`  JSON: ${jsonPath}`);
    if (report.partSummaries.length > 0) {
      console.log("  共有部品の音響契約:");
      for (const ps of report.partSummaries) {
        console.log(`    ${ps.failedCells > 0 ? "FAIL" : "PASS"} ${ps.partKey} (${ps.checkedCells - ps.failedCells}/${ps.checkedCells})${ps.sampleViolations.length > 0 ? ` — ${ps.sampleViolations.join("; ")}` : ""}`);
      }
    }
    if (report.collisions.length > 0) {
      console.log(`  聴感衝突警告（${report.collisions.length} 件）:`);
      for (const col of report.collisions) {
        console.log(`    [W_FAMILY_COLLISION] ${col.cellA} <-> ${col.cellB} (d=${col.distance.toFixed(3)} < ${col.threshold}): ${col.advice}`);
      }
    } else {
      console.log("  聴感衝突: なし");
    }
    const warnCells = report.cells.filter((c) => c.stats.warnings.length > 0);
    if (warnCells.length > 0) {
      console.log(`  セル音響警告（${warnCells.length} セル）:`);
      for (const wc of warnCells) {
        console.log(`    [${wc.cellId}] ${wc.stats.warnings.map((w) => w.code).join(", ")} (帰属: ${wc.attribution})`);
      }
    }
  }

  return parsed.values.strict && !report.ok ? 1 : 0;
}

function runFamilyMaterialize(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        flatten: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "family materialize", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const familyPath = parsed.positionals[0];
  if (!familyPath) {
    console.error(formatCliError("E_ARGS", "family materialize", "ファミリー定義ファイル（*.family.json）を指定してください。"));
    return 1;
  }
  const loaded = loadFamilyAndArchetype(familyPath);
  if (!loaded.ok) {
    console.error(loaded.error);
    return 1;
  }
  const { spec, archetypeText, partLoader } = loaded;
  const familySlug = safeFamilyFileSlug(spec.name);
  const outDir = resolve(parsed.values.out ?? join("out", `family-${familySlug}-graphs`));
  mkdirSync(outDir, { recursive: true });
  const famDir = dirname(resolve(familyPath));
  const relFromOutToFam = relative(outDir, famDir).replaceAll("\\", "/") || ".";

  const allCoords = enumerateAllCoords(spec);
  const generated: Array<{ cellId: string; file: string }> = [];

  for (const coords of allCoords) {
    const mat = materializeFamilyCell(spec, archetypeText, coords, partLoader, {
      flatten: parsed.values.flatten,
      ...(!parsed.values.flatten ? { outRelativePrefix: relFromOutToFam } : {}),
    });
    if (!mat.ok) {
      console.error(formatCliError("E_STRUCTURE", familyPath, mat.error));
      return 1;
    }
    const filePath = resolveInsideOutDir(outDir, `${mat.cell.cellId}.se.json`);
    writeFileSync(filePath, mat.cell.text, "utf8");
    generated.push({ cellId: mat.cell.cellId, file: filePath });
  }

  if (parsed.values.json) {
    console.log(JSON.stringify({ family: spec.name, flatten: parsed.values.flatten, outDir, generated }, null, 2));
  } else {
    console.log(`materialized ${generated.length} graphs (${parsed.values.flatten ? "flattened" : "hash-pinned"}) -> ${outDir}`);
    for (const g of generated) console.log(`  ${g.file}`);
  }
  return 0;
}

function runFamilyImpact(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        part: { type: "string" },
        baseline: { type: "string" },
        out: { type: "string" },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "family impact", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const familyPath = parsed.positionals[0];
  const partFileArg = parsed.values.part;
  const baselineFileArg = parsed.values.baseline;
  if (!familyPath || !partFileArg || !baselineFileArg) {
    console.error(
      formatCliError(
        "E_ARGS",
        "family impact",
        "ファミリー定義・変更対象部品ファイル（--part）・変更前ファイル（--baseline）の 3 つを指定してください。",
        "segraph family impact combat.family.json --part parts/surfaces.se.json --baseline old-surfaces.se.json",
      ),
    );
    return 1;
  }
  const loaded = loadFamilyAndArchetype(familyPath);
  if (!loaded.ok) {
    console.error(loaded.error);
    return 1;
  }
  let baselineText: string;
  try {
    baselineText = readFileSync(baselineFileArg, "utf8");
  } catch {
    console.error(formatCliError("E_FILE", baselineFileArg, `変更前ファイル "${baselineFileArg}" を読み込めません。`));
    return 1;
  }

  const targetAbs = canonicalizeExistingAncestor(resolve(dirname(resolve(familyPath)), partFileArg));
  const targetAbsCwd = canonicalizeExistingAncestor(resolve(partFileArg));
  const afterLoader = loaded.partLoader;
  let baselineMatched = false;
  const beforeLoader: PartFileLoader = (relPath) => {
    const candidate = canonicalizeExistingAncestor(resolve(dirname(resolve(familyPath)), relPath));
    if (candidate === targetAbs || candidate === targetAbsCwd) {
      baselineMatched = true;
      return { ok: true, text: baselineText, resolvedKey: `baseline:${candidate}` };
    }
    return afterLoader(relPath);
  };

  // ハッシュ固定値と一時的に食い違うため、impact 評価用 spec からは sha256 ピンを外して前後比較する
  const unpinnedSpec: SoundFamilySpec = {
    ...loaded.spec,
    axes: loaded.spec.axes.map((ax) => ({
      ...ax,
      entries: ax.entries.map((e) => {
        const copy = { ...e };
        delete (copy as { sha256?: string }).sha256;
        return copy;
      }),
    })),
  };

  const res = analyzeFamilyImpact(
    unpinnedSpec,
    loaded.archetypeText,
    beforeLoader,
    afterLoader,
    createFsAudioLoader(loaded.archetypePath),
    createFsMotionLoader(resolve(familyPath)),
  );
  if (!res.ok) {
    console.error(formatCliError("E_DSP", familyPath, res.error));
    return 1;
  }
  if (!baselineMatched) {
    console.error(
      formatCliError(
        "E_ARGS",
        "--part",
        `指定された部品ファイル "${partFileArg}" はこのファミリーのどのスロットからも参照されていません。`,
        "ファミリー定義内の parts/*.se.json と一致するパスを指定する。",
      ),
    );
    return 1;
  }

  if (parsed.values.out) {
    const outDir = resolve(parsed.values.out);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "impact-report.json"), `${JSON.stringify(res.report, null, 2)}\n`, "utf8");
  }

  if (parsed.values.json) {
    console.log(JSON.stringify(res.report, null, 2));
    return 0;
  }

  const r = res.report;
  console.log(`Sound Family Impact Preview: ${r.familyName}`);
  console.log(`  影響セル: ${r.impactedCells}/${r.totalCells} (変更なし: ${r.unchangedCells})`);
  console.log(`  新規契約違反: ${r.newlyBrokenContracts} 件`);
  console.log(`  最小隣接判別距離: ${r.minMarginBefore.toFixed(3)} -> ${r.minMarginAfter.toFixed(3)}`);
  for (const c of r.cells) {
    if (!c.changed) continue;
    console.log(
      `  [CHANGED] ${c.cellId.padEnd(28)} score ${c.scoreBefore}->${c.scoreAfter}  LUFS ${c.lufsDeltaDb >= 0 ? "+" : ""}${c.lufsDeltaDb.toFixed(2)}dB  shift=${c.perceptualShift.toFixed(3)}  attr=${c.attributionAfter}`,
    );
    for (const v of c.contractViolationsAfter) {
      console.log(`      CONTRACT: ${v}`);
    }
  }
  return 0;
}

function runFamilyTable(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        set: { type: "string", multiple: true, default: [] },
        filter: { type: "string" },
        apply: { type: "boolean", default: false },
        "no-clamp": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "family table", `引数が不正です: ${(err as Error).message}`));
    return 1;
  }
  const target = parsed.positionals[0];
  if (!target || !existsSync(target)) {
    console.error(formatCliError("E_FILE", target ?? "", "対象フォルダまたは *.se.json を指定してください。"));
    return 1;
  }

  const files: string[] = [];
  const st = statSync(target);
  if (st.isDirectory()) {
    for (const f of readdirSync(target).filter((x) => x.endsWith(".se.json")).sort()) {
      if (parsed.values.filter && !f.toLowerCase().includes(parsed.values.filter.toLowerCase())) continue;
      files.push(join(target, f));
    }
  } else {
    files.push(target);
  }

  const setOps: Array<{ name: string; expr: string }> = [];
  for (const item of parsed.values.set) {
    const eq = item.indexOf("=");
    if (eq <= 0) {
      console.error(formatCliError("E_ARGS", "--set", `--set "${item}" は param=値 / param=+0.1 / param=*1.1 の形式で指定します。`));
      return 1;
    }
    setOps.push({ name: item.slice(0, eq), expr: item.slice(eq + 1) });
  }

  const clampToRange = !parsed.values["no-clamp"];
  const rows: Array<{
    file: string;
    name: string;
    duration: number;
    params: Record<string, number | boolean>;
    changes: Array<{ param: string; before: number | boolean; after: number | boolean }>;
  }> = [];

  // 2 フェーズ実行: 全ファイルの編集と検証をメモリ上で先に完了し、全件成功後にのみ書き込む（途中失敗による部分破壊を防止）
  const stagedWrites: Array<{ file: string; text: string }> = [];

  for (const file of files) {
    const origText = readFileSync(file, "utf8");
    let curText = origText;
    const changes: Array<{ param: string; before: number | boolean; after: number | boolean }> = [];

    for (const op of setOps) {
      const res = applyRelativeParamEditText(curText, op.name, op.expr, clampToRange);
      if (res.error) {
        console.error(formatCliError("E_ARGS", `${file}:${op.name}`, res.error));
        return 1;
      }
      if (res.changed && res.before !== undefined && res.after !== undefined) {
        curText = res.nextText;
        changes.push({ param: op.name, before: res.before, after: res.after });
      }
    }

    if (parsed.values.apply && curText !== origText) {
      const check = validateText(curText, {
        audioLoader: createFsAudioLoader(file),
        partLoader: createFsPartLoader(file),
        motionLoader: createFsMotionLoader(file),
      });
      const errs = check.issues.filter((i) => i.severity === "error");
      if (errs.length > 0) {
        for (const e of errs) console.error(formatIssue(e));
        return 1;
      }
      stagedWrites.push({ file, text: curText });
    }

    const entry = readParamTableEntry(file, stemOf(file), curText);
    if (entry) {
      const flatParams: Record<string, number | boolean> = {};
      for (const [k, v] of Object.entries(entry.params)) flatParams[k] = v.value;
      rows.push({ file, name: entry.name, duration: entry.duration, params: flatParams, changes });
    }
  }

  for (const item of stagedWrites) {
    writeFileSync(item.file, item.text, "utf8");
  }

  if (parsed.values.json) {
    console.log(JSON.stringify({ applied: parsed.values.apply, count: rows.length, rows }, null, 2));
    return 0;
  }

  const allParamNames = [...new Set(rows.flatMap((r) => Object.keys(r.params)))].sort();
  console.log(`横断パラメータ表（${rows.length} ファイル${setOps.length > 0 ? (parsed.values.apply ? "・適用済み" : "・ドライラン") : ""}）`);
  const header = ["SE".padEnd(28), "dur", ...allParamNames.map((p) => p.padStart(10))].join(" | ");
  console.log(`  ${header}`);
  console.log(`  ${"-".repeat(header.length)}`);
  for (const r of rows) {
    const vals = allParamNames.map((p) => (Object.hasOwn(r.params, p) ? String(r.params[p]) : "-").padStart(10));
    const changeNote =
      r.changes.length > 0
        ? `  (${r.changes.map((c) => `${c.param}: ${c.before}->${c.after}`).join(", ")})`
        : "";
    console.log(`  ${r.name.padEnd(28)} | ${r.duration.toFixed(2).padStart(4)} | ${vals.join(" | ")}${changeNote}`);
  }
  return 0;
}

export function runFamily(argv: string[]): number {
  const [sub, ...rest] = argv;
  switch (sub) {
    case "validate":
      return runFamilyValidate(rest);
    case "matrix":
      return runFamilyMatrix(rest);
    case "materialize":
      return runFamilyMaterialize(rest);
    case "impact":
      return runFamilyImpact(rest);
    case "table":
      return runFamilyTable(rest);
    default:
      console.error(
        formatCliError(
          "E_ARGS",
          sub ?? "family",
          sub ? `family に未知のサブコマンド "${sub}" です。` : "family のサブコマンド（validate / matrix / materialize / impact / table）を指定してください。",
          "segraph family matrix <file.family.json> [--out <dir>]",
        ),
      );
      return 1;
  }
}
