// segraph surface invert --times <ms,ms,...> [--mode uniform_teeth_accel|worn_teeth_const|stalling_resistance|missing_tooth] [--length-mm <mm>] [--init <out.se.json>] [--json]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { invertRhythmToSurface, validateText, type RhythmInvertMode } from "@segraph/core";
import { formatCliError, formatIssue } from "../format";

const VALID_MODES = new Set<RhythmInvertMode>([
  "uniform_teeth_accel",
  "worn_teeth_const",
  "stalling_resistance",
  "missing_tooth",
]);

export function runSurface(argv: string[]): number {
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "-h") {
    console.log(`使い方:
  segraph surface invert --times 0,180,310,400,460,510,680 [--mode uniform_teeth_accel|worn_teeth_const|stalling_resistance|missing_tooth] [--length-mm 200] [--init <out.se.json>] [--json]`);
    return sub ? 0 : 1;
  }
  if (sub !== "invert") {
    console.error(formatCliError("E_ARGS", "surface", `未知の surface サブコマンド "${sub}" です（"invert" を使用してください）。`));
    return 1;
  }

  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        times: { type: "string", short: "t" },
        mode: { type: "string", short: "m" },
        "length-mm": { type: "string" },
        init: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    console.error(formatCliError("E_ARGS", "surface invert", `surface invert の引数が不正です: ${err instanceof Error ? err.message : String(err)}`));
    return 1;
  }

  if (parsed.values.help) {
    console.log(`segraph surface invert --times <ms,ms,...> [--mode uniform_teeth_accel|worn_teeth_const|stalling_resistance|missing_tooth] [--length-mm 200] [--init <out.se.json>] [--json]`);
    return 0;
  }

  const timesRaw = typeof parsed.values.times === "string" ? parsed.values.times : parsed.positionals[0] ?? "";
  if (!timesRaw.trim()) {
    console.error(formatCliError("E_ARGS", "--times", "--times にカンマ区切りのイベント時刻（ms）を指定してください（例: --times 0,180,310,400）。"));
    return 1;
  }
  const timesMs = timesRaw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s));

  const modeRaw = (parsed.values.mode ?? "uniform_teeth_accel") as RhythmInvertMode;
  if (!VALID_MODES.has(modeRaw)) {
    console.error(formatCliError("E_ARGS", "--mode", `--mode は ${[...VALID_MODES].join(" | ")} のいずれかを指定してください。`));
    return 1;
  }
  let lengthMm = 200;
  if (parsed.values["length-mm"] !== undefined) {
    lengthMm = Number(parsed.values["length-mm"]);
    if (!Number.isFinite(lengthMm) || lengthMm < 10 || lengthMm > 5000) {
      console.error(formatCliError("E_ARGS", "--length-mm", "--length-mm は 10〜5000 の有限数値で指定してください。"));
      return 1;
    }
  }

  const inv = invertRhythmToSurface(timesMs, {
    mode: modeRaw,
    lengthMm,
  });
  if (!inv.ok) {
    console.error(formatCliError("E_ARGS", "surface invert", inv.error));
    return 1;
  }

  const res = inv.result;
  let initPath: string | undefined;
  if (typeof parsed.values.init === "string") {
    initPath = resolve(parsed.values.init);
    mkdirSync(dirname(initPath), { recursive: true });
    const graphObj = {
      version: 1,
      description: `segraph surface invert (${res.mode}) 自動生成機構サーフェスグラフ`,
      audio: { duration: res.durationSec, sampleRate: 48000, channels: 2, loop: false },
      params: {
        pitch: { type: "number", value: 920, min: 200, max: 3000, unit: "Hz", label: "機構共鳴" },
        roughness: { type: "number", value: 0.45, min: 0, max: 1, label: "表面粗さ" },
      },
      nodes: {
        surf: {
          type: "phys.surface",
          lengthMm: res.lengthMm,
          autoScan: false,
          teethSpec: res.teethSpec,
          posMm: { keys: res.posKeys.map(([t, x]) => [t, x]) },
          pressure: { keys: res.pressureKeys.map(([t, p]) => [t, p]) },
          roughness: "$roughness",
          outputMode: "excitation",
        },
        body: {
          type: "phys.object",
          in: "surf",
          material: "metal",
          freq: "$pitch",
          modes: 10,
          decay: 0.22,
          contactDamping: 0.4,
        },
        lim: { type: "dyn.limiter", in: "body", ceiling: -1.0 },
        out: { type: "output.wav", in: "lim" },
      },
    };
    const text = `${JSON.stringify(graphObj, null, 2)}\n`;
    const check = validateText(text);
    const err = check.issues.find((i) => i.severity === "error");
    if (err) {
      console.error(formatIssue(err));
      return 1;
    }
    writeFileSync(initPath, text, "utf8");
  }

  if (parsed.values.json) {
    console.log(JSON.stringify({ ...res, ...(initPath ? { initGraph: initPath } : {}) }, null, 2));
  } else {
    console.log(`Surface Invert (${res.mode}): ${res.summary}`);
    console.log(`  lengthMm: ${res.lengthMm} / duration: ${res.durationSec}s / maxError: ${res.maxErrorMs}ms`);
    console.log(`  teethSpec: ${res.teethSpec}`);
    if (initPath) console.log(`  生成グラフ: ${initPath}`);
  }
  return 0;
}
