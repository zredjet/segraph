import { describe, it } from "vitest";
import { verifySamplesShard } from "./samples-shard.helper";

describe("segraph CLI: samples/ 全件検証・決定性・ループシーム (1/2)", () => {
  it("偶数インデックスの samples/*.se.json が検証 0 件・--strict 0 警告・決定性・ループシーム検査を満たす", () => {
    verifySamplesShard(0, 2);
  }, 120_000);
});
