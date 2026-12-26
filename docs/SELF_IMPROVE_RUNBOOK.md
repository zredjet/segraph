# segraph 自己改善ループ 定常運用ランブック（`/schedule`・`/goal` 対応）

本ランブックは、[`docs/SELF_IMPROVE_PROTOCOL.md`](SELF_IMPROVE_PROTOCOL.md) で定義した自己改善ループを、ステートレスな新規セッション（`/schedule` 定常巡回・`/goal` 自律改善キャンペーン・Antigravity バックグラウンド自動化）から**安全・決定的・非破壊的**に継続運用するための標準手順書です。

---

## 1. 定常運用アーキテクチャと台帳ファイル

| ファイル | 役割 | Git 管理 |
|---|---|---|
| [`benchmarks/suite.json`](../benchmarks/suite.json) | 固定ベンチマーク課題（`dev` 6 題 + `holdout` 2 題） | 追跡 |
| [`benchmarks/ops-policy.json`](../benchmarks/ops-policy.json) | 運用プロファイル（`daily_patrol` / `weekly_goal` / `health_check`）と安全境界 | 追跡 |
| [`benchmarks/history.jsonl`](../benchmarks/history.jsonl) | 全ランのコンパクトな KPI 時系列台帳（`snapshot-history` で追記・冪等マージ） | 追跡 |
| [`benchmarks/resolved-clusters.json`](../benchmarks/resolved-clusters.json) | Layer 2 / Layer 3 で解決済みの摩擦クラスタ台帳（`reopenIfSeenAfter` 以降の再発を自動 `reopened_regression` 起票） | 追跡 |
| [`benchmarks/calibration.jsonl`](../benchmarks/calibration.jsonl) | 人間のブラインド A/B 聴感ラベル（耳合わせ基準） | 追跡 |
| `out/self-improve/runs/<runId>/` | 生の反復出力（WAV・Audio Sheet・trace・friction・匿名 A/B） | 除外（`prune` で最新 20 件保持） |
| `out/self-improve/triage-latest.{json,md}` | 解決済みフィルタ＋再発検知済みの最新トリアージ結果 | 除外 |
| `out/self-improve/patrol-digest.md` | 巡回ごとの 1 ページ運用ダイジェスト（KPI・Alerts・次アクション） | 除外 |
| `out/self-improve/human-review.html` / `human-review-unlabeled.html` | オフライン人間キャリブレーション画面（全件 / 未投票ペア専用） | 除外 |

---

## 2. 運用プロファイルと絶対ガードレール

`benchmarks/ops-policy.json` に定義された 3 プロファイルを使い分けます。

| プロファイル | 用途 | 1 回あたり課題数 | 最大反復 | Holdout | Layer 2 編集 | Layer 3 編集 | 位置づけ |
|---|---|---:|---:|:---:|:---:|:---:|---|
| `daily_patrol` | `/schedule` 定期巡回 | 1 | 3 | 不可 | 不可 | 不可 | **完全非破壊**（課題実行・摩擦収集・KPI/ダイジェスト更新のみ） |
| `weekly_goal` | `/goal` 自律改善 | 2 | 4 | 可 | 可 | 可（隔離 worktree） | **一気通貫改善**（Layer 1 → Triage → Layer 2/3 → 回帰＆Holdout 実証） |
| `health_check` | 健全性監査 | 0 | 0 | 不可 | 不可 | 不可 | スイート・キャリブレーション・履歴・バックログの点検のみ |

### 絶対ガードレール（全プロファイル共通）
1. **対象リポジトリ厳守**: `/Users/redjet/aruma/repos/zredjet/segraph` のみを操作し、他リポジトリ（`fxgraph` 等）は一切変更しない。
2. **リモート反映禁止**: `git push` および破壊的 git 操作（`reset --hard`, `push --force` 等）は一切実行しない。
3. **設計の柱の保護**: 単一 `*.se.json` 原典・AI 知覚可能出力・100% 決定性・`@segraph/core` 外部ランタイム依存ゼロ・オフライン単一 HTML（外部 URL ゼロ）に抵触する変更は自動実装せず `needs_human_pillar_review` として人間にエスカレーションする。
4. **情報遮断（Information Firewall）**: Critic エージェントへは `critic-brief.json`、`iter-<n>/critic-pack/*`、`blind/iter-<n>/*` のみを渡し、`*.se.json`・Creator の仮説・履歴・ソースコードは一切見せない。
5. **Primary Perceptual Regression Veto（人間校正ルール）**: ブラインド A/B 比較において、候補が副次的な問題（例: 後半の収束・ループ継ぎ目）を改善していても、**主要な音質・手触り（例: 水流に人工的な気泡チャープ混入、破壊初撃の鈍化）が悪化していれば候補を勝たせない**。
6. **Rule of Two & 隔離 worktree**: 新ノード追加（`L3_new_node`）は独立 2 題材以上で再現しない限り自動保留。Layer 3 のコア・CLI 変更は隔離 `git worktree` で実装し、`pnpm test`（全 122 examples の 100% ビット一致回帰含む）＋ `pnpm typecheck` 通過後のみ統合する。
7. **安全プルーニング**: `prune` は `benchmarks/history.jsonl` に記録済みのランのみを削除対象とし、未登録ランは自動保護する。

---

## 3. コマンド実行環境と日常 CLI

macOS 環境で `mise` 管理の Node/pnpm を確実に呼び出すため、コマンドはリポジトリ指定付きで実行します。

```sh
# 実行プレフィックス（以下では pnpm self-improve と略記）
/opt/homebrew/bin/mise exec -- pnpm --dir /Users/redjet/aruma/repos/zredjet/segraph <command>
```

### 日常運用コマンド一覧

```sh
# 1. スイート＆運用ポリシー検証
pnpm self-improve validate-suite

# 2. 現在の運用ダッシュボード（カバレッジ・KPI・キャリブレーション・Alerts・オープン課題）
pnpm self-improve status

# 3. 次に実行すべき課題・改善候補の決定的プラン算出
pnpm self-improve next-plan --profile daily_patrol
pnpm self-improve next-plan --profile weekly_goal

# 4. ラン実績を benchmarks/history.jsonl へ冪等スナップショット
pnpm self-improve snapshot-history

# 5. 解決済み台帳（benchmarks/resolved-clusters.json）を反映したトリアージ更新
pnpm self-improve triage --runs out/self-improve/runs \
  --out out/self-improve/triage-latest.json \
  --md out/self-improve/triage-latest.md

# 6. 未投票ペア専用 / 全件の人間キャリブレーション HTML 更新
pnpm self-improve review-html --run out/self-improve/runs --unlabeled-only \
  --out out/self-improve/human-review-unlabeled.html
pnpm self-improve review-html --run out/self-improve/runs \
  --out out/self-improve/human-review.html

# 7. 1 ページ巡回ダイジェスト生成
pnpm self-improve digest --profile daily_patrol --out out/self-improve/patrol-digest.md

# 8. 履歴保存済みの古いランを安全整理（デフォルト dry-run、--apply で実行）
pnpm self-improve prune --keep-last 20
pnpm self-improve prune --keep-last 20 --apply

# 9. 人間キャリブレーション一致率の監査（80% 未満で exit code 2）
pnpm self-improve calibrate --runs out/self-improve/runs --labels benchmarks/calibration.jsonl
```

---

## 4. `/schedule`（定常巡回・`daily_patrol`）プロンプト

`/schedule`（またはバックグラウンド定期自動化）にそのまま渡せる、ステートレス完結型プロンプトです。コアコードやスキルには一切手を入れず、**1 課題のブラインド実行＋摩擦収集＋KPI/ダイジェスト更新**のみを安全に行います。

```text
対象リポジトリは `/Users/redjet/aruma/repos/zredjet/segraph` のみ（他リポジトリ編集・`git push`・`packages/` や `skills/` の編集は禁止）。
コマンド実行時は `/opt/homebrew/bin/mise exec -- pnpm --dir /Users/redjet/aruma/repos/zredjet/segraph ...` を使用する。

`docs/SELF_IMPROVE_RUNBOOK.md` と `benchmarks/ops-policy.json` の `daily_patrol` プロファイルに従い、定常巡回を 1 サイクル実行してください：

1. `pnpm self-improve validate-suite` と `pnpm self-improve next-plan --profile daily_patrol --json` を実行し、今回の対象課題（未完了ランの再開、または `dev` 未実施・最古課題 1 件）を確定する。
2. 対象課題について、厳密な情報遮断のもとで Layer 1 ループ（最大 3 反復）を実行する：
   - **Blind Creator サブエージェント**: `skills/segraph/SKILL.md` と `skills/segraph/format.md` およびお題ブリーフのみを参照し、`*.se.json` を設計・改善する（`packages/core/src` 等は読まない）。毎反復 `pnpm self-improve eval` で Gate 1・Critic Pack・匿名 A/B ペアを生成する。
   - **Calibrated Blind Critic サブエージェント**: `critic-brief.json`、`iter-<n>/critic-pack/*`（実 `.wav` 聴取 + Audio Sheet 視認）、`blind/iter-<n>/*` のみを評価し（`*.se.json`・仮説・前後の反復番号は絶対に見ない）、JSON 評価を作成して `pnpm self-improve record-critic` へ記録する。
   - **Primary Perceptual Regression Veto**: A/B 比較では副次的欠陥の改善よりも一次音質の破綻（不自然な気泡チャープ、初撃の鈍化、金属/シンセ臭）がない側を優先する。
   - `decision === "accept"` または `abort`（最大 3 反復）で終了し、発見した設計・診断・表現の摩擦を `pnpm self-improve record-friction` へ記録する。
3. 完了後に以下を実行して台帳とレポートを更新する：
   - `pnpm self-improve snapshot-history`
   - `pnpm self-improve triage --runs out/self-improve/runs --out out/self-improve/triage-latest.json --md out/self-improve/triage-latest.md`
   - `pnpm self-improve review-html --run out/self-improve/runs --unlabeled-only --out out/self-improve/human-review-unlabeled.html`
   - `pnpm self-improve review-html --run out/self-improve/runs --out out/self-improve/human-review.html`
   - `pnpm self-improve digest --profile daily_patrol --out out/self-improve/patrol-digest.md`
   - `pnpm self-improve prune --keep-last 20 --apply`
4. 最終報告として、実行ランの結果・新規または再発（`reopened_regression`）摩擦・未投票 A/B ペア数・`out/self-improve/patrol-digest.md` へのリンクを簡潔にまとめる。
```

---

## 5. `/goal`（自律改善キャンペーン・`weekly_goal`）プロンプト

週次・またはまとまった改善を行いたいときに `/goal` へ渡すテンプレートです。Layer 1（最大 2 課題）→ トリアージ → Layer 2（スキル/診断）→ Layer 3（隔離 worktree でのコア/CLI 改善＋100% ビット一致回帰＋Holdout 実証）までを一気通貫で完了させます。

```text
対象リポジトリは `/Users/redjet/aruma/repos/zredjet/segraph` のみ（`fxgraph` 編集禁止、`git push` 禁止、設計の柱に抵触する変更は実装せず報告して停止）。
コマンド実行時は `/opt/homebrew/bin/mise exec -- pnpm --dir /Users/redjet/aruma/repos/zredjet/segraph ...` を使用する。

`docs/SELF_IMPROVE_PROTOCOL.md`・`docs/SELF_IMPROVE_RUNBOOK.md`・`benchmarks/ops-policy.json` の `weekly_goal` プロファイルに従い、1 ウェーブの自己改善キャンペーンを完遂してください：

1. **現状把握と計画**:
   - `pnpm self-improve validate-suite`、`pnpm self-improve status`、`pnpm self-improve next-plan --profile weekly_goal --json` を実行する。
   - `reopened_regression` があれば最優先で原因調査対象に含める。
2. **Layer 1 ドッグフーディング（最大 2 課題・各最大 4 反復）**:
   - `next-plan` が選出した `dev` 課題について、厳密な情報遮断のもとで Blind Creator と Calibrated Blind Critic（実 `.wav` 聴取 + Primary Perceptual Regression Veto）による反復と摩擦記録（`record-friction`）を完了させる。
   - `pnpm self-improve snapshot-history` と `pnpm self-improve triage --runs out/self-improve/runs --out out/self-improve/triage-latest.json --md out/self-improve/triage-latest.md` を更新する。
3. **Layer 2 改善（スキル／ドキュメント／診断ルール）**:
   - `backlog` 上位の `ready_L2`（または L2 `reopened_regression`）から最も ROI の高い 1〜3 クラスタを `skills/segraph/SKILL.md` / `format.md` 等へ反映する。
   - 改善後、新規ブラインド Creator で該当課題を 1 ラン再ドッグフーディングし、初回スコアまたは収束反復数の改善を定量検証する。
4. **Layer 3 改善（隔離 `git worktree`・必要時のみ）**:
   - `backlog` 上位に `ready_L3`（Rule of Two 充足または既存ノード/CLI/診断バグ）がある場合のみ、隔離 `git worktree` を作成して最小差分実装と単体テストを追加する。
   - worktree 上で `pnpm build && pnpm typecheck && pnpm test` を実行し、全 122 examples の 100% ビット一致回帰および全ユニットテスト通過を確認してからメインへ統合し、worktree を削除する。
   - Layer 3 変更を行った場合は、`next-plan` が選出した未学習 `holdout` 課題で 1 ラン（最低 Iter 1）のブラインド検証を実施し、過学習がないことを確認する。
5. **台帳・レポート・クリーンアップ**:
   - 解決・検証済みクラスタを `benchmarks/resolved-clusters.json` へ `reopenIfSeenAfter` 付きで追記する。
   - `snapshot-history`・`triage`・`review-html`（全件＋`--unlabeled-only`）・`digest --profile weekly_goal`・`prune --keep-last 20 --apply` を実行する。
   - 最後に `pnpm typecheck`・`pnpm test`・`git status --short` が健全であることを確認し、改善前後の KPI 推移と人間キャリブレーションが必要な未投票ペア一覧を報告する。
```

---

## 6. 週次 3 分の人間キャリブレーション（耳合わせ）手順

自動巡回を回し続けると Critic の感覚が人間の耳から徐々にドリフトするのを防ぐため、`status` に「未投票ペアが 4 件以上」のアラートが出たら 3 分だけ耳合わせを行います。

1. `out/self-improve/human-review-unlabeled.html` をブラウザで開く（完全オフライン、外部通信ゼロ）。
2. ブラインドモード ON のまま A/B を聴き比べ、良い方・5 段階評価・合否・短い聴感メモを入力する。
3. 右上の **`calibration.jsonl を書き出し`** を押し、ダウンロード内容を [`benchmarks/calibration.jsonl`](../benchmarks/calibration.jsonl) の末尾へ追記する。
4. 監査コマンドを実行する：
   ```sh
   pnpm self-improve calibrate --runs out/self-improve/runs --labels benchmarks/calibration.jsonl
   ```
5. 一致率（`AB_agree` / `PASS_agree`）が 80% を下回った場合は、ズレたペアのメモをもとに [`docs/SELF_IMPROVE_PROTOCOL.md`](SELF_IMPROVE_PROTOCOL.md) §4.3 の校正ルールを更新する。
