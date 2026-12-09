// Serum Formula Parser 相当：純粋 TypeScript の安全なウェーブテーブル数式パーサ＆評価器。
// 変数: x (位相 0..1), z (モーフィングフレーム 0..1), pi, tau
// 関数: sin, cos, tan, tanh, abs, sign, sqrt, pow, exp, log, min, max, clamp, floor, ceil, round, mod, fract, tri, saw, sq

import { clamp } from "../../dsp/buffer";

export type WavetableFormulaFn = (x: number, z: number) => number;

export interface FormulaPreset {
  readonly id: string;
  readonly label: string;
  readonly formula: string;
}

export const WAVETABLE_FORMULA_PRESETS: readonly FormulaPreset[] = [
  { id: "fm_bell", label: "FM Bell", formula: "sin(tau*x + (0.6 + z*3.2)*sin(tau*x*3))" },
  { id: "alien_sync", label: "Alien Sync", formula: "sin(tau*fract(x*(1 + z*5))) * (1 - x*0.65)" },
  { id: "formant_jaw", label: "Formant Jaw", formula: "sin(tau*x) + 0.7*sin(tau*x*(3 + z*7))*pow(sin(pi*x), 2)" },
  { id: "pulse_harm", label: "Pulse Harm", formula: "tanh((saw(x) - saw(fract(x + 0.12 + z*0.38))) * (1.5 + z*2.5))" },
  { id: "glitch_bit", label: "Glitch Bit", formula: "round(sin(tau*x + z*2.2*sin(tau*x*5)) * (2 + z*6)) / (2 + z*6)" },
  { id: "fold_metal", label: "Fold Metal", formula: "sin(pi * (1 + z*3.5) * tri(x)) + 0.3*cos(tau*x*7)*z" },
];

type Token =
  | { kind: "num"; value: number }
  | { kind: "id"; value: string }
  | { kind: "op"; value: string }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "comma" };

function tokenize(src: string): { ok: true; tokens: Token[] } | { ok: false; message: string } {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let end = i;
      let dotSeen = false;
      while (end < src.length && (/[0-9]/.test(src[end]!) || (src[end] === "." && !dotSeen))) {
        if (src[end] === ".") dotSeen = true;
        end++;
      }
      const num = Number(src.slice(i, end));
      if (!Number.isFinite(num)) return { ok: false, message: `数値 "${src.slice(i, end)}" が不正です。` };
      tokens.push({ kind: "num", value: num });
      i = end;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let end = i;
      while (end < src.length && /[a-zA-Z0-9_]/.test(src[end]!)) end++;
      tokens.push({ kind: "id", value: src.slice(i, end).toLowerCase() });
      i = end;
      continue;
    }
    if ("+-*/^%".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i++;
      continue;
    }
    return { ok: false, message: `数式に不正な文字 "${ch}" があります。` };
  }
  return { ok: true, tokens };
}

const KNOWN_VARS = new Set(["x", "z", "pi", "tau", "e"]);

const FUNCS_1: Readonly<Record<string, (a: number) => number>> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: (a) => clamp(Math.tan(a), -8, 8),
  tanh: Math.tanh,
  abs: Math.abs,
  sign: Math.sign,
  sqrt: (a) => Math.sqrt(Math.max(0, a)),
  exp: (a) => Math.exp(clamp(a, -20, 20)),
  log: (a) => Math.log(Math.max(1e-9, a)),
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  fract: (a) => a - Math.floor(a),
  saw: (a) => {
    const f = a - Math.floor(a);
    return f * 2 - 1;
  },
  tri: (a) => {
    const f = a - Math.floor(a);
    return f < 0.5 ? f * 4 - 1 : 3 - f * 4;
  },
  sq: (a) => {
    const f = a - Math.floor(a);
    return f < 0.5 ? 1 : -1;
  },
};

const FUNCS_2: Readonly<Record<string, (a: number, b: number) => number>> = {
  pow: (a, b) => {
    const res = Math.pow(a, b);
    return Number.isFinite(res) ? res : 0;
  },
  min: Math.min,
  max: Math.max,
  mod: (a, b) => {
    if (Math.abs(b) < 1e-9) return 0;
    return a - Math.floor(a / b) * b;
  },
};

const FUNCS_3: Readonly<Record<string, (a: number, b: number, c: number) => number>> = {
  clamp: (a, b, c) => clamp(a, b, c),
  lerp: (a, b, c) => a + (b - a) * c,
};

const FORMULA_CACHE = new Map<string, { ok: true; fn: WavetableFormulaFn } | { ok: false; message: string }>();

export function compileWavetableFormula(
  rawFormula: string,
): { ok: true; fn: WavetableFormulaFn } | { ok: false; message: string } {
  const trimmed = rawFormula.trim();
  const cached = FORMULA_CACHE.get(trimmed);
  if (cached) return cached;

  if (trimmed.length === 0) {
    return { ok: false, message: "数式が空です。" };
  }
  if (trimmed.length > 320) {
    return { ok: false, message: "数式は 320 文字以内で指定してください。" };
  }

  const tok = tokenize(trimmed);
  if (!tok.ok) return tok;
  const tokens = tok.tokens;
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const next = (): Token | undefined => tokens[pos++];

  const parseExpr = (): WavetableFormulaFn => {
    let left = parseTerm();
    while (true) {
      const t = peek();
      if (t?.kind === "op" && (t.value === "+" || t.value === "-")) {
        next();
        const right = parseTerm();
        const prev = left;
        left = t.value === "+" ? (x, z) => prev(x, z) + right(x, z) : (x, z) => prev(x, z) - right(x, z);
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): WavetableFormulaFn => {
    let left = parsePower();
    while (true) {
      const t = peek();
      if (t?.kind === "op" && (t.value === "*" || t.value === "/" || t.value === "%")) {
        next();
        const right = parsePower();
        const prev = left;
        if (t.value === "*") left = (x, z) => prev(x, z) * right(x, z);
        else if (t.value === "/") {
          left = (x, z) => {
            const d = right(x, z);
            return Math.abs(d) < 1e-9 ? 0 : prev(x, z) / d;
          };
        } else {
          left = (x, z) => {
            const d = right(x, z);
            return Math.abs(d) < 1e-9 ? 0 : prev(x, z) % d;
          };
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parsePower = (): WavetableFormulaFn => {
    const base = parseUnary();
    const t = peek();
    if (t?.kind === "op" && t.value === "^") {
      next();
      const exp = parsePower();
      return (x, z) => {
        const res = Math.pow(base(x, z), exp(x, z));
        return Number.isFinite(res) ? res : 0;
      };
    }
    return base;
  };

  const parseUnary = (): WavetableFormulaFn => {
    const t = peek();
    if (t?.kind === "op" && t.value === "-") {
      next();
      const inner = parseUnary();
      return (x, z) => -inner(x, z);
    }
    if (t?.kind === "op" && t.value === "+") {
      next();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): WavetableFormulaFn => {
    const t = next();
    if (!t) throw new Error("数式が途中で終了しています。");
    if (t.kind === "num") {
      const v = t.value;
      return () => v;
    }
    if (t.kind === "lparen") {
      const inner = parseExpr();
      const close = next();
      if (close?.kind !== "rparen") throw new Error('閉じ括弧 ")" が不足しています。');
      return inner;
    }
    if (t.kind === "id") {
      const name = t.value;
      if (peek()?.kind === "lparen") {
        next();
        const args: WavetableFormulaFn[] = [];
        if (peek()?.kind !== "rparen") {
          args.push(parseExpr());
          while (peek()?.kind === "comma") {
            next();
            args.push(parseExpr());
          }
        }
        const close = next();
        if (close?.kind !== "rparen") throw new Error(`関数 ${name}() の閉じ括弧がありません。`);
        if (args.length === 1 && Object.hasOwn(FUNCS_1, name)) {
          const fn1 = FUNCS_1[name]!;
          const a0 = args[0]!;
          return (x, z) => fn1(a0(x, z));
        }
        if (args.length === 2 && Object.hasOwn(FUNCS_2, name)) {
          const fn2 = FUNCS_2[name]!;
          const a0 = args[0]!;
          const a1 = args[1]!;
          return (x, z) => fn2(a0(x, z), a1(x, z));
        }
        if (args.length === 3 && Object.hasOwn(FUNCS_3, name)) {
          const fn3 = FUNCS_3[name]!;
          const a0 = args[0]!;
          const a1 = args[1]!;
          const a2 = args[2]!;
          return (x, z) => fn3(a0(x, z), a1(x, z), a2(x, z));
        }
        throw new Error(`未知の関数または引数個数エラー: "${name}"（引数 ${args.length} 個）。`);
      }
      if (!KNOWN_VARS.has(name)) {
        throw new Error(`未知の変数 "${name}" です。使える変数: x（位相 0..1）, z（モーフィング 0..1）, pi, tau。`);
      }
      if (name === "x") return (x) => x;
      if (name === "z") return (_x, z) => z;
      if (name === "pi") return () => Math.PI;
      if (name === "tau") return () => Math.PI * 2;
      return () => Math.E;
    }
    throw new Error("数式の構文エラーです。");
  };

  try {
    const fn = parseExpr();
    if (pos < tokens.length) {
      throw new Error("数式の末尾に余分なトークンがあります。");
    }
    const safeFn: WavetableFormulaFn = (x, z) => {
      const v = fn(x, z);
      return Number.isFinite(v) ? clamp(v, -16, 16) : 0;
    };
    const res = { ok: true as const, fn: safeFn };
    if (FORMULA_CACHE.size > 256) FORMULA_CACHE.clear();
    FORMULA_CACHE.set(trimmed, res);
    return res;
  } catch (err) {
    const res = { ok: false as const, message: err instanceof Error ? err.message : String(err) };
    FORMULA_CACHE.set(trimmed, res);
    return res;
  }
}

export function validateWavetableFormula(formula: string): string | null {
  if (formula.trim() === "") return null;
  const compiled = compileWavetableFormula(formula);
  return compiled.ok ? null : compiled.message;
}
