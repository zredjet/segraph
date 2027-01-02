// segraph CLI エントリポイント（SPEC 10 章・Phase 0〜4 + Wave 9 機能改善全コマンド + Worker Pool）。

import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { computeSampleSignatureFromFile, runAnalyze } from "./commands/analyze";
import { runAudit } from "./commands/audit";
import { executeBuildUnit, runBuild } from "./commands/build";
import { runCompare } from "./commands/compare";
import { runDecompose } from "./commands/decompose";
import { runDiff } from "./commands/diff";
import { runEditor } from "./commands/editor";
import { runExplore } from "./commands/explore";
import { runFamily } from "./commands/family";
import { runFix } from "./commands/fix";
import { runNew } from "./commands/new";
import { runNodes } from "./commands/nodes";
import { runPack } from "./commands/pack";
import { runPart } from "./commands/part";
import { runPlay } from "./commands/play";
import { runPreview } from "./commands/preview";
import { runProbe } from "./commands/probe";
import { runRender } from "./commands/render";
import { runScore, scoreFileEntries } from "./commands/score";
import { runSurface } from "./commands/surface";
import { runSync } from "./commands/sync";
import { runValidate } from "./commands/validate";
import { formatCliError } from "./format";
import type { WorkerTask } from "./parallel";

const HELP = `segraph — AI と人間が同じ JSON ノードグラフ（*.se.json）でゲーム SE を作るツール

使い方:
  segraph new <file.se.json> [--template se|ui|loop|foley] [--from <file>] [--force]
  segraph validate <file> [--variant <name>] [--strict] [--json]
  segraph render <file|dir>... [--out <dir>] [--node <id>]... [--layers [busId]] [--stems [busId]] [--zoom <start:end>] [--set <k>=<v>]...
                 [--variant <name[:k=v,...]>]... [--all-variants] [--variations <N>] [--normalize <lufs>]
                 [--codec wav|ogg|mp3]... [--bit-depth 16|24|32f] [--dither none|tpdf] [--metadata] [--ucs] [--dry] [--soft-proof <preset|file>]
                 [--export --format godot|web|howler|unity|unreal|wwise|fmod|raw] [--codegen ts|gd|cs] [--codegen-out <path>]
                 [--audio <wav|dir>] [--tail <sec>] [--profile] [--jobs <N|auto>] [--watch] [--strict]
  segraph sync <config|dir|file> --target wwise|fmod --project <mwDir> [--out <dir>] [--audio-target <dir>] [--apply] [--resolve-conflicts segraph|middleware] [--dry-run] [--json]
  segraph family <validate|matrix|materialize|impact|table> <file.family.json|dir> [options]
  segraph play <file|dir>... [--variant <name>]... [--all-variants] [--set <k>=<v>]... [--node <id>] [--loop] [--repeat <N>] [--variations <N>] [--ab <before>] [--dry-run]
  segraph compare <file|dir>... [--all-variants] [--variant <name>]... [--zoom <start:end>] [--out <dir|file.png>] [--json]
  segraph explore <file.se.json> [--count <N>] [--seed <S>] [--out <dir>] [--apply <rank>] [--json]
  segraph pack <file|dir>... --out <dir> [--name <sprite>] [--codec wav|ogg|mp3|all] [--gap <ms>] [--normalize <lufs>] [--codegen ts|gd|cs] [--codegen-out <path>] [--strict]
  segraph build [segraph.config.json] [--no-cache] [--prune|--no-prune] [--codegen-out <path>] [--jobs <N|auto>] [--watch] [--strict]
  segraph score <file|dir>... [--min-score <0-100>] [--variant <name>]... [--all-variants] [--jobs <N|auto>] [--json]
  segraph audit <file|dir|config>... [--min-score <n>] [--max-file-kb <kb>] [--max-lead-ms <ms>] [--max-mono-loss <db>] [--max-variant-lufs-diff <db>] [--no-normalize] [--variant <name>]... [--all-variants] [--strict] [--json]
  segraph fix <file|dir>... [--dry-run] [--json]
  segraph preview <file|dir>... [--out <file.html>] [--variant <name>]... [--all-variants] [--interactive] [--fx <file.fx.json>]
  segraph analyze <file.wav> [--out <dir>] [--suggest] [--texture] [--samples-dir <dir>] [--init <out.se.json>] [--jobs <N|auto>] [--no-cache] [--json]
  segraph decompose <wav...> [--ref-tap <tap.wav>] [--strokes --length-mm <mm>] [--swap-check <graph.se.json>] [--init <out.se.json>] [--out <dir>] [--json]
  segraph surface invert --times <ms,ms,...> [--mode uniform_teeth_accel|worn_teeth_const|stalling_resistance|missing_tooth] [--length-mm <mm>] [--init <out.se.json>] [--json]
  segraph probe <file.se.json> [--variant <name>] [--probe <id>] [--export-ab <dir>] [--strict] [--json]
  segraph diff <before> <after> [--variant <name>] [--before-variant <name>] [--after-variant <name>] [--out <dir>] [--json]
  segraph nodes [<type>...] [--query <keyword>] [--category <cat>] [--loop-only] [--json] [--all] [--markdown]
  segraph part list <file> [--json]
  segraph part import <target.se.json> <source.se.json> <partName> [--as <alias>] [--force]
  segraph part flatten <file.se.json> [--out <out.se.json>]
  segraph part lock <file|dir> [--apply] [--json]
  segraph part extract <dir> [--min-nodes <2|3>] [--json]
  segraph editor <file|dir> [--port <n>] [--no-open]
  segraph --help
`;

async function runWorkerLoop(): Promise<void> {
  const port = parentPort;
  if (!port) return;
  port.on("message", async (msg: { type: "shutdown" } | { type: "task"; index: number; task: WorkerTask }) => {
    if (msg.type === "shutdown") {
      port.close();
      return;
    }
    try {
      if (msg.task.kind === "score") {
        const res = scoreFileEntries(msg.task.filePath, {
          ...(msg.task.minScore !== undefined ? { minScore: msg.task.minScore } : {}),
          ...(msg.task.allVariants ? { allVariants: true } : {}),
          ...(msg.task.variants ? { variants: msg.task.variants } : {}),
        });
        port.postMessage({ type: "result", index: msg.index, result: res });
      } else if (msg.task.kind === "render") {
        const exitCode = await runRender([...msg.task.argv]);
        port.postMessage({ type: "result", index: msg.index, result: { file: msg.task.argv[0] ?? "", exitCode } });
      } else if (msg.task.kind === "build_unit") {
        const res = await executeBuildUnit(msg.task);
        port.postMessage({ type: "result", index: msg.index, result: res });
      } else if (msg.task.kind === "signature") {
        const sig = computeSampleSignatureFromFile(msg.task.filePath);
        port.postMessage({ type: "result", index: msg.index, result: sig });
      }
    } catch (err) {
      port.postMessage({ type: "error", message: (err as Error).message });
    }
  });
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
    console.log(HELP);
    return 0;
  }

  const [cmd, ...rest] = args;
  switch (cmd) {
    case "new":
      return runNew(rest);
    case "validate":
      return runValidate(rest);
    case "render":
      return await runRender(rest);
    case "play":
      return runPlay(rest);
    case "compare":
      return runCompare(rest);
    case "explore":
      return runExplore(rest);
    case "pack":
      return await runPack(rest);
    case "build":
      return await runBuild(rest);
    case "score":
      return await runScore(rest);
    case "audit":
      return await runAudit(rest);
    case "fix":
      return runFix(rest);
    case "preview":
      return runPreview(rest);
    case "analyze":
      return await runAnalyze(rest);
    case "decompose":
      return runDecompose(rest);
    case "surface":
      return runSurface(rest);
    case "probe":
      return runProbe(rest);
    case "diff":
      return runDiff(rest);
    case "nodes":
      return runNodes(rest);
    case "part":
      return runPart(rest);
    case "sync":
      return await runSync(rest);
    case "family":
      return runFamily(rest);
    case "editor":
      return await runEditor(rest);
    default:
      console.error(
        formatCliError(
          "E_ARGS",
          cmd ?? "",
          `未知のコマンド "${cmd}" です。使えるコマンド: new, validate, render, play, compare, explore, pack, build, score, audit, fix, preview, analyze, decompose, surface, probe, diff, nodes, part, sync, family, editor。`,
          "segraph --help で使い方を確認する。",
        ),
      );
      return 1;
  }
}

if (!isMainThread && workerData && typeof workerData === "object" && "__segraphWorker" in workerData) {
  void runWorkerLoop();
} else {
  main()
    .then((code) => {
      // stdout / stderr の大容量パイプ出力（64KB 超）が完全にフラッシュされてから終了する
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(formatCliError("E_INTERNAL", "cli", err instanceof Error ? err.message : String(err)));
      process.exitCode = 1;
    });
}
