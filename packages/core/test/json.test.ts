import { describe, expect, it } from "vitest";
import { parseJson } from "../src/graph/json";

describe("parseJson", () => {
  it("有効な JSON をパースできる", () => {
    const res = parseJson('{ "a": 1, "b": [true, false, null, "hi"], "c": { "x": -0.5e2 } }');
    expect(res.issues).toEqual([]);
    expect(res.value).toEqual({ a: 1, b: [true, false, null, "hi"], c: { x: -50 } });
  });

  it("重複キーをすべて E_PARSE で検出する", () => {
    const res = parseJson('{\n  "a": 1,\n  "a": 2,\n  "b": { "x": 1, "x": 2 }\n}');
    expect(res.issues.length).toBe(2);
    expect(res.issues[0]!.code).toBe("E_PARSE");
    expect(res.issues[0]!.path).toBe("a");
    expect(res.issues[1]!.path).toBe("b.x");
  });

  it("末尾カンマをカンマの行:列で報告する", () => {
    const res = parseJson('{\n  "a": 1,\n}');
    expect(res.value).toBeUndefined();
    expect(res.issues[0]!.code).toBe("E_PARSE");
    expect(res.issues[0]!.path).toBe("2:9");
    expect(res.issues[0]!.hint).toContain("カンマ");
  });

  it("コメントと単一引用符に修正方法を出す", () => {
    const c = parseJson("// hi\n{}");
    expect(c.issues[0]!.code).toBe("E_PARSE");
    expect(c.issues[0]!.hint).toContain("comment");

    const q = parseJson("{'a': 1}");
    expect(q.issues[0]!.code).toBe("E_PARSE");
  });
});
