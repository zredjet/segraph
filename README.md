# segraph

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](https://www.typescriptlang.org/)
[![Nodes](https://img.shields.io/badge/Nodes-146-7c5cff.svg)](docs/NODES.md)

**AI（CLI）と人間（GUI エディタ）が同じ JSON ノードグラフ（`*.se.json`）を編集して、ゲーム用の効果音（SE）と音声加工を作るツール。**

> *A deterministic, zero-dependency TypeScript DSP node-graph tool for game sound effects & foley processing, built for seamless collaboration between AI agents (CLI + visual Audio Sheets) and humans (local GUI editor with Synth Rack, Tune, and Node Graph views) on a single `*.se.json` file.*

[Audio Sheet 出力例](#audio-sheet-出力例) · [主な特徴](#主な特徴) · [GUI エディタ](#gui-エディタ--スタンドアロンサウンドボード) · [クイックスタート](#クイックスタート) · [AI 協業](#ai-エージェントclaudeとの協業) · [CLI リファレンス](#cli-リファレンス) · [ノード一覧](#ノードカテゴリ全-146-ノード)

![segraph GUI エディタ（シンセ Rack 画面：ハードウェア調コンソール・ウェーブテーブル 3D ビューア・デュアルフィルタ・モジュレーション・マクロ・品質スコア）](docs/images/editor-rack.png)

---

## Audio Sheet 出力例

すべて単一の `*.se.json` ファイルから純粋 TypeScript の決定的 DSP でプロシージャルに生成した例です。`segraph render` は実音声（`.wav` / `.ogg` / `.mp3`）と同時に、波形・対数スペクトログラム・6 帯域エネルギー推移・モノラル／スマホ再生耐性・音響統計・自動警告を 1 枚に凝縮した **Audio Sheet PNG** を必ず出力します。

| 爆発（8 層コンポジット） | 剣戟・鍔迫り合いパリィ（物理刃物モデル） |
| :---: | :---: |
| ![爆発の Audio Sheet](docs/images/sheet-explosion.png) | ![剣戟パリィの Audio Sheet](docs/images/sheet-sword-clash.png) |
| [`examples/explosion.se.json`](examples/explosion.se.json)<br>衝撃クラック・サブ胴鳴り・炎轟音・瓦礫散乱 | [`samples/combat-sword-clash-parry.se.json`](samples/combat-sword-clash-parry.se.json)<br>`phys.blade` 鋼板衝撃・チャタリング・刃擦れ |

| 豪雨・環境ループ（シームレス継ぎ目診断） | 修正前後の音響差分（`segraph diff`） |
| :---: | :---: |
| ![豪雨ループの Audio Sheet](docs/images/sheet-storm-rain.png) | ![音響差分ヒートマップ](docs/images/sheet-diff.png) |
| [`samples/ambience-storm-rain.se.json`](samples/ambience-storm-rain.se.json)<br>`phys.weather` 4 層雨＋`loop: true` 継ぎ目数値検証 | `segraph diff before.wav after.se.json`<br>RMS 重ね合わせ・スペクトログラム差分・指標デルタ |

<p align="center">
  <img src="docs/images/sheet-compare.png" alt="segraph compare による全バリアント縦並び比較シートの例" width="760">
  <br>
  <sub><code>segraph compare examples/filter-dispersion.se.json --all-variants</code> が出力する同一時間軸比較 PNG。Kirchhoff-Love 曲げ波分散（<code>filter.dispersion</code>）と <code>variants.&lt;name&gt;.audio.duration</code> 尺上書きの違いを WAVE・対数スペクトログラム・LTAS・スコアで一望できます。</sub>
</p>

<p align="center">
  <img src="docs/images/sheet-family-matrix.png" alt="segraph family matrix による 3×3 Sound Family 2D 判別マトリクス PNG の例" width="760">
  <br>
  <sub><code>segraph family matrix examples/family-combat/combat-impacts.family.json --strict</code> が出力する 2D 判別マトリクス PNG。武器種 × 被弾材質（3×3＝9 音）の全セル波形・6 帯域・スコア・隣接知覚距離・共有部品の音響契約（<code>contract</code>）合否・聴感衝突を 1 枚で検証できます。</sub>
</p>

このほか、[`samples/`](samples/) に **110 種** の実践サンプル（物理・カードゲーム＆パック開封・環境・剣戟・銃器・魔法・UI・シンセ・ボイス等）、[`examples/`](examples/) に **131 種** のノード別サンプル＆回帰テストグラフ・Sound Family 見本（[`examples/family-combat/`](examples/family-combat/)）・表現力総合ショーケース（[`examples/expressive-combat-suite/`](examples/expressive-combat-suite/)）、[`skills/segraph/`](skills/segraph/) に **7 種** のレシピ・**3 種** のフォーリー加工プリセット・**8 種** の再利用可能な共通部品（[`common.se.json`](skills/segraph/parts/common.se.json)）を収録しています。

---

## 主な特徴

- **単一 JSON ファイルが唯一の正**: AI（CLI）と人間（GUI）は同じ `*.se.json` のみを共有編集します。GUI からの編集は CST（具象構文木）ベースで未編集行を 1 バイトも変えずに書き戻し、外部からの変更は即座にリアルタイム再合成へ反映されます。
- **AI が音を「視覚と数値」で診断して自力で改善できる**: `segraph render` は 2D 衝突回避マーカー付きの **Audio Sheet PNG（1200×760）**・トランジェント拡大シート（`--zoom <start:end>`）・サブバス単位のレイヤー分解シート（`--layers [busId]`）と区間別統計・警告（無音・クリッピング・DC オフセット・クリック・先頭無音・ループ継ぎ目・モノラル位相反転・小型スピーカー消失・テール再膨張・孤立ピーク反復の発生時刻など）を出力します。全バリアント縦並び比較（`compare`）・5 軸 100 点採点（`score`）・詳細パス付き一括監査（`audit`）・自動修復（`fix`）・パラメータ安全探索（`explore`）・参照 WAV 逆引き＆スターター自動生成（`analyze --suggest --init`）・差分比較（`diff`）で反復品質改善を自動化できます。
- **ゼロ依存コア & 完全決定的 DSP**: `@segraph/core` は外部ランタイム依存ゼロの純粋 TypeScript で実装され、ヘッドレスブラウザ不要で Node.js とブラウザ Web Worker の両方で動作します。同じグラフ・入力 WAV なら、並列ビルド（`--jobs`）でも WAV・Audio Sheet・統計がバイト単位で完全に一致します。
- **全 146 ノード & 商業 SE 表現力スイート**: 33 種の物理モデル（状態継続共有共鳴体 `phys.object`・3 層バンドリミテッド表面走査 `phys.surface`・カード＆パック `phys.card`/`phys.foil`・ステージ分離対応破断 `phys.fracture` 等）、15 種のシンセ発振器、4 種のシーケンス＆物理励振（`seq.exciter` Hertz 接触則・カスケード・LOD）、13 種のフィルタ（`filter.dispersion` 等）、11 種の STFT スペクトル処理（ERB マスキング適応移植 `spectral.graft`・24 帯域多スケール変調テクスチャ統計合成＆転写 `spectral.texture` 等）、20 種の空間・立体定位（振動モード別動的音響放射 `space.radiation` 等）、10 種の変調（glTF 2.0 / `.glb` 連動 `mod.motion` 等）、最大 16 層ミキサー（`mix.layers`）に加え、トップレベル **`vars`**・**`parts`**・**`motion`**（ゲーム動作軌跡＋Audio Sheet 動作同期レーン）・**`direction`**（演出意図の反実仮想プローブ＆パラメータ直交性検査 `segraph probe`）を備えます。
- **商業納品標準＆ミドルウェア所有権差分同期**: 32-bit IEEE Float WAV（`"32f"`）・決定的 TPDF ディザ・BWF `bext` v2 / UCS `iXML` / `smpl` / `cue` マーカー埋め込み＆自己検証・UCS v8 自動命名・時間軸同期ステム書き出し（`--stems`）・試聴専用 `monitorOnly` ノード（`--dry` / `build` / `sync` で自動バイパス）＆下流バス Soft-Proof（`--soft-proof`）に対応。Godot 4 / Unity / Unreal / Howler / Web Audio に加え **Wwise / FMOD 書き出し** および所有権宣言型 3-Way 差分同期（`segraph sync`：イベント逆参照・削除前孤児保護・下流バス文脈自動抽出）を備えます。
- **サウンドファミリー基盤（直交スロット合成＆2D 判別マトリクス）**: 外部ハッシュピン留め `parts`（`sha256` 検証＋音響契約 `contract` による共有部品／合成の責任切り分け）と直交スロット定義 `*.family.json`（例: 武器 × 表面材質 = 9 音一括管理 [`examples/family-combat/`](examples/family-combat/)）により、全セルの隣接音色距離・衝突検知・2D マトリクス PNG＋試聴 HTML・変更影響分析・横断 CST 相対編集（`segraph family`＆GUI Family Studio）を一貫自動化します。

---

## GUI エディタ & スタンドアロンサウンドボード

`segraph editor` はローカル専用サーバー（`127.0.0.1` 限定、外部通信ゼロ）を起動し、**調整（Tune）**・**シンセ（Rack）**・**グラフ（Graph）** の 3 画面を行き来しながら Web Worker によるリアルタイム DSP 再合成と Web Audio / Web MIDI 試聴で編集できます。

### 調整（Tune）画面 & レイヤータイムライン
波形・対数スペクトログラム・6 帯域エネルギー推移を一覧しながら、`params` スライダー・安全探索（Explore）・Stereo / Mono / Phone 聴き比べ・BGM 重ね再生・A/B/C/D スナップショット比較＆中間モーフ・参照 WAV 重ね比較・`*.fx.json`／映像同期を行えます。

![調整画面（波形・対数スペクトログラム・params スライダー・再生耐性・音響統計）](docs/images/editor-tune.png)

![レイヤータイムライン（mix.layers 各レイヤーの開始位置・ゲイン・ソロ／ミュート調整）](docs/images/editor-timeline.png)

### ノードグラフ（Graph）画面
全ノードの現在出力を波形サムネイル付きで表示し、ドラッグ接続・バイパス・ソロ試聴・ノード別計算負荷表示・インスペクタ内カーブエディタで細部まで直接編集できます。

![ノードグラフ画面（全ノード波形サムネイル・インスペクタ・カーブエディタ）](docs/images/editor-graph.png)

### シンセコンソール（FX ラック & Mod Matrix）
**シンセ（Rack）** 画面では、ハードウェア調ノブ・OLED ビジュアライザによる音作りに加え、信号順の入れ替え・並列センド・帯域分岐に対応した **FX ラック** と、LFO / MSEG 変調ルートおよび `$param` マクロ連動を一元管理する **Mod Matrix** を備えます。

| FX ラック（エフェクトチェーン＆ライブ伝達曲線） | Mod Matrix（変調ルート＆Macro `$param` 一覧） |
| :---: | :---: |
| ![FX ラック画面](docs/images/editor-rack-fx.png) | ![Mod Matrix 画面](docs/images/editor-matrix.png) |

### バリエーション量産・プロ音響診断・Sound Family・商業納品書き出し

| 3×3 バリエーション量産スタジオ | プロ音響診断アナライザ（位相スコープ＆FFT） |
| :---: | :---: |
| ![3×3 バリエーション量産スタジオ](docs/images/editor-variation.png) | ![プロ音響診断アナライザ](docs/images/editor-meters.png) |
| Seed 連打・ピッチ＋音色・Macro 格子で 9 案を即採点・連打比較・選択 WAV 一括出力 | 2D M/S 位相ベクトロスコープ・2048-pt 対数 FFT・ループシーム拡大鏡 |

| Sound Family Studio（2D 判別マトリクス＆横断 CST 表） | 商業納品＆エンジン書き出しスタジオ |
| :---: | :---: |
| ![Sound Family Studio](docs/images/editor-family.png) | ![商業納品＆エンジン書き出しスタジオ](docs/images/editor-export.png) |
| 外部ハッシュ固定 `parts` の契約合否・隣接音色距離・クリック試聴・複数 SE 横断の相対 CST 編集 | Wwise / FMOD / Godot 4 / Unity / Unreal / Howler / Web Audio × 16/24/32f WAV・TPDF・UCS v8・BWF/iXML/smpl/cue・同期ステムを一括実行 |

<details>
<summary>単一 HTML サウンドボード（<code>segraph preview</code>）</summary>

<p align="center">
  <img src="docs/images/soundboard.png" alt="単一 HTML サウンドボード（segraph preview）" width="760">
  <br>
  <sub>サーバー不要・外部通信ゼロの共有用試聴 HTML（連打・ランダムピッチ・モノラル／スマホ模擬・Audio Sheet 展開）</sub>
</p>

</details>

---

## クイックスタート

### 動作要件 & セットアップ

- **Node.js** `>= 22.12` / **pnpm**（未導入の場合は `corepack enable pnpm`）

```sh
pnpm install
pnpm build
```

### よく使うワークフロー

```sh
# 1. サンプルを描画する（out/explosion/ に WAV・Audio Sheet PNG・レイヤー分解シート・統計・警告を出力）
pnpm segraph render examples/explosion.se.json --layers

# 2. OS ネイティブ再生で即試聴する（--all-variants 連続試聴・バリエーション連打・A/B 比較に対応）
pnpm segraph play examples/explosion.se.json --variations 3

# 3. 全バリアントや複数 SE を 1 枚の同一時間軸比較 PNG で見比べる
pnpm segraph compare examples/filter-dispersion.se.json --all-variants --out out/compare.png

# 4. GUI エディタで編集する（examples/ を試す場合は out/ へコピー推奨）
pnpm segraph editor demo/se/

# 5. ひな形や既存サンプルから新規作成し、params の安全範囲でバリエーション探索する
pnpm segraph new out/my-hit.se.json --template se
pnpm segraph explore examples/ping.se.json --count 6

# 6. ゲーム向けにカテゴリ別 LUFS 統一・OGG/WAV・型付きカタログを一括ビルド（--watch 監視可）
pnpm segraph build demo/segraph.config.json --jobs auto

# 7. Unity C# / Godot 4 / Unreal 向けにバリエーション付きで書き出す
pnpm segraph render examples/export-formats.se.json --all-variants --variations 3 \
  --normalize -14 --codec ogg --export --format unity --codegen cs --out out/unity

# 8. 単一 HTML サウンドボード生成 / 参照 WAV からの類似サンプル逆引き＆スターター自動生成
pnpm segraph preview demo/se --out out/soundboard.html
pnpm segraph analyze examples/assets/voice-sample.wav --suggest --init out/starter.se.json --out out/analyze

# 9. 商業納品 WAV（24-bit + TPDF + UCS v8 + BWF/iXML/smpl/cue + 同期ステム）や Wwise/FMOD 3-Way 差分同期
pnpm segraph render examples/explosion.se.json --bit-depth 24 --dither tpdf --ucs --bwf --ixml --smpl --cue --stems --dry --out out/delivery
pnpm segraph sync demo/segraph.config.json --target wwise --project /path/to/wwise-project

# 10. Sound Family（武器 × 材質 3×3）の 2D 判別マトリクス検証＆個別グラフ展開
pnpm segraph family matrix examples/family-combat/combat-impacts.family.json --strict --out out/family-combat
pnpm segraph family materialize examples/family-combat/combat-impacts.family.json --out out/family-combat-graphs
```

ミニアクションデモ（[`demo/`](demo/)）では、`segraph build --watch` と GUI エディタを組み合わせて「GUI で音を修正する → ゲーム側へ即反映」のワークフローを体験できます。詳細は [`demo/README.md`](demo/README.md) を参照してください。

---

## グラフファイルの例（`*.se.json`）

通知ピン音（[`examples/ping.se.json`](examples/ping.se.json)）の完全な定義です。調整したい値を `params` に切り出しておくと、GUI スライダー・Rack のマクロノブ・CLI `--set`・`explore`・`variants` からそのまま操作できます。

```json
{
  "version": 1,
  "description": "澄んだ金属チャイムと軽いクリックによる通知ピン（Phase 0 基準サンプル）",
  "audio": { "duration": 0.6, "sampleRate": 48000, "channels": 2, "loop": false },
  "params": {
    "pitch": { "type": "number", "value": 880, "min": 440, "max": 1760, "unit": "Hz", "label": "高さ" },
    "decay": { "type": "number", "value": 0.32, "min": 0.12, "max": 0.5, "unit": "s", "label": "余韻" },
    "seed":  { "type": "int", "value": 7, "min": 0, "max": 999, "label": "個体差" }
  },
  "nodes": {
    "clickNoise": { "type": "noise.color", "color": "velvet", "density": 4000, "seed": "$seed" },
    "clickFlt":   { "type": "filter.biquad", "in": "clickNoise", "mode": "bandpass", "freq": "semi($pitch, 12)", "q": 2.4 },
    "clickEnv":   { "type": "env.adsr", "in": "clickFlt", "attack": 0.002, "decay": 0.025, "sustain": 0, "curve": 2.5 },
    "tone":       { "type": "seq.notes", "wave": "triangle", "brightness": 0.55, "notes": [{ "at": 0, "freq": "$pitch", "dur": 0.08 }, { "at": 0.06, "freq": "semi($pitch, 7)", "dur": 0.24 }], "attack": 0.003, "decay": 0.22, "sustain": 0.05, "release": 0.08 },
    "ring":       { "type": "phys.modal", "material": "glass", "freq": "$pitch", "modes": 6, "decay": "$decay", "brightness": 0.65, "seed": "$seed" },
    "bodyOsc":    { "type": "osc.basic", "wave": "sine", "freq": "semi($pitch, -12)" },
    "bodyDrive":  { "type": "distort.drive", "in": "bodyOsc", "mode": "soft", "drive": 6, "tone": 3200, "mix": 0.4 },
    "bodyEnv":    { "type": "env.adsr", "in": "bodyDrive", "attack": 0.004, "decay": 0.16, "sustain": 0, "curve": 2.4 },
    "mix":        { "type": "mix.layers", "in1": "tone", "gain1": -4, "in2": "ring", "gain2": -6, "offset2": 0.005, "in3": "clickEnv", "gain3": -10, "in4": "bodyEnv", "gain4": -12 },
    "room":       { "type": "space.reverb", "in": "mix", "decay": 0.28, "size": 0.25, "damp": 0.5, "mix": 0.16, "seed": "$seed" },
    "limit":      { "type": "dyn.limiter", "in": "room", "ceiling": -1.0 },
    "out":        { "type": "output.wav", "in": "limit", "bitDepth": "16" }
  }
}
```

---

## AI エージェント（Claude）との協業

[`skills/segraph/`](skills/segraph/) には、手順書（`SKILL.md`）・形式リファレンス（`format.md`）・スペクトログラム読解法（`spectrogram.md`）・7 種のレシピ・3 種のフォーリー加工プリセット・8 種の共通部品ライブラリが自己完結で収められています。ゲーム側リポジトリへフォルダごとコピーするだけで、以下の反復ループを回せます。

1. `segraph nodes --query <語>` でノード仕様を検索（参考 WAV がある場合は `segraph analyze ref.wav --suggest --init` で下書き生成）
2. `*.se.json` を編集し、`segraph validate --strict` で構文・型・範囲・WAV 存在・全 `variants` 解決値を高速検証
3. `segraph render --layers --zoom 0:0.25` で WAV・Audio Sheet PNG・拡大シート・レイヤー分解シート・統計・警告を出力
4. Audio Sheet 画像と `segraph compare` / `segraph score` / `segraph diff` / `segraph fix` を確認しながら反復修正
5. 仕上げたグラフを人間が `segraph editor` で微調整し、`segraph build` でゲームアセットとして一括書き出し

<p align="center">
  <img src="docs/images/sheet-layers.png" alt="render --layers が出力するレイヤー分解シート PNG の例" width="640">
  <br>
  <sub><code>segraph render --layers</code> が出力する 8 層レイヤー分解シート。各レイヤーの開始位置（ms）・ピーク・実効音量を一目で把握できます。</sub>
</p>

---

## CLI リファレンス

詳細は `pnpm segraph --help` を参照してください。

### 作成・検証・描画・試聴
| コマンド | 概要 |
| --- | --- |
| `segraph new <file.se.json>` | テンプレート（`--template se\|ui\|loop\|foley`）や既存グラフ（`--from`）から新規作成 |
| `segraph nodes [<type>...]` | 全 146 ノードの一覧・日本語/英語検索（`--query` / `--category` / `--loop-only` / `--markdown`） |
| `segraph validate <file>` | 構文・型・範囲・外部 WAV 存在・全 `variants` 解決値（尺上書き含む）を高速検証（`--variant` / `--strict` / `--json`） |
| `segraph render <file\|dir>...` | WAV/OGG/MP3・Audio Sheet PNG・統計・警告を出力（`--layers [busId]` サブバス分解 / `--zoom <start:end>` 拡大シート / `--bit-depth 16\|24\|32f` / `--dither tpdf` / `--ucs` / `--bwf` / `--ixml` / `--smpl` / `--cue` / `--stems` / `--dry` / `--soft-proof` / `--node` / `--set` / `--variant` / `--all-variants` / `--variations` / `--normalize` / `--export` / `--codegen` / `--codegen-out` / `--audio` 一括フォーリー加工 / `--profile` / `--jobs` / `--watch` / `--strict`） |
| `segraph play <file\|dir>...` | OS ネイティブ再生で即試聴（`--variant` / `--all-variants` / `--loop` / `--repeat` / `--variations` / `--ab <before>` / `--node`） |
| `segraph editor <file\|dir>` | ローカル GUI エディタを起動（`127.0.0.1`、`--port` / `--no-open`） |
| `segraph part list` / `import` / `flatten` / `lock` / `extract` | 再利用サブグラフ部品（`parts`）の一覧・CST 取り込み・外部参照インライン展開・`sha256` ロック更新・共通部品候補抽出 |
| `segraph family validate` / `matrix` / `materialize` / `impact` / `table` | `*.family.json` 直交スロット検証・2D 判別マトリクス PNG/HTML 出力・個別グラフ生成・パーツ変更影響分析・横断 CST 相対パラメータ編集 |

### ゲームパイプライン・ビルド・共有
| コマンド | 概要 |
| --- | --- |
| `segraph build [segraph.config.json]` | カテゴリ別 LUFS 統一・バリエーション量産・OGG/WAV/MP3・型付きカタログ分離出力（`codegenOut` / `--codegen-out`）・古い生成物の安全な自動掃除（`--prune` / `--no-prune`）をキャッシュ＆並列実行（`--jobs` / `--watch` / `--strict`） |
| `segraph sync <config\|dir\|file>` | Wwise `.wwu` / FMOD Metadata XML を読み取り専用スキャンし、所有権宣言型 3-Way 差分同期・イベント逆参照・孤児保護・下流バス文脈抽出を実行（`--target wwise\|fmod --project <dir> [--apply]`） |
| `segraph pack <file\|dir>... --out <dir>` | 複数 SE を無音ギャップ付きオーディオスプライトへ結合し、マーカー定義＋コード生成（`ts\|gd\|cs`、`--codegen-out`）を出力 |
| `segraph preview <file\|dir>...` | 外部通信ゼロの単一 HTML サウンドボードを生成（`--variant` / `--all-variants` / `--interactive` / `--fx <file.fx.json>` 同期再生） |

### 品質診断・比較・探索・参照解析
| コマンド | 概要 |
| --- | --- |
| `segraph compare <file\|dir>...` | 複数 SE や全バリアントを同一時間軸で WAVE・対数スペクトログラム・LTAS・スコア縦並び比較 PNG へ統合出力（`--all-variants` / `--variant` / `--zoom` / `--json`） |
| `segraph explore <file.se.json>` | `params` 安全範囲内で複数候補を層化探索・自動採点・比較 HTML 出力し、`--apply <rank>` で CST 適用 |
| `segraph score <file\|dir>...` | ダイナミクス・ヘッドルーム・帯域バランス・再生耐性・時間エンベロープの 5 軸 100 点（S/A/B/C/D）で品質採点（`--variant` / `--all-variants` / `--jobs`） |
| `segraph audit <file\|dir\|config>...` | `segraph.config.json` のカテゴリ・`loudness` 正規化後 LUFS・`codec` 準拠ファイルサイズ予算・スコア・先頭無音・モノラル損失・警告ゼロを一括監査（`--no-normalize` / `--all-variants` / `--strict` / `--json`） |
| `segraph fix <file\|dir>...` | 音響警告の原因を診断し、CST 最小差分で安全に自動修復（`--dry-run` 可） |
| `segraph analyze <file.wav>` | 参照 WAV の特徴量・Audio Sheet 解析、類似サンプル逆引き（`--suggest`）、スターター自動生成（`--init`）、24 ERB テクスチャ DNA 抽出（`--texture`） |
| `segraph decompose <wav...>` | 実録フォーリーの段階分解（Level 1/2/3・`--ref-tap`・`--init`）、往復録音の表面・速度同時推定（`--strokes`）、要素交換ブラインド診断（`--swap-check`） |
| `segraph surface invert` | 目標リズム時刻列（`--times`）から `phys.surface` の歯列・走査軌跡・圧力を 4 モードで逆設計（`--init`） |
| `segraph probe <file.se.json>` | `direction.probes` の反実仮想介入による段別生存・被覆診断、パラメータ直交性検査、線形ゲイン整合 A/B 試聴 WAV 書き出し（`--export-ab` / `--strict`） |
| `segraph diff <before> <after>` | 修正前後の RMS 重ね合わせ・スペクトログラム差分シート・各種音響指標デルタを出力（`--variant` / `--before-variant` / `--after-variant`・1 ファイル 2 バリアント比較対応） |

---

## ノードカテゴリ（全 146 ノード）

| カテゴリ | 数 | ノード一覧 |
| --- | :---: | --- |
| `osc` | 15 | `basic`, `fm`, `fm4`, `supersaw`, `additive`, `wavetable`, `spectral`, `granular`, `swarm`, `vector`, `karplus`, `westcoast`, `subharmonic`, `resynth`, `chiptune` |
| `noise` | 4 | `color`, `crackle`, `texture`, `synth` |
| `phys` | 33 | `modal`, `membrane`, `pluck`, `bubble`, `friction`, `vocal`, `pipe`, `electric`, `liquid`, `mech`, `footstep`, `granular`, `fracture`, `crunch`, `motor`, `cloth`, `organic`, `weather`, `wind`, `water`, `fire`, `rattle`, `blade`, `ballistic`, `debris`, `crowd`, `bowed`, `pneumatic`, `fauna`, `card`, `foil`, `object`, `surface` |
| `seq` | 4 | `notes`, `trigger`, `repeat`, `exciter` |
| `grain` | 2 | `scatter`, `stretch` |
| `audio` | 1 | `load` |
| `env` | 3 | `adsr`, `decay`, `curve` |
| `filter` | 13 | `biquad`, `ladder`, `disperser`, `dispersion`, `body`, `tilt`, `eq3`, `comb`, `formant`, `exotic`, `dual`, `zplane`, `corpus` |
| `distort` | 10 | `drive`, `shaper`, `multiband`, `air`, `grit`, `wavefold`, `tape`, `cabinet`, `bitcrush`, `ringmod` |
| `mod` | 10 | `cv`, `remap`, `step`, `function`, `analyze`, `lfo`, `chorus`, `phaser`, `envfollow`, `motion` |
| `pitch` | 3 | `shift`, `freqshift`, `resonator` |
| `time` | 4 | `reverse`, `tapestop`, `glitch`, `stutter` |
| `spectral` | 11 | `vocoder`, `blur`, `match`, `split`, `morph`, `gate`, `resynth`, `soothe`, `warp`, `graft`, `texture` |
| `space` | 20 | `delay`, `multitap`, `early`, `room`, `plate`, `reverb`, `shimmer`, `convolve`, `doppler`, `binaural`, `occlusion`, `outdoor`, `panner`, `canopy`, `mic`, `hyper`, `diffuser`, `graindelay`, `width`, `radiation` |
| `dyn` | 8 | `transient`, `sculpt`, `compress`, `duckspectral`, `subgen`, `multiband`, `ott`, `limiter` |
| `mix` | 2 | `layers`, `morph` |
| `output` | 3 | `wav`, `ogg`, `mp3` |

全ノードのパラメータ仕様と使用例は [`docs/NODES.md`](docs/NODES.md)（`pnpm docs:nodes` で生成）を参照してください。

---

## 開発コマンド & リポジトリ構成

```sh
pnpm build         # バンドル（CLI・GUI エディタ・DSP Worker）と型検査
pnpm typecheck     # TypeScript 型検査のみ（core / cli / editor / editor.test）
pnpm test          # ビルド・型検査・全テスト（Vitest：決定性・回帰ハッシュ・CST・エディタ・全サンプル）
pnpm docs:nodes    # ノード定義から docs/NODES.md を再生成
pnpm skill:sync    # examples/recipe-* と foley-* を skills/segraph/ へ同期
```

```text
packages/
  core/     グラフ型・自前 JSON パーサ・検証・式評価・CST 編集・決定的 DSP レンダラ・Audio Sheet 描画・全 146 ノード定義（外部依存ゼロ）
  cli/      segraph コマンド本体・WAV/OGG/MP3 エンコード・並列ワーカー・ゲームエンジン書き出し・エディタ用ローカルサーバー
  editor/   ローカル GUI エディタ（React 19 + React Flow + Aizome デザインシステム + Web Worker DSP / Web Audio / Web MIDI）
examples/   ノード別サンプルグラフ（131 種）・Sound Family 見本（family-combat/）・表現力総合見本（expressive-combat-suite/）・テスト用合成 WAV・回帰テスト基準ハッシュ
samples/    用途別ゲーム SE サンプル集（110 種）
demo/       ミニアクションデモ・segraph.config.json・ビルド成果物例
skills/     AI エージェントへそのまま持ち出せるスキル一式（skills/segraph/）
docs/       仕様書（SPEC.md）・ノード一覧（NODES.md）・ロードマップ（ROADMAP.md）・スクリーンショット（images/）
```

---

## ライセンス

- 本リポジトリのソースコード・ドキュメント・サンプルグラフは **[MIT License](LICENSE)** のもとで公開されています。
- エディタの UI には再配布可能なデザインシステム **Aizome** を組み込んでいます。
- `packages/editor/src/aizome/fonts/` に同梱している **IBM Plex Sans JP** および **IBM Plex Mono** のフォントファイルは **[SIL Open Font License 1.1](packages/editor/src/aizome/fonts/LICENSE.txt)**（Copyright © 2017 IBM Corp.）のライセンスに従い、無改変で同梱しています（MIT License の対象外です）。
- CLI の OGG / MP3 エンコード機能は [`wasm-media-encoders`](https://github.com/arseneyr/wasm-media-encoders)（JS ラッパー: MIT）を外部ランタイム依存（バンドルへインライン化しない構成）として利用しています。同パッケージに含まれる WebAssembly バイナリには **LAME MP3 エンコーダ（LGPL-2.0）** および **Xiph.Org libogg / libvorbis（BSD-3-Clause）** が組み込まれているため、依存パッケージごと再配布する場合はそれぞれのライセンス条件に従ってください。
