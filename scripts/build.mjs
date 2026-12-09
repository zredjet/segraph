// バンドルを 2 本作る:
//   packages/cli/dist/segraph.js   Node 用 CLI 本体（ローカルエディタサーバー込み）
//   packages/cli/dist/editor.js    ブラウザ用ローカル GUI エディタ（editor.css + IBMPlex*.woff2 同梱）
//
// --if-stale を付けると、ソースがバンドルより新しいときだけ作り直す。
import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tokensToCss } from "./aizome-tokens.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "packages/cli/dist");
const synthAssets = [
  "synth-chassis-metal.jpg",
  "synth-oled-screen.jpg",
  "synth-knob-cap.png",
  "synth-macro-knob.png",
];
const outputs = [
  join(dist, "segraph.js"),
  join(dist, "editor.js"),
  join(dist, "editor.css"),
  join(dist, "dsp-worker.js"),
  ...synthAssets.map((a) => join(dist, a)),
];

function newestIn(dir) {
  if (!existsSync(dir)) return 0;
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestIn(path) : statSync(path).mtimeMs);
  }
  return newest;
}

function isStale() {
  if (!outputs.every((p) => existsSync(p))) return true;
  const built = Math.min(...outputs.map((p) => statSync(p).mtimeMs));
  const lock = join(root, "pnpm-lock.yaml");
  const sources = Math.max(
    newestIn(join(root, "packages/core/src")),
    newestIn(join(root, "packages/cli/src")),
    newestIn(join(root, "packages/editor/src")),
    newestIn(join(root, "scripts")),
    existsSync(lock) ? statSync(lock).mtimeMs : 0,
  );
  return sources > built;
}

if (process.argv.includes("--if-stale") && !isStale()) process.exit(0);

mkdirSync(dist, { recursive: true });

const editorDev = process.env.SEGRAPH_EDITOR_DEV === "1";

const aizomeTokens = {
  name: "aizome-tokens",
  setup(builder) {
    const source = join(root, "packages/editor/src/aizome/tokens.json");
    builder.onResolve({ filter: /^aizome-tokens\.css$/ }, () => ({ path: source, namespace: "aizome-tokens" }));
    builder.onLoad({ filter: /.*/, namespace: "aizome-tokens" }, () => ({
      contents: tokensToCss(readFileSync(source, "utf8")),
      loader: "css",
      watchFiles: [source],
    }));
  },
};

const common = {
  bundle: true,
  absWorkingDir: root,
  legalComments: "eof",
  logLevel: "warning",
};

await Promise.all([
  build({
    ...common,
    entryPoints: ["packages/cli/src/main.ts"],
    outfile: outputs[0],
    format: "esm",
    platform: "node",
    target: "node22",
    // wasm-media-encoders は LAME (LGPL-2.0) / libvorbis (BSD-3-Clause) の WASM を含むため
    // CLI バンドルへインライン化せず、実行時に外部依存パッケージとして読み込む。
    external: ["wasm-media-encoders"],
    banner: { js: "#!/usr/bin/env node" },
  }),
  build({
    ...common,
    entryPoints: ["packages/editor/src/main.tsx"],
    outfile: outputs[1],
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: !editorDev,
    define: { "process.env.NODE_ENV": editorDev ? '"development"' : '"production"' },
    plugins: [aizomeTokens],
    loader: { ".woff2": "file" },
    external: ["/synth-*.jpg", "/synth-*.png"],
    assetNames: "[name]",
  }),
  build({
    ...common,
    entryPoints: ["packages/editor/src/audio/dsp-worker.ts"],
    outfile: outputs[3],
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: !editorDev,
  }),
]);

copyFileSync(join(root, "packages/editor/src/aizome/fonts/LICENSE.txt"), join(dist, "IBMPlex-LICENSE.txt"));
for (const asset of synthAssets) {
  copyFileSync(join(root, "packages/editor/src/assets/synth", asset), join(dist, asset));
}
