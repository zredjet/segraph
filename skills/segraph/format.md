# segraph 形式と CLI リファレンス

## グラフファイル（`*.se.json`）

JSON（コメント不可・重複キー禁止・末尾カンマ禁止）。トップレベルキーは `version`, `description`（任意）, `audio`, `params`（任意）, `vars`（任意）, `parts`（任意）, `variants`（任意）, `nodes`, `layout`（任意）。

```json
{
  "version": 1,
  "description": "1 行の説明",
  "audio": { "duration": 0.5, "sampleRate": 48000, "channels": 2, "loop": false },
  "params": {
    "pitch": { "type": "number", "value": 880, "min": 220, "max": 2200, "unit": "Hz", "label": "音程" },
    "seed":  { "type": "int",    "value": 1,   "min": 0,   "max": 999,                 "label": "個体差" }
  },
  "nodes": {
    "src":   { "type": "phys.modal", "material": "metal", "freq": "$pitch", "seed": "$seed" },
    "limit": { "type": "dyn.limiter", "in": "src", "ceiling": -1.0, "fadeOut": 0.03 },
    "out":   { "type": "output.wav", "in": "limit", "bitDepth": "16" }
  }
}
```

### 値の書き方（時刻はすべて秒 `s`）

- **定数参照・計算変数 `vars`**: `"$pitch"` やトップレベル `vars`（例: `"vars": { "breakAt": "clamp($stress * 0.21, 0, 0.35)", "crack1": "$breakAt * 0.4" }`）を任意の数値・時刻・`int` 式から参照可能（他 `vars` 参照可・循環不可 `E_CYCLE`・未使用は `W_UNUSED_VAR`）。`int` 型でも定数式可（例: `"$seed + 1"`, `"round($count * 0.5)"`）。
- **tween**:
  `{ "from": 180, "to": 45, "start": 0, "end": 0.08, "ease": "outExpo", "curve": "exp" }`
  （周波数パラメータは既定 `curve: "exp"`。0 以下をまたぐ場合は `"curve": "linear"` を指定。`start`/`end` には `$var` 定数式可）
- **keys**:
  `{ "keys": [[0, 320, "outExpo"], ["$breakAt", 3800, "inOutQuad"], ["$breakAt + 0.18", 240]], "curve": "exp" }`
  （各キー時刻・値ともに `$param` / `$var` 定数式可）
- **mod（汎用パラメータ変調・すべての動的 `number` パラメータで使用可）**:
  `{ "mod": "cv", "base": 600, "amount": 400, "curve": "linear", "min": 100, "max": 4000 }`
  - `mod`: 変調元となる上流ノード ID（`mod.cv`・`mod.analyze`・`env.curve` や任意の音声・物理ノード。循環参照は `E_CYCLE`、`parts` 展開時は内部 ID を自動リライト）。
  - `source`: `"wave"`（既定：波形を直接利用、`mod.cv` 向け）または `"env"`（音圧エンベロープ追従、`attack` / `release` / `gain` 指定可）。
  - `curve`: `"linear"`（既定：`base + sig * amount`）または `"exp"`（オクターブ倍率：`base * 2^(sig * amount)`、周波数や比率の変調向け）。
  - `base`, `amount`, `min`, `max` には `$param` 参照・定数式も書ける。
- **ease（14 種）**:
  `linear`, `inQuad`, `outQuad`, `inOutQuad`, `inCubic`, `outCubic`, `inOutCubic`, `inExpo`, `outExpo`, `inBack`, `outBack`, `outElastic`, `outBounce`, `step`
- **式（数値・音程・音量式）**:
  - 定数: `PI`, `TAU`, `duration`, `sampleRate`
  - 時間変数（動○パラメータのみ）: `s`（秒）, `t`（0〜1 正規化）
  - 演算子: `+`, `-`, `*`, `/`（べき乗は `^` ではなく `pow(x, y)`）
  - 関数: `min`, `max`, `clamp`, `mix`, `remap`, `abs`, `sign`, `floor`, `ceil`, `round`, `fract`, `mod`, `pingpong`, `sqrt`, `pow`, `exp`, `log`, `sin`, `cos`, `step`, `smoothstep`, `hash`, `semi(hz, st)`, `cents(hz, c)`, `midi(n)`, `note('E6')`, `db(val)`, `ms(val)`
- **`seq.notes` / `seq.trigger` のノート要素・表現オプション**:
  `{ "at": 0, "freq": "note('B5')", "dur": 0.07, "gain": -2, "release": 0.025, "pan": -0.15, "src": 1, "reverse": false }`
  （`gain`, `release`, `pan`, `src`(1〜4), `reverse`(bool) は任意。`seq.notes` は `wave: "fm_bell"`・`fmIndex`・`fmRatio`・`vibratoRate`・`vibratoDepth`・`glide` に対応し、`seq.trigger` は任意の上流ノード最大 4 系統を `freq / rootFreq` 倍速でポリフォニック演奏・逆再生できる）
- **`grain.scatter` の複数素材プール**:
  `in` に加えて `in2`, `in3`, `in4`（いずれも任意）を繋ぐと、各グレインごとに決定的ハッシュで素材を切り替えて散乱させる。
- **`audio.load` の `file`**:
  グラフファイルからの相対 `.wav` パス（`/` 始まり・`\`・URL は不可）。CLI の `--audio <wav|dir>` で差し替え可能。

### サブグラフ部品化（`parts`）・外部ハッシュピン留め・音響契約・`monitorOnly`

ファイル内または外部ファイル（例: `skills/segraph/parts/common.se.json` / `parts/weapons.se.json`）から再利用サブグラフを `parts.<name>` に定義し、`nodes` 側から `"type": "part.<name>"` で何度でも呼び出せる（循環参照は `E_CYCLE`、部品内 `output.*` は不可）。

- **外部ハッシュピン留め参照**: `{ "from": "../parts/weapons.se.json", "part": "ironSwordExciter", "sha256": "<prefix>", "contract": { ... } }` と書くと、コンパイル時に参照先の正規化 JSON SHA-256 を検証し（不一致は `E_PART_HASH`）、任意の `contract`（`peakDb` / `lufs` / `centroidHz` / `maxDurationMs` / `maxMonoLossDb` / `bands`）で共有パーツ境界の音響品質契約を検査する。
- **試聴専用 Soft-Proof ノード（`monitorOnly`）**: 任意のノードへ `"monitorOnly": true` を指定すると、通常試聴では動作しつつ、書き出しモード（`render --dry` / `build` / `sync` / GUI Export Studio）では自動バイパスされる。

```json
"parts": {
  "warmSpace": {
    "label": "透明空間仕上げ",
    "inputs": ["in"],
    "params": { "wet": { "type": "number", "value": 0.22, "min": 0, "max": 0.6 } },
    "nodes": {
      "rv": { "type": "space.reverb", "in": "in", "decay": 0.36, "mix": "$wet", "seed": "$seed" }
    },
    "out": "rv"
  },
  "weapon": {
    "from": "../parts/weapons.se.json",
    "part": "ironSwordExciter",
    "sha256": "a1b2c3d4e5f6"
  }
},
"nodes": {
  "finish": { "type": "part.warmSpace", "in": "mix", "wet": 0.25, "monitorOnly": true }
}
```

### 名前付きバリエーション（`variants`）と圧縮出力ノード

トップレベルに `"variants": { "small": { "audio": { "duration": 0.55 }, "pitch": 1240 }, "heavy": { "audio": { "duration": 1.6 }, "pitch": 380 } }` を書くと、`--variant small` や `--all-variants`（デフォルト設定を含む全バリアント一括展開）を `render` / `preview` / `score` / `audit` の全コマンドで一貫利用でき、バリアントごとの尺（`audio.duration`）上書きも自動反映される。
出力ノードは `output.wav`・`output.ogg`・`output.mp3` を同一の `in` に対して併用できる（種別ごとの重複は不可）。

### 境界安全ルール（`W_PARAM_RANGE`）

検証時はすべての `params` を `min` / `max` の端へ振っても `E_RANGE` が出ないか自動チェックする。
乗算や `semi()` で上限・下限を超える可能性がある式は `clamp(..., minSafe, maxSafe)` で包むこと。

---

## CLI コマンド一覧

```sh
# ひな形作成（テンプレート: se / ui / loop / foley、または既存グラフ複製）
segraph new hit.se.json --template se
segraph new my-slash.se.json --from skills/segraph/recipes/recipe-slash.se.json

# ノード一覧・検索・詳細確認（全 146 種）
segraph nodes [--query <keyword>] [--category <cat>] [--loop-only] [--json]
segraph nodes seq.exciter phys.object spectral.graft spectral.texture space.radiation phys.surface mod.motion

# 構文・型・範囲・WAV 存在・全 variants 解決値の高速検証
segraph validate hit.se.json [--variant <name>] [--strict] [--json]

# レンダリング（WAV + Audio Sheet PNG + stats.json、--layers [busId] でサブバス可視化、--zoom でアタック拡大、--all-variants でデフォルト＋全バリアント一括）
segraph render hit.se.json [--out <dir>] [--layers [busId]] [--zoom 0:0.25] [--all-variants] [--profile] [--strict]
segraph render samples/ --strict --jobs auto
segraph render hit.se.json --node bladeModal           # 途中ノード単体を診断
segraph render hit.se.json --set pitch=600 --set seed=2 # params 一時変更テスト

# OS ネイティブ即時試聴（--variant / --all-variants 連続試聴対応）
segraph play hit.se.json [--variant <name>] [--all-variants] [--set k=v] [--node <id>] [--loop] [--repeat 3] [--variations 3] [--ab before.wav] [--dry-run]

# 全バリアント／複数 SE の 1 枚縦並び比較シート（WAVE + SPEC + LTAS + Score、--zoom 対応）
segraph compare hit.se.json --all-variants [--loop] [--zoom 0:0.25] [--out out/compare] [--json]

# 安全な params 範囲内での自動探索・採点・比較 HTML・CST 適用
segraph explore hit.se.json [--count 6] [--seed 1] [--out out/explore] [--apply 1] [--json]

# 既存 WAV の単体・フォルダ一括加工（audio.load の差し替え＋尺自動調整）
segraph render presets/foley-radio.se.json --audio voice.wav --tail 0.3 --out out/radio
segraph render presets/foley-cave.se.json --audio ./raw_wavs --tail 0.6 --out out/cave-batch

# 参照 WAV の解析・類似サンプル逆引き・スターター自動生成・24 ERB テクスチャ統計 DNA 抽出
segraph analyze ref.wav [--out out/analyze] [--suggest] [--init starter.se.json] [--texture] [--jobs auto] [--no-cache] [--json]

# 実録フォーリーの段階分解（Level 1/2/3）・往復表面 DTW・要素交換ブラインド診断（Wave 26）
segraph decompose take1.wav [take2.wav ...] [--ref-tap tap.wav] [--init out/hybrid.se.json] [--out out/decomp] [--json]
segraph decompose scrape.wav --strokes [--length-mm 300] [--speed-prior constant|energy_proportional] [--json]
segraph decompose real.wav --swap-check my-se.se.json [--out out/swap] [--json]

# 目標リズム時刻列からの 3 層表面・走査軌跡逆設計（Wave 26）
segraph surface invert --times 0,180,310,400,460 [--mode uniform_teeth_accel|worn_teeth_const|stalling_resistance|missing_tooth] [--length-mm 200] [--init out/surf.se.json] [--json]

# 演出意図の反実仮想プローブ＆パラメータ直交性検査（Wave 26）
segraph probe my-se.se.json [--variant <name>] [--probe <id>] [--export-ab out/ab] [--strict] [--json]

# 修正前後の差分比較（指標デルタ＋差分スペクトログラム PNG、--variant / 同一グラフ 2 バリアント比較対応）
segraph diff before.wav after.se.json [--variant <name>] --out out/diff [--json]
segraph diff hit.se.json --variant thin_snap --variant glacier_split --out out/diff

# 部品サブグラフ（parts）の一覧・取り込み・展開・ハッシュ更新・共通候補抽出
segraph part list skills/segraph/parts/common.se.json [--json]
segraph part import hit.se.json skills/segraph/parts/common.se.json warmSpace [--as mySpace] [--force]
segraph part flatten hit.se.json [--out out/hit-flat.se.json]
segraph part lock hit.se.json [--apply] [--json]
segraph part extract examples/family-combat/ [--min-nodes 2] [--json]

# 商業納品 WAV（32f / TPDF ディザ / BWF+iXML+smpl+cue / UCS / 同期ステム / Soft-Proof）と Wwise/FMOD 差分同期
segraph render hit.se.json --dry --bit-depth 32f --dither tpdf --metadata --ucs --creator SEGR --stems --strict
segraph render hit.se.json --soft-proof combat_bus --out out/proof
segraph render hit.se.json --export --format wwise --out out/wwise
segraph render hit.se.json --export --format fmod --out out/fmod
segraph sync segraph.config.json --target wwise|fmod --project <mwDir> [--out out/sync] [--audio-target <dir>] [--apply] [--resolve-conflicts segraph|middleware] [--dry-run] [--json]

# サウンドファミリー基盤（*.family.json の検証・2D 弁別マトリクス PNG/HTML・個別生成・影響分析・横断 CST パラメータ編集）
segraph family validate combat-impacts.family.json [--json]
segraph family matrix combat-impacts.family.json [--out out/family] [--strict] [--json]
segraph family materialize combat-impacts.family.json --out out/cells [--flatten]
segraph family impact combat-impacts.family.json --part weapons.se.json:ironSwordExciter [--json]
segraph family table examples/family-combat/archetypes/ --set masterGain=+1.5 [--apply] [--json]

# ローカル GUI エディタ起動（127.0.0.1 限定・CST 最小差分・SSE ライブ同期）
segraph editor examples/recipe-explosion.se.json [--port 5180] [--no-open]
segraph editor examples/

# バリエーション量産・LUFS 正規化・エンジン書き出し（Godot/Web/Howler/Unity/Unreal）・型付きカタログ生成（ts/gd/cs）
segraph render hit.se.json --variations 4 --normalize -14 --codec ogg --export --format unity --codegen cs --out game/audio [--codegen-out src/audio/SeCatalog.cs]
segraph render samples/ --export --format unreal --codec wav --out game/audio

# Audio Sprite 統合書き出し（Howler.js 互換 .sprite.json）
segraph pack samples/ --out out/sprite --name se-sprite --codec all --gap 50 --normalize -15 [--codegen ts --codegen-out src/audio/seCatalog.ts]

# プロジェクト一括ビルド（カテゴリ別 LUFS 統一・キャッシュ・並列 --jobs・予算ガード・孤児自動掃除・codegenOut 分離・--watch）
segraph build [segraph.config.json] [--no-cache] [--prune|--no-prune] [--codegen-out <path>] [--jobs auto] [--watch] [--strict]

# 定量スコア（並列可）・一括監査（config の category / loudness 正規化後 LUFS / codec 予算を反映）・CST 自動修復・単一 HTML サウンドボード
segraph score samples/ [--all-variants] [--variant <name>] [--min-score 80] [--jobs auto] [--json]
segraph audit segraph.config.json [--all-variants] [--variant <name>] [--min-score 75] [--max-variant-lufs-diff 3.0] [--no-normalize] [--strict] [--json]
segraph fix my-se.se.json [--dry-run] [--json]
segraph preview hit.se.json --all-variants --out out/soundboard.html [--fx slash.fx.json]
```
