// グラフ・検証・コンパイル結果の型定義。

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export type Severity = "error" | "warning";

export type IssueCode =
  | "E_PARSE"
  | "E_STRUCTURE"
  | "E_VERSION"
  | "E_AUDIO"
  | "E_NAME"
  | "E_UNKNOWN_TYPE"
  | "E_UNKNOWN_KEY"
  | "E_MISSING_INPUT"
  | "E_MISSING_PARAM"
  | "E_BAD_REF"
  | "E_CYCLE"
  | "E_TYPE"
  | "E_RANGE"
  | "E_ANIM"
  | "E_EXPR"
  | "E_NOTES"
  | "E_AUDIO_FILE"
  | "E_OUTPUT"
  | "W_RANGE"
  | "W_PARAM_RANGE"
  | "W_UNREACHABLE"
  | "W_UNUSED_PARAM"
  | "W_UNUSED_VAR";

export interface Issue {
  severity: Severity;
  code: IssueCode;
  path: string;
  message: string;
  hint?: string;
}

export interface AudioSpec {
  duration: number;
  sampleRate: number;
  channels: 1 | 2;
  loop: boolean;
  /** 1 周期分のサンプル数（Math.max(1, Math.round(duration * sampleRate))）。 */
  numSamples: number;
}

export type GraphParamType = "number" | "int" | "bool";

export interface GraphParamDef {
  name: string;
  type: GraphParamType;
  value: number | boolean;
  min?: number;
  max?: number;
  unit?: string;
  label?: string;
}

export type EaseName =
  | "linear"
  | "inQuad"
  | "outQuad"
  | "inOutQuad"
  | "inCubic"
  | "outCubic"
  | "inOutCubic"
  | "inExpo"
  | "outExpo"
  | "inBack"
  | "outBack"
  | "outElastic"
  | "outBounce"
  | "step";

export type CurveMode = "linear" | "exp";

export interface ResolvedNoteEvent {
  at: number;
  freq: number;
  dur: number;
  gain: number;
  release?: number;
  pan?: number;
  /** seq.trigger 用：使用する入力スロット（1〜4）。省略時はノードの poolMode に従う。 */
  src?: number;
  /** seq.trigger 用：true でこのイベントだけ逆再生する。 */
  reverse?: boolean;
}

export interface DecodedAudio {
  readonly sampleRate: number;
  readonly channels: number;
  readonly length: number;
  readonly duration: number;
  readonly left: Float64Array;
  readonly right: Float64Array;
}

export type AudioFileLoadResult =
  | { readonly ok: true; readonly audio: DecodedAudio }
  | { readonly ok: false; readonly message: string; readonly hint?: string };

export type AudioFileLoader = (relPath: string) => AudioFileLoadResult;

/** 1 本のパラメータ変調ルート（ソース波形/包絡・量・極性・カーブ・Aux 乗算）。 */
export interface ModRoute {
  readonly sourceNode: string;
  readonly sourceMode: "wave" | "env";
  readonly amount: number;
  readonly curve: CurveMode;
  /** true = ソース値をそのまま使用（双極）、false = 0..1 へ正規化（単極）。 */
  readonly bipolar: boolean;
  /** 変調カーブ曲率（1 = 線形、>1 で鋭く、<1 で滑らか）。 */
  readonly shape: number;
  /** 任意の Aux 乗算ソースノード（変調量を別のエンベロープ／LFO で開閉する）。 */
  readonly auxNode?: string;
  readonly auxMode: "wave" | "env";
  readonly attack: number;
  readonly release: number;
  readonly gain: number;
}

/** 他ノードの出力（波形または音量包絡線）で任意パラメータを動的変調するバインディング（複数ルート合算・動的 base 対応）。 */
export interface ModParamBinding {
  readonly kind: "modulated";
  readonly base: number;
  readonly baseEval?: (s: number, t: number, siblings: Readonly<Record<string, number>>) => number;
  readonly dependsOn: readonly string[];
  readonly routes: readonly ModRoute[];
  readonly clampMin: number;
  readonly clampMax: number;
}

/** 制御レート（B=32 サンプルごと）で評価する数値パラメータ。 */
export type ResolvedNumberParam =
  | { kind: "const"; value: number }
  | { kind: "animated"; evaluate: (s: number, t: number, siblings: Readonly<Record<string, number>>) => number; dependsOn: readonly string[] }
  | ModParamBinding;

export type ResolvedParamValue =
  | ResolvedNumberParam
  | { kind: "int"; value: number }
  | { kind: "bool"; value: boolean }
  | { kind: "enum"; value: string }
  | { kind: "notes"; value: readonly ResolvedNoteEvent[] }
  | { kind: "file"; value: string }
  | { kind: "string"; value: string };

export interface CompiledNode {
  id: string;
  type: string;
  comment?: string;
  /** true のとき処理をバイパスする（入力ありノードは主入力を素通し、音源ノードは無音）。 */
  disabled?: boolean;
  inputs: Readonly<Record<string, string>>;
  /** パラメータ変調（{ "mod": "<nodeId>" }）で依存している上流ノード ID 一覧。 */
  modDeps: readonly string[];
  params: Readonly<Record<string, ResolvedParamValue>>;
  /** 時間式・同ノードパラメータ参照の評価順（依存先が先）。 */
  paramOrder: readonly string[];
}

export interface VariantAudioOverride {
  readonly duration?: number;
}

export interface CompiledGraph {
  version: 1;
  description?: string;
  audio: AudioSpec;
  params: Readonly<Record<string, GraphParamDef>>;
  /** グラフ内計算変数（vars セクションの評価結果）。 */
  vars?: Readonly<Record<string, number>>;
  /** グラフ内に定義された名前付きバリエーション（材質・規模違い）。 */
  variants?: Readonly<Record<string, Readonly<Record<string, number | boolean>>>>;
  /** バリアントごとの audio 上書き（duration 等）。 */
  variantAudio?: Readonly<Record<string, VariantAudioOverride>>;
  nodes: Readonly<Record<string, CompiledNode>>;
  /** トポロジカル順の実行対象ノード ID（出力ノード自身は除く）。 */
  order: readonly string[];
  /** 出力ノード一覧。 */
  outputs: readonly CompiledNode[];
  /** 出力ノードが参照する最終ノード ID。 */
  outputSource: string;
}

export interface CompileResult {
  graph?: CompiledGraph;
  issues: Issue[];
}

export const IDENT_RE = /^[a-z][a-zA-Z0-9_]*$/;
export const CONTROL_BLOCK_SIZE = 32;
