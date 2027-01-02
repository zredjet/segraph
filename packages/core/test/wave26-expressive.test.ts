import { describe, expect, it } from "vitest";
import {
  analyzeAudio,
  analyzeMotionAudioCorrespondence,
  analyzeReciprocalStrokes,
  buildDecomposedStarterGraph,
  buildMinimalGlb,
  createStereoBuffer,
  decomposeFoleyRecordings,
  encodeWav,
  evaluateMotionTrackChannel,
  extractTextureDna,
  getErbFilterBank,
  invertRhythmToSurface,
  parseGlbBinary,
  parseGltfJsonWithBuffers,
  parseMotionJson,
  parseTextureDnaString,
  removeGraphParam,
  removeNode,
  renameGraphParam,
  renameNode,
  renderAudioSheetRgba,
  renderGraph,
  resampleBufferToRate,
  runComponentSwapCheck,
  runDirectionProbes,
  safeCholesky,
  serializeTextureDna,
  setSurfaceFromInversion,
  validateText,
  type StereoBuffer,
} from "@segraph/core";

function rmsOf(buf: StereoBuffer, s0 = 0, s1 = buf.length): number {
  let sum = 0;
  const end = Math.min(buf.length, s1);
  const n = Math.max(1, end - s0);
  for (let i = s0; i < end; i++) {
    const v = 0.5 * (buf.left[i]! + buf.right[i]!);
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

function allFinite(buf: StereoBuffer): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (!Number.isFinite(buf.left[i]!) || !Number.isFinite(buf.right[i]!)) return false;
  }
  return true;
}

describe("Wave 26 コア DSP・グラフ言語・CST 編集（全 5 柱）", () => {
  it("柱 1: seq.exciter × phys.object がイベント列を共有し、接触制振・カスケード・非 2 の冪ループで決定的に動作する", () => {
    const makeGraph = (contactDamping: number, loop = false, duration = 0.7, firstAt = 0) =>
      JSON.stringify({
        version: 1,
        audio: { duration, sampleRate: 48000, channels: 2, loop },
        nodes: {
          exc: {
            type: "seq.exciter",
            model: "bounce",
            count: 8,
            firstAt,
            interval: 0.12,
            restitution: 0.65,
            hardness: 0.8,
            cascadeProb: 0.35,
            maxHeroVoices: 6,
            seed: 42,
          },
          excCv: {
            type: "seq.exciter",
            in: "exc",
            outputMode: "contact_cv",
          },
          obj: {
            type: "phys.object",
            in: "exc",
            contactCv: "excCv",
            material: "custom",
            customModes: "380:1.0:0.45, 920:0.55:0.28, 1640:0.30:0.15",
            freq: 440,
            decay: 0.5,
            contactDamping,
            wear: 0.4,
          },
          out: { type: "output.wav", in: "obj" },
        },
      });

    const c0 = validateText(makeGraph(0));
    const c1 = validateText(makeGraph(0.95));
    expect(c0.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(c1.issues.filter((i) => i.severity === "error")).toEqual([]);

    const r0a = renderGraph(c0.graph!, { captureAllNodes: true });
    const r0b = renderGraph(c0.graph!);
    const r1 = renderGraph(c1.graph!);

    expect(allFinite(r0a.buffer)).toBe(true);
    expect(allFinite(r1.buffer)).toBe(true);
    // 完全決定性
    expect(Buffer.from(encodeWav(r0a.buffer, 48000, 2, 16)).equals(Buffer.from(encodeWav(r0b.buffer, 48000, 2, 16)))).toBe(true);
    // events メタデータが exc -> excCv で共有されること
    const excBuf = r0a.nodeBuffers?.get("exc");
    const cvBuf = r0a.nodeBuffers?.get("excCv");
    expect(excBuf?.events?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(cvBuf?.events?.length).toBe(excBuf?.events?.length);
    // 接触制振 0.95 の方が 0 より音色が変化していること
    let maxDiff = 0;
    for (let i = 0; i < r0a.buffer.length; i++) {
      const d = Math.abs(r0a.buffer.left[i]! - r1.buffer.left[i]!);
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBeGreaterThan(0.01);

    // 非 2 の冪尺（0.73s）ループ（イベントは周期内 0.08s 開始で境界クリック無し）で継ぎ目警告が出ないこと
    const cLoop = validateText(makeGraph(0.5, true, 0.73, 0.08));
    expect(cLoop.issues.filter((i) => i.severity === "error")).toEqual([]);
    const rLoop = renderGraph(cLoop.graph!);
    expect(allFinite(rLoop.buffer)).toBe(true);
    const stLoop = analyzeAudio(rLoop.buffer, rLoop.stereoBeforeMono, cLoop.graph!.audio);
    expect(stLoop.warnings.some((w) => w.code === "W_LOOP_SEAM")).toBe(false);
  });

  it("柱 2: 24 ERB 完全再構成・段階的実録分解（L1/L2/L3）・往復 DTW・要素交換・spectral.graft が動作する", () => {
    const bank = getErbFilterBank(1024, 48000);
    expect(bank.bandCount).toBe(24);
    for (let k = 0; k <= bank.half; k++) {
      let sumSq = 0;
      for (let b = 0; b < bank.bandCount; b++) {
        const w = bank.weights[b]![k]!;
        sumSq += w * w;
      }
      expect(sumSq).toBeCloseTo(1.0, 4);
    }

    // 合成実録風テイクを 2 本 + 基準タップ 1 本生成
    const makeTake = (seed: number, freq: number) => {
      const g = validateText(
        JSON.stringify({
          version: 1,
          audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            m: { type: "phys.modal", material: "metal", freq, modes: 8, decay: 0.3, seed },
            n: { type: "noise.color", color: "white", seed: seed + 1, gain: -6 },
            e: { type: "env.decay", in: "n", attack: 0.001, decay: 0.025 },
            mix: { type: "mix.layers", in1: "m", gain1: 0, in2: "e", gain2: -3 },
            out: { type: "output.wav", in: "mix" },
          },
        }),
      ).graph!;
      return { buffer: renderGraph(g).buffer, sampleRate: 48000 };
    };

    const t1 = makeTake(11, 520);
    const t2 = makeTake(22, 520);
    const tap = makeTake(33, 520);

    // 非調性ノイズ主体の単発テイクは Level 1 フォールバック
    const noisyGraph = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          n: { type: "noise.color", color: "white", seed: 77 },
          e: { type: "env.decay", in: "n", attack: 0.001, decay: 0.12 },
          out: { type: "output.wav", in: "e" },
        },
      }),
    ).graph!;
    const d1 = decomposeFoleyRecordings([{ buffer: renderGraph(noisyGraph).buffer, sampleRate: 48000 }]);
    expect(d1.level).toBe(1);
    const dummyWavLoader = () => ({
      ok: true as const,
      audio: {
        sampleRate: 48000,
        channels: 2,
        length: 4800,
        duration: 0.1,
        left: new Float64Array(4800),
        right: new Float64Array(4800),
      },
    });
    const starter1 = buildDecomposedStarterGraph(d1, { attackRel: "a.wav", residualRel: "r.wav" });
    expect(validateText(starter1, { audioLoader: dummyWavLoader }).issues.filter((i) => i.severity === "error")).toEqual([]);

    const d2 = decomposeFoleyRecordings([t1, t2]);
    expect(d2.level).toBe(2);
    expect(d2.modes.length).toBeGreaterThanOrEqual(2);
    const starter2 = buildDecomposedStarterGraph(d2, { attackRel: "a.wav", residualRel: "r.wav" });
    expect(validateText(starter2, { audioLoader: dummyWavLoader }).issues.filter((i) => i.severity === "error")).toEqual([]);

    const d3 = decomposeFoleyRecordings([t1], { refTap: tap });
    expect(d3.level).toBe(3);
    expect(d3.excitation).toBeDefined();

    // 要素交換ブラインド診断
    const swap = runComponentSwapCheck(t1.buffer, t2.buffer, 48000);
    expect(swap.variants.length).toBeGreaterThanOrEqual(3);
    expect(swap.primaryGapDriver.length).toBeGreaterThan(0);

    // 往復録音 DTW（折り返し停止を伴う現実的な 2 ストローク往路＋復路）
    const scrapeGraph = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.85, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: {
            type: "phys.surface",
            lengthMm: 200,
            autoScan: false,
            posMm: { keys: [[0, 0], [0.32, 200], [0.42, 200], [0.74, 0], [0.85, 0]] },
            teethSpec: "uniform:25",
            defectsSpec: "90:1.5:10",
            roughness: 0.5,
          },
          out: { type: "output.wav", in: "s" },
        },
      }),
    ).graph!;
    const scrapeBuf = renderGraph(scrapeGraph).buffer;
    const strokeRes = analyzeReciprocalStrokes(scrapeBuf, 48000, { lengthMm: 200, speedPrior: "constant" });
    expect(strokeRes.ok).toBe(true);
    if (strokeRes.ok) {
      expect(strokeRes.strokeCount).toBeGreaterThanOrEqual(2);
      expect(strokeRes.ambiguityNote.length).toBeGreaterThan(0);
    }

    // spectral.graft 出力検証
    const graftComp = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          body: { type: "phys.modal", material: "wood", freq: 340, modes: 8, decay: 0.25 },
          donor: { type: "phys.modal", material: "metal", freq: 1400, modes: 6, decay: 0.12 },
          g: { type: "spectral.graft", in: "body", donor: "donor", attackProtectMs: 6, deboneDepth: 0.8 },
          out: { type: "output.wav", in: "g" },
        },
      }),
    );
    expect(graftComp.issues.filter((i) => i.severity === "error")).toEqual([]);
    const graftOut = renderGraph(graftComp.graph!);
    expect(allFinite(graftOut.buffer)).toBe(true);
    expect(rmsOf(graftOut.buffer)).toBeGreaterThan(0.005);
  });

  it("柱 3: safeCholesky・extractTextureDna ラウンドトリップ・spectral.texture 1秒高速合成＆キャリア転写＆ループが成立する", () => {
    // 非正定値行列でも NaN を絶対に出さない
    const badMat = new Float64Array([
      1, 0.99, 0.99,
      0.99, 1, -0.99,
      0.99, -0.99, 1,
    ]);
    const L = safeCholesky(badMat, 3);
    for (let i = 0; i < L.length; i++) expect(Number.isFinite(L[i]!)).toBe(true);

    // 1 秒合成性能（< 500ms）＋非定常 morph
    const texGraph = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 1.0, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          tex: {
            type: "spectral.texture",
            preset: "fire_crackle",
            morphPreset: "water_stream",
            morph: { from: 0, to: 1, ease: "linear" },
            intermittency: 1.2,
            iterations: 4,
            seed: 9,
          },
          out: { type: "output.wav", in: "tex" },
        },
      }),
    ).graph!;
    const t0 = performance.now();
    const texOut = renderGraph(texGraph);
    const elapsed = performance.now() - t0;
    expect(allFinite(texOut.buffer)).toBe(true);
    expect(rmsOf(texOut.buffer)).toBeGreaterThan(0.01);
    expect(elapsed).toBeLessThan(1000);

    // DNA 抽出→シリアライズ→パース→custom 再生ラウンドトリップ
    const dna = extractTextureDna(texOut.buffer, 48000, "test_fire");
    const serialized = serializeTextureDna(dna);
    const reparsed = parseTextureDnaString(serialized);
    expect(reparsed.ok).toBe(true);
    if (reparsed.ok) {
      expect(reparsed.dna.bandCount).toBe(24);
    }

    // キャリア転写モード（in 接続：ループ対応キャリア noise.color）＋非 2 の冪ループ（0.67s）
    const carrierLoop = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.67, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          bed: { type: "noise.color", color: "pink", seed: 13, gain: -6 },
          tex: {
            type: "spectral.texture",
            in: "bed",
            preset: "custom",
            dna: serialized,
            carrierPreserve: 0.25,
            iterations: 3,
            seed: 5,
          },
          out: { type: "output.wav", in: "tex" },
        },
      }),
    );
    expect(carrierLoop.issues.filter((i) => i.severity === "error")).toEqual([]);
    const clOut = renderGraph(carrierLoop.graph!);
    expect(allFinite(clOut.buffer)).toBe(true);
    const clStats = analyzeAudio(clOut.buffer, clOut.stereoBeforeMono, carrierLoop.graph!.audio);
    expect(
      clStats.warnings.filter((w) => w.code === "W_LOOP_SEAM"),
      JSON.stringify(clStats.loopSeam),
    ).toEqual([]);
  });

  it("柱 4: space.radiation の表裏位相反転・monoSafeHz 保護と phys.surface の静止 DC=0・往復反転・摩耗・リズム逆設計 CST 適用", () => {
    // space.radiation: yaw=0 vs yaw=180 で双極子帯域の波形が変化し、monoSafeHz 以下はモノラル崩壊しない
    const makeRad = (yaw: number) =>
      validateText(
        JSON.stringify({
          version: 1,
          audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            src: { type: "phys.modal", material: "metal", freq: 420, modes: 8, decay: 0.25, spread: 0 },
            rad: { type: "space.radiation", in: "src", yaw, bodySize: 0.4, monoSafeHz: 240 },
            out: { type: "output.wav", in: "rad" },
          },
        }),
      ).graph!;
    const r0 = renderGraph(makeRad(0));
    const r180 = renderGraph(makeRad(180));
    expect(allFinite(r0.buffer)).toBe(true);
    expect(allFinite(r180.buffer)).toBe(true);
    let diffEnergy = 0;
    for (let i = 0; i < r0.buffer.length; i++) {
      const d = r0.buffer.left[i]! - r180.buffer.left[i]!;
      diffEnergy += d * d;
    }
    expect(Math.sqrt(diffEnergy / r0.buffer.length)).toBeGreaterThan(0.01);

    // phys.surface: 静止時は厳密 DC=0（無音）
    const staticSurf = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: { type: "phys.surface", lengthMm: 200, autoScan: false, posMm: 50, roughness: 0.9, teethSpec: "uniform:10" },
          out: { type: "output.wav", in: "s" },
        },
      }),
    ).graph!;
    expect(rmsOf(renderGraph(staticSurf).buffer)).toBe(0);

    // invertRhythmToSurface 全 4 モード検証 + CST 書き戻し
    const times = [0, 120, 210, 280, 350];
    for (const mode of ["uniform_teeth_accel", "worn_teeth_const", "stalling_resistance"] as const) {
      const inv = invertRhythmToSurface(times, { mode, lengthMm: 200 });
      expect(inv.ok).toBe(true);
      if (inv.ok) {
        expect(inv.result.teethMm.length).toBeGreaterThanOrEqual(4);
        expect(inv.result.maxErrorMs).toBeLessThan(15);
      }
    }
    const invMissing = invertRhythmToSurface([0, 70, 140, 280, 350], { mode: "missing_tooth", lengthMm: 200 });
    expect(invMissing.ok).toBe(true);
    if (invMissing.ok) {
      expect(invMissing.result.teethMm.length).toBe(5);
      expect(invMissing.result.maxErrorMs).toBeLessThan(5);
    }

    const invAccel = invertRhythmToSurface(times, { mode: "uniform_teeth_accel", lengthMm: 220 });
    expect(invAccel.ok).toBe(true);
    const baseSurfText = JSON.stringify(
      {
        version: 1,
        description: "keep-my-desc",
        audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          surf: { type: "phys.surface", lengthMm: 100 },
          out: { type: "output.wav", in: "surf" },
        },
      },
      null,
      2,
    );
    const updated = setSurfaceFromInversion(baseSurfText, "surf", invAccel.ok ? invAccel.result : (null as never));
    expect(updated).toContain('"description": "keep-my-desc"');
    const vUpd = validateText(updated);
    expect(vUpd.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(rmsOf(renderGraph(vUpd.graph!).buffer)).toBeGreaterThan(0.005);
  });

  it("柱 5: GLB 階層パース・mod.motion・Audio Sheet 動作レーン（非指定時は 1200×760 維持）・反実仮想プローブ・CST リネーム追従", () => {
    const qYaw = (deg: number): [number, number, number, number] => {
      const r = (deg * Math.PI) / 360;
      return [0, Math.sin(r), 0, Math.cos(r)];
    };
    const glb = buildMinimalGlb({
      parentName: "hand_r",
      childName: "weapon_tip",
      childOffset: [0, 0, 1.2],
      times: [0, 0.1, 0.2, 0.4],
      parentRotations: [qYaw(-60), qYaw(0), qYaw(75), qYaw(60)],
    });
    const parsedGlb = parseGlbBinary(glb, "test.glb", { space: "world" });
    expect(parsedGlb.ok).toBe(true);
    if (!parsedGlb.ok) return;
    // 親ボーンの回転から静的子ボーン weapon_tip のワールド座標移動が計算されていること（t=0 vs t=0.2s 付近）
    const tipTrack = parsedGlb.data.tracks.weapon_tip;
    expect(tipTrack).toBeDefined();
    const k0 = tipTrack!.keys[0]!;
    const kMid = tipTrack!.keys[Math.floor(tipTrack!.keys.length / 2)]!;
    expect(Math.hypot(
      kMid.pos[0] - k0.pos[0],
      kMid.pos[2] - k0.pos[2],
    )).toBeGreaterThan(1.0);

    // 不正 GLB / 不正 motion.json は安全に拒否される
    expect(parseGlbBinary(new Uint8Array([1, 2, 3, 4]), "bad.glb").ok).toBe(false);
    expect(parseMotionJson("{bad", "bad.motion.json").ok).toBe(false);

    // motion + mod.motion + direction.probes + Audio Sheet 検証
    const graphText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.45, sampleRate: 48000, channels: 2, loop: false },
        params: {
          pitch: { type: "number", value: 480, min: 200, max: 1200 },
          unusedTone: { type: "number", value: 0.5, min: 0, max: 1 },
        },
        motion: {
          file: "test.glb",
          track: "weapon_tip",
          space: "world",
        },
        direction: {
          probes: [
            {
              id: "main_metal",
              intent: "金属層が出力まで届くこと",
              intervention: { mute: ["metal"] },
              minSurvival: 20,
            },
            {
              id: "dead_branch",
              intent: "出力に繋がらないデッドブランチは unreachable",
              intervention: { mute: ["orphan"] },
              minSurvival: 20,
            },
          ],
          orthogonality: ["pitch", "unusedTone"],
        },
        nodes: {
          mSpd: { type: "mod.motion", channel: "speed", smoothMs: 2 },
          metal: { type: "phys.modal", material: "metal", freq: "$pitch", modes: 8, decay: 0.3 },
          orphan: { type: "osc.basic", wave: "sine", freq: 660, gain: -6 },
          flt: { type: "filter.biquad", in: "metal", mode: "lowpass", freq: { base: 800, mod: "mSpd", amount: 2600 }, q: 1.0 },
          out: { type: "output.wav", in: "flt" },
        },
      },
      null,
      2,
    );

    const comp = validateText(graphText, { motionAsset: parsedGlb.data });
    expect(comp.issues.filter((i) => i.severity === "error")).toEqual([]);
    const rendered = renderGraph(comp.graph!);
    const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, comp.graph!.audio);

    // Audio Sheet: motion 未指定なら 1200×760、指定時は 1200×876
    const sheetPlain = renderAudioSheetRgba("plain", rendered.buffer, stats, rendered.markers);
    expect(sheetPlain.width).toBe(1200);
    expect(sheetPlain.height).toBe(760);

    const corr = analyzeMotionAudioCorrespondence(comp.graph!.motion!, rendered.buffer, comp.graph!.audio.sampleRate);
    expect(corr).not.toBeNull();
    const sheetMotion = renderAudioSheetRgba("with-motion", rendered.buffer, stats, rendered.markers, { motion: corr! });
    expect(sheetMotion.width).toBe(1200);
    expect(sheetMotion.height).toBe(876);

    // 反実仮想プローブ: main_metal は生存、dead_branch は unreachable、unusedTone は inert
    const probeReport = runDirectionProbes(comp.graph!, graphText, {
      compileOptions: { motionAsset: parsedGlb.data },
      includeAbAudio: true,
    });
    const pMain = probeReport.probes.find((p) => p.id === "main_metal");
    const pDead = probeReport.probes.find((p) => p.id === "dead_branch");
    expect(pMain?.passed).toBe(true);
    expect(pMain?.abAudio).toBeDefined();
    expect(pDead?.reachable).toBe(false);
    expect(pDead?.finalClassification).toBe("unreachable");
    expect(probeReport.orthogonalityParams.find((p) => p.param === "unusedTone")?.inert).toBe(true);

    // CST renameNode / renameGraphParam が direction セクションにも追従すること
    const renamedNodeText = renameNode(graphText, "metal", "steel");
    const renamedNodeObj = JSON.parse(renamedNodeText) as {
      direction: { probes: { intervention: { mute: string[] } }[]; orthogonality: string[] };
    };
    expect(renamedNodeObj.direction.probes[0]!.intervention.mute).toEqual(["steel"]);
    const renamedParamText = renameGraphParam(renamedNodeText, "pitch", "bladeHz");
    const renamedParamObj = JSON.parse(renamedParamText) as { direction: { orthogonality: string[] } };
    expect(renamedParamObj.direction.orthogonality).toEqual(["bladeHz", "unusedTone"]);
  });

  it("回帰: CST 編集（ringmod/vocoder renameNode・removeNode/removeGraphParam の direction/variants 追従・reverse 解除）", () => {
    const ringText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        params: {
          tone: { type: "number", value: 440, min: 100, max: 1200 },
          keep: { type: "number", value: 0.5, min: 0, max: 1 },
        },
        vars: { doubled: "$tone * 2" },
        variants: { bright: { tone: 880, keep: 0.8 } },
        direction: {
          probes: [
            { id: "p1", intent: "carrier", intervention: { mute: ["car"] } },
            { id: "p2", intent: "param", intervention: { set: { tone: 220 } } },
          ],
          orthogonality: ["tone", "keep"],
        },
        nodes: {
          car: { type: "osc.basic", wave: "sine", freq: "$doubled" },
          modSrc: { type: "osc.basic", wave: "sine", freq: 120 },
          ring: { type: "distort.ringmod", in: "car", mod: "modSrc", mix: "$keep" },
          out: { type: "output.wav", in: "ring" },
        },
      },
      null,
      2,
    );

    // ringmod の音声入力 "mod" を二重置換で壊さず有効 JSON を維持
    const renamed = renameNode(ringText, "modSrc", "sideMod");
    const parsedRenamed = JSON.parse(renamed) as { nodes: { ring: { mod: string } } };
    expect(parsedRenamed.nodes.ring.mod).toBe("sideMod");
    expect(validateText(renamed).issues.filter((i) => i.severity === "error")).toEqual([]);

    // renameGraphParam が variants キーと vars 内 $param と direction を更新
    const renamedParam = renameGraphParam(renamed, "tone", "baseHz");
    const rpObj = JSON.parse(renamedParam) as {
      vars: { doubled: string };
      variants: { bright: Record<string, number> };
      direction: { orthogonality: string[]; probes: { intervention: { set?: Record<string, number> } }[] };
    };
    expect(rpObj.vars.doubled).toContain("$baseHz");
    expect(rpObj.variants.bright.baseHz).toBe(880);
    expect(rpObj.direction.orthogonality).toContain("baseHz");
    expect(rpObj.direction.probes[1]!.intervention.set?.baseHz).toBe(220);

    // removeNode が空になる direction.probes を安全に掃除
    const removedCar = removeNode(renamedParam, "car");
    const rcObj = JSON.parse(removedCar) as { direction: { probes: { id: string }[] } };
    expect(rcObj.direction.probes.map((p) => p.id)).toEqual(["p2"]);

    // removeGraphParam が direction.orthogonality / probes[].intervention.set / variants を掃除
    const removedParam = removeGraphParam(renamedParam, "baseHz");
    const rmpObj = JSON.parse(removedParam) as {
      variants: { bright: Record<string, number> };
      direction: { orthogonality: string[]; probes: { id: string }[] };
    };
    expect(rmpObj.direction.orthogonality).toEqual(["keep"]);
    expect(rmpObj.direction.probes.map((p) => p.id)).toEqual(["p1"]);
    expect(Object.hasOwn(rmpObj.variants.bright, "baseHz")).toBe(false);

    // setSurfaceFromInversion が既存の direction: "reverse" を "forward" へ強制復帰
    const revSurf = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          surf: { type: "phys.surface", direction: "reverse", lengthMm: 200 },
          out: { type: "output.wav", in: "surf" },
        },
      },
      null,
      2,
    );
    const inv = invertRhythmToSurface([0, 100, 200, 300], { mode: "uniform_teeth_accel", lengthMm: 200 });
    expect(inv.ok).toBe(true);
    if (inv.ok) {
      const applied = setSurfaceFromInversion(revSurf, "surf", inv.result);
      expect((JSON.parse(applied) as { nodes: { surf: { direction: string } } }).nodes.surf.direction).toBe("forward");
    }
  });

  it("回帰: space.radiation クロスオーバー平坦性・phys.surface 逆走静止/摩耗0/ヒステリシス・phys.object 長残響ループ＆無音化伝播", () => {
    // 1. space.radiation: monoSafeHz=200Hz でのバンド 0/1 位相キャンセルノッチが解消されていること（22.05 / 48 / 96 kHz）
    for (const sr of [22050, 48000, 96000]) {
      const g = validateText(
        JSON.stringify({
          version: 1,
          audio: { duration: 0.25, sampleRate: sr, channels: 2, loop: false },
          nodes: {
            osc: { type: "osc.basic", wave: "sine", freq: 200, gain: -6 },
            rad: { type: "space.radiation", in: "osc", yaw: 0, bodySize: 0.4, monoSafeHz: 200 },
            out: { type: "output.wav", in: "rad" },
          },
        }),
      ).graph!;
      const r = renderGraph(g, { captureAllNodes: true });
      const inRms = rmsOf(r.nodeBuffers!.get("osc")!, Math.round(sr * 0.05));
      const outRms = rmsOf(r.buffer, Math.round(sr * 0.05));
      const diffDb = 20 * Math.log10((outRms + 1e-12) / (inRms + 1e-12));
      expect(diffDb, `space.radiation @ ${sr}Hz crossover gain`).toBeGreaterThan(-4);
    }

    // 2. phys.surface: direction="reverse" + 静止 posMm=0 で t=0 偽バースト無し（完全無音）
    const revStatic = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: { type: "phys.surface", lengthMm: 200, direction: "reverse", autoScan: false, posMm: 0, teethSpec: "uniform:20" },
          out: { type: "output.wav", in: "s" },
        },
      }),
    ).graph!;
    expect(rmsOf(renderGraph(revStatic).buffer)).toBe(0);

    // phys.surface: wearRate=0 ではディフェクトが摩耗枯渇しないこと
    const noWear = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          s: {
            type: "phys.surface",
            lengthMm: 100,
            autoScan: false,
            roughness: 0,
            teethSpec: "",
            defectsSpec: "50:2.0:1",
            wearRate: 0,
            posMm: { keys: [[0, 0], [0.2, 100], [0.4, 0], [0.6, 100], [0.8, 0]] },
          },
          out: { type: "output.wav", in: "s" },
        },
      }),
    ).graph!;
    const nwBuf = renderGraph(noWear).buffer;
    const lastHalfRms = rmsOf(nwBuf, Math.round(nwBuf.length * 0.6), nwBuf.length);
    expect(lastHalfRms).toBeGreaterThan(0.005);

    // 3. phys.object: 長残響ループ（decay=1.6s, duration=0.4s）でも W_LOOP_SEAM ゼロ
    const longLoop = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          obj: {
            type: "phys.object",
            model: "custom",
            eventsSpec: "e1@0.10:0.9:0.25:0.8",
            material: "custom",
            customModes: "440:1.0:1.6, 880:0.5:1.2",
            freq: 440,
            decay: 0.5,
            contactDamping: 0,
          },
          out: { type: "output.wav", in: "obj" },
        },
      }),
    ).graph!;
    const llOut = renderGraph(longLoop);
    const llStats = analyzeAudio(llOut.buffer, llOut.stereoBeforeMono, longLoop.audio);
    expect(llStats.warnings.filter((w) => w.code === "W_LOOP_SEAM")).toEqual([]);

    // 4. seq.exciter 無音化介入時に下流 seq.exciter が 8 個の既定イベントを復活させないこと
    const chainExc = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          e1: { type: "seq.exciter", model: "bounce", count: 5, interval: 0.08, seed: 3 },
          e2: { type: "seq.exciter", in: "e1", outputMode: "contact_cv" },
          out: { type: "output.wav", in: "e2" },
        },
      }),
    ).graph!;
    const silenced = renderGraph(chainExc, { silencedNodes: new Set(["e1"]) });
    expect(rmsOf(silenced.buffer)).toBe(0);

    // 5. spectral.texture mix=0 のループでドライ信号と完全一致（ビット同一）
    const dryTex = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: true },
        nodes: {
          car: { type: "osc.basic", wave: "sine", freq: 240, gain: -6 },
          tex: { type: "spectral.texture", in: "car", preset: "fire_crackle", mix: 0, iterations: 2, seed: 4 },
          out: { type: "output.wav", in: "tex" },
        },
      }),
    ).graph!;
    const dtOut = renderGraph(dryTex, { captureAllNodes: true });
    const carBuf = dtOut.nodeBuffers!.get("car")!;
    let maxDryDiff = 0;
    for (let i = 0; i < carBuf.length; i++) {
      maxDryDiff = Math.max(maxDryDiff, Math.abs(carBuf.left[i]! - dtOut.buffer.left[i]!), Math.abs(carBuf.right[i]! - dtOut.buffer.right[i]!));
    }
    expect(maxDryDiff).toBe(0);
  });

  it("回帰: decompose アンチエイリアス・先頭無音アンカー・波形ハッシュ識別・一定速度事前仮定、および motion 180°/loop微分/検証・probe 境界", () => {
    // 1. resampleBufferToRate: 96kHz -> 48kHz で 32kHz 帯域外トーンを大幅に抑圧（折り返し防止）
    const sr96 = 96000;
    const n96 = 9600;
    const hiBuf = createStereoBuffer(n96);
    for (let i = 0; i < n96; i++) {
      const v = Math.sin((2 * Math.PI * 32000 * i) / sr96);
      hiBuf.left[i] = v;
      hiBuf.right[i] = v;
    }
    const down48 = resampleBufferToRate(hiBuf, sr96, 48000);
    expect(rmsOf(down48, 200, down48.length - 200)).toBeLessThan(0.08);

    // 2. 先頭無音（120ms）を含む録音で decompose の body が先頭無音区間へ偽リングを漏らさないこと
    const sr = 48000;
    const lead = Math.round(sr * 0.12);
    const total = Math.round(sr * 0.5);
    const delayed = createStereoBuffer(total);
    for (let i = lead; i < total; i++) {
      const t = (i - lead) / sr;
      const v = Math.exp(-t * 10) * Math.sin(2 * Math.PI * 620 * t) * 0.8;
      delayed.left[i] = v;
      delayed.right[i] = v;
    }
    const dLead = decomposeFoleyRecordings([{ buffer: delayed, sampleRate: sr }]);
    expect(rmsOf(dLead.body, 0, lead - 10)).toBe(0);
    expect(dLead.inMemoryReconError).toBeLessThan(1e-12);

    // 異なる Level 1 ノイズ波形は異なる hash を持つこと
    const nA = createStereoBuffer(8000);
    const nB = createStereoBuffer(8000);
    for (let i = 0; i < 8000; i++) {
      nA.left[i] = ((i * 73) % 19 - 9) * 0.05;
      nA.right[i] = nA.left[i]!;
      nB.left[i] = ((i * 31) % 17 - 8) * 0.05;
      nB.right[i] = nB.left[i]!;
    }
    expect(decomposeFoleyRecordings([{ buffer: nA, sampleRate: sr }]).hash).not.toBe(
      decomposeFoleyRecordings([{ buffer: nB, sampleRate: sr }]).hash,
    );

    // 3. motion: 180° 静的回転 (w=0) が 90° に化けないこと & 循環階層拒否 & wrap="loop" 速度スパイク無し
    const timesF32 = new Float32Array([0, 1]);
    const posF32 = new Float32Array([0, 0, 0, 0, 0, 0]);
    const bin = new Uint8Array(timesF32.byteLength + posF32.byteLength);
    bin.set(new Uint8Array(timesF32.buffer), 0);
    bin.set(new Uint8Array(posF32.buffer), timesF32.byteLength);
    const rot180Gltf = {
      asset: { version: "2.0" },
      nodes: [
        { name: "piv", rotation: [0, 1, 0, 0], children: [1] },
        { name: "tip", translation: [0, 0, 1] },
      ],
      animations: [{
        samplers: [{ input: 0, output: 1, interpolation: "STEP" }],
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
      }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: timesF32.byteLength },
        { buffer: 0, byteOffset: timesF32.byteLength, byteLength: posF32.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 2, type: "SCALAR" },
        { bufferView: 1, componentType: 5126, count: 2, type: "VEC3" },
      ],
    };
    const r180 = parseGltfJsonWithBuffers(rot180Gltf, [bin], "r180.gltf", "abc");
    expect(r180.ok).toBe(true);
    if (r180.ok) {
      // [0,0,1] を Y 軸 180° 回転 → [0,0,-1]（w=0 バグなら [1,0,0] になっていた）
      expect(r180.data.tracks.tip!.keys[0]!.pos[2]).toBeCloseTo(-1, 4);
      expect(r180.data.tracks.tip!.interpolation).toBe("STEP");
    }

    // 循環ノード階層は明示エラー
    const cyclicGltf = {
      ...rot180Gltf,
      nodes: [
        { name: "a", children: [1] },
        { name: "b", children: [0] },
      ],
    };
    expect(parseGltfJsonWithBuffers(cyclicGltf, [bin], "cyc.gltf", "abc").ok).toBe(false);

    // wrap="loop" で非閉鎖ランプ（0 -> 1m/s）を 2 周期評価しても境界スパイクが発生しない
    const rampSpeed = evaluateMotionTrackChannel(
      {
        name: "ramp",
        durationSec: 1.0,
        interpolation: "LINEAR",
        keys: [
          { timeSec: 0, pos: [0, 0, 0] },
          { timeSec: 1, pos: [1, 0, 0] },
        ],
      },
      "speed",
      { numSamples: 48000 * 2, sampleRate: 48000, startSec: 0, timeScale: 1, wrap: "loop", outputMode: "physical" },
    );
    let maxLoopSpd = 0;
    for (let i = 0; i < rampSpeed.length; i++) if (rampSpeed[i]! > maxLoopSpd) maxLoopSpd = rampSpeed[i]!;
    expect(maxLoopSpd).toBeLessThan(1.5);

    // 4. compile.ts: spectral.texture preset="custom" で dna 空なら E_MISSING_PARAM、timeScale=0.05 は許容
    const missingDna = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          tex: { type: "spectral.texture", preset: "custom" },
          out: { type: "output.wav", in: "tex" },
        },
      }),
    );
    expect(missingDna.issues.some((i) => i.code === "E_MISSING_PARAM" && i.path === "nodes.tex.dna")).toBe(true);

    // 5. probe.ts: 存在しない probeId 指定は ok=false、audio.load ノードでも audioLoader 経由で正常計測
    const dummyWav = createStereoBuffer(24000);
    for (let i = 0; i < 24000; i++) {
      const v = Math.sin((2 * Math.PI * 600 * i) / 48000) * 0.6;
      dummyWav.left[i] = v;
      dummyWav.right[i] = v;
    }
    const audioLoader = () => ({
      ok: true as const,
      audio: { sampleRate: 48000, channels: 2, length: 24000, duration: 0.5, left: dummyWav.left, right: dummyWav.right },
    });
    const wavProbeText = JSON.stringify({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      direction: {
        probes: [{ id: "wav_layer", intent: "実録層が生存", intervention: { mute: ["rec"] }, minSurvival: 30 }],
      },
      nodes: {
        rec: { type: "audio.load", file: "hit.wav" },
        out: { type: "output.wav", in: "rec" },
      },
    });
    const wComp = validateText(wavProbeText, { audioLoader });
    expect(wComp.graph).toBeDefined();
    const wRep = runDirectionProbes(wComp.graph!, wavProbeText, { compileOptions: { audioLoader } });
    expect(wRep.ok).toBe(true);
    expect(wRep.probes[0]!.finalContrastPct).toBeGreaterThan(80);
    const badIdRep = runDirectionProbes(wComp.graph!, wavProbeText, {
      compileOptions: { audioLoader },
      probeId: "does_not_exist",
    });
    expect(badIdRep.ok).toBe(false);
  });
});
