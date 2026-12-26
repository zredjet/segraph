# 自己改善ループ 共通プロトコル仕様 v1（Self-Improvement Protocol）

`segraph`・`fxgraph` をはじめとする「AI（CLI）と人間（GUI）が単一 JSON ノードグラフを共有編集する決定的制作ツール群」で、**AI エージェント自身が自己改善ループを自動・半自動で回し続けるための共通プロトコル（`schemaVersion: 1`）**を定義する。

最初に `segraph` を対象として実装・実証し、同一のスキーマと運用規律を `fxgraph` 等へ横展開できる構造とする。

---

## 1. 設計思想と不変条件

1. **衛生スコアと知覚品質を分離する（Goodhart 対策）**:
   - 決定的な `score` / `audit --strict` は「壊れていない（衛生）」を保証するハードゲート（Gate 1）とし、題材らしさ・演出・質感はブラインド審査（Gate 3）と匿名ペアワイズ A/B 比較で判定する。
2. **役割ごとの情報遮断（Information Firewall）を強制する**:
   - 制作者（Creator）に実装ソースを読ませず、審査者（Critic）にグラフ JSON や制作過程を見せない。これにより「ツールとスキルだけで解けるか」を偽りなく測る。
3. **すべての試行と摩擦を機械可読ログへ残す**:
   - 人間の記憶や会話ログに頼らず、`trace.jsonl` と `friction.json` に全試行の推移・警告・回り道・Gate 1 vs Gate 3 の乖離を蓄積する。
4. **肥大化防止（Parsimony Policy）をプロトコルに埋め込む**:
   - 新規ノードの乱造を防ぐため、改善コスト優先順位と **Rule of Two（独立 2 題材以上で回避不能）** をトリアージで強制する。
5. **人間の感性との定期キャリブレーション**:
   - 人間は毎回張り付かず、オフライン A/B レビュー HTML から少数ラベル（`calibration.jsonl`）を出力して Critic・`score` の一致率を校正する。
6. **ツールの設計の柱を侵さない**:
   - 対象リポジトリの `CLAUDE.md` / `docs/SPEC.md` が定める設計の柱（単一 JSON・決定性・ノード定義 1 か所・`params` 露出・ゼロ依存等）に触れる変更は自動適用せず、人間承認ゲートへ上げる。

---

## 2. 3 層クローズドループ

| 層 | 周期 | 入力 | 変更対象 | 合格ゲート |
|---|---|---|---|---|
| **Layer 1: アセット収束ループ** | 分単位 | ベンチマーク課題 1 件 | グラフファイル（`*.se.json` 等） | Gate 1 全項目通過 ＋ Gate 3（Critic 合格＆A/B 改善） |
| **Layer 2: スキル・診断・部品ループ** | 時間〜日単位 | 複数 run の `friction.json` / `trace.jsonl` | `SKILL.md`・`recipes/`・`parts/`・警告／`score`・エラー `hint` | 既存全テスト通過 ＋ 影響課題での再ドッグフーディング改善 |
| **Layer 3: エンジン・Wave 進化ループ** | 日〜週単位 | Triage で昇格した `ready_L3` チケット | 既存ノード拡張・グラフ言語・CLI・新ノード（Rule of Two 必須） | 隔離 worktree 実装 ＋ **既存全回帰ビット一致** ＋ 再ドッグフーディング＋Holdout 検証 ＋ 人間承認 |

---

## 3. 役割と情報遮断ルール（Information Firewall）

| 役割 | 読めるもの | 閲覧禁止 | 主な出力 |
|---|---|---|---|
| **Creator** | `skills/<tool>/`、CLI 実行結果、`benchmarks/suite.json` の当該課題、前反復の Critic フィードバック | `packages/core/src/`、`packages/cli/src/`、`packages/editor/src/`、`ab-map.json` | グラフファイル、各反復の `hypothesis`、`friction`（制作側） |
| **Critic** | 当該課題の `prompt` / `rubric` / `mustNot`、ステージングされた成果物（実音声/画像・シート・統計・匿名 A/B ペア） | グラフ JSON（`*.se.json` 等）、ソースコード、Creator の試行履歴、`ab-map.json` | 構造化評価 JSON（`critic-iterN.json`）、`friction`（知覚／評価ズレ側） |
| **Triage / Analyst** | 複数 run の `trace.jsonl`・`friction.json`、`docs/SPEC.md`、`docs/NODES.md`、`skills/<tool>/` | （なし） | `TriageBacklog` JSON / Markdown |
| **Implementer** | 対象リポジトリ全体（隔離 git worktree 上）＋ Triage チケット | Holdout 課題の詳細に最適化したハードコード | 実装差分・テスト・`SPEC.md`・`NODES.md`・`SKILL.md` |
| **Verifier** | 実装ブランチ、既存回帰テスト、フレッシュな Creator/Critic による再実行結果 | （なし） | Before/After 比較レポート・人間承認用レビュー HTML |

### 知覚モード（`perceptionMode`）

Creator には 2 つの知覚モードを切り替え可能とする：

- `"sheet_only"`: 実音声（`.wav`）を聴かず、Audio Sheet / Layers Sheet / Zoom Sheet / 統計・警告だけで制作する。**視覚診断の死角（`perception_gap`）や非マルチモーダル AI 利用時の課題をあぶり出すストレスモード**。
- `"multimodal"`: シート・統計に加え、実音声／実アニメーションも直接知覚して制作する。**知覚の壁を外した上で DSP・物理表現の限界（`vocab_gap`）を特定するモード**。

**Critic は常に最大知覚（`segraph` では実 `.wav` 直接聴取＋Audio Sheet＋Zoom＋`stats.json`）を用いる。**

---

## 4. 共通データスキーマ（`schemaVersion: 1`）

### 4.1 `BenchmarkSuite`（`benchmarks/suite.json`）

```json
{
  "schemaVersion": 1,
  "tool": "segraph",
  "suiteId": "segraph-dogfood-v1",
  "description": "説明",
  "defaults": {
    "maxIterations": 6,
    "pivotAfterStagnant": 2,
    "minGate1Score": 80,
    "requireZeroWarnings": true,
    "perceptionMode": "sheet_only"
  },
  "tasks": [
    {
      "id": "ceramic-teacup-shatter",
      "title": "陶器ティーカップの落下破壊と破片転がり",
      "split": "dev",
      "difficulty": "L3",
      "category": "physical-fracture",
      "prompt": "自然言語の制作指示",
      "constraints": {
        "loop": false,
        "durationRangeSec": [0.8, 1.8],
        "requiredVariants": ["stone_floor", "wood_floor"],
        "minScore": 80,
        "maxLeadMs": 3.0,
        "maxMonoLossDb": 2.0,
        "maxRenderMs": 1500,
        "maxFileKb": 350
      },
      "inspection": {
        "zoom": "0:0.35",
        "layers": true
      },
      "rubric": [
        { "id": "identity", "weight": 0.30, "label": "題材識別性", "criteria": "..." },
        { "id": "temporal", "weight": 0.25, "label": "時間構造・緩急", "criteria": "..." },
        { "id": "timbre", "weight": 0.25, "label": "質感・物理的説得力", "criteria": "..." },
        { "id": "variants", "weight": 0.20, "label": "バリアント差別化・実用性", "criteria": "..." }
      ],
      "mustNot": [
        "木琴や音階のような反復ピッチ音になる"
      ]
    }
  ]
}
```

- `split`: `"dev"`（改善ループで使用）または `"holdout"`（過学習防止のため Triage 設計には使わず検証専用）。全体の 20〜30% を `holdout` とする。
- `rubric[].weight` の総和は `1.0`（許容誤差 `±0.001`）。

### 4.2 `IterationTraceEntry`（`runs/<runId>/trace.jsonl` の 1 行）

```json
{
  "schemaVersion": 1,
  "tool": "segraph",
  "runId": "20261209-ceramic-teacup-shatter-01",
  "taskId": "ceramic-teacup-shatter",
  "iteration": 2,
  "timestamp": "2026-12-09T18:45:00.000Z",
  "perceptionMode": "sheet_only",
  "graphPath": "out/self-improve/runs/.../iter-2/graph.se.json",
  "graphSha256": "...",
  "graphSummary": {
    "nodeCount": 14,
    "nodeTypes": ["phys.fracture", "phys.modal", "mix.layers", "dyn.limiter", "output.wav"],
    "paramCount": 6,
    "variantNames": ["stone_floor", "wood_floor"],
    "durationSec": 1.35,
    "loop": false
  },
  "hypothesis": "変更意図（1〜3 箇所の具体的仮説）",
  "gate1": {
    "passed": true,
    "validateOk": true,
    "auditOk": true,
    "minScore": 91,
    "avgScore": 93,
    "warnings": [],
    "constraintViolations": [],
    "renderMs": 210,
    "maxWavBytes": 259244,
    "variants": [
      { "name": "default", "score": 94, "grade": "S", "lufs": -15.2, "truePeakDbtp": -1.5, "monoLossDb": 0.4, "phoneLossDb": 4.2, "leadingSilenceMs": 0.2, "warnings": [] }
    ]
  },
  "gate2": null,
  "gate3": {
    "rubricScores": { "identity": 4, "temporal": 4, "timbre": 4, "variants": 5 },
    "weightedScore": 84,
    "mustNotViolations": [],
    "verdict": "pass",
    "audioEvidence": "聴取・シート確認から得た客観所見",
    "actionableFeedback": ["次の改善点（最大 3 点）"],
    "ab": {
      "comparedAgainstIteration": 1,
      "blindChoice": "B",
      "candidateSlot": "B",
      "winner": "candidate",
      "improved": true,
      "reason": "B の方が..."
    }
  },
  "decision": "accept"
}
```

### 4.3 匿名ペアワイズ A/B 比較プロトコル（Unblinding & 主役リアリティ優先則）

- `iteration >= 2` のとき、評価ハーネスは直前の最良反復（`bestIteration`）と今回反復（`candidate`）の成果物を、`blind/iter-<n>/A.*` と `blind/iter-<n>/B.*` に**決定的ハッシュでランダム割当**して配置し、対応表を `private/iter-<n>.ab-map.json` へ隠匿保存する。
- Critic は `blind/iter-<n>/` 内の `A` と `B`（各バリアント含む）だけを比較し、`blindChoice: "A" | "B" | "tie"` と理由を返す。
- **主役リアリティ優先則（Primary Perceptual Regression Veto — 人間キャリブレーション由来）**:
  - 副次的な欠陥（末尾の微小共鳴、定常ノイズ床の単調さ等）を直したとしても、**題材の中核をなす主役要素の知覚リアリティが悪化した場合（例: 破壊の初撃が鈍いポップへ劣化する、水流が水槽・排水溝のような合成気泡チャープへ劣化する）は、A/B 勝者にしてはならない**。
  - 「素朴だが主役の質感・初撃が自然」な音と「合成臭・主役劣化を伴う高機能な音」の比較では、必ず前者を優位とする。
- `record-critic` が `ab-map.json` を読んで自動で `winner: "candidate" | "baseline" | "tie"` へ復号し、`trace.jsonl` へ記録する。

### 4.4 `FrictionReport`（`runs/<runId>/friction.json`）

```json
{
  "schemaVersion": 1,
  "tool": "segraph",
  "runId": "...",
  "taskId": "...",
  "items": [
    {
      "id": "fr-01",
      "iteration": 1,
      "category": "eval_gap",
      "severity": "high",
      "source": "automated",
      "clusterKey": "score-passes-unnatural-ceramic-tail",
      "summary": "1 行要約",
      "detail": "詳細と再現条件",
      "workaround": "取った回避策（なければ null）",
      "relatedNodes": ["phys.fracture", "phys.modal"],
      "timeRangeMs": [220, 780],
      "evidencePaths": ["iter-1/render/graph.sheet.png"],
      "suggestedLayer": "L2_diagnostic"
    }
  ]
}
```

- `category`（5 種）:
  - `vocab_gap`: 物理モデル・DSP・表現語彙の不足
  - `perception_gap`: Audio Sheet / Contact Sheet / 統計で気づけなかった問題
  - `workflow_gap`: CLI・グラフ形式・式・バリアント・エラーメッセージの摩擦
  - `skill_gap`: `SKILL.md`・`format.md`・レシピ・部品ライブラリの記述不足や誤誘導
  - `eval_gap`: **Gate 1 は高得点（例: `score >= 85` かつ警告ゼロ）なのに Gate 3 が不合格だった乖離**（ハーネスが自動起票も行う）
- `suggestedLayer`（4 種）: `L2_skill` / `L2_diagnostic` / `L3_param_or_cli` / `L3_new_node`

### 4.5 `TriageBacklog`（`triage` 出力）と Parsimony Policy

トリアージは複数 run の `friction.json` を `clusterKey` でクラスタリングし、次の式で優先度スコアを決定的に算出する：

$$\text{priority} = \left(\sum \text{severityWeight}\right) \times (1 + 0.35 \times (\text{distinctTasks} - 1)) \times \text{layerMultiplier}$$

- `severityWeight`: `blocker=10`, `high=6`, `medium=3`, `low=1`
- `layerMultiplier`（肥大化防止・低コスト優先）:
  - `L2_skill`: `1.00`
  - `L2_diagnostic`: `0.90`
  - `L3_param_or_cli`: `0.75`
  - `L3_new_node`: `0.45`
- **Rule of Two（新ノード乱造防止）**:
  - `suggestedLayer === "L3_new_node"` のクラスタは、`distinctTasks >= 2` を満たさない限り `status: "deferred_rule_of_two"` に自動保留される（単一題材のための専用ノード追加を禁止）。
  - 設計の柱（単一 JSON・決定性・ゼロ依存等）に影響するものは `needsHumanPillarReview: true` を付与する。

### 4.6 終了・転換ルール（Layer 1 Stopping Rules）

- **合格終了 (`accept`)**: `gate1.passed === true` かつ `gate3.verdict === "pass"` かつ `gate3.mustNotViolations.length === 0`（かつ `iteration >= 2` の場合は `ab.winner !== "baseline"`）。
- **構造転換 (`pivot_structure`)**: 2 反復連続で改善しない（`ab.winner !== "candidate"` または `weightedScore` 停滞）場合、同パラメータ微調整を打ち切り、ノード構成・合成方式を全面見直しする（`SKILL.md` の原則と統一）。
- **予算打ち切り (`abort`)**: `iteration >= maxIterations` 到達時に終了し、残課題を `friction.json` へ必ず記録する。

### 4.7 人間キャリブレーション（`benchmarks/calibration.jsonl`）

オフラインレビュー HTML（`pnpm self-improve review-html`）から人間が A/B 投票・5 段階評価・短評をエクスポートする形式：

```json
{
  "schemaVersion": 1,
  "tool": "segraph",
  "runId": "...",
  "taskId": "...",
  "pairId": "iter-1-vs-iter-2",
  "candidateIteration": 2,
  "baselineIteration": 1,
  "humanWinner": "candidate",
  "humanRating": 4,
  "pass": true,
  "note": "陶器の硬さは出たが後半の転がりが少し単調",
  "labeledAt": "2026-12-09T19:00:00.000Z"
}
```

`pnpm self-improve calibrate` で以下を定期計測する：
- **Critic-Human A/B 一致率**（目標: `>= 80%`、下回ったら Critic ルーブリックを校正）
- **Critic-Human Pass 一致率**（目標: `>= 80%`）
- **Gate 1 Score と Human Rating の順位相関**（乖離が大きい軸を `eval_gap` として抽出）

---

## 5. ツール別アダプタ契約（`segraph` v1 → `fxgraph` 将来拡張）

共通プロトコルは「アダプタ 1 ファイル差し替え」で他ツールへ横展開する。

| 契約項目 | `segraph` アダプタ（今回実装） | `fxgraph` アダプタ（次期横展開） |
|---|---|---|
| グラフ拡張子 | `*.se.json` | `*.fx.json` |
| Gate 1 検証・監査 | `segraph validate` + `audit --all-variants --strict --json` + `score --all-variants --json` | `fxgraph validate` + `lint --strict` + `audit --bounds --strict --json` + `score --json` |
| 成果物生成 | `segraph render --all-variants --layers [--zoom] --out` + `compare --all-variants` | `fxgraph render --all-variants --diagnose --out` + `compare --all-variants` |
| Critic 入力メディア | 実 `.wav`（default + 全 variants）＋ `*.sheet.png` ＋ `*.zoom.sheet.png` ＋ `*.layers.sheet.png` ＋ `*.stats.json` ＋ `compare.png` | `*.contact.png` ＋ `*.contact.light.png` ＋ 出力 GIF/APNG ＋ `*.stats.json` ＋ `compare.png` |
| レビュー HTML | Web Audio 再生・A/B 切替・モノラル/スマホ模擬・Audio Sheet 展開・`calibration.jsonl` 書き出し | アニメ再生・暗/明背景切替・A/B 並列比較・`calibration.jsonl` 書き出し |

---

## 6. CLI リファレンス（`pnpm self-improve`）

```sh
# 設計・評価・摩擦・キャリブレーション（コア）
pnpm self-improve validate-suite [benchmarks/suite.json] [--policy benchmarks/ops-policy.json]
pnpm self-improve init-run --task <taskId> [--mode sheet_only|multimodal] [--run-id <id>] [--suite benchmarks/suite.json] [--out out/self-improve/runs]
pnpm self-improve eval --run <runDir> --graph <file.se.json> --iteration <n> [--hypothesis "..."]
pnpm self-improve record-critic --run <runDir> --iteration <n> --file <critic.json>
pnpm self-improve record-friction --run <runDir> --file <friction.json>
pnpm self-improve triage --runs <runsDir> [--resolved benchmarks/resolved-clusters.json] [--all] [--out <backlog.json>] [--md <backlog.md>]
pnpm self-improve review-html --run <runDir> [--labels benchmarks/calibration.jsonl] [--unlabeled-only] [--out <review.html>]
pnpm self-improve calibrate --runs <runsDir> --labels <calibration.jsonl> [--json]

# 定常運用（/schedule・/goal 自動巡回向け・詳細は docs/SELF_IMPROVE_RUNBOOK.md）
pnpm self-improve status [--json]
pnpm self-improve next-plan [--profile daily_patrol|weekly_goal|health_check] [--json]
pnpm self-improve snapshot-history [--runs out/self-improve/runs] [--out benchmarks/history.jsonl] [--json]
pnpm self-improve digest [--profile daily_patrol|weekly_goal|health_check] [--out out/self-improve/patrol-digest.md] [--json]
pnpm self-improve prune [--runs out/self-improve/runs] [--history benchmarks/history.jsonl] [--keep-last 20] [--apply] [--json]
```
