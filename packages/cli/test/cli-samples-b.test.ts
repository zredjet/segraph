import { describe, it } from "vitest";
import { verifySamplesShard } from "./samples-shard.helper";

describe("segraph CLI: samples/ 全件検証・決定性・ループシーム (2/2)", () => {
  it("奇数インデックスの samples/*.se.json が検証 0 件・--strict 0 警告・決定性・ループシーム検査を満たす", () => {
    verifySamplesShard(1, 2);
  }, 120_000);
});
