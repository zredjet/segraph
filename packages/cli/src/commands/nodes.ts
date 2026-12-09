// segraph nodes [<type>...] [--query <keyword>] [--category <cat>] [--loop-only] [--json] [--all] [--markdown]

import { parseArgs } from "node:util";
import { NODE_LIST, getNodeDef, isLoopFriendlyNode, matchesNodeQuery, suggest } from "@segraph/core";
import { VALUE_SYNTAX_GUIDE, formatCliError, formatNodeDetailText, formatNodesMarkdown } from "../format";

export function runNodes(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean", default: false },
        all: { type: "boolean", default: false },
        markdown: { type: "boolean", default: false },
        query: { type: "string", short: "q" },
        category: { type: "string", short: "c" },
        "loop-only": { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "",
        `引数が不正です: ${(err as Error).message}`,
        "segraph nodes [<type>...] [--query <keyword>] [--category <cat>] [--loop-only] [--json] [--all] [--markdown]",
      ),
    );
    return 1;
  }

  if (parsed.values.markdown) {
    console.log(formatNodesMarkdown(NODE_LIST));
    return 0;
  }

  const query = parsed.values.query ?? "";
  const category = (parsed.values.category ?? "").trim().toLowerCase();
  const loopOnly = parsed.values["loop-only"];

  const filteredList = NODE_LIST.filter((def) => {
    if (category && !def.type.toLowerCase().startsWith(`${category}.`) && def.type.toLowerCase() !== category) return false;
    if (loopOnly && !isLoopFriendlyNode(def)) return false;
    if (query && !matchesNodeQuery(def, query)) return false;
    return true;
  });

  const requested = parsed.positionals;

  if (parsed.values.all) {
    if (parsed.values.json) {
      console.log(JSON.stringify(filteredList.map(serializeNode), null, 2));
      return 0;
    }
    console.log(VALUE_SYNTAX_GUIDE);
    console.log("");
    for (const def of filteredList) {
      console.log(formatNodeDetailText(def));
      console.log("");
    }
    return 0;
  }

  if (requested.length === 0) {
    if (parsed.values.json) {
      console.log(
        JSON.stringify(
          filteredList.map((d) => ({ type: d.type, summary: d.summary, loopFriendly: isLoopFriendlyNode(d) })),
          null,
          2,
        ),
      );
      return 0;
    }
    if (filteredList.length === 0) {
      console.log("一致するノードが見つかりません。");
      return 0;
    }
    const maxLen = Math.max(...filteredList.map((d) => d.type.length));
    for (const def of filteredList) {
      const loopTag = isLoopFriendlyNode(def) ? "[LOOP] " : "       ";
      const prefix = query || category || loopOnly ? loopTag : "";
      console.log(`${def.type.padEnd(maxLen + 2, " ")}${prefix}${def.summary}`);
    }
    console.log("");
    if (query || category || loopOnly) {
      console.log(`検索結果: ${filteredList.length} / ${NODE_LIST.length} ノード`);
    }
    console.log("詳細を見る: segraph nodes <type> [<type>...]");
    return 0;
  }

  const defs = [];
  for (const type of requested) {
    const def = getNodeDef(type);
    if (!def) {
      const cand = suggest(type, NODE_LIST.map((d) => d.type));
      console.error(
        formatCliError(
          "E_UNKNOWN_TYPE",
          type,
          `未知のノード種類 "${type}" です。使える種類: ${NODE_LIST.map((d) => d.type).join(", ")}。`,
          cand ? `"${cand}" を使う。` : undefined,
        ),
      );
      return 1;
    }
    defs.push(def);
  }

  if (parsed.values.json) {
    console.log(JSON.stringify(defs.map(serializeNode), null, 2));
    return 0;
  }

  for (const def of defs) {
    console.log(formatNodeDetailText(def));
    console.log("");
  }
  console.log(VALUE_SYNTAX_GUIDE);
  return 0;
}

function serializeNode(def: (typeof NODE_LIST)[number]): Record<string, unknown> {
  return {
    type: def.type,
    summary: def.summary,
    loopFriendly: isLoopFriendlyNode(def),
    ...(def.output ? { output: true } : {}),
    inputs: def.inputs,
    params: def.params,
    ...(def.example ? { example: def.example } : {}),
  };
}
