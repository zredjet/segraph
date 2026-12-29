// 型検査。場所ごとに使える API が違うので、tsconfig を分けて並列実行する。
//   packages/core/tsconfig.json        graph, dsp, nodes, edit。DOM も Node の API も使えない
//   packages/cli/tsconfig.json         CLI とローカルサーバー。Node の API を使える
//   packages/editor/tsconfig.json      エディタの画面。DOM と JSX を使える。Node の API は使えない
//   packages/editor/tsconfig.test.json エディタのテスト。Node の API も使える
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tsc = join(root, "node_modules/.bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
const projects = [
  "packages/core/tsconfig.json",
  "packages/cli/tsconfig.json",
  "packages/editor/tsconfig.json",
  "packages/editor/tsconfig.test.json",
];

function runProjectTypecheck(project) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const child = spawn(tsc, ["--noEmit", "-p", project], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.on("error", (err) => {
      finish({ project, status: 1, stdout: "", stderr: `${err.message}\n` });
    });
    if (child.stdout) {
      child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    }
    if (child.stderr) {
      child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    }
    child.on("close", (code) => {
      finish({
        project,
        status: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

export async function runAllTypechecks() {
  const results = await Promise.all(projects.map((p) => runProjectTypecheck(p)));
  let failed = false;
  for (const res of results) {
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.status !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  const argPath = resolvePath(process.argv[1]);
  try {
    return realpathSync.native(selfPath) === realpathSync.native(argPath);
  } catch {
    return resolvePath(selfPath) === argPath;
  }
}

if (isExecutedDirectly()) {
  process.exitCode = await runAllTypechecks();
}
