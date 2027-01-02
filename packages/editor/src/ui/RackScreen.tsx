// 「シンセ（Rack）」画面 — Serum 2 直系 ゼロスクロール 1 画面ハードウェアコンソール（案 A）
// Nano Banana 3 筐体・CNC 金属ロータリーノブ・埋め込み OLED ベゼル統合 / サブタブ [OSC/SYNTH | FX RACK | MATRIX] / D&D 変調割当。

import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import {
  addGraphParam,
  addNode,
  addSourceToMix,
  bindMacroToNodeParam,
  connectInput,
  decodeWav,
  duplicateNodes,
  duplicateSourceToMix,
  evaluateAudioScore,
  exploreGraphParams,
  getRawNodeParamValue,
  insertFxBeforeOutput,
  insertFxChainBeforeOutput,
  insertParallelFxSplit,
  morphTwoSources,
  removeNode,
  setGraphParamValue,
  setNodeValue,
  swapChainNodes,
  swapNodeType,
  toggleNodeDisabled,
  type AudioStats,
  type DecodedAudio,
  type EnumParamSpec,
  type ExploredGraphCandidate,
  type FxChainStepSpec,
  type IntParamSpec,
  type JsonValue,
  type NumberParamSpec,
  type ParamSpec,
  type ParsedMotionData,
  type StereoBuffer,
} from "@segraph/core";
import { Badge, Button, Select, Switch } from "../aizome/components";
import { classifyParamValue, type NodeView } from "../model/graph";
import { shortLabel } from "../model/labels";
import {
  collectModMatrixRows,
  defaultModAmountForSpec,
  modSourceCandidates,
  parseModParam,
  serializeModParam,
  type ModRouteDraft,
} from "../model/mod";
import { mutateMultipleNodes, mutateNodeParams, type MutateMode } from "../model/mutate";
import { AuditionBar } from "./AuditionBar";
import { AdsrCurveEditor } from "./CurveEditor";
import { ModMatrixPanel } from "./ModMatrix";
import { ProMetersModal } from "./ProMetersModal";
import { MACRO_DRAG_MIME, MOD_DRAG_MIME, SynthKnob } from "./SynthKnob";
import {
  CorpusVisualizer,
  DualFilterVisualizer,
  FunctionCvVisualizer,
  InteractiveEqVisualizer,
  MsegCurveEditor,
  NoteSeqEditor,
  StepSequencerEditor,
  StutterVisualizer,
  SubharmonicVisualizer,
  VectorPadEditor,
  WaveShaperVisualizer,
  WavetableVisualizer,
  WestCoastVisualizer,
  ZPlaneVisualizer,
} from "./SynthVisualizers";
import { VariationStudioPanel } from "./VariationStudioModal";
import { useAudioSnapshot, useDoc, useEditor, useSession, useUi } from "./state";

export const QUICK_FX_ITEMS: readonly { type: string; label: string }[] = [
  { type: "space.radiation", label: "+ Modal Radiation" },
  { type: "time.stutter", label: "+ Stutter Glitch" },
  { type: "filter.eq3", label: "+ 3-Band EQ (FFT)" },
  { type: "filter.corpus", label: "+ Corpus Resonator" },
  { type: "spectral.warp", label: "+ Spectral Warp" },
  { type: "space.graindelay", label: "+ Grain Delay" },
  { type: "filter.zplane", label: "+ Z-Plane Filter" },
  { type: "space.diffuser", label: "+ Diffuser Shimmer" },
  { type: "distort.shaper", label: "+ WaveShaper" },
  { type: "filter.dual", label: "+ Dual Filter" },
  { type: "filter.exotic", label: "+ Exotic Filter" },
  { type: "dyn.ott", label: "+ OTT" },
  { type: "space.hyper", label: "+ Hyper/Dim" },
  { type: "distort.drive", label: "+ Drive" },
  { type: "mod.chorus", label: "+ Chorus" },
  { type: "space.delay", label: "+ Delay" },
  { type: "space.reverb", label: "+ Reverb" },
];

export const HOT_SWAP_GROUPS: Readonly<Record<"osc" | "mod" | "fx", readonly string[]>> = {
  osc: [
    "osc.subharmonic",
    "osc.westcoast",
    "osc.wavetable",
    "osc.vector",
    "osc.spectral",
    "osc.swarm",
    "osc.granular",
    "osc.karplus",
    "osc.supersaw",
    "osc.fm",
    "phys.object",
    "phys.surface",
    "seq.exciter",
    "seq.notes",
    "noise.synth",
  ],
  mod: ["mod.function", "mod.step", "mod.cv", "env.curve", "mod.remap"],
  fx: [
    "space.radiation",
    "spectral.texture",
    "time.stutter",
    "filter.eq3",
    "filter.corpus",
    "spectral.warp",
    "space.graindelay",
    "filter.zplane",
    "filter.dual",
    "filter.exotic",
    "filter.biquad",
    "distort.shaper",
    "distort.drive",
    "spectral.blur",
    "space.diffuser",
    "space.hyper",
    "space.delay",
    "space.reverb",
    "dyn.ott",
  ],
};

export interface MiniPatchPreset {
  readonly id: string;
  readonly label: string;
  readonly values: Readonly<Record<string, JsonValue>>;
}

export const MINI_PATCH_PRESETS: Readonly<Record<string, readonly MiniPatchPreset[]>> = {
  "osc.westcoast": [
    { id: "buchla_bongo", label: "LPG ボンゴ", values: { modRatio: 1.5, fmIndex: 1.6, folds: 3.1, symmetry: 0.25, lpgMode: "both", lpgDecay: 0.22 } },
    { id: "metal_bell", label: "金属鐘", values: { modRatio: 2.756, fmIndex: 3.2, folds: 2.4, symmetry: -0.1, lpgMode: "both", lpgDecay: 0.62 } },
    { id: "acid_fold", label: "酸性フォルダ", values: { modRatio: 1.0, fmIndex: 0.85, folds: 5.8, symmetry: 0.42, lpgMode: "lp", lpgDecay: 0.35 } },
    { id: "cyber_pluck", label: "宇宙プラック", values: { modRatio: 3.14, fmIndex: 2.5, folds: 4.2, symmetry: -0.22, lpgMode: "both", lpgDecay: 0.18 } },
  ],
  "spectral.warp": [
    { id: "chord_crystal", label: "和音クリスタル", values: { mode: "harmonic_quantize", amount: 0.88, shift: 0.08, chord: "maj7", wet: 0.78 } },
    { id: "alien_stretch", label: "異星ストレッチ", values: { mode: "freq_stretch", amount: 0.82, shift: 0.38, wet: 0.8 } },
    { id: "cyber_robot", label: "ロボ音声", values: { mode: "robot_flatten", amount: 0.9, shift: 0.15, wet: 0.85 } },
    { id: "holo_split", label: "ホロ分離", values: { mode: "odd_even_split", amount: 0.85, shift: 0.2, wet: 0.72 } },
  ],
  "space.graindelay": [
    { id: "crystal_spiral", label: "結晶スパイラル", values: { delayTime: 0.14, grainSize: 0.068, density: 22, pitchShift: 12, reverseProb: 0.4, feedback: 0.54, wet: 0.5 } },
    { id: "reverse_mist", label: "逆再生ミスト", values: { delayTime: 0.19, grainSize: 0.095, density: 16, pitchShift: 7, reverseProb: 0.85, feedback: 0.46, wet: 0.55 } },
    { id: "abyss_echo", label: "深淵ドロップ", values: { delayTime: 0.22, grainSize: 0.11, density: 14, pitchShift: -12, reverseProb: 0.25, feedback: 0.5, damp: 3600, wet: 0.48 } },
  ],
  "osc.vector": [
    { id: "glass_orbit", label: "ガラス循環", values: { nw: "analog_saw", ne: "fm_glass", sw: "sub_warm", se: "bell_harm", orbit: "circle", orbitDepth: 0.8 } },
    { id: "metal_fig8", label: "金属8の字", values: { nw: "metal_ring", ne: "cyber_buzz", sw: "acid_squelch", se: "fm_glass", orbit: "figure8", orbitDepth: 0.85 } },
  ],
  "filter.zplane": [
    { id: "alien_roar", label: "異星咆哮", values: { shapeA: "alien_throat", shapeB: "cyber_talk", morph: 0.52, drive: 0.32, wet: 0.86 } },
    { id: "glass_chime", label: "ガラス鐘", values: { shapeA: "glass_harp", shapeB: "crystal_comb", morph: 0.45, qScale: 1.25, wet: 0.78 } },
  ],
  "filter.corpus": [
    { id: "metal_plate", label: "鋼板共鳴", values: { material: "plate", tune: 240, decay: 0.45, brightness: 0.72, inharmonic: 0.12, hitPos: 0.28, wet: 0.78 } },
    { id: "crystal_ring", label: "結晶ベル", values: { material: "crystal", tune: 440, decay: 0.72, brightness: 0.86, inharmonic: 0.04, hitPos: 0.22, wet: 0.74 } },
    { id: "marimba_wood", label: "木胴ヒット", values: { material: "marimba", tune: 195, decay: 0.24, brightness: 0.48, inharmonic: -0.05, hitPos: 0.42, wet: 0.72 } },
    { id: "sci_fi_tube", label: "SFダクト", values: { material: "tube", tune: 135, decay: 0.56, brightness: 0.64, inharmonic: 0.24, hitPos: 0.35, wet: 0.82 } },
  ],
  "osc.subharmonic": [
    { id: "boss_braaam", label: "ボスBRAAAM", values: { mode: "braaam", freq: 146.8, subMix: 0.82, subSine: 0.68, brass: 0.78, dropDepth: 0.35, drive: 0.46 } },
    { id: "mecha_reactor", label: "巨大メカ炉", values: { mode: "mecha_hum", freq: 120, subMix: 0.75, subSine: 0.6, brass: 0.55, dropDepth: 0.08, drive: 0.32 } },
    { id: "abyss_quake", label: "深淵ドロップ", values: { mode: "abyss_drop", freq: 180, subMix: 0.9, subSine: 0.78, brass: 0.48, dropDepth: 1.1, dropTime: 0.42, drive: 0.4 } },
  ],
  "time.stutter": [
    { id: "cyber_accel", label: "加速ハック", values: { mode: "accel", rate: 10, accel: 0.75, pitchStep: 1.5, reverseProb: 0.25, filterSweep: 0.6, wet: 0.92 } },
    { id: "time_brake", label: "時間減速", values: { mode: "decel", rate: 28, accel: -0.7, pitchStep: -2, reverseProb: 0.15, filterSweep: -0.5, wet: 0.9 } },
    { id: "rev_glitch", label: "逆再生爆裂", values: { mode: "reverse_burst", rate: 16, accel: 0.3, pitchStep: 0.8, reverseProb: 0.8, filterSweep: 0.4, wet: 0.88 } },
    { id: "warp_climb", label: "ワープ上昇", values: { mode: "pitch_climb", rate: 14, accel: 0.55, pitchStep: 2.0, reverseProb: 0.1, filterSweep: 0.75, wet: 0.92 } },
  ],
};

export const FX_CHAIN_PRESETS: readonly {
  id: string;
  label: string;
  desc: string;
  steps: readonly FxChainStepSpec[];
}[] = [
  {
    id: "modern_polish",
    label: "モダン仕上げ",
    desc: "Hyper/Dim + OTT",
    steps: [
      { type: "space.hyper", values: { voices: 4, hyperMix: 0.25, dimSize: 0.36, dimMix: 0.3 } },
      { type: "dyn.ott", values: { depth: 0.46, upward: 0.6, downward: 0.7, outGain: -2.6 } },
    ],
  },
  {
    id: "sf_laser",
    label: "SF レーザー強化",
    desc: "Shaper + Disperser + OTT",
    steps: [
      { type: "distort.shaper", values: { mode: "sine_fold", drive: 5.5, filterPos: "post", filterFreq: 3800, wet: 0.75 } },
      { type: "filter.exotic", values: { mode: "allpass_disp", freq: 1200, res: 0.5, fat: 0.7, wet: 0.75 } },
      { type: "dyn.ott", values: { depth: 0.5, upward: 0.65, downward: 0.75, outGain: -3.0 } },
    ],
  },
  {
    id: "cosmic_shimmer",
    label: "宇宙シマー空間",
    desc: "Diffuser (+12st) + Hyper",
    steps: [
      { type: "space.diffuser", values: { mode: "shimmer", size: 0.48, feedback: 0.62, pitchShift: 12, pitchMix: 0.5, wet: 0.42 } },
      { type: "space.hyper", values: { voices: 4, hyperMix: 0.26, dimSize: 0.4, dimMix: 0.32 } },
    ],
  },
  {
    id: "monster_roar",
    label: "怪獣・異星咆哮",
    desc: "Z-Plane + Linear Fold + OTT",
    steps: [
      { type: "filter.zplane", values: { shapeA: "alien_throat", shapeB: "cyber_talk", morph: 0.5, drive: 0.28, wet: 0.85 } },
      { type: "distort.shaper", values: { mode: "linear_fold", drive: 4.8, filterPos: "post", filterFreq: 2400, wet: 0.7 } },
      { type: "dyn.ott", values: { depth: 0.52, upward: 0.65, downward: 0.74, outGain: -3.0 } },
    ],
  },
  {
    id: "crystal_portal",
    label: "クリスタル空間",
    desc: "Spectral Warp + Grain Delay",
    steps: [
      { type: "spectral.warp", values: { mode: "harmonic_quantize", amount: 0.82, rootFreq: 261.63, chord: "maj7", wet: 0.62 } },
      { type: "space.graindelay", values: { delayTime: 0.14, grainSize: 0.068, density: 20, pitchShift: 12, reverseProb: 0.4, feedback: 0.5, wet: 0.46 } },
    ],
  },
];

const RACK_KEY_PARAMS: Readonly<Record<string, readonly string[]>> = {
  "osc.wavetable": ["freq", "morph", "warp", "unison", "detune", "spread", "fmAmount", "gain"],
  "osc.spectral": ["freq", "morph", "formantShift", "inharmonic", "spectralComb", "spectralBlur", "unison", "detune"],
  "osc.granular": ["freq", "pos", "grainSize", "density", "spray", "pitchSpread", "reverseProb", "stereo"],
  "osc.swarm": ["freq", "voices", "spreadPitch", "drift", "driftRate", "harmonicTilt", "fmAmount", "stereo"],
  "osc.vector": ["freq", "orbitRate", "orbitDepth", "fmAmount", "unison", "detune", "spread", "gain"],
  "osc.karplus": ["freq", "sustain", "damping", "brightness", "stiffness", "position", "unison", "detune"],
  "osc.westcoast": ["freq", "modRatio", "fmIndex", "folds", "symmetry", "lpgDecay", "detune", "gain"],
  "osc.subharmonic": ["freq", "subMix", "subSine", "brass", "dropDepth", "dropTime", "drive", "spread"],
  "osc.resynth": ["freq", "pos", "frames", "bright", "warp", "unison", "detune", "spread"],
  "noise.synth": ["pitch", "decay", "tone", "density"],
  "filter.dual": ["freq1", "res1", "freq2", "res2", "morph", "wet"],
  "filter.zplane": ["morph", "shift", "qScale", "drive", "spread", "wet"],
  "filter.corpus": ["tune", "decay", "brightness", "inharmonic", "hitPos", "wet"],
  "filter.eq3": ["lowFreq", "lowGain", "midFreq", "midGain", "midQ", "highGain"],
  "filter.biquad": ["freq", "q", "gainDb", "makeupGain"],
  "time.stutter": ["rate", "accel", "pitchStep", "reverseProb", "filterSweep", "wet"],
  "seq.notes": ["brightness", "attack", "decay", "release", "fmIndex", "fmRatio", "glide", "gain"],
  "filter.exotic": ["freq", "res", "drive", "fat", "wet"],
  "distort.shaper": ["drive", "asym", "filterFreq", "filterQ", "wet"],
  "spectral.warp": ["amount", "shift", "rootFreq", "wet"],
  "dyn.ott": ["depth", "upward", "downward", "outGain"],
  "space.hyper": ["voices", "hyperRate", "hyperDetune", "hyperMix", "dimSize", "dimMix"],
  "space.diffuser": ["size", "density", "feedback", "pitchShift", "damp", "wet"],
  "space.graindelay": ["delayTime", "pitchShift", "reverseProb", "feedback", "damp", "wet"],
  "mod.cv": ["rate", "depth", "phase", "smooth"],
  "mod.remap": ["steps", "rate", "slew", "scale"],
  "mod.step": ["rate", "gate", "glide", "swing"],
  "mod.function": ["gravity", "cycles", "damping", "curve"],
  "env.curve": ["rate", "floor", "smooth"],
  "env.decay": ["attack", "decay", "curve"],
  "env.adsr": ["attack", "decay", "sustain", "release"],
};

const SHORT_PARAM_LABELS: Readonly<Record<string, string>> = {
  freq: "FREQ",
  freq1: "FREQ 1",
  freq2: "FREQ 2",
  res: "RES",
  res1: "RES 1",
  res2: "RES 2",
  modRatio: "RATIO",
  fmIndex: "TZFM",
  fmAmount: "FM←",
  folds: "FOLD",
  symmetry: "SYM",
  lpgDecay: "LPG",
  unison: "UNI",
  detune: "DETUNE",
  spread: "SPREAD",
  stereo: "STEREO",
  gain: "GAIN",
  morph: "MORPH",
  warp: "WARP",
  orbitRate: "ORBIT",
  orbitDepth: "DEPTH",
  sustain: "SUST",
  damping: "DAMP",
  damp: "DAMP",
  brightness: "BRIGHT",
  stiffness: "STIFF",
  position: "POS",
  pos: "POS",
  grainSize: "GRAIN",
  density: "DENS",
  spray: "SPRAY",
  pitchSpread: "P.SPR",
  reverseProb: "REV",
  voices: "VOICES",
  spreadPitch: "P.SPR",
  drift: "DRIFT",
  driftRate: "D.RATE",
  harmonicTilt: "TILT",
  formantShift: "FORM",
  inharmonic: "INHARM",
  spectralComb: "COMB",
  spectralBlur: "BLUR",
  pitch: "PITCH",
  decay: "DECAY",
  attack: "ATK",
  release: "REL",
  tone: "TONE",
  shift: "SHIFT",
  qScale: "RES Q",
  drive: "DRIVE",
  asym: "ASYM",
  filterFreq: "CUTOFF",
  filterQ: "FLT Q",
  fat: "FAT",
  wet: "WET",
  mix: "MIX",
  amount: "AMOUNT",
  rootFreq: "ROOT",
  depth: "DEPTH",
  upward: "UP",
  downward: "DOWN",
  outGain: "OUT",
  delayTime: "TIME",
  pitchShift: "PITCH",
  feedback: "FDBK",
  size: "SIZE",
  gravity: "GRAV",
  cycles: "CYCLES",
  curve: "CURVE",
  rate: "RATE",
  gate: "GATE",
  glide: "GLIDE",
  swing: "SWING",
  phase: "PHASE",
  smooth: "SMOOTH",
  steps: "STEPS",
  slew: "SLEW",
  scale: "SCALE",
  floor: "FLOOR",
  hyperRate: "H.RATE",
  hyperDetune: "H.DET",
  hyperMix: "HYPER",
  dimSize: "DIM SZ",
  dimMix: "DIM",
  time: "TIME",
  inGain: "IN GAIN",
  lowGain: "LOW",
  midGain: "MID",
  highGain: "HIGH",
  width: "WIDTH",
  monoBelow: "MONO <",
  haasMs: "HAAS",
  pan: "PAN",
  ceiling: "CEIL",
  fadeOut: "FADE",
  threshold: "THRESH",
  ratio: "RATIO",
  knee: "KNEE",
  makeup: "MAKEUP",
  preDelay: "PREDLY",
  roomSize: "ROOM",
  modDepth: "DEPTH",
  modRate: "RATE",
  tune: "TUNE",
  hitPos: "HIT POS",
  bleed: "BLEED",
  fmRatio: "FM RAT",
  subMix: "SUB MIX",
  subSine: "SUB SIN",
  brass: "BRASS",
  dropDepth: "DROP",
  dropTime: "D.TIME",
  accel: "ACCEL",
  pitchStep: "P.STEP",
  filterSweep: "SWEEP",
  lowFreq: "LO FRQ",
  midFreq: "MD FRQ",
  midQ: "MID Q",
  highFreq: "HI FRQ",
  gainDb: "GAIN",
  makeupGain: "MAKEUP",
  q: "RES Q",
};

const QUICK_OSC_ADDS: readonly { type: string; label: string; testId: string }[] = [
  { type: "osc.subharmonic", label: "+SubH", testId: "rack-add-subharmonic" },
  { type: "osc.westcoast", label: "+West", testId: "rack-add-westcoast" },
  { type: "osc.wavetable", label: "+WT", testId: "rack-add-wt" },
  { type: "osc.vector", label: "+Vec", testId: "rack-add-vector" },
  { type: "osc.spectral", label: "+Spec", testId: "rack-add-spectral" },
  { type: "osc.granular", label: "+Gran", testId: "rack-add-granular" },
  { type: "osc.swarm", label: "+Swarm", testId: "rack-add-swarm" },
  { type: "osc.karplus", label: "+Karp", testId: "rack-add-karplus" },
  { type: "seq.notes", label: "+Seq", testId: "rack-add-seq" },
  { type: "noise.synth", label: "+Noise", testId: "rack-add-noise" },
];

const QUICK_MOD_ADDS: readonly { type: string; label: string; testId: string }[] = [
  { type: "mod.function", label: "+Func", testId: "rack-add-function" },
  { type: "mod.step", label: "+Step", testId: "rack-add-step" },
  { type: "mod.cv", label: "+LFO", testId: "rack-add-lfo" },
  { type: "env.curve", label: "+MSEG", testId: "rack-add-mseg" },
  { type: "mod.remap", label: "+Remap", testId: "rack-add-remap" },
];

const BAND_COLORS = [
  { key: "sub", label: "SUB", color: "#a78bfa" },
  { key: "bass", label: "BAS", color: "#60a5fa" },
  { key: "lowMid", label: "LMD", color: "#2dd4bf" },
  { key: "mid", label: "MID", color: "#34d399" },
  { key: "presence", label: "PRS", color: "#fbbf24" },
  { key: "air", label: "AIR", color: "#f472b6" },
] as const;

const PITCH_KEYS: readonly { st: number; label: string; black?: boolean }[] = [
  { st: 0, label: "C" },
  { st: 1, label: "C#", black: true },
  { st: 2, label: "D" },
  { st: 3, label: "D#", black: true },
  { st: 4, label: "E" },
  { st: 5, label: "F" },
  { st: 6, label: "F#", black: true },
  { st: 7, label: "G" },
  { st: 8, label: "G#", black: true },
  { st: 9, label: "A" },
  { st: 10, label: "A#", black: true },
  { st: 11, label: "B" },
  { st: 12, label: "C'" },
];

const AUDIO_MOD_FX_TYPES = new Set(["mod.chorus", "mod.phaser", "mod.lfo"]);

const EXCITER_CV_MODES = new Set(["contact_cv", "energy_cv", "pos_cv"]);

function isExciterCvMode(n: NodeView): boolean {
  return n.type === "seq.exciter" && typeof n.raw.outputMode === "string" && EXCITER_CV_MODES.has(n.raw.outputMode);
}

function isOscNode(n: NodeView): boolean {
  if (n.type === "spectral.texture") {
    return !n.inputs.in;
  }
  if (isExciterCvMode(n)) return false;
  return (
    n.type.startsWith("osc.") ||
    n.type.startsWith("noise.") ||
    n.type.startsWith("phys.") ||
    n.type === "seq.notes" ||
    n.type === "seq.exciter" ||
    n.type === "audio.load"
  );
}

function isModNode(n: NodeView): boolean {
  if (AUDIO_MOD_FX_TYPES.has(n.type)) return false;
  if (isExciterCvMode(n)) return true;
  return n.type.startsWith("mod.") || n.type.startsWith("env.");
}

function isFxNode(n: NodeView): boolean {
  if (n.output) return false;
  if (n.type === "spectral.texture") {
    return Boolean(n.inputs.in);
  }
  return (
    n.type.startsWith("filter.") ||
    n.type.startsWith("distort.") ||
    n.type.startsWith("dyn.") ||
    n.type.startsWith("space.") ||
    n.type.startsWith("pitch.") ||
    n.type.startsWith("spectral.") ||
    n.type.startsWith("time.") ||
    AUDIO_MOD_FX_TYPES.has(n.type)
  );
}

function mainInputOf(n: NodeView): string | null {
  if (!n.def) return null;
  if (Object.hasOwn(n.def.inputs, "in")) return "in";
  return Object.keys(n.def.inputs)[0] ?? null;
}

function canSerialSwap(first: NodeView | undefined, second: NodeView | undefined): boolean {
  if (!first || !second || first.output || second.output) return false;
  const inA = mainInputOf(first);
  const inB = mainInputOf(second);
  if (!inA || !inB) return false;
  const prevId = first.inputs[inA];
  const bSrc = second.inputs[inB];
  return typeof prevId === "string" && prevId.length > 0 && bSrc === first.id;
}

interface MixSlotLink {
  mixId: string;
  slot: number;
  gainKey: string;
  gainDb: number;
}

function findMixSlotForSource(nodes: readonly NodeView[], sourceId: string): MixSlotLink | null {
  let curId = sourceId;
  for (let depth = 0; depth < 5; depth++) {
    for (const n of nodes) {
      if (n.type !== "mix.layers") continue;
      for (let slot = 1; slot <= 16; slot++) {
        if (n.inputs[`in${slot}`] === curId) {
          const gainKey = `gain${slot}`;
          const rawG = n.raw[gainKey];
          if (rawG !== undefined && typeof rawG !== "number") return null;
          return { mixId: n.id, slot, gainKey, gainDb: typeof rawG === "number" ? rawG : 0 };
        }
      }
    }
    const next = nodes.find((n) => !n.output && n.type !== "mix.layers" && n.inputs.in === curId);
    if (!next) break;
    curId = next.id;
  }
  return null;
}

function paramShortName(paramName: string, doc: string): string {
  return SHORT_PARAM_LABELS[paramName] ?? shortLabel(doc).slice(0, 8).toUpperCase();
}

function fxAccentOf(type: string): string {
  if (type.startsWith("filter.")) return "#fbbf24";
  if (type.startsWith("spectral.")) return "#c084fc";
  if (type.startsWith("space.")) return "#38bdf8";
  if (type.startsWith("distort.")) return "#f472b6";
  if (type.startsWith("dyn.")) return "#34d399";
  return "#a78bfa";
}

function fxMixReadout(n: NodeView): string {
  const raw = n.raw.wet ?? n.raw.mix ?? n.raw.depth ?? n.raw.hyperMix;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return `${Math.round(raw * 100)}%`;
  }
  if (n.type === "dyn.limiter") {
    const c = typeof n.raw.ceiling === "number" ? n.raw.ceiling : -1;
    return `${c.toFixed(1)}dB`;
  }
  return "ON";
}

/** 任意のローカル WAV 波形から最もエネルギーの高い 1 周期を抽出し、8 次フーリエ近似の osc.wavetable formula を返す。 */
function extractSingleCycleFormula(left: Float64Array): string {
  const n = left.length;
  if (n < 32) return "sin(2*pi*x)";
  let peakIdx = 0;
  let peakVal = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(left[i]!);
    if (a > peakVal) {
      peakVal = a;
      peakIdx = i;
    }
  }
  // ピーク付近から最初の正方向ゼロクロスを探し、1周期 (48..512サンプル) を抽出
  let start = Math.max(1, peakIdx - 128);
  for (let i = start; i < Math.min(n - 64, peakIdx + 128); i++) {
    if (left[i - 1]! <= 0 && left[i]! > 0) {
      start = i;
      break;
    }
  }
  let end = Math.min(n - 1, start + 180);
  for (let i = start + 36; i < Math.min(n - 1, start + 512); i++) {
    if (left[i - 1]! <= 0 && left[i]! > 0) {
      end = i;
      break;
    }
  }
  const len = Math.max(32, end - start);
  // 8 次までの離散フーリエ係数（sin / cos）を計算
  const terms: { amp: number; expr: string }[] = [];
  let maxAmp = 1e-6;
  const rawCoefs: { k: number; a: number; b: number }[] = [];
  for (let k = 1; k <= 8; k++) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < len; i++) {
      const s = left[start + i]!;
      const ph = (2 * Math.PI * k * i) / len;
      re += s * Math.cos(ph);
      im += s * Math.sin(ph);
    }
    const a = (2 * re) / len;
    const b = (2 * im) / len;
    const mag = Math.hypot(a, b);
    if (mag > maxAmp) maxAmp = mag;
    rawCoefs.push({ k, a, b });
  }
  for (const c of rawCoefs) {
    const sn = c.b / maxAmp;
    const cn = c.a / maxAmp;
    if (Math.abs(sn) >= 0.08) {
      terms.push({ amp: Math.abs(sn), expr: `${sn >= 0 ? "" : "-"}${Math.abs(sn).toFixed(2)}*sin(${2 * c.k}*pi*x)` });
    }
    if (Math.abs(cn) >= 0.12) {
      terms.push({ amp: Math.abs(cn), expr: `${cn >= 0 ? "" : "-"}${Math.abs(cn).toFixed(2)}*cos(${2 * c.k}*pi*x)` });
    }
  }
  if (terms.length === 0) return "sin(2*pi*x)";
  terms.sort((x, y) => y.amp - x.amp);
  const picked = terms.slice(0, 6).map((t) => t.expr);
  return picked.join(" + ").replace(/\+ -/g, "- ");
}

type RackSubTab = "synth" | "fx" | "matrix";

export function RackScreen(): ReactNode {
  const { ui, engine } = useEditor();
  const doc = useDoc();
  const uiState = useUi();
  const { model, assets, editable, edit, transport } = useSession();
  const snap = useAudioSnapshot();

  const [subTab, setSubTab] = useState<RackSubTab>("synth");
  const [oscBSlotIdx, setOscBSlotIdx] = useState(1);
  const [noiseSlotIdx, setNoiseSlotIdx] = useState(0);
  const [heroFxIdx, setHeroFxIdx] = useState(0);
  const [activeModId, setActiveModId] = useState<string | null>(null);
  const [macroPage, setMacroPage] = useState(0);
  const [fxPage, setFxPage] = useState(0);
  const [selectedFxId, setSelectedFxId] = useState<string | null>(null);
  const [allParamsNodeId, setAllParamsNodeId] = useState<string | null>(null);

  const [armedModId, setArmedModId] = useState<string | null>(null);
  const [armedMacroName, setArmedMacroName] = useState<string | null>(null);
  const [exploreOpen, setExploreOpen] = useState(false);
  const [variationOpen, setVariationOpen] = useState(false);
  const [proMetersOpen, setProMetersOpen] = useState(false);
  const [pendingWav, setPendingWav] = useState<{ file: File; targetNode: NodeView | null; bayTitle: string } | null>(null);
  const [wavBusy, setWavBusy] = useState(false);
  const [wavErr, setWavErr] = useState<string | null>(null);
  const [mutateSeed, setMutateSeed] = useState(1);
  const [fxInsertOpen, setFxInsertOpen] = useState(false);
  const [fxChainOpen, setFxChainOpen] = useState(false);
  const [modAddOpen, setModAddOpen] = useState(false);
  const [oscAddOpen, setOscAddOpen] = useState(false);
  const [lockedIds, setLockedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [lastPitchKey, setLastPitchKey] = useState<number | null>(null);
  const fxBypassSnapshotRef = useRef<string[] | null>(null);

  useEffect(() => {
    if (!armedModId && !armedMacroName) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        setArmedModId(null);
        setArmedMacroName(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [armedModId, armedMacroName]);

  useEffect(() => {
    if (armedModId && !model.nodes.some((n) => n.id === armedModId)) {
      setArmedModId(null);
    }
  }, [armedModId, model.nodes]);

  useEffect(() => {
    if (armedMacroName && !model.params.some((p) => p.name === armedMacroName)) {
      setArmedMacroName(null);
    }
  }, [armedMacroName, model.params]);

  const allOscNodes = useMemo(() => model.nodes.filter(isOscNode), [model.nodes]);
  const noiseNodes = useMemo(() => allOscNodes.filter((n) => n.type.startsWith("noise.")), [allOscNodes]);
  const melodicOscNodes = useMemo(() => {
    const melodic = allOscNodes.filter((n) => !n.type.startsWith("noise."));
    return melodic.length > 0 ? melodic : allOscNodes;
  }, [allOscNodes]);

  const modNodes = useMemo(() => {
    const raw = model.nodes.filter(isModNode);
    const priority = (t: string): number => {
      if (t === "mod.function" || t === "mod.step") return 0;
      if (t === "env.curve" || t === "mod.cv" || t === "mod.remap") return 1;
      return 2;
    };
    return [...raw].sort((a, b) => priority(a.type) - priority(b.type));
  }, [model.nodes]);

  const fxNodes = useMemo(() => {
    const rawFx = model.nodes.filter(isFxNode);
    const order = model.compiled?.order;
    if (!order) return rawFx;
    const rank = new Map<string, number>();
    order.forEach((id, idx) => rank.set(id, idx));
    return [...rawFx].sort((a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999));
  }, [model.nodes, model.compiled]);

  const toggleableFxNodes = useMemo(() => fxNodes.filter((n) => n.type !== "dyn.limiter"), [fxNodes]);
  const anyFxEnabled = useMemo(() => toggleableFxNodes.some((n) => !n.disabled), [toggleableFxNodes]);

  // Bay 4（右上スロット）: 視覚特性が豊かな主役フィルタ／シェイパー／スペクトル・グレイン FX を優先昇格
  const heroFxCandidates = useMemo(() => {
    const priority = (t: string): number => {
      if (t === "filter.zplane" || t === "filter.dual" || t === "filter.corpus" || t === "filter.eq3" || t === "time.stutter") return 0;
      if (t === "distort.shaper" || t === "filter.biquad") return 1;
      if (t === "filter.exotic" || t.startsWith("filter.")) return 2;
      if (t === "spectral.warp" || t === "space.graindelay" || t === "space.diffuser") return 3;
      if (t === "dyn.limiter") return 9;
      return 4;
    };
    return [...toggleableFxNodes].sort((a, b) => priority(a.type) - priority(b.type));
  }, [toggleableFxNodes]);

  const oscANode = melodicOscNodes[0] ?? null;
  const safeOscBIdx = melodicOscNodes.length > 1 ? Math.max(1, Math.min(melodicOscNodes.length - 1, oscBSlotIdx)) : -1;
  const oscBNode = safeOscBIdx >= 1 ? melodicOscNodes[safeOscBIdx] ?? null : null;
  const noiseNode = noiseNodes.length > 0 ? noiseNodes[Math.min(noiseSlotIdx, noiseNodes.length - 1)] ?? null : null;
  const heroFxNode =
    heroFxCandidates.length > 0 ? heroFxCandidates[Math.min(heroFxIdx, heroFxCandidates.length - 1)] ?? null : null;

  // OSC A と OSC B を直接融合している spectral.morph / mix.morph を検出
  const abMorphNode = useMemo(() => {
    if (!oscANode || !oscBNode) return null;
    return (
      model.nodes.find((n) => {
        if (n.type === "spectral.morph") {
          return (
            (n.inputs.in === oscANode.id && n.inputs.in2 === oscBNode.id) ||
            (n.inputs.in === oscBNode.id && n.inputs.in2 === oscANode.id)
          );
        }
        if (n.type === "mix.morph") {
          return (
            (n.inputs.in1 === oscANode.id && n.inputs.in2 === oscBNode.id) ||
            (n.inputs.in1 === oscBNode.id && n.inputs.in2 === oscANode.id)
          );
        }
        return false;
      }) ?? null
    );
  }, [model.nodes, oscANode, oscBNode]);

  const activeModNode = useMemo(() => {
    if (modNodes.length === 0) return null;
    if (activeModId) {
      const found = modNodes.find((m) => m.id === activeModId);
      if (found) return found;
    }
    return modNodes[0]!;
  }, [modNodes, activeModId]);

  const modRows = useMemo(() => collectModMatrixRows(model), [model]);
  const bundle = useMemo(() => engine.getCurrent(), [engine, snap.version]);
  const activeBuf = useMemo(() => engine.getActiveBuffer(), [engine, snap.version]);
  const numericParams = useMemo(
    () => model.params.filter((p) => p.type === "number" || p.type === "int"),
    [model.params],
  );
  const macroPageCount = Math.max(1, Math.ceil(numericParams.length / 4));
  const safeMacroPage = Math.min(macroPage, macroPageCount - 1);
  const visibleMacros = numericParams.slice(safeMacroPage * 4, safeMacroPage * 4 + 4);

  const fxDeckNodes = toggleableFxNodes.length > 0 ? toggleableFxNodes : fxNodes;
  const fxPageCount = Math.max(1, Math.ceil(fxDeckNodes.length / 4));
  const safeFxPage = Math.min(fxPage, fxPageCount - 1);
  const visibleFxFaceplates = fxDeckNodes.slice(safeFxPage * 4, safeFxPage * 4 + 4);

  const allParamsNode = allParamsNodeId ? model.nodes.find((n) => n.id === allParamsNodeId) ?? null : null;

  const toggleLock = (nodeId: string): void => {
    setLockedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const handleMutate = (node: NodeView, mode: MutateMode): void => {
    const seed = mutateSeed;
    setMutateSeed((s) => s + 1);
    edit({
      label: `${node.id} を${mode === "bold" ? "大胆変異" : "微変異"}`,
      node: node.id,
      apply: (text) => mutateNodeParams(text, node, mode, seed),
    });
  };

  const handleBatchMutate = (mode: MutateMode): void => {
    if (!editable) return;
    const seed = mutateSeed;
    setMutateSeed((s) => s + 1);
    edit({
      label: `ロック外ノードを${mode === "bold" ? "大胆一括変異" : "一括変異"}`,
      apply: (text) => mutateMultipleNodes(text, model.nodes, lockedIds, mode, seed),
    });
  };

  const handleToggleAllFxBypass = (): void => {
    if (!editable || toggleableFxNodes.length === 0) return;
    if (anyFxEnabled) {
      const enabledIds = toggleableFxNodes.filter((n) => !n.disabled).map((n) => n.id);
      fxBypassSnapshotRef.current = enabledIds;
      edit({
        label: "FX 全バイパス (Dry 比較)",
        apply: (text) => {
          let cur = text;
          for (const id of enabledIds) cur = toggleNodeDisabled(cur, id);
          return cur;
        },
      });
    } else {
      const snapIds = fxBypassSnapshotRef.current;
      const toRestore =
        snapIds && snapIds.length > 0
          ? toggleableFxNodes.filter((n) => n.disabled && snapIds.includes(n.id)).map((n) => n.id)
          : toggleableFxNodes.filter((n) => n.disabled).map((n) => n.id);
      fxBypassSnapshotRef.current = null;
      if (toRestore.length === 0) return;
      edit({
        label: "FX 全バイパス解除 (Wet 復帰)",
        apply: (text) => {
          let cur = text;
          for (const id of toRestore) cur = toggleNodeDisabled(cur, id);
          return cur;
        },
      });
    }
  };

  const handleBindMod = (targetNode: NodeView, paramName: string, spec: NumberParamSpec, modId: string): void => {
    if (!editable || !modId || modId === targetNode.id) return;
    const raw = targetNode.raw[paramName];
    const parsed = parseModParam(raw, spec.default);
    const defaults = defaultModAmountForSpec(spec);
    const srcNode = model.nodes.find((n) => n.id === modId);
    const isStepSemi = srcNode?.type === "mod.step" && (srcNode.raw.mode === undefined || srcNode.raw.mode === "semitone");
    const defaultBipolar = isStepSemi
      ? true
      : srcNode?.type === "mod.function"
        ? srcNode.raw.bipolar === true
        : srcNode
          ? srcNode.type === "mod.cv" || srcNode.type === "mod.remap"
          : true;
    const newRoute: ModRouteDraft = {
      mod: modId,
      amount: isStepSemi && spec.curve === "exp" ? 1.0 : defaults.amount,
      source: "wave",
      curve: isStepSemi && spec.curve === "exp" ? "exp" : defaults.curve,
      bipolar: defaultBipolar,
      shape: 1,
    };
    const next = parsed
      ? { ...parsed, routes: [...parsed.routes, newRoute] }
      : { base: raw !== undefined ? raw : spec.default, routes: [newRoute] };
    edit({
      label: `変調割当: ${modId} → ${targetNode.id}.${paramName}`,
      node: targetNode.id,
      apply: (text) => setNodeValue(text, targetNode.id, paramName, serializeModParam(next)),
    });
    setArmedModId(null);
  };

  const handleBindMacro = (targetNode: NodeView, paramName: string, macroName: string): void => {
    if (!editable || !macroName) return;
    edit({
      label: `Macro 割当: $${macroName} → ${targetNode.id}.${paramName}`,
      node: targetNode.id,
      apply: (text) => bindMacroToNodeParam(text, macroName, targetNode.id, paramName),
    });
    setArmedMacroName(null);
  };

  const handleExposeMacro = (targetNode: NodeView, paramName: string, spec: NumberParamSpec): void => {
    if (!editable) return;
    const used = new Set(model.params.map((p) => p.name));
    const baseName = `${targetNode.id}_${paramName}`.replace(/[^a-zA-Z0-9_]/g, "");
    let name = /^[a-z]/.test(baseName) ? baseName : `m_${baseName}`;
    let n = 2;
    while (used.has(name)) {
      name = `${baseName}${n++}`;
    }
    const curVal = typeof targetNode.raw[paramName] === "number" ? (targetNode.raw[paramName] as number) : spec.default;
    const lo = spec.min ?? spec.hardMin ?? 0;
    const hi = spec.max ?? spec.hardMax ?? Math.max(lo + 1, curVal * 2 || 1);
    edit({
      label: `${targetNode.id}.${paramName} をマクロ $${name} へ公開`,
      node: targetNode.id,
      apply: (text) => {
        let cur = addGraphParam(text, name, {
          type: "number",
          value: curVal,
          min: lo,
          max: hi,
          ...(spec.unit ? { unit: spec.unit } : {}),
          label: paramShortName(paramName, spec.doc),
        });
        cur = setNodeValue(cur, targetNode.id, paramName, `$${name}`);
        return cur;
      },
    });
  };

  const handleMorphOscAB = (): void => {
    if (!editable || !oscANode || !oscBNode) return;
    edit({
      label: `OSC A (${oscANode.id}) ↔ OSC B (${oscBNode.id}) スペクトルモーフ統合`,
      apply: (text) => morphTwoSources(text, oscANode.id, oscBNode.id, "spectral").text,
    });
  };

  const handleKnobCommit = (): void => {
    if (ui.getState().autoPlayOnEdit) {
      engine.requestAutoAudition();
    }
  };

  const handleAddSourceAuto = (type: string): void => {
    if (!editable) return;
    edit({
      label: `${type} を追加してミックスへ自動合流`,
      apply: (text) => addSourceToMix(text, type).text,
    });
    setOscAddOpen(false);
  };

  const handleAddModQuick = (type: string): void => {
    if (!editable) return;
    let createdId: string | null = null;
    const needsInlineMotion = type === "mod.motion" && !model.compiled?.motion;
    edit({
      label: `${type} を追加`,
      apply: (text) => {
        const res = addNode(
          text,
          type,
          needsInlineMotion ? { values: { inlineKeys: "0:0, 0.2:1, 0.5:0" } } : undefined,
        );
        createdId = res.id;
        return res.text;
      },
    });
    setModAddOpen(false);
    if (createdId) {
      setActiveModId(createdId);
      setArmedModId(createdId);
    }
  };

  const handleInsertFx = (type: string): void => {
    if (!editable) return;
    edit({
      label: `${type} を FX ラック末尾へ挿入`,
      apply: (text) => insertFxBeforeOutput(text, type).text,
    });
    setFxInsertOpen(false);
  };

  const handleInsertFxChain = (presetId: string): void => {
    if (!editable) return;
    const preset = FX_CHAIN_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    edit({
      label: `FX チェーン「${preset.label}」を一括挿入`,
      apply: (text) => insertFxChainBeforeOutput(text, preset.steps).text,
    });
    setFxChainOpen(false);
  };

  const handleInsertParallelSplit = (mode: "parallel_send" | "multiband_split"): void => {
    if (!editable) return;
    edit({
      label: mode === "parallel_send" ? "並列 FX センド（Dry+Wet）を挿入" : "2 帯域マルチバンド分岐（Low Clean + High FX）を挿入",
      apply: (text) => insertParallelFxSplit(text, mode, "distort.shaper").text,
    });
  };

  const handleApplyDroppedWav = async (mode: "resynth" | "load" | "wt_formula"): Promise<void> => {
    if (!pendingWav || !editable) return;
    setWavBusy(true);
    setWavErr(null);
    try {
      const bytes = new Uint8Array(await pendingWav.file.arrayBuffer());
      if (mode === "wt_formula") {
        const decoded = decodeWav(bytes);
        if (!decoded.ok) {
          setWavErr(`WAV 解析失敗: ${decoded.error}`);
          return;
        }
        const formula = extractSingleCycleFormula(decoded.audio.left);
        const target = pendingWav.targetNode;
        edit({
          label: `WAV (${pendingWav.file.name}) から 1 周期 Wavetable 近似を適用`,
          apply: (text) => {
            if (target && target.type === "osc.wavetable") {
              return setNodeValue(text, target.id, "formula", formula);
            }
            const added = addSourceToMix(text, "osc.wavetable");
            return setNodeValue(added.text, added.id, "formula", formula);
          },
        });
        setPendingWav(null);
        return;
      }

      if (!transport.uploadWav) {
        setWavErr("サーバー WAV アップロード API が利用できない環境です（「WT 1周期近似」はオフライン動作可）。");
        return;
      }
      let bin = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
      }
      const wavBase64 = btoa(bin);
      const uploaded = await transport.uploadWav(pendingWav.file.name, wavBase64);
      if (mode === "resynth") {
        edit({
          label: `WAV (${uploaded.relPath}) を audio.load → osc.resynth として取り込み`,
          apply: (text) => {
            const loaded = addNode(text, "audio.load", { values: { file: uploaded.relPath } });
            const resynth = addSourceToMix(loaded.text, "osc.resynth", { values: { in: loaded.id } });
            return resynth.text;
          },
        });
      } else {
        edit({
          label: `WAV (${uploaded.relPath}) を audio.load レイヤーとして取り込み`,
          apply: (text) => {
            const added = addSourceToMix(text, "audio.load", { values: { file: uploaded.relPath } });
            return added.text;
          },
        });
      }
      setPendingWav(null);
    } catch (e) {
      setWavErr(e instanceof Error ? e.message : String(e));
    } finally {
      setWavBusy(false);
    }
  };

  const handleDuplicateNode = (node: NodeView, isSource: boolean): void => {
    if (!editable) return;
    edit({
      label: `${node.id} を複製`,
      apply: (text) => (isSource ? duplicateSourceToMix(text, node.id).text : duplicateNodes(text, [node.id]).text),
    });
  };

  const handleAddMacro = (): void => {
    if (!editable) return;
    const used = new Set(model.params.map((p) => p.name));
    let idx = 1;
    while (used.has(`macro${idx}`)) idx++;
    const name = `macro${idx}`;
    edit({
      label: `Macro $${name} を追加`,
      apply: (text) =>
        addGraphParam(text, name, {
          type: "number",
          value: 0.5,
          min: 0,
          max: 1,
          label: `Macro ${idx}`,
        }),
    });
  };

  const jumpToGraph = (nodeId: string): void => {
    ui.set({ screen: "graph", selection: [nodeId] });
  };

  const jumpToFxNode = (fxId: string): void => {
    setSelectedFxId(fxId);
    const idx = fxDeckNodes.findIndex((n) => n.id === fxId);
    if (idx >= 0) setFxPage(Math.floor(idx / 4));
    setSubTab("fx");
  };

  return (
    <main className="se-hw-rack" data-testid="rack-screen">
      <span className="se-hw-screw is-tl" aria-hidden />
      <span className="se-hw-screw is-tr" aria-hidden />
      <span className="se-hw-screw is-bl" aria-hidden />
      <span className="se-hw-screw is-br" aria-hidden />

      {/* 最上段：ハードウェアコンソールヘッダ（サブタブ＋ライブモニタ＋グローバル操作） */}
      <header className="se-hw-topbar">
        <div className="se-hw-topbar__left">
          <div className="se-hw-brand">
            <span className="se-hw-led is-cyan" aria-hidden />
            <strong className="se-hw-brand__title">Synth Rack</strong>
          </div>

          <div className="se-hw-subtabs" role="tablist" aria-label="シンセ画面切替">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "synth"}
              className={`se-hw-btn ${subTab === "synth" ? "is-active" : ""}`}
              data-testid="rack-subtab-synth"
              onClick={() => setSubTab("synth")}
            >
              OSC / SYNTH
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "fx"}
              className={`se-hw-btn ${subTab === "fx" ? "is-active" : ""}`}
              data-testid="rack-subtab-fx"
              onClick={() => setSubTab("fx")}
            >
              {`FX RACK (${fxNodes.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "matrix"}
              className={`se-hw-btn ${subTab === "matrix" ? "is-active" : ""}`}
              data-testid="rack-subtab-matrix"
              onClick={() => setSubTab("matrix")}
            >
              {`MATRIX (${modRows.length})`}
            </button>
          </div>
        </div>

        <RackLiveMonitor
          buffer={activeBuf}
          stats={bundle?.stats ?? null}
          renderMs={bundle?.renderMs ?? null}
          baseline={uiState.snapshotBaseline}
          onOpenProMeters={() => setProMetersOpen(true)}
        />

        {(armedModId || armedMacroName) && (
          <div className={`se-hw-armed-pill ${armedMacroName ? "is-macro" : ""}`} data-testid="armed-mod-banner">
            <span className="se-mono">
              {armedMacroName
                ? `Macro $${armedMacroName} 割当中 → ノブをクリック`
                : `~${armedModId} 割当中 → ノブをクリック`}
            </span>
            <button
              type="button"
              className="se-hw-x"
              onClick={() => {
                setArmedModId(null);
                setArmedMacroName(null);
              }}
            >
              ×
            </button>
          </div>
        )}

        <div className="se-hw-topbar__right">
          <button
            type="button"
            className={`se-hw-btn ${variationOpen ? "is-active" : ""}`}
            data-testid="rack-var-btn"
            title="3×3 バリエーション量産スタジオ（連打比較＆選択 WAV 一括書き出し）"
            onClick={() => {
              setExploreOpen(false);
              setVariationOpen((v) => !v);
            }}
          >
            3×3量産
          </button>
          {numericParams.length > 0 && (
            <button
              type="button"
              className={`se-hw-btn ${exploreOpen ? "is-active" : ""}`}
              data-testid="rack-explore-btn"
              title="現在のシンセの 6 パターンを自動生成・比較試聴・1 クリック適用"
              onClick={() => {
                setVariationOpen(false);
                setExploreOpen((v) => !v);
              }}
            >
              探索 6案
            </button>
          )}
          <button
            type="button"
            className="se-hw-btn"
            disabled={!editable}
            data-testid="rack-mutate-all"
            title="🔒ロックしていない OSC / MOD / FX をまとめて安全変異"
            onClick={() => handleBatchMutate("subtle")}
          >
            {`一括変異${lockedIds.size > 0 ? ` (🔒${lockedIds.size})` : ""}`}
          </button>
          <button
            type="button"
            className="se-hw-btn"
            disabled={!editable}
            data-testid="rack-mutate-all-bold"
            title="🔒ロックしていないノードをバンク・モードごと大胆変異"
            onClick={() => handleBatchMutate("bold")}
          >
            大胆
          </button>
          {toggleableFxNodes.length > 0 && (
            <button
              type="button"
              className={`se-hw-btn ${!anyFxEnabled ? "is-warn-on" : ""}`}
              disabled={!editable}
              data-testid="rack-fx-bypass-all"
              title={anyFxEnabled ? "最終リミッター以外の全 FX を一括バイパスして Dry 試聴比較" : "全 FX バイパスを解除して元の Wet 状態へ復帰"}
              onClick={handleToggleAllFxBypass}
            >
              {anyFxEnabled ? "全FX Bypass" : "Dry比較中"}
            </button>
          )}
        </div>
      </header>

      {/* メイン領域（完全ゼロスクロール・固定 1 画面） */}
      {subTab === "synth" && (
        <div className="se-hw-main" data-testid="rack-synth-view">
          {/* 上段：4 固定ベイ [OSC A | OSC B | NOISE | FILTER/HERO FX] */}
          <div className="se-hw-upper">
            {/* Bay 1: OSC A */}
            {oscANode ? (
              <SynthModuleBay
                bayLabel="OSC A"
                accent="#f472b6"
                node={oscANode}
                swapGroup="osc"
                duration={model.audio.duration}
                nodeBuffer={bundle?.output.nodeBuffers?.get(oscANode.id) ?? null}
                armedModId={armedModId}
                armedMacroName={armedMacroName}
                locked={lockedIds.has(oscANode.id)}
                knobColumns={4}
                maxKnobs={8}
                fmCandidates={allOscNodes.filter((o) => o.id !== oscANode.id)}
                mixSlot={findMixSlotForSource(model.nodes, oscANode.id)}
                onToggleLock={() => toggleLock(oscANode.id)}
                onBindMod={handleBindMod}
                onBindMacro={handleBindMacro}
                onExposeMacro={handleExposeMacro}
                onKnobCommit={handleKnobCommit}
                onMutate={handleMutate}
                onDuplicate={() => handleDuplicateNode(oscANode, true)}
                onJumpGraph={jumpToGraph}
                onOpenAllParams={() => setAllParamsNodeId(oscANode.id)}
                onDropWav={(file) => {
                  setWavErr(null);
                  setPendingWav({ file, targetNode: oscANode, bayTitle: "OSC A" });
                }}
              />
            ) : (
              <EmptySourceBay
                title="OSC A"
                accent="#f472b6"
                editable={editable}
                onAdd={handleAddSourceAuto}
                onDropWav={(file) => {
                  setWavErr(null);
                  setPendingWav({ file, targetNode: null, bayTitle: "OSC A" });
                }}
              />
            )}

            {/* Bay 2: OSC B（3台目以降はヘッダピルで切替＋新規音源追加＋A↔B モーフ統合） */}
            {oscBNode ? (
              <SynthModuleBay
                bayLabel={safeOscBIdx === 1 ? "OSC B" : `OSC ${String.fromCharCode(65 + safeOscBIdx)}`}
                accent="#38bdf8"
                node={oscBNode}
                swapGroup="osc"
                duration={model.audio.duration}
                nodeBuffer={bundle?.output.nodeBuffers?.get(oscBNode.id) ?? null}
                armedModId={armedModId}
                armedMacroName={armedMacroName}
                locked={lockedIds.has(oscBNode.id)}
                knobColumns={4}
                maxKnobs={8}
                fmCandidates={allOscNodes.filter((o) => o.id !== oscBNode.id)}
                mixSlot={findMixSlotForSource(model.nodes, oscBNode.id)}
                onToggleLock={() => toggleLock(oscBNode.id)}
                onBindMod={handleBindMod}
                onBindMacro={handleBindMacro}
                onExposeMacro={handleExposeMacro}
                onKnobCommit={handleKnobCommit}
                onMutate={handleMutate}
                onDuplicate={() => handleDuplicateNode(oscBNode, true)}
                onJumpGraph={jumpToGraph}
                onOpenAllParams={() => setAllParamsNodeId(oscBNode.id)}
                onDropWav={(file) => {
                  setWavErr(null);
                  setPendingWav({ file, targetNode: oscBNode, bayTitle: "OSC B" });
                }}
                slotExtra={
                  <div className="se-hw-slot-pills">
                    {oscANode && abMorphNode ? (
                      <label className="se-hw-ab-morph-mini" title={`${abMorphNode.id} (${abMorphNode.type}) で OSC A↔B を連続モーフ`}>
                        <span className="se-mono">A↔B</span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          disabled={!editable}
                          data-testid="rack-ab-morph-slider"
                          value={
                            typeof abMorphNode.raw[abMorphNode.type === "spectral.morph" ? "morph" : "pos"] === "number"
                              ? (abMorphNode.raw[abMorphNode.type === "spectral.morph" ? "morph" : "pos"] as number)
                              : 0.5
                          }
                          onChange={(e) => {
                            const key = abMorphNode.type === "spectral.morph" ? "morph" : "pos";
                            const v = Number(e.target.value);
                            edit({
                              label: `OSC A↔B モーフ変更 (${Math.round(v * 100)}%)`,
                              node: abMorphNode.id,
                              mergeKey: `node:${abMorphNode.id}:${key}`,
                              apply: (text) => setNodeValue(text, abMorphNode.id, key, v),
                            });
                          }}
                          onPointerUp={handleKnobCommit}
                        />
                      </label>
                    ) : oscANode ? (
                      <button
                        type="button"
                        className="se-hw-pill se-hw-pill--morph"
                        disabled={!editable}
                        data-testid="rack-morph-ab-btn"
                        title="OSC A と OSC B を spectral.morph で 1 クリック融合配線"
                        onClick={handleMorphOscAB}
                      >
                        ⚡モーフ
                      </button>
                    ) : null}
                    {melodicOscNodes.length > 2 &&
                      melodicOscNodes.slice(1).map((o, idx) => (
                        <button
                          key={o.id}
                          type="button"
                          className={`se-hw-pill ${safeOscBIdx === idx + 1 ? "is-active" : ""}`}
                          title={`${o.id} (${o.type}) を表示`}
                          onClick={() => setOscBSlotIdx(idx + 1)}
                        >
                          {String.fromCharCode(66 + idx)}
                        </button>
                      ))}
                    <div className="se-bar__popwrap">
                      <button
                        type="button"
                        className="se-hw-pill"
                        disabled={!editable}
                        data-testid="rack-add-osc-menu"
                        title="新しい音源を追加してミックスへ自動合流"
                        onClick={() => setOscAddOpen((v) => !v)}
                      >
                        +
                      </button>
                      {oscAddOpen && editable && (
                        <div className="se-popover se-popover--end se-hw-pop-menu" role="menu">
                          {QUICK_OSC_ADDS.map((item) => (
                            <button
                              key={item.type}
                              type="button"
                              className="se-menu-item"
                              data-testid={item.testId}
                              onClick={() => handleAddSourceAuto(item.type)}
                            >
                              <span>{item.label}</span>
                              <code className="se-param-id">{item.type}</code>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                }
              />
            ) : (
              <EmptySourceBay
                title="OSC B（空きスロット）"
                accent="#38bdf8"
                editable={editable}
                onAdd={handleAddSourceAuto}
                onDropWav={(file) => {
                  setWavErr(null);
                  setPendingWav({ file, targetNode: null, bayTitle: "OSC B" });
                }}
              />
            )}

            {/* Bay 3: NOISE 縦スリムストリップ */}
            <NoiseVerticalBay
              node={noiseNode}
              count={noiseNodes.length}
              activeIndex={Math.min(noiseSlotIdx, Math.max(0, noiseNodes.length - 1))}
              onCycle={() => setNoiseSlotIdx((i) => (i + 1) % Math.max(1, noiseNodes.length))}
              mixSlot={noiseNode ? findMixSlotForSource(model.nodes, noiseNode.id) : null}
              armedModId={armedModId}
              armedMacroName={armedMacroName}
              editable={editable}
              onAddNoise={() => handleAddSourceAuto("noise.synth")}
              onBindMod={handleBindMod}
              onBindMacro={handleBindMacro}
              onExposeMacro={handleExposeMacro}
              onKnobCommit={handleKnobCommit}
              onOpenAllParams={() => noiseNode && setAllParamsNodeId(noiseNode.id)}
            />

            {/* Bay 4: FILTER / HERO FX */}
            {heroFxNode ? (
              <SynthModuleBay
                bayLabel={heroFxNode.type.startsWith("filter.") ? "FILTER" : "FX FOCUS"}
                accent={fxAccentOf(heroFxNode.type)}
                node={heroFxNode}
                swapGroup={heroFxNode.type === "dyn.limiter" ? undefined : "fx"}
                duration={model.audio.duration}
                nodeBuffer={bundle?.output.nodeBuffers?.get(heroFxNode.id) ?? null}
                armedModId={armedModId}
                armedMacroName={armedMacroName}
                locked={lockedIds.has(heroFxNode.id)}
                knobColumns={3}
                maxKnobs={6}
                onToggleLock={() => toggleLock(heroFxNode.id)}
                onBindMod={handleBindMod}
                onBindMacro={handleBindMacro}
                onExposeMacro={handleExposeMacro}
                onKnobCommit={handleKnobCommit}
                onMutate={handleMutate}
                onDuplicate={() => handleDuplicateNode(heroFxNode, false)}
                onJumpGraph={jumpToGraph}
                onOpenAllParams={() => setAllParamsNodeId(heroFxNode.id)}
                slotExtra={
                  heroFxCandidates.length > 1 ? (
                    <div className="se-hw-slot-pills">
                      {heroFxCandidates.slice(0, 4).map((f, idx) => (
                        <button
                          key={f.id}
                          type="button"
                          className={`se-hw-pill ${Math.min(heroFxIdx, heroFxCandidates.length - 1) === idx ? "is-active" : ""}`}
                          title={`${f.id} (${f.type})`}
                          onClick={() => setHeroFxIdx(idx)}
                        >
                          {idx + 1}
                        </button>
                      ))}
                    </div>
                  ) : undefined
                }
              />
            ) : (
              <div className="se-hw-bay se-hw-bay--empty">
                <div className="se-hw-bay__head">
                  <span className="se-hw-bay__tag" style={{ color: "#fbbf24" }}>FILTER / FX</span>
                </div>
                <div className="se-hw-empty-body">
                  <p className="se-hw-empty-txt">フィルタ／主役 FX なし</p>
                  <div className="se-hw-empty-grid">
                    <button type="button" className="se-hw-btn" disabled={!editable} onClick={() => handleInsertFx("filter.zplane")}>
                      + Z-Plane
                    </button>
                    <button type="button" className="se-hw-btn" disabled={!editable} onClick={() => handleInsertFx("filter.dual")}>
                      + Dual Flt
                    </button>
                    <button type="button" className="se-hw-btn" disabled={!editable} onClick={() => handleInsertFx("spectral.warp")}>
                      + SpecWarp
                    </button>
                    <button type="button" className="se-hw-btn" disabled={!editable} onClick={() => handleInsertFx("space.graindelay")}>
                      + GrainDly
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 下段：3 固定ドック [MACROS (重量ダイヤル) | MOD DECK (タブ共有) | FX MINI CHAIN] */}
          <div className="se-hw-lower">
            {/* Dock 1: Flagship Macro Encoders */}
            <section className="se-hw-bay se-hw-macros" data-testid="rack-macros">
              <div className="se-hw-bay__head">
                <span className="se-hw-bay__tag" style={{ color: "#38bdf8" }}>MACROS</span>
                <span className="se-grow" />
                {macroPageCount > 1 && (
                  <div className="se-hw-slot-pills">
                    <button
                      type="button"
                      className="se-hw-pill"
                      disabled={safeMacroPage === 0}
                      onClick={() => setMacroPage((p) => Math.max(0, p - 1))}
                    >
                      ◀
                    </button>
                    <button
                      type="button"
                      className="se-hw-pill"
                      disabled={safeMacroPage >= macroPageCount - 1}
                      onClick={() => setMacroPage((p) => Math.min(macroPageCount - 1, p + 1))}
                    >
                      ▶
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="se-hw-pill"
                  disabled={!editable}
                  title="新しい Macro パラメータを追加"
                  onClick={handleAddMacro}
                >
                  +
                </button>
              </div>
              {visibleMacros.length === 0 ? (
                <div className="se-hw-empty-body">
                  <p className="se-hw-empty-txt">params なし</p>
                  <button type="button" className="se-hw-btn" disabled={!editable} onClick={handleAddMacro}>
                    + Macro 追加
                  </button>
                </div>
              ) : (
                <div className="se-hw-macros__grid">
                  {visibleMacros.map((p) => {
                    const v = typeof p.value === "number" ? p.value : 0;
                    const lo = p.min ?? 0;
                    const hi = p.max ?? Math.max(lo + 1, v * 2 || 1);
                    const isMacroArmed = armedMacroName === p.name;
                    return (
                      <div key={p.name} className="se-hw-macro-slot">
                        <SynthKnob
                          variant="macro"
                          size={46}
                          accent="#38bdf8"
                          label={(p.label ?? p.name).slice(0, 8)}
                          title={`Macro $${p.name}: ${p.label ?? p.name}`}
                          value={v}
                          defaultValue={v}
                          min={lo}
                          max={hi}
                          isInt={p.type === "int"}
                          disabled={!editable}
                          testId={`rack-macro-${p.name}`}
                          onCommit={handleKnobCommit}
                          onChange={(nextVal, merge) =>
                            edit({
                              label: `Macro $${p.name} の変更`,
                              ...(merge ? { mergeKey: `param:${p.name}` } : {}),
                              apply: (text) =>
                                setGraphParamValue(text, p.name, p.type === "int" ? Math.round(nextVal) : Number(nextVal.toFixed(4))),
                            })
                          }
                        />
                        {p.type === "number" && (
                          <button
                            type="button"
                            draggable={editable}
                            disabled={!editable}
                            className={`se-hw-macro-pin ${isMacroArmed ? "is-armed" : ""}`}
                            data-testid={`arm-macro-${p.name}`}
                            title={`$${p.name} を任意のノブへドラッグまたはクリック割当`}
                            onDragStart={(e: ReactDragEvent<HTMLButtonElement>) => {
                              e.dataTransfer.setData(MACRO_DRAG_MIME, p.name);
                              e.dataTransfer.effectAllowed = "link";
                            }}
                            onClick={() => {
                              setArmedModId(null);
                              setArmedMacroName(isMacroArmed ? null : p.name);
                            }}
                          >
                            ✥
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Dock 2: Shared Tabbed MOD Deck (Drag & Drop + Click Arm) */}
            <section className="se-hw-bay se-hw-mod-dock" data-testid="rack-mod-col">
              <div className="se-hw-bay__head">
                <div className="se-hw-mod-tabs">
                  {modNodes.map((m) => {
                    const isActive = activeModNode?.id === m.id;
                    const rCount = modRows.filter((r) => r.route.mod === m.id).length;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={`se-hw-btn se-hw-mod-tab ${isActive ? "is-active" : ""}`}
                        data-testid={`rack-mod-tab-${m.id}`}
                        onClick={() => setActiveModId(m.id)}
                      >
                        <span className="se-mono">{m.id}</span>
                        <span className="se-hw-mod-tab__cnt">{`(${rCount})`}</span>
                      </button>
                    );
                  })}

                  <div className="se-bar__popwrap">
                    <button
                      type="button"
                      className="se-hw-pill"
                      disabled={!editable}
                      data-testid="rack-add-mod-menu"
                      title="モジュレータを追加（Func / Step / LFO / MSEG / Remap）"
                      onClick={() => setModAddOpen((v) => !v)}
                    >
                      +
                    </button>
                    {modAddOpen && editable && (
                      <div className="se-popover se-hw-pop-menu" role="menu">
                        {QUICK_MOD_ADDS.map((item) => (
                          <button
                            key={item.type}
                            type="button"
                            className="se-menu-item"
                            data-testid={item.testId}
                            onClick={() => handleAddModQuick(item.type)}
                          >
                            <span>{item.label}</span>
                            <code className="se-param-id">{item.type}</code>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <span className="se-grow" />

                {activeModNode && (
                  <div className="se-hw-mod-actions">
                    <button
                      type="button"
                      draggable={editable}
                      disabled={!editable}
                      className={`se-hw-mod-drag ${armedModId === activeModNode.id ? "is-armed" : ""}`}
                      data-testid={`arm-mod-${activeModNode.id}`}
                      title="任意のノブへドラッグ＆ドロップ（またはクリック後にノブをクリック）して変調割当"
                      onDragStart={(e: ReactDragEvent<HTMLButtonElement>) => {
                        e.dataTransfer.setData(MOD_DRAG_MIME, activeModNode.id);
                        e.dataTransfer.setData("text/plain", activeModNode.id);
                        e.dataTransfer.effectAllowed = "link";
                      }}
                      onClick={() => setArmedModId(armedModId === activeModNode.id ? null : activeModNode.id)}
                    >
                      {armedModId === activeModNode.id
                        ? `✥ ${activeModNode.id} 割当中…`
                        : `✥ ${activeModNode.id} ドラッグ割当`}
                    </button>
                    <ModuleSwapSelect node={activeModNode} group="mod" editable={editable} />
                    <button
                      type="button"
                      className="se-hw-pill"
                      title="全パラメータを表示"
                      onClick={() => setAllParamsNodeId(activeModNode.id)}
                    >
                      ⋯
                    </button>
                  </div>
                )}
              </div>

              {activeModNode ? (
                <div className="se-hw-mod-body" data-testid={`rack-card-${activeModNode.id}`}>
                  <div className="se-hw-oled-wrap se-hw-oled-wrap--mod">
                    <ModuleVisualizer
                      node={activeModNode}
                      duration={model.audio.duration}
                      nodeBuffer={bundle?.output.nodeBuffers?.get(activeModNode.id) ?? null}
                      accent="#34d399"
                    />
                  </div>
                  <div className="se-hw-mod-knobs">
                    <NodeKnobGrid
                      node={activeModNode}
                      accent="#34d399"
                      columns={2}
                      maxKnobs={4}
                      knobSize={40}
                      armedModId={armedModId}
                      armedMacroName={armedMacroName}
                      onBindMod={handleBindMod}
                      onBindMacro={handleBindMacro}
                      onExposeMacro={handleExposeMacro}
                      onKnobCommit={handleKnobCommit}
                      onOpenAllParams={() => setAllParamsNodeId(activeModNode.id)}
                    />
                  </div>
                </div>
              ) : (
                <div className="se-hw-empty-body">
                  <p className="se-hw-empty-txt">モジュレータなし — 追加してノブへドラッグ割当できます</p>
                  <div className="se-hw-empty-grid">
                    {QUICK_MOD_ADDS.map((item) => (
                      <button
                        key={item.type}
                        type="button"
                        className="se-hw-btn"
                        disabled={!editable}
                        data-testid={item.testId}
                        onClick={() => handleAddModQuick(item.type)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Dock 3: FX Mini Chain Strip */}
            <section className="se-hw-bay se-hw-fx-mini" data-testid="rack-fx-col">
              <div className="se-hw-bay__head">
                <span className="se-hw-bay__tag" style={{ color: "#c084fc" }}>FX CHAIN</span>
                <span className="se-grow" />
                <div className="se-bar__popwrap">
                  <button
                    type="button"
                    className="se-hw-pill"
                    disabled={!editable}
                    data-testid="rack-fx-chain-btn"
                    title="定番シンセ FX チェーンを 1 クリックで末尾へ一括挿入"
                    onClick={() => {
                      setFxInsertOpen(false);
                      setFxChainOpen((v) => !v);
                    }}
                  >
                    ⚡チェーン
                  </button>
                  {fxChainOpen && editable && (
                    <div className="se-popover se-popover--end se-popover--up se-rack-fx-menu" role="menu" data-testid="rack-fx-chain-menu">
                      {FX_CHAIN_PRESETS.map((ch) => (
                        <button
                          key={ch.id}
                          type="button"
                          className="se-menu-item"
                          data-testid={`insert-chain-${ch.id}`}
                          onClick={() => handleInsertFxChain(ch.id)}
                        >
                          <span>{ch.label}</span>
                          <code className="se-param-id">{ch.desc}</code>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="se-bar__popwrap">
                  <button
                    type="button"
                    className="se-hw-pill"
                    disabled={!editable}
                    data-testid="rack-insert-fx-btn"
                    title="FX を末尾へ 1 クリック挿入"
                    onClick={() => {
                      setFxChainOpen(false);
                      setFxInsertOpen((v) => !v);
                    }}
                  >
                    +FX
                  </button>
                  {fxInsertOpen && editable && (
                    <div className="se-popover se-popover--end se-popover--up se-rack-fx-menu" role="menu" data-testid="rack-fx-menu">
                      {QUICK_FX_ITEMS.map((item) => (
                        <button
                          key={item.type}
                          type="button"
                          className="se-menu-item"
                          data-testid={`insert-fx-${item.type}`}
                          onClick={() => handleInsertFx(item.type)}
                        >
                          <span>{item.label}</span>
                          <code className="se-param-id">{item.type}</code>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button type="button" className="se-hw-link" onClick={() => setSubTab("fx")}>
                  詳細→
                </button>
              </div>

              <div className="se-hw-fx-mini__list">
                {fxNodes.length === 0 ? (
                  <p className="se-hw-empty-txt">FX なし（「+FX」から追加）</p>
                ) : (
                  fxNodes.map((fx) => (
                    <div
                      key={fx.id}
                      className={`se-hw-fx-mini__row ${fx.disabled ? "is-off" : ""}`}
                      onClick={() => jumpToFxNode(fx.id)}
                    >
                      <button
                        type="button"
                        className={`se-hw-led ${fx.disabled ? "is-off" : "is-on"}`}
                        disabled={!editable}
                        aria-label={`${fx.id} 有効切替`}
                        onClick={(e) => {
                          e.stopPropagation();
                          edit({
                            label: `${fx.id} のバイパス切替`,
                            node: fx.id,
                            apply: (text) => toggleNodeDisabled(text, fx.id),
                          });
                        }}
                      />
                      <span className="se-hw-fx-mini__name se-mono">{fx.id}</span>
                      <span className="se-hw-fx-mini__type se-mono">{fx.type.split(".")[1] ?? fx.type}</span>
                      <span className="se-hw-fx-mini__wet se-mono">{fxMixReadout(fx)}</span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* サブタブ 2：FX RACK（左:直列信号チェーン ＋ 右:2×2 ハードウェア FX フェイスプレート・スクロール 0） */}
      {subTab === "fx" && (
        <div className="se-hw-fx-view" data-testid="rack-fx-view">
          <aside className="se-hw-bay se-hw-fx-rail">
            <div className="se-hw-bay__head">
              <span className="se-hw-bay__tag" style={{ color: "#c084fc" }}>信号順</span>
              <span className="se-grow" />
              <div className="se-bar__popwrap">
                <button
                  type="button"
                  className="se-hw-btn is-active"
                  disabled={!editable}
                  data-testid="rack-insert-fx-btn"
                  onClick={() => {
                    setFxChainOpen(false);
                    setFxInsertOpen((v) => !v);
                  }}
                >
                  + FX
                </button>
                {fxInsertOpen && editable && (
                  <div className="se-popover se-rack-fx-menu" role="menu" data-testid="rack-fx-menu">
                    {QUICK_FX_ITEMS.map((item) => (
                      <button
                        key={item.type}
                        type="button"
                        className="se-menu-item"
                        data-testid={`insert-fx-${item.type}`}
                        onClick={() => handleInsertFx(item.type)}
                      >
                        <span>{item.label}</span>
                        <code className="se-param-id">{item.type}</code>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="se-hw-fx-rail__list">
              {fxNodes.map((fx, idx) => {
                const prev = idx > 0 ? fxNodes[idx - 1] : undefined;
                const next = idx < fxNodes.length - 1 ? fxNodes[idx + 1] : undefined;
                const canUp = editable && canSerialSwap(prev, fx);
                const canDown = editable && canSerialSwap(fx, next);
                const isSel = selectedFxId === fx.id;
                return (
                  <div
                    key={fx.id}
                    className={`se-hw-fx-rail__item ${isSel ? "is-selected" : ""} ${fx.disabled ? "is-off" : ""}`}
                    onClick={() => jumpToFxNode(fx.id)}
                  >
                    <span className="se-hw-fx-rail__idx se-mono">{idx + 1}</span>
                    <button
                      type="button"
                      className={`se-hw-led ${fx.disabled ? "is-off" : "is-on"}`}
                      disabled={!editable}
                      aria-label={`${fx.id} 有効切替`}
                      onClick={(e) => {
                        e.stopPropagation();
                        edit({
                          label: `${fx.id} のバイパス切替`,
                          node: fx.id,
                          apply: (text) => toggleNodeDisabled(text, fx.id),
                        });
                      }}
                    />
                    <div className="se-hw-fx-rail__meta">
                      <strong className="se-mono">{fx.id}</strong>
                      <span className="se-mono">{fx.type}</span>
                    </div>
                    <div className="se-hw-fx-rail__arrows" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="se-hw-pill"
                        disabled={!canUp}
                        data-testid={`fx-up-${fx.id}`}
                        title="上へ入替"
                        onClick={() =>
                          prev &&
                          edit({
                            label: `FX 順序入替: ${fx.id} ↑ ${prev.id}`,
                            apply: (text) => swapChainNodes(text, prev.id, fx.id),
                          })
                        }
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="se-hw-pill"
                        disabled={!canDown}
                        data-testid={`fx-down-${fx.id}`}
                        title="下へ入替"
                        onClick={() =>
                          next &&
                          edit({
                            label: `FX 順序入替: ${fx.id} ↓ ${next.id}`,
                            apply: (text) => swapChainNodes(text, fx.id, next.id),
                          })
                        }
                      >
                        ↓
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="se-bar__popwrap se-hw-fx-rail__foot">
              <div className="se-hw-split-btns">
                <button
                  type="button"
                  className="se-hw-btn"
                  disabled={!editable}
                  data-testid="fx-parallel-btn"
                  title="出力直前へ並列 FX センド（Dry + Wet ミックス）を 1 クリック挿入"
                  onClick={() => handleInsertParallelSplit("parallel_send")}
                >
                  ⚡並列センド
                </button>
                <button
                  type="button"
                  className="se-hw-btn"
                  disabled={!editable}
                  data-testid="fx-multiband-btn"
                  title="低域(<320Hz)クリーン維持＋高域のみ FX の 2 帯域分岐を 1 クリック挿入"
                  onClick={() => handleInsertParallelSplit("multiband_split")}
                >
                  ⚡帯域分岐
                </button>
              </div>
              <button
                type="button"
                className="se-hw-btn se-hw-full"
                disabled={!editable}
                data-testid="rack-fx-chain-btn"
                onClick={() => {
                  setFxInsertOpen(false);
                  setFxChainOpen((v) => !v);
                }}
              >
                ⚡ FX チェーンプリセット ▾
              </button>
              {fxChainOpen && editable && (
                <div className="se-popover se-popover--up se-rack-fx-menu" role="menu" data-testid="rack-fx-chain-menu">
                  {FX_CHAIN_PRESETS.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      className="se-menu-item"
                      data-testid={`insert-chain-${ch.id}`}
                      onClick={() => handleInsertFxChain(ch.id)}
                    >
                      <span>{ch.label}</span>
                      <code className="se-param-id">{ch.desc}</code>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>

          <div className="se-hw-fx-deck-wrap">
            {fxPageCount > 1 && (
              <div className="se-hw-fx-pager">
                <span className="se-mono">{`ページ ${safeFxPage + 1} / ${fxPageCount}（全 ${fxDeckNodes.length} FX）`}</span>
                <div className="se-hw-slot-pills">
                  <button type="button" className="se-hw-btn" disabled={safeFxPage === 0} onClick={() => setFxPage((p) => Math.max(0, p - 1))}>
                    ◀ 前
                  </button>
                  <button
                    type="button"
                    className="se-hw-btn"
                    disabled={safeFxPage >= fxPageCount - 1}
                    onClick={() => setFxPage((p) => Math.min(fxPageCount - 1, p + 1))}
                  >
                    次 ▶
                  </button>
                </div>
              </div>
            )}

            <div className="se-hw-fx-deck">
              {visibleFxFaceplates.map((fx) => (
                <SynthModuleBay
                  key={fx.id}
                  bayLabel={fx.id.toUpperCase()}
                  accent={fxAccentOf(fx.type)}
                  node={fx}
                  swapGroup={fx.type === "dyn.limiter" ? undefined : "fx"}
                  duration={model.audio.duration}
                  nodeBuffer={bundle?.output.nodeBuffers?.get(fx.id) ?? null}
                  armedModId={armedModId}
                  armedMacroName={armedMacroName}
                  locked={lockedIds.has(fx.id)}
                  knobColumns={0}
                  maxKnobs={6}
                  onToggleLock={() => toggleLock(fx.id)}
                  onBindMod={handleBindMod}
                  onBindMacro={handleBindMacro}
                  onExposeMacro={handleExposeMacro}
                  onKnobCommit={handleKnobCommit}
                  onMutate={handleMutate}
                  onDuplicate={() => handleDuplicateNode(fx, false)}
                  onJumpGraph={jumpToGraph}
                  onOpenAllParams={() => setAllParamsNodeId(fx.id)}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {/* サブタブ 3：MATRIX（全幅埋め込み Mod Matrix） */}
      {subTab === "matrix" && (
        <div className="se-hw-matrix-view" data-testid="rack-matrix-view">
          <ModMatrixPanel embedded />
        </div>
      )}

      {/* 最下段：コンパクト試聴バー ＋ 1 オクターブ試聴鍵盤（PC 鍵盤 Z..M & Web MIDI 連動） */}
      <footer className="se-hw-footer">
        <AuditionBar compact />
        <div className="se-hw-pad" role="group" aria-label="1 オクターブ試聴パッド" data-testid="rack-pitch-pad">
          <button
            type="button"
            className={`se-hw-pill ${uiState.keyboardPlay ? "is-active" : ""}`}
            data-testid="rack-kbd-toggle"
            title="PC キーボード (Z S X D C V G B H N J M ,) での 1 オクターブ試聴演奏を切替"
            onClick={() => ui.set({ keyboardPlay: !uiState.keyboardPlay })}
          >
            ⌨ Z–M
          </button>
          <div className="se-hw-pad__keys">
            {PITCH_KEYS.map((k) => {
              const isHit = (uiState.lastPlayedSemitone ?? lastPitchKey) === k.st;
              return (
                <button
                  key={k.st}
                  type="button"
                  className={`se-hw-pkey ${k.black ? "is-black" : "is-white"} ${isHit ? "is-hit" : ""}`}
                  data-testid={`pitch-key-${k.st}`}
                  title={`${k.label} (${k.st === 0 ? "原音" : `+${k.st} 半音`}) で即試聴`}
                  onClick={() => {
                    setLastPitchKey(k.st);
                    ui.set({ lastPlayedSemitone: k.st });
                    engine.triggerPitchedOneShot(k.st);
                  }}
                >
                  {k.label}
                </button>
              );
            })}
          </div>
        </div>
      </footer>

      {/* 3×3 バリエーション量産スタジオ オーバーレイ */}
      {variationOpen && (
        <div className="se-rack-matrix-overlay">
          <VariationStudioPanel
            baseText={doc.text}
            baseFileName={doc.name || "segraph.se.json"}
            model={model}
            assets={assets}
            partFiles={doc.partFiles}
            motionAsset={doc.motionAsset}
            editable={editable}
            transport={transport}
            onPreview={(buf, sr) => engine.previewBuffer(buf, sr)}
            onApplyText={(nextText, label) => {
              edit({ label, apply: () => nextText });
              engine.requestAutoAudition();
            }}
            onClose={() => setVariationOpen(false)}
          />
        </div>
      )}

      {/* クイック探索 (6案) オーバーレイ */}
      {exploreOpen && (
        <div className="se-rack-matrix-overlay">
          <RackExplorePanel
            text={doc.text}
            assets={assets}
            partFiles={doc.partFiles}
            motionAsset={doc.motionAsset}
            editable={editable}
            onClose={() => setExploreOpen(false)}
            onPreview={(c) => engine.previewBuffer(c.rendered.buffer, c.sampleRate)}
            onApply={(c) => {
              edit({
                label: `Rack クイック探索 候補 #${c.rank} を適用`,
                apply: (text) => {
                  let cur = text;
                  for (const [k, v] of Object.entries(c.params)) cur = setGraphParamValue(cur, k, v);
                  return cur;
                },
              });
              setTimeout(() => engine.play(0), 25);
            }}
          />
        </div>
      )}

      {/* 全パラメータ詳細オーバーレイ（1画面ゼロスクロールを崩さずに全パラメータへアクセス） */}
      {allParamsNode && (
        <div className="se-rack-matrix-overlay">
          <AllParamsDrawer
            node={allParamsNode}
            armedModId={armedModId}
            onBindMod={handleBindMod}
            onClose={() => setAllParamsNodeId(null)}
          />
        </div>
      )}

      {/* プロ音響診断モーダル（2D 位相スコープ＋2048-pt FFT＋ループシーム拡大鏡） */}
      {proMetersOpen && bundle && activeBuf && (
        <ProMetersModal
          buffer={activeBuf}
          sampleRate={bundle.graph.audio.sampleRate}
          loop={bundle.graph.audio.loop}
          stats={bundle.stats}
          referenceBuffer={uiState.referenceAudio?.buffer ?? null}
          referenceSampleRate={uiState.referenceAudio?.sampleRate ?? 48000}
          initialTab={bundle.graph.audio.loop ? "loop_seam" : "scope_fft"}
          onPreviewBuffer={(buf, sr) => engine.previewBuffer(buf, sr)}
          onClose={() => setProMetersOpen(false)}
        />
      )}

      {/* ローカル WAV ドロップ取り込みモーダル（B6: osc.resynth / audio.load / WT 1周期近似） */}
      {pendingWav && (
        <div className="se-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setPendingWav(null)}>
          <div className="se-modal se-hw-wav-choice" role="dialog" aria-label="WAV サンプル取り込み方法" data-testid="wav-drop-chooser">
            <div className="se-modal__head">
              <strong>{`${pendingWav.bayTitle} へ WAV を取り込み`}</strong>
              <Button size="sm" variant="ghost" onClick={() => setPendingWav(null)}>
                閉じる
              </Button>
            </div>
            <p className="se-mono" style={{ margin: "0 0 8px", fontSize: 11.5, color: "#7dd3fc" }}>
              {pendingWav.file.name}
            </p>
            {wavErr && <div className="se-browser__status is-err">{wavErr}</div>}
            <div className="se-hw-wav-choice__grid">
              <button
                type="button"
                className="se-export-card"
                disabled={wavBusy || !editable}
                data-testid="wav-choice-resynth"
                onClick={() => void handleApplyDroppedWav("resynth")}
              >
                <strong>osc.resynth 再合成</strong>
                <span>倍音・フォルマント解析で音程／伸縮自在なシンセ音源化（assets/ へ保存）</span>
              </button>
              <button
                type="button"
                className="se-export-card"
                disabled={wavBusy || !editable}
                data-testid="wav-choice-load"
                onClick={() => void handleApplyDroppedWav("load")}
              >
                <strong>audio.load レイヤー</strong>
                <span>生のフォーリー素材としてミックス層へそのまま合流（assets/ へ保存）</span>
              </button>
              <button
                type="button"
                className="se-export-card"
                disabled={wavBusy || !editable}
                data-testid="wav-choice-wt"
                onClick={() => void handleApplyDroppedWav("wt_formula")}
              >
                <strong>Wavetable 1周期近似</strong>
                <span>波形の主周期を 8 次フーリエ数式へ変換して osc.wavetable へ即時適用</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

// ---- 再利用サブコンポーネント群 --------------------------------------------------------------------

function ModuleSwapSelect({
  node,
  group,
  editable,
}: {
  node: NodeView;
  group: "osc" | "mod" | "fx";
  editable: boolean;
}): ReactNode {
  const { edit } = useSession();
  const choices = useMemo(() => {
    const base = HOT_SWAP_GROUPS[group];
    return base.includes(node.type) ? base : [node.type, ...base];
  }, [group, node.type]);

  if (!editable) return <span className="se-hw-type-ro se-mono">{node.type}</span>;

  return (
    <select
      className="se-hw-select se-mono"
      aria-label={`${node.id} のノード型をホットスワップ`}
      data-testid={`rack-swap-type-${node.id}`}
      value={node.type}
      title="配線を保ったまま別エンジンへホットスワップ"
      onChange={(e) => {
        const nextType = e.target.value;
        if (!nextType || nextType === node.type) return;
        edit({
          label: `${node.id} の型変更 (${node.type} → ${nextType})`,
          node: node.id,
          apply: (text) => swapNodeType(text, node.id, nextType),
        });
      }}
    >
      {choices.map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </select>
  );
}

function SynthModuleBay({
  bayLabel,
  accent,
  node,
  swapGroup,
  duration,
  nodeBuffer,
  armedModId,
  armedMacroName,
  locked,
  knobColumns,
  maxKnobs,
  fmCandidates,
  mixSlot,
  slotExtra,
  onToggleLock,
  onBindMod,
  onBindMacro,
  onExposeMacro,
  onKnobCommit,
  onMutate,
  onDuplicate,
  onJumpGraph,
  onOpenAllParams,
  onDropWav,
}: {
  bayLabel: string;
  accent: string;
  node: NodeView;
  swapGroup?: "osc" | "mod" | "fx";
  duration: number;
  nodeBuffer: StereoBuffer | null;
  armedModId: string | null;
  armedMacroName: string | null;
  locked: boolean;
  knobColumns: number;
  maxKnobs: number;
  fmCandidates?: readonly NodeView[];
  mixSlot?: MixSlotLink | null;
  slotExtra?: ReactNode;
  onToggleLock: () => void;
  onBindMod: (node: NodeView, paramName: string, spec: NumberParamSpec, modId: string) => void;
  onBindMacro: (node: NodeView, paramName: string, macroName: string) => void;
  onExposeMacro: (node: NodeView, paramName: string, spec: NumberParamSpec) => void;
  onKnobCommit: () => void;
  onMutate: (node: NodeView, mode: MutateMode) => void;
  onDuplicate: () => void;
  onJumpGraph: (nodeId: string) => void;
  onOpenAllParams: () => void;
  onDropWav?: (file: File) => void;
}): ReactNode {
  const { ui } = useEditor();
  const { editable, edit } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const [wavOver, setWavOver] = useState(false);
  const wavInputRef = useRef<HTMLInputElement>(null);

  const def = node.def;
  const miniPatches = MINI_PATCH_PRESETS[node.type];
  const supportsFmIn = def !== undefined && Object.hasOwn(def.inputs, "fmIn");
  const curFmSrc = node.inputs.fmIn ?? "";

  // 表示する重要 enum パラメータ（最大 2 個をコンパクトな 1 行へ）
  const keyEnums = useMemo<[string, EnumParamSpec][]>(() => {
    if (!def) return [];
    const skip = new Set(["lpgMode", "orbit"]); // ビジュアライザ内チップで操作可能
    return Object.entries(def.params)
      .filter((e): e is [string, EnumParamSpec] => e[1].kind === "enum" && !skip.has(e[0]))
      .slice(0, 2);
  }, [def]);

  return (
    <article
      className={`se-hw-bay ${node.disabled ? "is-disabled" : ""} ${locked ? "is-locked" : ""} ${wavOver ? "is-wav-drop" : ""}`}
      data-testid={`rack-card-${node.id}`}
      onDragOver={
        onDropWav
          ? (e: ReactDragEvent<HTMLElement>) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                if (!wavOver) setWavOver(true);
              }
            }
          : undefined
      }
      onDragLeave={onDropWav ? () => setWavOver(false) : undefined}
      onDrop={
        onDropWav
          ? (e: ReactDragEvent<HTMLElement>) => {
              setWavOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f && /\.wav$/i.test(f.name)) {
                e.preventDefault();
                onDropWav(f);
              }
            }
          : undefined
      }
    >
      {onDropWav && (
        <input
          ref={wavInputRef}
          type="file"
          accept=".wav,audio/wav"
          style={{ display: "none" }}
          data-testid={`rack-wav-input-${node.id}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onDropWav(f);
            e.target.value = "";
          }}
        />
      )}
      {/* Bay Header */}
      <div className="se-hw-bay__head">
        <button
          type="button"
          className={`se-hw-led ${node.disabled ? "is-off" : "is-on"}`}
          disabled={!editable}
          aria-label={`${node.id} 有効切替`}
          title={node.disabled ? "クリックで有効化" : "クリックでバイパス"}
          onClick={() =>
            edit({
              label: `${node.id} のバイパス切替`,
              node: node.id,
              apply: (text) => toggleNodeDisabled(text, node.id),
            })
          }
        />
        <span className="se-hw-bay__tag" style={{ color: accent }} title={`ノード ID: ${node.id}`}>
          {bayLabel}
        </span>

        {swapGroup ? (
          <ModuleSwapSelect node={node} group={swapGroup} editable={editable} />
        ) : (
          <span className="se-hw-type-ro se-mono">{node.type}</span>
        )}

        <span className="se-grow" />
        {slotExtra}

        <button
          type="button"
          className={`se-hw-pill ${locked ? "is-warn-on" : ""}`}
          data-testid={`rack-lock-${node.id}`}
          title={locked ? "ロック解除" : "一括変異からロック保護"}
          onClick={onToggleLock}
        >
          {locked ? "🔒" : "🔓"}
        </button>

        <div className="se-bar__popwrap">
          <button
            type="button"
            className="se-hw-pill"
            aria-label={`${node.id} メニュー`}
            title="変異・複製・ソロ・全パラメータ・グラフへ・削除"
            onClick={() => setMenuOpen((v) => !v)}
          >
            ⋯
          </button>
          {menuOpen && (
            <div className="se-popover se-popover--end se-hw-pop-menu" role="menu">
              <button
                type="button"
                className="se-menu-item"
                disabled={!editable}
                data-testid={`rack-mutate-${node.id}`}
                onClick={() => {
                  setMenuOpen(false);
                  onMutate(node, "subtle");
                }}
              >
                微変異 (Mutate)
              </button>
              <button
                type="button"
                className="se-menu-item"
                disabled={!editable}
                onClick={() => {
                  setMenuOpen(false);
                  onMutate(node, "bold");
                }}
              >
                大胆変異 (Bold)
              </button>
              <button
                type="button"
                className="se-menu-item"
                disabled={!editable}
                data-testid={`rack-dup-${node.id}`}
                onClick={() => {
                  setMenuOpen(false);
                  onDuplicate();
                }}
              >
                複製 (Duplicate)
              </button>
              <button
                type="button"
                className="se-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  ui.toggleSolo(node.id);
                }}
              >
                ソロ試聴 (S)
              </button>
              {onDropWav && (
                <button
                  type="button"
                  className="se-menu-item"
                  disabled={!editable}
                  data-testid={`rack-import-wav-${node.id}`}
                  onClick={() => {
                    setMenuOpen(false);
                    wavInputRef.current?.click();
                  }}
                >
                  WAV 取込 (Resynth/WT)…
                </button>
              )}
              <button
                type="button"
                className="se-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenAllParams();
                }}
              >
                全パラメータを開く…
              </button>
              <button
                type="button"
                className="se-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onJumpGraph(node.id);
                }}
              >
                グラフ画面で選択 ↗
              </button>
              <button
                type="button"
                className="se-menu-item"
                disabled={!editable}
                onClick={() => {
                  setMenuOpen(false);
                  edit({
                    label: `${node.id} の削除`,
                    apply: (text) => removeNode(text, node.id),
                  });
                }}
              >
                削除 ×
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Recessed OLED Display Window */}
      <div className="se-hw-oled-wrap">
        <ModuleVisualizer node={node} duration={duration} nodeBuffer={nodeBuffer} accent={accent} />
      </div>

      {/* Compact Control Strip (Key Enums + FM← + Mini Presets in 1 slim row) */}
      {(keyEnums.length > 0 || (supportsFmIn && fmCandidates && fmCandidates.length > 0) || (miniPatches && miniPatches.length > 0)) && (
        <div className="se-hw-strip">
          {keyEnums.map(([pName, spec]) => {
            const rawVal = getRawNodeParamValue(node.raw, pName, spec);
            const val = typeof rawVal === "string" ? rawVal : spec.default;
            return (
              <select
                key={pName}
                className="se-hw-select se-hw-select--xs se-mono"
                aria-label={`${node.id}.${pName}`}
                title={`${shortLabel(spec.doc)} (${pName})`}
                value={val}
                disabled={!editable}
                onChange={(e) =>
                  edit({
                    label: `${node.id}.${pName} の変更`,
                    node: node.id,
                    apply: (text) => setNodeValue(text, node.id, pName, e.target.value),
                  })
                }
              >
                {spec.values.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            );
          })}

          {supportsFmIn && fmCandidates && fmCandidates.length > 0 && (
            <select
              className="se-hw-select se-hw-select--xs se-mono"
              aria-label={`${node.id} FM 変調元`}
              data-testid={`rack-fm-select-${node.id}`}
              value={curFmSrc}
              disabled={!editable}
              title="外部オーディオレート FM 入力"
              onChange={(e) => {
                const src = e.target.value || null;
                const curAmt = typeof node.raw.fmAmount === "number" ? node.raw.fmAmount : 0;
                edit({
                  label: `${node.id}.fmIn 配線変更`,
                  node: node.id,
                  apply: (text) => {
                    let cur = connectInput(text, node.id, "fmIn", src);
                    if (src && curAmt <= 0 && node.raw.fmAmount === undefined) {
                      cur = setNodeValue(cur, node.id, "fmAmount", 1.2);
                    }
                    return cur;
                  },
                });
              }}
            >
              <option value="">FM:なし</option>
              {fmCandidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {`FM←${c.id}`}
                </option>
              ))}
            </select>
          )}

          {miniPatches && miniPatches.length > 0 && (
            <div className="se-hw-mini-chips" data-testid={`mini-patches-${node.id}`}>
              {miniPatches.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="se-hw-chip"
                  disabled={!editable}
                  data-testid={`mini-patch-${node.id}-${preset.id}`}
                  title={`ミニプリセット「${preset.label}」を 1 クリック適用`}
                  onClick={() =>
                    edit({
                      label: `${node.id} ミニプリセット (${preset.label})`,
                      node: node.id,
                      apply: (text) => {
                        let cur = text;
                        for (const [k, v] of Object.entries(preset.values)) {
                          cur = setNodeValue(cur, node.id, k, v);
                        }
                        return cur;
                      },
                    })
                  }
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* High-Density CNC Rotary Knob Grid */}
      <NodeKnobGrid
        node={node}
        accent={accent}
        columns={knobColumns}
        maxKnobs={maxKnobs}
        knobSize={knobColumns >= 5 ? 40 : 42}
        mixSlot={mixSlot}
        armedModId={armedModId}
        armedMacroName={armedMacroName}
        onBindMod={onBindMod}
        onBindMacro={onBindMacro}
        onExposeMacro={onExposeMacro}
        onKnobCommit={onKnobCommit}
        onOpenAllParams={onOpenAllParams}
      />
    </article>
  );
}

function extractMacroRef(raw: JsonValue | undefined): string | null {
  if (typeof raw === "string") {
    const m = /\$([a-z][a-zA-Z0-9_]*)/.exec(raw);
    return m ? m[1]! : null;
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const b = (raw as Record<string, JsonValue>).base;
    if (typeof b === "string") {
      const m = /\$([a-z][a-zA-Z0-9_]*)/.exec(b);
      return m ? m[1]! : null;
    }
  }
  return null;
}

function NodeKnobGrid({
  node,
  accent,
  columns,
  maxKnobs,
  knobSize,
  mixSlot = null,
  armedModId,
  armedMacroName = null,
  onBindMod,
  onBindMacro,
  onExposeMacro,
  onKnobCommit,
  onOpenAllParams,
}: {
  node: NodeView;
  accent: string;
  columns: number;
  maxKnobs: number;
  knobSize: number;
  mixSlot?: MixSlotLink | null;
  armedModId: string | null;
  armedMacroName?: string | null;
  onBindMod: (node: NodeView, paramName: string, spec: NumberParamSpec, modId: string) => void;
  onBindMacro?: (node: NodeView, paramName: string, macroName: string) => void;
  onExposeMacro?: (node: NodeView, paramName: string, spec: NumberParamSpec) => void;
  onKnobCommit?: () => void;
  onOpenAllParams?: () => void;
}): ReactNode {
  const { model, editable, edit } = useSession();
  const def = node.def;

  const numericSpecs = useMemo<[string, NumberParamSpec | IntParamSpec][]>(() => {
    if (!def) return [];
    const limit = mixSlot ? Math.max(1, maxKnobs - 1) : maxKnobs;
    const preferred = RACK_KEY_PARAMS[node.type];
    const picked: [string, NumberParamSpec | IntParamSpec][] = [];
    const seen = new Set<string>();
    if (preferred) {
      for (const k of preferred) {
        if (mixSlot && k === "gain") continue;
        const s = def.params[k];
        if (s && (s.kind === "number" || s.kind === "int")) {
          picked.push([k, s]);
          seen.add(k);
        }
        if (picked.length >= limit) break;
      }
    }
    if (picked.length < limit) {
      for (const [k, s] of Object.entries(def.params)) {
        if (seen.has(k) || k === "seed") continue;
        if (mixSlot && k === "gain") continue;
        if (s.kind === "number" || s.kind === "int") {
          picked.push([k, s]);
          seen.add(k);
        }
        if (picked.length >= limit) break;
      }
    }
    return picked;
  }, [def, node.type, maxKnobs, mixSlot]);

  const auxCandidates = useMemo(() => modSourceCandidates(model.nodes, node.id), [model.nodes, node.id]);
  const macroCandidates = useMemo(
    () => model.params.filter((p) => p.type === "number").map((p) => p.name),
    [model.params],
  );

  const totalKnobs = numericSpecs.length + (mixSlot ? 1 : 0);
  const effectiveCols = columns > 0 ? columns : totalKnobs <= 4 ? Math.max(2, totalKnobs) : totalKnobs <= 6 ? 3 : 4;

  return (
    <div
      className="se-hw-knob-grid"
      style={{ gridTemplateColumns: `repeat(${effectiveCols}, minmax(0, 1fr))` }}
    >
      {numericSpecs.map(([pName, spec]) => {
        const raw = node.raw[pName];
        const isInt = spec.kind === "int";
        const kind = isInt ? "const" : classifyParamValue(raw);
        const modParsed = !isInt && kind === "mod" ? parseModParam(raw, spec.default) : null;
        const baseRaw = modParsed ? modParsed.base : raw;
        const val = typeof baseRaw === "number" && Number.isFinite(baseRaw) ? baseRaw : spec.default;
        const min = spec.min ?? spec.hardMin ?? 0;
        const max = spec.max ?? spec.hardMax ?? Math.max(min + 1, spec.default * 2 || 1);
        const nonStaticKind =
          !isInt && kind !== "const" && kind !== "default" && !(modParsed && typeof modParsed.base === "number")
            ? kind
            : null;
        const macroBoundName = !isInt ? extractMacroRef(raw) : null;
        const canBind = !isInt && spec.animatable !== false && editable;

        return (
          <SynthKnob
            key={pName}
            size={knobSize}
            accent={accent}
            label={paramShortName(pName, spec.doc)}
            title={`${shortLabel(spec.doc)} (${node.id}.${pName})`}
            value={val}
            defaultValue={spec.default}
            min={min}
            max={max}
            unit={spec.unit}
            isInt={isInt}
            isExp={!isInt && spec.curve === "exp"}
            disabled={!editable}
            nonStaticKind={nonStaticKind}
            macroBoundName={macroBoundName}
            modParsed={modParsed}
            canBindMod={canBind}
            armedModId={armedModId && armedModId !== node.id ? armedModId : null}
            armedMacroName={canBind ? armedMacroName : null}
            auxCandidates={auxCandidates}
            macroCandidates={macroCandidates}
            testId={`rack-knob-${node.id}-${pName}`}
            onCommit={onKnobCommit}
            onOpenAllParams={onOpenAllParams}
            onChange={(nextVal, merge) => {
              const finalJson: JsonValue = modParsed
                ? serializeModParam({ ...modParsed, base: nextVal })
                : isInt
                  ? Math.round(nextVal)
                  : nextVal;
              edit({
                label: `${node.id}.${pName} の変更`,
                node: node.id,
                ...(merge ? { mergeKey: `node:${node.id}:${pName}` } : {}),
                apply: (text) => setNodeValue(text, node.id, pName, finalJson),
              });
            }}
            onReset={() => {
              const finalJson: JsonValue = modParsed
                ? serializeModParam({ ...modParsed, base: spec.default })
                : spec.default;
              edit({
                label: `${node.id}.${pName} を初期化`,
                node: node.id,
                apply: (text) => setNodeValue(text, node.id, pName, finalJson),
              });
            }}
            onBindModSource={
              canBind && !isInt ? (modId) => onBindMod(node, pName, spec, modId) : undefined
            }
            onBindMacro={
              canBind && !isInt && onBindMacro ? (macroName) => onBindMacro(node, pName, macroName) : undefined
            }
            onExposeMacro={
              canBind && !isInt && onExposeMacro ? () => onExposeMacro(node, pName, spec) : undefined
            }
            onUpdateModRoute={
              modParsed
                ? (routeIdx, patch, merge) => {
                    const nextRoutes =
                      patch === null
                        ? modParsed.routes.filter((_, k) => k !== routeIdx)
                        : modParsed.routes.map((r, k) => (k === routeIdx ? { ...r, ...patch } : r));
                    edit({
                      label: `${node.id}.${pName} 変調変更`,
                      node: node.id,
                      ...(merge ? { mergeKey: `mod:${node.id}:${pName}:${routeIdx}` } : {}),
                      apply: (text) => setNodeValue(text, node.id, pName, serializeModParam({ ...modParsed, routes: nextRoutes })),
                    });
                  }
                : undefined
            }
          />
        );
      })}

      {/* Mix 接続時の LEVEL (dB) ノブを同じ格子内へスマートに統合 */}
      {mixSlot && (
        <SynthKnob
          size={knobSize}
          accent={accent}
          label="LEVEL"
          title={`ミックス音量 (${mixSlot.mixId}.${mixSlot.gainKey})`}
          value={mixSlot.gainDb}
          defaultValue={0}
          min={-36}
          max={6}
          unit="dB"
          disabled={!editable}
          testId={`rack-mix-gain-${node.id}`}
          onCommit={onKnobCommit}
          onChange={(nextVal, merge) =>
            edit({
              label: `${mixSlot.mixId}.${mixSlot.gainKey} ミックス調整`,
              node: mixSlot.mixId,
              ...(merge ? { mergeKey: `node:${mixSlot.mixId}:${mixSlot.gainKey}` } : {}),
              apply: (text) => setNodeValue(text, mixSlot.mixId, mixSlot.gainKey, Number(nextVal.toFixed(1))),
            })
          }
        />
      )}
    </div>
  );
}

function NoiseVerticalBay({
  node,
  count,
  activeIndex,
  onCycle,
  mixSlot,
  armedModId,
  armedMacroName,
  editable,
  onAddNoise,
  onBindMod,
  onBindMacro,
  onExposeMacro,
  onKnobCommit,
  onOpenAllParams,
}: {
  node: NodeView | null;
  count: number;
  activeIndex: number;
  onCycle: () => void;
  mixSlot: MixSlotLink | null;
  armedModId: string | null;
  armedMacroName: string | null;
  editable: boolean;
  onAddNoise: () => void;
  onBindMod: (node: NodeView, paramName: string, spec: NumberParamSpec, modId: string) => void;
  onBindMacro: (node: NodeView, paramName: string, macroName: string) => void;
  onExposeMacro: (node: NodeView, paramName: string, spec: NumberParamSpec) => void;
  onKnobCommit: () => void;
  onOpenAllParams: () => void;
}): ReactNode {
  const { edit } = useSession();

  if (!node) {
    return (
      <section className="se-hw-bay se-hw-noise-bay is-empty">
        <div className="se-hw-bay__head">
          <span className="se-hw-bay__tag" style={{ color: "#a78bfa" }}>NOISE</span>
        </div>
        <div className="se-hw-empty-body">
          <button
            type="button"
            className="se-hw-btn"
            disabled={!editable}
            data-testid="rack-add-noise"
            onClick={onAddNoise}
          >
            + Noise
          </button>
        </div>
      </section>
    );
  }

  const def = node.def;
  const modelSpec = def?.params.model?.kind === "enum" ? def.params.model : def?.params.color?.kind === "enum" ? def.params.color : null;
  const modelKey = def?.params.model?.kind === "enum" ? "model" : def?.params.color?.kind === "enum" ? "color" : null;
  const modelVal = modelKey && typeof node.raw[modelKey] === "string" ? (node.raw[modelKey] as string) : (modelSpec?.default ?? "");

  return (
    <section className={`se-hw-bay se-hw-noise-bay ${node.disabled ? "is-disabled" : ""}`} data-testid={`rack-card-${node.id}`}>
      <div className="se-hw-bay__head">
        <button
          type="button"
          className={`se-hw-led ${node.disabled ? "is-off" : "is-on"}`}
          disabled={!editable}
          aria-label={`${node.id} 有効切替`}
          onClick={() =>
            edit({
              label: `${node.id} のバイパス切替`,
              node: node.id,
              apply: (text) => toggleNodeDisabled(text, node.id),
            })
          }
        />
        <span className="se-hw-bay__tag" style={{ color: "#a78bfa" }}>NOISE</span>
        {count > 1 && (
          <button type="button" className="se-hw-pill" onClick={onCycle} title="別のノイズ音源へ切替">
            {`${activeIndex + 1}/${count}`}
          </button>
        )}
      </div>

      {modelSpec && modelKey && (
        <select
          className="se-hw-select se-hw-select--xs se-mono se-hw-full"
          aria-label={`${node.id}.${modelKey}`}
          value={modelVal}
          disabled={!editable}
          onChange={(e) =>
            edit({
              label: `${node.id}.${modelKey} の変更`,
              node: node.id,
              apply: (text) => setNodeValue(text, node.id, modelKey, e.target.value),
            })
          }
        >
          {modelSpec.values.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      )}

      <div className="se-hw-noise-knobs">
        <NodeKnobGrid
          node={node}
          accent="#a78bfa"
          columns={1}
          maxKnobs={3}
          knobSize={38}
          mixSlot={mixSlot}
          armedModId={armedModId}
          armedMacroName={armedMacroName}
          onBindMod={onBindMod}
          onBindMacro={onBindMacro}
          onExposeMacro={onExposeMacro}
          onKnobCommit={onKnobCommit}
          onOpenAllParams={onOpenAllParams}
        />
      </div>

      <button type="button" className="se-hw-pill se-hw-full" onClick={onOpenAllParams}>
        詳細…
      </button>
    </section>
  );
}

function EmptySourceBay({
  title,
  accent,
  editable,
  onAdd,
  onDropWav,
}: {
  title: string;
  accent: string;
  editable: boolean;
  onAdd: (type: string) => void;
  onDropWav?: (file: File) => void;
}): ReactNode {
  const [wavOver, setWavOver] = useState(false);
  return (
    <section
      className={`se-hw-bay se-hw-bay--empty ${wavOver ? "is-wav-drop" : ""}`}
      onDragOver={
        onDropWav
          ? (e: ReactDragEvent<HTMLElement>) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                if (!wavOver) setWavOver(true);
              }
            }
          : undefined
      }
      onDragLeave={onDropWav ? () => setWavOver(false) : undefined}
      onDrop={
        onDropWav
          ? (e: ReactDragEvent<HTMLElement>) => {
              setWavOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f && /\.wav$/i.test(f.name)) {
                e.preventDefault();
                onDropWav(f);
              }
            }
          : undefined
      }
    >
      <div className="se-hw-bay__head">
        <span className="se-hw-bay__tag" style={{ color: accent }}>{title}</span>
      </div>
      <div className="se-hw-empty-body">
        <p className="se-hw-empty-txt">クリックで音源を追加（WAV ドロップで取込可）</p>
        <div className="se-hw-empty-grid">
          {QUICK_OSC_ADDS.slice(0, 8).map((item) => (
            <button
              key={item.type}
              type="button"
              className="se-hw-btn"
              disabled={!editable}
              data-testid={item.testId}
              onClick={() => onAdd(item.type)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function ModuleVisualizer({
  node,
  duration,
  nodeBuffer,
  accent,
}: {
  node: NodeView;
  duration: number;
  nodeBuffer: StereoBuffer | null;
  accent: string;
}): ReactNode {
  if (node.type === "osc.wavetable") return <WavetableVisualizer node={node} />;
  if (node.type === "osc.vector") return <VectorPadEditor node={node} />;
  if (node.type === "osc.westcoast") return <WestCoastVisualizer node={node} />;
  if (node.type === "osc.subharmonic") return <SubharmonicVisualizer node={node} />;
  if (node.type === "seq.notes") return <NoteSeqEditor node={node} duration={duration} />;
  if (node.type === "env.curve") return <MsegCurveEditor node={node} duration={duration} />;
  if (node.type === "env.adsr" || node.type === "env.decay") return <AdsrCurveEditor node={node} duration={duration} />;
  if (node.type === "mod.step") return <StepSequencerEditor node={node} />;
  if (node.type === "mod.function") return <FunctionCvVisualizer node={node} />;
  if (node.type === "filter.dual" || node.type === "filter.exotic") return <DualFilterVisualizer node={node} />;
  if (node.type === "filter.eq3" || node.type === "filter.biquad") {
    return <InteractiveEqVisualizer node={node} nodeBuffer={nodeBuffer} />;
  }
  if (node.type === "filter.zplane") return <ZPlaneVisualizer node={node} />;
  if (node.type === "filter.corpus") return <CorpusVisualizer node={node} />;
  if (node.type === "time.stutter") return <StutterVisualizer node={node} duration={duration} />;
  if (node.type === "distort.shaper") return <WaveShaperVisualizer node={node} />;
  return <NodeOledScope node={node} buffer={nodeBuffer} accent={accent} />;
}

/** 専用ビジュアライザを持たない OSC / MOD / FX ノード向けのライブ OLED 波形トレース。 */
function NodeOledScope({
  node,
  buffer,
  accent,
}: {
  node: NodeView;
  buffer: StereoBuffer | null;
  accent: string;
}): ReactNode {
  const path = useMemo(() => {
    if (!buffer || buffer.length === 0) return "";
    const isMod = node.type.startsWith("mod.") || node.type.startsWith("env.");
    const w = 296;
    const h = 72;
    const pts: string[] = [];
    const count = 96;
    if (isMod) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < buffer.length; i += Math.max(1, Math.floor(buffer.length / 256))) {
        const v = buffer.left[i]!;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const span = Math.max(1e-4, hi - lo);
      for (let k = 0; k < count; k++) {
        const idx = Math.min(buffer.length - 1, Math.floor((k / (count - 1)) * (buffer.length - 1)));
        const norm = (buffer.left[idx]! - lo) / span;
        const x = 8 + (k / (count - 1)) * (w - 16);
        const y = h - 8 - norm * (h - 16);
        pts.push(`${k === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
      }
      return pts.join(" ");
    }
    // オーディオノードは波形エンベロープを描画
    const step = Math.max(1, Math.floor(buffer.length / count));
    const top: string[] = [];
    const bot: string[] = [];
    let maxP = 0.1;
    for (let i = 0; i < buffer.length; i += 8) {
      const a = Math.abs(buffer.left[i]!);
      if (a > maxP) maxP = a;
    }
    for (let k = 0; k < count; k++) {
      let pk = 0;
      const start = k * step;
      const end = Math.min(buffer.length, start + step);
      for (let i = start; i < end; i++) {
        const v = Math.max(Math.abs(buffer.left[i]!), Math.abs(buffer.right[i]!));
        if (v > pk) pk = v;
      }
      const x = (8 + (k / (count - 1)) * (w - 16)).toFixed(1);
      const center = 41;
      const amp = Math.min(1, pk / maxP) * 22;
      top.push(`${k === 0 ? "M" : "L"}${x},${(center - amp).toFixed(1)}`);
      bot.unshift(`L${x},${(center + amp).toFixed(1)}`);
    }
    return `${top.join(" ")} ${bot.join(" ")} Z`;
  }, [buffer, node.type]);

  const isMod = node.type.startsWith("mod.") || node.type.startsWith("env.");

  return (
    <div className="se-hw-node-scope">
      <svg viewBox="0 0 296 72" preserveAspectRatio="none" className="se-hw-node-scope__svg">
        <title>{`${node.id} (${node.type}) ライブ出力プレビュー`}</title>
        {path ? (
          isMod ? (
            <path d={path} fill="none" stroke={accent} strokeWidth={2} vectorEffect="non-scaling-stroke" />
          ) : (
            <path d={path} fill={`${accent}44`} stroke={accent} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
          )
        ) : (
          <line x1={8} y1={36} x2={288} y2={36} stroke="rgba(148,163,184,0.28)" strokeDasharray="3,3" strokeWidth={1} />
        )}
      </svg>
      <span className="se-hw-node-scope__tag se-mono">{`${node.id} · ${node.type}`}</span>
    </div>
  );
}

// ---- 全パラメータ詳細ドロワー（1 画面を崩さずに全項目・数式・boolean へアクセス） ----------------

function AllParamsDrawer({
  node,
  armedModId,
  onBindMod,
  onClose,
}: {
  node: NodeView;
  armedModId: string | null;
  onBindMod: (node: NodeView, paramName: string, spec: NumberParamSpec, modId: string) => void;
  onClose: () => void;
}): ReactNode {
  const { editable, edit } = useSession();
  const def = node.def;
  if (!def) return null;

  const setVal = (pName: string, val: JsonValue | undefined, merge = false): void => {
    edit({
      label: `${node.id}.${pName} の変更`,
      node: node.id,
      ...(merge ? { mergeKey: `node:${node.id}:${pName}` } : {}),
      apply: (text) => setNodeValue(text, node.id, pName, val),
    });
  };

  return (
    <div className="se-floating-panel se-floating-panel--matrix" role="dialog" aria-label={`${node.id} 全パラメータ`} data-testid="rack-all-params-drawer">
      <div className="se-floating-panel__head">
        <strong className="se-mono">{`${node.id} (${node.type})`}</strong>
        <span className="se-grow" />
        <Button size="sm" variant="ghost" iconStart="x" aria-label="閉じる" onClick={onClose} />
      </div>
      <div className="se-floating-panel__body se-hw-all-params">
        {Object.entries(def.params).map(([pName, spec]: [string, ParamSpec]) => {
          const raw = getRawNodeParamValue(node.raw, pName, spec);
          if (spec.kind === "enum") {
            const val = typeof raw === "string" ? raw : spec.default;
            return (
              <div key={pName} className="se-rack-param">
                <span className="se-rack-param__name">{`${shortLabel(spec.doc)} (${pName})`}</span>
                <Select size="sm" value={val} disabled={!editable} options={spec.values} onChange={(e) => setVal(pName, e.target.value)} />
              </div>
            );
          }
          if (spec.kind === "bool") {
            const checked = typeof raw === "boolean" ? raw : spec.default;
            return (
              <div key={pName} className="se-rack-param">
                <span className="se-rack-param__name">{`${shortLabel(spec.doc)} (${pName})`}</span>
                <Switch checked={checked} disabled={!editable} aria-label={pName} onChange={(v) => setVal(pName, v)} />
              </div>
            );
          }
          if (spec.kind === "int" || spec.kind === "number") {
            const isInt = spec.kind === "int";
            const kind = isInt ? "const" : classifyParamValue(raw);
            const modParsed = !isInt && kind === "mod" ? parseModParam(raw, spec.default) : null;
            const baseRaw = modParsed ? modParsed.base : raw;
            const numVal = typeof baseRaw === "number" ? baseRaw : spec.default;
            const min = spec.min ?? spec.hardMin ?? 0;
            const max = spec.max ?? spec.hardMax ?? Math.max(min + 1, spec.default * 2 || 1);
            const canMod = !isInt && editable && armedModId !== null && armedModId !== node.id && spec.animatable !== false;
            return (
              <div key={pName} className="se-rack-param se-rack-param--col">
                <div className="se-rack-param__head">
                  <span className="se-rack-param__name">{`${shortLabel(spec.doc)} (${pName})`}</span>
                  <span className="se-grow" />
                  {canMod && !isInt && armedModId && (
                    <button type="button" className="se-tiny-btn is-mod-on" onClick={() => onBindMod(node, pName, spec, armedModId)}>
                      +割当
                    </button>
                  )}
                  <span className="se-mono se-caption">{`${isInt ? Math.round(numVal) : Number(numVal.toFixed(3))}${spec.unit ?? ""}`}</span>
                </div>
                <input
                  type="range"
                  className="se-slider"
                  min={min}
                  max={isInt ? Math.min(max, min + 1000) : max}
                  step={isInt ? 1 : Number(((max - min) / 200).toPrecision(2)) || 0.01}
                  value={Math.max(min, Math.min(max, numVal))}
                  disabled={!editable}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    const nextVal: JsonValue = modParsed
                      ? serializeModParam({ ...modParsed, base: n })
                      : isInt
                        ? Math.round(n)
                        : Number(n.toFixed(4));
                    setVal(pName, nextVal, true);
                  }}
                />
              </div>
            );
          }
          return null;
        })}
      </div>
    </div>
  );
}

// ---- クイック探索 (6 案) パネル --------------------------------------------------------------------

function RackExplorePanel({
  text,
  assets,
  partFiles,
  motionAsset,
  editable,
  onClose,
  onPreview,
  onApply,
}: {
  text: string;
  assets: ReadonlyMap<string, DecodedAudio>;
  partFiles?: Readonly<Record<string, string>>;
  motionAsset?: ParsedMotionData;
  editable: boolean;
  onClose: () => void;
  onPreview: (c: ExploredGraphCandidate) => void;
  onApply: (c: ExploredGraphCandidate) => void;
}): ReactNode {
  const buildExploreOpts = (seedVal: number) => {
    const audioAssets: Record<string, DecodedAudio> = {};
    for (const [k, v] of assets) audioAssets[k] = v;
    const audioLoader = (relPath: string) => {
      const hit = audioAssets[relPath];
      return hit ? ({ ok: true, audio: hit } as const) : ({ ok: false, message: `音声が見つかりません: ${relPath}` } as const);
    };
    const partLoader =
      partFiles && Object.keys(partFiles).length > 0
        ? (relPath: string) => {
            const hit = partFiles[relPath];
            return hit !== undefined
              ? ({ ok: true, text: hit, resolvedKey: relPath } as const)
              : ({ ok: false, message: `外部部品が見つかりません: ${relPath}` } as const);
          }
        : undefined;
    return {
      count: 6,
      seed: seedVal,
      audioAssets,
      audioLoader,
      ...(partLoader ? { partLoader } : {}),
      ...(motionAsset ? { motionAsset } : {}),
    };
  };
  const [seed, setSeed] = useState(1);
  const [candidates, setCandidates] = useState<readonly ExploredGraphCandidate[]>(() => {
    const res = exploreGraphParams(text, buildExploreOpts(1));
    return res.ok ? res.candidates : [];
  });
  const [err, setErr] = useState<string | null>(null);

  const reroll = (nextSeed: number): void => {
    setErr(null);
    const res = exploreGraphParams(text, buildExploreOpts(nextSeed));
    if (!res.ok) {
      setErr(res.error ?? "探索に失敗しました");
      setCandidates([]);
    } else {
      setCandidates(res.candidates);
    }
  };

  return (
    <div className="se-floating-panel se-floating-panel--matrix" role="dialog" aria-label="クイック探索" data-testid="rack-explore-panel">
      <div className="se-floating-panel__head">
        <strong>クイック探索（6 案）</strong>
        <span className="se-grow" />
        <Button
          size="sm"
          variant="secondary"
          data-testid="rack-explore-reroll"
          onClick={() => {
            const next = seed + 1;
            setSeed(next);
            reroll(next);
          }}
        >
          {`再探索 (#${seed + 1})`}
        </Button>
        <Button size="sm" variant="ghost" iconStart="x" aria-label="閉じる" onClick={onClose} />
      </div>
      <div className="se-floating-panel__body">
        {err && <p className="se-empty">{err}</p>}
        {candidates.length === 0 && !err ? (
          <p className="se-empty">探索可能な数値 params がありません。</p>
        ) : (
          <div className="se-explore-list">
            {candidates.map((c) => (
              <div key={c.id} className="se-explore-card" data-testid={`rack-explore-item-${c.rank}`}>
                <div className="se-explore-card__head">
                  <strong>{`#${c.rank}`}</strong>
                  <Badge tone={c.score >= 85 ? "primary" : c.score >= 70 ? "neutral" : "danger"}>
                    {`${c.score} ${c.grade}`}
                  </Badge>
                  <span className="se-caption se-mono">{`${c.stats.summary.lufs.toFixed(1)} LUFS`}</span>
                  <span className="se-grow" />
                  <Button size="sm" variant="ghost" onClick={() => onPreview(c)}>
                    ▶
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!editable}
                    data-testid={`rack-explore-apply-${c.rank}`}
                    onClick={() => onApply(c)}
                  >
                    適用
                  </Button>
                </div>
                <div className="se-explore-card__params">
                  {Object.entries(c.params).map(([k, v]) => (
                    <span key={k} className="se-explore-param">
                      {`${k}=${v}`}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---- 上部：ライブ波形／オシロスコープ＆6 帯域 LED＆ステレオ相関モニタ ------------------------------

function computeStereoCorrelation(buffer: StereoBuffer | null): number | null {
  if (!buffer || buffer.length === 0) return null;
  let sumLR = 0;
  let sumLL = 0;
  let sumRR = 0;
  const step = Math.max(1, Math.floor(buffer.length / 4096));
  for (let i = 0; i < buffer.length; i += step) {
    const l = buffer.left[i]!;
    const r = buffer.right[i]!;
    sumLR += l * r;
    sumLL += l * l;
    sumRR += r * r;
  }
  const denom = Math.sqrt(sumLL * sumRR);
  if (denom < 1e-12) return 1;
  return Math.max(-1, Math.min(1, sumLR / denom));
}

function RackLiveMonitor({
  buffer,
  stats,
  renderMs,
  baseline,
  onOpenProMeters,
}: {
  buffer: StereoBuffer | null;
  stats: AudioStats | null;
  renderMs: number | null;
  baseline: { slot: string; score: number; lufs: number } | null;
  onOpenProMeters?: () => void;
}): ReactNode {
  const [scopeMode, setScopeMode] = useState<"wave" | "scope">("wave");
  const score = useMemo(() => (stats ? evaluateAudioScore(stats) : null), [stats]);
  const correlation = useMemo(() => computeStereoCorrelation(buffer), [buffer]);

  const wavePath = useMemo(() => {
    if (!buffer || buffer.length === 0) return "";
    const w = 104;
    const h = 22;
    const mid = h / 2;
    if (scopeMode === "scope") {
      let peakIdx = 0;
      let peakVal = 0;
      for (let i = 0; i < buffer.length; i += 4) {
        const v = Math.abs((buffer.left[i]! + buffer.right[i]!) * 0.5);
        if (v > peakVal) {
          peakVal = v;
          peakIdx = i;
        }
      }
      const winLen = Math.min(buffer.length, 360);
      let start = Math.max(0, Math.min(buffer.length - winLen, peakIdx - Math.floor(winLen * 0.25)));
      const searchEnd = Math.min(buffer.length - winLen, start + 180);
      for (let i = Math.max(1, start); i < searchEnd; i++) {
        const prev = (buffer.left[i - 1]! + buffer.right[i - 1]!) * 0.5;
        const cur = (buffer.left[i]! + buffer.right[i]!) * 0.5;
        if (prev <= 0 && cur > 0) {
          start = i;
          break;
        }
      }
      const scale = peakVal > 1e-4 ? (mid - 2) / Math.max(0.25, peakVal) : mid - 2;
      const pts: string[] = [];
      const count = 80;
      for (let k = 0; k < count; k++) {
        const idx = Math.min(buffer.length - 1, start + Math.floor((k / (count - 1)) * (winLen - 1)));
        const sample = (buffer.left[idx]! + buffer.right[idx]!) * 0.5;
        const x = ((k / (count - 1)) * (w - 20)).toFixed(1);
        const y = (mid - Math.max(-(mid - 1), Math.min(mid - 1, sample * scale))).toFixed(1);
        pts.push(`${k === 0 ? "M" : "L"}${x},${y}`);
      }
      return pts.join(" ");
    }

    const buckets = 44;
    const step = Math.max(1, Math.floor(buffer.length / buckets));
    const topPts: string[] = [];
    const botPts: string[] = [];
    for (let b = 0; b < buckets; b++) {
      let peak = 0;
      const start = b * step;
      const end = Math.min(buffer.length, start + step);
      for (let i = start; i < end; i++) {
        const v = Math.max(Math.abs(buffer.left[i]!), Math.abs(buffer.right[i]!));
        if (v > peak) peak = v;
      }
      const x = ((b / (buckets - 1)) * (w - 20)).toFixed(1);
      const amp = Math.min(1, peak) * (mid - 2);
      topPts.push(`${b === 0 ? "M" : "L"}${x},${(mid - amp).toFixed(1)}`);
      botPts.unshift(`L${x},${(mid + amp).toFixed(1)}`);
    }
    return `${topPts.join(" ")} ${botPts.join(" ")} Z`;
  }, [buffer, scopeMode]);

  if (!stats) return null;
  const s = stats.summary;
  const tpWarn = s.truePeakDbtp > -0.3;
  const corrVal = correlation ?? 1;
  const corrWarn = corrVal < 0;
  const corrPct = (corrVal + 1) * 50;

  return (
    <div className="se-hw-monitor" data-testid="rack-live-monitor">
      <button
        type="button"
        className="se-hw-monitor__scope"
        data-testid="rack-scope-toggle"
        title={scopeMode === "wave" ? "クリックで拡大オシロスコープ表示へ切替" : "クリックで全体波形表示へ戻す"}
        onClick={() => setScopeMode((m) => (m === "wave" ? "scope" : "wave"))}
      >
        <svg viewBox="0 0 104 22" aria-label={scopeMode === "wave" ? "出力波形ミニプレビュー" : "拡大オシロスコープ"}>
          <line x1={0} y1={11} x2={104} y2={11} stroke="rgba(148,163,184,0.2)" strokeWidth={1} />
          {wavePath &&
            (scopeMode === "scope" ? (
              <path d={wavePath} fill="none" stroke="#f472b6" strokeWidth={1.35} />
            ) : (
              <path d={wavePath} fill="rgba(56, 189, 248, 0.5)" stroke="#38bdf8" strokeWidth={0.85} />
            ))}
        </svg>
        <span className="se-hw-scope-tag se-mono">{scopeMode === "scope" ? "OSC" : "WAV"}</span>
      </button>

      <div className="se-hw-monitor__bands" title="6 帯域スペクトルバランス (SUB/BASS/LMID/MID/PRES/AIR)">
        {BAND_COLORS.map((b) => {
          const pct = Math.min(100, Math.round((s.bands[b.key] ?? 0) * 100));
          return (
            <div key={b.key} className="se-hw-band" title={`${b.label}: ${pct}%`}>
              <div className="se-hw-band__fill" style={{ height: `${Math.max(10, pct)}%`, background: b.color }} />
            </div>
          );
        })}
      </div>

      <div
        className={`se-hw-corr ${corrWarn ? "is-warn" : ""}`}
        data-testid="rack-corr-meter"
        title={`ステレオ位相相関 (${corrVal >= 0 ? "+" : ""}${corrVal.toFixed(2)})`}
      >
        <div className="se-hw-corr__bar">
          <div className="se-hw-corr__zero" />
          <div className="se-hw-corr__dot" style={{ left: `${Math.max(5, Math.min(95, corrPct)).toFixed(1)}%` }} />
        </div>
        <span className="se-mono">{`φ${corrVal >= 0 ? "+" : ""}${corrVal.toFixed(2)}`}</span>
      </div>

      <div className="se-hw-monitor__nums se-mono">
        <span>{`${s.lufs.toFixed(1)} LUFS`}</span>
        <span className={tpWarn ? "is-warn" : undefined}>{`TP ${s.truePeakDbtp.toFixed(1)}`}</span>
        {score && (
          <span className="se-hw-score">{`${score.score} ${score.grade}`}</span>
        )}
        {baseline && score && (
          <span className="se-rack-delta" data-testid="rack-snap-delta" title={`スナップショット ${baseline.slot} との差分`}>
            {`vs ${baseline.slot}: ${score.score - baseline.score >= 0 ? "+" : ""}${score.score - baseline.score}pt`}
          </span>
        )}
        {renderMs !== null && <span className="se-hw-ms">{`${renderMs.toFixed(0)}ms`}</span>}
      </div>
      {onOpenProMeters && (
        <button
          type="button"
          className="se-hw-pill"
          data-testid="rack-pro-meters-btn"
          title="2D 位相ベクトルスコープ・2048-pt 対数 FFT・ループシーム拡大鏡を開く"
          onClick={onOpenProMeters}
        >
          FFT
        </button>
      )}
    </div>
  );
}
