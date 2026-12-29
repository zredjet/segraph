import { describe, expect, it } from "vitest";
import { analyzeAudio, analyzeReferenceAudio, diffAudioStats } from "../src/dsp/analyze";
import { createStereoBuffer, panGains } from "../src/dsp/buffer";
import { computeTruePeakEnvelope, estimatePitchHz, estimateTruePeak, hzToNoteString } from "../src/dsp/fft";
import { Prng } from "../src/dsp/prng";
import { renderGraph } from "../src/dsp/render";
import { renderAudioSheetRgba, renderDiffSheetRgba } from "../src/dsp/sheet";
import { ZdfSvf } from "../src/dsp/svf";
import { decodeWav, encodeWav } from "../src/dsp/wav";
import { validateText } from "../src/graph/compile";

describe("DSP 基盤と解析", () => {
  it("Prng は同一シードで完全一致する", () => {
    const a = new Prng(42, 1);
    const b = new Prng(42, 1);
    for (let i = 0; i < 64; i++) expect(a.nextU32()).toBe(b.nextU32());
  });

  it("0dB センター等パワーパン則が中央無改変・両端 0〜1 を保つ", () => {
    expect(panGains(0)).toEqual([1, 1]);
    expect(panGains(-1)[0]).toBe(1);
    expect(panGains(-1)[1]).toBeCloseTo(0, 6);
    expect(panGains(1)[0]).toBeCloseTo(0, 6);
    expect(panGains(1)[1]).toBe(1);
  });

  it("ZDF-SVF が 3ms で 16kHz→40Hz 急スイープしても発散しない", () => {
    const svf = new ZdfSvf();
    const sr = 48000;
    for (let i = 0; i < 2000; i++) {
      const u = Math.min(1, i / 144);
      const f = 16000 * Math.pow(40 / 16000, u);
      svf.setParams("bandpass", f, 12, 0, sr);
      const y = svf.processSample(i === 0 ? 1 : Math.sin(i * 0.1) * 0.5);
      expect(Number.isFinite(y)).toBe(true);
      expect(Math.abs(y)).toBeLessThan(100);
    }
  });

  it("ピッチ推定が 440Hz (A4) と 1318.5Hz (E6) を正確に検出する", () => {
    const sr = 48000;
    const makeSine = (hz: number) => {
      const buf = new Float64Array(4096);
      for (let i = 0; i < buf.length; i++) buf[i] = Math.sin((2 * Math.PI * hz * i) / sr) * 0.5;
      return buf;
    };
    const p440 = estimatePitchHz(makeSine(440), 0, 4096, sr);
    expect(p440).not.toBeNull();
    expect(p440!).toBeCloseTo(440, 0);
    expect(hzToNoteString(p440!)).toMatch(/^A4/);

    const pE6 = estimatePitchHz(makeSine(1318.51), 0, 4096, sr);
    expect(pE6).not.toBeNull();
    expect(Math.abs(pE6! - 1318.51)).toBeLessThan(8);
    expect(hzToNoteString(pE6!)).toMatch(/^E6/);
  });

  it("主要警告（W_SILENT / W_CLIPPING / W_CLICK_END / W_LEADING_SILENCE / W_PHASE_CANCEL）を検出する", () => {
    const audio = { duration: 0.2, sampleRate: 48000, channels: 2 as const, loop: false, numSamples: 9600 };

    // 無音
    const silent = createStereoBuffer(audio.numSamples);
    expect(analyzeAudio(silent, silent, audio).warnings.map((w) => w.code)).toEqual(["W_SILENT"]);

    // クリップ & 末尾ブツ切れ
    const clipped = createStereoBuffer(audio.numSamples);
    for (let i = 0; i < audio.numSamples; i++) {
      const v = Math.sin((2 * Math.PI * 440 * i) / audio.sampleRate) * 1.6;
      clipped.left[i] = v;
      clipped.right[i] = v;
    }
    const cCodes = analyzeAudio(clipped, clipped, audio).warnings.map((w) => w.code);
    expect(cCodes).toContain("W_CLIPPING");
    expect(cCodes).toContain("W_CLICK_END");

    // 先頭無音（30ms）
    const delayed = createStereoBuffer(audio.numSamples);
    for (let i = 1500; i < 4000; i++) {
      const env = Math.sin((Math.PI * (i - 1500)) / 2500);
      const v = Math.sin((2 * Math.PI * 660 * i) / audio.sampleRate) * 0.5 * env;
      delayed.left[i] = v;
      delayed.right[i] = v;
    }
    expect(analyzeAudio(delayed, delayed, audio).warnings.map((w) => w.code)).toContain("W_LEADING_SILENCE");

    // 逆相によるモノラル位相打ち消し
    const inv = createStereoBuffer(audio.numSamples);
    for (let i = 0; i < 4000; i++) {
      const env = Math.sin((Math.PI * i) / 4000);
      const v = Math.sin((2 * Math.PI * 500 * i) / audio.sampleRate) * 0.5 * env;
      inv.left[i] = v;
      inv.right[i] = -v;
    }
    expect(analyzeAudio(inv, inv, audio).warnings.map((w) => w.code)).toContain("W_PHASE_CANCEL");
  });

  it("WAV エンコーダと Audio Sheet ラスタライザが決定的に動作する", () => {
    const res = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.25, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          m: { type: "phys.modal", material: "metal", freq: 880, decay: 0.18, seed: 5 },
          lim: { type: "dyn.limiter", in: "m", ceiling: -1 },
          out: { type: "output.wav", in: "lim" },
        },
      }),
    );
    expect(res.graph).toBeDefined();
    const out1 = renderGraph(res.graph!);
    const out2 = renderGraph(res.graph!);
    const wav1 = encodeWav(out1.buffer, 48000, 2, 16);
    const wav2 = encodeWav(out2.buffer, 48000, 2, 16);
    expect(wav1.length).toBe(44 + 12000 * 4);
    expect(wav1).toEqual(wav2);

    const stats = analyzeAudio(out1.buffer, out1.stereoBeforeMono, res.graph!.audio);
    const img = renderAudioSheetRgba("test", out1.buffer, stats);
    expect(img.width).toBe(1200);
    expect(img.height).toBe(760);
    expect(img.data.length).toBe(1200 * 760 * 4);
  });

  it("WAV デコーダが 16-bit / 24-bit PCM を往復復元し、壊れたバイト列を拒否する", () => {
    const sr = 48000;
    const buf = createStereoBuffer(256);
    for (let i = 0; i < 256; i++) {
      buf.left[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.75;
      buf.right[i] = Math.cos((2 * Math.PI * 660 * i) / sr) * 0.5;
    }

    for (const bits of [16, 24] as const) {
      const encoded = encodeWav(buf, sr, 2, bits);
      const decoded = decodeWav(encoded);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) {
        expect(decoded.audio.sampleRate).toBe(sr);
        expect(decoded.audio.channels).toBe(2);
        expect(decoded.audio.length).toBe(256);
        for (let i = 0; i < 256; i++) {
          expect(decoded.audio.left[i]).toBeCloseTo(buf.left[i]!, bits === 16 ? 3 : 5);
          expect(decoded.audio.right[i]).toBeCloseTo(buf.right[i]!, bits === 16 ? 3 : 5);
        }
      }
    }

    expect(decodeWav(new Uint8Array([1, 2, 3])).ok).toBe(false);
    expect(decodeWav(new Uint8Array(64)).ok).toBe(false);
  });

  it("analyzeReferenceAudio と diffAudioStats / renderDiffSheetRgba が共振ピークと差分を抽出する", () => {
    const sr = 48000;
    const len = 12000;
    const bufA = createStereoBuffer(len);
    const bufB = createStereoBuffer(len);
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / 3600);
      const a = (Math.sin((2 * Math.PI * 500 * i) / sr) * 0.6 + Math.sin((2 * Math.PI * 1500 * i) / sr) * 0.25) * env;
      const b = (Math.sin((2 * Math.PI * 500 * i) / sr) * 0.3 + Math.sin((2 * Math.PI * 2400 * i) / sr) * 0.55) * env;
      bufA.left[i] = a;
      bufA.right[i] = a;
      bufB.left[i] = b;
      bufB.right[i] = b;
    }
    const refA = analyzeReferenceAudio(bufA, sr, 2);
    expect(refA.resonantPeaks.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs(refA.resonantPeaks[0]!.freqHz - 500)).toBeLessThan(15);
    expect(refA.transients.length).toBeGreaterThanOrEqual(1);

    const refB = analyzeReferenceAudio(bufB, sr, 2);
    const diff = diffAudioStats(refA.stats, refB.stats);
    expect(diff.centroidHzDelta).toBeGreaterThan(200);

    const diffImg = renderDiffSheetRgba("a", bufA, refA.stats, "b", bufB, refB.stats);
    expect(diffImg.width).toBe(1200);
    expect(diffImg.height).toBe(760);
    expect(diffImg.data.length).toBe(1200 * 760 * 4);
  });

  it("True Peak 枝刈りがサブノーマル・NaN 伝播を壊さず、osc.spectral Shepard が元の結合順を保つ", () => {
    // サブノーマル隣接サンプルで枝刈りによる取りこぼしが起きないこと
    const subBuf = new Float64Array(14);
    subBuf[6] = Number.MIN_VALUE;
    subBuf[7] = Number.MIN_VALUE;
    expect(estimateTruePeak(subBuf)).toBeGreaterThan(Number.MIN_VALUE);
    const subEnv = computeTruePeakEnvelope(subBuf, new Float64Array(14), Number.MIN_VALUE);
    expect(subEnv[6]!).toBeGreaterThan(Number.MIN_VALUE);

    // NaN 伝播セマンティクス維持
    const nanEnv = computeTruePeakEnvelope(new Float64Array([Number.NaN]), new Float64Array([1]));
    expect(Number.isNaN(nanEnv[0]!)).toBe(true);

    // osc.spectral Shepard モードの結合順（wrapped * Math.PI * (2 + morph * 4)）ビット一致
    const shep = validateText(
      JSON.stringify({
        version: 1,
        audio: { duration: 0.05, sampleRate: 48000, channels: 2, loop: false },
        nodes: {
          osc: {
            type: "osc.spectral",
            shape: "shepard",
            freq: 110,
            morph: 0.55,
            spectralComb: 0.35,
          },
          out: { type: "output.wav", in: "osc" },
        },
      }),
    );
    expect(shep.issues).toEqual([]);
    const rendered = renderGraph(shep.graph!);
    expect(rendered.buffer.left[0]).toBe(0.08590124119917572);
  });
});
