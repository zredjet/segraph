// segraph ツールアダプタ（共通自己改善プロトコル v1 実装）
// Gate 1 実行（validate / render / audit / score / compare）、制約検証、
// Critic 用ブラインド成果物ステージング、匿名ペアワイズ A/B ペア構築を担う。

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { deterministicBlindSlot, sha256Hex } from "./protocol.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI_DIST = join(REPO_ROOT, "packages/cli/dist/segraph.js");
const BUILD_SCRIPT = join(REPO_ROOT, "scripts/build.mjs");

export function ensureSegraphBuilt() {
  const res = spawnSync(process.execPath, [BUILD_SCRIPT, "--if-stale"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`segraph のビルドに失敗しました: ${res.stderr || res.stdout}`);
  }
}

export function runSegraphCli(args, cwd = REPO_ROOT) {
  const t0 = performance.now();
  const res = spawnSync(process.execPath, [CLI_DIST, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const elapsedMs = Math.round(performance.now() - t0);
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    elapsedMs,
  };
}

function safeParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function summarizeGraphJson(text) {
  const parsed = safeParseJson(text);
  if (!parsed || typeof parsed !== "object") {
    return {
      nodeCount: 0,
      nodeTypes: [],
      paramCount: 0,
      variantNames: [],
      durationSec: null,
      loop: null,
    };
  }
  const nodes = parsed.nodes && typeof parsed.nodes === "object" ? Object.values(parsed.nodes) : [];
  const nodeTypes = [...new Set(nodes.map((n) => (n && typeof n.type === "string" ? n.type : "")).filter(Boolean))].sort();
  const params = parsed.params && typeof parsed.params === "object" ? Object.keys(parsed.params) : [];
  const variants = parsed.variants && typeof parsed.variants === "object" ? Object.keys(parsed.variants).sort() : [];
  const durationSec = typeof parsed.audio?.duration === "number" ? parsed.audio.duration : null;
  const loop = typeof parsed.audio?.loop === "boolean" ? parsed.audio.loop : null;
  return {
    nodeCount: nodes.length,
    nodeTypes,
    paramCount: params.length,
    variantNames: variants,
    durationSec,
    loop,
  };
}

function pickBestBaselineIteration(traceEntries) {
  if (!Array.isArray(traceEntries) || traceEntries.length === 0) return null;
  let best = traceEntries[0];
  for (const e of traceEntries.slice(1)) {
    const bestG1 = best.gate1?.passed ? 1 : 0;
    const curG1 = e.gate1?.passed ? 1 : 0;
    const bestScore = best.gate3?.weightedScore ?? best.gate1?.minScore ?? 0;
    const curScore = e.gate3?.weightedScore ?? e.gate1?.minScore ?? 0;
    if (curG1 > bestG1 || (curG1 === bestG1 && curScore >= bestScore)) {
      best = e;
    }
  }
  return best.iteration;
}

/**
 * 1 イテレーション分の Gate 1 評価・成果物生成・ブラインドパッケージ作成を実行する。
 */
export function evaluateSegraphIteration({
  runDir,
  task,
  defaults,
  graphFile,
  iteration,
  traceEntries = [],
}) {
  ensureSegraphBuilt();

  const absRunDir = resolve(runDir);
  const absGraphSrc = resolve(graphFile);
  if (!existsSync(absGraphSrc)) {
    throw new Error(`グラフファイルが見つかりません: ${absGraphSrc}`);
  }

  const iterDir = join(absRunDir, `iter-${iteration}`);
  const renderDir = join(iterDir, "render");
  const criticPackDir = join(iterDir, "critic-pack");
  mkdirSync(renderDir, { recursive: true });
  mkdirSync(criticPackDir, { recursive: true });

  // グラフのスナップショットを保存（後から差分・再現確認できるようにする）
  const graphText = readFileSync(absGraphSrc, "utf8");
  const graphSnapshot = join(iterDir, "graph.se.json");
  if (resolve(graphSnapshot) !== absGraphSrc) {
    writeFileSync(graphSnapshot, graphText, "utf8");
  }
  const graphSha256 = sha256Hex(graphText);
  const graphSummary = summarizeGraphJson(graphText);

  const constraints = task.constraints ?? {};
  const minScore = constraints.minScore ?? defaults.minGate1Score ?? 80;
  const maxLeadMs = constraints.maxLeadMs ?? 5.0;
  const maxMonoLossDb = constraints.maxMonoLossDb ?? 3.0;
  const maxVariantLufsDiff = constraints.maxVariantLufsDiff;
  const maxFileKb = constraints.maxFileKb;
  const requireZeroWarnings = defaults.requireZeroWarnings ?? true;

  // 1. validate
  const validateRes = runSegraphCli(["validate", graphSnapshot]);
  const validateOk = validateRes.status === 0;

  // 2. render（全バリアント・layers・zoom）
  const renderArgs = ["render", graphSnapshot, "--all-variants", "--out", renderDir];
  if (task.inspection?.layers !== false) renderArgs.push("--layers");
  if (typeof task.inspection?.zoom === "string" && task.inspection.zoom.trim() !== "") {
    renderArgs.push("--zoom", task.inspection.zoom.trim());
  }
  const renderRes = validateOk ? runSegraphCli(renderArgs) : { status: 1, stdout: "", stderr: "validate failed", elapsedMs: 0 };

  // 3. audit --all-variants --json
  const auditArgs = [
    "audit",
    graphSnapshot,
    "--all-variants",
    "--min-score",
    String(minScore),
    "--max-lead-ms",
    String(maxLeadMs),
    "--max-mono-loss",
    String(maxMonoLossDb),
    "--json",
  ];
  if (maxFileKb !== undefined) auditArgs.push("--max-file-kb", String(maxFileKb));
  if (maxVariantLufsDiff !== undefined) auditArgs.push("--max-variant-lufs-diff", String(maxVariantLufsDiff));
  if (requireZeroWarnings) auditArgs.push("--strict");

  const auditRes = validateOk ? runSegraphCli(auditArgs) : { status: 1, stdout: "", stderr: "validate failed", elapsedMs: 0 };
  const auditJson = safeParseJson(auditRes.stdout);

  // 4. score --all-variants --json
  const scoreRes = validateOk
    ? runSegraphCli(["score", graphSnapshot, "--all-variants", "--json"])
    : { status: 1, stdout: "", stderr: "validate failed", elapsedMs: 0 };
  const scoreJson = safeParseJson(scoreRes.stdout);

  // 5. compare --all-variants（バリアントがある場合：常に全尺を出力し、zoom 指定時は別ファイルで拡大版も出力）
  const comparePngPath = join(renderDir, "compare-variants.png");
  let hasComparePng = false;
  if (validateOk && renderRes.status === 0 && graphSummary.variantNames.length > 0) {
    const cmpRes = runSegraphCli(["compare", graphSnapshot, "--all-variants", "--out", comparePngPath]);
    hasComparePng = cmpRes.status === 0 && existsSync(comparePngPath);
    if (typeof task.inspection?.zoom === "string" && task.inspection.zoom.trim() !== "") {
      const compareZoomPath = join(renderDir, "compare-variants.zoom.png");
      runSegraphCli(["compare", graphSnapshot, "--all-variants", "--zoom", task.inspection.zoom.trim(), "--out", compareZoomPath]);
    }
  }

  // 制約チェック
  const constraintViolations = [];
  if (!validateOk) {
    constraintViolations.push(`validate failed: ${(validateRes.stderr || validateRes.stdout).trim().split("\n")[0] ?? "E_VALIDATE"}`);
  }
  if (validateOk && renderRes.status !== 0) {
    constraintViolations.push(`render failed: ${(renderRes.stderr || renderRes.stdout).trim().split("\n")[0] ?? "E_RENDER"}`);
  }
  if (typeof constraints.loop === "boolean" && graphSummary.loop !== constraints.loop) {
    constraintViolations.push(`audio.loop は ${constraints.loop} 必須（実際: ${String(graphSummary.loop)}）`);
  }
  if (Array.isArray(constraints.durationRangeSec) && constraints.durationRangeSec.length === 2) {
    const [dMin, dMax] = constraints.durationRangeSec;
    if (graphSummary.durationSec === null || graphSummary.durationSec < dMin || graphSummary.durationSec > dMax) {
      constraintViolations.push(`audio.duration は ${dMin}〜${dMax}s の範囲必須（実際: ${String(graphSummary.durationSec)}s）`);
    }
  }
  if (Array.isArray(constraints.requiredVariants)) {
    for (const reqV of constraints.requiredVariants) {
      if (!graphSummary.variantNames.includes(reqV)) {
        constraintViolations.push(`必須バリアント "${reqV}" が未定義です`);
      }
    }
  }
  const variantSlotCount = Math.max(1, 1 + graphSummary.variantNames.length);
  const perVariantDspMs = auditRes.status <= 1 ? Math.round(auditRes.elapsedMs / variantSlotCount) : renderRes.elapsedMs;
  if (typeof constraints.maxRenderMs === "number" && perVariantDspMs > constraints.maxRenderMs) {
    constraintViolations.push(`単体バリアント DSP レンダー時間上限超過（${perVariantDspMs}ms/variant > ${constraints.maxRenderMs}ms; 診断PNG込み全バリアント合計 ${renderRes.elapsedMs}ms）`);
  }

  // audit & score エントリ統合
  const auditEntries = Array.isArray(auditJson?.entries) ? auditJson.entries : [];
  const scoreEntries = Array.isArray(scoreJson?.results) ? scoreJson.results : [];
  const scoreByVariant = new Map(scoreEntries.map((s) => [s.variant ?? "default", s]));

  const variants = auditEntries.map((e) => {
    const vName = e.variant ?? "default";
    const sc = scoreByVariant.get(vName);
    return {
      name: vName,
      ok: Boolean(e.ok),
      score: e.score,
      grade: e.grade,
      breakdown: sc?.breakdown ?? null,
      lufs: e.lufs,
      truePeakDbtp: e.truePeakDbtp,
      monoLossDb: e.monoLossDb,
      phoneLossDb: e.phoneLossDb,
      leadingSilenceMs: e.leadingSilenceMs,
      wavBytes: e.wavBytes,
      warnings: Array.isArray(e.warnings) ? e.warnings : [],
      warningDetails: Array.isArray(e.warningDetails) ? e.warningDetails : [],
      suggestions: Array.isArray(sc?.suggestions) ? sc.suggestions : [],
      violations: Array.isArray(e.violations) ? e.violations : [],
    };
  });

  const allWarnings = [...new Set(variants.flatMap((v) => v.warnings))].sort();
  for (const v of variants) {
    for (const vio of v.violations) {
      constraintViolations.push(`[${v.name}] ${vio}`);
    }
  }
  if (Array.isArray(auditJson?.variantSpreadViolations)) {
    for (const sv of auditJson.variantSpreadViolations) {
      constraintViolations.push(String(sv));
    }
  }

  const minVariantScore = variants.length > 0 ? Math.min(...variants.map((v) => v.score)) : 0;
  const avgVariantScore =
    variants.length > 0 ? Math.round(variants.reduce((a, v) => a + v.score, 0) / variants.length) : 0;
  const maxWavBytes = variants.length > 0 ? Math.max(...variants.map((v) => v.wavBytes)) : 0;
  const auditOk = Boolean(auditJson?.ok) && auditRes.status === 0;
  const gate1Passed = validateOk && renderRes.status === 0 && auditOk && constraintViolations.length === 0;

  // Critic 用ブラインド成果物ステージング（*.se.json や設計意図は絶対に入れない）
  const criticFiles = [];
  if (existsSync(renderDir)) {
    for (const entry of readdirSync(renderDir).sort()) {
      if (entry.endsWith(".wav") || entry.endsWith(".png") || entry.endsWith(".stats.json")) {
        const src = join(renderDir, entry);
        const dst = join(criticPackDir, entry);
        copyFileSync(src, dst);
        criticFiles.push(relative(absRunDir, dst));
      }
    }
  }

  // 匿名ペアワイズ A/B ペア構築（iteration >= 2 でベースラインが存在する場合）
  let abPairInfo = null;
  const baselineIter = iteration >= 2 ? pickBestBaselineIteration(traceEntries) : null;
  if (baselineIter !== null && renderRes.status === 0) {
    const baseRenderDir = join(absRunDir, `iter-${baselineIter}`, "render");
    const baseDefaultWav = join(baseRenderDir, "graph.wav");
    const candDefaultWav = join(renderDir, "graph.wav");
    if (existsSync(baseDefaultWav) && existsSync(candDefaultWav)) {
      const candidateSlot = deterministicBlindSlot(basename(absRunDir), iteration);
      const baselineSlot = candidateSlot === "A" ? "B" : "A";
      const blindDir = join(absRunDir, "blind", `iter-${iteration}`);
      const slotADir = join(blindDir, "A");
      const slotBDir = join(blindDir, "B");
      const privateDir = join(absRunDir, "private");
      mkdirSync(slotADir, { recursive: true });
      mkdirSync(slotBDir, { recursive: true });
      mkdirSync(privateDir, { recursive: true });

      const copySlotAssets = (srcDir, dstDir, slotLabel) => {
        const copied = [];
        for (const f of readdirSync(srcDir).sort()) {
          if (f.endsWith(".wav") || f.endsWith(".sheet.png") || f.endsWith(".stats.json")) {
            const renamed = f.replace(/^graph/, `slot-${slotLabel}`);
            copyFileSync(join(srcDir, f), join(dstDir, renamed));
            copied.push(relative(absRunDir, join(dstDir, renamed)));
          }
        }
        return copied;
      };

      const candDir = candidateSlot === "A" ? slotADir : slotBDir;
      const baseDir = baselineSlot === "A" ? slotADir : slotBDir;
      const candCopied = copySlotAssets(renderDir, candDir, candidateSlot);
      const baseCopied = copySlotAssets(baseRenderDir, baseDir, baselineSlot);

      // 匿名 default WAV 比較シート（A vs B：全尺比較を必ず出力、ループ課題は --loop を付与）
      const slotAWav = join(slotADir, "slot-A.wav");
      const slotBWav = join(slotBDir, "slot-B.wav");
      const abComparePng = join(blindDir, "ab-compare.png");
      let hasAbCompare = false;
      if (existsSync(slotAWav) && existsSync(slotBWav)) {
        const abCmpArgs = ["compare", slotAWav, slotBWav, "--out", abComparePng];
        if (constraints.loop === true) abCmpArgs.push("--loop");
        const abCmpRes = runSegraphCli(abCmpArgs);
        hasAbCompare = abCmpRes.status === 0 && existsSync(abComparePng);
      }

      // 必須バリアントを含む全共有バリアントの匿名 A/B 比較シートも併出（Wave 22）
      const abVariantComparePngs = [];
      for (const vName of graphSummary.variantNames) {
        const vAWav = join(slotADir, `slot-A-${vName}.wav`);
        const vBWav = join(slotBDir, `slot-B-${vName}.wav`);
        if (existsSync(vAWav) && existsSync(vBWav)) {
          const vOut = join(blindDir, `ab-compare-${vName}.png`);
          const vArgs = ["compare", vAWav, vBWav, "--out", vOut];
          if (constraints.loop === true) vArgs.push("--loop");
          const vRes = runSegraphCli(vArgs);
          if (vRes.status === 0 && existsSync(vOut)) {
            abVariantComparePngs.push(relative(absRunDir, vOut));
          }
        }
      }

      const abMapPath = join(privateDir, `iter-${iteration}.ab-map.json`);
      const abMap = {
        iteration,
        baselineIteration: baselineIter,
        candidateSlot,
        baselineSlot,
        blindDir: relative(absRunDir, blindDir),
      };
      writeFileSync(abMapPath, `${JSON.stringify(abMap, null, 2)}\n`, "utf8");

      abPairInfo = {
        blindDir: relative(absRunDir, blindDir),
        abComparePng: hasAbCompare ? relative(absRunDir, abComparePng) : null,
        abVariantComparePngs,
        slotAFiles: candidateSlot === "A" ? candCopied : baseCopied,
        slotBFiles: candidateSlot === "B" ? candCopied : baseCopied,
      };
    }
  }

  const gate1 = {
    passed: gate1Passed,
    validateOk,
    renderOk: renderRes.status === 0,
    auditOk,
    minScore: minVariantScore,
    avgScore: avgVariantScore,
    warnings: allWarnings,
    constraintViolations,
    renderMs: perVariantDspMs,
    totalRenderWithSheetsMs: renderRes.elapsedMs,
    maxWavBytes,
    hasComparePng,
    variants,
  };

  // 中間評価結果を iter-<n>/gate1.json へ保存（record-critic 時に参照）
  const evalRecord = {
    iteration,
    graphPath: relative(absRunDir, graphSnapshot),
    graphSha256,
    graphSummary,
    gate1,
    criticPackDir: relative(absRunDir, criticPackDir),
    criticFiles,
    abPair: abPairInfo,
  };
  writeFileSync(join(iterDir, "gate1.json"), `${JSON.stringify(evalRecord, null, 2)}\n`, "utf8");

  return evalRecord;
}

export function fileSizeOrZero(p) {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}
