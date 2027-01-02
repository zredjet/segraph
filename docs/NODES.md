# segraph ノード一覧

このファイルはノード定義から自動生成されます（`pnpm docs:nodes`）。手で編集しないでください。

## 値の書き方

```text
値の書き方:
  - 定数参照: params / vars の値を "$名前" で参照（例: "$pitch", "$breakAt"）。int 型・notes[].at・keys 時刻も定数式可（例: "$seed + 1", "$breakAt * 0.75"）。
  - 計算変数 vars: トップレベル "vars": { "breakAt": "clamp($stress * 0.21, 0, 0.35)" } で共通式を一元化（vars 同士の参照可）。
  - バリアント尺上書き: "variants": { "short": { "audio": { "duration": 0.75 }, "size": 0.5 } }
  - アニメーション・変調（時刻はすべて秒、動○パラメータで使用可）:
      tween: { "from": 180, "to": 45, "start": 0, "end": 0.08, "ease": "outExpo", "curve": "exp" }
      keys:  { "keys": [[0, 400, "outExpo"], [0.06, 3600, "inQuad"], [0.28, 320]], "curve": "exp" }
      mod:   { "mod": "cv1", "base": 600, "amount": 1800, "source": "wave", "curve": "linear" }
      ease 14 種: linear, inQuad, outQuad, inOutQuad, inCubic, outCubic, inOutCubic, inExpo, outExpo, inBack, outBack, outElastic, outBounce, step
  - 式（数値・音程・音量式）:
      定数: PI, TAU, duration, sampleRate / 時間変数: s (秒), t (0〜1 正規化)
      関数: min, max, clamp, mix, remap, abs, sign, floor, ceil, round, fract, mod, pingpong, sqrt, pow, exp, log, sin, cos, step, smoothstep, hash, semi, cents, midi, db, ms, note
      例: "semi($pitch, 7)", "note('E6')", "db(-6)", "ms(15)", "440 + 20 * sin(t * TAU * 4)"
```

## 一覧

| 種類 | 説明 |
|---|---|
| `osc.basic` | 基本波形発振器（sine / triangle / saw / square / pulse）。PolyBLEP アンチエイリアスと FM 入力に対応 |
| `osc.fm` | 2 オペレータ FM シンセサイザー（比率・変調指数・自己フィードバック・指数減衰付き）。金属・ベル・レーザー・SF 音用 |
| `osc.fm4` | 4 オペレータ・8 アルゴリズム＋OP4 自己帰還を備えた本格 FM シンセ（金属打撃・鐘・硬質レーザー・アーケード／ボス SE 用） |
| `osc.supersaw` | 最大 9 ボイスを微細デチューン＆ステレオ配置して重ねるユニゾン厚音発振器（魔法詠唱・チャージ・ボス演出・SF ビーム用） |
| `osc.additive` | 最大 32 本の倍音を個別に合成し、スペクトル傾き・奇偶バランス・非整数ストレッチ・シマーを時間変化させられる加算モーフィング音源 |
| `osc.wavetable` | 14 バンク×10 種ワープ（Sync/Bend/Mirror/Quantize/FM from B/AM/RM）＋最大 9 声 Hyper Unison を備えた Serum 流ウェーブテーブル音源 |
| `osc.spectral` | Serum 2 / Vital 流スペクトル・オシレータ。ピッチ独立フォルマントシフト・インハーモニック金属化・シェパード無限上昇/下降・スペクトルコム・プラズマブラーを 1 ノードで自在に彫刻する |
| `osc.granular` | Serum 2 Granular Oscillator 流のピッチ追従シンセ・グラニュラー発振器。内蔵 6 テクスチャまたは任意の入力音声を微細グレインへ分解・和音拡散し、結晶霧・魔法オーラ・ワープ雲を 1 ノードで生成する |
| `osc.swarm` | Phase Plant / Pigments 流の最大 16 声スーパーハーモニック＆カオス群発オシレータ。デチューン〜コード〜金属・虫群・異星コーラスまで 1 ノードで圧倒的な厚みと有機ドリフトを生み出す |
| `osc.vector` | Prophet VS / Wavestation / Serum 2 流の 2D 4 隅ベクトル・モーフィング発振器。NW/NE/SW/SE に 4 種の音色コアを配置し、X/Y 座標と内蔵軌跡オービットで滑らかに 2 次元ブレンドする |
| `osc.karplus` | Serum 2 / Pigments / Rings 流のシンセ・ウェーブガイド物理発振器。内蔵 6 励振器または外部 exciteIn で弦・金属棒・結晶管を鳴らし、stiffness（剛性分散）と sustain（弓引き／連続励振）を自在に操る |
| `osc.westcoast` | Buchla 259 / Make Noise DPO 流の West Coast コンプレックス発振器。リニア TZFM（音程の芯を保つ金属・有機倍音）＋多段ウェーブフォルダ＋バクトロール LPG を 1 ノードに統合し、有機パーカッション・SF ベル・サイバープラックを作る |
| `osc.subharmonic` | シネマティック・サブハーモニック＆ブラーム重低音エンジン（Trautonium / Subharmonicon 流）。分数倍音列 f/2..f/6＋位相固定サブサイン＋ブラス共鳴＋ピッチドロップでモノラル耐性の高い重低音・ボス登場・巨大メカ音を作る |
| `osc.resynth` | Serum の Audio→Wavetable 再合成ノード。任意の入力音（WAV・剣戟・声・物理モデル）を FFT 解析して複数フレームのウェーブテーブル化し、任意ピッチ・スキャン位置・ワープ・ユニゾンで演奏する |
| `osc.chiptune` | レトロ 8-bit / PSG 音源（NES パルス 12.5/25/50%・4bit 三角波・GB 波形・15bit LFSR ノイズ） |
| `noise.color` | カラーノイズ／ベルベットノイズ音源（white / pink / brown / velvet）。爆発の轟音・風切り・打撃に使う |
| `noise.crackle` | 疎なパチパチ・火花・瓦礫・爆発クラックル・無線ノイズ音源（低密度 2Hz から高密度まで対応） |
| `noise.texture` | 細かい砂利・乾砂・流れ水・木屑擦れ・布擦れ・空気粒塵・噴気・遠景ざわめきなど現実の微細雑音 8 種を生成する（loop: true シームレス対応） |
| `noise.synth` | Serum の Noise Oscillator 流アタックトランジェント＆ピッチ追従ノイズ音源。打撃の芯・火花・デジタル粒子を重ねるほか、osc.wavetable.fmIn へ送って FM from Noise にも使える |
| `phys.modal` | モーダル共振音源（metal / glass / wood / stone / bell / ice）。打撃音や外部励振でリアルな材質感を合成する |
| `phys.membrane` | 円形膜の物理共振モデル（衝撃ピッチドロップ付き）。太鼓・爆発の腹打ち胴鳴り・重打撃・盾受け用 |
| `phys.pluck` | Karplus-Strong 物理弦モデル。弓の弦・金属ワイヤー・弾き UI・魔法のハープ等を合成する |
| `phys.bubble` | ミンナート気泡物理モデル（上昇チャープ泡）。水滴・水中泡・スライム・ポーション・魔法の粒に使う |
| `phys.friction` | stick-slip（固着と滑り）による連続摩擦・擦れ・軋みの物理モデル。抜刀の金属擦り・重い石扉・ドアの軋み・砂利や雪の踏みしめに使う |
| `phys.vocal` | 声帯パルス・仮声帯グロウル・気息ノイズ・動的フォルマント声道による発声物理モデル（モンスター咆哮・獣・幽霊・鳥虫用） |
| `phys.pipe` | エアジェット／リード／リップ励振と導波管共鳴管による物理モデル（角笛・笛・蒸気噴出・火炎放射・ホイッスル用） |
| `phys.electric` | 高圧アーク放電・テスラコイル・感電スパーク・プラズマバズを合成する電気放電物理モデル |
| `phys.liquid` | Minnaert 気泡群＋飛沫乱流＋空洞共鳴による連続流体物理モデル（水しぶき・注ぎ・滴り・煮え立ち・ぬかるみ用） |
| `phys.mech` | ラチェット・歯車・銃器ボルト・スイッチ・時計仕掛けのクリック連鎖と金属筐体共振を生成する機械物理モデル |
| `phys.footstep` | 広帯域地面衝撃・着地瞬間の石噛み込み『ザリッ！』咬合アバランチ・中域剪断・細かい砂利雑音・転がり小石＋8 路面／5 靴種／5 動作のリアル足音物理モデル |
| `phys.granular` | 荷重 pressure と擦り速度 shear で角張り石の噛み込みアバランチ・粗大 stick-slip 摩擦・微細グリット雑音を合成する物理粒体音源 |
| `phys.fracture` | 前兆のミシミシ亀裂→主破断ショック→大小破片の飛び散り＆着地バウンスを 1 ノードで連続合成する多段破壊物理モデル |
| `phys.crunch` | 荷重で砂利・凍雪・落ち葉・骨・木片・甲殻が噛み合って『ザリッ・ザクッ・バリッ！』と潰れる瞬間を専用合成する噛み込み物理モデル |
| `phys.motor` | rpm 動的制御によるエンジン・ジェットタービン・メカサーボ・ドローン・チェーンソー・ホバーの回転物理モデル |
| `phys.cloth` | 布・羽ばたき・紙・革・鞭・旗のはためきを空気変位＋非線形張力スナップ＋繊維摩擦で合成する物理モデル |
| `phys.organic` | 斬撃・打撃の肉厚ヒット、スライム／沼のぬめり、甲殻粉砕、呼吸、心音を合成する生体・粘性物理モデル |
| `phys.weather` | 4 層リアル雨（近景多面着弾・地面跳ね返り 2 次飛沫・水溜り流し水・遠景反響雨幕）および突風・雷鳴・雹・波打ち際を物理合成する（loop: true シームレス対応） |
| `phys.wind` | 大気圧サブ塊・左右移動する 2 系統轟風・非同期 4 声エオリアン渦鳴り・高域シアー鞭風を幾重にも重ねる重厚風物理エンジン（loop: true シームレス対応） |
| `phys.water` | 海岸の打ち寄せ＆明確な引き波（バックウォッシュ＋濡れ小石転がり）・渓流・滝・水中・急流・港のさざ波を合成する（loop: true 自動シームレス） |
| `phys.fire` | 焚き火・松明・業火・火炎放射・ガスバーナー・残り火を対流炎圧・燃焼乱流・薪パチパチで物理合成する（loop: true 自動シームレス） |
| `phys.rattle` | 鎖・甲冑・鍵束・硬貨・骨・ガラス片など複数の硬質パーツがぶつかり擦れ合う装備・ガタつき物理モデル（loop: true 対応） |
| `phys.blade` | 広帯域硬鋼激突ショック・3 連チャタリング・非線形たわみ 14 密結合モード・刃擦れ・空力風切りを一体合成する剣戟・抜刀・刃物物理エンジン |
| `phys.ballistic` | 超音速 N 波クラック・銃口ガス膨張爆風・ボルト/スライド金属リコイル・屋外スラップ反射・空薬莢バウンドを一体合成する物理発砲エンジン |
| `phys.debris` | 瓦礫・ガラス片・木片・金属ボルト・貝砂・氷片が複数サイズで多点落下し、重力バウンド＆転がり収束する物理カスケードモデル |
| `phys.crowd` | 酒場のざわめき・大歓声・拍手・軍隊行進・羽虫の大群・鳥の群れを複数個体の非同期エージェントで合成する群集エンジン（loop: true 自動シームレス） |
| `phys.bowed` | Helmholtz スティックスリップ弓摩擦と導波管弦で擦弦・ホラー水琴・張力ワイヤー・弓引き絞りを合成する物理音源（loop: true 自動シームレス） |
| `phys.pneumatic` | 圧縮空気・蒸気・油圧ピストン・SF エアロック・ガス漏れを音速ノズル噴流とバルブ機械音で合成する流体物理エンジン（loop: true 自動シームレス） |
| `phys.fauna` | 小鳥のさえずり・猛禽遠鳴き・夜のコオロギ・夏の蝉時雨・湿地の蛙合唱・フクロウを物理発声モデルで合成する自然生態エンジン（loop: true 自動シームレス） |
| `phys.card` | 厚紙・スリーブ入りカードのスライド・めくり・配置・リフル・ブリッジ・ファン展開・オーバーハンド・山札揃え・指弾きを合成するカード物理フォーリーモデル（loop: true 連続アクションは完全シームレス、単発系は周期反復対応） |
| `phys.foil` | TCG パック袋（アルミ蒸着・クリア PP・クラフト紙・ワックス紙）の引き裂き・シール剥離・クシャつき座屈・開封ポップを合成する薄膜物理モデル（loop: true 連続アクションは完全シームレス、pop_open は周期反復対応） |
| `phys.object` | 振動位相・振幅・打点選択的物理制振を継続保持する共有共鳴体。seq.exciter や内蔵バウンス／雪崩・decompose 共振表を単一パスで鳴らす |
| `phys.surface` | 空間座標（mm）に固定された 3 層サーフェス（帯域制限粗さ・歯列・摩耗ディフェクト）を接触軌跡で走査し、往復一致・摩耗変化する摩擦／励振音を生成する |
| `seq.notes` | 音名・時刻・長さの列からメロディやアルペジオを合成する。コイン・UI 決定・エラー音・ファンファーレ用 |
| `seq.trigger` | 任意の上流ノード（物理モデル・シンセ・WAV、最大 4 音源）を時刻・音程・パン・逆再生付きでポリフォニック演奏／連射展開する |
| `seq.repeat` | 入力音声を加速・減速・一定間隔で繰り返し配置するバウンス／連打ノード。跳ねる石・転がるコイン・足音・連続ヒット用 |
| `seq.exciter` | イベント単位で Hertz 接触則・安定 ID シード・カスケード発火・LOD 縮約により物理励振や同期 CV を生成し、下流の共有共鳴体へ単一イベント列を渡す |
| `grain.scatter` | 入力音声（最大 4 種の混在ソースまたは内部マイクロ衝撃）をピッチ・定位・時刻を散らして多数配置する粒散らしノード。氷砕け・複合瓦礫・火花・泡・雨・コインシャワー・焚き火ループ用 |
| `grain.stretch` | 再生速度とピッチを独立制御できるグラニュラー・タイムストレッチ＆スクラブ／フリーズ（スロー演出・フォーリー巨大化用） |
| `audio.load` | 既存の WAV 音声を読み込み、トリム・速度変更・逆再生を行って後段のエフェクトへ流す（フォーリー／ボイス加工用） |
| `env.adsr` | 振幅エンベロープ（Attack / Hold / Decay / Sustain / Release）で音の立ち上がりと消え方を整える |
| `env.decay` | 打撃・クリック・破裂音向けのシンプルなアタック＋指数減衰エンベロープ（1 ノードで簡潔に記述） |
| `env.curve` | 自由な keys / tween 曲線（Serum 流 MSEG）やワンショット／加速 LFO プリセットで音量整形＆独立 CV 生成を行うノード |
| `filter.biquad` | ゼロ遅延マルチモードフィルタ（LP / HP / BP / Notch / Peak / Shelf、12/24dB/oct）。高速スイープでも発散しない |
| `filter.ladder` | 4 段非線形 tanh カスケードによる温かく太いアナログ・ラダーフィルタ（高レゾナンス自己発振・低域補償・2x オーバーサンプリング） |
| `filter.disperser` | 最大 48 段のオールパスフィルタで周波数振幅を変えずに位相遅延だけを分散させ、SF レーザーやジューシーな打撃アタックを作る |
| `filter.dispersion` | 弾性板の曲げ波分散（τ_g(ω) ∝ 1/√ω）を物理再現する広帯域位相分散フィルタ。高周波が先に届き低周波が数〜数十ms遅れる氷板破断『ピシィィン！』・鋼板・スプリング質感を作る |
| `filter.body` | 拡散マイクロモード＆構造フォルマント実体ボディ共鳴を畳み込み、地面・木箱・石板・鉄板・肉体空洞・鎧・車体の実在質量を付与する |
| `filter.tilt` | 全体の明暗傾き（tiltDb）・中域の噛み込み芯（biteDb）・超高域の空気感（airDb）を動的に彫刻するスペクトル・コントゥアフィルタ |
| `filter.eq3` | 3 バンド EQ（Low Shelf / Mid Peak / High Shelf）。1 ノードで音色バランスを素早く整える |
| `filter.comb` | コム共振／フランジフィルタ（フィードバック・フィードフォワード両対応）。剣の刃鳴り剪断・ジェット風切り・金属共鳴用 |
| `filter.formant` | 3 連並列フォルマントフィルタ（母音 a/e/i/o/u・growl・robot）。声質変換・モンスター・魔法の響き用 |
| `filter.exotic` | Serum の Misc / Flanges / Multi 系 10 種クリエイティブフィルタ（Comb± / Flange± / Phaser24 / Reverb Filter / RingMod / French LP / Vowel Morph / Allpass Disperser） |
| `filter.dual` | Serum 2 / Vital 流デュアル・モーフィングフィルタ。2 基のフィルタ（LP/HP/BP/Notch/Comb/Formant/Phaser）を直列・並列・左右独立（Split L/R）で同時駆動し、linkOffset で連動スイープできる |
| `filter.zplane` | E-mu Morpheus / Serum 2 流の 6 極 Z-Plane モーフィングフィルタ。14 種の多峰レゾナンス骨格（Shape A ↔ Shape B）を対数空間で連続補間し、喋る武器・異星クリーチャー・SF バリアを彫刻する |
| `filter.corpus` | 物理共鳴体リゾネータ FX（Ableton Corpus / Rings 流）。任意の入力音を金属板・梁・マリンバ・弦・膜・管・空洞・結晶の 16 モード共振バンクで共鳴させ、リアルな材質感と空間胴鳴りを付与する |
| `distort.drive` | 歪み・サチュレーション（soft / hard / tube / fuzz / fold）。爆発の迫力や打撃の倍音付加に使う |
| `distort.shaper` | Serum Distortion 流の 10 種マルチウェーブシェイパー＋Pre/Post 連動共鳴フィルタ。歪み前後のフィルタ彫刻でニューロベース・レーザー・金属咆哮・鋭い UI パンチを 1 スロットで作り込む |
| `distort.multiband` | 4 次 LR4 クロスオーバーで Low / Mid / High を独立に歪ませ、低域の濁りと高域の耳障りを防ぎながら AAA 級の迫力を作るマルチバンド歪み |
| `distort.air` | 爆発・銃声・近接打撃で生じる空気の非線形圧縮（N 波ショックフロント）と大音圧スルー制限を再現し、生の空気圧を生む |
| `distort.grit` | 入力音声の音圧・トランジェントに同期して細かい砂塵・木屑・飛沫・擦れのザラつきを注入し、クリーンな音へ生々しい物理接触感を与える |
| `distort.wavefold` | 波形を何度も折り返して金属的・SF 的・有機的な倍音を生成する 2x オーバーサンプリング・ウェーブフォルダ |
| `distort.tape` | 磁気飽和・ワウ＆フラッター速度揺らぎ・低域ヘッドバンプ・ドロップアウト・ヒスで温かいアナログ／ホラー／VHS 質感を作る |
| `distort.cabinet` | 真空管ドライブと実機スピーカーの箱鳴り・帯域特性を再現する（ギターキャビ・拡声器・ブラウン管・携帯機・インターホン・蓄音機） |
| `distort.bitcrush` | ビット深度量子化とサンプルレート間引き（Lo-Fi / 8-bit レトロ化 / 無線通信 / グリッチ用） |
| `distort.ringmod` | リング変調（内蔵発振器または外部信号との乗算）。ロボット声・金属クラン・SF レーザー／バリア用 |
| `mod.cv` | 任意ノードの動的パラメータを { "mod": "<id>", "base": ..., "amount": ... } で変調するための専用 LFO／有機ゆらぎ／カオス信号源 |
| `mod.remap` | Serum / Phase Plant 流の変調 CV 加工ノード。2 信号の加算・乗算・ステップ量子化（quantize：SF テレメトリ音程化）・サンプル＆ホールド・スルー整形を行う |
| `mod.step` | Serum / Pigments 流ステップシーケンサー＆アルペジエータ CV。半音音階パターン（freq の exp 変調に直結）やリズムゲートパターンでレベルアップ・ロックオン・SF 通信音・リズム変調を 1 ノード生成する |
| `mod.function` | Make Noise Maths / Serge DUSG 流の物理関数＆カオス CV ジェネレータ。バウンス加速／減速・減衰スプリング・加速チャージランプ・バースト連射・Lorenz カオス等 8 モードで有機的なモジュレーションカーブを生成する |
| `mod.analyze` | 上流音声から音圧(rms)・明るさ(centroid)・ザラつき(flatness)・衝撃(onset)・変化量(flux)を抽出し、mod 変調用 CV 信号として出力する |
| `mod.lfo` | LFO モジュレータ（トレモロ / オートパン / フィルタ揺らぎ）。非周期ランダム乱流（random）で風・炎の自然な揺らぎも作れる |
| `mod.motion` | トップレベル motion（glTF 2.0 / .glb / *.motion.json）または inlineKeys から速度・加速度・接触・角度 CV を出力する |
| `mod.chorus` | 複数位相の変調ディレイで豊かな厚みとステレオ広がりを作るコーラス／フランジャー（短い delayMs でフランジャー、10〜24ms でコーラス） |
| `mod.phaser` | 多段オールパスフィルタによる深い位相ノッチうねり（SF レーザー・エネルギーシールド・魔法オーラ・ダーク余韻用） |
| `mod.envfollow` | 入力音声（または sidechain 信号）の音量包絡線を追跡し、フィルタ開閉・歪み・振幅をリアルタイムに動的変調する（爆発の唸り・ワウ・有機的フォーリー加工用） |
| `pitch.shift` | 再生時間を変えずに音程をシフトする（±24 半音、アニメーション可）。モンスター声・フォーリーピッチ加工用 |
| `pitch.freqshift` | 倍音比を崩して全周波数成分を線形 Hz シフトする周波数シフター（SF シールド・ロボット声・不気味な金属・無限上昇用） |
| `pitch.resonator` | 任意の入力音（風・打撃・声・ノイズ）を指定コードの共鳴弦バンクへ通し、神秘的な和音クリスタルや金属ハープへ変身させる |
| `time.reverse` | 入力音声を逆再生し、吸い込みスウェルやリバース残響・タメ演出を作る（末尾無音の自動トリム対応） |
| `time.tapestop` | 再生速度を滑らかに減速・停止・立ち上げする時間演出ノード（電源ダウン・時間停止・バレットタイム用） |
| `time.glitch` | 決定的なスライス反復・部分逆転・欠落・ピッチ跳躍でデジタル／サイバー系のグリッチ演出を作る |
| `time.stutter` | 加速マイクロスタッター＆リバース・リトリガー FX（Stutter Edit / Effectrix 流）。入力スライスを加減速・階段ピッチ上昇・逆再生・フィルタ掃引しながら連射し、SF ハッキング・タイムストップ・ワープ遷移を作る |
| `spectral.vocoder` | mod（声・ドラム・摩擦など）のスペクトル包絡を in（シンセ・ノイズ・和音）へ転写するマルチバンドボコーダー |
| `spectral.blur` | STFT 周波数領域でスペクトルを時間的に溶かす／凍結・オクターブシマー化する異空間パッド＆テクスチャ処理 |
| `spectral.match` | 参照音声（ref）の平均スペクトル重心・EQ カーブを in へゼロ位相で自動転写するトーンマッチング（実録質感クローン用） |
| `spectral.split` | STFT 時間/周波数メディアン分離（HPSS）で瞬間アタック成分と持続倍音成分を切り分け、個別加工や再バランスを行う |
| `spectral.morph` | 2 音源を STFT スペクトル上で連続融合し、咆哮×ジェット・風×水晶などの異素材ハイブリッド音を作るモーフィングノード |
| `spectral.gate` | STFT 周波数ビン単位で強い倍音だけ抜き出す・逆にノイズ成分だけ抽出するスペクトルゲート（クリスタル分解・電脳グリッチ用） |
| `spectral.resynth` | 入力音を『正弦波倍音』と『生々しい擦れ・息・ノイズ残差』へ SMS 分離し、残差の質感を保ったまま倍音だけ音程／非調和変形する |
| `spectral.soothe` | 耳に刺さる狭帯域共鳴ピーク・金属的な電子音リング・箱鳴りを STFT 局所基準で自動検出し滑らかに抑圧する動的共鳴サプレッサー（Soothe 系・loop: true 対応） |
| `spectral.warp` | Serum 2 / Ableton Spectral Resonator 流の STFT 周波数領域ワープ FX。和音スペクトル吸着・非線形周波数ストレッチ・スペクトルコム・ビン撹拌・ロボティクス位相平坦化・凍結・奇偶ステレオ分離の 7 モードで魔法・SF・クリスタル音色へ変貌させる |
| `spectral.graft` | 移植先ボディ(in)の ERB マスキング閾値を予測し、実録フォーリー(donor)の元素材バレ帯域だけを選択脱骨しつつ生アタックと境界包絡を縫合移植する |
| `spectral.texture` | 24 バンド ERB 変調統計 DNA（尖度・帯域間相関・多スケール変調）で非固体・乱流テクスチャを合成、または入力キャリアへ統計転写する |
| `space.delay` | ステレオ／ピンポン／スラップバックディレイ。コイン・魔法チャイム・洞窟やまびこ・無線反射用 |
| `space.multitap` | 等間隔・加速・減速・黄金比・左右ピンポン・初期密集の最大 16 タップで峡谷エコーや SF 残像を描くマルチタップディレイ |
| `space.early` | 鏡像法（Image-Source Method）で 3D 部屋の 1〜2 次初期反射を精密計算し、残響で濁らせずに実在の空間距離感を与える |
| `space.room` | 壁材別吸音・3D 鏡像初期反射・平行壁フラッター・距離減衰（直接音/残響比）を再現する物理建築ルームシミュレータ（loop: true 対応） |
| `space.plate` | 鋼板プレート・金箔プレート・スプリングタンク・80s ゲート残響を高密度分散オールパスと Hadamard FDN で再現するスタジオ空間ノード（loop: true 自動シームレス） |
| `space.radiation` | 物体の姿勢・回転に応じ、振動成分（モノポール／双極子／四重極子／高域ビーミング）ごとに方向別放射・表裏位相反転・微細到来差を付与する |
| `space.reverb` | 決定的ステレオ FDN リバーブ。短い部屋の馴染みから洞窟の残響まで空間の広がりを加える |
| `space.shimmer` | 帰還ループ内にオクターブ／5 度ピッチシフターと拡散モジュレーションを内蔵した天界魔法・ワープ・深淵ホラー向けシマーリバーブ |
| `space.convolve` | 決定的 FFT 畳み込みノード。内蔵プロシージャル IR 7 種（木部屋・洞窟・金属ダクト・ホール・スプリング・小型スピーカー・屋外反射）または外部 WAV/ノード IR で実在感のある空間・ボディ鳴りを与える |
| `space.doppler` | 音源が目の前を通過する物理ドップラーノード。伝播遅延ピッチ変化・距離減衰・空気高域吸収・左右パンを 1 ノードで同期させ、矢・魔法弾・斬撃・飛翔体の迫力を出す |
| `space.binaural` | 方位角・仰角・距離を動的制御し、ITD 両耳時間差・頭部影ローパス・耳介ピンナフィルタで 3D 立体定位する（背後・頭上・耳元の囁き用） |
| `space.occlusion` | 壁越し・扉越し・水中・ヘルメット内・遠方の物理的遮蔽＆こもりを再現する（amount アニメーションで潜る・扉が開く変化を表現） |
| `space.outdoor` | 地面 1 次反射・距離と湿度による空気高域吸収・林／街壁／峡谷の遠景スラップ反射で、室内リバーブでは出ない屋外の開放空間を再現する |
| `space.panner` | 周回・通過・接近・ジグザグ・弧・カスタム座標の 2D 軌道に沿って ITD（両耳時間差）・頭部影 LPF・距離減衰・空気吸収を連動移動させる空間パンナー（loop: true 対応） |
| `space.canopy` | 近景ドライ音の輪郭を一切濁らせずに、周囲 20〜120m 先で広がり続ける遠景拡散環境反響キャノピー（市街雨・深森・渓谷・大海・遺跡・大洞窟）を重ねる |
| `space.mic` | ガンマイク・コンデンサー・ダイナミック・リボン・コンタクト・フィールド収音の距離・軸外減衰・近接効果・プリアンプ質感・空気感を再現する |
| `space.hyper` | Serum 定番の Hyper（最大 7 声マイクロユニゾン・コーラス）＋ Dimension（モノ合算時にコム干渉しない 4 タップ立体ステレオ拡張）を 1 ノードでかける空間厚みエフェクト |
| `space.diffuser` | Valhalla Supermassive / Serum 2 流の 8 段オールパス拡散＋フィードバック内ピッチシフト空間 FX。短尺で SF 金属スミア・プラズマ残像、長尺＋ピッチシフトで壮大なシマー／異次元ドローンを作る |
| `space.graindelay` | Output Portal / Soundtoys Crystallizer 流のフィードバック・グラニュラーディレイ FX。入力を微小グレインへ刻みながらピッチシフト・逆再生・スプレイ拡散し、フィードバックで結晶スパイラル残響や異次元エコーを作る |
| `space.width` | ステレオ幅調整・低域モノラル化クロスオーバー・ハース広がり・パン。MonoLoss を抑えつつ立体感を両立する |
| `dyn.transient` | トランジェントシェイパー（アタックのキレとサステインの余韻を独立に増減）。爆発・斬撃・打撃の輪郭出し用 |
| `dyn.sculpt` | 4 次 LR4 クロスオーバーで Low / Mid / High に分割し、帯域ごとにアタックのキレとサステイン余韻を独立彫刻する 3 帯域トランジェントシェイパー |
| `dyn.compress` | ステレオリンク・コンプレッサー（サイドチェイン対応）。爆発の一体感付与・無線音圧揃え・残響ダッキング用 |
| `dyn.duckspectral` | sidechain が鳴っている周波数ビンだけピンポイントに in を退かせる STFT スペクトルダッカー（大音量レイヤー同士の濁りを根絶） |
| `dyn.subgen` | 入力の低域から 1〜2 オクターブ下の重低音サブハーモニックを位相追従生成してモノラル芯で補強する（爆発・重打撃・ボス足音用） |
| `dyn.multiband` | 低・中・高 3 バンド（LR4 分割）独立コンプレッサー＋高域倍音エキサイターで迫力と抜けを両立するマスタリング仕上げノード |
| `dyn.ott` | Serum の Multiband Comp (OTT) 方式で低・中・高 3 帯域へ上向き圧縮（微細倍音・ザラつき持ち上げ）と下向き圧縮を同時適用し、シンセ＆SE に圧倒的な密度と煌めきを与えるノード |
| `dyn.limiter` | ゼロ遅延先読みピークリミッターと DC 除去。出力直前に置いてクリップとポップノイズを防ぐ（truePeak: true で 4x ISP 超過も抑圧） |
| `mix.layers` | 最大 16 層をゲイン（dB）・パン・開始遅延（offset 秒）つきで合成するミキサー。SE の多層構成に使う |
| `mix.morph` | 最大 4 入力を pos / posY（アニメ・変調対応）で等パワー連続補間・帯域別時間差クロスフェード・2D X-Y モーフィングする動的ミキサー |
| `output.wav` | 非圧縮リニア PCM（16/24-bit）または 32-bit Float の WAV ファイルとして書き出す出力ノード |
| `output.ogg` | Ogg Vorbis 形式（Godot / Web 向け軽量圧縮音声）として書き出す出力ノード |
| `output.mp3` | MP3 形式（Web / モバイル汎用圧縮音声）として書き出す出力ノード |

## `osc.basic`

基本波形発振器（sine / triangle / saw / square / pulse）。PolyBLEP アンチエイリアスと FM 入力に対応

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `fm` | 任意 | 周波数変調（FM）入力信号 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `wave` | enum | `"sine"` | sine / triangle / saw / square / pulse | × | 波形の種類 |
| `freq` | number (Hz) | `440` | 20〜8000 / 厳密 1〜22000 | ○ | 基本周波数 |
| `duty` | number | `0.5` | 0.05〜0.95 / 厳密 0.01〜0.99 | ○ | パルス幅（pulse のとき） |
| `phase` | number | `0` | 0〜1 / 厳密 0〜1 | × | 初期位相（0〜1 で 1 周期） |
| `fmDepth` | number (Hz) | `0` | 0〜4000 / 厳密 0〜20000 | ○ | FM 変調の深さ（fm 接続時） |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.basic",
  "wave": "sine",
  "freq": {
    "from": 180,
    "to": 42,
    "start": 0,
    "end": 0.09,
    "ease": "outExpo",
    "curve": "exp"
  },
  "gain": -3
}
```

## `osc.fm`

2 オペレータ FM シンセサイザー（比率・変調指数・自己フィードバック・指数減衰付き）。金属・ベル・レーザー・SF 音用

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `440` | 20〜8000 / 厳密 1〜22000 | ○ | キャリア基本周波数 |
| `ratio` | number | `2` | 0.25〜12 / 厳密 0.05〜32 | ○ | モジュレータ周波数比（非整数で金属・鐘系） |
| `index` | number | `4` | 0〜16 / 厳密 0〜40 | ○ | FM 変調指数（大きいほど倍音が広がる） |
| `modDecay` | number (s) | `0.15` | 0〜3 / 厳密 0〜15 | × | 変調指数の自然減衰時間（0 で減衰なし） |
| `feedback` | number | `0` | 0〜0.85 / 厳密 0〜1 | ○ | モジュレータ自己フィードバック（倍音の荒さ） |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.fm",
  "freq": 880,
  "ratio": 2.756,
  "index": 6.5,
  "modDecay": 0.12,
  "feedback": 0.2
}
```

## `osc.fm4`

4 オペレータ・8 アルゴリズム＋OP4 自己帰還を備えた本格 FM シンセ（金属打撃・鐘・硬質レーザー・アーケード／ボス SE 用）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `algo` | enum | `"0"` | 0 / 1 / 2 / 3 / 4 / 5 / 6 / 7 | × | FM 配線アルゴリズム（0=4→3→2→1直列金属, 1=(4+3)→2→1ブラス, 2=(4→3+2)→1鐘/打撃, 3=(4→3)+(2→1)デュアル, 4=4→(3+2+1)厚和音, 5=(4→3→2)+1芯+金属, 6=(4→3)+2+1オルガン, 7=4並列加算） |
| `freq` | number (Hz) | `220` | 20〜8000 / 厳密 10〜16000 | ○ | OP1 の基本周波数 |
| `r2` | number | `2` | 0.25〜16 / 厳密 0.1〜32 | × | OP2 の周波数比（非整数比 1.414 / 2.756 等で鐘・金属音になる） |
| `r3` | number | `3.5` | 0.25〜16 / 厳密 0.1〜32 | × | OP3 の周波数比 |
| `r4` | number | `5` | 0.25〜16 / 厳密 0.1〜32 | × | OP4 の周波数比 |
| `m2` | number | `2.4` | 0〜12 / 厳密 0〜24 | ○ | OP2 の変調深度（インデックス） |
| `m3` | number | `1.6` | 0〜12 / 厳密 0〜24 | ○ | OP3 の変調深度 |
| `m4` | number | `1.2` | 0〜12 / 厳密 0〜24 | ○ | OP4 の変調深度 |
| `feedback` | number | `0.35` | 0〜1.5 / 厳密 0〜2.5 | ○ | OP4 の自己フィードバック量（上げるほどノコギリ波〜金属ノイズ的な鋭いアタックになる） |
| `modDecay` | number (s) | `0.28` | 0〜5 / 厳密 0〜20 | × | 変調オペレータ（OP2〜4）の減衰時定数（0 で減衰なし。短くすると鐘やスラップ的な音色変化になる） |
| `spread` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 並列キャリア間のステレオ広がり（微小デチューン付き） |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.fm4",
  "algo": "2",
  "freq": 330,
  "r2": 1.414,
  "r3": 2.756,
  "r4": 5.4,
  "m2": 3.2,
  "m3": 2.4,
  "m4": 1.8,
  "feedback": 0.55,
  "modDecay": 0.22,
  "spread": 0.4
}
```

## `osc.supersaw`

最大 9 ボイスを微細デチューン＆ステレオ配置して重ねるユニゾン厚音発振器（魔法詠唱・チャージ・ボス演出・SF ビーム用）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `wave` | enum | `"saw"` | saw / triangle / square / sine | × | 基本波形（PolyBLEP アンチエイリアス対応） |
| `freq` | number (Hz) | `220` | 30〜4000 / 厳密 16〜16000 | ○ | 基本周波数 |
| `voices` | int | `7` | 1〜9 / 厳密 1〜13 | × | 重ねるユニゾンボイス数 |
| `detune` | number (c) | `24` | 0〜100 / 厳密 0〜200 | ○ | 最大デチューン幅（セント、大きいほど分厚くうねる） |
| `spread` | number | `0.78` | 0〜1 / 厳密 0〜1 | × | サイドボイスのステレオ広がり |
| `sideMix` | number | `0.75` | 0〜1 / 厳密 0〜1 | ○ | 中央ボイスに対するデチューンサイド層の強さ |
| `subGain` | number (dB) | `-12` | -48〜0 / 厳密 -96〜6 | ○ | 1 オクターブ下センター・サブオシレータの音量（-48 以下でほぼオフ） |
| `seed` | int | `0` | 0〜999999 | × | 各ボイスの初期位相を散らす種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.supersaw",
  "wave": "saw",
  "freq": {
    "from": 140,
    "to": 440,
    "start": 0,
    "end": 0.7,
    "ease": "inQuad",
    "curve": "exp"
  },
  "voices": 7,
  "detune": 28,
  "spread": 0.8,
  "subGain": -10,
  "seed": 5
}
```

## `osc.additive`

最大 32 本の倍音を個別に合成し、スペクトル傾き・奇偶バランス・非整数ストレッチ・シマーを時間変化させられる加算モーフィング音源

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `profile` | enum | `"glass"` | harmonic / bell / organ / glass / brass / dark | × | 倍音分布の基本キャラクター |
| `freq` | number (Hz) | `440` | 30〜4000 / 厳密 20〜12000 | ○ | 基本周波数 |
| `partials` | int | `16` | 2〜32 / 厳密 1〜48 | × | 合成する倍音の本数 |
| `tilt` | number | `-0.35` | -2〜1 / 厳密 -3〜2 | ○ | スペクトル傾き（負で暗く柔らかく、正で高次倍音が鋭く輝く） |
| `oddEven` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 奇偶倍音バランス（-1 で中空な奇数倍音のみ、+1 でオクターブ感のある偶数倍音強調） |
| `stretch` | number | `0.08` | -0.4〜1.5 / 厳密 -0.6〜2.5 | ○ | 倍音比の非整数ストレッチ（0 で純整数倍音、正で金属・結晶的な鐘の響き） |
| `shimmer` | number | `0.25` | 0〜1 / 厳密 0〜1 | ○ | 高次倍音の微小デチューン＆ステレオきらめき量 |
| `seed` | int | `0` | 0〜999999 | × | 倍音位相・微小デチューンの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.additive",
  "profile": "glass",
  "freq": 523.25,
  "partials": 18,
  "tilt": {
    "from": -1.1,
    "to": 0.35,
    "start": 0,
    "end": 0.55,
    "ease": "outQuad"
  },
  "stretch": 0.14,
  "shimmer": 0.45,
  "seed": 9
}
```

## `osc.wavetable`

14 バンク×10 種ワープ（Sync/Bend/Mirror/Quantize/FM from B/AM/RM）＋最大 9 声 Hyper Unison を備えた Serum 流ウェーブテーブル音源

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `fmIn` | 任意 | オーディオレート FM/AM/RM 変調用の外部入力（Serum の FM from B 相当） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `bank` | enum | `"cyber"` | analog / cyber / glass / monster / acid / vocal / spectral / metallic / organic / pwm_sync / glitch / sub_harm / formant_growl / crystal_bell | × | 波形テーブルバンク（14 種：analog/cyber/glass/monster/acid/vocal/spectral/metallic/organic/pwm_sync/glitch/sub_harm/formant_growl/crystal_bell） |
| `formula` | string | `""` | 文字列 / 数式 | × | カスタム波形数式（Serum Formula 相当。空なら bank を使用。変数: x=位相0..1, z=フレーム0..1, pi, tau） |
| `freq` | number (Hz) | `165` | 20〜6000 / 厳密 10〜14000 | ○ | 基本周波数 |
| `morph` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | 5 フレーム波形間の連続モーフィング位置（WT Pos） |
| `warpMode` | enum | `"asym"` | asym / sync / bend / mirror / quantize / remap / pwm / fm / am / rm | × | 位相ワープ方式（asym=非対称曲げ, sync=ハードシンク, bend=中央曲げ, mirror=折り返し, quantize=階段化, remap=S字歪み, pwm=パルス幅, fm/am/rm=外部入力変調） |
| `warp` | number | `0` | -0.85〜0.85 / 厳密 -0.95〜0.95 | ○ | 選択したワープ方式の変形強度（sync は負値でウィンドウ付きシンク） |
| `fmAmount` | number | `0` | 0〜4 / 厳密 0〜8 | ○ | fmIn 入力からの追加オーディオレート FM 深度（他ワープ方式と併用可能） |
| `unison` | int | `3` | 1〜9 / 厳密 1〜9 | × | Hyper Unison 重ねボイス数（最大 9 声） |
| `detune` | number (cents) | `14` | 0〜80 / 厳密 0〜150 | ○ | ユニゾンボイス間のデチューン幅 |
| `detuneCurve` | enum | `"linear"` | linear / exp / super | × | ユニゾン配置カーブ（linear=均等, exp=中央寄り密, super=SuperSaw 型外広がり） |
| `stack` | enum | `"none"` | none / sub / oct_up / fifth / power | × | ユニゾンボイスのオクターブ／5 度スタック（sub=-1oct混在, oct_up=+1oct, fifth=+7st, power=パワーコード） |
| `phaseRand` | number | `1` | 0〜1 / 厳密 0〜1 | × | ユニゾン初期位相ランダム度（0 でアタック完全揃え、1 で豊かな位相分散） |
| `spread` | number | `0.6` | 0〜1 / 厳密 0〜1 | × | ユニゾンのステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 初期位相の乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.wavetable",
  "bank": "cyber",
  "freq": {
    "from": 110,
    "to": 220,
    "start": 0,
    "end": 0.65,
    "ease": "inOutQuad",
    "curve": "exp"
  },
  "morph": {
    "from": 0.05,
    "to": 0.95,
    "start": 0,
    "end": 0.65,
    "ease": "outQuad"
  },
  "warpMode": "asym",
  "warp": {
    "from": -0.3,
    "to": 0.45,
    "start": 0,
    "end": 0.65
  },
  "unison": 3,
  "detune": 16,
  "spread": 0.65,
  "seed": 12
}
```

## `osc.spectral`

Serum 2 / Vital 流スペクトル・オシレータ。ピッチ独立フォルマントシフト・インハーモニック金属化・シェパード無限上昇/下降・スペクトルコム・プラズマブラーを 1 ノードで自在に彫刻する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `fmIn` | 任意 | オーディオレート FM 変調用の外部入力（任意） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `shape` | enum | `"saw"` | saw / square / pulse / super_comb / harmonic_series / metallic_bell / organ / shepard | × | 基本スペクトル形状（saw/square/pulse/super_comb/harmonic_series/metallic_bell/organ/shepard=無限上昇・下降錯覚音） |
| `freq` | number (Hz) | `130` | 20〜5000 / 厳密 10〜12000 | ○ | 基本周波数 |
| `morph` | number | `0.4` | 0〜1 / 厳密 0〜1 | ○ | スペクトル形状モーフィング |
| `formantShift` | number (st) | `0` | -24〜24 / 厳密 -36〜36 | ○ | ピッチ独立フォルマントシフト（基音を変えず声道・共鳴体サイズだけ伸縮） |
| `inharmonic` | number | `0` | -0.4〜1.2 / 厳密 -0.6〜2 | ○ | 非調和ストレッチ（0=純シンセ倍音、正で金属ベル・結晶・異星刃物へ連続変形） |
| `spectralComb` | number | `0` | 0〜1 / 厳密 0〜1 | ○ | 周波数領域の櫛形スペクトルノッチ強度（ホログラム・SF 共鳴感） |
| `oddEven` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 奇偶倍音バランス（-1=中空な奇数倍音のみ、0=中立、+1=豊かな偶数倍音強調） |
| `spectralBlur` | number | `0` | 0〜1 / 厳密 0〜1 | ○ | 倍音位相の微細揺らぎブラー（純音からプラズマ霧・オーラ質感へ拡散） |
| `shepardSpeed` | number (oct/s) | `0.5` | -2〜2 / 厳密 -6〜6 | × | shepard 形状時の無限上昇(+)／下降(-)速度（loop=true 時は自動整数周期同期） |
| `fmAmount` | number | `0` | 0〜4 / 厳密 0〜8 | ○ | fmIn 入力からのオーディオレート FM 深度 |
| `unison` | int | `3` | 1〜7 / 厳密 1〜7 | × | ユニゾンボイス数 |
| `detune` | number (cents) | `12` | 0〜80 / 厳密 0〜150 | ○ | ユニゾンデチューン幅 |
| `spread` | number | `0.6` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.spectral",
  "shape": "shepard",
  "freq": 110,
  "morph": 0.55,
  "formantShift": {
    "from": -8,
    "to": 12,
    "start": 0,
    "end": 0.85,
    "ease": "inOutQuad"
  },
  "inharmonic": 0.15,
  "spectralComb": 0.35,
  "shepardSpeed": 0.75,
  "unison": 3,
  "detune": 14
}
```

## `osc.granular`

Serum 2 Granular Oscillator 流のピッチ追従シンセ・グラニュラー発振器。内蔵 6 テクスチャまたは任意の入力音声を微細グレインへ分解・和音拡散し、結晶霧・魔法オーラ・ワープ雲を 1 ノードで生成する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | グラニュラー化する外部入力音声（省略時は内蔵シンセテクスチャ source を使用） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `source` | enum | `"crystal_ice"` | crystal_ice / plasma_arc / metal_shimmer / vocal_choir / bio_swarm / sub_cloud | × | 内蔵グレイン音源（in 未接続時に使用：crystal_ice/plasma_arc/metal_shimmer/vocal_choir/bio_swarm/sub_cloud） |
| `freq` | number (Hz) | `220` | 30〜4000 / 厳密 16〜8000 | ○ | グレイン再生ピッチ（220Hz が原速 1.0x 基準。変調でリアルタイム音程制御） |
| `pos` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | ソース波形内のグレイン読出スキャン位置（0〜1） |
| `grainSize` | number (s) | `0.065` | 0.008〜0.4 / 厳密 0.004〜1 | × | 1 グレインの持続長（短いほど粒子感・長いほど滑らかなパッド） |
| `density` | number (Hz) | `24` | 2〜90 / 厳密 1〜180 | × | 毎秒のグレイン発射密度（loop=true 時は整数個へ自動周期同期） |
| `spray` | number | `0.22` | 0〜1 / 厳密 0〜1 | × | 読出位置のランダム拡散幅 |
| `pitchSpread` | number | `0.14` | 0〜1 / 厳密 0〜1 | × | 各グレインの微細ピッチ揺らぎ幅（0=正確、1=±50cent 拡散） |
| `chord` | enum | `"shimmer"` | unison / octave / fifth / shimmer / minor / alien | × | グレインごとの和音ピッチ拡散（unison/octave/fifth/shimmer/minor/alien） |
| `envShape` | enum | `"hann"` | hann / tukey / pluck / reverse | × | グレイン窓形状（hann=滑らか, tukey=厚め, pluck=鋭い粒, reverse=逆再生吸い込み） |
| `reverseProb` | number | `0.15` | 0〜1 / 厳密 0〜1 | × | 各グレインが逆方向再生される確率（幻想・魔法テクスチャ向け） |
| `stereo` | number | `0.68` | 0〜1 / 厳密 0〜1 | × | グレインのステレオ定位広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.granular",
  "source": "crystal_ice",
  "freq": 330,
  "pos": {
    "from": 0.1,
    "to": 0.85,
    "start": 0,
    "end": 0.8,
    "ease": "inOutQuad"
  },
  "grainSize": 0.075,
  "density": 28,
  "chord": "shimmer",
  "reverseProb": 0.25,
  "stereo": 0.65
}
```

## `osc.swarm`

Phase Plant / Pigments 流の最大 16 声スーパーハーモニック＆カオス群発オシレータ。デチューン〜コード〜金属・虫群・異星コーラスまで 1 ノードで圧倒的な厚みと有機ドリフトを生み出す

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `fmIn` | 任意 | オーディオレート FM 変調用の外部入力（任意） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"supersaw"` | supersaw / super_tri / chord_pad / metallic_swarm / insect_hive / alien_choir / chaos_fm | × | 群発モード（supersaw/super_tri/chord_pad/metallic_swarm/insect_hive/alien_choir/chaos_fm） |
| `freq` | number (Hz) | `110` | 20〜4000 / 厳密 12〜10000 | ○ | 中心基本周波数 |
| `voices` | int | `9` | 2〜16 / 厳密 2〜16 | × | 群発ボイス数（2〜16 声） |
| `spreadPitch` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | ピッチ拡散量（0=ユニゾン寄り、1=ワイドデチューン／コード／非調和カオス拡散） |
| `drift` | number | `0.25` | 0〜1 / 厳密 0〜1 | ○ | 各ボイス独立の有機ピッチドリフト深さ |
| `driftRate` | number (Hz) | `1.5` | 0.1〜12 / 厳密 0.05〜30 | × | 有機ピッチドリフト速度（loop=true 時は自動整数周期同期） |
| `harmonicTilt` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 倍音の明るさ傾き（-1=太く丸い、+1=鋭く金属的） |
| `fmAmount` | number | `0` | 0〜4 / 厳密 0〜8 | ○ | fmIn からのオーディオレート FM 深度 |
| `stereo` | number | `0.72` | 0〜1 / 厳密 0〜1 | × | ステレオ定位広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.swarm",
  "mode": "metallic_swarm",
  "freq": {
    "from": 95,
    "to": 145,
    "start": 0,
    "end": 0.75,
    "ease": "inOutQuad",
    "curve": "exp"
  },
  "voices": 11,
  "spreadPitch": 0.48,
  "drift": 0.35,
  "harmonicTilt": 0.3,
  "stereo": 0.72
}
```

## `osc.vector`

Prophet VS / Wavestation / Serum 2 流の 2D 4 隅ベクトル・モーフィング発振器。NW/NE/SW/SE に 4 種の音色コアを配置し、X/Y 座標と内蔵軌跡オービットで滑らかに 2 次元ブレンドする

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `fmIn` | 任意 | オーディオレート FM 変調用の外部入力（任意） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `nw` | enum | `"analog_saw"` | analog_saw / fm_glass / vocal_pad / metal_ring / acid_squelch / sub_warm / cyber_buzz / organ_hollow / noise_air / bell_harm | × | 左上 (X=0, Y=1) の音色コア |
| `ne` | enum | `"fm_glass"` | analog_saw / fm_glass / vocal_pad / metal_ring / acid_squelch / sub_warm / cyber_buzz / organ_hollow / noise_air / bell_harm | × | 右上 (X=1, Y=1) の音色コア |
| `sw` | enum | `"sub_warm"` | analog_saw / fm_glass / vocal_pad / metal_ring / acid_squelch / sub_warm / cyber_buzz / organ_hollow / noise_air / bell_harm | × | 左下 (X=0, Y=0) の音色コア |
| `se` | enum | `"metal_ring"` | analog_saw / fm_glass / vocal_pad / metal_ring / acid_squelch / sub_warm / cyber_buzz / organ_hollow / noise_air / bell_harm | × | 右下 (X=1, Y=0) の音色コア |
| `x` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | 横軸ベクトル座標（0=左 NW/SW ↔ 1=右 NE/SE） |
| `y` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | 縦軸ベクトル座標（0=下 SW/SE ↔ 1=上 NW/NE） |
| `orbit` | enum | `"circle"` | manual / circle / figure8 / diamond / sweep_diag / spiral | × | 内蔵 2D 軌跡ジェネレータ（manual/circle/figure8/diamond/sweep_diag/spiral） |
| `orbitRate` | number (Hz) | `1.5` | 0.1〜16 / 厳密 0.05〜48 | × | 内蔵軌跡の周回速度（loop=true 時は自動整数周期同期） |
| `orbitDepth` | number | `0.65` | 0〜1 / 厳密 0〜1 | ○ | 内蔵軌跡の振幅半径（0=静止、1=4 隅全域スキャン） |
| `freq` | number (Hz) | `165` | 20〜4000 / 厳密 12〜10000 | ○ | 基本周波数 |
| `fmAmount` | number | `0` | 0〜4 / 厳密 0〜8 | ○ | fmIn からのオーディオレート FM 深度 |
| `unison` | int | `3` | 1〜7 / 厳密 1〜7 | × | ユニゾンボイス数 |
| `detune` | number (cents) | `14` | 0〜80 / 厳密 0〜150 | ○ | ユニゾンデチューン幅 |
| `spread` | number | `0.58` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.vector",
  "nw": "analog_saw",
  "ne": "fm_glass",
  "sw": "sub_warm",
  "se": "metal_ring",
  "x": 0.5,
  "y": 0.5,
  "orbit": "figure8",
  "orbitRate": 1.5,
  "orbitDepth": 0.82,
  "freq": 165,
  "unison": 5,
  "detune": 16
}
```

## `osc.karplus`

Serum 2 / Pigments / Rings 流のシンセ・ウェーブガイド物理発振器。内蔵 6 励振器または外部 exciteIn で弦・金属棒・結晶管を鳴らし、stiffness（剛性分散）と sustain（弓引き／連続励振）を自在に操る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `exciteIn` | 任意 | 共鳴弦／金属管を励振する外部音声入力（noise.synth や osc.* 接続でハイブリッド合成） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `exciter` | enum | `"pick_burst"` | pick_burst / mallet_felt / bow_fric / plasma_arc / glass_tap / noise_breath | × | 内蔵励振器（pick_burst/mallet_felt/bow_fric/plasma_arc/glass_tap/noise_breath） |
| `freq` | number (Hz) | `220` | 30〜3000 / 厳密 20〜6000 | ○ | 共鳴基本ピッチ |
| `sustain` | number | `0.25` | 0〜1 / 厳密 0〜1 | ○ | 連続励振エネルギー（0=単発撥弦・打撃、高いほど弓引き／エネルギー持続共鳴） |
| `damping` | number | `0.24` | 0〜1 / 厳密 0〜1 | ○ | 共鳴の減衰の速さ（低いほど長い余韻） |
| `brightness` | number | `0.72` | 0〜1 / 厳密 0〜1 | ○ | 高域倍音の明るさ（低いほど木・ナイロン、高いほど金属・ガラス） |
| `stiffness` | number | `0.22` | 0〜1 / 厳密 0〜1 | ○ | オールパス剛性分散（0=純粋な弦、1=硬質金属バー・結晶棒の非調和な響き） |
| `position` | number | `0.24` | 0.05〜0.5 / 厳密 0.04〜0.5 | ○ | 励振／ピックアップ位置（端に近いほど鋭く、中央ほど丸く中空） |
| `unison` | int | `3` | 1〜5 / 厳密 1〜5 | × | 共鳴弦ボイス数（1〜5 弦） |
| `detune` | number (cents) | `9` | 0〜60 / 厳密 0〜120 | ○ | 複数弦のデチューン幅 |
| `stereo` | number | `0.62` | 0〜1 / 厳密 0〜1 | × | ステレオ定位広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.karplus",
  "exciter": "glass_tap",
  "freq": 330,
  "sustain": 0.2,
  "damping": 0.18,
  "brightness": 0.82,
  "stiffness": 0.45,
  "unison": 3,
  "detune": 10
}
```

## `osc.westcoast`

Buchla 259 / Make Noise DPO 流の West Coast コンプレックス発振器。リニア TZFM（音程の芯を保つ金属・有機倍音）＋多段ウェーブフォルダ＋バクトロール LPG を 1 ノードに統合し、有機パーカッション・SF ベル・サイバープラックを作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `fmIn` | 任意 | 外部オーディオレート FM 変調入力（任意） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `180` | 20〜4000 / 厳密 12〜10000 | ○ | キャリア基本周波数 |
| `modRatio` | number | `2` | 0.25〜12 / 厳密 0.1〜32 | ○ | 内蔵モジュレータのキャリア周波数比（整数=調和的、非整数=金属・鐘系） |
| `fmIndex` | number | `1.4` | 0〜8 / 厳密 0〜24 | ○ | 内蔵リニア TZFM 深度（0 で純粋サイン＋ウェーブフォルダ、上げるほど複雑倍音） |
| `fmAmount` | number | `0` | 0〜4 / 厳密 0〜8 | ○ | 外部 fmIn からの追加オーディオレート FM 深度 |
| `folds` | number | `2.8` | 0〜8 / 厳密 0〜14 | ○ | Buchla 流多段ウェーブフォルダの折り返し量（Timbre） |
| `symmetry` | number | `0.12` | -1〜1 / 厳密 -1〜1 | ○ | ウェーブフォルダ非対称バイアス（偶数倍音の温かみと木質共鳴を調整） |
| `lpgMode` | enum | `"both"` | off / both / vca / lp | × | バクトロール LPG モード（both=音量＋ローパス連動、lp=ローパスのみ、vca=音量のみ、off=持続出力。loop=true 時は自動定常化） |
| `lpgDecay` | number (s) | `0.32` | 0.02〜3 / 厳密 0.01〜10 | × | バクトロール LPG の二段階自然減衰時間（短いと乾いたボンゴ／プラック、長いと金属鐘） |
| `unison` | int | `1` | 1〜7 / 厳密 1〜7 | × | ユニゾンボイス数 |
| `detune` | number (cents) | `10` | 0〜80 / 厳密 0〜150 | ○ | ユニゾンデチューン幅 |
| `spread` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 位相分散の乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.westcoast",
  "freq": 220,
  "modRatio": 2.41,
  "fmIndex": 1.85,
  "folds": 3.2,
  "symmetry": 0.18,
  "lpgMode": "both",
  "lpgDecay": 0.34,
  "unison": 2,
  "detune": 8
}
```

## `osc.subharmonic`

シネマティック・サブハーモニック＆ブラーム重低音エンジン（Trautonium / Subharmonicon 流）。分数倍音列 f/2..f/6＋位相固定サブサイン＋ブラス共鳴＋ピッチドロップでモノラル耐性の高い重低音・ボス登場・巨大メカ音を作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `fmIn` | 任意 | 外部オーディオレート FM 変調入力（任意） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"braaam"` | braaam / trautonium / sub_organ / mecha_hum / abyss_drop | × | サブハーモニック配列モード（braaam / trautonium / sub_organ / mecha_hum / abyss_drop） |
| `freq` | number (Hz) | `165` | 45〜880 / 厳密 24〜4000 | ○ | 基音周波数（この下へ f/2, f/3, f/4, f/5, f/6 の分数倍音が展開される） |
| `subMix` | number | `0.72` | 0〜1 / 厳密 0〜1 | ○ | 分数倍音列（f/2..f/6）の厚み |
| `subSine` | number | `0.55` | 0〜1 / 厳密 0〜1 | ○ | 位相固定モノラル・サブサイン（f/2）の補強量（モノラル合算でも絶対に消えない芯） |
| `brass` | number | `0.62` | 0〜1 / 厳密 0〜1 | ○ | アナログブラス風の倍音・ホルン共鳴の鋭さ |
| `dropDepth` | number (oct) | `0.35` | 0〜2 / 厳密 0〜4 | × | シネマティック・サブピッチドロップ幅（オクターブ。loop=true 時は自動抑制） |
| `dropTime` | number (s) | `0.32` | 0.03〜2 / 厳密 0.01〜6 | × | ピッチドロップの到達時間 |
| `drive` | number | `0.48` | 0〜1 / 厳密 0〜1 | ○ | ブラス・チューブ飽和ドライブ量 |
| `spread` | number | `0.42` | 0〜1 / 厳密 0〜1 | × | 中高域（180Hz 以上）のみのステレオ広がり（超低域は常にセンター固定） |
| `fmAmount` | number | `0` | 0〜4 / 厳密 0〜8 | ○ | 外部 fmIn からの追加オーディオレート FM 深度 |
| `seed` | int | `0` | 0〜999999 | × | 微小デチューンの乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.subharmonic",
  "mode": "braaam",
  "freq": 150,
  "subMix": 0.78,
  "subSine": 0.6,
  "brass": 0.68,
  "dropDepth": 0.45,
  "dropTime": 0.38,
  "drive": 0.52,
  "spread": 0.45
}
```

## `osc.resynth`

Serum の Audio→Wavetable 再合成ノード。任意の入力音（WAV・剣戟・声・物理モデル）を FFT 解析して複数フレームのウェーブテーブル化し、任意ピッチ・スキャン位置・ワープ・ユニゾンで演奏する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | ウェーブテーブル化する元音声（audio.load / phys.* / noise.* など任意ノード） |
| `fmIn` | 任意 | オーディオレート FM/AM/RM 変調用の外部入力（任意） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `140` | 20〜6000 / 厳密 10〜14000 | ○ | 再合成ピッチ周波数（アニメーションで任意のスイープ／ドロップ可能） |
| `pos` | number | `0.3` | 0〜1 / 厳密 0〜1 | ○ | 抽出した波形テーブルの走査位置（0=先頭〜1=末尾。フリーズ・逆走査・LFO 変調が可能） |
| `frames` | int | `12` | 4〜32 / 厳密 2〜64 | × | 元音声から FFT 抽出するウェーブテーブルのフレーム数 |
| `bright` | number | `0.15` | -1〜1 / 厳密 -1.5〜1.5 | × | 再合成時の高次倍音傾き（正で鋭く金属的、負で太く丸い） |
| `phaseMode` | enum | `"min"` | min / zero / preserve / random | × | 倍音位相モード（min=分厚い最小位相風, zero=鋭いアタック, preserve=原音位相保持, random=幻想的パッド） |
| `warpMode` | enum | `"asym"` | asym / sync / bend / mirror / quantize / remap / pwm / fm / am / rm | × | 再合成テーブルへの Serum 流 10 種位相ワープ方式 |
| `warp` | number | `0` | -0.85〜0.85 / 厳密 -0.95〜0.95 | ○ | ワープ変形強度 |
| `fmAmount` | number | `0` | 0〜4 / 厳密 0〜8 | ○ | fmIn 入力からのオーディオレート FM 深度 |
| `unison` | int | `3` | 1〜7 / 厳密 1〜7 | × | ユニゾン重ねボイス数 |
| `detune` | number (cents) | `14` | 0〜80 / 厳密 0〜150 | ○ | ユニゾンデチューン幅 |
| `spread` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | ユニゾンのステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 位相の乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.resynth",
  "in": "<in のノードID>",
  "freq": {
    "from": 260,
    "to": 85,
    "start": 0,
    "end": 0.5,
    "ease": "outExpo",
    "curve": "exp"
  },
  "pos": {
    "from": 0.05,
    "to": 0.95,
    "start": 0,
    "end": 0.5,
    "ease": "inOutQuad"
  },
  "frames": 12,
  "bright": 0.25,
  "warpMode": "bend",
  "warp": 0.35,
  "unison": 3,
  "detune": 16
}
```

## `osc.chiptune`

レトロ 8-bit / PSG 音源（NES パルス 12.5/25/50%・4bit 三角波・GB 波形・15bit LFSR ノイズ）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"nes_pulse25"` | nes_pulse12 / nes_pulse25 / nes_pulse50 / nes_tri4bit / gb_wave / lfsr_noise / lfsr_short | × | チップ波形モード（lfsr_short は金属的 8bit ノイズ） |
| `freq` | number (Hz) | `440` | 40〜12000 / 厳密 10〜24000 | ○ | 周波数／LFSR クロックレート |
| `seed` | int | `1` | 0〜999999 | × | LFSR 初期状態の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "osc.chiptune",
  "mode": "nes_pulse25",
  "freq": {
    "from": 320,
    "to": 960,
    "start": 0,
    "end": 0.14,
    "ease": "outQuad",
    "curve": "exp"
  }
}
```

## `noise.color`

カラーノイズ／ベルベットノイズ音源（white / pink / brown / velvet）。爆発の轟音・風切り・打撃に使う

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `color` | enum | `"white"` | white / pink / brown / velvet | × | ノイズの種類 |
| `density` | number (Hz) | `2000` | 100〜12000 / 厳密 10〜24000 | ○ | インパルス密度（velvet のとき） |
| `stereo` | bool | `true` | true / false | × | 左右で独立したノイズを生成する |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "noise.color",
  "color": "velvet",
  "density": 3200,
  "seed": 12
}
```

## `noise.crackle`

疎なパチパチ・火花・瓦礫・爆発クラックル・無線ノイズ音源（低密度 2Hz から高密度まで対応）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `density` | number (Hz) | `60` | 2〜800 / 厳密 0.5〜4000 | ○ | 1 秒あたりのスパイク発生密度 |
| `sharpness` | number | `0.7` | 0〜1 / 厳密 0〜1 | × | 粒の硬さ（1 で鋭いパチッ、0 で粒立ったザラつき） |
| `variation` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 粒ごとの大小ばらつき（高いほど大小差が自然） |
| `stereo` | bool | `true` | true / false | × | 各クラックルを左右へランダム配置する |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "noise.crackle",
  "density": {
    "from": 260,
    "to": 18,
    "start": 0,
    "end": 0.9,
    "ease": "outExpo",
    "curve": "exp"
  },
  "sharpness": 0.75,
  "variation": 0.7,
  "seed": 11
}
```

## `noise.texture`

細かい砂利・乾砂・流れ水・木屑擦れ・布擦れ・空気粒塵・噴気・遠景ざわめきなど現実の微細雑音 8 種を生成する（loop: true シームレス対応）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `texture` | enum | `"fine_gravel"` | fine_gravel / dry_sand / water_trickle / wood_splinter / fabric_rub / vinyl_dust / air_hiss / crowd_murmur | × | 微細雑音種別（fine_gravel=細かい砂利, dry_sand=乾いた砂, water_trickle=せせらぎ/流し水, wood_splinter=木屑/繊維擦れ, fabric_rub=布擦れ, vinyl_dust=粒塵/パチパチ, air_hiss=気流ヒス, crowd_murmur=遠景ざわめき） |
| `density` | number | `0.85` | 0〜1.5 / 厳密 0〜2 | ○ | 微細イベント・粒子の発生密度（アニメーションで足音や破砕に同期可） |
| `roughness` | number | `0.7` | 0〜1 / 厳密 0〜1.5 | ○ | ザラつき・不規則な粒立ちの強さ（高いほど荒く生々しい） |
| `tone` | number | `0.55` | 0〜1 / 厳密 0〜1 | ○ | 音色の明るさ（0=暗く土っぽい、1=明るく細かい粒感） |
| `spread` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "noise.texture",
  "texture": "fine_gravel",
  "density": 0.9,
  "roughness": 0.78,
  "tone": 0.58,
  "spread": 0.55,
  "seed": 21
}
```

## `noise.synth`

Serum の Noise Oscillator 流アタックトランジェント＆ピッチ追従ノイズ音源。打撃の芯・火花・デジタル粒子を重ねるほか、osc.wavetable.fmIn へ送って FM from Noise にも使える

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"plasma_zap"` | mech_click / plasma_zap / glass_spark / air_whoosh / digital_burst / metal_ping / vinyl_grit / sub_thump | × | ノイズ／トランジェント種別（mech_click/plasma_zap/glass_spark/air_whoosh/digital_burst/metal_ping/vinyl_grit/sub_thump） |
| `pitch` | number (Hz) | `1200` | 60〜12000 / 厳密 30〜16000 | ○ | ピッチ追従の中心周波数（pitchTrack > 0 で音色が連動） |
| `pitchTrack` | number | `0.75` | 0〜1 / 厳密 0〜1 | × | pitch パラメータへの周波数追従度 |
| `oneShot` | bool | `true` | true / false | × | true でアタック専用ワンショット発音、false で連続テクスチャ（loop=true 対応） |
| `decay` | number (s) | `0.14` | 0.008〜2 / 厳密 0.003〜8 | × | oneShot=true 時の減衰時間 |
| `tone` | number | `0.55` | 0〜1 / 厳密 0〜1 | ○ | 帯域の明るさ・共振の鋭さ |
| `density` | number | `0.65` | 0.05〜1 / 厳密 0.01〜1 | ○ | 粒子／放電／クリックの密度 |
| `stereo` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 左右デコリレーション幅（0=モノ芯） |
| `seed` | int | `0` | 0〜999999 | × | 乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "noise.synth",
  "model": "plasma_zap",
  "pitch": {
    "from": 3200,
    "to": 480,
    "start": 0,
    "end": 0.18,
    "ease": "outExpo",
    "curve": "exp"
  },
  "oneShot": true,
  "decay": 0.16,
  "tone": 0.68,
  "density": 0.72,
  "stereo": 0.4,
  "seed": 9
}
```

## `phys.modal`

モーダル共振音源（metal / glass / wood / stone / bell / ice）。打撃音や外部励振でリアルな材質感を合成する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 外部励振信号（未接続時は内部打撃インパルスで発音） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"metal"` | metal / glass / wood / stone / bell / ice | × | 材質の共振比テーブル（bell は 0.5× ハム倍音を含むため基音の 1 オクターブ下も鳴る。高音コイン等は metal / glass が向き） |
| `freq` | number (Hz) | `660` | 80〜4000 / 厳密 20〜12000 | ○ | 基本共振周波数（ドップラー／ピッチベンド可） |
| `modes` | int | `8` | 1〜16 / 厳密 1〜24 | × | 重ねる共振モード数 |
| `decay` | number (s) | `0.3` | 0.02〜4 / 厳密 0.005〜15 | × | 基本減衰時間（-60dB 相当） |
| `brightness` | number | `0.6` | 0〜1 / 厳密 0〜1 | × | 高次モードの明るさと減衰維持率 |
| `inharmonic` | number | `0` | 0〜1 / 厳密 0〜1 | × | 倍音比の非整数ズレ追加量 |
| `strike` | number (s) | `0.002` | 0.0005〜0.02 / 厳密 0.0002〜0.1 | × | 内部打撃の硬さ（短いほど硬く明るい。1/freq より長いと高次倍音が減衰するため高音域は 0.0005〜0.001s が目安） |
| `tonality` | number | `1` | 0〜1 / 厳密 0〜1 | × | 共振モード（音程感）と無音程の接触衝撃ノイズの比率（1.0=純粋モーダル共振, 0.3〜0.6=硬い氷塊・石塊の鈍い衝突, 0.0=完全無音程打撃） |
| `dampingSlope` | number | `1` | 0.2〜4 / 厳密 0.1〜8 | × | 高次モード減衰の傾斜倍率（1.0=材質既定, 大きいほど高次倍音が急速に減衰して鈍く重い質感になる） |
| `spread` | number | `0.3` | 0〜1 / 厳密 0〜1 | × | モードごとのステレオ配置幅 |
| `seed` | int | `0` | 0〜999999 | × | モードごとの微小デチューンの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.modal",
  "material": "metal",
  "freq": 920,
  "modes": 10,
  "decay": 0.28,
  "brightness": 0.75,
  "seed": 12
}
```

## `phys.membrane`

円形膜の物理共振モデル（衝撃ピッチドロップ付き）。太鼓・爆発の腹打ち胴鳴り・重打撃・盾受け用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 外部励振信号（未接続時は内部ビーター打撃パルスで発音） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `75` | 30〜600 / 厳密 20〜2000 | × | 定常基本共振周波数 |
| `pitchDrop` | number (st) | `14` | 0〜30 / 厳密 0〜48 | × | 打撃瞬間のピッチ上昇幅（半音、衝撃の押し出し感） |
| `dropTime` | number (s) | `0.045` | 0.005〜0.3 / 厳密 0.002〜2 | × | ピッチが定常へ落ちる時間 |
| `modes` | int | `8` | 1〜12 / 厳密 1〜16 | × | 重ねる膜共振モード数 |
| `decay` | number (s) | `0.38` | 0.03〜3 / 厳密 0.005〜10 | × | 基本減衰時間 |
| `brightness` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 高次膜モードの明るさ・打面のアタック感 |
| `strike` | number (s) | `0.0025` | 0.0004〜0.015 / 厳密 0.0002〜0.08 | × | 打撃インパルスの硬さ（短いほど硬いパンチ） |
| `spread` | number | `0.15` | 0〜1 / 厳密 0〜1 | × | 高次モードのステレオ広がり（基音は中央固定） |
| `seed` | int | `0` | 0〜999999 | × | 微小デチューンの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.membrane",
  "freq": 52,
  "pitchDrop": 20,
  "dropTime": 0.055,
  "modes": 8,
  "decay": 0.48,
  "brightness": 0.55,
  "strike": 0.0012
}
```

## `phys.pluck`

Karplus-Strong 物理弦モデル。弓の弦・金属ワイヤー・弾き UI・魔法のハープ等を合成する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 外部励振信号（未接続時は内部ピッキングバーストで発音） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `330` | 50〜3000 / 厳密 25〜8000 | ○ | 基本周波数（ピッチベンド可） |
| `decay` | number (s) | `0.6` | 0.05〜5 / 厳密 0.01〜15 | × | 減衰時間（-60dB 相当） |
| `damping` | number | `0.35` | 0〜1 / 厳密 0〜0.99 | × | 高域の吸収（高いほど柔らかく木質） |
| `pickPos` | number | `0.22` | 0.05〜0.5 / 厳密 0.02〜0.5 | × | 弾く位置（0.5 で温かく、小さいほど硬く金属的） |
| `seed` | int | `0` | 0〜999999 | × | 励振ノイズの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.pluck",
  "freq": "note('E4')",
  "decay": 0.8,
  "damping": 0.3,
  "pickPos": 0.18,
  "seed": 5
}
```

## `phys.bubble`

ミンナート気泡物理モデル（上昇チャープ泡）。水滴・水中泡・スライム・ポーション・魔法の粒に使う

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `480` | 120〜3000 / 厳密 60〜8000 | × | 泡の基本周波数 |
| `rise` | number | `0.9` | 0.1〜2.5 / 厳密 0〜6 | × | 破裂直前の周波数上昇比（泡の「ポコッ」感） |
| `decay` | number (s) | `0.045` | 0.008〜0.25 / 厳密 0.003〜1.5 | × | 1 粒の減衰時間 |
| `count` | int | `5` | 1〜24 / 厳密 1〜64 | × | 発生させる泡の個数 |
| `span` | number (s) | `0.35` | 0〜4 / 厳密 0〜20 | × | 泡を散らす時間幅（0 で先頭に 1 粒発音） |
| `spread` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | 粒ごとの左右ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | タイミング・大きさばらつきの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.bubble",
  "freq": 520,
  "rise": 1.1,
  "decay": 0.05,
  "count": 6,
  "span": 0.32,
  "spread": 0.55,
  "seed": 9
}
```

## `phys.friction`

stick-slip（固着と滑り）による連続摩擦・擦れ・軋みの物理モデル。抜刀の金属擦り・重い石扉・ドアの軋み・砂利や雪の踏みしめに使う

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"metal"` | metal / wood / stone / gravel / ice / creak | × | 摩擦対象の材質（metal=抜刀擦り, wood=木擦れ, stone=石扉引きずり, gravel=砂利/雪, ice=氷削り, creak=蝶番の軋み） |
| `mode` | enum | `"continuous"` | continuous / stick_slip | × | 摩擦モード（continuous=連続擦れ・抜刀, stick_slip=応力蓄積→間欠的な結晶滑り・テンションクリーク『ミシッ…ピキッ』） |
| `intermittency` | number | `0.65` | 0〜1 / 厳密 0〜1 | ○ | stick_slip モード時の間欠度（高いほど静寂の溜めが長く、突発的な『ミシッ…ギシッ』になる） |
| `tension` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | stick_slip モード時の応力蓄積の張り詰め度（高いほど破断寸前の鋭い連続クラック・高密度パルス群になる） |
| `bodyFreq` | number (Hz) | `520` | 60〜4000 / 厳密 35〜8000 | ○ | 物体の基本共鳴周波数 |
| `speed` | number | `0.65` | 0〜1 / 厳密 0〜1.5 | ○ | 擦る速度（アニメーションで抜き始め→加速→止まりを表現できる） |
| `pressure` | number | `0.65` | 0.05〜1 / 厳密 0.01〜1.5 | ○ | 押し付け圧力（強いほど stick-slip の引っ掛かりと倍音が際立つ） |
| `roughness` | number | `0.45` | 0〜1 / 厳密 0〜1 | ○ | 表面の粗さ（低いほど滑らかな金属鳴き、高いほどザラついた擦過音） |
| `spread` | number | `0.4` | 0〜1 / 厳密 0〜1 | × | 共振モードのステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 表面微細凹凸の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.friction",
  "material": "metal",
  "bodyFreq": {
    "from": 680,
    "to": 1280,
    "start": 0,
    "end": 0.35,
    "ease": "outQuad",
    "curve": "exp"
  },
  "speed": {
    "keys": [
      [
        0,
        0.25,
        "outQuad"
      ],
      [
        0.16,
        0.95,
        "inQuad"
      ],
      [
        0.36,
        0.08
      ]
    ]
  },
  "pressure": 0.72,
  "roughness": 0.38,
  "seed": 12
}
```

## `phys.vocal`

声帯パルス・仮声帯グロウル・気息ノイズ・動的フォルマント声道による発声物理モデル（モンスター咆哮・獣・幽霊・鳥虫用）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `character` | enum | `"monster"` | monster / beast / human / ghost / bird / insect | × | 発声体キャラクター（monster=巨大怪獣, beast=獣の唸り, human=人声母音, ghost=幽霊の囁き, bird=鳥の鳴き声, insect=甲虫/異星虫） |
| `pitch` | number (Hz) | `105` | 30〜2800 / 厳密 20〜6000 | ○ | 声帯の基本周波数（アニメーションで咆哮のうねりや鳴き声の抑揚を描く） |
| `vowel` | number | `0.42` | 0〜1 / 厳密 0〜1 | ○ | 口開き・母音モーフ（0=閉じ/う〜お, 0.5=開き/あ〜咆哮, 1=鋭い叫び/い〜え） |
| `throat` | number | `1` | 0.4〜2.2 / 厳密 0.25〜3.5 | × | 声道サイズ（大きいほど巨大で低いフォルマント、小さいほど小動物・高音寄り） |
| `growl` | number | `0.55` | 0〜1 / 厳密 0〜1 | ○ | 仮声帯の粗いうなり・嗄れ変調の強さ |
| `growlRate` | number (Hz) | `30` | 8〜120 / 厳密 4〜240 | ○ | グロウルうなりの脈動周波数 |
| `breath` | number | `0.25` | 0〜1 / 厳密 0〜1 | ○ | 気息・息漏れノイズの比率（上げるほど嘶きや囁きになる） |
| `bifurcation` | number | `0` | 0〜1 / 厳密 0〜1 | ○ | 仮声帯の非線形周期倍化・カオス分岐（ライオン・熊・恐竜級の胸を震わす『ゴォォォッ！』唸りグリット） |
| `mucus` | number | `0` | 0〜1 / 厳密 0〜1 | ○ | 濡れた喉・口腔の粘膜クリック＆唾液ラトル（生々しい獣・クリーチャーの湿り気と生体質感） |
| `chest` | number | `0` | 0〜1 / 厳密 0〜1 | ○ | 巨大胸郭（55〜180Hz 共鳴）＋鼻腔カップリングの追加肉体質量感 |
| `seed` | int | `0` | 0〜999999 | × | 声帯ゆらぎ・気息ノイズの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.vocal",
  "character": "monster",
  "pitch": {
    "keys": [
      [
        0,
        140,
        "outQuad"
      ],
      [
        0.22,
        92,
        "inOutQuad"
      ],
      [
        0.65,
        62
      ]
    ],
    "curve": "exp"
  },
  "vowel": {
    "keys": [
      [
        0,
        0.15,
        "outQuad"
      ],
      [
        0.18,
        0.72,
        "inOutQuad"
      ],
      [
        0.7,
        0.25
      ]
    ]
  },
  "throat": 1.35,
  "growl": 0.72,
  "growlRate": 28,
  "breath": 0.3,
  "seed": 14
}
```

## `phys.pipe`

エアジェット／リード／リップ励振と導波管共鳴管による物理モデル（角笛・笛・蒸気噴出・火炎放射・ホイッスル用）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"horn"` | horn / flute / reed / steam / flame / whistle | × | 共鳴管・気流モデル（horn=戦角笛/金管, flute=横笛, reed=木管リード, steam=高圧蒸気, flame=火炎ジェット, whistle=笛鳴り/警笛） |
| `freq` | number (Hz) | `220` | 45〜4500 / 厳密 30〜9000 | ○ | 共鳴管の基本周波数（steam/flame ではノズル共鳴ピッチ） |
| `blow` | number | `0.72` | 0〜1.4 / 厳密 0〜2 | ○ | 吹奏圧・噴射圧（アニメーションで立ち上がりや強弱、吹き込みの割れを描く） |
| `turbulence` | number | `0.32` | 0〜1 / 厳密 0〜1 | ○ | 気流ノイズ・息のザラつき量 |
| `brightness` | number | `0.55` | 0〜1 / 厳密 0〜1 | ○ | 管壁・ベル反射の明るさ（高いほど金属ラッパ・鋭い噴射音） |
| `flutter` | number | `0.14` | 0〜1 / 厳密 0〜1 | ○ | 気流の脈動・フラッタータンギング量 |
| `seed` | int | `0` | 0〜999999 | × | 気流乱流の乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.pipe",
  "model": "horn",
  "freq": {
    "from": 130,
    "to": 146.8,
    "start": 0,
    "end": 0.14,
    "ease": "outQuad",
    "curve": "exp"
  },
  "blow": {
    "keys": [
      [
        0,
        0.2,
        "outQuad"
      ],
      [
        0.12,
        0.92,
        "inOutQuad"
      ],
      [
        0.65,
        0.75,
        "inQuad"
      ],
      [
        0.95,
        0
      ]
    ]
  },
  "turbulence": 0.26,
  "brightness": 0.62,
  "flutter": 0.18,
  "seed": 7
}
```

## `phys.electric`

高圧アーク放電・テスラコイル・感電スパーク・プラズマバズを合成する電気放電物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `humFreq` | number (Hz) | `120` | 40〜600 / 厳密 25〜2000 | ○ | プラズマアークの基本脈動周波数（100〜120Hz で商用交流アーク、高めだと高周波テスラ／レーザー感） |
| `intensity` | number | `0.75` | 0〜1.5 / 厳密 0〜2 | ○ | 放電強度（アニメーションで通電立ち上がり・スパーク強弱・途切れを描く） |
| `sparkRate` | number (Hz) | `55` | 4〜400 / 厳密 1〜1200 | ○ | コロナ放電・パチパチ跳躍スパークの 1 秒あたり発生頻度 |
| `crackle` | number | `0.65` | 0〜1 / 厳密 0〜1 | ○ | アークの不安定さ・バチバチ鋭い放電パルスの比率 |
| `brightness` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 放電スパークの高域鋭さ（高いほど針のような高圧電撃） |
| `spread` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 跳躍スパークのステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 放電パターンの乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.electric",
  "humFreq": 120,
  "intensity": {
    "keys": [
      [
        0,
        1,
        "outQuad"
      ],
      [
        0.25,
        0.72,
        "inOutQuad"
      ],
      [
        0.55,
        0.05
      ]
    ]
  },
  "sparkRate": 78,
  "crackle": 0.72,
  "brightness": 0.7,
  "spread": 0.55,
  "seed": 19
}
```

## `phys.liquid`

Minnaert 気泡群＋飛沫乱流＋空洞共鳴による連続流体物理モデル（水しぶき・注ぎ・滴り・煮え立ち・ぬかるみ用）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"pour"` | splash / pour / drip / boil / mud | × | 流体モデル（splash=水しぶき, pour=注ぎ/水位上昇, drip=洞窟の滴り, boil=大釜/マグマ煮え立ち, mud=ぬかるみ/スライム） |
| `flow` | number | `0.72` | 0〜1.5 / 厳密 0〜2 | ○ | 流量・勢い（アニメーションで飛び散りや注ぎ終わりを制御） |
| `pitch` | number (Hz) | `580` | 120〜2400 / 厳密 80〜4800 | ○ | 気泡・液面共鳴の基準周波数（pour では時間とともに水位上昇ピッチが加わる） |
| `density` | number | `0.65` | 0.05〜1 / 厳密 0.02〜1.5 | × | 気泡・飛沫粒子の発生密度 |
| `viscosity` | number | `0.25` | 0〜1 / 厳密 0〜1 | × | 液体の粘性（低いほどサラサラした水、高いほどドロッとしたマグマ／スライム） |
| `spread` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 気泡・水しぶきのステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 気泡・飛沫の乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.liquid",
  "model": "pour",
  "flow": {
    "keys": [
      [
        0,
        0.45,
        "outQuad"
      ],
      [
        0.15,
        0.9,
        "linear"
      ],
      [
        0.75,
        0.8,
        "inQuad"
      ],
      [
        0.95,
        0.05
      ]
    ]
  },
  "pitch": 540,
  "density": 0.72,
  "viscosity": 0.18,
  "spread": 0.5,
  "seed": 29
}
```

## `phys.mech`

ラチェット・歯車・銃器ボルト・スイッチ・時計仕掛けのクリック連鎖と金属筐体共振を生成する機械物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"ratchet"` | ratchet / gears / bolt / switch / clockwork | × | 機構モデル（ratchet=ラチェット巻き上げ, gears=歯車回転, bolt=銃器ボルト/錠前, switch=トグルスイッチ, clockwork=時計/ゼンマイ） |
| `rate` | number (Hz) | `18` | 1〜120 / 厳密 0.5〜300 | ○ | 1 秒あたりの噛み合い・クリック回数（アニメーションで加速・減速を表現） |
| `pitch` | number (Hz) | `920` | 180〜4200 / 厳密 100〜8000 | ○ | 金属筐体・歯車の基本共鳴周波数 |
| `tension` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | バネの張り・金属の硬さ（高いほど鋭く硬質なカチッという鳴きになる） |
| `jitter` | number | `0.14` | 0〜0.6 / 厳密 0〜0.9 | × | 機構のガタつき・タイミングと強弱の微細ばらつき |
| `spread` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 機械共振のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 機構個体差の乱数種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.mech",
  "model": "ratchet",
  "rate": {
    "from": 10,
    "to": 42,
    "start": 0,
    "end": 0.52,
    "ease": "inQuad",
    "curve": "exp"
  },
  "pitch": 960,
  "tension": 0.72,
  "jitter": 0.12,
  "spread": 0.35,
  "seed": 14
}
```

## `phys.footstep`

広帯域地面衝撃・着地瞬間の石噛み込み『ザリッ！』咬合アバランチ・中域剪断・細かい砂利雑音・転がり小石＋8 路面／5 靴種／5 動作のリアル足音物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `surface` | enum | `"gravel"` | gravel / grass / wood / stone / metal / snow / water / mud | × | 路面材質（gravel=砂利, grass=草地, wood=木床, stone=石畳, metal=鉄板, snow=雪, water=水溜り, mud=ぬかるみ） |
| `shoe` | enum | `"boot"` | boot / sneaker / barefoot / armor / claw | × | 履物・足裏タイプ（boot=革ブーツ, sneaker=運動靴, barefoot=裸足, armor=鉄鎧ブーツ, claw=獣爪） |
| `action` | enum | `"walk"` | walk / run / sneak / stomp / scuff | × | 歩容動作（walk=歩行, run=駆け足, sneak=忍び足, stomp=踏みつけ, scuff=引きずり・急停止） |
| `weight` | number | `0.65` | 0.1〜1.5 / 厳密 0.05〜2 | × | 体重・足音の重さ（小さいほど軽快、大きいほど重心が低く沈む） |
| `pace` | number | `1` | 0.4〜2.5 / 厳密 0.2〜5 | × | 歩行テンポ（踵→つま先の時間間隔。大きいほど速足・タイト） |
| `scuff` | number | `0.42` | 0〜1 / 厳密 0〜1.5 | × | 踏み締め・擦り足・転がり小石の豊かさ |
| `grit` | number | `0.78` | 0〜1.5 / 厳密 0〜2 | × | 踏み込み瞬間のザリッ噛み込み＆細かい砂利擦過雑音の豊かさ |
| `steps` | int | `1` | 1〜8 / 厳密 1〜16 | × | 1 ファイル内に生成する歩数（1=単発、2〜8=連続歩行） |
| `spread` | number | `0.3` | 0〜1 / 厳密 0〜1 | × | 飛び散る粒と左右足のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.footstep",
  "surface": "gravel",
  "shoe": "boot",
  "action": "walk",
  "weight": 0.7,
  "pace": 1.1,
  "scuff": 0.5,
  "grit": 0.85,
  "steps": 2,
  "seed": 14
}
```

## `phys.granular`

荷重 pressure と擦り速度 shear で角張り石の噛み込みアバランチ・粗大 stick-slip 摩擦・微細グリット雑音を合成する物理粒体音源

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"gravel"` | gravel / sand / dirt / debris / snow / leaves / glass_grit / embers | × | 粒体の材質（gravel=砂利, sand=砂, dirt=土, debris=崩落瓦礫, snow=雪, leaves=落ち葉, glass_grit=ガラス破片, embers=薪の残り火） |
| `pressure` | number | `0.75` | 0〜1.5 / 厳密 0〜2 | ○ | 垂直荷重・踏み込み圧（アニメーションで踏み締めや落石の強弱を描く） |
| `shear` | number | `0.6` | 0〜1.5 / 厳密 0〜2 | ○ | 水平擦り・滑り速度（上げるほど連続的なザリザリ噛み込み摩擦が増す） |
| `grainSize` | number | `0.6` | 0.15〜1.8 / 厳密 0.1〜3 | × | 粒の大きさ（小さいほど細かい砂利・砂、大きいほどゴロゴロした石・瓦礫） |
| `density` | number | `0.85` | 0.1〜1.5 / 厳密 0.05〜2.5 | × | マイクロ衝突の発生密度倍率 |
| `grit` | number | `0.75` | 0〜1.5 / 厳密 0〜2 | × | 粒間の粗大 stick-slip 噛み込み＆微細擦過雑音の強さ |
| `scatter` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 荷重が抜けたあとに遅れて転がり落ちる小石・破片バウンスの量 |
| `spread` | number | `0.48` | 0〜1 / 厳密 0〜1 | × | 粒衝突のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.granular",
  "material": "gravel",
  "pressure": {
    "keys": [
      [
        0,
        0.95,
        "outQuad"
      ],
      [
        0.22,
        0.85,
        "inQuad"
      ],
      [
        0.55,
        0.05
      ]
    ]
  },
  "shear": {
    "keys": [
      [
        0,
        0.75,
        "linear"
      ],
      [
        0.35,
        0.9,
        "inQuad"
      ],
      [
        0.62,
        0.04
      ]
    ]
  },
  "grainSize": 0.65,
  "density": 0.9,
  "grit": 0.85,
  "scatter": 0.55,
  "seed": 12
}
```

## `phys.fracture`

前兆のミシミシ亀裂→主破断ショック→大小破片の飛び散り＆着地バウンスを 1 ノードで連続合成する多段破壊物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"wood_snap"` | wood_snap / bone / rock / ice_crack / glass_shatter / metal_tear | × | 破壊材質（wood_snap=木折り/箱破壊, bone=骨砕き, rock=岩崩落, ice_crack=氷亀裂, glass_shatter=ガラス破砕, metal_tear=金属裂断） |
| `stress` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 主破断前のミシミシ前兆亀裂の強さ（0 で即座に破断） |
| `breakAt` | number (s) | `0.12` | 0〜1.5 / 厳密 0〜4 | × | 主破断ショックが発生する時刻（stress=0 のときは 0s 推奨） |
| `hardness` | number | `0.72` | 0.1〜1 / 厳密 0.05〜1 | × | 乾燥・脆さの硬さ（高いほど乾いた鋭いパキッ、低いほど繊維質で湿った引き裂き） |
| `debris` | number | `0.7` | 0〜1 / 厳密 0〜1.5 | × | 破断後に飛び散り着地バウンスする破片群の豊かさ |
| `size` | number | `0.75` | 0.2〜2 / 厳密 0.1〜4 | × | 破壊対象の大きさ（大きいほど低く重い衝撃になる） |
| `spread` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 破片散乱のステレオ広がり |
| `stage` | enum | `"all"` | all / pre / rupture / debris / dust | × | 抽出するステージ（all=全ステージ合成, pre=前兆亀裂のみ, rupture=主破断のみ, debris=破片バウンスのみ, dust=砂塵ノイズのみ） |
| `preGain` | number | `1` | 0〜2 / 厳密 0〜4 | × | 前兆亀裂（Stage 1）のゲイン倍率（0 でミュート） |
| `ruptureGain` | number | `1` | 0〜2 / 厳密 0〜4 | × | 主破断ショック（Stage 2）のゲイン倍率（0 でミュート） |
| `debrisGain` | number | `1` | 0〜2 / 厳密 0〜4 | × | 破片バウンス（Stage 3）のゲイン倍率（0 でミュート） |
| `dustGain` | number | `1` | 0〜2 / 厳密 0〜4 | × | 微細砂塵ノイズ（Stage 4）のゲイン倍率（0 でミュート） |
| `dispersion` | number | `0` | 0〜1 / 厳密 0〜1 | × | 主破断ショックへ掛ける弾性板曲げ波分散の強さ（0 で無効、氷・ガラス・金属板の『ピシィィン！』感） |
| `spanSec` | number (s) | `0` | 0〜5 / 厳密 0〜15 | × | 破片バウンス（Stage 3）の落下・収束スパン秒数（0 で audio.duration 依存の既定挙動、>0 で尺非依存に収束時間を制御） |
| `ampDecay` | number (dB) | `0` | 0〜48 / 厳密 0〜60 | × | 破片バウンス（Stage 3）の終端へ向けた減衰量（dB。0 で既定のまま、12〜24 で後半の破片再膨張を防ぎ自然に収束） |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.fracture",
  "material": "wood_snap",
  "stress": 0.7,
  "breakAt": 0.14,
  "hardness": 0.78,
  "debris": 0.75,
  "size": 0.8,
  "seed": 11
}
```

## `phys.crunch`

荷重で砂利・凍雪・落ち葉・骨・木片・甲殻が噛み合って『ザリッ・ザクッ・バリッ！』と潰れる瞬間を専用合成する噛み込み物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"gravel_bite"` | gravel_bite / crust_snow / dry_leaves / bone_crush / wood_splinter / shell_crunch | × | 噛み砕き材質（gravel_bite=砂利のザリッ噛み込み, crust_snow=凍雪ザクッ, dry_leaves=落ち葉＆小枝バリッ, bone_crush=骨粉砕, wood_splinter=木片潰れ, shell_crunch=甲殻パリッ） |
| `force` | number | `0.9` | 0〜1.5 / 厳密 0〜2 | ○ | 踏み込み・圧潰荷重（急上昇する瞬間に下降噛み込みアバランチを発火。keys や env.curve からの mod 変調で連続歩行にも同期可能） |
| `bite` | number | `0.9` | 0.1〜1.5 / 厳密 0〜2 | × | 噛み込み瞬間の歯切れ・下降スウィープ咬合の強さ |
| `coarseness` | number | `0.8` | 0.2〜1.5 / 厳密 0.1〜2.5 | × | 粒・破片の粗さ（大きいほど角張った粗いゴリッ・ザリッ、小さいほど細密なサクッ） |
| `spread` | number | `0.42` | 0〜1 / 厳密 0〜1 | × | 破片と噛み込み音のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.crunch",
  "material": "gravel_bite",
  "force": {
    "keys": [
      [
        0,
        1,
        "outQuad"
      ],
      [
        0.16,
        0.35,
        "inQuad"
      ],
      [
        0.34,
        0.04
      ],
      [
        0.42,
        0.95,
        "outQuad"
      ],
      [
        0.64,
        0.04
      ]
    ]
  },
  "bite": 0.95,
  "coarseness": 0.85,
  "spread": 0.42,
  "seed": 17
}
```

## `phys.motor`

rpm 動的制御によるエンジン・ジェットタービン・メカサーボ・ドローン・チェーンソー・ホバーの回転物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"engine"` | engine / turbine / servo / drone / saw / hover | × | 動力モデル（engine=内燃エンジン, turbine=ジェットタービン, servo=電動サーボ/メカ関節, drone=マルチローター, saw=チェーンソー, hover=SFホバー推進） |
| `rpm` | number (rpm) | `2400` | 300〜18000 / 厳密 60〜40000 | ○ | 回転数（アニメーションで吹かし・加速・停止を描く。loop=true かつ定数時は整数周期に自動同期） |
| `load` | number | `0.55` | 0〜1 / 厳密 0〜1.5 | ○ | 負荷・スロットル開度（上げるほど燃焼圧・ジェット噴射・歪みが増す） |
| `cylinders` | int | `4` | 1〜12 / 厳密 1〜24 | × | 気筒数／タービン翼数（多いほど高周波で滑らかな回転音） |
| `roughness` | number | `0.3` | 0〜1 / 厳密 0〜1 | ○ | 回転ムラ・排気振動・機械荒さ |
| `spread` | number | `0.32` | 0〜1 / 厳密 0〜1 | × | 排気・空気流のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.motor",
  "model": "turbine",
  "rpm": {
    "from": 1200,
    "to": 12000,
    "start": 0,
    "end": 0.7,
    "ease": "inOutQuad",
    "curve": "exp"
  },
  "load": 0.72,
  "cylinders": 6,
  "roughness": 0.25,
  "seed": 9
}
```

## `phys.cloth`

布・羽ばたき・紙・革・鞭・旗のはためきを空気変位＋非線形張力スナップ＋繊維摩擦で合成する物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"wing"` | fabric / wing / paper / leather / whip / flag | × | 素材・挙動（fabric=マント/衣服, wing=鳥/竜の羽ばたき, paper=紙めくり/書簡, leather=革装備, whip=鞭の超音速クラック, flag=風にはためく旗） |
| `intensity` | number | `0.85` | 0〜1.5 / 厳密 0〜2 | ○ | 振り・はためきの勢い（アニメーションで強弱や緩急を描く） |
| `size` | number | `0.6` | 0.1〜1.5 / 厳密 0.05〜2 | × | 布や翼の大きさ（大きいほど低く重い空気の押し出しになる） |
| `crispness` | number | `0.6` | 0〜1 / 厳密 0〜1 | × | 張り・パリパリ感・高域摩擦の鋭さ |
| `flaps` | int | `1` | 1〜8 / 厳密 1〜16 | × | 羽ばたき・振りの回数（flag は連続はためき） |
| `spread` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 空気流と繊維のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.cloth",
  "material": "wing",
  "intensity": 0.9,
  "size": 0.8,
  "crispness": 0.55,
  "flaps": 2,
  "seed": 21
}
```

## `phys.organic`

斬撃・打撃の肉厚ヒット、スライム／沼のぬめり、甲殻粉砕、呼吸、心音を合成する生体・粘性物理モデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"flesh_hit"` | flesh_hit / slime / squelch / shell_crush / breath / heartbeat | × | 生体モデル（flesh_hit=重い肉厚ヒット, slime=スライム/粘液, squelch=ぬめり/圧搾, shell_crush=甲殻/硬皮粉砕, breath=生物の息遣い, heartbeat=鼓動） |
| `wetness` | number | `0.65` | 0〜1 / 厳密 0〜1.5 | ○ | 湿り気・粘液ピチャ音・吸い付き気泡の強さ |
| `weight` | number | `0.75` | 0.2〜1.5 / 厳密 0.1〜2.5 | × | 体格・肉厚の重さ（大きいほど低く重い胴衝撃になる） |
| `intensity` | number | `0.9` | 0〜1.5 / 厳密 0〜2 | ○ | 衝撃・動きの勢い（アニメーションで呼吸や粘液のうねりを制御） |
| `viscosity` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 粘性（低いほど水っぽい、高いほどドロッと粘り気がある） |
| `spread` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 飛沫・気泡のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.organic",
  "model": "flesh_hit",
  "wetness": 0.7,
  "weight": 0.85,
  "intensity": 1,
  "viscosity": 0.5,
  "seed": 17
}
```

## `phys.weather`

4 層リアル雨（近景多面着弾・地面跳ね返り 2 次飛沫・水溜り流し水・遠景反響雨幕）および突風・雷鳴・雹・波打ち際を物理合成する（loop: true シームレス対応）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"rain_heavy"` | rain_light / rain_heavy / wind_gust / thunder / hail / surf | × | 気象モデル（rain_light=小雨, rain_heavy=豪雨, wind_gust=突風, thunder=雷鳴ロール, hail=雹の打ち付け, surf=波打ち際） |
| `intensity` | number | `0.85` | 0〜1.5 / 厳密 0〜2 | ○ | 気象の勢い（アニメーションで突風うねりや雷の波を描く） |
| `density` | number | `0.8` | 0.1〜1.5 / 厳密 0.05〜2.5 | × | 雨粒・雹・雷クラックの発生密度 |
| `surface` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 着弾面の硬さ（0=草木・土の柔らかい音、1=アスファルト・屋根の硬い音） |
| `puddle` | number | `0.55` | 0〜1.5 / 厳密 0〜2 | × | 水溜りの跳ね水・雨樋の流し水・液音飛沫の豊かさ（雨・雹・波で有効） |
| `splashback` | number | `0.72` | 0〜1.5 / 厳密 0〜2 | × | 地面で雨が跳ね返る 2 次クラウン飛沫＆地面スプラッシュ霧の豊かさ（雨・雹で有効） |
| `farEcho` | number | `0.68` | 0〜1.5 / 厳密 0〜2 | × | 20〜120m 先の街や林で反響し続ける遠景雨幕キャノピーの奥行き（雨・雹で有効） |
| `weight` | number | `0.72` | 0〜1.5 / 厳密 0〜2 | × | 風の重厚な低域大気圧うねり・バフェッティング量（突風・雷鳴・波で有効） |
| `distance` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 現象までの距離感（0=至近距離の鮮明さ、1=遠方の重く丸い響き） |
| `spread` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.weather",
  "model": "rain_heavy",
  "intensity": 0.85,
  "density": 0.9,
  "surface": 0.6,
  "puddle": 0.65,
  "splashback": 0.78,
  "farEcho": 0.72,
  "weight": 0.75,
  "distance": 0.3,
  "spread": 0.7,
  "seed": 13
}
```

## `phys.wind`

大気圧サブ塊・左右移動する 2 系統轟風・非同期 4 声エオリアン渦鳴り・高域シアー鞭風を幾重にも重ねる重厚風物理エンジン（loop: true シームレス対応）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `environment` | enum | `"gale"` | gale / canyon / blizzard / forest / eaves / vacuum | × | 風の環境（gale=重厚暴風, canyon=峡谷唸り風, blizzard=吹雪, forest=木立を揺らす風, eaves=軒先・隙間風, vacuum=低圧深淵風） |
| `intensity` | number | `0.92` | 0〜1.5 / 厳密 0〜2 | ○ | 風の勢い（アニメーションで突風の襲来・静まりを描く） |
| `weight` | number | `1.05` | 0〜1.5 / 厳密 0〜2 | × | 22〜120Hz の大気圧サブ轟音・バフェッティングの重厚さ |
| `howl` | number | `0.8` | 0〜1.5 / 厳密 0〜2 | × | 非同期 4 声エオリアン渦鳴り（ヒュー・ゴーの重なり）の豊かさ |
| `turbulence` | number | `0.85` | 0.1〜1.5 / 厳密 0.05〜2 | × | 突風のうねり深さ・左右移動コントラスト・乱流の荒さ |
| `spread` | number | `0.78` | 0〜1 / 厳密 0〜1 | × | 各風レイヤーのステレオ移動・配置の広さ |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.wind",
  "environment": "gale",
  "intensity": 0.95,
  "weight": 1.15,
  "howl": 0.85,
  "turbulence": 0.9,
  "spread": 0.8,
  "seed": 44
}
```

## `phys.water`

海岸の打ち寄せ＆明確な引き波（バックウォッシュ＋濡れ小石転がり）・渓流・滝・水中・急流・港のさざ波を合成する（loop: true 自動シームレス）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"ocean_surf"` | ocean_surf / mountain_stream / waterfall / underwater / river_rapids / harbor_lap | × | 水環境モデル（ocean_surf=海岸の波＆引き波, mountain_stream=渓流せせらぎ, waterfall=滝＆滝壺, underwater=水中没入, river_rapids=急流, harbor_lap=港のさざ波） |
| `intensity` | number | `0.92` | 0〜1.5 / 厳密 0〜2 | ○ | 水勢・波の強さ（アニメーションで波の接近・滝への接近を描く） |
| `surge` | number | `0.88` | 0〜1.5 / 厳密 0〜2 | × | 低域静水圧サージ・波の押し寄せと砕波クレストの重厚さ |
| `foam` | number | `0.82` | 0〜1.5 / 厳密 0〜2 | × | 砕波フォーム・飛沫・浜へ広がる泡の量 |
| `backwash` | number | `0.88` | 0〜1.5 / 厳密 0〜2 | × | 引き波（バックウォッシュ）の強さ：砕波後に低域が引き、6.5→1.8kHz へ下がる泡引き音と湿った小石転がりが海へ戻る量 |
| `bubbles` | number | `0.78` | 0〜1.5 / 厳密 0〜2 | × | 非同期 Minnaert 気泡コーラス（渓流のポコポコ・水中の泡）の密度 |
| `spread` | number | `0.82` | 0〜1 / 厳密 0〜1 | × | 海岸線・川幅・気泡配置のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.water",
  "model": "ocean_surf",
  "intensity": 0.95,
  "surge": 0.96,
  "foam": 0.86,
  "backwash": 1.05,
  "bubbles": 0.6,
  "spread": 0.84,
  "seed": 23
}
```

## `phys.fire`

焚き火・松明・業火・火炎放射・ガスバーナー・残り火を対流炎圧・燃焼乱流・薪パチパチで物理合成する（loop: true 自動シームレス）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"campfire"` | campfire / torch / inferno / flamethrower / gas_burner / embers | × | 炎モデル（campfire=焚き火, torch=松明, inferno=業火, flamethrower=火炎放射, gas_burner=ガスバーナー, embers=残り火） |
| `intensity` | number | `0.85` | 0〜1.5 / 厳密 0〜2 | ○ | 燃焼の勢い（アニメーションで燃え上がり・鎮火・噴射を描く） |
| `roar` | number | `0.78` | 0〜1.5 / 厳密 0〜2 | × | 30〜180Hz のボボボ対流炎圧・轟き成分の強さ |
| `crackle` | number | `0.75` | 0〜1.5 / 厳密 0〜2 | × | 薪の樹脂破裂・火の粉パチパチの密度と強さ |
| `size` | number | `0.85` | 0.2〜2.5 / 厳密 0.1〜4 | × | 炎の物理サイズ（大きいほど低く重い対流うねりになる） |
| `spread` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 火の粉と燃焼乱流のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.fire",
  "model": "campfire",
  "intensity": 0.88,
  "roar": 0.8,
  "crackle": 0.82,
  "size": 0.9,
  "spread": 0.58,
  "seed": 19
}
```

## `phys.rattle`

鎖・甲冑・鍵束・硬貨・骨・ガラス片など複数の硬質パーツがぶつかり擦れ合う装備・ガタつき物理モデル（loop: true 対応）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"chain"` | chain / armor / keys / coins / bones / glass_pile | × | 硬質クラスター材質（chain=鉄鎖, armor=金属甲冑, keys=鍵束, coins=硬貨袋, bones=骸骨/骨塊, glass_pile=ガラス片） |
| `motion` | number | `0.8` | 0〜1.5 / 厳密 0〜2 | ○ | 揺れ・移動の勢い（アニメーションで歩行リズムや急停止のジャラッを描く） |
| `weight` | number | `0.85` | 0.25〜2.5 / 厳密 0.15〜4 | × | パーツの質量・大きさ（大きいほど低く重い鉄鎖・重鎧になる） |
| `density` | number | `0.85` | 0.1〜1.5 / 厳密 0.05〜2.5 | × | パーツ衝突の密度倍率 |
| `damping` | number | `0.52` | 0.1〜1 / 厳密 0.05〜1 | × | パーツ同士の接触減衰（高いほど乾いた短いカチャ音、低いほど響きが残る） |
| `spread` | number | `0.48` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.rattle",
  "material": "chain",
  "motion": {
    "keys": [
      [
        0,
        0.95,
        "outQuad"
      ],
      [
        0.22,
        0.72,
        "inOutQuad"
      ],
      [
        0.46,
        0.9,
        "outQuad"
      ],
      [
        0.76,
        0.08
      ]
    ]
  },
  "weight": 0.95,
  "density": 0.9,
  "damping": 0.55,
  "spread": 0.45,
  "seed": 27
}
```

## `phys.blade`

広帯域硬鋼激突ショック・3 連チャタリング・非線形たわみ 14 密結合モード・刃擦れ・空力風切りを一体合成する剣戟・抜刀・刃物物理エンジン

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"steel_clash"` | katana_draw / steel_clash / parry_ring / dagger_slice / heavy_cleave / blade_scrape | × | 刃物モデル（katana_draw=抜刀, steel_clash=剣戟激突, parry_ring=受け流し弾き, dagger_slice=短剣斬撃, heavy_cleave=大剣一閃, blade_scrape=鍔迫り合い刃擦れ） |
| `intensity` | number | `0.95` | 0〜1.5 / 厳密 0〜2 | ○ | 接触圧・振り抜きの勢い（アニメーションで抜刀速度・鍔迫り合い押し込み・連撃を制御） |
| `pitch` | number (Hz) | `820` | 220〜4200 / 厳密 120〜7200 | ○ | 鋼ブレードの基本共振周波数（大剣は低く、日本刀・短剣は高い） |
| `edge` | number | `0.74` | 0〜1 / 厳密 0〜1.5 | × | 刃先の鋭さ・広帯域硬鋼アタック＆高次エッジバイトの強さ |
| `slide` | number | `0.56` | 0〜1 / 厳密 0〜1.5 | × | 刃同士の接触点滑走によるピッチ滑空と擦り摩擦の深さ |
| `whoosh` | number | `0.45` | 0〜1.5 / 厳密 0〜2 | × | 刃先エッジの渦離脱風切り（シュッ／ヒュン）成分の量 |
| `decay` | number (s) | `0.78` | 0.08〜3.5 / 厳密 0.04〜6 | × | 鋼ブレード余韻の減衰時間 |
| `spread` | number | `0.62` | 0〜1 / 厳密 0〜1 | × | 鋼の回転シマー・モード定位のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.blade",
  "model": "steel_clash",
  "intensity": {
    "keys": [
      [
        0,
        1,
        "outExpo"
      ],
      [
        0.14,
        0.38,
        "outQuad"
      ],
      [
        0.52,
        0.05
      ]
    ]
  },
  "pitch": 780,
  "edge": 0.82,
  "slide": 0.62,
  "whoosh": 0.38,
  "decay": 0.85,
  "spread": 0.65,
  "seed": 17
}
```

## `phys.ballistic`

超音速 N 波クラック・銃口ガス膨張爆風・ボルト/スライド金属リコイル・屋外スラップ反射・空薬莢バウンドを一体合成する物理発砲エンジン

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"rifle"` | pistol / rifle / shotgun / sniper_crack / cannon / bow_release | × | 発砲モデル（pistol=拳銃, rifle=ライフル, shotgun=散弾銃, sniper_crack=狙撃銃, cannon=大砲, bow_release=強弓の弦弾き＆矢飛翔） |
| `caliber` | number | `1` | 0.4〜2.2 / 厳密 0.25〜3.5 | × | 口径・質量スケール（大きいほど低く重く長い爆風になる） |
| `crack` | number | `0.92` | 0〜1.5 / 厳密 0〜2 | × | 超音速 N 波・鋭利マズルクラックの強さ |
| `mech` | number | `0.78` | 0〜1.5 / 厳密 0〜2 | × | 機関部（撃鉄・ボルト・スライド・弓弦）の硬質な機械リコイル量 |
| `casing` | number | `0.68` | 0〜1.5 / 厳密 0〜2 | × | 発砲後に硬い地面へ跳ねる真鍮空薬莢バウンド音の強さ |
| `tail` | number | `0.74` | 0〜1.5 / 厳密 0〜2 | × | 屋外スラップバック反射・遠景爆風ロールの量 |
| `distance` | number (m) | `3.5` | 0.5〜120 / 厳密 0.3〜300 | × | 射手からの聴取距離（近いほど機械音とサブ圧が明瞭、遠いほど N 波先行＋空気吸収） |
| `spread` | number | `0.58` | 0〜1 / 厳密 0〜1 | × | スラップバック反射と空薬莢バウンドのステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.ballistic",
  "model": "rifle",
  "caliber": 1.05,
  "crack": 0.96,
  "mech": 0.82,
  "casing": 0.78,
  "tail": 0.76,
  "distance": 3,
  "spread": 0.6,
  "seed": 29
}
```

## `phys.debris`

瓦礫・ガラス片・木片・金属ボルト・貝砂・氷片が複数サイズで多点落下し、重力バウンド＆転がり収束する物理カスケードモデル

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"rock_fall"` | rock_fall / glass_rain / wood_clatter / metal_bolts / shell_sand / ice_shards | × | 破片材質（rock_fall=瓦礫/落石, glass_rain=ガラス片, wood_clatter=木片/板屑, metal_bolts=金属ボルト/薬莢群, shell_sand=小石/貝砂, ice_shards=氷片） |
| `amount` | number | `0.85` | 0.15〜1.5 / 厳密 0.1〜2 | × | 降り注ぐ破片の個数密度 |
| `size` | number | `1` | 0.35〜2.5 / 厳密 0.2〜4 | × | 破片サイズのスケール（大きいほど低く重い塊になる） |
| `bounce` | number | `0.78` | 0.1〜1.2 / 厳密 0.05〜1.4 | × | 床の硬さ・跳ね返り回数（高いほど硬い石床で長く跳ね転がる） |
| `cascade` | number | `0.62` | 0.08〜1 / 厳密 0.04〜1 | × | 落下タイミングのばらけ幅（小さいほど一斉に着弾、大きいほどパラパラ長く降り続く） |
| `dust` | number | `1` | 0〜1 / 厳密 0〜2 | × | 落下に連動する粉塵・細粒ノイズ量（0 で完全オフ、1.0 で材質既定の標準粉塵） |
| `spanSec` | number (s) | `0` | 0〜4 / 厳密 0〜15 | × | 破片落下が広がる時間幅（0 で audio.duration に自動追従、>0 で全体の尺に依存せず指定秒数内に収束） |
| `ampDecay` | number (dB) | `0` | 0〜36 / 厳密 0〜60 | × | 落下時間幅の末尾に向けた破片音量の減衰量（0 で均一、12〜24dB で後半へ自然に収束） |
| `spread` | number | `0.78` | 0〜1 / 厳密 0〜1 | × | 破片着弾位置のステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.debris",
  "material": "rock_fall",
  "amount": 0.92,
  "size": 1.05,
  "bounce": 0.82,
  "cascade": 0.58,
  "spread": 0.78,
  "seed": 37
}
```

## `phys.crowd`

酒場のざわめき・大歓声・拍手・軍隊行進・羽虫の大群・鳥の群れを複数個体の非同期エージェントで合成する群集エンジン（loop: true 自動シームレス）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"tavern_murmur"` | tavern_murmur / stadium_cheer / applause / marching_army / insect_swarm / flock_wings | × | 群集モデル（tavern_murmur=酒場/街のざわめき, stadium_cheer=大歓声, applause=拍手喝采, marching_army=軍隊行進, insect_swarm=羽虫の大群, flock_wings=鳥群の羽ばたき） |
| `density` | number | `0.85` | 0.15〜1.5 / 厳密 0.1〜2 | × | 個体数・群集の密度 |
| `energy` | number | `0.9` | 0〜1.5 / 厳密 0〜2 | ○ | 活気・勢い（アニメーションで歓声の沸き上がりや行進の接近を描く） |
| `pace` | number | `1` | 0.4〜2.2 / 厳密 0.25〜3.5 | × | 話速・拍手テンポ・行進歩速・羽ばたき速度の倍率 |
| `spread` | number | `0.84` | 0〜1 / 厳密 0〜1 | × | 群集の左右ステレオ広がり |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.crowd",
  "model": "tavern_murmur",
  "density": 0.92,
  "energy": 0.95,
  "pace": 1,
  "spread": 0.84,
  "seed": 55
}
```

## `phys.bowed`

Helmholtz スティックスリップ弓摩擦と導波管弦で擦弦・ホラー水琴・張力ワイヤー・弓引き絞りを合成する物理音源（loop: true 自動シームレス）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"waterphone"` | waterphone / horror_strings / cello_drone / wire_tension / bow_draw / saw_singing | × | 擦弦モデル（waterphone=ホラー水琴, horror_strings=不協和ホラー弦, cello_drone=重厚チェロ持続, wire_tension=鋼鉄ワイヤー張力, bow_draw=弓引き絞り軋み, saw_singing=幻想的ノコギリ音） |
| `pitch` | number (Hz) | `260` | 55〜1800 / 厳密 35〜3500 | ○ | 基本音程（アニメーションで恐怖のピッチ上昇やワイヤー緊張を描く） |
| `pressure` | number | `0.72` | 0.1〜1.5 / 厳密 0.02〜2 | ○ | 弓圧（高いほど倍音が荒れて軋み・スクラッチが増す） |
| `bowSpeed` | number | `0.8` | 0〜1.5 / 厳密 0〜2 | ○ | 弓の移動速度（0 で弓が止まり余韻だけが残る） |
| `rosin` | number | `0.55` | 0〜1.5 / 厳密 0〜2 | ○ | 松脂のザラつき・スティックスリップ擦過ノイズ量 |
| `inharmonic` | number | `0.45` | 0〜1 / 厳密 0〜1.5 | × | 金属ロッドや不協和群の非調和広がり |
| `vibrato` | number | `0.45` | 0〜1.5 / 厳密 0〜2 | × | ビブラート・水揺れピッチ変調の深さ |
| `spread` | number | `0.72` | 0〜1 / 厳密 0〜1 | × | 弦群・共鳴のステレオ広がり |
| `seed` | int | `17` | 0〜999999 | × | 乱数シード |
| `gain` | number (dB) | `0` | -24〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.bowed",
  "model": "waterphone",
  "pitch": {
    "from": 290,
    "to": 420,
    "ease": "inOutQuad"
  },
  "pressure": 0.78,
  "bowSpeed": 0.85,
  "rosin": 0.65,
  "vibrato": 0.6,
  "seed": 17
}
```

## `phys.pneumatic`

圧縮空気・蒸気・油圧ピストン・SF エアロック・ガス漏れを音速ノズル噴流とバルブ機械音で合成する流体物理エンジン（loop: true 自動シームレス）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"airlock_seal"` | airlock_seal / hydraulic_piston / steam_valve / gas_leak / tire_hiss / spray_burst | × | 空圧・油圧モデル（airlock_seal=SFエアロック開放, hydraulic_piston=巨大ロボ油圧排気, steam_valve=蒸気安全弁, gas_leak=高圧ガス漏れ, tire_hiss=空気抜け, spray_burst=スプレー/消火器） |
| `pressure` | number | `0.92` | 0〜1.5 / 厳密 0〜2 | ○ | タンク圧力（アニメーションでプシュッ！の開放〜減圧カーブを自在に制御） |
| `aperture` | number | `0.72` | 0.1〜1.5 / 厳密 0.05〜2 | ○ | ノズル開度（小さいほど鋭い高域ヒス、大きいほど太い轟音ジェット） |
| `valve` | number | `0.82` | 0〜1.5 / 厳密 0〜2 | × | 開放瞬間の金属バルブ・ロック解除クリックの強さ |
| `pipeTone` | number | `1` | 0.4〜2.5 / 厳密 0.25〜4 | × | 配管・ノズル共鳴ピッチ倍率（低いほど大型重機、高いほど細管） |
| `moisture` | number | `0.45` | 0〜1.5 / 厳密 0〜2 | × | 蒸気水滴・飛沫スパッタ量 |
| `spread` | number | `0.68` | 0〜1 / 厳密 0〜1 | × | 噴流と管鳴りのステレオ広がり |
| `seed` | int | `23` | 0〜999999 | × | 乱数シード |
| `gain` | number (dB) | `0` | -24〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.pneumatic",
  "model": "airlock_seal",
  "pressure": {
    "keys": [
      [
        0,
        1,
        "outQuad"
      ],
      [
        0.42,
        0.35,
        "outExpo"
      ],
      [
        0.95,
        0.02
      ]
    ]
  },
  "aperture": 0.85,
  "valve": 0.9,
  "pipeTone": 0.95,
  "seed": 23
}
```

## `phys.fauna`

小鳥のさえずり・猛禽遠鳴き・夜のコオロギ・夏の蝉時雨・湿地の蛙合唱・フクロウを物理発声モデルで合成する自然生態エンジン（loop: true 自動シームレス）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"songbird_forest"` | songbird_forest / crow_hawk / night_crickets / summer_cicadas / marsh_frogs / owl_twilight | × | 生態モデル（songbird_forest=朝の森の小鳥, crow_hawk=カラス/猛禽遠鳴き, night_crickets=夜のコオロギ＆鈴虫, summer_cicadas=夏の蝉時雨, marsh_frogs=湿地のカエル合唱, owl_twilight=夕暮れ〜夜のフクロウ） |
| `density` | number | `0.85` | 0.15〜1.5 / 厳密 0.05〜2 | × | 生息密度・鳴き個体数 |
| `activity` | number | `0.88` | 0.1〜1.5 / 厳密 0〜2 | ○ | 鳴きの活発さ・音量エネルギー |
| `distance` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 距離感（高いほど高域が減衰して森の奥行き・遠鳴きになる） |
| `spread` | number | `0.82` | 0〜1 / 厳密 0〜1 | × | 自然空間のステレオ広がり |
| `seed` | int | `31` | 0〜999999 | × | 乱数シード |
| `gain` | number (dB) | `0` | -24〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.fauna",
  "model": "songbird_forest",
  "density": 0.9,
  "activity": 0.92,
  "distance": 0.32,
  "spread": 0.82,
  "seed": 31
}
```

## `phys.card`

厚紙・スリーブ入りカードのスライド・めくり・配置・リフル・ブリッジ・ファン展開・オーバーハンド・山札揃え・指弾きを合成するカード物理フォーリーモデル（loop: true 連続アクションは完全シームレス、単発系は周期反復対応）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `action` | enum | `"flip"` | slide / flip / place / riffle / bridge / fan / overhand / tap_stack / flick | × | カード動作（slide=ドロー/スライド, flip=しなりめくり, place=盤面配置, riffle=リフルシャッフル, bridge=ブリッジ戻し, fan=手札扇展開, overhand=オーバーハンドシャッフル, tap_stack=山札トントン揃え, flick=指弾きスナップ） |
| `sleeve` | enum | `"matte"` | paper / matte / gloss / rigid | × | カード／スリーブ材質（paper=素の厚紙, matte=エンボスマットスリーブ, gloss=光沢クリアスリーブ, rigid=硬質プラスチック/ローダー） |
| `surface` | enum | `"playmat"` | playmat / felt / wood / glass | × | 盤面材質（playmat=ラバー/布プレイマット, felt=フェルト卓, wood=木製テーブル, glass=ガラス/硬質デスク） |
| `stiffness` | number | `0.62` | 0.1〜1 / 厳密 0.05〜1.5 | × | カードの厚み・張り（低いほど薄く柔らかい紙、高いほど張りの強い厚紙・硬質カード） |
| `cards` | int | `28` | 1〜80 / 厳密 1〜120 | × | 束の枚数（riffle / bridge / fan の弾き枚数、overhand / tap_stack の束密度・重量に直結） |
| `spanSec` | number (s) | `0` | 0〜3 / 厳密 0〜8 | × | 動作の基準尺（slide / flip / riffle / bridge / fan / overhand に有効。0=動作・枚数・速度から自動算出、>0=総尺の約86%以内で明示指定） |
| `speed` | number | `0.78` | 0.15〜1.5 / 厳密 0.05〜2.5 | ○ | 操作・滑走・シャッフル速度（アニメーションで加減速やドラッグ速度を描ける） |
| `force` | number | `0.85` | 0〜1.5 / 厳密 0〜2 | ○ | 力の強さ・叩きつけ勢い（0 で完全無音。place / flip / tap_stack / flick では keys 再立ち上がりで連打発火可能） |
| `spread` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり（リフル左右束の距離・ファン展開幅・スライド移動パン幅） |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種（個体差・カード 1 枚ごとの揺らぎ） |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.card",
  "action": "riffle",
  "sleeve": "matte",
  "surface": "playmat",
  "stiffness": 0.65,
  "cards": 32,
  "speed": 0.85,
  "force": 0.88,
  "spread": 0.55,
  "seed": 11
}
```

## `phys.foil`

TCG パック袋（アルミ蒸着・クリア PP・クラフト紙・ワックス紙）の引き裂き・シール剥離・クシャつき座屈・開封ポップを合成する薄膜物理モデル（loop: true 連続アクションは完全シームレス、pop_open は周期反復対応）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `action` | enum | `"tear"` | tear / peel / crinkle / pop_open | × | パック動作（tear=上部引き裂き開封, peel=熱圧着シール剥離, crinkle=掴み・しわ寄せパリパリ, pop_open=密閉空気抜け＋口開きポップ） |
| `material` | enum | `"mylar_foil"` | mylar_foil / cellophane / kraft_paper / wax_pack | × | 袋の材質（mylar_foil=アルミ蒸着TCGパック, cellophane=透明PP袋, kraft_paper=クラフト紙パック, wax_pack=レトロワックス紙袋） |
| `spanSec` | number (s) | `0` | 0〜3 / 厳密 0〜8 | × | 動作の基準尺（tear / peel / crinkle / pop_open 余韻に有効。0=グラフ尺から自動、>0=総尺の約90%以内で終了時刻を明示指定） |
| `speed` | number | `0.8` | 0.1〜1.5 / 厳密 0.05〜2.5 | ○ | 引き裂き・剥離・握り速度（アニメーションで『ゆっくり焦らす→一気に引き切る』を表現可） |
| `tension` | number | `0.72` | 0.1〜1 / 厳密 0.05〜1.5 | × | フィルムの張り・引っ張り強度（高いほど高域寄りで鋭い裂断・パリつきになる） |
| `crinkle` | number | `0.68` | 0〜1.5 / 厳密 0〜2 | × | 周囲フィルムのパリパリ座屈クリック量（0 で完全オフ） |
| `spread` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | ステレオ広がり（tear では左→右へ引き裂くパン移動幅にも連動） |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "phys.foil",
  "action": "tear",
  "material": "mylar_foil",
  "speed": {
    "keys": [
      [
        0,
        0.55,
        "inQuad"
      ],
      [
        0.36,
        1.15,
        "outQuad"
      ],
      [
        0.64,
        0.95
      ]
    ]
  },
  "tension": 0.76,
  "crinkle": 0.7,
  "spread": 0.55,
  "seed": 19
}
```

## `phys.object`

振動位相・振幅・打点選択的物理制振を継続保持する共有共鳴体。seq.exciter や内蔵バウンス／雪崩・decompose 共振表を単一パスで鳴らす

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 外部励振信号（seq.exciter 出力なら events メタデータも自動連携。未接続時は内蔵モデルで発音） |
| `contactCv` | 任意 | 任意の外部接触制振 CV（0..1） |
| `posCv` | 任意 | 任意の外部打点位置 CV（0..1） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"metal"` | metal / glass / wood / stone / bell / ice / plate / membrane / beam / custom | × | 材質共振テーブル（custom 時は customModes を使用） |
| `customModes` | string | `""` | 文字列 / 数式 | × | material=custom 用の共振モード表（freqHz:amp:decaySec[:phaseRad] のカンマ区切り、最大 32 モード） |
| `freq` | number (Hz) | `440` | 40〜4000 / 厳密 20〜10000 | × | 基本共振周波数（material=custom 時は 440 で等倍、他値で比率スケール） |
| `modes` | int | `12` | 1〜20 / 厳密 1〜24 | × | 共振モード数 |
| `decay` | number (s) | `0.5` | 0.03〜4 / 厳密 0.005〜15 | × | 基本減衰時間 T60（material=custom 時は 0.5 で等倍、他値で比率スケール） |
| `brightness` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 高次モードの明るさと維持率 |
| `inharmonic` | number | `0.08` | 0〜1 / 厳密 0〜1 | × | 非調和度 |
| `dampingSlope` | number | `1` | 0.2〜4 / 厳密 0.1〜8 | × | 高次モード減衰傾斜 |
| `contactDamping` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | 接触窓中の打点位置選択的な物理制振（腹モードを抑え節モードを鳴り残す） |
| `wear` | number | `0` | 0〜1 / 厳密 0〜1 | × | 累積衝撃エネルギーによる微細ピッチ緩和・減衰増加（loop 時は定常平衡） |
| `spread` | number | `0.3` | 0〜1 / 厳密 0〜1 | × | モードごとのステレオ配置幅 |
| `model` | enum | `"bounce"` | bounce / avalanche / rattle / footstep / custom | × | in 未接続時に使う内蔵イベント発生モデル（in 接続時は外部励振が優先） |
| `count` | int | `6` | 1〜64 / 厳密 1〜256 | × | 内蔵モデルのイベント数 |
| `firstAt` | number (s) | `0` | 0〜5 / 厳密 0〜29 | × | 内蔵モデルの初回イベント時刻 |
| `interval` | number (s) | `0.12` | 0.006〜1.5 / 厳密 0.003〜10 | × | 内蔵モデルの初回間隔 |
| `restitution` | number | `0.62` | 0.3〜0.94 / 厳密 0.25〜0.96 | × | 内蔵モデルの反発係数 |
| `velocityDecay` | number | `0.72` | 0.3〜0.98 / 厳密 0.25〜0.99 | × | 内蔵モデルの強度減衰比 |
| `hardness` | number | `0.7` | 0.05〜1 / 厳密 0.05〜1 | × | 内蔵モデルの接触硬さ |
| `contactMs` | number (ms) | `2` | 0.4〜15 / 厳密 0.25〜50 | × | 内蔵モデルの基準接触時間 |
| `mass` | number | `1` | 0.2〜5 / 厳密 0.1〜10 | × | 内蔵モデルの相対質量 |
| `hitSpread` | number | `0.22` | 0〜0.45 / 厳密 0〜0.45 | × | 内蔵モデルの打点・定位ばらつき |
| `cascadeProb` | number | `0` | 0〜1 / 厳密 0〜1 | × | 内蔵モデルの二次カスケード発火確率 |
| `cascadeThreshold` | number | `0.55` | 0.1〜1.5 / 厳密 0.1〜2 | × | 内蔵モデルの二次カスケード閾値 |
| `maxHeroVoices` | int | `32` | 4〜64 / 厳密 1〜64 | × | 内蔵モデルの最大ヒーローボイス数 |
| `eventsSpec` | string | `""` | 文字列 / 数式 | × | 内蔵 model=custom 用のイベント仕様 |
| `seed` | int | `7` | 0〜999999 | × | 物体固有の微小デチューンとイベント乱数の種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.object",
  "material": "metal",
  "freq": 620,
  "modes": 12,
  "decay": 0.45,
  "contactDamping": 0.55,
  "model": "bounce",
  "count": 6,
  "interval": 0.12,
  "restitution": 0.62,
  "seed": 7
}
```

## `phys.surface`

空間座標（mm）に固定された 3 層サーフェス（帯域制限粗さ・歯列・摩耗ディフェクト）を接触軌跡で走査し、往復一致・摩耗変化する摩擦／励振音を生成する

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `lengthMm` | number (mm) | `200` | 10〜2000 / 厳密 5〜10000 | × | 表面の全長（mm） |
| `posMm` | number (mm) | `0` | 0〜2000 / 厳密 0〜10000 | ○ | 接触子の現在座標（keys / tween / mod で動かすと優先。定数のまま autoScan=true なら自動掃引） |
| `autoScan` | bool | `true` | true / false | × | posMm が定数のときに 0→lengthMm を自動掃引する |
| `direction` | enum | `"forward"` | forward / reverse / oscillate | × | 走査方向（reverse で同じ歯列・傷が逆順に鳴る、oscillate で往復） |
| `speedScale` | number | `1` | 0.1〜4 / 厳密 0.1〜4 | × | 自動掃引時の速度倍率（oscillate + loop 時は整数往復へスナップ） |
| `stopAt` | number | `1` | 0.05〜1 / 厳密 0.05〜1 | × | 自動掃引を途中停止する到達比（0.55 で途中まで動かして止まる） |
| `contactRadiusMm` | number (mm) | `2.5` | 0.3〜20 / 厳密 0.2〜50 | × | 接触半径（大きいほど細かい凹凸が平均化され丸い音になる） |
| `pressure` | number | `0.75` | 0〜2 / 厳密 0〜2 | ○ | 接触圧力（動的アニメーション・mod 対応） |
| `roughness` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 層 A：ミクロ空間粗さ（速度結合・コサイン帯域制限、静止時は厳密 DC=0） |
| `grainScaleMm` | number (mm) | `2.2` | 0.3〜25 / 厳密 0.2〜50 | × | 層 A：木目・粒子パターンの基準空間周期（mm） |
| `teethSpec` | string | `"uniform:18"` | 文字列 / 数式 | × | 層 B：歯列・目地・段差の空間定義（uniform:<mm> または mm 座標のカンマ区切り） |
| `defectsSpec` | string | `""` | 文字列 / 数式 | × | 層 C：離散ディフェクト（posMm:strength[:durability] のカンマ区切り、通過で摩耗） |
| `wearRate` | number | `0.25` | 0〜1 / 厳密 0〜1 | × | 走査中の表面摩耗・ディフェクト削れ速度（loop 時は周期境界でリセット） |
| `outputMode` | enum | `"friction"` | friction / excitation | × | 出力モード（friction=簡易胴鳴り付き摩擦音、excitation=phys.object / filter.corpus 駆動用生励振） |
| `seed` | int | `42` | 0〜999999 | × | 空間粗さ・歯の個体差シード |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "phys.surface",
  "lengthMm": 200,
  "autoScan": true,
  "teethSpec": "uniform:16",
  "defectsSpec": "54:1.1:3, 128:0.9:2",
  "roughness": 0.55,
  "outputMode": "friction",
  "seed": 42
}
```

## `seq.notes`

音名・時刻・長さの列からメロディやアルペジオを合成する。コイン・UI 決定・エラー音・ファンファーレ用

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `notes` | notes | `必須` | 1〜64 件 | × | ノート配列（{ at, freq, dur, gain?, release?, pan? }） |
| `wave` | enum | `"triangle"` | sine / triangle / saw / square / pulse / fm_bell | × | 波形の種類（fm_bell は金属・鐘系の 2-OP FM チャイム） |
| `duty` | number | `0.5` | 0.05〜0.95 / 厳密 0.01〜0.99 | × | パルス幅（pulse のとき） |
| `brightness` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 倍音の明るさ（1 で原波形、低いほど柔らかい） |
| `attack` | number (s) | `0.003` | 0〜0.2 / 厳密 0〜5 | × | 各ノートの立ち上がり時間 |
| `decay` | number (s) | `0.15` | 0.005〜3 / 厳密 0.001〜15 | × | 各ノートの減衰時間 |
| `sustain` | number | `0.2` | 0〜1 / 厳密 0〜1 | × | ノート持続中の音量比 |
| `release` | number (s) | `0.06` | 0.002〜3 / 厳密 0.001〜15 | × | ノート終了後の余韻時間 |
| `fmIndex` | number | `0` | 0〜10 / 厳密 0〜24 | × | FM 倍音の深さ（0 で無効、上げると鐘・クリスタル的な倍音が付く） |
| `fmRatio` | number | `2` | 0.5〜8 / 厳密 0.1〜16 | × | FM モジュレータ比（fm_bell または fmIndex > 0 のとき） |
| `vibratoRate` | number (Hz) | `5.5` | 0.5〜20 / 厳密 0.1〜40 | × | ビブラートの揺れ速度 |
| `vibratoDepth` | number (c) | `0` | 0〜100 / 厳密 0〜400 | × | ビブラートの深さ（セント、0 で無効） |
| `glide` | number (s) | `0` | 0〜0.5 / 厳密 0〜3 | × | 前ノート音程からのポルタメント滑走時間（0 で無効） |
| `poly` | bool | `true` | true / false | × | 複数ノートの重なりを許す（false で単音切替） |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |

```json
{
  "type": "seq.notes",
  "wave": "triangle",
  "notes": [
    {
      "at": 0,
      "freq": "note('B5')",
      "dur": 0.075
    },
    {
      "at": 0.07,
      "freq": "note('E6')",
      "dur": 0.32
    }
  ],
  "attack": 0.002,
  "decay": 0.25,
  "sustain": 0.15,
  "release": 0.08
}
```

## `seq.trigger`

任意の上流ノード（物理モデル・シンセ・WAV、最大 4 音源）を時刻・音程・パン・逆再生付きでポリフォニック演奏／連射展開する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 主トリガー音源（スロット 1） |
| `in2` | 任意 | 任意トリガー音源 2（スロット 2） |
| `in3` | 任意 | 任意トリガー音源 3（スロット 3） |
| `in4` | 任意 | 任意トリガー音源 4（スロット 4） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `notes` | notes | `必須` | 1〜64 件 | × | トリガー配列（{ at, freq, dur, gain?, release?, pan?, src?(1-4), reverse? }） |
| `rootFreq` | number (Hz) | `440` | 20〜8000 / 厳密 10〜20000 | × | 原速再生（1.0x）となる基準周波数（各イベントは freq / rootFreq 倍速で再生） |
| `poolMode` | enum | `"round_robin"` | round_robin / random / in1 | × | src 省略時かつ複数入力接続時の選択方式（round_robin=順番, random=決定的ランダム, in1=常に in） |
| `attack` | number (s) | `0.001` | 0〜0.2 / 厳密 0〜2 | × | 各イベント先頭のクリック防止フェードイン |
| `release` | number (s) | `0.03` | 0.002〜2 / 厳密 0.001〜10 | × | 各イベント終了時の既定フェードアウト時間 |
| `humanizeMs` | number (ms) | `0` | 0〜30 / 厳密 0〜100 | × | 決定的タイミング揺らぎ幅（連打・アルペジオの機械感をほぐす） |
| `pitchJitter` | number (st) | `0` | 0〜4 / 厳密 0〜12 | × | 各イベントへ加えるランダム音程ゆらぎ幅（±半音） |
| `poly` | bool | `true` | true / false | × | 複数イベントの重なりを許す（false で次イベント開始時に前音をフェード切り） |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 全体ゲイン |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種（humanize / pitchJitter / random 選択の決定性シード） |

```json
{
  "type": "seq.trigger",
  "in": "<in のノードID>",
  "rootFreq": 440,
  "notes": [
    {
      "at": 0,
      "freq": "note('C5')",
      "dur": 0.28,
      "pan": -0.3
    },
    {
      "at": 0.07,
      "freq": "note('E5')",
      "dur": 0.28,
      "pan": 0
    },
    {
      "at": 0.14,
      "freq": "note('G5')",
      "dur": 0.36,
      "pan": 0.3
    }
  ],
  "humanizeMs": 3,
  "pitchJitter": 0.12
}
```

## `seq.repeat`

入力音声を加速・減速・一定間隔で繰り返し配置するバウンス／連打ノード。跳ねる石・転がるコイン・足音・連続ヒット用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 繰り返す 1 打分の音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `count` | int | `6` | 1〜32 / 厳密 1〜64 | × | 発音回数 |
| `interval` | number (s) | `0.16` | 0.01〜2 / 厳密 0.005〜5 | × | 初回と 2 回目の間隔 |
| `accel` | number | `0.72` | 0.35〜1.8 / 厳密 0.2〜3 | × | 1 回ごとの間隔倍率（1 未満で重力バウンス加速、1 で等間隔） |
| `jitter` | number | `0.05` | 0〜0.4 / 厳密 0〜0.5 | × | 間隔の微小ランダム揺らぎ比 |
| `gainDecay` | number (dB) | `-3.5` | -18〜6 / 厳密 -36〜12 | × | 1 回ごとの音量変化（負で自然に減衰） |
| `pitchStep` | number (st) | `0.5` | -12〜12 / 厳密 -24〜24 | × | 1 回ごとの音程変化（半音） |
| `pitchJitter` | number (st) | `0.8` | 0〜6 / 厳密 0〜12 | × | 1 回ごとのランダム音程揺らぎ（±半音） |
| `dampStep` | number | `0.15` | 0〜0.8 / 厳密 0〜0.95 | × | 回を重ねるごとの高域減衰（弱バウンスの丸み） |
| `panSpread` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 2 回目以降の左右ステレオ揺れ幅 |
| `seed` | int | `0` | 0〜999999 / 厳密 0〜2147483647 | × | 揺らぎの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "seq.repeat",
  "in": "<in のノードID>",
  "count": 7,
  "interval": 0.15,
  "accel": 0.72,
  "gainDecay": -3.2,
  "pitchStep": 0.6,
  "pitchJitter": 1,
  "dampStep": 0.18,
  "panSpread": 0.35,
  "seed": 5
}
```

## `seq.exciter`

イベント単位で Hertz 接触則・安定 ID シード・カスケード発火・LOD 縮約により物理励振や同期 CV を生成し、下流の共有共鳴体へ単一イベント列を渡す

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 任意の上流音声または別 seq.exciter 出力（events 付き入力なら同一イベント列を継承して CV を派生） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"bounce"` | bounce / avalanche / rattle / footstep / custom | × | イベント発生モデル（bounce=重力バウンス, avalanche=瓦礫雪崩, rattle=マイクロチャタリング, footstep=歩行, custom=eventsSpec 指定） |
| `outputMode` | enum | `"excitation"` | excitation / contact_cv / energy_cv / pos_cv | × | 出力形式（excitation=共鳴体駆動用励振, contact_cv=接触制振 CV, energy_cv=強度 CV, pos_cv=打点位置 CV） |
| `count` | int | `8` | 1〜64 / 厳密 1〜256 | × | 基本イベント数（avalanche 等で多粒展開可、maxHeroVoices を超える粒は自動 LOD 縮約） |
| `firstAt` | number (s) | `0` | 0〜5 / 厳密 0〜29 | × | 最初のイベント発生時刻 |
| `interval` | number (s) | `0.14` | 0.006〜1.5 / 厳密 0.003〜10 | × | 初回と 2 回目の間隔 |
| `restitution` | number | `0.65` | 0.3〜0.94 / 厳密 0.25〜0.96 | × | 反発係数（小さいほど急速に間隔が詰まり減衰） |
| `velocityDecay` | number | `0.72` | 0.3〜0.98 / 厳密 0.25〜0.99 | × | 1 イベントごとの強度減衰比 |
| `hardness` | number | `0.7` | 0.05〜1 / 厳密 0.05〜1 | × | 接触の硬さ（高いほど接触時間が短く高域まで伸びる） |
| `contactMs` | number (ms) | `2` | 0.4〜15 / 厳密 0.25〜50 | × | 基準接触時間（Hertz 則により強打は短く・弱打は長くなる） |
| `mass` | number | `1` | 0.2〜5 / 厳密 0.1〜10 | × | 衝突物体の相対質量（大きいほど接触が長く重くなる） |
| `hitSpread` | number | `0.22` | 0〜0.45 / 厳密 0〜0.45 | × | イベントごとの打点位置・定位のばらつき幅 |
| `cascadeProb` | number | `0` | 0〜1 / 厳密 0〜1 | × | 強打イベントから二次破片イベントを決定論的に分岐生成する確率 |
| `cascadeThreshold` | number | `0.55` | 0.1〜1.5 / 厳密 0.1〜2 | × | 二次カスケードが発火する最小イベント強度 |
| `maxHeroVoices` | int | `32` | 4〜64 / 厳密 1〜64 | × | フル励振合成するエネルギー上位ヒーローイベント数（超過分は高速背景 LOD 縮約） |
| `eventsSpec` | string | `""` | 文字列 / 数式 | × | model=custom 用のイベント仕様（[id@]atSec:velocity[:hitPos[:hardness[:mass[:pan]]]] のカンマ区切り） |
| `seed` | int | `1` | 0〜999999 | × | 物体・イベント乱数のシード |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | × | 励振出力ゲイン（CV 出力モード時はレンジ保護のため無視） |

```json
{
  "type": "seq.exciter",
  "model": "bounce",
  "count": 7,
  "interval": 0.14,
  "restitution": 0.65,
  "hardness": 0.72,
  "seed": 11
}
```

## `grain.scatter`

入力音声（最大 4 種の混在ソースまたは内部マイクロ衝撃）をピッチ・定位・時刻を散らして多数配置する粒散らしノード。氷砕け・複合瓦礫・火花・泡・雨・コインシャワー・焚き火ループ用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 散らす元音声 1（全未接続時は内部の微細インパルス粒を生成） |
| `in2` | 任意 | 混在散乱する元音声 2（大小破片や別材質の同時散乱用） |
| `in3` | 任意 | 混在散乱する元音声 3 |
| `in4` | 任意 | 混在散乱する元音声 4 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `count` | int | `24` | 1〜200 / 厳密 1〜512 | × | 散らす粒の個数 |
| `start` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 散乱の開始時刻（非ループ時） |
| `end` | number (s) | `0.6` | 0.02〜10 / 厳密 0.005〜30 | × | 散乱の終了時刻（非ループ時） |
| `distribution` | enum | `"decay"` | decay / burst / uniform / swell | × | 時間分布（decay: 減衰 / burst: 集中炸裂 / uniform: 均等 / swell: 収束加速） |
| `grainDur` | number (s) | `0.14` | 0.008〜1.5 / 厳密 0.003〜5 | × | 1 粒あたりの再生長 |
| `srcOffset` | number (s) | `0` | 0〜5 / 厳密 0〜30 | × | 入力音声の読み出し開始位置 |
| `srcJitter` | number (s) | `0` | 0〜2 / 厳密 0〜15 | × | 読み出し位置のランダム揺らぎ幅 |
| `pitchSpread` | number (st) | `5` | 0〜24 / 厳密 0〜36 | × | 粒ごとのランダム音程幅（±半音） |
| `pitchDrift` | number (st) | `0` | -24〜24 / 厳密 -36〜36 | × | 先頭から末尾への音程推移（半音） |
| `ampDecay` | number (dB) | `6` | -18〜36 / 厳密 -36〜48 | × | 先頭から末尾への音量減衰（正で尻すぼみ、負で盛り上がり） |
| `ampJitter` | number (dB) | `4` | 0〜18 / 厳密 0〜24 | × | 粒ごとの音量ばらつき |
| `panSpread` | number | `0.75` | 0〜1 / 厳密 0〜1 | × | 左右ステレオ散乱の広がり |
| `seed` | int | `0` | 0〜999999 / 厳密 0〜2147483647 | × | 散乱パターンの種 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "grain.scatter",
  "count": 28,
  "start": 0,
  "end": 0.55,
  "distribution": "decay",
  "grainDur": 0.12,
  "pitchSpread": 7,
  "ampDecay": 9,
  "panSpread": 0.8,
  "seed": 12
}
```

## `grain.stretch`

再生速度とピッチを独立制御できるグラニュラー・タイムストレッチ＆スクラブ／フリーズ（スロー演出・フォーリー巨大化用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 時間伸縮・ピッチ加工する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `speed` | number | `0.45` | 0〜4 / 厳密 0〜8 | × | 時間進行速度（0.25=4倍スロー, 0.5=2倍スロー, 1=等速ピッチ変更, 0=フリーズ） |
| `pitch` | number (st) | `0` | -24〜24 / 厳密 -36〜36 | ○ | 再生速度とは独立したピッチシフト（半音） |
| `position` | number | `0` | 0〜1 / 厳密 0〜1 | ○ | 読み取り位置オフセット（0〜1。speed=0 でアニメーションすると任意スクラブ再生） |
| `grainMs` | number (ms) | `68` | 14〜260 / 厳密 8〜600 | × | 各グレインの窓長（短いほどリズム重視、長いほど滑らかなドローン） |
| `density` | int | `4` | 2〜8 / 厳密 2〜12 | × | 同時重ね合わせグレイン数（多いほど滑らかで厚みが出る） |
| `jitter` | number | `0.14` | 0〜1 / 厳密 0〜1 | × | グレイン読み取り位置の微小ランダム揺らぎ（金属的なコム感をほぐす） |
| `stereo` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | グレインごとのステレオ拡散量 |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とストレッチ音の混合比 |
| `seed` | int | `0` | 0〜999999 | × | グレイン揺らぎ・定位の乱数種 |

```json
{
  "type": "grain.stretch",
  "in": "<in のノードID>",
  "speed": 0.35,
  "pitch": -7,
  "position": 0,
  "grainMs": 72,
  "density": 5,
  "jitter": 0.16,
  "stereo": 0.4,
  "mix": 1,
  "seed": 23
}
```

## `audio.load`

既存の WAV 音声を読み込み、トリム・速度変更・逆再生を行って後段のエフェクトへ流す（フォーリー／ボイス加工用）

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `file` | file | `必須` | .wav 相対パス | × | グラフファイルからの相対 WAV パス（--audio 指定時は上書き） |
| `start` | number (s) | `0` | 0〜10 / 厳密 0〜120 | × | 読み込み開始位置のトリム |
| `speed` | number | `1` | 0.25〜4 / 厳密 0.1〜8 | × | 再生速度倍率（ピッチと尺が同時に変化） |
| `reverse` | bool | `false` | true / false | × | 逆再生する |
| `loopAudio` | bool | `false` | true / false | × | 入力 WAV を末尾から先頭へ繰り返し再生する |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "audio.load",
  "file": "assets/voice-sample.wav",
  "start": 0,
  "speed": 1,
  "reverse": false
}
```

## `env.adsr`

振幅エンベロープ（Attack / Hold / Decay / Sustain / Release）で音の立ち上がりと消え方を整える

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `start` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 開始時刻 |
| `attack` | number (s) | `0.005` | 0〜2 / 厳密 0〜30 | × | 立ち上がり時間 |
| `hold` | number (s) | `0` | 0〜2 / 厳密 0〜30 | × | 最大音量維持時間 |
| `decay` | number (s) | `0.15` | 0〜5 / 厳密 0〜30 | × | 減衰時間 |
| `sustain` | number | `0` | 0〜1 / 厳密 0〜1 | × | 持続レベル（0 で Decay 後に消える） |
| `sustainTime` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 持続維持時間（sustain > 0 のとき） |
| `release` | number (s) | `0.05` | 0〜5 / 厳密 0〜30 | × | 最終フェードアウト時間 |
| `curve` | number | `2` | 0.5〜6 / 厳密 0.25〜10 | × | 減衰カーブ指数（1 で線形、2〜3 で自然な減衰） |

```json
{
  "type": "env.adsr",
  "in": "<in のノードID>",
  "attack": 0.004,
  "decay": 0.22,
  "sustain": 0,
  "curve": 2.2
}
```

## `env.decay`

打撃・クリック・破裂音向けのシンプルなアタック＋指数減衰エンベロープ（1 ノードで簡潔に記述）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `start` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 開始時刻 |
| `attack` | number (s) | `0.001` | 0〜0.2 / 厳密 0〜5 | × | 立ち上がり時間 |
| `decay` | number (s) | `0.12` | 0.003〜4 / 厳密 0.0005〜30 | × | 0 まで減衰する時間 |
| `curve` | number | `2.5` | 0.5〜6 / 厳密 0.25〜12 | × | 減衰カーブ指数（高いほど鋭く急減衰） |

```json
{
  "type": "env.decay",
  "in": "<in のノードID>",
  "attack": 0.0008,
  "decay": 0.09,
  "curve": 3
}
```

## `env.curve`

自由な keys / tween 曲線（Serum 流 MSEG）やワンショット／加速 LFO プリセットで音量整形＆独立 CV 生成を行うノード

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 整形する入力音声（省略時は独立した MSEG / LFO 制御信号 CV を出力） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `level` | number | `1` | -1〜2 / 厳密 -2〜4 | ○ | 時刻ごとの振幅／制御カーブ（keys や時間式で自由な多段 MSEG カーブを描く） |
| `mode` | enum | `"env"` | env / loop / trigger | × | 動作モード（env=全体尺に追従, loop=rate Hz で反復する Serum LFO, trigger=rate Hz で 1 周期ワンショット） |
| `preset` | enum | `"free"` | free / heartbeat / double_hit / swell_drop / stutter / tremolo_gate / ramp_down / ramp_up / plucked / wobble / bounce / glitch_step / chaos_burst | × | 内蔵リズム／Serum LFO 形状プリセット（free=level のみ、他は level に乗算適用） |
| `rate` | number (Hz) | `8` | 0.25〜40 / 厳密 0.1〜120 | ○ | LFO / stutter / tremolo_gate の速度（アニメーションで加速ライザーも可能・loop 時は定数で自動同期） |
| `duty` | number | `0.55` | 0.05〜0.95 / 厳密 0.02〜0.98 | ○ | ゲート開放比率（stutter / tremolo_gate / glitch_step 用） |
| `power` | number | `1` | 0.25〜4 / 厳密 0.1〜8 | × | カーブの湾曲度（>1 で鋭く締まり、<1 で膨らむ） |
| `floor` | number | `0` | 0〜0.9 / 厳密 0〜1 | × | 最小フロア値（ゲート閉じ時の残存音量／CV 下限） |
| `smooth` | number (s) | `0.003` | 0〜0.1 / 厳密 0〜0.5 | × | 急峻なゲート変化のクリックを防ぐスムージング時定数 |
| `invert` | bool | `false` | true / false | × | カーブを 1 - v へ上下反転する（ダッキングや逆変調向け） |

```json
{
  "type": "env.curve",
  "level": {
    "keys": [
      [
        0,
        1,
        "outQuad"
      ],
      [
        0.12,
        0.2,
        "inQuad"
      ],
      [
        0.22,
        0.95,
        "outExpo"
      ],
      [
        0.5,
        0
      ]
    ]
  },
  "mode": "env",
  "preset": "free",
  "smooth": 0.004
}
```

## `filter.biquad`

ゼロ遅延マルチモードフィルタ（LP / HP / BP / Notch / Peak / Shelf、12/24dB/oct）。高速スイープでも発散しない

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"lowpass"` | lowpass / highpass / bandpass / notch / peak / lowshelf / highshelf | × | フィルタ種別 |
| `freq` | number (Hz) | `1200` | 40〜16000 / 厳密 20〜22000 | ○ | カットオフ／中心周波数 |
| `q` | number | `0.707` | 0.2〜12 / 厳密 0.1〜30 | ○ | 共鳴の強さ（Q） |
| `gainDb` | number (dB) | `0` | -18〜18 / 厳密 -36〜36 | ○ | 増減量（peak / shelf 用） |
| `slope` | enum | `"12"` | 12 / 24 | × | 減衰スロープ（24 dB/oct で 2 段カスケード） |
| `makeupGain` | number (dB) | `0` | -24〜24 / 厳密 -48〜48 | ○ | フィルタ後の出力補正ゲイン |

```json
{
  "type": "filter.biquad",
  "in": "<in のノードID>",
  "mode": "bandpass",
  "freq": {
    "from": 400,
    "to": 3400,
    "start": 0,
    "end": 0.1,
    "ease": "outExpo",
    "curve": "exp"
  },
  "q": 2,
  "slope": "24"
}
```

## `filter.ladder`

4 段非線形 tanh カスケードによる温かく太いアナログ・ラダーフィルタ（高レゾナンス自己発振・低域補償・2x オーバーサンプリング）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | ラダーフィルタを通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"lp24"` | lp24 / lp12 / bp12 / hp24 | × | フィルタ出力タップ（lp24=王道24dBローパス, lp12=12dB, bp12=バンドパス, hp24=24dBハイパス） |
| `freq` | number (Hz) | `1200` | 30〜16000 / 厳密 18〜20000 | ○ | カットオフ周波数（高速スイープや mod 変調でも安定） |
| `resonance` | number | `0.45` | 0〜1.15 / 厳密 0〜1.35 | ○ | レゾナンスの強さ（0.98 以上でアナログ自己発振に入る） |
| `drive` | number | `0.35` | 0〜1 / 厳密 0〜1.5 | ○ | 段間トランジスタ飽和ドライブ（太さと倍音を増す） |
| `bassComp` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | レゾナンス上昇時の低域痩せ補償 |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とフィルタ出力の混合比 |

```json
{
  "type": "filter.ladder",
  "in": "<in のノードID>",
  "mode": "lp24",
  "freq": {
    "from": 4200,
    "to": 180,
    "start": 0,
    "end": 0.45,
    "ease": "outExpo",
    "curve": "exp"
  },
  "resonance": 0.82,
  "drive": 0.55,
  "bassComp": 0.5
}
```

## `filter.disperser`

最大 48 段のオールパスフィルタで周波数振幅を変えずに位相遅延だけを分散させ、SF レーザーやジューシーな打撃アタックを作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 位相分散を掛ける入力音声（衝撃・クリック・ベース・レーザー等） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `420` | 40〜8000 / 厳密 20〜16000 | ○ | 位相分散が集中する中心周波数（低域でベースパンチ、中域で SF レーザー感） |
| `stages` | int | `16` | 2〜32 / 厳密 1〜48 | × | カスケードする 2 次オールパス段数（多いほど位相の『ギュンッ』感が強烈になる） |
| `pinch` | number | `0.55` | 0.1〜1 / 厳密 0.05〜1 | ○ | 分散帯域の鋭さ（高いほど中心周波数付近へ鋭く群遅延が集まる） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と位相分散出力の混合比（1.0 で純粋な位相分散、0.5 でフェイザー的干渉） |

```json
{
  "type": "filter.disperser",
  "in": "<in のノードID>",
  "freq": 360,
  "stages": 20,
  "pinch": 0.65,
  "mix": 1
}
```

## `filter.dispersion`

弾性板の曲げ波分散（τ_g(ω) ∝ 1/√ω）を物理再現する広帯域位相分散フィルタ。高周波が先に届き低周波が数〜数十ms遅れる氷板破断『ピシィィン！』・鋼板・スプリング質感を作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 曲げ波分散を掛ける入力音声（破断・打撃・クリック・モーダル等） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"ice_sheet"` | ice_sheet / metal_plate / spring / glass_pane | × | 伝播媒質（ice_sheet=凍湖・氷板, metal_plate=鋼板・シンバル, spring=螺旋スプリング, glass_pane=強化ガラス板） |
| `distance` | number (m) | `3.5` | 0.2〜16 / 厳密 0.05〜30 | × | 弾性波の伝播距離（大きいほど高周波と低周波の到達時間差が広がり、氷湖の長い『ピィィン…ドゥォン』になる） |
| `thickness` | number | `1` | 0.25〜3 / 厳密 0.15〜6 | × | 板厚スケール（薄いほど曲げ剛性が低く分散が強い、厚いほど剛性が高く短い鋭い分散になる） |
| `lowCutoff` | number (Hz) | `85` | 40〜320 / 厳密 30〜800 | × | 群遅延の低域飽和下限周波数（低いほど超低域まで長く引き伸ばされる） |
| `damping` | number | `0.28` | 0〜1 / 厳密 0〜1 | × | 伝播に伴う高域の熱弾性吸収（0 で純粋オールパス、上げると遠距離伝播の自然な高域減衰） |
| `reflections` | number | `0.15` | 0〜0.85 / 厳密 0〜1 | × | 板端からの二次・三次分散反射波の混入量（0 で純粋 1 パス分散、上げると氷板・鋼板の張り裂け反響） |
| `spread` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 中高域の左右伝播距離差によるステレオ広がり（低域はモノラル位相を保持） |
| `panSweep` | number | `0` | -1〜1 / 厳密 -1〜1 | × | 亀裂が左右へ走る空間パン移動量（-1=左から右へ裂ける、+1=右から左へ裂ける、0=中央固定。モノラル和保存型） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と曲げ波分散出力の混合比（1.0 で純粋な板伝播波、0.4〜0.7 で原音アタックと分散尾を両立） |
| `seed` | int | `0` | 0〜999999 | × | 板端反射タイミングの種 |

```json
{
  "type": "filter.dispersion",
  "in": "<in のノードID>",
  "material": "ice_sheet",
  "distance": 4.2,
  "thickness": 1,
  "lowCutoff": 85,
  "damping": 0.25,
  "reflections": 0.2,
  "spread": 0.5,
  "mix": 0.9,
  "seed": 7
}
```

## `filter.body`

拡散マイクロモード＆構造フォルマント実体ボディ共鳴を畳み込み、地面・木箱・石板・鉄板・肉体空洞・鎧・車体の実在質量を付与する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | ボディ共鳴を付与する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `body` | enum | `"wood_box"` | earth / wood_box / stone_slab / metal_plate / hollow_body / armor / vehicle_hull | × | 共鳴ボディ種別（earth=地面/土, wood_box=木箱/床, stone_slab=石板, metal_plate=鉄板, hollow_body=肉体/空洞, armor=甲冑, vehicle_hull=車体/機体） |
| `size` | number | `1` | 0.3〜3 / 厳密 0.2〜5 | × | ボディの物理サイズ倍率（大きいほど重厚で低い共鳴になる） |
| `damping` | number | `0.55` | 0.1〜1 / 厳密 0.05〜1 | × | ボディの減衰・詰まり具合（高いほど締まった重い響き） |
| `presence` | number | `0.6` | 0〜1 / 厳密 0〜1 | × | 接触表面の硬さ・高域ボディ倍音の立ち具合 |
| `mix` | number | `0.65` | 0〜1 / 厳密 0〜1 | ○ | 原音とボディ共鳴出力の混合比 |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種（モード微細配置の決定性シード） |

```json
{
  "type": "filter.body",
  "in": "<in のノードID>",
  "body": "wood_box",
  "size": 1,
  "damping": 0.55,
  "presence": 0.65,
  "mix": 0.72,
  "seed": 9
}
```

## `filter.tilt`

全体の明暗傾き（tiltDb）・中域の噛み込み芯（biteDb）・超高域の空気感（airDb）を動的に彫刻するスペクトル・コントゥアフィルタ

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 帯域バランスを彫刻する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `tiltDb` | number (dB) | `0` | -12〜12 / 厳密 -18〜18 | ○ | ピボット周波数基準のスペクトル傾き（負で太く重く暗く、正で鋭く軽く明るく） |
| `pivotHz` | number (Hz) | `1000` | 200〜4000 / 厳密 80〜8000 | × | ティルトの回転軸となる中心周波数 |
| `biteDb` | number (dB) | `0` | -12〜12 / 厳密 -18〜18 | ○ | 中域の噛み込み・ザリッ／バキッの芯を押し出す（または引く）ピークゲイン |
| `biteHz` | number (Hz) | `1800` | 300〜5500 / 厳密 150〜9000 | ○ | 中域バイトの中心周波数 |
| `airDb` | number (dB) | `0` | -12〜12 / 厳密 -24〜18 | ○ | 7.5kHz 以上の超高域ヒス／空気感を抑える（負）または追加する（正）シェルフ |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "filter.tilt",
  "in": "<in のノードID>",
  "tiltDb": -3.5,
  "pivotHz": 1100,
  "biteDb": 4.5,
  "biteHz": 1850,
  "airDb": -4,
  "mix": 1
}
```

## `filter.eq3`

3 バンド EQ（Low Shelf / Mid Peak / High Shelf）。1 ノードで音色バランスを素早く整える

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `lowFreq` | number (Hz) | `160` | 40〜600 / 厳密 20〜2000 | × | 低域シェルフ周波数 |
| `lowGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜36 | ○ | 低域ゲイン |
| `midFreq` | number (Hz) | `1200` | 200〜6000 / 厳密 60〜16000 | ○ | 中域ピーク周波数 |
| `midGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜36 | ○ | 中域ゲイン |
| `midQ` | number | `1` | 0.3〜8 / 厳密 0.1〜20 | × | 中域の帯域幅（Q） |
| `highFreq` | number (Hz) | `4500` | 1500〜14000 / 厳密 500〜20000 | × | 高域シェルフ周波数 |
| `highGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜36 | ○ | 高域ゲイン |

```json
{
  "type": "filter.eq3",
  "in": "<in のノードID>",
  "lowFreq": 140,
  "lowGain": 3,
  "midFreq": 420,
  "midGain": -4,
  "highFreq": 5000,
  "highGain": 2.5
}
```

## `filter.comb`

コム共振／フランジフィルタ（フィードバック・フィードフォワード両対応）。剣の刃鳴り剪断・ジェット風切り・金属共鳴用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"feedback"` | feedback / feedforward | × | 共振方式（feedback で鋭い金属共鳴、feedforward でフランジノッチ） |
| `freq` | number (Hz) | `600` | 40〜4000 / 厳密 20〜12000 | ○ | コム基本周波数（スイープ可） |
| `feedback` | number | `0.7` | -0.95〜0.95 / 厳密 -0.97〜0.97 | ○ | 帰還／混合係数（負値で奇数倍音の中空金属感） |
| `damp` | number | `0.25` | 0〜1 / 厳密 0〜0.99 | × | 帰還ループ内の高域吸収率 |
| `mix` | number | `0.65` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "filter.comb",
  "in": "<in のノードID>",
  "mode": "feedback",
  "freq": {
    "from": 1800,
    "to": 420,
    "start": 0,
    "end": 0.18,
    "ease": "outExpo",
    "curve": "exp"
  },
  "feedback": -0.78,
  "damp": 0.2,
  "mix": 0.65
}
```

## `filter.formant`

3 連並列フォルマントフィルタ（母音 a/e/i/o/u・growl・robot）。声質変換・モンスター・魔法の響き用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `vowel` | enum | `"a"` | a / e / i / o / u / growl / robot | × | フォルマント型（growl はモンスター喉共鳴） |
| `shift` | number (st) | `0` | -12〜12 / 厳密 -24〜24 | ○ | フォルマント全体の上下シフト（半音） |
| `resonance` | number | `6` | 2〜16 / 厳密 1〜28 | ○ | フォルマントの鋭さ（Q） |
| `mix` | number | `0.8` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "filter.formant",
  "in": "<in のノードID>",
  "vowel": "growl",
  "shift": -4,
  "resonance": 7,
  "mix": 0.75
}
```

## `filter.exotic`

Serum の Misc / Flanges / Multi 系 10 種クリエイティブフィルタ（Comb± / Flange± / Phaser24 / Reverb Filter / RingMod / French LP / Vowel Morph / Allpass Disperser）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 特殊フィルタを通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"comb_plus"` | comb_plus / comb_minus / flange_plus / flange_minus / phaser_24 / reverb_filter / ring_mod / french_lp / vowel_morph / allpass_disp | × | フィルタ方式（comb_plus/minus=金属共振, flange_plus/minus=ジェット, phaser_24=24極フェイザー, reverb_filter=共鳴箱, ring_mod=リング変調, french_lp=過激LP, vowel_morph=母音グロウル, allpass_disp=レーザー位相分散） |
| `freq` | number (Hz) | `420` | 30〜8000 / 厳密 20〜16000 | ○ | 基準周波数（カットオフ／共振ピッチ／リング変調周波数／フォルマント基準） |
| `res` | number | `0.55` | 0〜0.96 / 厳密 0〜0.99 | ○ | レゾナンス／フィードバック強度 |
| `drive` | number | `0.2` | 0〜1 / 厳密 0〜1 | ○ | 入力サチュレーション＆非線形バイト感 |
| `fat` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | Serum の Fat ノブ相当（二次ピーク・金属ダンピング・F3 強調・分散深度） |
| `morph` | number | `0.4` | 0〜1 / 厳密 0〜1 | ○ | 母音モーフィング（vowel_morph: u→o→a→e→i）や倍音キャラクター変化 |
| `stereoOffset` | number | `0.04` | -0.4〜0.4 / 厳密 -0.5〜0.5 | × | 左右チャンネル間の周波数オフセット比（立体的なステレオ共振を生む） |
| `wet` | number | `0.85` | 0〜1 / 厳密 0〜1 | ○ | エフェクトのウェット比率 |

```json
{
  "type": "filter.exotic",
  "in": "<in のノードID>",
  "mode": "reverb_filter",
  "freq": {
    "from": 680,
    "to": 180,
    "start": 0,
    "end": 0.45,
    "ease": "outExpo",
    "curve": "exp"
  },
  "res": 0.68,
  "drive": 0.28,
  "fat": 0.45,
  "wet": 0.8
}
```

## `filter.dual`

Serum 2 / Vital 流デュアル・モーフィングフィルタ。2 基のフィルタ（LP/HP/BP/Notch/Comb/Formant/Phaser）を直列・並列・左右独立（Split L/R）で同時駆動し、linkOffset で連動スイープできる

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | デュアルフィルタを通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `routing` | enum | `"parallel"` | serial / parallel / split_lr | × | 2 基のルーティング（serial=直列1→2, parallel=並列morphブレンド, split_lr=左chをF1・右chをF2で立体分離） |
| `type1` | enum | `"lp24"` | lp24 / lp12 / hp24 / bp12 / notch / peak / comb_plus / comb_minus / formant / phaser | × | Filter 1 の種類 |
| `freq1` | number (Hz) | `680` | 25〜12000 / 厳密 20〜16000 | ○ | Filter 1 のカットオフ／共振周波数 |
| `res1` | number | `0.45` | 0〜0.95 / 厳密 0〜0.98 | ○ | Filter 1 のレゾナンス |
| `drive1` | number | `0.2` | 0〜1 / 厳密 0〜1 | ○ | Filter 1 のドライブ |
| `type2` | enum | `"comb_plus"` | lp24 / lp12 / hp24 / bp12 / notch / peak / comb_plus / comb_minus / formant / phaser | × | Filter 2 の種類 |
| `freq2` | number (Hz) | `1400` | 25〜12000 / 厳密 20〜16000 | ○ | Filter 2 のカットオフ／共振周波数（linkOffset が 0 以外のときは freq1 に連動） |
| `res2` | number | `0.55` | 0〜0.95 / 厳密 0〜0.98 | ○ | Filter 2 のレゾナンス |
| `drive2` | number | `0.18` | 0〜1 / 厳密 0〜1 | ○ | Filter 2 のドライブ |
| `linkOffset` | number (st) | `0` | -36〜36 / 厳密 -48〜48 | ○ | 0 以外のとき Filter 2 を freq1 + linkOffset 半音へ自動連動（1 つの変調で 2 基同時スイープ） |
| `morph` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | Filter 1 ↔ Filter 2 のモーフィング比率（parallel=F1→F2クロスフェード, serial=F1→直列F2, split_lr=左右分離度） |
| `wet` | number | `0.9` | 0〜1 / 厳密 0〜1 | ○ | エフェクト全体のウェット比率 |

```json
{
  "type": "filter.dual",
  "in": "<in のノードID>",
  "routing": "parallel",
  "type1": "lp24",
  "freq1": {
    "from": 280,
    "to": 3200,
    "start": 0,
    "end": 0.45,
    "ease": "outExpo",
    "curve": "exp"
  },
  "res1": 0.48,
  "type2": "formant",
  "freq2": 900,
  "res2": 0.62,
  "linkOffset": 7,
  "morph": {
    "from": 0.15,
    "to": 0.85,
    "start": 0,
    "end": 0.5,
    "ease": "inOutQuad"
  },
  "wet": 0.88
}
```

## `filter.zplane`

E-mu Morpheus / Serum 2 流の 6 極 Z-Plane モーフィングフィルタ。14 種の多峰レゾナンス骨格（Shape A ↔ Shape B）を対数空間で連続補間し、喋る武器・異星クリーチャー・SF バリアを彫刻する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | Z-Plane モーフィングフィルタを通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `shapeA` | enum | `"alien_throat"` | vowel_a / vowel_i / vowel_u / metal_tube / alien_throat / phaser_6notch / laser_chirp / crystal_comb / cyber_talk / deep_abyss / glass_harp / insect_chatter / acid_triple / hollow_wood | × | 開始側（morph=0）の 6 極共鳴骨格 |
| `shapeB` | enum | `"cyber_talk"` | vowel_a / vowel_i / vowel_u / metal_tube / alien_throat / phaser_6notch / laser_chirp / crystal_comb / cyber_talk / deep_abyss / glass_harp / insect_chatter / acid_triple / hollow_wood | × | 目標側（morph=1）の 6 極共鳴骨格 |
| `morph` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | Shape A ↔ Shape B の Z-Plane 補間位置 |
| `shift` | number (st) | `0` | -24〜24 / 厳密 -36〜36 | ○ | 6 極全体の周波数シフト（半音） |
| `spread` | number | `1` | 0.4〜2 / 厳密 0.3〜2.5 | ○ | 極同士の間隔スケール（1200Hz 中心に伸縮） |
| `qScale` | number | `1` | 0.4〜2.2 / 厳密 0.3〜3 | ○ | 全 6 極のレゾナンス鋭さ倍率 |
| `drive` | number | `0.22` | 0〜1 / 厳密 0〜1 | ○ | 前段ソフトドライブ量 |
| `wet` | number | `0.88` | 0〜1 / 厳密 0〜1 | ○ | ウェット比率 |

```json
{
  "type": "filter.zplane",
  "in": "<in のノードID>",
  "shapeA": "alien_throat",
  "shapeB": "cyber_talk",
  "morph": {
    "from": 0,
    "to": 1,
    "start": 0,
    "end": 0.65,
    "ease": "inOutQuad"
  },
  "shift": {
    "from": -4,
    "to": 8,
    "start": 0,
    "end": 0.65
  },
  "qScale": 1.15,
  "drive": 0.28,
  "wet": 0.9
}
```

## `filter.corpus`

物理共鳴体リゾネータ FX（Ableton Corpus / Rings 流）。任意の入力音を金属板・梁・マリンバ・弦・膜・管・空洞・結晶の 16 モード共振バンクで共鳴させ、リアルな材質感と空間胴鳴りを付与する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 励振元となるオーディオ入力（シンセ・ノイズ・打撃音など任意） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"plate"` | beam / marimba / string / membrane / plate / pipe / tube / crystal | × | 共鳴体の物理形状（beam / marimba / string / membrane / plate / pipe / tube / crystal） |
| `tune` | number (Hz) | `220` | 40〜2000 / 厳密 20〜6000 | ○ | 共鳴体の基本ピッチ周波数（変調やピッチスイープ対応） |
| `decay` | number (s) | `0.38` | 0.02〜3.5 / 厳密 0.01〜12 | ○ | 共鳴の減衰時間（短いと乾いた胴鳴り、長いと金属・ガラス残響） |
| `brightness` | number | `0.62` | 0〜1 / 厳密 0〜1 | ○ | 高次共振モードの明るさと減衰維持率 |
| `inharmonic` | number | `0` | -0.5〜0.5 / 厳密 -0.8〜0.8 | × | 共振モード間隔の非調和ストレッチ（負で密集・正で金属／SF 的に拡散） |
| `hitPos` | number | `0.34` | 0.05〜0.95 / 厳密 0.02〜0.98 | × | 共鳴体の励振／聴取位置（中心=中空、端寄り=鋭い倍音） |
| `ratio` | number | `1` | 0.5〜1.5 / 厳密 0.25〜2 | × | L/R 間の共鳴サイズ比（1.0 で対称、わずかにずらすと立体的な胴鳴り） |
| `bleed` | number | `0.18` | 0〜1 / 厳密 0〜1 | × | 励振アタックのダイレクト滲み量（打撃芯を残す） |
| `width` | number | `0.48` | 0〜1 / 厳密 0〜1 | × | 共振モードのステレオ広がり幅 |
| `wet` | number | `0.72` | 0〜1 / 厳密 0〜1 | ○ | ドライ／ウェット混合比 |

```json
{
  "type": "filter.corpus",
  "in": "<励振元>",
  "material": "plate",
  "tune": 240,
  "decay": 0.42,
  "brightness": 0.68,
  "hitPos": 0.28,
  "width": 0.5,
  "wet": 0.75
}
```

## `distort.drive`

歪み・サチュレーション（soft / hard / tube / fuzz / fold）。爆発の迫力や打撃の倍音付加に使う

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"soft"` | soft / hard / tube / fuzz / fold | × | 歪みアルゴリズム |
| `drive` | number (dB) | `12` | 0〜36 / 厳密 0〜48 | ○ | 入力ドライブ量 |
| `tone` | number (Hz) | `16000` | 500〜20000 / 厳密 200〜22000 | ○ | 後段ローパス（高域ざらつき抑制） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |
| `outputGain` | number (dB) | `0` | -24〜12 / 厳密 -48〜24 | ○ | 出力補正ゲイン |

```json
{
  "type": "distort.drive",
  "in": "<in のノードID>",
  "mode": "tube",
  "drive": 16,
  "tone": 6000,
  "mix": 0.8
}
```

## `distort.shaper`

Serum Distortion 流の 10 種マルチウェーブシェイパー＋Pre/Post 連動共鳴フィルタ。歪み前後のフィルタ彫刻でニューロベース・レーザー・金属咆哮・鋭い UI パンチを 1 スロットで作り込む

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | ウェーブシェイパーを通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"tube"` | tube / soft_clip / hard_clip / linear_fold / sine_fold / zero_square / downsample / asym_bias / diode_rect / stomp_fuzz | × | 歪み方式（tube/soft_clip/hard_clip/linear_fold/sine_fold/zero_square/downsample/asym_bias/diode_rect/stomp_fuzz） |
| `drive` | number | `4.5` | 1〜24 / 厳密 1〜48 | ○ | 歪みドライブ倍率 |
| `asym` | number | `0.15` | -1〜1 / 厳密 -1〜1 | ○ | 非対称バイアス（偶数次倍音の押し出し） |
| `filterPos` | enum | `"post"` | off / pre / post | × | 内蔵フィルタ挿入位置（off=なし, pre=歪み前彫刻, post=歪み後の倍音整形） |
| `filterMode` | enum | `"lowpass"` | lowpass / bandpass / highpass | × | 内蔵フィルタ特性（lowpass/bandpass/highpass） |
| `filterFreq` | number (Hz) | `3200` | 40〜16000 / 厳密 25〜20000 | ○ | 内蔵 Pre/Post フィルタのカットオフ周波数 |
| `filterQ` | number | `1.2` | 0.4〜12 / 厳密 0.3〜18 | ○ | 内蔵フィルタのレゾナンス Q |
| `outGain` | number (dB) | `0` | -24〜12 / 厳密 -48〜24 | ○ | 出力補正ゲイン |
| `wet` | number | `0.85` | 0〜1 / 厳密 0〜1 | ○ | ドライ／ウェット比率 |

```json
{
  "type": "distort.shaper",
  "in": "<in のノードID>",
  "mode": "linear_fold",
  "drive": 6.5,
  "asym": 0.25,
  "filterPos": "post",
  "filterMode": "lowpass",
  "filterFreq": {
    "from": 5400,
    "to": 1100,
    "start": 0,
    "end": 0.45,
    "ease": "outExpo",
    "curve": "exp"
  },
  "filterQ": 2.2,
  "wet": 0.85
}
```

## `distort.multiband`

4 次 LR4 クロスオーバーで Low / Mid / High を独立に歪ませ、低域の濁りと高域の耳障りを防ぎながら AAA 級の迫力を作るマルチバンド歪み

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | マルチバンド歪みを掛ける入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `lowFreq` | number (Hz) | `220` | 60〜800 / 厳密 40〜2000 | × | Low / Mid のクロスオーバー周波数 |
| `highFreq` | number (Hz) | `2800` | 800〜9000 / 厳密 400〜14000 | × | Mid / High のクロスオーバー周波数 |
| `lowMode` | enum | `"tube"` | clean / tube / soft / hard / fold | × | Low 帯域の歪み種別（clean や tube で濁らず太い低域を保つ） |
| `midMode` | enum | `"hard"` | clean / tube / soft / hard / fold | × | Mid 帯域の歪み種別（hard / fold でバイト感と迫力を出す） |
| `highMode` | enum | `"soft"` | clean / tube / soft / hard / fold | × | High 帯域の歪み種別（soft / clean で耳障りなジャリつきを防ぐ） |
| `lowDrive` | number (dB) | `4` | 0〜24 / 厳密 0〜36 | ○ | Low 帯域のドライブ量 |
| `midDrive` | number (dB) | `10` | 0〜24 / 厳密 0〜36 | ○ | Mid 帯域のドライブ量 |
| `highDrive` | number (dB) | `5` | 0〜24 / 厳密 0〜36 | ○ | High 帯域のドライブ量 |
| `lowGain` | number (dB) | `0` | -18〜12 / 厳密 -36〜24 | × | Low 帯域の出力ゲイン |
| `midGain` | number (dB) | `0` | -18〜12 / 厳密 -36〜24 | × | Mid 帯域の出力ゲイン |
| `highGain` | number (dB) | `0` | -18〜12 / 厳密 -36〜24 | × | High 帯域の出力ゲイン |
| `mix` | number | `0.85` | 0〜1 / 厳密 0〜1 | ○ | 原音とマルチバンド歪みの混合比 |

```json
{
  "type": "distort.multiband",
  "in": "<in のノードID>",
  "lowFreq": 210,
  "highFreq": 3000,
  "lowMode": "tube",
  "midMode": "hard",
  "highMode": "soft",
  "lowDrive": 4,
  "midDrive": 12,
  "highDrive": 5,
  "mix": 0.85
}
```

## `distort.air`

爆発・銃声・近接打撃で生じる空気の非線形圧縮（N 波ショックフロント）と大音圧スルー制限を再現し、生の空気圧を生む

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 空気非線形衝撃を掛ける入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `pressure` | number | `0.65` | 0〜1.5 / 厳密 0〜2 | ○ | 音圧ショックの強さ（正圧側の急峻圧縮と負圧側の粘り強い膨張を生む） |
| `crack` | number | `0.45` | 0〜1 / 厳密 0〜1.5 | ○ | 波面急峻化（Burgers 非線形移流による爆発・銃声の『バチン！』とした空気裂き感） |
| `slew` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 大音圧時の空気／振動板スルー制限（デジタル的な尖りを重い物理的叩きつけへ変える） |
| `distance` | number | `0.25` | 0〜1 / 厳密 0〜1 | ○ | 伝搬距離による大気分子の高域吸収（0=至近距離の鋭い衝撃波、1=遠方の重厚な圧力波） |
| `mix` | number | `0.85` | 0〜1 / 厳密 0〜1 | ○ | 原音と空気非線形出力の混合比 |

```json
{
  "type": "distort.air",
  "in": "<in のノードID>",
  "pressure": 0.78,
  "crack": 0.55,
  "slew": 0.4,
  "distance": 0.22,
  "mix": 0.9
}
```

## `distort.grit`

入力音声の音圧・トランジェントに同期して細かい砂塵・木屑・飛沫・擦れのザラつきを注入し、クリーンな音へ生々しい物理接触感を与える

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | ザラつき・接触微細テクスチャを付与する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"sand_grit"` | sand_grit / splinter / spray / scrape / air_turbulence | × | 注入質感モード（sand_grit=細かい砂利/砂塵, splinter=木屑/破断クラックル, spray=飛沫/水しぶき, scrape=粗面擦れ, air_turbulence=空気乱流） |
| `amount` | number | `0.55` | 0〜1.5 / 厳密 0〜2.5 | ○ | ザラつき注入の強さ（無音区間では自動で 0 になり背景ノイズを出さない） |
| `transientBoost` | number | `0.65` | 0〜1.5 / 厳密 0〜2.5 | × | 衝撃アタック瞬間に微細破片・ザラつきを集中させる倍率 |
| `tone` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | ザラつき帯域の明るさ（0=低中域の泥・木屑、1=高域の細かい砂・飛沫） |
| `grainRate` | number | `0.75` | 0.1〜1.5 / 厳密 0.05〜2.5 | × | 微細接触スパイクの密度倍率 |
| `mix` | number | `0.75` | 0〜1 / 厳密 0〜1 | ○ | 原音と加工出力の混合比 |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |

```json
{
  "type": "distort.grit",
  "in": "<in のノードID>",
  "mode": "sand_grit",
  "amount": 0.65,
  "transientBoost": 0.8,
  "tone": 0.58,
  "grainRate": 0.85,
  "mix": 0.8,
  "seed": 17
}
```

## `distort.wavefold`

波形を何度も折り返して金属的・SF 的・有機的な倍音を生成する 2x オーバーサンプリング・ウェーブフォルダ

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 折り返し歪みをかける入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `shape` | enum | `"sine"` | sine / triangle / serge | × | 折り返し形状（sine=滑らかで深い倍音, triangle=鋭角レーザー/金属, serge=多段ウェーブマルチプライヤ） |
| `drive` | number | `3.4` | 1〜18 / 厳密 0.5〜32 | ○ | 折り返しドライブ倍率（上げるほど折り返し回数と高次倍音が増える） |
| `symmetry` | number | `0` | -0.9〜0.9 / 厳密 -1〜1 | ○ | 非対称バイアス（0 以外にすると偶数次倍音が加わり太く唸る） |
| `tone` | number (Hz) | `9200` | 400〜18000 / 厳密 150〜20000 | ○ | 折り返し後の高域ロールオフ LPF |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と折り返し音の混合比 |
| `outputGain` | number (dB) | `0` | -24〜12 / 厳密 -48〜24 | ○ | 出力メイクアップゲイン |

```json
{
  "type": "distort.wavefold",
  "in": "<in のノードID>",
  "shape": "sine",
  "drive": {
    "from": 1.5,
    "to": 6.5,
    "start": 0,
    "end": 0.45,
    "ease": "outQuad"
  },
  "symmetry": 0.25,
  "tone": 8200,
  "mix": 0.85,
  "outputGain": -2
}
```

## `distort.tape`

磁気飽和・ワウ＆フラッター速度揺らぎ・低域ヘッドバンプ・ドロップアウト・ヒスで温かいアナログ／ホラー／VHS 質感を作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | テープ加工する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `drive` | number | `0.45` | 0〜1 / 厳密 0〜1.5 | ○ | 磁気ヒステリシス飽和の強さ（上げるほど太く丸いアナログ倍音が増える） |
| `wow` | number | `0.28` | 0〜1 / 厳密 0〜1.5 | ○ | 低速ピッチ揺らぎ（ワウ：ホラー・懐古・不安定なテープ走行感） |
| `flutter` | number | `0.22` | 0〜1 / 厳密 0〜1.5 | ○ | 高速微細揺らぎ（フラッター：カセット／VHS らしいザラついた煌めき） |
| `warmth` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | ヘッドバンプ低域補強と高域ロールオフによる温かみ |
| `dropout` | number | `0.15` | 0〜1 / 厳密 0〜1 | × | テープ劣化による突発的な音量・高域ドロップアウトの強さ |
| `hiss` | number | `0.14` | 0〜1 / 厳密 0〜1 | × | アナログテープヒス雑音量（入力に連動して自然に減衰） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とテープ処理音の混合比 |
| `seed` | int | `0` | 0〜999999 | × | ワウ・ドロップアウト・ヒスの乱数種 |

```json
{
  "type": "distort.tape",
  "in": "<in のノードID>",
  "drive": 0.55,
  "wow": 0.38,
  "flutter": 0.28,
  "warmth": 0.55,
  "dropout": 0.22,
  "hiss": 0.16,
  "mix": 1,
  "seed": 19
}
```

## `distort.cabinet`

真空管ドライブと実機スピーカーの箱鳴り・帯域特性を再現する（ギターキャビ・拡声器・ブラウン管・携帯機・インターホン・蓄音機）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | スピーカー／アンプを通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"megaphone"` | guitar_cab / megaphone / crt_tv / handheld / intercom / phonograph | × | 実機モデル（guitar_cab=ギターアンプ, megaphone=拡声器, crt_tv=ブラウン管TV, handheld=携帯ゲーム機, intercom=館内放送/無線, phonograph=蓄音機） |
| `drive` | number | `0.45` | 0〜1 / 厳密 0〜1.5 | ○ | アンプ段の非対称オーバードライブ量 |
| `resonance` | number | `0.65` | 0〜1 / 厳密 0〜1.5 | × | スピーカー筐体の箱鳴り・ホーン共鳴の強さ |
| `brightness` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | マイク位置の明るさ（高いほどオンアクシスで鋭い高域） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とキャビネット音の混合比 |
| `outputGain` | number (dB) | `0` | -24〜12 / 厳密 -48〜24 | ○ | 出力メイクアップゲイン |

```json
{
  "type": "distort.cabinet",
  "in": "<in のノードID>",
  "model": "megaphone",
  "drive": 0.58,
  "resonance": 0.72,
  "brightness": 0.55,
  "mix": 1,
  "outputGain": -2
}
```

## `distort.bitcrush`

ビット深度量子化とサンプルレート間引き（Lo-Fi / 8-bit レトロ化 / 無線通信 / グリッチ用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `bits` | number | `6` | 2〜16 / 厳密 1〜24 | ○ | 量子化ビット数（低いほどザラつく） |
| `rate` | number (Hz) | `12000` | 800〜48000 / 厳密 200〜96000 | ○ | 実効サンプルレート（低いほど金属的折り返しが増える） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "distort.bitcrush",
  "in": "<in のノードID>",
  "bits": 5,
  "rate": 8000,
  "mix": 0.85
}
```

## `distort.ringmod`

リング変調（内蔵発振器または外部信号との乗算）。ロボット声・金属クラン・SF レーザー／バリア用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |
| `mod` | 任意 | 外部変調信号（未接続時は内蔵発振器を使用） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `freq` | number (Hz) | `180` | 20〜4000 / 厳密 1〜16000 | ○ | 内蔵キャリア周波数 |
| `wave` | enum | `"sine"` | sine / triangle / square | × | 内蔵キャリア波形 |
| `mix` | number | `0.7` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "distort.ringmod",
  "in": "<in のノードID>",
  "freq": 140,
  "wave": "sine",
  "mix": 0.65
}
```

## `mod.cv`

任意ノードの動的パラメータを { "mod": "<id>", "base": ..., "amount": ... } で変調するための専用 LFO／有機ゆらぎ／カオス信号源

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `wave` | enum | `"sine"` | sine / triangle / saw / square / sh / wander / chaos | × | 制御波形（sh=段階ランダム, wander=滑らかな有機ゆらぎ, chaos=決定的カオス軌道） |
| `rate` | number (Hz) | `2.5` | 0.05〜60 / 厳密 0.01〜240 | ○ | 変調速度（loop=true かつ定数 rate のときは自動で整数周期に同期） |
| `phase` | number | `0` | 0〜1 / 厳密 0〜1 | × | 初期位相オフセット（0〜1） |
| `polarity` | enum | `"bipolar"` | bipolar / unipolar | × | 出力極性（bipolar=-1〜+1, unipolar=0〜+1） |
| `smooth` | number (s) | `0.004` | 0〜0.5 / 厳密 0〜2 | × | 急峻な変化（square / sh 等）を丸めるスムージング時定数 |
| `depth` | number | `1` | 0〜2 / 厳密 0〜4 | ○ | 出力振幅スケール（アニメーションで揺らぎを徐々に強めたり弱めたりできる） |
| `seed` | int | `0` | 0〜999999 | × | sh / wander / chaos の乱数種 |

```json
{
  "type": "mod.cv",
  "wave": "wander",
  "rate": 3.5,
  "polarity": "bipolar",
  "smooth": 0.01,
  "depth": 1,
  "seed": 12
}
```

## `mod.remap`

Serum / Phase Plant 流の変調 CV 加工ノード。2 信号の加算・乗算・ステップ量子化（quantize：SF テレメトリ音程化）・サンプル＆ホールド・スルー整形を行う

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in1` | 必須 | 主となる変調 CV 入力（mod.cv / env.curve / mod.analyze 等） |
| `in2` | 任意 | 合成用の第 2 変調 CV 入力（add / multiply / min / max / diff 用） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `op` | enum | `"quantize"` | passthrough / add / multiply / min / max / diff / quantize / slew / rectify / fold / sample_hold | × | CV 演算方式（passthrough/add/multiply/min/max/diff/quantize=階段化/slew=滑らか化/rectify=絶対値/fold=折り返し/sample_hold=周期ホールド） |
| `steps` | int | `6` | 2〜32 / 厳密 2〜64 | × | quantize 時のステップ分割数（音程アルペジオ・SF テレメトリ段階化用） |
| `rate` | number (Hz) | `12` | 0.5〜60 / 厳密 0.1〜240 | × | sample_hold のサンプリング周波数（loop=true 時は自動整数周期同期） |
| `slew` | number (s) | `0.004` | 0〜0.5 / 厳密 0〜2 | × | 段差を丸めるスムージング／スルー時定数 |
| `scale` | number | `1` | -4〜4 / 厳密 -10〜10 | ○ | 出力スケール倍率 |
| `offset` | number | `0` | -2〜2 / 厳密 -4〜4 | ○ | 出力オフセット加算 |
| `curve` | number | `1` | 0.25〜4 / 厳密 0.1〜8 | × | 出力カーブ曲率（>1 で鋭く、<1 で丸く） |
| `bipolar` | bool | `true` | true / false | × | false のとき出力を 0..1 へクランプ正規化 |

```json
{
  "type": "mod.remap",
  "in1": "<in1 のノードID>",
  "op": "quantize",
  "steps": 6,
  "slew": 0.004,
  "scale": 1,
  "offset": 0
}
```

## `mod.step`

Serum / Pigments 流ステップシーケンサー＆アルペジエータ CV。半音音階パターン（freq の exp 変調に直結）やリズムゲートパターンでレベルアップ・ロックオン・SF 通信音・リズム変調を 1 ノード生成する

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `preset` | enum | `"arp_up"` | custom / arp_up / arp_down / lock_on / power_up / alarm_2tone / trance_gate / glitch_code | × | 内蔵ステップパターン（steps が空のとき使用：arp_up/arp_down/lock_on/power_up/alarm_2tone/trance_gate/glitch_code/custom） |
| `steps` | string | `""` | 文字列 / 数式 | × | カスタムステップ配列（カンマ/空白区切りの数値。semitone=半音値, normalized=0..1。空なら preset を使用） |
| `mode` | enum | `"semitone"` | semitone / normalized | × | 出力単位（semitone=半音値を 値/12 オクターブ CV 出力, normalized=0..1 ゲート／フィルタ開閉 CV） |
| `rate` | number (Hz) | `10` | 0.5〜60 / 厳密 0.1〜240 | ○ | ステップ進行速度（1 秒あたりのステップ数。loop=true かつ定数時はパターン全体で自動整数同期） |
| `gate` | number | `0.9` | 0.05〜1 / 厳密 0.02〜1 | ○ | 1 ステップ内の発音ゲート長比率（normalized モードでオフ区間を 0 に落とす） |
| `glide` | number (s) | `0.004` | 0〜0.25 / 厳密 0〜1 | × | ステップ切り替え時のポルタメント／スムージング時定数 |
| `swing` | number | `0` | 0〜0.45 / 厳密 0〜0.48 | × | 偶数ステップを後ろへずらすスウィング量 |
| `bipolar` | bool | `false` | true / false | × | normalized モード時に 0..1 を -1..+1 へ変換して出力（semitone モードは常に符号付きオクターブ出力） |

```json
{
  "type": "mod.step",
  "preset": "power_up",
  "mode": "semitone",
  "rate": 12,
  "glide": 0.004
}
```

## `mod.function`

Make Noise Maths / Serge DUSG 流の物理関数＆カオス CV ジェネレータ。バウンス加速／減速・減衰スプリング・加速チャージランプ・バースト連射・Lorenz カオス等 8 モードで有機的なモジュレーションカーブを生成する

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"bounce_accel"` | bounce_accel / bounce_decel / spring_ring / ramp_accel / burst_train / rise_fall / chaos_lorenz / random_walk | × | 関数モード（bounce_accel=加速バウンス, bounce_decel=減速バウンス, spring_ring=減衰バネ振動, ramp_accel=加速チャージ鋸波, burst_train=連射バースト, rise_fall=非対称ライズ/フォール, chaos_lorenz=Lorenz カオス, random_walk=滑らかランダムウォーク） |
| `gravity` | number | `0.65` | 0.05〜1 / 厳密 0.02〜1.5 | × | 重力・加速係数（バウンス収束速度・ランプ加速度・ライズ/フォール非対称比を制御） |
| `cycles` | number | `6` | 1〜32 / 厳密 1〜64 | × | 全尺内のバウンス／振動／バースト反復回数 |
| `damping` | number | `0.45` | 0〜0.98 / 厳密 0〜0.99 | × | 反復ごとの振幅減衰率 |
| `curve` | number | `1.4` | 0.25〜4 / 厳密 0.15〜8 | × | カーブ指数（>1 で鋭い指数減衰、<1 で丸みのある輪郭） |
| `smooth` | number (s) | `0.004` | 0〜0.1 / 厳密 0〜0.5 | × | CV 出力のスムージング時定数 |
| `bipolar` | bool | `false` | true / false | × | true で 0..1 の代わりに -1..+1 を出力 |
| `seed` | int | `0` | 0〜999999 | × | chaos_lorenz / random_walk 用の乱数種 |

```json
{
  "type": "mod.function",
  "mode": "bounce_accel",
  "gravity": 0.72,
  "cycles": 7,
  "damping": 0.35,
  "curve": 1.5
}
```

## `mod.analyze`

上流音声から音圧(rms)・明るさ(centroid)・ザラつき(flatness)・衝撃(onset)・変化量(flux)を抽出し、mod 変調用 CV 信号として出力する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 特徴量を解析する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `feature` | enum | `"flux"` | rms / centroid / flatness / onset / flux | × | 抽出特徴量（rms=音圧, centroid=高域の明るさ, flatness=ノイズ/ザラつき度, onset=瞬時衝撃パルス, flux=スペクトル変化量） |
| `attack` | number (s) | `0.008` | 0.001〜0.3 / 厳密 0.0005〜2 | × | 立ち上がり追従速度 |
| `release` | number (s) | `0.08` | 0.005〜1 / 厳密 0.001〜5 | × | 立下り復帰速度 |
| `gain` | number | `1.4` | 0.1〜6 / 厳密 0.05〜20 | × | 抽出信号の感度倍率（出力は 0〜1 にクランプ） |
| `floor` | number | `0` | 0〜0.8 / 厳密 0〜1 | × | 出力下限フロア値 |
| `invert` | bool | `false` | true / false | × | 抽出 CV を 1 - v へ上下反転する |

```json
{
  "type": "mod.analyze",
  "in": "<in のノードID>",
  "feature": "flux",
  "attack": 0.006,
  "release": 0.07,
  "gain": 1.6
}
```

## `mod.lfo`

LFO モジュレータ（トレモロ / オートパン / フィルタ揺らぎ）。非周期ランダム乱流（random）で風・炎の自然な揺らぎも作れる

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `target` | enum | `"gain"` | gain / pan / filter | × | 変調対象（gain=トレモロ, pan=左右揺れ, filter=ローパス揺らぎ） |
| `wave` | enum | `"sine"` | sine / triangle / square / saw / random | × | LFO 波形（random は滑らかな非周期乱流） |
| `rate` | number (Hz) | `6` | 0.2〜40 / 厳密 0.05〜120 | ○ | 変調速度 |
| `depth` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | 変調の深さ |
| `filterFreq` | number (Hz) | `1800` | 100〜12000 / 厳密 40〜18000 | ○ | 中心カットオフ（target=filter のとき） |
| `phase` | number | `0` | 0〜1 / 厳密 0〜1 | × | 初期位相（0〜1） |
| `seed` | int | `0` | 0〜999999 | × | random 波形の乱数の種 |

```json
{
  "type": "mod.lfo",
  "in": "<in のノードID>",
  "target": "filter",
  "wave": "random",
  "rate": 8,
  "depth": 0.55,
  "filterFreq": 1600,
  "seed": 3
}
```

## `mod.motion`

トップレベル motion（glTF 2.0 / .glb / *.motion.json）または inlineKeys から速度・加速度・接触・角度 CV を出力する

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `channel` | enum | `"speed"` | speed / accel / jerk / angularSpeed / contact / yaw / pitch / posX / posY / posZ | × | 抽出する運動チャンネル（yaw/pitch はアンラップ角度、contact は 8ms 保持パルス） |
| `track` | string | `""` | 文字列 / 数式 | × | 使用するトラック名の上書き（省略時は motion.track を参照） |
| `output` | enum | `"normalized"` | normalized / physical | × | 出力スケール（normalized=0..1 正規化、physical=物理単位［m/s・度・mm 等］をそのまま出力） |
| `inMin` | number | `0` | -1000〜1000 / 厳密 -100000〜100000 | × | output=normalized 時の下限基準値（inMin === inMax のときはクリップ自動正規化） |
| `inMax` | number | `0` | -1000〜1000 / 厳密 -100000〜100000 | × | output=normalized 時の上限基準値（inMin === inMax のときはクリップ自動正規化） |
| `smoothMs` | number (ms) | `4` | 0〜100 / 厳密 0〜500 | × | CV 出力の 1-pole 平滑化時定数（contact の鋭い立ち上がりを残すなら 0〜2ms） |
| `gain` | number | `1` | -10〜10 / 厳密 -100〜100 | × | 出力倍率 |
| `floor` | number | `0` | -1〜1 / 厳密 -10〜10 | × | 出力フロア下限（normalized 時） |
| `invert` | bool | `false` | true / false | × | normalized 出力を 1 - v へ反転する |
| `inlineKeys` | string | `""` | 文字列 / 数式 | × | 外部 motion ファイル無しでスタンドアロン動作させるための簡易キー列（timeSec:value のカンマ区切り） |

```json
{
  "type": "mod.motion",
  "channel": "speed",
  "smoothMs": 3,
  "inlineKeys": "0:0.1, 0.08:1.0, 0.22:0.25, 0.4:0"
}
```

## `mod.chorus`

複数位相の変調ディレイで豊かな厚みとステレオ広がりを作るコーラス／フランジャー（短い delayMs でフランジャー、10〜24ms でコーラス）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `voices` | int | `4` | 2〜6 / 厳密 1〜8 | × | 重ねる変調ボイス数 |
| `rate` | number (Hz) | `1.2` | 0.1〜12 / 厳密 0.05〜30 | ○ | 揺れの速度（loop 時は自動で整数周期に同期） |
| `delayMs` | number (ms) | `12` | 1.5〜35 / 厳密 0.5〜60 | × | 中心ディレイ時間（1.5〜4ms でフランジャー、10〜24ms でコーラス） |
| `depthMs` | number (ms) | `4.5` | 0.2〜15 / 厳密 0〜25 | ○ | ディレイ揺らぎの深さ |
| `feedback` | number | `0.18` | -0.8〜0.8 / 厳密 -0.92〜0.92 | ○ | 帰還量（上げるほどフランジャー的な金属うねりが強まる） |
| `spread` | number | `0.85` | 0〜1 / 厳密 0〜1 | × | 各ボイスの左右ステレオ配置幅 |
| `tone` | number (Hz) | `8500` | 1000〜18000 / 厳密 300〜20000 | × | ウェット音のローパス（アナログ BBD 風の温かみ調整） |
| `mix` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | 原音とコーラス音の混合比 |

```json
{
  "type": "mod.chorus",
  "in": "<in のノードID>",
  "voices": 4,
  "rate": 1.5,
  "delayMs": 13,
  "depthMs": 4.5,
  "feedback": 0.15,
  "spread": 0.85,
  "mix": 0.48
}
```

## `mod.phaser`

多段オールパスフィルタによる深い位相ノッチうねり（SF レーザー・エネルギーシールド・魔法オーラ・ダーク余韻用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `stages` | enum | `"6"` | 2 / 4 / 6 / 8 / 12 | × | オールパス段数（多いほどノッチが増えて濃密なうねりになる） |
| `minFreq` | number (Hz) | `220` | 60〜4000 / 厳密 30〜12000 | ○ | ノッチ掃引の下限周波数 |
| `maxFreq` | number (Hz) | `3200` | 200〜14000 / 厳密 80〜18000 | ○ | ノッチ掃引の上限周波数 |
| `rate` | number (Hz) | `1.5` | 0.1〜16 / 厳密 0.05〜40 | ○ | 掃引速度（loop 時は自動で整数周期に同期） |
| `feedback` | number | `0.55` | -0.88〜0.88 / 厳密 -0.94〜0.94 | ○ | 帰還量（上げるほど鋭く宇宙的な共鳴になる） |
| `stereoPhase` | number | `0.2` | 0〜0.5 / 厳密 0〜0.5 | × | 左右の位相オフセット（立体的な回転感） |
| `mix` | number | `0.65` | 0〜1 / 厳密 0〜1 | ○ | 原音と位相シフト音の混合比（0.5〜0.7 で最も深いノッチ） |

```json
{
  "type": "mod.phaser",
  "in": "<in のノードID>",
  "stages": "6",
  "minFreq": 240,
  "maxFreq": 3600,
  "rate": 2,
  "feedback": 0.6,
  "stereoPhase": 0.2,
  "mix": 0.65
}
```

## `mod.envfollow`

入力音声（または sidechain 信号）の音量包絡線を追跡し、フィルタ開閉・歪み・振幅をリアルタイムに動的変調する（爆発の唸り・ワウ・有機的フォーリー加工用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 変調を受ける音声 |
| `sidechain` | 任意 | 包絡線検出に使う外部トリガー音声（省略時は in 自身を追跡） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `target` | enum | `"lowpass"` | lowpass / bandpass / highpass / drive / gain | × | 変調対象（lowpass/bandpass/highpass=動的フィルタ開閉, drive=音量連動歪み, gain=動的ゲイン） |
| `attack` | number (s) | `0.006` | 0.0005〜0.2 / 厳密 0.0002〜2 | × | 包絡線の立ち上がり追従時間 |
| `release` | number (s) | `0.12` | 0.008〜1.5 / 厳密 0.002〜5 | × | 包絡線の減衰追従時間 |
| `sensitivity` | number | `2` | 0.2〜12 / 厳密 0.05〜40 | ○ | 包絡線検出の感度倍率 |
| `amount` | number | `0.85` | -1〜1 / 厳密 -1〜1 | ○ | 変調量（正で音量が大きいほど開く・増える、負で逆方向・ダッキング） |
| `baseFreq` | number (Hz) | `360` | 40〜12000 / 厳密 25〜18000 | ○ | 無音時の基準周波数（フィルタ系 target のとき） |
| `rangeOct` | number (oct) | `4` | 0.2〜7 / 厳密 0.1〜9 | ○ | 包絡線最大時の周波数スイング幅（オクターブ） |
| `q` | number | `2` | 0.4〜12 / 厳密 0.2〜24 | ○ | フィルタの共鳴 Q（フィルタ系 target のとき） |
| `driveDb` | number (dB) | `18` | 0〜36 / 厳密 0〜48 | ○ | 最大ドライブ量（target=drive のとき） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "mod.envfollow",
  "in": "<in のノードID>",
  "target": "bandpass",
  "attack": 0.005,
  "release": 0.14,
  "sensitivity": 2.5,
  "amount": 0.9,
  "baseFreq": 320,
  "rangeOct": 3.8,
  "q": 2.6,
  "mix": 0.85
}
```

## `pitch.shift`

再生時間を変えずに音程をシフトする（±24 半音、アニメーション可）。モンスター声・フォーリーピッチ加工用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `semitones` | number (st) | `0` | -18〜18 / 厳密 -24〜24 | ○ | 音程シフト量（半音、負で低く重厚に） |
| `grainMs` | number (ms) | `36` | 12〜90 / 厳密 6〜160 | × | グレイン窓長（声は 30〜50ms、打撃は 15〜25ms） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "pitch.shift",
  "in": "<in のノードID>",
  "semitones": -7,
  "grainMs": 40,
  "mix": 1
}
```

## `pitch.freqshift`

倍音比を崩して全周波数成分を線形 Hz シフトする周波数シフター（SF シールド・ロボット声・不気味な金属・無限上昇用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 周波数シフトする入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `shiftHz` | number (Hz) | `140` | -2000〜2000 / 厳密 -8000〜8000 | ○ | 線形周波数シフト量（正で上方、負で下方。倍音比がずれて金属的・異質な質感になる） |
| `sideband` | enum | `"upper"` | upper / lower / both | × | 出力側波帯（upper=+shiftHz, lower=-shiftHz, both=左に上・右に下を配置） |
| `stereoOffset` | number (Hz) | `0` | -200〜200 / 厳密 -1000〜1000 | × | R チャンネルへの追加シフト差（2〜8Hz の微小差で立体的な螺旋うねりになる） |
| `feedback` | number | `0` | -0.75〜0.75 / 厳密 -0.88〜0.88 | ○ | 帰還量（0 より大きいとシフトが連鎖し、無限上昇／下降するバーバーポール効果になる） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とシフト音の混合比 |

```json
{
  "type": "pitch.freqshift",
  "in": "<in のノードID>",
  "shiftHz": {
    "from": 260,
    "to": -180,
    "start": 0,
    "end": 0.55,
    "ease": "inOutQuad"
  },
  "sideband": "upper",
  "stereoOffset": 4.5,
  "feedback": 0.25,
  "mix": 0.85
}
```

## `pitch.resonator`

任意の入力音（風・打撃・声・ノイズ）を指定コードの共鳴弦バンクへ通し、神秘的な和音クリスタルや金属ハープへ変身させる

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 共鳴体を励振する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `chord` | enum | `"maj7"` | major / minor / maj7 / min7 / sus4 / dim / fifth / pentatonic / octave | × | 共鳴和音タイプ（maj7=神秘的, min7=哀愁, sus4=浮遊感, dim=不穏・ホラー, fifth=壮大, pentatonic=東洋/幻想） |
| `rootFreq` | number (Hz) | `261.63` | 55〜1760 / 厳密 35〜4000 | ○ | 和音のルート周波数（アニメーションで共鳴コード全体が滑らかに上下する） |
| `decay` | number (s) | `0.65` | 0.05〜4 / 厳密 0.02〜12 | × | 各共鳴弦の残響減衰時間（RT60 目安） |
| `brightness` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 共鳴ループの明るさ（高いほど金属ハープ／ガラス、低いほど温かい木胴） |
| `detune` | number (cents) | `5` | 0〜40 / 厳密 0〜80 | × | 和音各弦の微小デチューン幅（自然な広がりとコーラス感） |
| `spread` | number | `0.72` | 0〜1 / 厳密 0〜1 | × | 和音ボイスの左右ステレオ配置の広さ |
| `mix` | number | `0.78` | 0〜1 / 厳密 0〜1 | ○ | 原音と和音共鳴音の混合比 |

```json
{
  "type": "pitch.resonator",
  "in": "<in のノードID>",
  "chord": "maj7",
  "rootFreq": 293.66,
  "decay": 0.85,
  "brightness": 0.72,
  "detune": 6,
  "spread": 0.75,
  "mix": 0.82
}
```

## `time.reverse`

入力音声を逆再生し、吸い込みスウェルやリバース残響・タメ演出を作る（末尾無音の自動トリム対応）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 逆再生する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `start` | number (s) | `0` | 0〜60 / 厳密 0〜300 | × | 逆再生する入力区間の開始時刻 |
| `end` | number (s) | `0` | 0〜60 / 厳密 0〜300 | × | 逆再生する入力区間の終了時刻（0 のときは全体の末尾まで） |
| `trimSilence` | enum | `"on"` | on / off | × | on で入力末尾の無音（-46dB 未満）を自動カットして先頭無音を防ぐ |
| `swell` | number | `0` | 0〜4 / 厳密 0〜8 | × | 末尾へ向かって吸い込むように立ち上げるスウェル指数カーブ（0 で純粋な逆再生） |
| `fadeIn` | number (s) | `0.005` | 0〜1 / 厳密 0〜5 | × | 逆再生先頭のクリック防止フェードイン |
| `fadeOut` | number (s) | `0.006` | 0〜1 / 厳密 0〜5 | × | 逆再生末尾のクリック防止フェードアウト |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と逆再生音の混合比 |

```json
{
  "type": "time.reverse",
  "in": "<in のノードID>",
  "trimSilence": "on",
  "swell": 1.4,
  "fadeIn": 0.004,
  "fadeOut": 0.008,
  "mix": 1
}
```

## `time.tapestop`

再生速度を滑らかに減速・停止・立ち上げする時間演出ノード（電源ダウン・時間停止・バレットタイム用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 速度変化させる入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"stop"` | stop / start / slowdown | × | 動作モード（stop=減速停止, start=停止から加速立ち上げ, slowdown=一時減速して復帰） |
| `at` | number (s) | `0.12` | 0〜60 / 厳密 0〜300 | × | 減速または加速の開始時刻 |
| `time` | number (s) | `0.42` | 0.01〜10 / 厳密 0.005〜30 | × | 減速・加速にかける時間 |
| `curve` | number | `1.8` | 0.3〜6 / 厳密 0.15〜10 | × | 速度変化カーブの急さ（1 で直線、大きいほど後半で急激に落ちる） |
| `minSpeed` | number | `0.02` | 0〜0.9 / 厳密 0〜0.98 | × | 最低再生速度（0 で完全停止、0.25 程度でスローモーション維持） |
| `muteOnStop` | enum | `"on"` | on / off | × | stop モードで減速完了後に滑らかにミュートするか |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と処理音の混合比 |

```json
{
  "type": "time.tapestop",
  "in": "<in のノードID>",
  "mode": "stop",
  "at": 0.1,
  "time": 0.45,
  "curve": 1.9,
  "minSpeed": 0.02,
  "muteOnStop": "on",
  "mix": 1
}
```

## `time.glitch`

決定的なスライス反復・部分逆転・欠落・ピッチ跳躍でデジタル／サイバー系のグリッチ演出を作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | グリッチ加工する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `sliceMs` | number (ms) | `36` | 5〜300 / 厳密 3〜1000 | × | スライス区切りの基準長 |
| `density` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 各スライスでグリッチが発生する確率 |
| `repeatMax` | int | `4` | 1〜16 / 厳密 1〜32 | × | スタッター反復時の最大分割繰り返し数 |
| `reverseProb` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | グリッチ区間を逆再生にする確率 |
| `dropProb` | number | `0.14` | 0〜0.75 / 厳密 0〜0.9 | × | 瞬間的な音飛び（ドロップアウト）の確率 |
| `pitchJitter` | number (st) | `5` | 0〜18 / 厳密 0〜24 | × | スライス単位の再生ピッチ跳躍幅（半音） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とグリッチ音の混合比 |
| `seed` | int | `0` | 0〜999999 | × | グリッチパターンの乱数種 |

```json
{
  "type": "time.glitch",
  "in": "<in のノードID>",
  "sliceMs": 34,
  "density": 0.72,
  "repeatMax": 5,
  "reverseProb": 0.35,
  "dropProb": 0.12,
  "pitchJitter": 6,
  "mix": 1,
  "seed": 42
}
```

## `time.stutter`

加速マイクロスタッター＆リバース・リトリガー FX（Stutter Edit / Effectrix 流）。入力スライスを加減速・階段ピッチ上昇・逆再生・フィルタ掃引しながら連射し、SF ハッキング・タイムストップ・ワープ遷移を作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | スタッター加工する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"accel"` | accel / decel / gate_chop / reverse_burst / pitch_climb / cyber_freeze | × | 動作モード（accel=加速連射, decel=減速失速, gate_chop=リズミックチョップ, reverse_burst=逆再生バースト, pitch_climb=階段ピッチ上昇, cyber_freeze=先頭フリーズ連打） |
| `rate` | number (Hz) | `12` | 3〜64 / 厳密 2〜96 | × | 基本トリガー速度（1 秒あたりのスライス回数） |
| `accel` | number | `0.45` | -1〜1 / 厳密 -1〜1 | × | 時間経過に伴う加減速カーブ（正で加速・負で減速） |
| `sliceMs` | number (ms) | `48` | 8〜180 / 厳密 4〜500 | × | 切り出すソーススライスの基本長 |
| `pitchStep` | number (st) | `1` | -12〜12 / 厳密 -24〜24 | × | スライスごとのピッチシフト量（半音） |
| `reverseProb` | number | `0.25` | 0〜1 / 厳密 0〜1 | × | 各スライスが逆再生になる確率 |
| `filterSweep` | number | `0.35` | -1〜1 / 厳密 -1〜1 | × | 連射に連動したレゾナンスフィルタ掃引（正=開く・負=閉じる・0=素通し） |
| `decay` | number | `0.25` | 0〜1 / 厳密 0〜1 | × | 各スライスのゲート減衰と連射ロールオフ |
| `wet` | number | `0.85` | 0〜1 / 厳密 0〜1 | ○ | ドライ／ウェット混合比 |
| `seed` | int | `0` | 0〜999999 | × | 逆再生・スライス選択の乱数種 |

```json
{
  "type": "time.stutter",
  "in": "<入力ノード>",
  "mode": "accel",
  "rate": 10,
  "accel": 0.6,
  "sliceMs": 42,
  "pitchStep": 1.5,
  "reverseProb": 0.3,
  "filterSweep": 0.45,
  "wet": 0.85
}
```

## `spectral.vocoder`

mod（声・ドラム・摩擦など）のスペクトル包絡を in（シンセ・ノイズ・和音）へ転写するマルチバンドボコーダー

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | キャリア音源（音色・音程を与える側。osc.supersaw / noise.color 等） |
| `mod` | 必須 | モジュレータ音源（声やリズムなどスペクトル包絡を与える側） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `bands` | int | `16` | 6〜24 / 厳密 4〜32 | × | 対数等間隔の分析／合成バンド数（多いほど声の明瞭度が上がる） |
| `lowFreq` | number (Hz) | `120` | 50〜800 / 厳密 35〜1500 | × | 最低バンドの中心周波数 |
| `highFreq` | number (Hz) | `7600` | 1500〜16000 / 厳密 800〜18000 | × | 最高バンドの中心周波数 |
| `q` | number | `4.5` | 1.5〜14 / 厳密 1〜20 | × | 各バンドの選択度 Q（高いほどロボット的・鋭いフォルマント） |
| `formantShift` | number (st) | `0` | -12〜12 / 厳密 -24〜24 | ○ | キャリア合成側バンドのフォルマントシフト（負で巨人・怪物声、正で小型ロボ声） |
| `attack` | number (s) | `0.004` | 0.0005〜0.1 / 厳密 0.0002〜0.5 | × | 各バンド包絡線の立ち上がり追従時間 |
| `release` | number (s) | `0.028` | 0.003〜0.4 / 厳密 0.001〜2 | × | 各バンド包絡線の減衰追従時間 |
| `unvoiced` | number | `0.18` | 0〜1 / 厳密 0〜1 | × | モジュレータの高域子音（4.5kHz 以上）を混ぜて言葉の輪郭を補う量 |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | キャリア原音とボコーダー音の混合比 |

```json
{
  "type": "spectral.vocoder",
  "in": "<in のノードID>",
  "mod": "<mod のノードID>",
  "bands": 16,
  "lowFreq": 120,
  "highFreq": 7600,
  "q": 4.8,
  "formantShift": -2,
  "attack": 0.004,
  "release": 0.026,
  "unvoiced": 0.22,
  "mix": 1
}
```

## `spectral.blur`

STFT 周波数領域でスペクトルを時間的に溶かす／凍結・オクターブシマー化する異空間パッド＆テクスチャ処理

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | スペクトル加工する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `fftSize` | enum | `"2048"` | 512 / 1024 / 2048 / 4096 | × | STFT 窓長（大きいほど滑らかで夢幻的な周波数解像度になる） |
| `blur` | number | `0.78` | 0〜0.99 / 厳密 0〜0.995 | × | スペクトル振幅の時間平滑化量（大きいほど音色が空間へ溶け残る） |
| `freeze` | enum | `"off"` | off / on | × | on で freezeAt 時点のスペクトルを凍結して持続パッド化する |
| `freezeAt` | number (s) | `0.14` | 0〜60 / 厳密 0〜300 | × | freeze=on のときにスペクトルを凍結する時刻 |
| `shimmer` | number | `0.25` | 0〜1 / 厳密 0〜1 | × | 1 オクターブ上の周波数ビンへエネルギーを転写する神秘的シマー量 |
| `brightness` | number | `0` | -1〜1 / 厳密 -1〜1 | × | 高域スペクトルの明暗チルト（負で暗く深い、正で透明に輝く） |
| `stereo` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 中高域（250Hz 以上）のステレオ位相拡散による空間の広がり |
| `mix` | number | `0.75` | 0〜1 / 厳密 0〜1 | ○ | 原音とスペクトル処理音の混合比 |
| `seed` | int | `0` | 0〜999999 | × | 位相拡散の乱数種 |

```json
{
  "type": "spectral.blur",
  "in": "<in のノードID>",
  "fftSize": "2048",
  "blur": 0.84,
  "freeze": "off",
  "shimmer": 0.35,
  "brightness": 0.15,
  "stereo": 0.7,
  "mix": 0.8,
  "seed": 17
}
```

## `spectral.match`

参照音声（ref）の平均スペクトル重心・EQ カーブを in へゼロ位相で自動転写するトーンマッチング（実録質感クローン用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 音質を近づける対象音声 |
| `ref` | 必須 | スペクトル特性の参照元音声（audio.load や別シンセ等） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `fftSize` | enum | `"1024"` | 512 / 1024 / 2048 | × | スペクトル分析・適用に使う FFT サイズ |
| `amount` | number | `0.75` | 0〜1 / 厳密 0〜1.5 | × | 参照スペクトルへの寄せる強さ（0=変化なし, 1=完全一致カーブ） |
| `smooth` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 転写カーブの滑らかさ（大きいほど広いトーン傾向、小さいほど鋭い共振ピークまでコピー） |
| `maxBoostDb` | number (dB) | `14` | 3〜24 / 厳密 1〜30 | × | 1 ビンあたりの最大ブースト／カット制限（ノイズ持ち上げ暴走を防ぐ） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とマッチ後音声の混合比 |

```json
{
  "type": "spectral.match",
  "in": "<in のノードID>",
  "ref": "<ref のノードID>",
  "fftSize": "1024",
  "amount": 0.8,
  "smooth": 0.35,
  "maxBoostDb": 14,
  "mix": 1
}
```

## `spectral.split`

STFT 時間/周波数メディアン分離（HPSS）で瞬間アタック成分と持続倍音成分を切り分け、個別加工や再バランスを行う

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | アタック／持続成分を分離する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"transient"` | transient / tonal / balance | × | 抽出モード（transient=瞬間打撃・クリックのみ, tonal=持続・倍音・胴鳴りのみ, balance=両成分を独立ゲインで再合成） |
| `fftSize` | enum | `"1024"` | 512 / 1024 / 2048 | × | 分離に使う STFT 窓長（小さいほど鋭いアタック重視、大きいほど音程解像度重視） |
| `separation` | number | `2.2` | 0.5〜6 / 厳密 0.2〜10 | × | Wiener 分離マスクの鋭さ（高いほどくっきり分かれる） |
| `transientGain` | number (dB) | `0` | -48〜18 / 厳密 -96〜24 | × | balance モード時の瞬間アタック成分ゲイン |
| `tonalGain` | number (dB) | `0` | -48〜18 / 厳密 -96〜24 | × | balance モード時の持続・倍音成分ゲイン |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と処理音の混合比 |

```json
{
  "type": "spectral.split",
  "in": "<in のノードID>",
  "mode": "balance",
  "fftSize": "1024",
  "separation": 2.4,
  "transientGain": 5,
  "tonalGain": -4,
  "mix": 1
}
```

## `spectral.morph`

2 音源を STFT スペクトル上で連続融合し、咆哮×ジェット・風×水晶などの異素材ハイブリッド音を作るモーフィングノード

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | ベースとなる入力音声 A（morph=0 側） |
| `in2` | 必須 | 融合する入力音声 B（morph=1 側） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"blend"` | blend / multiply / min / max / phase_swap | × | 融合方式（blend=滑らかモーフィング, multiply=共通倍音交差合成, min=共通成分抽出, max=強成分合成, phase_swap=inの振幅×in2の位相） |
| `morph` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | 融合位置（0=in そのまま、1=in2 / 完全ハイブリッド。アニメーションで変身を描く） |
| `fftSize` | enum | `"1024"` | 512 / 1024 / 2048 | × | STFT 窓長（小さいほど時間追従重視、大きいほど倍音解像度重視） |
| `phaseMix` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | 位相情報のブレンド寄り具合（0=in寄り、1=in2寄り） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音（in）と融合出力の混合比 |

```json
{
  "type": "spectral.morph",
  "in": "<in のノードID>",
  "in2": "<in2 のノードID>",
  "mode": "blend",
  "morph": {
    "from": 0.1,
    "to": 0.9,
    "start": 0.05,
    "end": 0.6,
    "ease": "inOutQuad"
  },
  "fftSize": "1024",
  "phaseMix": 0.5,
  "mix": 1
}
```

## `spectral.gate`

STFT 周波数ビン単位で強い倍音だけ抜き出す・逆にノイズ成分だけ抽出するスペクトルゲート（クリスタル分解・電脳グリッチ用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | スペクトルゲートを掛ける入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"gate"` | gate / invert / crystal | × | 処理モード（gate=主要倍音のみ残す, invert=強い倍音を抜いてノイズ成分だけ抽出, crystal=上位ピーク強調＋鋭い切抜き） |
| `threshold` | number (dB) | `-26` | -60〜-4 / 厳密 -80〜0 | ○ | フレーム最大ピークに対する相対閾値（上げるほど上位の鋭い倍音だけ残る） |
| `ratio` | number | `0.92` | 0〜1 / 厳密 0〜1 | ○ | 閾値外ビンの減衰深さ（1.0 で完全カット） |
| `fftSize` | enum | `"1024"` | 512 / 1024 / 2048 | × | 分析に使う FFT サイズ |
| `smooth` | number | `0.35` | 0〜0.95 / 厳密 0〜0.98 | × | 時間方向のマスク平滑化（大きいほど滑らか、0 で粒状電脳グリッチ） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と処理後の混合比 |

```json
{
  "type": "spectral.gate",
  "in": "<in のノードID>",
  "mode": "crystal",
  "threshold": -22,
  "ratio": 0.95,
  "fftSize": "1024",
  "smooth": 0.3,
  "mix": 1
}
```

## `spectral.resynth`

入力音を『正弦波倍音』と『生々しい擦れ・息・ノイズ残差』へ SMS 分離し、残差の質感を保ったまま倍音だけ音程／非調和変形する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | SMS 分離再合成する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `pitch` | number (st) | `0` | -12〜12 / 厳密 -24〜24 | ○ | 正弦波倍音だけのピッチシフト量（残差ノイズの息・ザラつきは原帯域のまま保たれる） |
| `inharmonic` | number | `0` | -0.35〜0.75 / 厳密 -0.5〜1 | ○ | 倍音列の非調和ストレッチ（上げると声や楽器が異形金属・クリスタル化する） |
| `tonalGain` | number (dB) | `0` | -36〜12 / 厳密 -96〜24 | × | 正弦波倍音成分の出力ゲイン |
| `residualGain` | number (dB) | `0` | -36〜12 / 厳密 -96〜24 | × | 非調和残差（息・擦れ・アタック粒子）の出力ゲイン |
| `residualTone` | number | `0` | -1〜1 / 厳密 -1〜1 | × | 残差成分の明るさティルト（負で重く、正で空気・ザラつきを強調） |
| `sensitivity` | number | `0.55` | 0.1〜0.95 / 厳密 0.05〜1 | × | 正弦波ピーク検出の感度（高いほど多くの成分を倍音側へ分離） |
| `fftSize` | enum | `"1024"` | 512 / 1024 / 2048 | × | SMS 分離に使う FFT サイズ |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音と再合成出力の混合比 |

```json
{
  "type": "spectral.resynth",
  "in": "<in のノードID>",
  "pitch": -7,
  "inharmonic": 0.18,
  "tonalGain": 0,
  "residualGain": 2,
  "residualTone": 0.2,
  "sensitivity": 0.6,
  "fftSize": "1024"
}
```

## `spectral.soothe`

耳に刺さる狭帯域共鳴ピーク・金属的な電子音リング・箱鳴りを STFT 局所基準で自動検出し滑らかに抑圧する動的共鳴サプレッサー（Soothe 系・loop: true 対応）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 共鳴ピークを滑らかに抑える入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `depth` | number (dB) | `6.5` | 0〜18 / 厳密 0〜24 | ○ | 突出した狭帯域共鳴に対する最大自動抑圧量 |
| `sharpness` | number | `3.6` | 1〜8 / 厳密 0.5〜12 | × | 共鳴検出の鋭さ（高いほど針のように狭い電子音・耳障りピークだけを精密カットし、太い胴鳴りは残す） |
| `focusLow` | number (Hz) | `750` | 120〜8000 / 厳密 60〜14000 | × | 動的共鳴監視帯域の下限周波数 |
| `focusHigh` | number (Hz) | `7800` | 600〜18000 / 厳密 300〜21000 | × | 動的共鳴監視帯域の上限周波数 |
| `smooth` | number | `0.45` | 0〜0.95 / 厳密 0〜0.98 | × | 時間方向の抑圧追従の滑らかさ（大きいほど自然で揺れにくい） |
| `mode` | enum | `"soft"` | soft / hard / delta | × | 抑圧モード（soft=自然な生々しさ維持, hard=強い金属リング・電子音徹底除去, delta=除去された共鳴成分のみ試聴出力） |
| `fftSize` | enum | `"1024"` | 512 / 1024 / 2048 | × | 分析 FFT サイズ（1024 が時間と周波数の最良バランス、2048 でより狭いリングを精密狙撃） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | ドライ／ウェット混合比 |

```json
{
  "type": "spectral.soothe",
  "in": "<in のノードID>",
  "depth": 7.5,
  "sharpness": 4,
  "focusLow": 650,
  "focusHigh": 7200,
  "smooth": 0.48,
  "mode": "soft",
  "fftSize": "1024",
  "mix": 1
}
```

## `spectral.warp`

Serum 2 / Ableton Spectral Resonator 流の STFT 周波数領域ワープ FX。和音スペクトル吸着・非線形周波数ストレッチ・スペクトルコム・ビン撹拌・ロボティクス位相平坦化・凍結・奇偶ステレオ分離の 7 モードで魔法・SF・クリスタル音色へ変貌させる

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 周波数領域でワープ処理する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"harmonic_quantize"` | harmonic_quantize / freq_stretch / spectral_comb / bin_scramble / robot_flatten / spectral_freeze / odd_even_split | × | スペクトルワープモード（harmonic_quantize=和音吸着, freq_stretch=非線形倍音ストレッチ, spectral_comb=金属スペクトルコム, bin_scramble=粒子ビン撹拌, robot_flatten=ロボ位相平坦化, spectral_freeze=スペクトル凍結, odd_even_split=奇偶ステレオ分離） |
| `amount` | number | `0.78` | 0〜1 / 厳密 0〜1 | ○ | ワープ変形強度（0=原スペクトル維持、1=最大変形） |
| `shift` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 周波数シフト／ストレッチ傾き／コム位相／凍結ポイント調整 |
| `rootFreq` | number (Hz) | `220` | 40〜2000 / 厳密 24〜4000 | × | harmonic_quantize / spectral_comb の基準周波数 |
| `chord` | enum | `"maj7"` | unison / fifth / major / minor / sus4 / maj7 / min9 / whole_tone | × | harmonic_quantize 時にエネルギーを集約する和音スケール |
| `wet` | number | `0.75` | 0〜1 / 厳密 0〜1 | ○ | ウェット比率 |
| `seed` | int | `0` | 0〜999999 | × | bin_scramble / 位相拡散用の乱数種 |

```json
{
  "type": "spectral.warp",
  "in": "<in のノードID>",
  "mode": "harmonic_quantize",
  "amount": 0.85,
  "shift": 0.12,
  "rootFreq": 261.63,
  "chord": "maj7",
  "wet": 0.72
}
```

## `spectral.graft`

移植先ボディ(in)の ERB マスキング閾値を予測し、実録フォーリー(donor)の元素材バレ帯域だけを選択脱骨しつつ生アタックと境界包絡を縫合移植する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 移植先の合成共鳴体・ボディ信号（disabled 時はここが素通しされる） |
| `donor` | 必須 | アタック・微細揺らぎを移植する実録フォーリー側信号 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `attackProtectMs` | number (ms) | `7` | 0〜30 / 厳密 0〜60 | × | オンセット直後に実録アタックを脱骨せず時間領域で保護する窓幅 |
| `attackMix` | number | `0.85` | 0〜1 / 厳密 0〜1 | × | 保護窓内での実録アタック保持率 |
| `deboneDepth` | number | `0.8` | 0〜1 / 厳密 0〜1 | × | マスキング閾値を超過して露出する donor 共鳴の選択的脱骨（白色化・除去）強度 |
| `maskMarginDb` | number (dB) | `3` | -12〜18 / 厳密 -24〜24 | × | 移植先 in の ERB マスキング閾値に対する露出判定マージン（低いほど厳しく脱骨） |
| `stitchStrength` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 過渡→持続移行窓（5〜40ms）で donor の微細 ERB 包絡揺らぎを in へ縫合する強さ |
| `residualMix` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 脱骨後の無色微細励振／残差のブレンド量 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "spectral.graft",
  "in": "<in のノードID>",
  "donor": "<donor のノードID>",
  "attackProtectMs": 7,
  "attackMix": 0.85,
  "deboneDepth": 0.8,
  "maskMarginDb": 3,
  "stitchStrength": 0.45,
  "residualMix": 0.35
}
```

## `spectral.texture`

24 バンド ERB 変調統計 DNA（尖度・帯域間相関・多スケール変調）で非固体・乱流テクスチャを合成、または入力キャリアへ統計転写する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 任意 | 任意のキャリア音声（未接続時は広帯域ノイズから生成、接続時は位相・音程を保持したまま変調統計のみ転写） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `preset` | enum | `"fire_crackle"` | fire_crackle / water_stream / mud_squelch / viscous_slime / dry_sand / wet_cloth / electric_arc / beast_throat / snow_crunch / boiling_magma / custom | × | ベースとなるテクスチャ統計 DNA（custom 時は dna 文字列を使用） |
| `morphPreset` | enum | `"none"` | none / fire_crackle / water_stream / mud_squelch / viscous_slime / dry_sand / wet_cloth / electric_arc / beast_throat / snow_crunch / boiling_magma | × | 時間遷移先のテクスチャ統計 DNA（none で単一 DNA） |
| `morph` | number | `0` | 0〜1 / 厳密 0〜1 | ○ | preset → morphPreset 間の非定常モーフィング量（tween / keys / mod 対応） |
| `intermittency` | number | `1` | 0.3〜2.5 / 厳密 0.2〜3 | ○ | 局所的な間欠性・パチパチ感（尖度）の倍率（動的変調可） |
| `crossCoupling` | number | `0.75` | 0〜1 / 厳密 0〜1 | × | 帯域間エンベロープ相関の強さ（低域のうねりと高域の爆ぜの連動度） |
| `modRate` | number | `1` | 0.25〜3 / 厳密 0.25〜4 | × | 変調時間スケールの速度倍率 |
| `carrierPreserve` | number | `0.3` | 0〜1 / 厳密 0〜1 | × | in 接続時に原音包絡をどれだけ残すか（0=統計完全転写、1=原音優先） |
| `dna` | string | `""` | 文字列 / 数式 | × | segraph analyze --texture で抽出したカスタム統計 DNA JSON（preset=custom 時に使用） |
| `iterations` | int | `5` | 1〜10 / 厳密 1〜12 | × | 統計射影の反復回数（多いほど統計精度が高い） |
| `seed` | int | `19` | 0〜999999 | × | テクスチャ生成乱数の種 |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | × | in 接続時のウェット混合比 |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "spectral.texture",
  "preset": "fire_crackle",
  "intermittency": 1.15,
  "crossCoupling": 0.75,
  "iterations": 5,
  "seed": 19
}
```

## `space.delay`

ステレオ／ピンポン／スラップバックディレイ。コイン・魔法チャイム・洞窟やまびこ・無線反射用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `time` | number (s) | `0.12` | 0.005〜1.5 / 厳密 0.001〜4 | × | 左（または共通）遅延時間 |
| `timeR` | number (s) | `0.16` | 0.005〜1.5 / 厳密 0.001〜4 | × | 右チャンネル遅延時間（ステレオ広がり用） |
| `feedback` | number | `0.35` | 0〜0.88 / 厳密 0〜0.95 | ○ | 帰還量（やまびこの回数） |
| `damp` | number | `0.35` | 0〜1 / 厳密 0〜0.99 | × | 反響ごとの高域吸収率 |
| `highpass` | number (Hz) | `180` | 20〜2000 / 厳密 20〜8000 | × | 反響ループの低域カット（こもり防止） |
| `pingPong` | bool | `false` | true / false | × | 左右を交互に跳ね返すピンポンディレイにする |
| `mix` | number | `0.3` | 0〜1 / 厳密 0〜1 | ○ | 乾音と反響音の混合比 |

```json
{
  "type": "space.delay",
  "in": "<in のノードID>",
  "time": 0.085,
  "timeR": 0.125,
  "feedback": 0.32,
  "damp": 0.3,
  "pingPong": true,
  "mix": 0.28
}
```

## `space.multitap`

等間隔・加速・減速・黄金比・左右ピンポン・初期密集の最大 16 タップで峡谷エコーや SF 残像を描くマルチタップディレイ

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | マルチタップエコーを掛ける入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `taps` | int | `6` | 2〜12 / 厳密 2〜16 | × | 生成するエコーのタップ数 |
| `pattern` | enum | `"golden"` | even / accel / decel / golden / pingpong / cluster | × | タップ時間配置（even=等間隔, accel=加速収束, decel=減速拡散, golden=黄金比拡散, pingpong=左右交互, cluster=初期密集） |
| `span` | number (s) | `0.45` | 0.04〜3 / 厳密 0.01〜8 | × | 最終タップまでの総時間幅 |
| `decay` | number | `0.72` | 0.1〜0.95 / 厳密 0.05〜0.99 | × | タップごとの音量保持率 |
| `feedback` | number | `0.22` | 0〜0.85 / 厳密 0〜0.92 | × | 最終タップから入力へ戻す帰還量 |
| `damp` | number | `0.35` | 0〜0.95 / 厳密 0〜0.99 | × | 後半タップほど高域を丸めるダンピング |
| `spread` | number | `0.85` | 0〜1 / 厳密 0〜1 | × | タップごとの左右ステレオ配置幅 |
| `mix` | number | `0.42` | 0〜1 / 厳密 0〜1 | ○ | 原音とマルチタップ出力の混合比 |

```json
{
  "type": "space.multitap",
  "in": "<in のノードID>",
  "taps": 7,
  "pattern": "golden",
  "span": 0.52,
  "decay": 0.74,
  "feedback": 0.25,
  "damp": 0.35,
  "spread": 0.85,
  "mix": 0.45
}
```

## `space.early`

鏡像法（Image-Source Method）で 3D 部屋の 1〜2 次初期反射を精密計算し、残響で濁らせずに実在の空間距離感を与える

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 初期反射を付与する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `room` | enum | `"chamber"` | booth / corridor / chamber / hall / cockpit / cave | × | 空間の幾何形状（booth=録音ブース, corridor=廊下, chamber=石室/部屋, hall=大ホール, cockpit=操縦席/小箱, cave=洞窟）（別名: `preset`） |
| `size` | number | `1` | 0.3〜3 / 厳密 0.2〜8 | × | 部屋寸法の倍率（小さいほどタイトな箱鳴り、大きいほど広い反射間隔） |
| `absorption` | number | `0.35` | 0.05〜0.95 / 厳密 0.02〜0.98 | × | 壁材の吸音率（低いほど硬い石/金属の鮮明な反射、高いほど柔らかい布/木） |
| `distance` | number | `0.4` | 0.05〜1 / 厳密 0.02〜1 | × | 音源と聴取者の距離感（大きいほど反射が濃く奥へ引く） |
| `stereoWidth` | number | `0.8` | 0〜1 / 厳密 0〜1 | × | 鏡像反射のステレオ方位広がり |
| `mix` | number | `0.48` | 0〜1 / 厳密 0〜1 | ○ | 直接音と初期反射の混合比 |

```json
{
  "type": "space.early",
  "in": "<in のノードID>",
  "room": "corridor",
  "size": 1,
  "absorption": 0.28,
  "distance": 0.5,
  "stereoWidth": 0.85,
  "mix": 0.5
}
```

## `space.room`

壁材別吸音・3D 鏡像初期反射・平行壁フラッター・距離減衰（直接音/残響比）を再現する物理建築ルームシミュレータ（loop: true 対応）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 建築ルーム空間へ配置する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"wood_hall"` | concrete / wood_hall / tiled_bath / cathedral_stone / cavern / metal_hangar / small_booth | × | 建築壁材（concrete=コンクリート, wood_hall=木造ホール, tiled_bath=タイル浴室/地下道, cathedral_stone=石造大聖堂, cavern=岩窟, metal_hangar=金属格納庫, small_booth=小部屋）（別名: `preset`, `room`） |
| `size` | number | `1` | 0.25〜4 / 厳密 0.15〜6 | × | 部屋寸法の物理スケール（初期反射到達時間と残響 RT60 が連動変化） |
| `distance` | number (m) | `2.6` | 0.3〜25 / 厳密 0.2〜60 | × | 音源から聴取者までの距離（遠いほど直接音が減衰＋空気吸収され、室内反射が際立つ） |
| `damping` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 壁面・家具による高域吸音率（高いほど暗く落ち着いた室内音響） |
| `flutter` | number | `0.38` | 0〜1 / 厳密 0〜1.5 | × | 平行壁間の微細フラッター反射（コンクリート・タイル・格納庫のリアルな硬質感） |
| `width` | number | `0.85` | 0〜1 / 厳密 0〜1 | × | 初期反射と拡散残響のステレオ広がり |
| `mix` | number | `0.45` | 0〜1 / 厳密 0〜1 | ○ | ルーム空間の適用量（0=完全ドライ, 1=物理距離バランス完全適用） |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |

```json
{
  "type": "space.room",
  "in": "<in のノードID>",
  "material": "concrete",
  "size": 1.15,
  "distance": 3.2,
  "damping": 0.35,
  "flutter": 0.58,
  "width": 0.86,
  "mix": 0.48,
  "seed": 13
}
```

## `space.plate`

鋼板プレート・金箔プレート・スプリングタンク・80s ゲート残響を高密度分散オールパスと Hadamard FDN で再現するスタジオ空間ノード（loop: true 自動シームレス）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力信号 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"steel_plate"` | steel_plate / gold_foil / spring_tank / gated_80s | × | プレート／タンク種類（steel_plate=EMT鋼板の艶と抜け, gold_foil=濃密ウォーム金箔, spring_tank=分散チャープのバネ残響, gated_80s=爆発的ゲートプレート）（別名: `preset`） |
| `decay` | number (s) | `1.4` | 0.12〜6 / 厳密 0.05〜12 | × | 残響時間 RT60（gated_80s ではゲート保持長の目安） |
| `damp` | number | `0.42` | 0〜0.95 / 厳密 0〜0.99 | × | 高域ダンピング（高いほど温かく暗い余韻） |
| `predelay` | number (s) | `0.012` | 0〜0.12 / 厳密 0〜0.25 | × | プリディレイ（原音のアタックを前に残す初動遅延） |
| `dispersion` | number | `0.72` | 0.1〜1 / 厳密 0〜1 | × | 初期拡散・分散オールパスの密度（spring_tank ではバネ特有のビヨヨン感） |
| `lowCut` | number (Hz) | `160` | 40〜800 / 厳密 20〜2000 | × | ウェット送り前のローカット周波数（低域の濁りを抑えて前に抜く） |
| `width` | number | `0.88` | 0〜1 / 厳密 0〜1 | × | プレート残響のステレオ広がり |
| `mix` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | ウェット混合比 |
| `seed` | int | `19` | 0〜999999 | × | 乱数シード（微小遅延揺らぎ用） |

```json
{
  "type": "space.plate",
  "in": "<入力ノード>",
  "model": "steel_plate",
  "decay": 1.25,
  "damp": 0.38,
  "predelay": 0.01,
  "mix": 0.38
}
```

## `space.radiation`

物体の姿勢・回転に応じ、振動成分（モノポール／双極子／四重極子／高域ビーミング）ごとに方向別放射・表裏位相反転・微細到来差を付与する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 放射パターンを適用する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `yaw` | number (deg) | `0` | -360〜360 / 厳密 -3600〜3600 | ○ | 物体の水平向き角（0=正面、90=側面ヌル、180=裏面反転。mod.motion の yaw 等と接続可） |
| `pitch` | number (deg) | `0` | -180〜180 / 厳密 -1800〜1800 | ○ | 物体の仰角（四重極子の明滅パターンに影響） |
| `spinRate` | number (Hz) | `0` | 0〜24 / 厳密 0〜30 | ○ | 自動連続回転速度（loop: true かつ定数時は 1 周期で整数回転へ自動スナップ） |
| `bodySize` | number (m) | `0.45` | 0.05〜2.5 / 厳密 0.02〜3 | × | 放射体の代表寸法（monoSafeHz 以上の帯域に左右微細到達時間差を付与） |
| `monopoleMix` | number | `0.9` | 0〜1 / 厳密 0〜1 | × | 低域モノポール（全方向膨張・筐体呼吸）の寄与 |
| `dipoleMix` | number | `0.85` | 0〜1 / 厳密 0〜1 | × | 板の表裏双極子放射（側面ヌル＋裏面での符号反転）の強さ |
| `quadrupoleMix` | number | `0.6` | 0〜1 / 厳密 0〜1 | × | 曲げ振動の四重極子（4 葉の音色明滅）の強さ |
| `beaming` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 高域の正面指向性（鋭いほど正面以外で高域が落ちる） |
| `edgeLeak` | number | `0.22` | 0.05〜0.5 / 厳密 0.05〜0.6 | × | 双極子ヌル点（90°）で回り込む直交縁回折のフロア量（クリック・過度のクロスオーバーノッチを防止） |
| `monoSafeHz` | number (Hz) | `140` | 40〜300 / 厳密 30〜500 | × | この周波数未満の低域は位相反転・左右 ITD 遅延から除外しモノラル互換を保護する |
| `width` | number | `0.7` | 0〜1 / 厳密 0〜1 | × | 放射体サイズ由来の左右ステレオ位相差・レベル差の広がり |
| `gain` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "space.radiation",
  "in": "<in のノードID>",
  "spinRate": 4,
  "bodySize": 0.45,
  "dipoleMix": 0.85,
  "quadrupoleMix": 0.6,
  "beaming": 0.65,
  "monoSafeHz": 140
}
```

## `space.reverb`

決定的ステレオ FDN リバーブ。短い部屋の馴染みから洞窟の残響まで空間の広がりを加える

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `decay` | number (s) | `0.6` | 0.05〜6 / 厳密 0.02〜15 | × | 残響時間（RT60 相当） |
| `size` | number | `0.4` | 0.1〜1 / 厳密 0.05〜1 | × | 空間の大きさ |
| `damp` | number | `0.5` | 0〜1 / 厳密 0〜1 | × | 高域の吸収率（大きいほど暗い） |
| `preDelay` | number (s) | `0.005` | 0〜0.08 / 厳密 0〜0.25 | × | 残響開始までの遅延 |
| `mix` | number | `0.25` | 0〜1 / 厳密 0〜1 | ○ | 残響の混合比 |
| `seed` | int | `0` | 0〜999999 | × | 遅延長の微小ばらつき |

```json
{
  "type": "space.reverb",
  "in": "<in のノードID>",
  "decay": 0.35,
  "size": 0.3,
  "damp": 0.45,
  "mix": 0.18
}
```

## `space.shimmer`

帰還ループ内にオクターブ／5 度ピッチシフターと拡散モジュレーションを内蔵した天界魔法・ワープ・深淵ホラー向けシマーリバーブ

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | シマー残響を掛ける入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `decay` | number (s) | `2.2` | 0.2〜12 / 厳密 0.05〜30 | × | 残響の減衰時間（RT60 目安） |
| `pitch` | number (st) | `12` | -12〜24 / 厳密 -24〜24 | × | 帰還シマーのピッチシフト量（+12=天界オクターブ、+7=神秘5度、-12=深淵ダーク） |
| `shimmer` | number | `0.55` | 0〜1 / 厳密 0〜1 | ○ | ピッチシフト帰還の割合（上げるほど上昇／下降の倍音雲が膨らむ） |
| `size` | number | `0.72` | 0.2〜1 / 厳密 0.1〜1 | × | 残響空間のサイズ感 |
| `damp` | number | `0.3` | 0〜0.95 / 厳密 0〜0.99 | × | 高域ダンピング（高いほど温かく、低いほど煌びやか） |
| `modDepth` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 残響拡散モジュレーションの揺らぎ量 |
| `mix` | number | `0.45` | 0〜1 / 厳密 0〜1 | ○ | 原音とシマー残響の混合比 |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種（拡散ディレイ長とモジュレーション位相の決定性シード） |

```json
{
  "type": "space.shimmer",
  "in": "<in のノードID>",
  "decay": 2.4,
  "pitch": 12,
  "shimmer": 0.6,
  "size": 0.75,
  "damp": 0.28,
  "mix": 0.48,
  "seed": 7
}
```

## `space.convolve`

決定的 FFT 畳み込みノード。内蔵プロシージャル IR 7 種（木部屋・洞窟・金属ダクト・ホール・スプリング・小型スピーカー・屋外反射）または外部 WAV/ノード IR で実在感のある空間・ボディ鳴りを与える

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |
| `ir` | 任意 | 任意の畳み込みインパルス応答（audio.load の WAV IR や phys.modal 等。省略時は preset を使用） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `preset` | enum | `"wood_room"` | wood_room / stone_cave / metal_duct / large_hall / spring / speaker_small / outdoor_slap | × | 内蔵プロシージャル IR の種類（ir 未接続時に使用）（別名: `room`, `material`） |
| `length` | number (s) | `0.45` | 0.03〜2.5 / 厳密 0.01〜3 | × | IR の長さ（最大 3.0 秒） |
| `preDelay` | number (s) | `0.004` | 0〜0.1 / 厳密 0〜0.3 | × | 畳み込み残響の開始遅延 |
| `damp` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 高域の吸収（高いほど暗く落ち着いた空間） |
| `stereo` | number | `0.75` | 0〜1 / 厳密 0〜1 | × | IR のステレオ非相関度（広がり） |
| `mix` | number | `0.32` | 0〜1 / 厳密 0〜1 | ○ | 原音と畳み込み音の混合比 |
| `seed` | int | `0` | 0〜999999 | × | 初期反射パターンの種 |

```json
{
  "type": "space.convolve",
  "in": "<in のノードID>",
  "preset": "stone_cave",
  "length": 0.85,
  "preDelay": 0.012,
  "damp": 0.4,
  "stereo": 0.8,
  "mix": 0.35,
  "seed": 7
}
```

## `space.doppler`

音源が目の前を通過する物理ドップラーノード。伝播遅延ピッチ変化・距離減衰・空気高域吸収・左右パンを 1 ノードで同期させ、矢・魔法弾・斬撃・飛翔体の迫力を出す

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 通過させる音源 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `motion` | enum | `"leftToRight"` | leftToRight / rightToLeft / approach / recede / custom | × | 移動軌道（custom のときは pos パラメータのアニメーションで自在に制御） |
| `pos` | number | `0` | -1〜1 / 厳密 -2〜2 | ○ | custom 時の現在位置（-1 左遠方 → 0 目の前最接近 → +1 右遠方） |
| `span` | number (m) | `26` | 2〜120 / 厳密 0.5〜300 | × | 片側の移動距離（大きいほど高速通過になりドップラーピッチ変化が強い） |
| `minDist` | number (m) | `3` | 0.5〜20 / 厳密 0.2〜60 | × | 最接近距離（小さいほど通過瞬間のピッチ急落と音量ピークが鋭い） |
| `rolloff` | number | `0.75` | 0〜2 / 厳密 0〜3 | × | 距離による音量減衰の強さ（0 で一定、1 で物理逆距離減衰） |
| `airAbsorb` | number | `0.55` | 0〜1 / 厳密 0〜1 | × | 遠方での空気高域吸収の強さ（近いほど鮮明・遠いほどこもる） |
| `panWidth` | number | `0.85` | 0〜1 / 厳密 0〜1 | × | 左右ステレオパン移動の広さ |
| `speedOfSound` | number | `343` | 100〜1000 / 厳密 60〜2000 | × | 音速（小さい値にするほど誇張された映画的ドップラーになる） |

```json
{
  "type": "space.doppler",
  "in": "<in のノードID>",
  "motion": "leftToRight",
  "span": 32,
  "minDist": 2.6,
  "rolloff": 0.7,
  "airAbsorb": 0.6,
  "panWidth": 0.85
}
```

## `space.binaural`

方位角・仰角・距離を動的制御し、ITD 両耳時間差・頭部影ローパス・耳介ピンナフィルタで 3D 立体定位する（背後・頭上・耳元の囁き用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 3D 定位させる入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `azimuth` | number (deg) | `0` | -180〜180 / 厳密 -720〜720 | ○ | 水平方位角（0=正面, -90=左, +90=右, ±180=背後。アニメーションで旋回・回り込みを描ける） |
| `elevation` | number (deg) | `0` | -90〜90 / 厳密 -90〜90 | ○ | 垂直仰角（0=耳の高さ, +90=真上, -90=真下） |
| `distance` | number (m) | `1.5` | 0.3〜25 / 厳密 0.2〜80 | ○ | 聴取者からの距離（近いほど近接感・ITD/ILD 差が濃く、遠いほど減衰＆空気吸収） |
| `itdStrength` | number | `0.72` | 0〜1 / 厳密 0〜1.5 | × | 両耳時間差（ITD）の強さ（下げるとモノラル互換性がさらに高まる） |
| `rearDamp` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 背後（±90〜180°）に回り込んだときの高域遮蔽の強さ |

```json
{
  "type": "space.binaural",
  "in": "<in のノードID>",
  "azimuth": {
    "from": -135,
    "to": 110,
    "start": 0,
    "end": 0.8,
    "ease": "inOutQuad"
  },
  "elevation": {
    "keys": [
      [
        0,
        -10
      ],
      [
        0.4,
        55
      ],
      [
        0.8,
        0
      ]
    ]
  },
  "distance": {
    "keys": [
      [
        0,
        6
      ],
      [
        0.4,
        0.9
      ],
      [
        0.8,
        4.5
      ]
    ]
  },
  "itdStrength": 0.75,
  "rearDamp": 0.65
}
```

## `space.occlusion`

壁越し・扉越し・水中・ヘルメット内・遠方の物理的遮蔽＆こもりを再現する（amount アニメーションで潜る・扉が開く変化を表現）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 遮蔽処理する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `material` | enum | `"underwater"` | wall / door / underwater / helmet / distant | × | 遮蔽環境（wall=厚い壁越し, door=木扉越し, underwater=水中, helmet=宇宙服/兜内, distant=遠方空気吸収）（別名: `preset`） |
| `amount` | number | `0.75` | 0〜1 / 厳密 0〜1 | ○ | 遮蔽の強さ（0=素通し、1=完全遮蔽。アニメーションで水中突入や扉開閉を滑らかに表現） |
| `resonance` | number | `0.55` | 0〜1 / 厳密 0〜1.5 | × | 壁・水面・ヘルメット内部の共鳴強調の強さ |
| `dryLeak` | number | `0.02` | 0〜0.5 / 厳密 0〜1 | × | 隙間からわずかに漏れる高域原音の比率（スマホ再生でも輪郭を残す） |

```json
{
  "type": "space.occlusion",
  "in": "<in のノードID>",
  "material": "underwater",
  "amount": {
    "from": 0.05,
    "to": 0.95,
    "start": 0.08,
    "end": 0.55,
    "ease": "outQuad"
  },
  "resonance": 0.65,
  "dryLeak": 0.03
}
```

## `space.outdoor`

地面 1 次反射・距離と湿度による空気高域吸収・林／街壁／峡谷の遠景スラップ反射で、室内リバーブでは出ない屋外の開放空間を再現する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 屋外空間へ配置する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `terrain` | enum | `"open_field"` | open_field / forest / street / canyon / courtyard / snowfield | × | 屋外地形（open_field=草原/広場, forest=森/林, street=街路, canyon=峡谷, courtyard=中庭, snowfield=雪原）（別名: `preset`） |
| `distance` | number (m) | `4` | 0.5〜120 / 厳密 0.2〜300 | ○ | 音源からマイクまでの距離（遠いほど空気高域吸収と遠景反射比率が増す） |
| `height` | number (m) | `1.2` | 0.1〜5 / 厳密 0.05〜15 | × | 音源／収音点の地上高（地面反射の遅延時間と干渉帯域を決める） |
| `humidity` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 大気湿度（乾燥ほど高域が遠くまで落ちやすく、湿潤ほど中広域が伸びる） |
| `reflection` | number | `0.65` | 0〜1.5 / 厳密 0〜2 | × | 林・街壁・崖からの遠景開放スラップ反射の強さ |
| `mix` | number | `0.85` | 0〜1 / 厳密 0〜1 | ○ | 原音と屋外伝播出力の混合比 |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種（地形反射タップ配置の決定性シード） |

```json
{
  "type": "space.outdoor",
  "in": "<in のノードID>",
  "terrain": "forest",
  "distance": 6.5,
  "height": 1.4,
  "humidity": 0.5,
  "reflection": 0.75,
  "mix": 0.88,
  "seed": 11
}
```

## `space.panner`

周回・通過・接近・ジグザグ・弧・カスタム座標の 2D 軌道に沿って ITD（両耳時間差）・頭部影 LPF・距離減衰・空気吸収を連動移動させる空間パンナー（loop: true 対応）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 空間軌道上を移動させる入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `trajectory` | enum | `"orbit"` | orbit / flyby / approach / zigzag / arc / custom | × | 移動軌道（orbit=周囲旋回, flyby=左→右高速通過, approach=遠方から接近, zigzag=蛇行接近, arc=前方弧描き, custom=x/y 自由アニメ） |
| `speed` | number | `1` | 0.1〜6 / 厳密 0.05〜16 | × | 軌道速度（loop: true の orbit / zigzag では自動的に整数周回へ同期） |
| `radius` | number (m) | `2.4` | 0.4〜25 / 厳密 0.2〜80 | × | 軌道の基準半径・距離スケール |
| `x` | number | `0` | -3〜3 / 厳密 -10〜10 | ○ | custom 軌道時の正規化 X 座標（-左 / +右） |
| `y` | number | `1` | -3〜3 / 厳密 -10〜10 | ○ | custom 軌道時の正規化 Y 座標（+前方 / -背後） |
| `itd` | number | `0.72` | 0〜1 / 厳密 0〜1 | × | 両耳時間差（ITD）＆頭部影の強さ（下げるとモノラル耐性を保ちつつ滑らかに定位） |
| `airAbsorb` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 遠距離・背後通過時の高域空気吸収の強さ |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | ドライ／ウェット混合比 |

```json
{
  "type": "space.panner",
  "in": "<in のノードID>",
  "trajectory": "orbit",
  "speed": 1,
  "radius": 2.2,
  "itd": 0.65,
  "airAbsorb": 0.6,
  "mix": 1
}
```

## `space.canopy`

近景ドライ音の輪郭を一切濁らせずに、周囲 20〜120m 先で広がり続ける遠景拡散環境反響キャノピー（市街雨・深森・渓谷・大海・遺跡・大洞窟）を重ねる

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 遠景環境反響を背後に重ねる入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `environment` | enum | `"rain_city"` | rain_city / deep_forest / mountain_valley / open_sea / stone_ruins / cavern_vast | × | 遠景環境（rain_city=雨の市街, deep_forest=深い森, mountain_valley=山岳渓谷, open_sea=大海原, stone_ruins=石造遺跡, cavern_vast=巨大洞窟）（別名: `preset`） |
| `distance` | number (m) | `35` | 5〜180 / 厳密 2〜300 | × | 遠景反響帯までの仮想距離（遠いほど初期遅延が伸び、空気吸収で丸い奥行きになる） |
| `decay` | number (s) | `1.15` | 0.2〜4 / 厳密 0.1〜8 | × | 遠景反響の減衰時間 |
| `diffusion` | number | `0.8` | 0.2〜1 / 厳密 0.1〜1 | × | 反響の拡散度（高いほど個別のエコーを感じさせない滑らかな遠景の壁になる） |
| `width` | number | `0.85` | 0〜1 / 厳密 0〜1 | × | 遠景キャノピーのステレオ広がり |
| `wet` | number | `0.42` | 0〜1 / 厳密 0〜1.5 | ○ | 近景ドライ音へ重ねる遠景反響キャノピーの音量比率 |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種 |

```json
{
  "type": "space.canopy",
  "in": "<in のノードID>",
  "environment": "rain_city",
  "distance": 42,
  "decay": 1.25,
  "diffusion": 0.85,
  "width": 0.88,
  "wet": 0.45,
  "seed": 19
}
```

## `space.mic`

ガンマイク・コンデンサー・ダイナミック・リボン・コンタクト・フィールド収音の距離・軸外減衰・近接効果・プリアンプ質感・空気感を再現する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | マイク収音を通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `model` | enum | `"shotgun"` | shotgun / condenser / dynamic / ribbon / contact / field | × | マイク種別（shotgun=屋外フォーリー用ガンマイク, condenser=精密スタジオ, dynamic=肉厚パンチ, ribbon=温かい高域丸み, contact=密着振動ピックアップ, field=屋外ステレオ収音）（別名: `preset`） |
| `distance` | number (m) | `0.75` | 0.05〜10 / 厳密 0.03〜30 | ○ | 音源とマイクの距離（近いほど近接低域ブースト、遠いほど空気吸収＆地面反射が増す） |
| `offAxis` | number | `0.18` | 0〜1 / 厳密 0〜1 | ○ | マイク軸からのズレ角度（0=正面、上げるほど指向性による自然な高域丸みが出る） |
| `proximity` | number | `0.55` | 0〜1 / 厳密 0〜1.5 | × | 近接効果（近距離収音時の胸に響く低域の厚み）の強さ |
| `preamp` | number | `0.35` | 0〜1 / 厳密 0〜1.5 | × | マイクプリアンプの微細トランス飽和＆過渡丸み（デジタル無菌感を消す） |
| `roomTone` | number | `0.18` | 0〜1 / 厳密 0〜1 | × | ごく自然な収録現場の空気感フロア（静寂にリアリティを与える） |
| `seed` | int | `0` | 0〜999999 | × | 乱数の種（空気感フロア用） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とマイク収音出力の混合比 |

```json
{
  "type": "space.mic",
  "in": "<in のノードID>",
  "model": "shotgun",
  "distance": 0.85,
  "offAxis": 0.2,
  "proximity": 0.5,
  "preamp": 0.38,
  "roomTone": 0.15,
  "seed": 5
}
```

## `space.hyper`

Serum 定番の Hyper（最大 7 声マイクロユニゾン・コーラス）＋ Dimension（モノ合算時にコム干渉しない 4 タップ立体ステレオ拡張）を 1 ノードでかける空間厚みエフェクト

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 広がりと厚みを加える入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `voices` | int | `4` | 1〜7 / 厳密 1〜7 | × | Hyper ユニゾン・コーラスのボイス数 |
| `hyperRate` | number (Hz) | `0.75` | 0.05〜6 / 厳密 0.02〜16 | × | Hyper のピッチ揺らぎ速度（loop=true 時は自動整数周期同期） |
| `hyperDetune` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | Hyper のデチューン深さ（大きいほど分厚くうねる） |
| `hyperMix` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | Hyper ステージのウェット比率 |
| `retrigger` | bool | `false` | true / false | × | true で全ボイスの LFO 位相を揃え、false で均等分散して滑らかに揺らす |
| `dimSize` | number | `0.38` | 0〜1 / 厳密 0〜1 | × | Dimension Expander の疑似空間サイズ（4〜24ms の 4 タップ広がり） |
| `dimMix` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | Dimension Expander のステレオ拡張量（モノ合算時は逆相相殺され位相濁りゼロ） |

```json
{
  "type": "space.hyper",
  "in": "<in のノードID>",
  "voices": 5,
  "hyperRate": 0.85,
  "hyperDetune": 0.38,
  "hyperMix": 0.35,
  "dimSize": 0.42,
  "dimMix": 0.38
}
```

## `space.diffuser`

Valhalla Supermassive / Serum 2 流の 8 段オールパス拡散＋フィードバック内ピッチシフト空間 FX。短尺で SF 金属スミア・プラズマ残像、長尺＋ピッチシフトで壮大なシマー／異次元ドローンを作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 拡散・シマー空間を通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"shimmer"` | shimmer / plasma_smear / warp_cloud / abyss_drop / crystal_mist | × | 拡散キャラクター（shimmer=高域シマー, plasma_smear=SF 金属残像, warp_cloud=渦巻雲, abyss_drop=深淵オクターブ下降, crystal_mist=高密度結晶霧）（別名: `preset`） |
| `size` | number | `0.42` | 0.04〜1 / 厳密 0.02〜1.5 | ○ | 拡散空間のサイズ（短いほど金属スミア・長いほど壮大な雲） |
| `density` | number | `0.72` | 0.1〜0.95 / 厳密 0〜0.96 | ○ | 8 段オールパスの拡散密度 |
| `feedback` | number | `0.58` | 0〜0.9 / 厳密 0〜0.94 | ○ | 空間フィードバック残響量 |
| `pitchShift` | number (st) | `12` | -24〜24 / 厳密 -24〜24 | ○ | フィードバックループ内のピッチシフト量（+12=オクターブシマー, -12=深淵ドロップ, 0=純粋拡散） |
| `pitchMix` | number | `0.48` | 0〜1 / 厳密 0〜1 | ○ | フィードバック内のピッチシフト成分比率 |
| `modRate` | number (Hz) | `0.65` | 0.05〜8 / 厳密 0.02〜16 | × | 拡散遅延のモジュレーション速度（loop=true 時は自動整数周期同期） |
| `modDepth` | number | `0.35` | 0〜1 / 厳密 0〜1 | ○ | 拡散モジュレーションの揺らぎ深さ |
| `damp` | number (Hz) | `6800` | 600〜16000 / 厳密 300〜20000 | ○ | フィードバック内の高域ダンピング周波数 |
| `wet` | number | `0.45` | 0〜1 / 厳密 0〜1 | ○ | ウェット比率 |

```json
{
  "type": "space.diffuser",
  "in": "<in のノードID>",
  "mode": "shimmer",
  "size": 0.45,
  "density": 0.75,
  "feedback": 0.62,
  "pitchShift": 12,
  "pitchMix": 0.52,
  "damp": 7200,
  "wet": 0.42
}
```

## `space.graindelay`

Output Portal / Soundtoys Crystallizer 流のフィードバック・グラニュラーディレイ FX。入力を微小グレインへ刻みながらピッチシフト・逆再生・スプレイ拡散し、フィードバックで結晶スパイラル残響や異次元エコーを作る

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | グラニュラーディレイを通す入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `delayTime` | number (s) | `0.16` | 0.02〜1.2 / 厳密 0.01〜2 | ○ | 基準ディレイタイム |
| `grainSize` | number (s) | `0.065` | 0.012〜0.35 / 厳密 0.008〜0.5 | × | 1 粒あたりのグレイン長 |
| `density` | number (Hz) | `18` | 3〜48 / 厳密 2〜80 | × | 1 秒あたりのグレイン発生密度（loop=true 時は自動整数周期同期） |
| `pitchShift` | number (st) | `12` | -24〜24 / 厳密 -24〜24 | ○ | グレイン再生ピッチシフト量（+12=オクターブ結晶上昇, +7=5 度ハーモニー, -12=深淵オクターブ下降） |
| `reverseProb` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 逆再生（リバース）グレインの出現確率 |
| `spray` | number | `0.25` | 0〜1 / 厳密 0〜1 | × | 読み出しディレイ位置のランダム拡散（スプレイ）量 |
| `feedback` | number | `0.48` | 0〜0.88 / 厳密 0〜0.92 | ○ | フィードバック量（ピッチシフトと組み合わせるとスパイラル上昇／下降残響になる） |
| `damp` | number (Hz) | `7500` | 600〜16000 / 厳密 300〜20000 | ○ | フィードバック内の高域ダンピング周波数 |
| `stereo` | number | `0.72` | 0〜1 / 厳密 0〜1 | × | グレインごとのステレオ定位広がり |
| `wet` | number | `0.48` | 0〜1 / 厳密 0〜1 | ○ | ウェット比率 |
| `seed` | int | `0` | 0〜999999 | × | グレイン配置・逆再生・定位の乱数種 |

```json
{
  "type": "space.graindelay",
  "in": "<in のノードID>",
  "delayTime": 0.14,
  "grainSize": 0.068,
  "density": 20,
  "pitchShift": 12,
  "reverseProb": 0.4,
  "spray": 0.22,
  "feedback": 0.52,
  "damp": 7800,
  "stereo": 0.78,
  "wet": 0.48
}
```

## `space.width`

ステレオ幅調整・低域モノラル化クロスオーバー・ハース広がり・パン。MonoLoss を抑えつつ立体感を両立する

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `width` | number | `1` | 0〜2 / 厳密 0〜3 | ○ | ステレオ幅（0=モノラル, 1=原音, >1=ワイド） |
| `monoBelow` | number (Hz) | `140` | 0〜600 / 厳密 0〜2000 | × | この周波数未満の低域を強制モノラル化（0 で無効） |
| `haasMs` | number (ms) | `0` | 0〜18 / 厳密 0〜30 | × | 右チャンネル微小遅延による広がり（掛けすぎると MonoLoss 増） |
| `pan` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 最終パン位置（-1 左〜1 右） |

```json
{
  "type": "space.width",
  "in": "<in のノードID>",
  "width": 1.35,
  "monoBelow": 160,
  "haasMs": 4,
  "pan": 0
}
```

## `dyn.transient`

トランジェントシェイパー（アタックのキレとサステインの余韻を独立に増減）。爆発・斬撃・打撃の輪郭出し用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `attack` | number (dB) | `6` | -12〜18 / 厳密 -24〜24 | × | アタック（立ち上がり瞬間）の増減 |
| `sustain` | number (dB) | `0` | -18〜12 / 厳密 -24〜24 | × | サステイン（余韻・胴鳴り）の増減 |
| `speed` | enum | `"medium"` | fast / medium / slow | × | 検出エンベロープの反応速度 |

```json
{
  "type": "dyn.transient",
  "in": "<in のノードID>",
  "attack": 8,
  "sustain": -3,
  "speed": "fast"
}
```

## `dyn.sculpt`

4 次 LR4 クロスオーバーで Low / Mid / High に分割し、帯域ごとにアタックのキレとサステイン余韻を独立彫刻する 3 帯域トランジェントシェイパー

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 帯域別トランジェントを彫刻する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `lowCross` | number (Hz) | `240` | 80〜800 / 厳密 40〜1500 | × | Low / Mid のクロスオーバー周波数 |
| `highCross` | number (Hz) | `3200` | 1000〜9000 / 厳密 600〜14000 | × | Mid / High のクロスオーバー周波数 |
| `lowAttack` | number (dB) | `0` | -12〜12 / 厳密 -18〜18 | × | 低域アタックの強調・抑制（足音や爆発の腹打ち衝撃） |
| `midAttack` | number (dB) | `4` | -12〜12 / 厳密 -18〜18 | × | 中域アタックの強調・抑制（砂利のザリッ噛み込み・木折れの芯） |
| `highAttack` | number (dB) | `2` | -12〜12 / 厳密 -18〜18 | × | 高域アタックの強調・抑制（雨の跳ね返り粒・破片エッジ） |
| `lowSustain` | number (dB) | `0` | -12〜12 / 厳密 -18〜18 | × | 低域サステイン（轟き・胴鳴り）の増減 |
| `midSustain` | number (dB) | `0` | -12〜12 / 厳密 -18〜18 | × | 中域サステイン（擦れ・余韻）の増減 |
| `highSustain` | number (dB) | `-2` | -12〜12 / 厳密 -18〜18 | × | 高域サステイン（ヒス・高域尾）の増減 |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音との混合比 |

```json
{
  "type": "dyn.sculpt",
  "in": "<in のノードID>",
  "lowCross": 240,
  "highCross": 3200,
  "lowAttack": 2,
  "midAttack": 5.5,
  "highAttack": 1.5,
  "lowSustain": -1.5,
  "midSustain": 0,
  "highSustain": -3.5,
  "mix": 1
}
```

## `dyn.compress`

ステレオリンク・コンプレッサー（サイドチェイン対応）。爆発の一体感付与・無線音圧揃え・残響ダッキング用

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 圧縮する入力音声 |
| `sidechain` | 任意 | 外部トリガー信号（接続時はこの音量に応じてダッキング圧縮する） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `threshold` | number (dB) | `-16` | -48〜0 / 厳密 -72〜0 | × | 圧縮が始まるしきい値 |
| `ratio` | number | `4` | 1〜20 / 厳密 1〜40 | × | 圧縮比（4 で 4:1） |
| `attack` | number (s) | `0.005` | 0.0005〜0.2 / 厳密 0.0002〜1 | × | 圧縮のアタック時間（長めで頭を残す） |
| `release` | number (s) | `0.08` | 0.01〜1 / 厳密 0.005〜3 | × | 圧縮のリカバリ時間 |
| `knee` | number (dB) | `4` | 0〜12 / 厳密 0〜24 | × | ソフトニー幅 |
| `makeup` | number (dB) | `0` | -12〜24 / 厳密 -24〜36 | ○ | 圧縮後のメイクアップゲイン |

```json
{
  "type": "dyn.compress",
  "in": "<in のノードID>",
  "threshold": -14,
  "ratio": 4.5,
  "attack": 0.008,
  "release": 0.09,
  "makeup": 3
}
```

## `dyn.duckspectral`

sidechain が鳴っている周波数ビンだけピンポイントに in を退かせる STFT スペクトルダッカー（大音量レイヤー同士の濁りを根絶）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 帯域を譲る側の入力音声（轟音・パッド・残響など） |
| `sidechain` | 必須 | 優先して前に出したい基準音声（打撃・声・刃鳴りなど） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `amount` | number | `0.78` | 0〜1 / 厳密 0〜1 | ○ | 帯域別ダッキングの深さ（0=無効, 1=最大切抜き） |
| `maxCutDb` | number (dB) | `18` | 3〜36 / 厳密 1〜48 | × | 1 ビンあたりの最大カット量 |
| `lowCut` | number (Hz) | `40` | 20〜4000 / 厳密 20〜12000 | × | ダッキングを適用する下限周波数 |
| `highCut` | number (Hz) | `16000` | 500〜20000 / 厳密 200〜22000 | × | ダッキングを適用する上限周波数 |
| `attack` | number (s) | `0.008` | 0.002〜0.1 / 厳密 0.001〜0.5 | × | サイドチェイン反応の立ち上がり速度 |
| `release` | number (s) | `0.08` | 0.01〜0.6 / 厳密 0.005〜2 | × | サイドチェイン終了後の復帰速度 |
| `fftSize` | enum | `"1024"` | 512 / 1024 / 2048 | × | 帯域分割の FFT サイズ |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とダッキング後の混合比 |

```json
{
  "type": "dyn.duckspectral",
  "in": "<in のノードID>",
  "sidechain": "<sidechain のノードID>",
  "amount": 0.85,
  "maxCutDb": 20,
  "lowCut": 60,
  "highCut": 12000,
  "attack": 0.006,
  "release": 0.09,
  "fftSize": "1024"
}
```

## `dyn.subgen`

入力の低域から 1〜2 オクターブ下の重低音サブハーモニックを位相追従生成してモノラル芯で補強する（爆発・重打撃・ボス足音用）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 重低音を補強する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `crossover` | number (Hz) | `130` | 50〜320 / 厳密 35〜500 | × | サブ生成の抽出対象とする低域上限周波数 |
| `oct1` | number | `0.75` | 0〜1.5 / 厳密 0〜2.5 | ○ | 1 オクターブ下（÷2）サブハーモニックの量 |
| `oct2` | number | `0.2` | 0〜1.5 / 厳密 0〜2.5 | ○ | 2 オクターブ下（÷4）超重低音の量 |
| `tightness` | number | `0.65` | 0〜1 / 厳密 0〜1 | × | 低域エンベロープ追従のタイトさ（高いほど余計なボワつきを抑えて締める） |
| `drive` | number | `0.28` | 0〜1 / 厳密 0〜1 | × | サブ層へ倍音サチュレーションを加え、スマホ等でも低音の迫力を感じさせる量 |
| `mix` | number | `0.6` | 0〜1 / 厳密 0〜1 | ○ | 原音へ重ねるサブハーモニックの強さ（原音の芯を保ったまま加算ブレンド） |

```json
{
  "type": "dyn.subgen",
  "in": "<in のノードID>",
  "crossover": 140,
  "oct1": 0.85,
  "oct2": 0.25,
  "tightness": 0.7,
  "drive": 0.35,
  "mix": 0.65
}
```

## `dyn.multiband`

低・中・高 3 バンド（LR4 分割）独立コンプレッサー＋高域倍音エキサイターで迫力と抜けを両立するマスタリング仕上げノード

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | マルチバンド処理する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `lowFreq` | number (Hz) | `220` | 60〜800 / 厳密 40〜1500 | × | 低域／中域のクロスオーバー周波数 |
| `highFreq` | number (Hz) | `3200` | 1000〜10000 / 厳密 600〜14000 | × | 中域／高域のクロスオーバー周波数 |
| `lowComp` | number | `0.45` | 0〜1 / 厳密 0〜1 | × | 低域バンドのコンプ強度（重低音を引き締めて安定させる） |
| `midComp` | number | `0.35` | 0〜1 / 厳密 0〜1 | × | 中域バンドのコンプ強度（音の芯と存在感を押し出す） |
| `highComp` | number | `0.4` | 0〜1 / 厳密 0〜1 | × | 高域バンドのコンプ強度（耳に刺さるピークを抑えつつ煌めきを整える） |
| `lowGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜24 | ○ | 低域バンドの出力ゲイン |
| `midGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜24 | ○ | 中域バンドの出力ゲイン |
| `highGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜24 | ○ | 高域バンドの出力ゲイン |
| `excite` | number | `0.22` | 0〜1 / 厳密 0〜1 | × | 高域バンドへ付加する倍音エキサイター量（空気感と抜けを強調） |
| `mix` | number | `1` | 0〜1 / 厳密 0〜1 | ○ | 原音とマルチバンド処理音の混合比（パラレルコンプ用途にも使える） |

```json
{
  "type": "dyn.multiband",
  "in": "<in のノードID>",
  "lowFreq": 210,
  "highFreq": 3100,
  "lowComp": 0.55,
  "midComp": 0.4,
  "highComp": 0.45,
  "lowGain": 1.5,
  "midGain": 0.5,
  "highGain": 1,
  "excite": 0.25,
  "mix": 0.85
}
```

## `dyn.ott`

Serum の Multiband Comp (OTT) 方式で低・中・高 3 帯域へ上向き圧縮（微細倍音・ザラつき持ち上げ）と下向き圧縮を同時適用し、シンセ＆SE に圧倒的な密度と煌めきを与えるノード

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | OTT マルチバンド処理する入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `depth` | number | `0.65` | 0〜1 / 厳密 0〜1 | ○ | OTT 処理の適用量（Dry/Wet パラレルブレンド。0.4〜0.75 が実戦的） |
| `time` | number | `1` | 0.15〜4 / 厳密 0.05〜8 | × | エンベロープ時定数倍率（小さいほど攻撃的に張り付き、大きいほど自然） |
| `upward` | number | `0.75` | 0〜1.5 / 厳密 0〜2 | ○ | 上向き圧縮の強さ（静かな倍音・リバーブ尾・高域ディテールを引き上げる） |
| `downward` | number | `0.75` | 0〜1.5 / 厳密 0〜2 | ○ | 下向き圧縮の強さ（ピークを均一に押さえ込み音圧と一体感を作る） |
| `inGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜24 | ○ | 入力ドライブゲイン |
| `lowGain` | number (dB) | `1.5` | -18〜18 / 厳密 -36〜24 | ○ | 低域バンドの出力ゲイン |
| `midGain` | number (dB) | `0` | -18〜18 / 厳密 -36〜24 | ○ | 中域バンドの出力ゲイン |
| `highGain` | number (dB) | `2` | -18〜18 / 厳密 -36〜24 | ○ | 高域バンドの出力ゲイン（煌めき・抜け調整） |
| `lowFreq` | number (Hz) | `140` | 50〜600 / 厳密 30〜1200 | × | 低域／中域のクロスオーバー周波数 |
| `highFreq` | number (Hz) | `2600` | 900〜9000 / 厳密 500〜14000 | × | 中域／高域のクロスオーバー周波数 |
| `outGain` | number (dB) | `-2` | -24〜18 / 厳密 -48〜24 | ○ | 出力トリムゲイン |

```json
{
  "type": "dyn.ott",
  "in": "<in のノードID>",
  "depth": 0.62,
  "time": 0.85,
  "upward": 0.72,
  "downward": 0.78,
  "lowGain": 1.5,
  "midGain": 0,
  "highGain": 2,
  "outGain": -2.5
}
```

## `dyn.limiter`

ゼロ遅延先読みピークリミッターと DC 除去。出力直前に置いてクリップとポップノイズを防ぐ（truePeak: true で 4x ISP 超過も抑圧）

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 入力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `ceiling` | number (dB) | `-1` | -12〜0 / 厳密 -24〜0 | × | 最大出力上限 |
| `release` | number (s) | `0.05` | 0.01〜0.5 / 厳密 0.005〜2 | × | リカバリ時間 |
| `dcBlock` | bool | `true` | true / false | × | 20Hz 未満の DC オフセットを除去する |
| `fadeOut` | number (s) | `0` | 0〜1 / 厳密 0〜10 | × | 末尾フェードアウト時間（非ループ時のブツ切れ防止） |
| `truePeak` | bool | `false` | true / false | × | 4x オーバーサンプリング True Peak 制限を有効化し、高域金属・破砕トランジェントの ISP 超過（W_CLIPPING）を ceiling 以下へ抑える |

```json
{
  "type": "dyn.limiter",
  "in": "<in のノードID>",
  "ceiling": -1,
  "release": 0.05,
  "dcBlock": true
}
```

## `mix.layers`

最大 16 層をゲイン（dB）・パン・開始遅延（offset 秒）つきで合成するミキサー。SE の多層構成に使う

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in1` | 必須 | 層 1 の入力 |
| `in2` | 任意 | 層 2 の入力 |
| `in3` | 任意 | 層 3 の入力 |
| `in4` | 任意 | 層 4 の入力 |
| `in5` | 任意 | 層 5 の入力 |
| `in6` | 任意 | 層 6 の入力 |
| `in7` | 任意 | 層 7 の入力 |
| `in8` | 任意 | 層 8 の入力 |
| `in9` | 任意 | 層 9 の入力 |
| `in10` | 任意 | 層 10 の入力 |
| `in11` | 任意 | 層 11 の入力 |
| `in12` | 任意 | 層 12 の入力 |
| `in13` | 任意 | 層 13 の入力 |
| `in14` | 任意 | 層 14 の入力 |
| `in15` | 任意 | 層 15 の入力 |
| `in16` | 任意 | 層 16 の入力 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `gain1` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 1 のゲイン |
| `pan1` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 1 のパン（-1 左〜1 右） |
| `offset1` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 1 の開始遅延 |
| `gain2` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 2 のゲイン |
| `pan2` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 2 のパン（-1 左〜1 右） |
| `offset2` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 2 の開始遅延 |
| `gain3` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 3 のゲイン |
| `pan3` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 3 のパン（-1 左〜1 右） |
| `offset3` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 3 の開始遅延 |
| `gain4` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 4 のゲイン |
| `pan4` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 4 のパン（-1 左〜1 右） |
| `offset4` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 4 の開始遅延 |
| `gain5` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 5 のゲイン |
| `pan5` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 5 のパン（-1 左〜1 右） |
| `offset5` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 5 の開始遅延 |
| `gain6` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 6 のゲイン |
| `pan6` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 6 のパン（-1 左〜1 右） |
| `offset6` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 6 の開始遅延 |
| `gain7` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 7 のゲイン |
| `pan7` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 7 のパン（-1 左〜1 右） |
| `offset7` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 7 の開始遅延 |
| `gain8` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 8 のゲイン |
| `pan8` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 8 のパン（-1 左〜1 右） |
| `offset8` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 8 の開始遅延 |
| `gain9` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 9 のゲイン |
| `pan9` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 9 のパン（-1 左〜1 右） |
| `offset9` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 9 の開始遅延 |
| `gain10` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 10 のゲイン |
| `pan10` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 10 のパン（-1 左〜1 右） |
| `offset10` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 10 の開始遅延 |
| `gain11` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 11 のゲイン |
| `pan11` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 11 のパン（-1 左〜1 右） |
| `offset11` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 11 の開始遅延 |
| `gain12` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 12 のゲイン |
| `pan12` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 12 のパン（-1 左〜1 右） |
| `offset12` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 12 の開始遅延 |
| `gain13` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 13 のゲイン |
| `pan13` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 13 のパン（-1 左〜1 右） |
| `offset13` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 13 の開始遅延 |
| `gain14` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 14 のゲイン |
| `pan14` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 14 のパン（-1 左〜1 右） |
| `offset14` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 14 の開始遅延 |
| `gain15` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 15 のゲイン |
| `pan15` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 15 のパン（-1 左〜1 右） |
| `offset15` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 15 の開始遅延 |
| `gain16` | number (dB) | `0` | -48〜12 / 厳密 -96〜24 | ○ | 層 16 のゲイン |
| `pan16` | number | `0` | -1〜1 / 厳密 -1〜1 | ○ | 層 16 のパン（-1 左〜1 右） |
| `offset16` | number (s) | `0` | 0〜10 / 厳密 0〜30 | × | 層 16 の開始遅延 |
| `masterGain` | number (dB) | `0` | -24〜12 / 厳密 -96〜24 | ○ | 合成後の全体ゲイン |

```json
{
  "type": "mix.layers",
  "in1": "<in1 のノードID>",
  "in2": "<2 層目のノード ID>",
  "gain1": 0,
  "gain2": -6,
  "offset2": 0.015,
  "pan1": -0.2,
  "pan2": 0.2
}
```

## `mix.morph`

最大 4 入力を pos / posY（アニメ・変調対応）で等パワー連続補間・帯域別時間差クロスフェード・2D X-Y モーフィングする動的ミキサー

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in1` | 必須 | 入力 1（pos=0、xy_quad では左上） |
| `in2` | 必須 | 入力 2（2 入力時は pos=1、xy_quad では右上） |
| `in3` | 任意 | 入力 3（任意。xy_quad では左下） |
| `in4` | 任意 | 入力 4（任意。xy_quad では右下） |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `mode` | enum | `"equal_power"` | equal_power / linear / spectral_band / xy_quad | × | 補間方式（equal_power=等パワークロスフェード, linear=同相線形補間, spectral_band=低/中/高 3 帯域時間差モーフィング, xy_quad=2D 4 点補間） |
| `pos` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | モーフィング位置（0=in1〜1=末尾入力。アニメーションや mod 接続で RTPC 風に連続遷移） |
| `posY` | number | `0.5` | 0〜1 / 厳密 0〜1 | ○ | xy_quad モード時の縦軸補間位置（0=上段 in1/in2〜1=下段 in3/in4） |
| `curve` | number | `1` | 0.25〜4 / 厳密 0.1〜8 | × | pos の応答カーブ指数（1=線形、<1 で早めに遷移、>1 で後半に急遷移） |
| `bandStagger` | number | `0.35` | -0.8〜0.8 / 厳密 -1〜1 | × | spectral_band 時の帯域別先行量（正で高域から先に変化、負で低域から先に変化） |
| `gain` | number (dB) | `0` | -24〜12 / 厳密 -96〜24 | ○ | 出力ゲイン |

```json
{
  "type": "mix.morph",
  "in1": "<静かな音>",
  "in2": "<激しい音>",
  "mode": "spectral_band",
  "pos": {
    "from": 0,
    "to": 1,
    "ease": "inOutQuad"
  },
  "bandStagger": 0.35
}
```

## `output.wav`

非圧縮リニア PCM（16/24-bit）または 32-bit Float の WAV ファイルとして書き出す出力ノード

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 最終出力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `bitDepth` | enum | `"16"` | 16 / 24 / 32f | × | 量子化ビット深度（16 / 24 bit 整数 PCM、または 32f＝32-bit IEEE Float） |
| `dither` | enum | `"none"` | none / tpdf | × | 16/24-bit 量子化時の決定的ディザ（none / tpdf。32f 時は無適用） |

## `output.ogg`

Ogg Vorbis 形式（Godot / Web 向け軽量圧縮音声）として書き出す出力ノード

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 最終出力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `quality` | number | `5` | 0〜10 / 厳密 -1〜10 | × | Vorbis VBR 品質（-1〜10、既定 5 は約 160kbps 相当） |

## `output.mp3`

MP3 形式（Web / モバイル汎用圧縮音声）として書き出す出力ノード

### 入力

| 名前 | 必須 | 説明 |
|---|---|---|
| `in` | 必須 | 最終出力音声 |

### パラメータ

| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |
|---|---|---|---|---|---|
| `bitrate` | enum | `"192"` | 96 / 128 / 160 / 192 / 256 / 320 | × | 固定ビットレート（kbps） |

