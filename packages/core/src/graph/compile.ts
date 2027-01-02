// グラフの検証・コンパイル（SPEC 2〜4 章、10.1、12 章）。
// エラーは最初の 1 件で止めず全件集め、連鎖エラーを抑えて 4 点（コード・場所・内容・修正方法）を出す。

import { NODE_LIST, NODE_MAP, getNodeDef } from "../nodes/registry";
import { resolveCanonicalParamName, type NodeDef, type NumberParamSpec, type ParamSpec } from "../nodes/define";
import { parseTeethSpec } from "../dsp/surface";
import { EASE_NAMES, applyEase, interpolateValue, isEaseName } from "./easing";
import { parseExpr, type CompiledExpr } from "./expr";
import { matchesSha256Prefix } from "./hash";
import { parseJson, type JsonParseResult } from "./json";
import { expandPartNodes, parsePartsSection } from "./parts";
import { suggest } from "./suggest";
import {
  CONTROL_BLOCK_SIZE,
  IDENT_RE,
  type AudioFileLoader,
  type AudioSpec,
  type CompileResult,
  type CompiledDirection,
  type CompiledGraph,
  type CompiledMotion,
  type CompiledNode,
  type CurveMode,
  type DirectionProbeSpec,
  type EaseName,
  type GraphParamDef,
  type GraphParamType,
  type Issue,
  type IssueCode,
  type JsonObject,
  type JsonValue,
  type ModRoute,
  type MotionFileLoader,
  type ParsedMotionData,
  type PartFileLoader,
  type PartSiteInfo,
  type ProbeInspectMetric,
  type ResolvedNoteEvent,
  type ResolvedNumberParam,
  type ResolvedParamValue,
  type VariantAudioOverride,
} from "./types";

const TOP_KEYS = new Set([
  "version",
  "description",
  "audio",
  "params",
  "vars",
  "parts",
  "variants",
  "motion",
  "direction",
  "nodes",
  "layout",
]);
const MOTION_KEYS = new Set([
  "file",
  "sha256",
  "animation",
  "track",
  "space",
  "startSec",
  "timeScale",
  "wrap",
  "visible",
  "conveyBySound",
]);
const DIRECTION_KEYS = new Set(["probes", "orthogonality", "protect"]);
const PROBE_KEYS = new Set(["id", "intent", "intervention", "window", "inspect", "minSurvival"]);
const PROBE_INTERVENTION_KEYS = new Set(["mute", "bypass", "set"]);
const PROBE_INSPECT_VALUES = new Set<ProbeInspectMetric>([
  "onset",
  "bandContrast",
  "decay",
  "lufs",
  "centroid",
  "lowEnergy",
]);
const AUDIO_KEYS = new Set(["duration", "sampleRate", "channels", "loop"]);
const VARIANT_AUDIO_KEYS = new Set(["duration"]);
const PARAM_META_KEYS = new Set(["type", "value", "min", "max", "unit", "label"]);
const TWEEN_KEYS = new Set(["from", "to", "start", "end", "ease", "curve"]);
const KEYS_OBJ_KEYS = new Set(["keys", "ease", "curve"]);
const MOD_OBJ_KEYS = new Set([
  "mod",
  "mods",
  "base",
  "amount",
  "source",
  "curve",
  "bipolar",
  "shape",
  "aux",
  "auxSource",
  "attack",
  "release",
  "gain",
  "min",
  "max",
]);
const MOD_ROUTE_KEYS = new Set([
  "mod",
  "amount",
  "source",
  "curve",
  "bipolar",
  "shape",
  "aux",
  "auxSource",
  "attack",
  "release",
  "gain",
]);
const NOTE_KEYS = new Set(["at", "freq", "dur", "gain", "release", "pan", "src", "reverse"]);
const MAX_TOTAL_SAMPLES = 2_880_000;

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNum(v: JsonValue | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export interface CompileOptions {
  /** --set による一時的な params 上書き（文字列表現）。 */
  overrides?: Readonly<Record<string, string>>;
  /** グラフ内 variants.<name> を適用してコンパイルする（params と audio.duration を同時適用）。 */
  variant?: string;
  /** audio.load の WAV ファイル存在・形式検証を行うローダー（任意）。 */
  audioLoader?: AudioFileLoader;
  /** 外部部品参照（parts.<name>.from）の *.se.json を読み込むローダー（任意）。 */
  partLoader?: PartFileLoader;
  /** 外部部品参照の SHA-256 不一致を許容して解析を進めるフラグ（part lock 比較用）。 */
  allowPartHashMismatch?: boolean;
  /** トップレベル motion.file（.glb / .gltf / *.motion.json）を読み込むローダー（任意）。 */
  motionLoader?: MotionFileLoader;
  /** ブラウザエディタ・テスト用に事前パース済みのモーションアセットを直接渡す（任意）。 */
  motionAsset?: ParsedMotionData;
  /** --audio <wav> 指定時に audio.load の file パラメータを上書きするパス。 */
  fileOverride?: string;
  /** --audio <wav> や variants.audio.duration 指定時に audio.duration を一時上書きする秒数。 */
  durationOverride?: number;
  /** W_PARAM_RANGE 検査をスキップする内部フラグ。 */
  skipParamRangeCheck?: boolean;
  /** variants 全件の解決値再検証をスキップする内部フラグ。 */
  skipVariantCheck?: boolean;
}

interface SymbolScope {
  readonly params: Readonly<Record<string, GraphParamDef>>;
  readonly vars: Readonly<Record<string, number>>;
  readonly numericValues: Readonly<Record<string, number>>;
  readonly broken: ReadonlySet<string>;
  readonly knownNames: ReadonlySet<string>;
  readonly usedParams: Set<string>;
  readonly usedVars: Set<string>;
}

export function validateParsedJson(parsed: JsonParseResult, options: CompileOptions = {}): CompileResult {
  if (parsed.value === undefined) {
    return { issues: sortIssues(parsed.issues) };
  }
  const res = compileValue(parsed.value, options, parsed.issues);
  return {
    ...(res.graph ? { graph: res.graph } : {}),
    issues: sortIssues(res.issues),
  };
}

export function validateText(text: string, options: CompileOptions = {}): CompileResult {
  return validateParsedJson(parseJson(text), options);
}

function sortIssues(issues: Issue[]): Issue[] {
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  return [...errors, ...warnings];
}

function addIssue(
  issues: Issue[],
  severity: "error" | "warning",
  code: IssueCode,
  path: string,
  message: string,
  hint?: string,
): void {
  issues.push({ severity, code, path, message, ...(hint ? { hint } : {}) });
}

function formatList(items: Iterable<string>): string {
  return [...items].join(", ");
}

function parseOverrideValue(raw: string, type: GraphParamType): number | boolean | null {
  if (type === "bool") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return null;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (type === "int" && !Number.isInteger(n)) return null;
  return n;
}

function compileValue(root: JsonValue, options: CompileOptions, initialIssues: Issue[]): CompileResult {
  const issues: Issue[] = [...initialIssues];

  if (!isObject(root)) {
    addIssue(issues, "error", "E_STRUCTURE", "", "グラフファイルの最上位は JSON オブジェクトである必要があります。", '{ "version": 1, "audio": ..., "nodes": ... } の形で書く。');
    return { issues };
  }

  for (const key of Object.keys(root)) {
    if (!TOP_KEYS.has(key)) {
      const cand = suggest(key, TOP_KEYS);
      addIssue(
        issues,
        "error",
        "E_UNKNOWN_KEY",
        key,
        `最上位に未知のキー "${key}" があります。使えるキー: ${formatList(TOP_KEYS)}。`,
        cand ? `"${cand}" を使う。` : undefined,
      );
    }
  }

  // version
  if (!Object.hasOwn(root, "version")) {
    addIssue(issues, "error", "E_VERSION", "version", '"version" がありません。', '"version": 1 を書く。');
  } else if (root.version !== 1) {
    addIssue(issues, "error", "E_VERSION", "version", `未対応の version です（${JSON.stringify(root.version)}）。`, '"version": 1 と書く。');
  }

  // description
  let description: string | undefined;
  if (Object.hasOwn(root, "description")) {
    if (typeof root.description !== "string") {
      addIssue(issues, "error", "E_TYPE", "description", '"description" は文字列で書きます。');
    } else {
      description = root.description;
    }
  }

  // options.variant が指定された場合、variants.<name> から既定の params 上書きと audio.duration 上書きを抽出する
  let effectiveOverrides = options.overrides;
  let effectiveDurationOverride = options.durationOverride;
  if (options.variant !== undefined) {
    if (!isObject(root.variants) || !Object.hasOwn(root.variants, options.variant)) {
      const known = isObject(root.variants) ? Object.keys(root.variants) : [];
      const cand = suggest(options.variant, known);
      addIssue(
        issues,
        "error",
        "E_BAD_REF",
        `variants.${options.variant}`,
        `指定されたバリエーション "${options.variant}" はグラフの variants に定義されていません。`,
        cand ? `"${cand}" を使う。` : undefined,
      );
    } else {
      const rawV = root.variants[options.variant];
      if (isObject(rawV)) {
        const merged: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawV)) {
          if (k === "audio") {
            if (effectiveDurationOverride === undefined && isObject(v) && isFiniteNum(v.duration)) {
              effectiveDurationOverride = v.duration;
            }
          } else if (typeof v === "number" || typeof v === "boolean") {
            merged[k] = String(v);
          }
        }
        if (options.overrides) {
          for (const [k, v] of Object.entries(options.overrides)) merged[k] = v;
        }
        effectiveOverrides = merged;
      }
    }
  }

  // audio
  let audio = parseAudioSpec(root.audio, issues);
  if (audio !== null && effectiveDurationOverride !== undefined && Number.isFinite(effectiveDurationOverride) && effectiveDurationOverride > 0) {
    const dur = Math.min(30, Math.max(0.01, effectiveDurationOverride));
    const numSamples = Math.max(1, Math.round(dur * audio.sampleRate));
    if (numSamples <= MAX_TOTAL_SAMPLES) {
      audio = { ...audio, duration: dur, numSamples };
    }
  }

  const audioForEval: AudioSpec = audio ?? {
    duration: 1,
    sampleRate: 48000,
    channels: 2,
    loop: false,
    numSamples: 48000,
  };

  // params
  const { params, numericParams, brokenParams } = parseGraphParams(root.params, effectiveOverrides, issues);

  // vars（グラフ内計算変数：params と他の vars を参照する定数式をトポロジカル評価）
  const usedParams = new Set<string>();
  const usedVars = new Set<string>();
  const {
    vars,
    evalNumericValues,
    brokenVars,
    varDeps,
    definedVarNames,
  } = parseVarsSection(root.vars, audioForEval, params, numericParams, brokenParams, usedParams, issues);

  const scope: SymbolScope = {
    params,
    vars: vars ?? {},
    numericValues: evalNumericValues,
    broken: new Set([...brokenParams, ...brokenVars]),
    knownNames: new Set([...Object.keys(params), ...definedVarNames]),
    usedParams,
    usedVars,
  };

  // parts（サブグラフ部品の解析：インライン＋外部ハッシュ固定参照＋音響契約）
  const parsedParts = parsePartsSection(root.parts, issues, {
    ...(options.partLoader ? { partLoader: options.partLoader } : {}),
    ...(options.allowPartHashMismatch ? { allowHashMismatch: true } : {}),
  });

  // variants（名前付きバリエーションの解析・検証。audio.duration 上書き対応）
  const { variants, variantAudio } = parseVariantsSection(root.variants, audioForEval, params, issues);

  // motion（トップレベル任意モーションセクション：glTF 2.0 / .glb / *.motion.json 解決）
  const compiledMotion = parseMotionSection(root.motion, options, issues);

  // nodes
  if (!Object.hasOwn(root, "nodes")) {
    addIssue(issues, "error", "E_STRUCTURE", "nodes", '"nodes" がありません。', '"nodes": { ... } を書く。');
    return { issues };
  }
  if (!isObject(root.nodes)) {
    addIssue(issues, "error", "E_STRUCTURE", "nodes", '"nodes" はオブジェクトで書きます。');
    return { issues };
  }

  // type: "part.<name>" を組み込みノード群へ展開してから通常の検証・コンパイルへ流す
  const partSites: PartSiteInfo[] = [];
  const rawNodes = expandPartNodes(root.nodes, parsedParts, issues, partSites);
  const knownNodeIds = new Set(Object.keys(rawNodes));
  const compiledNodes: Record<string, CompiledNode> = {};
  const outputNodes: CompiledNode[] = [];

  for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
    const nodePath = `nodes.${nodeId}`;
    if (!IDENT_RE.test(nodeId)) {
      addIssue(
        issues,
        "error",
        "E_NAME",
        nodePath,
        `ノード ID "${nodeId}" は命名規則に合いません。`,
        "小文字の英字で始め、英数字と _ だけで書く（例: subThump）。",
      );
    }
    if (!isObject(rawNode)) {
      addIssue(issues, "error", "E_STRUCTURE", nodePath, `ノード "${nodeId}" はオブジェクトで書きます。`);
      continue;
    }

    // type 解決（候補が 1 つに決まるなら、その種類として内容も検証して往復を減らす）
    let def: NodeDef | undefined;
    if (!Object.hasOwn(rawNode, "type") || typeof rawNode.type !== "string") {
      addIssue(
        issues,
        "error",
        "E_UNKNOWN_TYPE",
        `${nodePath}.type`,
        `ノード "${nodeId}" に文字列の "type" がありません。`,
        `"type": "osc.basic" のように登録済みの種類を書く。`,
      );
      continue;
    } else {
      def = getNodeDef(rawNode.type);
      if (!def) {
        const allTypes = NODE_LIST.map((d) => d.type);
        const cand = suggest(rawNode.type, allTypes);
        const category = rawNode.type.split(".")[0] ?? "";
        const sameCat = allTypes.filter((t) => t.startsWith(`${category}.`));
        const extra = sameCat.length > 0 ? ` 同じカテゴリの候補: ${sameCat.join(", ")}。` : ` 使える種類: ${allTypes.join(", ")}。`;
        addIssue(
          issues,
          "error",
          "E_UNKNOWN_TYPE",
          `${nodePath}.type`,
          `未知のノード種類 "${rawNode.type}" です。${extra}`,
          cand ? `"${cand}" を使う。` : undefined,
        );
        if (cand) {
          def = getNodeDef(cand);
        } else {
          continue;
        }
      }
    }

    if (!def) continue;

    // comment
    let comment: string | undefined;
    if (Object.hasOwn(rawNode, "comment")) {
      if (typeof rawNode.comment !== "string") {
        addIssue(issues, "error", "E_TYPE", `${nodePath}.comment`, '"comment" は文字列で書きます。');
      } else {
        comment = rawNode.comment;
      }
    }

    // disabled（出力ノード以外のバイパス指定）
    let disabled = false;
    if (Object.hasOwn(rawNode, "disabled") && !def.output) {
      if (typeof rawNode.disabled !== "boolean") {
        addIssue(issues, "error", "E_TYPE", `${nodePath}.disabled`, '"disabled" は true / false で書きます。');
      } else {
        disabled = rawNode.disabled;
      }
    }

    // monitorOnly（出力ノード以外のソフトプルーフ専用指定：export モード時は自動バイパス）
    let monitorOnly = false;
    if (Object.hasOwn(rawNode, "monitorOnly") && !def.output) {
      if (typeof rawNode.monitorOnly !== "boolean") {
        addIssue(issues, "error", "E_TYPE", `${nodePath}.monitorOnly`, '"monitorOnly" は true / false で書きます。');
      } else {
        monitorOnly = rawNode.monitorOnly;
      }
    }

    // 未知キー検査（誤記したキーが必須入力の代替だった場合の連鎖を防ぐ・別名 aliases も許可）
    const aliasKeys: string[] = [];
    for (const pSpec of Object.values(def.params)) {
      if (pSpec.aliases) aliasKeys.push(...pSpec.aliases);
    }
    const allowedKeys = new Set([
      "type",
      "comment",
      ...(!def.output ? ["disabled", "monitorOnly"] : []),
      ...Object.keys(def.inputs),
      ...Object.keys(def.params),
      ...aliasKeys,
    ]);
    const mistypedTarget = new Set<string>();
    for (const k of Object.keys(rawNode)) {
      if (!allowedKeys.has(k)) {
        const rawCand = suggest(k, [...Object.keys(def.inputs), ...Object.keys(def.params), ...aliasKeys]);
        const cand = rawCand ? (resolveCanonicalParamName(def, rawCand) ?? rawCand) : undefined;
        if (cand) mistypedTarget.add(cand);
        addIssue(
          issues,
          "error",
          "E_UNKNOWN_KEY",
          `${nodePath}.${k}`,
          `ノード "${nodeId}"（${def.type}）に "${k}" というキーはありません。使えるキー: ${formatList([...Object.keys(def.inputs), ...Object.keys(def.params)])}。`,
          cand ? `"${cand}" を使う。` : undefined,
        );
      }
    }

    // 入力検査
    const nodeInputs: Record<string, string> = {};
    for (const [inName, inSpec] of Object.entries(def.inputs)) {
      const inPath = `${nodePath}.${inName}`;
      if (!Object.hasOwn(rawNode, inName)) {
        if (!inSpec.optional && !mistypedTarget.has(inName)) {
          addIssue(
            issues,
            "error",
            "E_MISSING_INPUT",
            inPath,
            `ノード "${nodeId}"（${def.type}）の必須入力 "${inName}" がつながっていません。`,
            `接続元のノード ID を "${inName}": "<ノードID>" のように書く。`,
          );
        }
        continue;
      }
      const val = rawNode[inName];
      if (typeof val !== "string") {
        addIssue(issues, "error", "E_TYPE", inPath, `入力 "${inName}" には接続元のノード ID を文字列で書きます。`);
        continue;
      }
      if (val.startsWith("$")) {
        addIssue(issues, "error", "E_TYPE", inPath, `入力 "${inName}" に params 参照（"${val}"）は書けません。`, "接続元のノード ID を書く。");
        continue;
      }
      if (!knownNodeIds.has(val)) {
        const cand = suggest(val, knownNodeIds);
        addIssue(
          issues,
          "error",
          "E_BAD_REF",
          inPath,
          `入力 "${inName}" が指すノード "${val}" がありません。`,
          cand ? `"${cand}" を使う。` : undefined,
        );
        continue;
      }
      if (val === nodeId) {
        addIssue(issues, "error", "E_CYCLE", inPath, `ノード "${nodeId}" が自分自身を入力にしています。`, "別の上流ノードをつなぐ。");
        continue;
      }
      // 出力ノードを入力にしていないかチェック
      const targetRaw = rawNodes[val];
      if (isObject(targetRaw) && typeof targetRaw.type === "string" && getNodeDef(targetRaw.type)?.output) {
        addIssue(issues, "error", "E_BAD_REF", inPath, `出力ノード "${val}" を入力につなぐことはできません。`, "出力ノードの入力元ノードをつなぐ。");
        continue;
      }
      nodeInputs[inName] = val;
    }

    // 同ノード内の参照可能な数値/整数パラメータ集合
    const siblingNumericNames = new Set<string>();
    for (const [pName, pSpec] of Object.entries(def.params)) {
      if (pSpec.kind === "number" || pSpec.kind === "int") siblingNumericNames.add(pName);
    }

    // パラメータ解決
    const nodeParams: Record<string, ResolvedParamValue> = {};
    const animatableNames = Object.entries(def.params)
      .filter(([, s]) => s.kind === "number" && s.animatable !== false)
      .map(([n]) => n);

    for (const [pName, pSpec] of Object.entries(def.params)) {
      const candidateKeys = [pName, ...(pSpec.aliases ?? [])];
      const presentKeys = candidateKeys.filter((k) => Object.hasOwn(rawNode, k));
      if (presentKeys.length > 1) {
        const extraKeys = presentKeys.slice(1);
        const hasCanonical = presentKeys[0] === pName;
        addIssue(
          issues,
          "error",
          "E_STRUCTURE",
          `${nodePath}.${extraKeys[0]!}`,
          hasCanonical
            ? `ノード "${nodeId}"（${def.type}）でパラメータ "${pName}" と別名 "${extraKeys.join('", "')}" が同時に指定されています。`
            : `ノード "${nodeId}"（${def.type}）でパラメータ "${pName}" の別名 "${presentKeys.join('", "')}" が同時に指定されています。`,
          `"${pName}" のみを残す。`,
        );
      }
      const usedKey = presentKeys[0];
      const pPath = `${nodePath}.${usedKey ?? pName}`;
      const hasVal = usedKey !== undefined;
      if (!hasVal) {
        if (pSpec.kind === "file" && options.fileOverride !== undefined) {
          const resolvedFile = resolveParam(
            options.fileOverride,
            pSpec,
            pName,
            pPath,
            nodeId,
            knownNodeIds,
            rawNodes,
            audioForEval,
            scope,
            siblingNumericNames,
            animatableNames,
            options,
            issues,
          );
          if (resolvedFile !== null) nodeParams[pName] = resolvedFile;
          continue;
        }
        if (pSpec.kind === "notes" || pSpec.kind === "file") {
          if (!mistypedTarget.has(pName)) {
            addIssue(
              issues,
              "error",
              "E_MISSING_PARAM",
              pPath,
              `ノード "${nodeId}"（${def.type}）の必須パラメータ "${pName}" がありません。`,
            );
          }
          continue;
        }
        nodeParams[pName] = defaultParamValue(pSpec);
        continue;
      }

      const rawVal = pSpec.kind === "file" && options.fileOverride !== undefined
        ? options.fileOverride
        : rawNode[usedKey]!;
      const resolved = resolveParam(
        rawVal,
        pSpec,
        pName,
        pPath,
        nodeId,
        knownNodeIds,
        rawNodes,
        audioForEval,
        scope,
        siblingNumericNames,
        animatableNames,
        options,
        issues,
      );
      if (resolved !== null) {
        nodeParams[pName] = resolved;
      } else if (pSpec.kind !== "notes" && pSpec.kind !== "file") {
        nodeParams[pName] = defaultParamValue(pSpec);
      }
    }

    // パラメータ変調（{ "mod": "<nodeId>" } / { "mods": [...] } / aux）の依存ノード一覧を収集
    const modDepSet = new Set<string>();
    for (const pVal of Object.values(nodeParams)) {
      if (pVal.kind === "modulated") {
        for (const r of pVal.routes) {
          modDepSet.add(r.sourceNode);
          if (r.auxNode) modDepSet.add(r.auxNode);
        }
      }
    }

    // 同ノード内パラメータ参照の循環検査と評価順決定
    const paramOrder = sortNodeParams(nodeId, nodeParams, issues);

    // 時間を使うパラメータの制御ステップ事前検査（NaN / hardRange / softRange）
    if (paramOrder !== null) {
      checkAnimatedRanges(nodeId, def, nodeParams, paramOrder, audioForEval, issues);
    }

    const siteBypass = partSites.find((s) => s.siteId === nodeId && s.monitorOnly === true);
    if (siteBypass && !def.output) {
      monitorOnly = true;
    }

    const compiled: CompiledNode = {
      id: nodeId,
      type: def.type,
      ...(comment !== undefined ? { comment } : {}),
      ...(disabled ? { disabled: true } : {}),
      ...(monitorOnly ? { monitorOnly: true } : {}),
      ...(siteBypass && siteBypass.bypassSource !== undefined ? { bypassSource: siteBypass.bypassSource } : {}),
      inputs: nodeInputs,
      modDeps: [...modDepSet],
      params: nodeParams,
      paramOrder: paramOrder ?? Object.keys(nodeParams),
    };
    compiledNodes[nodeId] = compiled;
    if (def.output) {
      outputNodes.push(compiled);
    }
  }

  // 出力ノード検査（SPEC 2.4 / 12 章）
  let outputSource = "";
  if (outputNodes.length === 0) {
    addIssue(
      issues,
      "error",
      "E_OUTPUT",
      "nodes",
      "出力ノード（output.wav など）が 1 つもありません。",
      '"out": { "type": "output.wav", "in": "<最終ノードID>" } を追加する。',
    );
  } else {
    const seenTypes = new Map<string, string>();
    const sources = new Set<string>();
    for (const outNode of outputNodes) {
      const prev = seenTypes.get(outNode.type);
      if (prev) {
        addIssue(
          issues,
          "error",
          "E_OUTPUT",
          `nodes.${outNode.id}`,
          `同じ種類の出力ノード（${outNode.type}）が 2 個以上あります（"${prev}" と "${outNode.id}"）。`,
          "同じ種類の出力ノードは 1 つにする。",
        );
      } else {
        seenTypes.set(outNode.type, outNode.id);
      }
      if (outNode.inputs.in) {
        sources.add(outNode.inputs.in);
      }
    }
    if (sources.size > 1) {
      addIssue(
        issues,
        "error",
        "E_OUTPUT",
        "nodes",
        `出力ノードごとに異なるノードが "in" につながっています（${formatList(sources)}）。`,
        "すべての出力ノードの \"in\" を同じノード ID にそろえる。",
      );
    } else if (sources.size === 1) {
      outputSource = [...sources][0]!;
    }
  }

  // 循環検査とトポロジカルソート
  const order = topoSort(compiledNodes, outputSource, issues);

  // 推移的に使用されている vars を展開する（var B がノードで使われ、B が var A を参照しているなら A も使用済み）
  if (usedVars.size > 0 && varDeps.size > 0) {
    const queue = [...usedVars];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      const deps = varDeps.get(cur);
      if (!deps) continue;
      for (const d of deps) {
        if (!usedVars.has(d)) {
          usedVars.add(d);
          queue.push(d);
        }
      }
    }
  }

  // 未使用 params 警告
  for (const pName of Object.keys(params)) {
    if (!usedParams.has(pName)) {
      addIssue(
        issues,
        "warning",
        "W_UNUSED_PARAM",
        `params.${pName}`,
        `params "${pName}" はどのノードからも参照されていません。`,
        "使うノードから \"$" + pName + "\" で参照するか、不要なら消す。",
      );
    }
  }

  // 未使用 vars 警告
  for (const vName of definedVarNames) {
    if (!usedVars.has(vName) && !brokenVars.has(vName)) {
      addIssue(
        issues,
        "warning",
        "W_UNUSED_VAR",
        `vars.${vName}`,
        `vars "${vName}" はどのノードからも参照されていません。`,
        `使うノードから "$${vName}" で参照するか、不要なら消す。`,
      );
    }
  }

  const hasErrors = issues.some((i) => i.severity === "error");

  // 到達不能ノード警告（エラーが 0 件のときだけ）
  if (!hasErrors) {
    const reachable = new Set(order);
    for (const outNode of outputNodes) reachable.add(outNode.id);
    for (const nodeId of Object.keys(compiledNodes)) {
      if (!reachable.has(nodeId)) {
        addIssue(
          issues,
          "warning",
          "W_UNREACHABLE",
          `nodes.${nodeId}`,
          `ノード "${nodeId}" は出力ノードにつながっていません。`,
          "下流のノードへつなぐか、不要なら消す。",
        );
      }
    }
  }

  // ノード間クロス検証（Wave 26: mod.motion / seq.exciter / phys.object の条件付き必須パラメータ）
  for (const [nodeId, node] of Object.entries(compiledNodes)) {
    const nPath = `nodes.${nodeId}`;
    if (node.type === "mod.motion") {
      const inlineRaw = node.params.inlineKeys?.kind === "string" ? node.params.inlineKeys.value.trim() : "";
      const trackOv = node.params.track?.kind === "string" ? node.params.track.value.trim() : "";
      if (!compiledMotion?.data && !inlineRaw) {
        addIssue(
          issues,
          "error",
          "E_MOTION_FILE",
          nPath,
          `ノード "${nodeId}"（mod.motion）にはトップレベル "motion" または "inlineKeys" のいずれかが必要です。`,
          'トップレベル "motion": { "file": "...", "track": "..." } を指定するか、"inlineKeys": "0:0, 0.2:1, 0.5:0" を書く。',
        );
      } else if (compiledMotion?.data && trackOv && !Object.hasOwn(compiledMotion.data.tracks, trackOv)) {
        const avail = Object.keys(compiledMotion.data.tracks);
        addIssue(
          issues,
          "error",
          "E_MOTION_FILE",
          `${nPath}.track`,
          `指定されたモーショントラック "${trackOv}" がファイル内に見つかりません。`,
          avail.length > 0 ? `利用可能トラック: ${avail.slice(0, 8).join(", ")}` : undefined,
        );
      }
    } else if (node.type === "seq.exciter") {
      const modelVal = node.params.model?.kind === "enum" ? node.params.model.value : "";
      const specVal = node.params.eventsSpec?.kind === "string" ? node.params.eventsSpec.value.trim() : "";
      if (modelVal === "custom" && !specVal && !node.inputs.in) {
        addIssue(
          issues,
          "error",
          "E_MISSING_PARAM",
          `${nPath}.eventsSpec`,
          `ノード "${nodeId}"（seq.exciter, model="custom"）には "eventsSpec" が必要です。`,
          '"eventsSpec": "e1@0.00:1.0:0.25:0.8, e2@0.12:0.6:0.6:0.5" のように指定する。',
        );
      }
    } else if (node.type === "phys.object") {
      const modelVal = node.params.model?.kind === "enum" ? node.params.model.value : "";
      const specVal = node.params.eventsSpec?.kind === "string" ? node.params.eventsSpec.value.trim() : "";
      const matVal = node.params.material?.kind === "enum" ? node.params.material.value : "";
      const modesVal = node.params.customModes?.kind === "string" ? node.params.customModes.value.trim() : "";
      if (!node.inputs.in && modelVal === "custom" && !specVal) {
        addIssue(
          issues,
          "error",
          "E_MISSING_PARAM",
          `${nPath}.eventsSpec`,
          `ノード "${nodeId}"（phys.object, model="custom"）には "eventsSpec" または外部入力 "in" が必要です。`,
          '"eventsSpec" を書くか、model を "bounce" 等へ変更する。',
        );
      }
      if (matVal === "custom" && !modesVal) {
        addIssue(
          issues,
          "error",
          "E_MISSING_PARAM",
          `${nPath}.customModes`,
          `ノード "${nodeId}"（phys.object, material="custom"）には "customModes" が必要です。`,
          '"customModes": "420:1.0:0.45, 985:0.52:0.28" のように指定する。',
        );
      }
    } else if (node.type === "spectral.texture") {
      const presetVal = node.params.preset?.kind === "enum" ? node.params.preset.value : "";
      const dnaVal = node.params.dna?.kind === "string" ? node.params.dna.value.trim() : "";
      if (presetVal === "custom" && !dnaVal) {
        addIssue(
          issues,
          "error",
          "E_MISSING_PARAM",
          `${nPath}.dna`,
          `ノード "${nodeId}"（spectral.texture, preset="custom"）には "dna"（segraph analyze --texture 出力）が必要です。`,
          'preset を内蔵プリセットへ変更するか、segraph analyze --texture の出力を "dna" へ貼る。',
        );
      }
    } else if (node.type === "phys.surface") {
      const teethVal = node.params.teethSpec?.kind === "string" ? node.params.teethSpec.value.trim() : "";
      const lenParam = node.params.lengthMm;
      const lenVal = lenParam?.kind === "const" ? lenParam.value : undefined;
      if (teethVal && lenVal !== undefined) {
        const parsedTeeth = parseTeethSpec(teethVal, lenVal);
        if (!parsedTeeth.ok) {
          addIssue(issues, "error", "E_RANGE", `${nPath}.teethSpec`, parsedTeeth.error);
        } else {
          const outOfLen = parsedTeeth.teeth.find((x) => x > lenVal + 1e-6);
          if (outOfLen !== undefined) {
            addIssue(
              issues,
              "warning",
              "W_RANGE",
              `${nPath}.teethSpec`,
              `歯位置 ${outOfLen}mm がサーフェス長 lengthMm=${lenVal}mm を超えています。`,
              "lengthMm を広げるか、teethSpec の位置を lengthMm 以内に収める。",
            );
          }
        }
      }
    }
  }

  // direction（トップレベル任意：反実仮想プローブ・パラメータ直交性宣言）
  const outputIdSet = new Set(outputNodes.map((o) => o.id));
  const compiledDirection = parseDirectionSection(
    root.direction,
    compiledNodes,
    outputIdSet,
    params,
    audioForEval,
    issues,
  );

  // Wave 26 クロス検証・direction 解析後のエラー有無を再判定
  const hasErrorsAfterW26 = issues.some((i) => i.severity === "error");

  // W_PARAM_RANGE: params を min/max 端にしたときにエラーが出ないか検査
  if (!hasErrorsAfterW26 && !options.skipParamRangeCheck && audio !== null) {
    checkParamRangeBoundaries(
      root,
      audio,
      params,
      usedParams,
      rawNodes,
      knownNodeIds,
      compiledNodes,
      {
        ...options,
        ...(effectiveOverrides ? { overrides: effectiveOverrides } : {}),
        ...(effectiveDurationOverride !== undefined ? { durationOverride: effectiveDurationOverride } : {}),
        variant: undefined,
      },
      issues,
    );
  }

  // variants 全件の解決値（params 上書き＋audio.duration 上書き）を実際にコンパイル検証
  if (
    !hasErrorsAfterW26 &&
    !options.skipVariantCheck &&
    !options.variant &&
    options.overrides === undefined &&
    variants !== undefined &&
    audio !== null
  ) {
    checkVariantsResolved(root, variants, variantAudio, options, issues);
  }

  if (issues.some((i) => i.severity === "error") || audio === null || order === null) {
    return { issues };
  }

  const graph: CompiledGraph = {
    version: 1,
    ...(description !== undefined ? { description } : {}),
    audio,
    params,
    ...(vars !== undefined ? { vars } : {}),
    ...(variants !== undefined ? { variants } : {}),
    ...(variantAudio !== undefined ? { variantAudio } : {}),
    ...(partSites.length > 0 ? { partSites } : {}),
    ...(compiledMotion !== undefined ? { motion: compiledMotion } : {}),
    ...(compiledDirection !== undefined ? { direction: compiledDirection } : {}),
    nodes: compiledNodes,
    order,
    outputs: outputNodes,
    outputSource,
  };
  return { graph, issues };
}

function parseAudioSpec(raw: JsonValue | undefined, issues: Issue[]): AudioSpec | null {
  if (raw === undefined) {
    addIssue(issues, "error", "E_AUDIO", "audio", '"audio" がありません。', '"audio": { "duration": 0.5, "sampleRate": 48000, "channels": 2, "loop": false } を書く。');
    return null;
  }
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_AUDIO", "audio", '"audio" はオブジェクトで書きます。');
    return null;
  }
  for (const k of Object.keys(raw)) {
    if (!AUDIO_KEYS.has(k)) {
      const cand = suggest(k, AUDIO_KEYS);
      addIssue(issues, "error", "E_UNKNOWN_KEY", `audio.${k}`, `audio に未知のキー "${k}" があります。使えるキー: ${formatList(AUDIO_KEYS)}。`, cand ? `"${cand}" を使う。` : undefined);
    }
  }

  let ok = true;
  let duration = 1.0;
  if (!Object.hasOwn(raw, "duration")) {
    addIssue(issues, "error", "E_AUDIO", "audio.duration", '"audio.duration"（長さ・秒）が必須です。', '"duration": 0.5 のように秒数で書く。');
    ok = false;
  } else if (!isFiniteNum(raw.duration)) {
    addIssue(issues, "error", "E_AUDIO", "audio.duration", '"audio.duration" は数値（秒）で書きます。');
    ok = false;
  } else if (raw.duration < 0.01 || raw.duration > 30.0) {
    addIssue(issues, "error", "E_AUDIO", "audio.duration", `audio.duration（${raw.duration}）は 0.01〜30.0 秒の範囲で指定します。`);
    ok = false;
  } else {
    duration = raw.duration;
  }

  let sampleRate = 48000;
  if (Object.hasOwn(raw, "sampleRate")) {
    if (!isFiniteNum(raw.sampleRate) || !Number.isInteger(raw.sampleRate) || raw.sampleRate < 8000 || raw.sampleRate > 96000) {
      addIssue(issues, "error", "E_AUDIO", "audio.sampleRate", `audio.sampleRate（${JSON.stringify(raw.sampleRate)}）は 8000〜96000 の整数で指定します。`, "48000 または 44100 を使う。");
      ok = false;
    } else {
      sampleRate = raw.sampleRate;
    }
  }

  let channels: 1 | 2 = 2;
  if (Object.hasOwn(raw, "channels")) {
    if (raw.channels !== 1 && raw.channels !== 2) {
      addIssue(issues, "error", "E_AUDIO", "audio.channels", `audio.channels（${JSON.stringify(raw.channels)}）は 1（モノラル）か 2（ステレオ）を指定します。`);
      ok = false;
    } else {
      channels = raw.channels;
    }
  }

  let loop = false;
  if (Object.hasOwn(raw, "loop")) {
    if (typeof raw.loop !== "boolean") {
      addIssue(issues, "error", "E_AUDIO", "audio.loop", '"audio.loop" は真偽値（true / false）で書きます。');
      ok = false;
    } else {
      loop = raw.loop;
    }
  }

  const numSamples = Math.max(1, Math.round(duration * sampleRate));
  if (ok && numSamples > MAX_TOTAL_SAMPLES) {
    addIssue(issues, "error", "E_AUDIO", "audio", `総サンプル数（${numSamples}）が上限 ${MAX_TOTAL_SAMPLES} を超えています。`, "duration を短くするか sampleRate を下げる。");
    return null;
  }
  return ok ? { duration, sampleRate, channels, loop, numSamples } : null;
}

function parseGraphParams(
  raw: JsonValue | undefined,
  overrides: Readonly<Record<string, string>> | undefined,
  issues: Issue[],
): { params: Record<string, GraphParamDef>; numericParams: Record<string, number>; brokenParams: Set<string> } {
  const params: Record<string, GraphParamDef> = {};
  const numericParams: Record<string, number> = {};
  const brokenParams = new Set<string>();

  if (raw === undefined) return { params, numericParams, brokenParams };
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_TYPE", "params", '"params" はオブジェクトで書きます。');
    return { params, numericParams, brokenParams };
  }

  for (const [name, entry] of Object.entries(raw)) {
    const pPath = `params.${name}`;
    if (!IDENT_RE.test(name)) {
      addIssue(issues, "error", "E_NAME", pPath, `params の名前 "${name}" が命名規則に合いません。`, "小文字の英字で始め、英数字と _ だけで書く。");
    }

    if (typeof entry === "number" && Number.isFinite(entry)) {
      params[name] = { name, type: "number", value: entry };
      numericParams[name] = entry;
      continue;
    }
    if (typeof entry === "boolean") {
      params[name] = { name, type: "bool", value: entry };
      continue;
    }
    if (!isObject(entry)) {
      addIssue(issues, "error", "E_TYPE", pPath, `params "${name}" には数値、真偽値、または { type, value, ... } を書きます。`);
      brokenParams.add(name);
      continue;
    }

    for (const k of Object.keys(entry)) {
      if (!PARAM_META_KEYS.has(k)) {
        const cand = suggest(k, PARAM_META_KEYS);
        addIssue(issues, "error", "E_UNKNOWN_KEY", `${pPath}.${k}`, `params "${name}" に未知のキー "${k}" があります。使えるキー: ${formatList(PARAM_META_KEYS)}。`, cand ? `"${cand}" を使う。` : undefined);
      }
    }

    const typeVal = entry.type;
    if (typeVal !== "number" && typeVal !== "int" && typeVal !== "bool") {
      const cand = typeof typeVal === "string" ? suggest(typeVal, ["number", "int", "bool"]) : null;
      addIssue(issues, "error", "E_TYPE", `${pPath}.type`, `params "${name}" の type は "number"、"int"、"bool" のいずれかです。`, cand ? `"${cand}" を使う。` : undefined);
      brokenParams.add(name);
      continue;
    }

    const val = entry.value;
    if (typeVal === "bool") {
      if (typeof val !== "boolean") {
        addIssue(issues, "error", "E_TYPE", `${pPath}.value`, `bool 型の params "${name}" の value は true か false で書きます。`);
        brokenParams.add(name);
        continue;
      }
      const def: GraphParamDef = { name, type: "bool", value: val };
      if (entry.label !== undefined) {
        if (typeof entry.label !== "string") addIssue(issues, "error", "E_TYPE", `${pPath}.label`, "label は文字列で書きます。");
        else def.label = entry.label;
      }
      params[name] = def;
      continue;
    }

    if (!isFiniteNum(val)) {
      addIssue(issues, "error", "E_TYPE", `${pPath}.value`, `${typeVal} 型の params "${name}" の value は定数の数値で書きます（式やアニメーションは不可）。`);
      brokenParams.add(name);
      continue;
    }
    if (typeVal === "int" && !Number.isInteger(val)) {
      addIssue(issues, "error", "E_TYPE", `${pPath}.value`, `int 型の params "${name}" の value は整数で書きます（現在: ${val}）。`);
      brokenParams.add(name);
      continue;
    }

    const def: GraphParamDef = { name, type: typeVal, value: val };
    if (entry.min !== undefined) {
      if (!isFiniteNum(entry.min)) addIssue(issues, "error", "E_TYPE", `${pPath}.min`, "min は数値で書きます。");
      else def.min = entry.min;
    }
    if (entry.max !== undefined) {
      if (!isFiniteNum(entry.max)) addIssue(issues, "error", "E_TYPE", `${pPath}.max`, "max は数値で書きます。");
      else def.max = entry.max;
    }
    if (def.min !== undefined && def.max !== undefined && def.min > def.max) {
      addIssue(issues, "error", "E_RANGE", pPath, `params "${name}" の min（${def.min}）が max（${def.max}）より大きくなっています。`);
    }
    if (entry.unit !== undefined) {
      if (typeof entry.unit !== "string") addIssue(issues, "error", "E_TYPE", `${pPath}.unit`, "unit は文字列で書きます。");
      else def.unit = entry.unit;
    }
    if (entry.label !== undefined) {
      if (typeof entry.label !== "string") addIssue(issues, "error", "E_TYPE", `${pPath}.label`, "label は文字列で書きます。");
      else def.label = entry.label;
    }
    params[name] = def;
    numericParams[name] = val;
  }

  // --set オーバーライドの適用
  if (overrides) {
    for (const [k, rawVal] of Object.entries(overrides)) {
      const def = params[k];
      if (!def) {
        const cand = suggest(k, Object.keys(params));
        addIssue(
          issues,
          "error",
          "E_BAD_REF",
          `params.${k}`,
          `--set で指定された params "${k}" はグラフに定義されていません。使える params: ${formatList(Object.keys(params)) || "なし"}。`,
          cand ? `"${cand}" を使う。` : undefined,
        );
        continue;
      }
      const parsed = parseOverrideValue(rawVal, def.type);
      if (parsed === null) {
        addIssue(issues, "error", "E_TYPE", `params.${k}`, `--set ${k}=${rawVal} は ${def.type} 型として解釈できません。`);
        continue;
      }
      def.value = parsed;
      if (typeof parsed === "number") numericParams[k] = parsed;
    }
  }

  // params の min/max 外警告
  for (const def of Object.values(params)) {
    if (typeof def.value === "number") {
      if ((def.min !== undefined && def.value < def.min) || (def.max !== undefined && def.value > def.max)) {
        addIssue(
          issues,
          "warning",
          "W_RANGE",
          `params.${def.name}.value`,
          `params "${def.name}" の値（${def.value}）が目安範囲 ${def.min ?? "-∞"}〜${def.max ?? "∞"} の外にあります。`,
        );
      }
    }
  }

  return { params, numericParams, brokenParams };
}

function parseVarsSection(
  raw: JsonValue | undefined,
  audio: AudioSpec,
  params: Readonly<Record<string, GraphParamDef>>,
  numericParams: Readonly<Record<string, number>>,
  brokenParams: ReadonlySet<string>,
  usedParams: Set<string>,
  issues: Issue[],
): {
  vars: Record<string, number> | undefined;
  evalNumericValues: Record<string, number>;
  brokenVars: Set<string>;
  varDeps: Map<string, ReadonlySet<string>>;
  definedVarNames: Set<string>;
} {
  const evalNumericValues: Record<string, number> = { ...numericParams };
  const brokenVars = new Set<string>();
  const varDeps = new Map<string, ReadonlySet<string>>();
  const definedVarNames = new Set<string>();

  if (raw === undefined) {
    return { vars: undefined, evalNumericValues, brokenVars, varDeps, definedVarNames };
  }
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_TYPE", "vars", '"vars" はオブジェクトで書きます（例: { "breakAt": "clamp($stress * 0.21, 0, 0.35)" }）。');
    return { vars: undefined, evalNumericValues, brokenVars, varDeps, definedVarNames };
  }

  const rawEntries = Object.entries(raw);
  const allKnownNames = new Set<string>([...Object.keys(params), ...Object.keys(raw)]);
  const parsedMap = new Map<string, { kind: "const"; value: number } | { kind: "expr"; expr: CompiledExpr }>();

  for (const [name, entry] of rawEntries) {
    const vPath = `vars.${name}`;
    definedVarNames.add(name);
    if (!IDENT_RE.test(name)) {
      addIssue(issues, "error", "E_NAME", vPath, `vars の名前 "${name}" が命名規則に合いません。`, "小文字の英字で始め、英数字と _ だけで書く。");
    }
    if (Object.hasOwn(params, name)) {
      addIssue(issues, "error", "E_NAME", vPath, `vars "${name}" は params "${name}" と名前が重複しています。`, "別の名前にする。");
      brokenVars.add(name);
      continue;
    }
    if (isFiniteNum(entry)) {
      parsedMap.set(name, { kind: "const", value: entry });
      continue;
    }
    if (typeof entry !== "string") {
      addIssue(issues, "error", "E_TYPE", vPath, `vars "${name}" には数値または定数式（文字列）を書きます。`);
      brokenVars.add(name);
      continue;
    }
    const parsed = parseExpr(entry, { allowTime: false, knownParams: allKnownNames });
    if (!parsed.ok) {
      addIssue(issues, "error", "E_EXPR", vPath, parsed.error.message, parsed.error.hint);
      brokenVars.add(name);
      continue;
    }
    const deps = new Set<string>();
    let okRefs = true;
    for (const ref of parsed.expr.paramRefs) {
      if (Object.hasOwn(raw, ref)) {
        deps.add(ref);
      } else if (brokenParams.has(ref)) {
        okRefs = false;
      } else {
        const pDef = params[ref];
        if (!pDef) {
          const cand = suggest(ref, [...allKnownNames]);
          addIssue(
            issues,
            "error",
            "E_BAD_REF",
            vPath,
            `vars "${name}" が参照する "$${ref}" は params / vars に定義されていません。`,
            cand ? `"$${cand}" を使う。` : undefined,
          );
          okRefs = false;
        } else if (pDef.type !== "number" && pDef.type !== "int") {
          addIssue(issues, "error", "E_TYPE", vPath, `params "$${ref}" は ${pDef.type} 型なので vars の数値式には使えません。`);
          okRefs = false;
        } else {
          usedParams.add(ref);
        }
      }
    }
    if (!okRefs) {
      brokenVars.add(name);
      continue;
    }
    varDeps.set(name, deps);
    parsedMap.set(name, { kind: "expr", expr: parsed.expr });
  }

  // トポロジカルソート＆循環検出
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const evalOrder: string[] = [];
  const visit = (name: string): void => {
    const st = state.get(name) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      const idx = stack.indexOf(name);
      const cycle = [...stack.slice(idx), name].join(" → ");
      addIssue(issues, "error", "E_CYCLE", `vars.${name}`, `vars の式が循環参照しています（${cycle}）。`, "循環のどこかの参照を外す。");
      for (const c of stack.slice(idx)) brokenVars.add(c);
      return;
    }
    state.set(name, 1);
    stack.push(name);
    const deps = varDeps.get(name);
    if (deps) {
      for (const dep of deps) {
        if (parsedMap.has(dep)) visit(dep);
        else if (brokenVars.has(dep)) brokenVars.add(name);
      }
    }
    stack.pop();
    state.set(name, 2);
    evalOrder.push(name);
  };

  for (const name of parsedMap.keys()) visit(name);

  const resolvedVars: Record<string, number> = {};
  for (const name of evalOrder) {
    if (brokenVars.has(name)) continue;
    const item = parsedMap.get(name);
    if (!item) continue;
    const deps = varDeps.get(name);
    if (deps && [...deps].some((d) => brokenVars.has(d))) {
      brokenVars.add(name);
      continue;
    }
    if (item.kind === "const") {
      resolvedVars[name] = item.value;
      evalNumericValues[name] = item.value;
    } else {
      const val = item.expr.evaluate({ params: evalNumericValues, duration: audio.duration, sampleRate: audio.sampleRate });
      if (!Number.isFinite(val)) {
        addIssue(issues, "error", "E_EXPR", `vars.${name}`, `vars "${name}" の式 "${item.expr.source}" の評価結果が有限の数値になりません（0 除算など）。`);
        brokenVars.add(name);
        continue;
      }
      resolvedVars[name] = val;
      evalNumericValues[name] = val;
    }
  }

  return {
    vars: Object.keys(resolvedVars).length > 0 ? resolvedVars : undefined,
    evalNumericValues,
    brokenVars,
    varDeps,
    definedVarNames,
  };
}

function parseVariantsSection(
  raw: JsonValue | undefined,
  audio: AudioSpec,
  params: Readonly<Record<string, GraphParamDef>>,
  issues: Issue[],
): {
  variants?: Readonly<Record<string, Readonly<Record<string, number | boolean>>>>;
  variantAudio?: Readonly<Record<string, VariantAudioOverride>>;
} {
  if (raw === undefined) return {};
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_TYPE", "variants", '"variants" はオブジェクトで書きます。');
    return {};
  }
  const result: Record<string, Record<string, number | boolean>> = {};
  const audioOverrides: Record<string, VariantAudioOverride> = {};
  const paramNames = Object.keys(params);
  for (const [vName, rawOverrides] of Object.entries(raw)) {
    const vPath = `variants.${vName}`;
    if (!/^[a-zA-Z0-9_-]+$/.test(vName)) {
      addIssue(issues, "error", "E_NAME", vPath, `バリエーション名 "${vName}" は英数字・ハイフン・アンダースコアだけで書きます。`);
      continue;
    }
    if (!isObject(rawOverrides)) {
      addIssue(issues, "error", "E_STRUCTURE", vPath, `variants.${vName} は { "<paramName>": <値>, "audio"?: { "duration": <秒> } } のオブジェクトで書きます。`);
      continue;
    }
    const parsedOverrides: Record<string, number | boolean> = {};
    for (const [pName, val] of Object.entries(rawOverrides)) {
      const pPath = `${vPath}.${pName}`;
      if (pName === "audio") {
        if (!isObject(val)) {
          addIssue(issues, "error", "E_AUDIO", pPath, `variants.${vName}.audio は { "duration": <秒> } のオブジェクトで書きます。`);
          continue;
        }
        for (const ak of Object.keys(val)) {
          if (!VARIANT_AUDIO_KEYS.has(ak)) {
            const cand = suggest(ak, VARIANT_AUDIO_KEYS);
            addIssue(
              issues,
              "error",
              "E_UNKNOWN_KEY",
              `${pPath}.${ak}`,
              `variants.${vName}.audio に未知のキー "${ak}" があります。使えるキー: ${formatList(VARIANT_AUDIO_KEYS)}。`,
              cand ? `"${cand}" を使う。` : undefined,
            );
          }
        }
        if (Object.hasOwn(val, "duration")) {
          const d = val.duration;
          if (!isFiniteNum(d)) {
            addIssue(issues, "error", "E_AUDIO", `${pPath}.duration`, `variants.${vName}.audio.duration は数値（秒）で書きます。`);
          } else if (d < 0.01 || d > 30.0) {
            addIssue(issues, "error", "E_AUDIO", `${pPath}.duration`, `variants.${vName}.audio.duration（${d}）は 0.01〜30.0 秒の範囲で指定します。`);
          } else {
            const samples = Math.max(1, Math.round(d * audio.sampleRate));
            if (samples > MAX_TOTAL_SAMPLES) {
              addIssue(issues, "error", "E_AUDIO", `${pPath}.duration`, `総サンプル数（${samples}）が上限 ${MAX_TOTAL_SAMPLES} を超えています。`);
            } else {
              audioOverrides[vName] = { duration: d };
            }
          }
        }
        continue;
      }

      const pDef = params[pName];
      if (!pDef) {
        const cand = suggest(pName, paramNames);
        const hint = pName === "duration"
          ? '尺を上書きするには "audio": { "duration": <秒> } と書く。'
          : cand
            ? `"${cand}" を使う。`
            : undefined;
        addIssue(
          issues,
          "error",
          "E_BAD_REF",
          pPath,
          `variants.${vName} が参照する params "${pName}" がありません。`,
          hint,
        );
        continue;
      }
      if (pDef.type === "bool") {
        if (typeof val !== "boolean") {
          addIssue(issues, "error", "E_TYPE", pPath, `bool 型 params "${pName}" の上書き値は true か false で書きます。`);
          continue;
        }
        parsedOverrides[pName] = val;
      } else {
        if (typeof val !== "number" || !Number.isFinite(val)) {
          addIssue(issues, "error", "E_TYPE", pPath, `${pDef.type} 型 params "${pName}" の上書き値は数値で書きます。`);
          continue;
        }
        if (pDef.type === "int" && !Number.isInteger(val)) {
          addIssue(issues, "error", "E_TYPE", pPath, `int 型 params "${pName}" の上書き値は整数で書きます。`);
          continue;
        }
        if (pDef.min !== undefined && val < pDef.min) {
          addIssue(issues, "warning", "W_RANGE", pPath, `variants.${vName}.${pName}（${val}）が min（${pDef.min}）を下回っています。`);
        }
        if (pDef.max !== undefined && val > pDef.max) {
          addIssue(issues, "warning", "W_RANGE", pPath, `variants.${vName}.${pName}（${val}）が max（${pDef.max}）を上回っています。`);
        }
        parsedOverrides[pName] = val;
      }
    }
    result[vName] = parsedOverrides;
  }
  return {
    variants: result,
    ...(Object.keys(audioOverrides).length > 0 ? { variantAudio: audioOverrides } : {}),
  };
}

function defaultParamValue(spec: ParamSpec): ResolvedParamValue {
  switch (spec.kind) {
    case "number":
      return { kind: "const", value: spec.default };
    case "int":
      return { kind: "int", value: spec.default };
    case "bool":
      return { kind: "bool", value: spec.default };
    case "enum":
      return { kind: "enum", value: spec.default };
    case "notes":
      return { kind: "notes", value: [] };
    case "file":
      return { kind: "file", value: "" };
    case "string":
      return { kind: "string", value: spec.default };
  }
}

function formatBoundValue(value: number, bound?: number): string {
  const r4 = round4(value);
  if (bound !== undefined && r4 === bound && value !== bound) {
    return String(Number(value.toPrecision(6)));
  }
  return String(r4);
}

function checkNumberBounds(value: number, spec: { min?: number; max?: number; hardMin?: number; hardMax?: number }, path: string, issues: Issue[], atLabel?: string): void {
  const where = atLabel ? `（${atLabel}）` : "";
  const softRange = spec.min !== undefined || spec.max !== undefined
    ? `（目安範囲: ${spec.min ?? spec.hardMin ?? "-∞"}〜${spec.max ?? spec.hardMax ?? "∞"}）`
    : "";
  if (spec.hardMin !== undefined && value < spec.hardMin) {
    addIssue(issues, "error", "E_RANGE", path, `値 ${formatBoundValue(value, spec.hardMin)}${where} が下限 ${spec.hardMin} を下回っています。`, `${spec.hardMin} 以上にする${softRange}。`);
    return;
  }
  if (spec.hardMax !== undefined && value > spec.hardMax) {
    addIssue(issues, "error", "E_RANGE", path, `値 ${formatBoundValue(value, spec.hardMax)}${where} が上限 ${spec.hardMax} を超えています。`, `${spec.hardMax} 以下にする${softRange}。`);
    return;
  }
  if ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max)) {
    const hitBound = spec.min !== undefined && value < spec.min ? spec.min : spec.max;
    addIssue(issues, "warning", "W_RANGE", path, `値 ${formatBoundValue(value, hitBound)}${where} が目安範囲 ${spec.min ?? "-∞"}〜${spec.max ?? "∞"} の外にあります。`);
  }
}

function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}

function checkNumericRef(ref: string, path: string, scope: SymbolScope, issues: Issue[], kindLabel: string): boolean {
  if (scope.broken.has(ref)) return false;
  if (Object.hasOwn(scope.vars, ref)) {
    scope.usedVars.add(ref);
    return true;
  }
  const def = scope.params[ref];
  if (!def) {
    const cand = suggest(ref, scope.knownNames);
    addIssue(issues, "error", "E_BAD_REF", path, `params / vars "$${ref}" は定義されていません。`, cand ? `"$${cand}" を使う。` : undefined);
    return false;
  }
  if (def.type !== "number" && def.type !== "int") {
    addIssue(issues, "error", "E_TYPE", path, `params "$${ref}" は ${def.type} 型なので${kindLabel}には使えません。`);
    return false;
  }
  scope.usedParams.add(ref);
  return true;
}

function evalConstNumberExpr(
  raw: JsonValue,
  path: string,
  audio: AudioSpec,
  scope: SymbolScope,
  issues: Issue[],
): number | null {
  if (isFiniteNum(raw)) return raw;
  if (typeof raw !== "string") {
    addIssue(issues, "error", "E_TYPE", path, "数値または定数式（文字列）を書きます。");
    return null;
  }
  const parsed = parseExpr(raw, { allowTime: false, knownParams: scope.knownNames });
  if (!parsed.ok) {
    addIssue(issues, "error", "E_EXPR", path, parsed.error.message, parsed.error.hint);
    return null;
  }
  for (const ref of parsed.expr.paramRefs) {
    if (!checkNumericRef(ref, path, scope, issues, "数値式")) return null;
  }
  const val = parsed.expr.evaluate({ params: scope.numericValues, duration: audio.duration, sampleRate: audio.sampleRate });
  if (!Number.isFinite(val)) {
    addIssue(issues, "error", "E_EXPR", path, `式 "${raw}" の評価結果が有限の数値になりません（0 除算など）。`);
    return null;
  }
  return val;
}

function resolveParam(
  raw: JsonValue,
  spec: ParamSpec,
  paramName: string,
  path: string,
  nodeId: string,
  knownNodeIds: ReadonlySet<string>,
  rawNodes: Readonly<Record<string, JsonValue>>,
  audio: AudioSpec,
  scope: SymbolScope,
  siblingNumericNames: ReadonlySet<string>,
  animatableNames: readonly string[],
  options: CompileOptions,
  issues: Issue[],
): ResolvedParamValue | null {
  if (spec.kind === "int") {
    if (typeof raw === "string") {
      // 単独の "$param" / "$var" は型チェックを厳密に行う（従来の動作＋vars・定数式 "$seed + 1" にも対応）
      if (/^\$[a-zA-Z0-9_]+$/.test(raw.trim())) {
        const ref = raw.trim().slice(1);
        if (scope.broken.has(ref)) return null;
        if (Object.hasOwn(scope.vars, ref)) {
          scope.usedVars.add(ref);
          const v = scope.vars[ref]!;
          if (!Number.isInteger(v)) {
            addIssue(
              issues,
              "error",
              "E_TYPE",
              path,
              `int パラメータ "${paramName}" の vars "$${ref}" の結果（${round4(v)}）が整数になりません。`,
              `round($${ref}) または floor($${ref}) で整数にする。`,
            );
            return null;
          }
          checkNumberBounds(v, spec, path, issues);
          return { kind: "int", value: v };
        }
        const def = scope.params[ref];
        if (!def) {
          const cand = suggest(ref, scope.knownNames);
          addIssue(issues, "error", "E_BAD_REF", path, `params / vars "$${ref}" がありません。`, cand ? `"$${cand}" を使う。` : undefined);
          return null;
        }
        if (def.type !== "int") {
          addIssue(issues, "error", "E_TYPE", path, `int パラメータ "${paramName}" に ${def.type} 型の params "$${ref}" は使えません。`, 'params の type を "int" にする。');
          return null;
        }
        scope.usedParams.add(ref);
        const v = def.value as number;
        checkNumberBounds(v, spec, path, issues);
        return { kind: "int", value: v };
      }
      const val = evalConstNumberExpr(raw, path, audio, scope, issues);
      if (val === null) return null;
      if (!Number.isInteger(val)) {
        addIssue(
          issues,
          "error",
          "E_TYPE",
          path,
          `int パラメータ "${paramName}" の式 "${raw}" の結果（${round4(val)}）が整数になりません。`,
          `round(${raw}) または floor(${raw}) で整数にする。`,
        );
        return null;
      }
      checkNumberBounds(val, spec, path, issues);
      return { kind: "int", value: val };
    }
    if (!isFiniteNum(raw) || !Number.isInteger(raw)) {
      addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" は整数または整数の定数式（例: "$seed + 1"）で書きます。`);
      return null;
    }
    checkNumberBounds(raw, spec, path, issues);
    return { kind: "int", value: raw };
  }

  if (spec.kind === "bool") {
    if (typeof raw === "string" && raw.startsWith("$")) {
      const ref = raw.slice(1);
      if (scope.broken.has(ref)) return null;
      if (Object.hasOwn(scope.vars, ref)) {
        addIssue(issues, "error", "E_TYPE", path, `bool パラメータ "${paramName}" に数値の vars "$${ref}" は使えません。`);
        return null;
      }
      const def = scope.params[ref];
      if (!def) {
        const cand = suggest(ref, Object.keys(scope.params));
        addIssue(issues, "error", "E_BAD_REF", path, `params "$${ref}" がありません。`, cand ? `"$${cand}" を使う。` : undefined);
        return null;
      }
      if (def.type !== "bool") {
        addIssue(issues, "error", "E_TYPE", path, `bool パラメータ "${paramName}" に ${def.type} 型の params "$${ref}" は使えません。`);
        return null;
      }
      scope.usedParams.add(ref);
      return { kind: "bool", value: def.value as boolean };
    }
    if (typeof raw !== "boolean") {
      addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" は true か false で書きます。`);
      return null;
    }
    return { kind: "bool", value: raw };
  }

  if (spec.kind === "enum") {
    if (typeof raw !== "string") {
      addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" は文字列で指定します。選択肢: ${spec.values.join(", ")}。`);
      return null;
    }
    if (!spec.values.includes(raw)) {
      const cand = suggest(raw, spec.values);
      addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" に "${raw}" は使えません。選択肢: ${spec.values.join(", ")}。`, cand ? `"${cand}" を使う。` : undefined);
      return null;
    }
    return { kind: "enum", value: raw };
  }

  if (spec.kind === "string") {
    if (typeof raw !== "string") {
      addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" は文字列で書きます。`);
      return null;
    }
    if (spec.validate) {
      const errMsg = spec.validate(raw);
      if (errMsg !== null) {
        addIssue(issues, "error", "E_EXPR", path, `パラメータ "${paramName}" の構文エラー: ${errMsg}`);
        return null;
      }
    }
    return { kind: "string", value: raw };
  }

  if (spec.kind === "file") {
    if (typeof raw !== "string" || raw.length === 0) {
      addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" には WAV ファイルの相対パスを書きます。`);
      return null;
    }
    const isCliOverride = options.fileOverride !== undefined && raw === options.fileOverride;
    if (!isCliOverride) {
      if (raw.startsWith("/") || raw.startsWith("~") || /^[a-zA-Z]:/.test(raw) || /^https?:\/\//i.test(raw)) {
        addIssue(issues, "error", "E_AUDIO_FILE", path, `絶対パスや URL（"${raw}"）は書けません。`, "グラフファイルのあるフォルダからの相対パスを書く。");
        return null;
      }
      if (raw.includes("\\")) {
        addIssue(issues, "error", "E_AUDIO_FILE", path, `パスの区切りに "\\" は使えません。`, `"${raw.replaceAll("\\", "/")}" のように "/" で書く。`);
        return null;
      }
    }
    if (!raw.toLowerCase().endsWith(".wav")) {
      addIssue(issues, "error", "E_AUDIO_FILE", path, `読み込める音声は .wav のみです（"${raw}"）。`);
      return null;
    }
    if (options.audioLoader) {
      const loaded = options.audioLoader(raw);
      if (!loaded.ok) {
        addIssue(issues, "error", "E_AUDIO_FILE", path, loaded.message, loaded.hint);
        return null;
      }
    }
    return { kind: "file", value: raw };
  }

  if (spec.kind === "notes") {
    if (!Array.isArray(raw)) {
      addIssue(issues, "error", "E_NOTES", path, `notes はノートオブジェクトの配列で書きます（例: [{ "at": 0, "freq": "note('B5')", "dur": 0.08 }]）。`);
      return null;
    }
    const minC = spec.minCount ?? 1;
    const maxC = spec.maxCount ?? 64;
    if (raw.length < minC || raw.length > maxC) {
      addIssue(issues, "error", "E_NOTES", path, `notes の要素数は ${minC}〜${maxC} 個です（現在 ${raw.length} 個）。`);
      return null;
    }
    const events: ResolvedNoteEvent[] = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i]!;
      const iPath = `${path}[${i}]`;
      if (!isObject(item)) {
        addIssue(issues, "error", "E_NOTES", iPath, "各ノートは { at, freq, dur, gain?, release?, pan? } のオブジェクトで書きます。");
        continue;
      }
      for (const k of Object.keys(item)) {
        if (!NOTE_KEYS.has(k)) {
          const cand = suggest(k, NOTE_KEYS);
          addIssue(issues, "error", "E_NOTES", `${iPath}.${k}`, `ノートに未知のキー "${k}" があります。使えるキー: ${formatList(NOTE_KEYS)}。`, cand ? `"${cand}" を使う。` : undefined);
        }
      }
      if (!Object.hasOwn(item, "at") || !Object.hasOwn(item, "freq") || !Object.hasOwn(item, "dur")) {
        addIssue(issues, "error", "E_NOTES", iPath, '各ノートには "at"（開始秒）、"freq"（周波数 Hz）、"dur"（長さ秒）が必要です。');
        continue;
      }
      const at = evalConstNumberExpr(item.at!, `${iPath}.at`, audio, scope, issues);
      const freq = evalConstNumberExpr(item.freq!, `${iPath}.freq`, audio, scope, issues);
      const dur = evalConstNumberExpr(item.dur!, `${iPath}.dur`, audio, scope, issues);
      const gain = Object.hasOwn(item, "gain")
        ? evalConstNumberExpr(item.gain!, `${iPath}.gain`, audio, scope, issues)
        : 0;
      const release = Object.hasOwn(item, "release")
        ? evalConstNumberExpr(item.release!, `${iPath}.release`, audio, scope, issues)
        : undefined;
      const pan = Object.hasOwn(item, "pan")
        ? evalConstNumberExpr(item.pan!, `${iPath}.pan`, audio, scope, issues)
        : undefined;
      const src = Object.hasOwn(item, "src")
        ? evalConstNumberExpr(item.src!, `${iPath}.src`, audio, scope, issues)
        : undefined;
      let reverse: boolean | undefined;
      if (Object.hasOwn(item, "reverse")) {
        if (typeof item.reverse !== "boolean") {
          addIssue(issues, "error", "E_NOTES", `${iPath}.reverse`, "reverse は true か false で指定します。");
          continue;
        }
        reverse = item.reverse;
      }
      if (at === null || freq === null || dur === null || gain === null || release === null || pan === null || src === null) continue;
      const safeAt = Math.abs(at) < 1e-9 ? 0 : at;
      if (safeAt < 0) addIssue(issues, "error", "E_NOTES", `${iPath}.at`, `ノート開始時刻 at（${safeAt}）は 0 以上で指定します。`);
      if (safeAt >= audio.duration) addIssue(issues, "warning", "W_RANGE", `${iPath}.at`, `ノート開始時刻 at（${safeAt}s）が audio.duration（${audio.duration}s）以降にあります。`);
      if (freq < 20 || freq > 22000) addIssue(issues, "error", "E_NOTES", `${iPath}.freq`, `ノート周波数 freq（${round4(freq)}Hz）は 20〜22000 Hz の範囲で指定します。`);
      if (dur <= 0 || dur > 30) addIssue(issues, "error", "E_NOTES", `${iPath}.dur`, `ノート長 dur（${dur}s）は 0 より大きく 30 秒以下で指定します。`);
      if (gain < -96 || gain > 24) addIssue(issues, "error", "E_NOTES", `${iPath}.gain`, `ノートゲイン gain（${gain}dB）は -96〜24 dB の範囲で指定します。`);
      if (release !== undefined && (release < 0.001 || release > 15)) {
        addIssue(issues, "error", "E_NOTES", `${iPath}.release`, `ノートリリース release（${release}s）は 0.001〜15 秒の範囲で指定します。`);
      }
      if (pan !== undefined && (pan < -1 || pan > 1)) {
        addIssue(issues, "error", "E_NOTES", `${iPath}.pan`, `ノートパン pan（${pan}）は -1〜1 の範囲で指定します。`);
      }
      if (src !== undefined && (!Number.isInteger(src) || src < 1 || src > 4)) {
        addIssue(issues, "error", "E_NOTES", `${iPath}.src`, `ノート入力スロット src（${src}）は 1〜4 の整数で指定します。`);
      }
      events.push({
        at: safeAt,
        freq,
        dur,
        gain,
        ...(release !== undefined ? { release } : {}),
        ...(pan !== undefined ? { pan } : {}),
        ...(src !== undefined ? { src } : {}),
        ...(reverse !== undefined ? { reverse } : {}),
      });
    }
    return { kind: "notes", value: events };
  }

  // kind === "number"
  return resolveNumberParam(
    raw,
    spec,
    paramName,
    path,
    nodeId,
    knownNodeIds,
    rawNodes,
    audio,
    scope,
    siblingNumericNames,
    animatableNames,
    issues,
  );
}

function resolveNumberParam(
  raw: JsonValue,
  spec: NumberParamSpec,
  paramName: string,
  path: string,
  nodeId: string,
  knownNodeIds: ReadonlySet<string>,
  rawNodes: Readonly<Record<string, JsonValue>>,
  audio: AudioSpec,
  scope: SymbolScope,
  siblingNumericNames: ReadonlySet<string>,
  animatableNames: readonly string[],
  issues: Issue[],
): ResolvedNumberParam | null {
  const canAnimate = spec.animatable !== false;

  // 定数
  if (isFiniteNum(raw)) {
    checkNumberBounds(raw, spec, path, issues);
    return { kind: "const", value: raw };
  }

  // 式または $param / $var 参照
  if (typeof raw === "string") {
    const allowedSiblings = new Set(siblingNumericNames);
    allowedSiblings.delete(paramName);
    const parsed = parseExpr(raw, {
      allowTime: canAnimate,
      allowedSiblings: canAnimate ? allowedSiblings : undefined,
      knownParams: scope.knownNames,
    });
    if (!parsed.ok) {
      addIssue(issues, "error", "E_EXPR", path, parsed.error.message, parsed.error.hint);
      return null;
    }
    for (const ref of parsed.expr.paramRefs) {
      if (!checkNumericRef(ref, path, scope, issues, "数値パラメータ")) return null;
    }

    if (!parsed.expr.usesTime) {
      const val = parsed.expr.evaluate({ params: scope.numericValues, duration: audio.duration, sampleRate: audio.sampleRate });
      if (!Number.isFinite(val)) {
        addIssue(issues, "error", "E_EXPR", path, `式 "${raw}" の評価結果が有限の数値になりません。`);
        return null;
      }
      checkNumberBounds(val, spec, path, issues);
      return { kind: "const", value: val };
    }

    const expr = parsed.expr;
    return {
      kind: "animated",
      dependsOn: [...expr.siblingRefs],
      evaluate: (s, t, siblings) => expr.evaluate({ params: scope.numericValues, duration: audio.duration, sampleRate: audio.sampleRate, s, t, siblings }),
    };
  }

  // tween / keys / mod オブジェクト
  if (isObject(raw)) {
    if (!canAnimate) {
      const hint = animatableNames.length > 0 ? `このノードで動かせるパラメータ: ${animatableNames.join(", ")}。` : "定数または定数式で書く。";
      addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" はアニメーション／変調不可です。`, hint);
      return null;
    }
    const hasMod = Object.hasOwn(raw, "mod");
    const hasMods = Object.hasOwn(raw, "mods");
    const hasTween = Object.hasOwn(raw, "from") || Object.hasOwn(raw, "to");
    const hasKeys = Object.hasOwn(raw, "keys");
    if ((hasMod || hasMods) && (hasTween || hasKeys)) {
      addIssue(issues, "error", "E_ANIM", path, '"mod"/"mods" と "from"/"to"/"keys" は同階層に同時に書けません。', '時間変化と変調を併用する場合は "base": { "from": ..., "to": ... } の中に書きます。');
      return null;
    }
    if (hasMod && hasMods) {
      addIssue(issues, "error", "E_ANIM", path, '"mod" と "mods" は同時に書けません。複数変調する場合は "mods" 配列にまとめます。');
      return null;
    }
    if (hasMod || hasMods) {
      for (const k of Object.keys(raw)) {
        if (!MOD_OBJ_KEYS.has(k)) {
          const cand = suggest(k, MOD_OBJ_KEYS);
          addIssue(issues, "error", "E_ANIM", `${path}.${k}`, `mod 変調に未知のキー "${k}" があります。使えるキー: ${formatList(MOD_OBJ_KEYS)}。`, cand ? `"${cand}" を使う。` : undefined);
        }
      }

      const compileRoute = (routeObj: JsonObject, routePath: string, checkKeys: boolean): ModRoute | null => {
        if (checkKeys) {
          for (const k of Object.keys(routeObj)) {
            if (!MOD_ROUTE_KEYS.has(k)) {
              const cand = suggest(k, MOD_ROUTE_KEYS);
              addIssue(issues, "error", "E_ANIM", `${routePath}.${k}`, `mods 要素に未知のキー "${k}" があります。使えるキー: ${formatList(MOD_ROUTE_KEYS)}。`, cand ? `"${cand}" を使う。` : undefined);
            }
          }
        }
        const modTarget = routeObj.mod;
        if (typeof modTarget !== "string" || modTarget.length === 0) {
          addIssue(issues, "error", "E_TYPE", `${routePath}.mod`, '"mod" には変調元ノード ID を文字列で書きます。');
          return null;
        }
        if (!knownNodeIds.has(modTarget)) {
          const cand = suggest(modTarget, knownNodeIds);
          addIssue(issues, "error", "E_BAD_REF", `${routePath}.mod`, `変調元ノード "${modTarget}" がありません。`, cand ? `"${cand}" を使う。` : undefined);
          return null;
        }
        if (modTarget === nodeId) {
          addIssue(issues, "error", "E_CYCLE", `${routePath}.mod`, `ノード "${nodeId}" 自身を変調元にすることはできません。`);
          return null;
        }
        const targetRaw = rawNodes[modTarget];
        if (isObject(targetRaw) && typeof targetRaw.type === "string" && getNodeDef(targetRaw.type)?.output) {
          addIssue(issues, "error", "E_BAD_REF", `${routePath}.mod`, `出力ノード "${modTarget}" を変調元にすることはできません。`);
          return null;
        }
        if (!Object.hasOwn(routeObj, "amount")) {
          addIssue(issues, "error", "E_ANIM", routePath, 'mod 変調には "amount"（変調幅）が必要です。');
          return null;
        }
        const amount = evalConstNumberExpr(routeObj.amount!, `${routePath}.amount`, audio, scope, issues);

        let sourceMode: "wave" | "env" = "wave";
        if (Object.hasOwn(routeObj, "source")) {
          if (routeObj.source !== "wave" && routeObj.source !== "env") {
            addIssue(issues, "error", "E_ANIM", `${routePath}.source`, `source は "wave" か "env" を指定します（現在: ${JSON.stringify(routeObj.source)}）。`);
            return null;
          }
          sourceMode = routeObj.source;
        }

        let modCurve: CurveMode = "linear";
        if (Object.hasOwn(routeObj, "curve")) {
          if (routeObj.curve !== "linear" && routeObj.curve !== "exp") {
            addIssue(issues, "error", "E_ANIM", `${routePath}.curve`, `curve は "linear" か "exp" を指定します（現在: ${JSON.stringify(routeObj.curve)}）。`);
            return null;
          }
          modCurve = routeObj.curve;
        }

        let bipolar = true;
        if (Object.hasOwn(routeObj, "bipolar")) {
          if (typeof routeObj.bipolar !== "boolean") {
            addIssue(issues, "error", "E_TYPE", `${routePath}.bipolar`, '"bipolar" は true / false で指定します。');
            return null;
          }
          bipolar = routeObj.bipolar;
        }

        const shape = Object.hasOwn(routeObj, "shape")
          ? evalConstNumberExpr(routeObj.shape!, `${routePath}.shape`, audio, scope, issues)
          : 1;

        let auxNode: string | undefined;
        let auxMode: "wave" | "env" = "wave";
        if (Object.hasOwn(routeObj, "aux") && routeObj.aux !== null && routeObj.aux !== "") {
          if (typeof routeObj.aux !== "string") {
            addIssue(issues, "error", "E_TYPE", `${routePath}.aux`, '"aux" には Aux 変調元ノード ID を文字列で書きます。');
            return null;
          }
          if (!knownNodeIds.has(routeObj.aux)) {
            const cand = suggest(routeObj.aux, knownNodeIds);
            addIssue(issues, "error", "E_BAD_REF", `${routePath}.aux`, `Aux 変調元ノード "${routeObj.aux}" がありません。`, cand ? `"${cand}" を使う。` : undefined);
            return null;
          }
          if (routeObj.aux === nodeId) {
            addIssue(issues, "error", "E_CYCLE", `${routePath}.aux`, `ノード "${nodeId}" 自身を Aux 変調元にすることはできません。`);
            return null;
          }
          const auxRaw = rawNodes[routeObj.aux];
          if (isObject(auxRaw) && typeof auxRaw.type === "string" && getNodeDef(auxRaw.type)?.output) {
            addIssue(issues, "error", "E_BAD_REF", `${routePath}.aux`, `出力ノード "${routeObj.aux}" を Aux 変調元にすることはできません。`);
            return null;
          }
          auxNode = routeObj.aux;
        }
        if (Object.hasOwn(routeObj, "auxSource")) {
          if (routeObj.auxSource !== "wave" && routeObj.auxSource !== "env") {
            addIssue(issues, "error", "E_ANIM", `${routePath}.auxSource`, `auxSource は "wave" か "env" を指定します。`);
            return null;
          }
          auxMode = routeObj.auxSource;
        }

        const attack = Object.hasOwn(routeObj, "attack")
          ? evalConstNumberExpr(routeObj.attack!, `${routePath}.attack`, audio, scope, issues)
          : 0.005;
        const release = Object.hasOwn(routeObj, "release")
          ? evalConstNumberExpr(routeObj.release!, `${routePath}.release`, audio, scope, issues)
          : 0.08;
        const gain = Object.hasOwn(routeObj, "gain")
          ? evalConstNumberExpr(routeObj.gain!, `${routePath}.gain`, audio, scope, issues)
          : 1.0;

        if (amount === null || shape === null || attack === null || release === null || gain === null) {
          return null;
        }
        if (shape < 0.1 || shape > 8) {
          addIssue(issues, "error", "E_RANGE", `${routePath}.shape`, `shape（${shape}）は 0.1〜8 の範囲で指定します。`);
          return null;
        }
        if (attack <= 0 || attack > 5) {
          addIssue(issues, "error", "E_RANGE", `${routePath}.attack`, `attack（${attack}s）は 0 より大きく 5 秒以下で指定します。`);
          return null;
        }
        if (release <= 0 || release > 10) {
          addIssue(issues, "error", "E_RANGE", `${routePath}.release`, `release（${release}s）は 0 より大きく 10 秒以下で指定します。`);
          return null;
        }

        return {
          sourceNode: modTarget,
          sourceMode,
          amount,
          curve: modCurve,
          bipolar,
          shape,
          ...(auxNode !== undefined ? { auxNode } : {}),
          auxMode,
          attack,
          release,
          gain,
        };
      };

      const routes: ModRoute[] = [];
      if (hasMod) {
        const r = compileRoute(raw, path, false);
        if (!r) return null;
        routes.push(r);
      } else {
        if (!Array.isArray(raw.mods) || raw.mods.length === 0) {
          addIssue(issues, "error", "E_ANIM", `${path}.mods`, '"mods" は 1 件以上の変調オブジェクト配列で書きます。');
          return null;
        }
        for (let idx = 0; idx < raw.mods.length; idx++) {
          const item = raw.mods[idx];
          if (!isObject(item)) {
            addIssue(issues, "error", "E_TYPE", `${path}.mods[${idx}]`, '"mods" の各要素は { "mod": "<id>", "amount": ... } オブジェクトで書きます。');
            return null;
          }
          const r = compileRoute(item, `${path}.mods[${idx}]`, true);
          if (!r) return null;
          routes.push(r);
        }
      }

      // base は定数・式・tween・keys のいずれにも対応（入れ子の mod/mods は禁止）
      let baseConst = spec.default;
      let baseEval: ((s: number, t: number, siblings: Readonly<Record<string, number>>) => number) | undefined;
      let baseDependsOn: readonly string[] = [];
      if (Object.hasOwn(raw, "base")) {
        const rawBase = raw.base!;
        if (isObject(rawBase) && (Object.hasOwn(rawBase, "mod") || Object.hasOwn(rawBase, "mods"))) {
          addIssue(issues, "error", "E_ANIM", `${path}.base`, '"base" の中にさらに mod/mods を入れ子にすることはできません。');
          return null;
        }
        const resolvedBase = resolveNumberParam(
          rawBase,
          spec,
          paramName,
          `${path}.base`,
          nodeId,
          knownNodeIds,
          rawNodes,
          audio,
          scope,
          siblingNumericNames,
          animatableNames,
          issues,
        );
        if (!resolvedBase) return null;
        if (resolvedBase.kind === "const") {
          baseConst = resolvedBase.value;
        } else if (resolvedBase.kind === "animated") {
          baseEval = resolvedBase.evaluate;
          baseDependsOn = resolvedBase.dependsOn;
          baseConst = resolvedBase.evaluate(0, 0, {});
        }
      }

      const userMin = Object.hasOwn(raw, "min")
        ? evalConstNumberExpr(raw.min!, `${path}.min`, audio, scope, issues)
        : undefined;
      const userMax = Object.hasOwn(raw, "max")
        ? evalConstNumberExpr(raw.max!, `${path}.max`, audio, scope, issues)
        : undefined;
      if (userMin === null || userMax === null) return null;

      if (!baseEval && routes.some((r) => r.curve === "exp") && baseConst <= 0) {
        addIssue(issues, "error", "E_ANIM", `${path}.base`, `mod の curve: "exp" では base が正の値である必要があります（base=${baseConst}）。`, 'curve を "linear" にするか base を正の値にする。');
        return null;
      }
      if (userMin !== undefined && userMax !== undefined && userMin > userMax) {
        addIssue(issues, "error", "E_RANGE", path, `mod の min（${userMin}）が max（${userMax}）より大きくなっています。`);
        return null;
      }

      const hardMin = spec.hardMin ?? -Infinity;
      const hardMax = spec.hardMax ?? Infinity;
      const clampMin = Math.max(hardMin, userMin ?? -Infinity);
      const clampMax = Math.min(hardMax, userMax ?? Infinity);

      return {
        kind: "modulated",
        base: baseConst,
        ...(baseEval ? { baseEval } : {}),
        dependsOn: baseDependsOn,
        routes,
        clampMin,
        clampMax,
      };
    }

    if (hasTween && hasKeys) {
      addIssue(issues, "error", "E_ANIM", path, '"from" / "to" と "keys" は同時に書けません。');
      return null;
    }
    if (!hasTween && !hasKeys) {
      addIssue(issues, "error", "E_ANIM", path, 'アニメーション／変調は { "from", "to", ... }、{ "keys": [...] }、または { "mod": "<nodeId>", "base": ..., "amount": ... } の形で書きます。');
      return null;
    }

    // curve
    let curve: CurveMode = spec.curve ?? "linear";
    if (Object.hasOwn(raw, "curve")) {
      if (raw.curve !== "linear" && raw.curve !== "exp") {
        addIssue(issues, "error", "E_ANIM", `${path}.curve`, `curve は "linear" か "exp" を指定します（現在: ${JSON.stringify(raw.curve)}）。`);
        return null;
      }
      curve = raw.curve;
    }

    // ease
    let ease: EaseName = "linear";
    if (Object.hasOwn(raw, "ease")) {
      if (typeof raw.ease !== "string" || !isEaseName(raw.ease)) {
        const cand = typeof raw.ease === "string" ? suggest(raw.ease, EASE_NAMES) : null;
        addIssue(issues, "error", "E_ANIM", `${path}.ease`, `未知の ease "${String(raw.ease)}" です。使える名前: ${EASE_NAMES.join(", ")}。`, cand ? `"${cand}" を使う。` : undefined);
        return null;
      }
      ease = raw.ease;
    }

    if (hasTween) {
      for (const k of Object.keys(raw)) {
        if (!TWEEN_KEYS.has(k)) {
          const cand = suggest(k, TWEEN_KEYS);
          addIssue(issues, "error", "E_ANIM", `${path}.${k}`, `tween に未知のキー "${k}" があります。使えるキー: ${formatList(TWEEN_KEYS)}。`, cand ? `"${cand}" を使う。` : undefined);
        }
      }
      if (!Object.hasOwn(raw, "from") || !Object.hasOwn(raw, "to")) {
        addIssue(issues, "error", "E_ANIM", path, 'tween には "from" と "to" の両方が必要です。');
        return null;
      }
      const from = evalConstNumberExpr(raw.from!, `${path}.from`, audio, scope, issues);
      const to = evalConstNumberExpr(raw.to!, `${path}.to`, audio, scope, issues);
      const start = Object.hasOwn(raw, "start")
        ? evalConstNumberExpr(raw.start!, `${path}.start`, audio, scope, issues)
        : 0;
      const end = Object.hasOwn(raw, "end")
        ? evalConstNumberExpr(raw.end!, `${path}.end`, audio, scope, issues)
        : audio.duration;
      if (from === null || to === null || start === null || end === null) return null;

      if (start < 0) addIssue(issues, "error", "E_ANIM", `${path}.start`, `tween の start（${start}s）は 0 以上で指定します。`);
      if (start >= end) {
        addIssue(
          issues,
          "error",
          "E_ANIM",
          path,
          `tween の start（${start}s）は end（${end}s）より小さくする必要があります。`,
          '式で end が start 以下になり得る場合は "end": "max(start + 0.001, ...)" や keys を使う。',
        );
      }
      if (end > audio.duration + 1e-9) {
        addIssue(issues, "warning", "W_RANGE", `${path}.end`, `tween の end（${end}s）が audio.duration（${audio.duration}s）を超えています。`);
      }
      if (curve === "exp" && (from <= 0 || to <= 0)) {
        addIssue(issues, "error", "E_ANIM", path, `curve: "exp" は from と to の両方が正の値である必要があります（from=${from}, to=${to}）。`, 'curve を "linear" にするか、正の値を指定する。');
        return null;
      }
      checkNumberBounds(from, spec, `${path}.from`, issues);
      checkNumberBounds(to, spec, `${path}.to`, issues);
      if (start >= end || start < 0) return null;

      const span = end - start;
      return {
        kind: "animated",
        dependsOn: [],
        evaluate: (s) => {
          if (s <= start) return from;
          if (s >= end) return to;
          const u = applyEase(ease, (s - start) / span);
          return interpolateValue(from, to, u, curve);
        },
      };
    }

    // keys
    for (const k of Object.keys(raw)) {
      if (!KEYS_OBJ_KEYS.has(k)) {
        const cand = suggest(k, KEYS_OBJ_KEYS);
        addIssue(issues, "error", "E_ANIM", `${path}.${k}`, `keys に未知のキー "${k}" があります。使えるキー: ${formatList(KEYS_OBJ_KEYS)}。`, cand ? `"${cand}" を使う。` : undefined);
      }
    }
    const rawKeys = raw.keys;
    if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
      addIssue(issues, "error", "E_ANIM", `${path}.keys`, "keys は 1 個以上の [時刻(秒), 値] 配列で書きます。");
      return null;
    }

    interface KeyPoint {
      time: number;
      value: number;
      ease: EaseName;
    }
    const points: KeyPoint[] = [];
    let keysOk = true;
    for (let i = 0; i < rawKeys.length; i++) {
      const entry = rawKeys[i]!;
      const kPath = `${path}.keys[${i}]`;
      if (!Array.isArray(entry) || (entry.length !== 2 && entry.length !== 3)) {
        addIssue(issues, "error", "E_ANIM", kPath, "各キーは [時刻(秒), 値] または [時刻(秒), 値, ease] で書きます。");
        keysOk = false;
        continue;
      }
      const time = evalConstNumberExpr(entry[0]!, `${kPath}[0]`, audio, scope, issues);
      const val = evalConstNumberExpr(entry[1]!, `${kPath}[1]`, audio, scope, issues);
      let segEase = ease;
      if (entry.length === 3) {
        if (typeof entry[2] !== "string" || !isEaseName(entry[2])) {
          const cand = typeof entry[2] === "string" ? suggest(entry[2], EASE_NAMES) : null;
          addIssue(issues, "error", "E_ANIM", `${kPath}[2]`, `未知の ease "${String(entry[2])}" です。使える名前: ${EASE_NAMES.join(", ")}。`, cand ? `"${cand}" を使う。` : undefined);
          keysOk = false;
          continue;
        }
        segEase = entry[2];
      }
      if (time === null || val === null) {
        keysOk = false;
        continue;
      }
      let safeTime = Math.abs(time) < 1e-9 ? 0 : time;
      if (safeTime < 0) {
        addIssue(issues, "error", "E_ANIM", `${kPath}[0]`, `キーの時刻（${safeTime}s）は 0 以上で指定します。`);
        keysOk = false;
      }
      if (safeTime > audio.duration + 1e-9) {
        addIssue(issues, "warning", "W_RANGE", `${kPath}[0]`, `キーの時刻（${safeTime}s）が audio.duration（${audio.duration}s）を超えています。`);
      }
      if (points.length > 0) {
        const prevTime = points[points.length - 1]!.time;
        if (safeTime < prevTime - 1e-9) {
          addIssue(issues, "error", "E_ANIM", `${kPath}[0]`, `キーの時刻は昇順である必要があります（${prevTime}s の後ろに ${safeTime}s）。`);
          keysOk = false;
        } else if (safeTime < prevTime) {
          safeTime = prevTime;
        }
      }
      if (curve === "exp" && val <= 0) {
        addIssue(issues, "error", "E_ANIM", `${kPath}[1]`, `curve: "exp" ではすべてのキーの値が正である必要があります（値: ${val}）。`, 'curve を "linear" にするか正の値を書く。');
        keysOk = false;
      }
      checkNumberBounds(val, spec, `${kPath}[1]`, issues);
      points.push({ time: safeTime, value: val, ease: segEase });
    }
    if (!keysOk || points.length === 0) return null;

    return {
      kind: "animated",
      dependsOn: [],
      evaluate: (s) => {
        if (s <= points[0]!.time) return points[0]!.value;
        const last = points[points.length - 1]!;
        if (s >= last.time) return last.value;
        for (let i = 0; i < points.length - 1; i++) {
          const a = points[i]!;
          const b = points[i + 1]!;
          if (s >= a.time && s <= b.time) {
            if (b.time === a.time) continue;
            const u = applyEase(a.ease, (s - a.time) / (b.time - a.time));
            return interpolateValue(a.value, b.value, u, curve);
          }
        }
        return last.value;
      },
    };
  }

  addIssue(issues, "error", "E_TYPE", path, `パラメータ "${paramName}" には数値、式、またはアニメーションを書きます。`);
  return null;
}

function sortNodeParams(nodeId: string, params: Readonly<Record<string, ResolvedParamValue>>, issues: Issue[]): string[] | null {
  const order: string[] = [];
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  let hasCycle = false;

  const visit = (name: string): void => {
    const st = state.get(name) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      const idx = stack.indexOf(name);
      const cycle = [...stack.slice(idx), name].join(" → ");
      addIssue(issues, "error", "E_EXPR", `nodes.${nodeId}.${name}`, `ノード "${nodeId}" のパラメータ式が循環しています（${cycle}）。`);
      hasCycle = true;
      return;
    }
    state.set(name, 1);
    stack.push(name);
    const val = params[name];
    if (val && (val.kind === "animated" || val.kind === "modulated")) {
      for (const dep of val.dependsOn) {
        if (Object.hasOwn(params, dep)) visit(dep);
      }
    }
    stack.pop();
    state.set(name, 2);
    order.push(name);
  };

  for (const name of Object.keys(params)) visit(name);
  return hasCycle ? null : order;
}

function checkAnimatedRanges(
  nodeId: string,
  def: NodeDef,
  params: Readonly<Record<string, ResolvedParamValue>>,
  paramOrder: readonly string[],
  audio: AudioSpec,
  issues: Issue[],
): void {
  const animEntries: {
    readonly pName: string;
    readonly evalFn: (s: number, t: number, siblings: Readonly<Record<string, number>>) => number;
    readonly spec: NumberParamSpec | undefined;
  }[] = [];
  for (let i = 0; i < paramOrder.length; i++) {
    const pName = paramOrder[i]!;
    const pVal = params[pName]!;
    const evalFn = pVal.kind === "animated" ? pVal.evaluate : pVal.kind === "modulated" ? pVal.baseEval : undefined;
    if (!evalFn) continue;
    const spec = def.params[pName];
    animEntries.push({
      pName,
      evalFn,
      spec: spec && spec.kind === "number" ? spec : undefined,
    });
  }
  if (animEntries.length === 0) return;

  const numSteps = Math.max(2, Math.ceil(audio.numSamples / CONTROL_BLOCK_SIZE) + 1);
  // 検証は最大 512 点に間引いて高速かつ確実にチェックする（端点 0 と duration は必ず含む）
  const stride = Math.max(1, Math.floor((numSteps - 1) / 512));
  const reportedError = new Set<string>();
  const reportedWarn = new Set<string>();

  const siblings: Record<string, number> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v.kind === "const" || v.kind === "int") siblings[k] = v.value;
    else if (v.kind === "modulated") siblings[k] = v.base;
  }

  const durDenom = audio.loop ? audio.numSamples : audio.numSamples > 1 ? audio.numSamples - 1 : 0;
  const maxSample = audio.numSamples - 1;
  const entryCount = animEntries.length;

  for (let step = 0; step < numSteps; step += stride) {
    const rawIdx = step * CONTROL_BLOCK_SIZE;
    const sampleIdx = rawIdx < maxSample ? rawIdx : maxSample;
    const s = sampleIdx / audio.sampleRate;
    const t = durDenom > 0 ? sampleIdx / durDenom : 0;

    for (let ei = 0; ei < entryCount; ei++) {
      const entry = animEntries[ei]!;
      const pName = entry.pName;
      const val = entry.evalFn(s, t, siblings);
      siblings[pName] = val;
      const spec = entry.spec;
      if (!spec) continue;

      if (!Number.isFinite(val)) {
        if (!reportedError.has(pName)) {
          addIssue(issues, "error", "E_EXPR", `nodes.${nodeId}.${pName}`, `時間式の評価結果が有限の数値になりません（時刻 ${round4(s)}s）。`);
          reportedError.add(pName);
        }
        continue;
      }
      if ((spec.hardMin !== undefined && val < spec.hardMin) || (spec.hardMax !== undefined && val > spec.hardMax)) {
        if (!reportedError.has(pName)) {
          checkNumberBounds(val, spec, `nodes.${nodeId}.${pName}`, issues, `時刻 ${round4(s)}s`);
          reportedError.add(pName);
        }
      } else if ((spec.min !== undefined && val < spec.min) || (spec.max !== undefined && val > spec.max)) {
        if (!reportedWarn.has(pName)) {
          checkNumberBounds(val, spec, `nodes.${nodeId}.${pName}`, issues, `時刻 ${round4(s)}s`);
          reportedWarn.add(pName);
        }
      }
    }
  }
}

function topoSort(nodes: Readonly<Record<string, CompiledNode>>, outputSource: string, issues: Issue[]): string[] | null {
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const reportedCycles = new Set<string>();
  let hasCycle = false;

  const detectCycle = (id: string): void => {
    const st = state.get(id) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      const idx = stack.indexOf(id);
      const ring = stack.slice(idx);
      const canonical = [...ring].sort().join(",");
      if (!reportedCycles.has(canonical)) {
        reportedCycles.add(canonical);
        // 信号の流れの向き（上流 → 下流）で表示
        const flow = [...ring, id].reverse().join(" → ");
        addIssue(issues, "error", "E_CYCLE", `nodes.${id}`, `ノードの接続が循環しています（${flow}）。`, "循環のどこかの接続を外す。");
      }
      hasCycle = true;
      return;
    }
    state.set(id, 1);
    stack.push(id);
    const node = nodes[id];
    if (node) {
      for (const up of Object.values(node.inputs)) {
        if (Object.hasOwn(nodes, up)) detectCycle(up);
      }
      for (const up of node.modDeps) {
        if (Object.hasOwn(nodes, up)) detectCycle(up);
      }
    }
    stack.pop();
    state.set(id, 2);
  };

  for (const id of Object.keys(nodes)) detectCycle(id);
  if (hasCycle) return null;

  if (!outputSource || !Object.hasOwn(nodes, outputSource)) return [];
  const visited = new Set<string>();
  const order: string[] = [];
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodes[id]!;
    for (const up of Object.values(node.inputs)) {
      if (Object.hasOwn(nodes, up)) visit(up);
    }
    for (const up of node.modDeps) {
      if (Object.hasOwn(nodes, up)) visit(up);
    }
    order.push(id);
  };
  visit(outputSource);
  return order;
}

function jsonHasDollar(v: JsonValue | undefined): boolean {
  if (typeof v === "string") return v.includes("$");
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      if (jsonHasDollar(v[i])) return true;
    }
    return false;
  }
  if (isObject(v)) {
    for (const val of Object.values(v)) {
      if (jsonHasDollar(val)) return true;
    }
  }
  return false;
}

interface BoundaryNodeTarget {
  readonly nodeId: string;
  readonly def: NodeDef;
  readonly baseParams: Readonly<Record<string, ResolvedParamValue>>;
  readonly paramOrder: readonly string[];
  readonly siblingNumericNames: ReadonlySet<string>;
  readonly animatableNames: readonly string[];
  readonly affectedEntries: readonly {
    readonly pName: string;
    readonly pPath: string;
    readonly spec: ParamSpec;
    readonly rawVal: JsonValue;
  }[];
  readonly hasAffectedAnimated: boolean;
}

function encodeBoundaryNum(v: number | boolean): string {
  return typeof v === "number" && Object.is(v, -0) ? "-0" : String(v);
}

function checkParamRangeBoundaries(
  root: JsonObject,
  audio: AudioSpec,
  params: Readonly<Record<string, GraphParamDef>>,
  usedParams: ReadonlySet<string>,
  rawNodes: Readonly<Record<string, JsonValue>>,
  knownNodeIds: ReadonlySet<string>,
  compiledNodes: Readonly<Record<string, CompiledNode>>,
  baseOptions: CompileOptions,
  issues: Issue[],
): void {
  const reportedPaths = new Set<string>();

  // 未使用の int パラメータでも min / max が非整数なら単体境界エラー（W_PARAM_RANGE）を維持する
  for (const p of Object.values(params)) {
    if (usedParams.has(p.name) || p.type !== "int") continue;
    for (const boundVal of [p.min, p.max]) {
      if (boundVal === undefined || Number.isInteger(boundVal)) continue;
      const comboIssues: Issue[] = [];
      parseGraphParams(root.params, { ...(baseOptions.overrides ?? {}), [p.name]: encodeBoundaryNum(boundVal) }, comboIssues);
      for (const iss of comboIssues) {
        if (iss.severity !== "error" || reportedPaths.has(iss.path)) continue;
        reportedPaths.add(iss.path);
        addIssue(
          issues,
          "warning",
          "W_PARAM_RANGE",
          iss.path,
          `params を端の値（${p.name}=${boundVal}）にするとエラーになります: ${iss.message}`,
          "params の min / max を安全な範囲に狭めるか、式で clamp() を使う。",
        );
      }
    }
  }

  const bounded = Object.values(params).filter(
    (p) =>
      usedParams.has(p.name) &&
      (p.type === "number" || p.type === "int") &&
      (p.min !== undefined || p.max !== undefined),
  );
  if (bounded.length === 0) return;

  // $ 参照を含むノード・パラメータ（および同ノード内の依存パラメータ）だけを事前抽出する。
  // $ を一切含まないノードやアニメーション式は params 境界変更で値が不変なため再評価不要。
  const affectedNodes: BoundaryNodeTarget[] = [];
  for (const [nodeId, rawNode] of Object.entries(rawNodes)) {
    if (!isObject(rawNode) || !jsonHasDollar(rawNode)) continue;
    const baseCompiled = compiledNodes[nodeId];
    if (!baseCompiled) continue;
    const def = getNodeDef(baseCompiled.type);
    if (!def) continue;

    const affectedParamSet = new Set<string>();
    const rawEntries = new Map<string, { pPath: string; spec: ParamSpec; rawVal: JsonValue }>();
    for (const [pName, pSpec] of Object.entries(def.params)) {
      // file / enum / string は $param・$var 式を解決しないため境界再検証の対象外（fileOverride との齟齬も防ぐ）
      if (pSpec.kind === "file" || pSpec.kind === "enum" || pSpec.kind === "string") continue;
      let usedKey: string | undefined;
      if (Object.hasOwn(rawNode, pName)) {
        usedKey = pName;
      } else if (pSpec.aliases) {
        for (const a of pSpec.aliases) {
          if (Object.hasOwn(rawNode, a)) {
            usedKey = a;
            break;
          }
        }
      }
      if (usedKey === undefined) continue;
      const rawVal = rawNode[usedKey]!;
      rawEntries.set(pName, { pPath: `nodes.${nodeId}.${usedKey}`, spec: pSpec, rawVal });
      if (jsonHasDollar(rawVal)) {
        affectedParamSet.add(pName);
      }
    }
    if (affectedParamSet.size === 0) continue;

    // 同ノード内の兄弟参照（dependsOn）へ推移的に波及するパラメータも対象に含める
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pName, pv] of Object.entries(baseCompiled.params)) {
        if (affectedParamSet.has(pName)) continue;
        if ((pv.kind === "animated" || pv.kind === "modulated") && pv.dependsOn.some((dep) => affectedParamSet.has(dep))) {
          affectedParamSet.add(pName);
          changed = true;
        }
      }
    }

    const affectedEntries: { pName: string; pPath: string; spec: ParamSpec; rawVal: JsonValue }[] = [];
    let hasAffectedAnimated = false;
    for (const pName of affectedParamSet) {
      const ent = rawEntries.get(pName);
      if (ent) affectedEntries.push({ pName, ...ent });
      const basePv = baseCompiled.params[pName];
      if (basePv?.kind === "animated" || (basePv?.kind === "modulated" && basePv.baseEval !== undefined)) {
        hasAffectedAnimated = true;
      }
    }

    const siblingNumericNames = new Set<string>();
    const animatableNames: string[] = [];
    for (const [pName, pSpec] of Object.entries(def.params)) {
      if (pSpec.kind === "number" || pSpec.kind === "int") siblingNumericNames.add(pName);
      if (pSpec.kind === "number" && pSpec.animatable !== false) animatableNames.push(pName);
    }

    affectedNodes.push({
      nodeId,
      def,
      baseParams: baseCompiled.params,
      paramOrder: baseCompiled.paramOrder,
      siblingNumericNames,
      animatableNames,
      affectedEntries,
      hasAffectedAnimated,
    });
  }

  const hasVars = root.vars !== undefined;
  if (affectedNodes.length === 0 && !hasVars) return;

  const comboOptions: CompileOptions = {
    ...(baseOptions.fileOverride !== undefined ? { fileOverride: baseOptions.fileOverride } : {}),
    ...(baseOptions.durationOverride !== undefined ? { durationOverride: baseOptions.durationOverride } : {}),
    skipParamRangeCheck: true,
    skipVariantCheck: true,
  };

  const comboKey = (ov: Readonly<Record<string, string>>): string =>
    bounded.map((p) => ov[p.name] ?? encodeBoundaryNum(p.value)).join("\0");

  // 基準値（既にエラー 0 件を確認済み）およびテスト済み組み合わせは重複実行しない
  const testedKeys = new Set<string>([comboKey(baseOptions.overrides ?? {})]);

  const tryCombo = (combo: Record<string, string>, desc: string): void => {
    const mergedOverrides = { ...(baseOptions.overrides ?? {}), ...combo };
    const key = comboKey(mergedOverrides);
    if (testedKeys.has(key)) return;
    testedKeys.add(key);

    const comboIssues: Issue[] = [];
    const { params: cParams, numericParams: cNumParams, brokenParams: cBrokenParams } = parseGraphParams(
      root.params,
      mergedOverrides,
      comboIssues,
    );
    const cUsedParams = new Set<string>();
    const cUsedVars = new Set<string>();
    const {
      vars: cVars,
      evalNumericValues: cEvalNums,
      brokenVars: cBrokenVars,
      definedVarNames: cDefVars,
    } = parseVarsSection(root.vars, audio, cParams, cNumParams, cBrokenParams, cUsedParams, comboIssues);

    const cScope: SymbolScope = {
      params: cParams,
      vars: cVars ?? {},
      numericValues: cEvalNums,
      broken: new Set([...cBrokenParams, ...cBrokenVars]),
      knownNames: new Set([...Object.keys(cParams), ...cDefVars]),
      usedParams: cUsedParams,
      usedVars: cUsedVars,
    };

    for (const target of affectedNodes) {
      const nodeParams: Record<string, ResolvedParamValue> = { ...target.baseParams };
      for (const entry of target.affectedEntries) {
        const resolved = resolveParam(
          entry.rawVal,
          entry.spec,
          entry.pName,
          entry.pPath,
          target.nodeId,
          knownNodeIds,
          rawNodes,
          audio,
          cScope,
          target.siblingNumericNames,
          target.animatableNames,
          comboOptions,
          comboIssues,
        );
        if (resolved !== null) {
          nodeParams[entry.pName] = resolved;
        } else if (entry.spec.kind !== "notes" && entry.spec.kind !== "file") {
          nodeParams[entry.pName] = defaultParamValue(entry.spec);
        }
      }
      if (target.hasAffectedAnimated) {
        checkAnimatedRanges(target.nodeId, target.def, nodeParams, target.paramOrder, audio, comboIssues);
      }
    }

    for (const iss of comboIssues) {
      if (iss.severity !== "error") continue;
      if (reportedPaths.has(iss.path)) continue;
      reportedPaths.add(iss.path);
      addIssue(
        issues,
        "warning",
        "W_PARAM_RANGE",
        iss.path,
        `params を端の値（${desc}）にするとエラーになります: ${iss.message}`,
        "params の min / max を安全な範囲に狭めるか、式で clamp() を使う。",
      );
    }
  };

  // 各パラメータの端を 1 つずつテスト
  for (const p of bounded) {
    if (p.min !== undefined) tryCombo({ [p.name]: encodeBoundaryNum(p.min) }, `${p.name}=${p.min}`);
    if (p.max !== undefined) tryCombo({ [p.name]: encodeBoundaryNum(p.max) }, `${p.name}=${p.max}`);
  }

  // 2〜4 個の有界パラメータがあれば端の全組み合わせも検証
  if (bounded.length >= 2 && bounded.length <= 4) {
    const choices = bounded.map((p) => {
      const vals: number[] = [];
      if (p.min !== undefined) vals.push(p.min);
      if (p.max !== undefined && !Object.is(p.max, p.min)) vals.push(p.max);
      return { name: p.name, vals };
    });
    const combos: Record<string, string>[] = [{}];
    for (const ch of choices) {
      const next: Record<string, string>[] = [];
      for (const c of combos) {
        for (const v of ch.vals) {
          next.push({ ...c, [ch.name]: encodeBoundaryNum(v) });
        }
      }
      combos.length = 0;
      combos.push(...next);
    }
    for (const combo of combos) {
      const desc = Object.entries(combo).map(([k, v]) => `${k}=${v}`).join(", ");
      tryCombo(combo, desc);
    }
  }
}

function checkVariantsResolved(
  root: JsonValue,
  variants: Readonly<Record<string, Readonly<Record<string, number | boolean>>>>,
  variantAudio: Readonly<Record<string, VariantAudioOverride>> | undefined,
  baseOptions: CompileOptions,
  issues: Issue[],
): void {
  const skipCodes = new Set<IssueCode>(["W_UNREACHABLE", "W_UNUSED_PARAM", "W_UNUSED_VAR"]);
  const seen = new Set<string>();

  for (const [vName, vOverrides] of Object.entries(variants)) {
    const strOverrides: Record<string, string> = {};
    for (const [k, v] of Object.entries(vOverrides)) {
      strOverrides[k] = String(v);
    }
    const durOv = variantAudio?.[vName]?.duration;
    const res = compileValue(
      root,
      {
        overrides: strOverrides,
        ...(durOv !== undefined ? { durationOverride: durOv } : {}),
        ...(baseOptions.fileOverride !== undefined ? { fileOverride: baseOptions.fileOverride } : {}),
        ...(baseOptions.audioLoader !== undefined ? { audioLoader: baseOptions.audioLoader } : {}),
        ...(baseOptions.partLoader !== undefined ? { partLoader: baseOptions.partLoader } : {}),
        ...(baseOptions.allowPartHashMismatch ? { allowPartHashMismatch: true } : {}),
        ...(baseOptions.motionLoader !== undefined ? { motionLoader: baseOptions.motionLoader } : {}),
        ...(baseOptions.motionAsset !== undefined ? { motionAsset: baseOptions.motionAsset } : {}),
        skipParamRangeCheck: true,
        skipVariantCheck: true,
      },
      [],
    );
    for (const iss of res.issues) {
      if (skipCodes.has(iss.code)) continue;
      if (iss.path.startsWith("variants.")) continue;
      const key = `${vName}|${iss.severity}|${iss.code}|${iss.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      addIssue(
        issues,
        iss.severity,
        iss.code,
        `variants.${vName} -> ${iss.path}`,
        `[variant:${vName}] ${iss.message}`,
        iss.hint,
      );
    }
  }
}

export function getRegisteredNodes(): readonly NodeDef[] {
  return NODE_LIST;
}

export function hasRegisteredNode(type: string): boolean {
  return NODE_MAP.has(type);
}

function validateMotionFileRelPath(relPath: string): string | null {
  if (!relPath.trim()) return "モーションファイルパスが空です。";
  if (relPath.startsWith("/") || relPath.startsWith("\\") || /^[a-zA-Z]:/.test(relPath) || relPath.includes("://")) {
    return `モーションファイルパス "${relPath}" は相対パスで指定してください。`;
  }
  if (relPath.includes("\\") || relPath.includes("\0")) {
    return `モーションファイルパス "${relPath}" に不正な区切り文字が含まれています。`;
  }
  if (!/\.(glb|gltf|motion\.json)$/i.test(relPath)) {
    return `モーションファイル "${relPath}" の拡張子は .glb / .gltf / .motion.json のいずれかにしてください。`;
  }
  return null;
}

function parseMotionSection(
  raw: JsonValue | undefined,
  options: CompileOptions,
  issues: Issue[],
): CompiledMotion | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_STRUCTURE", "motion", '"motion" はオブジェクトで書きます。');
    return undefined;
  }
  for (const k of Object.keys(raw)) {
    if (!MOTION_KEYS.has(k)) {
      const cand = suggest(k, MOTION_KEYS);
      addIssue(issues, "error", "E_UNKNOWN_KEY", `motion.${k}`, `"motion" に未知のキー "${k}" があります。`, cand ? `"${cand}" を使う。` : undefined);
    }
  }
  const fileRaw = raw.file;
  if (typeof fileRaw !== "string") {
    addIssue(issues, "error", "E_TYPE", "motion.file", '"motion.file" は .glb / .gltf / .motion.json の相対パス文字列で書きます。');
    return undefined;
  }
  const pathErr = validateMotionFileRelPath(fileRaw);
  if (pathErr) {
    addIssue(issues, "error", "E_MOTION_FILE", "motion.file", pathErr);
    return undefined;
  }

  let sha256: string | undefined;
  if (Object.hasOwn(raw, "sha256")) {
    if (typeof raw.sha256 !== "string" || !/^[0-9a-fA-F]{8,64}$/.test(raw.sha256.trim())) {
      addIssue(issues, "error", "E_MOTION_HASH", "motion.sha256", '"motion.sha256" は 8〜64 桁の 16 進文字列で書きます。');
    } else {
      sha256 = raw.sha256.trim().toLowerCase();
    }
  }

  const animation = typeof raw.animation === "string" && raw.animation.trim() ? raw.animation.trim() : undefined;
  if (Object.hasOwn(raw, "animation") && typeof raw.animation !== "string") {
    addIssue(issues, "error", "E_TYPE", "motion.animation", '"motion.animation" は文字列で書きます。');
  }

  const spaceRaw = raw.space ?? "world";
  if (spaceRaw !== "world" && spaceRaw !== "local") {
    addIssue(issues, "error", "E_TYPE", "motion.space", '"motion.space" は "world" または "local" を指定します。');
  }
  const space: "world" | "local" = spaceRaw === "local" ? "local" : "world";

  const startSec = raw.startSec ?? 0;
  if (!isFiniteNum(startSec) || startSec < 0 || startSec > 300) {
    addIssue(issues, "error", "E_RANGE", "motion.startSec", '"motion.startSec" は 0〜300 の有限数で書きます。');
  }
  const timeScale = raw.timeScale ?? 1;
  if (!isFiniteNum(timeScale) || timeScale < 0.05 || timeScale > 20) {
    addIssue(issues, "error", "E_RANGE", "motion.timeScale", '"motion.timeScale" は 0.05〜20 の有限数で書きます。');
  }
  const wrapRaw = raw.wrap ?? "clamp";
  if (wrapRaw !== "clamp" && wrapRaw !== "loop") {
    addIssue(issues, "error", "E_TYPE", "motion.wrap", '"motion.wrap" は "clamp" または "loop" を指定します。');
  }
  const wrap: "clamp" | "loop" = wrapRaw === "loop" ? "loop" : "clamp";

  const parseStrList = (val: JsonValue | undefined, path: string): string[] => {
    if (val === undefined) return [];
    if (!Array.isArray(val) || !val.every((x) => typeof x === "string")) {
      addIssue(issues, "error", "E_TYPE", path, `"${path}" は文字列配列で書きます。`);
      return [];
    }
    return val as string[];
  };
  const visible = parseStrList(raw.visible, "motion.visible");
  const conveyBySound = parseStrList(raw.conveyBySound, "motion.conveyBySound");

  let data: ParsedMotionData | undefined = options.motionAsset;
  if (!data && options.motionLoader) {
    const loaded = options.motionLoader(fileRaw, { space, ...(animation ? { animation } : {}) });
    if (!loaded.ok) {
      addIssue(issues, "error", "E_MOTION_FILE", "motion.file", loaded.message, loaded.hint);
    } else {
      data = loaded.data;
    }
  } else if (!data && !options.motionLoader) {
    addIssue(
      issues,
      "error",
      "E_MOTION_FILE",
      "motion.file",
      `外部モーション "${fileRaw}" を読み込むための motionLoader が利用できません。`,
      "CLI またはローカルエディタ経由で実行するか、mod.motion の inlineKeys を使用する。",
    );
  }

  if (data && sha256 && !matchesSha256Prefix(data.sha256, sha256)) {
    addIssue(
      issues,
      "error",
      "E_MOTION_HASH",
      "motion.sha256",
      `モーション "${fileRaw}" の SHA-256 がピン留め値と一致しません（期待: ${sha256}, 実際: ${data.sha256.slice(0, 12)}）。`,
    );
  }

  let track = typeof raw.track === "string" ? raw.track.trim() : "";
  if (Object.hasOwn(raw, "track") && typeof raw.track !== "string") {
    addIssue(issues, "error", "E_TYPE", "motion.track", '"motion.track" は文字列で書きます。');
  }
  if (data) {
    if (!track) track = data.defaultTrack;
    if (!Object.hasOwn(data.tracks, track)) {
      const avail = Object.keys(data.tracks);
      addIssue(
        issues,
        "error",
        "E_MOTION_FILE",
        "motion.track",
        `トラック "${track}" がモーションファイル "${fileRaw}" 内に存在しません。`,
        avail.length > 0 ? `利用可能トラック: ${avail.slice(0, 8).join(", ")}` : undefined,
      );
    }
  }

  return {
    file: fileRaw,
    ...(sha256 ? { sha256 } : {}),
    ...(animation ? { animation } : {}),
    track: track || "root",
    space,
    startSec: isFiniteNum(startSec) ? startSec : 0,
    timeScale: isFiniteNum(timeScale) ? timeScale : 1,
    wrap,
    visible,
    conveyBySound,
    ...(data ? { data } : {}),
  };
}

function parseDirectionSection(
  raw: JsonValue | undefined,
  compiledNodes: Readonly<Record<string, CompiledNode>>,
  outputIdSet: ReadonlySet<string>,
  params: Readonly<Record<string, GraphParamDef>>,
  audio: AudioSpec,
  issues: Issue[],
): CompiledDirection | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) {
    addIssue(issues, "error", "E_STRUCTURE", "direction", '"direction" はオブジェクトで書きます。');
    return undefined;
  }
  for (const k of Object.keys(raw)) {
    if (!DIRECTION_KEYS.has(k)) {
      const cand = suggest(k, DIRECTION_KEYS);
      addIssue(issues, "error", "E_UNKNOWN_KEY", `direction.${k}`, `"direction" に未知のキー "${k}" があります。`, cand ? `"${cand}" を使う。` : undefined);
    }
  }

  const probes: DirectionProbeSpec[] = [];
  if (Object.hasOwn(raw, "probes")) {
    if (!Array.isArray(raw.probes)) {
      addIssue(issues, "error", "E_TYPE", "direction.probes", '"direction.probes" は配列で書きます。');
    } else {
      if (raw.probes.length > 16) {
        addIssue(issues, "error", "E_RANGE", "direction.probes", `direction.probes は最大 16 件です（指定: ${raw.probes.length} 件）。`);
      }
      const seenIds = new Set<string>();
      for (let i = 0; i < Math.min(raw.probes.length, 16); i++) {
        const item = raw.probes[i];
        const pPath = `direction.probes[${i}]`;
        if (!isObject(item)) {
          addIssue(issues, "error", "E_STRUCTURE", pPath, "各プローブはオブジェクトで書きます。");
          continue;
        }
        for (const k of Object.keys(item)) {
          if (!PROBE_KEYS.has(k)) {
            addIssue(issues, "error", "E_UNKNOWN_KEY", `${pPath}.${k}`, `プローブに未知のキー "${k}" があります。`);
          }
        }
        const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
        if (!id || !/^[a-zA-Z0-9_-]{1,48}$/.test(id)) {
          addIssue(issues, "error", "E_NAME", `${pPath}.id`, 'プローブ "id" は英数字・_・- の 1〜48 文字で書きます。');
          continue;
        }
        if (seenIds.has(id)) {
          addIssue(issues, "error", "E_NAME", `${pPath}.id`, `プローブ ID "${id}" が重複しています。`);
          continue;
        }
        seenIds.add(id);

        const intent = typeof item.intent === "string" ? item.intent : "";
        if (!intent.trim()) {
          addIssue(issues, "error", "E_TYPE", `${pPath}.intent`, 'プローブには演出意図 "intent" 文字列が必要です。');
        }

        if (!isObject(item.intervention)) {
          addIssue(issues, "error", "E_STRUCTURE", `${pPath}.intervention`, '"intervention" オブジェクト（mute / bypass / set）が必要です。');
          continue;
        }
        const inv = item.intervention;
        for (const k of Object.keys(inv)) {
          if (!PROBE_INTERVENTION_KEYS.has(k)) {
            addIssue(issues, "error", "E_UNKNOWN_KEY", `${pPath}.intervention.${k}`, `intervention に未知のキー "${k}" があります。`);
          }
        }

        const validateNodeIdList = (listVal: JsonValue | undefined, subPath: string): string[] | undefined => {
          if (listVal === undefined) return undefined;
          if (!Array.isArray(listVal) || !listVal.every((x) => typeof x === "string")) {
            addIssue(issues, "error", "E_TYPE", subPath, `"${subPath}" はノード ID の文字列配列で書きます。`);
            return undefined;
          }
          const out: string[] = [];
          for (const nid of listVal as string[]) {
            if (outputIdSet.has(nid)) {
              addIssue(issues, "error", "E_BAD_REF", subPath, `出力ノード "${nid}" は mute / bypass 介入の対象にできません。`);
            } else if (!Object.hasOwn(compiledNodes, nid)) {
              addIssue(issues, "error", "E_BAD_REF", subPath, `介入対象ノード "${nid}" がグラフに存在しません。`);
            } else {
              out.push(nid);
            }
          }
          return out;
        };

        const mute = validateNodeIdList(inv.mute, `${pPath}.intervention.mute`);
        const bypass = validateNodeIdList(inv.bypass, `${pPath}.intervention.bypass`);

        let setMap: Record<string, number | boolean> | undefined;
        if (Object.hasOwn(inv, "set")) {
          if (!isObject(inv.set)) {
            addIssue(issues, "error", "E_TYPE", `${pPath}.intervention.set`, '"set" はパラメータ上書きオブジェクトで書きます。');
          } else {
            setMap = {};
            for (const [pk, pv] of Object.entries(inv.set)) {
              const pDef = params[pk];
              if (!pDef) {
                addIssue(issues, "error", "E_BAD_REF", `${pPath}.intervention.set.${pk}`, `パラメータ "${pk}" はグラフの params に存在しません。`);
              } else if (pDef.type === "bool" && typeof pv !== "boolean") {
                addIssue(issues, "error", "E_TYPE", `${pPath}.intervention.set.${pk}`, `"${pk}" は真偽値で指定します。`);
              } else if (pDef.type !== "bool" && (!isFiniteNum(pv) || (pDef.type === "int" && !Number.isInteger(pv)))) {
                addIssue(issues, "error", "E_TYPE", `${pPath}.intervention.set.${pk}`, `"${pk}" の型が一致しません。`);
              } else {
                setMap[pk] = pv as number | boolean;
              }
            }
          }
        }

        if ((!mute || mute.length === 0) && (!bypass || bypass.length === 0) && (!setMap || Object.keys(setMap).length === 0)) {
          addIssue(issues, "error", "E_STRUCTURE", `${pPath}.intervention`, "mute / bypass / set のいずれか 1 つ以上を指定してください。");
          continue;
        }

        let windowSpec: { startMs: number; endMs: number } | undefined;
        if (Object.hasOwn(item, "window")) {
          if (!isObject(item.window) || !isFiniteNum(item.window.startMs) || !isFiniteNum(item.window.endMs)) {
            addIssue(issues, "error", "E_TYPE", `${pPath}.window`, '"window" は { startMs, endMs } 数値で書きます。');
          } else if (item.window.startMs < 0 || item.window.endMs <= item.window.startMs || item.window.startMs > audio.duration * 1000) {
            addIssue(issues, "error", "E_RANGE", `${pPath}.window`, `"window" の時間範囲が不正です（0 <= startMs < endMs）。`);
          } else {
            windowSpec = { startMs: item.window.startMs, endMs: item.window.endMs };
          }
        }

        let inspect: ProbeInspectMetric[] | undefined;
        if (Object.hasOwn(item, "inspect")) {
          if (!Array.isArray(item.inspect) || !item.inspect.every((x) => typeof x === "string" && PROBE_INSPECT_VALUES.has(x as ProbeInspectMetric))) {
            addIssue(issues, "error", "E_TYPE", `${pPath}.inspect`, `inspect は ${[...PROBE_INSPECT_VALUES].join(" | ")} の配列で書きます。`);
          } else {
            inspect = item.inspect as ProbeInspectMetric[];
          }
        }

        let minSurvival: number | undefined;
        if (Object.hasOwn(item, "minSurvival")) {
          if (!isFiniteNum(item.minSurvival) || item.minSurvival < 0 || item.minSurvival > 100) {
            addIssue(issues, "error", "E_RANGE", `${pPath}.minSurvival`, '"minSurvival" は 0〜100 の数値で書きます。');
          } else {
            minSurvival = item.minSurvival;
          }
        }

        probes.push({
          id,
          intent,
          intervention: {
            ...(mute ? { mute } : {}),
            ...(bypass ? { bypass } : {}),
            ...(setMap ? { set: setMap } : {}),
          },
          ...(windowSpec ? { window: windowSpec } : {}),
          ...(inspect ? { inspect } : {}),
          ...(minSurvival !== undefined ? { minSurvival } : {}),
        });
      }
    }
  }

  const orthogonality: string[] = [];
  if (Object.hasOwn(raw, "orthogonality")) {
    if (!Array.isArray(raw.orthogonality) || !raw.orthogonality.every((x) => typeof x === "string")) {
      addIssue(issues, "error", "E_TYPE", "direction.orthogonality", '"direction.orthogonality" は params 名の文字列配列で書きます。');
    } else {
      if (raw.orthogonality.length > 12) {
        addIssue(issues, "error", "E_RANGE", "direction.orthogonality", "direction.orthogonality は最大 12 個です。");
      }
      for (const pn of (raw.orthogonality as string[]).slice(0, 12)) {
        if (!Object.hasOwn(params, pn)) {
          addIssue(issues, "error", "E_BAD_REF", "direction.orthogonality", `直交性検査の対象パラメータ "${pn}" が params に存在しません。`);
        } else if (!orthogonality.includes(pn)) {
          orthogonality.push(pn);
        }
      }
    }
  }

  const protect: string[] = [];
  if (Object.hasOwn(raw, "protect")) {
    if (!Array.isArray(raw.protect) || !raw.protect.every((x) => typeof x === "string")) {
      addIssue(issues, "error", "E_TYPE", "direction.protect", '"direction.protect" は文字列配列で書きます。');
    } else {
      protect.push(...(raw.protect as string[]));
    }
  }

  return { probes, orthogonality, protect };
}
