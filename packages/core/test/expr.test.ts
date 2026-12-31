import { describe, expect, it } from "vitest";
import { parseExpr, parseNoteNameToHz } from "../src/graph/expr";

const baseEnv = {
  params: { pitch: 440, gain: -6, ratio: 2 },
  duration: 0.8,
  sampleRate: 48000,
  s: 0.2,
  t: 0.25,
  siblings: { freq: 880 },
};

describe("parseNoteNameToHz", () => {
  it("平均律の音名を正確な Hz へ変換する", () => {
    expect(parseNoteNameToHz("A4")).toBeCloseTo(440, 5);
    expect(parseNoteNameToHz("C4")).toBeCloseTo(261.625565, 4);
    expect(parseNoteNameToHz("E6")).toBeCloseTo(1318.5102, 3);
    expect(parseNoteNameToHz("F#4")).toBeCloseTo(369.9944, 3);
    expect(parseNoteNameToHz("Bb3")).toBeCloseTo(233.0819, 3);
    expect(parseNoteNameToHz("H4")).toBeNull();
    expect(parseNoteNameToHz("A10")).toBeNull();
  });
});

describe("parseExpr", () => {
  it("音響関数 semi / cents / midi / note / db / ms を正しく評価する", () => {
    const evalConst = (src: string): number => {
      const r = parseExpr(src, { allowTime: false, knownParams: new Set(["pitch", "gain", "ratio"]) });
      expect(r.ok).toBe(true);
      if (!r.ok) throw new Error(r.error.message);
      return r.expr.evaluate(baseEnv);
    };

    expect(evalConst("semi($pitch, 12)")).toBeCloseTo(880, 5);
    expect(evalConst("semi($pitch, -12)")).toBeCloseTo(220, 5);
    expect(evalConst("cents(440, 1200)")).toBeCloseTo(880, 5);
    expect(evalConst("midi(69)")).toBeCloseTo(440, 5);
    expect(evalConst("note('A4')")).toBeCloseTo(440, 5);
    expect(evalConst("note('B5')")).toBeCloseTo(987.7666, 3);
    expect(evalConst("db(0)")).toBeCloseTo(1, 6);
    expect(evalConst("db(-6)")).toBeCloseTo(0.501187, 4);
    expect(evalConst("ms(15)")).toBeCloseTo(0.015, 6);
    expect(evalConst("duration * 0.5")).toBeCloseTo(0.4, 6);
  });

  it("時間変数 s / t と同ノードパラメータ参照を評価する", () => {
    const r = parseExpr("freq * 0.5 + 100 * sin(t * TAU) + s * 10", {
      allowTime: true,
      allowedSiblings: new Set(["freq"]),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.expr.usesTime).toBe(true);
    expect(r.expr.siblingRefs.has("freq")).toBe(true);
    expect(r.expr.evaluate(baseEnv)).toBeCloseTo(440 + 100 + 2, 5);
  });

  it("よくある誤りに修正方法ヒントを出す", () => {
    const powErr = parseExpr("2 ^ 3", { allowTime: false });
    expect(powErr.ok).toBe(false);
    if (!powErr.ok) expect(powErr.error.hint).toContain("pow");

    const modErr = parseExpr("5 % 2", { allowTime: false });
    expect(modErr.ok).toBe(false);
    if (!modErr.ok) expect(modErr.error.hint).toContain("mod");

    const dollarErr = parseExpr("pitch * 2", { allowTime: false, knownParams: new Set(["pitch"]) });
    expect(dollarErr.ok).toBe(false);
    if (!dollarErr.ok) expect(dollarErr.error.hint).toContain("$pitch");

    const timeErr = parseExpr("t * 100", { allowTime: false });
    expect(timeErr.ok).toBe(false);
  });

  it("式キャッシュは呼び出し側の改変で汚染されず、allowedSiblings の区切り文字衝突も起こさない", () => {
    const r1 = parseExpr("$pitch + 2", { allowTime: false });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(Object.isFrozen(r1.expr)).toBe(true);
    // 返された Set を変更しても内部キャッシュへ波及しない
    (r1.expr.paramRefs as Set<string>).add("poisoned");
    const r2 = parseExpr("$pitch + 2", { allowTime: false });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.expr.paramRefs.has("poisoned")).toBe(false);
    expect(r2.expr.paramRefs.has("pitch")).toBe(true);

    // allowedSiblings のカンマ・NUL 区切り衝突を防止
    const okSib = parseExpr("q", { allowTime: true, allowedSiblings: new Set(["q", "r"]) });
    expect(okSib.ok).toBe(true);
    const badSib = parseExpr("q", { allowTime: true, allowedSiblings: new Set(["q,r"]) });
    expect(badSib.ok).toBe(false);
  });
});
