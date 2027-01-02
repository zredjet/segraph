// 状態継続・励振／共有共鳴体分離型イベントエンジン（Wave 26 柱 1）。
// seq.exciter と phys.object が共通利用するイベント生成・Hertz 接触スケーリング・
// ヒーロー／背景 LOD 縮約・単一パス状態継続共振バンクを純粋 TS・完全決定論で実装する。

import {
  clamp,
  clampFinite,
  createStereoBuffer,
  dbToGain,
  panGains,
  type ScheduledImpactEvent,
  type StereoBuffer,
} from "./buffer";
import { Prng, seedMix } from "./prng";
import { ZdfSvf } from "./svf";

export const MAX_IMPACT_EVENTS = 512;
export const MAX_CUSTOM_MODES = 32;

export type EventScheduleModel = "bounce" | "avalanche" | "rattle" | "footstep" | "custom";

export interface CustomModalEntry {
  readonly freqHz: number;
  readonly amp: number;
  readonly decaySec: number;
  readonly phaseRad: number;
}

/** 文字列から安定な 32-bit FNV-1a ハッシュ ID を算出する。 */
function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * `[id@]atSec:velocity:hitPos[:hardness[:massScale[:pan]]]` 形式のカンマ区切りイベント仕様を解析・検証する。
 * id 省略時は量子化時刻と重複カウンタから安定 ID を導出するため、他時刻への挿入で既存 ID のシードがずれない。
 */
export function parseEventsSpec(
  spec: string,
  defaultContactSec = 0.002,
): { readonly ok: true; readonly events: readonly ScheduledImpactEvent[] } | { readonly ok: false; readonly error: string } {
  const trimmed = spec.trim();
  if (!trimmed) return { ok: true, events: [] };

  const tokens = trimmed.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length > MAX_IMPACT_EVENTS) {
    return { ok: false, error: `eventsSpec のイベント数は最大 ${MAX_IMPACT_EVENTS} 件です（指定: ${tokens.length} 件）。` };
  }

  const events: ScheduledImpactEvent[] = [];
  const timeCounts = new Map<number, number>();

  for (let idx = 0; idx < tokens.length; idx++) {
    const raw = tokens[idx]!;
    let explicitId: string | null = null;
    let body = raw;
    const atIdx = raw.indexOf("@");
    if (atIdx >= 0) {
      explicitId = raw.slice(0, atIdx).trim();
      body = raw.slice(atIdx + 1).trim();
      if (!explicitId || !/^[a-zA-Z0-9_-]{1,32}$/.test(explicitId)) {
        return { ok: false, error: `eventsSpec[${idx}] のイベント ID "${explicitId}" が不正です（英数字・_・-、1〜32 文字）。` };
      }
    }
    const fields = body.split(":").map((s) => s.trim());
    if (fields.length < 2 || fields.length > 6) {
      return {
        ok: false,
        error: `eventsSpec[${idx}] "${raw}" の形式が不正です。"[id@]atSec:velocity[:hitPos[:hardness[:mass[:pan]]]]" で書きます。`,
      };
    }
    const atSec = Number(fields[0]);
    const velocity = Number(fields[1]);
    const hitPos = fields[2] !== undefined && fields[2] !== "" ? Number(fields[2]) : 0.27;
    const hardness = fields[3] !== undefined && fields[3] !== "" ? Number(fields[3]) : 0.65;
    const massScale = fields[4] !== undefined && fields[4] !== "" ? Number(fields[4]) : 1.0;
    const pan = fields[5] !== undefined && fields[5] !== "" ? Number(fields[5]) : 0;

    if (!Number.isFinite(atSec) || atSec < 0 || atSec > 30) {
      return { ok: false, error: `eventsSpec[${idx}] の時刻 "${fields[0]}" は 0〜30 秒の有限数にしてください。` };
    }
    if (!Number.isFinite(velocity) || velocity <= 0 || velocity > 4) {
      return { ok: false, error: `eventsSpec[${idx}] の強さ velocity "${fields[1]}" は (0, 4] の有限数にしてください。` };
    }
    if (!Number.isFinite(hitPos) || hitPos < 0.02 || hitPos > 0.98) {
      return { ok: false, error: `eventsSpec[${idx}] の打点 hitPos "${fields[2]}" は 0.02〜0.98 の有限数にしてください。` };
    }
    if (!Number.isFinite(hardness) || hardness < 0.05 || hardness > 1) {
      return { ok: false, error: `eventsSpec[${idx}] の硬さ hardness "${fields[3]}" は 0.05〜1 の有限数にしてください。` };
    }
    if (!Number.isFinite(massScale) || massScale < 0.1 || massScale > 10) {
      return { ok: false, error: `eventsSpec[${idx}] の質量倍率 mass "${fields[4]}" は 0.1〜10 の有限数にしてください。` };
    }
    if (!Number.isFinite(pan) || pan < -1 || pan > 1) {
      return { ok: false, error: `eventsSpec[${idx}] のパン "${fields[5]}" は -1〜1 の有限数にしてください。` };
    }

    const qMs = Math.round(atSec * 10000);
    const dup = timeCounts.get(qMs) ?? 0;
    timeCounts.set(qMs, dup + 1);
    const stableId = explicitId ? fnv1a32(explicitId) : seedMix(qMs, dup + 1);

    const contactSec = computeHertzContactSec(defaultContactSec, velocity, massScale, hardness);
    events.push({
      id: stableId,
      atSec,
      velocity,
      hitPos,
      contactSec,
      hardness,
      massScale,
      pan,
      isHero: true,
      depth: 0,
    });
  }

  events.sort((a, b) => (a.atSec !== b.atSec ? a.atSec - b.atSec : a.id - b.id));
  return { ok: true, events };
}

/**
 * `freq:amp:decay[:phase]` 形式のカスタムモード表を解析・検証する（最大 32 モード）。
 * segraph decompose が出力する共振モード表を CST 最小差分編集可能な形式で受け入れる。
 */
export function parseCustomModesSpec(
  spec: string,
): { readonly ok: true; readonly modes: readonly CustomModalEntry[] } | { readonly ok: false; readonly error: string } {
  const trimmed = spec.trim();
  if (!trimmed) return { ok: true, modes: [] };

  const tokens = trimmed.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length > MAX_CUSTOM_MODES) {
    return { ok: false, error: `customModes は最大 ${MAX_CUSTOM_MODES} モードです（指定: ${tokens.length}）。` };
  }

  const modes: CustomModalEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i]!;
    const parts = raw.split(":").map((s) => s.trim());
    if (parts.length < 3 || parts.length > 4) {
      return { ok: false, error: `customModes[${i}] "${raw}" は "freqHz:amp:decaySec[:phaseRad]" 形式で書きます。` };
    }
    const freqHz = Number(parts[0]);
    const amp = Number(parts[1]);
    const decaySec = Number(parts[2]);
    const phaseRad = parts[3] !== undefined && parts[3] !== "" ? Number(parts[3]) : 0;

    if (!Number.isFinite(freqHz) || freqHz < 20 || freqHz > 20000) {
      return { ok: false, error: `customModes[${i}] の周波数 "${parts[0]}" は 20〜20000 Hz の有限数にしてください。` };
    }
    if (!Number.isFinite(amp) || amp <= 0 || amp > 10) {
      return { ok: false, error: `customModes[${i}] の振幅 "${parts[1]}" は (0, 10] の有限数にしてください。` };
    }
    if (!Number.isFinite(decaySec) || decaySec < 0.003 || decaySec > 15) {
      return { ok: false, error: `customModes[${i}] の減衰時間 "${parts[2]}" は 0.003〜15 秒の有限数にしてください。` };
    }
    if (!Number.isFinite(phaseRad) || Math.abs(phaseRad) > 100) {
      return { ok: false, error: `customModes[${i}] の位相 "${parts[3]}" が不正です。` };
    }
    modes.push({ freqHz, amp, decaySec, phaseRad });
  }
  return { ok: true, modes };
}

export function formatCustomModesSpec(modes: readonly CustomModalEntry[]): string {
  return modes
    .slice(0, MAX_CUSTOM_MODES)
    .map((m) => {
      const base = `${m.freqHz.toFixed(1)}:${m.amp.toFixed(4)}:${m.decaySec.toFixed(4)}`;
      return Math.abs(m.phaseRad) > 1e-4 ? `${base}:${m.phaseRad.toFixed(4)}` : base;
    })
    .join(", ");
}

/**
 * Hertz 接触時間則 τ ∝ v^(-1/5) · m^(2/5) に基づく物理整合接触時間（秒）。
 * 強打ほど短く硬いインパルス、弱打ほど丸く長い接触になる。
 */
export function computeHertzContactSec(
  baseContactSec: number,
  velocity: number,
  massScale: number,
  hardness: number,
): number {
  const v = clampFinite(velocity, 0.02, 4.0);
  const m = clampFinite(massScale, 0.1, 10.0);
  const h = clampFinite(hardness, 0.05, 1.0);
  const hardMult = 1.6 - 1.2 * h; // 硬いほど短い
  const tau = baseContactSec * Math.pow(v, -0.2) * Math.pow(m, 0.4) * hardMult;
  return clampFinite(tau, 0.00025, 0.05);
}

export interface GenerateImpactOptions {
  readonly model: EventScheduleModel;
  readonly duration: number;
  readonly loop: boolean;
  readonly count: number;
  readonly firstAt: number;
  readonly interval: number;
  readonly restitution: number;
  readonly velocityDecay: number;
  readonly hardness: number;
  readonly contactMs: number;
  readonly mass: number;
  readonly hitSpread: number;
  readonly cascadeProb: number;
  readonly cascadeThreshold: number;
  readonly maxHeroVoices: number;
  readonly eventsSpec: string;
  readonly seed: number;
}

/**
 * 1 周期分の決定論的イベント列を生成する（安定イベント ID・生成時バジェット上限・カスケード発火・ヒーロー LOD 付）。
 */
export function generateImpactEvents(opts: GenerateImpactOptions): readonly ScheduledImpactEvent[] {
  const baseContactSec = clampFinite(opts.contactMs / 1000, 0.00025, 0.05);
  const dur = Math.max(0.01, opts.duration);
  const rawEvents: ScheduledImpactEvent[] = [];

  if (opts.model === "custom") {
    const parsed = parseEventsSpec(opts.eventsSpec, baseContactSec);
    if (parsed.ok) {
      for (const ev of parsed.events) {
        if (ev.atSec < dur) rawEvents.push(ev);
      }
    }
  } else {
    const n = Math.max(1, Math.min(256, Math.round(opts.count)));
    const rest = clampFinite(opts.restitution, 0.25, 0.96);
    const velDec = clampFinite(opts.velocityDecay, 0.25, 0.99);
    const spread = clampFinite(opts.hitSpread, 0, 0.45);
    const baseHard = clampFinite(opts.hardness, 0.05, 1.0);
    const baseMass = clampFinite(opts.mass, 0.1, 10.0);
    let t = clampFinite(opts.firstAt, 0, Math.max(0, dur - 0.001));
    let dt = clampFinite(opts.interval, 0.003, 10.0);
    let vel = 1.0;

    for (let k = 0; k < n && rawEvents.length < MAX_IMPACT_EVENTS; k++) {
      // 安定イベント ID（seed とイベント序数 k から生成）
      const evId = seedMix(opts.seed, (k + 1) * 0x9e3779b1);
      const rng = new Prng(evId, 17);

      let atSec = t;
      let evVel = vel;
      let evMass = baseMass;
      let evPan = 0;

      if (opts.model === "bounce") {
        atSec = t;
        evVel = vel * (0.9 + 0.2 * rng.nextFloat());
        evPan = rng.nextBipolar() * spread * 1.4;
        t += dt * (0.94 + 0.12 * rng.nextFloat());
        dt = Math.max(0.006, dt * rest);
        vel *= Math.min(0.98, rest * 0.55 + velDec * 0.45);
      } else if (opts.model === "avalanche") {
        // 指数的に立ち上がり減衰する雪崩・瓦礫散乱分布（初粒は firstAt に厳密固定し先頭無音を防ぐ）
        const u = k === 0 ? 0 : (k + rng.nextFloat() * 0.85) / n;
        const skewed = Math.pow(u, 1.35);
        atSec = clampFinite(opts.firstAt + skewed * Math.max(0.01, dur - opts.firstAt - 0.01), 0, dur - 0.001);
        const envShape = k === 0 ? 0.65 : Math.sin(Math.PI * Math.pow(u, 0.7));
        evVel = clampFinite((0.18 + 0.82 * envShape) * (0.45 + 0.85 * rng.nextFloat()), 0.04, 1.25);
        evMass = clampFinite(baseMass * (0.35 + 1.4 * Math.pow(rng.nextFloat(), 1.8)), 0.15, 8.0);
        evPan = rng.nextBipolar() * clampFinite(spread * 2.0, 0, 0.95);
      } else if (opts.model === "rattle") {
        // 微小チャタリング（急速減衰バースト）
        atSec = t;
        evVel = vel * (0.75 + 0.45 * rng.nextFloat());
        evMass = clampFinite(baseMass * (0.7 + 0.5 * rng.nextFloat()), 0.15, 6.0);
        evPan = rng.nextBipolar() * spread;
        t += Math.max(0.003, dt * (0.65 + 0.7 * rng.nextFloat()));
        dt = Math.max(0.0035, dt * (0.78 + 0.18 * rest));
        vel *= velDec;
      } else {
        // footstep: 左右交互・自然な歩調揺らぎと踵→つま先マイクロ揺れ
        atSec = t;
        const isRight = k % 2 === 1;
        evVel = clampFinite((0.82 + 0.24 * rng.nextFloat()) * Math.pow(velDec, Math.min(k, 8) * 0.15), 0.15, 1.15);
        evPan = (isRight ? 1 : -1) * clampFinite(spread * 0.85, 0.05, 0.65);
        t += dt * (0.93 + 0.14 * rng.nextFloat());
      }

      if (atSec >= dur) {
        if (opts.loop) {
          atSec = atSec % dur;
        } else {
          break;
        }
      }

      const hitPos = clampFinite(0.27 + rng.nextBipolar() * spread, 0.05, 0.95);
      const evHard = clampFinite(baseHard * (0.85 + 0.3 * rng.nextFloat()), 0.05, 1.0);
      const contactSec = computeHertzContactSec(baseContactSec, evVel, evMass, evHard);

      rawEvents.push({
        id: evId,
        atSec,
        velocity: clampFinite(evVel, 0.02, 2.0),
        hitPos,
        contactSec,
        hardness: evHard,
        massScale: evMass,
        pan: clampFinite(evPan, -1, 1),
        isHero: true,
        depth: 0,
      });
    }
  }

  // 二次カスケード発火（生成途中で MAX_IMPACT_EVENTS を厳格ガード、最大深さ 2）
  const cascadeProb = clampFinite(opts.cascadeProb, 0, 1);
  const cascadeThresh = clampFinite(opts.cascadeThreshold, 0.1, 2.0);
  if (cascadeProb > 0.001 && rawEvents.length < MAX_IMPACT_EVENTS) {
    const queue = [...rawEvents];
    for (let qi = 0; qi < queue.length && rawEvents.length < MAX_IMPACT_EVENTS; qi++) {
      const parent = queue[qi]!;
      if (parent.depth >= 2 || parent.velocity < cascadeThresh) continue;
      const cRng = new Prng(parent.id, 0x51a7);
      if (cRng.nextFloat() > cascadeProb) continue;
      const childCount = 1 + (cRng.nextFloat() < cascadeProb * 0.65 ? 1 : 0);
      for (let c = 0; c < childCount && rawEvents.length < MAX_IMPACT_EVENTS; c++) {
        const childId = seedMix(parent.id, (c + 1) * 0x27d4eb2d);
        const cr = new Prng(childId, 31);
        const delay = 0.012 + cr.nextFloat() * 0.065 * (parent.depth + 1);
        let childAt = parent.atSec + delay;
        if (childAt >= dur) {
          if (opts.loop) childAt = childAt % dur;
          else continue;
        }
        const childVel = clampFinite(parent.velocity * (0.28 + 0.32 * cr.nextFloat()), 0.025, 1.5);
        const childMass = clampFinite(parent.massScale * (0.35 + 0.35 * cr.nextFloat()), 0.12, 6.0);
        const childPos = clampFinite(parent.hitPos + cr.nextBipolar() * 0.28, 0.05, 0.95);
        const childHard = clampFinite(parent.hardness * (0.9 + 0.2 * cr.nextFloat()), 0.05, 1.0);
        const childEv: ScheduledImpactEvent = {
          id: childId,
          atSec: childAt,
          velocity: childVel,
          hitPos: childPos,
          contactSec: computeHertzContactSec(baseContactSec, childVel, childMass, childHard),
          hardness: childHard,
          massScale: childMass,
          pan: clampFinite(parent.pan + cr.nextBipolar() * 0.35, -1, 1),
          isHero: true,
          depth: parent.depth + 1,
        };
        rawEvents.push(childEv);
        if (childEv.depth < 2) queue.push(childEv);
      }
    }
  }

  if (rawEvents.length === 0) return [];

  // ヒーロー／背景 LOD 割当（決定的タイブレーク: velocity 降順 → id 昇順）
  const maxHero = Math.max(1, Math.min(64, Math.round(opts.maxHeroVoices)));
  const ranked = rawEvents
    .map((ev, idx) => ({ idx, vel: ev.velocity, id: ev.id }))
    .sort((a, b) => (b.vel !== a.vel ? b.vel - a.vel : a.id - b.id));
  const heroSet = new Set<number>();
  for (let i = 0; i < Math.min(maxHero, ranked.length); i++) {
    heroSet.add(ranked[i]!.idx);
  }

  const finalEvents = rawEvents.map((ev, idx) => ({
    ...ev,
    isHero: heroSet.has(idx),
  }));
  finalEvents.sort((a, b) => (a.atSec !== b.atSec ? a.atSec - b.atSec : a.id - b.id));
  return finalEvents;
}

export type ExciterOutputMode = "excitation" | "contact_cv" | "energy_cv" | "pos_cv";

/**
 * 1 周期分のイベント列から励振信号または制御 CV 信号（3 周期ループ対応）を合成する。
 * - excitation: ヒーローイベントは Hertz 接触時間・帯域整合の個別励振、背景イベントは 4 種代表過渡カーネルから高速合成。
 * - contact_cv / energy_cv / pos_cv: 32 サンプル制御レートでも取りこぼさないよう最低 64 サンプルのピーク保持を適用。
 */
export function synthesizeExcitationBuffer(
  events: readonly ScheduledImpactEvent[],
  numSamples: number,
  totalSamples: number,
  sampleRate: number,
  loop: boolean,
  outputMode: ExciterOutputMode,
  gainDb: number,
  extInput: StereoBuffer | null = null,
): StereoBuffer {
  const out = createStereoBuffer(totalSamples);
  out.events = events;
  if (events.length === 0) return out;

  const cycles = loop ? 3 : 1;

  if (outputMode !== "excitation") {
    // CV 出力モード（gain dB は CV レンジを壊すため意図的に適用しない）
    const minHoldSamples = Math.max(64, Math.round(sampleRate * 0.002));
    const energyDecay = Math.exp(-1 / Math.max(1, sampleRate * 0.015)); // 約 15ms リーキー減衰
    if (outputMode === "pos_cv") {
      out.left.fill(0.27);
      out.right.fill(0.27);
    }

    for (let c = 0; c < cycles; c++) {
      const cycleBase = c * numSamples;
      for (let ei = 0; ei < events.length; ei++) {
        const ev = events[ei]!;
        const start = cycleBase + Math.round(ev.atSec * sampleRate);
        if (start >= totalSamples) continue;
        const contactSamples = Math.max(minHoldSamples, Math.round(ev.contactSec * sampleRate));
        const end = Math.min(totalSamples, start + contactSamples);
        if (outputMode === "contact_cv") {
          for (let i = start; i < end; i++) {
            const v = Math.min(1, ev.velocity);
            if (v > out.left[i]!) {
              out.left[i] = v;
              out.right[i] = v;
            }
          }
        } else if (outputMode === "energy_cv") {
          let cur = Math.min(1, ev.velocity);
          for (let i = start; i < totalSamples && cur > 1e-4; i++) {
            if (cur > out.left[i]!) {
              out.left[i] = cur;
              out.right[i] = cur;
            }
            if (i >= end) cur *= energyDecay;
          }
        } else if (outputMode === "pos_cv") {
          // 次のイベント開始（または周期終端）まで打点位置を保持
          const nextEv = events[ei + 1];
          const holdEnd = nextEv ? Math.min(totalSamples, cycleBase + Math.round(nextEv.atSec * sampleRate)) : Math.min(totalSamples, cycleBase + numSamples);
          const spanEnd = Math.max(end, holdEnd);
          for (let i = start; i < spanEnd; i++) {
            out.left[i] = ev.hitPos;
            out.right[i] = ev.hitPos;
          }
        }
      }
    }
    return out;
  }

  // excitation モード：背景 LOD 用に 4 種の軽量代表過渡カーネルを事前構築
  const bgKernelLen = Math.max(8, Math.min(Math.round(sampleRate * 0.008), 512));
  const bgKernels: Float64Array[] = [];
  for (let k = 0; k < 4; k++) {
    const buf = new Float64Array(bgKernelLen);
    const krng = new Prng(0x6b3a11 + k * 7919, 13);
    for (let j = 0; j < bgKernelLen; j++) {
      const u = j / (bgKernelLen - 1);
      const env = Math.sin(Math.PI * u) * Math.exp(-u * (3.5 + k * 0.8));
      buf[j] = env * (0.45 + 0.55 * krng.nextBipolar());
    }
    bgKernels.push(buf);
  }

  const masterGain = dbToGain(gainDb);
  const svf = new ZdfSvf();

  for (const ev of events) {
    const contactSamples = Math.max(4, Math.min(Math.round(ev.contactSec * sampleRate), Math.round(sampleRate * 0.06)));
    const [pL, pR] = panGains(ev.pan);
    const amp = ev.velocity * masterGain;

    if (!ev.isHero) {
      // 背景 LOD: 高速カーネル加算（位相非相関）
      const kernel = bgKernels[ev.id & 3]!;
      const polarity = (ev.id & 4) !== 0 ? 1 : -1;
      const scale = amp * 0.65 * polarity;
      for (let c = 0; c < cycles; c++) {
        const start = c * numSamples + Math.round(ev.atSec * sampleRate);
        for (let j = 0; j < kernel.length && start + j < totalSamples; j++) {
          const s = kernel[j]! * scale;
          out.left[start + j] = out.left[start + j]! + s * pL;
          out.right[start + j] = out.right[start + j]! + s * pR;
        }
      }
      continue;
    }

    // ヒーローイベント: 個別シード・帯域整合・Hertz 接触パルス合成
    const pulse = new Float64Array(contactSamples);
    const rng = new Prng(ev.id, 101);
    // 硬さと強さに応じた励振カットオフ（強打・硬打ほど高域まで開く）
    const cutoffHz = clampFinite(
      650 + ev.hardness * 5500 + ev.velocity * 4200,
      300,
      sampleRate * 0.42,
    );
    svf.reset();
    svf.setParams("lowpass", cutoffHz, 0.85, 0, sampleRate);
    const noiseMix = clampFinite(0.18 + ev.hardness * 0.45 + ev.velocity * 0.15, 0.1, 0.85);

    for (let j = 0; j < contactSamples; j++) {
      const u = contactSamples <= 1 ? 0.5 : j / (contactSamples - 1);
      // 非対称 Hertz 衝撃包絡（立ち上がり鋭く、離脱滑らか）
      const env = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.72)), 1.5);
      const extVal = extInput && j < extInput.length ? 0.5 * (extInput.left[j]! + extInput.right[j]!) : 0;
      const raw = extInput
        ? extVal * env * 1.4
        : env * ((1 - noiseMix) + noiseMix * rng.nextBipolar() * 1.4);
      pulse[j] = svf.processSample(raw) * amp;
    }

    for (let c = 0; c < cycles; c++) {
      const start = c * numSamples + Math.round(ev.atSec * sampleRate);
      for (let j = 0; j < contactSamples && start + j < totalSamples; j++) {
        const s = pulse[j]!;
        out.left[start + j] = out.left[start + j]! + s * pL;
        out.right[start + j] = out.right[start + j]! + s * pR;
      }
    }
  }

  return out;
}

const OBJECT_MATERIAL_RATIOS: Readonly<Record<string, readonly number[]>> = {
  metal: [1.0, 1.593, 2.136, 2.296, 2.653, 2.917, 3.156, 3.501, 3.872, 4.241, 4.618, 5.012, 5.42, 5.89, 6.31, 6.78, 7.21, 7.69, 8.18, 8.71],
  glass: [1.0, 2.32, 2.76, 4.25, 5.40, 6.63, 7.91, 9.38, 10.85, 12.45, 14.1, 15.8, 17.5, 19.3, 21.2, 23.0, 25.0, 27.1, 29.2, 31.4],
  wood: [1.0, 2.576, 3.98, 5.404, 6.82, 8.31, 9.95, 11.4, 13.1, 14.9, 16.7, 18.6, 20.5, 22.5, 24.6, 26.8, 29.0, 31.3, 33.7, 36.2],
  stone: [1.0, 1.38, 1.79, 2.21, 2.67, 3.19, 3.74, 4.35, 4.98, 5.63, 6.31, 7.02, 7.77, 8.54, 9.35, 10.18, 11.04, 11.93, 12.85, 13.8],
  bell: [0.5, 1.0, 1.189, 1.5, 2.0, 2.514, 2.66, 3.011, 3.45, 4.07, 4.82, 5.43, 6.12, 6.89, 7.71, 8.58, 9.5, 10.45, 11.44, 12.48],
  ice: [1.0, 1.87, 2.756, 3.89, 5.14, 6.48, 7.92, 9.51, 11.2, 13.0, 14.9, 16.9, 19.0, 21.2, 23.5, 25.9, 28.4, 31.0, 33.7, 36.5],
  plate: [1.0, 1.48, 1.93, 2.41, 2.86, 3.31, 3.89, 4.42, 5.05, 5.68, 6.39, 7.12, 7.91, 8.74, 9.63, 10.58, 11.6, 12.7, 13.8, 15.0],
  membrane: [1.0, 1.594, 2.136, 2.296, 2.653, 2.917, 3.156, 3.501, 3.60, 3.872, 4.059, 4.241, 4.618, 4.903, 5.131, 5.42],
  beam: [1.0, 2.756, 5.404, 8.933, 13.344, 18.64, 24.8, 31.8, 39.6, 48.2, 57.5, 67.6, 78.4, 89.9, 102.0, 115.0],
};

const OBJECT_DAMP_MULT: Readonly<Record<string, number>> = {
  metal: 1.0,
  glass: 0.72,
  wood: 2.7,
  stone: 3.3,
  bell: 0.82,
  ice: 0.88,
  plate: 0.9,
  membrane: 1.35,
  beam: 0.78,
};

export interface StatefulObjectOptions {
  readonly material: string;
  readonly customModes: readonly CustomModalEntry[];
  readonly baseFreq: number;
  readonly modeCount: number;
  readonly decay: number;
  readonly brightness: number;
  readonly inharmonic: number;
  readonly dampingSlope: number;
  readonly contactDamping: number;
  readonly wear: number;
  readonly spread: number;
  readonly seed: number;
  readonly numSamples: number;
  readonly totalSamples: number;
  readonly sampleRate: number;
  readonly loop: boolean;
  readonly excitation: StereoBuffer;
  readonly events: readonly ScheduledImpactEvent[];
  readonly contactCv: StereoBuffer | null;
  readonly posCv: StereoBuffer | null;
  readonly gainAt: (sampleIdx: number) => number;
}

/**
 * 状態継続型共有共鳴体（object 寿命・単一パス連続共振バンク）。
 * 全イベントの励振を 1 つの共振バンクへ流し込み、前回衝突の位相・振幅との干渉、
 * 打点位置ごとのモード選択的励振＆連続時間レート空間の物理接触制振、平衡摩耗を実現する。
 */
export function renderStatefulObject(opts: StatefulObjectOptions): StereoBuffer {
  const { sampleRate: sr, numSamples, totalSamples, loop } = opts;
  const out = createStereoBuffer(totalSamples);
  const nyquist = sr * 0.45;
  const rng = new Prng(opts.seed, 521);

  interface ModalState {
    baseFreqHz: number;
    baseAlpha: number; // 連続時間減衰レート (1/s)
    ampL: number;
    ampR: number;
    phaseCos: number;
    phaseSin: number;
    reL: number;
    imL: number;
    reR: number;
    imR: number;
    modeIndex: number;
  }

  const modes: ModalState[] = [];
  let weightSumSq = 0;

  if (opts.material === "custom" && opts.customModes.length > 0) {
    // カスタムモード表（segraph decompose 出力等）：freq=440 / decay=0.5 を連続な等倍基準（1.0x）として滑らかにスケール
    const scaleFreq = clampFinite(opts.baseFreq / 440, 0.2, 5.0);
    const scaleDecay = clampFinite(opts.decay / 0.5, 0.1, 10);

    for (let m = 0; m < opts.customModes.length; m++) {
      const cm = opts.customModes[m]!;
      const f = clampFinite(cm.freqHz * scaleFreq, 20, nyquist);
      if (f >= nyquist) continue;
      const t60 = clampFinite(cm.decaySec * scaleDecay, 0.004, 15.0);
      const baseAlpha = 6.907755278982137 / t60;
      const pan = ((m % 2 === 0 ? 1 : -1) * ((m + 1) / Math.max(1, opts.customModes.length))) * opts.spread;
      const [pL, pR] = panGains(pan);
      weightSumSq += cm.amp * cm.amp;
      modes.push({
        baseFreqHz: f,
        baseAlpha,
        ampL: cm.amp * pL,
        ampR: cm.amp * pR,
        phaseCos: Math.cos(cm.phaseRad),
        phaseSin: Math.sin(cm.phaseRad),
        reL: 0,
        imL: 0,
        reR: 0,
        imR: 0,
        modeIndex: m + 1,
      });
    }
  } else {
    const ratios = OBJECT_MATERIAL_RATIOS[opts.material] ?? OBJECT_MATERIAL_RATIOS.metal!;
    const dampMult = OBJECT_DAMP_MULT[opts.material] ?? 1.0;
    const count = Math.max(1, Math.min(24, Math.round(opts.modeCount)));
    for (let m = 0; m < count; m++) {
      const baseRatio = ratios[m] ?? (ratios[ratios.length - 1]! + (m - ratios.length + 1) * 0.72);
      const detune = 1 + rng.nextBipolar() * 0.007;
      const inharmShift = 1 + opts.inharmonic * (m / Math.max(1, count)) * 0.28 * (0.5 + 0.5 * rng.nextFloat());
      const f = opts.baseFreq * baseRatio * detune * inharmShift;
      if (f < 20 || f >= nyquist) continue;
      const decayFactor = 1 + Math.max(0, baseRatio - 1) * (1.2 - opts.brightness * 0.9) * dampMult * opts.dampingSlope;
      const t60 = clampFinite(opts.decay / decayFactor, 0.004, 15.0);
      const baseAlpha = 6.907755278982137 / t60;
      const rawAmp = Math.pow(1 / Math.max(0.5, baseRatio), 1.3 - opts.brightness * 1.0) * (0.82 + 0.36 * rng.nextFloat());
      weightSumSq += rawAmp * rawAmp;
      const pan = ((m % 2 === 0 ? 1 : -1) * ((m + 1) / Math.max(1, count))) * opts.spread;
      const [pL, pR] = panGains(pan);
      modes.push({
        baseFreqHz: f,
        baseAlpha,
        ampL: rawAmp * pL,
        ampR: rawAmp * pR,
        phaseCos: 1,
        phaseSin: 0,
        reL: 0,
        imL: 0,
        reR: 0,
        imR: 0,
        modeIndex: m + 1,
      });
    }
  }

  if (modes.length === 0) return out;

  const M = modes.length;
  // サンプル単位の接触状態配列（同時複数接触をイベント表＋外部 contactCv から合成）
  const contactMask = new Float64Array(totalSamples);
  const posTrack = new Float64Array(totalSamples);
  posTrack.fill(0.27);

  const cycles = loop ? 3 : 1;
  if (opts.events.length > 0) {
    // 接触中イベントの接触強度と打点位置をサンプル精度で展開
    for (let c = 0; c < cycles; c++) {
      const base = c * numSamples;
      for (const ev of opts.events) {
        const s0 = base + Math.round(ev.atSec * sr);
        const durSamp = Math.max(2, Math.round(ev.contactSec * sr));
        const s1 = Math.min(totalSamples, s0 + durSamp);
        for (let i = s0; i < s1; i++) {
          if (i < 0) continue;
          const u = (i - s0) / Math.max(1, durSamp - 1);
          const env = Math.sin(Math.PI * u);
          const cVal = clamp(env * Math.min(1.2, ev.velocity), 0, 1);
          if (cVal >= contactMask[i]!) {
            contactMask[i] = cVal;
            posTrack[i] = ev.hitPos;
          }
        }
      }
    }
  }

  // 外部 contactCv / posCv が接続されていればサンプル精度で合算・上書き
  if (opts.contactCv) {
    for (let i = 0; i < totalSamples; i++) {
      const cv = clamp(Math.max(Math.abs(opts.contactCv.left[i]!), Math.abs(opts.contactCv.right[i]!)), 0, 1);
      if (cv > contactMask[i]!) contactMask[i] = cv;
    }
  }
  if (opts.posCv) {
    for (let i = 0; i < totalSamples; i++) {
      const pv = clamp(0.5 * (opts.posCv.left[i]! + opts.posCv.right[i]!), 0.02, 0.98);
      posTrack[i] = pv;
    }
  }

  // 打点位置に基づくモード空間結合係数 sin((m+1)π * pos) を事前計算用の小キャッシュで高速評価
  const norm = opts.material === "custom"
    ? 0.14 / Math.sqrt(Math.max(1e-6, weightSumSq))
    : 0.11 / Math.sqrt(Math.max(1e-6, weightSumSq));
  const contactDampStrength = clampFinite(opts.contactDamping, 0, 1) * 140; // 最大追加減衰レート 140/s（受動・安定保証）
  const wearStrength = clampFinite(opts.wear, 0, 1);
  // ループ時は 1 周期で定常平衡に達するリーキー摩耗にしてサイクル境界の継ぎ目を防ぐ
  const wearLeak = loop ? Math.exp(-3.5 / Math.max(1, numSamples)) : 1.0;

  const excL = opts.excitation.left;
  const excR = opts.excitation.right;
  let wearState = 0;

  // 各モードの cos/sin と r をキャッシュし、摩耗または接触状態変化時だけ更新
  const cosW = new Float64Array(M);
  const sinW = new Float64Array(M);
  const baseR = new Float64Array(M);
  let maxT60 = 0;
  for (let m = 0; m < M; m++) {
    const md = modes[m]!;
    const w = (2 * Math.PI * md.baseFreqHz) / sr;
    cosW[m] = Math.cos(w);
    sinW[m] = Math.sin(w);
    baseR[m] = Math.exp(-md.baseAlpha / sr);
    const t60 = 6.907755278982137 / Math.max(1e-4, md.baseAlpha);
    if (t60 > maxT60) maxT60 = t60;
  }

  // loop: true かつ残響が周期より長い場合、2 周プリロールだけでは定常状態に到達しないため、
  // 1 周期分の閉形式周期定常初期状態 z0 = z_1cycle / (1 - r^N e^{i w N}) を厳密計算して継ぎ目ゼロを保証する
  if (loop && numSamples > 0 && maxT60 > (numSamples / sr) * 0.6) {
    if (contactDampStrength <= 1e-9 && wearStrength <= 1e-9) {
      for (let m = 0; m < M; m++) {
        const md = modes[m]!;
        const cw = cosW[m]!;
        const sw = sinW[m]!;
        const r = baseR[m]!;
        let rL = 0;
        let iL = 0;
        let rR = 0;
        let iR = 0;
        for (let i = 0; i < numSamples; i++) {
          const xL = excL[i]!;
          const xR = excR[i]!;
          const nRL = (rL * cw - iL * sw) * r + xL * md.phaseCos;
          const nIL = (rL * sw + iL * cw) * r + xL * md.phaseSin;
          const nRR = (rR * cw - iR * sw) * r + xR * md.phaseCos;
          const nIR = (rR * sw + iR * cw) * r + xR * md.phaseSin;
          rL = nRL; iL = nIL; rR = nRR; iR = nIR;
        }
        const rn = Math.exp((-md.baseAlpha * numSamples) / sr);
        const angN = (2 * Math.PI * md.baseFreqHz * numSamples) / sr;
        const dr = 1 - rn * Math.cos(angN);
        const di = -rn * Math.sin(angN);
        const denom = dr * dr + di * di;
        if (denom > 1e-8) {
          // z0 = z_1cycle / (dr + i*di) = z_1cycle * (dr - i*di) / denom
          md.reL = clampFinite((rL * dr + iL * di) / denom, -32, 32);
          md.imL = clampFinite((iL * dr - rL * di) / denom, -32, 32);
          md.reR = clampFinite((rR * dr + iR * di) / denom, -32, 32);
          md.imR = clampFinite((iR * dr - rR * di) / denom, -32, 32);
        }
      }
    } else {
      // 非線形制振・摩耗ありの場合は必要周回数だけ高速事前ウォームアップ（上限 16 周）
      const extraCycles = Math.min(16, Math.max(0, Math.ceil((2.5 * maxT60) / Math.max(0.01, numSamples / sr)) - 2));
      for (let wc = 0; wc < extraCycles; wc++) {
        for (let i = 0; i < numSamples; i++) {
          const xL = excL[i]!;
          const xR = excR[i]!;
          const cNow = contactMask[i]!;
          const pos = posTrack[i]!;
          if (wearStrength > 1e-6) {
            wearState = Math.min(1, wearState * wearLeak + (Math.abs(xL) + Math.abs(xR)) * 0.00018 * wearStrength);
          }
          for (let m = 0; m < M; m++) {
            const md = modes[m]!;
            let r = baseR[m]!;
            if (cNow > 1e-5 && contactDampStrength > 0) {
              const sNode = Math.sin(md.modeIndex * Math.PI * pos);
              r *= Math.exp((-contactDampStrength * cNow * sNode * sNode) / sr);
            }
            const cw = cosW[m]!;
            const sw = sinW[m]!;
            const nRL = (md.reL * cw - md.imL * sw) * r + xL * md.phaseCos;
            const nIL = (md.reL * sw + md.imL * cw) * r + xL * md.phaseSin;
            const nRR = (md.reR * cw - md.imR * sw) * r + xR * md.phaseCos;
            const nIR = (md.reR * sw + md.imR * cw) * r + xR * md.phaseSin;
            md.reL = nRL; md.imL = nIL; md.reR = nRR; md.imR = nIR;
          }
        }
      }
    }
  }

  const updateFreqInterval = 32; // 摩耗による周波数微シフトは制御ブロックごと更新（高速＆滑らか）

  for (let i = 0; i < totalSamples; i++) {
    const xL = excL[i]!;
    const xR = excR[i]!;
    const cNow = contactMask[i]!;
    const pos = posTrack[i]!;

    if (wearStrength > 1e-6) {
      const eNow = Math.abs(xL) + Math.abs(xR);
      wearState = Math.min(1, wearState * wearLeak + eNow * 0.00018 * wearStrength);
      if ((i & (updateFreqInterval - 1)) === 0) {
        // 最大 -3.5% の周波数低下（構造的疲労・緩和、絶対に Nyquist 超過しない）
        const pitchMult = 1 - 0.035 * wearState;
        for (let m = 0; m < M; m++) {
          const md = modes[m]!;
          const f = clamp(md.baseFreqHz * pitchMult, 20, nyquist);
          const w = (2 * Math.PI * f) / sr;
          cosW[m] = Math.cos(w);
          sinW[m] = Math.sin(w);
        }
      }
    }

    let sumL = 0;
    let sumR = 0;
    const hasContact = cNow > 1e-5 && contactDampStrength > 1e-5;
    const wearExtraAlpha = wearStrength > 1e-6 ? wearState * 6.0 : 0;

    for (let m = 0; m < M; m++) {
      const md = modes[m]!;
      const cw = cosW[m]!;
      const sw = sinW[m]!;
      // 打点位置による空間モード結合（節で 0、腹で 1）
      const spatial = Math.sin(md.modeIndex * Math.PI * pos);
      const spatialCoupling = 0.25 + 0.75 * Math.abs(spatial);

      let r = baseR[m]!;
      if (hasContact || wearExtraAlpha > 0) {
        // 連続時間レート空間で非負減衰を加算 → 常に 0 < r < 1 で厳密受動安定
        const extraAlpha = (hasContact ? contactDampStrength * cNow * spatial * spatial : 0) + wearExtraAlpha;
        r = Math.exp(-(md.baseAlpha + extraAlpha) / sr);
      }

      const injL = xL * spatialCoupling;
      const injR = xR * spatialCoupling;

      const nReL = (md.reL * cw - md.imL * sw) * r + injL * md.phaseCos;
      const nImL = (md.reL * sw + md.imL * cw) * r + injL * md.phaseSin;
      md.reL = nReL;
      md.imL = nImL;

      const nReR = (md.reR * cw - md.imR * sw) * r + injR * md.phaseCos;
      const nImR = (md.reR * sw + md.imR * cw) * r + injR * md.phaseSin;
      md.reR = nReR;
      md.imR = nImR;

      sumL += nReL * md.ampL;
      sumR += nReR * md.ampR;
    }

    const g = dbToGain(opts.gainAt(i)) * norm;
    // 微量ドライ接触（5%）を加えてアタックの輪郭を保ち、基本は共鳴体出力
    out.left[i] = (sumL + xL * 0.05) * g;
    out.right[i] = (sumR + xR * 0.05) * g;
  }

  return out;
}
