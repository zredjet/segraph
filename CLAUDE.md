# segraph

ゲーム用の効果音（SE）作成と音声加工を、ノードグラフで行うツール。
AI エージェント（CLI 経由）と人間（GUI エディタ経由）が、同じグラフファイル（`*.se.json`）を編集する。

- 仕様: `docs/SPEC.md`。形式、ノード、DSP、診断出力、CLI の定義は、ここの記述を正式とする。実装や仕様判断の前に読む
- 進め方と完了条件: `docs/ROADMAP.md`
- ノードの一覧: `docs/NODES.md`（ノード定義から生成する）
- SE を作る手順とレシピ: `skills/segraph/SKILL.md`（Phase 1 で作成）。このリポジトリで SE を作るときも、これに従う

## 現在のフェーズ

**Phase 0〜4 完了＋表現力強化＆機能改善（第 1 弾〜第 10 弾：計 113 ノード・68 サンプル・擦弦/空圧油圧/自然生態/動的モーフィング/スタジオプレート・参照WAV逆引き＆自動生成・Unity C#/Unreal連携＆並列ビルド・GUI Explore/WAV保存/負荷プロファイル/A-B差分）実装完了、人間の確認待ち**（2026-12-08）。
- Phase 0〜4 はすべて実装・検証済み。
- 表現力強化 第 1〜9 弾に続き、第 10 弾として **5 ノードを新設**（擦弦＆ホラー水琴＆張力ワイヤー `phys.bowed`、圧縮空気・蒸気・油圧・エアロック `phys.pneumatic`、鳥さえずり・コオロギ・蝉・蛙・フクロウ自然生態 `phys.fauna`、4 入力等パワー／帯域時間差／2D XY 動的モーフィング `mix.morph`、鋼板・金箔・スプリング・80s ゲート残響 `space.plate`）し、計 **113 ノード**（`@segraph/core` ゼロ依存・完全決定的）・`samples/` 計 **68 種**へ拡充。さらに CLI へ参照 WAV 逆引き＆スターター自動生成 `segraph analyze --suggest --init`、Unity C#（`--format unity --codegen cs`）・Unreal DataTable CSV（`--format unreal`）書き出し、`segraph build --jobs` 並列ビルド、GUI エディタへ内蔵 Explore 安全探索・WAV 即保存・Graph ノード別負荷ヒートマップ・A/B 音響差分デルタを追加。
- 対象レンジ（現代インディー〜AA 寄りの幅広いゲーム SE：物理モデル＋ノイズ＋シンセ＋フォーリー加工＋レトロ対応）、時間基準（秒 `s`）、出力方針、単体完結方針はすべて人間が決定済み（SPEC 16 章）。

フェーズが進んだらこの節を書き換える。

## 設計の柱

次の 5 つは変えない。変える必要が出たら、実装する前に人間へ確認する。

1. **グラフファイル（`*.se.json`）を唯一の正式なデータとする。** AI も GUI もこのファイルを読み書きするだけで、ほかに状態を持たない。GUI の書き戻しは未編集行を 1 バイトも変えない（CST 最小差分）。
2. **AI が結果を知覚して自力で修正できる。** `render` は実音声（`.wav`）に加え、波形・対数スペクトログラム・帯域推移・モノラル／小スピーカー耐性を 1 枚に凝縮した **Audio Sheet PNG（`*.sheet.png`）** と、時間区間ごとの **音響統計・警告（`*.stats.json`）** を必ず出力する。
3. **決定的である。** 同じグラフ、同じ入力音声、同じ実行環境なら、出力 WAV・統計・Audio Sheet は 1 バイトも変わらない。
4. **ノード定義は 1 か所。** 検証、ノード一覧（`segraph nodes` / `docs/NODES.md`）、GUI のインスペクタはすべてノード定義から生成する。
5. **調整用の値は `params` に出す。** 人間が後から修正するときは、まず `params` のスライダー（音程・キレ・明るさ・長さ・個体差など）で済むようにする。音程・音量の式で下流ノードを追従させる。

## 構成

| 場所 | 役割 | 制約 |
|---|---|---|
| `packages/core/src/graph` | グラフの型、自前 JSON パーサ、検証、値の解決、式評価、評価順の決定 | 純粋な TypeScript。Node でもブラウザでも動く。外部依存ゼロ |
| `packages/core/src/dsp` | 決定的 DSP レンダラ、FFT/STFT、音響統計、警告診断、Audio Sheet PNG 描画 | 純粋な TypeScript。Node でもブラウザでも動く（Audio Sheet の zlib 圧縮のみ最小ラッパまたは純 TS）。外部依存ゼロ |
| `packages/core/src/nodes` | ノード定義（1 ノード 1 ファイル） | 定義の形式は SPEC 7 章 |
| `packages/core/src/edit` | エディタの画面に依らない部分。CST 書き戻し、編集操作、自動配置（Phase 2） | 純粋な TypeScript。変える値の文字だけを置き換える |
| `packages/cli` | `segraph` コマンド本体、WAV 書き出し、エディタ用ローカルサーバー | Node.js 専用。Phase 0〜2 は外部ランタイム依存ゼロ（ヘッドレスブラウザ不要） |
| `packages/editor` | GUI エディタの画面（React 19、React Flow、Aizome デザインシステム、Web Audio 再生。Phase 2） | ブラウザ専用。状態はファイルにしか持たない。外部から何も読み込まない |
| `examples/` | サンプルのグラフと回帰テスト用基準データ | ノードごとに最低 1 つ。`recipe-*.se.json` はスキルのレシピの原本 |
| `samples/` | サンプル集の見本（ROADMAP の「サンプル集」） | 名前は `<型>-<材質/属性>.se.json`。スキルのプリセットの原本 |
| `skills/segraph/` | スキル（手順、形式の説明、スペクトログラム読解法、レシピ、プリセット） | このフォルダだけで閉じる。ゲーム側リポジトリへフォルダごと持ち出す |

言語は TypeScript（strict）、パッケージ管理は pnpm workspaces、テストは Vitest。

## コマンド（Phase 4 実装済み）

```sh
pnpm install
pnpm build                                        # バンドル（CLI + エディタ）と並列型検査
pnpm typecheck                                    # 並列型検査だけ（core / cli / editor / editor.test）
pnpm test                                         # 差分ビルド、並列型検査、全テスト（決定性・回帰基準・CST・エディタ・部品化・全サンプル・Phase 4・全 Wave）
pnpm test:fast                                    # 高速開発ループ（型検査 + core / editor 単体テスト、多シード回帰除く）
pnpm test:core                                    # core テストのみ
pnpm test:editor                                  # editor テストのみ
pnpm test:cli                                     # 差分ビルド + CLI テストのみ
pnpm test:watch                                   # Vitest ウォッチモード（core / editor）
UPDATE_EXPECTED=1 pnpm test                       # 基準ハッシュ／基準データを更新する
pnpm docs:nodes                                   # docs/NODES.md をノード定義から再生成
pnpm skill:sync                                   # examples/recipe-* と foley-* を skills/segraph/ へ同期
pnpm segraph new hit.se.json --template se        # ひな形作成（se / ui / loop / foley / --from）
pnpm segraph nodes [--query <kw>] [--category <c>] [--loop-only] # ノード一覧＆検索（113 種）
pnpm segraph nodes phys.bowed phys.pneumatic phys.fauna mix.morph space.plate # ノード詳細
pnpm segraph validate examples/slash.se.json      # 構文・型・範囲・WAV 存在の高速検証
pnpm segraph render examples/slash.se.json [--profile] # out/slash/ に WAV・Audio Sheet PNG・統計・警告を出力（--profile でノード別計算時間表示）
pnpm segraph render samples --strict --jobs auto  # サンプル集 68 種を並列一括描画＆厳密検査
pnpm segraph play samples/horror-waterphone-sting.se.json [--variations 3] [--ab before.wav] # OS ネイティブ即試聴
pnpm segraph explore examples/ping.se.json --count 6 [--apply 1] # params 安全探索＆採点＆単一 HTML 比較＆CST 適用
pnpm segraph render examples/export-formats.se.json --all-variants --variations 3 --normalize -14 --codec ogg --export --format unity --codegen cs --out out/unity
pnpm segraph pack samples/ --out out/sprite --name se-sprite --codec all --gap 50 --normalize -15
pnpm segraph build demo/segraph.config.json [--no-cache] [--jobs auto] [--watch] [--strict]
pnpm segraph score samples/ [--min-score 80] [--jobs auto] [--json]
pnpm segraph audit demo/segraph.config.json [--strict] [--json]
pnpm segraph fix my-se.se.json [--dry-run] [--json]
pnpm segraph preview demo/se --out demo/soundboard.html [--fx slash.fx.json]
pnpm segraph render examples/foley-radio.se.json --audio raw/ --tail 0.3 --out out/radio # 既存 WAV 一括加工
pnpm segraph part list skills/segraph/parts/common.se.json     # 部品（parts）一覧
pnpm segraph part import hit.se.json skills/segraph/parts/common.se.json warmSpace # 部品を最小差分で取り込む
pnpm segraph analyze ref.wav --suggest --init starter.se.json --out out/analyze [--jobs auto] [--no-cache] # 参照 WAV 解析・類似サンプル逆引き（キャッシュ＆並列）・スターター自動生成
pnpm segraph diff before.wav after.se.json --out out/diff      # 修正前後の差分シート・指標デルタ出力
pnpm segraph editor demo/se/                      # ローカル GUI エディタを起動（127.0.0.1）
```

## 作業のルール

- DSP や合成に関わる変更をしたら `render` を実行し、出力された **Audio Sheet PNG（`*.sheet.png`）を Read で開いて確認**し、統計・警告も読む。テストが通っただけでは完了にしない。
- ノードを追加・変更するときは、定義ファイル、`examples/` のグラフ、テストをまとめて更新する。`docs/NODES.md` は生成物なので手で編集しない（`pnpm docs:nodes`）。
- 形式、ノード、CLI を変えたら、スキル（`skills/segraph/`）の説明も同じ変更の中で修正する。
- 仕様と実装が食い違ったら、どちらを正しいとするか決め、同じ変更の中で `docs/SPEC.md` を修正する。理由を SPEC 末尾の「決定の記録」に 1 行追加する。
- SPEC に書かれていない細部は実装時に決めてよい。決めた内容は SPEC に追記する。
- 現在のフェーズにない機能は作らない。必要だと思ったら提案か `docs/ROADMAP.md` の候補にとどめる。

## 規約

- `any` を使わない。型で表せない箇所は理由をコメントに書く。
- ノードの実装で `Math.random`、`Date`、`performance.now` を使わない。乱数は `seed` とインデックスからの整数ハッシュで作る（SPEC 6 章）。
- DSP フィルタ・発振器は数値発散（`NaN` / `Infinity`）を起こさないアルゴリズム（ZDF-SVF 等）を使い、レンダラで異常値を検出したら即座に該当ノードを報告する。
- CLI のエラーは「コード（英語の定数）、場所、メッセージ（日本語）、修正方法」の 4 点を出す（SPEC 10 章）。
- エディタやプレビュー HTML はローカル完結とし、外部 URL を一切読み込まない。
