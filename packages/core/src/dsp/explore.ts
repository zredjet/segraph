// 純粋 TypeScript の安全パラメータ層化探索エンジン（CLI `segraph explore` と GUI エディタの両方から共有）。

import { validateText, type CompileOptions } from "../graph/compile";
import type { DecodedAudio } from "../graph/types";
import { analyzeAudio, hasActiveNoteSequencer, type AudioStats } from "./analyze";
import type { StereoBuffer } from "./buffer";
import { Prng } from "./prng";
import { renderGraph, type RenderOutput } from "./render";
import { evaluateAudioScore, type AudioQualityGrade } from "./score";

export interface ExploreGraphOptions {
  readonly count?: number;
  readonly seed?: number;
  readonly audioLoader?: CompileOptions["audioLoader"];
  readonly partLoader?: CompileOptions["partLoader"];
  readonly motionLoader?: CompileOptions["motionLoader"];
  readonly motionAsset?: CompileOptions["motionAsset"];
  readonly audioAssets?: Readonly<Record<string, DecodedAudio>>;
}

export interface ExploredGraphCandidate {
  readonly id: number;
  readonly rank: number;
  readonly params: Record<string, number>;
  readonly score: number;
  readonly grade: AudioQualityGrade;
  readonly stats: AudioStats;
  readonly rendered: RenderOutput;
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly loop: boolean;
}

export interface ExploreGraphResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly candidates: readonly ExploredGraphCandidate[];
}

export function exploreGraphParams(origText: string, options: ExploreGraphOptions = {}): ExploreGraphResult {
  const count = Math.max(2, Math.min(24, Math.round(options.count ?? 6)));
  const exploreSeed = Math.max(0, Math.round(options.seed ?? 1));
  const compileBase: CompileOptions = {
    ...(options.audioLoader ? { audioLoader: options.audioLoader } : {}),
    ...(options.partLoader ? { partLoader: options.partLoader } : {}),
    ...(options.motionLoader ? { motionLoader: options.motionLoader } : {}),
    ...(options.motionAsset ? { motionAsset: options.motionAsset } : {}),
  };

  const baseCheck = validateText(origText, compileBase);
  const baseErrors = baseCheck.issues.filter((i) => i.severity === "error");
  if (baseErrors.length > 0 || !baseCheck.graph) {
    return {
      ok: false,
      error: baseErrors[0]?.message ?? "グラフの検証エラーにより探索できません。",
      candidates: [],
    };
  }

  const paramEntries = Object.entries(baseCheck.graph.params).filter(([, spec]) => spec.type === "number" || spec.type === "int");
  if (paramEntries.length === 0) {
    return {
      ok: false,
      error: "探索可能な数値 params がグラフに定義されていません。",
      candidates: [],
    };
  }

  const prng = new Prng(exploreSeed * 2654435761 + 17);
  const paramStrata = new Map<string, number[]>();
  for (const [name, spec] of paramEntries) {
    const baseVal = typeof spec.value === "number" ? spec.value : 0;
    const lo = spec.min ?? (baseVal === 0 ? 0 : baseVal * 0.6);
    const hi = spec.max ?? (baseVal === 0 ? 1 : baseVal * 1.4);
    const vals: number[] = [];
    for (let k = 0; k < count; k++) {
      if (k === 0) {
        vals.push(baseVal);
      } else {
        const u = (k - 1 + prng.nextFloat()) / Math.max(1, count - 1);
        const raw = lo + (hi - lo) * u;
        const val = spec.type === "int" ? Math.round(raw) : Math.round(raw * 1000) / 1000;
        vals.push(val);
      }
    }
    for (let k = count - 1; k >= 2; k--) {
      const j = 1 + Math.floor(prng.nextFloat() * k);
      const tmp = vals[k]!;
      vals[k] = vals[j]!;
      vals[j] = tmp;
    }
    paramStrata.set(name, vals);
  }

  const renderBase = {
    ...(options.audioLoader ? { audioLoader: options.audioLoader } : {}),
    ...(options.audioAssets ? { audioAssets: options.audioAssets } : {}),
  };

  const raw: Array<Omit<ExploredGraphCandidate, "rank">> = [];
  for (let i = 0; i < count; i++) {
    const params: Record<string, number> = {};
    const overrides: Record<string, string> = {};
    for (const [name] of paramEntries) {
      const v = paramStrata.get(name)![i]!;
      params[name] = v;
      overrides[name] = String(v);
    }

    const compiled = validateText(origText, { ...compileBase, overrides });
    if (!compiled.graph || compiled.issues.some((iss) => iss.severity === "error")) continue;
    const rendered = renderGraph(compiled.graph, renderBase);
    const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, compiled.graph.audio, {
      tonalGraph: hasActiveNoteSequencer(compiled.graph),
    });
    const sc = evaluateAudioScore(stats);
    raw.push({
      id: i + 1,
      params,
      score: sc.score,
      grade: sc.grade,
      stats,
      rendered,
      sampleRate: compiled.graph.audio.sampleRate,
      channels: compiled.graph.audio.channels,
      loop: compiled.graph.audio.loop,
    });
  }

  raw.sort((a, b) => b.score - a.score || a.stats.warnings.length - b.stats.warnings.length || a.id - b.id);
  const candidates: ExploredGraphCandidate[] = raw.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  return { ok: true, candidates };
}

export type ExploreAudioBuffer = StereoBuffer;
