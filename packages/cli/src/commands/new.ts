// segraph new <file> [--template se|ui|loop|foley] [--from <existing.se.json>] [--force]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { suggest } from "@segraph/core";
import { formatCliError } from "../format";

export const TEMPLATES = [
  "se",
  "ui",
  "loop",
  "foley",
  "synth-laser",
  "synth-growl",
  "synth-crystal-ui",
  "synth-riser-drop",
  "synth-shield-hum",
  "synth-shepard-charge",
  "synth-fm-noise-glitch",
  "synth-dual-morph-magic",
  "synth-granular-aura",
  "synth-step-arp-ui",
  "synth-swarm-boss",
  "synth-vector-morph",
  "synth-karplus-crystal",
  "synth-zplane-creature",
  "synth-westcoast-pluck",
  "synth-spectral-warp-magic",
  "synth-grain-delay-crystal",
] as const;
export type TemplateKind = (typeof TEMPLATES)[number];

export function buildTemplate(kind: TemplateKind): string {
  switch (kind) {
    case "se":
      return JSON.stringify(
        {
          version: 1,
          description: "汎用ワンショット SE のテンプレート（打撃ボディ＋ノイズアタック）",
          audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 140, min: 45, max: 600, unit: "Hz", label: "基本の高さ" },
            punch: { type: "number", value: 0.7, min: 0, max: 1, label: "パンチ" },
            tail: { type: "number", value: 0.25, min: 0.08, max: 0.6, unit: "s", label: "余韻" },
            seed: { type: "int", value: 1, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            body: {
              type: "phys.membrane",
              freq: "$pitch",
              pitchDrop: "10 + $punch * 10",
              dropTime: 0.04,
              modes: 6,
              decay: "$tail",
              brightness: 0.55,
              strike: 0.0015,
              seed: "$seed",
            },
            noise: {
              type: "noise.color",
              color: "pink",
              stereo: false,
              seed: "$seed",
            },
            noiseFlt: {
              type: "filter.biquad",
              in: "noise",
              mode: "bandpass",
              freq: { from: 3200, to: 650, start: 0, end: 0.14, ease: "outExpo", curve: "exp" },
              q: 1.4,
              slope: "24",
            },
            noiseEnv: {
              type: "env.decay",
              in: "noiseFlt",
              attack: 0.001,
              decay: "$tail * 0.75",
              curve: 2.4,
            },
            mix: {
              type: "mix.layers",
              in1: "body",
              gain1: 0,
              in2: "noiseEnv",
              gain2: "-6 + $punch * 6",
              masterGain: -1,
            },
            limit: {
              type: "dyn.limiter",
              in: "mix",
              ceiling: -1.0,
              release: 0.05,
              dcBlock: true,
              fadeOut: 0.03,
            },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "ui":
      return JSON.stringify(
        {
          version: 1,
          description: "UI 決定・通知音のテンプレート（2 音跳躍＋短い輝き）",
          audio: { duration: 0.38, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 880, min: 320, max: 2200, unit: "Hz", label: "基本音程" },
            interval: { type: "number", value: 7, min: -12, max: 12, unit: "st", label: "跳躍幅" },
            brightness: { type: "number", value: 0.65, min: 0, max: 1, label: "明るさ" },
            seed: { type: "int", value: 1, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            melody: {
              type: "seq.notes",
              wave: "triangle",
              brightness: "$brightness",
              attack: 0.002,
              decay: 0.16,
              sustain: 0.05,
              release: 0.04,
              notes: [
                { at: 0, freq: "$pitch", dur: 0.06, gain: -2, pan: -0.1 },
                { at: 0.055, freq: "semi($pitch, $interval)", dur: 0.22, gain: 0, pan: 0.1 },
              ],
            },
            room: {
              type: "space.reverb",
              in: "melody",
              decay: 0.22,
              size: 0.25,
              damp: 0.25,
              mix: 0.16,
              seed: "$seed",
            },
            limit: { type: "dyn.limiter", in: "room", ceiling: -1.0, fadeOut: 0.03 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "loop":
      return JSON.stringify(
        {
          version: 1,
          description: "シームレスループ環境音のテンプレート（ランダム乱流フィルタ付き）",
          audio: { duration: 1.5, sampleRate: 48000, channels: 2, loop: true },
          params: {
            tone: { type: "number", value: 650, min: 150, max: 3500, unit: "Hz", label: "中心帯域" },
            motion: { type: "number", value: 0.4, min: 0, max: 1, label: "揺らぎ量" },
            seed: { type: "int", value: 5, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            air: { type: "noise.color", color: "pink", stereo: false, seed: "$seed" },
            sway: {
              type: "mod.lfo",
              in: "air",
              target: "filter",
              wave: "random",
              rate: 2,
              depth: "$motion",
              filterFreq: "$tone",
              seed: "$seed",
            },
            wide: { type: "space.width", in: "sway", width: 1.2, monoBelow: 180, haasMs: 3 },
            limit: { type: "dyn.limiter", in: "wide", ceiling: -2.0 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "foley":
      return JSON.stringify(
        {
          version: 1,
          description: "既存 WAV フォーリー／ボイス加工のテンプレート（--audio <wav|dir> で差し替え可能）",
          audio: { duration: 1.2, sampleRate: 48000, channels: 2, loop: false },
          params: {
            drive: { type: "number", value: 8, min: 0, max: 24, unit: "dB", label: "歪み量" },
            reverbMix: { type: "number", value: 0.2, min: 0, max: 0.7, label: "残響量" },
            seed: { type: "int", value: 1, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            src: { type: "audio.load", file: "assets/voice-sample.wav", start: 0, speed: 1.0 },
            eq: { type: "filter.eq3", in: "src", lowFreq: 160, lowGain: -2, midFreq: 1800, midGain: 3, highFreq: 5000, highGain: 1 },
            drv: { type: "distort.drive", in: "eq", mode: "soft", drive: "$drive", mix: 0.5 },
            comp: { type: "dyn.compress", in: "drv", threshold: -18, ratio: 3.5, attack: 0.006, release: 0.08, makeup: 3 },
            room: { type: "space.reverb", in: "comp", decay: 0.5, size: 0.4, damp: 0.45, mix: "$reverbMix", seed: "$seed" },
            limit: { type: "dyn.limiter", in: "room", ceiling: -1.0, fadeOut: 0.04 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-laser":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 流 SF レーザー／プラズマ照射（FM from B + Allpass Disperser + Hyper + OTT）",
          audio: { duration: 0.52, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 180, min: 70, max: 520, unit: "Hz", label: "基準ピッチ" },
            fmDepth: { type: "number", value: 0.65, min: 0.05, max: 0.9, label: "FM ワープ深度" },
            ott: { type: "number", value: 0.58, min: 0, max: 0.9, label: "OTT 密度" },
            seed: { type: "int", value: 7, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            mseg: { type: "env.curve", mode: "env", preset: "ramp_down", power: 1.8, smooth: 0.002 },
            oscB: {
              type: "osc.basic",
              wave: "sine",
              freq: { from: 980, to: 140, start: 0, end: 0.38, ease: "outExpo", curve: "exp" },
            },
            wt: {
              type: "osc.wavetable",
              fmIn: "oscB",
              bank: "pwm_sync",
              freq: { mod: "mseg", base: "$pitch", amount: 3.1, curve: "exp", bipolar: false },
              morph: { mod: "mseg", base: 0.15, amount: 0.8, bipolar: false },
              warpMode: "fm",
              warp: "$fmDepth",
              unison: 5,
              detune: 18,
              phaseRand: 0.15,
              spread: 0.72,
              seed: "$seed",
            },
            disp: {
              type: "filter.exotic",
              in: "wt",
              mode: "allpass_disp",
              freq: { from: 2600, to: 320, start: 0, end: 0.32, ease: "outExpo", curve: "exp" },
              res: 0.55,
              drive: 0.28,
              fat: 0.75,
              wet: 0.85,
            },
            env: { type: "env.decay", in: "disp", attack: 0.002, decay: 0.34, curve: 2.2 },
            hyp: { type: "space.hyper", in: "env", voices: 4, hyperMix: 0.28, dimSize: 0.35, dimMix: 0.32 },
            ott: { type: "dyn.ott", in: "hyp", depth: "$ott", upward: 0.7, downward: 0.8, highGain: 2.0, outGain: -2.5 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -1.2, release: 0.05, dcBlock: true, fadeOut: 0.03 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-growl":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 流モンスター／ダブステップ・グロウル（Formant Growl + 複数 Mod + Vowel Morph + OTT）",
          audio: { duration: 0.85, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 68, min: 40, max: 140, unit: "Hz", label: "唸り基音" },
            growl: { type: "number", value: 0.72, min: 0.1, max: 1, label: "顎の開き" },
            ott: { type: "number", value: 0.68, min: 0.1, max: 0.95, label: "OTT 迫力" },
            seed: { type: "int", value: 19, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            lfo1: { type: "env.curve", mode: "env", preset: "wobble", power: 1.2, smooth: 0.005 },
            lfo2: { type: "mod.cv", wave: "wander", rate: 9.5, polarity: "bipolar", smooth: 0.012, seed: "$seed" },
            wt: {
              type: "osc.wavetable",
              bank: "formant_growl",
              freq: { mod: "lfo1", base: "$pitch", amount: 0.35, curve: "exp", bipolar: false },
              morph: {
                base: 0.18,
                mods: [
                  { mod: "lfo1", amount: 0.72, bipolar: false },
                  { mod: "lfo2", amount: 0.12, bipolar: true },
                ],
              },
              warpMode: "bend",
              warp: { mod: "lfo1", base: -0.2, amount: 0.75, bipolar: false },
              unison: 5,
              detune: 20,
              stack: "sub",
              phaseRand: 0.35,
              spread: 0.55,
              seed: "$seed",
            },
            vowel: {
              type: "filter.exotic",
              in: "wt",
              mode: "vowel_morph",
              freq: 620,
              res: 0.62,
              drive: 0.42,
              fat: 0.55,
              morph: { mod: "lfo1", base: 0.12, amount: "0.2 + $growl * 0.65", bipolar: false },
              wet: 0.78,
            },
            env: { type: "env.adsr", in: "vowel", attack: 0.025, decay: 0.42, sustain: 0.35, sustainTime: 0.15, release: 0.2 },
            ott: { type: "dyn.ott", in: "env", depth: "$ott", upward: 0.85, downward: 0.85, lowGain: 2.0, highGain: 2.5, outGain: -2.8 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -1.2, release: 0.06, dcBlock: true, fadeOut: 0.04 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-crystal-ui":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 流クリスタル UI チャイム（Crystal Bell + Reverb Filter + Hyper/Dimension + OTT）",
          audio: { duration: 0.68, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 784, min: 330, max: 1760, unit: "Hz", label: "主音程" },
            shimmer: { type: "number", value: 0.55, min: 0, max: 1, label: "煌めき" },
            seed: { type: "int", value: 23, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            mseg: { type: "env.curve", mode: "env", preset: "plucked", smooth: 0.002 },
            wt: {
              type: "osc.wavetable",
              bank: "crystal_bell",
              freq: "$pitch",
              morph: { mod: "mseg", base: 0.2, amount: 0.75, bipolar: false },
              warpMode: "remap",
              warp: 0.32,
              unison: 5,
              detune: 11,
              stack: "oct_up",
              phaseRand: 0.2,
              spread: 0.7,
              seed: "$seed",
            },
            revFlt: {
              type: "filter.exotic",
              in: "wt",
              mode: "reverb_filter",
              freq: "clamp($pitch * 1.5, 180, 4500)",
              res: 0.45,
              drive: 0.08,
              fat: "$shimmer",
              wet: 0.35,
            },
            env: { type: "env.decay", in: "revFlt", attack: 0.003, decay: 0.52, curve: 2.3 },
            hyp: { type: "space.hyper", in: "env", voices: 4, hyperMix: 0.25, dimSize: 0.42, dimMix: 0.38 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.38, upward: 0.55, downward: 0.6, highGain: 1.8, outGain: -2.0 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -1.5, release: 0.06, dcBlock: true, fadeOut: 0.05 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-riser-drop":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 流チャージ加速ライザー＆ドロップ（加速 LFO + Sync Warp + Hyper + OTT）",
          audio: { duration: 1.6, sampleRate: 48000, channels: 2, loop: false },
          params: {
            intensity: { type: "number", value: 0.85, min: 0.3, max: 1, label: "緊張感" },
            seed: { type: "int", value: 31, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            accelLfo: {
              type: "env.curve",
              mode: "loop",
              preset: "wobble",
              rate: { from: 2.5, to: 22, start: 0, end: 1.25, ease: "inExpo", curve: "exp" },
              smooth: 0.004,
            },
            wt: {
              type: "osc.wavetable",
              bank: "spectral",
              freq: { keys: [[0, 95, "inExpo"], [1.22, 680, "outExpo"], [1.28, 58, "outQuad"], [1.6, 44]] },
              morph: { mod: "accelLfo", base: 0.35, amount: 0.55, bipolar: false },
              warpMode: "sync",
              warp: { from: 0.05, to: 0.78, start: 0, end: 1.24, ease: "inQuad" },
              unison: 7,
              detune: { from: 8, to: 38, start: 0, end: 1.25, ease: "inQuad" },
              detuneCurve: "super",
              spread: 0.78,
              seed: "$seed",
            },
            env: {
              type: "env.curve",
              in: "wt",
              mode: "env",
              preset: "swell_drop",
              floor: 0.16,
              smooth: 0.005,
            },
            hyp: { type: "space.hyper", in: "env", voices: 5, hyperMix: 0.35, dimSize: 0.45, dimMix: 0.38 },
            ott: { type: "dyn.ott", in: "hyp", depth: "0.35 + $intensity * 0.35", upward: 0.75, downward: 0.8, lowGain: 2.0, highGain: 2.0, outGain: -2.5 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -1.2, release: 0.06, dcBlock: true, fadeOut: 0.05 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-shield-hum":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 流エネルギーシールド・シームレスループ（Spectral WT + Phaser24 + Hyper + OTT）",
          audio: { duration: 2.0, sampleRate: 48000, channels: 2, loop: true },
          params: {
            pitch: { type: "number", value: 110, min: 55, max: 320, unit: "Hz", label: "基音" },
            pulse: { type: "number", value: 0.65, min: 0.1, max: 1, label: "うねり強度" },
            seed: { type: "int", value: 42, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            lfo: { type: "mod.cv", wave: "sine", rate: 1.0, polarity: "unipolar", seed: "$seed" },
            wt: {
              type: "osc.wavetable",
              bank: "spectral",
              freq: "$pitch",
              morph: { mod: "lfo", base: 0.25, amount: "0.55 * $pulse", bipolar: false },
              warpMode: "remap",
              warp: { mod: "lfo", base: -0.25, amount: "0.55 * $pulse", bipolar: false },
              unison: 5,
              detune: 16,
              detuneCurve: "exp",
              spread: 0.68,
              seed: "$seed",
            },
            ph: {
              type: "filter.exotic",
              in: "wt",
              mode: "phaser_24",
              freq: { mod: "lfo", base: 420, amount: 2.1, curve: "exp", bipolar: false },
              res: 0.65,
              drive: 0.15,
              fat: 0.6,
              wet: 0.72,
            },
            hyp: { type: "space.hyper", in: "ph", voices: 4, hyperRate: 0.5, hyperMix: 0.32, dimSize: 0.4, dimMix: 0.36 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.45, upward: 0.6, downward: 0.65, outGain: -2.2 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -2.0, release: 0.06, dcBlock: true, fadeOut: 0 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-shepard-charge":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 2 流シェパード無限上昇ワープチャージ（osc.spectral + filter.dual + OTT）",
          audio: { duration: 1.35, sampleRate: 48000, channels: 2, loop: false },
          params: {
            speed: { type: "number", value: 0.85, min: 0.25, max: 2.0, unit: "oct/s", label: "上昇速度" },
            formant: { type: "number", value: 14, min: -12, max: 24, unit: "st", label: "フォルマント上昇" },
            seed: { type: "int", value: 7, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            spec: {
              type: "osc.spectral",
              shape: "shepard",
              freq: 110,
              morph: { from: 0.2, to: 0.9, start: 0, end: 1.15, ease: "inQuad" },
              formantShift: { from: -6, to: "$formant", start: 0, end: 1.15, ease: "inOutQuad" },
              inharmonic: { from: 0.04, to: 0.28, start: 0, end: 1.15, ease: "inQuad" },
              spectralComb: 0.35,
              shepardSpeed: "$speed",
              unison: 3,
              detune: 14,
              spread: 0.55,
              seed: "$seed",
            },
            spark: {
              type: "noise.synth",
              model: "plasma_zap",
              pitch: { from: 600, to: 3200, start: 0, end: 1.0, ease: "inQuad", curve: "exp" },
              oneShot: true,
              decay: 0.22,
              tone: 0.72,
              density: 0.7,
              stereo: 0.4,
              seed: "$seed",
              gain: -8,
            },
            sum: { type: "mix.layers", in1: "spec", gain1: 0, in2: "spark", gain2: -5 },
            dual: {
              type: "filter.dual",
              in: "sum",
              routing: "parallel",
              type1: "lp24",
              freq1: { from: 380, to: 5200, start: 0, end: 1.15, ease: "inQuad", curve: "exp" },
              res1: 0.48,
              type2: "phaser",
              freq2: 900,
              res2: 0.58,
              linkOffset: 7,
              morph: { from: 0.25, to: 0.75, start: 0, end: 1.15, ease: "inOutQuad" },
              wet: 0.85,
            },
            env: { type: "env.curve", in: "dual", preset: "swell_drop", floor: 0.18 },
            hyp: { type: "space.hyper", in: "env", voices: 4, hyperMix: 0.28, dimSize: 0.36, dimMix: 0.32 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.52, upward: 0.65, downward: 0.72, outGain: -2.0 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.015 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-fm-noise-glitch":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 流 FM from Noise＋階段変調サイバー・グリッチ打撃（noise.synth → wt.fmIn + mod.remap）",
          audio: { duration: 0.65, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 180, min: 70, max: 600, unit: "Hz", label: "基音ピッチ" },
            fmDepth: { type: "number", value: 1.9, min: 0.2, max: 3.5, label: "ノイズFM深度" },
            steps: { type: "int", value: 6, min: 3, max: 16, label: "ステップ段数" },
            seed: { type: "int", value: 11, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            lfo: { type: "mod.cv", wave: "saw", rate: 11, depth: 1.0 },
            qcv: { type: "mod.remap", in1: "lfo", op: "quantize", steps: "$steps", slew: 0.003 },
            nz: {
              type: "noise.synth",
              model: "digital_burst",
              pitch: 2400,
              oneShot: true,
              decay: 0.28,
              tone: 0.78,
              density: 0.85,
              stereo: 0.35,
              seed: "$seed",
            },
            wt: {
              type: "osc.wavetable",
              fmIn: "nz",
              bank: "cyber",
              freq: { mod: "qcv", base: "$pitch", amount: 0.85, curve: "exp" },
              morph: { mod: "qcv", base: 0.45, amount: 0.45 },
              warpMode: "fm",
              warp: 0.45,
              fmAmount: { from: "$fmDepth", to: 0.25, start: 0, end: 0.45, ease: "outExpo" },
              unison: 3,
              detune: 16,
              spread: 0.5,
              seed: "$seed",
            },
            sum: { type: "mix.layers", in1: "wt", gain1: 0, in2: "nz", gain2: -9 },
            flt: {
              type: "filter.exotic",
              in: "sum",
              mode: "comb_plus",
              freq: { mod: "qcv", base: 680, amount: 1.4, curve: "exp" },
              res: 0.62,
              drive: 0.25,
              wet: 0.72,
            },
            env: { type: "env.decay", in: "flt", attack: 0.002, decay: 0.58, curve: 2.2 },
            ott: { type: "dyn.ott", in: "env", depth: 0.58, upward: 0.68, downward: 0.75, outGain: -1.8 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -2.2, release: 0.04, dcBlock: true, fadeOut: 0.01 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-dual-morph-magic":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 流カスタム数式波形＋ステレオデュアルフィルタ魔法オーラ（Formula WT + filter.dual split_lr）",
          audio: { duration: 1.15, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 260, min: 110, max: 880, unit: "Hz", label: "基音" },
            linkSt: { type: "number", value: 7, min: -12, max: 19, unit: "st", label: "左右フィルタ差" },
            seed: { type: "int", value: 5, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            lfo: { type: "mod.cv", wave: "sine", rate: 3.2, depth: 1.0 },
            wt: {
              type: "osc.wavetable",
              formula: "sin(tau*x + (0.6 + z*3.2)*sin(tau*x*3))",
              freq: { from: "$pitch", to: "$pitch * 1.498", start: 0, end: 0.85, ease: "outExpo", curve: "exp" },
              morph: { mod: "lfo", base: 0.48, amount: 0.42 },
              warpMode: "asym",
              warp: 0.35,
              unison: 5,
              detune: 18,
              spread: 0.6,
              seed: "$seed",
            },
            spark: {
              type: "noise.synth",
              model: "glass_spark",
              pitch: 3200,
              oneShot: true,
              decay: 0.35,
              tone: 0.75,
              density: 0.6,
              stereo: 0.55,
              seed: "$seed",
            },
            sum: { type: "mix.layers", in1: "wt", gain1: 0, in2: "spark", gain2: -7 },
            dual: {
              type: "filter.dual",
              in: "sum",
              routing: "split_lr",
              type1: "formant",
              freq1: { mod: "lfo", base: 920, amount: 1.3, curve: "exp" },
              res1: 0.58,
              type2: "comb_plus",
              freq2: 1400,
              res2: 0.62,
              linkOffset: "$linkSt",
              morph: 0.68,
              wet: 0.82,
            },
            env: { type: "env.decay", in: "dual", attack: 0.008, decay: 1.05, curve: 1.9 },
            hyp: { type: "space.hyper", in: "env", voices: 4, hyperMix: 0.3, dimSize: 0.42, dimMix: 0.38 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.45, upward: 0.6, downward: 0.65, outGain: -2.0 },
            limit: { type: "dyn.limiter", in: "ott", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.015 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-granular-aura":
      return JSON.stringify(
        {
          version: 1,
          description: "Serum 2 流グラニュラー結晶オーラ（osc.granular + filter.dual + Hyper + OTT）",
          audio: { duration: 1.25, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 294, min: 110, max: 880, unit: "Hz", label: "オーラピッチ" },
            density: { type: "number", value: 32, min: 10, max: 60, unit: "Hz", label: "グレイン密度" },
            seed: { type: "int", value: 14, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            lfo: { type: "mod.cv", wave: "sine", rate: 1.6, polarity: "bipolar", seed: "$seed" },
            gran: {
              type: "osc.granular",
              source: "crystal_ice",
              freq: "$pitch",
              pos: { mod: "lfo", base: 0.45, amount: 0.35 },
              grainSize: 0.085,
              density: "$density",
              spray: 0.25,
              chord: "shimmer",
              reverseProb: 0.22,
              stereo: 0.62,
              seed: "$seed",
            },
            sub: {
              type: "osc.wavetable",
              bank: "sub_harm",
              freq: "$pitch * 0.5",
              morph: 0.28,
              unison: 1,
              spread: 0,
              seed: "$seed + 1",
            },
            sum: { type: "mix.layers", in1: "gran", gain1: -1.5, in2: "sub", gain2: -6.0 },
            dual: {
              type: "filter.dual",
              in: "sum",
              routing: "parallel",
              type1: "lp24",
              freq1: { from: 950, to: 5200, start: 0, end: 0.9, ease: "outQuad", curve: "exp" },
              res1: 0.38,
              type2: "formant",
              freq2: 1400,
              res2: 0.5,
              linkOffset: 5,
              morph: 0.45,
              wet: 0.78,
            },
            env: { type: "env.decay", in: "dual", attack: 0.008, decay: 1.15, curve: 1.8 },
            hyp: { type: "space.hyper", in: "env", voices: 4, hyperMix: 0.26, dimSize: 0.38, dimMix: 0.34 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.44, upward: 0.6, downward: 0.65, outGain: -2.4 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.03 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-step-arp-ui":
      return JSON.stringify(
        {
          version: 1,
          description: "ステップシーケンサー駆動レベルアップ＆ロックオン UI（mod.step + Formula WT + distort.shaper）",
          audio: { duration: 0.72, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 440, min: 220, max: 1000, unit: "Hz", label: "ルート音" },
            rate: { type: "number", value: 13, min: 5, max: 28, unit: "Hz", label: "アルペジオ速度" },
            seed: { type: "int", value: 9, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            arp: { type: "mod.step", preset: "power_up", mode: "semitone", rate: "$rate", glide: 0.004 },
            wt: {
              type: "osc.wavetable",
              formula: "sin(tau*x + (0.6 + z*3.2)*sin(tau*x*3))",
              freq: { mod: "arp", base: "$pitch", amount: 1.0, curve: "exp" },
              morph: { from: 0.25, to: 0.88, start: 0, end: 0.65 },
              unison: 3,
              detune: 11,
              spread: 0.48,
              seed: "$seed",
            },
            click: {
              type: "noise.synth",
              model: "mech_click",
              pitch: 3200,
              oneShot: true,
              decay: 0.045,
              tone: 0.75,
              density: 0.8,
              stereo: 0.25,
              seed: "$seed + 1",
            },
            wtEnv: { type: "env.decay", in: "wt", attack: 0.003, decay: 0.64, curve: 1.9 },
            sum: { type: "mix.layers", in1: "wtEnv", gain1: -1.2, in2: "click", gain2: -6.5 },
            shp: {
              type: "distort.shaper",
              in: "sum",
              mode: "tube",
              drive: 2.6,
              asym: 0.12,
              filterPos: "post",
              filterMode: "lowpass",
              filterFreq: 6400,
              filterQ: 0.9,
              wet: 0.55,
            },
            hyp: { type: "space.hyper", in: "shp", voices: 4, hyperMix: 0.22, dimSize: 0.34, dimMix: 0.28 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.42, upward: 0.58, downward: 0.68, outGain: -2.4 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.2, release: 0.04, dcBlock: true, fadeOut: 0.025 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-swarm-boss":
      return JSON.stringify(
        {
          version: 1,
          description: "最大 16 声群発オシレータ＋Pre/Post 歪みのボス登場咆哮（osc.swarm + distort.shaper + filter.dual）",
          audio: { duration: 1.15, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 92, min: 45, max: 240, unit: "Hz", label: "咆哮ピッチ" },
            spread: { type: "number", value: 0.55, min: 0.1, max: 1.0, label: "群発拡散" },
            seed: { type: "int", value: 21, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            lfo: { type: "mod.cv", wave: "triangle", rate: 4.5, polarity: "bipolar", seed: "$seed" },
            sw: {
              type: "osc.swarm",
              mode: "metallic_swarm",
              freq: { from: "$pitch * 1.45", to: "$pitch * 0.72", start: 0, end: 0.95, ease: "outExpo", curve: "exp" },
              voices: 11,
              spreadPitch: "$spread",
              drift: 0.38,
              harmonicTilt: { from: 0.55, to: -0.25, start: 0, end: 0.95 },
              stereo: 0.62,
              seed: "$seed",
            },
            sub: {
              type: "osc.wavetable",
              bank: "sub_harm",
              freq: { from: 130, to: 44, start: 0, end: 0.55, ease: "outExpo", curve: "exp" },
              morph: 0.45,
              unison: 1,
              spread: 0,
              seed: "$seed + 1",
            },
            sum: { type: "mix.layers", in1: "sw", gain1: -1.8, in2: "sub", gain2: -3.2 },
            shp: {
              type: "distort.shaper",
              in: "sum",
              mode: "linear_fold",
              drive: { from: 6.2, to: 2.8, start: 0, end: 0.95, ease: "outQuad" },
              asym: 0.25,
              filterPos: "post",
              filterMode: "lowpass",
              filterFreq: { mod: "lfo", base: 2400, amount: 1.1, curve: "exp" },
              filterQ: 1.8,
              wet: 0.78,
            },
            dual: {
              type: "filter.dual",
              in: "shp",
              routing: "parallel",
              type1: "lp24",
              freq1: { from: 3200, to: 650, start: 0, end: 0.98, ease: "outExpo", curve: "exp" },
              res1: 0.42,
              type2: "formant",
              freq2: 880,
              res2: 0.52,
              morph: 0.46,
              wet: 0.72,
            },
            env: { type: "env.decay", in: "dual", attack: 0.006, decay: 1.05, curve: 1.9 },
            ott: { type: "dyn.ott", in: "env", depth: 0.52, upward: 0.64, downward: 0.74, lowGain: 1.0, outGain: -3.0 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.4, release: 0.05, dcBlock: true, fadeOut: 0.035 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-vector-morph":
      return JSON.stringify(
        {
          version: 1,
          description: "2D 4 隅ベクトル発振＋Z-Plane モーフ＋シマー拡散の幻想スキル音（osc.vector + filter.zplane + space.diffuser）",
          audio: { duration: 1.15, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 185, min: 75, max: 520, unit: "Hz", label: "基音ピッチ" },
            orbitRate: { type: "number", value: 1.8, min: 0.4, max: 6.0, unit: "Hz", label: "軌跡速度" },
            seed: { type: "int", value: 15, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            vec: {
              type: "osc.vector",
              nw: "analog_saw",
              ne: "fm_glass",
              sw: "sub_warm",
              se: "metal_ring",
              x: 0.5,
              y: 0.5,
              orbit: "figure8",
              orbitRate: "$orbitRate",
              orbitDepth: 0.85,
              freq: { from: "$pitch * 0.85", to: "$pitch * 1.5", start: 0, end: 0.9, ease: "inOutQuad", curve: "exp" },
              unison: 5,
              detune: 14,
              spread: 0.54,
              seed: "$seed",
            },
            zp: {
              type: "filter.zplane",
              in: "vec",
              shapeA: "glass_harp",
              shapeB: "crystal_comb",
              morph: { from: 0.05, to: 0.95, start: 0, end: 0.95, ease: "inOutQuad" },
              shift: { from: -4, to: 6, start: 0, end: 0.95 },
              drive: 0.18,
              wet: 0.82,
            },
            env: { type: "env.decay", in: "zp", attack: 0.006, decay: 0.98, curve: 1.8 },
            diff: {
              type: "space.diffuser",
              in: "env",
              mode: "shimmer",
              size: 0.42,
              density: 0.72,
              feedback: 0.56,
              pitchShift: 12,
              pitchMix: 0.48,
              damp: 7200,
              wet: 0.36,
            },
            ott: { type: "dyn.ott", in: "diff", depth: 0.44, upward: 0.6, downward: 0.68, outGain: -2.6 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.035 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-karplus-crystal":
      return JSON.stringify(
        {
          version: 1,
          description: "物理ウェーブガイド結晶ハープ＋シマー拡散（osc.karplus + noise.synth + space.diffuser）",
          audio: { duration: 1.05, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 392, min: 140, max: 1000, unit: "Hz", label: "結晶ピッチ" },
            stiffness: { type: "number", value: 0.45, min: 0, max: 0.95, label: "結晶剛性" },
            seed: { type: "int", value: 22, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            kp: {
              type: "osc.karplus",
              exciter: "glass_tap",
              freq: "$pitch",
              sustain: 0.14,
              damping: 0.16,
              brightness: 0.82,
              stiffness: "$stiffness",
              position: 0.22,
              unison: 3,
              detune: 9,
              stereo: 0.52,
              seed: "$seed",
            },
            spark: {
              type: "noise.synth",
              model: "glass_spark",
              pitch: 4200,
              oneShot: true,
              decay: 0.24,
              tone: 0.78,
              density: 0.68,
              stereo: 0.44,
              seed: "$seed + 1",
            },
            mix: { type: "mix.layers", in1: "kp", gain1: -1.0, in2: "spark", gain2: -7.0 },
            env: { type: "env.decay", in: "mix", attack: 0.002, decay: 0.96, curve: 1.9 },
            diff: {
              type: "space.diffuser",
              in: "env",
              mode: "crystal_mist",
              size: 0.36,
              density: 0.75,
              feedback: 0.52,
              pitchShift: 12,
              pitchMix: 0.42,
              damp: 8200,
              wet: 0.38,
            },
            hyp: { type: "space.hyper", in: "diff", voices: 4, hyperMix: 0.22, dimSize: 0.34, dimMix: 0.28 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.4, upward: 0.58, downward: 0.66, highGain: 1.0, outGain: -2.4 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.035 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-zplane-creature":
      return JSON.stringify(
        {
          version: 1,
          description: "Z-Plane 6 極モーフィング異星クリーチャー鳴き声（osc.swarm + filter.zplane + distort.shaper + OTT）",
          audio: { duration: 0.95, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 118, min: 55, max: 320, unit: "Hz", label: "声帯ピッチ" },
            morphSpeed: { type: "number", value: 4.5, min: 1, max: 14, unit: "Hz", label: "口形状うねり" },
            seed: { type: "int", value: 33, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            lfo: { type: "mod.cv", wave: "wander", rate: "$morphSpeed", polarity: "bipolar", seed: "$seed" },
            sw: {
              type: "osc.swarm",
              mode: "insect_hive",
              freq: { from: "$pitch * 1.45", to: "$pitch * 0.72", start: 0, end: 0.82, ease: "outExpo", curve: "exp" },
              voices: 9,
              spreadPitch: 0.42,
              drift: 0.38,
              harmonicTilt: 0.35,
              stereo: 0.52,
              seed: "$seed",
            },
            zp: {
              type: "filter.zplane",
              in: "sw",
              shapeA: "alien_throat",
              shapeB: "insect_chatter",
              morph: { mod: "lfo", base: 0.52, amount: 0.45 },
              shift: { from: 4, to: -6, start: 0, end: 0.8, ease: "inOutQuad" },
              qScale: 1.2,
              drive: 0.32,
              wet: 0.9,
            },
            shp: {
              type: "distort.shaper",
              in: "zp",
              mode: "asym_bias",
              drive: 4.2,
              asym: 0.3,
              filterPos: "post",
              filterMode: "lowpass",
              filterFreq: 4800,
              filterQ: 1.2,
              wet: 0.65,
            },
            env: { type: "env.decay", in: "shp", attack: 0.006, decay: 0.86, curve: 1.9 },
            ott: { type: "dyn.ott", in: "env", depth: 0.5, upward: 0.64, downward: 0.72, outGain: -2.8 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.4, release: 0.05, dcBlock: true, fadeOut: 0.035 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-westcoast-pluck":
      return JSON.stringify(
        {
          version: 1,
          description: "Buchla 流 West Coast TZFM＋ウェーブフォルダ＋バクトロール LPG プラック（osc.westcoast + mod.function + space.graindelay）",
          audio: { duration: 0.95, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 210, min: 70, max: 720, unit: "Hz", label: "基音ピッチ" },
            folds: { type: "number", value: 3.6, min: 0.5, max: 7.5, label: "ウェーブフォールド量" },
            seed: { type: "int", value: 19, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            fn: {
              type: "mod.function",
              mode: "bounce_accel",
              gravity: 0.68,
              cycles: 5,
              damping: 0.48,
              curve: 1.5,
              smooth: 0.004,
              seed: "$seed",
            },
            wc: {
              type: "osc.westcoast",
              freq: { from: "$pitch * 1.18", to: "$pitch", start: 0, end: 0.16, ease: "outExpo", curve: "exp" },
              modRatio: 2.41,
              fmIndex: { mod: "fn", base: 1.4, amount: 2.2, bipolar: false },
              folds: { mod: "fn", base: "$folds", amount: 2.4, bipolar: false },
              symmetry: 0.22,
              lpgMode: "both",
              lpgDecay: 0.44,
              unison: 2,
              detune: 8,
              spread: 0.5,
              gain: 4.0,
              seed: "$seed",
            },
            gd: {
              type: "space.graindelay",
              in: "wc",
              delayTime: 0.12,
              grainSize: 0.058,
              density: 20,
              pitchShift: 12,
              reverseProb: 0.35,
              spray: 0.18,
              feedback: 0.42,
              damp: 7200,
              stereo: 0.66,
              wet: 0.32,
              seed: "$seed + 3",
            },
            ott: { type: "dyn.ott", in: "gd", depth: 0.42, upward: 0.56, downward: 0.68, outGain: 1.5 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.035 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-spectral-warp-magic":
      return JSON.stringify(
        {
          version: 1,
          description: "STFT 和音スペクトル吸着＋シマー拡散による幻想魔法ブルーム（osc.vector + spectral.warp + space.diffuser）",
          audio: { duration: 1.15, sampleRate: 48000, channels: 2, loop: false },
          params: {
            rootFreq: { type: "number", value: 261.63, min: 110, max: 660, unit: "Hz", label: "和音ルート周波数" },
            warpAmount: { type: "number", value: 0.84, min: 0.2, max: 1, label: "スペクトル吸着度" },
            seed: { type: "int", value: 27, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            vec: {
              type: "osc.vector",
              nw: "fm_glass",
              ne: "bell_harm",
              sw: "vocal_pad",
              se: "analog_saw",
              orbit: "circle",
              orbitRate: 1.8,
              orbitDepth: 0.78,
              freq: { from: "$rootFreq * 0.75", to: "$rootFreq * 1.25", start: 0, end: 0.9, ease: "inOutQuad", curve: "exp" },
              unison: 3,
              detune: 12,
              spread: 0.52,
              gain: 6.0,
              seed: "$seed",
            },
            swarp: {
              type: "spectral.warp",
              in: "vec",
              mode: "harmonic_quantize",
              amount: "$warpAmount",
              shift: { from: -0.15, to: 0.25, start: 0, end: 0.95, ease: "inOutQuad" },
              rootFreq: "$rootFreq",
              chord: "maj7",
              wet: 0.76,
              seed: "$seed",
            },
            env: { type: "env.decay", in: "swarp", attack: 0.008, decay: 1.02, curve: 1.8 },
            diff: {
              type: "space.diffuser",
              in: "env",
              mode: "shimmer",
              size: 0.38,
              density: 0.72,
              feedback: 0.5,
              pitchShift: 12,
              pitchMix: 0.42,
              damp: 7800,
              wet: 0.34,
            },
            ott: { type: "dyn.ott", in: "diff", depth: 0.42, upward: 0.58, downward: 0.68, outGain: 3.5 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.035 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";

    case "synth-grain-delay-crystal":
      return JSON.stringify(
        {
          version: 1,
          description: "Output Portal / Crystallizer 風フィードバック・グラニュラーディレイ結晶チャイム（osc.karplus + space.graindelay + space.hyper）",
          audio: { duration: 1.2, sampleRate: 48000, channels: 2, loop: false },
          params: {
            pitch: { type: "number", value: 330, min: 130, max: 880, unit: "Hz", label: "結晶ピッチ" },
            pitchShift: { type: "number", value: 12, min: -12, max: 24, unit: "st", label: "グレインシフト" },
            seed: { type: "int", value: 41, min: 0, max: 999, label: "個体差" },
          },
          nodes: {
            kp: {
              type: "osc.karplus",
              exciter: "glass_tap",
              freq: "$pitch",
              sustain: 0.28,
              damping: 0.18,
              brightness: 0.8,
              stiffness: 0.38,
              position: 0.24,
              unison: 3,
              detune: 8,
              stereo: 0.48,
              gain: 8.0,
              seed: "$seed",
            },
            gd: {
              type: "space.graindelay",
              in: "kp",
              delayTime: 0.14,
              grainSize: 0.068,
              density: 22,
              pitchShift: "$pitchShift",
              reverseProb: 0.45,
              spray: 0.24,
              feedback: 0.54,
              damp: 7800,
              stereo: 0.72,
              wet: 0.48,
              seed: "$seed + 5",
            },
            env: { type: "env.decay", in: "gd", attack: 0.004, decay: 1.08, curve: 1.85 },
            hyp: { type: "space.hyper", in: "env", voices: 4, hyperMix: 0.22, dimSize: 0.34, dimMix: 0.26 },
            ott: { type: "dyn.ott", in: "hyp", depth: 0.4, upward: 0.56, downward: 0.66, outGain: 4.5 },
            w: { type: "space.width", in: "ott", width: 0.88, monoBelow: 180, haasMs: 0 },
            limit: { type: "dyn.limiter", in: "w", ceiling: -2.2, release: 0.05, dcBlock: true, fadeOut: 0.035 },
            out: { type: "output.wav", in: "limit", bitDepth: "16" },
          },
        },
        null,
        2,
      ) + "\n";
  }
}

export function runNew(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        template: { type: "string", default: "se" },
        from: { type: "string" },
        force: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        `引数が不正です: ${(err as Error).message}`,
        "segraph new <file.se.json> [--template se|ui|loop|foley] [--from <existing.se.json>] [--force]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length !== 1) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        "作成先のファイルパスを 1 つ指定してください。",
        "segraph new my-hit.se.json --template se",
      ),
    );
    return 1;
  }

  let targetPath = parsed.positionals[0]!;
  if (!targetPath.endsWith(".se.json")) {
    targetPath = `${targetPath}.se.json`;
  }
  const absTarget = resolve(targetPath);

  if (existsSync(absTarget) && !parsed.values.force) {
    console.error(
      formatCliError(
        "E_FILE",
        targetPath,
        `ファイル "${targetPath}" はすでに存在します。`,
        "別名を指定するか、上書きするなら --force を付ける。",
      ),
    );
    return 1;
  }

  let content: string;
  const fromPath = parsed.values.from;
  if (fromPath !== undefined) {
    try {
      content = readFileSync(fromPath, "utf8");
    } catch {
      console.error(
        formatCliError("E_FILE", fromPath, `コピー元ファイル "${fromPath}" を読み込めません。`, "パスを確認する。"),
      );
      return 1;
    }
  } else {
    const tpl = parsed.values.template;
    if (!TEMPLATES.includes(tpl as TemplateKind)) {
      const cand = suggest(tpl, TEMPLATES);
      console.error(
        formatCliError(
          "E_ARGS",
          `--template ${tpl}`,
          `未知のテンプレート "${tpl}" です。選択肢: ${TEMPLATES.join(", ")}。`,
          cand ? `--template ${cand} を使う。` : undefined,
        ),
      );
      return 1;
    }
    content = buildTemplate(tpl as TemplateKind);
  }

  try {
    mkdirSync(dirname(absTarget), { recursive: true });
    writeFileSync(absTarget, content, "utf8");
  } catch (err) {
    console.error(formatCliError("E_IO", targetPath, `ファイルを書き込めません: ${(err as Error).message}`));
    return 2;
  }

  console.log(`created ${targetPath}`);
  console.log(`  次: segraph render ${targetPath}`);
  return 0;
}
