// 全ノード定義のレジストリ（唯一の正。SPEC 7 章）。

import type { NodeDef } from "./define";
import audioLoad from "./audio/load";
import distortAir from "./distort/air";
import distortBitcrush from "./distort/bitcrush";
import distortCabinet from "./distort/cabinet";
import distortDrive from "./distort/drive";
import distortGrit from "./distort/grit";
import distortMultiband from "./distort/multiband";
import distortRingmod from "./distort/ringmod";
import distortShaper from "./distort/shaper";
import distortTape from "./distort/tape";
import distortWavefold from "./distort/wavefold";
import dynCompress from "./dyn/compress";
import dynDuckspectral from "./dyn/duckspectral";
import dynLimiter from "./dyn/limiter";
import dynMultiband from "./dyn/multiband";
import dynOtt from "./dyn/ott";
import dynSculpt from "./dyn/sculpt";
import dynSubgen from "./dyn/subgen";
import dynTransient from "./dyn/transient";
import envAdsr from "./env/adsr";
import envCurve from "./env/curve";
import envDecay from "./env/decay";
import filterBiquad from "./filter/biquad";
import filterBody from "./filter/body";
import filterComb from "./filter/comb";
import filterCorpus from "./filter/corpus";
import filterDisperser from "./filter/disperser";
import filterDispersion from "./filter/dispersion";
import filterDual from "./filter/dual";
import filterEq3 from "./filter/eq3";
import filterExotic from "./filter/exotic";
import filterFormant from "./filter/formant";
import filterLadder from "./filter/ladder";
import filterTilt from "./filter/tilt";
import filterZplane from "./filter/zplane";
import grainScatter from "./grain/scatter";
import grainStretch from "./grain/stretch";
import mixLayers from "./mix/layers";
import mixMorph from "./mix/morph";
import modAnalyze from "./mod/analyze";
import modChorus from "./mod/chorus";
import modCv from "./mod/cv";
import modEnvfollow from "./mod/envfollow";
import modFunction from "./mod/function";
import modLfo from "./mod/lfo";
import modMotion from "./mod/motion";
import modPhaser from "./mod/phaser";
import modRemap from "./mod/remap";
import modStep from "./mod/step";
import noiseColor from "./noise/color";
import noiseCrackle from "./noise/crackle";
import noiseSynth from "./noise/synth";
import noiseTexture from "./noise/texture";
import oscAdditive from "./osc/additive";
import oscBasic from "./osc/basic";
import oscChiptune from "./osc/chiptune";
import oscFm from "./osc/fm";
import oscFm4 from "./osc/fm4";
import oscGranular from "./osc/granular";
import oscKarplus from "./osc/karplus";
import oscResynth from "./osc/resynth";
import oscSpectral from "./osc/spectral";
import oscSubharmonic from "./osc/subharmonic";
import oscSupersaw from "./osc/supersaw";
import oscSwarm from "./osc/swarm";
import oscVector from "./osc/vector";
import oscWavetable from "./osc/wavetable";
import oscWestcoast from "./osc/westcoast";
import outputMp3 from "./output/mp3";
import outputOgg from "./output/ogg";
import outputWav from "./output/wav";
import physBallistic from "./phys/ballistic";
import physBlade from "./phys/blade";
import physBowed from "./phys/bowed";
import physBubble from "./phys/bubble";
import physCard from "./phys/card";
import physCloth from "./phys/cloth";
import physCrowd from "./phys/crowd";
import physCrunch from "./phys/crunch";
import physDebris from "./phys/debris";
import physElectric from "./phys/electric";
import physFauna from "./phys/fauna";
import physFire from "./phys/fire";
import physFoil from "./phys/foil";
import physFootstep from "./phys/footstep";
import physFracture from "./phys/fracture";
import physFriction from "./phys/friction";
import physGranular from "./phys/granular";
import physLiquid from "./phys/liquid";
import physMech from "./phys/mech";
import physMembrane from "./phys/membrane";
import physModal from "./phys/modal";
import physMotor from "./phys/motor";
import physObject from "./phys/object";
import physOrganic from "./phys/organic";
import physPipe from "./phys/pipe";
import physPluck from "./phys/pluck";
import physPneumatic from "./phys/pneumatic";
import physRattle from "./phys/rattle";
import physSurface from "./phys/surface";
import physVocal from "./phys/vocal";
import physWater from "./phys/water";
import physWeather from "./phys/weather";
import physWind from "./phys/wind";
import pitchFreqshift from "./pitch/freqshift";
import pitchResonator from "./pitch/resonator";
import pitchShift from "./pitch/shift";
import seqExciter from "./seq/exciter";
import seqNotes from "./seq/notes";
import seqRepeat from "./seq/repeat";
import seqTrigger from "./seq/trigger";
import spaceBinaural from "./space/binaural";
import spaceCanopy from "./space/canopy";
import spaceConvolve from "./space/convolve";
import spaceDelay from "./space/delay";
import spaceDiffuser from "./space/diffuser";
import spaceDoppler from "./space/doppler";
import spaceEarly from "./space/early";
import spaceGrainDelay from "./space/graindelay";
import spaceHyper from "./space/hyper";
import spaceMic from "./space/mic";
import spaceMultitap from "./space/multitap";
import spaceOcclusion from "./space/occlusion";
import spaceOutdoor from "./space/outdoor";
import spacePanner from "./space/panner";
import spacePlate from "./space/plate";
import spaceRadiation from "./space/radiation";
import spaceReverb from "./space/reverb";
import spaceRoom from "./space/room";
import spaceShimmer from "./space/shimmer";
import spaceWidth from "./space/width";
import spectralBlur from "./spectral/blur";
import spectralGate from "./spectral/gate";
import spectralGraft from "./spectral/graft";
import spectralMatch from "./spectral/match";
import spectralMorph from "./spectral/morph";
import spectralResynth from "./spectral/resynth";
import spectralSoothe from "./spectral/soothe";
import spectralSplit from "./spectral/split";
import spectralTexture from "./spectral/texture";
import spectralVocoder from "./spectral/vocoder";
import spectralWarp from "./spectral/warp";
import timeGlitch from "./time/glitch";
import timeReverse from "./time/reverse";
import timeStutter from "./time/stutter";
import timeTapestop from "./time/tapestop";

export const NODE_LIST: readonly NodeDef[] = [
  // 音源（シンセ・ノイズ・物理・既存音声）
  oscBasic,
  oscFm,
  oscFm4,
  oscSupersaw,
  oscAdditive,
  oscWavetable,
  oscSpectral,
  oscGranular,
  oscSwarm,
  oscVector,
  oscKarplus,
  oscWestcoast,
  oscSubharmonic,
  oscResynth,
  oscChiptune,
  noiseColor,
  noiseCrackle,
  noiseTexture,
  noiseSynth,
  physModal,
  physMembrane,
  physPluck,
  physBubble,
  physFriction,
  physVocal,
  physPipe,
  physElectric,
  physLiquid,
  physMech,
  physFootstep,
  physGranular,
  physFracture,
  physCrunch,
  physMotor,
  physCloth,
  physOrganic,
  physWeather,
  physWind,
  physWater,
  physFire,
  physRattle,
  physBlade,
  physBallistic,
  physDebris,
  physCrowd,
  physBowed,
  physPneumatic,
  physFauna,
  physCard,
  physFoil,
  physObject,
  physSurface,
  seqNotes,
  seqTrigger,
  seqRepeat,
  seqExciter,
  grainScatter,
  grainStretch,
  audioLoad,
  // エンベロープ
  envAdsr,
  envDecay,
  envCurve,
  // フィルタ・EQ
  filterBiquad,
  filterLadder,
  filterDisperser,
  filterDispersion,
  filterBody,
  filterTilt,
  filterEq3,
  filterComb,
  filterFormant,
  filterExotic,
  filterDual,
  filterZplane,
  filterCorpus,
  // 歪み・変調・ピッチ・時間・スペクトル
  distortDrive,
  distortShaper,
  distortMultiband,
  distortAir,
  distortGrit,
  distortWavefold,
  distortTape,
  distortCabinet,
  distortBitcrush,
  distortRingmod,
  modCv,
  modRemap,
  modStep,
  modFunction,
  modAnalyze,
  modLfo,
  modMotion,
  modChorus,
  modPhaser,
  modEnvfollow,
  pitchShift,
  pitchFreqshift,
  pitchResonator,
  timeReverse,
  timeTapestop,
  timeGlitch,
  timeStutter,
  spectralVocoder,
  spectralBlur,
  spectralMatch,
  spectralSplit,
  spectralMorph,
  spectralGate,
  spectralResynth,
  spectralSoothe,
  spectralWarp,
  spectralGraft,
  spectralTexture,
  // 空間・定位
  spaceDelay,
  spaceMultitap,
  spaceEarly,
  spaceRoom,
  spacePlate,
  spaceRadiation,
  spaceReverb,
  spaceShimmer,
  spaceConvolve,
  spaceDoppler,
  spaceBinaural,
  spaceOcclusion,
  spaceOutdoor,
  spacePanner,
  spaceCanopy,
  spaceMic,
  spaceHyper,
  spaceDiffuser,
  spaceGrainDelay,
  spaceWidth,
  // ダイナミクス・ミックス・出力
  dynTransient,
  dynSculpt,
  dynCompress,
  dynDuckspectral,
  dynSubgen,
  dynMultiband,
  dynOtt,
  dynLimiter,
  mixLayers,
  mixMorph,
  outputWav,
  outputOgg,
  outputMp3,
];

export const NODE_MAP: ReadonlyMap<string, NodeDef> = new Map(NODE_LIST.map((def) => [def.type, def]));

export function getNodeDef(type: string): NodeDef | undefined {
  return NODE_MAP.get(type);
}

const EXPLICIT_LOOP_NODES = new Set<string>([
  "osc.wavetable",
  "osc.spectral",
  "osc.granular",
  "osc.swarm",
  "osc.vector",
  "osc.karplus",
  "osc.westcoast",
  "osc.subharmonic",
  "osc.resynth",
  "noise.color",
  "noise.crackle",
  "noise.texture",
  "noise.synth",
  "mod.lfo",
  "mod.cv",
  "mod.motion",
  "mod.remap",
  "mod.step",
  "mod.function",
  "distort.shaper",
  "mod.chorus",
  "mod.phaser",
  "env.curve",
  "grain.scatter",
  "grain.stretch",
  "seq.repeat",
  "seq.exciter",
  "phys.motor",
  "phys.granular",
  "phys.weather",
  "phys.wind",
  "phys.water",
  "phys.fire",
  "phys.rattle",
  "phys.crowd",
  "phys.bowed",
  "phys.pneumatic",
  "phys.fauna",
  "phys.card",
  "phys.foil",
  "phys.object",
  "phys.surface",
  "space.canopy",
  "space.radiation",
  "space.room",
  "space.plate",
  "space.panner",
  "space.mic",
  "space.hyper",
  "space.diffuser",
  "space.graindelay",
  "space.reverb",
  "space.delay",
  "space.width",
  "dyn.sculpt",
  "dyn.limiter",
  "dyn.compress",
  "dyn.multiband",
  "dyn.ott",
  "spectral.soothe",
  "spectral.warp",
  "spectral.graft",
  "spectral.texture",
  "filter.biquad",
  "filter.eq3",
  "filter.tilt",
  "filter.body",
  "filter.exotic",
  "filter.dual",
  "filter.dispersion",
  "filter.zplane",
  "filter.corpus",
  "time.stutter",
  "mix.layers",
  "mix.morph",
]);

/** `audio.loop: true` でのシームレスループ制作に特に適したノードか判定する。 */
export function isLoopFriendlyNode(def: NodeDef): boolean {
  if (EXPLICIT_LOOP_NODES.has(def.type)) return true;
  return /loop:|シームレス|ループ/.test(def.summary);
}

const CATEGORY_SEARCH_TERMS: Record<string, string> = {
  osc: "発振器 オシレーター シンセ 音源 波形",
  noise: "ノイズ 雑音",
  phys: "物理モデル 物理 リアル フォーリー",
  seq: "シーケンス シーケンサー 連打 アルペジオ リズム",
  grain: "グラニュラー 粒 粒子 散らし",
  audio: "音声入力 wav 外部ファイル サンプル 読み込み",
  env: "エンベロープ 音量変化 adsr 減衰",
  filter: "フィルタ フィルター eq イコライザー 帯域 ローパス ハイパス バンドパス",
  distort: "歪み 質感 ディストーション サチュレーション 飽和",
  mod: "変調 モジュレーション 揺らぎ lfo",
  pitch: "ピッチ 音程 周波数シフト",
  time: "時間演出 タイム 速度",
  spectral: "スペクトル 周波数解析 stft",
  space: "空間 ステレオ リバーブ ディレイ 残響 定位 広がり",
  dyn: "ダイナミクス コンプ コンプレッサー リミッター 音圧 音量",
  mix: "ミックス ミキサー 合成 レイヤー ブレンド",
  part: "部品 パーツ",
  output: "出力 書き出し wav",
};

/** 全角半角・大小文字・カタカナ／ひらがな・長音符（ー）の揺れを吸収して検索用に正規化する。 */
export function normalizeSearchText(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/ー/g, "");
}

/** 型名・カテゴリ・説明・パラメータ名・列挙値・ループ対応に対して検索適合スコア（0 = 不一致）を返す。 */
export function scoreNodeQuery(def: NodeDef, rawQuery: string): number {
  const q = normalizeSearchText(rawQuery).trim();
  if (!q) return 1;
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return 1;

  const dot = def.type.indexOf(".");
  const cat = dot >= 0 ? def.type.slice(0, dot) : def.type;
  const typeNorm = normalizeSearchText(def.type);
  const shortTypeNorm = dot >= 0 ? typeNorm.slice(dot + 1) : typeNorm;
  const summaryNorm = normalizeSearchText(def.summary);
  const catNorm = normalizeSearchText(CATEGORY_SEARCH_TERMS[cat] ?? "");
  const loopNorm = isLoopFriendlyNode(def) ? normalizeSearchText("loop ループ シームレス") : "";

  let paramsRaw = "";
  for (const [k, spec] of Object.entries(def.params)) {
    const aliases = spec.aliases && spec.aliases.length > 0 ? ` ${spec.aliases.join(" ")}` : "";
    paramsRaw += `\n${k}${aliases} ${spec.doc}`;
    if (spec.kind === "enum") {
      paramsRaw += ` ${spec.values.join(" ")}`;
    }
  }
  const paramsNorm = normalizeSearchText(paramsRaw);
  const full = `${typeNorm}\n${summaryNorm}\n${catNorm}\n${loopNorm}\n${paramsNorm}`;

  let score = 0;
  for (const t of terms) {
    if (!full.includes(t)) return 0;
    if (typeNorm === t || shortTypeNorm === t) score += 100;
    else if (typeNorm.includes(t)) score += 65;
    else if (summaryNorm.includes(t)) score += 40;
    else if (catNorm.includes(t)) score += 25;
    else if (paramsNorm.includes(t)) score += 15;
    else score += 10;
  }
  return score;
}

/** 型名・カテゴリ・説明・パラメータ名・説明・列挙値に対して日本語／英語クエリを部分一致検索する。 */
export function matchesNodeQuery(def: NodeDef, rawQuery: string): boolean {
  return scoreNodeQuery(def, rawQuery) > 0;
}
