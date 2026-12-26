import { describe, expect, it } from "vitest";
import {
  addNode,
  analyzeAudio,
  evaluateAudioScore,
  getNodeDef,
  getRawNodeParamValue,
  hasActiveNoteSequencer,
  isSustainedMusicalTone,
  renderGraph,
  scoreNodeQuery,
  setNodeValue,
  swapNodeType,
  validateText,
  type AudioStats,
} from "../src/index";

describe("Wave 23 Core: space.* プリセット別名統一・CST 整合・seq.notes 持続音程区別", () => {
  it("space.* 空間系 9 ノードで統一別名 preset（および room/material）が正規キーと 100% ビット一致で動作する", () => {
    const cases: Array<{
      type: string;
      canonicalKey: string;
      aliasKey: string;
      value: string;
    }> = [
      { type: "space.early", canonicalKey: "room", aliasKey: "preset", value: "hall" },
      { type: "space.room", canonicalKey: "material", aliasKey: "preset", value: "concrete" },
      { type: "space.room", canonicalKey: "material", aliasKey: "room", value: "cathedral_stone" },
      { type: "space.convolve", canonicalKey: "preset", aliasKey: "room", value: "stone_cave" },
      { type: "space.convolve", canonicalKey: "preset", aliasKey: "material", value: "large_hall" },
      { type: "space.plate", canonicalKey: "model", aliasKey: "preset", value: "gold_foil" },
      { type: "space.canopy", canonicalKey: "environment", aliasKey: "preset", value: "deep_forest" },
      { type: "space.outdoor", canonicalKey: "terrain", aliasKey: "preset", value: "canyon" },
      { type: "space.mic", canonicalKey: "model", aliasKey: "preset", value: "ribbon" },
      { type: "space.occlusion", canonicalKey: "material", aliasKey: "preset", value: "door" },
      { type: "space.diffuser", canonicalKey: "mode", aliasKey: "preset", value: "crystal_mist" },
    ];

    const makeGraph = (type: string, key: string, value: string) =>
      JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "phys.modal", material: "metal", freq: 520, decay: 0.12, seed: 7 },
          sp: { type, in: "src", [key]: value },
          lim: { type: "dyn.limiter", in: "sp", ceiling: -1.5, fadeOut: 0.03 },
          out: { type: "output.wav", in: "lim" },
        },
      });

    for (const c of cases) {
      const canon = validateText(makeGraph(c.type, c.canonicalKey, c.value));
      const alias = validateText(makeGraph(c.type, c.aliasKey, c.value));
      expect(canon.issues.filter((i) => i.severity === "error"), `${c.type} canonical`).toEqual([]);
      expect(alias.issues.filter((i) => i.severity === "error"), `${c.type} alias ${c.aliasKey}`).toEqual([]);
      expect(canon.graph).toBeDefined();
      expect(alias.graph).toBeDefined();

      const rCanon = renderGraph(canon.graph!);
      const rAlias = renderGraph(alias.graph!);
      expect(rAlias.buffer.length).toBe(rCanon.buffer.length);
      for (let i = 0; i < rCanon.buffer.length; i++) {
        expect(rAlias.buffer.left[i]).toBe(rCanon.buffer.left[i]);
        expect(rAlias.buffer.right[i]).toBe(rCanon.buffer.right[i]);
      }
    }
  });

  it("正規キーと別名の同時指定は E_STRUCTURE で検出し、別名の不正値エラーは記述キー位置を指す", () => {
    const dupGraph = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 440 },
        sp: { type: "space.early", in: "src", room: "hall", preset: "cave" },
        out: { type: "output.wav", in: "sp" },
      },
    });
    const dupRes = validateText(dupGraph);
    expect(dupRes.issues.some((i) => i.severity === "error" && i.code === "E_STRUCTURE" && i.path === "nodes.sp.preset")).toBe(true);

    const badEnumGraph = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 440 },
        sp: { type: "space.early", in: "src", preset: "nonexistent_room" },
        out: { type: "output.wav", in: "sp" },
      },
    });
    const badRes = validateText(badEnumGraph);
    expect(badRes.issues.some((i) => i.severity === "error" && i.path === "nodes.sp.preset")).toBe(true);
  });

  it("CST 編集（setNodeValue / addNode）と getRawNodeParamValue が別名記述ノードを重複なしで正規化できる", () => {
    const baseText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "sine", freq: 440 },
          sp: { type: "space.early", in: "src", preset: "hall", mix: 0.4 },
          out: { type: "output.wav", in: "sp" },
        },
      },
      null,
      2,
    );

    const earlyDef = getNodeDef("space.early")!;
    expect(getRawNodeParamValue({ type: "space.early", in: "src", preset: "hall" }, "room", earlyDef.params.room!)).toBe("hall");

    // GUI 経由で正規キー room を編集したとき、古い preset キーが除去され重複エラーにならない
    const edited = setNodeValue(baseText, "sp", "room", "cave");
    expect(edited).toContain('"room": "cave"');
    expect(edited).not.toContain('"preset"');
    const valAfterEdit = validateText(edited);
    expect(valAfterEdit.issues.filter((i) => i.severity === "error")).toEqual([]);

    // addNode でも別名キーを受け付け正規キーで挿入する
    const added = addNode(baseText, "space.room", { id: "rm", values: { in: "src", preset: "concrete" } });
    expect(added.text).toContain('"material": "concrete"');
    expect(validateText(added.text).issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("seq.notes 主体の調性ファンファーレは tonalSpikeIsMusical=true（持続音程）として区別され、非調性スパイクは従来通り検知する", () => {
    const fanfareText = JSON.stringify({
      version: 1,
      audio: { duration: 0.9, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: {
          type: "seq.notes",
          wave: "fm_bell",
          attack: 0.002,
          decay: 0.35,
          sustain: 0.25,
          release: 0.2,
          notes: [
            { at: 0, freq: "note('C5')", dur: 0.1 },
            { at: 0.1, freq: "note('E5')", dur: 0.1 },
            { at: 0.2, freq: "note('G5')", dur: 0.1 },
            { at: 0.3, freq: "note('C6')", dur: 0.45 },
          ],
        },
        lim: { type: "dyn.limiter", in: "mel", ceiling: -1.5, fadeOut: 0.06 },
        out: { type: "output.wav", in: "lim" },
      },
    });

    const compiled = validateText(fanfareText);
    expect(compiled.graph).toBeDefined();
    expect(hasActiveNoteSequencer(compiled.graph!)).toBe(true);

    const rendered = renderGraph(compiled.graph!);
    const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, compiled.graph!.audio, {
      tonalGraph: hasActiveNoteSequencer(compiled.graph!),
    });
    expect(stats.summary.tonalSpikeHz).not.toBeNull();
    expect(stats.summary.tonalSpikeRepeatCount).toBeGreaterThanOrEqual(2);
    expect(stats.summary.tonalSpikeIsMusical).toBe(true);
    expect(isSustainedMusicalTone(stats)).toBe(true);
    expect(stats.warnings.some((w) => w.code === "W_TONAL_REPEAT")).toBe(false);

    const score = evaluateAudioScore(stats);
    expect(score.breakdown.timbre).toBe(20);

    // 非調性ノード（seq.notes 無し）では hasActiveNoteSequencer は false
    const foleyText = JSON.stringify({
      version: 1,
      audio: { duration: 0.5, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        n: { type: "noise.color", color: "pink", seed: 1 },
        out: { type: "output.wav", in: "n" },
      },
    });
    const foleyCompiled = validateText(foleyText);
    expect(hasActiveNoteSequencer(foleyCompiled.graph!)).toBe(false);
  });

  it("敵対的レビュー回帰: hasActiveNoteSequencer の経路厳密性・広帯域混在時の非誤判定・非 seq.notes チャイム閾値一致", () => {
    // 1) seq.notes が CV 変調専用（modDeps のみ）または disabled / env.curve ゼロゲート / mix.layers 範囲外では false
    const cvOnlyText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        cvSeq: {
          type: "seq.notes",
          notes: [{ at: 0, freq: 440, dur: 0.2 }],
        },
        nz: {
          type: "noise.color",
          color: "pink",
          seed: 3,
          gain: { base: -6, mod: "cvSeq", amount: 3, source: "env" },
        },
        out: { type: "output.wav", in: "nz" },
      },
    });
    const cvCompiled = validateText(cvOnlyText);
    expect(cvCompiled.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(hasActiveNoteSequencer(cvCompiled.graph!)).toBe(false);

    const disabledSeqText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: { type: "seq.notes", disabled: true, notes: [{ at: 0, freq: 440, dur: 0.2 }] },
        nz: { type: "noise.color", color: "pink", seed: 1 },
        mix: { type: "mix.layers", in1: "nz", in2: "mel" },
        out: { type: "output.wav", in: "mix" },
      },
    });
    expect(hasActiveNoteSequencer(validateText(disabledSeqText).graph!)).toBe(false);

    const gatedSeqText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: { type: "seq.notes", notes: [{ at: 0, freq: 440, dur: 0.2 }] },
        gate: { type: "env.curve", in: "mel", level: 0, floor: 0 },
        nz: { type: "noise.color", color: "pink", seed: 1 },
        mix: { type: "mix.layers", in1: "nz", in2: "gate" },
        out: { type: "output.wav", in: "mix" },
      },
    });
    expect(hasActiveNoteSequencer(validateText(gatedSeqText).graph!)).toBe(false);

    // 1b) [MEDIUM-R2-1] dyn.compress の sidechain 専用接続および gain <= -90dB の無音 seq.notes は false
    const sidechainSeqText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        sc: { type: "seq.notes", notes: [{ at: 0, freq: 440, dur: 0.2 }] },
        nz: { type: "noise.color", color: "pink", seed: 2 },
        comp: { type: "dyn.compress", in: "nz", sidechain: "sc", threshold: -18, ratio: 4 },
        out: { type: "output.wav", in: "comp" },
      },
    });
    expect(hasActiveNoteSequencer(validateText(sidechainSeqText).graph!)).toBe(false);

    const mutedSeqText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: { type: "seq.notes", gain: -96, notes: [{ at: 0, freq: 440, dur: 0.2 }] },
        nz: { type: "noise.color", color: "pink", seed: 2 },
        mix: { type: "mix.layers", in1: "nz", in2: "mel" },
        out: { type: "output.wav", in: "mix" },
      },
    });
    expect(hasActiveNoteSequencer(validateText(mutedSeqText).graph!)).toBe(false);

    // 1c) [HIGH-R3-1] mod.chorus 等の音声 FX を通った seq.notes は true、mod.envfollow の sidechain 専用は false
    const chorusSeqText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: { type: "seq.notes", notes: [{ at: 0, freq: 523.25, dur: 0.25 }] },
        ch: { type: "mod.chorus", in: "mel", mix: 0.35 },
        out: { type: "output.wav", in: "ch" },
      },
    });
    expect(hasActiveNoteSequencer(validateText(chorusSeqText).graph!)).toBe(true);

    const envFollowSidechainText = JSON.stringify({
      version: 1,
      audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        sc: { type: "seq.notes", notes: [{ at: 0, freq: 440, dur: 0.2 }] },
        nz: { type: "noise.color", color: "pink", seed: 2 },
        ef: { type: "mod.envfollow", in: "nz", sidechain: "sc", target: "lowpass" },
        out: { type: "output.wav", in: "ef" },
      },
    });
    expect(hasActiveNoteSequencer(validateText(envFollowSidechainText).graph!)).toBe(false);

    // 2) targetNodeId 指定で途中ノード（非 seq.notes 枝）を解析する場合は false、出力全体は true
    const mixedText = JSON.stringify({
      version: 1,
      audio: { duration: 0.8, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        mel: { type: "seq.notes", gain: -24, notes: [{ at: 0, freq: 523.25, dur: 0.2 }] },
        foley: { type: "noise.color", color: "white", seed: 9, gain: -6 },
        spike: { type: "osc.basic", wave: "sine", freq: 1480, gain: -8 },
        mix: { type: "mix.layers", in1: "foley", in2: "spike", in3: "mel" },
        lim: { type: "dyn.limiter", in: "mix", ceiling: -1.5, fadeOut: 0.04 },
        out: { type: "output.wav", in: "lim" },
      },
    });
    const mixedComp = validateText(mixedText);
    expect(hasActiveNoteSequencer(mixedComp.graph!, "foley")).toBe(false);
    expect(hasActiveNoteSequencer(mixedComp.graph!)).toBe(true);
    // 広帯域ノイズ優勢（flatness >= 0.15）の混在グラフでは tonalSpikeIsMusical が誤って true にならない
    const mixedRen = renderGraph(mixedComp.graph!);
    const mixedStats = analyzeAudio(mixedRen.buffer, mixedRen.stereoBeforeMono, mixedComp.graph!.audio, {
      tonalGraph: true,
    });
    expect(mixedStats.summary.flatness).toBeGreaterThanOrEqual(0.15);
    expect(mixedStats.summary.tonalSpikeIsMusical).not.toBe(true);

    // 3) 非 seq.notes の音楽チャイム（flatness=0.09 < 0.12, pitchedSliceRatio=0.75）は score.ts と一致して持続音程と判定
    const synthStats: AudioStats = {
      audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false, samples: 28800 },
      summary: {
        leadingSilenceMs: 0,
        attackMs: 2,
        peakTimeMs: 10,
        activeDurationMs: 550,
        peakDb: -2,
        truePeakDbtp: -1.8,
        rmsDb: -16,
        lufs: -15,
        crestDb: 14,
        dcOffset: 0,
        centroidHz: 1100,
        flatness: 0.09,
        dominantPitchHz: 880,
        dominantNote: "A5",
        monoLossDb: 0,
        phoneLossDb: 2,
        stereoRmsDb: -16,
        monoRmsDb: -16,
        phoneRmsDb: -18,
        tailResurgenceDb: 0,
        tailResurgenceTimeMs: null,
        tailResurgencePeakDiffDb: null,
        tailResurgenceContinuous: false,
        tonalSpikeHz: 880,
        tonalSpikeRepeatCount: 4,
        tonalSpikeProminenceDb: 28,
        tonalSpikeTimesMs: [60, 140, 220, 300],
        bands: { sub: 0.01, bass: 0.05, lowMid: 0.1, mid: 0.64, presence: 0.15, air: 0.05 },
      },
      slices: [
        { index: 0, startMs: 0, endMs: 150, rmsDb: -12, peakDb: -2, centroidHz: 1100, peakFreqHz: 880, flatness: 0.08, pitchHz: 880, note: "A5" },
        { index: 1, startMs: 150, endMs: 300, rmsDb: -16, peakDb: -6, centroidHz: 1100, peakFreqHz: 880, flatness: 0.09, pitchHz: 880, note: "A5" },
        { index: 2, startMs: 300, endMs: 450, rmsDb: -20, peakDb: -10, centroidHz: 1100, peakFreqHz: 880, flatness: 0.09, pitchHz: 880, note: "A5" },
        { index: 3, startMs: 450, endMs: 600, rmsDb: -28, peakDb: -18, centroidHz: 1100, peakFreqHz: 880, flatness: 0.1, pitchHz: null, note: null },
      ],
      loopSeam: null,
      warnings: [],
    };
    expect(isSustainedMusicalTone(synthStats)).toBe(true);
    expect(isSustainedMusicalTone({ ...synthStats, audio: { ...synthStats.audio, loop: true } })).toBe(false);
  });

  it("敵対的レビュー回帰: 別名2重指定の正確なメッセージ・typo正規化提案・検索・swapNodeType 追従", () => {
    // 1) 正規キー無しで別名2種を同時指定（space.room の preset + room）
    const dualAliasText = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 440 },
        sp: { type: "space.room", in: "src", preset: "concrete", room: "wood" },
        out: { type: "output.wav", in: "sp" },
      },
    });
    const dualRes = validateText(dualAliasText);
    const dupErr = dualRes.issues.find((i) => i.code === "E_STRUCTURE");
    expect(dupErr).toBeDefined();
    expect(dupErr!.message).toContain('"preset", "room"');
    expect(dupErr!.message).not.toContain('パラメータ "material" と別名');

    // 2) typo "presett" on space.early は正規キー "room" を提案する（使えるキーと矛盾しない）
    const typoText = JSON.stringify({
      version: 1,
      audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
      nodes: {
        src: { type: "osc.basic", wave: "sine", freq: 440 },
        sp: { type: "space.early", in: "src", presett: "hall" },
        out: { type: "output.wav", in: "sp" },
      },
    });
    const typoRes = validateText(typoText);
    const unkErr = typoRes.issues.find((i) => i.code === "E_UNKNOWN_KEY");
    expect(unkErr).toBeDefined();
    expect(unkErr!.hint).toContain('"room"');

    // 3) scoreNodeQuery が alias "preset" で space.early / space.room を発見する
    expect(scoreNodeQuery(getNodeDef("space.early")!, "preset")).toBeGreaterThan(0);
    expect(scoreNodeQuery(getNodeDef("space.room")!, "preset")).toBeGreaterThan(0);

    // 4) swapNodeType が別名キーを新ノードの正規キーへ安全に移行・非互換値は除去する
    const earlyAliasText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "sine", freq: 440 },
          sp: { type: "space.early", in: "src", preset: "hall", mix: 0.35 },
          out: { type: "output.wav", in: "sp" },
        },
      },
      null,
      2,
    );
    // 別ノードへ切替時、別名キーの値が新ノード列挙に存在しない場合は安全に除去される
    const toConvolve = swapNodeType(earlyAliasText, "sp", "space.convolve");
    expect(toConvolve).not.toContain('"preset"');
    expect(validateText(toConvolve).issues.filter((i) => i.severity === "error")).toEqual([]);

    const toRoom = swapNodeType(earlyAliasText, "sp", "space.room");
    expect(toRoom).not.toContain('"preset"');
    expect(validateText(toRoom).issues.filter((i) => i.severity === "error")).toEqual([]);

    // 別名キーが新ノードの列挙値に適合する場合は正規キーへ正規化移行される（重複キー無し）
    const migrateToConvolveText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "sine", freq: 440 },
          sp: { type: "space.reverb", in: "src", room: "large_hall", mix: 0.35 },
          out: { type: "output.wav", in: "sp" },
        },
      },
      null,
      2,
    );
    const migratedConvolve = swapNodeType(migrateToConvolveText, "sp", "space.convolve");
    expect(migratedConvolve).toContain('"preset": "large_hall"');
    expect(migratedConvolve).not.toContain('"room"');
    expect(validateText(migratedConvolve).issues.filter((i) => i.severity === "error")).toEqual([]);

    const migrateToEarlyText = JSON.stringify(
      {
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          src: { type: "osc.basic", wave: "sine", freq: 440 },
          sp: { type: "space.reverb", in: "src", preset: "hall", mix: 0.35 },
          out: { type: "output.wav", in: "sp" },
        },
      },
      null,
      2,
    );
    const migratedEarly = swapNodeType(migrateToEarlyText, "sp", "space.early");
    expect(migratedEarly).toContain('"room": "hall"');
    expect(migratedEarly).not.toContain('"preset"');
    expect(validateText(migratedEarly).issues.filter((i) => i.severity === "error")).toEqual([]);
  });
});
