// ノード定義の型とヘルパー（SPEC 7 章）。
// 検証・nodes コマンド・docs/NODES.md・GUI インスペクタはすべてこの定義から生成する（設計の柱 4）。

import type { ParamStream, StereoBuffer } from "../dsp/buffer";
import type { CurveMode, DecodedAudio, JsonValue, ResolvedNoteEvent } from "../graph/types";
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
  doc: string;
}

export interface BoolParamSpec {
  kind: "bool";
  default: boolean;
  doc: string;
}

export interface EnumParamSpec<T extends string = string> {
  kind: "enum";
  values: readonly T[];
  default: T;
  doc: string;
}

export interface NotesParamSpec {
  kind: "notes";
  minCount?: number;
  maxCount?: number;
  doc: string;
}

export interface FileParamSpec {
  kind: "file";
  doc: string;
}

export interface StringParamSpec {
  kind: "string";
  default: string;
  placeholder?: string;
  validate?: (value: string) => string | null;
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
  for (const [key, spec] of Object.entries(def.params)) {
    if (!IDENT_RE.test(key) || RESERVED_KEYS.has(key)) {
      throw new Error(`NodeDef "${def.type}": 不正なパラメータ名 "${key}"`);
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
