// examples/recipe-*.se.json と examples/foley-*.se.json を skills/segraph/ へ同期する。
// 使い方: pnpm skill:sync

import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const examplesDir = join(root, "examples");
const recipesDir = join(root, "skills/segraph/recipes");
const presetsDir = join(root, "skills/segraph/presets");

function syncPattern(prefix, destDir) {
  mkdirSync(destDir, { recursive: true });
  const srcFiles = readdirSync(examplesDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(".se.json"))
    .sort();
  const srcSet = new Set(srcFiles);

  // 廃止された古いファイルを掃除
  for (const existing of readdirSync(destDir)) {
    if (existing.endsWith(".se.json") && !srcSet.has(existing)) {
      rmSync(join(destDir, existing));
    }
  }

  for (const f of srcFiles) {
    copyFileSync(join(examplesDir, f), join(destDir, f));
  }
  return srcFiles;
}

const recipes = syncPattern("recipe-", recipesDir);
const presets = syncPattern("foley-", presetsDir);
console.log(`synced skills/segraph/: ${recipes.length} recipes, ${presets.length} presets`);
