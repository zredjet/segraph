// segraph preview <file|dir>... [--out <file.html>] [--interactive] [--fx <file.fx.json|sheet.json>]
//   [--variant <name[:k=v,...]>]... [--all-variants]
// 外部通信ゼロ・単一 HTML サウンドボードを生成する（Phase 4）。
// Web Audio API で即再生・1..9 キー操作・連打/ランダムピッチ・BGM 重ね・モノラル/スマホ帯域・Audio Sheet 表示・fxgraph イベント同期対応。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  analyzeAudio,
  analyzeMotionAudioCorrespondence,
  encodeWav,
  evaluateAudioScore,
  hasActiveNoteSequencer,
  renderAudioSheetRgba,
  renderGraph,
  validateText,
} from "@segraph/core";
import { createFsAudioLoader } from "../audioLoader";
import { createFsMotionLoader } from "../motionLoader";
import { createFsPartLoader } from "../partLoader";
import { formatCliError, formatIssue } from "../format";
import { loadFxTimeline, type FxSyncTimeline } from "../fxsync";
import { encodePng } from "../png";
import { parseVariantFlags, resolveVariantsForGraph } from "../variants";
import { collectGraphFiles, inferCategory, stemOf } from "./render";

interface PreviewCardData {
  readonly id: string;
  readonly description: string;
  readonly category: string;
  readonly durationMs: number;
  readonly loop: boolean;
  readonly lufs: number;
  readonly truePeakDbtp: number;
  readonly monoLossDb: number;
  readonly phoneLossDb: number;
  readonly score: number;
  readonly grade: string;
  readonly warnings: string[];
  readonly wavBase64: string;
  readonly sheetBase64: string;
}

function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function buildSoundboardHtml(cards: readonly PreviewCardData[], fxTimeline?: FxSyncTimeline): string {
  const payloadJson = JSON.stringify({ cards, fxTimeline: fxTimeline ?? null }).replaceAll("</", "<\\/");
  const title = fxTimeline ? `segraph Soundboard + ${fxTimeline.source}` : "segraph Soundboard";

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg: #0f1722;
    --surface: #172233;
    --surface2: #1f2d42;
    --border: #2c3e59;
    --text: #e6edf5;
    --muted: #93a7c2;
    --accent: #4aa3ff;
    --ok: #3ad29f;
    --warn: #f3b54a;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
  header { padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--surface); display: flex; flex-wrap: wrap; align-items: center; gap: 12px; justify-content: space-between; }
  h1 { margin: 0; font-size: 16px; letter-spacing: 0.04em; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  button.ctrl { background: var(--surface2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 12px; cursor: pointer; }
  button.ctrl.active { background: var(--accent); color: #07111e; border-color: var(--accent); font-weight: 600; }
  main { padding: 18px 20px; max-width: 1320px; margin: 0 auto; }
  .fxbar { margin-bottom: 16px; padding: 12px 14px; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; }
  .fxbar-title { font-size: 12px; color: var(--muted); margin-bottom: 8px; }
  .fx-track { position: relative; height: 28px; background: #0a1018; border-radius: 4px; border: 1px solid var(--border); }
  .fx-ev { position: absolute; top: 2px; bottom: 2px; border-left: 2px solid var(--warn); padding-left: 4px; font-size: 10px; color: var(--warn); white-space: nowrap; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 12px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 8px; transition: border-color 0.12s; }
  .card.playing { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  .card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .card-id { font-weight: 700; font-size: 14px; }
  .badge { font-size: 11px; padding: 2px 6px; border-radius: 4px; background: var(--surface2); color: var(--muted); }
  .badge.ok { color: var(--ok); }
  .badge.warn { color: var(--warn); }
  .desc { font-size: 12px; color: var(--muted); min-height: 18px; }
  .metrics { font-size: 11px; font-family: ui-monospace, SFMono-Regular, monospace; color: var(--muted); display: flex; flex-wrap: wrap; gap: 8px; }
  .actions { display: flex; gap: 6px; }
  .play-btn { flex: 1; background: var(--accent); color: #07111e; border: none; border-radius: 6px; padding: 7px 10px; font-weight: 700; font-size: 12px; cursor: pointer; }
  .sub-btn { background: var(--surface2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 7px 9px; font-size: 11px; cursor: pointer; }
  .sheet-img { width: 100%; border-radius: 4px; border: 1px solid var(--border); display: none; margin-top: 4px; }
  .sheet-img.open { display: block; }
</style>
</head>
<body>
<header>
  <h1>SEGRAPH SOUNDBOARD <span style="color:var(--muted);font-weight:400;font-size:12px;">(キー 1〜9 で即再生 / Space で停止)</span></h1>
  <div class="controls">
    <button class="ctrl" id="btnJitter">ランダムピッチ (±0.6st)</button>
    <button class="ctrl" id="btnMono">モノラル模擬</button>
    <button class="ctrl" id="btnPhone">スマホ帯域 (300-3.4kHz)</button>
    <button class="ctrl" id="btnBgm">BGM風ベッド重ね</button>
    <button class="ctrl" id="btnSheets">Audio Sheet 全表示</button>
    <button class="ctrl" id="btnStop">全停止</button>
  </div>
</header>
<main>
  <div id="fxContainer"></div>
  <div class="grid" id="grid"></div>
</main>
<script>
(() => {
  const DATA = ${payloadJson};
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let ctx = null;
  const buffers = new Map();
  const activeLoops = new Map();
  let bgmNode = null;

  const state = { jitter: false, mono: false, phone: false, bgm: false, showSheets: false };

  function ensureCtx() {
    if (!ctx) ctx = new AudioCtx();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  function b64ToBuf(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  async function getBuffer(card) {
    if (buffers.has(card.id)) return buffers.get(card.id);
    const c = ensureCtx();
    const decoded = await c.decodeAudioData(b64ToBuf(card.wavBase64));
    buffers.set(card.id, decoded);
    return decoded;
  }

  function connectOutput(src) {
    const c = ensureCtx();
    let tail = src;
    if (state.phone) {
      const hp = c.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 300;
      const lp = c.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3400;
      tail.connect(hp);
      hp.connect(lp);
      tail = lp;
    }
    const gain = c.createGain();
    gain.gain.value = 0.92;
    if (state.mono) {
      gain.channelCount = 1;
      gain.channelCountMode = "explicit";
    }
    tail.connect(gain);
    gain.connect(c.destination);
  }

  async function playCard(card, el) {
    const c = ensureCtx();
    if (card.loop && activeLoops.has(card.id)) {
      activeLoops.get(card.id).stop();
      activeLoops.delete(card.id);
      el.classList.remove("playing");
      return;
    }
    const buf = await getBuffer(card);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = card.loop;
    if (state.jitter && !card.loop) {
      src.playbackRate.value = Math.pow(2, ((Math.random() * 2 - 1) * 0.6) / 12);
    }
    connectOutput(src);
    src.start();
    el.classList.add("playing");
    if (card.loop) {
      activeLoops.set(card.id, src);
    } else {
      src.onended = () => el.classList.remove("playing");
    }
  }

  function toggleBgm() {
    const c = ensureCtx();
    if (bgmNode) {
      bgmNode.stop();
      bgmNode = null;
      state.bgm = false;
      return;
    }
    const len = c.sampleRate * 2;
    const b = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        lp = lp * 0.96 + (Math.random() * 2 - 1) * 0.04;
        d[i] = lp * 0.65 + Math.sin((2 * Math.PI * 110 * i) / c.sampleRate) * 0.08;
      }
    }
    const src = c.createBufferSource();
    src.buffer = b;
    src.loop = true;
    const g = c.createGain();
    g.gain.value = 0.35;
    src.connect(g).connect(c.destination);
    src.start();
    bgmNode = src;
    state.bgm = true;
  }

  if (DATA.fxTimeline) {
    const fx = DATA.fxTimeline;
    const box = document.getElementById("fxContainer");
    const markers = fx.events.map((ev) => {
      const pct = Math.min(98, (ev.timeMs / Math.max(1, fx.durationMs)) * 100);
      return '<div class="fx-ev" style="left:' + pct.toFixed(1) + '%">' + ev.name + ' (' + ev.timeMs + 'ms)</div>';
    }).join("");
    box.innerHTML = '<div class="fxbar"><div class="fxbar-title">fxgraph 同期タイムライン: ' + fx.source + ' (' + fx.frames + 'f @ ' + fx.fps + 'fps / ' + fx.durationMs + 'ms)</div><div class="fx-track">' + markers + '</div></div>';
  }

  const grid = document.getElementById("grid");
  const cardEls = [];
  DATA.cards.forEach((card, idx) => {
    const el = document.createElement("div");
    el.className = "card";
    const keyHint = idx < 9 ? '[' + (idx + 1) + '] ' : '';
    const badgeCls = card.warnings.length === 0 ? "ok" : "warn";
    el.innerHTML =
      '<div class="card-head">' +
        '<span class="card-id">' + keyHint + card.id + '</span>' +
        '<span class="badge ' + badgeCls + '">' + card.grade + ' ' + card.score + ' / ' + (card.loop ? 'LOOP' : card.durationMs + 'ms') + '</span>' +
      '</div>' +
      '<div class="desc">' + card.description + '</div>' +
      '<div class="metrics">' +
        '<span>LUFS ' + card.lufs + '</span>' +
        '<span>TP ' + card.truePeakDbtp + '</span>' +
        '<span>Mono -' + card.monoLossDb + 'dB</span>' +
        '<span>Phone -' + card.phoneLossDb + 'dB</span>' +
      '</div>' +
      '<div class="actions">' +
        '<button class="play-btn">' + (card.loop ? 'ループ再生 / 停止' : '再生') + '</button>' +
        '<button class="sub-btn burst-btn">連打×4</button>' +
        '<button class="sub-btn sheet-btn">Sheet</button>' +
      '</div>' +
      '<img class="sheet-img" src="data:image/png;base64,' + card.sheetBase64 + '" alt="' + card.id + '" />';
    el.querySelector(".play-btn").addEventListener("click", () => playCard(card, el));
    el.querySelector(".burst-btn").addEventListener("click", () => {
      for (let k = 0; k < 4; k++) setTimeout(() => playCard(card, el), k * 150);
    });
    const img = el.querySelector(".sheet-img");
    el.querySelector(".sheet-btn").addEventListener("click", () => img.classList.toggle("open"));
    grid.appendChild(el);
    cardEls.push({ card, el, img });
  });

  const bindToggle = (id, key, onClick) => {
    const btn = document.getElementById(id);
    btn.addEventListener("click", () => {
      if (onClick) onClick();
      else state[key] = !state[key];
      btn.classList.toggle("active", Boolean(state[key]));
    });
  };
  bindToggle("btnJitter", "jitter");
  bindToggle("btnMono", "mono");
  bindToggle("btnPhone", "phone");
  bindToggle("btnBgm", "bgm", () => toggleBgm());
  bindToggle("btnSheets", "showSheets", () => {
    state.showSheets = !state.showSheets;
    for (const item of cardEls) item.img.classList.toggle("open", state.showSheets);
  });
  document.getElementById("btnStop").addEventListener("click", () => {
    for (const [, src] of activeLoops) src.stop();
    activeLoops.clear();
    for (const item of cardEls) item.el.classList.remove("playing");
    if (bgmNode) {
      bgmNode.stop();
      bgmNode = null;
      state.bgm = false;
      document.getElementById("btnBgm").classList.remove("active");
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === " ") {
      e.preventDefault();
      document.getElementById("btnStop").click();
      return;
    }
    const n = Number(e.key);
    if (n >= 1 && n <= 9 && cardEls[n - 1]) {
      playCard(cardEls[n - 1].card, cardEls[n - 1].el);
    }
  });
})();
</script>
</body>
</html>
`;
}

export function runPreview(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        interactive: { type: "boolean", default: true },
        fx: { type: "string" },
        variant: { type: "string", multiple: true, default: [] },
        "all-variants": { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(
      formatCliError(
        "E_ARGS",
        "preview",
        `引数が不正です: ${(err as Error).message}`,
        "segraph preview <file|dir>... [--out out/soundboard.html] [--all-variants] [--variant <name>] [--interactive] [--fx <file.fx.json>]",
      ),
    );
    return 1;
  }

  if (parsed.positionals.length === 0) {
    console.error(formatCliError("E_ARGS", "preview", "プレビューするグラフファイルまたはフォルダを指定してください。", "segraph preview samples/ --out out/soundboard.html"));
    return 1;
  }

  const parsedVariants = parseVariantFlags(parsed.values.variant);
  if (parsedVariants.error) {
    console.error(formatCliError("E_ARGS", "--variant", parsedVariants.error));
    return 1;
  }
  const allGraphVariants = parsed.values["all-variants"];

  const collected = collectGraphFiles(parsed.positionals);
  if (collected.error) {
    console.error(collected.error);
    return 1;
  }

  let fxTimeline: FxSyncTimeline | undefined;
  if (parsed.values.fx !== undefined) {
    const loadedFx = loadFxTimeline(parsed.values.fx);
    if (loadedFx.error) {
      console.error(formatCliError("E_FILE", parsed.values.fx, loadedFx.error));
      return 1;
    }
    fxTimeline = loadedFx.timeline;
  }

  const cards: PreviewCardData[] = [];
  for (const filePath of collected.files) {
    const baseId = stemOf(filePath);
    const text = readFileSync(filePath, "utf8");
    const audioLoader = createFsAudioLoader(filePath);
    const partLoader = createFsPartLoader(filePath);
    const motionLoader = createFsMotionLoader(filePath);
    const initial = validateText(text, { audioLoader, partLoader, motionLoader });
    const errors = initial.issues.filter((i) => i.severity === "error");
    if (errors.length > 0 || !initial.graph) {
      for (const e of errors) console.error(formatIssue(e));
      return 1;
    }

    const resolvedVars = resolveVariantsForGraph(
      initial.graph,
      {},
      parsedVariants.variants,
      allGraphVariants,
    );
    if (resolvedVars.error) {
      console.error(formatCliError("E_ARGS", "--variant", resolvedVars.error));
      return 1;
    }

    for (const vItem of resolvedVars.items) {
      const hasOv = Object.keys(vItem.overrides).length > 0;
      const compiled = hasOv || vItem.durationOverride !== undefined
        ? validateText(text, {
            ...(hasOv ? { overrides: vItem.overrides } : {}),
            ...(vItem.durationOverride !== undefined ? { durationOverride: vItem.durationOverride } : {}),
            audioLoader,
            partLoader,
            motionLoader,
            skipParamRangeCheck: true,
          })
        : initial;
      const vErrors = compiled.issues.filter((i) => i.severity === "error");
      if (vErrors.length > 0 || !compiled.graph) {
        for (const e of vErrors) console.error(formatIssue(e));
        return 1;
      }

      const graph = compiled.graph;
      const id = vItem.name ? `${baseId}-${vItem.name}` : baseId;
      const rendered = renderGraph(graph, { audioLoader });
      const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, graph.audio, {
        tonalGraph: hasActiveNoteSequencer(graph),
      });
      const scored = evaluateAudioScore(stats);
      const wavBytes = encodeWav(rendered.buffer, graph.audio.sampleRate, graph.audio.channels, 16);
      const motionCorr = graph.motion
        ? analyzeMotionAudioCorrespondence(graph.motion, rendered.buffer, graph.audio.sampleRate)
        : null;
      const sheetRgba = motionCorr
        ? renderAudioSheetRgba(id, rendered.buffer, stats, rendered.markers, { motion: motionCorr })
        : renderAudioSheetRgba(id, rendered.buffer, stats, rendered.markers);
      const sheetPng = encodePng(sheetRgba.width, sheetRgba.height, sheetRgba.data);
      const descBase = graph.description ?? "";
      const description = vItem.name
        ? `[variant: ${vItem.name}]${descBase ? ` ${descBase}` : ""}`
        : allGraphVariants && graph.variants && Object.keys(graph.variants).length > 0
          ? `[default]${descBase ? ` ${descBase}` : ""}`
          : descBase;

      cards.push({
        id,
        description,
        category: inferCategory(id, graph.audio.loop),
        durationMs: Math.round(graph.audio.duration * 1000),
        loop: graph.audio.loop,
        lufs: stats.summary.lufs,
        truePeakDbtp: stats.summary.truePeakDbtp,
        monoLossDb: stats.summary.monoLossDb,
        phoneLossDb: stats.summary.phoneLossDb,
        score: scored.score,
        grade: scored.grade,
        warnings: stats.warnings.map((w) => w.code),
        wavBase64: Buffer.from(wavBytes).toString("base64"),
        sheetBase64: Buffer.from(sheetPng).toString("base64"),
      });
    }
  }

  const outPath = resolve(parsed.values.out ?? "out/soundboard.html");
  mkdirSync(dirname(outPath), { recursive: true });
  const html = buildSoundboardHtml(cards, fxTimeline);
  writeFileSync(outPath, html, "utf8");
  console.log(`preview soundboard (${cards.length} SEs${fxTimeline ? ` + fx:${fxTimeline.source}` : ""}) -> ${outPath}`);
  return 0;
}
