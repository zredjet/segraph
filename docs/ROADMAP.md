# segraph ロードマップ

フェーズは順番に進める。各フェーズは「完了条件」を満たし、人間が確認（実際に音を聴いて判定）してから次へ進む。
仕様は `docs/SPEC.md`。

| Phase | 作るもの | 完了条件 |
|---|---|---|
| **0 検証** | グラフ形式、純粋 TS DSP コア、ノード 11 個、Audio Sheet PNG ＋ 統計・警告、CLI | 実装を見ていない AI が Audio Sheet と統計・警告だけで、**爆発・剣の斬撃・コイン取得**を使える音まで自力で直せる |
| **1 コアと CLI** | ノード約 28 個、`audio.load` 加工、`new`/`analyze`/`diff`、スキル | GUI なしで AI がレシピ外の SE 3 題と既存音声加工を納品できる |
| **2 エディタ** | ローカル GUI エディタ（Aizome 2 画面、Web Audio 再生、ゲーム内試聴バー、CST 書き戻し） | AI が作った SE を人間が GUI で開いて試聴・調整でき、最小差分で書き戻せる |
| **3 表現力** | `grain.scatter`、`seq.repeat`、部品化（`parts`）、カーブ直接編集、サンプル集十字 16 種 | 破片散乱・泡・炎ループ・連打系が作れ、ループ含む全種で決定性とシーム検査が通る |
| **4 ゲーム連携** | `--variations`、LUFS 統一、OGG/MP3、Godot 4 / Web 書き出し、Audio Sprite、`build`/`audit`/`score`/`fix` | ゲーム開発の中で「依頼する → 出る → 直す → エンジンで鳴る」が一続きで回る |

---

## Phase 0 検証

最大のリスクは **「音を直接聴けない（あるいは補助が必要な）AI が、Audio Sheet PNG と音響統計・警告だけを手がかりに、人間が聴いてゲームで使える SE まで自力で直せるか」**。GUI や多数のノードを作る前に、最小構成でこれを確認する。

### 作業

順番に進める。各項目が終わるたびにテストを通し、動作を確認する。

1. リポジトリの骨組み。pnpm workspaces、TypeScript（strict）、esbuild、Vitest。
2. `graph` 部分。型、自前 JSON パーサ（重複キー・末尾カンマ検出）、検証（全エラーコード・4 点メッセージ）、値の解決（`$` 参照、秒基準 tween / keys、対数 `curve: "exp"`、音響式 `semi`/`note`/`midi`/`db`/`ms`）、評価順。SPEC 2〜6 章、12 章。
3. ノード定義の仕組みと `segraph nodes`。SPEC 7 章、10.3。
4. 純粋 TypeScript 決定的 DSP レンダラ。制御レート補間、ループ 2 周プリロール、`NaN` ガード、WAV エンコーダ。SPEC 5〜6 章、9 章。
5. 音響解析と Audio Sheet PNG。FFT / STFT、6 帯域エネルギー、LUFS / TruePeak / ピッチ推定、音響警告、1200×760 自前 PNG ラスタライザ（5×7 埋め込みフォント）。SPEC 11 章。
6. `segraph validate` と `segraph render`（`--node`, `--layers`, `--set`, `--strict`）。SPEC 10 章。
7. Phase 0 ノード 11 個（`osc.basic`, `noise.color`, `phys.modal`, `seq.notes`, `env.adsr`, `filter.biquad`, `distort.drive`, `space.reverb`, `dyn.limiter`, `mix.layers`, `output.wav`）。SPEC 8.1。
8. 基本サンプル（`examples/ping.se.json` 等）、決定性テスト、`docs/NODES.md` 生成。SPEC 13 章。
9. 下の「検証の手順」を実施し、`docs/PHASE0_REPORT.md` を書く。

### 検証の手順

実装が終わったら、実装ソースを見ていない独立した AI エージェント（サブエージェント）に次を行わせる。

1. `segraph nodes` の出力と SPEC 2〜5 章だけを手がかりに、以下の 3 題を新しく書く（色・強さに相当する音程・キレ・個体差などの調整値を `params` に出す）。
   - `examples/explosion.se.json`（爆発：衝撃＋低域胴鳴り＋広帯域轟音＋余韻）
   - `examples/slash.se.json`（剣の斬撃：風切り帯域スイープ＋鋭い金属エッジ＋重み）
   - `examples/coin.se.json`（コイン取得：明瞭な 2 音音程＋きらめき余韻）
2. それぞれについて、`validate` → `render` → **Audio Sheet PNG（`*.sheet.png`）を Read で確認＆統計・警告を読む** → 修正、を繰り返す。上限は各 8 回。
3. 各回について「Audio Sheet と統計から何を読み取ったか」「何を変えたか」を 1〜2 行で記録する。
4. `docs/PHASE0_REPORT.md` に次を書く。
   - 3 題それぞれ何回で止めたか、最終の WAV と Audio Sheet のパス
   - 今のノードでは表現しにくかったこと、欲しかったノードやパラメータ
   - Audio Sheet・統計・警告のうち、音の改善判断に役立ったものと役立たなかったもの
   - 検証エラーの修正方法（hint）だけで直せたか（補足のエラー修正検証も実施）
   - `render` 1 回の所要時間
5. 人間へ 3 本の WAV と報告書を渡し、**実際に聴いて判定してもらう**。判定前に Phase 1 には進まない。

### 完了条件

- [x] `pnpm test` が通る（型検査・単体テスト・決定性テスト含む）。
- [x] 同じグラフを 2 回 `render` して、WAV・`stats.json`・`sheet.png` がバイト単位で完全一致する。
- [x] `render` 1 回が 500ms 以内（48kHz、1 秒、12 ノード目安）。
- [x] 爆発・剣の斬撃・コイン取得の 3 本が、**人間が聴いて説明なしでそれと分かり、ゲームで使える水準**である（2026-12-06 人間判定：爆発・斬撃はまだ分かりづらいが現時点の品質として OK。Phase 1 で語彙拡充＋品質改善を実施）。
- [x] `docs/PHASE0_REPORT.md` がある。

### 判定後の進め方

使える音にならなかった場合は、原因を次の 3 つに分けて対処し、検証をやり直す。

| 原因 | 対処 |
|---|---|
| 語彙が足りない（狙う質感を出すノードがない） | 足りないノードを Phase 1 の先頭（または Phase 0 補正）に入れる |
| 聴こえていない／見えていない（Audio Sheet や統計から音質の問題を読み取れない） | スペクトログラムの解像度・帯域分割・統計指標・警告条件を見直す |
| 形式が書きにくい（同じ間違いを繰り返す） | グラフ形式やエラーメッセージを見直す。設計の柱に関わる変更は人間へ確認する |

---

## Phase 1 コアと CLI

- SPEC 8.2 のノードを追加（Phase 0 報告で挙がった不足語彙を最優先）。
- `audio.load` と既存 WAV 加工の例（無線ボイス、洞窟残響、レトロ 8bit 化、モンスターピッチ加工）＋ `--audio <wav|dir>` 一括加工。
- `segraph new`（テンプレート `se` / `ui` / `loop` / `foley`、`--from`）。
- `segraph analyze <ref.wav>`（エンベロープ・音程軌跡・上位共振周波数・トランジェント抽出）。
- `segraph diff`（修正前後のスペクトログラム差分シート＋指標デルタ）。
- スキル初版（`skills/segraph/`：`SKILL.md`、`format.md`、レシピ 7 種、フォーリー加工プリセット）。
- `docs/NODES.md` 自動生成と整合テスト。

完了条件:

- [x] 新しいセッションの AI が、スキルと `segraph nodes` だけで、レシピにない題材 3 つ（氷砕け、回復チャイム、エラー警告）を自力で納品でき、人間が OK と判定する（2026-12-06 通過承認）。
- [x] 既存の WAV ファイルに無線／洞窟加工を一括適用して書き出せる（`segraph render --audio <wav|dir> --tail <sec>`）。
- [x] 全ノード（30 個）に `examples/` のグラフと回帰基準（`examples/expected/*.hash.json`）があり、検証エラー・警告 0 件で通る。

---

## Phase 2 エディタ

- `segraph editor <file|dir>`（ローカルサーバー `127.0.0.1` 限定、CST 最小差分書き戻し、SSE 外部変更同期）。
- Aizome デザインシステム（IBM Plex 同梱、外部通信ゼロ）の 2 画面構成：
  - **「調整（Tune）」画面**：大型波形＋スペクトログラム、Space 即再生、**ゲーム内試聴バー**（BGM 風ノイズ重ね・モノラル・スマホ帯域模擬・連打＆ランダムピッチ）、`params` スライダー、リアルタイム音響警告。
  - **「グラフ（Graph）」画面**：React Flow、各ノード上の小型波形サムネイル、選択ノードの `S` ソロ試聴・`M` バイパス、ノード定義駆動インスペクタ。
- 元に戻す／やり直す、外部変更ビフォーアフター聴き比べトグル。

完了条件:

- [x] AI が作った `.se.json` を人間が GUI で開き、聴きながら `params`・ノードパラメータ・配線を編集できる（2026-12-07 承認）。
- [x] エディタを開いたまま AI がファイルを書き換えると、数秒以内に画面と試聴音声へ反映される（2026-12-07 承認）。
- [x] エディタで保存したファイルに無関係な行差分が出ず、AI がそのまま続きを編集できる（2026-12-07 承認）。

---

## Phase 3 表現力

- 粒散らし・時間展開ノード：`grain.scatter`（破片・火花・泡・雨・足音・コインシャワー）、`seq.repeat`（跳ねる石・バウンス連打）。
- サブグラフ部品化（`parts`）と `segraph part list/import`、共通部品ライブラリ `skills/segraph/parts/common.se.json`。
- エディタの ADSR・周波数カーブ直接ドラッグ編集、レイヤータイムライン（各層の `offset` / 発音区間のドラッグ編集）。
- サンプル集（下の「サンプル集」）の十字 16 種＋代表例（計 18 種）を制作し、人間が聴いて確認。

完了条件:

- [x] 破片散乱（氷砕け）、連打／バウンス（跳ねる石・コインシャワー）、ループ環境音（燃え続ける炎・水流）が `examples/` または `samples/` にあり、人間が OK と判定する（2026-12-07 承認）。
- [x] ループ素材・状態を持つ DSP ノードを含む全グラフで決定性テストとループシーム検査が通る（全 32 ノード網羅 `examples/` ＋ 全 18 種 `samples/` 含む 50/50 テスト全通過）。

---

## Phase 4 ゲーム連携

- `variants`（材質・規模違い）＋ `--variations N`（`seed` と微小ピッチ揺らぎによるマシンガン防止バリエーション量産）。
- 圧縮フォーマット出力（`output.ogg` / `output.mp3` — `wasm-media-encoders` による決定的 WASM エンコード）。
- エンジン別取り込み形式書き出し（`render --export --format godot|web|howler|raw`、Godot 4 `AudioStreamRandomizer` `.tres`、型付きカタログ `--codegen ts|gd`）。
- `segraph pack`（Audio Sprite 統合書き出し）＋ `segraph build [segraph.config.json]`（カテゴリ別 LUFS ラウドネス統一・SHA-256 キャッシュ・容量／先頭無音予算ガード）。
- `segraph render --watch --export`、`segraph score` / `audit` / `fix` / `preview --interactive`（単一 HTML サウンドボード）。
- （オプション）`fxgraph` の `*.fx.json` / `*.sheet.json`（尺・`events`）を読み込んでタイムライン同期表示できるブリッジ機能（`preview --fx`）。
- 確認用の小さいデモゲーム（`demo/`）で「AI に SE を依頼する → エンジンで鳴る → 人間が GUI で直す → 再書き出しで反映される」を一続きで検証。
- MCP サーバーは作らない（CLI ＋ スキルで完結）。

完了条件:

- [ ] ゲーム側リポジトリ（`demo/`）で、AI に SE を依頼してから実際のエンジン内で再生されるまでが一続きで動く（自動検証済み・人間最終確認待ち）。
- [ ] 人間が GUI で調整した内容が、自動再書き出しでゲームへ反映される（自動検証済み・人間最終確認待ち）。

---

## サンプル集（`samples/`）

`fxgraph` の「動きの型 × 属性」と同じく、**音の型（時間構造） × 材質・属性** の 2 軸でプリセット体系を整理する。

### 軸

- **主軸 1：音の型（7 種）**
  - `impact`（衝撃・打撃・ヒット・着弾）
  - `slash`（斬撃・風切り・回避・スイング）
  - `burst`（爆発・炸裂・破壊・放電）
  - `charge`（収束・溜め・詠唱・パワーアップ）
  - `beam`（射出・レーザー・火炎放射・魔法弾）
  - `ui`（決定・キャンセル・カーソル・コイン・回復・警告）
  - `ambience`（ループ環境音・焚き火・水流・風・オーラ・機械）
- **主軸 2：材質・属性（10 種）**
  - 物理材質：`metal`（金属）, `wood`（木）, `stone`（岩・土）, `glass`（氷・結晶）
  - 魔法・表現：`fire`（火）, `water`（水）, `thunder`（雷）, `wind`（風）, `light`（光）, `dark`（闇）
  - （スタイル特化の `scifi` / `retro` は別タグまたは派生ファイル `<型>-<属性>-retro.se.json` 等で展開）

### 作る順（Phase 3 で十字 16 種から開始）

- 型 `impact` を全 10 材質・属性で（10 個）
- 材質 `metal`（または属性 `fire`）を全 7 型で（7 個、`impact` は重複）
- 実用上欠かせない `ui` 基本セット（決定・キャンセル・カーソル・コイン・回復・エラー）

---

## ノードと機能の追加候補

制作・検証中に「足りなかったノードや機能」が見つかった場合、その場で作らずここへ追記して Wave ごとに整理する。

### Phase 0 検証で挙がった候補（`docs/PHASE0_REPORT.md` 4・5・8 章）

- **Phase 1 優先**:
  - `stereo.width`（ステレオ幅調整＋指定周波数未満の低域モノラル化クロスオーバー）
  - `filter.biquad` の `slope`（12 / 24 dB/oct）と `makeupGain`
  - グラフ内計算変数（`vars`）と `int` パラメータの定数式（例: `"$seed + 1"`）※形式拡張のため人間確認後に採用
  - `phys.modal` の `freq` アニメーション（ドップラー）／複数トリガー、`seq.notes` のノート単位 `release` / `pan`、`dyn.limiter` / `output.wav` の簡易 `fadeOut`
  - Audio Sheet / 統計強化（Layers Sheet へのミックス後実効レベル併記、非調性スライスの支配的ピーク周波数、初回オンセット Attack と最大ピーク時刻の分離、L/R パン重心推移カーブ）
- **Phase 3 優先（既存計画に合流）**:
  - `grain.scatter` によるまばらな瓦礫・破片落下（`velvet` 100Hz 以上の代替解消）
