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
  | "E_PART_FILE"
  | "E_PART_HASH"
  | "E_MOTION_FILE"
  | "E_MOTION_HASH"
  | "E_OUTPUT"
  | "W_RANGE"
  | "W_PARAM_RANGE"
  | "W_UNREACHABLE"
  | "W_UNUSED_PARAM"
  | "W_UNUSED_VAR"
  | "W_CONTRACT"
  | "W_FAMILY_COLLISION";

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

export type PartFileLoadResult =
  | { readonly ok: true; readonly text: string; readonly resolvedKey?: string }
  | { readonly ok: false; readonly message: string; readonly hint?: string };

export type PartFileLoader = (relPath: string) => PartFileLoadResult;

/** モーション軌跡の 1 キーフレーム（ワールド／ローカル座標・任意クォータニオン）。 */
export interface MotionKeyframe {
  readonly timeSec: number;
  readonly pos: readonly [number, number, number];
  readonly rot?: readonly [number, number, number, number];
}

/** 1 トラック分の解決済みモーションデータ（JSON シリアライズ可能・Node/Worker 共通）。 */
export interface MotionTrackData {
  readonly name: string;
  readonly durationSec: number;
  readonly interpolation: "STEP" | "LINEAR" | "CUBICSPLINE";
  readonly keys: readonly MotionKeyframe[];
  /** CUBICSPLINE 時の入出タンジェント（存在時のみ）。 */
  readonly inTangents?: readonly (readonly [number, number, number])[];
  readonly outTangents?: readonly (readonly [number, number, number])[];
}

/** パース済みモーションアセット全体。 */
export interface ParsedMotionData {
  readonly source: string;
  readonly sha256: string;
  readonly tracks: Readonly<Record<string, MotionTrackData>>;
  readonly defaultTrack: string;
  readonly dependencies?: readonly { readonly path: string; readonly sha256: string }[];
}

export type MotionFileLoadResult =
  | { readonly ok: true; readonly data: ParsedMotionData }
  | { readonly ok: false; readonly message: string; readonly hint?: string };

export type MotionFileLoader = (relPath: string, options?: { readonly space?: "world" | "local"; readonly animation?: string }) => MotionFileLoadResult;

/** トップレベル motion セクションのコンパイル済み仕様（Wave 26）。 */
export interface CompiledMotion {
  readonly file: string;
  readonly sha256?: string;
  readonly animation?: string;
  readonly track: string;
  readonly space: "world" | "local";
  readonly startSec: number;
  readonly timeScale: number;
  readonly wrap: "clamp" | "loop";
  readonly visible: readonly string[];
  readonly conveyBySound: readonly string[];
  readonly data?: ParsedMotionData;
}

export type ProbeInspectMetric = "onset" | "bandContrast" | "decay" | "lufs" | "centroid" | "lowEnergy";

/** direction.probes[] の 1 件（反実仮想プローブ定義）。 */
export interface DirectionProbeSpec {
  readonly id: string;
  readonly intent: string;
  readonly intervention: {
    readonly mute?: readonly string[];
    readonly bypass?: readonly string[];
    readonly set?: Readonly<Record<string, number | boolean>>;
  };
  readonly window?: { readonly startMs: number; readonly endMs: number };
  readonly inspect?: readonly ProbeInspectMetric[];
  readonly minSurvival?: number;
}

/** トップレベル direction セクションのコンパイル済み仕様（Wave 26）。 */
export interface CompiledDirection {
  readonly probes: readonly DirectionProbeSpec[];
  readonly orthogonality: readonly string[];
  readonly protect: readonly string[];
}

export type AcousticBandName = "sub" | "bass" | "lowMid" | "mid" | "presence" | "air";

/** 共有部品（parts）が保証すべき音響インターフェース契約（Wave 25）。 */
export interface PartContractSpec {
  /** 許容ピーク範囲 [minDb, maxDb]（dBFS）。 */
  readonly peakDb?: readonly [number, number];
  /** 許容 RMS 範囲 [minDb, maxDb]（dBFS）。 */
  readonly rmsDb?: readonly [number, number];
  /** 許容する最大先頭無音（ms）。 */
  readonly maxLeadingSilenceMs?: number;
  /** 許容する最大発音時間（ms）。 */
  readonly maxDurationMs?: number;
  /** 主エネルギー帯域（dominantBand）として期待する帯域群。 */
  readonly dominantBands?: readonly AcousticBandName[];
  /** 許容する最大 DC オフセット絶対値。 */
  readonly maxDcOffset?: number;
  /** 許容する最大モノラル低下量（dB）。 */
  readonly maxMonoLossDb?: number;
}

/** 展開された part.<name> サイトと音響契約・外部参照の追跡情報。 */
export interface PartSiteInfo {
  readonly siteId: string;
  readonly partName: string;
  readonly contract?: PartContractSpec;
  readonly from?: string;
  readonly sourcePart?: string;
  readonly sha256?: string;
  /** part サイト自体が disabled: true で無効化されているか。 */
  readonly disabled?: boolean;
  /** part サイト単位で monitorOnly: true が指定されている場合の境界バイパス情報。 */
  readonly monitorOnly?: boolean;
  /** monitorOnly バイパス時に素通しする外部主入力ノード ID（音源部品なら空文字 "" = 無音）。 */
  readonly bypassSource?: string;
}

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
  /** true のとき試聴・Audio Sheet（monitor モード）のみ有効で、書き出し（export モード）時は自動バイパスされる下流ソフトプルーフ層。 */
  monitorOnly?: boolean;
  /** part.<name> サイト単位の monitorOnly バイパス時に素通しする上流ノード ID（"" なら無音）。 */
  bypassSource?: string;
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
  /** 展開された部品サイトと音響契約・外部参照のメタ情報。 */
  partSites?: readonly PartSiteInfo[];
  /** トップレベル motion セクションと解決済み軌跡データ（Wave 26）。 */
  motion?: CompiledMotion;
  /** トップレベル direction セクション（反実仮想プローブ・直交性宣言、Wave 26）。 */
  direction?: CompiledDirection;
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
