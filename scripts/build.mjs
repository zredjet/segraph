// バンドルを 2 本作る:
//   packages/cli/dist/segraph.js   Node 用 CLI 本体（ローカルエディタサーバー込み）
//   packages/cli/dist/editor.js    ブラウザ用ローカル GUI エディタ（editor.css + IBMPlex*.woff2 同梱）
//
// --if-stale を付けると、ソースがバンドルより新しいときだけ作り直す。
// --typecheck を付けると、バンドルと 4 プロジェクト並列型検査を同時に実行する。
import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tokensToCss } from "./aizome-tokens.mjs";
import { runAllTypechecks } from "./typecheck.mjs";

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
  join(dist, "IBMPlex-LICENSE.txt"),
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

function mtimeOrZero(path) {
  return existsSync(path) ? statSync(path).mtimeMs : 0;
}

function isStale() {
  if (!outputs.every((p) => existsSync(p))) return true;
  const built = Math.min(...outputs.map((p) => statSync(p).mtimeMs));
  const sources = Math.max(
    newestIn(join(root, "packages/core/src")),
    newestIn(join(root, "packages/cli/src")),
    newestIn(join(root, "packages/editor/src")),
    newestIn(join(root, "scripts")),
    mtimeOrZero(join(root, "pnpm-lock.yaml")),
    mtimeOrZero(join(root, "package.json")),
    mtimeOrZero(join(root, "packages/core/package.json")),
    mtimeOrZero(join(root, "packages/cli/package.json")),
    mtimeOrZero(join(root, "packages/editor/package.json")),
  );
  return sources > built;
}

const ifStale = process.argv.includes("--if-stale");
const withTypecheck = process.argv.includes("--typecheck");
const shouldBundle = !ifStale || isStale();

async function runBundles() {
  if (!shouldBundle) return;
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
}

const [bundleResult, typecheckResult] = await Promise.allSettled([
  runBundles(),
  withTypecheck ? runAllTypechecks() : Promise.resolve(0),
]);

let exitCode = 0;
if (bundleResult.status === "rejected") {
  const err = bundleResult.reason;
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  exitCode = 1;
}
if (typecheckResult.status === "rejected") {
  const err = typecheckResult.reason;
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  exitCode = 1;
} else if (typecheckResult.value !== 0) {
  exitCode = typecheckResult.value;
}

if (exitCode !== 0) process.exitCode = exitCode;
