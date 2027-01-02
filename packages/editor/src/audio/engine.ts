// ブラウザ内決定的 DSP レンダリング + Web Audio 再生エンジン（ゲーム内試聴バー対応）。
// CLI と完全同一の @segraph/core（renderGraph / analyzeAudio / encodeWav）を実行する。

import {
  analyzeAudio,
  encodeWav,
  hasActiveNoteSequencer,
  renderGraph,
  type AudioStats,
  type CompiledGraph,
  type DecodedAudio,
  type ParsedMotionData,
  type RenderOutput,
  type StereoBuffer,
} from "@segraph/core";
import type { DspWorkerRequest, DspWorkerResponse } from "./dsp-worker";

export type MonitorMode = "stereo" | "mono" | "phone";
export type BgmBedLevel = "off" | "low" | "mid" | "high";

export interface RenderedBundle {
  graph: CompiledGraph;
  output: RenderOutput;
  stats: AudioStats;
  renderMs: number;
}

export interface PlaybackSnapshot {
  playing: boolean;
  playheadSec: number;
  durationSec: number;
  version: number;
  error: string | null;
  bgmActive: boolean;
  rendering: boolean;
}

const BGM_GAIN: Record<BgmBedLevel, number> = {
  off: 0,
  low: 0.14,  // 約 -17 dB
  mid: 0.28,  // 約 -11 dB
  high: 0.50, // 約 -6 dB
};

const PITCH_CYCLE = [1.0, 1.06, 0.94, 1.03, 0.96, 1.08, 0.92];

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeFilterChain: AudioNode[] = [];
  private bgmBuffer: AudioBuffer | null = null;
  private bgmSource: AudioBufferSourceNode | null = null;
  private bgmGain: GainNode | null = null;

  private current: RenderedBundle | null = null;
  private beforeBundle: RenderedBundle | null = null;
  private renderError: string | null = null;

  private monitorMode: MonitorMode = "stereo";
  private bgmLevel: BgmBedLevel = "off";
  private volume = 0.85;
  private forceLoop = false;
  private soloNodeId: string | null = null;
  private compareBefore = false;
  private burstIndex = 0;

  private playing = false;
  private playheadSec = 0;
  private playStartCtxTime = 0;
  private playStartOffset = 0;
  private playLoop = false;
  private playDuration = 0;
  private rafId = 0;

  private version = 0;
  private worker: Worker | null = null;
  private workerBroken = false;
  private workerBusy = false;
  private workerJobId = 0;
  private activeJobCompiled: CompiledGraph | null = null;
  private pendingJob: {
    text: string;
    compiled: CompiledGraph;
    assets: ReadonlyMap<string, DecodedAudio>;
    partFiles?: Readonly<Record<string, string>>;
    motionAsset?: ParsedMotionData;
    motionError?: string;
  } | null = null;
  private pendingAutoAudition = false;
  private snapshot: PlaybackSnapshot = {
    playing: false,
    playheadSec: 0,
    durationSec: 0,
    version: 0,
    error: null,
    bgmActive: false,
    rendering: false,
  };
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): PlaybackSnapshot => this.snapshot;

  getCurrent(): RenderedBundle | null {
    return this.compareBefore && this.beforeBundle ? this.beforeBundle : this.current;
  }

  getMainBundle(): RenderedBundle | null {
    return this.current;
  }

  getBeforeBundle(): RenderedBundle | null {
    return this.beforeBundle;
  }

  getActiveBuffer(): StereoBuffer | null {
    const bundle = this.getCurrent();
    if (!bundle) return null;
    if (this.soloNodeId && bundle.output.nodeBuffers?.has(this.soloNodeId)) {
      return bundle.output.nodeBuffers.get(this.soloNodeId)!;
    }
    return bundle.output.buffer;
  }

  /** グラフを純粋 TS DSP でレンダリング＆解析する（SSR・同期初回用）。 */
  setGraph(graph: CompiledGraph, assets: ReadonlyMap<string, DecodedAudio>): void {
    const t0 = performance.now();
    try {
      const audioAssets: Record<string, DecodedAudio> = {};
      for (const [k, v] of assets) audioAssets[k] = v;
      const output = renderGraph(graph, { captureAllNodes: true, profile: true, audioAssets });
      const stats = analyzeAudio(output.buffer, output.stereoBeforeMono, graph.audio, {
        tonalGraph: hasActiveNoteSequencer(graph),
      });
      this.current = { graph, output, stats, renderMs: Math.round((performance.now() - t0) * 10) / 10 };
      this.renderError = null;
    } catch (error) {
      this.renderError = error instanceof Error ? error.message : String(error);
    }
    this.bump();
    if (this.pendingAutoAudition) {
      this.pendingAutoAudition = false;
      this.triggerOneShot(false);
    }
  }

  /**
   * ブラウザ環境では Web Worker (/dsp-worker.js) を使って非同期レンダリングし、
   * ノブドラッグ中も 60fps を維持する。複数変更が重なった場合は最新状態のみへ自動間引きする。
   */
  setGraphAsync(
    text: string,
    graph: CompiledGraph,
    assets: ReadonlyMap<string, DecodedAudio>,
    partFiles?: Readonly<Record<string, string>>,
    motionAsset?: ParsedMotionData,
    motionError?: string,
  ): void {
    // 初回描画（まだバッファが無いとき）や Node/SSR・Worker 不可時は即時同期レンダリング
    if (this.current === null || this.workerBroken || typeof Worker === "undefined" || typeof window === "undefined") {
      this.setGraph(graph, assets);
      return;
    }
    const worker = this.ensureWorker();
    if (!worker) {
      this.setGraph(graph, assets);
      return;
    }
    this.pendingJob = {
      text,
      compiled: graph,
      assets,
      ...(partFiles ? { partFiles } : {}),
      ...(motionAsset ? { motionAsset } : {}),
      ...(motionError ? { motionError } : {}),
    };
    if (!this.workerBusy) {
      this.flushWorkerQueue();
    }
  }

  /** ノブ確定後など、最新レンダリング完了タイミングで 1 ショット自動試聴を予約する。 */
  requestAutoAudition(): void {
    if (this.workerBusy || this.pendingJob !== null) {
      this.pendingAutoAudition = true;
      return;
    }
    this.pendingAutoAudition = false;
    this.triggerOneShot(false);
  }

  private ensureWorker(): Worker | null {
    if (this.workerBroken || typeof Worker === "undefined") return null;
    if (this.worker) return this.worker;
    try {
      const w = new Worker("/dsp-worker.js");
      w.onmessage = (ev: MessageEvent<DspWorkerResponse>) => {
        const res = ev.data;
        const compiled = this.activeJobCompiled;
        this.workerBusy = false;
        this.activeJobCompiled = null;
        if (res.id === this.workerJobId && compiled) {
          if (res.ok) {
            const output: RenderOutput = {
              buffer: res.buffer,
              stereoBeforeMono: res.stereoBeforeMono,
              layers: res.layers,
              markers: res.markers,
              nodeTimings: res.nodeTimings,
              nodeBuffers: new Map(res.nodeBuffers),
            };
            this.current = {
              graph: compiled,
              output,
              stats: res.stats,
              renderMs: res.renderMs,
            };
            this.renderError = null;
          } else {
            this.renderError = res.error;
          }
          this.bump();
        }
        if (this.pendingJob !== null) {
          this.flushWorkerQueue();
        } else if (this.pendingAutoAudition) {
          this.pendingAutoAudition = false;
          this.triggerOneShot(false);
        }
      };
      w.onerror = () => {
        this.workerBroken = true;
        this.workerBusy = false;
        try {
          w.terminate();
        } catch {
          // 既に終了
        }
        this.worker = null;
        if (this.pendingJob) {
          const job = this.pendingJob;
          this.pendingJob = null;
          this.setGraph(job.compiled, job.assets);
        }
      };
      this.worker = w;
      return w;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  private flushWorkerQueue(): void {
    if (!this.worker || !this.pendingJob) return;
    const job = this.pendingJob;
    this.pendingJob = null;
    this.workerBusy = true;
    this.activeJobCompiled = job.compiled;
    const id = ++this.workerJobId;
    const audioAssets: Record<string, DecodedAudio> = {};
    for (const [k, v] of job.assets) audioAssets[k] = v;
    const req: DspWorkerRequest = {
      id,
      text: job.text,
      audioAssets,
      ...(job.partFiles ? { partFiles: job.partFiles } : {}),
      ...(job.motionAsset ? { motionAsset: job.motionAsset } : {}),
      ...(job.motionError ? { motionError: job.motionError } : {}),
    };
    this.emit();
    this.worker.postMessage(req);
  }

  /** 外部変更前のグラフを A/B 聴き比べ用にレンダリングする。 */
  setBeforeGraph(graph: CompiledGraph | null, assets: ReadonlyMap<string, DecodedAudio>): void {
    if (!graph) {
      this.beforeBundle = null;
      this.bump();
      return;
    }
    try {
      const audioAssets: Record<string, DecodedAudio> = {};
      for (const [k, v] of assets) audioAssets[k] = v;
      const output = renderGraph(graph, { captureAllNodes: true, profile: true, audioAssets });
      const stats = analyzeAudio(output.buffer, output.stereoBeforeMono, graph.audio, {
        tonalGraph: hasActiveNoteSequencer(graph),
      });
      this.beforeBundle = { graph, output, stats, renderMs: 0 };
    } catch {
      this.beforeBundle = null;
    }
    this.bump();
  }

  setMonitorMode(mode: MonitorMode): void {
    this.monitorMode = mode;
    if (this.playing) {
      const cur = this.playheadSec;
      this.play(cur);
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  setForceLoop(loop: boolean): void {
    this.forceLoop = loop;
    if (this.activeSource) {
      const bundle = this.getCurrent();
      this.playLoop = loop || bundle?.graph.audio.loop === true;
      this.activeSource.loop = this.playLoop;
    }
  }

  setSoloNode(nodeId: string | null): void {
    if (this.soloNodeId === nodeId) return;
    this.soloNodeId = nodeId;
    this.bump();
  }

  setCompareBefore(enabled: boolean): void {
    if (this.compareBefore === enabled) return;
    this.compareBefore = enabled;
    this.bump();
  }

  setBgmLevel(level: BgmBedLevel): void {
    this.bgmLevel = level;
    if (level === "off") {
      this.stopBgm();
    } else {
      this.ensureBgm(BGM_GAIN[level]);
    }
    this.bump();
  }

  /** 先頭または指定秒から再生開始。 */
  play(startSec = 0): void {
    const bundle = this.getCurrent();
    const buf = this.getActiveBuffer();
    if (!bundle || !buf) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();

    this.stopSourceOnly();
    const audioBuf = this.stereoToAudioBuffer(ctx, buf, bundle.graph.audio.sampleRate, this.monitorMode === "mono");
    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    const shouldLoop = this.forceLoop || bundle.graph.audio.loop;
    source.loop = shouldLoop;

    const chain = this.connectMonitorChain(ctx, source);
    this.activeSource = source;
    this.activeFilterChain = chain;

    const dur = audioBuf.duration;
    const offset = Math.max(0, Math.min(dur - 0.001, startSec));
    this.playStartCtxTime = ctx.currentTime;
    this.playStartOffset = offset;
    this.playLoop = shouldLoop;
    this.playDuration = dur;
    this.playing = true;
    this.playheadSec = offset;

    source.onended = () => {
      if (this.activeSource !== source) return;
      this.activeSource = null;
      this.playing = false;
      this.playheadSec = 0;
      cancelAnimationFrame(this.rafId);
      this.emit();
    };

    source.start(0, offset);
    this.startPlayheadLoop();
    this.emit();
  }

  togglePlay(): void {
    if (this.playing) this.stop();
    else this.play(0);
  }

  stop(): void {
    this.stopSourceOnly();
    this.playing = false;
    this.playheadSec = 0;
    cancelAnimationFrame(this.rafId);
    this.emit();
  }

  /** 連打＆ランダムピッチ試聴（既存再生を止めず重ねて発音するゲーム実戦確認）。 */
  triggerOneShot(randomPitch: boolean): void {
    const bundle = this.getCurrent();
    const buf = this.getActiveBuffer();
    if (!bundle || !buf) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();

    const audioBuf = this.stereoToAudioBuffer(ctx, buf, bundle.graph.audio.sampleRate, this.monitorMode === "mono");
    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    if (randomPitch) {
      source.playbackRate.value = PITCH_CYCLE[this.burstIndex % PITCH_CYCLE.length]!;
      this.burstIndex++;
    }
    const chain = this.connectMonitorChain(ctx, source);
    source.onended = () => {
      for (const n of chain) {
        try {
          n.disconnect();
        } catch {
          // 既に切断済み
        }
      }
    };
    source.start(0);
  }

  /** 指定半音シフト（例: 0=C4, +7=G4, +12=C5）とベロシティで現在バッファを即座に試聴発音する（鍵盤・Web MIDI 用）。 */
  triggerPitchedOneShot(semitones: number, velocityGain = 1): void {
    const bundle = this.getCurrent();
    const buf = this.getActiveBuffer();
    if (!bundle || !buf) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();

    const audioBuf = this.stereoToAudioBuffer(ctx, buf, bundle.graph.audio.sampleRate, this.monitorMode === "mono");
    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    source.playbackRate.value = Math.pow(2, Math.max(-24, Math.min(24, semitones)) / 12);
    const velNode = ctx.createGain();
    velNode.gain.value = Math.max(0.05, Math.min(1, velocityGain));
    source.connect(velNode);
    const chain = [source, ...this.connectMonitorChain(ctx, velNode)];
    source.onended = () => {
      for (const n of chain) {
        try {
          n.disconnect();
        } catch {
          // 既に切断済み
        }
      }
    };
    source.start(0);
  }

  /** Explore 候補などの任意 StereoBuffer を即座にワンショット試聴する。 */
  previewBuffer(buf: StereoBuffer, sampleRate: number): void {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();
    this.stopSourceOnly();
    const audioBuf = this.stereoToAudioBuffer(ctx, buf, sampleRate, this.monitorMode === "mono");
    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    const chain = this.connectMonitorChain(ctx, source);
    this.activeSource = source;
    this.activeFilterChain = chain;
    source.onended = () => {
      if (this.activeSource === source) {
        this.activeSource = null;
        this.activeFilterChain = [];
      }
      for (const n of chain) {
        try {
          n.disconnect();
        } catch {
          // 既に切断済み
        }
      }
    };
    source.start(0);
  }

  /** 現在の出力を WAV ファイルとしてブラウザから保存する。 */
  downloadWav(baseName: string): void {
    const bundle = this.getCurrent();
    const buf = this.getActiveBuffer();
    if (!bundle || !buf) return;
    const bitDepthParam = bundle.graph.outputs[0]?.params.bitDepth;
    const bitDepth: 16 | 24 = bitDepthParam?.kind === "enum" && bitDepthParam.value === "24" ? 24 : 16;
    const wavBytes = encodeWav(buf, bundle.graph.audio.sampleRate, bundle.graph.audio.channels, bitDepth);
    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    const blob = new Blob([copy], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${baseName.replace(/\.se\.json$/, "")}${this.soloNodeId ? `.${this.soloNodeId}` : ""}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  dispose(): void {
    this.stop();
    this.stopBgm();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // 終了済み
      }
      this.worker = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }

  // ---- 内部ヘルパ ----

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private stereoToAudioBuffer(ctx: AudioContext, buf: StereoBuffer, sampleRate: number, forceMono: boolean): AudioBuffer {
    const audioBuf = ctx.createBuffer(2, buf.length, sampleRate);
    const chL = audioBuf.getChannelData(0);
    const chR = audioBuf.getChannelData(1);
    if (forceMono) {
      for (let i = 0; i < buf.length; i++) {
        const m = Math.max(-1, Math.min(1, (buf.left[i]! + buf.right[i]!) * 0.5));
        chL[i] = m;
        chR[i] = m;
      }
    } else {
      for (let i = 0; i < buf.length; i++) {
        chL[i] = Math.max(-1, Math.min(1, buf.left[i]!));
        chR[i] = Math.max(-1, Math.min(1, buf.right[i]!));
      }
    }
    return audioBuf;
  }

  private connectMonitorChain(ctx: AudioContext, source: AudioNode): AudioNode[] {
    const dest = this.masterGain ?? ctx.destination;
    if (this.monitorMode !== "phone") {
      source.connect(dest);
      return [source];
    }
    // 小型スマホスピーカー帯域模擬（300Hz HPF x2 + 3.4kHz LPF x2）
    const hp1 = ctx.createBiquadFilter();
    hp1.type = "highpass";
    hp1.frequency.value = 300;
    hp1.Q.value = 0.707;
    const hp2 = ctx.createBiquadFilter();
    hp2.type = "highpass";
    hp2.frequency.value = 300;
    hp2.Q.value = 0.707;
    const lp1 = ctx.createBiquadFilter();
    lp1.type = "lowpass";
    lp1.frequency.value = 3400;
    lp1.Q.value = 0.707;
    const lp2 = ctx.createBiquadFilter();
    lp2.type = "lowpass";
    lp2.frequency.value = 3400;
    lp2.Q.value = 0.707;
    source.connect(hp1);
    hp1.connect(hp2);
    hp2.connect(lp1);
    lp1.connect(lp2);
    lp2.connect(dest);
    return [source, hp1, hp2, lp1, lp2];
  }

  private stopSourceOnly(): void {
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
      } catch {
        // 停止済み
      }
      this.activeSource = null;
    }
    for (const node of this.activeFilterChain) {
      try {
        node.disconnect();
      } catch {
        // 切断済み
      }
    }
    this.activeFilterChain = [];
  }

  /** ゲーム内試聴用の決定的プロシージャル BGM ベッド（4 秒シームレスループ）。 */
  private ensureBgm(gainValue: number): void {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();
    if (!this.bgmBuffer) {
      const sr = ctx.sampleRate;
      const dur = 4.0;
      const len = Math.round(sr * dur);
      const ab = ctx.createBuffer(2, len, sr);
      const L = ab.getChannelData(0);
      const R = ab.getChannelData(1);
      // 温かいコードパッド（Am9 風）＋ 120BPM ソフトパルス＋微弱ピンク環境ノイズ（すべて周期整数倍）
      const freqs = [110, 165, 220, 261.625, 329.625, 493.875];
      let rng = 0x12345678;
      let pink = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const sec = i / sr;
        // 120 BPM（2Hz）のソフトな低域パルス
        const beatPhase = (sec * 2) % 1;
        const pulse = Math.exp(-beatPhase * 8) * 0.22 * Math.sin(2 * Math.PI * 55 * sec);
        let padL = 0;
        let padR = 0;
        for (let k = 0; k < freqs.length; k++) {
          const cycles = Math.round(freqs[k]! * dur);
          const ph = 2 * Math.PI * cycles * t;
          const sway = 0.75 + 0.25 * Math.sin(2 * Math.PI * (k % 2 === 0 ? 1 : 2) * t + k);
          const s = Math.sin(ph) * 0.08 * sway;
          padL += s * (k % 2 === 0 ? 1.0 : 0.75);
          padR += s * (k % 2 === 0 ? 0.75 : 1.0);
        }
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
        const white = (rng / 4294967296) * 2 - 1;
        pink = pink * 0.96 + white * 0.04;
        const bed = pink * 0.14;
        L[i] = Math.tanh(pulse + padL + bed);
        R[i] = Math.tanh(pulse + padR + bed * 0.9);
      }
      this.bgmBuffer = ab;
    }

    if (!this.bgmSource || !this.bgmGain) {
      const gain = ctx.createGain();
      gain.gain.value = gainValue;
      gain.connect(this.masterGain ?? ctx.destination);
      const src = ctx.createBufferSource();
      src.buffer = this.bgmBuffer;
      src.loop = true;
      src.connect(gain);
      src.start(0);
      this.bgmSource = src;
      this.bgmGain = gain;
    } else {
      this.bgmGain.gain.setTargetAtTime(gainValue, ctx.currentTime, 0.03);
    }
  }

  private stopBgm(): void {
    if (this.bgmSource) {
      try {
        this.bgmSource.stop();
        this.bgmSource.disconnect();
      } catch {
        // 停止済み
      }
      this.bgmSource = null;
    }
    if (this.bgmGain) {
      try {
        this.bgmGain.disconnect();
      } catch {
        // 切断済み
      }
      this.bgmGain = null;
    }
  }

  private startPlayheadLoop(): void {
    cancelAnimationFrame(this.rafId);
    const tick = (): void => {
      if (!this.playing || !this.ctx) return;
      const elapsed = this.ctx.currentTime - this.playStartCtxTime;
      const raw = this.playStartOffset + elapsed;
      this.playheadSec = this.playLoop && this.playDuration > 0 ? raw % this.playDuration : Math.min(this.playDuration, raw);
      this.emit();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private bump(): void {
    this.version++;
    this.emit();
  }

  private emit(): void {
    const bundle = this.getCurrent();
    this.snapshot = {
      playing: this.playing,
      playheadSec: this.playheadSec,
      durationSec: bundle?.graph.audio.duration ?? 0,
      version: this.version,
      error: this.renderError,
      bgmActive: this.bgmLevel !== "off",
      rendering: this.workerBusy,
    };
    for (const l of this.listeners) l();
  }
}
