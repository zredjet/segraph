// 自己改善ループ 定常運用エンジン（ツール非依存・純粋関数中心）
// /schedule 定期巡回および /goal 自律改善キャンペーンの次アクション決定・KPI 台帳・安全プルーニング・ダイジェスト生成を担う。

import { PROTOCOL_SCHEMA_VERSION, computeCalibrationReport } from "./protocol.mjs";

function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * benchmarks/ops-policy.json のスキーマ検証。
 */
export function validateOpsPolicy(policy) {
  const errors = [];
  if (!isRecord(policy)) return { ok: false, errors: ["policy ルートはオブジェクトである必要があります。"] };
  if (policy.schemaVersion !== PROTOCOL_SCHEMA_VERSION) {
    errors.push(`schemaVersion は ${PROTOCOL_SCHEMA_VERSION} である必要があります。`);
  }
  if (typeof policy.tool !== "string" || policy.tool.trim() === "") errors.push("tool が必要です。");
  if (!isRecord(policy.guardrails)) errors.push("guardrails オブジェクトが必要です。");
  if (!isRecord(policy.profiles) || Object.keys(policy.profiles).length === 0) {
    errors.push("profiles に 1 つ以上の運用プロファイルが必要です。");
  } else {
    for (const [name, prof] of Object.entries(policy.profiles)) {
      if (!isRecord(prof)) {
        errors.push(`profiles.${name} はオブジェクトである必要があります。`);
        continue;
      }
      if (!Number.isInteger(prof.maxTasksPerRun) || prof.maxTasksPerRun < 0) {
        errors.push(`profiles.${name}.maxTasksPerRun は 0 以上の整数です。`);
      }
      if (!Number.isInteger(prof.maxIterationsPerTask) || prof.maxIterationsPerTask < 0) {
        errors.push(`profiles.${name}.maxIterationsPerTask は 0 以上の整数です。`);
      }
      if (typeof prof.allowLayer2SkillEdits !== "boolean" || typeof prof.allowLayer3CoreEdits !== "boolean") {
        errors.push(`profiles.${name} の allowLayer2SkillEdits / allowLayer3CoreEdits は boolean です。`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 完了または進行中の run からコンパクトな KPI 履歴レコード（history.jsonl 1 行分）を生成する。
 */
export function buildHistoryEntryFromRun(run, gitCommit = null) {
  const trace = Array.isArray(run.trace) ? run.trace : [];
  const first = trace[0] ?? null;
  const last = trace[trace.length - 1] ?? null;
  const abEntries = trace.filter((e) => e.gate3?.ab);
  const abWins = abEntries.filter((e) => e.gate3.ab.winner === "candidate").length;
  const renderSamples = trace
    .map((e) => e.gate1?.renderMs)
    .filter((n) => typeof n === "number" && Number.isFinite(n));
  const avgRenderMs =
    renderSamples.length > 0
      ? Math.round(renderSamples.reduce((a, b) => a + b, 0) / renderSamples.length)
      : null;

  return {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    tool: run.tool ?? run.manifest?.tool ?? "segraph",
    runId: run.runId,
    taskId: run.taskId,
    split: run.manifest?.task?.split ?? "dev",
    perceptionMode: run.manifest?.perceptionMode ?? first?.perceptionMode ?? "sheet_only",
    createdAt: run.manifest?.createdAt ?? first?.timestamp ?? null,
    completedAt: last?.timestamp ?? run.manifest?.createdAt ?? null,
    gitCommit,
    iterations: trace.length,
    iter1Gate1MinScore: first?.gate1?.minScore ?? null,
    iter1CriticScore: first?.gate3?.weightedScore ?? null,
    finalGate1Passed: last?.gate1?.passed ?? false,
    finalGate1MinScore: last?.gate1?.minScore ?? null,
    finalCriticScore: last?.gate3?.weightedScore ?? null,
    finalCriticVerdict: last?.gate3?.verdict ?? null,
    finalDecision: last?.decision ?? "unrecorded",
    abWins,
    abTotal: abEntries.length,
    avgRenderMs,
    frictionCount: run.frictionItems?.length ?? 0,
  };
}

/**
 * 既存の history.jsonl レコード群と新規 run 抽出レコードを runId 単位で決定的マージする。
 */
export function mergeHistoryRecords(existing, incoming) {
  const map = new Map();
  for (const r of existing ?? []) {
    if (r && typeof r.runId === "string") map.set(r.runId, r);
  }
  for (const r of incoming ?? []) {
    if (!r || typeof r.runId !== "string") continue;
    const prev = map.get(r.runId);
    if (!prev) {
      map.set(r.runId, r);
    } else if (r.iterations > prev.iterations) {
      map.set(r.runId, { ...r, gitCommit: r.gitCommit ?? prev.gitCommit ?? null });
    } else if (r.iterations === prev.iterations) {
      const changed =
        r.finalDecision !== prev.finalDecision ||
        r.finalCriticScore !== prev.finalCriticScore ||
        r.frictionCount !== prev.frictionCount ||
        (!prev.gitCommit && Boolean(r.gitCommit));
      if (changed) {
        map.set(r.runId, { ...r, gitCommit: prev.gitCommit ?? r.gitCommit ?? null });
      }
    }
  }
  return [...map.values()].sort(
    (a, b) =>
      String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) ||
      a.runId.localeCompare(b.runId),
  );
}

/**
 * すべての run に含まれる A/B ペアのうち、まだ calibration.jsonl に人間ラベルが付いていない件数を集計する。
 */
export function findUnlabeledAbPairs(runs, calibrationLabels) {
  const labeledKeys = new Set(
    (calibrationLabels ?? []).map((l) => `${l.runId}:${l.pairId ?? `iter-${l.baselineIteration}-vs-iter-${l.candidateIteration}`}`),
  );
  const unlabeled = [];
  for (const run of runs ?? []) {
    for (const entry of run.trace ?? []) {
      const ab = entry.gate3?.ab;
      if (!ab || typeof ab.comparedAgainstIteration !== "number") continue;
      const pairId = `iter-${ab.comparedAgainstIteration}-vs-iter-${entry.iteration}`;
      const key = `${run.runId}:${pairId}`;
      if (!labeledKeys.has(key)) {
        unlabeled.push({
          runId: run.runId,
          taskId: run.taskId,
          pairId,
          baselineIteration: ab.comparedAgainstIteration,
          candidateIteration: entry.iteration,
          criticWinner: ab.winner,
        });
      }
    }
  }
  return unlabeled;
}

/**
 * 現在の運用状態（カバレッジ・KPI 推移・キャリブレーション健全性・オープン課題）を集計する。
 */
export function computeOpsStatus({ suite, policy, runs, history, calibrationLabels, triage }) {
  const mergedHistory = mergeHistoryRecords(
    history,
    (runs ?? []).map((r) => buildHistoryEntryFromRun(r, null)),
  );
  const calibration = computeCalibrationReport(runs ?? [], calibrationLabels ?? []);
  const unlabeledPairs = findUnlabeledAbPairs(runs ?? [], calibrationLabels ?? []);

  // 課題ごとの最新ラン状況
  const taskCoverage = (suite.tasks ?? []).map((task) => {
    const taskRuns = mergedHistory.filter((h) => h.taskId === task.id);
    const latest = taskRuns[taskRuns.length - 1] ?? null;
    const everPassed = taskRuns.some((h) => h.finalDecision === "accept" || h.finalCriticVerdict === "pass");
    return {
      taskId: task.id,
      title: task.title,
      split: task.split,
      difficulty: task.difficulty,
      runCount: taskRuns.length,
      everPassed,
      latestRunId: latest?.runId ?? null,
      latestAt: latest?.completedAt ?? latest?.createdAt ?? null,
      latestDecision: latest?.finalDecision ?? "never_run",
      latestIterations: latest?.iterations ?? 0,
      latestCriticScore: latest?.finalCriticScore ?? null,
    };
  });

  const devCov = taskCoverage.filter((t) => t.split === "dev");
  const holdoutCov = taskCoverage.filter((t) => t.split === "holdout");
  const completedRuns = mergedHistory.filter((h) => h.iterations > 0);
  const acceptedRuns = completedRuns.filter((h) => h.finalDecision === "accept");
  const firstShotAccepted = acceptedRuns.filter((h) => h.iterations === 1);
  const iter1Scores = completedRuns
    .map((h) => h.iter1CriticScore)
    .filter((n) => typeof n === "number");
  const finalScores = completedRuns
    .map((h) => h.finalCriticScore)
    .filter((n) => typeof n === "number");
  const totalAbWins = completedRuns.reduce((s, h) => s + (h.abWins ?? 0), 0);
  const totalAbPairs = completedRuns.reduce((s, h) => s + (h.abTotal ?? 0), 0);

  const openBacklog = triage?.backlog ?? [];
  const reopenedCount = openBacklog.filter((b) => b.status === "reopened_regression").length;
  const readyL2Count = openBacklog.filter((b) => b.status === "ready_L2").length;
  const readyL3Count = openBacklog.filter((b) => b.status === "ready_L3").length;
  const deferredCount = openBacklog.filter((b) => b.status === "deferred_rule_of_two").length;

  const maxNudge = policy?.guardrails?.maxUnlabeledPairsBeforeNudge ?? 4;
  const alerts = [];
  if (reopenedCount > 0) {
    alerts.push(`解決済みクラスタの再発（reopened_regression）が ${reopenedCount} 件あります。最優先で確認してください。`);
  }
  if (calibration.needsCalibration) {
    alerts.push(
      `人間キャリブレーション一致率が基準未満です（AB=${calibration.abAgreement ?? "-"}, PASS=${calibration.passAgreement ?? "-"}）。Critic ルール再確認を推奨します。`,
    );
  }
  if (unlabeledPairs.length >= maxNudge) {
    alerts.push(
      `未投票のブラインド A/B ペアが ${unlabeledPairs.length} 件溜まっています（human-review.html で耳合わせ推奨）。`,
    );
  }

  return {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    tool: suite.tool,
    suiteId: suite.suiteId,
    policyId: policy?.policyId ?? "default",
    coverage: {
      devTotal: devCov.length,
      devRun: devCov.filter((t) => t.runCount > 0).length,
      devPassed: devCov.filter((t) => t.everPassed).length,
      holdoutTotal: holdoutCov.length,
      holdoutRun: holdoutCov.filter((t) => t.runCount > 0).length,
      holdoutPassed: holdoutCov.filter((t) => t.everPassed).length,
    },
    kpi: {
      totalRuns: completedRuns.length,
      acceptedRuns: acceptedRuns.length,
      passRate: completedRuns.length > 0 ? Number((acceptedRuns.length / completedRuns.length).toFixed(3)) : null,
      firstShotPassRate:
        completedRuns.length > 0 ? Number((firstShotAccepted.length / completedRuns.length).toFixed(3)) : null,
      avgIterationsToPass:
        acceptedRuns.length > 0
          ? Number((acceptedRuns.reduce((s, h) => s + h.iterations, 0) / acceptedRuns.length).toFixed(2))
          : null,
      avgIter1CriticScore:
        iter1Scores.length > 0 ? Math.round(iter1Scores.reduce((a, b) => a + b, 0) / iter1Scores.length) : null,
      avgFinalCriticScore:
        finalScores.length > 0 ? Math.round(finalScores.reduce((a, b) => a + b, 0) / finalScores.length) : null,
      blindAbWinRate: totalAbPairs > 0 ? Number((totalAbWins / totalAbPairs).toFixed(3)) : null,
      blindAbWins: totalAbWins,
      blindAbTotal: totalAbPairs,
    },
    calibration: {
      labeledCount: calibration.labeledCount,
      abAgreement: calibration.abAgreement,
      passAgreement: calibration.passAgreement,
      gate1HumanSpearman: calibration.gate1HumanSpearman,
      criticHumanSpearman: calibration.criticHumanSpearman,
      needsCalibration: calibration.needsCalibration,
      unlabeledPairsCount: unlabeledPairs.length,
    },
    backlogSummary: {
      openTotal: openBacklog.length,
      reopenedCount,
      readyL2Count,
      readyL3Count,
      deferredCount,
      resolvedTotal: triage?.resolvedClusters ?? 0,
      topOpen: openBacklog.slice(0, 5),
    },
    alerts,
    taskCoverage,
  };
}

/**
 * /schedule または /goal 実行時に「次に何をやるべきか」を決定的に計画する。
 */
export function computeNextPatrolPlan({
  suite,
  policy,
  profileName = "daily_patrol",
  runs,
  history,
  calibrationLabels,
  triage,
  nowIso = new Date().toISOString(),
}) {
  const profile = policy?.profiles?.[profileName];
  if (!profile) {
    throw new Error(`未知の運用プロファイルです: "${profileName}"（利用可能: ${Object.keys(policy?.profiles ?? {}).join(", ")}）`);
  }

  const status = computeOpsStatus({ suite, policy, runs, history, calibrationLabels, triage });
  const stamp = nowIso.replace(/[-:T.Z]/g, "").slice(0, 12);

  // 1. 継続中の未完了 dev ランがあれば最優先で再開候補
  const resumable = [];
  for (const run of runs ?? []) {
    const last = run.trace?.[run.trace.length - 1];
    const maxIters = profile.maxIterationsPerTask || run.manifest?.defaults?.maxIterations || 4;
    if (
      last &&
      (last.decision === "continue" || last.decision === "pivot_structure") &&
      last.iteration < maxIters &&
      (run.manifest?.task?.split ?? "dev") === "dev"
    ) {
      resumable.push({
        action: "resume_run",
        runId: run.runId,
        taskId: run.taskId,
        nextIteration: last.iteration + 1,
        previousDecision: last.decision,
        reason: `前回反復 iter-${last.iteration} が ${last.decision} で中断中（残り反復枠あり）`,
      });
    }
  }

  // 2. 新規 dev 課題の決定ローテーション（未実施 → 未合格 → 最古実施日）
  const devCandidates = status.taskCoverage
    .filter((t) => t.split === "dev" && !resumable.some((r) => r.taskId === t.taskId))
    .sort((a, b) => {
      const aUnrun = a.runCount === 0 ? 0 : 1;
      const bUnrun = b.runCount === 0 ? 0 : 1;
      if (aUnrun !== bUnrun) return aUnrun - bUnrun;
      const aFail = a.everPassed ? 1 : 0;
      const bFail = b.everPassed ? 1 : 0;
      if (aFail !== bFail) return aFail - bFail;
      const cmpTime = String(a.latestAt ?? "").localeCompare(String(b.latestAt ?? ""));
      if (cmpTime !== 0) return cmpTime;
      const cmpDiff = String(a.difficulty ?? "").localeCompare(String(b.difficulty ?? ""));
      if (cmpDiff !== 0) return cmpDiff;
      return a.taskId.localeCompare(b.taskId);
    });

  const selectedTasks = [];
  for (const res of resumable) {
    if (selectedTasks.length >= profile.maxTasksPerRun) break;
    selectedTasks.push(res);
  }
  for (const cand of devCandidates) {
    if (selectedTasks.length >= profile.maxTasksPerRun) break;
    const reason =
      cand.runCount === 0
        ? "dev スイート未実施課題（カバレッジ拡大）"
        : !cand.everPassed
          ? `前回未合格（${cand.latestDecision} / ${cand.latestCriticScore ?? "-"}）の再挑戦`
          : `全 dev 課題合格済みのため最古実施課題（${cand.latestAt ?? "-"}）の定期回帰確認`;
    selectedTasks.push({
      action: "new_run",
      taskId: cand.taskId,
      title: cand.title,
      difficulty: cand.difficulty,
      suggestedRunId: `${stamp}-${cand.taskId}`,
      perceptionMode: profile.perceptionMode,
      maxIterations: profile.maxIterationsPerTask,
      reason,
    });
  }

  // 3. Layer 2 / Layer 3 アクション判定
  const openBacklog = triage?.backlog ?? [];
  const l2Candidates = openBacklog.filter(
    (b) => b.status === "ready_L2" || (b.status === "reopened_regression" && b.suggestedLayer.startsWith("L2_")),
  );
  const l3Candidates = openBacklog.filter(
    (b) => b.status === "ready_L3" || (b.status === "reopened_regression" && b.suggestedLayer.startsWith("L3_")),
  );

  // Holdout 候補（Layer 2/3 変更を伴う weekly_goal のみ使用）
  const holdoutCandidate = profile.includeHoldout
    ? status.taskCoverage
        .filter((t) => t.split === "holdout")
        .sort(
          (a, b) =>
            (a.runCount === 0 ? 0 : 1) - (b.runCount === 0 ? 0 : 1) ||
            String(a.latestAt ?? "").localeCompare(String(b.latestAt ?? "")) ||
            a.taskId.localeCompare(b.taskId),
        )[0] ?? null
    : null;

  const rawSteps = [
    "`pnpm self-improve validate-suite` と `pnpm self-improve status` で前提健全性を確認する。",
  ];
  for (const t of selectedTasks) {
    if (t.action === "resume_run") {
      rawSteps.push(
        `未完了ラン \`${t.runId}\`（\`${t.taskId}\`）の iter-${t.nextIteration} を再開し、ブラインド Creator → 校正済み Critic 審査で収束させる。`,
      );
    } else {
      rawSteps.push(
        `\`pnpm self-improve init-run --task ${t.taskId} --mode ${t.perceptionMode} --run-id ${t.suggestedRunId}\` で新規ランを開始し、最大 ${t.maxIterations} 反復までブラインド Creator / 校正済み Critic で収束させる。`,
      );
    }
  }
  rawSteps.push("全摩擦を記録し `pnpm self-improve snapshot-history` と `pnpm self-improve triage` を更新する。");
  if (profile.allowLayer2SkillEdits && l2Candidates.length > 0) {
    rawSteps.push(
      `Layer 2 改善候補（上位: \`${l2Candidates[0].clusterKey}\`）を反映し、新規ブラインド Creator で再ドッグフーディング検証する。`,
    );
  }
  if (profile.allowLayer3CoreEdits && l3Candidates.length > 0) {
    rawSteps.push(
      `Layer 3 改善候補（上位: \`${l3Candidates[0].clusterKey}\`）を隔離 git worktree 上で実装し、全回帰テスト（100% ビット一致）${holdoutCandidate ? `＋ Holdout \`${holdoutCandidate.taskId}\` 確認` : ""}を通過後に反映する（git push 禁止）。`,
    );
  }
  if (profile.autoRebuildReviewHtml) {
    rawSteps.push("`pnpm self-improve review-html --unlabeled-only` と `pnpm self-improve digest` で未投票ペア専用レビュー HTML と巡回ダイジェストを更新する。");
  }
  if (profile.autoPruneOldRuns) {
    rawSteps.push(
      `\`pnpm self-improve prune --keep-last ${policy?.guardrails?.retentionKeepLastRuns ?? 20} --apply\` で履歴保存済みの古い生出力を整理する。`,
    );
  }
  const plannedSteps = rawSteps.map((s, idx) => `${idx + 1}. ${s}`);

  return {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    tool: suite.tool,
    generatedAt: nowIso,
    profileName,
    profileLabel: profile.label,
    guardrails: policy.guardrails,
    alerts: status.alerts,
    selectedTasks,
    layer2Candidates: l2Candidates.slice(0, 3).map((b) => ({
      clusterKey: b.clusterKey,
      priorityScore: b.priorityScore,
      status: b.status,
      summary: b.summaries[0] ?? "",
    })),
    layer3Candidates: l3Candidates.slice(0, 3).map((b) => ({
      clusterKey: b.clusterKey,
      priorityScore: b.priorityScore,
      status: b.status,
      distinctTasks: b.distinctTasks,
      summary: b.summaries[0] ?? "",
    })),
    holdoutVerificationTask: holdoutCandidate
      ? { taskId: holdoutCandidate.taskId, title: holdoutCandidate.title, runCount: holdoutCandidate.runCount }
      : null,
    plannedSteps,
  };
}

/**
 * 安全プルーニング計画：history.jsonl に記録済みのランのみを対象とし、最新 keepLast 件を残して削除候補を返す。
 */
export function planPruneRuns(runs, history, keepLast = 20) {
  const historyIds = new Set((history ?? []).map((h) => h.runId));
  const sorted = [...(runs ?? [])].sort((a, b) => {
    const ta = a.manifest?.createdAt ?? a.trace?.[0]?.timestamp ?? "";
    const tb = b.manifest?.createdAt ?? b.trace?.[0]?.timestamp ?? "";
    return tb.localeCompare(ta) || b.runId.localeCompare(a.runId);
  });

  const kept = sorted.slice(0, Math.max(1, keepLast));
  const candidates = sorted.slice(Math.max(1, keepLast));
  const removable = [];
  const blockedUnsnapshotted = [];

  for (const run of candidates) {
    if (historyIds.has(run.runId)) {
      removable.push({ runId: run.runId, runDir: run.runDir, taskId: run.taskId });
    } else {
      blockedUnsnapshotted.push({
        runId: run.runId,
        runDir: run.runDir,
        reason: "history.jsonl 未登録のため保護（先に snapshot-history を実行してください）",
      });
    }
  }

  return {
    keepLast,
    totalRuns: sorted.length,
    keptCount: kept.length,
    removable,
    blockedUnsnapshotted,
  };
}

/**
 * 1 画面サマリーテキスト（pnpm self-improve status）を生成する。
 */
export function formatStatusText(status) {
  const c = status.coverage;
  const k = status.kpi;
  const cal = status.calibration;
  const b = status.backlogSummary;
  const pct = (v) => (v === null || v === undefined ? "-" : `${Math.round(v * 100)}%`);

  const lines = [
    `SEGRAPH SELF-IMPROVE OPS STATUS (${status.suiteId} / ${status.policyId})`,
    "======================================================================",
    `Coverage    : dev ${c.devRun}/${c.devTotal} 実施 (${c.devPassed} 合格) | holdout ${c.holdoutRun}/${c.holdoutTotal} 実施 (${c.holdoutPassed} 合格)`,
    `KPI Trend   : runs=${k.totalRuns} | passRate=${pct(k.passRate)} | 1stShotPass=${pct(k.firstShotPassRate)} | avgItersToPass=${k.avgIterationsToPass ?? "-"} | avgIter1=${k.avgIter1CriticScore ?? "-"} -> final=${k.avgFinalCriticScore ?? "-"} | AB=${k.blindAbWins}/${k.blindAbTotal} (${pct(k.blindAbWinRate)})`,
    `Calibration : labels=${cal.labeledCount} | AB_agree=${pct(cal.abAgreement)} | PASS_agree=${pct(cal.passAgreement)} | Gate1_rho=${cal.gate1HumanSpearman ?? "-"} | Critic_rho=${cal.criticHumanSpearman ?? "-"} | unlabeledPairs=${cal.unlabeledPairsCount}`,
    `Backlog     : open=${b.openTotal} (reopened=${b.reopenedCount}, L2=${b.readyL2Count}, L3=${b.readyL3Count}, rule-of-two=${b.deferredCount}) | resolved=${b.resolvedTotal}`,
  ];

  if (status.alerts.length > 0) {
    lines.push("", "Alerts:");
    for (const a of status.alerts) lines.push(`  ! ${a}`);
  }

  lines.push("", "Task Coverage:");
  for (const t of status.taskCoverage) {
    const tag = t.split === "holdout" ? "[HOLDOUT]" : "[DEV]    ";
    const st = t.everPassed ? "PASS" : t.runCount > 0 ? t.latestDecision.toUpperCase() : "UNRUN";
    lines.push(
      `  ${tag} ${t.taskId.padEnd(32)} ${st.padEnd(8)} runs=${String(t.runCount).padEnd(2)} score=${String(t.latestCriticScore ?? "-").padStart(3)} latest=${t.latestRunId ?? "-"}`,
    );
  }

  if (b.topOpen.length > 0) {
    lines.push("", "Top Open Backlog:");
    for (const item of b.topOpen) {
      lines.push(`  - [${item.status} / ${item.priorityScore}] ${item.clusterKey} (${item.suggestedLayer}, tasks=${item.distinctTasks}): ${item.summaries[0] ?? ""}`);
    }
  }
  return lines.join("\n");
}

/**
 * 巡回ダイジェスト Markdown（out/self-improve/patrol-digest.md）を生成する。
 */
export function formatPatrolDigestMarkdown(status, plan) {
  const c = status.coverage;
  const k = status.kpi;
  const cal = status.calibration;
  const pct = (v) => (v === null || v === undefined ? "-" : `${Math.round(v * 100)}%`);

  const lines = [
    `# segraph Self-Improvement Patrol Digest`,
    "",
    `- Generated: ${plan.generatedAt}`,
    `- Profile: \`${plan.profileName}\` (${plan.profileLabel})`,
    `- Suite: \`${status.suiteId}\` | Policy: \`${status.policyId}\``,
    "",
    "## 1. KPI & Coverage Snapshot",
    "",
    "| 指標 | 現在値 |",
    "|---|---|",
    `| Dev カバレッジ | ${c.devRun} / ${c.devTotal} 実施（${c.devPassed} 合格） |`,
    `| Holdout カバレッジ | ${c.holdoutRun} / ${c.holdoutTotal} 実施（${c.holdoutPassed} 合格） |`,
    `| 通算ラン数 / 合格率 | ${k.totalRuns} ラン / ${pct(k.passRate)}（初回一発合格率 ${pct(k.firstShotPassRate)}） |`,
    `| 平均収束反復数 | ${k.avgIterationsToPass ?? "-"} 回 |`,
    `| 平均 Critic スコア（Iter 1 → 最終） | ${k.avgIter1CriticScore ?? "-"} → ${k.avgFinalCriticScore ?? "-"} / 100 |`,
    `| 匿名 A/B 勝率 | ${k.blindAbWins} / ${k.blindAbTotal}（${pct(k.blindAbWinRate)}） |`,
    `| 人間キャリブレーション | ラベル ${cal.labeledCount} 件 / AB一致 ${pct(cal.abAgreement)} / PASS一致 ${pct(cal.passAgreement)} / 未投票 ${cal.unlabeledPairsCount} 件 |`,
    `| バックログ | Open ${status.backlogSummary.openTotal} 件（再発 ${status.backlogSummary.reopenedCount}, L2 ${status.backlogSummary.readyL2Count}, L3 ${status.backlogSummary.readyL3Count}, Rule-of-Two保留 ${status.backlogSummary.deferredCount}） / 解決済 ${status.backlogSummary.resolvedTotal} 件 |`,
    "",
  ];

  if (status.alerts.length > 0) {
    lines.push("## 2. Alerts", "");
    for (const a of status.alerts) lines.push(`- ${a}`);
    lines.push("");
  }

  lines.push("## 3. Next Planned Actions", "");
  if (plan.selectedTasks.length > 0) {
    lines.push("| Action | Task | Run ID / Iter | Reason |");
    lines.push("|---|---|---|---|");
    for (const t of plan.selectedTasks) {
      const ref = t.action === "resume_run" ? `${t.runId} (iter-${t.nextIteration})` : `${t.suggestedRunId} (max ${t.maxIterations})`;
      lines.push(`| \`${t.action}\` | \`${t.taskId}\` | \`${ref}\` | ${t.reason} |`);
    }
    lines.push("");
  }
  for (const step of plan.plannedSteps) lines.push(step);

  lines.push("", "## 4. Top Open Backlog", "");
  if (status.backlogSummary.topOpen.length === 0) {
    lines.push("未解決の摩擦クラスタはありません。");
  } else {
    lines.push("| Priority | Status | Layer | Cluster | Tasks | Summary |");
    lines.push("|---:|---|---|---|---:|---|");
    for (const b of status.backlogSummary.topOpen) {
      lines.push(`| ${b.priorityScore} | \`${b.status}\` | \`${b.suggestedLayer}\` | \`${b.clusterKey}\` | ${b.distinctTasks} | ${b.summaries[0] ?? ""} |`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
