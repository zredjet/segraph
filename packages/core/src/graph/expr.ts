// 数値・音程・音量式のパーサと評価器（SPEC 3.4）。
// 汎用数学関数に加え、音響関数 semi / cents / midi / note / db / ms を備える。

import { suggest } from "./suggest";

export interface ExprEvalEnv {
  params: Readonly<Record<string, number>>;
  duration: number;
  sampleRate: number;
  s?: number;
  t?: number;
  siblings?: Readonly<Record<string, number>>;
}

export interface CompiledExpr {
  source: string;
  usesTime: boolean;
  paramRefs: ReadonlySet<string>;
  siblingRefs: ReadonlySet<string>;
  evaluate: (env: ExprEvalEnv) => number;
}

export interface ExprError {
  message: string;
  hint?: string;
}

export type ExprParseResult =
  | { ok: true; expr: CompiledExpr }
  | { ok: false; error: ExprError };

type Token =
  | { kind: "num"; value: number; pos: number }
  | { kind: "str"; value: string; pos: number }
  | { kind: "param"; name: string; pos: number }
  | { kind: "ident"; name: string; pos: number }
  | { kind: "op"; op: "+" | "-" | "*" | "/"; pos: number }
  | { kind: "lparen"; pos: number }
  | { kind: "rparen"; pos: number }
  | { kind: "comma"; pos: number }
  | { kind: "eof"; pos: number };

const NOTE_OFFSETS: Readonly<Record<string, number>> = {
  c: 0,
  d: 2,
  e: 4,
  f: 5,
  g: 7,
  a: 9,
  b: 11,
};

/** 音名文字列（例: "A4", "F#5", "Bb3"）を Hz（A4=440Hz、平均律）に変換する。 */
export function parseNoteNameToHz(raw: string): number | null {
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(raw.trim());
  if (!m) return null;
  const letter = m[1]!.toLowerCase();
  const accidental = m[2]!;
  const octave = Number(m[3]!);
  if (octave < 0 || octave > 9) return null;
  let semi = NOTE_OFFSETS[letter]!;
  if (accidental === "#") semi += 1;
  else if (accidental === "b") semi -= 1;
  const midi = (octave + 1) * 12 + semi;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** 決定的ハッシュ（floor(x) から [0, 1)）。 */
function hashFloat(x: number): number {
  let h = (Math.floor(x) | 0) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

interface FnSpec {
  minArgs: number;
  maxArgs: number;
  call: (args: number[]) => number;
}

const FUNCTIONS: Readonly<Record<string, FnSpec>> = {
  min: { minArgs: 2, maxArgs: Infinity, call: (a) => Math.min(...a) },
  max: { minArgs: 2, maxArgs: Infinity, call: (a) => Math.max(...a) },
  clamp: { minArgs: 3, maxArgs: 3, call: ([x, lo, hi]) => Math.min(Math.max(x!, lo!), hi!) },
  mix: { minArgs: 3, maxArgs: 3, call: ([a, b, r]) => a! + (b! - a!) * r! },
  remap: { minArgs: 5, maxArgs: 5, call: ([x, a0, a1, b0, b1]) => b0! + ((x! - a0!) / (a1! - a0!)) * (b1! - b0!) },
  abs: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.abs(x!) },
  sign: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.sign(x!) },
  floor: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.floor(x!) },
  ceil: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.ceil(x!) },
  round: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.floor(x! + 0.5) },
  fract: { minArgs: 1, maxArgs: 1, call: ([x]) => x! - Math.floor(x!) },
  mod: { minArgs: 2, maxArgs: 2, call: ([x, y]) => x! - y! * Math.floor(x! / y!) },
  pingpong: {
    minArgs: 1,
    maxArgs: 1,
    call: ([x]) => {
      const m = x! - 2 * Math.floor(x! / 2);
      return m <= 1 ? m : 2 - m;
    },
  },
  sqrt: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.sqrt(x!) },
  pow: { minArgs: 2, maxArgs: 2, call: ([x, e]) => Math.pow(x!, e!) },
  exp: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.exp(x!) },
  log: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.log(x!) },
  sin: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.sin(x!) },
  cos: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.cos(x!) },
  step: { minArgs: 2, maxArgs: 2, call: ([edge, x]) => (x! >= edge! ? 1 : 0) },
  smoothstep: {
    minArgs: 3,
    maxArgs: 3,
    call: ([e0, e1, x]) => {
      const u = Math.min(Math.max((x! - e0!) / (e1! - e0!), 0), 1);
      return u * u * (3 - 2 * u);
    },
  },
  hash: { minArgs: 1, maxArgs: 1, call: ([x]) => hashFloat(x!) },
  // 音響専用関数（SPEC 3.4）
  semi: { minArgs: 2, maxArgs: 2, call: ([freq, st]) => freq! * Math.pow(2, st! / 12) },
  cents: { minArgs: 2, maxArgs: 2, call: ([freq, c]) => freq! * Math.pow(2, c! / 1200) },
  midi: { minArgs: 1, maxArgs: 1, call: ([n]) => 440 * Math.pow(2, (n! - 69) / 12) },
  db: { minArgs: 1, maxArgs: 1, call: ([x]) => Math.pow(10, x! / 20) },
  ms: { minArgs: 1, maxArgs: 1, call: ([x]) => x! / 1000 },
};

export const EXPR_FUNCTION_NAMES: readonly string[] = [...Object.keys(FUNCTIONS), "note"];

const CONSTANTS: Readonly<Record<string, number>> = {
  PI: Math.PI,
  TAU: Math.PI * 2,
};

class SyntaxFail extends Error {
  constructor(
    readonly err: ExprError,
  ) {
    super(err.message);
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ kind: "op", op: ch, pos: i });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", pos: i++ });
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", pos: i++ });
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", pos: i++ });
      continue;
    }
    if (ch === "^") {
      throw new SyntaxFail({
        message: `式 "${source}" の ${i + 1} 文字目で演算子 "^" は使えません。`,
        hint: "べき乗には pow(x, y) を使う。",
      });
    }
    if (ch === "%") {
      throw new SyntaxFail({
        message: `式 "${source}" の ${i + 1} 文字目で演算子 "%" は使えません。`,
        hint: "剰余には mod(x, y) を使う。",
      });
    }
    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      i++;
      let val = "";
      while (i < source.length && source[i] !== quote) {
        val += source[i]!;
        i++;
      }
      if (i >= source.length) {
        throw new SyntaxFail({
          message: `式 "${source}" の ${start + 1} 文字目の文字列リテラルが閉じていません。`,
          hint: `閉じる ${quote} を追加する。`,
        });
      }
      i++;
      tokens.push({ kind: "str", value: val, pos: start });
      continue;
    }
    if (ch === "$") {
      const start = i;
      i++;
      const nameStart = i;
      while (i < source.length && /[a-zA-Z0-9_]/.test(source[i]!)) i++;
      const name = source.slice(nameStart, i);
      if (name.length === 0) {
        throw new SyntaxFail({
          message: `式 "${source}" の ${start + 1} 文字目で "$" の後ろにパラメータ名がありません。`,
          hint: "$pitch のように params の名前を続ける。",
        });
      }
      tokens.push({ kind: "param", name, pos: start });
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < source.length && source[i + 1]! >= "0" && source[i + 1]! <= "9")) {
      const start = i;
      const slice = source.slice(i);
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(slice);
      if (!m) {
        throw new SyntaxFail({ message: `式 "${source}" の ${start + 1} 文字目の数値が不正です。` });
      }
      i += m[0].length;
      tokens.push({ kind: "num", value: Number(m[0]), pos: start });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < source.length && /[a-zA-Z0-9_]/.test(source[i]!)) i++;
      tokens.push({ kind: "ident", name: source.slice(start, i), pos: start });
      continue;
    }
    throw new SyntaxFail({
      message: `式 "${source}" の ${i + 1} 文字目に解釈できない文字 "${ch}" があります。`,
    });
  }
  tokens.push({ kind: "eof", pos: source.length });
  return tokens;
}

export interface ExprParseOptions {
  allowTime: boolean;
  allowedSiblings?: ReadonlySet<string>;
  knownParams?: ReadonlySet<string>;
}

type EvalFn = (env: ExprEvalEnv) => number;

interface CachedExprEntry {
  readonly source: string;
  readonly usesTime: boolean;
  readonly paramRefs: readonly string[];
  readonly siblingRefs: readonly string[];
  readonly evaluate: EvalFn;
}

const EXPR_CACHE_LIMIT = 4096;
const EXPR_CACHE = new Map<string, CachedExprEntry>();

function exprCacheKey(source: string, options: ExprParseOptions): string {
  if (!options.allowTime) return `0:${source}`;
  if (!options.allowedSiblings || options.allowedSiblings.size === 0) return `1:${source}`;
  return `2:${JSON.stringify([[...options.allowedSiblings].sort(), source])}`;
}

function materializeCachedExpr(entry: CachedExprEntry): CompiledExpr {
  return Object.freeze({
    source: entry.source,
    usesTime: entry.usesTime,
    paramRefs: new Set(entry.paramRefs),
    siblingRefs: new Set(entry.siblingRefs),
    evaluate: entry.evaluate,
  });
}

export function parseExpr(source: string, options: ExprParseOptions): ExprParseResult {
  const cacheKey = exprCacheKey(source, options);
  const cached = EXPR_CACHE.get(cacheKey);
  if (cached) return { ok: true, expr: materializeCachedExpr(cached) };

  try {
    const tokens = tokenize(source);
    let pos = 0;
    let usesTime = false;
    const paramRefs = new Set<string>();
    const siblingRefs = new Set<string>();

    const peek = (): Token => tokens[pos]!;
    const next = (): Token => tokens[pos++]!;

    const parseAddSub = (): EvalFn => {
      let left = parseMulDiv();
      for (;;) {
        const tok = peek();
        if (tok.kind === "op" && (tok.op === "+" || tok.op === "-")) {
          next();
          const right = parseMulDiv();
          const prev = left;
          left = tok.op === "+" ? (env) => prev(env) + right(env) : (env) => prev(env) - right(env);
        } else {
          return left;
        }
      }
    };

    const parseMulDiv = (): EvalFn => {
      let left = parseUnary();
      for (;;) {
        const tok = peek();
        if (tok.kind === "op" && (tok.op === "*" || tok.op === "/")) {
          next();
          const right = parseUnary();
          const prev = left;
          left = tok.op === "*" ? (env) => prev(env) * right(env) : (env) => prev(env) / right(env);
        } else {
          return left;
        }
      }
    };

    const parseUnary = (): EvalFn => {
      const tok = peek();
      if (tok.kind === "op" && (tok.op === "+" || tok.op === "-")) {
        next();
        const inner = parseUnary();
        return tok.op === "-" ? (env) => -inner(env) : inner;
      }
      return parsePrimary();
    };

    const parsePrimary = (): EvalFn => {
      const tok = peek();
      if (tok.kind === "num") {
        next();
        const v = tok.value;
        return () => v;
      }
      if (tok.kind === "param") {
        next();
        const name = tok.name;
        paramRefs.add(name);
        return (env) => env.params[name]!;
      }
      if (tok.kind === "lparen") {
        next();
        const inner = parseAddSub();
        const close = peek();
        if (close.kind !== "rparen") {
          throw new SyntaxFail({
            message: `式 "${source}" の ${close.pos + 1} 文字目で閉じ括弧 ")" が必要です。`,
            hint: '対応する ")" を追加する。',
          });
        }
        next();
        return inner;
      }
      if (tok.kind === "ident") {
        next();
        const name = tok.name;
        if (peek().kind === "lparen") {
          next();
          // 特別扱い: note('E6')
          if (name === "note") {
            const argTok = peek();
            if (argTok.kind !== "str") {
              throw new SyntaxFail({
                message: `式 "${source}" の ${argTok.pos + 1} 文字目: note() には音名文字列リテラルを渡します。`,
                hint: "note('E6') や note('F#4') のように単一引用符で音名を書く。",
              });
            }
            next();
            const hz = parseNoteNameToHz(argTok.value);
            if (hz === null) {
              throw new SyntaxFail({
                message: `式 "${source}" の音名 "${argTok.value}" は不正です。`,
                hint: "A4、C#5、Bb3 のように音名（A〜G）＋任意で # か b＋オクターブ（0〜9）で書く。",
              });
            }
            if (peek().kind !== "rparen") {
              throw new SyntaxFail({
                message: `式 "${source}" の note() は引数が 1 つだけです。`,
                hint: "note('E6') のように 1 つだけ渡す。",
              });
            }
            next();
            return () => hz;
          }

          const spec = FUNCTIONS[name];
          if (!spec) {
            const cand = suggest(name, EXPR_FUNCTION_NAMES);
            throw new SyntaxFail({
              message: `式 "${source}" の ${tok.pos + 1} 文字目に未知の関数 "${name}" があります。使える関数: ${EXPR_FUNCTION_NAMES.join(", ")}。`,
              ...(cand ? { hint: `"${cand}(...)" を使う。` } : {}),
            });
          }
          const args: EvalFn[] = [];
          if (peek().kind !== "rparen") {
            for (;;) {
              args.push(parseAddSub());
              if (peek().kind === "comma") {
                next();
              } else {
                break;
              }
            }
          }
          const close = peek();
          if (close.kind !== "rparen") {
            throw new SyntaxFail({
              message: `式 "${source}" の ${close.pos + 1} 文字目で関数の閉じ括弧 ")" が必要です。`,
              hint: '")" で閉じる。',
            });
          }
          next();
          if (args.length < spec.minArgs || args.length > spec.maxArgs) {
            const expected = spec.minArgs === spec.maxArgs ? `${spec.minArgs} 個` : `${spec.minArgs} 個以上`;
            throw new SyntaxFail({
              message: `式 "${source}" の関数 "${name}" の引数は ${expected} 必要です（${args.length} 個渡されています）。`,
            });
          }
          return (env) => spec.call(args.map((fn) => fn(env)));
        }

        // 定数・組み込み変数・同ノードパラメータ
        if (Object.hasOwn(CONSTANTS, name)) {
          const val = CONSTANTS[name]!;
          return () => val;
        }
        if (name === "duration") return (env) => env.duration;
        if (name === "sampleRate") return (env) => env.sampleRate;
        if (name === "s" || name === "t") {
          if (!options.allowTime) {
            throw new SyntaxFail({
              message: `式 "${source}" の ${tok.pos + 1} 文字目で時間変数 "${name}" はこの場所では使えません。`,
              hint: "アニメーション可能なパラメータの値として書くか、定数式にする。",
            });
          }
          usesTime = true;
          return name === "s" ? (env) => env.s ?? 0 : (env) => env.t ?? 0;
        }
        if (options.allowedSiblings?.has(name)) {
          if (!options.allowTime) {
            throw new SyntaxFail({
              message: `式 "${source}" の ${tok.pos + 1} 文字目でパラメータ "${name}" はこの場所では参照できません。`,
              hint: "共有する定数は params に出して $名前 で参照する。",
            });
          }
          usesTime = true;
          siblingRefs.add(name);
          return (env) => env.siblings?.[name] ?? 0;
        }

        // $ 忘れや大文字小文字の親切なヒント
        if (options.knownParams?.has(name)) {
          throw new SyntaxFail({
            message: `式 "${source}" の ${tok.pos + 1} 文字目の "${name}" は未知の名前です。`,
            hint: `params の "${name}" を参照するなら "$${name}" と書く。`,
          });
        }
        const availNames = [
          "PI",
          "TAU",
          "duration",
          "sampleRate",
          ...(options.allowTime ? ["s", "t"] : []),
          ...(options.allowedSiblings ? [...options.allowedSiblings] : []),
        ];
        const cand = suggest(name, availNames);
        throw new SyntaxFail({
          message: `式 "${source}" の ${tok.pos + 1} 文字目に未知の名前 "${name}" があります。使える名前: ${availNames.join(", ")}。`,
          ...(cand ? { hint: `"${cand}" を使う。` } : {}),
        });
      }

      if (tok.kind === "str") {
        throw new SyntaxFail({
          message: `式 "${source}" の ${tok.pos + 1} 文字目に文字列リテラル "${tok.value}" を直接は書けません。`,
          hint: `音名なら note('${tok.value}') と書く。`,
        });
      }

      throw new SyntaxFail({
        message: `式 "${source}" の ${tok.pos + 1} 文字目で値が必要です。`,
      });
    };

    const fn = parseAddSub();
    if (peek().kind !== "eof") {
      throw new SyntaxFail({
        message: `式 "${source}" の ${peek().pos + 1} 文字目以降に余分な記号があります。`,
      });
    }

    const entry: CachedExprEntry = {
      source,
      usesTime,
      paramRefs: [...paramRefs],
      siblingRefs: [...siblingRefs],
      evaluate: fn,
    };
    if (EXPR_CACHE.size >= EXPR_CACHE_LIMIT) EXPR_CACHE.clear();
    EXPR_CACHE.set(cacheKey, entry);
    return {
      ok: true,
      expr: materializeCachedExpr(entry),
    };
  } catch (error) {
    if (error instanceof SyntaxFail) return { ok: false, error: error.err };
    throw error;
  }
}
