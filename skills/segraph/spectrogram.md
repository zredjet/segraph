# Audio Sheet・スペクトログラム読解と警告対処ガイド

音を聴かずに品質を判断するため、`render` が出す **Audio Sheet PNG**・**Layers Sheet PNG**・**統計テーブル**・**Diff Sheet PNG** を次の観点で読む。

---

## 1. Audio Sheet PNG（`*.sheet.png`）の読み方

| パネル | チェックポイント | 良い兆候／悪い兆候 |
|---|---|---|
| **WAVE（上段）** | L（シアン）・R（紫）の波形と RMS（琥珀）包絡線 | **良い**: 打撃・爆発は 0ms で鋭く立ち上がり自然な減衰曲線を描く。スイング系はシアン→紫へ色が切り替わる。<br>**悪い**: 長時間 `0dB` 付近に四角く張り付いている（リミッター潰れ）／後半半分以上が完全に平ら（尺が長過ぎる）。 |
| **SPEC（中段）** | 対数スペクトログラム（30Hz〜16kHz）＋重心線（水色破線） | **良い**: 斬撃は重心線が「上昇→下降」のアーチ＋斜めに落ちる金属倍音線を描く。爆発は 0ms の全帯域閃光→重心が 4k→400Hz へ暗転＋高域に縦の破片スパイク。コインは水平の明確な音程線（1 音目→2 音目へ階段上昇）。<br>**悪い**: 全区間で同じ横線 1 本だけ（機械的・鉄パイプ感）／高域が真っ暗（こもり）。 |
| **BANDS（下段）** | Sub〜Air の 6 帯域エネルギー時間推移 | 各帯域がどの時刻に鳴り、いつ消えているかを読む。高域が先に消え低域が残ると自然な距離減衰に聴こえる。 |
| **BAND BALANCE (LTAS)** | 6 帯域の全体エネルギー比率 | 爆発は Sub/Bass/LowMid/Mid に広く分散＋Pres が数〜十数%。斬撃は Mid/Pres 主体＋Bass/Air 適量。コインは Mid/Pres 主体で Sub/Bass 0%。 |
| **PLAYBACK RESILIENCE** | Stereo / Mono / Phone (300–3.4kHz) の RMS 比較 | `MonoLoss > 2.0dB` はステレオ位相打ち消し（`noise.color` を `stereo: false` にするか `space.width` の `monoBelow` を上げる）。`PhoneLoss > 8〜10dB` はスマホで消える（中域倍音や `distort.drive` を追加する）。 |

---

## 2. トランジェント拡大シート（`--zoom <start:end>`）と Layers Sheet PNG

- **アタック・亀裂伝播の精密診断（`--zoom 0:0.25`）**:
  1 秒以上の SE では 0〜200ms の破断・立ち上がり構造が左端 15% に圧縮される。`segraph render my-se.se.json --zoom 0:0.25 --layers` を付けると、指定区間を全幅へ拡大し、区間幅に応じた短窓 STFT（256 / 512 / 1024 自動選択）で描画した `*.zoom.sheet.png`（および `*.zoom.layers.sheet.png`）が追加出力される。前兆亀裂の間隔や `filter.dispersion` の斜め曲げ波分散カーブの確認に必須。
- **サブバス単体の Layers Sheet（`--layers <busNodeId>`）**:
  `mix.layers` は最大 16 層まで直接束ねられるほか、小バスへ分割した場合も `segraph render my-se.se.json --layers iceChunks` のように任意の `mix.layers` ノード ID を渡すと、その小バス内部だけの `*.layers.<busId>.sheet.png` を描画できる。
- **全バリアント 1 枚比較シート（`segraph compare`）**:
  `segraph compare my-se.se.json --all-variants [--zoom 0:0.25]` は、デフォルト＋全バリアントの WAVE + 対数 SPEC + LTAS 6 帯域バー＋スコアを**同一時間軸**で縦並び比較する `*.compare.sheet.png` を出力する。バリアント間の尺・重心・帯域・立ち上がり差を一目で検証できる。
- **WAVE 上の密集マーカー 2D 衝突回避**:
  同時刻付近（25ms 以内）に多数レイヤーが密集しても、X/Y 両方向の 2D 矩形衝突判定＋左右逃がし＋リーダー線配置でラベル同士の重なりを自動回避する。

### Layers Sheet PNG（`*.layers.sheet.png`）の読み方

**音質改善で最も診断力が高いシート**。各層について左欄に次の 3 数値が出る:
- `pk`: 層単体の生ピーク dB
- `mix`: `mix.layers` の `gainK`
- `eff`: ミックス適用後の実効ピーク（`0dB` を大きく超えて橙表示の層は、他の層を潰したりリミッター張り付きを引き起こす主犯）

活用法:
1. 主役の層が `-15dB` 以下に沈んでいれば前段ゲインや `filter.biquad` の `makeupGain` を上げる。
2. 特定の層だけ `eff > +4dB` で波形の天井を叩いていれば `gainK` を下げ、アタックと余韻のダイナミクス（Crest 13〜18dB）を取り戻す。
3. 各層の開始時刻（破線）と減衰長が重なり過ぎて団子になっていないか確認する。

---

## 3. Diff Sheet PNG（`segraph diff`）の読み方

- 上段 `RMS`: 変更前（シアン）と変更後（琥珀）の音量推移を重ねて比較。
- 主パネル `SPEC DIFF`: **橙＝変更後に増えた帯域・時刻**、**青＝変更後に減った帯域・時刻**、黒＝変化なし。意図した帯域・時間だけ動いたかを一目で検証できる。

---

## 4. 音響警告の即効対処表

| 警告コード | 原因 | 最短の修正方法 |
|---|---|---|
| `W_SILENT` | 全体ピークが `-48dBFS` 未満 | 配線漏れ・`env.adsr` の `sustain: 0` ＋極短 `decay`・`audio.load` の `start` 超過を確認 |
| `W_CLIPPING` | Peak `> 0dB` または True Peak `> -0.3dBTP` | 末尾に `dyn.limiter`（`ceiling: -1.2`〜`-1.8`）を置く。鋭い高域クリックは `ceiling: -1.5` にする |
| `W_DC_OFFSET` | 波形中心の偏り（非対称歪み等） | `dyn.limiter` の `dcBlock: true`（既定）または 30Hz HPF を通す |
| `W_CLICK_START` | 0 サンプル目がいきなり高振幅 | `env.adsr` / `env.decay` の `attack` を `0.001〜0.003s` にする |
| `W_CLICK_END` | 非ループ素材の末尾が鳴ったままブツ切れ | `dyn.limiter` に `fadeOut: 0.05〜0.18` を追加するか、`audio.duration` を伸ばす |
| `W_LEADING_SILENCE` | 先頭に `> 5ms` の無音 | 最初の層の `start` / `offset` を `0` にする |
| `W_LOOP_SEAM` | ループ末尾と先頭に段差 | `mod.lfo` の `rate * duration` を整数にし、ノイズ系は `loop: true` の自動シームレスに任せる |
| `W_PHASE_CANCEL` | `MonoLoss > 3.0dB`（位相打ち消し） | 主役ノイズを `stereo: false` に変更、`space.width` の `monoBelow: 160`・`haasMs: 0` にする |
| `W_SUB_ONLY` | 200Hz 未満に 85% 以上偏りスマホで消える | `distort.drive (tube)` で中域倍音を追加するか、中〜高域のアタック層を重ねる |
| `W_HARSH` | 2〜6kHz に刺さる狭帯域ピーク | `filter.biquad`（`peak` カットまたは `lowpass`）や `filter.eq3` で 3〜4.5kHz を抑える |
| `W_MUDDY` | 200〜600Hz 過多でこもる | `filter.biquad`（`highpass`）や `filter.eq3` の `midGain` で 300Hz 帯を整理する |
| `W_TAIL_RESURGENCE` | 主ピーク通過後の連続テールが後半で再び主ピーク付近まで膨張（破片・砂雨が主役を食う） | `phys.debris` の `spanSec` / `ampDecay` / `dust` や `env.decay` で後半の破片・残響を主ピークより控えめに収束させる |
| `W_TONAL_REPEAT` | 非調性 SE 内に同一周波数の孤立狭帯域ピークが連続反復（木琴化・意図しない音程感）。※ `seq.notes` 主体のファンファーレ・チャイムはサマリーで `持続音程` として区別され警告にならない | `phys.modal` の `tonality` を下げる・`grain.scatter` の `pitchSpread` を広げる・または `spectral.soothe` で孤立共振を抑える |
