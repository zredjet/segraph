// CST 最小差分による安全な音響警告自動修復エンジン（CLI `segraph fix` と GUI エディタの両方から共有）。

import { analyzeAudio, hasActiveNoteSequencer } from "../dsp/analyze";
import { renderGraph } from "../dsp/render";
import { validateText, type CompileOptions } from "../graph/compile";
import type { DecodedAudio } from "../graph/types";
import { addNode, connectInput, setNodeValue } from "./ops";

export interface AutoFixOptions {
  audioLoader?: CompileOptions["audioLoader"];
  partLoader?: CompileOptions["partLoader"];
  motionLoader?: CompileOptions["motionLoader"];
  motionAsset?: CompileOptions["motionAsset"];
  audioAssets?: Readonly<Record<string, DecodedAudio>>;
}

export interface AutoFixResult {
  readonly text: string;
  readonly changed: boolean;
  readonly actions: readonly string[];
  readonly warningsBefore: readonly string[];
  readonly warningsAfter: readonly string[];
  readonly error?: string;
}

export function autoFixGraphText(origText: string, options: AutoFixOptions = {}): AutoFixResult {
  const compileOpts: CompileOptions = {
    ...(options.audioLoader ? { audioLoader: options.audioLoader } : {}),
    ...(options.partLoader ? { partLoader: options.partLoader } : {}),
    ...(options.motionLoader ? { motionLoader: options.motionLoader } : {}),
    ...(options.motionAsset ? { motionAsset: options.motionAsset } : {}),
  };
  const renderOpts = {
    ...(options.audioLoader ? { audioLoader: options.audioLoader } : {}),
    ...(options.audioAssets ? { audioAssets: options.audioAssets } : {}),
  };

  const initial = validateText(origText, compileOpts);
  const errors = initial.issues.filter((i) => i.severity === "error");
  if (errors.length > 0 || !initial.graph) {
    return {
      text: origText,
      changed: false,
      actions: [],
      warningsBefore: [],
      warningsAfter: [],
      error: errors[0]?.message ?? "検証エラーのため自動修復できません",
    };
  }

  const beforeRendered = renderGraph(initial.graph, renderOpts);
  const beforeStats = analyzeAudio(beforeRendered.buffer, beforeRendered.stereoBeforeMono, initial.graph.audio, {
    tonalGraph: hasActiveNoteSequencer(initial.graph),
  });
  const warnBefore = beforeStats.warnings.map((w) => w.code);
  const warnSet = new Set(warnBefore);
  const actions: string[] = [];
  let curText = origText;

  const ensureLimiter = (): string => {
    const curComp = validateText(curText, compileOpts);
    const g = curComp.graph!;
    const srcNode = g.nodes[g.outputSource];
    if (srcNode && srcNode.type === "dyn.limiter") {
      return srcNode.id;
    }
    const added = addNode(curText, "dyn.limiter", {
      id: g.nodes.limit ? undefined : "limit",
      values: {
        in: g.outputSource,
        ceiling: -1.5,
        release: 0.045,
        dcBlock: true,
        ...(g.audio.loop ? { fadeOut: 0 } : { fadeOut: 0.05 }),
      },
    });
    curText = added.text;
    for (const outNode of g.outputs) {
      curText = connectInput(curText, outNode.id, "in", added.id);
    }
    actions.push(`出力直前に dyn.limiter ("${added.id}") を挿入`);
    return added.id;
  };

  try {
    // 1. クリップ / トゥルーピーク超過 / DC オフセット
    if (warnSet.has("W_CLIPPING") || warnSet.has("W_DC_OFFSET")) {
      const limId = ensureLimiter();
      if (warnSet.has("W_CLIPPING")) {
        curText = setNodeValue(curText, limId, "ceiling", -1.5);
        actions.push(`${limId}.ceiling を -1.5 dB へ引き下げ`);
      }
      if (warnSet.has("W_DC_OFFSET")) {
        curText = setNodeValue(curText, limId, "dcBlock", true);
        actions.push(`${limId}.dcBlock を true に設定`);
      }
    }

    // 2. 末尾ブツ切れ（非ループ時）
    if (warnSet.has("W_CLICK_END") && !initial.graph.audio.loop) {
      const limId = ensureLimiter();
      const safeFade = Math.min(0.08, Math.max(0.025, Math.round(initial.graph.audio.duration * 0.14 * 1000) / 1000));
      curText = setNodeValue(curText, limId, "fadeOut", safeFade);
      actions.push(`${limId}.fadeOut を ${safeFade}s に設定（末尾ブツ切れ防止）`);
    }

    // 3. 先頭クリック
    if (warnSet.has("W_CLICK_START") && !initial.graph.audio.loop) {
      const curG = validateText(curText, compileOpts).graph!;
      for (const node of Object.values(curG.nodes)) {
        if (node.type === "env.adsr" || node.type === "env.decay") {
          const att = node.params.attack;
          if (att && att.kind === "const" && att.value < 0.002) {
            curText = setNodeValue(curText, node.id, "attack", 0.002);
            actions.push(`${node.id}.attack を 0.002s に引き上げ（先頭クリック防止）`);
          }
        }
      }
    }

    // 4. 先頭無音（mix.layers の最小オフセットを 0 に詰める）
    if (warnSet.has("W_LEADING_SILENCE") && !initial.graph.audio.loop) {
      const curG = validateText(curText, compileOpts).graph!;
      for (const node of Object.values(curG.nodes)) {
        if (node.type === "mix.layers") {
          const offsets: { slot: number; val: number }[] = [];
          for (let k = 1; k <= 16; k++) {
            if (!node.inputs[`in${k}`]) continue;
            const off = node.params[`offset${k}`];
            offsets.push({ slot: k, val: off && off.kind === "const" ? off.value : 0 });
          }
          const minOff = offsets.reduce((m, o) => Math.min(m, o.val), Infinity);
          if (Number.isFinite(minOff) && minOff > 0.003) {
            for (const o of offsets) {
              const shifted = Math.max(0, Math.round((o.val - minOff) * 10000) / 10000);
              curText = setNodeValue(curText, node.id, `offset${o.slot}`, shifted);
            }
            actions.push(`${node.id} の各層 offset を -${Math.round(minOff * 1000)}ms 前詰め（先頭無音解消）`);
          }
        }
      }
    }

    // 5. 位相打ち消し（W_PHASE_CANCEL）
    if (warnSet.has("W_PHASE_CANCEL")) {
      const curG = validateText(curText, compileOpts).graph!;
      let touchedWidth = false;
      for (const node of Object.values(curG.nodes)) {
        if (node.type === "space.width") {
          curText = setNodeValue(curText, node.id, "haasMs", 0);
          curText = setNodeValue(curText, node.id, "width", 0.9);
          curText = setNodeValue(curText, node.id, "monoBelow", 180);
          actions.push(`${node.id} の haasMs=0 / width=0.9 / monoBelow=180 へ調整（位相打ち消し軽減）`);
          touchedWidth = true;
        }
      }
      if (!touchedWidth) {
        const added = addNode(curText, "space.width", {
          values: { in: curG.outputSource, width: 0.85, monoBelow: 180, haasMs: 0 },
        });
        curText = added.text;
        for (const outNode of curG.outputs) {
          curText = connectInput(curText, outNode.id, "in", added.id);
        }
        actions.push(`space.width ("${added.id}") を挿入して低域モノラル化・ステレオ幅を整理`);
      }
    }
  } catch (err) {
    return {
      text: origText,
      changed: false,
      actions,
      warningsBefore: warnBefore,
      warningsAfter: warnBefore,
      error: (err as Error).message,
    };
  }

  const changed = curText !== origText;
  if (!changed) {
    return {
      text: origText,
      changed: false,
      actions,
      warningsBefore: warnBefore,
      warningsAfter: warnBefore,
    };
  }

  const verified = validateText(curText, compileOpts);
  if (verified.issues.some((i) => i.severity === "error") || !verified.graph) {
    return {
      text: origText,
      changed: false,
      actions,
      warningsBefore: warnBefore,
      warningsAfter: warnBefore,
      error: "自動修復後の検証でエラーになったため変更を破棄しました",
    };
  }

  const afterRen = renderGraph(verified.graph, renderOpts);
  const warnAfter = analyzeAudio(afterRen.buffer, afterRen.stereoBeforeMono, verified.graph.audio, {
    tonalGraph: hasActiveNoteSequencer(verified.graph),
  }).warnings.map((w) => w.code);
  return {
    text: curText,
    changed: true,
    actions,
    warningsBefore: warnBefore,
    warningsAfter: warnAfter,
  };
}
