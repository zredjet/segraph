// 自己改善ループ 共通プロトコル v1（ツール非依存コア）
// segraph / fxgraph 等で共通利用するスキーマ検証・決定ロジック・トリアージ・キャリブレーション計算。

import { createHash } from "node:crypto";

export const PROTOCOL_SCHEMA_VERSION = 1;

export const PERCEPTION_MODES = ["sheet_only", "multimodal"];

export const FRICTION_CATEGORIES = [
  "vocab_gap",
  "perception_gap",
  "workflow_gap",
  "skill_gap",
  "eval_gap",
];

export const FRICTION_SEVERITIES = ["blocker", "high", "medium", "low"];

export const SUGGESTED_LAYERS = [
  "L2_skill",
  "L2_diagnostic",
  "L3_param_or_cli",
  "L3_new_node",
];

export const SEVERITY_WEIGHTS = {
  blocker: 10,
  high: 6,
  medium: 3,
  low: 1,
};

export const LAYER_MULTIPLIERS = {
  L2_skill: 1.0,
  L2_diagnostic: 0.9,
  L3_param_or_cli: 0.75,
  L3_new_node: 0.45,
};

export const RULE_OF_TWO_MIN_TASKS = 2;

function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * 候補（candidate）を A / B のどちらへ割り当てるかを決定的に決める（乱数不使用）。
 */
export function deterministicBlindSlot(runId, iteration) {
  const digest = createHash("sha256")
    .update(`blind-slot:v1:${runId}:${iteration}`)
    .digest();
  return digest[0] % 2 === 0 ? "A" : "B";
}

/**
 * BenchmarkSuite JSON を検証する。
 */
export function validateBenchmarkSuite(suite) {
  const errors = [];
  if (!isRecord(suite)) {
    return { ok: false, errors: ["suite ルートはオブジェクトである必要があります。"] };
  }
  if (suite.schemaVersion !== PROTOCOL_SCHEMA_VERSION) {
    errors.push(`schemaVersion は ${PROTOCOL_SCHEMA_VERSION} である必要があります（実際: ${String(suite.schemaVersion)}）。`);
  }
  if (typeof suite.tool !== "string" || suite.tool.trim() === "") {
    errors.push("tool は空でない文字列である必要があります。");
  }
  if (typeof suite.suiteId !== "string" || suite.suiteId.trim() === "") {
    errors.push("suiteId は空でない文字列である必要があります。");
  }
  if (!isRecord(suite.defaults)) {
    errors.push("defaults オブジェクトが必要です。");
  } else {
    const d = suite.defaults;
    if (!Number.isInteger(d.maxIterations) || d.maxIterations < 1 || d.maxIterations > 20) {
      errors.push("defaults.maxIterations は 1〜20 の整数である必要があります。");
    }
    if (!Number.isInteger(d.pivotAfterStagnant) || d.pivotAfterStagnant < 1) {
      errors.push("defaults.pivotAfterStagnant は 1 以上の整数である必要があります。");
    }
    if (typeof d.minGate1Score !== "number" || d.minGate1Score < 0 || d.minGate1Score > 100) {
      errors.push("defaults.minGate1Score は 0〜100 の数値である必要があります。");
    }
    if (typeof d.requireZeroWarnings !== "boolean") {
      errors.push("defaults.requireZeroWarnings は boolean である必要があります。");
    }
    if (!PERCEPTION_MODES.includes(d.perceptionMode)) {
      errors.push(`defaults.perceptionMode は ${PERCEPTION_MODES.join(" | ")} のいずれかです。`);
    }
  }

  if (!Array.isArray(suite.tasks) || suite.tasks.length === 0) {
    errors.push("tasks は 1 件以上の配列である必要があります。");
  } else {
    const seenIds = new Set();
    let holdoutCount = 0;
    for (let i = 0; i < suite.tasks.length; i++) {
      const t = suite.tasks[i];
      const prefix = `tasks[${i}]`;
      if (!isRecord(t)) {
        errors.push(`${prefix} はオブジェクトである必要があります。`);
        continue;
      }
      if (typeof t.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(t.id)) {
        errors.push(`${prefix}.id は小文字英数字とハイフン（kebab-case）である必要があります。`);
      } else if (seenIds.has(t.id)) {
        errors.push(`${prefix}.id "${t.id}" が重複しています。`);
      } else {
        seenIds.add(t.id);
      }
      if (t.split !== "dev" && t.split !== "holdout") {
        errors.push(`${prefix}.split は "dev" または "holdout" である必要があります。`);
      }
      if (t.split === "holdout") holdoutCount++;
      if (!["L1", "L2", "L3", "L4"].includes(t.difficulty)) {
        errors.push(`${prefix}.difficulty は L1〜L4 である必要があります。`);
      }
      if (typeof t.prompt !== "string" || t.prompt.trim().length < 10) {
        errors.push(`${prefix}.prompt は 10 文字以上の自然言語指示である必要があります。`);
      }
      if (!isRecord(t.constraints)) {
        errors.push(`${prefix}.constraints が必要です。`);
      }
      if (!Array.isArray(t.rubric) || t.rubric.length < 2) {
        errors.push(`${prefix}.rubric は 2 項目以上の配列である必要があります。`);
      } else {
        let wSum = 0;
        const rIds = new Set();
        for (const r of t.rubric) {
          if (!isRecord(r) || typeof r.id !== "string" || typeof r.weight !== "number" || r.weight <= 0) {
            errors.push(`${prefix}.rubric の各要素には id と正の weight が必要です。`);
            continue;
          }
          if (rIds.has(r.id)) errors.push(`${prefix}.rubric.id "${r.id}" が重複しています。`);
          rIds.add(r.id);
          wSum += r.weight;
        }
        if (Math.abs(wSum - 1.0) > 0.001) {
          errors.push(`${prefix}.rubric の weight 合計は 1.0 である必要があります（実際: ${wSum.toFixed(4)}）。`);
        }
      }
      if (!Array.isArray(t.mustNot) || t.mustNot.length === 0) {
        errors.push(`${prefix}.mustNot は 1 件以上の禁止破綻リストである必要があります。`);
      }
    }
    if (suite.tasks.length >= 4 && holdoutCount === 0) {
      errors.push("4 課題以上のスイートには過学習防止のため最低 1 件の split='holdout' 課題が必要です。");
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 1〜5 段階の rubricScores から 0〜100 の加重スコアを決定的に算出する。
 */
export function computeWeightedRubricScore(rubric, rubricScores) {
  let acc = 0;
  for (const item of rubric) {
    const raw = rubricScores[item.id];
    acc += item.weight * (raw / 5) * 100;
  }
  return Math.max(0, Math.min(100, Math.round(acc)));
}

/**
 * Critic の構造化評価 JSON を検証する。
 */
export function validateCriticReport(report, task, options = {}) {
  const { requireAb = false } = options;
  const errors = [];
  if (!isRecord(report)) {
    return { ok: false, errors: ["Critic レポートはオブジェクトである必要があります。"] };
  }
  if (!isRecord(report.rubricScores)) {
    errors.push("rubricScores オブジェクトが必要です。");
  } else {
    for (const r of task.rubric) {
      const v = report.rubricScores[r.id];
      if (!Number.isInteger(v) || v < 1 || v > 5) {
        errors.push(`rubricScores.${r.id} は 1〜5 の整数である必要があります（実際: ${String(v)}）。`);
      }
    }
  }
  if (!Array.isArray(report.mustNotViolations)) {
    errors.push("mustNotViolations は文字列配列である必要があります。");
  }
  if (!["pass", "revise", "fail"].includes(report.verdict)) {
    errors.push('verdict は "pass" | "revise" | "fail" のいずれかです。');
  }
  if (typeof report.audioEvidence !== "string" || report.audioEvidence.trim().length < 10) {
    errors.push("audioEvidence（聴取・シート確認の客観所見）を 10 文字以上で記述してください。");
  }
  if (!Array.isArray(report.actionableFeedback)) {
    errors.push("actionableFeedback は文字列配列である必要があります。");
  }
  if (report.verdict === "pass" && Array.isArray(report.mustNotViolations) && report.mustNotViolations.length > 0) {
    errors.push("mustNotViolations が 1 件以上ある場合は verdict='pass' にできません。");
  }
  if (requireAb) {
    if (!isRecord(report.ab)) {
      errors.push("iteration >= 2 では匿名ペアワイズ比較結果 ab オブジェクトが必須です。");
    } else {
      if (!["A", "B", "tie"].includes(report.ab.blindChoice)) {
        errors.push('ab.blindChoice は "A" | "B" | "tie" のいずれかです。');
      }
      if (typeof report.ab.reason !== "string" || report.ab.reason.trim().length < 5) {
        errors.push("ab.reason（勝敗理由）を記述してください。");
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 匿名 A/B マッピングから候補 vs ベースラインの勝敗を復号する。
 */
export function unblindAbResult(criticAb, abMap) {
  if (!criticAb || !abMap) return null;
  const { blindChoice, reason } = criticAb;
  let winner = "tie";
  if (blindChoice === abMap.candidateSlot) {
    winner = "candidate";
  } else if (blindChoice === abMap.baselineSlot) {
    winner = "baseline";
  }
  return {
    comparedAgainstIteration: abMap.baselineIteration,
    blindChoice,
    candidateSlot: abMap.candidateSlot,
    winner,
    improved: winner === "candidate",
    reason,
  };
}

/**
 * Gate 1 と Gate 3 の結果・過去反復履歴から次のアクション（accept/continue/pivot_structure/abort）を決定する。
 */
export function resolveIterationDecision({ gate1, gate3, previousEntries = [], maxIterations = 5, pivotAfterStagnant = 2, iteration }) {
  const mustNotClean = (gate3.mustNotViolations?.length ?? 0) === 0;
  const abNotRegressed = !gate3.ab || gate3.ab.winner !== "baseline";

  if (gate1.passed && gate3.verdict === "pass" && mustNotClean && abNotRegressed) {
    return "accept";
  }
  if (iteration >= maxIterations) {
    return "abort";
  }

  // 直近 pivotAfterStagnant 連続で改善していない場合は構造転換を指示
  const all = [...previousEntries, { iteration, gate3 }];
  if (all.length >= pivotAfterStagnant) {
    const recent = all.slice(-pivotAfterStagnant);
    const allStagnant = recent.every((entry, idx) => {
      const ab = entry.gate3?.ab;
      if (ab) return ab.winner !== "candidate";
      if (idx === 0) return false;
      const prevScore = recent[idx - 1].gate3?.weightedScore ?? 0;
      const curScore = entry.gate3?.weightedScore ?? 0;
      return curScore <= prevScore;
    });
    if (allStagnant) {
      return "pivot_structure";
    }
  }

  return "continue";
}

/**
 * Gate 1 は高得点・警告ゼロなのに Gate 3 が不合格だった場合、自動で eval_gap 摩擦を生成する。
 */
export function detectAutoEvalGap({ taskId, iteration, gate1, gate3, evidencePaths = [] }) {
  if (!gate1.passed) return null;
  if (gate1.minScore < 85 || (gate1.warnings?.length ?? 0) > 0) return null;
  if (gate3.verdict === "pass" && (gate3.mustNotViolations?.length ?? 0) === 0) return null;

  const violations = gate3.mustNotViolations ?? [];
  const lowAxes = Object.entries(gate3.rubricScores ?? {})
    .filter(([, score]) => score <= 3)
    .map(([k, v]) => `${k}=${v}/5`);

  return {
    id: `auto-eval-gap-iter-${iteration}`,
    iteration,
    category: "eval_gap",
    severity: violations.length > 0 ? "high" : "medium",
    source: "automated",
    clusterKey: `eval-gap-${taskId}`,
    summary: `Gate 1 は高得点（minScore=${gate1.minScore}, 警告0件）だがブラインド聴取審査は ${gate3.verdict}（${gate3.weightedScore}/100）`,
    detail: [
      `Gate 1 通過（minScore=${gate1.minScore}, avgScore=${gate1.avgScore}, warnings=0）に対し、Critic 判定は verdict=${gate3.verdict} (${gate3.weightedScore}/100)。`,
      lowAxes.length > 0 ? `低評価軸: ${lowAxes.join(", ")}。` : "",
      violations.length > 0 ? `禁止破綻: ${violations.join(" / ")}。` : "",
      `Critic所見: ${gate3.audioEvidence}`,
    ]
      .filter(Boolean)
      .join(" "),
    workaround: null,
    relatedNodes: [],
    timeRangeMs: null,
    evidencePaths,
    suggestedLayer: "L2_diagnostic",
  };
}

/**
 * FrictionItem の単体検証。
 */
export function validateFrictionItem(item, index = 0) {
  const errors = [];
  const p = `items[${index}]`;
  if (!isRecord(item)) return [`${p} はオブジェクトである必要があります。`];
  if (typeof item.id !== "string" || item.id.trim() === "") errors.push(`${p}.id が必要です。`);
  if (!FRICTION_CATEGORIES.includes(item.category)) {
    errors.push(`${p}.category は ${FRICTION_CATEGORIES.join(" | ")} のいずれかです。`);
  }
  if (!FRICTION_SEVERITIES.includes(item.severity)) {
    errors.push(`${p}.severity は ${FRICTION_SEVERITIES.join(" | ")} のいずれかです。`);
  }
  if (!["creator", "critic", "automated"].includes(item.source)) {
    errors.push(`${p}.source は "creator" | "critic" | "automated" のいずれかです。`);
  }
  if (typeof item.clusterKey !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(item.clusterKey)) {
    errors.push(`${p}.clusterKey は kebab-case である必要があります。`);
  }
  if (typeof item.summary !== "string" || item.summary.trim().length < 5) {
    errors.push(`${p}.summary は 5 文字以上必要です。`);
  }
  if (!SUGGESTED_LAYERS.includes(item.suggestedLayer)) {
    errors.push(`${p}.suggestedLayer は ${SUGGESTED_LAYERS.join(" | ")} のいずれかです。`);
  }
  return errors;
}

/**
 * FrictionReport 全体の検証。
 */
export function validateFrictionReport(report) {
  const errors = [];
  if (!isRecord(report)) {
    return { ok: false, errors: ["friction レポートはオブジェクトである必要があります。"] };
  }
  if (report.schemaVersion !== PROTOCOL_SCHEMA_VERSION) {
    errors.push(`schemaVersion は ${PROTOCOL_SCHEMA_VERSION} である必要があります。`);
  }
  if (!Array.isArray(report.items)) {
    errors.push("items 配列が必要です。");
  } else {
    report.items.forEach((item, i) => {
      errors.push(...validateFrictionItem(item, i));
    });
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 複数 run の摩擦レポートを Parsimony Policy + Rule of Two でクラスタリング・優先度付けする。
 */
export function buildTriageBacklog(runs, options = {}) {
  const { tool = "segraph", generatedAt = new Date().toISOString(), resolvedClusters = [] } = options;
  const resolvedMap = new Map(
    (Array.isArray(resolvedClusters) ? resolvedClusters : []).map((r) => [r.clusterKey, r]),
  );
  const clusterMap = new Map();

  for (const run of runs) {
    const taskId = run.taskId;
    const runId = run.runId;
    const runTimestamp =
      run.manifest?.createdAt ??
      run.trace?.[run.trace.length - 1]?.timestamp ??
      "";
    for (const item of run.frictionItems ?? []) {
      const key = item.clusterKey;
      let cluster = clusterMap.get(key);
      if (!cluster) {
        cluster = {
          clusterKey: key,
          category: item.category,
          suggestedLayer: item.suggestedLayer,
          tasks: new Set(),
          runs: new Set(),
          occurrences: 0,
          severitySum: 0,
          maxSeverity: item.severity,
          relatedNodes: new Set(),
          summaries: [],
          workarounds: [],
          evidencePaths: [],
          needsHumanPillarReview: false,
          latestSeenAt: "",
        };
        clusterMap.set(key, cluster);
      }
      cluster.tasks.add(taskId);
      cluster.runs.add(runId);
      cluster.occurrences++;
      cluster.severitySum += SEVERITY_WEIGHTS[item.severity] ?? 1;
      if (runTimestamp && (!cluster.latestSeenAt || runTimestamp > cluster.latestSeenAt)) {
        cluster.latestSeenAt = runTimestamp;
      }
      if ((SEVERITY_WEIGHTS[item.severity] ?? 0) > (SEVERITY_WEIGHTS[cluster.maxSeverity] ?? 0)) {
        cluster.maxSeverity = item.severity;
      }
      // より軽量なレイヤー提案があれば優先しない・最も構造的な提案を保持しつつ比較
      if (
        SUGGESTED_LAYERS.indexOf(item.suggestedLayer) > SUGGESTED_LAYERS.indexOf(cluster.suggestedLayer)
      ) {
        cluster.suggestedLayer = item.suggestedLayer;
      }
      for (const n of item.relatedNodes ?? []) cluster.relatedNodes.add(n);
      if (item.summary && !cluster.summaries.includes(item.summary)) cluster.summaries.push(item.summary);
      if (item.workaround && !cluster.workarounds.includes(item.workaround)) cluster.workarounds.push(item.workaround);
      for (const ep of item.evidencePaths ?? []) {
        if (!cluster.evidencePaths.includes(ep)) cluster.evidencePaths.push(ep);
      }
      if (item.touchesDesignPillar === true) {
        cluster.needsHumanPillarReview = true;
      }
    }
  }

  const backlog = [];
  const resolvedBacklog = [];
  for (const c of clusterMap.values()) {
    const distinctTasks = c.tasks.size;
    const layerMult = LAYER_MULTIPLIERS[c.suggestedLayer] ?? 0.5;
    const crossTaskBonus = 1 + 0.35 * Math.max(0, distinctTasks - 1);
    const priorityScore = Number((c.severitySum * crossTaskBonus * layerMult).toFixed(2));
    const resolvedEntry = resolvedMap.get(c.clusterKey);
    const isReopened =
      Boolean(resolvedEntry) &&
      typeof resolvedEntry.reopenIfSeenAfter === "string" &&
      c.latestSeenAt !== "" &&
      c.latestSeenAt > resolvedEntry.reopenIfSeenAfter;

    if (resolvedEntry && !isReopened) {
      resolvedBacklog.push({
        clusterKey: c.clusterKey,
        category: c.category,
        suggestedLayer: c.suggestedLayer,
        resolvedIn: resolvedEntry.resolvedIn,
        resolvedAt: resolvedEntry.resolvedAt,
        note: resolvedEntry.note ?? "",
        occurrences: c.occurrences,
        distinctTasks,
        taskIds: [...c.tasks].sort(),
      });
      continue;
    }

    let status;
    let statusReason;
    if (isReopened) {
      status = "reopened_regression";
      statusReason = `${resolvedEntry.resolvedIn} で解決済みだったが ${c.latestSeenAt} の新規ランで再発（reopenIfSeenAfter=${resolvedEntry.reopenIfSeenAfter}）`;
    } else if (c.needsHumanPillarReview) {
      status = "needs_human_pillar_review";
      statusReason = "設計の柱に影響するため実装前に人間承認が必要";
    } else if (c.suggestedLayer === "L3_new_node" && distinctTasks < RULE_OF_TWO_MIN_TASKS) {
      status = "deferred_rule_of_two";
      statusReason = `新ノード追加は独立 ${RULE_OF_TWO_MIN_TASKS} 題材以上での再現が必要（現在 ${distinctTasks} 題材）。先にスキル/診断/既存ノード拡張での解決を検討`;
    } else if (c.suggestedLayer === "L2_skill" || c.suggestedLayer === "L2_diagnostic") {
      status = "ready_L2";
      statusReason = "コア非破壊（Layer 2：スキル／診断改善）として即着手可能";
    } else {
      status = "ready_L3";
      statusReason = "隔離 worktree での Layer 3 実装＋回帰テスト＋再ドッグフーディング対象";
    }

    backlog.push({
      clusterKey: c.clusterKey,
      category: c.category,
      suggestedLayer: c.suggestedLayer,
      status,
      statusReason,
      priorityScore,
      distinctTasks,
      taskIds: [...c.tasks].sort(),
      runIds: [...c.runs].sort(),
      occurrences: c.occurrences,
      maxSeverity: c.maxSeverity,
      relatedNodes: [...c.relatedNodes].sort(),
      summaries: c.summaries,
      workarounds: c.workarounds,
      evidencePaths: c.evidencePaths.slice(0, 8),
      needsHumanPillarReview: c.needsHumanPillarReview,
      latestSeenAt: c.latestSeenAt || null,
    });
  }

  const statusOrder = {
    reopened_regression: 0,
    ready_L2: 1,
    ready_L3: 2,
    needs_human_pillar_review: 3,
    deferred_rule_of_two: 4,
  };

  backlog.sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      b.priorityScore - a.priorityScore ||
      a.clusterKey.localeCompare(b.clusterKey),
  );
  resolvedBacklog.sort((a, b) => a.clusterKey.localeCompare(b.clusterKey));

  // ラン統計サマリ
  const runSummaries = runs.map((r) => {
    const last = r.trace?.[r.trace.length - 1];
    return {
      runId: r.runId,
      taskId: r.taskId,
      iterations: r.trace?.length ?? 0,
      finalDecision: last?.decision ?? "unknown",
      finalGate1Passed: last?.gate1?.passed ?? false,
      finalGate1MinScore: last?.gate1?.minScore ?? 0,
      finalCriticScore: last?.gate3?.weightedScore ?? null,
      finalCriticVerdict: last?.gate3?.verdict ?? null,
      frictionCount: r.frictionItems?.length ?? 0,
    };
  });

  return {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    tool,
    generatedAt,
    totalRuns: runs.length,
    totalFrictions: runs.reduce((acc, r) => acc + (r.frictionItems?.length ?? 0), 0),
    openClusters: backlog.length,
    resolvedClusters: resolvedBacklog.length,
    runSummaries,
    backlog,
    resolvedBacklog,
  };
}

/**
 * TriageBacklog を読みやすい Markdown レポートへ整形する。
 */
export function formatTriageMarkdown(triage) {
  const lines = [
    `# Self-Improvement Triage Backlog (${triage.tool})`,
    "",
    `- Generated: ${triage.generatedAt}`,
    `- Analyzed runs: ${triage.totalRuns} / Total friction items: ${triage.totalFrictions} (Open clusters: ${triage.openClusters ?? triage.backlog.length}, Resolved: ${triage.resolvedClusters ?? 0})`,
    "",
    "## Run Summary",
    "",
    "| Run ID | Task | Iters | Decision | Gate 1 | Critic | Frictions |",
    "|---|---|---:|---|---|---|---|",
  ];
  for (const r of triage.runSummaries) {
    const g1 = r.finalGate1Passed ? `PASS (${r.finalGate1MinScore})` : `FAIL (${r.finalGate1MinScore})`;
    const c3 = r.finalCriticVerdict ? `${r.finalCriticVerdict.toUpperCase()} (${r.finalCriticScore})` : "-";
    lines.push(`| \`${r.runId}\` | \`${r.taskId}\` | ${r.iterations} | \`${r.finalDecision}\` | ${g1} | ${c3} | ${r.frictionCount} |`);
  }

  lines.push("", "## Prioritized Improvement Backlog (Parsimony Policy)", "");
  if (triage.backlog.length === 0) {
    lines.push("摩擦項目はまだありません。");
  } else {
    lines.push("| Priority | Status | Layer | Category | Cluster | Tasks | Summary |");
    lines.push("|---:|---|---|---|---|---:|---|");
    for (const b of triage.backlog) {
      lines.push(
        `| ${b.priorityScore} | \`${b.status}\` | \`${b.suggestedLayer}\` | \`${b.category}\` | \`${b.clusterKey}\` | ${b.distinctTasks} | ${b.summaries[0] ?? ""} |`,
      );
    }
    lines.push("", "### Details", "");
    for (const b of triage.backlog) {
      lines.push(`#### \`${b.clusterKey}\` (${b.status} / score ${b.priorityScore})`);
      lines.push(`- **Layer / Category**: \`${b.suggestedLayer}\` / \`${b.category}\` (max severity: \`${b.maxSeverity}\`)`);
      lines.push(`- **Tasks (${b.distinctTasks})**: ${b.taskIds.map((t) => `\`${t}\``).join(", ")}`);
      lines.push(`- **Policy Note**: ${b.statusReason}`);
      if (b.relatedNodes.length > 0) {
        lines.push(`- **Related Nodes**: ${b.relatedNodes.map((n) => `\`${n}\``).join(", ")}`);
      }
      for (const s of b.summaries) lines.push(`- ${s}`);
      if (b.workarounds.length > 0) {
        lines.push(`- **Workarounds**: ${b.workarounds.join(" / ")}`);
      }
      lines.push("");
    }
  }
  if (Array.isArray(triage.resolvedBacklog) && triage.resolvedBacklog.length > 0) {
    lines.push("", `## Resolved Clusters (${triage.resolvedBacklog.length})`, "");
    lines.push("| Cluster | Resolved In | Occurrences | Note |");
    lines.push("|---|---|---:|---|");
    for (const rb of triage.resolvedBacklog) {
      lines.push(`| \`${rb.clusterKey}\` | \`${rb.resolvedIn}\` | ${rb.occurrences} | ${rb.note} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * 順位相関係数（Spearman）を計算する（同順位は平均順位）。
 */
function rankArray(values) {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k].i] = avgRank;
    i = j + 1;
  }
  return ranks;
}

export function spearmanCorrelation(xs, ys) {
  if (xs.length < 2 || xs.length !== ys.length) return null;
  const rx = rankArray(xs);
  const ry = rankArray(ys);
  const meanX = rx.reduce((a, b) => a + b, 0) / rx.length;
  const meanY = ry.reduce((a, b) => a + b, 0) / ry.length;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < rx.length; i++) {
    const dx = rx[i] - meanX;
    const dy = ry[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  if (denX === 0 || denY === 0) return null;
  return Number((num / Math.sqrt(denX * denY)).toFixed(4));
}

/**
 * 人間キャリブレーションラベルと Critic / Gate 1 の一致率を算出する。
 */
export function computeCalibrationReport(runs, labels) {
  const traceIndex = new Map();
  for (const run of runs) {
    for (const entry of run.trace ?? []) {
      traceIndex.set(`${run.runId}:${entry.iteration}`, entry);
    }
  }

  let abTotal = 0;
  let abAgreed = 0;
  let passTotal = 0;
  let passAgreed = 0;
  const gate1Scores = [];
  const criticScores = [];
  const humanRatings = [];
  const mismatches = [];

  for (const label of labels) {
    const entry = traceIndex.get(`${label.runId}:${label.candidateIteration}`);
    if (!entry) continue;

    if (entry.gate3?.ab && typeof label.humanWinner === "string") {
      abTotal++;
      if (entry.gate3.ab.winner === label.humanWinner) {
        abAgreed++;
      } else {
        mismatches.push({
          type: "ab_mismatch",
          runId: label.runId,
          taskId: label.taskId,
          iteration: label.candidateIteration,
          critic: entry.gate3.ab.winner,
          human: label.humanWinner,
          note: label.note ?? "",
        });
      }
    }

    if (entry.gate3 && typeof label.pass === "boolean") {
      passTotal++;
      const criticPass = entry.gate3.verdict === "pass";
      if (criticPass === label.pass) {
        passAgreed++;
      } else {
        mismatches.push({
          type: "pass_mismatch",
          runId: label.runId,
          taskId: label.taskId,
          iteration: label.candidateIteration,
          critic: entry.gate3.verdict,
          human: label.pass ? "pass" : "fail",
          note: label.note ?? "",
        });
      }
    }

    if (typeof label.humanRating === "number" && entry.gate1 && entry.gate3) {
      gate1Scores.push(entry.gate1.minScore);
      criticScores.push(entry.gate3.weightedScore);
      humanRatings.push(label.humanRating);
    }
  }

  const abAgreement = abTotal > 0 ? Number((abAgreed / abTotal).toFixed(4)) : null;
  const passAgreement = passTotal > 0 ? Number((passAgreed / passTotal).toFixed(4)) : null;
  const gate1HumanCorr = spearmanCorrelation(gate1Scores, humanRatings);
  const criticHumanCorr = spearmanCorrelation(criticScores, humanRatings);

  return {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    labeledCount: labels.length,
    matchedCount: Math.max(abTotal, passTotal, humanRatings.length),
    abTotal,
    abAgreed,
    abAgreement,
    passTotal,
    passAgreed,
    passAgreement,
    gate1HumanSpearman: gate1HumanCorr,
    criticHumanSpearman: criticHumanCorr,
    needsCalibration:
      (abAgreement !== null && abAgreement < 0.8) ||
      (passAgreement !== null && passAgreement < 0.8),
    mismatches,
  };
}
