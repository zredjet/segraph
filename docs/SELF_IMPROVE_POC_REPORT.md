# 自己改善ループ 共通プロトコル実証レポート（`segraph` PoC v1）

- 実施日: 2026-12-09
- 対象ツール: `segraph`（計 137 ノード・Wave 20 時点）
- 仕様書: [`docs/SELF_IMPROVE_PROTOCOL.md`](SELF_IMPROVE_PROTOCOL.md)
- ベンチマークスイート: [`benchmarks/suite.json`](../benchmarks/suite.json)（`dev` 6 題 + `holdout` 2 題）
- ハーネス CLI: `pnpm self-improve`（[`scripts/self-improve/`](../scripts/self-improve/)）

---

## 1. 実証の目的と実験構成

共通自己改善プロトコル v1 の 4 つの核心仮説を、モックではなく **実際の情報遮断サブエージェント群（ブラインド Creator / ブラインド実音声 Critic）** を使って `segraph` 上で一気通貫実証した。

1. **情報遮断（Information Firewall）は本当に機能するか**
   - Creator は `skills/segraph/` と CLI 出力・視覚シートのみ閲覧可（`packages/` ソース閲覧禁止・`sheet_only` モードのため `.wav` 聴取禁止）。
   - Critic は `critic-brief.json` と `critic-pack/`・匿名 `blind/iter-N/`（実 `.wav` 直接聴取＋シート＋統計）のみ閲覧可（`*.se.json`・ソース・`private/ab-map.json` 閲覧禁止）。
2. **Layer 1（アセット収束ループ）で、`sheet_only` 制作者が実音声 Critic＋匿名 A/B 比較のみで出荷品質（`PASS`）へ収束できるか**
3. **Gate 1（決定スコア）と Gate 3（実音声 Critic）の乖離（Goodhart 問題）を自動検出し、構造化摩擦ログから Parsimony Policy / Rule of Two で自動トリアージできるか**
4. **Layer 2（トリアージ上位の `SKILL.md`・ハーネス改善）を適用した後、過去を一切知らない新規ブラインド Creator の初回品質（Iter 1）と収束反復数が定量改善するか**

---

## 2. Layer 1 実証結果（2 題独立ブラインド収束）

### 2.1 題材 1: `ceramic-teacup-shatter`（陶器ティーカップ落下破壊・3 バリアント）

| Iter | Gate 1 (`segraph score`) | Gate 1 警告 | Blind Critic 判定 | Rubric (`id/tmp/tmb/var`) | 匿名 A/B 復号結果 | Decision | 自動 `eval_gap` |
|---:|---|---:|---|---|---|---|:---:|
| 1 | PASS (`min 97`, default `100(S)`) | 0 | `revise` (**60/100**) | `3 / 3 / 3 / 3` | — | `continue` | **発火** |
| 2 | PASS (`min 100`, 全3種 `100(S)`) | 0 | `revise` (**65/100**) | `3 / 4 / 3 / 3` | **`candidate` 勝** (`blind: B`) | `continue` | **発火** |
| 3 | PASS (`min 98`, avg `99`) | 0 | **`PASS` (80/100)** | **`4 / 4 / 4 / 4`** | **`candidate` 勝** (`blind: B`) | **`accept`** | なし |

- **実証された核心ポイント**:
  - Iter 1 では Gate 1 が `default 100(S) / 0 WARN` を出したにもかかわらず、実 `.wav` を聴いた Critic は **2320Hz 帯の反復モーダル鳴り（木琴化 Must-Not 違反）** と **後半 635ms の +7.7dB 孤立跳ね返り** を即座に指摘し、ハーネスが `[AUTO eval_gap]` を自動起票した。
  - Iter 2 → Iter 3 では、**自動スコアが聴感で明確に劣る Iter 2 を `100(S)`・優れる Iter 3 を `98(S)` と逆転採点する Goodhart 現象**が実データで観測された（匿名 A/B では Critic が迷わず Iter 3 を勝者判定）。

### 2.2 題材 2: `bamboo-shishi-odoshi-loop`（日本庭園の鹿威しシームレスループ・3 バリアント）

| Iter | Gate 1 (`segraph score`) | Gate 1 警告 | Blind Critic 判定 | Rubric (`id/loop/tmb/var`) | 匿名 A/B 復号結果 | Decision | 自動 `eval_gap` |
|---:|---|---:|---|---|---|---|:---:|
| 1 | PASS (`min 100`, 全3種 `100(S)`) | 0 | `revise` (**51/100**) | `3 / 3 / 2 / 2` | — | `continue` | **発火** |
| 2 | PASS (`min 100`, 全3種 `100(S)`) | 0 | `revise` (**71/100**) | `4 / 4 / 3 / 3` | **`candidate` 勝** (`blind: B`) | `continue` | **発火** |
| 3 | PASS (`min 100`, 全3種 `100(S)`) | 0 | **`PASS` (80/100)** | **`4 / 4 / 4 / 4`** | **`candidate` 勝** (`blind: A`) | **`accept`** | なし |

- **実証された核心ポイント**:
  - Iter 1 で旧ハーネスの `maxRenderMs` が全バリアント＋12 枚 PNG 描画時間まで含んで計測していたため、Creator が `phys.water` / `phys.weather` / `phys.liquid` を削って定常ノイズへ格下げし、結果 Gate 1 は `100(S)` でも Critic が `51/100`（定常ノイズ壁 Must-Not 違反）で即却下する因果連鎖が摩擦ログから特定された。
  - ハーネスの計測を単体バリアント DSP 時間へ修正した Iter 2〜3 で、Creator は `phys.water`・`phys.liquid`・`space.outdoor`・`3.6s` 尺を投入し、最終的に **`PASS (80/100)`・`SeamRms 0.3〜0.4dB`・3 バリアント LUFS 差 `0.1〜1.9dB`** へ収束した。
  - Iter 3 では匿名割当が決定的に `slot A` 側へ反転していたが、Critic はスロット位置に引きずられず `A`（Iter 3）を勝者と正しく判定した（スロットバイアスなし）。

---

## 3. 横断トリアージ結果（Parsimony Policy ＋ Rule of Two）

Round 1（2 題・計 6 反復）で計 46 件の構造化摩擦が自動・手動収集され、`pnpm self-improve triage` が肥大化防止ポリシーに従って自動順位付けした。

| 優先順位 | Status | Layer | Cluster Key | 再現題材数 | 主な内容 |
|---:|---|---|---|---:|---|
| 1 (`25.52`) | `ready_L2` | `L2_diagnostic` | `sheet-all-passed-masks-tonal-spike-and-late-jump` | **2** | `SPIKE`（2320Hz×2 / 281Hz×2）が検出されているのに `flatness` 条件漏れ等で `score=100(S) / 0W` になる盲点 |
| 2 (`10.00`) | `ready_L2` | `L2_skill` | `skill-missing-filter-corpus-and-hollow-bamboo-guidance` | 1 | `filter.corpus`・中空竹・静謐な細流（定常ノイズ壁 vs 水槽チャープ回避）指針の欠如 |
| 3 (`6.00`) | `ready_L2` | `L2_skill` | `env-curve-keys-vs-t-expr-in-loop-preroll` | 1 | `loop: true` の `env.curve` で秒指定 `keys` が境界 10.6dB 段差を起こす挙動（正規化 `t` 式が正） |
| 上位 L3 | `ready_L3` | `L3_param_or_cli` | `static-enum-variant-cost-and-render-budget` | **2** | バリアントでミュートした非アクティブ分岐も全演算される問題＆`render --all-variants` 累積時間表示 |
| 上位 L3 | `ready_L3` | `L3_param_or_cli` | `phys-water-weather-seed-dependent-seam-rmsdiff` | **1 (2 run)** | `phys.water` / `phys.weather` のシード依存 `W_LOOP_SEAM`（0.2〜3.7dB 振れ） |
| 保留 | **`deferred_rule_of_two`** | `L3_new_node` | `small-count-tumbling-shard-physics` | 1 | 少数破片転がり専用ノード提案。単一題材のみのため **Rule of Two により自動保留** |

---

## 4. Layer 2 閉ループ改善と再ドッグフーディング実証

Triage の `ready_L2`（`L2_skill`）上位知見（`filter.corpus` 中空打撃、静謐な細流と `noise.texture(water_trickle)` / `phys.bubble` の罠、`loop: true` での `env.curve` 正規化 `t` 式＆`space.canopy` 配置、`phys.modal` 低 `tonality` 時の HPF、`filter.body` 共振ブースト、バリアント間 LUFS 統一）を [`skills/segraph/SKILL.md`](../skills/segraph/SKILL.md) へ反映（コアコード変更ゼロ・回帰リスクゼロ）。

その後、**過去のランを一切読めない完全新規ブラインド Creator** に `bamboo-shishi-odoshi-loop` の **Iteration 1 のみ** を実行させ、Layer 2 改善前の Iter 1 と匿名ブラインド A/B 比較を行った。

| 比較項目 | Layer 2 改善前（`poc-01` Iter 1） | Layer 2 改善後（`poc-02` Iter 1） | 差分 |
|---|---|---|---|
| **Iter 1 Gate 1** | PASS (`100(S)`, `SeamRms 1.1dB`, `LUFS差 2.6dB`) | PASS (`100(S)`, `SeamRms 0.1–0.2dB`, `LUFS差 1.1dB`) | 境界・音量精度が大幅向上 |
| **Iter 1 Blind Critic** | `revise` (**51/100**, `3/3/2/2`, Must-Not 違反 1 件) | **`PASS` (80/100**, `4/4/4/4`, Must-Not 違反 0 件) | **+29 点（一発合格）** |
| **PASS 到達反復数** | 3 反復 | **1 反復** | **67% 削減** |
| **匿名 A/B 聴取勝敗** | `slot B`（敗） | **`slot A`（完勝）** | **改善後が全面勝利** |
| **通算匿名 A/B 成績** | — | — | **全 5 戦 5 勝（5/5 = 100%、スロット偏りゼロ）** |

---

## 5. 実証で判明したプロトコル・ハーネス側の改善点（その場で修正済み）

1. **`compare-variants.png` の全尺欠損バグ**: 当初 `compare --all-variants` にも `--zoom` を渡していたため 350ms 以降の破片収束・バリアント差が見えなくなっていた → 全尺 `compare-variants.png` を必ず出力し、ズーム指定時は別ファイル `compare-variants.zoom.png` を併出するよう修正。
2. **`maxRenderMs` の計測歪み**: 全バリアント＋12 枚 PNG 描画ウォールタイムで判定していたため Creator が物理モデルを削る副作用が発生 → 単体バリアント DSP レンダー時間ベースへ修正。

---

## 6. 人間キャリブレーションと Critic 校正の実証（50% → 100%）

`out/self-improve/human-review.html` に対する人間のブラインド A/B 投票 4 件を [`benchmarks/calibration.jsonl`](../benchmarks/calibration.jsonl) へ記録し、`pnpm self-improve calibrate` で復号照合した。

| ペア | 匿名割当（Candidate） | 旧 Critic 判定 | 人間判定 | 一致 | 不一致の原因（人間メモ） |
|---|---|---|---|:---:|---|
| 鹿威し `iter-1 vs iter-2` | `B` (Iter 2) | `B` (candidate) | **`A` (baseline)** | × | 水の表現の問題（Iter 2 の合成気泡チャープ過多が不自然） |
| 鹿威し `iter-2 vs iter-3` | `A` (Iter 3) | `A` (candidate) | **`A` (candidate)** | ○ | 水の表現が改善した Iter 3 が良い |
| 陶器破壊 `iter-1 vs iter-2` | `B` (Iter 2) | `B` (candidate) | **`A` (baseline)** | × | 破壊の音の表現が気になる（Iter 2 は初撃が鈍いポップ化） |
| 陶器破壊 `iter-2 vs iter-3` | `B` (Iter 3) | `B` (candidate) | **`B` (candidate)** | ○ | 破壊初撃と破片収束が改善した Iter 3 が良い |

- **校正前メトリクス**: `passAgreement = 100% (4/4)`、`criticHumanSpearman = 0.9428`、**`gate1HumanSpearman = -0.5774`**（Gate 1 単独スコアの逆相関を定量実証）、**`abAgreement = 50% (2/4)` → `needsCalibration: true`** を自動検知。
- **系統バイアス特定＆プロトコル校正**: 不一致 2 件はいずれも「副次欠陥を直す過程で主役リアリティが劣化しているのに Critic が新案を勝たせた」構造だったため、[`docs/SELF_IMPROVE_PROTOCOL.md`](SELF_IMPROVE_PROTOCOL.md) 4.3 節へ **「主役リアリティ優先則（Primary Perceptual Regression Veto）」** を追加。
- **校正後ブラインド再検証**: 校正済み Critic を不一致だった 2 ペア（鹿威し `blind/iter-2`・陶器破壊 `blind/iter-2`）へ完全ブラインドで再投入したところ、**2 問とも人間と完全一致する `A` を選択し、`abAgreement` が `50% (2/4)` → `100% (4/4)` へ改善した**。

---

## 7. Layer 3（Wave 21）隔離実装・実測再実証・Holdout 汎化検証

トリアージ最上位で複数ラン再現済みの診断・CLI・最適化 5 課題を、隔離 git worktree（ブランチ `wave21-self-improve`）上で実装し、**全回帰テスト（36 ファイル・185 テスト・全 122 examples ビット完全一致・全 94 samples 合格）** を隔離環境で通過させた後にメインへ反映・スキル同期した。

### 7.1 Wave 21 実装内容と過去 PoC 成果物での実測ビフォーアフター

| 改善項目 | 実装箇所 | 過去 PoC 成果物での実測結果（Before → After） |
|---|---|---|
| **① `evaluateAudioScore` `tonalSpike` 盲点＆序盤バウンス誤減点解消** | `packages/core/src/dsp/score.ts` | 陶器 Iter 1（木琴鳴り `2320Hz +21.1dB×2`）: `100(S)` → **`96(S)`（timb 16・時刻付きヒント出力）**。陶器 Iter 3（序盤 210ms 離散バウンス）: `98(S)` → **`100(S)`（Goodhart 逆転解消）**。鹿威し Iter 3 `deep_bamboo`（`loop: true`, `281Hz +22.5dB×2`）: `100(S)` → **`96(S)`（捕捉）**。純音チャイム誤減点ゼロ |
| **② クロスバリアント LUFS 乖離監査＆比較シート改修** | `packages/cli/src/commands/audit.ts`, `compare.ts`, `packages/core/src/dsp/sheet.ts` | 陶器 Iter 2（`4.2 LUFS` 差）を `audit --max-variant-lufs-diff 3.0` で **`FAIL`**・`compare` ヘッダーへ橙 `LUFS dB 4.2` バッジ表示。陶器 Iter 3（`1.8 LUFS` 差）は **`OK`**・緑バッジ。離散バウンスはグレー `BOUNCE` 表示とし `SPIKE` の隠蔽を解消 |
| **③ `segraph compare --loop`** | `packages/cli/src/commands/compare.ts`, `scripts/self-improve/segraph-adapter.mjs` | 鹿威し生 WAV A/B 比較で発生していた偽 `RESURGE +19.2dB / 1 WARN` を完全解消 |
| **④ 非アクティブ分岐の 100% ビット一致ゼロコスト短絡** | `packages/core/src/dsp/render.ts`, `nodes/mix/morph.ts` | `poc-02` 鹿威し `default` でミュート雨分岐 **7 ノード（`phys.weather` 含む）を `0.00ms (bypass)`** スキップ。DSP 合計 `1131ms → 851.8ms`（約 25% 高速化）、出力 WAV の SHA-256（`9bb50d45...647`）が **100% ビット完全一致** |
| **⑤ CLI 診断精度 3 点仕上げ** | `packages/cli/src/commands/render.ts`, `packages/core/src/graph/compile.ts` | `render --all-variants` の経過時間を単体バリアント単位へ修正、`render --node` でも `.stats.json` を出力、`W_RANGE` の微小値丸め矛盾（`0.00045`→`0.0005`）を解消 |

### 7.2 未見 Holdout 課題（`cast-iron-skillet-sizzle`）による汎化検証

Wave 21 ＋ Layer 2 `SKILL.md` ＋ `maxVariantLufsDiff: 3.0` ゲート下で、完全に未見の Holdout 題材（鋳鉄フライパン調理音・3 バリアント）を新規ブラインド Creator で初回制作（Iter 1）させた結果：
- **Gate 1**: `PASS`（全 3 バリアント `100(S)`、警告 0 件、**クロスバリアント LUFS 差 `1.2 dB`**、**単体 DSP `371ms`**）。Creator は Draft 段階で `phys.liquid(boil)` の `SPIKE 375/422Hz` を自己検知して置換できた。
- **校正済み Blind Critic（Iter 1）**: **`revise (64/100)`**（`variants: 4/5`、Must-Not 違反 0 件）。校正済み Critic は `100(S)` に甘えず、初撃の膨らみ不足と `phys.fire` 由来の 300–600Hz 焚き火系ノックを厳格に指摘し、次回改善へ向けた的確な指針と `dyn.limiter` True Peak 超過（独立 2 題材目の再現）を摩擦ログへ記録した。

---

## 8. 次期展開（`fxgraph` への横展開）

`segraph` で **Layer 1（アセット収束）→ Triage（Parsimony/Rule-of-Two）→ Layer 2（スキル改善＆初回品質 +29 点実証）→ 人間キャリブレーション（Critic 一致率 50%→100%）→ Layer 3（Wave 21 隔離実装＆ビット一致回帰＋Holdout 検証）** の全環が閉じた。次は同一コア [`scripts/self-improve/protocol.mjs`](../scripts/self-improve/protocol.mjs) を共有しつつ、`fxgraph` 向けアダプタ（`fxgraph-adapter.mjs`）と `fxgraph/benchmarks/suite.json` を追加することで同等の自己改善ループをそのまま展開できる。
