import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { generateTypeScriptCatalog } from "../src/codegen";
import type { ExportSoundEntry } from "../src/export";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const cliBin = join(root, "packages/cli/dist/segraph.js");
const tscBin = join(root, "node_modules/.bin/tsc");

function runCli(args: string[], cwd = root) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd,
    encoding: "utf8",
  });
}

interface MockGainNode {
  gain: { value: number };
  connectedTo: unknown[];
  disconnected: boolean;
  connect: (dest: unknown) => unknown;
  disconnect: () => void;
}

interface MockSourceNode {
  buffer: unknown;
  loop: boolean;
  playbackRate: { value: number };
  started: boolean;
  stopped: boolean;
  onended: (() => void) | null;
  connectedTo: unknown[];
  connect: (dest: unknown) => unknown;
  start: () => void;
  stop: () => void;
}

function createMockAudioEnv(opts: {
  canPlayMap?: Record<string, string>;
  initialState?: string;
  failDecodeExts?: string[];
  failFetchFiles?: Set<string>;
  htmlFetchFiles?: Set<string>;
  fetchDelayMs?: number;
  throwOnCreateContext?: boolean;
  failContextFirstN?: number;
  fireOnEndedOnStop?: boolean;
  blockResumeUntil?: () => boolean;
  rejectResumeUntil?: () => boolean;
}) {
  const createdGains: MockGainNode[] = [];
  const createdSources: MockSourceNode[] = [];
  const fetchedUrls: string[] = [];
  const decodedBuffers: string[] = [];
  let resumeCalls = 0;
  let createContextAttempts = 0;

  const makeGain = (): MockGainNode => {
    const node: MockGainNode = {
      gain: { value: 1 },
      connectedTo: [],
      disconnected: false,
      connect(dest: unknown) {
        node.connectedTo.push(dest);
        return dest;
      },
      disconnect() {
        node.disconnected = true;
      },
    };
    createdGains.push(node);
    return node;
  };

  const makeSource = (): MockSourceNode => {
    const node: MockSourceNode = {
      buffer: null,
      loop: false,
      playbackRate: { value: 1 },
      started: false,
      stopped: false,
      onended: null,
      connectedTo: [],
      connect(dest: unknown) {
        node.connectedTo.push(dest);
        return dest;
      },
      start() {
        node.started = true;
      },
      stop() {
        node.stopped = true;
        if (opts.fireOnEndedOnStop !== false) {
          node.onended?.();
        }
      },
    };
    createdSources.push(node);
    return node;
  };

  const destination = { kind: "ctx.destination" };
  const ctx = {
    state: opts.initialState ?? "running",
    destination,
    resume() {
      resumeCalls++;
      if (opts.rejectResumeUntil && !opts.rejectResumeUntil()) {
        return Promise.reject(new Error("InvalidStateError: audio session interrupted"));
      }
      if (opts.blockResumeUntil && !opts.blockResumeUntil()) {
        return new Promise<void>(() => {
          // ブラウザのジェスチャ前オートプレイ拒否（永久 pending）を再現
        });
      }
      this.state = "running";
      return Promise.resolve();
    },
    createGain: makeGain,
    createBufferSource: makeSource,
    async decodeAudioData(arr: ArrayBuffer) {
      const tag = new TextDecoder().decode(new Uint8Array(arr));
      const failExts = opts.failDecodeExts ?? [];
      if (failExts.some((ext) => tag.endsWith(ext))) {
        throw new Error(`EncodingError: unsupported format (${tag})`);
      }
      decodedBuffers.push(tag);
      return { tag };
    },
  };

  const mockFetch = async (url: string) => {
    fetchedUrls.push(url);
    if (opts.fetchDelayMs && opts.fetchDelayMs > 0) {
      await new Promise((r) => setTimeout(r, opts.fetchDelayMs));
    }
    const file = url.split("/").pop() ?? url;
    if (opts.failFetchFiles?.has(file)) {
      return {
        ok: false,
        status: 500,
        headers: new Headers({ "content-type": "text/plain" }),
        async arrayBuffer() {
          return new ArrayBuffer(0);
        },
      };
    }
    if (opts.htmlFetchFiles?.has(file)) {
      const htmlBytes = new TextEncoder().encode("<!doctype html><html><body>SPA</body></html>");
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
        async arrayBuffer() {
          return htmlBytes.buffer.slice(htmlBytes.byteOffset, htmlBytes.byteOffset + htmlBytes.byteLength);
        },
      };
    }
    const bytes = new TextEncoder().encode(file);
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "audio/octet-stream" }),
      async arrayBuffer() {
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      },
    };
  };

  class MockAudio {
    canPlayType(mime: string): string {
      return opts.canPlayMap?.[mime] ?? "";
    }
  }

  const MockAudioContext = function MockAudioContextCtor() {
    createContextAttempts++;
    if (opts.throwOnCreateContext || (opts.failContextFirstN !== undefined && createContextAttempts <= opts.failContextFirstN)) {
      throw new Error("AudioContext hardware limit reached");
    }
    return ctx;
  };

  return {
    ctx,
    destination,
    createdGains,
    createdSources,
    fetchedUrls,
    decodedBuffers,
    get resumeCalls() {
      return resumeCalls;
    },
    mockFetch,
    MockAudio,
    MockAudioContext,
  };
}

function loadGeneratedSePlayer(entries: readonly ExportSoundEntry[]) {
  const tsCode = generateTypeScriptCatalog(entries);
  const { code } = transformSync(tsCode, { loader: "ts", format: "cjs", target: "es2022" });
  const moduleObj: { exports: Record<string, unknown> } = { exports: {} };
  const fn = new Function("module", "exports", code);
  fn(moduleObj, moduleObj.exports);
  return {
    tsCode,
    SE_CATALOG: moduleObj.exports.SE_CATALOG as Record<string, { files: string[]; category: string }>,
    SePlayer: moduleObj.exports.SePlayer as new (...args: unknown[]) => Record<string, unknown>,
  };
}

describe("Wave 23 CLI & Codegen: Safari フォールバック・本番 SePlayer・config 連動 audit・codegenOut・自動 prune", () => {
  it("生成される se-catalog.ts（通常＋空カタログ）が strict + noUncheckedIndexedAccess + erasableSyntaxOnly で型検査を通過する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w23-tsc-"));
    try {
      const sampleEntries: ExportSoundEntry[] = [
        {
          id: "slash",
          category: "combat",
          files: ["slash_01.mp3", "slash_01.ogg", "slash_02.mp3", "slash_02.ogg"],
          loop: false,
          duration: 0.45,
          lufs: -14,
          truePeakDbtp: -1,
          totalBytes: 24000,
        },
        {
          id: "bgm-loop",
          category: "ambience",
          files: ["bgm-loop.ogg", "bgm-loop.wav"],
          loop: true,
          duration: 2.0,
          lufs: -22,
          truePeakDbtp: -3,
          totalBytes: 64000,
        },
      ];
      writeFileSync(join(tmp, "se-catalog.ts"), generateTypeScriptCatalog(sampleEntries), "utf8");
      writeFileSync(join(tmp, "empty-catalog.ts"), generateTypeScriptCatalog([]), "utf8");
      writeFileSync(
        join(tmp, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "ESNext",
              moduleResolution: "bundler",
              lib: ["ES2022", "DOM"],
              strict: true,
              noUncheckedIndexedAccess: true,
              erasableSyntaxOnly: true,
              noEmit: true,
              skipLibCheck: true,
            },
            include: ["*.ts"],
          },
          null,
          2,
        ),
        "utf8",
      );

      const res = spawnSync(tscBin, ["-p", join(tmp, "tsconfig.json")], { encoding: "utf8" });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("SePlayer が Safari OGG 非対応・config.codec 順尊重・decodeAudioData 自動フォールバックを正しく行う", async () => {
    const entries: ExportSoundEntry[] = [
      {
        id: "hit",
        category: "combat",
        files: ["hit_01.mp3", "hit_01.ogg", "hit_02.mp3", "hit_02.ogg"],
        loop: false,
        duration: 0.3,
        lufs: -14,
        truePeakDbtp: -1,
        totalBytes: 12000,
      },
      {
        id: "boom",
        category: "explosion",
        files: ["boom_01.ogg", "boom_01.wav", "boom_02.ogg", "boom_02.wav"],
        loop: false,
        duration: 0.8,
        lufs: -12,
        truePeakDbtp: -1,
        totalBytes: 30000,
      },
    ];
    const { SePlayer } = loadGeneratedSePlayer(entries);
    const origFetch = globalThis.fetch;
    const origAudio = (globalThis as Record<string, unknown>).Audio;

    try {
      // 1) Chrome 相当（ogg / mp3 / wav すべて対応）: config.codec の記述順（hit は mp3 優先、boom は ogg 優先）を尊重
      const chromeEnv = createMockAudioEnv({
        canPlayMap: {
          'audio/ogg; codecs="vorbis"': "probably",
          "audio/mpeg": "probably",
          'audio/wav; codecs="1"': "probably",
        },
      });
      (globalThis as Record<string, unknown>).Audio = chromeEnv.MockAudio;
      globalThis.fetch = chromeEnv.mockFetch as unknown as typeof fetch;

      const chromePlayer = new SePlayer(chromeEnv.ctx, "/audio");
      expect((chromePlayer.pickPool as (f: string[]) => string[])(entries[0]!.files)).toEqual(["hit_01.mp3", "hit_02.mp3"]);
      expect((chromePlayer.pickPool as (f: string[]) => string[])(entries[1]!.files)).toEqual(["boom_01.ogg", "boom_02.ogg"]);

      // 2) Safari 相当（OGG Vorbis 非対応 ""）: ["ogg", "wav"] でも .wav を自動選択し無音エラーにならない
      const safariEnv = createMockAudioEnv({
        canPlayMap: {
          'audio/ogg; codecs="vorbis"': "",
          "audio/mpeg": "probably",
          'audio/wav; codecs="1"': "probably",
        },
        failDecodeExts: [".ogg"],
      });
      (globalThis as Record<string, unknown>).Audio = safariEnv.MockAudio;
      globalThis.fetch = safariEnv.mockFetch as unknown as typeof fetch;

      const safariPlayer = new SePlayer(safariEnv.ctx, "/audio/");
      expect((safariPlayer.pickPool as (f: string[]) => string[])(entries[1]!.files)).toEqual(["boom_01.wav", "boom_02.wav"]);
      await (safariPlayer.preload as (ids: string[]) => Promise<void>)(["boom"]);
      expect(safariEnv.fetchedUrls.every((u) => u.endsWith(".wav"))).toBe(true);

      // 3) canPlayType が偽陽性 ("maybe") でも decodeAudioData 失敗時に同バリエーションの別コーデックへ自動フォールバックし、以後は壊れた .ogg をスキップ
      const fallbackEnv = createMockAudioEnv({
        canPlayMap: {
          'audio/ogg; codecs="vorbis"': "maybe",
          "audio/mpeg": "probably",
          'audio/wav; codecs="1"': "probably",
        },
        failDecodeExts: [".ogg"],
      });
      (globalThis as Record<string, unknown>).Audio = fallbackEnv.MockAudio;
      globalThis.fetch = fallbackEnv.mockFetch as unknown as typeof fetch;

      const fbPlayer = new SePlayer(fallbackEnv.ctx, "/sfx");
      const src1 = (await (fbPlayer.play as (id: string) => Promise<MockSourceNode | null>)("boom"))!;
      expect(src1).not.toBeNull();
      expect((src1.buffer as { tag: string }).tag).toMatch(/^boom_0[12]\.wav$/);
      // 同一バリエーションの .ogg -> .wav フォールバックであること
      const firstOggStem = fallbackEnv.fetchedUrls[0]!.replace(/\.ogg$/, "");
      expect(fallbackEnv.fetchedUrls[1]).toBe(`${firstOggStem}.wav`);

      // 2 回目の別バリエーション再生は .ogg がブラックリスト化済みのため直接 .wav だけを取りに行く
      const beforeLen = fallbackEnv.fetchedUrls.length;
      const src2 = (await (fbPlayer.play as (id: string) => Promise<MockSourceNode | null>)("boom"))!;
      expect(src2).not.toBeNull();
      expect(fallbackEnv.fetchedUrls.slice(beforeLen).every((u) => u.endsWith(".wav"))).toBe(true);

      // 4) 一時的な HTTP 500（デコード失敗ではない）で .mp3 が誤ってブラックリスト化されず、復旧後に再試行成功する
      const transientFailFiles = new Set<string>(["hit_01.mp3", "hit_01.ogg", "hit_02.mp3", "hit_02.ogg"]);
      const netEnv = createMockAudioEnv({
        canPlayMap: {
          'audio/ogg; codecs="vorbis"': "probably",
          "audio/mpeg": "probably",
        },
        failFetchFiles: transientFailFiles,
      });
      (globalThis as Record<string, unknown>).Audio = netEnv.MockAudio;
      globalThis.fetch = netEnv.mockFetch as unknown as typeof fetch;
      const netPlayer = new SePlayer(netEnv.ctx, "/net");
      await expect((netPlayer.play as (id: string) => Promise<unknown>)("hit")).rejects.toThrow("HTTP 500");
      transientFailFiles.clear();
      const recovered = (await (netPlayer.play as (id: string) => Promise<MockSourceNode | null>)("hit"))!;
      expect(recovered).not.toBeNull();
      expect((recovered.buffer as { tag: string }).tag).toMatch(/\.mp3$/);
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).Audio = origAudio;
    }
  });

  it("SePlayer が destination・音量/ミュート・inFlight 重複排除・連打スロットリング・ポリフォニー上限・Safari interrupted・生成例外ガードを備える", async () => {
    const entries: ExportSoundEntry[] = [
      {
        id: "ui-click",
        category: "ui",
        files: ["ui-click.mp3"],
        loop: false,
        duration: 0.1,
        lufs: -16,
        truePeakDbtp: -1,
        totalBytes: 4000,
      },
      {
        id: "amb",
        category: "ambience",
        files: ["amb.mp3"],
        loop: true,
        duration: 2.0,
        lufs: -22,
        truePeakDbtp: -2,
        totalBytes: 16000,
      },
    ];
    const { SePlayer } = loadGeneratedSePlayer(entries);
    const origFetch = globalThis.fetch;
    const origAudio = (globalThis as Record<string, unknown>).Audio;
    const origAudioCtx = (globalThis as Record<string, unknown>).AudioContext;

    try {
      const env = createMockAudioEnv({ initialState: "interrupted" });
      globalThis.fetch = env.mockFetch as unknown as typeof fetch;
      (globalThis as Record<string, unknown>).Audio = env.MockAudio;

      const customBus = { kind: "external-master-bus", context: env.ctx };
      const player = new SePlayer(env.ctx, {
        baseUrl: "/game/audio",
        destination: customBus,
        volume: 0.75,
        maxPolyphony: 2,
      });

      // 並行 play 3 連発でも fetch は 1 回だけ（inFlight 重複排除）＆ Safari interrupted から resume される
      const [s1, s2, s3] = await Promise.all([
        (player.play as (id: string) => Promise<MockSourceNode | null>)("ui-click"),
        (player.play as (id: string) => Promise<MockSourceNode | null>)("ui-click"),
        (player.play as (id: string) => Promise<MockSourceNode | null>)("ui-click"),
      ]);
      expect(env.fetchedUrls).toEqual(["/game/audio/ui-click.mp3"]);
      expect(env.resumeCalls).toBeGreaterThanOrEqual(1);
      expect(s1 && s2 && s3).toBeTruthy();
      // maxPolyphony=2 により並行起動 3 件のうち最古の 1 件が停止され 2 件がアクティブに残る
      expect([s1, s2, s3].filter((s) => s!.stopped).length).toBe(1);
      expect([s1, s2, s3].filter((s) => !s!.stopped).length).toBe(2);

      // masterGain が ctx.destination ではなく customBus に接続され、音量・ミュート・カテゴリ音量が反映される
      const masterGain = env.createdGains.find((g) => g.connectedTo.includes(customBus));
      expect(masterGain).toBeDefined();
      expect(masterGain!.gain.value).toBeCloseTo(0.75, 5);
      (player.setMuted as (m: boolean) => void)(true);
      expect(masterGain!.gain.value).toBe(0);
      (player.setMuted as (m: boolean) => void)(false);
      (player.setVolume as (v: number) => void)(0.4);
      expect(masterGain!.gain.value).toBeCloseTo(0.4, 5);

      const uiCatGain = env.createdGains.find((g) => g.connectedTo.includes(masterGain));
      expect(uiCatGain).toBeDefined();
      (player.setCategoryVolume as (cat: string, v: number) => void)("ui", 0.5);
      expect(uiCatGain!.gain.value).toBeCloseTo(0.5, 5);
      (player.setCategoryMuted as (cat: string, m: boolean) => void)("ui", true);
      expect(uiCatGain!.gain.value).toBe(0);

      // 連打スロットリング（minIntervalMs）
      const throttledPlayer = new SePlayer(env.ctx, { baseUrl: "/game/audio", minIntervalMs: 5000 });
      const first = await (throttledPlayer.play as (id: string) => Promise<MockSourceNode | null>)("ui-click");
      const second = await (throttledPlayer.play as (id: string) => Promise<MockSourceNode | null>)("ui-click");
      expect(first).not.toBeNull();
      expect(second).toBeNull();

      // AudioContext コンストラクタが例外を投げる環境でもクラッシュせず null を返す
      const failEnv = createMockAudioEnv({ throwOnCreateContext: true });
      (globalThis as Record<string, unknown>).AudioContext = failEnv.MockAudioContext;
      const safePlayer = new SePlayer(undefined, { baseUrl: "/game/audio" });
      expect(await (safePlayer.unlock as () => Promise<boolean>)()).toBe(false);
      expect(await (safePlayer.play as (id: string) => Promise<MockSourceNode | null>)("ui-click")).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).Audio = origAudio;
      (globalThis as Record<string, unknown>).AudioContext = origAudioCtx;
    }
  });

  it("segraph audit <segraph.config.json> が inputs[].category・正規化後 LUFS・codec 準拠予算を反映する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w23-audit-"));
    try {
      const makeSe = (freq: number, gainDb: number) =>
        JSON.stringify(
          {
            version: 1,
            audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
            nodes: {
              src: { type: "phys.modal", material: "metal", freq, decay: 0.35, seed: 3 },
              mix: { type: "mix.layers", in1: "src", gain1: gainDb },
              lim: { type: "dyn.limiter", in: "mix", ceiling: -1.5, fadeOut: 0.05 },
              out: { type: "output.wav", in: "lim" },
            },
          },
          null,
          2,
        );

      // ファイル名からカテゴリ推測できない名前（alpha / beta / gamma）で検証
      writeFileSync(join(tmp, "alpha.se.json"), makeSe(920, -4), "utf8");
      writeFileSync(join(tmp, "beta.se.json"), makeSe(480, -6), "utf8");
      writeFileSync(join(tmp, "gamma.se.json"), makeSe(220, -2), "utf8");

      const cfgPath = join(tmp, "segraph.config.json");
      writeFileSync(
        cfgPath,
        JSON.stringify(
          {
            version: 1,
            outDir: "./dist-audio",
            format: "web",
            codec: ["mp3"],
            loudness: {
              ui: -16,
              combat: -14,
              explosion: -12,
              truePeakCeiling: -1.0,
            },
            budget: {
              // 0.6s 48kHz stereo WAV は ~115KB だが MP3 192kbps は ~15KB。MP3 基準で通る予算を設定
              maxFileBytes: 40000,
              maxLeadingSilenceMs: 5.0,
              maxMonoLossDb: 3.0,
            },
            inputs: [
              { path: "./alpha.se.json", category: "ui" },
              { path: "./beta.se.json", category: "combat" },
              { path: "./gamma.se.json", category: "explosion" },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );

      // まず build して実出力の LUFS を取得
      const bRes = runCli(["build", cfgPath]);
      expect(bRes.status, `${bRes.stderr}\n${bRes.stdout}`).toBe(0);
      const manifest = JSON.parse(readFileSync(join(tmp, "dist-audio/segraph-manifest.json"), "utf8")) as {
        sounds: Array<{ id: string; category: string; lufs: number }>;
      };

      // audit が config の category・正規化後 LUFS・MP3 予算と完全一致する
      const aRes = runCli(["audit", cfgPath, "--json"]);
      expect(aRes.status, `${aRes.stderr}\n${aRes.stdout}`).toBe(0);
      const auditJson = JSON.parse(aRes.stdout) as {
        ok: boolean;
        normalized: boolean;
        categoryLufsSpread: Record<string, { count: number; targetLufs?: number }>;
        entries: Array<{ id: string; category: string; lufs: number; rawLufs?: number; targetLufs?: number }>;
      };
      expect(auditJson.ok).toBe(true);
      expect(auditJson.normalized).toBe(true);
      expect(Object.keys(auditJson.categoryLufsSpread).sort()).toEqual(["combat", "explosion", "ui"]);
      expect(auditJson.categoryLufsSpread.ui?.targetLufs).toBe(-16);
      expect(auditJson.categoryLufsSpread.combat?.targetLufs).toBe(-14);
      expect(auditJson.categoryLufsSpread.explosion?.targetLufs).toBe(-12);

      for (const mSound of manifest.sounds) {
        const aEntry = auditJson.entries.find((e) => e.id === mSound.id)!;
        expect(aEntry.category).toBe(mSound.category);
        expect(aEntry.lufs).toBe(mSound.lufs);
        expect(aEntry.rawLufs).toBeDefined();
      }

      // --no-normalize を渡すと正規化前の生 LUFS になる
      const rawRes = runCli(["audit", cfgPath, "--no-normalize", "--json"]);
      expect(rawRes.status, `${rawRes.stderr}\n${rawRes.stdout}`).toBe(0);
      const rawJson = JSON.parse(rawRes.stdout) as {
        normalized: boolean;
        entries: Array<{ id: string; lufs: number; targetLufs?: number }>;
      };
      expect(rawJson.normalized).toBe(false);
      expect(rawJson.entries[0]!.targetLufs).toBeUndefined();
      expect(rawJson.entries[0]!.lufs).toBe(auditJson.entries[0]!.rawLufs);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("codegenOut でアセット出力先とコード生成先を分離でき、segraph build が古い生成物だけを安全に自動掃除する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w23-dx-"));
    try {
      const publicAudio = join(tmp, "public/audio");
      const srcCatalog = join(tmp, "src/audio/seCatalog.ts");
      const outsideSecret = join(tmp, "outside-secret.txt");
      writeFileSync(outsideSecret, "DO NOT DELETE", "utf8");

      const cfgPath = join(tmp, "segraph.config.json");
      const baseCfg = {
        version: 1,
        outDir: "./public/audio",
        format: "web",
        codec: ["mp3", "ogg"],
        codegen: "ts",
        inputs: [
          { path: join(root, "examples/ping.se.json"), category: "ui", variations: 2 },
        ],
      };

      // 1) 初回ビルド: outDir 内に .mp3 / .ogg / se-catalog.ts が生成される
      writeFileSync(cfgPath, JSON.stringify(baseCfg, null, 2), "utf8");
      const b1 = runCli(["build", cfgPath]);
      expect(b1.status, `${b1.stderr}\n${b1.stdout}`).toBe(0);
      expect(existsSync(join(publicAudio, "ping_01.mp3"))).toBe(true);
      expect(existsSync(join(publicAudio, "ping_01.ogg"))).toBe(true);
      expect(existsSync(join(publicAudio, "ping_02.ogg"))).toBe(true);
      expect(existsSync(join(publicAudio, "se-catalog.ts"))).toBe(true);

      // ユーザー自身の未管理ファイルと外部向けシンボリックリンクを outDir に置く
      const userFile = join(publicAudio, "bgm-keep.txt");
      writeFileSync(userFile, "keep me", "utf8");
      const evilLink = join(publicAudio, "evil-link.ogg");
      symlinkSync(outsideSecret, evilLink);

      // 2) codec を ["mp3"] へ変更し codegenOut を ../src/audio/seCatalog.ts へ分離して再ビルド
      //    さらにマニフェストへパストラバーサル＆シンボリックリンクを仕込んでも安全に無視されることを検証
      const manifestPath = join(publicAudio, "segraph-manifest.json");
      const tampered = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        sounds: Array<{ files: string[] }>;
      };
      tampered.sounds[0]!.files.push("../outside-secret.txt", "../../outside-secret.txt", "evil-link.ogg");
      writeFileSync(manifestPath, JSON.stringify(tampered, null, 2), "utf8");

      const nextCfg = {
        ...baseCfg,
        codec: ["mp3"],
        codegenOut: "./src/audio/seCatalog.ts",
      };
      writeFileSync(cfgPath, JSON.stringify(nextCfg, null, 2), "utf8");
      const b2 = runCli(["build", cfgPath]);
      expect(b2.status, `${b2.stderr}\n${b2.stdout}`).toBe(0);
      expect(b2.stdout).toContain("pruned:");

      // 孤児 .ogg と旧 public/audio/se-catalog.ts が自動削除され、新 src/audio/seCatalog.ts が生成される
      expect(existsSync(join(publicAudio, "ping_01.mp3"))).toBe(true);
      expect(existsSync(join(publicAudio, "ping_01.ogg"))).toBe(false);
      expect(existsSync(join(publicAudio, "ping_02.ogg"))).toBe(false);
      expect(existsSync(join(publicAudio, "se-catalog.ts"))).toBe(false);
      expect(existsSync(srcCatalog)).toBe(true);
      expect(readFileSync(srcCatalog, "utf8")).toContain("export class SePlayer");

      // 未管理ユーザーファイル・外部ファイル・シンボリックリンクは一切削除されていない
      expect(existsSync(userFile)).toBe(true);
      expect(existsSync(outsideSecret)).toBe(true);
      expect(existsSync(evilLink)).toBe(true);

      // 3) --no-prune 指定時はバリエーションを減らしても古いファイルを残す
      const smallerCfg = {
        ...nextCfg,
        inputs: [{ path: join(root, "examples/ping.se.json"), category: "ui", variations: 1 }],
      };
      writeFileSync(cfgPath, JSON.stringify(smallerCfg, null, 2), "utf8");
      const b3 = runCli(["build", cfgPath, "--no-prune"]);
      expect(b3.status, `${b3.stderr}\n${b3.stdout}`).toBe(0);
      expect(existsSync(join(publicAudio, "ping_01.mp3"))).toBe(true);
      expect(existsSync(join(publicAudio, "ping_02.mp3"))).toBe(true);
      expect(existsSync(join(publicAudio, "ping.mp3"))).toBe(true);

      // 4) render --export --codegen-out でも分離出力できる（--codegen 省略時は拡張子から自動推定）
      const rOut = join(tmp, "render-assets");
      const rCode = join(tmp, "render-src/gameSe.ts");
      const rRes = runCli([
        "render",
        "examples/ping.se.json",
        "--export",
        "--format",
        "web",
        "--codec",
        "mp3",
        "--out",
        rOut,
        "--codegen-out",
        rCode,
      ]);
      expect(rRes.status, `${rRes.stderr}\n${rRes.stdout}`).toBe(0);
      expect(existsSync(rCode)).toBe(true);
      expect(existsSync(join(rOut, "se-catalog.ts"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("segraph render の統計サマリーが seq.notes ファンファーレを『持続音程』として表示する", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w23-tonal-"));
    try {
      const res = runCli(["render", "samples/ui-levelup.se.json", "--out", tmp]);
      expect(res.status, `${res.stderr}\n${res.stdout}`).toBe(0);
      expect(res.stdout).toContain("持続音程");
      expect(res.stdout).not.toContain("孤立ピーク反復");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("敵対的レビュー回帰 (SePlayer): ジェスチャ前デッドロック防止・一時例外復旧・SPA HTML 非汚染・並行スロットリング・GainNode 切断", async () => {
    const entries: ExportSoundEntry[] = [
      {
        id: "click",
        category: "ui",
        files: ["click.mp3"],
        loop: false,
        duration: 0.1,
        lufs: -16,
        truePeakDbtp: -1,
        totalBytes: 3000,
      },
      {
        id: "boom",
        category: "explosion",
        files: ["boom_01.ogg", "boom_01.wav", "boom_02.ogg", "boom_02.wav"],
        loop: false,
        duration: 0.5,
        lufs: -12,
        truePeakDbtp: -1,
        totalBytes: 20000,
      },
    ];
    const { SePlayer } = loadGeneratedSePlayer(entries);
    const origFetch = globalThis.fetch;
    const origAudio = (globalThis as Record<string, unknown>).Audio;
    const origAudioCtx = (globalThis as Record<string, unknown>).AudioContext;

    try {
      // 1) [CRITICAL-1] ジェスチャ前 play() の未解決 resume() が後続のジェスチャ unlock() / play() を永久デッドロックさせない
      let gestureAllowed = false;
      const gestureEnv = createMockAudioEnv({
        initialState: "suspended",
        blockResumeUntil: () => gestureAllowed,
      });
      globalThis.fetch = gestureEnv.mockFetch as unknown as typeof fetch;
      (globalThis as Record<string, unknown>).Audio = gestureEnv.MockAudio;

      const gPlayer = new SePlayer(gestureEnv.ctx, "/audio");
      const beforeGesture = await (gPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click");
      expect(beforeGesture).toBeNull();
      expect(gestureEnv.createdSources.length).toBe(0);

      gestureAllowed = true;
      expect(await (gPlayer.unlock as () => Promise<boolean>)()).toBe(true);
      const afterGesture = await (gPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click");
      expect(afterGesture).not.toBeNull();
      expect(afterGesture!.started).toBe(true);

      // 1b) [HIGH-R2-1] Safari 通話割り込み等で ctx.resume() が reject した場合、play() は fetch も発火もせず null を返し、復帰後は即再生できる
      let canResumeNow = false;
      const rejectEnv = createMockAudioEnv({
        initialState: "interrupted",
        rejectResumeUntil: () => canResumeNow,
      });
      globalThis.fetch = rejectEnv.mockFetch as unknown as typeof fetch;
      const rejPlayer = new SePlayer(rejectEnv.ctx, { baseUrl: "/rej", minIntervalMs: 5000 });
      expect(await (rejPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click")).toBeNull();
      expect(rejectEnv.fetchedUrls.length).toBe(0);
      expect(rejectEnv.createdSources.length).toBe(0);
      canResumeNow = true;
      const afterRecover = await (rejPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click");
      expect(afterRecover).not.toBeNull();
      expect(afterRecover!.started).toBe(true);

      // 2) [HIGH-1] AudioContext コンストラクタの一時的失敗後に次回呼び出しで復旧できる
      const recoverEnv = createMockAudioEnv({ failContextFirstN: 1 });
      (globalThis as Record<string, unknown>).AudioContext = recoverEnv.MockAudioContext;
      globalThis.fetch = recoverEnv.mockFetch as unknown as typeof fetch;
      const rPlayer = new SePlayer(undefined, "/audio");
      expect(await (rPlayer.unlock as () => Promise<boolean>)()).toBe(false);
      expect(await (rPlayer.unlock as () => Promise<boolean>)()).toBe(true);
      expect(await (rPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click")).not.toBeNull();

      // 3) [HIGH-2] 別 AudioContext の destination は即エラー、同一 context の getMasterGain / getCategoryGain は取得可能
      const otherCtx = { state: "running" };
      expect(() => new SePlayer(gestureEnv.ctx, { destination: { context: otherCtx } })).toThrow(/AudioContext/);
      const bus = { kind: "bus", context: gestureEnv.ctx };
      const busPlayer = new SePlayer(gestureEnv.ctx, { baseUrl: "/audio", destination: bus });
      const mg = (busPlayer.getMasterGain as () => MockGainNode | null)();
      const cg = (busPlayer.getCategoryGain as (c: string) => MockGainNode | null)("ui");
      expect(mg).not.toBeNull();
      expect(cg).not.toBeNull();
      expect(mg!.connectedTo).toContain(bus);
      expect(cg!.connectedTo).toContain(mg);
      await expect((busPlayer.play as (id: string, o?: unknown) => Promise<unknown>)("click", { destination: { context: otherCtx } })).rejects.toThrow(
        /AudioContext/,
      );

      // 4) [HIGH-3] Chrome ("probably") で SPA HTTP 200 text/html が返っても .wav へフォールバックしつつ .ogg を brokenCodecs 汚染しない
      const spaEnv = createMockAudioEnv({
        canPlayMap: {
          'audio/ogg; codecs="vorbis"': "probably",
          'audio/wav; codecs="1"': "probably",
        },
        htmlFetchFiles: new Set(["boom_01.ogg"]),
      });
      globalThis.fetch = spaEnv.mockFetch as unknown as typeof fetch;
      (globalThis as Record<string, unknown>).Audio = spaEnv.MockAudio;
      const spaPlayer = new SePlayer(spaEnv.ctx, "/spa");
      // preload で両バリエーションを取得: boom_01.ogg は HTML 拒否 -> boom_01.wav へ退避、boom_02.ogg は正常デコード
      await (spaPlayer.preload as (ids: string[]) => Promise<void>)(["boom"]);
      expect(spaEnv.fetchedUrls).toContain("/spa/boom_01.ogg");
      expect(spaEnv.fetchedUrls).toContain("/spa/boom_01.wav");
      expect(spaEnv.fetchedUrls).toContain("/spa/boom_02.ogg");
      expect(spaEnv.decodedBuffers).toContain("boom_01.wav");
      expect(spaEnv.decodedBuffers).toContain("boom_02.ogg");

      // 5) [HIGH-4] 未キャッシュ遅延 fetch 中の並行 play 連打でも minIntervalMs が二重発火を防ぎ、既定 0 でも per-play 指定が効く
      const slowEnv = createMockAudioEnv({ fetchDelayMs: 25 });
      globalThis.fetch = slowEnv.mockFetch as unknown as typeof fetch;
      const throttlePlayer = new SePlayer(slowEnv.ctx, { baseUrl: "/slow", minIntervalMs: 5000 });
      const [p1, p2] = await Promise.all([
        (throttlePlayer.play as (id: string) => Promise<MockSourceNode | null>)("click"),
        (throttlePlayer.play as (id: string) => Promise<MockSourceNode | null>)("click"),
      ]);
      expect([p1, p2].filter(Boolean).length).toBe(1);
      expect(slowEnv.fetchedUrls.length).toBe(1);

      const perPlayPlayer = new SePlayer(slowEnv.ctx, { baseUrl: "/slow" });
      expect(await (perPlayPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click")).not.toBeNull();
      expect(await (perPlayPlayer.play as (id: string, o?: unknown) => Promise<MockSourceNode | null>)("click", { minIntervalMs: 5000 })).toBeNull();

      // 6) [MEDIUM-4] onended 非発火環境でも maxPolyphony 追い出し＆stopAll() で GainNode が確実に disconnect され、未知 ID は null
      const noEndedEnv = createMockAudioEnv({ fireOnEndedOnStop: false });
      globalThis.fetch = noEndedEnv.mockFetch as unknown as typeof fetch;
      const polyPlayer = new SePlayer(noEndedEnv.ctx, { baseUrl: "/p", maxPolyphony: 2 });
      expect(await (polyPlayer.play as (id: string) => Promise<MockSourceNode | null>)("nonexistent")).toBeNull();
      const v1 = (await (polyPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click"))!;
      const v2 = (await (polyPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click"))!;
      const v3 = (await (polyPlayer.play as (id: string) => Promise<MockSourceNode | null>)("click"))!;
      expect(v1.stopped).toBe(true);
      const voiceGains = noEndedEnv.createdGains.filter((g) => g.connectedTo.some((d) => noEndedEnv.createdGains.includes(d as MockGainNode)));
      // masterGain / uiCatGain 以外の voiceGain のうち追い出された 1 個が切断済み
      const v1Gain = v1.connectedTo[0] as MockGainNode;
      const v2Gain = v2.connectedTo[0] as MockGainNode;
      const v3Gain = v3.connectedTo[0] as MockGainNode;
      expect(voiceGains.length).toBeGreaterThanOrEqual(3);
      expect(v1Gain.disconnected).toBe(true);
      expect(v2Gain.disconnected).toBe(false);
      (polyPlayer.stopAll as () => void)();
      expect(v2Gain.disconnected).toBe(true);
      expect(v3Gain.disconnected).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as Record<string, unknown>).Audio = origAudio;
      (globalThis as Record<string, unknown>).AudioContext = origAudioCtx;
    }
  });

  it("敵対的レビュー回帰 (CLI build/audit): アトミック書き出し・audit variations/output.ogg 予算・codegenOut 検証・重複 ID 拒否", () => {
    const tmp = mkdtempSync(join(tmpdir(), "segraph-w23-adv-"));
    try {
      const outDir = join(tmp, "out-audio");
      const codegenFile = join(tmp, "src/seCatalog.ts");
      const cfgPath = join(tmp, "segraph.prod.json"); // config.json で終わらない設定ファイル名（[MEDIUM-2]）

      const goodCfg = {
        version: 1,
        outDir: "./out-audio",
        format: "web",
        codec: ["mp3"],
        codegen: "ts",
        codegenOut: "./src/seCatalog.ts",
        inputs: [{ path: join(root, "examples/ping.se.json"), category: "ui", variations: 1 }],
      };
      writeFileSync(cfgPath, JSON.stringify(goodCfg, null, 2), "utf8");
      const okBuild = runCli(["build", cfgPath]);
      expect(okBuild.status, `${okBuild.stderr}\n${okBuild.stdout}`).toBe(0);

      const savedMp3 = readFileSync(join(outDir, "ping.mp3"));
      const savedManifest = readFileSync(join(outDir, "segraph-manifest.json"), "utf8");
      const savedCodegen = readFileSync(codegenFile, "utf8");

      // [CRITICAL-3] 予算超過ビルド失敗時に既存 MP3 / manifest / seCatalog.ts が無傷で残り、.segraph-stage-* も残らない
      const failBudgetCfg = {
        ...goodCfg,
        codec: ["wav"],
        budget: { maxFileBytes: 10 },
      };
      writeFileSync(cfgPath, JSON.stringify(failBudgetCfg, null, 2), "utf8");
      const failBuild = runCli(["build", cfgPath]);
      expect(failBuild.status).not.toBe(0);
      expect(readFileSync(join(outDir, "ping.mp3")).equals(savedMp3)).toBe(true);
      expect(readFileSync(join(outDir, "segraph-manifest.json"), "utf8")).toBe(savedManifest);
      expect(readFileSync(codegenFile, "utf8")).toBe(savedCodegen);
      expect(existsSync(join(outDir, "ping.wav"))).toBe(false);
      expect(readdirSync(outDir).some((f) => f.startsWith(".segraph-stage-"))).toBe(false);

      // [CRITICAL-3] 途中失敗（1 件正常 + 1 件破損ファイル）でも既存成果物を無傷保持
      const brokenSe = join(tmp, "broken.se.json");
      writeFileSync(brokenSe, "{ invalid json", "utf8");
      writeFileSync(
        cfgPath,
        JSON.stringify(
          {
            ...goodCfg,
            codec: ["wav"],
            inputs: [
              { path: join(root, "examples/ping.se.json"), category: "ui" },
              { path: brokenSe, category: "ui" },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );
      const midFailBuild = runCli(["build", cfgPath]);
      expect(midFailBuild.status).not.toBe(0);
      expect(existsSync(join(outDir, "ping.wav"))).toBe(false);
      expect(readFileSync(join(outDir, "segraph-manifest.json"), "utf8")).toBe(savedManifest);
      expect(readdirSync(outDir).some((f) => f.startsWith(".segraph-stage-"))).toBe(false);

      // [HIGH-5] audit が variations: 3 の合計サイズで maxTotalBytes を検証し、非 config.json 名も正しく設定として認識
      const varCfgPath = join(tmp, "segraph.prod.json");
      writeFileSync(
        varCfgPath,
        JSON.stringify(
          {
            version: 1,
            outDir: "./out-var",
            format: "web",
            codec: ["mp3"],
            budget: { maxTotalBytes: 25000 }, // 1 variation ~12KB < 25KB だが 3 variations ~36KB > 25KB
            inputs: [{ path: join(root, "examples/ping.se.json"), category: "ui", variations: 3 }],
          },
          null,
          2,
        ),
        "utf8",
      );
      const varAudit = runCli(["audit", varCfgPath, "--json"]);
      expect(varAudit.status).not.toBe(0);
      const varAuditJson = JSON.parse(varAudit.stdout) as { ok: boolean; entries: Array<{ outputBytes?: number }> };
      expect(varAuditJson.ok).toBe(false);
      expect((varAuditJson.entries[0]?.outputBytes ?? 0)).toBeGreaterThan(25000);

      // [HIGH-5] config.codec 省略時でもグラフの output.ogg を尊重して予算判定する
      const oggGraph = join(tmp, "ogg-only.se.json");
      writeFileSync(
        oggGraph,
        JSON.stringify({
          version: 1,
          audio: { duration: 0.6, sampleRate: 48000, channels: 2, loop: false },
          nodes: {
            src: { type: "phys.modal", material: "metal", freq: 660, decay: 0.3, seed: 2 },
            lim: { type: "dyn.limiter", in: "src", ceiling: -1.5, fadeOut: 0.05 },
            out: { type: "output.ogg", in: "lim", quality: 0.5 },
          },
        }),
        "utf8",
      );
      const oggCfg = join(tmp, "ogg.build.json");
      writeFileSync(
        oggCfg,
        JSON.stringify({
          version: 1,
          outDir: "./out-ogg",
          format: "web",
          budget: { maxFileBytes: 40000 }, // WAV なら ~115KB で落ちるが OGG なら < 20KB で通る
          inputs: [{ path: oggGraph, category: "ui" }],
        }),
        "utf8",
      );
      const oggAudit = runCli(["audit", oggCfg, "--json"]);
      expect(oggAudit.status, `${oggAudit.stderr}\n${oggAudit.stdout}`).toBe(0);
      expect((JSON.parse(oggAudit.stdout) as { ok: boolean }).ok).toBe(true);

      // [HIGH-6] 末尾スラッシュ付きドット含有ディレクトリ "./gen.v1/" と拡張子不整合・空 --codegen-out 検証
      const dotDirCfg = join(tmp, "dotdir.config.json");
      writeFileSync(
        dotDirCfg,
        JSON.stringify({
          version: 1,
          outDir: "./out-dot",
          format: "web",
          codec: ["mp3"],
          codegen: "ts",
          codegenOut: "./gen.v1/",
          inputs: [{ path: join(root, "examples/ping.se.json"), category: "ui" }],
        }),
        "utf8",
      );
      const dotDirRes = runCli(["build", dotDirCfg]);
      expect(dotDirRes.status, `${dotDirRes.stderr}\n${dotDirRes.stdout}`).toBe(0);
      expect(existsSync(join(tmp, "gen.v1/se-catalog.ts"))).toBe(true);

      const emptyCodegenRes = runCli(["build", dotDirCfg, "--codegen-out", ""]);
      expect(emptyCodegenRes.status).not.toBe(0);
      expect(emptyCodegenRes.stderr).toContain("E_ARGS");

      const mismatchRes = runCli(["build", dotDirCfg, "--codegen-out", join(tmp, "SeCatalog.cs")]);
      expect(mismatchRes.status).not.toBe(0);
      expect(mismatchRes.stderr).toContain("E_STRUCTURE");
      expect(mismatchRes.stderr).toContain("一致しません");

      // [HIGH-7] 重複 soundId の検出（build & audit 両方）
      const dupDirA = join(tmp, "dup-a");
      const dupDirB = join(tmp, "dup-b");
      mkdirSync(dupDirA, { recursive: true });
      mkdirSync(dupDirB, { recursive: true });
      const pingText = readFileSync(join(root, "examples/ping.se.json"), "utf8");
      writeFileSync(join(dupDirA, "same.se.json"), pingText, "utf8");
      writeFileSync(join(dupDirB, "same.se.json"), pingText, "utf8");
      const dupCfg = join(tmp, "dup.config.json");
      writeFileSync(
        dupCfg,
        JSON.stringify({
          version: 1,
          outDir: "./out-dup",
          format: "web",
          codec: ["mp3"],
          inputs: [
            { path: join(dupDirA, "same.se.json"), category: "ui" },
            { path: join(dupDirB, "same.se.json"), category: "combat" },
          ],
        }),
        "utf8",
      );
      expect(runCli(["build", dupCfg]).status).not.toBe(0);
      expect(runCli(["audit", dupCfg]).status).not.toBe(0);

      // [MEDIUM-2] 非数値 CLI 引数 --max-file-kb abc を E_ARGS で拒否
      const badFlag = runCli(["audit", "examples/ping.se.json", "--max-file-kb", "abc"]);
      expect(badFlag.status).not.toBe(0);
      expect(badFlag.stderr).toContain("E_ARGS");

      // [MEDIUM-1] 警告ありかつ予算違反ありのエントリで、テキスト出力に警告詳細だけでなく予算違反も表示される
      const warnSe = join(tmp, "warn-and-budget.se.json");
      writeFileSync(
        warnSe,
        JSON.stringify({
          version: 1,
          audio: { duration: 0.4, sampleRate: 48000, channels: 2, loop: false },
          params: { unusedParam: { type: "number", value: 1 } },
          nodes: {
            src: { type: "phys.modal", material: "metal", freq: 500, decay: 0.2 },
            lim: { type: "dyn.limiter", in: "src", ceiling: -1.5, fadeOut: 0.04 },
            out: { type: "output.wav", in: "lim" },
          },
        }),
        "utf8",
      );
      const wbAudit = runCli(["audit", warnSe, "--max-file-kb", "0.1"]);
      expect(wbAudit.status).not.toBe(0);
      expect(wbAudit.stdout).toContain("W_UNUSED_PARAM");
      expect(wbAudit.stdout).toContain("violation: WAVサイズ");

      // [LOW-R2-1] 不正な inputs[].category / inputs[].variants 型を E_STRUCTURE で拒否
      const badCatCfg = join(tmp, "bad-cat.config.json");
      writeFileSync(
        badCatCfg,
        JSON.stringify({
          version: 1,
          outDir: "./out-bad",
          inputs: [{ path: join(root, "examples/ping.se.json"), category: 123 }],
        }),
        "utf8",
      );
      const badCatRes = runCli(["build", badCatCfg]);
      expect(badCatRes.status).not.toBe(0);
      expect(badCatRes.stderr).toContain("E_STRUCTURE");

      const badVarCfg = join(tmp, "bad-var.config.json");
      writeFileSync(
        badVarCfg,
        JSON.stringify({
          version: 1,
          outDir: "./out-bad",
          inputs: [{ path: join(root, "examples/ping.se.json"), variants: "invalid" }],
        }),
        "utf8",
      );
      const badVarRes = runCli(["build", badVarCfg]);
      expect(badVarRes.status).not.toBe(0);
      expect(badVarRes.stderr).toContain("E_STRUCTURE");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
