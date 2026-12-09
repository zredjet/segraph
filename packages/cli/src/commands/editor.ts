// segraph editor <file|dir> [--port <n>] [--no-open]

import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { startEditorServer, type EditorServer } from "../editor/server";
import { formatCliError } from "../format";

const DEFAULT_PORT = 5180;
const PORT_TRIES = 20;

function isInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: unknown }).code === "EADDRINUSE";
}

async function start(file: string, port: number | null): Promise<EditorServer> {
  if (port !== null) {
    try {
      return await startEditorServer({ file, port });
    } catch (error) {
      if (isInUse(error)) {
        throw new Error(
          formatCliError(
            "E_PORT",
            "--port",
            `ポート ${port} はほかのプログラムが使用中です。`,
            "別の番号を指定するか --port を外して空きポートを自動選択する。",
          ),
        );
      }
      throw error;
    }
  }
  for (let candidate = DEFAULT_PORT; candidate < DEFAULT_PORT + PORT_TRIES; candidate++) {
    try {
      return await startEditorServer({ file, port: candidate });
    } catch (error) {
      if (!isInUse(error)) throw error;
    }
  }
  throw new Error(
    formatCliError(
      "E_PORT",
      "",
      `ポート ${DEFAULT_PORT}〜${DEFAULT_PORT + PORT_TRIES - 1} がすべて使用中です。`,
      "--port で空いている番号を指定する。",
    ),
  );
}

function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // ブラウザのない環境では URL 表示のみで継続する
  }
}

export async function runEditor(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        port: { type: "string" },
        "no-open": { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        `引数が不正です: ${(err as Error).message}`,
        "segraph editor <file|dir> [--port <n>] [--no-open]",
      ),
    );
    return 1;
  }

  const target = parsed.positionals[0];
  if (target === undefined || parsed.positionals.length > 1) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        "グラフファイルまたはフォルダを 1 つ指定してください。",
        "例: segraph editor examples/recipe-explosion.se.json または segraph editor examples/",
      ),
    );
    return 1;
  }

  let path = resolve(target);
  if (!existsSync(path)) {
    console.error(
      formatCliError(
        "E_FILE",
        target,
        `${target} が見つかりません。`,
        "パスを確認する。新規作成するなら `segraph new <file.se.json>`。",
      ),
    );
    return 1;
  }

  const stat = statSync(path);
  if (stat.isDirectory()) {
    const graphs = readdirSync(path)
      .filter((entry) => entry.endsWith(".se.json") && statSync(join(path, entry)).isFile())
      .sort();
    if (graphs.length === 0) {
      console.error(
        formatCliError(
          "E_FILE",
          target,
          `${target} に .se.json ファイルがありません。`,
          "`segraph new <file.se.json>` でグラフファイルを作成する。",
        ),
      );
      return 1;
    }
    path = join(path, graphs[0]!);
  } else if (!stat.isFile()) {
    console.error(
      formatCliError(
        "E_FILE",
        target,
        `${target} はファイルでもフォルダでもありません。`,
        "グラフファイルまたはフォルダのパスを確認する。",
      ),
    );
    return 1;
  }

  let port: number | null = null;
  if (parsed.values.port !== undefined) {
    port = Number(parsed.values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error(
        formatCliError(
          "E_ARGS",
          "--port",
          `--port の値 "${parsed.values.port}" は使えません。`,
          "1〜65535 の整数を指定する。",
        ),
      );
      return 1;
    }
  }

  let server: EditorServer;
  try {
    server = await start(path, port);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  console.log(`エディタ: ${server.url}`);
  console.log(`ファイル: ${path}`);
  console.log("終了するには Ctrl+C。");
  if (!parsed.values["no-open"]) openBrowser(server.url);

  await new Promise<void>((done) => {
    const stop = (): void => {
      server.close().then(done, done);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
