// オフライン単一 HTML 人間キャリブレーション＆A/B 試聴レビュー画面（外部 URL ゼロ）
// Aizome ダーク配色で Web Audio 再生・モノラル／スマホ帯域模擬・ブラインド A/B 投票・calibration.jsonl 書き出しを備える。

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { PROTOCOL_SCHEMA_VERSION } from "./protocol.mjs";

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function toBase64IfExists(p) {
  if (!existsSync(p)) return null;
  return readFileSync(p).toString("base64");
}

function loadJsonl(p) {
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function collectIterAssets(runDir, iteration) {
  const renderDir = join(runDir, `iter-${iteration}`, "render");
  if (!existsSync(renderDir)) return [];
  const wavs = readdirSync(renderDir)
    .filter((f) => f.endsWith(".wav"))
    .sort();
  return wavs.map((wf) => {
    const stem = wf.replace(/\.wav$/, "");
    const variant = stem === "graph" ? "default" : stem.replace(/^graph-/, "");
    const sheetPath = join(renderDir, `${stem}.sheet.png`);
    const zoomPath = join(renderDir, `${stem}.zoom.sheet.png`);
    return {
      variant,
      wavBase64: toBase64IfExists(join(renderDir, wf)),
      sheetBase64: toBase64IfExists(sheetPath),
      zoomBase64: toBase64IfExists(zoomPath),
    };
  });
}

/**
 * 1 件または複数件の runDir から人間 A/B キャリブレーションレビュー HTML を生成する。
 */
export function buildReviewHtmlForRuns(runDirs, outPath, options = {}) {
  const { labels = [], unlabeledOnly = false } = options;
  const labelMap = new Map(
    (labels ?? []).map((l) => [
      `${l.runId}:${l.pairId ?? `iter-${l.baselineIteration}-vs-iter-${l.candidateIteration}`}`,
      l,
    ]),
  );
  const sections = [];

  for (const rawDir of runDirs) {
    const runDir = resolve(rawDir);
    const manifestPath = join(runDir, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const runId = manifest.runId ?? basename(runDir);
    const trace = loadJsonl(join(runDir, "trace.jsonl"));
    const frictionPath = join(runDir, "friction.json");
    const friction = existsSync(frictionPath) ? JSON.parse(readFileSync(frictionPath, "utf8")) : { items: [] };

    const iterations = trace.map((entry) => ({
      iteration: entry.iteration,
      hypothesis: entry.hypothesis ?? "",
      decision: entry.decision,
      gate1: entry.gate1,
      gate3: entry.gate3,
      assets: collectIterAssets(runDir, entry.iteration),
    }));

    const pairs = [];
    for (const entry of trace) {
      if (entry.gate3?.ab && typeof entry.gate3.ab.comparedAgainstIteration === "number") {
        const baseIter = entry.gate3.ab.comparedAgainstIteration;
        const candIter = entry.iteration;
        const pairId = `iter-${baseIter}-vs-iter-${candIter}`;
        const existingLabel = labelMap.get(`${runId}:${pairId}`) ?? null;
        if (unlabeledOnly && existingLabel) continue;
        const slotA = entry.gate3.ab.candidateSlot === "A" ? candIter : baseIter;
        const slotB = entry.gate3.ab.candidateSlot === "B" ? candIter : baseIter;
        const abCmpPath = join(runDir, "blind", `iter-${candIter}`, "ab-compare.png");
        pairs.push({
          pairId,
          candidateIteration: candIter,
          baselineIteration: baseIter,
          slotAIteration: slotA,
          slotBIteration: slotB,
          candidateSlot: entry.gate3.ab.candidateSlot,
          criticWinner: entry.gate3.ab.winner,
          criticBlindChoice: entry.gate3.ab.blindChoice,
          criticReason: entry.gate3.ab.reason,
          existingLabel,
          abCompareBase64: toBase64IfExists(abCmpPath),
        });
      }
    }

    if (unlabeledOnly && pairs.length === 0) continue;

    sections.push({
      runId,
      tool: manifest.tool ?? "segraph",
      perceptionMode: manifest.perceptionMode ?? "sheet_only",
      task: manifest.task,
      iterations,
      pairs,
      frictions: friction.items ?? [],
    });
  }

  const payloadJson = JSON.stringify({
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    sections,
  }).replaceAll("</", "<\\/");

  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>segraph Self-Improve Human Calibration Board</title>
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
    --bad: #f26d7d;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
  header { position: sticky; top: 0; z-index: 10; padding: 12px 20px; border-bottom: 1px solid var(--border); background: var(--surface); display: flex; flex-wrap: wrap; align-items: center; gap: 10px; justify-content: space-between; }
  h1 { margin: 0; font-size: 16px; letter-spacing: 0.03em; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  button.ctrl { background: var(--surface2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 12px; cursor: pointer; }
  button.ctrl.active { background: var(--accent); color: #07111e; border-color: var(--accent); font-weight: 700; }
  button.primary { background: var(--ok); color: #051812; border: none; border-radius: 6px; padding: 7px 12px; font-size: 12px; font-weight: 700; cursor: pointer; }
  main { padding: 18px 20px 60px; max-width: 1320px; margin: 0 auto; display: flex; flex-direction: column; gap: 22px; }
  .run-card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
  .run-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 8px; border-bottom: 1px solid var(--border); padding-bottom: 10px; }
  .prompt-box { background: #101927; border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; font-size: 13px; line-height: 1.55; }
  .rubric-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; font-size: 12px; color: var(--muted); }
  .rubric-item { background: #121c2c; border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; }
  .pair-box { background: #121b2a; border: 1px solid var(--border); border-radius: 8px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  .ab-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; }
  .slot-card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
  .play-row { display: flex; flex-wrap: wrap; gap: 6px; }
  .play-btn { background: var(--accent); color: #07111e; border: none; border-radius: 5px; padding: 6px 10px; font-size: 12px; font-weight: 700; cursor: pointer; }
  .vote-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-top: 6px; border-top: 1px dashed var(--border); }
  .vote-btn { background: var(--surface2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 11px; font-size: 12px; cursor: pointer; }
  .vote-btn.selected { background: var(--ok); color: #051812; border-color: var(--ok); font-weight: 700; }
  input.note { flex: 1; min-width: 220px; background: #0d1420; color: var(--text); border: 1px solid var(--border); border-radius: 5px; padding: 6px 9px; font-size: 12px; }
  select.rating { background: #0d1420; color: var(--text); border: 1px solid var(--border); border-radius: 5px; padding: 6px 8px; font-size: 12px; }
  .sheet-img { width: 100%; border-radius: 6px; border: 1px solid var(--border); margin-top: 6px; }
  .badge { display: inline-block; font-size: 11px; padding: 2px 7px; border-radius: 999px; background: var(--surface2); color: var(--muted); }
  .badge.ok { color: var(--ok); }
  .badge.warn { color: var(--warn); }
  .badge.bad { color: var(--bad); }
  .spoiler { filter: blur(6px); transition: filter 0.15s; user-select: none; }
  .spoiler.revealed { filter: none; user-select: auto; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--muted); }
  details { background: #101927; border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; }
  summary { cursor: pointer; font-size: 12px; color: var(--accent); font-weight: 600; }
</style>
</head>
<body>
<header>
  <h1>SEGRAPH SELF-IMPROVE HUMAN CALIBRATION <span class="mono">offline / zero-external-URL</span></h1>
  <div class="controls">
    <button class="ctrl active" id="btnBlind">ブラインドモード ON</button>
    <button class="ctrl" id="btnMono">モノラル模擬</button>
    <button class="ctrl" id="btnPhone">スマホ帯域 (300-3.4kHz)</button>
    <button class="ctrl" id="btnStop">再生停止</button>
    <button class="primary" id="btnExport">calibration.jsonl を書き出し (<span id="voteCount">0</span>)</button>
  </div>
</header>
<main id="root"></main>
<script>
(() => {
  const DATA = ${payloadJson};
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let ctx = null;
  let activeSrc = null;
  let blindMode = true;
  let monoMode = false;
  let phoneMode = false;
  const decodedCache = new Map();
  const votes = new Map();

  function ensureCtx() {
    if (!ctx) ctx = new AudioCtx();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  function stopAudio() {
    if (activeSrc) {
      try { activeSrc.stop(); } catch {}
      activeSrc = null;
    }
  }

  async function playBase64Wav(key, b64, loop = false) {
    if (!b64) return;
    stopAudio();
    const ac = ensureCtx();
    let buf = decodedCache.get(key);
    if (!buf) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      buf = await ac.decodeAudioData(bytes.buffer.slice(0));
      decodedCache.set(key, buf);
    }
    const src = ac.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    let node = src;
    if (monoMode) {
      const g = ac.createGain();
      g.channelCount = 1;
      g.channelCountMode = "explicit";
      node.connect(g);
      node = g;
    }
    if (phoneMode) {
      const hp = ac.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 300;
      const lp = ac.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3400;
      node.connect(hp);
      hp.connect(lp);
      node = lp;
    }
    node.connect(ac.destination);
    src.start();
    activeSrc = src;
  }

  function updateVoteCount() {
    document.getElementById("voteCount").textContent = String(votes.size);
  }

  function render() {
    const root = document.getElementById("root");
    root.innerHTML = "";
    if (DATA.sections.length === 0) {
      const empty = document.createElement("section");
      empty.className = "run-card";
      empty.innerHTML = \`
        <div class="run-head">
          <strong>対象ラン／未投票 A/B ペアはありません</strong>
          <span class="badge ok">キャリブレーション最新</span>
        </div>
        <div class="prompt-box">すべての A/B ペアが投票済み、または対象ランが存在しません。全ランを一覧する場合は <code>--unlabeled-only</code> を外して再生成してください。</div>
      \`;
      root.appendChild(empty);
      return;
    }
    for (const sec of DATA.sections) {
      const card = document.createElement("section");
      card.className = "run-card";
      const iterMap = new Map(sec.iterations.map((it) => [it.iteration, it]));
      const isLoop = Boolean(sec.task?.constraints?.loop);

      card.innerHTML = \`
        <div class="run-head">
          <div>
            <strong>\${sec.task?.title ?? sec.runId}</strong>
            <span class="badge">\${sec.task?.id ?? ""}</span>
            <span class="badge">\${sec.task?.difficulty ?? ""} / \${sec.task?.split ?? ""}</span>
            <span class="badge">mode: \${sec.perceptionMode}</span>
          </div>
          <div class="mono">runId: \${sec.runId} / iterations: \${sec.iterations.length} / frictions: \${sec.frictions.length}</div>
        </div>
        <div class="prompt-box">\${sec.task?.prompt ?? ""}</div>
        <div class="rubric-list">
          \${(sec.task?.rubric ?? []).map((r) => \`<div class="rubric-item"><strong>\${r.label} (\${Math.round(r.weight * 100)}%)</strong><br/>\${r.criteria}</div>\`).join("")}
        </div>
      \`;

      // A/B ペア比較
      for (const pair of sec.pairs) {
        const voteKey = \`\${sec.runId}:\${pair.pairId}\`;
        const curVote = votes.get(voteKey) ?? {
          schemaVersion: DATA.schemaVersion,
          tool: sec.tool,
          runId: sec.runId,
          taskId: sec.task.id,
          pairId: pair.pairId,
          candidateIteration: pair.candidateIteration,
          baselineIteration: pair.baselineIteration,
          humanChoiceSlot: null,
          humanWinner: null,
          humanRating: 4,
          pass: true,
          note: "",
        };

        const pairEl = document.createElement("div");
        pairEl.className = "pair-box";
        const iterA = iterMap.get(pair.slotAIteration);
        const iterB = iterMap.get(pair.slotBIteration);
        const revealed = !blindMode || curVote.humanChoiceSlot !== null;

        const renderSlot = (label, iterObj) => {
          const btns = (iterObj?.assets ?? [])
            .map((a) => \`<button class="play-btn" data-play="\${sec.runId}:\${iterObj.iteration}:\${a.variant}">▶ \${label} [\${a.variant}]</button>\`)
            .join("");
          const defAsset = iterObj?.assets?.find((a) => a.variant === "default") ?? iterObj?.assets?.[0];
          const sheetHtml = defAsset?.sheetBase64
            ? \`<details><summary>Audio Sheet (\${label})</summary><img class="sheet-img" src="data:image/png;base64,\${defAsset.sheetBase64}" /></details>\`
            : "";
          return \`
            <div class="slot-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>サンプル \${label}</strong>
                <span class="mono spoiler \${revealed ? "revealed" : ""}">iter-\${iterObj?.iteration} / Gate1=\${iterObj?.gate1?.minScore ?? "-"} / Critic=\${iterObj?.gate3?.weightedScore ?? "-"}</span>
              </div>
              <div class="play-row">\${btns}</div>
              \${sheetHtml}
            </div>
          \`;
        };

        pairEl.innerHTML = \`
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <div>
              <strong>ブラインド A/B 聴き比べ（\${pair.pairId}）</strong>
              \${pair.existingLabel ? \`<span class="badge ok">投票済 (Human: \${pair.existingLabel.humanWinner})</span>\` : \`<span class="badge warn">未投票</span>\`}
            </div>
            <span class="mono spoiler \${revealed ? "revealed" : ""}">Critic判定: \${pair.criticBlindChoice} (\${pair.criticWinner}) — \${pair.criticReason}</span>
          </div>
          <div class="ab-grid">
            \${renderSlot("A", iterA)}
            \${renderSlot("B", iterB)}
          </div>
          \${pair.abCompareBase64 ? \`<details><summary>A vs B 縦並びスペクトログラム比較 PNG</summary><img class="sheet-img" src="data:image/png;base64,\${pair.abCompareBase64}" /></details>\` : ""}
          <div class="vote-row">
            <span class="mono">どちらが良い？</span>
            <button class="vote-btn \${curVote.humanChoiceSlot === "A" ? "selected" : ""}" data-vote="A">A が良い</button>
            <button class="vote-btn \${curVote.humanChoiceSlot === "B" ? "selected" : ""}" data-vote="B">B が良い</button>
            <button class="vote-btn \${curVote.humanChoiceSlot === "tie" ? "selected" : ""}" data-vote="tie">引き分け</button>
            <select class="rating" data-rating>
              \${[5, 4, 3, 2, 1].map((n) => \`<option value="\${n}" \${curVote.humanRating === n ? "selected" : ""}>評価 \${n}/5</option>\`).join("")}
            </select>
            <select class="rating" data-pass>
              <option value="true" \${curVote.pass ? "selected" : ""}>合格 (PASS)</option>
              <option value="false" \${!curVote.pass ? "selected" : ""}>不合格 (FAIL)</option>
            </select>
            <input class="note" data-note placeholder="聴感メモ（例: 陶片の硬さは良いが余韻が少し長い）" value="\${curVote.note.replaceAll('"', "&quot;")}" />
          </div>
        \`;

        pairEl.querySelectorAll("[data-play]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const [, itNum, variant] = btn.dataset.play.split(":");
            const itObj = iterMap.get(Number(itNum));
            const asset = itObj?.assets?.find((a) => a.variant === variant);
            playBase64Wav(btn.dataset.play, asset?.wavBase64, isLoop);
          });
        });

        const saveVote = () => {
          if (!curVote.humanChoiceSlot) return;
          if (curVote.humanChoiceSlot === "tie") curVote.humanWinner = "tie";
          else curVote.humanWinner = curVote.humanChoiceSlot === pair.candidateSlot ? "candidate" : "baseline";
          curVote.labeledAt = new Date().toISOString();
          votes.set(voteKey, { ...curVote });
          updateVoteCount();
        };

        pairEl.querySelectorAll("[data-vote]").forEach((btn) => {
          btn.addEventListener("click", () => {
            curVote.humanChoiceSlot = btn.dataset.vote;
            saveVote();
            render();
          });
        });
        pairEl.querySelector("[data-rating]").addEventListener("change", (e) => {
          curVote.humanRating = Number(e.target.value);
          saveVote();
        });
        pairEl.querySelector("[data-pass]").addEventListener("change", (e) => {
          curVote.pass = e.target.value === "true";
          saveVote();
        });
        pairEl.querySelector("[data-note]").addEventListener("input", (e) => {
          curVote.note = e.target.value;
          saveVote();
        });

        card.appendChild(pairEl);
      }

      // 単発ラン（pairs=0）でも聴取できるように最新反復の試聴ボタンを表示
      if (sec.pairs.length === 0 && sec.iterations.length > 0) {
        const latest = sec.iterations[sec.iterations.length - 1];
        const soloBox = document.createElement("div");
        soloBox.className = "pair-box";
        const btns = (latest.assets ?? [])
          .map((a) => \`<button class="play-btn" data-solo="\${sec.runId}:\${latest.iteration}:\${a.variant}">▶ iter-\${latest.iteration} [\${a.variant}]</button>\`)
          .join("");
        soloBox.innerHTML = \`
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <strong>最新反復 単独試聴（iter-\${latest.iteration}）</strong>
            <span class="mono">Gate1=\${latest.gate1?.minScore ?? "-"} / Critic=\${latest.gate3?.verdict ?? "-"} (\${latest.gate3?.weightedScore ?? "-"})</span>
          </div>
          <div class="play-row">\${btns}</div>
        \`;
        soloBox.querySelectorAll("[data-solo]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const [, itNum, variant] = btn.dataset.solo.split(":");
            const itObj = iterMap.get(Number(itNum));
            const asset = itObj?.assets?.find((a) => a.variant === variant);
            playBase64Wav(btn.dataset.solo, asset?.wavBase64, isLoop);
          });
        });
        card.appendChild(soloBox);
      }

      // 全反復トレース詳細
      const traceDet = document.createElement("details");
      traceDet.innerHTML = \`
        <summary>全反復トレース＆摩擦ログ（\${sec.iterations.length} 反復 / \${sec.frictions.length} 摩擦）</summary>
        <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          \${sec.iterations.map((it) => \`
            <div style="padding:8px;background:var(--surface);border:1px solid var(--border);border-radius:6px;">
              <strong>iter-\${it.iteration}</strong>
              <span class="badge \${it.gate1?.passed ? "ok" : "bad"}">Gate1 \${it.gate1?.passed ? "PASS" : "FAIL"} (min \${it.gate1?.minScore ?? 0})</span>
              <span class="badge \${it.gate3?.verdict === "pass" ? "ok" : "warn"}">Critic \${it.gate3?.verdict ?? "-"} (\${it.gate3?.weightedScore ?? "-"})</span>
              <span class="badge">decision: \${it.decision}</span>
              <div style="margin-top:4px;color:var(--muted);">仮説: \${it.hypothesis || "-"}</div>
              <div style="margin-top:4px;">Critic所見: \${it.gate3?.audioEvidence ?? "-"}</div>
            </div>
          \`).join("")}
          \${sec.frictions.length > 0 ? \`
            <div style="padding:8px;background:#191625;border:1px solid var(--border);border-radius:6px;">
              <strong>記録された摩擦項目</strong>
              <ul>
                \${sec.frictions.map((f) => \`<li><code>[\${f.category} / \${f.suggestedLayer} / \${f.severity}]</code> <strong>\${f.clusterKey}</strong>: \${f.summary}</li>\`).join("")}
              </ul>
            </div>
          \` : ""}
        </div>
      \`;
      card.appendChild(traceDet);
      root.appendChild(card);
    }
  }

  document.getElementById("btnBlind").addEventListener("click", (e) => {
    blindMode = !blindMode;
    e.target.classList.toggle("active", blindMode);
    e.target.textContent = blindMode ? "ブラインドモード ON" : "ブラインドモード OFF";
    render();
  });
  document.getElementById("btnMono").addEventListener("click", (e) => {
    monoMode = !monoMode;
    e.target.classList.toggle("active", monoMode);
  });
  document.getElementById("btnPhone").addEventListener("click", (e) => {
    phoneMode = !phoneMode;
    e.target.classList.toggle("active", phoneMode);
  });
  document.getElementById("btnStop").addEventListener("click", stopAudio);
  document.getElementById("btnExport").addEventListener("click", () => {
    const lines = [...votes.values()].map((v) => {
      const { humanChoiceSlot, ...clean } = v;
      return JSON.stringify(clean);
    });
    const blob = new Blob([lines.join("\\n") + (lines.length ? "\\n" : "")], { type: "application/x-ndjson" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "calibration.jsonl";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  render();
})();
</script>
</body>
</html>`;

  writeFileSync(outPath, html, "utf8");
  const pairCount = sections.reduce((acc, s) => acc + s.pairs.length, 0);
  return { outPath, runCount: sections.length, pairCount };
}
