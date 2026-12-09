# Phase 0 報告

2026-12-06。ROADMAP「Phase 0 検証」の作業 1〜9 を終え、同日に人間が 3 本の WAV を試聴して判定した。判定は「爆発と剣の斬撃はまだ分かりづらいが、現時点の品質としては OK とし、今後の品質改善とあわせて Phase 1 へ進む」。完了条件を満たし、Phase 1 へ着手した。

## 1. 結論

確かめたかったのは **「音を直接聴けない AI が、Audio Sheet PNG と音響統計・警告だけを手がかりに、爆発・剣の斬撃・コイン取得の 3 題をゲームで使える水準まで自力で直せるか」**。

実装ソースも既存サンプルも見ていない独立した AI エージェント（サブエージェント）3 体へ、SPEC 1〜5 章（1〜250 行）と `docs/NODES.md` だけを渡して並行制作させたところ、**3 題すべて上限 8 回未満（5〜6 回）で検証・音響警告とも 0 件の完成版に到達した**。

人間の試聴結果では、コイン取得は明瞭だった一方、**爆発と剣の斬撃はまだ特徴が分かりづらい**という課題が残った。背景には「24dB/oct フィルタ・ドップラー対応モーダル・コム共振・トランジェント強調・膜モデル・散発クラックル・ステレオ幅制御」といった語彙の不足と、「平坦なノイズ RMS では爆発の衝撃感が出にくい／12dB バンドパス＋固定モーダルでは剣の鋭利な風切りと金属剪断が出にくい」という音響設計知見の未整理がある。現時点の検証通過としては OK と判定されたため、これらの改善を Phase 1 のノード追加・スキル執筆・レシピ刷新の主軸へ組み込む。

| 完了条件 | 状況 |
|---|---|
| `pnpm test` が通る（型検査・単体テスト・決定性テスト含む） | **済**。5 ファイル 24 件通過（ビルド・`tsc --noEmit` 含む） |
| 同じグラフを 2 回 `render` して WAV・`stats.json`・`sheet.png` がバイト単位で完全一致する | **済**。`examples/` 全 5 グラフ（計 15 ファイル）で SHA-256 完全一致をテストに組み込み済み |
| `render` 1 回が 500ms 以内（48kHz、1 秒、12 ノード目安） | **済**。16〜33 ノード＋`--layers` 込みで **177〜324ms** |
| 爆発・剣の斬撃・コイン取得の 3 本が、人間が聴いて説明なしでそれと分かり、ゲームで使える水準である | **条件付き済**（2026-12-06 人間判定：爆発・斬撃はまだ分かりづらいが、現時点の品質として OK・Phase 1 以降で品質改善を継続） |
| `docs/PHASE0_REPORT.md` がある | **済**（本ファイル） |

人間の試聴判定に渡す最終成果物（`out/` は git 管理外。`pnpm segraph render examples/<name>.se.json --layers` でバイト単位で同じものを再生成可能）:

| 題材 | グラフ | 試聴用 WAV | Audio Sheet PNG | Layers Sheet PNG |
|---|---|---|---|---|
| 爆発 | `examples/explosion.se.json` | `out/explosion/explosion.wav` | `out/explosion/explosion.sheet.png` | `out/explosion/explosion.layers.sheet.png` |
| 剣の斬撃 | `examples/slash.se.json` | `out/slash/slash.wav` | `out/slash/slash.sheet.png` | `out/slash/slash.layers.sheet.png` |
| コイン取得 | `examples/coin.se.json` | `out/coin/coin.wav` | `out/coin/coin.sheet.png` | `out/coin/coin.layers.sheet.png` |

---

## 2. 独立検証の結果

### 方法

実装者が自分で書くと「`segraph nodes` と SPEC の前半だけで書けるか」を確かめられないため、実装を見ていない独立サブエージェント（読み取り専用）3 体に並行実施させた。

- **読んでよいもの**: `docs/SPEC.md` の 1〜250 行、`docs/NODES.md`、毎回の `validate` / `render` 出力、自身の `*.sheet.png` と `*.layers.sheet.png`
- **禁止したもの**: `packages/` のソースコード、`examples/` の既存グラフ、`docs/SPEC.md` 251 行以降、`docs/ROADMAP.md`、`.wav` の直接再生
- **反復上限**: 各 8 回（`render` 1 回を 1 回と数える）

最終出力は実装者が全 3 本の `*.sheet.png` を確認し、最終 WAV とエージェント最終回（`iter-6` / `iter-5` / `iter-6`）の WAV の SHA-256 が完全に一致することを確認した。

| 項目 | 爆発（Explosion） | 剣の斬撃（Sword Slash） | コイン取得（Coin Get） |
|---|---|---|---|
| グラフ | `examples/explosion.se.json` | `examples/slash.se.json` | `examples/coin.se.json` |
| 完了した回（上限 8） | **6 回** | **5 回** | **6 回** |
| ノード数 / `params` 数 | 33 個 / 6 個 | 23 個 / 6 個 | 16 個 / 6 個 |
| 長さ（実効長） | 1420ms（1235ms） | 400ms（208ms） | 520ms（408ms） |
| 先頭無音 / Attack | 0.0ms / 0.3ms | 0.3ms / 9.4ms | 0.0ms / 67.6ms（2 音目ピーク） |
| LUFS / Peak / True Peak | -15.5 / -1.5dB / -1.0dBTP | -14.4 / -1.0dB / -0.6dBTP | -13.3 / -1.0dB / -0.9dBTP |
| Crest / 重心 / 音程 | 14.3dB / 2573Hz / - | 17.8dB / 4420Hz / - | 14.1dB / 2590Hz / B5→E6 (+8c) |
| 6 帯域比（Sub/Bass/LMid/Mid/Pres/Air） | 18 / 21 / 25 / 25 / 11 / 1% | 4 / 12 / 11 / 28 / 39 / 6% | 0 / 0 / 0 / 85 / 15 / 0% |
| Mono 低下 / Phone 低下 | 1.0dB / 4.0dB | 0.3dB / 3.0dB | 0.0dB / 0.4dB |
| 検証エラー・検証警告・音響警告 | **すべて 0 件** | **すべて 0 件** | **すべて 0 件** |
| `render --layers` 所要時間 | 324ms | 177ms | 185ms |
| 回ごとの保存先 | `out/explosion/iter-1`〜`iter-6` | `out/slash/iter-1`〜`iter-5` | `out/coin/iter-1`〜`iter-6` |

特筆すべき点として、3 題あわせて計 17 回の `validate` で**構文・型・範囲エラーが一度も出なかった**（`W_PARAM_RANGE` も全回 0 件）。`docs/NODES.md` と SPEC 1〜5 章の形式だけで、式・対数スイープ・多層ミキサーを迷わず書けている。

### 爆発（`examples/explosion.se.json`）: 各回の記録

| 回 | Audio Sheet・統計から読み取ったこと | 変えたこと |
|---|---|---|
| 1 | 警告 0 件だが `Sub 50% / Bass 30%` に偏り `Phone低下 9.8dB`・`Pres 2% / Air 0%`。Layers Sheet で `#5 rumbleEnv` が `+6.0dB` の超低域でヘッドルームを圧迫し `#3 midEnv`（`-6.6dB`）・`#7 debrisStone`（`-11.9dB`）が埋没。 | `rumbleNoise` をモノラル＋バンドパス（160→65Hz）化、`roarHp`（110Hz）追加と `midDrive` 強化で中域倍音を拡充。火花・瓦礫・金属破片（8 層目）を補強し尺を 1.40s へ延長。 |
| 2 | `Phone低下 6.2dB`・`LUFS -13.1` に改善した一方、0〜438ms がリミッター張り付きで `W_CLIPPING`（TP `-0.2dBTP`）。`Sub 10%` 減、`Mono低下 2.6dB`。Layers Sheet で `#3 midDrive` の非対称鋸歯パルス化と `#4 roarDrive` の 400ms 頭打ちを特定。 | `roarNoise` をモノラル芯化＋`roarDrive.drive` を時間減衰（23→3dB）。`midCore` を FM 三角波へ戻し、`subDrive`・`rumbleFlt` を補強、`masterGain: -5.5`・`ceiling: -1.5` でクリップ解消。 |
| 3 | 警告 0 件・`Mono低下 0.6dB` に回復したが、純サイン寄りの `#2 subDrive` と `#5 rumbleEnv` が支配的になり `Sub 63%`・`LowMid/Mid 各 5%`・`Phone低下 10.6dB`・`LUFS -18.9` に振れ過ぎた。 | `#2 subDrive`（`-7dB`）と `#5 rumbleEnv`（`-4dB`）を抑え、`#4 roarDrive`（`+6.5dB`・0.85s）と `#3 midDrive`（`+6dB`）を引き上げて中域ボディを再構築。 |
| 4 | 警告 0 件・`Mono低下 0.8dB`・`Phone低下 3.2dB`・`LUFS -14.9` と中域〜破片が鮮明化。一方 `Sub 5%` と低域が軽過ぎ、`#4 roarDrive` が 5〜220ms で頭打ち気味。 | `#2 subDrive`（`+4dB`）と `#5 rumbleEnv`（`+3dB`・130→55Hz）を復帰し、`#4 roarDrive` を `-2.5dB`・減衰高速化（`outExpo`）。リバーブを暗く長め（`damp: 0.44`）へ調整。 |
| 5 | `Sub 36% / Bass 21% / LMid 17% / Mid 16% / Pres 8% / Air 2%` と完成形に接近。ただし `roarDrive` の `outExpo` 減衰が急過ぎて `LUFS -17.3`・`Phone -23.7dB` と中盤の厚みに余力、TP も `-0.6dBTP` まで接近。 | `roarDrive.drive` を滑らかな `outQuad`（22→8dB / 0.78s）へ戻し `+1.2dB`、`#3 midDrive` `+1.0dB`、`#2 subDrive` `-1.8dB`、`crackDrive.tone: 13500Hz`、`masterGain: -3.0` で仕上げ。 |
| 6 | 警告 0 件、`Peak -1.5dB (TP -1.0dBTP)`、`Sub 18 / Bass 21 / LMid 25 / Mid 25 / Pres 11 / Air 1%`、`Mono低下 1.0dB`、`Phone低下 4.0dB`、`LUFS -15.5`、`Active 1235ms`。全 8 層の時間配置・重心暗転（4.1k→500Hz）を確認。 | 最終確定（`DONE`）。 |

### 剣の斬撃（`examples/slash.se.json`）: 各回の記録

| 回 | Audio Sheet・統計から読み取ったこと | 変えたこと |
|---|---|---|
| 1 | 6 層構成（460ms）。Layers Sheet で主役の風切り（`#1: -10.4dB`）とローミッド風圧（`#6: -13.3dB`）がフィルタ減衰で埋没、サブ（`#5: -1.3dB`）と 1kHz 金属基音単線が支配的（`LowMid 1%`・`Phone低下 4.9dB`）。後半 230ms 以降が無音。 | `airVelvet` / `windLowNoise` を `+8dB` 増幅し Q・ホールド調整で風切りと LowMid を主役化。`bladeHp` を `$pitch * 1.45` へ上げて 1kHz 基音を除去、`subEnv` を縮小し尺を 0.42s へ短縮。 |
| 2 | 風切りアーチ（重心 1.5k→6k→1.1kHz）と実効長（237ms）が大きく改善。一方、ノイズ全層 `stereo: true` の無相関打ち消しと `Pres 51%` 偏重（`#4 scrapeHp` が `+1.5dB` で過大）で `Mono低下 2.5dB`・`Phone低下 5.7dB` に悪化、`Sub/Bass` も各 3% へ痩せた。 | `airVelvet` / `windLowNoise` を `stereo: false` に変更してパン定位を鮮明化＆モノラル打ち消し解消。`scrapeModal` を `-6dB`、風切りピークを Mid〜Pres 寄りへ下げ、ホールド短縮・`subEnv` 復帰・尺 0.40s 化。 |
| 3 | 全 6 層ピークが `-2.2〜-4.3dB` に揃い、`Mono低下 0.3dB`・`Phone低下 3.3dB`・全 6 帯域の谷なしと大幅改善。ただし `Air 4%` と刃先が控えめで、パン終了（0.21〜0.24s）が遅く音圧ピークの多くが L 側で鳴り切っていた。 | 全パン終了を 0.11〜0.14s へ前倒しして 55〜65ms で中央通過。`sliceBp` 上限拡張・`gain2 +2.5dB` で Air 回復、`bladeModal/Env` 延長＋`gain3 +1.9dB` で金属エッジ強調、`subEnv -1.5dB`。 |
| 4 | `Mono低下 0.2dB`・`Phone低下 2.8dB`・`Attack 9.4ms`・`LUFS -14.4` と高水準に整い、SPEC 上で風切りアーチと複数金属倍音ラインが両立。残る詰めは `Air 5%` とパン中央通過（約 65ms → 50〜55ms）の微調整。 | パン終了を 0.095〜0.12s へ微前倒しして左右抜けを均等化。`sliceBp` ピークを 11.5kHz へ拡張・Q 調整＋`gain2 +1.8dB`、`bladeDrive +0.6dB`、`subEnv +0.8dB` で仕上げ。 |
| 5 | 警告 0 件、`400ms (実効 208ms)`、`Attack 9.4ms`、`LUFS -14.4`、`TP -0.6dBTP`、`Sub 4 / Bass 12 / LMid 11 / Mid 28 / Pres 39 / Air 6%`、`Mono低下 0.3dB`・`Phone低下 3.0dB`。WAVE の L（シアン）→ R（紫）の鮮やかな横切りと SPEC の風切りアーチ＋金属倍音を確認。 | 最終確定（`DONE`）。 |

### コイン取得（`examples/coin.se.json`）: 各回の記録

| 回 | Audio Sheet・統計から読み取ったこと | 変えたこと |
|---|---|---|
| 1 | 警告 0 件だが、2 音目の `phys.modal (bell)` に含まれる `0.5×` ハム倍音（E5 = 660Hz）が支配的になり、B5→E6 の上昇跳躍が E5 への下降に聴こえる構造になっていた。帯域も `Mid 99% / Pres 1%` と暗く、68ms に低域打撃漏れ。 | `bell` を 0.5× ハムのない `metal` へ変更し `coreMelody` リリースを短縮。3:1 FM 変調と `glassSparkle` を強化、整数倍音閃き層（`shimmerTwinkle`）を追加し HPF を 543Hz へ引き上げ。 |
| 2 | B5→E6 の上昇跳躍は確立したが、Layers Sheet で `shimmerTwinkle` が `+5.8dB` と過大で 90〜180ms にリミッター圧縮と `Pres 60%` 過多（`Phone低下 1.6dB`）。68ms の 60Hz 低域漏れも残存。 | `shimmerTwinkle` を約 9〜10dB 抑え、高域シェルフも緩和。`glassSparkle` を E6 基準＋2.2kHz HPF 化し、2 段 HPF（合計 24dB/oct）と `strike: 1.4〜1.6ms`・`masterGain: -1.5dB` を適用。 |
| 3 | 低域漏れは完全消滅し `Mono低下 0.0dB / Phone低下 0.4dB` となったが、`Peak -6.0dB / LUFS -17.7` と音量不足。さらに `strike: 1.4〜1.6ms` が E6 周期（0.76ms）の約 2 倍に重なり `coinMetal2`・`sparkleTone`（`-23.1dB`）の共振が減衰していた。 | `coinMetal1/2`・`glassSparkle` の `strike` を 0.8 / 0.7 / 0.5ms へ硬く短く戻して高次モード励振を復活させ、1 音目を微減・2 音目と `masterGain: +2.5dB` を引き上げ、尺を 0.52s へ凝縮。 |
| 4 | 共振本体が復活し `LUFS -14.2 / TP -1.2dBTP / Mid 75%・Pres 25%` に到達。ただし 1 音目（B5）のリリース残存により 65〜130ms の音程推定が差音 E4（330.8Hz）に引っ張られ、390ms に減衰段差が見えた。 | `coreMelody` リリースを 30ms・`coinMetal1` 減衰を 99ms へ引き締めて B5→E6 を明瞭分離。2 音目 `sustain: 0.015` と `shimmerTwinkle` 速減衰、リバーブ `mix: 0.22` で滑らかな溶け込みへ。 |
| 5 | slice 0（B5）→ slice 1〜4（E6）の明確な上昇跳躍、全 6 層の指数減衰、末尾 `-71.8dB`、`Mono低下 0.0dB / Phone低下 0.4dB` が整った。残る詰めは `TP -2.6dBTP` の音量余裕と `Pres 12%` のきらめき微補強。 | `sparkleTone`（`+2.5dB`）・`shimmerTwinkle`（`+1.2dB`）・`airShelf`（`+0.36dB`）で透明な高域の輝きを補い、`masterGain: +3.9dB` でマスタリング。 |
| 6 | 警告 0 件、`520ms (実効 408ms)`、`LUFS -13.3`、`Peak -1.0dB (TP -0.9dBTP)`、`Crest 14.1dB`、`重心 2590Hz`、`Mid 85% / Pres 15%`、`Mono低下 0.0dB / Phone低下 0.4dB`、slice 0（B5 +4c）→ slice 1〜4（E6）と透明な減衰（末尾 `-66.2dB`）を確認。 | 最終確定（`DONE`）。 |

---

## 3. 検証エラー修正テストと検証後に直したこと

**ここに書いた検証後の修正（3 点）は、音声 PCM（WAV）を 1 サンプルも変えていない**（3 本の最終 WAV はエージェント最終回と SHA-256 完全一致）。なお、修正後の再検証（新しいエージェントによる再テスト）は行っていない。

### 検証エラーの直し方テスト（補足検証）

3 題の本検証では 17 回すべて検証エラー 0 件だったため、「エラーメッセージと `hint` だけで直せるか」を確かめる補足検証を実施した。

よくある誤り 17 件（＋連動警告 1 件）を仕込んだグラフ（`out/broken-test.se.json`：重複キー、version、未知キー `audio.length`、`duration` 欠落、小数 `sampleRate`、大文字 `params.Pitch`、`osc.basi`、`frequency`、`sinewave`、`flt.in` 欠落、`$` 忘れ `Pitch * 2`、`q: 50`、非アニメ項目 `env.attack`、不正音名 `note('H4')`、`2 ^ 3`、`outCubi`、`output.wa`）を、SPEC も `NODES.md` も見せていない 4 人目のサブエージェントへ渡し、`segraph validate` の出力だけで直させた。

結果は **1 回の修正でエラー 17 件すべてを完全解消（`validate` 通過）**。内訳は次のとおり:

| 判定 | 件数（計 18 件） |
|---|---|
| `直し方:`（`hint`）だけで確定した | **14** |
| メッセージだけで確定した（`audio.length`） | **1** |
| 意図の推測が必要だった（重複 `gain1` のどちらを残すか、`flt.in` の接続先、`env.attack` の定数値） | **3** |
| 直せなかった | **0** |

ただし 1 点、`E_RANGE`（`nodes.flt.q = 50`）の `hint` が「`30 以下にする。`」だけだったため、被験者が安全に `30` を選んだ結果、目安範囲（`0.2〜12`）外の `W_RANGE` 警告が 1 件残った。

### 検証後に直した 3 点

1. **`E_RANGE` の `hint` に目安範囲を併記**（`packages/core/src/graph/compile.ts`）:
   - 「`30 以下にする（目安範囲: 0.2〜12）。`」のように推奨範囲を併記し、`E_RANGE` 修正時に `W_RANGE` を踏み抜かないよう改善（単体テスト追加・`broken-test.se.json` で確認済み）。
2. **`WAVE` パネル上部のイベント開始マーカーを縦段ずらし**（`packages/core/src/dsp/sheet.ts`）:
   - 3 エージェント全員から「0〜25ms や 68〜80ms に密集したレイヤー名・ノート名が重なって読めない」と報告があったため、衝突時に最大 5 段へ縦オフセットするよう修正（最終 3 枚の `*.sheet.png` を目視確認済み）。
3. **`phys.modal` の `material` / `strike` 説明を補強**（`packages/core/src/nodes/phys/modal.ts` → `pnpm docs:nodes`）:
   - コイン検証で `bell` の `0.5×` ハム倍音と `strike` 幅対基本周期の干渉が初見では読めなかったため、ノード定義の `doc` へ明記し `docs/NODES.md` を自動再生成した。

---

## 4. 表現しにくかったこと・欲しかったノードやパラメータ

3 体のエージェントから挙がった要望を集約した。複数エージェントが共通して挙げたものを上位に置いている。

| 欲しかったもの | 今の代用 | 挙げた題材 | SPEC 8.2 / ロードマップ |
|---|---|---|---|
| **`filter.biquad` のスロープ（24dB/oct）とメイクアップゲイン** | HPF を 2 段直列にする（コイン）／前段音源の `gain` を上げて補う（斬撃） | 斬撃・コイン | 未記載（既存ノード拡張） |
| **ステレオ幅調整・低域モノラル化（`stereo.width` / `stereo.monoBelow` 等）** | ノイズごと `stereo: false` にして幅を諦める | 爆発・斬撃・コイン | 未記載（Phase 1 候補へ昇格） |
| **グラフ内計算変数（`vars`）または `int` パラメータでの定数式（`"$seed + 1"`）** | 同じ時刻式を 8 箇所へ複製（コイン）／同種ノイズの密度をずらして非相関化（爆発） | 爆発・コイン | 未記載（グラフ形式拡張） |
| **散発インパクト／まばらな破片落下（`grain.scatter` 等）** | `noise.color (velvet)` 100Hz 以上の連続ノイズで代用 | 爆発 | Phase 3（`grain.scatter`） |
| **バスコンプレッサー（`dyn.compressor`）** | `dyn.limiter` 手前の層バランスを手動追い込み | 爆発 | SPEC 8.2（Phase 1） |
| **ディレイ（`space.delay`）** | `space.reverb` の `preDelay` で代用 | コイン | SPEC 8.2（Phase 1） |
| **非周期ゆらぎモジュレータ／ランダム LFO** | 周期的な `sin(...)` 式のみ | 斬撃 | SPEC 8.2（`mod.lfo` が近い） |
| **`phys.modal` の `freq` アニメーション（ドップラー）＆複数トリガー** | 固定周波数の `phys.modal` を複数ノード配置 | 斬撃・コイン | 未記載（既存ノード拡張） |
| **`seq.notes` のノート単位 `release` / `pan`** | 全体 `release` を妥協、または別ノードへ分離 | コイン | 未記載（既存ノード拡張） |
| **末尾フェードアウト簡易オプション** | `env.adsr`（`hold: "duration - 0.22"`）を毎度末尾に挟む | 爆発 | 未記載（`dyn.limiter` / `output.wav` 拡張） |

---

## 5. Audio Sheet・統計・警告の評価

### 特に役立ったもの（3 題材で共通）

- **Layers Sheet PNG（`*.layers.sheet.png`）**: **全 3 題材で「最も診断力が高かった」と評価された**。ブラウンノイズの `+6dB` 暴走、鋸歯 FM の DC 偏り、フィルタ減衰で埋没した風切り層、`shimmerTwinkle` の過大ピーク、`strike` 幅干渉による共振減衰をすべて視覚一発で突き止めた。
- **対数スペクトログラム（SPEC）＋重心線＋時間スライス別 Pitch / Centroid**: `bell` の `0.5×` ハムによる音程低下、B5 残存による差音 E4 誤認、風切りの上昇→下降アーチ、爆発の重心暗転（4.1k→500Hz）を耳なしで正確に読み取れた。
- **PLAYBACK RESILIENCE（`MonoLoss` / `PhoneLoss`）＋ LTAS 6 帯域比**: 無相関ステレオノイズの位相打ち消し（`MonoLoss 2.5〜2.6dB`）や重低音偏重によるスマホ劣化（`PhoneLoss 9.8〜10.6dB`）を即座に検知し、全 3 題とも実用耐性（`MonoLoss 0.0〜1.0dB`、`PhoneLoss 0.4〜4.0dB`）へ追い込めた。
- **WAVE の L/R 色分け重ね表示**: 斬撃でパン終了が遅く L 側（シアン）に偏っていた問題を視認し、50〜55ms で中央を通過する左右スイングへ修正できた。
- **音響警告（`W_CLIPPING`）と安全指標（`TP` / `LeadSil` / `DC Off` / `Active`）**: 爆発 iter 2 のリミッター張り付き（`-0.2dBTP`）を的確に検知した。

### 改善余地があったもの（Phase 1 での診断強化候補）

1. **WAVE 上部のイベントラベル重なり** → 3 章のとおり Phase 0 内で縦段ずらしに修正済み。
2. **Layers Sheet にミックス適用後の実効ピーク／RMS 併記**: 現在はミキサー入力前（各層の生出力）を表示しているため、`mix.layers` の `gain` 適用後の寄与も併記するとバランス判断がさらに速くなる。
3. **非調性 SE での支配的ピーク周波数表示**: ノイズ＋非整数モーダル主体の爆発・斬撃ではスライスの `pitch` 列が全行 `-` になるため、無調区間ではスペクトル最大ピーク周波数（または最大共振帯域）を併記すると有用。
4. **`Air 0%` の小数 1 桁または帯域別 dB 表示**: 電力比の整数丸めでは微細な高域輝きが `0%` に丸められてしまう（コイン）。
5. **`Attack` 指標と全体ピーク時刻の分離**: 複数音イベント（コインの B5→E6）では 2 音目が 1 音目をわずかに上回ると `Attack` が `1.0ms` ↔ `67.6ms` へ跳ぶため、初回オンセット立ち上がり時間と最大ピーク到達時刻を分けて表示すると意図と一致しやすい。
6. **L/R パン重心カーブ**: スイング系 SE でパン推移を 1 本の曲線で読める補助表示。

---

## 6. `render` 1 回の所要時間

macOS（Apple シリコン）、Node.js v24、ゼロ依存の純粋 TypeScript DSP ＋ STFT ＋ 4 倍 True Peak ＋ LUFS ＋ 1200×760 PNG ＋ `--layers` PNG 出力の実測値。目標の 500ms 以内を全グラフで大きく下回った。

| グラフ | 長さ | ノード数 | `--layers` 込み所要時間 |
|---|---|---|---|
| `examples/ping.se.json` | 0.60s | 4 | ~140ms |
| `examples/slash.se.json` | 0.40s | 23 | **177ms** |
| `examples/coin.se.json` | 0.52s | 16 | **185ms** |
| `examples/explosion.se.json` | 1.42s | 33 | **324ms** |

`pnpm test` 内の決定性テスト（全 5 グラフ × 2 回 ＝ 計 10 回の `render`）も合計 1.93 秒（平均 193ms / 回）で完了する。

---

## 7. 確かめていないこと

- **人間が実際に聴いたときの質感とゲームでの実用性**（本報告とともに渡す 3 本の WAV の試聴判定が必要）。
- **`params` を既定値から動かしたときの音質変化**（`W_PARAM_RANGE` により端の値でエラーにならないことは検証済みだが、中間〜端での実際の音色変化は未試聴）。
- **3 章の修正（`E_RANGE` ヒント・マーカー段ずらし・`phys.modal` 説明補強）の新規エージェントによる再検証**。
- **macOS（arm64）以外の環境（Linux / Windows）での浮動小数点ハッシュ一致**。
- **既存フォーリー／ボイス WAV の加工（`audio.load`）** と **レトロ 8bit / チップチューン特化表現**（どちらも Phase 1 対象）。

---

## 8. Phase 1 への提案（人間の試聴判定後に着手）

人間の試聴判定で 3 本が OK であれば、Phase 1 の先頭に以下を優先順で組み込むことを提案する。

1. **ステレオ幅・低域モノラル化ノード（`stereo.width`、モノラルクロスオーバー周波数付き）** — 3 題材すべてから要望が挙がった最重要の不足語彙。
2. **`filter.biquad` の `slope`（12 / 24 dB/oct）と `makeupGain` 拡張** — 斬撃・コインで共通して代用が必要だった箇所。
3. **SPEC 8.2 の Phase 1 コアノード群（`dyn.compressor`, `space.delay`, `mod.lfo`, `distort.bitcrush`, `audio.load`, `pitch.shift` 等）** — 爆発のバス圧縮、コインのピンポン反射、斬撃の乱流ゆらぎ、およびレトロ・フォーリー加工の実現。
4. **グラフ内の計算変数（`vars`）と `int` パラメータの定数式（`"$seed + 1"`）** — 多層グラフの重複記述と乱数種分けを大幅に簡素化（グラフ形式に関わるため Phase 1 着手時に確認）。
5. **診断出力の改善**（Layers Sheet へのミックス後実効レベル併記、非調性スライスの支配的ピーク周波数、初回オンセット Attack と Peak 時刻の分離）。
6. **`segraph new` / `analyze` / `diff` と `skills/segraph/` 初版**（本検証で得られた Audio Sheet / Layers Sheet 読解ノウハウをそのままスキルへ還元）。
