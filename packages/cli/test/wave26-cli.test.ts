import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analyzeAudio,
  analyzeMotionAudioCorrespondence,
  buildMinimalGlb,
  createStereoBuffer,
  encodeWav,
  parseGlbBinary,
  renderGraph,
  runDirectionProbes,
  validateText,
} from "@segraph/core";
import { resolveSafeRelativeUri } from "../src/boundedFile";
import { createFsMotionLoader } from "../src/motionLoader";
import { startEditorServer } from "../src/editor/server";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");

function runCli(args: string[], cwd = root) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  // PNG IHDR チャンク先頭: offset 16..20 = width, 20..24 = height (big-endian)
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

describe("Wave 26 CLI・セキュリティ境界・ビルドキャッシュ・エディタ API", () => {
  it("segraph decompose / analyze --texture / surface invert / probe / motion Audio Sheet が E2E で動作する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w26-cli-"));
    try {
      // 1. expressive-combat-suite 描画（motion 付きは 1200×876、無しは 1200×760）
      const suiteOut = join(tmp, "suite");
      const rSuite = runCli([
        "render",
        "examples/expressive-combat-suite/motion-blade-slash.se.json",
        "examples/ping.se.json",
        "--out",
        suiteOut,
        "--strict",
      ]);
      expect(rSuite.status, rSuite.stderr + rSuite.stdout).toBe(0);

      const motionPng = pngDimensions(readFileSync(join(suiteOut, "motion-blade-slash/motion-blade-slash.sheet.png")));
      const plainPng = pngDimensions(readFileSync(join(suiteOut, "ping/ping.sheet.png")));
      expect(motionPng).toEqual({ width: 1200, height: 876 });
      expect(plainPng).toEqual({ width: 1200, height: 760 });

      const sampleWav = join(suiteOut, "motion-blade-slash/motion-blade-slash.wav");

      // 2. segraph analyze --texture
      const texOut = join(tmp, "tex");
      const rAnalyze = runCli(["analyze", sampleWav, "--texture", "--out", texOut, "--json"]);
      expect(rAnalyze.status, rAnalyze.stderr).toBe(0);
      const analyzeJson = JSON.parse(rAnalyze.stdout) as { textureDna?: { bandCount: number }; texturePath?: string };
      expect(analyzeJson.textureDna?.bandCount).toBe(24);
      expect(analyzeJson.texturePath && existsSync(analyzeJson.texturePath)).toBe(true);

      // 3. segraph decompose (tonal -> L1/L2 + --init + --swap-check)
      const decompInit = join(tmp, "decomp-starter.se.json");
      const rDecomp = runCli(["decompose", sampleWav, "--init", decompInit, "--out", join(tmp, "decomp-out"), "--json"]);
      expect(rDecomp.status, rDecomp.stderr).toBe(0);
      const decompJson = JSON.parse(rDecomp.stdout) as { level: number; modesCount: number };
      expect([1, 2]).toContain(decompJson.level);
      expect(decompJson.modesCount).toBeGreaterThanOrEqual(0);
      expect(existsSync(decompInit)).toBe(true);

      const rSwap = runCli([
        "decompose",
        sampleWav,
        "--swap-check",
        "examples/expressive-combat-suite/armor-debris-bounce.se.json",
        "--json",
      ]);
      expect(rSwap.status, rSwap.stderr).toBe(0);
      const swapJson = JSON.parse(rSwap.stdout) as { variants: unknown[]; primaryGapDriver: string };
      expect(swapJson.variants.length).toBeGreaterThanOrEqual(3);

      // 4. segraph surface invert --init -> validate 通過
      const surfInit = join(tmp, "surf-invert.se.json");
      const rSurf = runCli([
        "surface",
        "invert",
        "--times",
        "0,140,260,360,440",
        "--mode",
        "uniform_teeth_accel",
        "--length-mm",
        "220",
        "--init",
        surfInit,
        "--json",
      ]);
      expect(rSurf.status, rSurf.stderr).toBe(0);
      expect(existsSync(surfInit)).toBe(true);
      const rValSurf = runCli(["validate", surfInit]);
      expect(rValSurf.status, rValSurf.stderr).toBe(0);

      // 5. segraph probe --export-ab --strict --json
      const abDir = join(tmp, "probe-ab");
      const rProbe = runCli([
        "probe",
        "examples/expressive-combat-suite/motion-blade-slash.se.json",
        "--export-ab",
        abDir,
        "--strict",
        "--json",
      ]);
      expect(rProbe.status, rProbe.stderr + rProbe.stdout).toBe(0);
      const probeJson = JSON.parse(rProbe.stdout) as { ok: boolean; probes: { id: string; passed: boolean }[] };
      expect(probeJson.ok).toBe(true);
      expect(probeJson.probes.length).toBe(2);
      expect(existsSync(join(abDir, "blade_steel.baseline.wav"))).toBe(true);
      expect(existsSync(join(abDir, "blade_steel.counterfactual.wav"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);

  it("motionLoader が境界外パス・絶対パス・シンボリックリンク脱出を拒否し、build キャッシュが .glb 更新を検知する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w26-sec-"));
    try {
      const ws = join(tmp, "ws");
      const outside = join(tmp, "outside");
      mkdirSync(ws, { recursive: true });
      mkdirSync(outside, { recursive: true });

      const qYaw = (deg: number): [number, number, number, number] => {
        const r = (deg * Math.PI) / 360;
        return [0, Math.sin(r), 0, Math.cos(r)];
      };
      const glb1 = buildMinimalGlb({
        parentName: "root",
        childName: "tip",
        childOffset: [0, 0, 1],
        times: [0, 0.25],
        parentRotations: [qYaw(0), qYaw(90)],
      });
      const glb2 = buildMinimalGlb({
        parentName: "root",
        childName: "tip",
        childOffset: [0, 0, 1],
        times: [0, 0.25],
        parentRotations: [qYaw(0), qYaw(170)],
      });

      const outSecret = join(outside, "secret.glb");
      writeFileSync(outSecret, glb1);
      const symPath = join(ws, "escape.glb");
      symlinkSync(outSecret, symPath);

      const graphPath = join(ws, "move.se.json");
      writeFileSync(join(ws, "anim.glb"), glb1);
      writeFileSync(
        graphPath,
        JSON.stringify({
          version: 1,
          audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
          motion: { file: "anim.glb", track: "tip" },
          nodes: {
            m: { type: "mod.motion", channel: "speed" },
            n: { type: "noise.color", color: "pink", seed: 3 },
            f: { type: "filter.biquad", in: "n", mode: "lowpass", freq: { base: 400, mod: "m", amount: 2200 }, q: 1 },
            e: { type: "env.decay", in: "f", attack: 0.002, decay: 0.24 },
            out: { type: "output.wav", in: "e" },
          },
        }),
      );

      const loader = createFsMotionLoader(graphPath, { rootBoundaryDir: ws, rejectSymlinks: true });
      expect(loader("anim.glb").ok).toBe(true);
      expect(loader("../outside/secret.glb").ok).toBe(false);
      expect(loader(outSecret).ok).toBe(false);
      expect(loader("escape.glb").ok).toBe(false);

      // segraph build キャッシュ無効化テスト: anim.glb 変更後にキャッシュミスして再描画される
      const cfgPath = join(ws, "segraph.config.json");
      const outDir = join(ws, "dist-se");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          outDir: "dist-se",
          format: "raw",
          inputs: [{ path: "move.se.json", codecs: ["wav"] }],
        }),
      );

      const b1 = runCli(["build", cfgPath], ws);
      expect(b1.status, b1.stderr + b1.stdout).toBe(0);
      const wav1 = readFileSync(join(outDir, "move.wav"));

      // 2 回目はキャッシュヒット
      const b2 = runCli(["build", cfgPath], ws);
      expect(b2.status, b2.stderr).toBe(0);
      expect(b2.stdout).toContain("1 cached");

      // anim.glb を別軌跡へ更新 → キャッシュ無効化で再ビルドされ WAV が変化
      writeFileSync(join(ws, "anim.glb"), glb2);
      const b3 = runCli(["build", cfgPath], ws);
      expect(b3.status, b3.stderr + b3.stdout).toBe(0);
      const wav3 = readFileSync(join(outDir, "move.wav"));
      expect(wav1.equals(wav3)).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);

  it("エディタサーバーが motionAsset・POST /api/probe・POST /api/surface-invert および Origin/Content-Type 保護を提供する", async () => {
    const server = await startEditorServer({
      file: join(root, "examples/expressive-combat-suite/motion-blade-slash.se.json"),
      port: 0,
    });
    try {
      const base = server.url.replace(/\/$/, "");
      // 1. GET /api/graph に motionAsset が含まれる
      const gRes = await fetch(`${base}/api/graph`);
      expect(gRes.status).toBe(200);
      const gJson = (await gRes.json()) as { motionAsset?: { tracks: Record<string, unknown> } };
      expect(gJson.motionAsset?.tracks.weapon_tip).toBeDefined();

      // 2. Origin 偽装と非 JSON は 403 / 415 拒否
      const badOrigin = await fetch(`${base}/api/probe`, {
        method: "POST",
        headers: { Origin: "http://evil.example", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(badOrigin.status).toBe(403);

      const badCt = await fetch(`${base}/api/surface-invert`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "{}",
      });
      expect(badCt.status).toBe(415);

      // 3. POST /api/probe (A/B WAV 付き)
      const pRes = await fetch(`${base}/api/probe`, {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ includeAbAudio: true }),
      });
      expect(pRes.status).toBe(200);
      const pJson = (await pRes.json()) as {
        ok: boolean;
        report: { probes: { id: string; passed: boolean; baselineWavBase64?: string; counterfactualWavBase64?: string }[] };
      };
      expect(pJson.ok).toBe(true);
      expect(pJson.report.probes.length).toBe(2);
      expect(pJson.report.probes[0]!.baselineWavBase64?.length).toBeGreaterThan(100);
      expect(pJson.report.probes[0]!.counterfactualWavBase64?.length).toBeGreaterThan(100);

      // 4. POST /api/surface-invert (プレビュー WAV 付き)
      const sRes = await fetch(`${base}/api/surface-invert`, {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ timesMs: [0, 120, 210, 290], mode: "uniform_teeth_accel", lengthMm: 200, includePreviewWav: true }),
      });
      expect(sRes.status).toBe(200);
      const sJson = (await sRes.json()) as { result: { teethMm: number[] }; previewWavBase64?: string };
      expect(sJson.result.teethMm.length).toBe(4);
      expect(sJson.previewWavBase64?.length).toBeGreaterThan(100);

      // 5. /api/probe の未知 probeId (400)・不正 JSON (400)・サイズ超過 (413)・revision 返却
      const pUnknown = await fetch(`${base}/api/probe`, {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ probeId: "no_such_probe" }),
      });
      expect(pUnknown.status).toBe(400);

      const pBadJson = await fetch(`${base}/api/probe`, {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: "{bad",
      });
      expect(pBadJson.status).toBe(400);

      const pOversize = await fetch(`${base}/api/probe`, {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: " ".repeat(20000),
      });
      expect(pOversize.status).toBe(413);

      const pWithRev = (await (
        await fetch(`${base}/api/probe`, {
          method: "POST",
          headers: { Origin: base, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      ).json()) as { revision?: string };
      expect(typeof pWithRev.revision).toBe("string");
    } finally {
      await server.close();
    }
  }, 30_000);

  it("回帰: 中間ディレクトリ symlink・%2e%2e URI・null glTF・probe --strict 終了コード・異 SR swap-check・引数検証", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w26-reg-"));
    try {
      const ws = join(tmp, "ws");
      const outside = join(tmp, "outside");
      mkdirSync(ws, { recursive: true });
      mkdirSync(outside, { recursive: true });

      const qYaw = (deg: number): [number, number, number, number] => {
        const r = (deg * Math.PI) / 360;
        return [0, Math.sin(r), 0, Math.cos(r)];
      };
      const glb = buildMinimalGlb({
        parentName: "root",
        childName: "tip",
        childOffset: [0, 0, 1],
        times: [0, 0.2],
        parentRotations: [qYaw(0), qYaw(90)],
      });
      writeFileSync(join(outside, "inside.glb"), glb);
      // ワークスペース内の中間ディレクトリ自体がシンボリックリンク（従来の canonicalize 先行では素通りしていた）
      symlinkSync(outside, join(ws, "linkdir"));
      const graphPath = join(ws, "g.se.json");
      writeFileSync(graphPath, "{}");

      const attempted: string[] = [];
      const loader = createFsMotionLoader(graphPath, {
        rootBoundaryDir: ws,
        rejectSymlinks: true,
        onAttempted: (ps) => attempted.push(...ps),
      });
      expect(loader("linkdir/inside.glb").ok).toBe(false);
      // 存在しないファイルでも onAttempted が呼ばれ、ファイル作成後のウォッチ復帰が可能
      expect(loader("missing.glb").ok).toBe(false);
      expect(attempted.some((p) => p.endsWith("missing.glb"))).toBe(true);

      // null JSON の .gltf が例外クラッシュせず ok: false を返すこと
      writeFileSync(join(ws, "null.gltf"), "null", "utf8");
      expect(loader("null.gltf").ok).toBe(false);

      // resolveSafeRelativeUri が rootBoundaryDir 無しでも %2e%2e 脱出やパーセントエンコード済スキームを拒否
      expect(resolveSafeRelativeUri(ws, "%2e%2e/outside/inside.glb").ok).toBe(false);
      expect(resolveSafeRelativeUri(ws, "file%3A///etc/passwd").ok).toBe(false);
      expect(resolveSafeRelativeUri(ws, "C%3A/Windows/win.ini").ok).toBe(false);

      // CLI probe: 未知 --probe ID および 0 プローブ --strict は終了コード 1
      const rUnknownProbe = runCli([
        "probe",
        "examples/expressive-combat-suite/motion-blade-slash.se.json",
        "--probe",
        "unknown_id",
      ]);
      expect(rUnknownProbe.status).toBe(1);

      const rZeroStrict = runCli(["probe", "examples/ping.se.json", "--strict"]);
      expect(rZeroStrict.status).toBe(1);

      // CLI decompose / surface: 不正数値引数はフォールバックせず終了コード 1
      expect(runCli(["surface", "invert", "--times", "0,100,200", "--length-mm", "abc"]).status).toBe(1);

      // 22.05kHz 実録 WAV × 48kHz グラフの --swap-check がリサンプル後に正常完走
      const wav22 = createStereoBuffer(22050 * 0.3);
      for (let i = 0; i < wav22.length; i++) {
        const v = Math.sin((2 * Math.PI * 500 * i) / 22050) * Math.exp((-i / 22050) * 6) * 0.6;
        wav22.left[i] = v;
        wav22.right[i] = v;
      }
      const wav22Path = join(tmp, "real22k.wav");
      writeFileSync(wav22Path, encodeWav(wav22, 22050, 2, 16));
      const rSwap22 = runCli([
        "decompose",
        wav22Path,
        "--swap-check",
        "examples/expressive-combat-suite/armor-debris-bounce.se.json",
        "--json",
      ]);
      expect(rSwap22.status, rSwap22.stderr).toBe(0);
      expect(runCli(["decompose", wav22Path, "--max-modes", "0"]).status).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it("回帰 (tri-review): expressive-combat-suite 全 3 本の --strict / probe / スライダー端 TP / 左右パン / contactDamping / 反実仮想負例", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w26-suite-"));
    try {
      const suiteFiles = [
        "examples/expressive-combat-suite/motion-blade-slash.se.json",
        "examples/expressive-combat-suite/armor-debris-bounce.se.json",
        "examples/expressive-combat-suite/ratchet-lock-surface.se.json",
      ];

      // 1. 全 3 本が --layers --strict で警告 0・score >= 95・probe --strict 全 PASS
      const rAll = runCli(["render", ...suiteFiles, "--out", join(tmp, "out"), "--layers", "--strict"]);
      expect(rAll.status, rAll.stderr + rAll.stdout).toBe(0);

      for (const f of suiteFiles) {
        const rScore = runCli(["score", f, "--json"]);
        expect(rScore.status, `${f} score stderr: ${rScore.stderr}`).toBe(0);
        const sObj = JSON.parse(rScore.stdout) as { results: { score: number; truePeakDbtp: number }[] };
        expect(sObj.results[0]!.score, `${f} score`).toBeGreaterThanOrEqual(95);
        expect(sObj.results[0]!.truePeakDbtp, `${f} TP`).toBeLessThanOrEqual(-1.5);

        const rProbe = runCli(["probe", f, "--strict", "--json"]);
        expect(rProbe.status, `${f} probe stderr: ${rProbe.stderr}\n${rProbe.stdout}`).toBe(0);
        const pObj = JSON.parse(rProbe.stdout) as {
          ok: boolean;
          orthogonalityPairs: { status: string }[];
        };
        expect(pObj.ok, `${f} probe ok`).toBe(true);
        expect(pObj.orthogonalityPairs.length, `${f} orthogonalityPairs`).toBeGreaterThan(0);
        for (const pair of pObj.orthogonalityPairs) {
          expect(pair.status, `${f} orthogonality`).toBe("orthogonal");
        }
      }

      const rmsWin = (arr: Float64Array, sr: number, sMs: number, eMs: number): number => {
        const i0 = Math.max(0, Math.round((sMs / 1000) * sr));
        const i1 = Math.min(arr.length, Math.round((eMs / 1000) * sr));
        let sum = 0;
        for (let i = i0; i < i1; i++) sum += arr[i]! * arr[i]!;
        return 20 * Math.log10(Math.max(1e-12, Math.sqrt(sum / Math.max(1, i1 - i0))));
      };

      // 2. motion-blade-slash: L->R パン極性・衝撃 > 風切り・モーション同期・全スライダー端 TP
      const glbBytes = readFileSync(join(root, "examples/expressive-combat-suite/sword-swing.glb"));
      const parsedGlb = parseGlbBinary(
        new Uint8Array(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength),
        "sword-swing.glb",
        { space: "world" },
      );
      expect(parsedGlb.ok).toBe(true);
      if (!parsedGlb.ok) return;
      const slashText = readFileSync(join(root, suiteFiles[0]!), "utf8");
      const slashComp = validateText(slashText, { motionAsset: parsedGlb.data });
      expect(slashComp.graph).toBeDefined();
      const slashRes = renderGraph(slashComp.graph!);
      const sr = slashComp.graph!.audio.sampleRate;
      // 序盤 (20-100ms) は左寄り、着弾 (150-210ms) は右寄り（GLB 左→右振り抜きと一致）
      expect(rmsWin(slashRes.buffer.left, sr, 20, 100)).toBeGreaterThan(rmsWin(slashRes.buffer.right, sr, 20, 100));
      expect(rmsWin(slashRes.buffer.right, sr, 150, 210)).toBeGreaterThan(rmsWin(slashRes.buffer.left, sr, 150, 210));
      // 衝撃区間 (155-232ms) が風切り区間 (77-154ms) より大きい
      const preRms = 0.5 * (rmsWin(slashRes.buffer.left, sr, 77, 154) + rmsWin(slashRes.buffer.right, sr, 77, 154));
      const hitRms = 0.5 * (rmsWin(slashRes.buffer.left, sr, 155, 232) + rmsWin(slashRes.buffer.right, sr, 155, 232));
      expect(hitRms).toBeGreaterThan(preRms);
      const corr = analyzeMotionAudioCorrespondence(slashComp.graph!.motion!, slashRes.buffer, sr);
      expect(corr).not.toBeNull();
      expect(Math.abs(corr!.motionPeakLagMs)).toBeLessThan(15);

      for (const bladePitch of [480, 1800]) {
        for (const flame of [0.4, 2.2]) {
          const c = validateText(slashText, { overrides: { bladePitch, flame }, motionAsset: parsedGlb.data });
          const r = renderGraph(c.graph!);
          const st = analyzeAudio(r.buffer, r.stereoBeforeMono, c.graph!.audio);
          expect(st.summary.truePeakDbtp).toBeLessThanOrEqual(-1.5);
        }
      }

      // 3. armor-debris-bounce: 全スライダー端 TP・リミッタ圧潰回避
      const armorText = readFileSync(join(root, suiteFiles[1]!), "utf8");
      for (const pitch of [280, 1100]) {
        for (const wear of [0, 1]) {
          const c = validateText(armorText, { overrides: { pitch, wear } });
          const r = renderGraph(c.graph!);
          const st = analyzeAudio(r.buffer, r.stereoBeforeMono, c.graph!.audio);
          expect(st.summary.truePeakDbtp).toBeLessThanOrEqual(-1.5);
        }
      }

      // 4. ratchet-lock-surface: 先頭 0.2ms 偽クリック無し・contactDamping 有効・ボルト誤配置で bolt_lock が確実に FAIL
      const ratchetText = readFileSync(join(root, suiteFiles[2]!), "utf8");
      const ratchetComp = validateText(ratchetText);
      const ratchetRes = renderGraph(ratchetComp.graph!);
      const ratchetStats = analyzeAudio(ratchetRes.buffer, ratchetRes.stereoBeforeMono, ratchetComp.graph!.audio);
      expect(ratchetStats.summary.peakTimeMs).toBeGreaterThan(10);

      const noCdObj = JSON.parse(ratchetText) as { nodes: Record<string, Record<string, unknown>> };
      noCdObj.nodes.housing!.contactDamping = 0;
      noCdObj.nodes.chassisObj!.contactDamping = 0;
      const noCdRes = renderGraph(validateText(JSON.stringify(noCdObj)).graph!);
      let maxCdDiff = 0;
      for (let i = 0; i < ratchetRes.buffer.length; i++) {
        maxCdDiff = Math.max(
          maxCdDiff,
          Math.abs(ratchetRes.buffer.left[i]! - noCdRes.buffer.left[i]!),
          Math.abs(ratchetRes.buffer.right[i]! - noCdRes.buffer.right[i]!),
        );
      }
      expect(maxCdDiff).toBeGreaterThan(0.01);

      const movedBoltObj = JSON.parse(ratchetText) as { nodes: Record<string, Record<string, unknown>> };
      movedBoltObj.nodes.bus!.offset4 = 0.1;
      movedBoltObj.nodes.bus!.offset5 = 0.115;
      const movedText = JSON.stringify(movedBoltObj);
      const movedProbe = runDirectionProbes(validateText(movedText).graph!, movedText);
      const boltResult = movedProbe.probes.find((p) => p.id === "bolt_lock");
      expect(boltResult?.passed).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
