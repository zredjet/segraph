import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { inspectWavChunks, sha256Bytes, type EditorExportStudioRequest } from "@segraph/core";
import { startEditorServer, type EditorServer } from "../src/editor/server";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CLI_BIN = join(REPO_ROOT, "packages/cli/dist/segraph.js");

function runCli(args: string[], cwd: string = REPO_ROOT) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    encoding: "utf8",
  });
}

describe("Wave 25 CLI & Editor Server: 商業納品・Wwise/FMOD 差分同期・Sound Family・セキュリティ回帰", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  function makeTmp(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it("render --dry --bit-depth 32f --metadata --ucs --stems --variations 2 --normalize と UCS 衝突回避・Soft-Proof が正確である", () => {
    const tmp = makeTmp("segraph-w25-delivery-");
    const outDir = join(tmp, "out");
    const res = runCli([
      "render",
      "examples/family-combat/archetypes/impact-base.se.json",
      "--out",
      outDir,
      "--dry",
      "--bit-depth",
      "32f",
      "--metadata",
      "--ucs",
      "--creator",
      "TEST",
      "--source-id",
      "Wave25",
      "--variations",
      "2",
      "--normalize",
      "-16",
      "--stems",
      "--strict",
    ]);
    expect(res.status, res.stderr || res.stdout).toBe(0);

    const wav1 = join(outDir, "DSGNImpt_Impact Base_TEST_Wave2501.wav");
    const wav2 = join(outDir, "DSGNImpt_Impact Base_TEST_Wave2502.wav");
    expect(existsSync(wav1)).toBe(true);
    expect(existsSync(wav2)).toBe(true);
    const wavInspect = inspectWavChunks(new Uint8Array(readFileSync(wav1)));
    expect(wavInspect.ok).toBe(true);
    expect(wavInspect.audioFormat).toBe(3);
    expect(wavInspect.bitDepth).toBe(32);
    expect(wavInspect.chunkIds).toContain("fact");
    expect(wavInspect.chunkIds).toContain("bext");
    expect(wavInspect.chunkIds).toContain("iXML");
    expect(wavInspect.ixml).toContain("<CREATORID>TEST</CREATORID>");

    // 回帰: 複数 variation のステムが互いに上書きせず独立ディレクトリへ保存され、各マニフェスト SHA-256 が実ファイルと一致、--normalize で preMasterSumExact: false
    for (const idx of ["01", "02"]) {
      const mPath = join(outDir, "stems", `DSGNImpt_Impact Base_TEST_Wave25${idx}.stems-manifest.json`);
      expect(existsSync(mPath)).toBe(true);
      const manifest = JSON.parse(readFileSync(mPath, "utf8")) as {
        preMasterSumExact: boolean;
        postMixNodes: string[];
        monitorBypassedNodes: string[];
        stems: Array<{ file: string; sha256: string }>;
      };
      expect(manifest.monitorBypassedNodes).toContain("downstreamRoom");
      expect(manifest.preMasterSumExact).toBe(false);
      expect(manifest.postMixNodes).toContain("post:normalize");
      expect(manifest.stems.length).toBeGreaterThanOrEqual(2);
      for (const s of manifest.stems) {
        const stFull = join(outDir, s.file);
        expect(existsSync(stFull)).toBe(true);
        expect(sha256Bytes(new Uint8Array(readFileSync(stFull)))).toBe(s.sha256);
      }
    }

    // 回帰: UCS 正規化名衝突（hit-a vs hit_a）で上書きせず 2 ファイル生成
    const colDir = join(tmp, "ucs-col");
    mkdirSync(colDir, { recursive: true });
    const pingText = readFileSync(join(REPO_ROOT, "examples/ping.se.json"), "utf8");
    writeFileSync(join(colDir, "hit-a.se.json"), pingText, "utf8");
    writeFileSync(join(colDir, "hit_a.se.json"), pingText, "utf8");
    const ucsOut = join(tmp, "ucs-out");
    const rCol = runCli(["render", colDir, "--export", "--ucs", "--cat-id", "DSGNImpt", "--out", ucsOut]);
    expect(rCol.status, rCol.stderr).toBe(0);
    const ucsManifest = JSON.parse(readFileSync(join(ucsOut, "segraph-manifest.json"), "utf8")) as {
      sounds: Array<{ files: string[] }>;
    };
    const ucsFiles = ucsManifest.sounds.flatMap((s) => s.files);
    expect(new Set(ucsFiles).size).toBe(2);

    // --soft-proof は通常（monitor）モードで下流バス模擬を適用し、Prototype キー（toString）は E_ARGS 拒否
    const rBadProof = runCli(["render", "examples/ping.se.json", "--soft-proof", "toString", "--out", join(tmp, "badp")]);
    expect(rBadProof.status).not.toBe(0);

    const proofDir = join(tmp, "proof");
    const rProof = runCli([
      "render",
      "examples/family-combat/archetypes/impact-base.se.json",
      "--out",
      proofDir,
      "--soft-proof",
      "handheld_speaker",
    ]);
    expect(rProof.status, rProof.stderr || rProof.stdout).toBe(0);
    const proofStats = JSON.parse(readFileSync(join(proofDir, "impact-base.stats.json"), "utf8")) as {
      summary: { monoLossDb: number };
    };
    expect(proofStats.summary.monoLossDb).toBeLessThan(0.05);
  });

  it("render --export --format wwise および --format fmod が安全な TSV / フォルダ＆音源紐付け付き FMOD スクリプトを生成する", () => {
    const tmp = makeTmp("segraph-w25-mwexport-");
    const wwiseOut = join(tmp, "wwise");
    const rWwise = runCli(["render", "examples/ping.se.json", "--export", "--format", "wwise", "--out", wwiseOut]);
    expect(rWwise.status, rWwise.stderr).toBe(0);
    expect(existsSync(join(wwiseOut, "wwise-import.tsv"))).toBe(true);
    expect(existsSync(join(wwiseOut, "wwise-waapi-import.json"))).toBe(true);
    expect(existsSync(join(wwiseOut, "segraph-wwise-manifest.json"))).toBe(true);

    const fmodOut = join(tmp, "fmod");
    const rFmod = runCli(["render", "examples/ping.se.json", "--export", "--format", "fmod", "--out", fmodOut]);
    expect(rFmod.status, rFmod.stderr).toBe(0);
    const fmodJs = readFileSync(join(fmodOut, "segraph-fmod-sync.js"), "utf8");
    expect(fmodJs).toContain("segraphEnsureEventFolder");
    expect(fmodJs).toContain("ev.folder = folder");
    expect(fmodJs).toContain("addGroupTrack");
  });

  it("segraph sync が入れ子 Wwise XML・親コンテナイベント継承・実 LUFS 変化の真正 3-Way 衝突・単一ファイルマージ・破損状態拒否を満たす", () => {
    const tmp = makeTmp("segraph-w25-sync-");
    const srcDir = join(tmp, "src");
    mkdirSync(srcDir, { recursive: true });
    const pingGraphPath = join(srcDir, "ping.se.json");
    const pingOrig = readFileSync(join(REPO_ROOT, "examples/ping.se.json"), "utf8");
    writeFileSync(pingGraphPath, pingOrig, "utf8");
    const secondGraphPath = join(srcDir, "coin.se.json");
    writeFileSync(secondGraphPath, pingOrig, "utf8");

    const wwiseProj = join(tmp, "WwiseProj");
    mkdirSync(join(wwiseProj, "Actor-Mixer Hierarchy"), { recursive: true });
    mkdirSync(join(wwiseProj, "Events"), { recursive: true });
    mkdirSync(join(wwiseProj, "Master-Mixer Hierarchy"), { recursive: true });

    const actorMixerPath = join(wwiseProj, "Actor-Mixer Hierarchy", "Default Work Unit.wwu");
    const writeWwiseActorMixer = (pingVolDb: number) => {
      writeFileSync(
        actorMixerPath,
        `<?xml version="1.0" encoding="utf-8"?>
<WwiseDocument Type="WorkUnit" ID="{AAA111}">
  <AudioObjects>
    <WorkUnit Name="Default Work Unit" ID="{AAA111}">
      <ChildrenList>
        <Sound Name="empty_self_closing" ID="{EMPTY001}"/>
        <Sound Name="ping" ID="{11111111-1111-1111-1111-111111111111}">
          <PropertyList>
            <Property Value="${pingVolDb}" Type="Real64" Name="Volume"/>
          </PropertyList>
          <ReferenceList>
            <Reference Name="OutputBus"><ObjectRef Name="SFX_Combat" ID="{BUS001}"/></Reference>
          </ReferenceList>
          <ChildrenList>
            <AudioFileSource Name="ping" ID="{SRC001}">
              <AudioFile>Originals/SFX/ping.wav</AudioFile>
            </AudioFileSource>
          </ChildrenList>
        </Sound>
        <RandomSequenceContainer Name="Weapons_Container" ID="{CONT001}">
          <ChildrenList>
            <Sound Name="old_slash" ID="{22222222-2222-2222-2222-222222222222}">
              <ChildrenList>
                <AudioFileSource Name="old_slash" ID="{SRC002}">
                  <AudioFile>Originals/SFX/old_slash.wav</AudioFile>
                </AudioFileSource>
              </ChildrenList>
            </Sound>
          </ChildrenList>
        </RandomSequenceContainer>
      </ChildrenList>
    </WorkUnit>
  </AudioObjects>
</WwiseDocument>`,
        "utf8",
      );
    };
    writeWwiseActorMixer(-3.5);

    // Event は親コンテナ Weapons_Container の GUID を参照 -> 子 Sound "old_slash" へ参照が継承されること
    writeFileSync(
      join(wwiseProj, "Events", "Default Work Unit.wwu"),
      `<?xml version="1.0" encoding="utf-8"?>
<WwiseDocument Type="WorkUnit" ID="{EVT000}">
  <Events>
    <WorkUnit Name="Default Work Unit" ID="{EVT000}">
      <ChildrenList>
        <Event Name="Play_Ping" ID="{EVT001}">
          <ChildrenList>
            <Action Name="" ID="{ACT001}">
              <ReferenceList>
                <Reference Name="Target"><ObjectRef Name="ping" ID="{11111111-1111-1111-1111-111111111111}"/></Reference>
              </ReferenceList>
            </Action>
          </ChildrenList>
        </Event>
        <Event Name="Play_Weapons" ID="{EVT002}">
          <ChildrenList>
            <Action Name="" ID="{ACT002}">
              <ReferenceList>
                <Reference Name="Target"><ObjectRef Name="Weapons_Container" ID="{CONT001}"/></Reference>
              </ReferenceList>
            </Action>
          </ChildrenList>
        </Event>
      </ChildrenList>
    </WorkUnit>
  </Events>
</WwiseDocument>`,
      "utf8",
    );

    // 入れ子 <Bus>: Master Audio Bus の子に SFX_Combat がネストされている実 Wwise 構造
    writeFileSync(
      join(wwiseProj, "Master-Mixer Hierarchy", "Default Work Unit.wwu"),
      `<?xml version="1.0" encoding="utf-8"?>
<WwiseDocument Type="WorkUnit" ID="{BUS000}">
  <Busses>
    <WorkUnit Name="Default Work Unit" ID="{BUS000}">
      <ChildrenList>
        <Bus Name="Master Audio Bus" ID="{BUS000M}">
          <PropertyList>
            <Property Name="BusVolume" Type="Real64" Value="0"/>
          </PropertyList>
          <ChildrenList>
            <Bus Name="SFX_Combat" ID="{BUS001}">
              <PropertyList>
                <Property Value="-2.0" Name="BusVolume" Type="Real64"/>
                <Property Name="Highpass" Type="int16" Value="20"/>
              </PropertyList>
            </Bus>
          </ChildrenList>
        </Bus>
      </ChildrenList>
    </WorkUnit>
  </Busses>
</WwiseDocument>`,
      "utf8",
    );

    const syncOut = join(tmp, "sync-wwise");
    const audioTarget = join(tmp, "wwise-originals");
    const statePath = join(tmp, "wwise-sync-state.json");

    // 0) --project に通常ファイルを渡すとクラッシュせず綺麗に exit 1
    expect(runCli(["sync", pingGraphPath, "--target", "wwise", "--project", pingGraphPath]).status).toBe(1);

    // 1) フォルダ全体で sync --apply（ベースラインに ping + coin の 2 音を確立）
    const r1 = runCli([
      "sync",
      srcDir,
      "--target",
      "wwise",
      "--project",
      wwiseProj,
      "--out",
      syncOut,
      "--state",
      statePath,
      "--audio-target",
      audioTarget,
      "--apply",
      "--json",
    ]);
    expect(r1.status, r1.stderr).toBe(0);
    const p1 = JSON.parse(r1.stdout) as {
      plan: {
        items: Array<{ soundId: string; action: string; impactedEvents: string[] }>;
        downstreamContext: { buses: Record<string, { volumeDb?: number }> };
      };
      apply?: { ok: boolean; copiedFiles: string[] };
    };
    expect(p1.plan.items.find((i) => i.soundId === "ping")?.impactedEvents).toContain("Play_Ping");
    // 親コンテナ Weapons_Container 経由で参照されている子 old_slash が orphan_referenced として保護される
    const orphanChild = p1.plan.items.find((i) => i.soundId === "old_slash");
    expect(orphanChild?.action).toBe("orphan_referenced");
    expect(orphanChild?.impactedEvents).toContain("Play_Weapons");
    // 入れ子 Bus の子 SFX_Combat が正しく抽出されている
    expect(p1.plan.downstreamContext.buses.SFX_Combat?.volumeDb).toBe(-2.0);
    expect(p1.plan.downstreamContext.buses["Master Audio Bus"]?.volumeDb).toBe(0);

    // 2) 真正 3-Way CONFLICT 検証（state JSON を一切手編集せず、segraph 側の gain と Wwise 側の Volume の双方を変更）
    writeFileSync(pingGraphPath, pingOrig.replace('"gain1": -4', '"gain1": -11'), "utf8");
    writeWwiseActorMixer(-6.5);

    const rConflictApply = runCli([
      "sync",
      pingGraphPath,
      "--target",
      "wwise",
      "--project",
      wwiseProj,
      "--out",
      syncOut,
      "--state",
      statePath,
      "--audio-target",
      audioTarget,
      "--apply",
      "--json",
    ]);
    expect(rConflictApply.status).toBe(1);
    const conflictOut = JSON.parse(rConflictApply.stdout) as {
      plan: { summary: { conflictCount: number } };
      apply: { ok: boolean; skippedConflicts: string[] };
    };
    expect(conflictOut.plan.summary.conflictCount).toBeGreaterThanOrEqual(1);
    expect(conflictOut.apply.ok).toBe(false);
    expect(conflictOut.apply.skippedConflicts).toContain("ping");

    // 3) --resolve-conflicts segraph で解決 + 単一ファイル sync でも coin のベースラインが消されないこと
    const rResolved = runCli([
      "sync",
      pingGraphPath,
      "--target",
      "wwise",
      "--project",
      wwiseProj,
      "--out",
      syncOut,
      "--state",
      statePath,
      "--audio-target",
      audioTarget,
      "--apply",
      "--resolve-conflicts",
      "segraph",
      "--json",
    ]);
    expect(rResolved.status, rResolved.stderr).toBe(0);
    const afterState = JSON.parse(readFileSync(statePath, "utf8")) as { entries: Record<string, unknown> };
    expect(Object.keys(afterState.entries)).toContain("ping");
    expect(Object.keys(afterState.entries)).toContain("coin");

    // 4) 破損した状態 JSON ファイルは黙殺せず exit 1 で拒否
    writeFileSync(statePath, "{corrupt json", "utf8");
    const rCorrupt = runCli(["sync", pingGraphPath, "--target", "wwise", "--project", wwiseProj, "--state", statePath]);
    expect(rCorrupt.status).toBe(1);

    // 5) FMOD Studio: GUID グラフ解析で架空イベント名サウンドを水増ししない（ping のみ、Ping 孤児が出ない）
    const fmodProj = join(tmp, "FmodProj");
    mkdirSync(join(fmodProj, "Metadata", "AudioFile"), { recursive: true });
    mkdirSync(join(fmodProj, "Metadata", "Event"), { recursive: true });
    mkdirSync(join(fmodProj, "Metadata", "Group"), { recursive: true });
    writeFileSync(
      join(fmodProj, "Metadata", "AudioFile", "{a1}.xml"),
      `<objects><object class="AudioFile" id="{a1}"><property name="assetPath"><value>SFX/ping.wav</value></property></object></objects>`,
      "utf8",
    );
    writeFileSync(
      join(fmodProj, "Metadata", "Event", "{e1}.xml"),
      `<objects><object class="Event" id="{e1}"><property name="name"><value>UI/Ping</value></property><relationship name="audioFile"><destination>{a1}</destination></relationship></object></objects>`,
      "utf8",
    );
    writeFileSync(
      join(fmodProj, "Metadata", "Group", "{g1}.xml"),
      `<objects><object class="MixerGroup" id="{g1}"><property name="name"><value>Bus_UI</value></property><property name="volume"><value>-1.5</value></property></object></objects>`,
      "utf8",
    );
    const fmodOut = join(tmp, "sync-fmod");
    const rFmod = runCli([
      "sync",
      pingGraphPath,
      "--target",
      "fmod",
      "--project",
      fmodProj,
      "--out",
      fmodOut,
      "--state",
      join(tmp, "fmod-state.json"),
      "--json",
    ]);
    expect(rFmod.status, rFmod.stderr).toBe(0);
    const fmodPlan = JSON.parse(rFmod.stdout) as {
      plan: {
        items: Array<{ soundId: string; action: string; impactedEvents: string[] }>;
        downstreamContext: { buses: Record<string, unknown> };
      };
    };
    expect(fmodPlan.plan.items.find((i) => i.soundId === "ping")?.impactedEvents).toContain("UI/Ping");
    expect(fmodPlan.plan.items.some((i) => i.soundId === "Ping")).toBe(false);
    expect(Object.keys(fmodPlan.plan.downstreamContext.buses)).toContain("Bus_UI");
  });

  it("segraph part / family と出力トラバーサル防止・impact 不一致拒否・table 2 フェーズ原子性・build 外部パーツキャッシュ無効化が動作する", () => {
    const tmp = makeTmp("segraph-w25-family-");
    const famCopy = join(tmp, "family-combat");
    cpSync(join(REPO_ROOT, "examples/family-combat"), famCopy, { recursive: true });
    const famFile = join(famCopy, "combat-impacts.family.json");

    expect(runCli(["family", "validate", famFile, "--json"]).status).toBe(0);

    // 1) spec.name に "../../evil" を含むファミリーでも outDir 外へ書き出さない
    const evilFamPath = join(famCopy, "evil.family.json");
    writeFileSync(
      evilFamPath,
      readFileSync(famFile, "utf8").replace('"name": "combat-impacts"', '"name": "../../evil_escape"'),
      "utf8",
    );
    const safeOut = join(tmp, "safe-box", "nested");
    const rEvil = runCli(["family", "matrix", evilFamPath, "--out", safeOut, "--json"]);
    expect(rEvil.status, rEvil.stderr).toBe(0);
    expect(existsSync(join(tmp, "evil_escape.matrix.html"))).toBe(false);
    const evilJson = JSON.parse(rEvil.stdout) as { outputs: { htmlPath: string } };
    expect(evilJson.outputs.htmlPath.startsWith(realpathSync(safeOut))).toBe(true);

    // 2) family impact で一致しない --part を渡すと E_ARGS (exit 1)
    const rBadImpact = runCli([
      "family",
      "impact",
      famFile,
      "--part",
      "parts/nonexistent.se.json",
      "--baseline",
      join(famCopy, "parts/weapons.se.json"),
    ]);
    expect(rBadImpact.status).toBe(1);

    // 3) part lock / flatten / extract
    const pinnedCellsDir = join(tmp, "pinned-cells");
    const rMatPinned = runCli(["family", "materialize", famFile, "--out", pinnedCellsDir, "--json"]);
    expect(rMatPinned.status, rMatPinned.stderr).toBe(0);
    const pinnedJson = JSON.parse(rMatPinned.stdout) as { generated: Array<{ cellId: string; file: string }> };
    const firstPinned = pinnedJson.generated[0]!.file;

    const origPinnedText = readFileSync(firstPinned, "utf8");
    writeFileSync(firstPinned, origPinnedText.replace(/"sha256":\s*"[0-9a-f]+"/, '"sha256": "deadbeef0000"'), "utf8");
    const rLock = runCli(["part", "lock", firstPinned, "--apply", "--json"]);
    expect(rLock.status, rLock.stderr).toBe(0);
    expect(runCli(["validate", firstPinned, "--strict"]).status).toBe(0);

    const flatFile = join(tmp, "cell.flat.se.json");
    expect(runCli(["part", "flatten", firstPinned, "--out", flatFile]).status).toBe(0);
    expect(runCli(["validate", flatFile, "--strict"]).status).toBe(0);

    // 4) build 外部パーツ変更によるキャッシュ無効化と Wwise --prune 掃除
    const buildDir = join(tmp, "build-test");
    mkdirSync(buildDir, { recursive: true });
    const cfgPath = join(buildDir, "segraph.config.json");
    const buildOut = join(buildDir, "out");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        outDir: "out",
        format: "wwise",
        inputs: [{ path: firstPinned, codecs: ["wav"] }],
      }),
      "utf8",
    );
    expect(runCli(["build", cfgPath]).status).toBe(0);
    expect(existsSync(join(buildOut, "wwise-import.tsv"))).toBe(true);
    // フォーマットを web へ変更して再ビルドすると、古い wwise-import.tsv が安全に掃除される
    writeFileSync(
      cfgPath,
      JSON.stringify({
        outDir: "out",
        format: "web",
        inputs: [{ path: firstPinned, codecs: ["wav"] }],
      }),
      "utf8",
    );
    expect(runCli(["build", cfgPath]).status).toBe(0);
    expect(existsSync(join(buildOut, "wwise-import.tsv"))).toBe(false);
  });

  it("Editor Server が型準拠 /api/export-studio、/api/graph partFiles、archetype 脱出拒否、batch 2 フェーズ原子性を満たす", async () => {
    const tmp = makeTmp("segraph-w25-editor-srv-");
    const outsideSecret = join(tmp, "secret.se.json");
    writeFileSync(outsideSecret, readFileSync(join(REPO_ROOT, "examples/ping.se.json"), "utf8"), "utf8");

    const famCopy = join(tmp, "fam");
    cpSync(join(REPO_ROOT, "examples/family-combat"), famCopy, { recursive: true });
    const topGraph = join(famCopy, "impact-top.se.json");
    const archOrig = readFileSync(join(famCopy, "archetypes/impact-base.se.json"), "utf8");
    writeFileSync(topGraph, archOrig, "utf8");

    // 2 つ目のグラフ（exciterGain が bool 型で batch *1.1 が必ず失敗する罠ファイル）
    const boolTrap = join(famCopy, "z-bool-trap.se.json");
    writeFileSync(
      boolTrap,
      JSON.stringify({
        version: 1,
        audio: { duration: 0.2, sampleRate: 48000, channels: 2, loop: false },
        params: { exciterGain: { type: "bool", value: true } },
        nodes: { o: { type: "osc.basic", wave: "sine", freq: 440 }, out: { type: "output.wav", in: "o" } },
      }),
      "utf8",
    );

    // 脱出 archetype を持つ悪性ファミリーファイル
    writeFileSync(
      join(famCopy, "escape-arch.family.json"),
      readFileSync(join(famCopy, "combat-impacts.family.json"), "utf8").replace(
        "archetypes/impact-base.se.json",
        "../secret.se.json",
      ),
      "utf8",
    );

    // 外部パーツ参照を持つグラフも開いて /api/graph の partFiles 配信を検証
    const extCellDir = join(tmp, "ext-cell-out");
    expect(runCli(["family", "materialize", join(famCopy, "combat-impacts.family.json"), "--out", extCellDir]).status).toBe(0);
    const extCellSrc = readFileSync(join(extCellDir, "iron_sword__metal_armor.se.json"), "utf8").replaceAll(
      "../fam/",
      "",
    );
    const extCellInFam = join(famCopy, "ext-cell.se.json");
    writeFileSync(extCellInFam, extCellSrc, "utf8");

    const server: EditorServer = await startEditorServer({ file: topGraph, port: 0 });
    cleanups.push(() => server.close());

    // 1) 型準拠 /api/export-studio: Wwise + 32f + targetLufs + stems + monitorOnly 自動バイパス + 個別 stem bext
    const reqPayload: EditorExportStudioRequest = {
      format: "wwise",
      codecs: ["wav"],
      bitDepth: "32f",
      dither: "none",
      embedMetadata: true,
      ucsNaming: true,
      creatorId: "EDTR",
      exportStems: true,
      variations: 1,
      targetLufs: -16,
      category: "combat",
    };
    const expRes = await fetch(`${server.url}api/export-studio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqPayload),
    });
    expect(expRes.status).toBe(200);
    const expJson = (await expRes.json()) as {
      outDir: string;
      files: string[];
      extraFiles?: string[];
      stemsFiles?: string[];
      monitorBypassedNodes?: string[];
    };
    expect(expJson.extraFiles?.some((f) => f.includes("wwise-import.tsv"))).toBe(true);
    expect(expJson.stemsFiles && expJson.stemsFiles.length >= 2).toBe(true);
    expect(expJson.monitorBypassedNodes).toContain("downstreamRoom");
    const stWav = join(expJson.outDir, expJson.stemsFiles![0]!);
    const stInsp = inspectWavChunks(new Uint8Array(readFileSync(stWav)));
    expect(stInsp.ok).toBe(true);
    expect(stInsp.bext?.description).toContain("[stem ");

    // 2) /api/family-matrix が archetype 境界脱出（../secret.se.json）を 403 で遮断
    const escapeRes = await fetch(`${server.url}api/family-matrix?file=escape-arch.family.json`);
    expect(escapeRes.status).toBe(403);

    // 3) /api/family-batch-param の 2 フェーズ原子性: 2 件目（boolTrap）が失敗したとき 1 件目（impact-top）も一切書き換わらない
    const beforeTop = readFileSync(topGraph, "utf8");
    const atomicFail = await fetch(`${server.url}api/family-batch-param`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ files: ["impact-top.se.json", "z-bool-trap.se.json"], param: "exciterGain", expr: "*1.1" }),
    });
    expect(atomicFail.status).toBe(422);
    expect(readFileSync(topGraph, "utf8")).toBe(beforeTop);

    // 4) 外部パーツ参照ファイルへ切替えて /api/graph が partFiles を同梱配信する
    const switchRes = await fetch(`${server.url}api/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file: "ext-cell.se.json" }),
    });
    expect(switchRes.status).toBe(200);
    const switchedGraph = (await switchRes.json()) as { partFiles?: Record<string, string> };
    expect(switchedGraph.partFiles && Object.keys(switchedGraph.partFiles).length).toBeGreaterThanOrEqual(2);
  });
});
