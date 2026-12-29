import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "out/**", ".segraph-cache/**", "demo/generated/**"],
    testTimeout: 30_000,
  },
});
