#!/usr/bin/env node
// 自己改善ループ 共通プロトコル CLI（v1・segraph アダプタ＆定常運用エンジン搭載）
// Usage:
//   pnpm self-improve validate-suite [benchmarks/suite.json] [--policy benchmarks/ops-policy.json]
//   pnpm self-improve init-run --task <taskId> [--mode sheet_only|multimodal] [--run-id <id>] [--suite benchmarks/suite.json] [--out out/self-improve/runs]
//   pnpm self-improve eval --run <runDir> --graph <file.se.json> --iteration <n> [--hypothesis "..."]
//   pnpm self-improve record-critic --run <runDir> --iteration <n> --file <critic.json>
//   pnpm self-improve record-friction --run <runDir> --file <friction.json>
//   pnpm self-improve triage --runs <runsDir> [--resolved benchmarks/resolved-clusters.json] [--all] [--out <backlog.json>] [--md <backlog.md>]
//   pnpm self-improve review-html --run <runDir|runsDir> [--labels benchmarks/calibration.jsonl] [--unlabeled-only] [--out <review.html>]
//   pnpm self-improve calibrate --runs <runsDir> --labels <calibration.jsonl> [--json]
//   pnpm self-improve status [--suite ...] [--policy ...] [--runs ...] [--history ...] [--labels ...] [--resolved ...] [--json]
//   pnpm self-improve next-plan [--profile daily_patrol|weekly_goal|health_check] [--json]
//   pnpm self-improve snapshot-history [--runs out/self-improve/runs] [--out benchmarks/history.jsonl] [--json]
//   pnpm self-improve digest [--profile daily_patrol|weekly_goal|health_check] [--out out/self-improve/patrol-digest.md] [--json]
//   pnpm self-improve prune [--runs out/self-improve/runs] [--history benchmarks/history.jsonl] [--keep-last 20] [--apply] [--json]

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  buildHistoryEntryFromRun,
  computeNextPatrolPlan,
  computeOpsStatus,
  formatPatrolDigestMarkdown,
  formatStatusText,
  mergeHistoryRecords,
  planPruneRuns,
  validateOpsPolicy,
} from "./ops.mjs";
import {
  PERCEPTION_MODES,
  PROTOCOL_SCHEMA_VERSION,
  buildTriageBacklog,
  computeCalibrationReport,
  computeWeightedRubricScore,
  detectAutoEvalGap,
  formatTriageMarkdown,
  resolveIterationDecision,
  unblindAbResult,
  validateBenchmarkSuite,
  validateCriticReport,
  validateFrictionReport,
} from "./protocol.mjs";
import { buildReviewHtmlForRuns } from "./review-html.mjs";
import { evaluateSegraphIteration } from "./segraph-adapter.mjs";

function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

function readJsonl(p) {
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function discoverRunDirs(targetPath) {
  const abs = resolve(targetPath);
  if (existsSync(join(abs, "manifest.json"))) return [abs];
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return [];
  return readdirSync(abs)
    .sort()
    .map((d) => join(abs, d))
    .filter((d) => statSync(d).isDirectory() && existsSync(join(d, "manifest.json")));
}

function loadRuns(runsPath) {
  const dirs = discoverRunDirs(runsPath);
  return dirs.map((dir) => {
    const manifest = readJson(join(dir, "manifest.json"));
    const trace = readJsonl(join(dir, "trace.jsonl"));
    const frictionPath = join(dir, "friction.json");
    const frictionDoc = existsSync(frictionPath) ? readJson(frictionPath) : { items: [] };
    return {
      runDir: dir,
      runId: manifest.runId ?? basename(dir),
      tool: manifest.tool ?? "segraph",
      taskId: manifest.task?.id ?? manifest.taskId ?? "unknown",
      manifest,
      trace,
      frictionItems: Array.isArray(frictionDoc.items) ? frictionDoc.items : [],
    };
  });
}

function loadResolvedClusters(pathStr, disabled = false) {
  if (disabled || !pathStr) return [];
  const abs = resolve(pathStr);
  if (!existsSync(abs)) return [];
  const doc = readJson(abs);
  if (Array.isArray(doc)) return doc;
  if (Array.isArray(doc.resolved)) return doc.resolved;
  return [];
}

function loadOpsPolicy(policyPath) {
  const abs = resolve(policyPath);
  if (!existsSync(abs)) {
    throw new Error(`運用ポリシーファイルが見つかりません: ${abs}`);
  }
  const policy = readJson(abs);
  const check = validateOpsPolicy(policy);
  if (!check.ok) {
    throw new Error(`運用ポリシー検証エラー (${abs}): ${check.errors.join("; ")}`);
  }
  return policy;
}

function getGitShortHead() {
  try {
    const res = spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" });
    if (res.status === 0 && res.stdout) {
      const s = res.stdout.trim();
      return s || null;
    }
  } catch {
    // git が使えない環境でも失敗させない
  }
  return null;
}

function loadOpsContext(values) {
  const suitePath = resolve(values.suite);
  const suite = readJson(suitePath);
  const suiteCheck = validateBenchmarkSuite(suite);
  if (!suiteCheck.ok) {
    throw new Error(`スイート検証エラー (${suitePath}): ${suiteCheck.errors.join("; ")}`);
  }
  const policy = loadOpsPolicy(values.policy);
  const runs = loadRuns(values.runs);
  const history = readJsonl(resolve(values.history));
  const calibrationLabels = readJsonl(resolve(values.labels));
  const resolvedClusters = loadResolvedClusters(values.resolved, false);
  const triage = buildTriageBacklog(runs, { tool: suite.tool ?? "segraph", resolvedClusters });
  return { suite, policy, runs, history, calibrationLabels, resolvedClusters, triage };
}

function cmdValidateSuite(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      policy: { type: "string" },
    },
  });
  const suitePath = resolve(positionals[0] ?? "benchmarks/suite.json");
  if (!existsSync(suitePath)) {
    console.error(`ERR: スイートファイルが見つかりません: ${suitePath}`);
    return 1;
  }
  const suite = readJson(suitePath);
  const res = validateBenchmarkSuite(suite);
  if (!res.ok) {
    console.error(`NG: ${suitePath} の検証に失敗しました (${res.errors.length} 件):`);
    for (const err of res.errors) console.error(`  - ${err}`);
    return 1;
  }

  let policyInfo = "";
  const policyCandidate = values.policy ?? "benchmarks/ops-policy.json";
  const policyPath = resolve(policyCandidate);
  if (values.policy || existsSync(policyPath)) {
    if (!existsSync(policyPath)) {
      console.error(`ERR: 運用ポリシーファイルが見つかりません: ${policyPath}`);
      return 1;
    }
    const policy = readJson(policyPath);
    const pRes = validateOpsPolicy(policy);
    if (!pRes.ok) {
      console.error(`NG: ${policyPath} の検証に失敗しました (${pRes.errors.length} 件):`);
      for (const err of pRes.errors) console.error(`  - ${err}`);
      return 1;
    }
    policyInfo = `, policy=${policy.policyId}`;
  }

  const devCount = suite.tasks.filter((t) => t.split === "dev").length;
  const holdoutCount = suite.tasks.filter((t) => t.split === "holdout").length;
  console.log(
    `OK: ${suitePath} (${suite.suiteId}, tool=${suite.tool}, dev=${devCount}, holdout=${holdoutCount}${policyInfo})`,
  );
  return 0;
}

function cmdInitRun(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      task: { type: "string" },
      mode: { type: "string" },
      "run-id": { type: "string" },
      suite: { type: "string", default: "benchmarks/suite.json" },
      out: { type: "string", default: "out/self-improve/runs" },
      json: { type: "boolean", default: false },
    },
  });

  if (!values.task) {
    console.error("ERR: --task <taskId> を指定してください。");
    return 1;
  }
  const suitePath = resolve(values.suite);
  const suite = readJson(suitePath);
  const check = validateBenchmarkSuite(suite);
  if (!check.ok) {
    console.error(`ERR: スイート検証エラー: ${check.errors.join("; ")}`);
    return 1;
  }
  const task = suite.tasks.find((t) => t.id === values.task);
  if (!task) {
    console.error(`ERR: task "${values.task}" が ${suitePath} に見つかりません。`);
    return 1;
  }
  const mode = values.mode ?? suite.defaults.perceptionMode ?? "sheet_only";
  if (!PERCEPTION_MODES.includes(mode)) {
    console.error(`ERR: --mode は ${PERCEPTION_MODES.join(" | ")} を指定してください。`);
    return 1;
  }

  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const runId = values["run-id"] ?? `${stamp}-${task.id}`;
  const runDir = resolve(values.out, runId);
  mkdirSync(runDir, { recursive: true });

  const manifest = {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    tool: suite.tool,
    suiteId: suite.suiteId,
    runId,
    perceptionMode: mode,
    createdAt: new Date().toISOString(),
    defaults: suite.defaults,
    task,
  };
  writeFileSync(join(runDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(
    join(runDir, "friction.json"),
    `${JSON.stringify({ schemaVersion: PROTOCOL_SCHEMA_VERSION, tool: suite.tool, runId, taskId: task.id, items: [] }, null, 2)}\n`,
    "utf8",
  );
  if (!existsSync(join(runDir, "trace.jsonl"))) {
    writeFileSync(join(runDir, "trace.jsonl"), "", "utf8");
  }

  // ブラインド Critic へ渡すお題ブリーフ（グラフや実装情報を一切含まない）
  const criticBrief = {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    runId,
    taskId: task.id,
    title: task.title,
    prompt: task.prompt,
    constraints: task.constraints,
    rubric: task.rubric,
    mustNot: task.mustNot,
  };
  writeFileSync(join(runDir, "critic-brief.json"), `${JSON.stringify(criticBrief, null, 2)}\n`, "utf8");

  if (values.json) {
    console.log(JSON.stringify({ ok: true, runId, runDir, perceptionMode: mode, taskId: task.id }, null, 2));
  } else {
    console.log(`INIT: ${runDir} (task=${task.id}, mode=${mode})`);
  }
  return 0;
}

async function cmdEval(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      run: { type: "string" },
      graph: { type: "string" },
      iteration: { type: "string" },
      hypothesis: { type: "string", default: "" },
      json: { type: "boolean", default: false },
    },
  });

  if (!values.run || !values.graph || !values.iteration) {
    console.error("ERR: --run <runDir> --graph <file.se.json> --iteration <n> が必要です。");
    return 1;
  }
  const iteration = Number(values.iteration);
  if (!Number.isInteger(iteration) || iteration < 1) {
    console.error("ERR: --iteration は 1 以上の整数です。");
    return 1;
  }

  const runDir = resolve(values.run);
  const manifest = readJson(join(runDir, "manifest.json"));
  const traceEntries = readJsonl(join(runDir, "trace.jsonl"));

  const evalRes = await evaluateSegraphIteration({
    runDir,
    task: manifest.task,
    defaults: manifest.defaults,
    graphFile: values.graph,
    iteration,
    traceEntries,
  });

  // hypothesis も iter-<n>/gate1.json に併記
  const gate1Path = join(runDir, `iter-${iteration}`, "gate1.json");
  const enriched = { ...evalRes, hypothesis: values.hypothesis };
  writeFileSync(gate1Path, `${JSON.stringify(enriched, null, 2)}\n`, "utf8");

  if (values.json) {
    console.log(JSON.stringify(enriched, null, 2));
  } else {
    const g1 = evalRes.gate1;
    console.log(
      `EVAL iter-${iteration} [${manifest.task.id}]: Gate1=${g1.passed ? "PASS" : "FAIL"} minScore=${g1.minScore} avgScore=${g1.avgScore} warnings=${g1.warnings.length} render=${g1.renderMs}ms`,
    );
    if (g1.constraintViolations.length > 0) {
      for (const v of g1.constraintViolations) console.log(`  - violation: ${v}`);
    }
    console.log(`  critic-pack: ${join(runDir, evalRes.criticPackDir)}`);
    if (evalRes.abPair) {
      console.log(`  blind-ab:    ${join(runDir, evalRes.abPair.blindDir)}`);
    }
  }
  return 0;
}

function cmdRecordCritic(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      run: { type: "string" },
      iteration: { type: "string" },
      file: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });

  if (!values.run || !values.iteration || !values.file) {
    console.error("ERR: --run <runDir> --iteration <n> --file <critic.json> が必要です。");
    return 1;
  }
  const iteration = Number(values.iteration);
  const runDir = resolve(values.run);
  const manifest = readJson(join(runDir, "manifest.json"));
  const gate1Path = join(runDir, `iter-${iteration}`, "gate1.json");
  if (!existsSync(gate1Path)) {
    console.error(`ERR: 先に eval を実行してください（${gate1Path} がありません）。`);
    return 1;
  }
  const evalData = readJson(gate1Path);
  const abMapPath = join(runDir, "private", `iter-${iteration}.ab-map.json`);
  const hasAbMap = existsSync(abMapPath);
  const abMap = hasAbMap ? readJson(abMapPath) : null;

  const criticRaw = readJson(resolve(values.file));
  const check = validateCriticReport(criticRaw, manifest.task, { requireAb: hasAbMap });
  if (!check.ok) {
    console.error(`ERR: Critic レポート検証失敗:`);
    for (const e of check.errors) console.error(`  - ${e}`);
    return 1;
  }

  const weightedScore = computeWeightedRubricScore(manifest.task.rubric, criticRaw.rubricScores);
  const unblindedAb = hasAbMap ? unblindAbResult(criticRaw.ab, abMap) : null;

  const gate3 = {
    rubricScores: criticRaw.rubricScores,
    weightedScore,
    mustNotViolations: criticRaw.mustNotViolations,
    verdict: criticRaw.verdict,
    audioEvidence: criticRaw.audioEvidence,
    actionableFeedback: criticRaw.actionableFeedback,
    ab: unblindedAb,
  };

  const prevTrace = readJsonl(join(runDir, "trace.jsonl")).filter((e) => e.iteration !== iteration);
  const decision = resolveIterationDecision({
    gate1: evalData.gate1,
    gate3,
    previousEntries: prevTrace,
    maxIterations: manifest.defaults?.maxIterations ?? 5,
    pivotAfterStagnant: manifest.defaults?.pivotAfterStagnant ?? 2,
    iteration,
  });

  const traceEntry = {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    tool: manifest.tool,
    runId: manifest.runId,
    taskId: manifest.task.id,
    iteration,
    timestamp: new Date().toISOString(),
    perceptionMode: manifest.perceptionMode,
    graphPath: evalData.graphPath,
    graphSha256: evalData.graphSha256,
    graphSummary: evalData.graphSummary,
    hypothesis: evalData.hypothesis ?? "",
    gate1: evalData.gate1,
    gate2: null,
    gate3,
    decision,
  };

  // 同じ iteration の重複書き直しを避けるためクリーン再書き込み
  const nextTrace = [...prevTrace, traceEntry].sort((a, b) => a.iteration - b.iteration);
  writeFileSync(
    join(runDir, "trace.jsonl"),
    `${nextTrace.map((e) => JSON.stringify(e)).join("\n")}\n`,
    "utf8",
  );
  writeFileSync(join(runDir, `iter-${iteration}`, "critic-recorded.json"), `${JSON.stringify(gate3, null, 2)}\n`, "utf8");

  // 自動 eval_gap 検出
  const autoGap = detectAutoEvalGap({
    taskId: manifest.task.id,
    iteration,
    gate1: evalData.gate1,
    gate3,
    evidencePaths: evalData.criticFiles ?? [],
  });
  if (autoGap) {
    const frictionPath = join(runDir, "friction.json");
    const frictionDoc = existsSync(frictionPath)
      ? readJson(frictionPath)
      : { schemaVersion: PROTOCOL_SCHEMA_VERSION, tool: manifest.tool, runId: manifest.runId, taskId: manifest.task.id, items: [] };
    const filtered = (frictionDoc.items ?? []).filter((it) => it.id !== autoGap.id);
    frictionDoc.items = [...filtered, autoGap];
    writeFileSync(frictionPath, `${JSON.stringify(frictionDoc, null, 2)}\n`, "utf8");
  }

  if (values.json) {
    console.log(JSON.stringify({ ok: true, traceEntry, autoEvalGap: autoGap }, null, 2));
  } else {
    const abStr = unblindedAb ? ` AB=${unblindedAb.winner} (blind:${unblindedAb.blindChoice})` : "";
    console.log(
      `CRITIC iter-${iteration} [${manifest.task.id}]: verdict=${gate3.verdict} weighted=${weightedScore}/100${abStr} -> decision=${decision}`,
    );
    if (autoGap) {
      console.log(`  [AUTO eval_gap]: ${autoGap.summary}`);
    }
  }
  return 0;
}

function cmdRecordFriction(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      run: { type: "string" },
      file: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });

  if (!values.run || !values.file) {
    console.error("ERR: --run <runDir> --file <friction-items.json> が必要です。");
    return 1;
  }
  const runDir = resolve(values.run);
  const manifest = readJson(join(runDir, "manifest.json"));
  const incoming = readJson(resolve(values.file));
  const normalized = Array.isArray(incoming)
    ? { schemaVersion: PROTOCOL_SCHEMA_VERSION, tool: manifest.tool, runId: manifest.runId, taskId: manifest.task.id, items: incoming }
    : { schemaVersion: PROTOCOL_SCHEMA_VERSION, tool: manifest.tool, runId: manifest.runId, taskId: manifest.task.id, ...incoming };

  const check = validateFrictionReport(normalized);
  if (!check.ok) {
    console.error("ERR: friction 検証失敗:");
    for (const e of check.errors) console.error(`  - ${e}`);
    return 1;
  }

  const frictionPath = join(runDir, "friction.json");
  const existing = existsSync(frictionPath)
    ? readJson(frictionPath)
    : { schemaVersion: PROTOCOL_SCHEMA_VERSION, tool: manifest.tool, runId: manifest.runId, taskId: manifest.task.id, items: [] };

  const byId = new Map((existing.items ?? []).map((it) => [it.id, it]));
  for (const item of normalized.items) byId.set(item.id, item);
  const merged = {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    tool: manifest.tool,
    runId: manifest.runId,
    taskId: manifest.task.id,
    items: [...byId.values()],
  };
  writeFileSync(frictionPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");

  if (values.json) {
    console.log(JSON.stringify({ ok: true, count: merged.items.length, frictionPath }, null, 2));
  } else {
    console.log(`FRICTION [${manifest.task.id}]: 累計 ${merged.items.length} 件を ${frictionPath} へ保存しました。`);
  }
  return 0;
}

function cmdTriage(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      runs: { type: "string", default: "out/self-improve/runs" },
      resolved: { type: "string", default: "benchmarks/resolved-clusters.json" },
      all: { type: "boolean", default: false },
      out: { type: "string" },
      md: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });

  const runs = loadRuns(values.runs);
  if (runs.length === 0) {
    console.error(`ERR: ${resolve(values.runs)} に run が見つかりません。`);
    return 1;
  }

  const resolvedClusters = loadResolvedClusters(values.resolved, values.all);
  const triage = buildTriageBacklog(runs, { tool: runs[0].tool ?? "segraph", resolvedClusters });
  const mdText = formatTriageMarkdown(triage);

  if (values.out) {
    const outPath = resolve(values.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(triage, null, 2)}\n`, "utf8");
  }
  if (values.md) {
    const mdPath = resolve(values.md);
    mkdirSync(dirname(mdPath), { recursive: true });
    writeFileSync(mdPath, mdText, "utf8");
  }

  if (values.json) {
    console.log(JSON.stringify(triage, null, 2));
  } else {
    console.log(mdText);
  }
  return 0;
}

function cmdReviewHtml(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      run: { type: "string", default: "out/self-improve/runs" },
      labels: { type: "string", default: "benchmarks/calibration.jsonl" },
      "unlabeled-only": { type: "boolean", default: false },
      out: { type: "string", default: "out/self-improve/human-review.html" },
    },
  });

  const runDirs = discoverRunDirs(values.run);
  if (runDirs.length === 0) {
    console.error(`ERR: ${resolve(values.run)} に run が見つかりません。`);
    return 1;
  }
  const labels = readJsonl(resolve(values.labels));
  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  const res = buildReviewHtmlForRuns(runDirs, outPath, {
    labels,
    unlabeledOnly: values["unlabeled-only"],
  });
  const suffix = values["unlabeled-only"] ? ", unlabeled-only" : "";
  console.log(`REVIEW HTML: ${res.outPath} (${res.runCount} runs, ${res.pairCount} pairs${suffix})`);
  return 0;
}

function cmdCalibrate(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      runs: { type: "string", default: "out/self-improve/runs" },
      labels: { type: "string", default: "benchmarks/calibration.jsonl" },
      json: { type: "boolean", default: false },
    },
  });

  const runs = loadRuns(values.runs);
  const labels = readJsonl(resolve(values.labels));
  const report = computeCalibrationReport(runs, labels);
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `CALIBRATE: labels=${report.labeledCount} matched=${report.matchedCount} AB_agree=${report.abAgreement ?? "-"} PASS_agree=${report.passAgreement ?? "-"} Gate1_rho=${report.gate1HumanSpearman ?? "-"} Critic_rho=${report.criticHumanSpearman ?? "-"} needsCalibration=${report.needsCalibration}`,
    );
  }
  return report.needsCalibration ? 2 : 0;
}

const COMMON_OPS_OPTIONS = {
  suite: { type: "string", default: "benchmarks/suite.json" },
  policy: { type: "string", default: "benchmarks/ops-policy.json" },
  runs: { type: "string", default: "out/self-improve/runs" },
  history: { type: "string", default: "benchmarks/history.jsonl" },
  labels: { type: "string", default: "benchmarks/calibration.jsonl" },
  resolved: { type: "string", default: "benchmarks/resolved-clusters.json" },
  json: { type: "boolean", default: false },
};

function cmdStatus(argv) {
  const { values } = parseArgs({ args: argv, options: COMMON_OPS_OPTIONS });
  const ctx = loadOpsContext(values);
  const status = computeOpsStatus(ctx);
  if (values.json) {
    console.log(JSON.stringify(status, null, 2));
  } else {
    console.log(formatStatusText(status));
  }
  return 0;
}

function cmdNextPlan(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...COMMON_OPS_OPTIONS,
      profile: { type: "string", default: "daily_patrol" },
    },
  });
  const ctx = loadOpsContext(values);
  const plan = computeNextPatrolPlan({
    ...ctx,
    profileName: values.profile,
  });
  if (values.json) {
    console.log(JSON.stringify(plan, null, 2));
  } else {
    console.log(`NEXT PATROL PLAN [${plan.profileName}] (${plan.profileLabel})`);
    console.log("======================================================================");
    if (plan.alerts.length > 0) {
      console.log("Alerts:");
      for (const a of plan.alerts) console.log(`  ! ${a}`);
    }
    if (plan.selectedTasks.length === 0) {
      console.log("Selected Tasks: (none — health check / audit only)");
    } else {
      console.log("Selected Tasks:");
      for (const t of plan.selectedTasks) {
        if (t.action === "resume_run") {
          console.log(`  - [RESUME] ${t.runId} (${t.taskId}, next=iter-${t.nextIteration}): ${t.reason}`);
        } else {
          console.log(
            `  - [NEW]    ${t.taskId} (${t.difficulty}, mode=${t.perceptionMode}, maxIter=${t.maxIterations}, runId=${t.suggestedRunId}): ${t.reason}`,
          );
        }
      }
    }
    if (plan.layer2Candidates.length > 0) {
      console.log("Layer 2 Candidates:");
      for (const c of plan.layer2Candidates) {
        console.log(`  - [${c.status} / ${c.priorityScore}] ${c.clusterKey}: ${c.summary}`);
      }
    }
    if (plan.layer3Candidates.length > 0) {
      console.log("Layer 3 Candidates:");
      for (const c of plan.layer3Candidates) {
        console.log(`  - [${c.status} / ${c.priorityScore}] ${c.clusterKey} (tasks=${c.distinctTasks}): ${c.summary}`);
      }
    }
    if (plan.holdoutVerificationTask) {
      console.log(
        `Holdout Verification: ${plan.holdoutVerificationTask.taskId} (prevRuns=${plan.holdoutVerificationTask.runCount})`,
      );
    }
    console.log("\nPlanned Steps:");
    for (const s of plan.plannedSteps) console.log(`  ${s}`);
  }
  return 0;
}

function cmdSnapshotHistory(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      runs: { type: "string", default: "out/self-improve/runs" },
      out: { type: "string", default: "benchmarks/history.jsonl" },
      json: { type: "boolean", default: false },
    },
  });

  const outPath = resolve(values.out);
  const existing = readJsonl(outPath);
  const runs = loadRuns(values.runs);
  const gitCommit = getGitShortHead();
  const incoming = runs.map((r) => buildHistoryEntryFromRun(r, gitCommit));
  const merged = mergeHistoryRecords(existing, incoming);

  mkdirSync(dirname(outPath), { recursive: true });
  const body = merged.length > 0 ? `${merged.map((r) => JSON.stringify(r)).join("\n")}\n` : "";
  writeFileSync(outPath, body, "utf8");

  const addedCount = Math.max(0, merged.length - existing.length);
  if (values.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          outPath,
          existingCount: existing.length,
          scannedRuns: runs.length,
          totalRecords: merged.length,
          addedCount,
          gitCommit,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `SNAPSHOT HISTORY: ${outPath} (total=${merged.length}, scanned=${runs.length}, added=${addedCount}, commit=${gitCommit ?? "-"})`,
    );
  }
  return 0;
}

function cmdDigest(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...COMMON_OPS_OPTIONS,
      profile: { type: "string", default: "daily_patrol" },
      out: { type: "string", default: "out/self-improve/patrol-digest.md" },
    },
  });

  const ctx = loadOpsContext(values);
  const status = computeOpsStatus(ctx);
  const plan = computeNextPatrolPlan({
    ...ctx,
    profileName: values.profile,
  });
  const md = formatPatrolDigestMarkdown(status, plan);
  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, md, "utf8");

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          outPath,
          profile: plan.profileName,
          selectedTasks: plan.selectedTasks.length,
          alerts: status.alerts.length,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `DIGEST: ${outPath} (profile=${plan.profileName}, tasks=${plan.selectedTasks.length}, alerts=${status.alerts.length})`,
    );
  }
  return 0;
}

function cmdPrune(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      runs: { type: "string", default: "out/self-improve/runs" },
      history: { type: "string", default: "benchmarks/history.jsonl" },
      policy: { type: "string", default: "benchmarks/ops-policy.json" },
      "keep-last": { type: "string" },
      apply: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });

  let keepLast = 20;
  if (values["keep-last"] !== undefined) {
    const parsed = Number(values["keep-last"]);
    if (!Number.isInteger(parsed) || parsed < 1) {
      console.error("ERR: --keep-last は 1 以上の整数で指定してください。");
      return 1;
    }
    keepLast = parsed;
  } else if (existsSync(resolve(values.policy))) {
    const policy = loadOpsPolicy(values.policy);
    keepLast = policy.guardrails?.retentionKeepLastRuns ?? 20;
  }

  const runs = loadRuns(values.runs);
  const history = readJsonl(resolve(values.history));
  const plan = planPruneRuns(runs, history, keepLast);

  const removed = [];
  if (values.apply) {
    for (const item of plan.removable) {
      rmSync(item.runDir, { recursive: true, force: true });
      removed.push(item.runId);
    }
  }

  const result = {
    mode: values.apply ? "apply" : "dry-run",
    ...plan,
    removed,
  };

  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `PRUNE (${result.mode}): total=${plan.totalRuns} kept=${plan.keptCount} removable=${plan.removable.length} blocked_unsnapshotted=${plan.blockedUnsnapshotted.length} removed=${removed.length}`,
    );
    for (const item of plan.removable) {
      console.log(`  ${values.apply ? "[DELETED]" : "[WOULD DELETE]"} ${item.runId} (${item.taskId})`);
    }
    for (const b of plan.blockedUnsnapshotted) {
      console.log(`  [PROTECTED]    ${b.runId}: ${b.reason}`);
    }
  }
  return 0;
}

const [subcmd, ...rest] = process.argv.slice(2);
const handlers = {
  "validate-suite": cmdValidateSuite,
  "init-run": cmdInitRun,
  eval: cmdEval,
  "record-critic": cmdRecordCritic,
  "record-friction": cmdRecordFriction,
  triage: cmdTriage,
  "review-html": cmdReviewHtml,
  calibrate: cmdCalibrate,
  status: cmdStatus,
  "next-plan": cmdNextPlan,
  "snapshot-history": cmdSnapshotHistory,
  digest: cmdDigest,
  prune: cmdPrune,
};

if (!subcmd || !handlers[subcmd]) {
  console.error(
    `Usage: pnpm self-improve <${Object.keys(handlers).join("|")}> [options]`,
  );
  process.exit(1);
}

try {
  const code = await handlers[subcmd](rest);
  process.exit(code);
} catch (err) {
  console.error(`ERR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
