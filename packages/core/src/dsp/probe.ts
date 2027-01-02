// 演出意図の反実仮想プローブ＆パラメータ直交性検査エンジン（Wave 26 柱 5 / 異色案 B）。
// 計画段階 /tri-review の指摘を完全反映：
// - disabled バイパスではなく RenderOptions.silencedNodes による厳密な無音化介入
// - captureAllNodes 全保持を廃止し onNodeBuffer による定数メモリ ERB 帯域計測
// - node.inputs と node.modDeps の両方を走査、非線形コンプでの増大も含む誠実な分類（attenuated/amplified/redistributed/preserved/unobservable/unreachable）
// - 知覚スケール正規化による直交性検査（bool/int/無境界/不感パラメータ完全対応）
// - 線形ゲインのみの音量揃え A/B 試聴コピー生成（リミッタ非適用・score 非汚染）

import { analyzeAudio } from "./analyze";
import { clamp, clampFinite, createStereoBuffer, dbToGain, gainToDb, type StereoBuffer } from "./buffer";
import { computeWindowedErbProfile } from "./erb";
import { renderGraph, type RenderOptions } from "./render";
import { validateText, type CompileOptions } from "../graph/compile";
import type { CompiledGraph, CompiledNode, DirectionProbeSpec } from "../graph/types";

export const MAX_DIRECTION_PROBES = 16;
export const MAX_ORTHOGONALITY_PARAMS = 12;

export type ProbeStageClassification =
  | "preserved"
  | "attenuated"
  | "amplified"
  | "redistributed"
  | "unobservable"
  | "unreachable";

export interface ProbeStageMeasurement {
  readonly nodeId: string;
  readonly nodeType: string;
  /** ソース帯域重み付き ERB コントラスト比（ベースライン対反実仮想、0..∞、100% クランプなし）。 */
  readonly weightedContrastPct: number;
  /** ベースライン − 反実仮想の符号付き RMS 変化量（dB）。正＝介入で減少、負＝介入で増加（コンプ解放等）。 */
  readonly signedRmsDeltaDb: number;
  /** 全帯域の絶対差分エネルギー比（0..∞）。 */
  readonly diffEnergyRatio: number;
  readonly classification: ProbeStageClassification;
}

export interface ProbeResult {
  readonly id: string;
  readonly intent: string;
  readonly reachable: boolean;
  readonly originNodes: readonly string[];
  readonly windowMs: readonly [number, number];
  readonly stages: readonly ProbeStageMeasurement[];
  readonly finalClassification: ProbeStageClassification;
  readonly finalContrastPct: number;
  readonly signedLufsDeltaDb: number;
  readonly signedCentroidDeltaHz: number;
  /** 意図した差が最も急落した下流ノード（帰属が成立する場合のみ設定）。 */
  readonly crushedAtNode: string | null;
  readonly passed: boolean;
  readonly note: string;
  /** A/B 試聴リクエスト時のみ生成する線形ゲイン揃え済みバッファ。 */
  readonly abAudio?: {
    readonly baseline: StereoBuffer;
    readonly counterfactual: StereoBuffer;
    readonly baselineGainDb: number;
    readonly counterfactualGainDb: number;
    readonly loudnessMatched: boolean;
  };
}

export interface OrthogonalityPairReport {
  readonly paramA: string;
  readonly paramB: string;
  readonly signedCosine: number;
  readonly absCosine: number;
  readonly status: "orthogonal" | "correlated" | "redundant" | "inert";
}

export interface OrthogonalityParamStatus {
  readonly param: string;
  readonly magnitude: number;
  readonly inert: boolean;
}

export interface DirectionProbeReport {
  readonly graphDurationSec: number;
  readonly sampleRate: number;
  readonly variant?: string;
  readonly probes: readonly ProbeResult[];
  readonly orthogonalityParams: readonly OrthogonalityParamStatus[];
  readonly orthogonalityPairs: readonly OrthogonalityPairReport[];
  readonly protect: readonly string[];
  readonly ok: boolean;
}

export interface RunDirectionProbesOptions {
  /** 既存のコンパイル環境をそのまま引き継ぐ不変コンテキスト。 */
  readonly compileOptions?: CompileOptions;
  readonly renderOptions?: Pick<RenderOptions, "audioAssets" | "audioLoader" | "renderMode">;
  /** 特定プローブ ID のみ実行する場合に指定。 */
  readonly probeId?: string;
  /** true のとき、線形ゲインのみで音量を揃えた A/B 試聴バッファを各プローブへ添付（最大 4 件・10 秒以下）。 */
  readonly includeAbAudio?: boolean;
}

interface NodeWindowStats {
  readonly erb: Float64Array;
  readonly rms: number;
  readonly peak: number;
}

function measureWindowStats(
  buf: StereoBuffer,
  s0: number,
  s1: number,
  sr: number,
): NodeWindowStats {
  const start = Math.max(0, Math.min(buf.length, s0));
  const end = Math.max(start, Math.min(buf.length, s1));
  const len = end - start;
  let sumSq = 0;
  let peak = 0;
  for (let i = start; i < end; i++) {
    const l = buf.left[i]!;
    const r = buf.right[i]!;
    sumSq += 0.5 * (l * l + r * r);
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
  }
  const rms = len > 0 ? Math.sqrt(sumSq / len) : 0;
  const erb = computeWindowedErbProfile(buf.left, buf.right, start, end, sr, 1024);
  return { erb, rms, peak };
}

/** 起点集合から inputs および modDeps を辿って出力ソースへ到達する下流ノード集合をトポロジカル順で返す。 */
function collectDownstreamPath(
  graph: CompiledGraph,
  origins: ReadonlySet<string>,
): { readonly path: readonly string[]; readonly reachesOutput: boolean } {
  // 逆グラフ: 出力から到達可能なノード集合
  const canReachOut = new Set<string>();
  const stack: string[] = [graph.outputSource];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (canReachOut.has(cur)) continue;
    canReachOut.add(cur);
    const node = graph.nodes[cur];
    if (!node) continue;
    for (const up of Object.values(node.inputs)) stack.push(up);
    for (const up of node.modDeps) stack.push(up);
  }

  // 順方向: origins から inputs または modDeps で到達するノード集合
  const affected = new Set<string>();
  for (const nid of graph.order) {
    const node = graph.nodes[nid];
    if (!node) continue;
    if (origins.has(nid)) {
      affected.add(nid);
      continue;
    }
    const usesAffected =
      Object.values(node.inputs).some((u) => affected.has(u)) ||
      node.modDeps.some((u) => affected.has(u));
    if (usesAffected) affected.add(nid);
  }

  const path = graph.order.filter((nid) => affected.has(nid) && canReachOut.has(nid));
  const reachesOutput = affected.has(graph.outputSource);
  return { path, reachesOutput };
}

/** 線形ゲインのみ（リミッタ非適用）でベースラインと反実仮想の試聴コピーをピーク安全に音量揃えする。 */
function buildLinearMatchedAb(
  base: StereoBuffer,
  cf: StereoBuffer,
  sr: number,
  channels: 1 | 2,
  loop: boolean,
): NonNullable<ProbeResult["abAudio"]> {
  const audioSpec = { duration: base.length / sr, sampleRate: sr, channels, loop, numSamples: base.length };
  const sBase = analyzeAudio(base, base, audioSpec);
  const sCf = analyzeAudio(cf, cf, audioSpec);

  const lufsBase = sBase.summary.lufs;
  const lufsCf = sCf.summary.lufs;
  const canMatch = Number.isFinite(lufsBase) && Number.isFinite(lufsCf) && lufsBase > -70 && lufsCf > -70;

  let gBaseDb = 0;
  let gCfDb = 0;
  if (canMatch) {
    const targetLufs = Math.min(lufsBase, lufsCf);
    gBaseDb = clamp(targetLufs - lufsBase, -48, 18);
    gCfDb = clamp(targetLufs - lufsCf, -48, 18);
  }
  const residualLufsDiff = canMatch ? Math.abs((lufsBase + gBaseDb) - (lufsCf + gCfDb)) : Number.POSITIVE_INFINITY;
  const loudnessMatched = canMatch && residualLufsDiff <= 1.0;

  // クリップ防止のため共通リニア上限を算出（リミッタを掛けず波形ダイナミクスを完全維持）
  let peakB = 0;
  let peakC = 0;
  for (let i = 0; i < base.length; i++) {
    const ab = Math.max(Math.abs(base.left[i]!), Math.abs(base.right[i]!));
    const ac = Math.max(Math.abs(cf.left[i]!), Math.abs(cf.right[i]!));
    if (ab > peakB) peakB = ab;
    if (ac > peakC) peakC = ac;
  }
  const gB = dbToGain(gBaseDb);
  const gC = dbToGain(gCfDb);
  const maxAfter = Math.max(peakB * gB, peakC * gC);
  const headroomScale = maxAfter > 0.94 ? 0.94 / maxAfter : 1;
  const extraDb = headroomScale < 1 ? gainToDb(headroomScale) : 0;

  const outB = createStereoBuffer(base.length);
  const outC = createStereoBuffer(cf.length);
  const finalB = gB * headroomScale;
  const finalC = gC * headroomScale;
  for (let i = 0; i < base.length; i++) {
    outB.left[i] = base.left[i]! * finalB;
    outB.right[i] = base.right[i]! * finalB;
    outC.left[i] = cf.left[i]! * finalC;
    outC.right[i] = cf.right[i]! * finalC;
  }

  return {
    baseline: outB,
    counterfactual: outC,
    baselineGainDb: Math.round((gBaseDb + extraDb) * 100) / 100,
    counterfactualGainDb: Math.round((gCfDb + extraDb) * 100) / 100,
    loudnessMatched,
  };
}

/** 演出意図の反実仮想プローブとパラメータ直交性を実行する（score には一切影響しない）。 */
export function runDirectionProbes(
  baseGraph: CompiledGraph,
  sourceText: string,
  options: RunDirectionProbesOptions = {},
): DirectionProbeReport {
  const dir = baseGraph.direction;
  const sr = baseGraph.audio.sampleRate;
  const numSamples = baseGraph.audio.numSamples;
  const baseRenderMode = options.renderOptions?.renderMode ?? "export";
  const effectiveAudioLoader = options.renderOptions?.audioLoader ?? options.compileOptions?.audioLoader;
  const baseCompileOpts: CompileOptions = {
    ...(options.compileOptions ?? {}),
    ...(baseGraph.motion?.data && !options.compileOptions?.motionAsset && !options.compileOptions?.motionLoader
      ? { motionAsset: baseGraph.motion.data }
      : {}),
    ...(options.compileOptions?.durationOverride === undefined && !options.compileOptions?.variant
      ? { durationOverride: baseGraph.audio.duration }
      : {}),
    skipVariantCheck: true,
    skipParamRangeCheck: true,
  };

  if (!dir) {
    if (options.probeId) {
      return {
        graphDurationSec: baseGraph.audio.duration,
        sampleRate: sr,
        ...(options.compileOptions?.variant ? { variant: options.compileOptions.variant } : {}),
        probes: [{
          id: options.probeId,
          intent: "",
          reachable: false,
          originNodes: [],
          windowMs: [0, Math.round(baseGraph.audio.duration * 1000)],
          stages: [],
          finalClassification: "unreachable",
          finalContrastPct: 0,
          signedLufsDeltaDb: 0,
          signedCentroidDeltaHz: 0,
          crushedAtNode: null,
          passed: false,
          note: `指定されたプローブ ID "${options.probeId}" が見つかりません（direction セクション未定義）。`,
        }],
        orthogonalityParams: [],
        orthogonalityPairs: [],
        protect: [],
        ok: false,
      };
    }
    return {
      graphDurationSec: baseGraph.audio.duration,
      sampleRate: sr,
      ...(options.compileOptions?.variant ? { variant: options.compileOptions.variant } : {}),
      probes: [],
      orthogonalityParams: [],
      orthogonalityPairs: [],
      protect: [],
      ok: true,
    };
  }

  const allProbes = options.probeId
    ? dir.probes.filter((p) => p.id === options.probeId)
    : dir.probes.slice(0, MAX_DIRECTION_PROBES);

  if (options.probeId && allProbes.length === 0) {
    return {
      graphDurationSec: baseGraph.audio.duration,
      sampleRate: sr,
      ...(options.compileOptions?.variant ? { variant: options.compileOptions.variant } : {}),
      probes: [{
        id: options.probeId,
        intent: "",
        reachable: false,
        originNodes: [],
        windowMs: [0, Math.round(baseGraph.audio.duration * 1000)],
        stages: [],
        finalClassification: "unreachable",
        finalContrastPct: 0,
        signedLufsDeltaDb: 0,
        signedCentroidDeltaHz: 0,
        crushedAtNode: null,
        passed: false,
        note: `指定されたプローブ ID "${options.probeId}" が direction.probes に見つかりません。`,
      }],
      orthogonalityParams: [],
      orthogonalityPairs: [],
      protect: dir.protect,
      ok: false,
    };
  }

  // 各プローブの測定窓サンプル範囲を事前に確定し、1 回のベースライン描画で必要なノードの軽量統計だけ収集
  const probeWindows = allProbes.map((p) => {
    const startMs = clampFinite(p.window?.startMs ?? 0, 0, baseGraph.audio.duration * 1000);
    const endMs = clampFinite(p.window?.endMs ?? baseGraph.audio.duration * 1000, startMs + 5, baseGraph.audio.duration * 1000);
    return {
      startMs,
      endMs,
      s0: Math.max(0, Math.min(numSamples, Math.round((startMs / 1000) * sr))),
      s1: Math.max(1, Math.min(numSamples, Math.round((endMs / 1000) * sr))),
    };
  });

  // ベースラインのノード別ウィンドウ統計（onNodeBuffer で定数メモリ抽出、全バッファ保持なし）
  const baseStatsByProbe: Map<string, NodeWindowStats>[] = allProbes.map(() => new Map());
  const baseRender = renderGraph(baseGraph, {
    ...(options.renderOptions?.audioAssets ? { audioAssets: options.renderOptions.audioAssets } : {}),
    ...(effectiveAudioLoader ? { audioLoader: effectiveAudioLoader } : {}),
    renderMode: baseRenderMode,
    onNodeBuffer: (nodeId, buf) => {
      for (let pi = 0; pi < allProbes.length; pi++) {
        const w = probeWindows[pi]!;
        baseStatsByProbe[pi]!.set(nodeId, measureWindowStats(buf, w.s0, w.s1, sr));
      }
    },
  });
  const baseFinalAnalysis = analyzeAudio(baseRender.buffer, baseRender.stereoBeforeMono, baseGraph.audio);

  const probeResults: ProbeResult[] = [];
  let abGeneratedCount = 0;

  for (let pi = 0; pi < allProbes.length; pi++) {
    const spec: DirectionProbeSpec = allProbes[pi]!;
    const win = probeWindows[pi]!;
    const baseStatsMap = baseStatsByProbe[pi]!;

    // 反実仮想グラフのコンパイル（set 介入がある場合は不変ベースライン設定へ上乗せ・失敗時は明示失敗）
    let cfGraph = baseGraph;
    const hasSetIntervention = Boolean(spec.intervention.set && Object.keys(spec.intervention.set).length > 0);
    if (hasSetIntervention) {
      const mergedOverrides: Record<string, string> = { ...(baseCompileOpts.overrides ?? {}) };
      for (const [k, v] of Object.entries(spec.intervention.set!)) {
        mergedOverrides[k] = String(v);
      }
      const recompiled = validateText(sourceText, {
        ...baseCompileOpts,
        overrides: mergedOverrides,
      });
      if (!recompiled.graph) {
        const errMsg = recompiled.issues.filter((i) => i.severity === "error").map((i) => i.message).join("; ");
        probeResults.push({
          id: spec.id,
          intent: spec.intent,
          reachable: false,
          originNodes: [...(spec.intervention.mute ?? []), ...(spec.intervention.bypass ?? [])],
          windowMs: [win.startMs, win.endMs],
          stages: [],
          finalClassification: "unreachable",
          finalContrastPct: 0,
          signedLufsDeltaDb: 0,
          signedCentroidDeltaHz: 0,
          crushedAtNode: null,
          passed: false,
          note: `反実仮想 set 介入のコンパイルに失敗しました: ${errMsg || "不明なエラー"}`,
        });
        continue;
      }
      cfGraph = recompiled.graph;
    }

    const silencedNodes = spec.intervention.mute ? new Set(spec.intervention.mute) : undefined;
    const bypassNodes = spec.intervention.bypass ? new Set(spec.intervention.bypass) : undefined;

    const cfStatsMap = new Map<string, NodeWindowStats>();
    const cfRender = renderGraph(cfGraph, {
      ...(options.renderOptions?.audioAssets ? { audioAssets: options.renderOptions.audioAssets } : {}),
      ...(effectiveAudioLoader ? { audioLoader: effectiveAudioLoader } : {}),
      renderMode: baseRenderMode,
      ...(silencedNodes && silencedNodes.size > 0 ? { silencedNodes } : {}),
      ...(bypassNodes && bypassNodes.size > 0 ? { bypassNodes } : {}),
      onNodeBuffer: (nodeId, buf) => {
        cfStatsMap.set(nodeId, measureWindowStats(buf, win.s0, win.s1, sr));
      },
    });
    const cfFinalAnalysis = analyzeAudio(cfRender.buffer, cfRender.stereoBeforeMono, cfGraph.audio);

    // 介入起点ノード集合を確定（mute/bypass 指定ノードと set 介入の最小起点ノード群を和集合で統合）
    const originSet = new Set<string>();
    for (const id of spec.intervention.mute ?? []) originSet.add(id);
    for (const id of spec.intervention.bypass ?? []) originSet.add(id);

    if (hasSetIntervention || originSet.size === 0) {
      const changed = new Set<string>();
      for (const nid of baseGraph.order) {
        const b = baseStatsMap.get(nid);
        const c = cfStatsMap.get(nid);
        if (!b || !c) continue;
        let diff = Math.abs(b.rms - c.rms);
        for (let k = 0; k < b.erb.length; k++) diff += Math.abs(b.erb[k]! - c.erb[k]!);
        if (diff > 1e-9) changed.add(nid);
      }
      for (const nid of changed) {
        const node = baseGraph.nodes[nid];
        if (!node) continue;
        const upChanged =
          Object.values(node.inputs).some((u) => changed.has(u) || originSet.has(u)) ||
          node.modDeps.some((u) => changed.has(u) || originSet.has(u));
        if (!upChanged) originSet.add(nid);
      }
    }

    const { path, reachesOutput } = collectDownstreamPath(baseGraph, originSet);

    if (!reachesOutput) {
      probeResults.push({
        id: spec.id,
        intent: spec.intent,
        reachable: false,
        originNodes: [...originSet],
        windowMs: [win.startMs, win.endMs],
        stages: [],
        finalClassification: "unreachable",
        finalContrastPct: 0,
        signedLufsDeltaDb: 0,
        signedCentroidDeltaHz: 0,
        crushedAtNode: null,
        passed: false,
        note: "介入対象ノードが出力へ到達していません（デッドブランチまたは上流遮断）。",
      });
      continue;
    }

    // モジュレータ専用起点（mod.* / env.* 等、音声 inputs でなく modDeps 経由のみで接続される起点）を判定し、
    // 変調起点については最初の被変調オーディオノードの差分帯域から ERB 重みを算出する
    const usedAsAudioInput = new Set<string>();
    for (const nid of path) {
      const nd = baseGraph.nodes[nid];
      if (!nd) continue;
      for (const up of Object.values(nd.inputs)) usedAsAudioInput.add(up);
    }
    if (baseGraph.outputSource) usedAsAudioInput.add(baseGraph.outputSource);

    const weightSourceIds = new Set<string>();
    const modOnlyOrigins = new Set<string>();
    for (const oid of originSet) {
      const nd = baseGraph.nodes[oid];
      const isModType = Boolean(nd && (nd.type.startsWith("mod.") || nd.type.startsWith("env.")));
      if (isModType || !usedAsAudioInput.has(oid)) {
        modOnlyOrigins.add(oid);
      } else {
        weightSourceIds.add(oid);
      }
    }
    if (modOnlyOrigins.size > 0) {
      for (const nid of path) {
        if (originSet.has(nid)) continue;
        const nd = baseGraph.nodes[nid];
        if (!nd) continue;
        const directlyModulated = nd.modDeps.some((u) => modOnlyOrigins.has(u));
        if (directlyModulated && usedAsAudioInput.has(nid)) {
          weightSourceIds.add(nid);
        }
      }
    }
    if (weightSourceIds.size === 0) {
      for (const oid of originSet) weightSourceIds.add(oid);
    }

    // 介入起点の ERB 帯域分布を重みベクトルとして構築（コンプ解放による他帯域ポンピングの誤認を防止）
    const originWeights = new Float64Array(24);
    let weightSum = 0;
    for (const wid of weightSourceIds) {
      const b = baseStatsMap.get(wid);
      const c = cfStatsMap.get(wid);
      if (!b || !c) continue;
      for (let k = 0; k < 24; k++) {
        const d = Math.abs(b.erb[k]! - c.erb[k]!);
        originWeights[k] = originWeights[k]! + d;
        weightSum += d;
      }
    }
    if (weightSum <= 1e-12) {
      originWeights.fill(1 / 24);
    } else {
      for (let k = 0; k < 24; k++) originWeights[k] = originWeights[k]! / weightSum;
    }

    // DAG 親エッジ基準で各ステージの減衰・潰れを正確に帰属させる
    const stages: ProbeStageMeasurement[] = [];
    const stageByNodeId = new Map<string, ProbeStageMeasurement>();
    for (const nid of path) {
      const node: CompiledNode | undefined = baseGraph.nodes[nid];
      const b = baseStatsMap.get(nid);
      const c = cfStatsMap.get(nid);
      if (!node || !b || !c) continue;

      let weightedRelDiff = 0;
      let totalDiffE = 0;
      let totalBaseE = 0;
      let posBandSum = 0;
      let negBandSum = 0;

      for (let k = 0; k < 24; k++) {
        const eb = b.erb[k]!;
        const ec = c.erb[k]!;
        const delta = eb - ec;
        const absD = Math.abs(delta);
        const denom = Math.max(eb, ec, 1e-9);
        weightedRelDiff += originWeights[k]! * (absD / denom);
        totalDiffE += absD;
        totalBaseE += eb;
        if (delta > 0) posBandSum += delta;
        else negBandSum += -delta;
      }

      const contrastPct = Math.round(weightedRelDiff * 1000) / 10;
      const rmsBaseDb = gainToDb(b.rms);
      const rmsCfDb = gainToDb(c.rms);
      const signedRmsDeltaDb = Math.round((rmsBaseDb - rmsCfDb) * 100) / 100;
      const diffEnergyRatio = totalBaseE > 1e-12 ? Math.round((totalDiffE / totalBaseE) * 1000) / 1000 : 0;

      // このノードの直接上流（inputs / modDeps）のうち path 内の最大コントラストを親基準とする
      let maxParentContrast = -1;
      for (const up of Object.values(node.inputs)) {
        const ps = stageByNodeId.get(up);
        if (ps && ps.weightedContrastPct > maxParentContrast) maxParentContrast = ps.weightedContrastPct;
      }
      for (const up of node.modDeps) {
        const ps = stageByNodeId.get(up);
        if (ps && ps.weightedContrastPct > maxParentContrast) maxParentContrast = ps.weightedContrastPct;
      }

      let classification: ProbeStageClassification;
      if (contrastPct < 3.0) {
        classification = "unobservable";
      } else if (signedRmsDeltaDb < -0.5 && negBandSum > posBandSum * 1.15) {
        classification = "amplified";
      } else if (posBandSum > 1e-9 && negBandSum > posBandSum * 0.45 && posBandSum > negBandSum * 0.45) {
        classification = "redistributed";
      } else if (maxParentContrast >= 0 && contrastPct < maxParentContrast * 0.65) {
        classification = "attenuated";
      } else {
        classification = "preserved";
      }

      const st: ProbeStageMeasurement = {
        nodeId: nid,
        nodeType: node.type,
        weightedContrastPct: contrastPct,
        signedRmsDeltaDb,
        diffEnergyRatio,
        classification,
      };
      stages.push(st);
      stageByNodeId.set(nid, st);
    }

    // 最大減衰（潰れ）が発生した下流ノードを DAG の直接親エッジ差分から特定（並列枝の誤帰属を防止）
    let crushedAtNode: string | null = null;
    let worstDrop = 0;
    for (const cur of stages) {
      if (cur.classification === "amplified") continue;
      const node = baseGraph.nodes[cur.nodeId];
      if (!node) continue;
      let parentMax = -1;
      for (const up of Object.values(node.inputs)) {
        const ps = stageByNodeId.get(up);
        if (ps && ps.weightedContrastPct > parentMax) parentMax = ps.weightedContrastPct;
      }
      for (const up of node.modDeps) {
        const ps = stageByNodeId.get(up);
        if (ps && ps.weightedContrastPct > parentMax) parentMax = ps.weightedContrastPct;
      }
      if (parentMax < 0) continue;
      const drop = parentMax - cur.weightedContrastPct;
      if (drop > worstDrop && drop >= 15) {
        worstDrop = drop;
        crushedAtNode = cur.nodeId;
      }
    }

    const finalStage = stages[stages.length - 1];
    const finalContrastPct = finalStage?.weightedContrastPct ?? 0;
    const finalClassification = finalStage?.classification ?? "unobservable";
    const minSurvival = clampFinite(spec.minSurvival ?? 15, 0, 100);
    const passed = finalClassification !== "unobservable" && finalContrastPct >= minSurvival;

    const signedLufsDeltaDb = Math.round((baseFinalAnalysis.summary.lufs - cfFinalAnalysis.summary.lufs) * 100) / 100;
    const signedCentroidDeltaHz = Math.round(baseFinalAnalysis.summary.centroidHz - cfFinalAnalysis.summary.centroidHz);

    let abAudio: ProbeResult["abAudio"];
    if (options.includeAbAudio && abGeneratedCount < 4 && baseGraph.audio.duration <= 10) {
      abAudio = buildLinearMatchedAb(
        baseRender.buffer,
        cfRender.buffer,
        sr,
        baseGraph.audio.channels,
        baseGraph.audio.loop,
      );
      abGeneratedCount++;
    }

    const note = passed
      ? `最終出力までソース帯域コントラスト ${finalContrastPct}% が残存（${finalClassification}）。`
      : crushedAtNode
        ? `意図した差がノード "${crushedAtNode}" で急減しました（最終コントラスト ${finalContrastPct}% < 基準 ${minSurvival}%）。`
        : `最終出力での差が僅少です（最終コントラスト ${finalContrastPct}% < 基準 ${minSurvival}%）。`;

    probeResults.push({
      id: spec.id,
      intent: spec.intent,
      reachable: true,
      originNodes: [...originSet],
      windowMs: [win.startMs, win.endMs],
      stages,
      finalClassification,
      finalContrastPct,
      signedLufsDeltaDb,
      signedCentroidDeltaHz,
      crushedAtNode,
      passed,
      note,
      ...(abAudio ? { abAudio } : {}),
    });
  }

  // パラメータ直交性検査（知覚スケール正規化＋bool/int/無境界/不感対応）
  const orthoList = dir.orthogonality.slice(0, MAX_ORTHOGONALITY_PARAMS);
  const deltaVectors = new Map<string, Float64Array>();
  const orthogonalityParams: OrthogonalityParamStatus[] = [];

  for (const pName of orthoList) {
    const pDef = baseGraph.params[pName];
    if (!pDef) continue;

    const candidates: string[] = [];
    if (pDef.type === "bool") {
      candidates.push(String(!(pDef.value === true)));
    } else {
      const cur = Number(pDef.value);
      const hasBounds = pDef.min !== undefined && pDef.max !== undefined && pDef.max > pDef.min;
      const span = hasBounds ? pDef.max! - pDef.min! : Math.max(Math.abs(cur), 1);
      const step = pDef.type === "int" ? Math.max(1, Math.round(span * 0.2)) : span * 0.2;
      const tryOffsets = [step, -step, step * 0.5, -step * 0.5];
      const seen = new Set<string>();
      for (const off of tryOffsets) {
        let next = cur + off;
        if (pDef.max !== undefined && next > pDef.max) next = pDef.max;
        if (pDef.min !== undefined && next < pDef.min) next = pDef.min;
        if (pDef.type === "int") next = Math.round(next);
        if (next === cur) continue;
        const key = String(next);
        if (!seen.has(key)) {
          seen.add(key);
          candidates.push(key);
        }
      }
    }

    let pertGraph: CompiledGraph | undefined;
    for (const perturbedVal of candidates) {
      const mergedOverrides: Record<string, string> = {
        ...(baseCompileOpts.overrides ?? {}),
        [pName]: perturbedVal,
      };
      const pertCompiled = validateText(sourceText, { ...baseCompileOpts, overrides: mergedOverrides });
      if (pertCompiled.graph) {
        pertGraph = pertCompiled.graph;
        break;
      }
    }
    if (!pertGraph) {
      orthogonalityParams.push({ param: pName, magnitude: 0, inert: true });
      continue;
    }
    const pertRender = renderGraph(pertGraph, {
      ...(options.renderOptions?.audioAssets ? { audioAssets: options.renderOptions.audioAssets } : {}),
      ...(effectiveAudioLoader ? { audioLoader: effectiveAudioLoader } : {}),
      renderMode: baseRenderMode,
    });
    const pertAnalysis = analyzeAudio(pertRender.buffer, pertRender.stereoBeforeMono, pertGraph.audio);

    // 知覚正規化 10 次元デルタベクトル（Hz/ms/dB の単位支配を完全排除）
    const bS = baseFinalAnalysis.summary;
    const pS = pertAnalysis.summary;
    const safeLog2 = (a: number, b: number): number => Math.log2((Math.max(1, a)) / (Math.max(1, b)));
    const vec = new Float64Array([
      clampFinite((pS.lufs - bS.lufs) / 6, -5, 5),
      clampFinite(safeLog2(pS.centroidHz, bS.centroidHz) * 2, -5, 5),
      clampFinite(safeLog2(pS.attackMs + 1, bS.attackMs + 1), -5, 5),
      clampFinite(safeLog2(pS.activeDurationMs + 10, bS.activeDurationMs + 10), -5, 5),
      clampFinite((pS.bands.sub - bS.bands.sub) * 6, -5, 5),
      clampFinite((pS.bands.bass - bS.bands.bass) * 6, -5, 5),
      clampFinite((pS.bands.lowMid - bS.bands.lowMid) * 6, -5, 5),
      clampFinite((pS.bands.mid - bS.bands.mid) * 6, -5, 5),
      clampFinite((pS.bands.presence - bS.bands.presence) * 6, -5, 5),
      clampFinite((pS.bands.air - bS.bands.air) * 6, -5, 5),
    ]);
    let magSq = 0;
    for (let k = 0; k < vec.length; k++) magSq += vec[k]! * vec[k]!;
    const mag = Math.sqrt(magSq);
    const inert = mag < 1e-4;
    deltaVectors.set(pName, vec);
    orthogonalityParams.push({ param: pName, magnitude: Math.round(mag * 1000) / 1000, inert });
  }

  const orthogonalityPairs: OrthogonalityPairReport[] = [];
  for (let i = 0; i < orthoList.length; i++) {
    for (let j = i + 1; j < orthoList.length; j++) {
      const pA = orthoList[i]!;
      const pB = orthoList[j]!;
      const vA = deltaVectors.get(pA);
      const vB = deltaVectors.get(pB);
      if (!vA || !vB) continue;
      let dot = 0;
      let nA = 0;
      let nB = 0;
      for (let k = 0; k < vA.length; k++) {
        dot += vA[k]! * vB[k]!;
        nA += vA[k]! * vA[k]!;
        nB += vB[k]! * vB[k]!;
      }
      if (nA < 1e-8 || nB < 1e-8) {
        orthogonalityPairs.push({ paramA: pA, paramB: pB, signedCosine: 0, absCosine: 0, status: "inert" });
        continue;
      }
      const signed = clamp(dot / Math.sqrt(nA * nB), -1, 1);
      const abs = Math.abs(signed);
      const status: OrthogonalityPairReport["status"] =
        abs >= 0.88 ? "redundant" : abs >= 0.65 ? "correlated" : "orthogonal";
      orthogonalityPairs.push({
        paramA: pA,
        paramB: pB,
        signedCosine: Math.round(signed * 1000) / 1000,
        absCosine: Math.round(abs * 1000) / 1000,
        status,
      });
    }
  }

  const ok =
    probeResults.every((p) => p.passed) &&
    orthogonalityPairs.every((o) => o.status !== "redundant" && o.status !== "inert");

  return {
    graphDurationSec: baseGraph.audio.duration,
    sampleRate: sr,
    ...(options.compileOptions?.variant ? { variant: options.compileOptions.variant } : {}),
    probes: probeResults,
    orthogonalityParams,
    orthogonalityPairs,
    protect: dir.protect,
    ok,
  };
}
