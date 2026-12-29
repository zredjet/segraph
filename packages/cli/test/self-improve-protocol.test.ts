import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  computeNextPatrolPlan,
  mergeHistoryRecords,
  planPruneRuns,
  validateOpsPolicy,
} from "../../../scripts/self-improve/ops.mjs";
import {
  buildTriageBacklog,
  computeCalibrationReport,
  deterministicBlindSlot,
  resolveIterationDecision,
  validateBenchmarkSuite,
} from "../../../scripts/self-improve/protocol.mjs";
import { evaluateSegraphIteration } from "../../../scripts/self-improve/segraph-adapter.mjs";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliScript = join(root, "scripts/self-improve/cli.mjs");

function runSi(args: string[]) {
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("Self-Improvement Common Protocol v1 & segraph Harness", () => {
  it("benchmarks/suite.json が共通プロトコル v1 スキーマ検証を通過し dev + holdout を備える", () => {
    const res = runSi(["validate-suite", "benchmarks/suite.json"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("OK:");
    expect(res.stdout).toContain("dev=6");
    expect(res.stdout).toContain("holdout=2");

    // 異常系: rubric weight 合計が 1.0 でないスイートを拒否する
    const bad = validateBenchmarkSuite({
      schemaVersion: 1,
      tool: "segraph",
      suiteId: "bad",
      defaults: {
        maxIterations: 5,
        pivotAfterStagnant: 2,
        minGate1Score: 80,
        requireZeroWarnings: true,
        perceptionMode: "sheet_only",
      },
      tasks: [
        {
          id: "t1",
          split: "dev",
          difficulty: "L2",
          prompt: "テスト用の十分長い自然言語プロンプトです",
          constraints: {},
          rubric: [
            { id: "a", weight: 0.4 },
            { id: "b", weight: 0.4 },
          ],
          mustNot: ["破綻しない"],
        },
      ],
    });
    expect(bad.ok).toBe(false);
    expect(bad.errors.some((e) => e.includes("weight 合計"))).toBe(true);
  });

  it("Parsimony Policy と Rule of Two が単一題材の新ノード提案を自動保留し、2 題材再現で昇格させる", () => {
    const baseItem = {
      id: "f1",
      iteration: 1,
      category: "vocab_gap",
      severity: "high",
      source: "creator",
      clusterKey: "new-ceramic-node",
      summary: "新ノード候補",
      suggestedLayer: "L3_new_node",
      relatedNodes: ["phys.fracture"],
    };
    const skillItem = {
      id: "f2",
      iteration: 1,
      category: "skill_gap",
      severity: "high",
      source: "creator",
      clusterKey: "missing-ceramic-recipe",
      summary: "SKILL.md に陶器レシピ指針がない",
      suggestedLayer: "L2_skill",
      relatedNodes: ["phys.modal"],
    };

    const singleTask = buildTriageBacklog([
      { runId: "r1", taskId: "task-a", trace: [], frictionItems: [baseItem, skillItem] },
    ]);
    const nodeEntry1 = singleTask.backlog.find((b) => b.clusterKey === "new-ceramic-node");
    const skillEntry1 = singleTask.backlog.find((b) => b.clusterKey === "missing-ceramic-recipe");
    expect(nodeEntry1?.status).toBe("deferred_rule_of_two");
    expect(skillEntry1?.status).toBe("ready_L2");
    expect(singleTask.backlog[0]?.clusterKey).toBe("missing-ceramic-recipe");

    const twoTasks = buildTriageBacklog([
      { runId: "r1", taskId: "task-a", trace: [], frictionItems: [baseItem] },
      { runId: "r2", taskId: "task-b", trace: [], frictionItems: [{ ...baseItem, id: "f3" }] },
    ]);
    const nodeEntry2 = twoTasks.backlog.find((b) => b.clusterKey === "new-ceramic-node");
    expect(nodeEntry2?.status).toBe("ready_L3");
    expect(nodeEntry2?.distinctTasks).toBe(2);
  });

  it("連続停滞で pivot_structure を返し、上限到達で abort を返す", () => {
    const pivot = resolveIterationDecision({
      gate1: { passed: true },
      gate3: { verdict: "revise", weightedScore: 70, mustNotViolations: [], ab: { winner: "tie" } },
      previousEntries: [
        { iteration: 1, gate3: { verdict: "revise", weightedScore: 70, mustNotViolations: [], ab: null } },
        { iteration: 2, gate3: { verdict: "revise", weightedScore: 70, mustNotViolations: [], ab: { winner: "baseline" } } },
      ],
      maxIterations: 5,
      pivotAfterStagnant: 2,
      iteration: 3,
    });
    expect(pivot).toBe("pivot_structure");

    const abort = resolveIterationDecision({
      gate1: { passed: true },
      gate3: { verdict: "revise", weightedScore: 72, mustNotViolations: [] },
      previousEntries: [],
      maxIterations: 3,
      pivotAfterStagnant: 2,
      iteration: 3,
    });
    expect(abort).toBe("abort");
  });

  it("init-run → eval → record-critic（自動 eval_gap + 匿名 A/B 復号）→ record-friction → triage → review-html → calibrate が E2E で完結する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-si-e2e-"));
    try {
      const runsDir = join(tmp, "runs");
      const runId = "e2e-test-ceramic";

      // 1. init-run
      const initRes = runSi([
        "init-run",
        "--task",
        "ceramic-teacup-shatter",
        "--mode",
        "sheet_only",
        "--run-id",
        runId,
        "--out",
        runsDir,
        "--json",
      ]);
      expect(initRes.status).toBe(0);
      const runDir = join(runsDir, runId);
      expect(existsSync(join(runDir, "manifest.json"))).toBe(true);
      expect(existsSync(join(runDir, "critic-brief.json"))).toBe(true);

      // 最小の制約適合グラフ（2 variants 付き）を作成
      const graph1Path = join(tmp, "iter1.se.json");
      writeFileSync(
        graph1Path,
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
            params: {
              pitch: { type: "number", value: 1150, min: 600, max: 2400 },
              debrisAmt: { type: "number", value: 0.6, min: 0.1, max: 1.0 },
              seed: { type: "int", value: 11, min: 1, max: 99 },
            },
            variants: {
              wood_floor: { pitch: 820, debrisAmt: 0.5 },
              thin_porcelain: { pitch: 1850, debrisAmt: 0.8 },
            },
            nodes: {
              hit: { type: "phys.fracture", material: "glass_shatter", stage: "all", stress: 0, breakAt: 0, debris: "$debrisAmt", spanSec: 0.55, ampDecay: 16, seed: "$seed" },
              ring: { type: "phys.modal", material: "glass", freq: "$pitch", decay: 0.18, tonality: 0.28, seed: "$seed + 1" },
              mix: { type: "mix.layers", in1: "hit", gain1: 0, in2: "ring", gain2: -6 },
              lim: { type: "dyn.limiter", in: "mix", ceiling: -1.5, fadeOut: 0.06 },
              out: { type: "output.wav", in: "lim" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      // 2. eval iter-1
      const eval1 = runSi(["eval", "--run", runDir, "--graph", graph1Path, "--iteration", "1", "--hypothesis", "初期構成", "--json"]);
      expect(eval1.status).toBe(0);
      const eval1Json = JSON.parse(eval1.stdout) as { gate1: { passed: boolean; minScore: number }; criticFiles: string[] };
      expect(eval1Json.gate1.passed).toBe(true);
      // 情報遮断: critic-pack に *.se.json が一切入っていないこと
      const packFiles1 = readdirSync(join(runDir, "iter-1", "critic-pack"));
      expect(packFiles1.some((f) => f.endsWith(".se.json"))).toBe(false);
      expect(packFiles1.some((f) => f.endsWith(".wav"))).toBe(true);
      expect(packFiles1.some((f) => f.endsWith(".sheet.png"))).toBe(true);

      // 3. record-critic iter-1 (Gate1 は高得点なのに Critic は revise → 自動 eval_gap 起票を検証)
      const critic1Path = join(tmp, "critic1.json");
      writeFileSync(
        critic1Path,
        JSON.stringify({
          rubricScores: { identity: 3, temporal: 3, timbre: 3, variants: 4 },
          mustNotViolations: ["初撃がガラス寄りで陶器の乾いた質感が弱い"],
          verdict: "revise",
          audioEvidence: "初撃はガラス破砕に近く、後半の陶片バウンスの個別分離が不足している。",
          actionableFeedback: ["セラミック高域リングと個別陶片バウンスを追加する"],
        }),
        "utf8",
      );
      const rec1 = runSi(["record-critic", "--run", runDir, "--iteration", "1", "--file", critic1Path, "--json"]);
      expect(rec1.status).toBe(0);
      const rec1Json = JSON.parse(rec1.stdout) as { traceEntry: { decision: string }; autoEvalGap: { category: string } | null };
      expect(rec1Json.traceEntry.decision).toBe("continue");
      if (eval1Json.gate1.minScore >= 85) {
        expect(rec1Json.autoEvalGap?.category).toBe("eval_gap");
      }

      // 4. eval iter-2（匿名 A/B ペア生成）
      const graph2Path = join(tmp, "iter2.se.json");
      writeFileSync(graph2Path, readFileSync(graph1Path, "utf8").replace('"value": 1150', '"value": 1320'), "utf8");
      const eval2 = runSi(["eval", "--run", runDir, "--graph", graph2Path, "--iteration", "2", "--hypothesis", "高域調整", "--json"]);
      expect(eval2.status).toBe(0);
      expect(existsSync(join(runDir, "blind", "iter-2", "A", "slot-A.wav"))).toBe(true);
      expect(existsSync(join(runDir, "blind", "iter-2", "B", "slot-B.wav"))).toBe(true);
      expect(existsSync(join(runDir, "blind", "iter-2", "ab-compare.png"))).toBe(true);
      expect(existsSync(join(runDir, "private", "iter-2.ab-map.json"))).toBe(true);

      // 決定的スロット割当の検証
      const expectedSlot = deterministicBlindSlot(runId, 2);
      const abMap = JSON.parse(readFileSync(join(runDir, "private", "iter-2.ab-map.json"), "utf8")) as { candidateSlot: string };
      expect(abMap.candidateSlot).toBe(expectedSlot);

      // 5. record-critic iter-2（匿名選択を自動復号して accept 判定）
      const critic2Path = join(tmp, "critic2.json");
      writeFileSync(
        critic2Path,
        JSON.stringify({
          rubricScores: { identity: 4, temporal: 4, timbre: 4, variants: 5 },
          mustNotViolations: [],
          verdict: "pass",
          audioEvidence: "陶器の硬さと破片の収束が明瞭で 3 バリアントとも自然。",
          actionableFeedback: [],
          ab: {
            blindChoice: expectedSlot,
            reason: "破片の質感と明瞭度が改善した",
          },
        }),
        "utf8",
      );
      const rec2 = runSi(["record-critic", "--run", runDir, "--iteration", "2", "--file", critic2Path, "--json"]);
      expect(rec2.status).toBe(0);
      const rec2Json = JSON.parse(rec2.stdout) as { traceEntry: { decision: string; gate3: { ab: { winner: string; improved: boolean } } } };
      expect(rec2Json.traceEntry.gate3.ab.winner).toBe("candidate");
      expect(rec2Json.traceEntry.gate3.ab.improved).toBe(true);
      expect(rec2Json.traceEntry.decision).toBe("accept");

      // 6. record-friction & triage
      const frPath = join(tmp, "fr.json");
      writeFileSync(
        frPath,
        JSON.stringify([
          {
            id: "c1",
            iteration: 1,
            category: "skill_gap",
            severity: "medium",
            source: "creator",
            clusterKey: "ceramic-material-guide",
            summary: "陶器・磁器向けの質感ガイドが SKILL.md にない",
            suggestedLayer: "L2_skill",
            relatedNodes: ["phys.modal", "phys.fracture"],
          },
        ]),
        "utf8",
      );
      expect(runSi(["record-friction", "--run", runDir, "--file", frPath]).status).toBe(0);

      const triageOut = join(tmp, "triage.json");
      const triageMd = join(tmp, "triage.md");
      const triRes = runSi(["triage", "--runs", runsDir, "--out", triageOut, "--md", triageMd, "--json"]);
      expect(triRes.status).toBe(0);
      expect(existsSync(triageOut)).toBe(true);
      expect(existsSync(triageMd)).toBe(true);

      // 7. review-html（外部 URL ゼロを検証）
      const reviewPath = join(tmp, "review.html");
      const revRes = runSi(["review-html", "--run", runsDir, "--out", reviewPath]);
      expect(revRes.status).toBe(0);
      const html = readFileSync(reviewPath, "utf8");
      expect(html).not.toMatch(/https?:\/\//);
      expect(html).toContain("calibration.jsonl");

      // 8. calibrate
      const calPath = join(tmp, "calibration.jsonl");
      writeFileSync(
        calPath,
        `${JSON.stringify({
          schemaVersion: 1,
          tool: "segraph",
          runId,
          taskId: "ceramic-teacup-shatter",
          pairId: "iter-1-vs-iter-2",
          candidateIteration: 2,
          baselineIteration: 1,
          humanWinner: "candidate",
          humanRating: 4,
          pass: true,
          note: "良好",
        })}\n`,
        "utf8",
      );
      const calRes = runSi(["calibrate", "--runs", runsDir, "--labels", calPath, "--json"]);
      expect(calRes.status).toBe(0);
      const calJson = JSON.parse(calRes.stdout) as { abAgreement: number; passAgreement: number; needsCalibration: boolean };
      expect(calJson.abAgreement).toBe(1);
      expect(calJson.passAgreement).toBe(1);
      expect(calJson.needsCalibration).toBe(false);

      // 単位テスト: 不一致時に needsCalibration=true
      const calMismatch = computeCalibrationReport(
        [
          {
            runId,
            trace: [
              {
                iteration: 2,
                gate1: { minScore: 90 },
                gate3: { weightedScore: 84, verdict: "pass", ab: { winner: "candidate" } },
              },
            ],
          },
        ],
        [
          {
            runId,
            taskId: "ceramic-teacup-shatter",
            candidateIteration: 2,
            humanWinner: "baseline",
            humanRating: 2,
            pass: false,
          },
        ],
      );
      expect(calMismatch.abAgreement).toBe(0);
      expect(calMismatch.needsCalibration).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("benchmarks/ops-policy.json が検証を通過し、不正なプロファイルを拒否する", () => {
    const policy = JSON.parse(readFileSync(join(root, "benchmarks/ops-policy.json"), "utf8"));
    const okRes = validateOpsPolicy(policy);
    expect(okRes.ok).toBe(true);
    expect(okRes.errors).toEqual([]);

    const badRes = validateOpsPolicy({
      schemaVersion: 1,
      tool: "segraph",
      guardrails: {},
      profiles: {
        broken: {
          maxTasksPerRun: -1,
          maxIterationsPerTask: 2,
          allowLayer2SkillEdits: "yes",
          allowLayer3CoreEdits: false,
        },
      },
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.errors.length).toBeGreaterThanOrEqual(2);
  });

  it("resolved-clusters.json が解決済みクラスタを隔離し、reopenIfSeenAfter 以降の再発を最優先 reopened_regression へ昇格させる", () => {
    const friction = {
      id: "f-tonal",
      iteration: 1,
      category: "eval_gap",
      severity: "high",
      source: "critic",
      clusterKey: "sheet-all-passed-masks-tonal-spike-and-late-jump",
      summary: "tonalSpike 見逃し",
      suggestedLayer: "L2_diagnostic",
      relatedNodes: [],
    };
    const otherOpen = {
      id: "f-open",
      iteration: 1,
      category: "skill_gap",
      severity: "blocker",
      source: "creator",
      clusterKey: "open-skill-issue",
      summary: "未解決のスキル課題",
      suggestedLayer: "L2_skill",
      relatedNodes: [],
    };
    const resolvedClusters = [
      {
        clusterKey: "sheet-all-passed-masks-tonal-spike-and-late-jump",
        resolvedIn: "Wave21",
        resolvedAt: "2026-12-09T12:23:04.000Z",
        reopenIfSeenAfter: "2026-12-09T12:30:00.000Z",
        note: "Wave 21 で修正済み",
      },
    ];

    // 修正前の古いランのみ → resolvedBacklog へ分離され open には出ない
    const beforeReopen = buildTriageBacklog(
      [
        {
          runId: "old-run",
          taskId: "bamboo-shishi-odoshi-loop",
          manifest: { createdAt: "2026-12-09T10:00:00.000Z" },
          trace: [],
          frictionItems: [friction, otherOpen],
        },
      ],
      { resolvedClusters },
    );
    expect(beforeReopen.openClusters).toBe(1);
    expect(beforeReopen.resolvedClusters).toBe(1);
    expect(beforeReopen.backlog[0]?.clusterKey).toBe("open-skill-issue");
    expect(beforeReopen.resolvedBacklog[0]?.clusterKey).toBe("sheet-all-passed-masks-tonal-spike-and-late-jump");

    // 修正後の新規ランで再発 → blocker より上位の reopened_regression として最優先再起票される
    const reopened = buildTriageBacklog(
      [
        {
          runId: "old-run",
          taskId: "bamboo-shishi-odoshi-loop",
          manifest: { createdAt: "2026-12-09T10:00:00.000Z" },
          trace: [],
          frictionItems: [otherOpen],
        },
        {
          runId: "new-run",
          taskId: "ceramic-teacup-shatter",
          manifest: { createdAt: "2026-12-10T01:00:00.000Z" },
          trace: [],
          frictionItems: [friction],
        },
      ],
      { resolvedClusters },
    );
    expect(reopened.resolvedClusters).toBe(0);
    expect(reopened.backlog[0]?.clusterKey).toBe("sheet-all-passed-masks-tonal-spike-and-late-jump");
    expect(reopened.backlog[0]?.status).toBe("reopened_regression");
  });

  it("next-plan が未完了 dev ラン再開 → 未実施課題ローテーションを決定的に計画し、Holdout は weekly_goal のみ含める", () => {
    const suite = JSON.parse(readFileSync(join(root, "benchmarks/suite.json"), "utf8"));
    const policy = JSON.parse(readFileSync(join(root, "benchmarks/ops-policy.json"), "utf8"));

    const runs = [
      {
        runId: "run-in-progress",
        taskId: "medieval-drawbridge-chain",
        manifest: {
          createdAt: "2026-12-10T00:00:00.000Z",
          perceptionMode: "sheet_only",
          task: suite.tasks.find((t: { id: string }) => t.id === "medieval-drawbridge-chain"),
          defaults: suite.defaults,
        },
        trace: [
          {
            iteration: 1,
            timestamp: "2026-12-10T00:05:00.000Z",
            decision: "continue",
            gate1: { passed: true, minScore: 95, renderMs: 500 },
            gate3: { verdict: "revise", weightedScore: 68 },
          },
        ],
        frictionItems: [],
      },
    ];
    const triage = buildTriageBacklog(runs, { tool: "segraph" });

    const daily = computeNextPatrolPlan({
      suite,
      policy,
      profileName: "daily_patrol",
      runs,
      history: [],
      calibrationLabels: [],
      triage,
      nowIso: "2026-12-10T02:00:00.000Z",
    });
    expect(daily.selectedTasks).toHaveLength(1);
    expect(daily.selectedTasks[0]?.action).toBe("resume_run");
    expect(daily.selectedTasks[0]?.runId).toBe("run-in-progress");
    expect(daily.selectedTasks[0]?.nextIteration).toBe(2);
    expect(daily.holdoutVerificationTask).toBeNull();
    // ステップ番号が 1..N で連番になっていること
    daily.plannedSteps.forEach((s: string, i: number) => {
      expect(s.startsWith(`${i + 1}. `)).toBe(true);
    });

    const weekly = computeNextPatrolPlan({
      suite,
      policy,
      profileName: "weekly_goal",
      runs,
      history: [],
      calibrationLabels: [],
      triage,
      nowIso: "2026-12-10T02:00:00.000Z",
    });
    expect(weekly.selectedTasks).toHaveLength(2);
    expect(weekly.selectedTasks[0]?.action).toBe("resume_run");
    expect(weekly.selectedTasks[1]?.action).toBe("new_run");
    expect(weekly.holdoutVerificationTask).not.toBeNull();
  });

  it("snapshot-history / status / digest / review-html --unlabeled-only / prune 安全保護が CLI E2E で完結する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-si-ops-"));
    try {
      const runsDir = join(tmp, "runs");
      const historyPath = join(tmp, "history.jsonl");
      const labelsPath = join(tmp, "calibration.jsonl");
      const digestPath = join(tmp, "patrol-digest.md");
      const reviewUnlabeledPath = join(tmp, "review-unlabeled.html");

      // 3 つのダミーランを作成（run-1, run-2, run-3）
      const mkRun = (runId: string, taskId: string, createdAt: string, withAb: boolean) => {
        const dir = join(runsDir, runId);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "manifest.json"),
          JSON.stringify({
            schemaVersion: 1,
            tool: "segraph",
            suiteId: "segraph-dogfood-v1",
            runId,
            perceptionMode: "sheet_only",
            createdAt,
            task: {
              id: taskId,
              title: taskId,
              split: "dev",
              difficulty: "L3",
              prompt: "test prompt",
              constraints: { loop: false },
              rubric: [],
              mustNot: [],
            },
          }),
          "utf8",
        );
        const trace = [
          {
            schemaVersion: 1,
            iteration: 1,
            timestamp: createdAt,
            decision: withAb ? "continue" : "accept",
            gate1: { passed: true, minScore: 95, renderMs: 300 },
            gate3: { verdict: withAb ? "revise" : "pass", weightedScore: withAb ? 65 : 85, ab: null },
          },
        ];
        if (withAb) {
          trace.push({
            schemaVersion: 1,
            iteration: 2,
            timestamp: createdAt,
            decision: "accept",
            gate1: { passed: true, minScore: 98, renderMs: 320 },
            gate3: {
              verdict: "pass",
              weightedScore: 86,
              ab: {
                comparedAgainstIteration: 1,
                candidateSlot: "B",
                blindChoice: "B",
                winner: "candidate",
                improved: true,
                reason: "明確に改善",
              },
            },
          });
        }
        writeFileSync(join(dir, "trace.jsonl"), `${trace.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");
        writeFileSync(join(dir, "friction.json"), JSON.stringify({ schemaVersion: 1, items: [] }), "utf8");
      };

      mkRun("run-1-old", "ceramic-teacup-shatter", "2026-12-01T00:00:00.000Z", true);
      mkRun("run-2-mid", "bamboo-shishi-odoshi-loop", "2026-12-02T00:00:00.000Z", false);
      mkRun("run-3-new", "brass-pocketwatch-wind", "2026-12-03T00:00:00.000Z", false);

      // 1. history.jsonl 未作成のまま prune --keep-last 1 --apply → 全件保護され削除されない
      const pruneBlocked = runSi([
        "prune",
        "--runs",
        runsDir,
        "--history",
        historyPath,
        "--keep-last",
        "1",
        "--apply",
        "--json",
      ]);
      expect(pruneBlocked.status).toBe(0);
      const blockedJson = JSON.parse(pruneBlocked.stdout) as {
        removable: unknown[];
        blockedUnsnapshotted: unknown[];
        removed: string[];
      };
      expect(blockedJson.removable).toHaveLength(0);
      expect(blockedJson.blockedUnsnapshotted).toHaveLength(2);
      expect(blockedJson.removed).toHaveLength(0);
      expect(existsSync(join(runsDir, "run-1-old"))).toBe(true);

      // 2. snapshot-history 実行（2 回実行しても冪等）
      const snap1 = runSi(["snapshot-history", "--runs", runsDir, "--out", historyPath, "--json"]);
      expect(snap1.status).toBe(0);
      const snap1Json = JSON.parse(snap1.stdout) as { totalRecords: number; addedCount: number };
      expect(snap1Json.totalRecords).toBe(3);
      expect(snap1Json.addedCount).toBe(3);

      const snap2 = runSi(["snapshot-history", "--runs", runsDir, "--out", historyPath, "--json"]);
      expect(snap2.status).toBe(0);
      const snap2Json = JSON.parse(snap2.stdout) as { totalRecords: number; addedCount: number };
      expect(snap2Json.totalRecords).toBe(3);
      expect(snap2Json.addedCount).toBe(0);

      // ユニット確認: mergeHistoryRecords は既存 gitCommit を消さない
      const mergedKeepCommit = mergeHistoryRecords(
        [{ runId: "r1", iterations: 2, finalDecision: "accept", finalCriticScore: 80, frictionCount: 1, gitCommit: "abc1234", createdAt: "2026-12-01" }],
        [{ runId: "r1", iterations: 2, finalDecision: "accept", finalCriticScore: 80, frictionCount: 1, gitCommit: null, createdAt: "2026-12-01" }],
      );
      expect(mergedKeepCommit[0]?.gitCommit).toBe("abc1234");

      // 3. review-html --unlabeled-only: 最初は未投票ペア 1 件表示、ラベル追記後は 0 件になる
      const revBefore = runSi([
        "review-html",
        "--run",
        runsDir,
        "--labels",
        labelsPath,
        "--unlabeled-only",
        "--out",
        reviewUnlabeledPath,
      ]);
      expect(revBefore.status).toBe(0);
      expect(revBefore.stdout).toContain("1 runs, 1 pairs, unlabeled-only");

      writeFileSync(
        labelsPath,
        `${JSON.stringify({
          schemaVersion: 1,
          tool: "segraph",
          runId: "run-1-old",
          taskId: "ceramic-teacup-shatter",
          pairId: "iter-1-vs-iter-2",
          candidateIteration: 2,
          baselineIteration: 1,
          humanWinner: "candidate",
          humanRating: 4,
          pass: true,
        })}\n`,
        "utf8",
      );
      const revAfter = runSi([
        "review-html",
        "--run",
        runsDir,
        "--labels",
        labelsPath,
        "--unlabeled-only",
        "--out",
        reviewUnlabeledPath,
      ]);
      expect(revAfter.status).toBe(0);
      expect(revAfter.stdout).toContain("0 runs, 0 pairs, unlabeled-only");
      const emptyHtml = readFileSync(reviewUnlabeledPath, "utf8");
      expect(emptyHtml).not.toMatch(/https?:\/\//);

      // 4. status & digest
      const stRes = runSi([
        "status",
        "--runs",
        runsDir,
        "--history",
        historyPath,
        "--labels",
        labelsPath,
        "--json",
      ]);
      expect(stRes.status).toBe(0);
      const stJson = JSON.parse(stRes.stdout) as {
        coverage: { devRun: number; devPassed: number };
        calibration: { abAgreement: number; unlabeledPairsCount: number };
      };
      expect(stJson.coverage.devRun).toBe(3);
      expect(stJson.coverage.devPassed).toBe(3);
      expect(stJson.calibration.abAgreement).toBe(1);
      expect(stJson.calibration.unlabeledPairsCount).toBe(0);

      const digRes = runSi([
        "digest",
        "--profile",
        "daily_patrol",
        "--runs",
        runsDir,
        "--history",
        historyPath,
        "--labels",
        labelsPath,
        "--out",
        digestPath,
        "--json",
      ]);
      expect(digRes.status).toBe(0);
      expect(existsSync(digestPath)).toBe(true);
      expect(readFileSync(digestPath, "utf8")).toContain("segraph Self-Improvement Patrol Digest");

      // 5. snapshot 済みなので prune --keep-last 1 --apply で古い 2 件のみ安全削除され最新 1 件が残る
      const pruneApplied = runSi([
        "prune",
        "--runs",
        runsDir,
        "--history",
        historyPath,
        "--keep-last",
        "1",
        "--apply",
        "--json",
      ]);
      expect(pruneApplied.status).toBe(0);
      const appliedJson = JSON.parse(pruneApplied.stdout) as { keptCount: number; removed: string[] };
      expect(appliedJson.keptCount).toBe(1);
      expect(appliedJson.removed).toEqual(["run-2-mid", "run-1-old"]);
      expect(existsSync(join(runsDir, "run-3-new"))).toBe(true);
      expect(existsSync(join(runsDir, "run-1-old"))).toBe(false);

      // ユニット確認: planPruneRuns は keepLast=1 を常に守る
      const unitPrune = planPruneRuns([], [], 1);
      expect(unitPrune.removable).toHaveLength(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("render が失敗した場合、並列 compare の PNG が renderDir / critic-pack へ漏出しない", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-si-render-fail-"));
    try {
      const runDir = join(tmp, "run");
      mkdirSync(runDir, { recursive: true });
      const graphPath = join(tmp, "valid-with-variants.se.json");
      writeFileSync(
        graphPath,
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
            params: { pitch: { type: "number", value: 440, min: 220, max: 880 } },
            variants: { high: { pitch: 660 } },
            nodes: {
              osc: { type: "osc.basic", wave: "sine", freq: "$pitch", gain: -6 },
              lim: { type: "dyn.limiter", in: "osc", ceiling: -1, fadeOut: 0.02 },
              out: { type: "output.wav", in: "lim" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      // 不正な zoom 指定により validate は成功・render --zoom は失敗・通常 compare は成功する状況を作る
      const rec = await evaluateSegraphIteration({
        runDir,
        task: {
          id: "render-fail-regression",
          constraints: { minScore: 70 },
          inspection: { layers: false, zoom: "0.5:0.1" },
        },
        defaults: { minGate1Score: 70, requireZeroWarnings: false },
        graphFile: graphPath,
        iteration: 1,
      });

      expect(rec.gate1.validateOk).toBe(true);
      expect(rec.gate1.renderOk).toBe(false);
      expect(rec.gate1.hasComparePng).toBe(false);
      expect(existsSync(join(runDir, "iter-1", "render", "compare-variants.png"))).toBe(false);
      expect(existsSync(join(runDir, "iter-1", "critic-pack", "compare-variants.png"))).toBe(false);
      expect(rec.criticFiles.some((f: string) => f.includes("compare-variants"))).toBe(false);
      expect(existsSync(join(runDir, "iter-1", ".tmp-compare-variants.png"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
