// CLI 表示フォーマット（4 点エラー出力、統計テーブル、ノード仕様）。

import {
  EASE_NAMES,
  EXPR_FUNCTION_NAMES,
  hzToNoteString,
  isSustainedMusicalTone,
  type AudioStats,
  type Issue,
  type NodeDef,
  type ParamSpec,
} from "@segraph/core";

export function formatIssue(issue: Issue): string {
  const loc = issue.path ? ` ${issue.path}` : "";
  const lines = [`${issue.severity} ${issue.code}${loc}`, `  ${issue.message}`];
  if (issue.hint) lines.push(`  修正方法: ${issue.hint}`);
  return lines.join("\n");
}

export function formatCliError(code: string, path: string, message: string, hint?: string): string {
  const loc = path ? ` ${path}` : "";
  const lines = [`error ${code}${loc}`, `  ${message}`];
  if (hint) lines.push(`  修正方法: ${hint}`);
  return lines.join("\n");
}

export function formatStatsTable(stats: AudioStats): string {
  const s = stats.summary;
  const lines: string[] = [];

  lines.push(
    `サマリー: ${Math.round(stats.audio.duration * 1000)}ms (実効 ${Math.round(s.activeDurationMs)}ms) | ` +
      `先頭無音 ${s.leadingSilenceMs.toFixed(1)}ms | Attack ${s.attackMs.toFixed(1)}ms | ` +
      `LUFS ${s.lufs.toFixed(1)} | Peak ${s.peakDb.toFixed(1)}dB (TP ${s.truePeakDbtp.toFixed(1)}dBTP) | ` +
      `Crest ${s.crestDb.toFixed(1)}dB | 重心 ${s.centroidHz}Hz | Flatness ${s.flatness.toFixed(3)}` +
      (s.dominantNote ? ` | 音程 ${s.dominantNote} (${s.dominantPitchHz}Hz)` : ""),
  );

  const resurgeStr =
    s.tailResurgenceDb >= 3.0
      ? ` | テール再膨張 +${s.tailResurgenceDb.toFixed(1)}dB${s.tailResurgenceTimeMs !== null ? ` (@${s.tailResurgenceTimeMs}ms)` : ""}`
      : "";
  const spikeTimesStr =
    s.tonalSpikeTimesMs.length > 0
      ? ` @${s.tonalSpikeTimesMs.slice(0, 4).map((t) => `${t}ms`).join(",")}${s.tonalSpikeTimesMs.length > 4 ? ",.." : ""}`
      : "";
  let spikeStr = "";
  if (s.tonalSpikeHz !== null && s.tonalSpikeRepeatCount >= 2) {
    if (isSustainedMusicalTone(stats)) {
      const noteLabel = hzToNoteString(s.tonalSpikeHz);
      spikeStr = ` | 持続音程 ${s.tonalSpikeHz}Hz (${noteLabel}, +${s.tonalSpikeProminenceDb.toFixed(1)}dB×${s.tonalSpikeRepeatCount})`;
    } else {
      spikeStr = ` | 孤立ピーク反復 ${s.tonalSpikeHz}Hz (+${s.tonalSpikeProminenceDb.toFixed(1)}dB×${s.tonalSpikeRepeatCount}${spikeTimesStr})`;
    }
  }

  lines.push(
    `帯域比: Sub ${pct(s.bands.sub)} | Bass ${pct(s.bands.bass)} | LowMid ${pct(s.bands.lowMid)} | ` +
      `Mid ${pct(s.bands.mid)} | Pres ${pct(s.bands.presence)} | Air ${pct(s.bands.air)} | ` +
      `Mono低下 ${s.monoLossDb.toFixed(1)}dB | Phone低下 ${s.phoneLossDb.toFixed(1)}dB` +
      resurgeStr +
      spikeStr,
  );

  lines.push("");
  lines.push("slice   time(ms)        rms(dB)  peak(dB)  centroid(Hz)  flat   pitch / peakHz");
  for (const sl of stats.slices) {
    const idx = String(sl.index).padStart(2, " ");
    const span = `${Math.round(sl.startMs)}-${Math.round(sl.endMs)}`.padEnd(14, " ");
    const rms = sl.rmsDb.toFixed(1).padStart(7, " ");
    const pk = sl.peakDb.toFixed(1).padStart(8, " ");
    const cen = String(sl.centroidHz).padStart(12, " ");
    const fl = sl.flatness.toFixed(2).padStart(6, " ");
    const pitch = sl.note
      ? `  ${sl.note} (${sl.pitchHz}Hz)`
      : sl.rmsDb > -60 && sl.peakFreqHz > 0
        ? `  pk ${sl.peakFreqHz}Hz`
        : "  -";
    lines.push(`  ${idx}    ${span}  ${rms}  ${pk}  ${cen}  ${fl}${pitch}`);
  }

  if (stats.loopSeam) {
    lines.push("");
    lines.push(
      `ループ継ぎ目: sampleJump=${stats.loopSeam.sampleJump} | rmsDiff=${stats.loopSeam.rmsDiffDb}dB | spectralDiff=${stats.loopSeam.spectralDiff}`,
    );
  }

  lines.push("");
  if (stats.warnings.length === 0) {
    lines.push("警告: なし");
  } else {
    lines.push(`警告 (${stats.warnings.length} 件):`);
    for (const w of stats.warnings) {
      lines.push(`  warning ${w.code}: ${w.message}`);
      lines.push(`    修正方法: ${w.hint}`);
    }
  }

  return lines.join("\n");
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function formatParamRange(spec: ParamSpec): string {
  if (spec.kind === "enum") return spec.values.join(" / ");
  if (spec.kind === "bool") return "true / false";
  if (spec.kind === "notes") return `${spec.minCount ?? 1}〜${spec.maxCount ?? 64} 件`;
  if (spec.kind === "file") return ".wav 相対パス";
  if (spec.kind === "string") return "文字列 / 数式";
  const parts: string[] = [];
  if (spec.min !== undefined || spec.max !== undefined) {
    parts.push(`${spec.min ?? "-∞"}〜${spec.max ?? "∞"}`);
  }
  if (spec.hardMin !== undefined || spec.hardMax !== undefined) {
    parts.push(`厳密 ${spec.hardMin ?? "-∞"}〜${spec.hardMax ?? "∞"}`);
  }
  return parts.join(" / ") || "-";
}

function formatParamDefault(spec: ParamSpec): string {
  if (spec.kind === "notes" || spec.kind === "file") return "必須";
  if (spec.kind === "enum" || spec.kind === "string") return `"${spec.default}"`;
  return String(spec.default);
}

function formatParamType(spec: ParamSpec): string {
  if ((spec.kind === "number" || spec.kind === "int") && spec.unit) {
    return `${spec.kind} (${spec.unit})`;
  }
  return spec.kind;
}

function buildMinimalExample(def: NodeDef): Record<string, unknown> {
  const obj: Record<string, unknown> = { type: def.type };
  for (const [k, inp] of Object.entries(def.inputs)) {
    if (!inp.optional) obj[k] = `<${k} のノードID>`;
  }
  for (const [k, spec] of Object.entries(def.params)) {
    if (spec.kind === "notes") obj[k] = [{ at: 0, freq: "note('A4')", dur: 0.1 }];
    if (spec.kind === "file") obj[k] = "foley/sample.wav";
  }
  return obj;
}

function buildFullExample(def: NodeDef): Record<string, unknown> {
  const obj: Record<string, unknown> = { type: def.type };
  for (const [k, inp] of Object.entries(def.inputs)) {
    if (!inp.optional) obj[k] = `<${k} のノードID>`;
  }
  if (def.example) {
    for (const [k, v] of Object.entries(def.example)) obj[k] = v;
  }
  return obj;
}

export const VALUE_SYNTAX_GUIDE = [
  "値の書き方:",
  "  - 定数参照: params / vars の値を \"$名前\" で参照（例: \"$pitch\", \"$breakAt\"）。int 型・notes[].at・keys 時刻も定数式可（例: \"$seed + 1\", \"$breakAt * 0.75\"）。",
  "  - 計算変数 vars: トップレベル \"vars\": { \"breakAt\": \"clamp($stress * 0.21, 0, 0.35)\" } で共通式を一元化（vars 同士の参照可）。",
  "  - バリアント尺上書き: \"variants\": { \"short\": { \"audio\": { \"duration\": 0.75 }, \"size\": 0.5 } }",
  "  - アニメーション・変調（時刻はすべて秒、動○パラメータで使用可）:",
  '      tween: { "from": 180, "to": 45, "start": 0, "end": 0.08, "ease": "outExpo", "curve": "exp" }',
  '      keys:  { "keys": [[0, 400, "outExpo"], [0.06, 3600, "inQuad"], [0.28, 320]], "curve": "exp" }',
  '      mod:   { "mod": "cv1", "base": 600, "amount": 1800, "source": "wave", "curve": "linear" }',
  `      ease 14 種: ${EASE_NAMES.join(", ")}`,
  "  - 式（数値・音程・音量式）:",
  "      定数: PI, TAU, duration, sampleRate / 時間変数: s (秒), t (0〜1 正規化)",
  `      関数: ${EXPR_FUNCTION_NAMES.join(", ")}`,
  '      例: "semi($pitch, 7)", "note(\'E6\')", "db(-6)", "ms(15)", "440 + 20 * sin(t * TAU * 4)"',
].join("\n");

export function formatNodeDetailText(def: NodeDef): string {
  const lines: string[] = [];
  lines.push(`${def.type}`);
  lines.push(`  ${def.summary}`);
  const inputEntries = Object.entries(def.inputs);
  if (inputEntries.length > 0) {
    lines.push("  入力:");
    for (const [k, inp] of inputEntries) {
      lines.push(`    ${k.padEnd(10, " ")} ${(inp.optional ? "任意" : "必須")}  ${inp.doc}`);
    }
  }
  const paramEntries = Object.entries(def.params);
  if (paramEntries.length > 0) {
    lines.push("  パラメータ:");
    for (const [k, spec] of paramEntries) {
      const anim = spec.kind === "number" && spec.animatable !== false ? "動○" : "動×";
      const curveNote = spec.kind === "number" && spec.curve === "exp" ? " [既定exp]" : "";
      const aliasNote = spec.aliases && spec.aliases.length > 0 ? ` [別名: ${spec.aliases.join(", ")}]` : "";
      lines.push(
        `    ${k.padEnd(12, " ")} ${formatParamType(spec).padEnd(13, " ")} 既定:${formatParamDefault(spec).padEnd(10, " ")} ${anim}  範囲:${formatParamRange(spec)}${curveNote}${aliasNote}  ${spec.doc}`,
      );
    }
  }
  lines.push(`  最小例: ${JSON.stringify(buildMinimalExample(def))}`);
  if (def.example) {
    lines.push(`  使用例: ${JSON.stringify(buildFullExample(def))}`);
  }
  return lines.join("\n");
}

export function formatNodesMarkdown(nodes: readonly NodeDef[]): string {
  const lines: string[] = [];
  lines.push("# segraph ノード一覧");
  lines.push("");
  lines.push("このファイルはノード定義から自動生成されます（`pnpm docs:nodes`）。手で編集しないでください。");
  lines.push("");
  lines.push("## 値の書き方");
  lines.push("");
  lines.push("```text");
  lines.push(VALUE_SYNTAX_GUIDE);
  lines.push("```");
  lines.push("");
  lines.push("## 一覧");
  lines.push("");
  lines.push("| 種類 | 説明 |");
  lines.push("|---|---|");
  for (const def of nodes) {
    lines.push(`| \`${def.type}\` | ${def.summary} |`);
  }
  lines.push("");

  for (const def of nodes) {
    lines.push(`## \`${def.type}\``);
    lines.push("");
    lines.push(def.summary);
    lines.push("");
    const inputEntries = Object.entries(def.inputs);
    if (inputEntries.length > 0) {
      lines.push("### 入力");
      lines.push("");
      lines.push("| 名前 | 必須 | 説明 |");
      lines.push("|---|---|---|");
      for (const [k, inp] of inputEntries) {
        lines.push(`| \`${k}\` | ${inp.optional ? "任意" : "必須"} | ${inp.doc} |`);
      }
      lines.push("");
    }
    const paramEntries = Object.entries(def.params);
    if (paramEntries.length > 0) {
      lines.push("### パラメータ");
      lines.push("");
      lines.push("| 名前 | 型 | 既定 | 範囲 | 動 | 説明 |");
      lines.push("|---|---|---|---|---|---|");
      for (const [k, spec] of paramEntries) {
        const anim = spec.kind === "number" && spec.animatable !== false ? "○" : "×";
        const aliasDoc = spec.aliases && spec.aliases.length > 0 ? `（別名: ${spec.aliases.map((a) => `\`${a}\``).join(", ")}）` : "";
        lines.push(
          `| \`${k}\` | ${formatParamType(spec)} | \`${formatParamDefault(spec)}\` | ${formatParamRange(spec)} | ${anim} | ${spec.doc}${aliasDoc} |`,
        );
      }
      lines.push("");
    }
    if (def.example) {
      lines.push("```json");
      lines.push(JSON.stringify(buildFullExample(def), null, 2));
      lines.push("```");
      lines.push("");
    }
  }
  return lines.join("\n");
}
