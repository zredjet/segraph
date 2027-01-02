// 純粋 TypeScript 決定的 DSP レンダラ（SPEC 6 章・9 章）。
// Node API も Web API も使わず、CLI と GUI エディタの両方で完全同一のコードを実行する。

import {
  CONTROL_BLOCK_SIZE,
  type AudioFileLoader,
  type CompiledGraph,
  type CompiledNode,
  type DecodedAudio,
  type ResolvedNoteEvent,
} from "../graph/types";
import type { ProcessContext } from "../nodes/define";
import { getNodeDef } from "../nodes/registry";
import { ParamStream, clamp, createStereoBuffer, dbToGain, panGains, type StereoBuffer } from "./buffer";
import { evaluatePartContracts, type PartContractReport } from "./contract";
import { applyDownstreamSoftProof, type DownstreamBusProfile } from "./softproof";

export class DspRenderError extends Error {
  constructor(
    readonly code: "E_DSP_NAN" | "E_DSP_NODE",
    readonly nodeId: string,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

export interface LayerBufferInfo {
  readonly slot: number;
  readonly nodeId: string;
  readonly offsetSec: number;
  readonly gainDb: number;
  readonly buffer: StereoBuffer;
}

export interface NodeTiming {
  readonly nodeId: string;
  readonly type: string;
  readonly elapsedMs: number;
  readonly bypassed: boolean;
}

export interface StemBufferInfo {
  readonly slot: number;
  readonly nodeId: string;
  readonly offsetSec: number;
  readonly gainDb: number;
  readonly pan: number;
  /** mix.layers の offset / gain / pan / masterGain を適用した同期済みステム波形（DAW で t=0 並列配置可能）。 */
  readonly buffer: StereoBuffer;
}

export interface StemsExportBundle {
  readonly busNodeId: string;
  readonly stems: readonly StemBufferInfo[];
  /** mix.layers より後段で実際に稼働しているノード ID（リバーブ・リミッター等）。 */
  readonly postMixNodes: readonly string[];
  /** true のとき、全ステムの単純加算がマスター出力と一致する（後段に非線形/空間処理がない）。 */
  readonly preMasterSumExact: boolean;
}

export interface RenderOutput {
  /** 最終出力（1 周期分、numSamples 長。channels===1 なら L=R モノラル化済み）。 */
  readonly buffer: StereoBuffer;
  /** 出力前のステレオ信号（モノラルダウンミックス耐性の計算用）。 */
  readonly stereoBeforeMono: StereoBuffer;
  /** 最終ミキサー（mix.layers）に入力された各層の切り出しバッファ（--layers 用）。 */
  readonly layers: readonly LayerBufferInfo[];
  /** ルーラー表示用の層開始オフセット時刻（秒）と名前。 */
  readonly markers: readonly { timeSec: number; label: string }[];
  /** captureAllNodes: true のとき、全ノードの 1 周期分バッファ（エディタのサムネイル・ソロ試聴用）。 */
  readonly nodeBuffers?: ReadonlyMap<string, StereoBuffer>;
  /** profile: true のとき、実行順ごとのノード処理時間（ms）。 */
  readonly nodeTimings?: readonly NodeTiming[];
  /** renderMode: "export" で自動バイパスされた monitorOnly ノード ID 一覧。 */
  readonly monitorBypassedNodes?: readonly string[];
  /** 契約付き part サイトの検査結果（契約付き部品があるとき自動算出）。 */
  readonly partContracts?: readonly PartContractReport[];
  /** captureStems: true のとき、mix.layers から生成された同期済みステム束。 */
  readonly stemsBundle?: StemsExportBundle;
}

function extractEnvAtBlocks(
  buf: StereoBuffer,
  totalSamples: number,
  blockCount: number,
  sampleRate: number,
  attackSec: number,
  releaseSec: number,
): Float64Array {
  const atkCoeff = 1 - Math.exp(-1 / Math.max(1, attackSec * sampleRate));
  const relCoeff = 1 - Math.exp(-1 / Math.max(1, releaseSec * sampleRate));
  const out = new Float64Array(blockCount);
  let env = 0;
  let nextBlock = 0;

  for (let i = 0; i < totalSamples; i++) {
    const level = Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!));
    env = level > env ? env + (level - env) * atkCoeff : env + (level - env) * relCoeff;
    if (i === nextBlock * CONTROL_BLOCK_SIZE && nextBlock < blockCount) {
      out[nextBlock] = env;
      nextBlock++;
    }
  }
  while (nextBlock < blockCount) {
    out[nextBlock] = env;
    nextBlock++;
  }
  return out;
}

function buildParamStreams(
  node: CompiledNode,
  numSamples: number,
  totalSamples: number,
  sampleRate: number,
  loop: boolean,
  buffers: ReadonlyMap<string, StereoBuffer>,
): Readonly<Record<string, ParamStream>> {
  const streams: Record<string, ParamStream> = {};
  const hasDynamic = Object.values(node.params).some((p) => p.kind === "animated" || p.kind === "modulated");
  if (!hasDynamic) {
    for (const [k, v] of Object.entries(node.params)) {
      if (v.kind === "const") streams[k] = ParamStream.constant(v.value);
      else if (v.kind === "int") streams[k] = ParamStream.constant(v.value);
    }
    return streams;
  }

  const blockCount = Math.ceil(totalSamples / CONTROL_BLOCK_SIZE) + 1;
  const arrays: Record<string, Float64Array> = {};
  const envCaches: Record<string, Float64Array> = {};
  const siblings: Record<string, number> = {};

  for (const [k, v] of Object.entries(node.params)) {
    if (v.kind === "const" || v.kind === "int") {
      streams[k] = ParamStream.constant(v.value);
      siblings[k] = v.value;
    } else if (v.kind === "animated") {
      arrays[k] = new Float64Array(blockCount);
    } else if (v.kind === "modulated") {
      arrays[k] = new Float64Array(blockCount);
      siblings[k] = v.base;
      for (let ri = 0; ri < v.routes.length; ri++) {
        const r = v.routes[ri]!;
        if (r.sourceMode === "env") {
          const srcBuf = buffers.get(r.sourceNode);
          if (srcBuf) {
            envCaches[`${k}:${ri}`] = extractEnvAtBlocks(srcBuf, totalSamples, blockCount, sampleRate, r.attack, r.release);
          }
        }
        if (r.auxNode && r.auxMode === "env") {
          const auxBuf = buffers.get(r.auxNode);
          if (auxBuf) {
            envCaches[`${k}:${ri}:aux`] = extractEnvAtBlocks(auxBuf, totalSamples, blockCount, sampleRate, r.attack, r.release);
          }
        }
      }
    }
  }

  for (let b = 0; b < blockCount; b++) {
    const rawSample = Math.min(totalSamples - 1, b * CONTROL_BLOCK_SIZE);
    const inCycle = loop ? rawSample % numSamples : rawSample;
    const s = inCycle / sampleRate;
    const t = loop
      ? inCycle / numSamples
      : numSamples > 1
        ? inCycle / (numSamples - 1)
        : 0;

    for (const pName of node.paramOrder) {
      const pVal = node.params[pName];
      if (!pVal) continue;
      if (pVal.kind === "animated") {
        const val = pVal.evaluate(s, t, siblings);
        siblings[pName] = val;
        arrays[pName]![b] = val;
      } else if (pVal.kind === "modulated") {
        const baseVal = pVal.baseEval ? pVal.baseEval(s, t, siblings) : pVal.base;
        let linearSum = 0;
        let expOctaves = 0;

        for (let ri = 0; ri < pVal.routes.length; ri++) {
          const route = pVal.routes[ri]!;
          const srcBuf = buffers.get(route.sourceNode);
          let sig = 0;
          if (srcBuf) {
            if (route.sourceMode === "env") {
              sig = (envCaches[`${pName}:${ri}`]?.[b] ?? 0) * route.gain;
            } else {
              sig = 0.5 * (srcBuf.left[rawSample]! + srcBuf.right[rawSample]!) * route.gain;
            }
          }
          if (!route.bipolar) {
            sig = route.sourceMode === "env" ? clamp(sig, 0, 1) : 0.5 * (clamp(sig, -1, 1) + 1);
          }
          if (route.shape !== 1) {
            sig = Math.sign(sig) * Math.pow(Math.abs(sig), route.shape);
          }
          if (route.auxNode) {
            const auxBuf = buffers.get(route.auxNode);
            let auxSig = 0;
            if (auxBuf) {
              auxSig =
                route.auxMode === "env"
                  ? (envCaches[`${pName}:${ri}:aux`]?.[b] ?? 0)
                  : 0.5 * (auxBuf.left[rawSample]! + auxBuf.right[rawSample]!);
            }
            sig *= auxSig;
          }
          if (route.curve === "exp") {
            expOctaves += sig * route.amount;
          } else {
            linearSum += sig * route.amount;
          }
        }

        const linVal = baseVal + linearSum;
        const rawVal = expOctaves !== 0 ? linVal * Math.pow(2, clamp(expOctaves, -12, 12)) : linVal;
        const val = clamp(rawVal, pVal.clampMin, pVal.clampMax);
        siblings[pName] = val;
        arrays[pName]![b] = val;
      }
    }
  }

  for (const [k, arr] of Object.entries(arrays)) {
    streams[k] = ParamStream.controlRate(arr, CONTROL_BLOCK_SIZE);
  }
  return streams;
}

function checkFiniteBuffer(buf: StereoBuffer, nodeId: string, sampleRate: number): void {
  for (let i = 0; i < buf.length; i++) {
    const l = buf.left[i]!;
    const r = buf.right[i]!;
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      const sec = (i / sampleRate).toFixed(4);
      throw new DspRenderError(
        "E_DSP_NAN",
        nodeId,
        `ノード "${nodeId}" の時刻 ${sec}s 付近で不正な数値（NaN / Infinity）が発生しました。`,
        "フィルタの Q やゲイン、式の 0 除算を見直す。",
      );
    }
  }
}

function sliceCycle(buf: StereoBuffer, numSamples: number, loop: boolean): StereoBuffer {
  if (!loop) return buf;
  const start = numSamples * 2;
  const out = createStereoBuffer(numSamples);
  out.left.set(buf.left.subarray(start, start + numSamples));
  out.right.set(buf.right.subarray(start, start + numSamples));
  return out;
}

function isEnvCurveZeroGate(node: CompiledNode): boolean {
  if (node.type !== "env.curve") return false;
  const lvl = node.params.level;
  const flr = node.params.floor;
  const inv = node.params.invert;
  const lvlZero = lvl !== undefined && lvl.kind === "const" && lvl.value === 0;
  const flrZero = flr === undefined || (flr.kind === "const" && flr.value === 0);
  const invFalse = inv === undefined || (inv.kind === "bool" && inv.value === false);
  return lvlZero && flrZero && invFalse;
}

/**
 * 静的解析で確実に寄与 0（完全無音）となる入力枝を除外し、実際に評価が必要な入力キー一覧を返す（Wave 21）。
 * 100% ビット完全一致を保証できる厳密条件のみ短絡する。
 */
function isNodeBypassed(node: CompiledNode, renderMode: "monitor" | "export"): boolean {
  return Boolean(node.disabled || (renderMode === "export" && node.monitorOnly));
}

function getActiveInputKeys(node: CompiledNode, graph: CompiledGraph, renderMode: "monitor" | "export"): readonly string[] | null {
  if (isNodeBypassed(node, renderMode)) {
    if (node.bypassSource !== undefined) {
      return [];
    }
    if (node.inputs.in) return ["in"];
    if (node.inputs.in1) return ["in1"];
    const first = Object.keys(node.inputs)[0];
    return first ? [first] : [];
  }
  if (isEnvCurveZeroGate(node)) {
    return [];
  }
  if (node.type === "mix.morph") {
    const mode = node.params.mode?.kind === "enum" ? node.params.mode.value : "equal_power";
    const posP = node.params.pos;
    const posYP = node.params.posY;
    if (mode === "xy_quad") {
      const hasConstX = posP?.kind === "const" && (posP.value <= 0 || posP.value >= 1);
      const hasConstY = posYP?.kind === "const" && (posYP.value <= 0 || posYP.value >= 1);
      if (hasConstX || hasConstY) {
        const allowLeft = !hasConstX || posP!.value <= 0;
        const allowRight = !hasConstX || posP!.value >= 1;
        const allowTop = !hasConstY || posYP!.value <= 0;
        const allowBottom = !hasConstY || posYP!.value >= 1;
        const active = new Set<string>();
        if (allowLeft && allowTop && node.inputs.in1) active.add("in1");
        if (allowRight && allowTop && node.inputs.in2) active.add("in2");
        if (allowLeft && allowBottom) active.add(node.inputs.in3 ? "in3" : "in1");
        if (allowRight && allowBottom) active.add(node.inputs.in4 ? "in4" : "in2");
        return [...active].filter((k) => Boolean(node.inputs[k]));
      }
      return null;
    }
    if (posP?.kind === "const") {
      const staggerP = node.params.bandStagger;
      const staggerZero = staggerP === undefined || (staggerP.kind === "const" && staggerP.value === 0);
      if (mode === "spectral_band" && !staggerZero) return null;
      const slots = ["in1", "in2", ...(node.inputs.in3 ? ["in3"] : []), ...(node.inputs.in4 ? ["in4"] : [])];
      if (posP.value <= 0) return ["in1"];
      if (posP.value >= 1) return [slots[slots.length - 1]!];
    }
    return null;
  }
  if (node.type === "mix.layers" && !graph.audio.loop) {
    const active: string[] = [];
    for (let k = 1; k <= 16; k++) {
      const key = `in${k}`;
      if (!node.inputs[key]) continue;
      const offP = node.params[`offset${k}`];
      if (offP?.kind === "const" && offP.value >= graph.audio.duration) continue;
      active.push(key);
    }
    return active;
  }
  return null;
}

function collectExecutionOrder(
  graph: CompiledGraph,
  rootId: string,
  pruneInactive = true,
  renderMode: "monitor" | "export" = "monitor",
): string[] {
  const visited = new Set<string>();
  const order: string[] = [];
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = graph.nodes[id];
    if (!node) return;
    const activeKeys = pruneInactive ? getActiveInputKeys(node, graph, renderMode) : null;
    if (isNodeBypassed(node, renderMode) && node.bypassSource !== undefined) {
      if (node.bypassSource.length > 0) visit(node.bypassSource);
    } else if (activeKeys !== null) {
      for (const k of activeKeys) {
        const up = node.inputs[k];
        if (up) visit(up);
      }
    } else {
      for (const up of Object.values(node.inputs)) {
        visit(up);
      }
    }
    if (!(pruneInactive && (isNodeBypassed(node, renderMode) || isEnvCurveZeroGate(node)))) {
      for (const up of node.modDeps) {
        visit(up);
      }
    }
    order.push(id);
  };
  visit(rootId);
  return order;
}

function collectAllNodeOrder(graph: CompiledGraph, primaryOrder: readonly string[]): string[] {
  const visited = new Set<string>(primaryOrder);
  const order = [...primaryOrder];
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = graph.nodes[id];
    if (!node) return;
    const def = getNodeDef(node.type);
    if (def?.output) return;
    for (const up of Object.values(node.inputs)) {
      visit(up);
    }
    for (const up of node.modDeps) {
      visit(up);
    }
    order.push(id);
  };
  for (const [id, node] of Object.entries(graph.nodes)) {
    const def = getNodeDef(node.type);
    if (!def?.output) visit(id);
  }
  return order;
}

export interface RenderOptions {
  /** 指定ノード単体の出力をレンダリングする（--node <id>）。 */
  targetNodeId?: string;
  /** --layers / --stems 収集対象にする特定の mix.layers サブバスノード ID（省略時は出力直前の mix.layers）。 */
  layersNodeId?: string;
  /** audio.load で参照される WAV ファイルを読み込むローダー。 */
  audioLoader?: AudioFileLoader;
  /** 事前にデコード済みの音声アセット辞書（テスト・ブラウザエディタ用）。 */
  audioAssets?: Readonly<Record<string, DecodedAudio>>;
  /** true のとき全ノードの 1 周期分バッファを nodeBuffers として返す（エディタ用）。 */
  captureAllNodes?: boolean;
  /** true のとき mix.layers から同期済みステム束（stemsBundle）を構築して返す。 */
  captureStems?: boolean;
  /** 描画モード：monitor（既定：ソフトプルーフ有効）または export（monitorOnly ノードと外部ソフトプルーフを自動バイパスして Dry 出力）。 */
  renderMode?: "monitor" | "export";
  /** monitor モード時のみ最終出力へ適用する下流ミドルウェアバス模擬プロファイル。 */
  softProof?: DownstreamBusProfile;
  /** true のとき各ノードの処理時間（ms）を計測して nodeTimings へ返す（--profile 用）。 */
  profile?: boolean;
  /** プロファイル計測用の現在時刻（ms）取得関数。省略時は performance.now を使用。 */
  now?: () => number;
  /** 反実仮想プローブ用：指定ノードの出力を（入力ありノードであっても）厳密に無音化する（バイパスではない）。 */
  silencedNodes?: ReadonlySet<string>;
  /** 反実仮想プローブ用：指定ノードを明示的にバイパス（主入力素通し）にする。 */
  bypassNodes?: ReadonlySet<string>;
  /** 各ノードの評価完了時に 1 周期分バッファを受け取る定数メモリ計測コールバック（プローブ用）。 */
  onNodeBuffer?: (nodeId: string, buf: StereoBuffer) => void;
}

export function renderGraph(graph: CompiledGraph, options: RenderOptions = {}): RenderOutput {
  const rootId = options.targetNodeId ?? graph.outputSource;
  if (!Object.hasOwn(graph.nodes, rootId)) {
    throw new DspRenderError("E_DSP_NODE", rootId, `ノード "${rootId}" がグラフ内に見つかりません。`);
  }

  const renderMode = options.renderMode ?? "monitor";
  const { sampleRate, duration, numSamples, loop, channels } = graph.audio;
  // ループ素材は 2 周プリロール + 1 周出力 = 3 周分を連続評価する（SPEC 6 章）
  const totalSamples = loop ? numSamples * 3 : numSamples;
  const hasInterventions = Boolean(
    (options.silencedNodes && options.silencedNodes.size > 0) ||
    (options.bypassNodes && options.bypassNodes.size > 0),
  );
  const pruneInactive = !options.captureAllNodes && !options.onNodeBuffer && !hasInterventions;
  const baseOrder = collectExecutionOrder(graph, rootId, pruneInactive, renderMode);
  // --layers <busNodeId> 指定時は、そのサブバスがアクティブ枝外であっても診断対象に含める
  if (pruneInactive && options.layersNodeId && Object.hasOwn(graph.nodes, options.layersNodeId) && !baseOrder.includes(options.layersNodeId)) {
    const extra = collectExecutionOrder(graph, options.layersNodeId, true, renderMode);
    const seen = new Set(baseOrder);
    for (const id of extra) {
      if (!seen.has(id)) {
        seen.add(id);
        baseOrder.push(id);
      }
    }
  }
  const execOrder = options.captureAllNodes ? collectAllNodeOrder(graph, baseOrder) : baseOrder;
  const buffers = new Map<string, StereoBuffer>();
  const monitorBypassedNodes: string[] = [];
  let sharedZeroBuf: StereoBuffer | null = null;
  const getZeroBuf = (): StereoBuffer => {
    if (!sharedZeroBuf) sharedZeroBuf = createStereoBuffer(totalSamples);
    return sharedZeroBuf;
  };
  const timings: NodeTiming[] | undefined = options.profile ? [] : undefined;
  const perfObj = (globalThis as { performance?: { now?: () => number } }).performance;
  const nowFn: () => number =
    options.now ?? (() => (typeof perfObj?.now === "function" ? perfObj.now() : 0));

  for (const nodeId of execOrder) {
    const node = graph.nodes[nodeId]!;
    const def = getNodeDef(node.type);
    if (!def || !def.process) {
      throw new DspRenderError("E_DSP_NODE", nodeId, `ノード "${nodeId}"（${node.type}）は実行できません。`);
    }

    const inputMap: Record<string, StereoBuffer | null> = {};
    for (const inName of Object.keys(def.inputs)) {
      const upId = node.inputs[inName];
      // 非アクティブ枝として短絡スキップされた入力には共有無音バッファを安全に渡す
      inputMap[inName] = upId ? (buffers.get(upId) ?? getZeroBuf()) : null;
    }

    if (options.silencedNodes?.has(nodeId)) {
      const zBase = getZeroBuf();
      // seq.exciter を無音化した際は明示的な空イベント列を保持し、下流 CV 派生ノードが既定イベントを捏造しないようにする
      const z: StereoBuffer = node.type === "seq.exciter" ? { ...zBase, events: [] } : zBase;
      buffers.set(nodeId, z);
      if (options.onNodeBuffer) options.onNodeBuffer(nodeId, sliceCycle(z, numSamples, loop));
      if (timings) timings.push({ nodeId, type: node.type, elapsedMs: 0, bypassed: true });
      continue;
    }

    if (isNodeBypassed(node, renderMode) || options.bypassNodes?.has(nodeId)) {
      if (!node.disabled && node.monitorOnly && renderMode === "export") {
        monitorBypassedNodes.push(nodeId);
      }
      if (node.bypassSource !== undefined) {
        const passed = node.bypassSource.length > 0 ? (buffers.get(node.bypassSource) ?? getZeroBuf()) : getZeroBuf();
        buffers.set(nodeId, passed);
        if (options.onNodeBuffer) options.onNodeBuffer(nodeId, sliceCycle(passed, numSamples, loop));
        if (timings) timings.push({ nodeId, type: node.type, elapsedMs: 0, bypassed: true });
        continue;
      }
      // バイパス: 主入力（in → in1 → 最初の接続入力）をそのまま通す。入力がなければ無音。
      const primaryKey =
        inputMap.in !== undefined && inputMap.in !== null
          ? "in"
          : inputMap.in1 !== undefined && inputMap.in1 !== null
            ? "in1"
            : Object.keys(def.inputs).find((k) => inputMap[k] !== null);
      const passed = primaryKey !== undefined ? inputMap[primaryKey] : null;
      const chosen = passed ?? getZeroBuf();
      buffers.set(nodeId, chosen);
      if (options.onNodeBuffer) options.onNodeBuffer(nodeId, sliceCycle(chosen, numSamples, loop));
      if (timings) timings.push({ nodeId, type: node.type, elapsedMs: 0, bypassed: true });
      continue;
    }

    if (pruneInactive && isEnvCurveZeroGate(node)) {
      buffers.set(nodeId, getZeroBuf());
      if (timings) timings.push({ nodeId, type: node.type, elapsedMs: 0, bypassed: true });
      continue;
    }

    const tStart = timings ? nowFn() : 0;
    const numStreams = buildParamStreams(node, numSamples, totalSamples, sampleRate, loop, buffers);
    const ctx: ProcessContext = {
      sampleRate,
      duration,
      numSamples,
      totalSamples,
      loop,
      controlBlockSize: CONTROL_BLOCK_SIZE,
      inputs: inputMap,
      number(name: string): ParamStream {
        return numStreams[name] ?? ParamStream.constant(0);
      },
      int(name: string): number {
        const v = node.params[name];
        return v && v.kind === "int" ? v.value : 0;
      },
      bool(name: string): boolean {
        const v = node.params[name];
        return v && v.kind === "bool" ? v.value : false;
      },
      enum(name: string): string {
        const v = node.params[name];
        return v && v.kind === "enum" ? v.value : "";
      },
      string(name: string): string {
        const v = node.params[name];
        return v && v.kind === "string" ? v.value : "";
      },
      notes(name: string): readonly ResolvedNoteEvent[] {
        const v = node.params[name];
        return v && v.kind === "notes" ? v.value : [];
      },
      file(name: string): string {
        const v = node.params[name];
        return v && v.kind === "file" ? v.value : "";
      },
      audioAsset(name: string): DecodedAudio | null {
        const v = node.params[name];
        if (!v || v.kind !== "file") return null;
        const relPath = v.value;
        if (options.audioAssets && Object.hasOwn(options.audioAssets, relPath)) {
          return options.audioAssets[relPath]!;
        }
        if (options.audioLoader) {
          const loaded = options.audioLoader(relPath);
          if (loaded.ok) return loaded.audio;
          throw new DspRenderError("E_DSP_NODE", nodeId, loaded.message, loaded.hint);
        }
        return null;
      },
      motion() {
        return graph.motion ?? null;
      },
    };

    const result = def.process(ctx);
    checkFiniteBuffer(result, nodeId, sampleRate);
    if (timings) {
      timings.push({ nodeId, type: node.type, elapsedMs: Math.max(0, nowFn() - tStart), bypassed: false });
    }
    buffers.set(nodeId, result);
    if (options.onNodeBuffer) {
      options.onNodeBuffer(nodeId, sliceCycle(result, numSamples, loop));
    }
  }

  if (timings && pruneInactive) {
    const executed = new Set(execOrder);
    for (const nodeId of graph.order) {
      if (!executed.has(nodeId)) {
        const skipped = graph.nodes[nodeId];
        if (skipped) timings.push({ nodeId, type: skipped.type, elapsedMs: 0, bypassed: true });
      }
    }
  }

  const rawFinal = buffers.get(rootId)!;
  let stereoBeforeMono: StereoBuffer;
  if (renderMode === "monitor" && options.softProof) {
    // ループ時は 3 周連続バッファへソフトプルーフを掛けてから最終周を切り出し、継ぎ目クリックを防ぐ
    const softProofFull = applyDownstreamSoftProof(rawFinal, sampleRate, options.softProof);
    checkFiniteBuffer(softProofFull, `${rootId}:softProof`, sampleRate);
    stereoBeforeMono = sliceCycle(softProofFull, numSamples, loop);
  } else {
    stereoBeforeMono = sliceCycle(rawFinal, numSamples, loop);
  }

  // channels === 1 ならモノラル化
  let finalBuf = stereoBeforeMono;
  if (channels === 1) {
    finalBuf = createStereoBuffer(numSamples);
    for (let i = 0; i < numSamples; i++) {
      const m = (stereoBeforeMono.left[i]! + stereoBeforeMono.right[i]!) * 0.5;
      finalBuf.left[i] = m;
      finalBuf.right[i] = m;
    }
  }

  // ミキサー（mix.layers）の入力層とタイミングマーカーを収集（--layers / Audio Sheet ルーラー用）
  const layers: LayerBufferInfo[] = [];
  const markers: { timeSec: number; label: string }[] = [];

  // 既定の --layers / --stems 対象はバイパスされていない接続入力数最多の mix.layers（同数なら最も下流）を優先選択
  const activeRootOrder = collectExecutionOrder(graph, rootId, true, renderMode);
  const activeRootSet = new Set(activeRootOrder);
  let mainMixNode: CompiledNode | undefined;
  let mainMixInputCount = -1;
  for (let idx = activeRootOrder.length - 1; idx >= 0; idx--) {
    const node = graph.nodes[activeRootOrder[idx]!]!;
    if (node.type === "mix.layers" && !isNodeBypassed(node, renderMode)) {
      let count = 0;
      for (let k = 1; k <= 16; k++) {
        if (node.inputs[`in${k}`]) count++;
      }
      if (count > mainMixInputCount) {
        mainMixNode = node;
        mainMixInputCount = count;
      }
    }
  }
  // layersNodeId 指定時はそのサブバスから layers を収集し、Audio Sheet 用 markers は最終 mix.layers から収集する
  const specifiedMixNode = options.layersNodeId ? graph.nodes[options.layersNodeId] : undefined;
  const layerSourceNode =
    specifiedMixNode && specifiedMixNode.type === "mix.layers" ? specifiedMixNode : mainMixNode;

  if (layerSourceNode) {
    const layerMixStreams = buildParamStreams(layerSourceNode, numSamples, totalSamples, sampleRate, loop, buffers);
    const cycleOffset = loop && totalSamples >= numSamples * 3 ? numSamples * 2 : 0;
    for (let k = 1; k <= 16; k++) {
      const upId = layerSourceNode.inputs[`in${k}`];
      if (!upId) continue;
      const upBuf = buffers.get(upId);
      if (!upBuf) continue;
      const offParam = layerSourceNode.params[`offset${k}`];
      const offsetSec = offParam && offParam.kind === "const" ? offParam.value : 0;
      const sliced = sliceCycle(upBuf, numSamples, loop);
      // オフセットを反映した配置バッファを作る
      const shifted = createStereoBuffer(numSamples);
      const shiftSamples = Math.max(0, Math.round(offsetSec * sampleRate));
      if (!loop) {
        for (let i = 0; i < numSamples; i++) {
          const d = i + shiftSamples;
          if (d >= numSamples) break;
          shifted.left[d] = sliced.left[i]!;
          shifted.right[d] = sliced.right[i]!;
        }
      } else {
        const sh = shiftSamples % numSamples;
        for (let i = 0; i < numSamples; i++) {
          const srcI = (i - sh + numSamples) % numSamples;
          shifted.left[i] = sliced.left[srcI]!;
          shifted.right[i] = sliced.right[srcI]!;
        }
      }
      const gainParam = layerSourceNode.params[`gain${k}`];
      let gainDb = 0;
      if (gainParam && gainParam.kind === "const") {
        gainDb = gainParam.value;
      } else if (gainParam && (gainParam.kind === "animated" || gainParam.kind === "modulated")) {
        const gainStream = layerMixStreams[`gain${k}`] ?? ParamStream.constant(0);
        let rawPeak = 0;
        let effPeak = 0;
        for (let i = 0; i < numSamples; i++) {
          const a = Math.max(Math.abs(shifted.left[i]!), Math.abs(shifted.right[i]!));
          if (a > rawPeak) rawPeak = a;
          if (a > 0) {
            const eff = a * dbToGain(gainStream.at(cycleOffset + i));
            if (eff > effPeak) effPeak = eff;
          }
        }
        if (rawPeak > 1e-9 && effPeak > 1e-9) {
          gainDb = 20 * Math.log10(effPeak / rawPeak);
        } else {
          const metaIdx = loop
            ? cycleOffset + (shiftSamples % numSamples)
            : Math.min(numSamples - 1, shiftSamples);
          gainDb = gainStream.at(metaIdx);
        }
      }
      layers.push({ slot: k, nodeId: upId, offsetSec, gainDb, buffer: shifted });
    }
  }
  if (mainMixNode) {
    for (let k = 1; k <= 16; k++) {
      const upId = mainMixNode.inputs[`in${k}`];
      if (!upId) continue;
      const offParam = mainMixNode.params[`offset${k}`];
      const offsetSec = offParam && offParam.kind === "const" ? offParam.value : 0;
      if (offsetSec > 0) {
        markers.push({ timeSec: offsetSec, label: upId });
      }
    }
  }

  // seq.notes のノート開始時刻もマーカーとして追加（実稼働・非バイパスノードのみ）
  for (const nodeId of activeRootOrder) {
    const node = graph.nodes[nodeId]!;
    if (node.type === "seq.notes" && !isNodeBypassed(node, renderMode)) {
      const nv = node.params.notes;
      if (nv && nv.kind === "notes") {
        for (const ev of nv.value) {
          if (ev.at > 0 && ev.at < duration) {
            markers.push({ timeSec: ev.at, label: `${Math.round(ev.freq)}Hz` });
          }
        }
      }
    }
  }

  // captureStems: true のとき、mix.layers 各層に offset / gain / pan / masterGain を適用した同期済みステム束を生成
  let stemsBundle: StemsExportBundle | undefined;
  if (options.captureStems && layerSourceNode) {
    const mixBypassed = isNodeBypassed(layerSourceNode, renderMode);
    const mixStreams = buildParamStreams(layerSourceNode, numSamples, totalSamples, sampleRate, loop, buffers);
    const masterStream = mixStreams.masterGain ?? ParamStream.constant(0);
    const stems: StemBufferInfo[] = [];

    for (let k = 1; k <= 16; k++) {
      const upId = layerSourceNode.inputs[`in${k}`];
      if (!upId) continue;
      const offParam = layerSourceNode.params[`offset${k}`];
      const offsetSec = offParam && offParam.kind === "const" ? offParam.value : 0;
      const offsetSamples = Math.max(0, Math.round(offsetSec * sampleRate));
      if (!loop && offsetSamples >= numSamples) continue;
      const upBuf = buffers.get(upId);
      if (!upBuf) continue;

      const gainStream = mixStreams[`gain${k}`] ?? ParamStream.constant(0);
      const panStream = mixStreams[`pan${k}`] ?? ParamStream.constant(0);

      const fullStem = createStereoBuffer(totalSamples);
      if (!loop) {
        for (let i = 0; i < totalSamples; i++) {
          const dstIdx = i + offsetSamples;
          if (dstIdx >= totalSamples) break;
          const g = dbToGain(gainStream.at(dstIdx)) * dbToGain(masterStream.at(dstIdx));
          const [pL, pR] = panGains(panStream.at(dstIdx));
          fullStem.left[dstIdx] = upBuf.left[i]! * g * pL;
          fullStem.right[dstIdx] = upBuf.right[i]! * g * pR;
        }
      } else {
        const shift = offsetSamples % numSamples;
        for (let i = 0; i < totalSamples; i++) {
          const cycleBase = i - (i % numSamples);
          const srcInCycle = ((i % numSamples) - shift + numSamples) % numSamples;
          const srcIdx = cycleBase + srcInCycle;
          const g = dbToGain(gainStream.at(i)) * dbToGain(masterStream.at(i));
          const [pL, pR] = panGains(panStream.at(i));
          fullStem.left[i] = upBuf.left[srcIdx]! * g * pL;
          fullStem.right[i] = upBuf.right[srcIdx]! * g * pR;
        }
      }

      const stemCycle = sliceCycle(fullStem, numSamples, loop);
      const stemFinal =
        channels === 1
          ? (() => {
              const mBuf = createStereoBuffer(numSamples);
              for (let i = 0; i < numSamples; i++) {
                const m = 0.5 * (stemCycle.left[i]! + stemCycle.right[i]!);
                mBuf.left[i] = m;
                mBuf.right[i] = m;
              }
              return mBuf;
            })()
          : stemCycle;

      const metaIdx = loop
        ? numSamples * 2 + (offsetSamples % numSamples)
        : Math.min(numSamples - 1, offsetSamples);

      stems.push({
        slot: k,
        nodeId: upId,
        offsetSec,
        gainDb: gainStream.at(metaIdx),
        pan: panStream.at(metaIdx),
        buffer: stemFinal,
      });
    }

    // layerSourceNode の出力に依存し rootId へ到達する実稼働後段ノードを厳密抽出（activeRootOrder 基準）
    const dependsOnMix = new Set<string>([layerSourceNode.id]);
    const postMixNodes: string[] = [];
    const mixExecIdx = activeRootOrder.indexOf(layerSourceNode.id);
    if (mixExecIdx >= 0) {
      for (let i = mixExecIdx + 1; i < activeRootOrder.length; i++) {
        const nid = activeRootOrder[i]!;
        const n = graph.nodes[nid];
        if (!n) continue;
        const usesMix =
          Object.values(n.inputs).some((up) => dependsOnMix.has(up)) ||
          n.modDeps.some((up) => dependsOnMix.has(up));
        if (!usesMix) continue;
        dependsOnMix.add(nid);
        if (!isNodeBypassed(n, renderMode)) {
          postMixNodes.push(nid);
        }
      }
    }
    const hasActiveSoftProof = renderMode === "monitor" && Boolean(options.softProof);
    // rootId からバイパスノードのみを遡って layerSourceNode に到達できるなら完全一致
    let effectiveRoot = rootId;
    const seenRoot = new Set<string>();
    while (effectiveRoot !== layerSourceNode.id && !seenRoot.has(effectiveRoot)) {
      seenRoot.add(effectiveRoot);
      const curNode = graph.nodes[effectiveRoot];
      if (!curNode || !isNodeBypassed(curNode, renderMode)) break;
      if (curNode.bypassSource !== undefined) {
        if (!curNode.bypassSource) break;
        effectiveRoot = curNode.bypassSource;
        continue;
      }
      const def = getNodeDef(curNode.type);
      const primaryKey =
        curNode.inputs.in !== undefined
          ? "in"
          : curNode.inputs.in1 !== undefined
            ? "in1"
            : Object.keys(def?.inputs ?? {}).find((k) => curNode.inputs[k] !== undefined);
      const nextId = primaryKey ? curNode.inputs[primaryKey] : undefined;
      if (!nextId) break;
      effectiveRoot = nextId;
    }
    stemsBundle = {
      busNodeId: layerSourceNode.id,
      stems,
      postMixNodes,
      preMasterSumExact: !mixBypassed && postMixNodes.length === 0 && !hasActiveSoftProof && effectiveRoot === layerSourceNode.id,
    };
  }

  // 音響契約付き part サイトの検査（稼働かつサイト自体が非バイパスのものだけを captureAllNodes に依存せず一貫評価）
  let partContracts: PartContractReport[] | undefined;
  if (graph.partSites && graph.partSites.some((s) => s.contract !== undefined)) {
    const siteBufs = new Map<string, StereoBuffer>();
    for (const site of graph.partSites) {
      if (!site.contract) continue;
      if (!activeRootSet.has(site.siteId)) continue;
      if (site.disabled || (renderMode === "export" && site.monitorOnly)) continue;
      const b = buffers.get(site.siteId);
      if (b) siteBufs.set(site.siteId, sliceCycle(b, numSamples, loop));
    }
    partContracts = evaluatePartContracts(graph, siteBufs);
  }

  let nodeBuffers: Map<string, StereoBuffer> | undefined;
  if (options.captureAllNodes) {
    nodeBuffers = new Map<string, StereoBuffer>();
    for (const [id, buf] of buffers) {
      nodeBuffers.set(id, sliceCycle(buf, numSamples, loop));
    }
    for (const outNode of graph.outputs) {
      nodeBuffers.set(outNode.id, finalBuf);
    }
  }

  return {
    buffer: finalBuf,
    stereoBeforeMono,
    layers,
    markers,
    ...(nodeBuffers ? { nodeBuffers } : {}),
    ...(timings ? { nodeTimings: timings } : {}),
    ...(monitorBypassedNodes.length > 0 ? { monitorBypassedNodes } : {}),
    ...(partContracts && partContracts.length > 0 ? { partContracts } : {}),
    ...(stemsBundle ? { stemsBundle } : {}),
  };
}
