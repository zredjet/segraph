---
name: segraph
description: ゲーム用効果音（SE）の作成と既存フォーリー／ボイス WAV の加工を、segraph のノードグラフ（*.se.json）と Audio Sheet PNG・音響統計を使って行うスキル。
---

# segraph — ゲーム SE 制作・音声加工スキル

`segraph` は AI（CLI）と人間（GUI）が同じ `*.se.json` を編集する決定的 SE 制作ツール。
音を直接聴けない環境でも、**Audio Sheet PNG（`*.sheet.png`）**・**Layers Sheet PNG（`*.layers.sheet.png`）**・**音響統計／警告**・**差分シート（`segraph diff`）**を手がかりに、ゲームで使える水準まで自力で追い込む。

参照ファイル（このフォルダ内で完結）:
- 形式と CLI リファレンス: `format.md`
- Audio Sheet・スペクトログラム読解と警告対処: `spectrogram.md`
- 合成レシピ 7 種: `recipes/recipe-*.se.json`
- 既存 WAV 加工プリセット 3 種: `presets/foley-*.se.json`
- 共通部品ライブラリ 8 種: `parts/common.se.json`（`segraph part list` / `segraph part import` で取り込み可）

---

## 1. 基本ワークフロー（新規 SE 制作）

1. **ノード仕様を確認する**:
   - `segraph nodes`（または `--query <kw>` / `--category <cat>` / `--loop-only`）で全 146 ノード一覧から絞り込み、使うノードだけ `segraph nodes seq.exciter phys.object spectral.graft spectral.texture space.radiation phys.surface mod.motion` のように詳細を見る。
   - 近いレシピがあれば `recipes/`（またはリポジトリの `samples/` 110 種）を読み、`segraph new <name>.se.json --from <recipe>`（または参照 WAV から `segraph analyze ref.wav --suggest --init starter.se.json`）でテンプレートを作る。
   - 定番のパーツ（衝撃コア、風切り、破片散乱、炎ベッド、水流、電撃スパーク、透明空間仕上げ、無線劣化）は `segraph part import <dst> skills/segraph/parts/common.se.json <partName>` で最小差分取り込みして `"type": "part.<name>"` として再利用できる。
2. **設計してから書く（3〜6 層の役割分担＋`params` / `vars` 露出）**:
   - 1 ノードで全部作らず、**時間構造（アタック／ボディ／質感／余韻）**で層を分けて `mix.layers` で束ねる。
   - 人間が後から修正したい調整値（音程・キレ・重み・余韻・個体差 `seed` 等）は必ずトップレベルの `params` に出し、共通のイベント基準時刻や派生式はトップレベル **`vars`**（例: `"breakAt": "clamp($stress * 0.21, 0, 0.35)"`）へまとめて `seq.trigger` の `notes[].at`・`keys` 時刻・`mix.layers` の `offset` へ一括適用する。
   - バリアントごとに尺を変えたいときは `variants.<name>` に `"audio": { "duration": 0.58 }` を書ける。
   - 複数ノイズ／モーダル層は必ず `"$seed + 1"`, `"$seed + 2"` のように乱数種をずらして非相関化する。
3. **検証 → 描画 → 視覚・数値診断 → 改善（3〜6 回で仕上げる）**:
   ```sh
   segraph validate my-se.se.json
   segraph render my-se.se.json --layers --zoom 0:0.25 --all-variants --strict
   ```
   - 出力された `out/<name>/<name>.sheet.png`・`<name>.layers.sheet.png`・トランジェント拡大シート `<name>.zoom.sheet.png` を **必ず画像として開いて確認**し、統計テーブル（`TailResurge` / `TonalSpike` 含む）と警告も読む。
   - 変更の前後比較には `segraph diff before.wav my-se.se.json --out out/diff` を使う。
   - 演出意図が下流ミキサーやコンプで潰れていないか・主要パラメータが直交しているかを検証するには `direction.probes` / `orthogonality` を書いて `segraph probe my-se.se.json --export-ab out/ab --strict` を実行する。
   - 目標リズム時刻から機構表面・走査軌跡を逆設計するときは `segraph surface invert --times 0,150,280,410 --mode uniform_teeth_accel --init ratchet.se.json`、実録フォーリーを段階分解するときは `segraph decompose take1.wav take2.wav --init hybrid.se.json`、テクスチャ DNA を抽出するときは `segraph analyze ref.wav --texture --out out/tex` を使う。
   - 途中ノード単体の切り分けには `--node <id>`、`params` 端値テストには `--set pitch=600` を使う。
4. **納品前チェックリスト**:
   - `segraph render <file> --strict` が終了コード 0（検証エラー・検証警告・音響警告がすべて 0 件）。
   - `LeadSil <= 2ms`（操作応答遅延なし）、`True Peak <= -0.5 dBTP`、`MonoLoss <= 2.0dB`、`PhoneLoss` が狙いに対して妥当。
   - 非ループ素材は末尾が自然に無音へ着地（`dyn.limiter` の `fadeOut` 等でブツ切れ防止）。ループ素材は `loop: true` かつ `W_LOOP_SEAM` なし。

---

## 2. 既存 WAV（フォーリー／ボイス）の加工ワークフロー

1. **まず参照 WAV を解析する**:
   ```sh
   segraph analyze raw/voice.wav --out out/analyze
   ```
   - 長さ・音程・上位共振周波数（モーダル再現のヒント）・トランジェント時刻を把握する。
2. **プリセットまたは新規グラフ（`audio.load` 起点）で加工する**:
   - 無線通信風: `presets/foley-radio.se.json`
   - 洞窟／大聖堂残響: `presets/foley-cave.se.json`
   - モンスター／ロボット声: `presets/foley-monster.se.json`
   - 単体適用・フォルダ一括適用:
     ```sh
     segraph render presets/foley-radio.se.json --audio raw/voice.wav --tail 0.3 --out out/radio
     segraph render presets/foley-cave.se.json --audio raw_dir/ --tail 0.6 --out out/cave-batch
     ```

---

## 3. 音の型別・失敗しない音響設計の要点（実戦知見）

### 爆発・破壊（Explosion / Burst）
- **やってはいけない失敗**: 0ms から全ノイズ層を平坦な高音量で鳴らすと、リミッターに張り付いた「ただの歪みノイズ壁」になり爆発に聴こえない。
- **効く 4 幕構造**:
  1. **爆裂スナップ（0〜35ms）**: 短減衰ホワイトノイズ＋`dyn.transient`（`attack: +8〜10dB`, `sustain: -6dB`）で瞬発の圧力波を立てる。
  2. **胸に響く衝撃ブーン（0〜400ms）**: `phys.membrane`（`freq: 45〜60Hz`, `pitchDrop: 18〜26st`, `dropTime: 0.05s`）で物理的な胴鳴り落下を作る。
  3. **後から膨らむ轟音（15〜1100ms）**: 24dB/oct ローパススイープ（6kHz→180Hz）＋`dyn.compress` の `sidechain` を爆裂スナップにつないで頭を譲り、後ろで唸らせる。**Layers Sheet で `eff` が赤／橙に振り切れないよう抑える（Crest 14〜17dB 維持）**。
  4. **散発瓦礫クラックル（25〜1200ms）**: 連続ノイズではなく **`noise.crackle`**（密度 240→8Hz 指数減少）＋`phys.modal (stone)` でパラパラ飛び散る破片をステレオ配置し、`space.width`（`monoBelow: 150`）で低域をモノラル固定する。

### 剣の斬撃・風切り（Sword Slash / Whoosh）
- **やってはいけない失敗**: 12dB/oct バンドパスと固定周波数の金属音だけでは、ぼやけた風音に聞こえ「刃が空気を裂く」感覚が出ない。
- **効く 3 要素**:
  1. **24dB/oct の鋭利な風切りアーチ**: `filter.biquad`（`mode: "bandpass"`, `slope: "24"`, `makeupGain: 9〜12dB`）で `260Hz → 4500Hz (35〜45ms) → 220Hz` へ急上昇・急下降させ、`mod.lfo`（`wave: "random"`）で微小乱流を追加する。
  2. **ドップラー金属剪断（刃のキレ）**: `phys.modal (metal)` の **`freq` を高→低へドップラー下降**させ、さらに `filter.comb`（`mode: "feedback"`, `feedback: -0.78`, `freq` 下降）と `osc.fm`（`ratio: 2.756`）を重ねると「シュイン／ザッ！」という鋭い刃鳴りが出る。
  3. **音圧ピークに同期した左右パン**: パン移動の終了を `0.10〜0.12s` に収め、最も音量が大きい `45〜55ms` 付近で中央を通過させる。`noise.color` は `stereo: false` にしてパン定位と `MonoLoss`（1dB 未満）を守る。

### コイン・回復・UI チャイム（Coin / Chime / UI）
- **やってはいけない失敗**: `phys.modal` で `material: "bell"` を高音域に使うと `0.5×` ハム倍音（1 オクターブ下）が支配的になり、上昇音程が下降に聴こえる。また `strike` が `1 / freq` より長いと高次倍音が消える。
- **効く設計**:
  - 高音の硬質コイン・宝石には `metal` / `glass` を使い、`strike: 0.0005〜0.0008s` に締める。
  - `seq.notes` のノート単位 `release` と `pan` を使い、1 音目を短く切って 2 音目との差音濁りを防ぐ。
  - 仕上げに 24dB/oct HPF（`$pitch * 0.55`）で打撃低域を掃除し、`space.delay`（`pingPong: true`, `mix: 0.12〜0.2`）で透明な輝きを添える。

### 氷砕け・ガラス破壊・破片散乱・曲げ波分散（Shatter / Ice Crack / Flexural Dispersion）
- **凍湖や厚氷・金属板の「ピシィィン！／ビシッ！」（広帯域曲げ波分散＋亀裂移動パン）**: 単一中心周波数のシンセ向け `filter.disperser` ではなく、Kirchhoff-Love 弾性板物理の **`filter.dispersion`**（`material: ice_sheet | metal_plate | spring | glass_pane`, `distance`, `thickness`, `reflections`, **`panSweep`**: `-1` 左→右 / `+1` 右→左へ裂け目が走る空間パン）を使うと、高域が先に届き低域が $\tau_g(\omega) \propto 1/\sqrt{\omega}$ で遅れて掃引する生々しい亀裂伝播が得られる（見本: `examples/filter-dispersion.se.json`）。
- **前兆→主破断→破片のステージ別レイヤリングと破片収束**: **`phys.fracture`** の `stage`（`all | pre | rupture | debris | dust`）・個別ゲイン（`preGain` / `ruptureGain` / `debrisGain` / `dustGain`）・主破断内蔵の `dispersion`、さらに Stage 3 破片収束の **`spanSec` / `ampDecay`** を使うと、前兆亀裂はドライに抜きつつ主破断だけ `filter.dispersion` へ通し、破片も別エンベロープ無しで自然に収束させられる。
- **割れる直前の断続的な結晶滑り（「ミシッ…ギシッ…」）**: **`phys.friction`** の `mode: "stick_slip"`（`intermittency`, `tension`）を使うと、連続的な金属擦れにならず応力蓄積時の間欠テンション・クリークが描ける。
- **多層構成とサブバス診断**: **`mix.layers`** は最大 16 層（`in1`〜`in16`）まで直接束ねられ、小バスに分割したときも `segraph render <file> --layers <busNodeId>` で任意のサブバス内部を Layers Sheet 化できる。
- **破片の自然な収束と「無音程の硬質塊」表現**: **`phys.debris`** の `dust`（0 で粉塵オフ）・尺非依存 `spanSec`・`ampDecay` で後半の破片再膨張（`W_TAIL_RESURGENCE`）を防ぎ、大きな氷塊／石塊のバウンスには **`phys.modal`** の `tonality`（0.15〜0.35 で接触衝撃ノイズ寄り、木琴化 `W_TONAL_REPEAT` を回避）と `dampingSlope` を使う。
- 単発の `phys.modal`（`material: "ice"` / `"glass"`）を **`grain.scatter`**（`distribution: "decay"`, `pitchSpread: 8〜10`, `ampDecay: 10〜12`, `panSpread: 0.85`）に通すと、1〜2 ノードで左右に飛び散るリアルな破片クラッシュが作れる。
- チャージ・収束系は `grain.scatter` の `distribution: "swell"` ＋負の `ampDecay`（例: `-12`）＋正の `pitchDrift` を使うと、火の粉や粒子が集束加速する表現になる。
- 衝撃の芯には短い `phys.membrane` または `env.decay` 付きクリック＋`dyn.transient`（`attack: +6〜10dB`）を置く。

### 跳ねる石・コインシャワー・連打バウンス（Bounce / Shower）
- 1 打分の音（`phys.modal`＋`phys.membrane` 等）を **`seq.repeat`**（`accel: 0.70〜0.78`, `gainDecay: -2〜-3.5dB`, `pitchStep: +0.4〜+0.8`, `dampStep: 0.1〜0.2`）に通すと、重力加速しながら高域が丸まり落ち着く自然なバウンス連打になる。
- コインシャワーのような賑やかな散乱は、`seq.repeat` の跳ね硬貨に `grain.scatter` のチャリン粒と `seq.notes` の上昇アルペジオを重ねると明快に聴こえる。

### エラー・警告・アラート（Error / Alert）
- 不協和な 2 音下降（例：短 2 度／増 4 度下降、`seq.notes` または `osc.fm`）や `osc.chiptune`（`nes_pulse25`）＋軽微な `distort.ringmod`／`distort.drive` で「すぐ否定・警告と分かる」輪郭を作る。
- 音圧を詰め過ぎず（LUFS `-14〜-16`、明確な 2 パルス分離）、スマホでも抜ける Mid（600Hz〜2.5kHz）中心にまとめる。

### 抜刀・古扉の軋み・石擦れ（連続摩擦 `phys.friction`）
- 単発衝撃の `phys.modal` では作れない「擦り続ける・軋む・引きずる」動きは **`phys.friction`**（`material: metal | wood | stone | gravel | ice | creak`）を使う。
- `speed`（例: `0.2 → 0.95 → 0.05`）と `bodyFreq` を `keys` / `tween` で動かすと、抜き始め→加速→抜けた瞬間、あるいは重い扉の引っ掛かりながら開く表情が生々しく出る。
- 抜刀＆一閃のように「静かな擦れ→鋭い斬撃」を繋ぐときは、擦れを `phys.friction (metal)` で描き、抜け切る直前から `space.doppler` 付き風切り＋金属リングを立ち上げる（見本: `samples/slash-unsheathe.se.json`、`samples/foley-creak-door.se.json`）。

### 高速通過・空間の実在感（`space.doppler` + `space.convolve`）
- **飛翔体・ビーム・高速斬撃の通過感**: 手動ピッチエンベロープの代わりに **`space.doppler`**（`leftToRight` / `rightToLeft` / `approach` / `recede` / `custom`）へ通すだけで、物理的ドップラーシフト・距離減衰・空気吸収 LPF・ステレオパンが 1 ノードで同期する（見本: `samples/beam-flyby.se.json`）。
- **部屋の材質・箱鳴りの実在感**: アルゴリズムリバーブの `space.reverb` よりも空間のキャラクターを出したいときは **`space.convolve`** を使う。7 種のプロシージャル IR（`wood_room`, `stone_cave`, `metal_duct`, `large_hall`, `spring`, `speaker_small`, `outdoor_slap`）のほか、任意の `ir` 入力ノード（`audio.load` や `phys.modal` 等）とのクロス畳み込みも可能。

### 魔法詠唱・SF シンセ・レベルアップファンファーレ（うねり・厚み・動的連動）
- **厚み・倍音変化**: **`osc.supersaw`**（最大 9 ボイス・デチューン＆サブ内蔵）で重厚な SF／魔法コアを作り、**`osc.additive`**（`harmonic` / `bell` / `organ` / `glass` / `brass` / `dark` の最大 32 倍音＋動的 `tilt` / `stretch` / `shimmer`）で神秘的な倍音ハローを重ねる。
- **うねり・広がり**: **`mod.chorus`** で立体的な厚み、`mod.phaser`（2〜12 段オールパス）で魔法の回転感や SF スイープを作る（どちらも `audio.loop: true` 時は自動で周期スナップ）。
- **音圧連動の有機的変化**: **`mod.envfollow`**（`lowpass` / `bandpass` / `highpass` / `drive` / `gain`、任意 `sidechain` 対応）を使うと、強いアタックや別レイヤーの音圧に同期してフィルタや歪みが自律的に開閉するオートワウ／ダッキングが作れる。
- **表情あるメロディ＆多素材粒散乱**: `seq.notes` は `wave: "fm_bell"`・`fmIndex`・`fmRatio`・`vibratoRate`・`vibratoDepth`・`glide` に対応（見本: `samples/ui-levelup.se.json`）。`grain.scatter` は `in` に加えて `in2`〜`in4` を接続すると複数素材をランダムに混ぜて散らせる（見本: `samples/charge-arcane.se.json`）。

### 時間演出・リバース＆グリッチ（`time.reverse` / `time.tapestop` / `time.glitch`）
- **吸い込みスウェル・逆残響**: 鐘や衝撃＋残響を **`time.reverse`**（`trimSilence: "on"`, `swell: 1.2〜1.6`）へ通すと、先頭無音を出さずにピークへ吸い込むリバース演出が作れる。
- **時間停止・電源ダウン・バレットタイム**: **`time.tapestop`**（`mode: stop | start | slowdown`）で回転減速停止や一時スローダウンを作る（見本: `samples/magic-time-stop.se.json`）。
- **電脳・サイバー破壊**: **`time.glitch`**（決定的スライス反復・逆転・ドロップ・ピッチ跳躍）を `osc.wavetable` や `distort.wavefold` の後段に置くと鋭いデジタルバグ演出になる（見本: `samples/ui-cyber-glitch.se.json`）。

### スペクトル加工・ボコーダー＆周波数シフト（`spectral.*` / `pitch.freqshift`）
- **ロボット声・喋る魔法／機械**: **`spectral.vocoder`**（`in`=シンセキャリア、`mod`=声／フォーリー／`phys.vocal`）で声やリズムのスペクトル包絡を任意音源へ転写できる。`formantShift` で巨人ロボ⇔小型ドローンへ変身可（見本: `samples/voice-robot-vocoder.se.json`）。
- **時間凍結パッド・異空間クラウド**: **`spectral.blur`**（`blur` 平滑化、`freeze: "on"` 凍結、`shimmer` オクターブ上転写）で短い打撃音を幽玄な空間パッドへ変換できる。
- **不気味な金属・SF シールド**: **`pitch.freqshift`**（ヒルベルト単側波帯線形 Hz シフト）は倍音比を崩して金属的・異質な質感を生む。`stereoOffset: 3〜8Hz` で螺旋ステレオ効果になる。

### 生物・咆哮・気流・管楽器（`phys.vocal` / `phys.pipe`）
- **モンスター咆哮・獣・幽霊・鳥虫**: **`phys.vocal`**（`character: monster | beast | human | ghost | bird | insect`）の `pitch` と `vowel`（口開き 0〜1）を `keys` で動かすと生き物らしい抑揚が出る（見本: `samples/creature-monster-roar.se.json`）。
- **角笛・横笛・木管・高圧蒸気・火炎ジェット**: **`phys.pipe`**（`model: horn | flute | reed | steam | flame | whistle`）で `blow`（吹奏圧／噴射圧）をアニメーションさせると自然な立ち上がりと割れ感が出る（見本: `samples/foley-war-horn.se.json`）。

### モダン SF 音源・折り返し歪み・重低音・スロー巨大化・マスタリング仕上げ
- **波形モーフィング＆折り返し倍音**: **`osc.wavetable`**（6 バンク `analog`/`cyber`/`glass`/`monster`/`acid`/`vocal`、`morph` と `warp` 動的制御）＋ **`distort.wavefold`**（`sine`/`triangle`/`serge` 2x OS 折り返し）で現代 SF・ボス技の鋭い倍音変化を作れる。
- **胸に響く重低音補強**: **`dyn.subgen`** で入力低域から 1〜2 オクターブ下のモノラル芯サブを位相追従生成し、爆発・巨大足音・咆哮に重みを追加する。
- **スローモーション巨大化＆3 バンド仕上げ**: **`grain.stretch`**（`speed` と `pitch` 独立制御、0 でフリーズ／スクラブ、`loop: true` 対応）で打撃音や既存フォーリーを 3〜4 倍スロー巨大化でき、最終段前に **`dyn.multiband`**（LR4 3 バンド独立コンプ＋高域エキサイター）を挟むと AAA 寄りの迫力と抜けに整う（見本: `samples/impact-colossus-slow.se.json`）。

### 汎用パラメータ変調（`{ "mod": "<id>", ... }` + `mod.cv`）
- **すべての動的数値パラメータを別ノードでリアルタイム変調**できる。`mod.cv`（`sine` / `triangle` / `saw` / `square` / `sh` / `wander` / `chaos` の 7 波形・`loop: true` 自動周期同期）を 1 個置き、複数ノードの `freq`・`vowel`・`azimuth`・`drive` 等へ同時に繋ぐだけで、生き物のような同期ゆらぎや放電カオスが作れる。
- `source: "env"` を指定すると、任意の打撃・声・ノイズノードの音圧エンベロープ（`attack` / `release` / `gain`）でフィルタやパンや倍音を自律連動させられる。指数スケールでオクターブ単位に揺らしたいときは `"curve": "exp"` を使う。

### 3D 立体定位・壁越し／水中遮蔽（`space.binaural` / `space.occlusion`）
- **背後〜頭上〜耳元への立体移動**: **`space.binaural`** の `azimuth`（`-180〜+180°`）・`elevation`・`distance` を `keys` で動かすと、ITD（両耳時間差）・頭部影 LPF・耳介ピンナフィルタ・距離減衰が一体で働き、ヘッドホンで耳元を回る囁きや頭上通過が描ける（見本: `samples/magic-whisper-3d.se.json`）。
- **水中突入・壁越し・扉開閉・ヘルメット内**: **`space.occlusion`**（`material: wall | door | underwater | helmet | distant`）の `amount`（`0→1`）をアニメーションさせると、連続可変カットオフと環境固有共鳴で遮蔽変化を滑らかに描ける。

### アナログ質感・実機スピーカー・4-OP 本格 FM（`distort.tape` / `distort.cabinet` / `osc.fm4`）
- **VHS・ホラー・レトロ実機感**: **`distort.tape`**（磁気飽和・ワウ＆フラッター・ヘッドバンプ・ドロップアウト・ヒス）と **`distort.cabinet`**（`guitar_cab` / `megaphone` / `crt_tv` / `handheld` / `intercom` / `phonograph`）を重ねると、デジタル臭を一瞬で消し去る実在のローファイ／ホラー／筐体感が得られる（見本: `samples/retro-vhs-boss.se.json`）。
- **硬質金属・鐘・アーケード／ボス音**: **`osc.fm4`**（4 オペレータ・8 アルゴリズム `"0"〜"7"` ＋ OP4 自己帰還）は非整数比（`1.414` / `2.756` / `3.141` 等）で鋭い金属打撃・レーザー・重厚シンセベースを 1 ノードで作れる。

### 電気・液体・精密機械のマイクロ物理（`phys.electric` / `phys.liquid` / `phys.mech`）
- **高圧放電・テスラ・感電**: **`phys.electric`**（アーク脈動 `humFreq` ＋コロナスパーク `sparkRate` / `crackle`）を `mod.cv (chaos)` で変調すると生々しい雷撃・プラズマになる（見本: `samples/electric-tesla-zap.se.json`）。
- **水しぶき・ポーション注ぎ・滴り・煮え立ち・ぬかるみ**: **`phys.liquid`**（`model: splash | pour | drip | boil | mud`）は Minnaert 上昇気泡群と飛沫乱流で本物の液体挙動を描く（見本: `samples/foley-potion-pour.se.json`）。
- **ラチェット・歯車・銃器ボルト・スイッチ・時計**: **`phys.mech`**（`model: ratchet | gears | bolt | switch | clockwork`）の `rate` を加速／減速させると精密リロードや錠前・カラクリの連動感が出る（見本: `samples/mech-reload-lock.se.json`）。

### 和音導波管・トーン転写・アタック／持続分離（`pitch.resonator` / `spectral.match` / `spectral.split`）
- **任意の音を和音クリスタル／金属ハープへ変身**: **`pitch.resonator`**（9 種コード `major` / `minor` / `maj7` / `min7` / `sus4` / `dim` / `fifth` / `pentatonic` / `octave`）へ風や打撃や声を注ぐだけで幻想的な共鳴和音が鳴る（見本: `samples/foley-crystal-harp.se.json`）。
- **実録質感の自動クローン**: **`spectral.match`** は参照ノード `ref`（`audio.load` や物理モデル等）の平均スペクトルカーブを `in` へゼロ位相転写し、別音源の質感を自然に馴染ませる。
- **アタックと胴鳴りの独立コントロール**: **`spectral.split`**（STFT HPSS）で `transient`（瞬間打撃・クリック）と `tonal`（持続・倍音）を切り分け、片方だけ別エフェクトへ送ったり、`mode: "balance"` でキレ（`transientGain`）と響き（`tonalGain`）を自在に再調整できる。

### イベント演奏＆自由曲線エンベロープ（`seq.trigger` / `env.curve`）
- **任意音源のポリフォニック和音演奏・バースト連射**: **`seq.trigger`** へ `phys.modal` や `audio.load` を最大 4 系統（`in`〜`in4`）繋ぐと、ノート配列 `{ at, freq, dur, gain?, release?, pan?, src?, reverse? }` で音程シフト・マルチ音源切替・部分逆再生・ヒューマナイズ付きの連打やファンファーレを組める（見本: `samples/magic-shimmer-heal.se.json`）。
- **MSEG 自由曲線＆リズミカルゲート**: **`env.curve`** は `keys` で多段スウェルを描けるほか、`heartbeat` / `double_hit` / `swell_drop` / `stutter` / `tremolo_gate` を内蔵。入力 `in` を省略すると `{ "mod": "<id>" }` で他ノードを揺らす専用 MSEG 変調源にもなる（見本: `samples/ui-crystal-shatter-gate.se.json`）。

### 足音・噛み込み・粒子床・亀裂破砕の写実フォーリー（`phys.footstep` / `phys.crunch` / `phys.granular` / `phys.fracture` / `dyn.sculpt` / `filter.tilt`）
- **やってはいけない失敗**: ①砂利・土・木・岩に純粋正弦波を混ぜると電子音化する。②高域（8〜16kHz）を盛り過ぎると「ザリッ！」ではなく「シャーッ」という砂ヒスになる。
- **踏んだ瞬間に「ザリッ！」と噛み込むリアル砂利足音**: **`phys.footstep`**（着地瞬間の下降スウィープ噛み込み波内蔵）へ、歩容カーブ（`env.curve`）同期の **`phys.crunch (gravel_bite)`**（荷重急増で発火する角張り石噛み込み＆粗大 stick-slip ラチェット）と **`phys.granular`** を重ね、さらに **`dyn.sculpt`**（`midAttack: +5dB`, `highSustain: -4dB`）＋ **`filter.tilt`**（`biteDb: +3.5dB @ 1.8kHz`, `airDb: -4dB`）で 800Hz〜4kHz の噛み込み帯域へ重心を締めると実録級の生々しさに到達する（見本: `samples/foley-footstep-gravel.se.json`、`samples/foley-snow-crunch-walk.se.json`、`samples/foley-forest-leaves-walk.se.json`）。
- **電子音ゼロの木箱破砕・岩割れ**: **`phys.fracture`**（`wood_snap`/`bone`/`rock`/`ice_crack`/`glass_shatter`/`metal_tear`）は木・岩・骨から純粋正弦波を完全排除し、異方性の繊維引き裂き・低 Q 広帯域クラック・破片着地・砂塵スライドで生々しく砕く。**`noise.texture (wood_splinter)`**＋**`distort.grit (splinter)`**＋拡散マイクロモード IR の **`filter.body (wood_box)`** を重ねると圧倒的な実体破壊感になる（見本: `samples/foley-wood-rock-break.se.json`、`samples/impact-wood-crate-smash.se.json`、`samples/impact-boulder-shatter.se.json`）。

### 遠景反響キャノピー・屋外伝播・実在マイク・空気衝撃波（`space.canopy` / `space.outdoor` / `space.mic` / `filter.body` / `distort.air`）
- **近景ドライ保持＋遠景反響の奥行き**: **`space.canopy`**（`rain_city`/`deep_forest`/`mountain_valley`/`open_sea`/`stone_ruins`/`cavern_vast`）は目の前の音の輪郭を一切濡らさずに、20〜120m 先の街・森・渓谷で反響し続ける拡散環境壁を背後へ重ねる（`loop: true` 自動シームレス）。
- **屋外の地面反射＆空気吸収**: **`space.outdoor`**（6 地形）で地面 1 次反射・距離＆湿度空気高域吸収・遠景スラップ反射を 1 ノードで再現。
- **デジタル臭を消す仕上げ**: **`space.mic`**（6 モデル、ループ時は `roomTone: 0`）＋拡散 **`filter.body`**（600Hz 以下同相）＋至近距離衝撃波 **`distort.air`**（見本: `samples/explosion-shockwave-close.se.json`）。

### 4 層リアル雨・多層重厚風・炎・生体・装備ガタつき（`phys.weather` / `phys.wind` / `phys.fire` / `phys.organic` / `phys.rattle`）
- **地面跳ね返り＋遠景反響の 4 層リアル雨**: **`phys.weather`** の雨モデルは、近景多面着弾・**地面跳ね返り 2 次飛沫（`splashback`）**・水溜り液音（`puddle`）・移動雨筋・**遠景反響雨幕（`farEcho`）** を統合。硬面雨＋草木雨＋`noise.texture (water_trickle)`＋`space.canopy (rain_city)`＋`dyn.sculpt` で圧倒的な雨の複雑さが得られる（見本: `samples/ambience-rain-courtyard.se.json`、`samples/ambience-storm-rain.se.json`）。
- **様々な風が重厚に重なる非同期多層風**: **`phys.wind`**（`gale`/`canyon`/`blizzard`/`forest`/`eaves`/`vacuum`）は、22〜85Hz 大気圧サブ塊＋左右へ移動交差する 2 系統地形轟風＋非同期 4 声エオリアン渦鳴り＋高域表面シアー風を 1 ノード合成（`loop: true` 自動シームレス）。異環境を重ねると圧巻の重厚暴風・吹雪になる（見本: `samples/ambience-wind-gale-heavy.se.json`、`samples/ambience-blizzard-howl.se.json`）。
- **焚き火・松明・業火・火炎放射**: **`phys.fire`**（6 モデル、`loop: true` 自動シームレス、見本: `samples/ambience-bonfire-hearth.se.json`）。
- **鎖・甲冑・鍵束・硬貨・骨の装備音＆生体フォーリー**: **`phys.rattle`**（6 材質、見本: `samples/foley-knight-chain-walk.se.json`）と **`phys.organic`**（6 モデル、見本: `samples/impact-flesh-shell.se.json`）。

### SMS 正弦／残差リシンセ＆リアルタイム特徴量 CV（`spectral.resynth` / `mod.analyze`）
- **息やノイズのキレを壊さない変形**: 通常のピッチシフターでは声の息・摩擦・打撃ノイズが金属的に濁るが、**`spectral.resynth`** は STFT で正弦倍音（`tonalGain`）と無音程残差（`residualGain`）を分離し、倍音だけ `pitch`・`formant`・`inharmonic` で自在に変形しつつ残差のキレをそのまま保てる（見本: `samples/creature-resynth-stalker.se.json`）。
- **音の明るさやアタックを他ノードへリアルタイム連動**: **`mod.analyze`**（`feature: rms | centroid | flatness | onset | flux`）は音声から 0〜1 の特徴量 CV を抽出し、`{ "mod": "<id>" }` 経由でフィルタ・歪み・パン・ピッチを音楽的／物理的に自動追従させられる。

### エンジン／タービン・布／羽ばたきのリアル物理（`phys.motor` / `phys.cloth`）
- **乗物・メカ・推進**: **`phys.motor`**（`engine` / `turbine` / `servo` / `drone` / `saw` / `hover`）は `rpm` の動的加減速と `load` で加速・吹かし・ループアイドリング（`loop: true` 自動シームレス化）を描く（見本: `samples/vehicle-jet-spool.se.json`）。
- **布・羽ばたき・革・紙・鞭**: **`phys.cloth`**（`fabric` / `wing` / `paper` / `leather` / `whip` / `flag`）で空気変位＋張力スナップ＋繊維摩擦を統合合成（見本: `samples/creature-dragon-wings.se.json`）。

### シマー残響・幾何学マルチタップ・3D 初期反射（`space.shimmer` / `space.multitap` / `space.early`）
- **天界魔法・深淵ホラー残響**: **`space.shimmer`** は帰還ループ内で `+12st`（天界）／`+7st`（幻想）／`-12st`（深淵ホラー）へピッチシフトし続けるシマーリバーブ。
- **峡谷エコー・SF 残像**: **`space.multitap`**（`even` / `accel` / `decel` / `golden` / `pingpong` / `cluster`、最大 16 タップ）で音楽的・幾何学的な反射群を作る。
- **濁らない実在の部屋感**: **`space.early`**（鏡像法 1〜2 次反射：`booth` / `corridor` / `chamber` / `hall` / `cockpit` / `cave`）で残響テールを増やさずに空間の広さと距離感を付与。なお `space.early` / `space.room` / `space.convolve` / `space.plate` / `space.canopy` / `space.outdoor` / `space.mic` / `space.occlusion` / `space.diffuser` の空間系 9 ノードはいずれも共通エイリアス **`"preset"`** でプリセット指定できる。

### 異素材ハイブリッド融合・非線形ラダー・位相分散（`spectral.morph` / `spectral.gate` / `filter.ladder` / `filter.disperser`）
- **2 音源の STFT ハイブリッド合体**: **`spectral.morph`**（`blend` / `multiply` / `min` / `max` / `phase_swap`）で咆哮×タービン・風×水晶など 1 音源では出ないクリーチャー／SF 音を作る。
- **クリスタル倍音分解・ノイズ抽出**: **`spectral.gate`**（`gate` / `invert` / `crystal`）で主要倍音だけ残す／ノイズ成分だけ抜き出す演出が可能。
- **アナログ太み＆位相「ギュンッ！」アタック**: **`filter.ladder`**（2x OS 非線形 4 段 `tanh` ラダー＋自己発振）で太いアナログスイープを作り、**`filter.disperser`**（最大 48 段オールパス位相分散）を打撃やレーザーに掛けると現代 AAA 特有の濃密な位相アタックになる（見本: `samples/laser-dispersed-blast.se.json`）。

### マルチバンド歪み＆帯域別スペクトルダッキング（`distort.multiband` / `dyn.duckspectral`）
- **濁らない AAA 歪み**: **`distort.multiband`**（LR4 3 バンド独立 `clean`/`tube`/`soft`/`hard`/`fold`）で低域を濁らせず中域の迫力と高域の艶を独立制御。
- **大音量レイヤーの帯域干渉ゼロ化**: **`dyn.duckspectral`**（STFT 帯域別サイドチェイン）は `sidechain` が鳴っている周波数ビンだけピンポイントに `in` を退かせるため、轟音や羽ばたきの奥から咆哮・打撃・刃鳴りをポンピングせずクリアに抜かせる。

### 剣戟・抜刀・実銃・大砲・弓矢（`phys.blade` / `phys.ballistic`）
- **刃と刃の激突・鍔迫り合い・抜刀**: **`phys.blade`**（`katana_draw` / `steel_clash` / `parry_ring` / `dagger_slice` / `heavy_cleave` / `blade_scrape`）は接触点滑走によるピッチ変化・2 次減衰非調和鋼モード群・回転シマー・空力エッジ風切りを一体合成する。`edge` のソフト上限は **`1.0`** に収め（`--strict` 警告回避）、`intensity: 0` で待機させる条件付きレイヤーは安全に無音化される（Wave 22）。
- **RPG 剣戟・鍔迫り合い・ジャストパリィの実戦定石（自己改善ドッグフーディング知見）**:
  - **やってはいけない失敗**: ①無フィルタの `phys.blade`＋暗い `space.room (cathedral_stone)` だけでは `90〜160Hz` 低域ドン感が初撃の鋼エッジを鈍らせ、末尾に 500ms の低域残響泥が残る。②`phys.modal (metal)` をそのまま伸ばすと Mode-0 単一正弦波ライン（`+20〜28dB` の電子ピー音／金属パイプ鳴り）になる。③`phys.blade (steel_clash)` は 3〜12ms に固定の多段チャタリングを内蔵するため、純粋な単発ジャストパリィ（`just_parry`）へそのまま混ぜると濁る。
  - **硬質な鋼エッジ＋引き締まった質量設計**: `phys.blade` 後段へ `24dB/oct HPF`（通常剣 `180〜280Hz`、パリィ `320〜420Hz`、大剣 `105〜150Hz`）を入れ、別途短い `180〜550Hz`（減衰 50〜75ms）の鋼質量コアを重ねて `Bass+LowMid` を通常剣 `5〜8%`・大剣 `15〜22%` に整えると、鈍器にならず「ガキィィン！」と刃先が噛み合う。
  - **鍔迫り合いと弾き抜けのメリハリ**: Act 2 の刃擦れ（`blade_scrape`＋`phys.friction (stick_slip)`）は砂嵐壁にせず Act 1 主ピークより `-3.5〜-6dB` 抑え、通常剣は `1.5〜5kHz` のうねり＋`6〜14kHz` の微細火花 `noise.crackle`、大剣は `600Hz〜2.8kHz` の粘る重鉄摩擦へ帯域を分ける。
  - **電子音ゼロのうなる鍛造鋼リング（写実フォーリー vs アニメ・JRPG 高音きらめき）**:
    - **アニメ・JRPG 向け高音きらめき鋼剣戟（「カキィィィン！／ガキィィィン！／キィィィィィン！」— 人間キャリブレーション知見）**: 強い `spectral.soothe (hard, depth 10+ dB)` を掛けるとアニメ・ゲームで期待される高い金属衝突の鳴りが死んで乾いた砂ノイズ寄りになる。高音鋼を美しく歌わせるには、①**5 声の無理数比 `phys.modal (metal)`**（例：`0.97 / 1.19 / 1.63 / 2.27 / 3.11` や `1.07 / 1.31 / 1.79 / 2.47 / 3.31` — 単純整数比 `4/3` 等を避けて鐘化を防止）に段階 RT60 倍率（高音側ほど長め）と `24dB/oct` Mode-0 HPF を当て、②`spectral.soothe` は軽めの `soft`（`depth: 4〜5.5dB, sharpness: 6〜7, mix: 0.55〜0.65`）＋低ダンプ `space.plate (steel_plate, damp: 0.06, lowCut: 500)` で高域倍音の伸びを保ち、③**`mod.chorus` や大きな `pitch.freqshift`（`shiftHz 12〜16Hz` / `stereoOffset 7〜8Hz`）は全倍音が同周期 14〜16Hz でうねる人工トレモロになるため避け、必要なら `shiftHz: 0, stereoOffset: 1.5〜2.2Hz` の極低速ドリフトに留める**。3 バリアントは重心音域ラダー（例：大剣 `~4.1kHz`＋低域ショック／王道 `~5.0kHz`／ジャストパリィ `~6.1kHz`＋`AIR 20%+`）で明確に描き分ける。
    - **写実フォーリー寄り鍛造鋼**: 控えめな余韻が欲しいときは `phys.modal (metal)` 2〜3 系統デチューン＋`24dB/oct`〜`48dB/oct` HPF＋強めの `spectral.soothe (hard)`、**`filter.corpus` を使う場合は必ず `spectral.soothe` の上流**へ置く。
  - **澄んだジャストパリィ＆カウンター一閃**: Stage 1 は `steel_clash` を `16ms` 程度で短く切るか `parry_ring`＋3 系統非調和モーダル＋極短 `400〜850Hz` 接触コアで単発「キィィィン！」へ純化し、Stage 2 は `400Hz〜4kHz` の鋭い空力風切り＋`dagger_slice`＋下降コム剪断で `PhoneLoss < 3dB` とキレを両立する。
  - **空間とマスタリング仕上げ**: 残響泥を防ぐため並列の HPF 付き `space.early (hall)`＋`space.reverb` を使い、高域金属トランジェントの ISP 超過（`W_CLIPPING`）には **`dyn.limiter` の `"truePeak": true`**（4x オーバーサンプリング True Peak 制限）を使う。
- **実銃・散弾銃・狙撃弾・大砲・強弓**: **`phys.ballistic`**（`pistol` / `rifle` / `shotgun` / `sniper_crack` / `cannon` / `bow_release`）は超音速 N 波・銃口ガス膨張爆風・機関部金属リコイル・屋外スラップ反射・重力加速バウンド真鍮空薬莢を一体合成する。屋外では `space.outdoor`＋`space.canopy`、屋内では `tail: 0.14` にして **`space.room (concrete)`** へ通すと圧倒的な空間実在感が出る（見本: `samples/weapon-rifle-shot-casing.se.json`、`samples/weapon-gunshot-corridor.se.json`）。

### 海岸の波・渓流・滝・水中・建築空間・共鳴抑圧（`phys.water` / `space.room` / `spectral.soothe`）
- **連続大型水環境ループ**: **`phys.water`**（`ocean_surf` / `mountain_stream` / `waterfall` / `underwater` / `river_rapids` / `harbor_lap`、`loop: true` 完全シームレス）は静水圧サージ・左右掃引する多層砕波乱流・引き波の泡フィズ・24 声非同期 Minnaert 気泡コーラスを合成する（見本: `samples/ambience-ocean-waves.se.json`、`samples/ambience-mountain-stream.se.json`）。
- **壁材別 3D 建築ルーム空間**: **`space.room`**（`concrete` / `wood_hall` / `tiled_bath` / `cathedral_stone` / `cavern` / `metal_hangar` / `small_booth`、`loop: true` 対応）は 12 タップ 3D 鏡像初期反射・平行壁フラッター・距離減衰・壁材吸音 FDN 残響を 1 ノードで再現し、`space.outdoor`・`space.canopy` と合わせて屋内外の全空間表現を網羅する。
- **耳障りな電子音・金属リングの自動除去**: **`spectral.soothe`**（STFT 局所基準動的共鳴サプレッサー、`soft` / `hard` / `delta`、`loop: true` 対応）をフォーリー・破砕・咆哮・剣戟・銃声・外部 WAV 加工の後段に挿すと、狭帯域の人工的なピークだけを滑らかに抑え生々しさを一段引き上げられる。
- **非線形声帯の生物咆哮**: `phys.vocal` の新パラメータ **`bifurcation`**（仮声帯の周期倍化・カオス分岐唸り）・**`mucus`**（濡れた喉粘膜ラトル）・**`chest`**（巨大胸郭＋鼻腔共鳴）を有効化すると、ライオン・熊・恐竜級の生体迫力が得られる（見本: `samples/creature-monster-roar.se.json`）。

### 陶器・磁器破壊・中空竹打撃・静謐な細流（自己改善ドッグフーディング知見）
- **陶器・磁器・小型硬質破片**: `phys.modal` の `tonality` を低く（0.14〜0.30）すると内部の無音程接触ノイズが 60〜200Hz まで全帯域出力され、小型破片に低域の泥が混ざる。小型硬質破片の系統には必ず後段へ **24dB/oct HPF（680〜1000Hz）** を入れる。初撃（0〜75ms）は単発ショックに留めず 1.8〜9kHz の鋭い破断クラックを 3〜5 発重ね、後半の転がり収束は 4 種以上の非調和ピッチ分散＋`seq.repeat` 加速減衰で木琴化・同音程反復（`tonalSpikeRepeatCount = 0`）を根絶する。
- **中空の竹筒・木打撃（`filter.corpus` 活用）**: `phys.modal (wood)` 単体では単一基音が伸びて塩ビ管・シンセ共鳴音になりやすい。極短減衰の白色ノイズ励振パルスを **`filter.corpus`（`material: "tube"` / `"marimba"`）**＋`phys.modal (wood / stone)` へ並列供給し、後段の `spectral.soothe` で狭帯域の孤立ピークを丸めると乾いた中空打撃「カコーン」が得られる。
- **静謐な庭園細流と雨粒（定常ノイズ壁と水槽チャープの回避）**: `noise.texture (water_trickle)` 自体が 500Hz〜4kHz の高密度な上昇気泡チャープを出すため、静かな細流の主軸にせず **`phys.water (mountain_stream, bubbles: 0.02〜0.05)`** を基盤にする。`phys.bubble` は高音量・高密度にすると水槽や排水溝の「ポコピコ」音になるため極控えめに留め、疎な `phys.liquid (drip)` と 7kHz 帯の繊細な `noise.crackle`（`AIR 2〜5%` 目安）で粒立ちと空気感を両立させる。
- **ゲイン・True Peak・バリアント音量統一の落とし穴**:
  - `filter.body` は狭帯域・膜共振入力に対し `+10〜+15dB` の大幅な共振ブーストを起こすため、上流ゲインを `-15〜-20dB` 程度に下げて `Layers Sheet` の `pk/eff` で必ず確認する。
  - 高域比率の高い破砕・磁器・金属トランジェントは通常のサンプルピーク制限だと True Peak を超過しやすいため、**`dyn.limiter` へ `"truePeak": true`**（4x オーバーサンプリング制限・Wave 22）を設定すれば `ceiling: -1.4〜-1.8` のまま安全に `-1.0dBTP` 以下を守れる。
  - 材質・床材・天気など複数バリアントを持つグラフは `segraph compare --all-variants` で確認し、**全バリアント間の体感ラウドネス差を `±1.5〜2.0 LUFS` 以内**へ揃える。

### カードゲーム・ブースターパック開封・デッキ操作（`phys.card` / `phys.foil`）
- **やってはいけない失敗**: ① `phys.card` の `riffle` / `bridge` を `env.adsr` で途中切断するとカード枚数や最終着地が消失する。必ず **`spanSec`**（適用対象：`slide` / `flip` / `riffle` / `bridge` / `fan` / `overhand`、総尺の約 84〜86% 上限）を `duration` と連動させて指定し、`mix.layers` の `offset` と同期する。② `overhand`（手持ちシャッフル）や `fan`（扇展開）に `tap_stack` / `bridge` を流用すると盤面の低域キックが混ざるため、専用アクション（`overhand` / `fan`）を使う。③ パック開封の `pop_open` を引き裂き途中に重ねると埋もれるため、`pop_open` 内部の約 `24 / speed` ms（`8〜45ms`）リード（握りクシャッ）を踏まえ **`tear` の終了時刻の約 5ms 前〜直後**へ `offset` 配置すると切り抜け後にポップ頂点が独立して炸裂する。
- **カード操作の材質・盤面設計（`phys.card`）**:
  - 9 アクション（`slide` / `flip` / `place` / `riffle` / `bridge` / `fan` / `overhand` / `tap_stack` / `flick`）× 4 スリーブ（`paper` / `matte` / `gloss` / `rigid`）× 4 盤面（`playmat` / `felt` / `wood` / `glass`）を組み合わせる。
  - 連打頻度の高いドロー・配置・ホバーは **`--variations 6`** 以上（`seed` 変更）を量産し、通常操作 `-20〜-17 LUFS`、ドラッグ連動ループ（`card-slide-loop` / `card-pack-drag-loop`）は **`-22〜-21 LUFS`** 基準に整える（なお `soft` と `slam_ace` のように意図的な強弱差を持たせるバリアントは 3〜4 LU 程度の差を許容）。
  - レア／SSR 公開演出を BGM の調や独立音量スライダーと組み合わせる本番構成では、物理音（`card-flip` の `common`）と演出チャイムを別ファイル・別バスで管理するのが最も柔軟。
- **パック開封＆フィルム包装（`phys.foil`）**:
  - 4 アクション（`tear` / `peel` / `crinkle` / `pop_open`）× 4 材質（`mylar_foil` / `cellophane` / `kraft_paper` / `wax_pack`）。連続ループ用途には `slide` / `tear` / `peel` / `crinkle` を使い（単発系は周期反復動作）、スワイプ連動の途中停止・再開には `card-pack-drag-loop`（`loop: true`）＋終端到達時の単発 `pop_open` 構成が実戦的。高域座屈ピークの ISP 超過を防ぐため、強クシャつき系には `dyn.limiter` へ `"truePeak": true` を推奨する。
  - 見本ライブラリ（14 種）: `samples/card-draw.se.json` / `card-flip` / `card-place` / `card-place-wood` / `card-flick-discard` / `card-fan-spread` / `card-stack-tap` / `card-slide-loop` / `card-shuffle-riffle` / `card-shuffle-overhand` / `card-pack-tear` / `card-pack-peel` / `card-pack-crinkle` / `card-pack-drag-loop`。

### ループ環境音（Ambience Loop）
- `audio.loop: true` にするとレンダラが自動で 2 周プリロールを行い、`noise.color`・`noise.crackle`・**`noise.texture`**・`mod.lfo (random)`・`mod.cv`・`env.curve`・`phys.motor`・`phys.granular`・`phys.weather`・**`phys.wind`**・**`phys.water`**・`phys.fire`・`phys.rattle`・**`phys.card`**・**`phys.foil`**・**`space.canopy`**・**`space.room`**・`space.mic`・**`dyn.sculpt`**・**`spectral.soothe`**・`mod.chorus` / `mod.phaser`・`grain.scatter`（`distribution: "uniform"`, `ampDecay: 0`）・`grain.stretch`・`seq.repeat` も周期シームレスに折り返して振る舞う。`space.mic` をループへ通す場合は `roomTone: 0` にする。
- `loop: true` のプリロール環境下で `env.curve` を使ってループ境界を整形するときは、秒指定 `keys`（境界で大きな段差を起こしやすい）ではなく **正規化時間 `t` 式**（例: `smoothstep(0, 0.04, t) * smoothstep(0, 0.04, 1 - t)`）を使う。
- `loop: true` のマスターバスへ連続水流・雨層ごと `space.canopy` を通すと末尾側に非対称な RMS 差が出やすいため、単発イベントブランチ側（末尾フェード前）へ配置する。なお確率的な水・雨ループでは純粋な定常ピンクノイズ単体でも `loopSeam.spectralDiff` が `0.37〜0.48` 程度の統計下限を持つため、`SeamRms < 0.5dB`・`SeamSpec <= 0.45` を実用基準にする。
- `mod.lfo` の `rate` は `rate * duration` が整数になる値（例: `duration: 2.0` なら `rate: 0.5, 1.0, 1.5, 2.0, 3.0`）にし、`dyn.limiter` の `fadeOut` は必ず `0` にする。
- `space.width` の `haasMs` をノイズへ大きく掛けるとモノラル位相打ち消し（`W_PHASE_CANCEL`）が起きるため `haasMs: 0` にし、広がりは `space.reverb` で付ける。

---

## 4. ゲーム連携・一括ビルド・品質ゲート（Phase 4）

- **マシンガン防止バリエーション量産**:
  `segraph render hit.se.json --variations 4 --codec ogg --export --format godot --codegen gd --out game/audio`
  （`seed` 変更＋微小ピッチ揺らぎで連打時の機械感を防ぎ、Godot 4 なら `AudioStreamRandomizer` `.tres` も自動生成）
- **プロジェクト一括ビルド（カテゴリ別 LUFS 統一＋キャッシュ＋予算ガード＋孤児自動掃除＋出力先分離）**:
  `segraph build segraph.config.json [--codegen-out ../src/audio/seCatalog.ts] [--no-prune] [--watch] [--strict]`
  （`segraph.config.json` に `"codegenOut": "../src/audio/seCatalog.ts"` を書くと Vite / Next.js 向けに音声バイナリ `public/audio` と生成 TS コードを分離でき、コーデック変更や削除で残った前回マニフェスト記載の古い生成物だけを安全に自動掃除する。生成される `SePlayer` は Safari OGG 非対応時の自動コーデック選択・`decodeAudioData` フォールバック・`destination` 外部バス接続・マスター／カテゴリ別音量＆ミュート・`inFlight` 重複排除・連打スロットリング・ポリフォニー上限・Safari `interrupted` 復帰を標準装備）
- **Audio Sprite 統合**:
  `segraph pack ui_dir/ --out game/audio --name ui-sprite --codec all --gap 50 --normalize -16 [--codegen-out src/audio/seCatalog.ts]`
- **品質スコア・監査・比較シート・試聴・自動修復・単一 HTML サウンドボード（全コマンド `--all-variants` / `--variant` 一貫対応）**:
  - `segraph compare my-se.se.json --all-variants [--loop] [--zoom 0:0.25]`（全バリアントの WAVE + SPEC + LTAS + クロスバリアント LUFS 差 + スコアを同一時間軸で 1 枚の PNG へ縦並び比較。生 WAV 比較時は `--loop` でループ解析に対応）
  - `segraph play my-se.se.json --all-variants` / `--variant <name>`（OS ネイティブ連続試聴）
  - `segraph score my-se.se.json --all-variants --min-score 80`（0〜100 点・S/A/B/C/D 採点、`W_TAIL_RESURGENCE` / `W_TONAL_REPEAT` および非調性フォーリー／ループ内の狭帯域スパイク反復と発生時刻 `@...ms` 連動。`seq.notes` 主体のファンファーレ等は `持続音程` として区別表示）
  - `segraph audit segraph.config.json [--all-variants] [--max-variant-lufs-diff 3.0] [--no-normalize] --strict`（`segraph.config.json` の `inputs[].category`・`variants`・`loudness` 正規化後 LUFS・`codec` 準拠ファイルサイズ予算・警告箇所 `path`・クロスバリアント LUFS 乖離を一括監査）
  - `segraph fix my-se.se.json`（クリップ・DC・末尾ブツ切れ・先頭無音を CST 最小差分で安全修復）
  - `segraph preview my-se.se.json --all-variants --out out/soundboard.html [--fx slash.fx.json]`（外部通信ゼロの単一 HTML 試聴ボードでデフォルト＋全バリアントを一覧比較）

---

## 5. 商業納品・ミドルウェア差分同期・サウンドファミリー基盤（Wave 25）

- **商業納品 WAV（32-bit Float / TPDF ディザ / BWF+iXML+smpl+cue / UCS 命名 / 同期ステム）**:
  ```sh
  segraph render hit.se.json --dry --bit-depth 32f --dither tpdf --metadata --ucs --creator SEGR --stems --strict
  ```
  - `output.wav` は `bitDepth: "16" | "24" | "32f"` と決定的 TPDF ディザ `dither: "none" | "tpdf"` に対応（CLI 上書き可）。
  - `--metadata`（既定有効、`--no-metadata` で従来の 44B 素 WAV）は BWF `bext` v2・UCS/SEGRAPH `iXML`・`smpl` ループ点・`cue `/`LIST/adtl/labl` マーカーを埋め込み、書き出し直後にチャンク整合性を自己検証する。
  - `--stems [busId]` は指定 `mix.layers` の各レイヤーを時間軸・パン・オフセット一致で個別 WAV 出力し、後段非線形処理の有無（`preMasterSumExact`）を `stems-manifest.json` へ記録する。
- **試聴専用 Soft-Proof（制作時のみ鳴らし納品時は自動バイパス）**:
  - 下流空間や仮ダッキング確認用のノードに `"monitorOnly": true` を付与しておくと、通常の制作試聴では鳴りつつ、`render --dry` / `build` / `sync` / Export Studio（`renderMode: "export"`）で自動的にバイパスされた純粋ドライ素材が書き出される。
  - `--soft-proof combat_bus|combat_ducked|ui_clean|outdoor_3d|handheld_speaker|<downstream-context.json>` で通常試聴レンダリングへ下流バス通過後のプレビューを適用できる（`--dry` / `--export` では自動無効化）。
- **所有権宣言型 Wwise / FMOD 3-Way 差分同期**:
  ```sh
  segraph render hit.se.json --export --format wwise --out out/wwise
  segraph render hit.se.json --export --format fmod --out out/fmod
  segraph sync segraph.config.json --target wwise --project ./WwiseProject --out out/sync [--apply] [--resolve-conflicts segraph|middleware]
  ```
  - 既存 Wwise `.wwu` / FMOD Metadata XML を読み取り専用でスキャンし、イベント逆参照一覧・参照中の削除保護（`orphan_referenced`）・共有パラメータ（`volumeDb` 等）の 3-Way 衝突検出・下流バス文脈（`downstream-context.json`）抽出を安全に行う。
- **サウンドファミリー基盤（外部ハッシュピン留め `parts`・音響契約・直交スロット 2D マトリクス）**:
  - `parts.<name>` はインライン定義に加えて外部参照 `{ "from": "../parts/weapons.se.json", "part": "ironSwordExciter", "sha256": "<hash>", "contract": { "peakDb": [-14, -1.5], "centroidHz": [800, 6500], "maxDurationMs": 900 } }` をサポート（不一致は `E_PART_HASH`、循環は `E_CYCLE`）。
  - `segraph part lock <file> --apply` で外部参照ハッシュを更新、`segraph part flatten <file>` で単一配布 JSON へ展開、`segraph part extract <dir> --json` で共通サブグラフ候補を抽出。
  - 直交スロット定義 `*.family.json`（例: `examples/family-combat/combat-impacts.family.json`：武器 3 種 × 材質 3 種 = 9 セル）で全組合わせを検証・2D 弁別マトリクス PNG＋単一 HTML 試聴盤出力・影響範囲分析・横断 CST 相対編集を実行できる:
    ```sh
    segraph family validate combat-impacts.family.json
    segraph family matrix combat-impacts.family.json --out out/family --strict
    segraph family impact combat-impacts.family.json --part weapons.se.json:ironSwordExciter
    segraph family table examples/family-combat/archetypes/ --set masterGain=-1.5 --apply
    ```
  - マトリクスで音色衝突（`collisions`）や共有パーツ音響契約違反（`part_contract_violation` vs `composition_failure`）を自動切り分けし、ファミリー全体の聴き分け品質を保証する。
