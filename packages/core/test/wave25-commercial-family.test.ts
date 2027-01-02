import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DOWNSTREAM_SOFT_PROOF_PRESETS,
  analyzeAudio,
  analyzeFamilyImpact,
  applyDownstreamSoftProof,
  applyRelativeParamEditText,
  canonicalizeJson,
  classifyFailureAttribution,
  computePartSha256,
  createStereoBuffer,
  decodeWav,
  encodeWav,
  evaluateFamilyMatrix,
  evaluatePartContracts,
  flattenExternalPartsText,
  formatUcsFilename,
  hashCanonicalJson,
  inferUcsCategory,
  inspectWavChunks,
  matchesSha256Prefix,
  materializeFamilyCell,
  parseFamilySpec,
  renameNode,
  renderFamilyMatrixSheetRgba,
  renderGraph,
  sha256Text,
  suggestSharedPartCandidates,
  swapNodeType,
  toggleNodeMonitorOnly,
  validateText,
  validateUcsFilename,
  type PartFileLoader,
  type PartFileLoadResult,
} from "../src/index";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function makeMemoryPartLoader(files: Record<string, string>): PartFileLoader {
  return (relPath: string): PartFileLoadResult => {
    const clean = relPath.replace(/^\.\//, "");
    const hit = files[clean] ?? files[relPath];
    return hit !== undefined ? { ok: true, text: hit, resolvedKey: clean } : { ok: false, message: `not found: ${relPath}` };
  };
}

describe("Wave 25 Core: 商業納品標準・Soft-Proof・外部パーツ・音響契約・Sound Family", () => {
  it("純粋 TS SHA-256 が NIST 標準・独立 UTF-8 既知ハッシュ・単独サロゲート置換・正規化 JSON 順序不変性を満たす", () => {
    expect(sha256Text("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Text("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Text("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    // 日本語 UTF-8 独立 SHA-256（Node crypto オラクルと完全一致）
    const expectedJp = createHash("sha256").update("日本語", "utf8").digest("hex");
    expect(sha256Text("日本語")).toBe(expectedJp);
    // 単独サロゲートは RFC 3629 準拠で U+FFFD と同一ハッシュになる
    expect(sha256Text("\uD800")).toBe(sha256Text("\uFFFD"));

    const h1 = hashCanonicalJson({ b: 2, a: [1, { y: true, x: "hi" }] });
    const h2 = hashCanonicalJson({ a: [1, { x: "hi", y: true }], b: 2 });
    expect(h1).toBe(h2);
    expect(canonicalizeJson({ z: 1, a: 2 })).toBe('{"a":2,"z":1}');
    expect(canonicalizeJson({ a: 1, undef: undefined as unknown as null })).toBe('{"a":1}');
    expect(canonicalizeJson([1, undefined as unknown as null])).toBe("[1,null]");
    expect(matchesSha256Prefix(h1.slice(0, 12), h1)).toBe(true);
    expect(matchesSha256Prefix("deadbeef", h1)).toBe(false);
  });

  it("encodeWav が 32f / 決定的 TPDF ディザ / BWF bext v2 / iXML / smpl / cue と奇数フレーム 24-bit mono 後方互換・破損 WAV 拒否を満たす", () => {
    const sr = 48000;
    const n = 2400;
    const buf = createStereoBuffer(n);
    for (let i = 0; i < n; i++) {
      const env = Math.exp(-i / 600);
      buf.left[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5 * env;
      buf.right[i] = Math.sin((2 * Math.PI * 554.37 * i) / sr) * 0.45 * env;
    }

    // 1) オプション省略時は従来通りの 44 バイト標準 PCM WAV（奇数フレーム 24-bit mono も 44 + 3 = 47B で完全一致）
    const plain16 = encodeWav(buf, sr, 2, 16);
    expect(plain16.byteLength).toBe(44 + n * 2 * 2);
    const plainInspect = inspectWavChunks(plain16);
    expect(plainInspect.ok).toBe(true);
    expect(plainInspect.chunkIds).toEqual(["fmt ", "data"]);

    const odd1 = createStereoBuffer(1);
    odd1.left[0] = 0.25;
    const mono24Odd = encodeWav(odd1, sr, 1, 24);
    expect(mono24Odd.byteLength).toBe(47);
    expect(new DataView(mono24Odd.buffer).getUint32(4, true)).toBe(39);
    expect(new DataView(mono24Odd.buffer).getUint32(40, true)).toBe(3);

    // 2) TPDF ディザは決定的であり、ディザ無しと数値が異なる
    const ditherA = encodeWav(buf, sr, 2, 16, { dither: "tpdf", ditherSeed: 42 });
    const ditherB = encodeWav(buf, sr, 2, 16, { dither: "tpdf", ditherSeed: 42 });
    expect(ditherA).toEqual(ditherB);
    let diffBytes = 0;
    for (let i = 44; i < ditherA.length; i++) {
      if (ditherA[i] !== plain16[i]) diffBytes++;
    }
    expect(diffBytes).toBeGreaterThan(100);

    // 3) 32-bit IEEE Float (18B fmt + fact) + BWF bext v2 + iXML (XML 特殊文字・制御文字除去・graphHash) + smpl + cue/LIST
    const wav32 = encodeWav(buf, sr, 2, "32f", {
      bext: {
        description: "Sword <Steel> & Shield",
        originator: "SEGRAPH",
        originatorReference: "SEGR0001",
        originationDate: "2027-01-02",
        originationTime: "00:00:00",
        loudnessLufs: -16.2,
        maxTruePeakDbtp: -1.4,
      },
      ixml: {
        project: "ARPG & Combat",
        note: "clean\u0000ctrl",
        category: "WEAPON",
        subcategory: "SWORD",
        catId: "WEAPSwrd",
        fxName: "Iron <Clash>",
        creatorId: "SEGR",
        sourceId: "Segraph",
        graphId: "sword_clash",
        graphHash: "abcdef123456",
        seed: 7,
      },
      loop: { startSample: 120, endSample: n - 120 },
      cues: [
        { timeSec: 0, label: "start" },
        { timeSec: 600 / sr, label: "impact_peak" },
      ],
    });

    const inspect = inspectWavChunks(wav32);
    expect(inspect.ok).toBe(true);
    expect(inspect.audioFormat).toBe(3);
    expect(inspect.bitDepth).toBe(32);
    expect(inspect.sampleRate).toBe(sr);
    expect(inspect.channels).toBe(2);
    expect(inspect.chunkIds).toContain("fact");
    expect(inspect.chunkIds).toContain("bext");
    expect(inspect.chunkIds).toContain("iXML");
    expect(inspect.chunkIds).toContain("smpl");
    expect(inspect.chunkIds).toContain("cue ");
    expect(inspect.chunkIds).toContain("LIST");
    expect(inspect.bext?.description).toContain("Sword <Steel> & Shield");
    expect(inspect.bext?.loudnessLufs).toBeCloseTo(-16.2, 2);
    expect(inspect.ixml).toContain("<CATID>WEAPSwrd</CATID>");
    expect(inspect.ixml).toContain("<GRAPH_HASH>abcdef123456</GRAPH_HASH>");
    expect(inspect.ixml).toContain("<NOTE>cleanctrl</NOTE>");
    expect(inspect.ixml).toContain("Iron &lt;Clash&gt;");
    expect(inspect.ixml).toContain("ARPG &amp; Combat");
    expect(inspect.loop).toEqual({ startSample: 120, endSample: n - 120 });
    expect(inspect.cues).toEqual([
      { id: 1, sample: 0, label: "start" },
      { id: 2, sample: 600, label: "impact_peak" },
    ]);

    // 4) 巨大 Float64 (1e40) でも Float32 Infinity にならず有限値へ飽和
    const hugeBuf = createStereoBuffer(4);
    hugeBuf.left[0] = 1e40;
    const hugeWav = encodeWav(hugeBuf, sr, 1, "32f");
    const hugeDec = decodeWav(hugeWav);
    expect(hugeDec.ok).toBe(true);
    if (hugeDec.ok) expect(Number.isFinite(hugeDec.audio.left[0]!)).toBe(true);

    // 5) 破損 RIFF / 境界超過チャンクを inspectWavChunks が厳密拒否
    const badRiff = new Uint8Array(plain16);
    new DataView(badRiff.buffer).setUint32(4, 4, true);
    expect(inspectWavChunks(badRiff).ok).toBe(false);

    const badData = new Uint8Array(plain16);
    new DataView(badData.buffer).setUint32(40, 0xffffffff, true);
    expect(inspectWavChunks(badData).ok).toBe(false);

    // decodeWav で 32-bit float を正しくデコードして原波形と一致
    const decoded = decodeWav(wav32);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.audio.channels).toBe(2);
      expect(decoded.audio.length).toBe(n);
      expect(Math.abs(decoded.audio.left[100]! - buf.left[100]!)).toBeLessThan(1e-6);
      expect(Math.abs(decoded.audio.right[100]! - buf.right[100]!)).toBeLessThan(1e-6);
    }
  });

  it("UCS v8 推定（部分文字列誤爆防止）・長大名バリアント切り詰め保護・検証が正常に動作する", () => {
    expect(inferUcsCategory("iron_sword_hit", "鋼の剣戟").catId).toBe("WEAPSwrd");
    // 回帰: "voice_line" が "ice"->GLASBrk に誤爆しない、"liquid_splash" が "ui"->UIButton に誤爆しない
    expect(inferUcsCategory("voice_line").catId).toBe("VOICProc");
    expect(inferUcsCategory("liquid_splash").catId).toBe("WATRSurf");

    const name = formatUcsFilename({
      catId: "WEAPSwrd",
      fxName: "Iron Sword Clash",
      creatorId: "SEGR",
      sourceId: "CombatFam",
      ext: ".wav",
    });
    expect(name).toBe("WEAPSwrd_Iron Sword Clash_SEGR_CombatFam.wav");
    expect(validateUcsFilename(name).valid).toBe(true);
    // 拡張子なしドット入り名も有効と判定
    expect(validateUcsFilename("WEAPSwrd_Ver 1.2_SEGR_Src").valid).toBe(true);
    expect(validateUcsFilename("bad_name.wav").valid).toBe(false);

    // 回帰: 64 文字超の fxName でも variant が切り捨てられず別ファイル名になる
    const longFx = "Super Long Cinematic Fantasy Heroic Impact Sound Effect Name Over 64 Chars";
    const fSoft = formatUcsFilename({ catId: "DSGNImpt", fxName: longFx, variant: "soft" });
    const fHard = formatUcsFilename({ catId: "DSGNImpt", fxName: longFx, variant: "hard" });
    expect(fSoft).not.toBe(fHard);
    expect(fSoft).toContain("Soft");
    expect(fHard).toContain("Hard");
  });

  it("monitorOnly バイパス・多入力部品境界バイパス・swapNodeType 保持・stems exact 判定・ループ Soft-Proof が正確である", () => {
    const graphObj = {
      version: 1,
      audio: { duration: 0.35, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        a: { type: "osc.basic", wave: "sine", freq: 440 },
        envA: { type: "env.adsr", in: "a", attack: 0.004, decay: 0.14, sustain: 0 },
        b: { type: "osc.basic", wave: "triangle", freq: 880 },
        envB: { type: "env.adsr", in: "b", attack: 0.004, decay: 0.1, sustain: 0 },
        mix: { type: "mix.layers", in1: "envA", gain1: -6, pan1: -0.4, in2: "envB", gain2: -9, pan2: 0.4, offset2: 0.03 },
        proofRoom: { type: "space.reverb", in: "mix", decay: 0.6, mix: 0.5, seed: 3, monitorOnly: true },
        out: { type: "output.wav", in: "proofRoom", bitDepth: "32f" },
      },
    };
    const origText = JSON.stringify(graphObj, null, 2);

    const compiled = validateText(origText);
    expect(compiled.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(compiled.graph).not.toBeNull();

    // monitor モード: proofRoom が適用されるため preMasterSumExact は false
    const mon = renderGraph(compiled.graph!, { renderMode: "monitor", captureStems: true });
    expect(mon.monitorBypassedNodes ?? []).toEqual([]);
    expect(mon.stemsBundle!.preMasterSumExact).toBe(false);
    expect(mon.stemsBundle!.postMixNodes).toContain("proofRoom");

    // export モード: proofRoom がバイパスされるため stems 合計 == master (preMasterSumExact === true)
    const exp = renderGraph(compiled.graph!, { renderMode: "export", captureStems: true });
    expect(exp.monitorBypassedNodes).toEqual(["proofRoom"]);
    expect(exp.stemsBundle!.preMasterSumExact).toBe(true);
    expect(exp.stemsBundle!.postMixNodes).toEqual([]);
    expect(exp.stemsBundle!.stems.length).toBe(2);

    let maxSumDiff = 0;
    for (let i = 0; i < exp.buffer.length; i++) {
      const sumL = exp.stemsBundle!.stems[0]!.buffer.left[i]! + exp.stemsBundle!.stems[1]!.buffer.left[i]!;
      const sumR = exp.stemsBundle!.stems[0]!.buffer.right[i]! + exp.stemsBundle!.stems[1]!.buffer.right[i]!;
      maxSumDiff = Math.max(maxSumDiff, Math.abs(sumL - exp.buffer.left[i]!), Math.abs(sumR - exp.buffer.right[i]!));
    }
    expect(maxSumDiff).toBeLessThan(1e-12);

    // 回帰: バイパス済み mix.layers が preMasterSumExact: true と誤認定しない
    const bypassedMixText = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        a: { type: "osc.basic", wave: "sine", freq: 440 },
        mix: { type: "mix.layers", in1: "a", gain1: -24, monitorOnly: true },
        out: { type: "output.wav", in: "mix" },
      },
    });
    const bmComp = validateText(bypassedMixText).graph!;
    const bmExp = renderGraph(bmComp, { renderMode: "export", captureStems: true, layersNodeId: "mix" });
    expect(bmExp.stemsBundle?.preMasterSumExact).toBe(false);

    // 回帰: 多入力部品（inputs: ["dry", "fx"]、内部 mix が in1: "fx", in2: "dry"）の monitorOnly: true は export で dry を素通しする
    const multiPartGraph = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      parts: {
        sendFx: {
          inputs: ["dry", "fx"],
          nodes: {
            m: { type: "mix.layers", in1: "fx", in2: "dry" },
          },
          out: "m",
        },
      },
      nodes: {
        drySrc: { type: "osc.basic", wave: "sine", freq: 440 },
        fxSrc: { type: "osc.basic", wave: "sine", freq: 880, disabled: true },
        p: { type: "part.sendFx", dry: "drySrc", fx: "fxSrc", monitorOnly: true },
        out: { type: "output.wav", in: "p" },
      },
    });
    const mpComp = validateText(multiPartGraph);
    expect(mpComp.issues.filter((i) => i.severity === "error")).toEqual([]);
    const mpExp = renderGraph(mpComp.graph!, { renderMode: "export" });
    expect(mpExp.monitorBypassedNodes).toEqual(["p"]);
    let maxDryPeak = 0;
    for (let i = 0; i < mpExp.buffer.length; i++) maxDryPeak = Math.max(maxDryPeak, Math.abs(mpExp.buffer.left[i]!));
    expect(maxDryPeak).toBeGreaterThan(0.5);

    // 回帰: swapNodeType が monitorOnly を維持する & toggleNodeMonitorOnly が最小差分で動作
    const swapped = swapNodeType(origText, "proofRoom", "space.room");
    expect(swapped).toContain('"monitorOnly": true');
    const toggledOff = toggleNodeMonitorOnly(origText, "proofRoom");
    expect(toggledOff).not.toContain('"monitorOnly"');
    const toggledOn = toggleNodeMonitorOnly(toggledOff, "proofRoom");
    expect(toggledOn).toContain('"monitorOnly": true');

    // 回帰: Soft-Proof が NaN 値でも非有限を出さず、handheld_speaker でモノラル化される
    const spSafe = applyDownstreamSoftProof(exp.buffer, 48000, {
      busName: "bad",
      volumeDb: 7000,
      reverbSend: 0.3,
      reverbDecaySec: Number.NaN,
      source: "custom",
    });
    expect(Number.isFinite(spSafe.left[0]!)).toBe(true);
    expect(Number.isFinite(spSafe.left[spSafe.length - 1]!)).toBe(true);

    const sp1 = applyDownstreamSoftProof(exp.buffer, 48000, DOWNSTREAM_SOFT_PROOF_PRESETS.handheld_speaker!);
    let maxLRDiff = 0;
    for (let i = 0; i < sp1.length; i++) maxLRDiff = Math.max(maxLRDiff, Math.abs(sp1.left[i]! - sp1.right[i]!));
    expect(maxLRDiff).toBeLessThan(1e-6);
  });

  it("外部パーツ + variants・連鎖エイリアス・1 パス引数置換・mod スコープ・ID 衝突・音響契約エッジケースがすべて正確である", () => {
    const leafLibObj = {
      version: 1,
      parts: {
        swordCore: {
          label: "金属ピン",
          inputs: [],
          params: {
            a: { type: "number", value: 1, min: 0, max: 5000 },
            b: { type: "number", value: 500, min: 0, max: 5000 },
          },
          nodes: {
            ctrl: { type: "mod.cv", wave: "sine", rate: 2 },
            m: { type: "phys.modal", material: "metal", freq: "$a + 10", decay: 0.16, seed: 1 },
          },
          out: "m",
        },
      },
    };
    const midLibObj = {
      version: 1,
      parts: {
        // part 省略時は mid 側のキー "swordCore" を引き継ぐ（呼び出し元 alias "myPart" に汚染されない）
        swordCore: { from: "leaf.se.json" },
      },
    };
    const validHash = computePartSha256(leafLibObj.parts.swordCore as never);

    const loader = makeMemoryPartLoader({
      "leaf.se.json": JSON.stringify(leafLibObj, null, 2),
      "mid.se.json": JSON.stringify(midLibObj, null, 2),
    });

    // 1) 連鎖外部パーツ + variants + 1 パス置換（caller "$b"=1000 が内部 param "b"=500 に捕捉されない）+ caller mod "ctrl" 非捕捉
    const consumer = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        params: {
          b: { type: "number", value: 1000, min: 200, max: 2000 },
        },
        variants: {
          high: { b: 1400 },
        },
        parts: {
          myPart: {
            from: "mid.se.json",
            part: "swordCore",
            sha256: validHash.slice(0, 12),
          },
        },
        nodes: {
          ctrl: { type: "mod.cv", wave: "sine", rate: 4 },
          p: { type: "part.myPart", a: "$b" },
          lim: { type: "dyn.limiter", in: "p", ceiling: -1.5, fadeOut: 0.04 },
          out: { type: "output.wav", in: "lim" },
        },
      },
      null,
      2,
    );
    const okRes = validateText(consumer, { partLoader: loader });
    expect(okRes.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(okRes.graph?.partSites?.[0]?.sha256).toBe(validHash);
    // 1 パス置換により p.freq は 1000 + 10 = 1010 Hz（誤捕捉なら 510 Hz）
    const pFreq = okRes.graph!.nodes.p!.params.freq;
    expect(pFreq?.kind === "const" ? pFreq.value : 0).toBeCloseTo(1010, 4);

    // 2) renameNode が未解決外部パーツサイトの入力参照も追従する
    const extInputGraph = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      parts: { fx: { from: "missing.se.json", part: "x" } },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 440 },
        p: { type: "part.fx", in: "src" },
        out: { type: "output.wav", in: "p" },
      },
    });
    const renamed = renameNode(extInputGraph, "src", "src2");
    expect((JSON.parse(renamed) as { nodes: { p: { in: string } } }).nodes.p.in).toBe("src2");

    // 3) 展開ノード ID 衝突 (p__ctrl vs ルートノード p__ctrl) を E_NAME で検出
    const collideObj = JSON.parse(consumer) as { nodes: Record<string, unknown> };
    collideObj.nodes.p__ctrl = collideObj.nodes.ctrl;
    delete collideObj.nodes.ctrl;
    const colRes = validateText(JSON.stringify(collideObj, null, 2), { partLoader: loader });
    expect(colRes.issues.some((i) => i.code === "E_NAME")).toBe(true);

    // 3b) 呼び出し元 { mod: "ctrl" } が部品内部ノード "ctrl" に誤捕捉されず、内部 mod だけ p__ctrl へ書き換わる
    const modScopeGraph = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      parts: {
        modPart: {
          params: {
            f: { type: "number", value: 440, min: 40, max: 4000 },
          },
          nodes: {
            ctrl: { type: "mod.cv", wave: "sine", rate: 2 },
            o: { type: "osc.basic", wave: "sine", freq: "$f", gain: { mod: "ctrl", base: 0.5, amount: 0.2 } },
          },
          out: "o",
        },
      },
      nodes: {
        ctrl: { type: "mod.cv", wave: "sine", rate: 7 },
        p: { type: "part.modPart", f: { mod: "ctrl", base: 440, amount: 80 } },
        out: { type: "output.wav", in: "p" },
      },
    });
    const modScopeRes = validateText(modScopeGraph);
    expect(modScopeRes.issues.filter((i) => i.severity === "error")).toEqual([]);
    const pFreqMod = modScopeRes.graph!.nodes.p!.params.freq;
    const pGainMod = modScopeRes.graph!.nodes.p!.params.gain;
    expect(pFreqMod?.kind === "modulated" ? pFreqMod.routes[0]?.sourceNode : "").toBe("ctrl");
    expect(pGainMod?.kind === "modulated" ? pGainMod.routes[0]?.sourceNode : "").toBe("p__ctrl");

    // 4) E_PART_HASH & 循環 E_CYCLE
    const badHashRes = validateText(consumer.replace(validHash.slice(0, 12), "000000000000"), { partLoader: loader });
    expect(badHashRes.issues.some((i) => i.code === "E_PART_HASH")).toBe(true);

    const cycLoader = makeMemoryPartLoader({
      "a.se.json": JSON.stringify({ version: 1, parts: { pa: { from: "b.se.json", part: "pb" } } }),
      "b.se.json": JSON.stringify({ version: 1, parts: { pb: { from: "a.se.json", part: "pa" } } }),
    });
    const cycRes = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        parts: { p: { from: "a.se.json", part: "pa" } },
        nodes: { n: { type: "part.p" }, out: { type: "output.wav", in: "n" } },
      }),
      { partLoader: cycLoader },
    );
    expect(cycRes.issues.some((i) => i.code === "E_CYCLE")).toBe(true);

    // 5) flattenExternalPartsText は CST 最小差分で外部パーツ展開し、loader なしで検証通過
    const flat = flattenExternalPartsText(consumer, loader);
    expect(flat.ok).toBe(true);
    if (flat.ok) {
      expect(flat.flattenedParts).toContain("myPart");
      expect(validateText(flat.text).issues.filter((i) => i.severity === "error")).toEqual([]);
    }

    // 6) 音響契約: 無音パーツが dominantBands:["sub"] を誤通過しない & バイパス済みサイトは契約スキップ
    const silentContractGraph = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      parts: {
        sil: {
          contract: { dominantBands: ["sub"] },
          nodes: { o: { type: "osc.basic", wave: "sine", freq: 440, disabled: true } },
          out: "o",
        },
      },
      nodes: {
        p: { type: "part.sil" },
        out: { type: "output.wav", in: "p" },
      },
    });
    const scGraph = validateText(silentContractGraph).graph!;
    const scRender = renderGraph(scGraph);
    expect(scRender.partContracts?.[0]?.passed).toBe(false);
    expect(scRender.partContracts?.[0]?.violations[0]?.metric).toBe("dominantBands");
    expect(classifyFailureAttribution(scRender.partContracts!, [])).toBe("part_contract_violation");
    expect(
      classifyFailureAttribution(scRender.partContracts!, [{ code: "W_SILENT", message: "silent", hint: "gain" }]),
    ).toBe("both");
    expect(classifyFailureAttribution([], [{ code: "W_CLIPPING", message: "clip", hint: "limit" }])).toBe(
      "composition_failure",
    );
    expect(classifyFailureAttribution([], [])).toBe("ok");

    // evaluatePartContracts 直接呼び出しも確認
    const directReports = evaluatePartContracts(scGraph, new Map([["p", scRender.buffer]]));
    expect(directReports.length).toBe(1);
    expect(directReports[0]!.passed).toBe(false);

    // サイト自体が disabled: true または export 時の monitorOnly: true なら契約評価をスキップする
    const disabledSiteObj = JSON.parse(silentContractGraph) as { nodes: { p: Record<string, unknown> } };
    disabledSiteObj.nodes.p.disabled = true;
    const dsRender = renderGraph(validateText(JSON.stringify(disabledSiteObj)).graph!);
    expect(dsRender.partContracts).toBeUndefined();

    const monSiteObj = JSON.parse(silentContractGraph) as { nodes: { p: Record<string, unknown> } };
    monSiteObj.nodes.p.monitorOnly = true;
    const msGraph = validateText(JSON.stringify(monSiteObj)).graph!;
    expect(renderGraph(msGraph, { renderMode: "monitor" }).partContracts?.[0]?.passed).toBe(false);
    expect(renderGraph(msGraph, { renderMode: "export" }).partContracts).toBeUndefined();
  });

  it("examples/family-combat の 3×3 Sound Family マトリクスが全セル契約 PASS・衝突ゼロ・決定的 PNG・7 列動的幅拡張を満たす", () => {
    const famDir = join(REPO_ROOT, "examples/family-combat");
    const famText = readFileSync(join(famDir, "combat-impacts.family.json"), "utf8");
    const archText = readFileSync(join(famDir, "archetypes/impact-base.se.json"), "utf8");

    const parsed = parseFamilySpec(famText);
    expect(parsed.issues).toEqual([]);
    expect(parsed.spec).toBeDefined();

    const fsLoader: PartFileLoader = (relPath: string): PartFileLoadResult => {
      try {
        return { ok: true, text: readFileSync(resolve(famDir, relPath), "utf8"), resolvedKey: resolve(famDir, relPath) };
      } catch (e) {
        return { ok: false, message: String(e) };
      }
    };

    const evalRes = evaluateFamilyMatrix(parsed.spec!, archText, fsLoader);
    expect(evalRes.ok).toBe(true);
    if (!evalRes.ok) return;
    const report = evalRes.report;
    expect(report.ok).toBe(true);
    expect(report.cells.length).toBe(9);
    expect(report.collisions).toEqual([]);
    expect(report.minAdjacentMargin).toBeGreaterThanOrEqual(parsed.spec!.discrimination.minAdjacentDistance);
    expect(report.partSummaries.length).toBe(6);
    for (const s of report.partSummaries) {
      expect(s.failedCells).toBe(0);
    }

    // 2D Matrix PNG の決定性検証 + 7 列時のキャンバス幅動的拡張（クリップ無し）
    const img1 = renderFamilyMatrixSheetRgba(report);
    const img2 = renderFamilyMatrixSheetRgba(report);
    expect(img1.width).toBe(img2.width);
    expect(img1.height).toBe(img2.height);
    expect(img1.data).toEqual(img2.data);

    const wideReport = {
      ...report,
      colAxis: {
        id: "col",
        label: "Col",
        entries: Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, label: `C${i}` })),
      },
    };
    const wideImg = renderFamilyMatrixSheetRgba(wideReport);
    expect(wideImg.width).toBeGreaterThan(1280);

    // 影響分析: 特定武器パーツを差し替えると対象 3 セルだけが影響を受ける
    const weaponsRaw = readFileSync(join(famDir, "parts/weapons.se.json"), "utf8");
    const weaponsModified = weaponsRaw.replace('"pitch": "1680 - $weight * 260"', '"pitch": "2800 - $weight * 260"');
    expect(weaponsModified).not.toBe(weaponsRaw);
    const afterLoader: PartFileLoader = (relPath: string): PartFileLoadResult => {
      if (relPath.endsWith("weapons.se.json")) return { ok: true, text: weaponsModified, resolvedKey: "mod:weapons" };
      return fsLoader(relPath);
    };
    const impactRes = analyzeFamilyImpact(parsed.spec!, archText, fsLoader, afterLoader);
    expect(impactRes.ok).toBe(true);
    if (!impactRes.ok) return;
    expect(impactRes.report.impactedCells).toBe(3);
    expect(impactRes.report.unchangedCells).toBe(6);
  });

  it("音色衝突・右チャンネル差分検知・__ 衝突拒否・空式/負絶対値/極小値 CST 編集・共通部品抽出が動作する", () => {
    // 回帰: エントリ ID に "__" を含むファミリーを拒否
    const badEntryId = parseFamilySpec(
      JSON.stringify({
        version: 1,
        name: "bad",
        archetype: "arch.se.json",
        axes: {
          a: { label: "A", entries: { a__b: { label: "AB" } } },
        },
      }),
    );
    expect(badEntryId.issues.some((i) => i.code === "E_NAME")).toBe(true);

    const libText = JSON.stringify({
      version: 1,
      parts: {
        toneA: { inputs: [], nodes: { o: { type: "osc.basic", wave: "sine", freq: 500 }, e: { type: "env.adsr", in: "o", attack: 0.005, decay: 0.15, sustain: 0 } }, out: "e" },
        toneB: { inputs: [], nodes: { o: { type: "osc.basic", wave: "sine", freq: 505 }, e: { type: "env.adsr", in: "o", attack: 0.005, decay: 0.15, sustain: 0 } }, out: "e" },
        bodyA: { inputs: ["in"], nodes: { f: { type: "filter.biquad", in: "in", mode: "lowpass", freq: 4000 } }, out: "f" },
      },
    });
    const archText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        params: {
          gain: { type: "number", value: -3, min: -12, max: 3 },
          tiny: { type: "number", value: 1e-7, min: 0, max: 1 },
        },
        parts: {
          weapon: { from: "lib.se.json", part: "toneA" },
          surface: { from: "lib.se.json", part: "bodyA" },
        },
        nodes: {
          w: { type: "part.weapon" },
          s: { type: "part.surface", in: "w" },
          mix: { type: "mix.layers", in1: "s", gain1: "$gain" },
          lim: { type: "dyn.limiter", in: "mix", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim" },
        },
      },
      null,
      2,
    );

    const parsedFam = parseFamilySpec(
      JSON.stringify({
        version: 1,
        name: "collide-test",
        archetype: "arch.se.json",
        discrimination: { minAdjacentDistance: 0.18, rowAxis: "w", colAxis: "s" },
        axes: {
          w: {
            label: "W",
            slot: "weapon",
            entries: {
              a: { label: "A", from: "lib.se.json", part: "toneA" },
              b: { label: "B", from: "lib.se.json", part: "toneB" },
            },
          },
          s: {
            label: "S",
            slot: "surface",
            entries: {
              x: { label: "X", from: "lib.se.json", part: "bodyA" },
            },
          },
        },
      }),
    );
    expect(parsedFam.issues).toEqual([]);
    const famSpec = parsedFam.spec!;

    const loader = makeMemoryPartLoader({ "lib.se.json": libText });
    const mat = materializeFamilyCell(famSpec, archText, { w: "b", s: "x" }, loader);
    expect(mat.ok).toBe(true);
    if (mat.ok) expect(mat.cell.cellId).toBe("b__x");

    const evalRes = evaluateFamilyMatrix(famSpec, archText, loader);
    expect(evalRes.ok).toBe(true);
    if (evalRes.ok) {
      expect(evalRes.report.ok).toBe(false);
      expect(evalRes.report.collisions.length).toBeGreaterThanOrEqual(1);
      expect(evalRes.report.collisions[0]!.distance).toBeLessThan(0.18);
    }

    // 相対 CST パラメータ編集: 正常 +2.5 / 負絶対値 =-6 / 極小値 1e-7 維持 / 空式・*・オーバーフロー拒否
    const edited = applyRelativeParamEditText(archText, "gain", "+2.5", true);
    expect(edited.changed).toBe(true);
    expect(edited.before).toBe(-3);
    expect(edited.after).toBe(-0.5);
    expect(archText.split("\n").filter((l, i) => l !== edited.nextText.split("\n")[i]).length).toBe(1);

    const negAbs = applyRelativeParamEditText(archText, "gain", "=-6", true);
    expect(negAbs.changed).toBe(true);
    expect(negAbs.after).toBe(-6);

    const keepTiny = applyRelativeParamEditText(archText, "tiny", "*1", true);
    expect(keepTiny.error).toBeUndefined();
    expect(keepTiny.after).toBe(1e-7);

    expect(applyRelativeParamEditText(archText, "gain", "", true).error).toBeDefined();
    expect(applyRelativeParamEditText(archText, "gain", "*", true).error).toBeDefined();
    expect(applyRelativeParamEditText(archText, "gain", "*1e308", true).error).toBeDefined();

    // 共通サブグラフ抽出候補
    const g1 = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        a: { type: "noise.color", color: "white", seed: 1 },
        b: { type: "filter.biquad", in: "a", mode: "bandpass", freq: 1200 },
        c: { type: "env.adsr", in: "b", attack: 0.005, decay: 0.1, sustain: 0 },
        out: { type: "output.wav", in: "c" },
      },
    });
    const g2 = JSON.stringify({
      version: 1,
      audio: { duration: 0.3, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        x: { type: "noise.color", color: "pink", seed: 2 },
        y: { type: "filter.biquad", in: "x", mode: "bandpass", freq: 900 },
        z: { type: "env.adsr", in: "y", attack: 0.004, decay: 0.12, sustain: 0 },
        out: { type: "output.wav", in: "z" },
      },
    });
    const candidates = suggestSharedPartCandidates(
      [
        { file: "one.se.json", text: g1 },
        { file: "two.se.json", text: g2 },
      ],
      2,
    );
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    expect(candidates[0]!.occurrenceCount).toBe(2);
    expect(candidates.some((c) => c.chainTypes.join(" -> ") === "noise.color -> filter.biquad -> env.adsr")).toBe(true);
  });
});
