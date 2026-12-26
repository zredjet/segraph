// Smart Mutate（安全変異エンジン）— 破綻しない範囲でシンセ・FX パラメータを確率的に探索。

import {
  Prng,
  getRawNodeParamValue,
  setNodeValue,
  type EnumParamSpec,
  type IntParamSpec,
  type JsonValue,
  type NumberParamSpec,
  type ParamSpec,
} from "@segraph/core";
import { classifyParamValue, type NodeView } from "./graph";
import { parseModParam, serializeModParam } from "./mod";

export type MutateMode = "subtle" | "bold";

const CURATED_MUTATE_PARAMS: Readonly<Record<string, readonly string[]>> = {
  "osc.wavetable": ["bank", "morph", "warpMode", "warp", "detune", "spread", "unison", "fmAmount"],
  "osc.spectral": ["shape", "morph", "formantShift", "inharmonic", "spectralComb", "oddEven", "spectralBlur", "detune", "spread"],
  "osc.granular": ["source", "pos", "grainSize", "density", "spray", "pitchSpread", "chord", "envShape", "reverseProb", "stereo"],
  "osc.swarm": ["mode", "voices", "spreadPitch", "drift", "driftRate", "harmonicTilt", "fmAmount", "stereo"],
  "osc.vector": ["nw", "ne", "sw", "se", "x", "y", "orbit", "orbitRate", "orbitDepth", "detune", "spread", "fmAmount"],
  "osc.karplus": ["exciter", "sustain", "damping", "brightness", "stiffness", "position", "detune", "stereo"],
  "osc.westcoast": ["modRatio", "fmIndex", "folds", "symmetry", "lpgMode", "lpgDecay", "unison", "detune", "spread", "fmAmount"],
  "osc.subharmonic": ["mode", "freq", "subMix", "subSine", "brass", "dropDepth", "dropTime", "drive", "spread"],
  "osc.resynth": ["freq", "pos", "frames", "bright", "warp", "detune", "spread"],
  "noise.synth": ["model", "pitch", "decay", "tone", "density", "stereo", "seed"],
  "filter.exotic": ["mode", "freq", "res", "drive", "fat", "wet"],
  "filter.dual": ["routing", "type1", "freq1", "res1", "drive1", "type2", "freq2", "res2", "drive2", "linkOffset", "morph", "wet"],
  "filter.zplane": ["shapeA", "shapeB", "morph", "shift", "spread", "qScale", "drive", "wet"],
  "filter.corpus": ["material", "tune", "decay", "brightness", "inharmonic", "hitPos", "ratio", "bleed", "width", "wet"],
  "filter.eq3": ["lowFreq", "lowGain", "midFreq", "midGain", "midQ", "highFreq", "highGain"],
  "distort.shaper": ["mode", "drive", "asym", "filterPos", "filterMode", "filterFreq", "filterQ", "wet"],
  "spectral.warp": ["mode", "amount", "shift", "rootFreq", "chord", "wet", "seed"],
  "time.stutter": ["mode", "rate", "accel", "sliceMs", "pitchStep", "reverseProb", "filterSweep", "decay", "wet", "seed"],
  "dyn.ott": ["depth", "time", "upward", "downward", "lowGain", "midGain", "highGain"],
  "space.hyper": ["hyperRate", "hyperDetune", "hyperMix", "dimSize", "dimMix"],
  "space.diffuser": ["mode", "size", "density", "feedback", "pitchShift", "pitchMix", "modDepth", "damp", "wet"],
  "space.graindelay": ["delayTime", "grainSize", "density", "pitchShift", "reverseProb", "spray", "feedback", "damp", "stereo", "wet", "seed"],
  "mod.remap": ["op", "steps", "rate", "slew", "scale", "offset", "curve"],
  "mod.step": ["preset", "rate", "gate", "glide", "swing"],
  "mod.function": ["mode", "gravity", "cycles", "damping", "curve", "smooth", "seed"],
  "mod.cv": ["wave", "rate", "phase", "smooth"],
  "env.curve": ["preset", "rate", "floor"],
  "env.adsr": ["decay", "sustain", "release", "curve"],
  "env.decay": ["decay", "curve"],
};

const SKIP_GENERIC_PARAMS = new Set([
  "gain",
  "makeup",
  "ceiling",
  "outGain",
  "channel",
  "loop",
  "formula",
  "start",
  "end",
  "breakAt",
  "preDelay",
  "fadeOut",
  "sustainTime",
  "monoBelow",
  "dcBlock",
]);

function mutateNumber(val: number, spec: NumberParamSpec, mode: MutateMode, rng: Prng): number {
  const min = spec.min ?? spec.hardMin ?? 0;
  const max = spec.max ?? spec.hardMax ?? Math.max(min + 1, spec.default * 2 || 1);
  const hardMin = spec.hardMin ?? min;
  const hardMax = spec.hardMax ?? max;
  const strength = mode === "bold" ? 0.42 : 0.16;

  let next: number;
  if (spec.curve === "exp" && min > 0 && max > min) {
    const logMin = Math.log(min);
    const logMax = Math.log(max);
    const logCur = Math.log(Math.max(min, Math.min(max, val > 0 ? val : spec.default || min)));
    const delta = (rng.nextFloat() * 2 - 1) * (logMax - logMin) * strength;
    next = Math.exp(Math.max(logMin, Math.min(logMax, logCur + delta)));
  } else {
    const span = max - min;
    const delta = (rng.nextFloat() * 2 - 1) * span * strength;
    next = Math.max(min, Math.min(max, val + delta));
  }
  const clamped = Math.max(hardMin, Math.min(hardMax, next));
  if (Math.abs(clamped) >= 100) return Math.round(clamped);
  return Number(clamped.toFixed(3));
}

function mutateInt(val: number, spec: IntParamSpec, name: string, mode: MutateMode, rng: Prng): number {
  const min = spec.min ?? spec.hardMin ?? 0;
  const max = spec.max ?? spec.hardMax ?? Math.max(min + 10, spec.default * 2 || 10);
  if (name === "seed") {
    return Math.max(min, Math.min(max, Math.floor(rng.nextFloat() * Math.min(9999, Math.max(10, max - min))) + min));
  }
  const span = Math.max(1, max - min);
  const radius = Math.max(1, Math.round(span * (mode === "bold" ? 0.4 : 0.2)));
  const delta = Math.round((rng.nextFloat() * 2 - 1) * radius);
  const next = Math.max(min, Math.min(max, val + (delta === 0 ? (rng.nextFloat() > 0.5 ? 1 : -1) : delta)));
  return Math.round(next);
}

function mutateEnum(cur: string, spec: EnumParamSpec, name: string, rng: Prng): string {
  const pool =
    name === "preset" ? spec.values.filter((v) => v !== "free") : spec.values;
  if (pool.length <= 1) return cur;
  const others = pool.filter((v) => v !== cur);
  const list = others.length > 0 ? others : pool;
  return list[Math.floor(rng.nextFloat() * list.length)] ?? cur;
}

/**
 * 1 ノードのパラメータを安全範囲内で確率的に変異させる（CST 最小差分）。
 * 変調オブジェクトは base 値のみを変異させ、$式や tween/keys は破壊しない。
 */
export function mutateNodeParams(text: string, node: NodeView, mode: MutateMode, seed: number): string {
  const def = node.def;
  if (!def || node.output) return text;

  const rng = new Prng((seed ^ 0x9e3779b9) >>> 0);
  const curated = CURATED_MUTATE_PARAMS[node.type];
  const entries: [string, ParamSpec][] = curated
    ? curated
        .map((k): [string, ParamSpec] | null => {
          const s = def.params[k];
          return s ? [k, s] : null;
        })
        .filter((x): x is [string, ParamSpec] => x !== null)
    : Object.entries(def.params).filter(([k]) => !SKIP_GENERIC_PARAMS.has(k));

  let curText = text;
  let mutatedCount = 0;

  for (const [pName, spec] of entries) {
    // fmAmount は fmIn が接続されている場合だけ変異
    if (pName === "fmAmount" && !node.inputs.fmIn) continue;

    const raw: JsonValue | undefined = getRawNodeParamValue(node.raw, pName, spec);
    const kind = classifyParamValue(raw);

    // $式や時間カーブは壊さない
    if (kind === "expr" || kind === "tween" || kind === "keys") continue;

    if (spec.kind === "enum") {
      if (mode !== "bold") continue;
      if (rng.nextFloat() > 0.55) continue;
      const curVal = typeof raw === "string" ? raw : spec.default;
      const nextVal = mutateEnum(curVal, spec, pName, rng);
      if (nextVal !== curVal) {
        curText = setNodeValue(curText, node.id, pName, nextVal);
        mutatedCount++;
      }
      continue;
    }

    if (spec.kind === "int") {
      if (pName === "unison" && mode === "subtle") continue;
      if (mode === "subtle" && pName !== "seed" && rng.nextFloat() > 0.45) continue;
      const curVal = typeof raw === "number" ? Math.round(raw) : spec.default;
      const nextVal = mutateInt(curVal, spec, pName, mode, rng);
      if (nextVal !== curVal) {
        curText = setNodeValue(curText, node.id, pName, nextVal);
        mutatedCount++;
      }
      continue;
    }

    if (spec.kind === "number") {
      const prob = mode === "bold" ? 0.85 : 0.65;
      if (rng.nextFloat() > prob) continue;

      if (kind === "mod") {
        const parsed = parseModParam(raw, spec.default);
        if (parsed && typeof parsed.base === "number") {
          const nextBase = mutateNumber(parsed.base, spec, mode, rng);
          curText = setNodeValue(curText, node.id, pName, serializeModParam({ ...parsed, base: nextBase }));
          mutatedCount++;
        }
        continue;
      }

      const curVal = typeof raw === "number" ? raw : spec.default;
      const nextVal = mutateNumber(curVal, spec, mode, rng);
      if (Math.abs(nextVal - curVal) > 1e-6) {
        curText = setNodeValue(curText, node.id, pName, nextVal);
        mutatedCount++;
      }
    }
  }

  // 確率で 0 件だった場合、最初の編集可能数値パラメータを確実に 1 つ変異
  if (mutatedCount === 0) {
    for (const [pName, spec] of entries) {
      if (spec.kind !== "number") continue;
      const raw = node.raw[pName];
      const kind = classifyParamValue(raw);
      if (kind === "expr" || kind === "tween" || kind === "keys") continue;
      if (kind === "mod") {
        const parsed = parseModParam(raw, spec.default);
        if (parsed && typeof parsed.base === "number") {
          curText = setNodeValue(
            curText,
            node.id,
            pName,
            serializeModParam({ ...parsed, base: mutateNumber(parsed.base, spec, mode, rng) }),
          );
          break;
        }
      } else {
        const curVal = typeof raw === "number" ? raw : spec.default;
        curText = setNodeValue(curText, node.id, pName, mutateNumber(curVal, spec, mode, rng));
        break;
      }
    }
  }

  return curText;
}

/** ロック対象・リミッター・出力ノードを除外し、複数ノードをまとめて 1 回の安全変異で更新する。 */
export function mutateMultipleNodes(
  text: string,
  nodes: readonly NodeView[],
  lockedIds: ReadonlySet<string>,
  mode: MutateMode,
  seed: number,
): string {
  let cur = text;
  let idx = 0;
  for (const node of nodes) {
    if (node.output || node.disabled || lockedIds.has(node.id)) continue;
    if (node.type === "dyn.limiter" || node.type === "space.width" || node.type.startsWith("mix.")) continue;
    cur = mutateNodeParams(cur, node, mode, ((seed * 31 + idx * 97 + 17) | 0) >>> 0);
    idx++;
  }
  return cur;
}
