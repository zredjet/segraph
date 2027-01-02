// ノード定義の型とヘルパー（SPEC 7 章）。
// 検証・nodes コマンド・docs/NODES.md・GUI インスペクタはすべてこの定義から生成する（設計の柱 4）。

import type { ParamStream, StereoBuffer } from "../dsp/buffer";
import type { CompiledMotion, CurveMode, DecodedAudio, JsonValue, ResolvedNoteEvent } from "../graph/types";
import { IDENT_RE } from "../graph/types";

export interface InputSpec {
  doc: string;
  optional?: boolean;
}

export interface NumberParamSpec {
  kind: "number";
  default: number;
  min?: number;
  max?: number;
  hardMin?: number;
  hardMax?: number;
  unit?: string;
  curve?: CurveMode;
  animatable?: boolean;
  aliases?: readonly string[];
  doc: string;
}

export interface IntParamSpec {
  kind: "int";
  default: number;
  min?: number;
  max?: number;
  hardMin?: number;
  hardMax?: number;
  unit?: string;
  aliases?: readonly string[];
  doc: string;
}

export interface BoolParamSpec {
  kind: "bool";
  default: boolean;
  aliases?: readonly string[];
  doc: string;
}

export interface EnumParamSpec<T extends string = string> {
  kind: "enum";
  values: readonly T[];
  default: T;
  aliases?: readonly string[];
  doc: string;
}

export interface NotesParamSpec {
  kind: "notes";
  minCount?: number;
  maxCount?: number;
  aliases?: readonly string[];
  doc: string;
}

export interface FileParamSpec {
  kind: "file";
  aliases?: readonly string[];
  doc: string;
}

export interface StringParamSpec {
  kind: "string";
  default: string;
  placeholder?: string;
  validate?: (value: string) => string | null;
  aliases?: readonly string[];
  doc: string;
}

export type ParamSpec =
  | NumberParamSpec
  | IntParamSpec
  | BoolParamSpec
  | EnumParamSpec
  | NotesParamSpec
  | FileParamSpec
  | StringParamSpec;

export const p = {
  number(opts: Omit<NumberParamSpec, "kind">): NumberParamSpec {
    return { kind: "number", ...opts };
  },
  int(opts: Omit<IntParamSpec, "kind">): IntParamSpec {
    return { kind: "int", ...opts };
  },
  bool(opts: Omit<BoolParamSpec, "kind">): BoolParamSpec {
    return { kind: "bool", ...opts };
  },
  enum<const T extends string>(opts: Omit<EnumParamSpec<T>, "kind">): EnumParamSpec<T> {
    return { kind: "enum", ...opts };
  },
  notes(opts: Omit<NotesParamSpec, "kind">): NotesParamSpec {
    return { kind: "notes", ...opts };
  },
  file(opts: Omit<FileParamSpec, "kind">): FileParamSpec {
    return { kind: "file", ...opts };
  },
  string(opts: Omit<StringParamSpec, "kind">): StringParamSpec {
    return { kind: "string", ...opts };
  },
};

export interface ProcessContext {
  readonly sampleRate: number;
  readonly duration: number;
  /** 1 周期分のサンプル数。 */
  readonly numSamples: number;
  /** プリロールを含む総サンプル数（loop: true なら numSamples * 3）。 */
  readonly totalSamples: number;
  readonly loop: boolean;
  readonly controlBlockSize: number;
  readonly inputs: Readonly<Record<string, StereoBuffer | null>>;
  number(name: string): ParamStream;
  int(name: string): number;
  bool(name: string): boolean;
  enum(name: string): string;
  string(name: string): string;
  notes(name: string): readonly ResolvedNoteEvent[];
  file(name: string): string;
  audioAsset(name: string): DecodedAudio | null;
  /** トップレベル motion セクションの解決済みデータ（未設定時は null）。 */
  motion(): CompiledMotion | null;
}

export interface NodeDef {
  readonly type: string;
  readonly summary: string;
  readonly inputs: Readonly<Record<string, InputSpec>>;
  readonly params: Readonly<Record<string, ParamSpec>>;
  readonly output?: true;
  readonly example?: Readonly<Record<string, JsonValue>>;
  readonly process?: (ctx: ProcessContext) => StereoBuffer;
}

const RESERVED_KEYS = new Set(["type", "comment", "s", "t", "duration", "sampleRate", "loop"]);

export function defineNode(def: NodeDef): NodeDef {
  if (!/^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/.test(def.type)) {
    throw new Error(`NodeDef: 不正な type "${def.type}"`);
  }
  if (!def.output && !def.process) {
    throw new Error(`NodeDef "${def.type}": process または output: true が必要です`);
  }
  if (!def.output && !def.example) {
    throw new Error(`NodeDef "${def.type}": example が必要です`);
  }
  for (const key of Object.keys(def.inputs)) {
    if (!IDENT_RE.test(key) || RESERVED_KEYS.has(key)) {
      throw new Error(`NodeDef "${def.type}": 不正な入力名 "${key}"`);
    }
    if (Object.hasOwn(def.params, key)) {
      throw new Error(`NodeDef "${def.type}": 入力とパラメータで名前 "${key}" が重複しています`);
    }
  }
  const seenAliases = new Set<string>();
  for (const [key, spec] of Object.entries(def.params)) {
    if (!IDENT_RE.test(key) || RESERVED_KEYS.has(key)) {
      throw new Error(`NodeDef "${def.type}": 不正なパラメータ名 "${key}"`);
    }
    if (spec.aliases) {
      for (const alias of spec.aliases) {
        if (!IDENT_RE.test(alias) || RESERVED_KEYS.has(alias)) {
          throw new Error(`NodeDef "${def.type}.${key}": 不正な別名 "${alias}"`);
        }
        if (Object.hasOwn(def.inputs, alias) || Object.hasOwn(def.params, alias) || seenAliases.has(alias)) {
          throw new Error(`NodeDef "${def.type}.${key}": 別名 "${alias}" が他の入力・パラメータ・別名と重複しています`);
        }
        seenAliases.add(alias);
      }
    }
    if (spec.kind === "number" || spec.kind === "int") {
      if (spec.hardMin !== undefined && spec.default < spec.hardMin) {
        throw new Error(`NodeDef "${def.type}.${key}": 既定値が hardMin 未満です`);
      }
      if (spec.hardMax !== undefined && spec.default > spec.hardMax) {
        throw new Error(`NodeDef "${def.type}.${key}": 既定値が hardMax 超過です`);
      }
    }
    if (spec.kind === "enum" && !spec.values.includes(spec.default)) {
      throw new Error(`NodeDef "${def.type}.${key}": 既定値が enum 選択肢に含まれません`);
    }
  }
  return def;
}

/** パラメータの別名（aliases）を含むキー名から正規パラメータ名へ解決する。 */
export function resolveCanonicalParamName(def: NodeDef, key: string): string | undefined {
  if (Object.hasOwn(def.params, key)) return key;
  for (const [pName, spec] of Object.entries(def.params)) {
    if (spec.aliases?.includes(key)) return pName;
  }
  return undefined;
}

/** raw ノードオブジェクトから正規キー優先でパラメータ生値（別名含む）を読み出す。 */
export function getRawNodeParamValue(
  raw: Readonly<Record<string, JsonValue>>,
  pName: string,
  spec: ParamSpec,
): JsonValue | undefined {
  if (Object.hasOwn(raw, pName)) return raw[pName];
  if (spec.aliases) {
    for (const alias of spec.aliases) {
      if (Object.hasOwn(raw, alias)) return raw[alias];
    }
  }
  return undefined;
}
