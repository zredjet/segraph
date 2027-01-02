# segraph 仕様

読み手は実装者（AI エージェントおよび人間）。Phase 0 と Phase 1 の範囲を詳しく書き、それ以降は概要にとどめる。
「決定」と書いた項目は変えない。それ以外の細部は実装時に決めてよく、決めたらここに追記する。

## 1. 範囲

作るもの:

- ノードグラフを記述するファイル形式（`.se.json`）
- グラフを評価して音声（PCM）と音響診断（Audio Sheet PNG・統計・警告）を作る純粋 TypeScript コア
- CLI（検証、描画・合成、ノード一覧、テンプレート作成、解析、差分、書き出し）
- スキル（AI が SE を作る手順、スペクトログラム読解法、レシピ、プリセット。Phase 1）
- ローカル GUI エディタ（Phase 2）
- 現代インディー〜AA 寄りの幅広いゲーム SE（物理モデル・ノイズ・シンセ・既存フォーリー／ボイス加工）およびレトロ（8bit / チップチューン）表現への対応

作らないもの:

- ゲームエンジン内でのリアルタイム・プロシージャル合成ランタイム。出力は焼き込んだ音声アセット（WAV / OGG / MP3）とメタデータ
- フル機能の DAW・楽曲作曲（BGM のマルチトラック編曲やピアノロール作曲）
- 動画、画像、3D 描画（ただし将来オプションとして `fxgraph` のイベント時刻との同期確認は想定する。本体は単体完結）
- 外部クラウド API や生成 AI モデルへの依存（完全ローカル・決定的動作）

## 2. グラフファイル

拡張子は `.se.json`、文字コードは UTF-8、内容は JSON（コメント不可）。

### 2.1 全体

剣の斬撃の例（`examples/slash.se.json` の骨格）。

```json
{
  "version": 1,
  "description": "風切りと鋭い金属エッジが走る剣の斬撃",
  "audio": { "duration": 0.42, "sampleRate": 48000, "channels": 2, "loop": false },
  "params": {
    "pitch":     { "type": "number", "value": 920,  "min": 400, "max": 2000, "unit": "Hz", "label": "刃の高さ" },
    "sharpness": { "type": "number", "value": 0.75, "min": 0,   "max": 1,                  "label": "鋭さ" },
    "seed":      { "type": "int",    "value": 12,   "min": 0,   "max": 999,                "label": "個体差" }
  },
  "nodes": {
    "air":       { "type": "noise.color", "color": "velvet", "density": 3200, "seed": "$seed" },
    "whooshFlt": { "type": "filter.biquad", "in": "air", "mode": "bandpass", "freq": { "keys": [[0, 400, "outExpo"], [0.06, 3600, "inQuad"], [0.28, 320]], "curve": "exp" }, "q": "1.2 + $sharpness * 2.5" },
    "whooshEnv": { "type": "env.adsr", "in": "whooshFlt", "attack": 0.012, "decay": 0.22, "sustain": 0, "release": 0.05 },
    "blade":     { "type": "phys.modal", "material": "metal", "freq": "$pitch", "brightness": "$sharpness", "decay": 0.24, "seed": "$seed" },
    "sub":       { "type": "osc.basic", "wave": "sine", "freq": { "from": 180, "to": 52, "start": 0, "end": 0.07, "ease": "outExpo", "curve": "exp" } },
    "subEnv":    { "type": "env.adsr", "in": "sub", "attack": 0.002, "decay": 0.085, "sustain": 0, "release": 0.02 },
    "mix":       { "type": "mix.layers", "in1": "whooshEnv", "gain1": 0, "pan1": { "from": -0.35, "to": 0.35, "start": 0, "end": 0.2 }, "in2": "blade", "gain2": -4, "offset2": 0.015, "in3": "subEnv", "gain3": -6, "offset3": 0.008 },
    "room":      { "type": "space.reverb", "in": "mix", "decay": 0.22, "size": 0.25, "mix": 0.14, "seed": "$seed" },
    "limit":     { "type": "dyn.limiter", "in": "room", "ceiling": -1.0 },
    "out":       { "type": "output.wav", "in": "limit" }
  }
}
```

| キー | 必須 | 内容 |
|---|---|---|
| `version` | ○ | 形式のバージョン。現在は `1` |
| `description` | | SE の説明。評価には使わない |
| `audio` | ○ | 2.2 |
| `params` | | 2.3 |
| `vars` | | 2.3.1。`params` と定数式から派生するグラフ内計算変数（他 `vars` 参照可・循環不可） |
| `parts` | | Phase 3。同一ファイル内のサブグラフ部品 |
| `variants` | | Phase 4。材質・規模違いのバリアント定義（`audio.duration` 上書き対応） |
| `nodes` | ○ | 2.4 |
| `layout` | | 2.5。GUI だけが書く |

### 2.2 audio

| キー | 既定 | 内容 |
|---|---|---|
| `duration` | 必須 | 長さ（秒）。`0.01`〜`30.0` の数値（厳密） |
| `sampleRate` | `48000` | サンプルレート（Hz）。`8000`〜`96000` の整数（厳密）。推奨は `48000` または `44100` |
| `channels` | `2` | 出力チャンネル数。`1`（モノラル）または `2`（ステレオ） |
| `loop` | `false` | ループ素材なら `true`。状態を持つ DSP のプリロールとループシーム検査が有効になる（4 章・6 章） |

- 総サンプル数は `N = Math.max(1, Math.round(duration * sampleRate))`。
- `duration × sampleRate` が `2,880,000`（96kHz × 30 秒相当）を超える場合はエラー（`E_AUDIO`）。

### 2.3 params

グラフ全体で使う調整値。ノードのパラメータから `"$名前"` または式の中で `$名前` として参照する。
人間が GUI で最初に触る場所なので、音程・キレ・明るさ・長さ・重み・個体差（`seed`）など、音のキャラクターを決める値はここに出す。

```json
{
  "params": {
    "punch": 0.7,
    "pitch": { "type": "number", "value": 920, "min": 400, "max": 2000, "unit": "Hz", "label": "刃の高さ" },
    "seed":  { "type": "int",    "value": 12,  "min": 0,   "max": 999,  "label": "個体差" }
  }
}
```

- 短い書き方は値だけを書く。型は値から決まる（数値は `number`、真偽値は `bool`）。`int` は長い書き方でだけ指定できる。
- 長い書き方は `type` と `value` が必須。`min`、`max`、`unit`、`label` は GUI 用。値が `min`〜`max` の外にあれば警告する（`W_RANGE`）。
- 使える型は `number`、`int`、`bool`。
- 名前は `[a-z][a-zA-Z0-9_]*`。
- `params` の値にアニメーション（3.3）や式（3.4）は書けない。値は定数で、ほかの `params` も参照できない。

### 2.3.1 vars（グラフ内計算変数）

`params` や定数から派生する中間値をトップレベル `vars` に定義し、ノード内から `"$名前"` または式中の `$名前` として再利用できる。

```json
{
  "vars": {
    "breakAt": "clamp($stress * 0.21, 0, 0.35)",
    "crack1": "$breakAt * 0.40",
    "crack2": "$breakAt * 0.75"
  }
}
```

- 名前は `[a-z][a-zA-Z0-9_]*`。`params` と重複不可（`E_NAME`）。
- 値は数値または時間（`s` / `t`）を含まない定数式。他の `vars` を参照でき、依存順にトポロジカル評価する（循環は `E_CYCLE`）。
- ノードの `number` / `int` パラメータ、tween・keys の時刻と値、`seq.notes` / `seq.trigger` の `notes[].at`・`freq`・`dur`・`gain`、`mod` の `base`/`amount`/`min`/`max` のすべてで `$var` 式を使える。
- どこからも参照されない `vars` は警告 `W_UNUSED_VAR` を出す。
- `variants` では各バリアントオブジェクト内に `"audio": { "duration": <秒> }` を記述でき、`--variant` / `--all-variants` で尺（`duration`）を含めて切り替えられる（`vars` は切替後の `params`・`duration` で再評価される）。

### 2.4 nodes

ノード ID をキー、ノードを値とするオブジェクト。

- ID は `[a-z][a-zA-Z0-9_]*`。役割が分かる名前にする（`subThump`、`bladePing` など。`n1` のような連番は避ける）。
- `type` は必須。ノードの種類（8 章）。
- `comment` は任意。意図を書く文字列で、評価には使わない。
- `disabled` は任意（出力ノード以外）。`true` のとき処理をバイパスする（入力ありノードは主入力 `in` / `in1` を素通し、音源ノードは無音出力）。GUI の `M` キーと連動する。
- そのほかのキーは、その種類が定義する入力とパラメータ。定義にないキーはエラー（`E_UNKNOWN_KEY`）。
- 省略したパラメータは既定値になる。
- 入力（型が `audio` のもの）には、接続元のノード ID を文字列で書く。
- 各ノードの出力は 1 つ（ステレオ `audio` 信号）。
- 循環は不可（`E_CYCLE`）。
- 出力ノード（`output.` で始まる種類）は 1 つ以上。同じ種類は 1 つまで。複数の出力ノードがある場合、すべて同じノードを `in` にする（`E_OUTPUT`）。

### 2.5 layout

```json
{ "layout": { "air": [0, 0], "whooshFlt": [240, 0] } }
```

GUI 上のノード位置。GUI だけが書く。CLI と AI は読まない・書かない。検証では内容を見ず無視する。

## 3. 値の書き方

### 3.1 型

| 型 | 書き方 | 例 |
|---|---|---|
| `number` | 数値か、数値式（3.4） | `440`、`"semi($pitch, 7)"`、`"db(-6)"`、`"note('E6')"` |
| `int` | 整数、または `int` の `"$名前"` | `12`、`"$seed"` |
| `bool` | 真偽値、または `bool` の `"$名前"` | `true` |
| `enum` | 選択肢の文字列 | `"bandpass"` |
| `notes` | ノートオブジェクトの配列（`seq.notes` 用） | `[{ "at": 0, "freq": "note('B5')", "dur": 0.08 }]` |
| `file` | WAV ファイルの相対パス（3.5、Phase 1） | `"foley/knock.wav"` |
| `audio` | 接続元のノード ID | `"whooshFlt"` |

### 3.2 params の参照

値を書ける場所には `"$名前"` を書ける。型が合わなければエラー（`E_TYPE`）。

- `int` の params は `number` の場所にも書ける（逆は不可）。
- 数値を書く場所（`number` パラメータ、tween の `from` / `to` / `start` / `end`、keys の時刻と値、notes の `at` / `freq` / `dur` / `gain`）では、`"$名前"` は式（3.4）の最も単純な形として読む。
- `int`、`bool` には `"$名前"` だけを書ける（式は書けない）。
- 書けない場所: 入力（`audio`）、`enum`、`file`、`notes` 配列全体。

### 3.3 アニメーション（決定：秒基準）

`number` のパラメータ（ノード定義で `animatable: false` でないもの）には、定数の代わりに **tween**、**keys**、または **時間を使う式（3.4）** を書ける。

**時刻の単位はすべて秒（`s`）とする（決定）。**
総尺（`audio.duration`）を後から伸ばしても、アタックや音符・スイープの絶対タイミングが引き伸ばされて崩れないようにするため。

**tween**（2 値の補間）:

```json
{ "from": 180, "to": 45, "start": 0, "end": 0.08, "ease": "outExpo", "curve": "exp" }
```

- `from` と `to` は必須。
- `start`（既定 `0`）と `end`（既定 `audio.duration`）は秒。`0 <= start < end`（厳密）。`end > audio.duration` はエラーにせず `W_RANGE` 警告として補間を継続評価する（尺を詰めたときの試行錯誤を妨げない）。
- `start` より前は `from`、`end` より後は `to` を保つ。
- `ease`（既定 `"linear"`）: 14 種類 — `linear`、`inQuad`、`outQuad`、`inOutQuad`、`inCubic`、`outCubic`、`inOutCubic`、`inExpo`、`outExpo`、`inBack`、`outBack`、`outElastic`、`outBounce`、`step`。
- `curve`（既定 `"linear"`）: `"linear"` または `"exp"`。
  - `"exp"` は正の 2 値（`from > 0` かつ `to > 0`）を対数空間で補間する：`from × (to / from)^u`（`u` は `ease` 適用後の 0〜1 係数。`from <= 0` または `to <= 0` で `"exp"` を指定したら `E_ANIM`）。周波数（Hz）スイープで人間の音程知覚に沿った自然な変化になる。

**keys**（キーフレーム列）:

```json
{ "keys": [[0, 400, "outExpo"], [0.06, 3600, "inQuad"], [0.28, 320]], "ease": "linear", "curve": "exp" }
```

- 要素は `[時刻(秒), 値]` または `[時刻(秒), 値, 区間ease]`。1 個以上、時刻は `0` 以上の昇順。
- 同じ時刻を続けて書くとそこで値が跳ぶ（その時刻では後のキーの値）。
- 最初のキーより前・最後のキーより後は端の値を保つ。
- `start`、`end`、keys の時刻には時間を含まない定数式（`"$attack"`、`"duration * 0.5"`、`"ms(60)"`）を書ける。

### 3.4 式（数値・音程・音量式）

数値を書く場所には、文字列で計算を書ける。

| 種類 | 内容 |
|---|---|
| 数値 | `440`、`0.05`、`.5`、`1e-3` |
| `$名前` | `number` か `int` の params |
| 演算子 | `+`、`-`、`*`、`/`、かっこ、単項の `-` と `+` |
| 定数 | `PI`、`TAU`（2π）、`duration`（`audio.duration` 秒）、`sampleRate`（Hz） |
| 汎用関数 | `min`、`max`（2 引数以上）、`clamp(x, lo, hi)`、`mix(a, b, r)`、`remap(x, a0, a1, b0, b1)`、`abs`、`sign`、`floor`、`ceil`、`round`、`fract`、`mod(x, p)`、`pingpong(x)`、`sqrt`、`pow(x, e)`、`exp`、`log`、`sin`、`cos`、`step(edge, x)`、`smoothstep(e0, e1, x)`、`hash(x)` |
| **音響関数（決定）** | `semi(freq, st)`（`freq × 2^(st/12)`）、`cents(freq, c)`（`freq × 2^(c/1200)`）、`midi(n)`（`440 × 2^((n-69)/12)`）、`note('A4')`（音名→Hz。`C0`〜`B9`、`#` / `b` 対応、`A4 = 440`）、`db(x)`（`10^(x/20)`）、`ms(x)`（`x / 1000`） |

式には 2 種類ある:

- **定数の式**（`s`、`t`、他パラメータを含まない式）: 数値を書く場所ならどこでも使える。検証時に評価する。
- **時間を使う式**: 次の名前を追加で使える。アニメーション可能な `number` パラメータの値そのものにだけ書ける。
  - `s`: 現在時刻（秒、`0` 〜 `duration`）
  - `t`: 正規化時間（4 章、`0` 〜 `1`）
  - 同じノードの他の `number` / `int` パラメータ名（循環参照は `E_EXPR`）

細かい規則:

- `note(...)` の引数は単一引用符で囲んだ音名文字列リテラル（例: `"note('E6')"`、`"note('F#4')"`、`"note('Bb3')"`）。大文字小文字は音名（`A`〜`G`）のみ無視し、`b` はフラット、`#` はシャープとする。不正な音名は `E_EXPR`。
- 評価は JavaScript の倍精度浮動小数点（`Float64`）で行う。
- 結果が `NaN` や `Infinity` になる場合は `E_EXPR`。時間を使う式は検証時に時間軸をサンプリング（全制御ステップ）して `E_EXPR` / `E_RANGE` / `W_RANGE` を事前検査する。

### 3.5 音声ファイルのパス（Phase 1）

`file` 型パラメータ（`audio.load` の `path`）には、グラフファイルのあるフォルダからの相対パスを書く。

- 区切りは `/`。絶対パスと URL は不可（`E_AUDIO_FILE`）。
- 読めるのは非圧縮 PCM WAV（8/16/24/32-bit 整数または 32-bit float、1〜2ch）のみ。拡張子は `.wav`（大文字可）。
- デコードは Node / Core 側の自前 WAV パーサで行い、グラフの `sampleRate` と異なる場合は決定的な線形／シンクリサンプリングを行う。

## 4. 時間

総サンプル数 `N = Math.max(1, Math.round(duration * sampleRate))`。サンプル番号 `i` は `0` 〜 `N − 1`。

| 変数 | 定義 |
|---|---|
| `s`（秒） | `i / sampleRate` |
| `t`（正規化時間） | `loop: false` で `N > 1` なら `i / (N − 1)`（`N = 1` なら `0`）。`loop: true` なら `i / N`（末尾の次が先頭 `0` につながる） |

- ノードが使える時間は `s`、`t`、`sampleRate`、`duration`、`loop` だけ。実時間は使わない。
- パラメータのアニメーション（tween / keys / 時間式）は **制御レート（ブロックサイズ `B = 32` サンプル、48kHz で 0.67ms 間隔）** で評価し、ブロック内はサンプルごとに線形補間する（決定）。これにより 2ms の急峻なエンベロープでもジッパーノイズを出さず、計算コストも低く抑える。

## 5. 単位、信号、ヘッドルーム

決定事項。

- 時間は秒（`s`）、周波数は Hz、レベル系ゲインは dB（`0` が等倍）、割合（`mix`, `sustain`, `brightness`, `damp`）は `0`〜`1`。
- パン（`pan`）は `-1`（左）〜 `0`（中央）〜 `+1`（右）。**0dB センター・等パワーバランス則** を採用する:
  - `pan >= 0` のとき `gainL = cos(pan × π/2)`、`gainR = 1`
  - `pan < 0` のとき `gainL = 1`、`gainR = cos(-pan × π/2)`
  - 中央（`pan = 0`）で入力信号が 1 ビットも変化せず、片側へ振ってもクリップしない。
- 内部の信号は常に **ステレオ 2ch（`Float64Array` L / R）** とし、ノード間では `±1.0` を超えてもクリップしない（無限ヘッドルーム）。
- モノラル音源は L = R の同一値として出力する。
- `audio.channels === 1` の場合、最終出力直前に `(L + R) * 0.5` でモノラル化する。
- WAV 書き出し時に `[-1.0, 1.0]` へクランプして整数 PCM へ変換する（16-bit は `Math.round(clamp(x, -1, 1) * 32767)`、24-bit は `8388607`）。ディザは掛けない（バイト単位の決定性優先）。

## 6. 評価と決定性

- グラフは有向非巡回グラフ（DAG）。出力ノードからたどれるノードだけをトポロジカル順に評価する。
- 各ノードは 1 回の render につき 1 回だけ評価し、出力バッファを使い回す。
- 状態を持つノード（フィルタ・リバーブ・ディレイ・物理モデル等）は、1 回の評価の中でサンプル `0` から順に計算する。
  - `audio.loop === true` のときは、グラフ全体を **3 周分（先頭 2 周がプリロール、最後の 1 周が出力）** 連続評価し、末尾の 1 周分（`[2N, 3N)`）を最終結果として切り出す（決定）。これにより残響やフィルタの尾がループ先頭へ自然につながる。プリロール中も `s` と `t` は周期 `duration` で折り返す（`s_wrapped = (i % N) / sampleRate`、`t_wrapped = (i % N) / N`）。

決定性の規則（決定）:

- `Math.random`、`Date`、`performance.now` を一切使わない。
- 乱数は `seed`（32-bit 符号なし整数）とインデックスから決定的な整数ハッシュ／PRNG（`splitmix32` / `mulberry32`）で作る。
- 同じグラフ・同じ入力 WAV・同じ実行環境なら、出力 WAV・`stats.json`・`sheet.png` はバイト単位で完全に一致する。
- ノード実行中に `NaN` または `Infinity` が 1 サンプルでも発生したら、直ちに描画エラー（`E_DSP_NAN`、ノード ID と発生時刻秒付き）とする。

## 7. ノード定義

1 ノード 1 ファイル。`packages/core/src/nodes/<カテゴリ>/<名前>.ts` に置き、レジストリに登録する。

```ts
import { defineNode, p } from "../define";

export default defineNode({
  type: "filter.biquad",
  summary: "ゼロ遅延マルチモードフィルタ（LP/HP/BP/Notch/Peak/Shelf）。高速スイープでも発散しない",
  inputs: {
    in: { doc: "入力音声" },
  },
  params: {
    mode:   p.enum({ values: ["lowpass", "highpass", "bandpass", "notch", "peak", "lowshelf", "highshelf"], default: "lowpass", doc: "フィルタ種別" }),
    freq:   p.number({ default: 1200, min: 40, max: 16000, hardMin: 20, hardMax: 22000, unit: "Hz", curve: "exp", doc: "カットオフ／中心周波数" }),
    q:      p.number({ default: 0.707, min: 0.2, max: 12, hardMin: 0.1, hardMax: 30, doc: "共鳴の強さ（Q）" }),
    gainDb: p.number({ default: 0, min: -18, max: 18, hardMin: -36, hardMax: 36, unit: "dB", doc: "増減量（peak / shelf 用）" }),
  },
  example: {
    mode: "bandpass",
    freq: { from: 400, to: 3200, start: 0, end: 0.12, ease: "outExpo", curve: "exp" },
    q: 2.0,
  },
  process(ctx) {
    // StereoBuffer（Float64Array L/R）を返す
  },
});
```

定義の規則:

- `type`: `<カテゴリ>.<名前>`。
- `summary`: 1 行の説明。`segraph nodes` で AI が読む。
- `inputs`: `audio` 入力ポートの辞書。`doc` 必須。`optional: true` を付けられる（未接続時は `null`）。
- `params`: `p.number`、`p.int`、`p.bool`、`p.enum`、`p.notes`、`p.file`。
  - `min`/`max` はスライダー目安（外れると `W_RANGE`）、`hardMin`/`hardMax` は厳密制約（外れると `E_RANGE`）。
  - `animatable: false` でアニメーション不可。`int`、`bool`、`enum`、`notes`、`file` は常に不可。
  - `unit` は表示単位（`"Hz"`, `"dB"`, `"s"` など）。
  - `doc` の最初の 1 文（末尾かっこ書き除く）が GUI 項目名になる（全角 12 文字以内）。
- `example`: 出力ノード以外は必須。実用的なパラメータ例を書き、テストで検証を通す。
- 実装は `process(ctx): StereoBuffer` または `output: true`。
  - `ctx` は `sampleRate`, `duration`, `numSamples`, `totalSamples`（プリロール含む）, `loop`, `inputs`, `param(name)`（制御レート配列または定数アクセサ）, `controlBlockSize` を提供する。

ノード定義から自動生成するもの（決定・重複禁止）:

- 検証ルール（12 章）
- `segraph nodes` の出力と `docs/NODES.md`（`pnpm docs:nodes`）
- GUI インスペクタ（Phase 2）

## 8. ノードカタログ

### 8.1 Phase 0（11 個：DSP 10 個 ＋ 出力 1 個）

表の範囲は括弧なしが目安（`min`〜`max`）、「厳密」が `hardMin`〜`hardMax`。

#### 1. `osc.basic` — 基本波形発振器（PolyBLEP アンチエイリアス・FM 対応）

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `fm`（任意入力） | audio | — | | | 周波数変調（FM）入力信号 |
| `wave` | enum | `"sine"` | `sine`, `triangle`, `saw`, `square`, `pulse` | × | 波形の種類 |
| `freq` | number (Hz) | `440` | 20〜8000（厳密 1〜22000） | ○ | 基本周波数 |
| `duty` | number | `0.5` | 0.05〜0.95（厳密 0.01〜0.99） | ○ | パルス幅（`pulse` のとき） |
| `phase` | number | `0` | 0〜1（厳密 0〜1） | × | 初期位相（0〜1 で 1 周期） |
| `fmDepth` | number (Hz) | `0` | 0〜4000（厳密 0〜20000） | ○ | FM 変調の深さ（`fm` 接続時） |
| `gain` | number (dB) | `0` | -48〜12（厳密 -96〜24） | ○ | 出力ゲイン |

- 瞬時周波数 `f = clamp(freq + fmSample * fmDepth, 0, sampleRate * 0.45)` を積分して位相を進める。
- `saw`, `square`, `pulse` は PolyBLEP 補正を行い高域の折り返しノイズを抑える。

#### 2. `noise.color` — カラーノイズ／ベルベットノイズ音源

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `color` | enum | `"white"` | `white`, `pink`, `brown`, `velvet` | × | ノイズの種類 |
| `density` | number (Hz) | `2000` | 100〜12000（厳密 10〜24000） | ○ | インパルス密度（`velvet` のとき） |
| `stereo` | bool | `true` | | × | 左右で独立したノイズを生成する |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12（厳密 -96〜24） | ○ | 出力ゲイン |

- `white`: `[-1, 1]` 一様乱数。
- `pink`: Paul Kellet 7 段 IIR 近似フィルタによる `-3dB/oct` ノイズ（出力振幅を RMS 揃えで正規化）。
- `brown`: リーキー積分（カットオフ約 15Hz の HPF 相当で DC ドリフト防止）による `-6dB/oct` ノイズ。
- `velvet`: 1 グリッドにつきランダム位置に ±1 の疎インパルスを置くベルベットノイズ。風切り・打撃・残響励振で耳障りな濁りが出ない。

#### 3. `phys.modal` — モーダル共振音源（金属・木・石・ガラス・氷・鐘）

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `in`（任意入力） | audio | — | | | 外部励振信号（未接続時は内部打撃インパルスで発音） |
| `material` | enum | `"metal"` | `metal`, `glass`, `wood`, `stone`, `bell`, `ice` | × | 材質の共振比テーブル |
| `freq` | number (Hz) | `660` | 80〜4000（厳密 20〜12000） | × | 基本共振周波数 |
| `modes` | int | `8` | 1〜16（厳密 1〜24） | × | 重ねる共振モード数 |
| `decay` | number (s) | `0.3` | 0.02〜4.0（厳密 0.005〜15.0） | × | 基本減衰時間（-60dB 相当） |
| `brightness` | number | `0.6` | 0〜1（厳密 0〜1） | × | 高次モードの音量と減衰維持率 |
| `inharmonic` | number | `0` | 0〜1（厳密 0〜1） | × | 倍音比の非整数ズレ追加量 |
| `strike` | number (s) | `0.002` | 0.0005〜0.02（厳密 0.0002〜0.1） | × | 内部打撃の硬さ（短いほど硬く明るい） |
| `spread` | number | `0.3` | 0〜1（厳密 0〜1） | × | モードごとのステレオ配置幅 |
| `seed` | int | `0` | 0〜999999 | × | モードごとの微小デチューンと位相の種 |
| `gain` | number (dB) | `0` | -48〜12（厳密 -96〜24） | ○ | 出力ゲイン |

- 材質ごとに音響学に基づく代表共振比テーブルを持つ（例：`metal` は薄板モード `[1, 1.59, 2.14, 2.30, 2.65, 2.92, 3.16, 3.50, ...]`、`glass` は `[1, 2.32, 4.25, 6.63, ...]`、`wood` はマリンバ／ブロック近似、`stone` は高密度非調和、`bell` は鐘のマイナー 3 度含む調和・非調和、`ice` は高域寄りの鋭い結晶モード）。
- 各モードはナイキスト（`sampleRate * 0.44`）を超えるものをスキップし、2 極共振器（または解析的減衰正弦波バンク＋外部入力時は 2 次共振 IIR バンク）で計算する。
- 高次モードほど `decay / (1 + (ratio - 1) * (1.2 - brightness * 0.9))` で速く減衰し、自然な物理減衰になる。

#### 4. `seq.notes` — ノートシーケンサ（UI・コイン・ジングル・連打）

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `notes` | notes | 必須 | 1〜64 件 | × | `[{ at, freq, dur, gain? }]`。`at`/`dur` は秒、`freq` は Hz（`note('E6')` 可）、`gain` は dB（既定 0） |
| `wave` | enum | `"triangle"` | `sine`, `triangle`, `saw`, `square`, `pulse` | × | 波形 |
| `duty` | number | `0.5` | 0.05〜0.95（厳密 0.01〜0.99） | × | パルス幅（`pulse` のとき） |
| `brightness` | number | `0.5` | 0〜1（厳密 0〜1） | × | 倍音の明るさ（1 で原波形、0 に近づくほど低域寄りへ丸める） |
| `attack` | number (s) | `0.003` | 0〜0.2（厳密 0〜5） | × | 各ノートの立ち上がり時間 |
| `decay` | number (s) | `0.15` | 0.005〜3.0（厳密 0.001〜15） | × | 各ノートの減衰時間 |
| `sustain` | number | `0.2` | 0〜1（厳密 0〜1） | × | `dur` 中の持続レベル |
| `release` | number (s) | `0.06` | 0.002〜3.0（厳密 0.001〜15） | × | `dur` 終了後の余韻時間 |
| `poly` | bool | `true` | | × | 複数ノートの重なりを許す（`false` で単音モノフォニック切替） |
| `gain` | number (dB) | `0` | -48〜12（厳密 -96〜24） | ○ | 全体ゲイン |

#### 5. `env.adsr` — 振幅エンベロープ

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `in`（必須入力） | audio | — | | | 入力音声 |
| `start` | number (s) | `0` | 0〜10（厳密 0〜30） | × | エンベロープ開始時刻 |
| `attack` | number (s) | `0.005` | 0〜2（厳密 0〜30） | × | 立ち上がり時間（0→1） |
| `hold` | number (s) | `0` | 0〜2（厳密 0〜30） | × | 最大値 1.0 を維持する時間 |
| `decay` | number (s) | `0.15` | 0〜5（厳密 0〜30） | × | `sustain` へ下がる時間 |
| `sustain` | number | `0` | 0〜1（厳密 0〜1） | × | 持続レベル（0 なら Decay で完全に消える） |
| `sustainTime` | number (s) | `0` | 0〜10（厳密 0〜30） | × | 持続を維持する時間（`sustain > 0` のとき） |
| `release` | number (s) | `0.05` | 0〜5（厳密 0〜30） | × | 最終フェードアウト時間（`sustain`→0） |
| `curve` | number | `2.0` | 0.5〜6.0（厳密 0.25〜10） | × | Decay / Release のカーブ指数（1 で線形、2〜3 で自然な指数減衰） |

- `start` より前は `0`。`attack` は線形上昇、Decay / Release は `(1 - u)^curve` で滑らかに `0` へ着地し、末尾クリックを防ぐ。

#### 6. `filter.biquad` — ZDF-SVF マルチモードフィルタ

パラメータは 7 章の例のとおり。Andy Simper の ZDF-SVF（Zero-Delay Feedback State Variable Filter / Cytomic 方式）で実装し、サンプル単位の高速カットオフスイープでも絶対安定を保証する。カットオフは `clamp(freq, 20, sampleRate * 0.45)`。

#### 7. `distort.drive` — 歪み・サチュレーション

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `in`（必須入力） | audio | — | | | 入力音声 |
| `mode` | enum | `"soft"` | `soft`, `hard`, `tube`, `fuzz`, `fold` | × | 歪みアルゴリズム |
| `drive` | number (dB) | `12` | 0〜36（厳密 0〜48） | ○ | 入力ドライブ量 |
| `tone` | number (Hz) | `16000` | 500〜20000（厳密 200〜22000） | ○ | 後段ローパス（高域のざらつき抑制） |
| `mix` | number | `1` | 0〜1（厳密 0〜1） | ○ | 原音との混合比 |
| `outputGain` | number (dB) | `0` | -24〜12（厳密 -48〜24） | ○ | 出力補正ゲイン |

- `soft`: `tanh(x)`、`hard`: `clamp(x, -1, 1)`、`tube`: 非対称ソフトクリップ（偶数次倍音付加＋自動 DC 除去）、`fuzz`: 急峻飽和、`fold`: サイン波折り返し `sin(x * π/2)`。
- エイリアシング低減のため 2x オーバーサンプリング（線形アップ＋簡易ローパスダウン）を行う。

#### 8. `space.reverb` — 決定的ステレオ FDN リバーブ

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `in`（必須入力） | audio | — | | | 入力音声 |
| `decay` | number (s) | `0.6` | 0.05〜6.0（厳密 0.02〜15.0） | × | 残響時間（RT60 相当） |
| `size` | number | `0.4` | 0.1〜1.0（厳密 0.05〜1.0） | × | 空間の大きさ（初期反射〜遅延線長） |
| `damp` | number | `0.5` | 0〜1（厳密 0〜1） | × | 高域の吸収率（大きいほど暗い残響） |
| `preDelay` | number (s) | `0.005` | 0〜0.08（厳密 0〜0.25） | × | 残響開始までの遅延 |
| `mix` | number | `0.25` | 0〜1（厳密 0〜1） | ○ | 残響の混合比（0 で乾音のみ、1 で残響のみ） |
| `seed` | int | `0` | 0〜999999 | × | 遅延長の微小ばらつき |

- 8 チャンネル直交 Hadamard 帰還行列（FDN）＋各遅延線内の 1 次ローパスダンピングフィルタ＋入力ディフューザで構成。`decay` から各遅延長に応じた厳密なフィードバックゲイン `10^(-3 * delaySec / decay)` を計算し、発散しない。

#### 9. `dyn.limiter` — ルックアヘッド・リミッター＋DC 除去

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `in`（必須入力） | audio | — | | | 入力音声 |
| `ceiling` | number (dB) | `-1.0` | -12〜0（厳密 -24〜0） | × | 最大出力上限 |
| `release` | number (s) | `0.05` | 0.01〜0.5（厳密 0.005〜2.0） | × | リカバリ時間 |
| `dcBlock` | bool | `true` | | × | 20Hz 未満の DC オフセットを除去する |

- ステレオリンク（`max(|L|, |R|)`）で定位を崩さずにピークを抑える。先読み遅延は位相ズレや先頭遅延（`W_LEADING_SILENCE`）を生まないよう **ゼロ遅延補償（先読み分だけ出力を前詰め）** して処理する（決定）。

#### 10. `mix.layers` — 多層合成ミキサー（最大 8 系統）

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `in1`（必須入力） | audio | — | | | 層 1 の入力 |
| `in2`〜`in8`（任意入力） | audio | — | | | 層 2〜8 の入力 |
| `gain1`〜`gain8` | number (dB) | `0` | -48〜12（厳密 -96〜24） | ○ | 各層のゲイン |
| `pan1`〜`pan8` | number | `0` | -1〜1（厳密 -1〜1） | ○ | 各層のステレオ定位 |
| `offset1`〜`offset8` | number (s) | `0` | 0〜10（厳密 0〜30） | × | 各層の開始遅延時間（秒） |
| `masterGain` | number (dB) | `0` | -24〜12（厳密 -96〜24） | ○ | 合成後の全体ゲイン |

- `offsetK` が正のとき、`inK` のサンプル `i` を出力時刻 `i + Math.round(offsetK * sampleRate)` へ加算する（`loop: true` 時は `N` で折り返して加算）。
- 未接続の層の `gainK` / `panK` / `offsetK` が書かれていてもエラーにはしない（警告のみ、または無視）。

#### 11. `output.wav` — PCM WAV 書き出しノード

| 名前 | 型 | 既定 | 範囲 | 動 | 内容 |
|---|---|---|---|---|---|
| `in`（必須入力） | audio | — | | | 最終出力音声 |
| `bitDepth` | enum | `"16"` | `"16"`, `"24"` | × | 量子化ビット深度（16-bit または 24-bit リニア PCM） |

### 8.2 Phase 1 追加ノード（19 個、計 30 個 — 実装済み）

Phase 0 報告の不足語彙を優先しつつ、以下を追加実装した（詳細は `docs/NODES.md` 参照）：

- **音源・物理・レトロ（7 個）**: `osc.fm`（2 オペレータ FM）, `osc.chiptune`（NES パルス 12.5/25/50%・4bit 三角・GB 波形・15bit 長/短周期 LFSR ノイズ）, `noise.crackle`（疎な火花・瓦礫・爆発クラックル・無線ノイズ）, `phys.pluck`（Karplus-Strong 弦・ワイヤー）, `phys.membrane`（円形膜・衝撃ピッチドロップ付き太鼓／爆発胴鳴り）, `phys.bubble`（ミンナート上昇チャープ気泡）, `audio.load`（PCM/Float WAV 読み込み・トリム・リサンプル・速度／逆再生）
- **エンベロープ・フィルタ・歪み（6 個）**: `env.decay`（超高速打撃用）, `filter.eq3`（3 バンド EQ）, `filter.comb`（フィードバック／フィードフォワード・コム共振）, `filter.formant`（3 連並列母音／モンスター／ロボットフォルマント）, `distort.bitcrush`（ビット深度・サンプルレート間引き）, `distort.ringmod`（リング変調・外部変調対応）
- **変調・空間・ダイナミクス・ピッチ（6 個）**: `mod.lfo`（gain / pan / filter・周期同期ランダム乱流対応）, `pitch.shift`（ゼロ遅延補償 2 窓 Hann OLA ピッチシフター）, `space.delay`（ステレオ／ピンポン／スラップバックディレイ）, `space.width`（ステレオ幅・低域モノラルクロスオーバー `monoBelow`・Haas・パン）, `dyn.transient`（アタック／サステイン独立トランジェントシェイパー）, `dyn.compress`（サイドチェイン対応ソフトニー・コンプレッサー）
- **既存 Phase 0 ノードの拡張（後方互換）**:
  - `filter.biquad`: `slope`（`"12"` / `"24"` dB/oct）、`makeupGain` 追加
  - `phys.modal`: `freq` のアニメーション（ドップラー／ピッチベンド）対応
  - `seq.notes`: ノート要素ごとの任意 `release` / `pan` 追加
  - `dyn.limiter`: 非ループ時の末尾クリック防止 `fadeOut` 追加
  - `noise.color` / `noise.crackle`: `loop: true` 時の自動シームレス折り返し対応
  - `int` パラメータでの整数定数式（例: `"$seed + 1"`）対応

## 9. DSP レンダラ

`packages/core/src/dsp/` に実装する純粋 TypeScript エンジン。Node API も Web API も使わず、CLI と GUI エディタの両方で同一コードを実行する。

- グラフ評価順序は `compileGraph` でトポロジカルソート済み。
- `--node <id>` 指定時は、指定ノードをルートとして評価する。
- `--layers` 指定時は、最終 `mix.layers`（または出力直前のミキサーノード）へ接続された各入力ノードの波形・スペクトログラムを同じ時間軸で縦積み描画する。
- 処理時間の目標: 48kHz / 1 秒 / 12 ノードのグラフで **50ms 以内**（Node.js、Apple Silicon 目安）。

## 10. CLI

コマンド名は `segraph`。引数解析は `node:util` の `parseArgs` を使う。

### 10.1 validate

```sh
segraph validate <file> [--json]
```

構文・型・範囲・式・接続を高速検証する。エラーがあれば終了コード 1。
出力は `fxgraph` と同じく **4 点（コード、場所、メッセージ[日本語]、修正方法[1 つに決まるとき]）** を必ず出す:

```text
error E_UNKNOWN_KEY nodes.whooshFlt.cutoff
  ノード "whooshFlt"（filter.biquad）に "cutoff" というパラメータはありません。
  直し方: "freq" を使う。
```

- 未知のキー・型・`enum` には編集距離または前方一致による候補を出し、候補がなければ使える名前一覧を出す。
- 1 つの原因からの連鎖エラーは抑制する。
- 式のエラー（`E_EXPR`）は式全文・文字位置・利用可能関数一覧を示し、`$` 忘れや `^`、`%`、音名表記ミスには修正方法を示す。

### 10.2 render

```sh
segraph render <file または フォルダ>... [--out <dir>] [--node <id>]... [--layers] [--set <名前>=<値>]... [--strict]
```

（Phase 1 以降で `--sweep`, `--diagnose`, `--audio`, `--export`, `--format`, `--variations`, `--normalize`, `--watch` を追加）

- 出力先の既定は `out/<ファイル名から .se.json を除いた名前>/`。
- 出力ファイルは 11 章。
- `--node <id>`: 途中ノード単体の Audio Sheet・WAV・統計を出力（`W_CLICK_END` のような最終出力向け警告は抑制可、ただし `W_SILENT` / `W_DC_OFFSET` 等は出す）。成果物の本出力や `stats.json` は上書きせず `<name>.node.<id>.*` として出す。
- `--layers [busNodeId]`: 出力につながる最終 `mix.layers`（または指定したサブバス `mix.layers` ノード ID）の各層波形・帯域を縦積み比較する `<name>.layers[.busId].sheet.png` を出力。`mix.layers` は最大 16 層（`in1`〜`in16`）に対応。
- `--zoom <start:end>`: 指定秒区間（例: `0:0.25`、単位 `ms` も可）を拡大し、高時間分解能 STFT（区間幅に応じ 256/512/1024 自動選択）で描画した `<name>.zoom.sheet.png`（`--layers` 併用時は `<name>.zoom.layers[.busId].sheet.png` も）を追加出力する。
- `--all-variants` / `--variant <name>`: `validate`・`render`・`play`・`diff`・`compare`・`preview`・`score`・`audit`（および `build` の `variants: "all"`）すべてで一貫対応。`validate` 単体および `render --strict` でも `variants` 全件の解決値を自動検証し、`audit` は警告ごとの `path`・`message`・`hint` を `warningDetails` とテキスト詳細欄へ出力する。`--all-variants` は**デフォルト設定（無指定）を先頭に含めたうえで全バリアントを展開**し、バリアントごとの `audio.duration` 上書きも反映する。
- `segraph compare <file|dir>... [--all-variants] [--variant <name>]... [--zoom <start:end>] [--out <dir|file.png>]`: 複数バリアントまたは複数 SE の WAVE + 対数 SPEC + LTAS 帯域比＋主要スコアを同一時間軸で 1 枚の PNG へ縦並び比較出力する。
- `--set <名前>=<値>`: ファイルを書き換えずに `params` を一時変更して試作出力（`<name>.set.*`）。
- `--strict`: 音響警告が 1 件でもあれば終了コード 1。
- 標準出力には「検証警告」「書き出しパス」「全体指標サマリー」「時間区間統計テーブル（8〜12 スライス）」「音響警告（なしなら『警告: なし』）」「所要時間（ms）」を出す。所要時間はファイルには書かない（決定性維持）。

### 10.3 nodes

```sh
segraph nodes [<type>...] [--json] [--all] [--markdown]
```

- 引数なし: 全ノードの `type` と `summary` 一覧。
- `<type>...`: 入力表・パラメータ表（型、単位、既定、範囲、アニメ可否、説明）・最小例と実用 `example`・値の書き方要約（末尾に 1 回だけ）。
- `--markdown`: `docs/NODES.md` 生成用。

### 10.4 終了コード

| コード | 意味 |
|---|---|
| `0` | 成功（`--strict` なしなら警告があっても 0） |
| `1` | 入力の誤り（検証エラー、引数エラー、ファイルなし、`--strict` 警告） |
| `2` | 合成・書き出し時のエラー（`E_DSP_NAN`、書き込み失敗など） |

## 11. 出力ファイル・Audio Sheet PNG・音響統計

`segraph render` は `<name>` に対して次を出力する:

| ファイル | 用途 | 出す条件 |
|---|---|---|
| `<name>.wav` | 実音声（16/24-bit PCM WAV）。人間試聴・音声対応 AI・ゲーム素材 | `output.wav` があるとき（`--node`/`--set` 時は別名） |
| `<name>.sheet.png` | **Audio Sheet PNG**。AI と人間が波形・スペクトログラム・帯域・耐性を一目で確認する画像 | 常に |
| `<name>.stats.json` | 全体指標・時間区間統計・帯域比率・警告一覧 | 常に（`--node`/`--set` 時は標準出力のみ） |
| `<name>.layers.sheet.png` | 層ごとの時間・帯域縦積み比較シート | `--layers` 指定時 |

### 11.1 Audio Sheet PNG（`<name>.sheet.png`）の仕様（決定）

外部フォント・Canvas 2D を一切使わず、純粋 TypeScript で `1200 × 760` px の不透明 8-bit RGBA バッファを描画し、`node:zlib` の自前 PNG エンコーダ＋埋め込み 5×7 ビットマップフォントで決定的に書き出す。

| 領域 | 座標目安 | 表示内容 |
|---|---|---|
| **ヘッダーバー** | `x: 0..1200, y: 0..44` | ファイル名、`duration`、`sampleRate`、`channels`、`loop`、数値バッジ（`ATK`, `LUFS`, `TP`, `CREST`, `PITCH`, 警告件数） |
| **パネル 1：波形 & エンベロープ** | `x: 64..920, y: 50..210` | L（シアン）／R（紫）の列ごと min-max 波形 ＋ RMS 包絡線（白/琥珀）、`0/-6/-18 dB` 罫線、クリップ箇所の赤マーク、上部時間ルーラー（ms）と `mix.layers` オフセット縦破線 |
| **パネル 2：対数スペクトログラム** | `x: 64..920, y: 218..538` | STFT（Hann 窓 1024 サンプル、30Hz〜16kHz 対数軸、-80〜0 dBFS 知覚カラーマップ）、左軸 Hz＆帯域ラベル（Sub/Bass/LMid/Mid/Pres/Air）、スペクトル重心曲線オーバーレイ |
| **パネル 3：6 帯域エネルギー推移** | `x: 64..920, y: 546..724` | 同一時間軸で 6 帯域（Sub 20-60 / Bass 60-200 / LMid 200-600 / Mid 600-2k / Pres 2k-6k / Air 6k-16k Hz）のエネルギー推移を表示。下部時間軸 |
| **右サイドバー：耐性 & 診断** | `x: 936..1188, y: 50..724` | ① LTAS（帯域別平均エネルギー棒グラフ） ② **再生環境耐性比較**（Stereo vs Mono vs Phone 300-3.4kHz の RMS バー） ③ 主要指標と警告一覧 |

### 11.2 音響統計（`<name>.stats.json`）

```json
{
  "audio": { "duration": 0.42, "sampleRate": 48000, "channels": 2, "loop": false, "samples": 20160 },
  "summary": {
    "leadingSilenceMs": 0.0,
    "attackMs": 8.5,
    "peakTimeMs": 22.0,
    "activeDurationMs": 365.0,
    "peakDb": -1.0,
    "truePeakDbtp": -0.9,
    "rmsDb": -14.2,
    "lufs": -13.8,
    "crestDb": 13.2,
    "dcOffset": 0.0001,
    "centroidHz": 1840,
    "flatness": 0.42,
    "dominantPitchHz": 921.4,
    "dominantNote": "A#5 +3c",
    "monoLossDb": 0.4,
    "phoneLossDb": 2.1,
    "bands": { "sub": 0.05, "bass": 0.14, "lowMid": 0.20, "mid": 0.28, "presence": 0.23, "air": 0.10 }
  },
  "slices": [
    { "index": 0, "startMs": 0, "endMs": 52, "rmsDb": -9.4, "peakDb": -1.0, "centroidHz": 2650, "flatness": 0.51, "pitchHz": 920 }
  ],
  "loopSeam": null,
  "warnings": []
}
```

- `slices`: 総尺を 8〜12 等分（1 スライス 25ms〜250ms の範囲に収まるよう自動決定、最大 16）して区間ごとの `rmsDb`, `peakDb`, `centroidHz`, `flatness`, `pitchHz`（有音かつ tonal な区間のみ推定）を記録する。
- `truePeakDbtp`: 4x オーバーサンプリング（ポリフェーズ sinc 補間）による最大絶対値 dB。
- `lufs`: ITU-R BS.1770 K-weighting フィルタを通した実効音量（短尺 SE でも比較できるよう、ゲート無しの全体実効 K-weighted RMS と 400ms 最大窓の大きい方、または標準 K-weighted 積分値を明確に定義して記録する）。
- `loopSeam`: `loop: true` のときのみ入る。末尾サンプル→先頭サンプルの振幅ジャンプ（`sampleJump`）、末尾 20ms と先頭 20ms の RMS 差（`rmsDiffDb`）およびスペクトル距離（`spectralDiff`）。

### 11.3 音響警告（描画結果から自動判定）

| コード | 条件 | 修正方法の指針 |
|---|---|---|
| `W_SILENT` | 全体ピークが `-48 dBFS` 未満 | ゲイン・エンベロープ・接続を確認する |
| `W_CLIPPING` | クランプ前ピークが `0 dBFS` を超える、または `truePeakDbtp > -0.3` | 出力前に `dyn.limiter` を置くか、ミキサーのゲインを下げる |
| `W_DC_OFFSET` | `|dcOffset| > 0.02` | `dyn.limiter` の `dcBlock: true` または 30Hz ハイパスを通す |
| `W_CLICK_START` | `loop: false` かつ先頭 1ms 内の最大振幅ジャンプまたは初期振幅が `0.15` を超える（意図しない矩形立ち上がり） | `env.adsr` の `attack` を `0.002` 秒以上にする |
| `W_CLICK_END` | `loop: false` かつ末尾 10ms の RMS が全体最大スライスの `-24 dB` より大きく、かつ末尾サンプルが `> 0.02` で切れている | `audio.duration` を伸ばすか、`env.adsr` / `space.reverb` の `decay`・`release` を短くする |
| `W_LEADING_SILENCE` | `loop: false` かつ先頭無音（`-48 dBFS` 未満が続く時間）が `5ms` を超える | `start` や `offset` を見直し、0 秒から発音開始する |
| `W_LOOP_SEAM` | `loop: true` かつ `sampleJump > 0.08` または `rmsDiffDb > 3.0` | ループ周期に同期した式（`t`）を使う、ノイズ／残響を安定させる |
| `W_PHASE_CANCEL` | `channels: 2` かつ `monoLossDb > 3.0` | ステレオ位相反転・広すぎるパンやディレイ差を狭める |
| `W_SUB_ONLY` | `bands.sub + bands.bass > 0.85` かつ `phoneLossDb > 12.0` | `distort.drive` や中域クリック層を追加して小型スピーカーでも聞こえる倍音を作る |
| `W_HARSH` | `bands.presence > 0.65` かつ特定狭帯域ピークが突出している | `filter.biquad` の `lowpass` や `peak` カットで 2.5〜5kHz を抑える |
| `W_MUDDY` | `bands.lowMid > 0.55` かつ `centroidHz < 450`（意図的な超低域専用を除く目安） | 200〜400Hz を `filter.biquad` の `highpass` / `peak` で整理する |
| `W_TAIL_RESURGENCE` | 非ループ・衝撃減衰型 SE で主ピーク通過後の連続谷（-6〜-19dB）を経た後半に `+6dB` 以上かつ主ピーク比 `-4dB` 以上へ再膨張（独立マルチヒットの深い無音谷は除外） | `phys.debris` の `spanSec` / `ampDecay` / `dust` や `env.decay` で後半の破片・残響を主ピークより控えめに収束させる |
| `W_TONAL_REPEAT` | 非ループ・広帯域ノイズ床を持つ非調性 SE（`flatness >= 0.08` 等）で同一周波数帯（±6%）に `+22dB` 以上突出する孤立狭帯域ピークが 4 スライス以上反復 | `phys.modal` の `tonality` を下げる・`grain.scatter` の `pitchSpread` を広げる・または `spectral.soothe` で孤立共振を抑える |

`W_SILENT` のときはほかの警告を出さない。また `summary` には診断用指標 `tailResurgenceDb`・`tailResurgenceTimeMs`・`tailResurgencePeakDiffDb`・`tailResurgenceContinuous`・`tonalSpikeHz`・`tonalSpikeRepeatCount`・`tonalSpikeProminenceDb`・`tonalSpikeTimesMs` を記録し、発生時刻をサマリー行へ併記するとともに、`segraph score` の採点減点（警告未満の中程度事象に対するソフト減点を含む）・改善提案へ反映する。

## 12. 検証

| コード | 重大度 | 条件 |
|---|---|---|
| `E_PARSE` | error | JSON として読めない。同じキーが重複している（自前パーサで全件検出） |
| `E_STRUCTURE` | error | 全体や `nodes`、個々のノードがオブジェクトでない |
| `E_VERSION` | error | `version` が未対応またはない |
| `E_AUDIO` | error | `audio` がない、値が範囲外、総サンプル数上限超過 |
| `E_NAME` | error | ノード ID・params 名が命名規則に合わない |
| `E_UNKNOWN_TYPE` | error | `type` が未登録 |
| `E_UNKNOWN_KEY` | error | ノードや上位オブジェクトに定義のないキーがある |
| `E_MISSING_INPUT` | error | 必須の `audio` 入力がない |
| `E_MISSING_PARAM` | error | 既定値のない必須パラメータ（`notes`、`file` 等）がない |
| `E_BAD_REF` | error | 入力が指すノード、または `$` が指す params がない／出力ノードを入力にしている |
| `E_CYCLE` | error | グラフに循環がある（経路を示す） |
| `E_TYPE` | error | 値の型が合わない。アニメーション不可パラメータに tween / keys / 時間式を書いた |
| `E_RANGE` | error | `hardMin` / `hardMax` の外 |
| `E_ANIM` | error | tween / keys の形が不正（`start >= end`、`curve: "exp"` で非正値、時刻昇順違反、未知の `ease` など） |
| `E_EXPR` | error | 式の構文・未知関数・引数数・不正音名・式循環・`NaN`/`Infinity` |
| `E_NOTES` | error | `seq.notes` の要素形式不正（`at < 0`、`dur <= 0`、`freq` 範囲外など） |
| `E_AUDIO_FILE` | error | 音声ファイルパスの形式不正・存在しない・WAV として読めない（Phase 1） |
| `E_PART_FILE` | error | 外部参照 `parts.<name>` の参照パス不正・ワークスペース外参照・ファイル読込／JSON 解析失敗（Wave 25） |
| `E_PART_HASH` | error | 外部参照 `parts.<name>` の `sha256` ピン留めハッシュが参照先定義の正規化 SHA-256 と一致しない（Wave 25） |
| `E_MOTION_FILE` | error | トップレベル `motion.file` の `.glb` / `.gltf` / `.motion.json` の読込・境界検証・トラック参照に失敗（Wave 26） |
| `E_MOTION_HASH` | error | トップレベル `motion.sha256` ピン留めハッシュが解決済みモーションデータの SHA-256 と一致しない（Wave 26） |
| `E_OUTPUT` | error | 出力ノードが 0 個、同種出力ノード重複、複数出力ノードの `in` 不一致 |
| `W_RANGE` | warning | `min` / `max` の外、または `end > audio.duration` |
| `W_PARAM_RANGE` | warning | params を `min` / `max` 端にしたときにグラフがエラーになる |
| `W_UNREACHABLE` | warning | 出力につながらないノード（エラー 0 件のときのみ） |
| `W_UNUSED_PARAM` | warning | どこからも参照されない params |
| `W_UNUSED_VAR` | warning | どこからも参照されない vars |

## 13. テスト

- `packages/core/test/`: 自前 JSON パーサ、検証（全エラーコードの最小再現テスト）、式・音名・dB 評価、イージング・対数補間、DSP プリミティブ（ZDF-SVF 安定性、PolyBLEP、FDN リバーブ非発散、FFT/STFT 精度、LUFS/TruePeak 計算、Audio Sheet PNG 生成）。
- `packages/cli/test/`:
  - **決定性テスト**: 同じグラフを 2 回 `render` し、WAV・`stats.json`・`sheet.png` の SHA-256 ハッシュが完全一致すること。
  - **ノード網羅テスト**: 登録済みの全ノードを `examples/` のいずれかのグラフが使用しており、すべて検証エラー・警告 0 件で描画できること。
  - **ドキュメント一致テスト**: `docs/NODES.md` が `segraph nodes --markdown` と一致すること。
  - **回帰テスト**: `examples/expected/<name>.hash.json`（WAV ハッシュ＋主要音響指標の許容範囲）で意図しない音変化を検知する。`UPDATE_EXPECTED=1 pnpm test` で更新（Audio Sheet 確認後のみ）。

## 14. 後のフェーズの概要

- **Phase 1（コアと CLI・スキル）**: 物理・レトロ・フォーリー加工ノード追加（計 25〜30 個）、`audio.load` ＋ `--audio <dir>` 一括加工、`segraph new` / `analyze <ref.wav>` / `diff`、`skills/segraph/`（`SKILL.md`・`format.md`・レシピ集・フォーリー加工プリセット）。
- **Phase 2（ローカル GUI エディタ）**: `segraph editor <file|dir>`（`127.0.0.1` 限定、CSP `default-src 'self'`、CST 最小差分書き戻し、SSE ライブ同期）。Aizome デザインシステムの「調整（Tune）」＋「グラフ（Graph）」2 画面。Web Audio API による即時再生、**ゲーム内試聴バー**（BGM 風ベッド重ね・モノラル・スマホ帯域・連打＆ランダムピッチ）、各ノード上の小型波形サムネイル、`S` ソロ試聴、`M` バイパス。
- **Phase 3（表現力）**: `grain.scatter`（破片・火花・泡・雨・足音）・`seq.repeat`（バウンス連打）・サブグラフ部品化（`parts`）・ADSR / 周波数カーブ直接編集・レイヤータイムライン・サンプル集十字 16 種（`samples/`）。
- **Phase 4（ゲーム連携）**: `variants`＋`--variations N`（マシンガン防止の乱数バリエーション生成）、圧縮書き出し（`output.ogg` / `output.mp3`）、`--export`（Godot 4 `AudioStreamRandomizer` `.tres` / Web / Howler）＋ `--codegen ts|gd`、`segraph pack`（Audio Sprite）、`segraph build [segraph.config.json]`（カテゴリ別 LUFS 統一＆予算ガード）、`--watch`、`segraph score` / `audit` / `fix` / `preview --interactive`、および（オプション）`fxgraph` とのイベント同期・同時プレビュー連携。MCP サーバーは作らない（CLI ＋ スキルで完結）。

## 15. 未決事項

- なし（`segraph play` は 2026-12-07 にゼロ依存の OS ネイティブ簡易再生コマンドとして実装完了）。

## 16. 決定の記録

| 日付 | 内容 |
|---|---|
| 2026-12-06 | 対象レンジを「現代インディー〜AA 寄りの幅広いゲーム SE（物理モデル＋ノイズ＋シンセ＋フォーリー加工）＋レトロ対応」に決定（人間） |
| 2026-12-06 | アニメーションおよびタイミング表記を音響実務寄りの **秒基準（`s`）** に決定（式の中では `s`, `duration`, `t` を併用可）（人間） |
| 2026-12-06 | Phase 0 の検証お題を「爆発」「剣の斬撃」「コイン取得」の 3 題に決定（人間） |
| 2026-12-06 | Phase 0〜2 は完全ゼロ依存の純粋 TypeScript DSP ＋ WAV 出力とし、`.ogg` / `.mp3` 圧縮書き出しは Phase 4 で導入する方針に決定（人間） |
| 2026-12-06 | `segraph` 単体完結を貫きつつ、`fxgraph` との同期確認は Phase 4 以降のオプション機能として位置づけることに決定（人間） |
| 2026-12-06 | 設計の 5 本柱、単一 `audio` ワイヤ、0dB センター等パワーバランスパン、制御レート 32 サンプル補間、ループ 2 周プリロール、Audio Sheet PNG（1200×760 自前描画）、Phase 0 コア 11 ノードを策定 |
| 2026-12-06 | Phase 0 実装細部：`phys.modal` の内部打撃を Hann `sin^2` パルス＋緩やかな `tanh` ソフトリミットに決定、`loop: true` の STFT 解析は周期ラップ窓を適用、`E_RANGE` の `hint` に目安範囲を併記、Audio Sheet の `WAVE` 開始マーカーを最大 5 段の縦オフセット配置に決定 |
| 2026-12-06 | Phase 0 人間試聴判定：爆発・斬撃はまだ分かりづらいが現時点の品質として OK、今後の品質改善とあわせて Phase 1 着手を承認（人間） |
| 2026-12-06 | Phase 1 実装細部：計 30 ノード構成、`int` 整数定数式（`"$seed + 1"`）、`pitch.shift` のゼロ遅延先読み補償、`noise.color`/`noise.crackle` の `loop: true` 時自動シームレス折り返し、`segraph new` / `analyze` / `diff` / `render --audio <wav|dir> --tail`、`examples/expected/*.hash.json` 回帰基準、`skills/segraph/` ＋ `pnpm skill:sync` を実装 |
| 2026-12-06 | Phase 1 人間試聴判定：「全体的にかなり良い」として通過承認、Phase 2（ローカル GUI エディタ）へ進行（人間） |
| 2026-12-07 | Phase 2 実装細部：ノードの任意 `disabled` バイパスと `renderGraph(..., { captureAllNodes: true })`、`@segraph/core/edit` CST 最小差分編集エンジン＆決定的 `autoLayout`、`segraph editor <file|dir>`（`127.0.0.1` 限定、Host/Origin 検証、CSP、SSE、楽観ロック 409、`/api/audio/:key` WAV 配信）、Aizome（IBM Plex 同梱）2 画面 GUI（調整＋グラフ、Web Audio 再生・ゲーム内試聴バー・ノード波形サムネイル・`S` ソロ・`M` バイパス・ノード定義駆動インスペクタ・A/B 聴き比べ）を実装 |
| 2026-12-07 | Phase 2 人間確認通過、Phase 3（表現力）へ進行（人間） |
| 2026-12-07 | Phase 3 実装細部：粒散らし `grain.scatter`（4 分布・`loop: true` 周期ラップ・入力省略時マイクロ衝撃）と加速バウンス連打 `seq.repeat` を追加（計 32 ノード）、サブグラフ部品化 `parts`（`type: "part.<name>"` 展開・`disabled` 素通し・`importPart` CST 最小差分＋不足外部 `params` 自動引継）・`segraph part list/import`・共通部品 8 種 `skills/segraph/parts/common.se.json`、エディタの ADSR／`tween`/`keys` カーブ直接ドラッグ編集＆ドラッグ操作対応レイヤータイムライン、サンプル集 `samples/` 18 種（十字 16 種＋`ambience-water`・`ui-coin-shower`）を実装 |
| 2026-12-07 | Phase 3 人間確認通過、Phase 4（ゲーム連携）へ進行（人間） |
| 2026-12-07 | Phase 4 実装細部：圧縮出力ノード `output.ogg` / `output.mp3`（計 34 ノード、CLI は MIT の `wasm-media-encoders` で `oggSerialNo` 固定＋固定チャンクによる完全決定的 WASM エンコード、`@segraph/core` はゼロ依存維持）、`variants` セクション＆`--variant`/`--all-variants`/`--variations N`/`--normalize <lufs>`、`--export --format godot|web|howler|raw`（Godot 4 `AudioStreamRandomizer` `.tres`）＋`--codegen ts|gd`、`segraph pack`（Audio Sprite）、`segraph build [segraph.config.json]`（カテゴリ別 LUFS 統一・SHA-256 キャッシュ・予算ガード・`--watch`）、`segraph score` / `audit` / `fix`（CST 最小差分修復）/ `preview`（外部通信ゼロ単一 HTML サウンドボード＋オプション `fxgraph` タイムライン同期）、ミニデモゲーム `demo/` を実装 |
| 2026-12-07 | 表現力強化（テーマ 1〜3）：純 TS の逆 FFT＆分割オーバーラップ加算畳み込み（`convolveMonoFft`）を導入し、8 ノードを新設（計 42 ノード：`space.convolve` 7 種プロシージャル IR＋外部 `ir` クロス畳み込み、`space.doppler` 物理ドップラー＋空気吸収＋ステレオパン、`mod.chorus` / `mod.phaser` ループ周期スナップ対応、`osc.supersaw` 最大 9 ボイスユニゾン、`osc.additive` 最大 32 倍音＋6 プロファイル、`phys.friction` stick-slip 連続摩擦 6 材質、`mod.envfollow` 5 ターゲット＋外部 `sidechain`）。既存 2 ノードを 100% 後方互換で拡張（`seq.notes` に `fm_bell`・`fmIndex`・`fmRatio`・ビブラート・`glide`、`grain.scatter` に任意マルチ入力 `in2`〜`in4`）。見本サンプル 5 種を追加し計 23 種へ拡充 |
| 2026-12-07 | 表現力強化 v2（全 5 テーマ一括拡充）：13 ノードを新設（計 55 ノード、`@segraph/core` ゼロ依存・完全決定性を維持）。時間演出（`time.reverse` 末尾無音自動トリム＆スウェル、`time.tapestop` 3 モード、`time.glitch` 決定的スライス破壊）、スペクトル＆周波数シフト（`spectral.vocoder` 唇放射補正付きマルチバンドボコーダー、`spectral.blur` STFT 凍結＆シマー、`pitch.freqshift` Olli Niemitalo 90度オールパス対ヒルベルト単側波帯シフター）、生物・気流物理（`phys.vocal` 6 キャラ発声・グロウル・動的フォルマント、`phys.pipe` 6 モデル導波管共鳴管）、モダン音源＆重低音（`osc.wavetable` 6 バンク×5 フレーム連続モーフィング、`distort.wavefold` 2x OS 折り返し歪み、`dyn.subgen` ÷2/÷4 位相追従モノラルサブ補強）、伸縮＆マスタリング（`grain.stretch` ピッチ独立グラニュラー伸縮・ループ対応、`dyn.multiband` 4 次 LR4 3 バンド独立コンプ＋高域エキサイター）。GUI エディタに `time` / `spectral` カテゴリ色・表示順を追加し、見本サンプル 6 種を追加し計 29 種へ拡充 |
| 2026-12-07 | 表現力強化 v3（汎用パラメータ変調＋全 5 テーマ一括拡充）：全ノードの動的数値パラメータへ上流ノード出力（波形／音圧エンベロープ、linear／exp オクターブ倍率）を接続できる汎用パラメータ変調（`{ "mod": "<nodeId>", ... }`、循環参照検知・`parts` 展開リライト・GUI エディタ破線アンバー変調ケーブル対応）を導入し、12 ノードを新設（計 67 ノード、`@segraph/core` ゼロ依存・完全決定性・既存 40 回帰基準 100% ビット一致を維持）。変調（`mod.cv` 7 波形・ループ周期同期）、3D 空間＆遮蔽（`space.binaural` 方位角/仰角/距離 ITD+頭部影+耳介フィルタ、`space.occlusion` 5 材質連続遮蔽）、アナログ＆4-OP FM（`distort.tape` 磁気飽和/ワウ＆フラッター/ドロップアウト/ヒス、`distort.cabinet` 6 実機スピーカー、`osc.fm4` 4 オペレータ 8 アルゴリズム＋OP4 自己帰還）、マイクロ物理（`phys.electric` アーク放電＋コロナスパーク、`phys.liquid` Minnaert 気泡 5 モデル、`phys.mech` 精密機構 5 モデル）、高度スペクトル（`pitch.resonator` 9 コード和音導波管、`spectral.match` ゼロ位相 LTAS トーンマッチング、`spectral.split` STFT HPSS アタック／持続分離）。見本サンプル 6 種を追加し計 35 種へ拡充 |
| 2026-12-07 | 表現力強化 v4（全 5 テーマ一括拡充）：ノート要素へ任意 `src`（1〜4）と `reverse`（bool）を後方互換で追加し、14 ノードを新設（計 81 ノード、`@segraph/core` ゼロ依存・完全決定性・既存 52 回帰基準 100% ビット一致を維持）。イベント＆MSEG（`seq.trigger` 任意 4 音源ポリフォニック演奏／逆再生サンプラー、`env.curve` 自由曲線 MSEG＆6 種ゲート／独立 CV 源）、生活・乗物・布物理（`phys.footstep` 歩容力学＋8 路面、`phys.motor` 6 回転体モデル＋ループ自動シームレス、`phys.cloth` 6 素材張力＆空気変位）、シネマティック空間（`space.shimmer` ピッチ帰還 Hadamard FDN シマーリバーブ、`space.multitap` 6 パターン最大 16 タップ、`space.early` 鏡像法 3D 初期反射 6 空間）、スペクトル融合＆アナログ／位相フィルタ（`spectral.morph` 5 方式 STFT ハイブリッド、`spectral.gate` 3 モード相対スペクトルゲート、`filter.ladder` 2x OS 非線形 4 段ラダー＆自己発振、`filter.disperser` 最大 48 段オールパス位相分散）、AAA ミックス（`distort.multiband` LR4 3 バンド独立歪み、`dyn.duckspectral` STFT 帯域別サイドチェインダッカー）。見本サンプル 6 種を追加し計 41 種へ拡充 |
| 2026-12-07 | 表現力強化 v5（写実フォーリー＆マイクロ物理革命）：人間の試聴フィードバック（「砂利道のリアル足音 3 連歩に生々しさが足りない」）を受け、`phys.footstep` の発音エンジンを大幅刷新（音程感の出る正弦波ヒールキック・少量正弦波粒を廃止し、無音程広帯域ソール／地面衝撃＋150〜450 粒のサブ ms マイクロ接触雪崩＋歩容 2 山せん断擦過＋遅れ跳ね小石、さらに 5 種 `shoe` ＆ 5 種 `action` を追加）。さらに 9 ノードを新設し計 90 ノード（`@segraph/core` ゼロ依存・完全決定性・`phys.footstep` 非依存の既存 64 回帰基準 100% ビット一致を維持）：マイクロ接触粒子連続床 `phys.granular`（8 材質・ループ自動シームレス）、亀裂破砕 `phys.fracture`（6 材質・予兆軋み→破断→破片バウンス）、実在収音マイク `space.mic`（6 モデル・近接効果・軸外減衰・プリアンプ飽和・空気感）、高密度 32 モード実体共鳴 `filter.body`（7 筐体・600Hz 以下同相 FFT 畳み込み）、大音圧空気衝撃波 `distort.air`（非対称 N 波・Burgers 急峻化・スルー制限・空気吸収）、軟組織／生体フォーリー `phys.organic`（6 モデル）、マクロ気象 `phys.weather`（6 モデル・ループ自動シームレス）、SMS 正弦／残差分離リシンセシス `spectral.resynth`（無音程ノイズのキレを保ったまま倍音ピッチ／フォルマント変形）、リアルタイム特徴量 CV 抽出 `mod.analyze`（`rms`/`centroid`/`flatness`/`onset`/`flux`）。`samples/foley-footstep-gravel.se.json` を完全再構築し、写実フォーリー見本 5 種を新設して計 46 種へ拡充 |
| 2026-12-07 | 表現力強化 v6（超写実フォーリー・脱電子音破砕・屋外＆気象物理）：人間の試聴フィードバック（砂利道 3 連歩への微細砂利雑音追加、木箱＆岩破砕の電子音排除、豪雨への水音＆風の重厚感追加）に基づき既存 5 ノードを抜本刷新（`phys.fracture` の木・岩・骨から純粋正弦波を完全排除し低 Q 広帯域クラック＆砂塵スライドへ、`filter.body` を疎な 32 正弦波から拡散マイクロモード構造フォルマント IR へ、`phys.footstep`/`phys.granular` へ細かい砂利グリット雑音層 `grit` を追加、`phys.weather` へ水溜り飛沫＆流し水 `puddle` と 28〜115Hz 重厚風圧バフェッティング `weight`＆周期ラップを追加）。さらに 5 ノードを新設し計 95 ノード（`@segraph/core` ゼロ依存・完全決定性・非依存の既存 67 回帰基準 100% ビット一致を維持）：燃焼物理 `phys.fire`（6 モデル・周期ラップ対流炎圧・ループ自動シームレス）、現実微細雑音 `noise.texture`（8 種・ループ自動シームレス）、音圧＆トランジェント連動ザラつき注入 `distort.grit`（5 モード）、硬質クラスター装備音 `phys.rattle`（6 材質・ループ対応）、屋外音響伝播 `space.outdoor`（6 地形・地面 1 次反射・ISO 9613 風空気吸収・遠景スラップ）。ご指摘 3 サンプルを再仕上げし、新写実見本 4 種（焚き火・重厚暴風・重装騎士歩行・木箱一撃破壊）を追加して計 50 種へ拡充 |
| 2026-12-07 | 表現力強化 v7（節目の 100 ノード達成：砂利『ザリッ！』噛み込み・4 層リアル雨・多層重厚風・遠景キャノピー・3 帯域彫刻）：人間の試聴フィードバック（砂利を踏んだ瞬間の『ザリッ！』感、地面で跳ね返り遠くで反響する雨の複雑さ、様々な風が重厚に重なる暴風）に基づき既存 3 ノードを抜本刷新（`phys.footstep`/`phys.granular` へ着地瞬間 0〜65ms の下降スウィープ石噛み込みアバランチ＆粗大 stick-slip ラチェット・800Hz〜4kHz 中域重心化を実装、`phys.weather` 雨モデルへ地面跳ね返り 2 次リバウンド飛沫 `splashback`・移動雨筋・6 タップ遠景反響雨幕 `farEcho` の 4 層構造を統合）。さらに 5 ノードを新設し計 **100 ノード**（`@segraph/core` ゼロ依存・完全決定性・非依存の既存 75 回帰基準 100% ビット一致を維持）：噛み込み踏み砕き物理 `phys.crunch`（6 材質）、非同期多層ステレオ重厚風エンジン `phys.wind`（6 環境・大気圧サブ＋左右移動 2 轟風＋非同期 4 声エオリアン渦鳴り＋高域シアー風・ループ自動シームレス）、近景ドライ保持・遠景拡散環境反響 `space.canopy`（6 環境・Hadamard 拡散 FDN・ループ対応）、動的スペクトル傾斜＆中域バイト `filter.tilt`、LR4 3 帯域独立トランジェント彫刻 `dyn.sculpt`（ループ対応）。ご指摘 3 サンプルを徹底再構築し、新写実見本 5 種（純粋複層雨・重層吹雪・凍雪 3 連歩・森の落ち葉 3 連歩・渓谷巨大岩塊破砕）を追加して計 **55 種**へ拡充 |
| 2026-12-07 | 表現力強化 v8（105 ノード・60 サンプル達成：剣戟＆実銃物理・マクロ連続水環境・非線形咆哮・物理建築ルーム・動的スペクトル共鳴サプレッサー）：5 ノードを新設し計 **105 ノード**（`@segraph/core` ゼロ依存・完全決定性・既存 85 回帰基準 100% ビット一致を維持）：刃と刃の接触点滑走ピッチ変化・2 次減衰非調和鋼モードうなり・空力エッジ風切り `phys.blade`（6 モデル）、超音速 N 波・銃口爆風・機関部金属リコイル・スラップ反射・真鍮空薬莢バウンド `phys.ballistic`（6 モデル）、静水圧サージ・多層砕波乱流・泡フィズ・24 声非同期 Minnaert 気泡コーラス `phys.water`（6 モデル・ループ自動シームレス）、壁材別 12 タップ 3D 鏡像初期反射＋平行壁フラッター＋距離減衰＋Hadamard FDN `space.room`（7 壁材・ループ自動シームレス）、STFT 局所基準による動的狭帯域共鳴サプレッサー `spectral.soothe`（3 モード・ループ終端循環参照シームレス）。さらに `phys.vocal` へ 100% 後方互換の非線形仮声帯周期倍化カオス分岐 `bifurcation`・濡れた喉粘膜ラトル `mucus`・巨大胸郭共鳴 `chest` を追加。`samples/foley-footstep-gravel` の靴底＋地盤 90〜380Hz 音域バランス調整と `samples/creature-monster-roar` 刷新に加え、新設ショーケース 5 種（剣戟激突＆鍔迫り合い・屋外ライフル＆空薬莢・コンクリート回廊銃声・海岸波＆引き波ループ・渓流せせらぎ＆滝ループ）を追加して計 **60 種**へ拡充 |
| 2026-12-07 | 表現力強化＆機能改善 v9（108 ノード・63 サンプル・CLI/GUI 生産性大幅強化）：人間の試聴フィードバック 3 点に基づき既存 2 ノードと 3 サンプルを抜本改善（`phys.blade` へ 0ms 広帯域鍛造鋼アンビル衝撃＋3 連微小チャター＋14 非調和ラフ対モード＆非線形ピッチベンドを導入し強いアタックと脱電子音化を実現、`phys.water` `ocean_surf` へ明示 4 幕フェーズと `backwash`（下降泡スウィープ＋18 粒湿潤小石引きずり）を追加し明瞭な引き波を表現、`samples/foley-footstep-gravel` の歩行テンポを自然な歩幅へ減速）。さらに 3 ノードを新設し計 **108 ノード**（`@segraph/core` ゼロ依存・完全決定性・非依存の既存 87 回帰基準 100% ビット一致を維持）：多段重力バウンド＆転がり瓦礫物理 `phys.debris`（6 素材）、群衆・酒場・歓声・拍手・行進・虫群・鳥羽ばたき `phys.crowd`（6 モデル・ループ自動シームレス）、6 軌跡バイノーラル 3D 移動パンナー `space.panner`（ITD＋頭部影＋空気吸収・ループ周期同期）。新ショーケース 3 種（遺跡崩落瓦礫・酒場喧騒ループ・周囲旋回虫群ループ）を追加し計 **63 種**へ拡充。機能改善として、SPEC 15 章の OS ネイティブ即試聴 `segraph play`（`afplay`/`paplay`/`aplay`/PowerShell、`--set`/`--node`/`--loop`/`--repeat`/`--variations`/`--ab`/`--dry-run`）、日本語・英語・カテゴリ・ループ対応絞り込み `segraph nodes --query/--category/--loop-only`、安全パラメータ探索＆採点＆単一 HTML 比較＆CST 最小差分適用 `segraph explore`、ノード別処理時間プロファイル `render --profile`、`node:worker_threads` ゼロ依存並列バッチ `render/score --jobs <N|auto>`、共通 CST 自動修復エンジン `autoFixGraphText`、および GUI エディタの 108 ノード検索＆`LOOP` フィルタ・リアルタイム品質スコアバッジ＆ワンクリック自動修復ボタンを実装 |
| 2026-12-08 | 表現力強化＆機能改善 v10（113 ノード・68 サンプル・参照 WAV 自動化・Unity/Unreal 連携＆並列ビルド・GUI Explore/プロファイル/差分）：5 ノードを新設し計 **113 ノード**（`@segraph/core` ゼロ依存・完全決定性・既存 93 回帰基準 100% ビット一致を維持）：Helmholtz スティックスリップ擦弦＆ホラー水琴＆張力ワイヤー `phys.bowed`（6 モデル・ループ対応）、音速ノズル噴流＆バルブ開放＆油圧サーボ `phys.pneumatic`（6 モデル・ループ対応）、二声管シリンクス小鳥・猛禽・コオロギ・蝉・蛙・フクロウ自然生態 `phys.fauna`（6 モデル・全モデル自動シームレスループ）、4 入力等パワー／線形／3 帯域時間差／2D XY 動的モーフィングミキサー `mix.morph`、4 段分散オールパス＋8ch Hadamard FDN スタジオ鋼板・金箔・スプリング・80s ゲート残響 `space.plate`（4 モデル・ループ対応）。新ショーケース 5 種（ホラー水琴スティング・巨大ロボ油圧＆エアロック・朝の森＆小鳥ループ・静風→暴風モーフィング嵐ループ・シネマティック鋼板プレート打撃）を追加し計 **68 種**へ拡充。機能改善として、参照 WAV の音響特徴距離による類似サンプル逆引き＆`--strict` 通過スターターグラフ自動生成 `segraph analyze --suggest --init`、Unity 向け（`--format unity --codegen cs`：`SeGraphAudioBank.asset.json`＋`SeCatalog.cs`）および Unreal DataTable CSV（`--format unreal`：`segraph-unreal-datatable.csv`）書き出し、`segraph build --jobs <N|auto>` 並列ワーカービルド、純 TS 共有探索エンジン `exploreGraphParams`、および GUI エディタの内蔵 Explore パネル・WAV 即保存ボタン・Graph ノード別負荷ヒートマップ表示・A/B 音響差分デルタ表示を実装 |
| 2026-12-09 | 表現力＆診断＆バリアント運用改善（Wave 19・計 137 ノード）：`ice-crack.se.json` 反復制作フィードバックに基づき 8 項目を一括実装（`@segraph/core` ゼロ依存・完全決定性・既存 121 回帰基準 100% ビット一致を維持）。① Kirchhoff-Love 広帯域曲げ波分散フィルタ `filter.dispersion`（`ice_sheet`/`metal_plate`/`spring`/`glass_pane`、$\tau_g(\omega) \propto 1/\sqrt{\omega}$、モノラル位相保証・板端反射・`examples/filter-dispersion.se.json` 追加）を新設、② `phys.fracture` にステージ分離 `stage`（`all`/`pre`/`rupture`/`debris`/`dust`）・個別ゲイン（`preGain`/`ruptureGain`/`debrisGain`/`dustGain`）・主破断曲げ波分散 `dispersion` を追加、かつ `phys.friction` に断続結晶滑り `mode: "stick_slip"`・`intermittency`・`tension` を追加、③ `phys.debris` に `dust`・尺非依存 `spanSec`・`ampDecay`、および `phys.modal` に無音程衝突比 `tonality`・高次減衰勾配 `dampingSlope` を追加、④ トップレベル計算変数 `vars`（トポロジカル評価・循環 `E_CYCLE`・未使用 `W_UNUSED_VAR`）と `seq.trigger` / `keys` 時刻への `$var` 式対応、⑤ `variants.<name>.audio.duration` による尺上書き、⑥ Audio Sheet の密集マーカー 11 段＋暗色ピル＋リーダー線重なり回避＆ヘッダー長名自動配置と `--zoom <start:end>` トランジェント拡大シート（`*.zoom.sheet.png` / `*.zoom.layers.sheet.png`、区間適応短窓 STFT）、⑦ 音響診断指標（`tailResurgenceDb`, `tonalSpikeHz`, `tonalSpikeRepeatCount`, `tonalSpikeProminenceDb`）と警告 `W_TAIL_RESURGENCE` / `W_TONAL_REPEAT`＋`score` 減点・提案、⑧ `render` / `preview` / `score` / `audit` / `build` 全体での `--all-variants`（デフォルト含む）および `--variant` 一貫対応を実装 |
| 2026-12-09 | ワークフロー＆診断・表現仕上げ（Wave 20）：新機能フル活用フィードバック 6 項目を一括実装（既存 122 回帰基準 100% ビット一致を維持）。① `validateText` で `variants` 全件の解決値（params＋`audio.duration`）を自動検証し `validate` / `render --strict` / `audit --strict` を完全一致化、さらに `audit` のテキスト・JSON 両方へ警告の `path`・`message`・`hint`（`warningDetails`）を出力、② `segraph play`（`--variant`/`--all-variants`）と `segraph diff`（`--variant`/`--before-variant`/`--after-variant`・1 ファイル 2 バリアント比較対応）を拡張し、全バリアントを同一時間軸で WAVE + 対数 SPEC + LTAS + スコア縦並び比較する新コマンド `segraph compare`（`--zoom` 対応）を追加、③ テール再膨張・孤立ピーク反復の発生時刻（`tailResurgenceTimeMs` / `tonalSpikeTimesMs`、`@495ms` 等）をサマリー表示＆`score` ソフト減点へ連動、④ `phys.fracture` Stage 3 へ尺非依存 `spanSec` / `ampDecay` を追加、⑤ `mix.layers` を最大 16 層へ拡張＋`render --layers <busNodeId>` でネストサブバス単体の Layers Sheet 出力に対応、⑥ Audio Sheet WAVE マーカーを X/Y 2D 矩形衝突判定＋左右逃がし配置へ刷新し、`filter.dispersion` へモノラル和保存型の亀裂移動パン `panSweep`（-1 左→右 / +1 右→左）を追加 |
| 2026-12-09 | 自己改善トリアージ由来の診断・CLI・最適化強化（Wave 21・既存 122 回帰基準 100% ビット一致を維持）：① `evaluateAudioScore` の `tonalSpike` 盲点を修正（アクティブスライス有音程比 `pitchedSliceRatio` に基づき `flatness < 0.12` や `loop: true` 内の非調性フォーリー狭帯域スパイク反復も捕捉、純音メロディ／チャイムは誤減点回避、序盤 `< 40%` の離散バウンス誤減点を解消）、② `segraph audit --max-variant-lufs-diff <dB>`・`variantLufsSpread` 診断および `segraph compare` ヘッダー／出力へのクロスバリアント LUFS 乖離警告（`W_VARIANT_LUFS_SPREAD`）を追加し、比較シートで `RESURGE`（連続再膨張）と `BOUNCE`（離散バウンス）を区別表示、③ `segraph compare --loop` を追加し生 WAV 比較時のループ解析誤判定を解消、④ 決定的 DSP レンダラへ非アクティブ分岐（`env.curve` 定数 `level=0`/`floor=0`・`mix.morph` 端点 `pos=0/1`・非ループ `offset >= duration`・`disabled` 不要枝）の 100% ビット一致ゼロコスト短絡最適化を導入、⑤ `render --all-variants` の経過時間を単体バリアント単位へ修正・`render --node` への `.stats.json` 出力追加・`W_RANGE` 微小値の丸め矛盾表示を解消 |
| 2026-12-11 | 自己改善ループ（RPG 剣戟ドッグフーディング＋3 題材横断トリアージ）由来の DSP 信頼性・診断強化（Wave 22・既存 122 回帰基準 100% ビット一致を維持）：① `dyn.limiter` へ 4x オーバーサンプリング True Peak 制限オプション `truePeak: bool`（既定 `false`、`computeTruePeakEnvelope` 共有）を追加し高域金属・破砕・調理トランジェントの ISP 超過（`W_CLIPPING`）を解消、② `phys.blade` の `intensity === 0` 待機区間での初期ショック／火花誤発火を完全抑制、③ `distort.shaper` の無音立ち上がり入力時における非対称 DC ステップ起動クリックを `DcBlocker.prime()` で解消、④ `spectral.soothe` 先頭 Hann 窓立ち上がり区間の STFT 逆方向プリリンギング過増幅（`1/win^2` 孤立プレクリック）を抑止、⑤ `render --layers` の既定対象を接続入力数最多の `mix.layers` へ改善し並列空間バス追加時の主ミキサー隠蔽を解消、⑥ 自己改善ハーネスのブラインド A/B 比較シートへ全共有バリアント別 `ab-compare-<variant>.png` を追加、`samples/combat-sword-clash-parry.se.json` の `edge` ソフト範囲警告を解消、`skills/segraph/SKILL.md` へ剣戟・鍛造鋼リング・ジャストパリィ定石を追記 |
| 2026-12-26 | 実戦 Web ゲーム組み込み（Vite + React + TypeScript / macOS Safari）フィードバック 6 項目への一括対策（Wave 23・既存 122 回帰基準 100% ビット一致を維持）：① `--codegen ts` 生成 `SePlayer` を刷新（`Audio.canPlayType('audio/ogg; codecs="vorbis"')` 判定＋`config.codec` 記述順尊重＋`decodeAudioData` 失敗時の同バリエーション別コーデック自動フォールバック、さらに `destination?: AudioNode`・`getMasterGain`/`getCategoryGain`・マスター／カテゴリ別音量＆ミュート・`inFlight` 重複排除・`minIntervalMs` 連打スロットリング・`maxPolyphony` ポリフォニー上限・Safari `interrupted` 復帰＆`AudioContext` 例外ガード・`erasableSyntaxOnly` 準拠を標準装備）、② `segraph audit <segraph.config.json>` が `inputs[].category`・`inputs[].variants`・`variations`・`loudness` 正規化後の実出力 LUFS・`codec` 準拠ファイルサイズ予算を忠実に反映（`--no-normalize` で生値確認可）、③ アセット出力先とコード生成先を分離する `codegenOut`（`segraph.config.json`）および `--codegen-out`（`build` / `render` / `pack`、言語拡張子不整合検出付き）を追加、④ `segraph build` へ一時ステージングによるアトミック書き込み（エラー・予算超過時は既存生成物を無傷保持）および前回マニフェスト基準の安全な孤児ファイル自動掃除（既定有効・`--no-prune` / `"prune": false` で無効化可、パストラバーサル＆シンボリックリンク遮断）を追加、⑤ 空間系 9 ノード（`space.early` / `space.room` / `space.convolve` / `space.plate` / `space.canopy` / `space.outdoor` / `space.mic` / `space.occlusion` / `space.diffuser`）へ統一プリセット別名 `aliases`（`"preset"` 等、重複指定時は `E_STRUCTURE`、CST/GUI/`swapNodeType`/検索追従）を導入、⑥ 出力到達 `seq.notes` 主体の調性 SE・ファンファーレにおける狭帯域ピークを `持続音程` として非調性 `孤立ピーク反復` と区別表示 |
| 2026-12-27 | カードゲームシミュレーター向け物理モデル＆標準 SE ライブラリ（Wave 24・計 **139 ノード**・**110 サンプル**・既存 122 回帰基準 100% ビット一致を維持）：① カード＆山札フォーリー専用物理ノード **`phys.card`**（9 アクション：`slide` / `flip` / `place` / `riffle` / `bridge` / `fan` / `overhand` / `tap_stack` / `flick`、4 スリーブ材質：`paper` / `matte` / `gloss` / `rigid`、4 盤面：`playmat` / `felt` / `wood` / `glass`、`spanSec`、速度積分 S 字リフル＆後半加速ブリッジ、2 段反転スナップ＋下降曲げ戻り振動、角→面エアスラップ、1 打目→2 打目揃え進化 `tap_stack`、全 SR 高精度トリガー、`force=0` 厳密無音、等パワー非相関ステレオ、`loop: true` 連続スライドのシームレス円環＆単発アクション周期反復・第 3 周期変調追従）を新設、② ブースターパック＆フィルム包装専用物理ノード **`phys.foil`**（4 アクション：`tear` / `peel` / `crinkle` / `pop_open`、4 材質：`mylar_foil` / `cellophane` / `kraft_paper` / `wax_pack`、`spanSec`、圧着シールギザ準周期裂断バースト、袋全体たわみ共鳴、Kramer-Lobkovsky パレートべき乗則座屈クラスタ、L/R 完全独立 SVF、ガード区間均等層化円環ループ＆第 3 周期変調追従、`pop_open` 周期反復対応）を新設、③ 基準例 2 種（`examples/phys-card.se.json` / `examples/phys-foil.se.json`＋回帰基準ハッシュ）およびカードゲーム実践サンプル 14 種（`samples/card-*.se.json`：ドロー・めくり＆レア／SSR 公開・盤面配置＆エース叩きつけ・木製卓紙カード配置・指弾き捨て・手札扇展開＆ホバー・山札 2 段揃え・連続スライドドラッグ・リフル＆ブリッジ・オーバーハンド・パック開封引き裂き・セロハン剥離・パッククシャ音・スワイプ連動開封ループ）を追加 |
| 2026-12-27 | Wave 24.1 実録 CC0 比較ベース音響チューニング（既存 122 回帰基準 100% ビット一致維持、`phys-card` / `phys-foil` のみ更新）：① `phys.card` に 7.4〜11.8kHz 紙繊維・スリーブ微細エア帯域（`bpAir` / `airSrFade`）を追加し LPF 上限を開放、連続摩擦ベッドを間引いてワンショットの動的コントラスト（P90-P10）を実録水準へ引き上げ、② `phys.foil` に 8.6〜14.4kHz 薄膜針状スパークル（`bpSparkle` / `airSrFade`）を追加・ワンショット床ノイズを低減し、`tear` ループの継ぎ目保護と出力ソフトクリップ天井（0.82・`<44.1kHz` 用 `srCeiling` 保護）により多シード検証（48/32/22.05kHz）で単体 True Peak 超過（`W_CLIPPING`）とループ継ぎ目警告をゼロ化、③ カード系高トランジェントサンプル＆ `examples/phys-foil.se.json` に `truePeak: true` を整備し、帯域傾斜・LUFS を実録フォーリーに整合 |
| 2027-01-02 | 商業納品基準・ミドルウェア差分同期＆サウンドファミリー基盤（Wave 25・`@segraph/core` ゼロ依存・完全決定性・既存 122 回帰基準 100% ビット一致を維持）：① 商業納品標準（`output.wav` の 32-bit IEEE Float `"32f"`＋決定的 TPDF ディザ `dither: "none" \| "tpdf"`、BWF `bext` v2・UCS/SEGRAPH `iXML`・`smpl` ループ・`cue `/`LIST/adtl/labl` マーカー埋め込み＆ `inspectWavChunks` 検証、UCS v8 命名 `--ucs`、時間軸完全同期ステム書き出し `--stems [busId]` と厳密プリマスター和判定 `preMasterSumExact`）、② 試聴専用 Soft-Proof 分離（ノード単位 `monitorOnly: true` は書き出し `--dry` / `build` / `sync` / Export Studio で自動バイパス、`--soft-proof <preset\|downstream-context.json>` による下流バス模擬、`toggleNodeMonitorOnly` CST 操作）、③ 所有権宣言型 Wwise/FMOD 3-Way 差分同期 `segraph sync`（`--format wwise\|fmod`、`segraph` / `middleware` / `shared` フィールド所有権、`.wwu` / FMOD XML 読み取り専用スキャンによるイベント逆参照・削除前孤児保護 `orphan_referenced`・共有項目コンフリクト検出・下流バス文脈 `downstream-context.json` 自動抽出）、④ サウンドファミリー基盤（外部ハッシュピン留め `parts` `{ from, part, sha256, contract }`＋`E_PART_HASH`＋循環検出、`segraph part flatten\|lock\|extract`、共有パーツ境界の音響契約 `contract` 評価＆責任切り分け `part_contract_violation` / `composition_failure`、直交スロット合成 `*.family.json` と `segraph family validate\|matrix\|materialize\|impact\|table`、純 TS 2D 弁別マトリクスシート PNG＋単一 HTML 試聴盤＋横断 CST 相対編集、GUI エディタの Family Studio / Soft-Proof バッジ / 商業納品 Export Studio、`examples/family-combat/` ショーケース）を実装 |
| 2027-01-02 | 商業 SE 表現力強化スイート（Wave 26・計 **146 ノード**・`@segraph/core` ゼロ依存 ES2023・完全決定性・既存 124 回帰基準 100% ビット一致を維持）：① **状態継続・励振／共有共鳴体分離エンジン**（`seq.exciter` Hertz 接触時間則・安定 ID・カスケード発火・ヒーロー/背景 LOD・`StereoBuffer.events` 共有、`phys.object` 連続位相共有共鳴体・打点選択的物理制振・平衡摩耗・`customModes` モード表）、② **段階的実録ハイブリッド分解＆マスキング適応移植**（24 バンド完全再構成 ERB フィルタバンク＋Schroeder マスキング `erb.ts`、`segraph decompose` Level 1/2/3 分解・因果 Tikhonov 逆畳み込み・往復表面 DTW `--strokes`・要素交換ブラインド診断 `--swap-check`・スターター生成 `--init`、ERB マスキング駆動選択脱骨＆生アタック保護移植 `spectral.graft`）、③ **非定常・多スケール変調テクスチャ統計合成＆キャリア転写**（STFT 領域 24 バンド ERB 包絡統計射影＋安全コレスキー＋共有シード連続 `morph(t)`＋10 種 DNA プリセット `spectral.texture`、`segraph analyze --texture` による DNA JSON 抽出）、④ **振動モード別動的音響放射＆3 層バンドリミテッド表面逆設計**（位相補償 4 帯域 LR4＋`monoSafeHz` 以上限定 ITD＋回転表裏反転 `space.radiation`、コサイン漸減オクターブ粗さ・サブサンプル複数歯交差・ヒステリシス摩耗ディフェクト `phys.surface`、4 モードリズム逆設計 `segraph surface invert`＋CST 適用 `setSurfaceFromInversion`）、⑤ **演出意図の反実仮想プローブ×ゲーム動作連携**（`direction.probes` / `orthogonality` と `RenderOptions.silencedNodes`・定数メモリ `onNodeBuffer` ERB コントラスト計測・線形ゲイン整合 A/B 試聴 `segraph probe`、ゼロ依存 glTF 2.0 `.glb`/`.gltf`/`.motion.json` ワールド階層パーサ `motion.ts`＋`E_MOTION_FILE`/`E_MOTION_HASH`＋`mod.motion`＋Audio Sheet 動作同期レーン拡張、GUI エディタ「表現ラボ」モーダル＋`/api/probe`・`/api/surface-invert`、`examples/expressive-combat-suite/` ショーケースおよび 7 新規基準例＋回帰基準ハッシュ）を実装 |
