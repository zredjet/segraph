// ゲーム動作（.glb / .gltf 2.0 および *.motion.json）のゼロ依存純 TS パーサ＆運動量抽出（Wave 26 柱 5）。
// 親ノード階層合成（ワールド空間 TRS）、STEP/LINEAR/CUBICSPLINE、byteStride、正規化整数、最短弧 SLERP、
// 角度アンラップ、接触候補検出、および Audio Sheet 動作対応診断を提供する。

import { clamp, type StereoBuffer } from "./buffer";
import { sha256Bytes, sha256Text } from "../graph/hash";
import type { CompiledMotion, MotionKeyframe, MotionTrackData, ParsedMotionData } from "../graph/types";

/** ゼロ依存・ES2023 純粋 TS の厳格 UTF-8 デコーダ（不正バイト列・冗長符号・サロゲートを拒否）。 */
function decodeUtf8Strict(bytes: Uint8Array): string | null {
  const parts: string[] = [];
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      parts.push(String.fromCharCode(b0));
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i >= n) return null;
      const b1 = bytes[i++]!;
      if ((b1 & 0xc0) !== 0x80) return null;
      parts.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)));
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 1 >= n) return null;
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      if (b0 === 0xe0 && b1 < 0xa0) return null; // overlong
      if (b0 === 0xed && b1 >= 0xa0) return null; // UTF-16 surrogate
      parts.push(String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)));
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 2 >= n) return null;
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
      if (b0 === 0xf0 && b1 < 0x90) return null; // overlong
      if (b0 === 0xf4 && b1 >= 0x90) return null; // > U+10FFFF
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      parts.push(String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)));
    } else {
      return null;
    }
  }
  return parts.join("");
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finiteOr(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** ゼロ依存・ES2023 純粋 TS の UTF-8 エンコーダ（Node / Web Worker 共通）。 */
function encodeUtf8(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const lo = str.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i++;
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  return Uint8Array.from(out);
}

export const MAX_GLB_BYTES = 16 * 1024 * 1024;
export const MAX_MOTION_TRACKS = 256;
export const MAX_MOTION_KEYFRAMES = 65536;

export type MotionChannelKind =
  | "speed"
  | "accel"
  | "jerk"
  | "angularSpeed"
  | "contact"
  | "yaw"
  | "pitch"
  | "posX"
  | "posY"
  | "posZ";

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];
type Mat4 = Float64Array; // column-major 4x4

function mat4Identity(): Mat4 {
  const m = new Float64Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
}

function mat4FromTrs(t: Vec3, q: Quat, s: Vec3): Mat4 {
  const [x, y, z, w] = normalizeQuat(q);
  const x2 = x + x; const y2 = y + y; const z2 = z + z;
  const xx = x * x2; const xy = x * y2; const xz = x * z2;
  const yy = y * y2; const yz = y * z2; const zz = z * z2;
  const wx = w * x2; const wy = w * y2; const wz = w * z2;
  const [sx, sy, sz] = s;
  const m = new Float64Array(16);
  m[0] = (1 - (yy + zz)) * sx;
  m[1] = (xy + wz) * sx;
  m[2] = (xz - wy) * sx;
  m[3] = 0;
  m[4] = (xy - wz) * sy;
  m[5] = (1 - (xx + zz)) * sy;
  m[6] = (yz + wx) * sy;
  m[7] = 0;
  m[8] = (xz + wy) * sz;
  m[9] = (yz - wx) * sz;
  m[10] = (1 - (xx + yy)) * sz;
  m[11] = 0;
  m[12] = t[0];
  m[13] = t[1];
  m[14] = t[2];
  m[15] = 1;
  return m;
}

function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]!;
    const b1 = b[c * 4 + 1]!;
    const b2 = b[c * 4 + 2]!;
    const b3 = b[c * 4 + 3]!;
    out[c * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[c * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[c * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[c * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
  return out;
}

function mat4ToQuat(m: Mat4): Quat {
  const sx = Math.hypot(m[0]!, m[1]!, m[2]!) || 1;
  const sy = Math.hypot(m[4]!, m[5]!, m[6]!) || 1;
  const sz = Math.hypot(m[8]!, m[9]!, m[10]!) || 1;
  const r00 = m[0]! / sx; const r01 = m[4]! / sy; const r02 = m[8]! / sz;
  const r10 = m[1]! / sx; const r11 = m[5]! / sy; const r12 = m[9]! / sz;
  const r20 = m[2]! / sx; const r21 = m[6]! / sy; const r22 = m[10]! / sz;
  const trace = r00 + r11 + r22;
  let x = 0; let y = 0; let z = 0; let w = 1;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    w = 0.25 / s;
    x = (r21 - r12) * s;
    y = (r02 - r20) * s;
    z = (r10 - r01) * s;
  } else if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(Math.max(1e-12, 1 + r00 - r11 - r22));
    w = (r21 - r12) / s;
    x = 0.25 * s;
    y = (r01 + r10) / s;
    z = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = 2 * Math.sqrt(Math.max(1e-12, 1 + r11 - r00 - r22));
    w = (r02 - r20) / s;
    x = (r01 + r10) / s;
    y = 0.25 * s;
    z = (r12 + r21) / s;
  } else {
    const s = 2 * Math.sqrt(Math.max(1e-12, 1 + r22 - r00 - r11));
    w = (r10 - r01) / s;
    x = (r02 + r20) / s;
    y = (r12 + r21) / s;
    z = 0.25 * s;
  }
  return normalizeQuat([x, y, z, w]);
}

function normalizeQuat(q: readonly [number, number, number, number]): Quat {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!Number.isFinite(len) || len < 1e-12) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

/** 最短弧（半球補正付き）球面線形補間 SLERP。 */
export function slerpQuat(a: readonly [number, number, number, number], b: readonly [number, number, number, number], t: number): Quat {
  const qa = normalizeQuat(a);
  let qb = normalizeQuat(b);
  let dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  if (dot < 0) {
    dot = -dot;
    qb = [-qb[0], -qb[1], -qb[2], -qb[3]];
  }
  dot = clamp(dot, -1, 1);
  if (dot > 0.9995) {
    return normalizeQuat([
      qa[0] + (qb[0] - qa[0]) * t,
      qa[1] + (qb[1] - qa[1]) * t,
      qa[2] + (qb[2] - qa[2]) * t,
      qa[3] + (qb[3] - qa[3]) * t,
    ]);
  }
  const theta0 = Math.acos(dot);
  const sin0 = Math.sin(theta0);
  const s0 = Math.sin((1 - t) * theta0) / sin0;
  const s1 = Math.sin(t * theta0) / sin0;
  return normalizeQuat([
    qa[0] * s0 + qb[0] * s1,
    qa[1] * s0 + qb[1] * s1,
    qa[2] * s0 + qb[2] * s1,
    qa[3] * s0 + qb[3] * s1,
  ]);
}

function quatAngleRad(a: Quat, b: Quat): number {
  const dot = clamp(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]), 0, 1);
  return 2 * Math.acos(dot);
}

/** クォータニオン（Y-up glTF 規約）から yaw / pitch（度）を算出する。 */
function quatToYawPitchDeg(q: Quat): readonly [number, number] {
  const [x, y, z, w] = q;
  // forward = q * (0, 0, -1)
  const fx = -2 * (x * z + w * y);
  const fy = -2 * (y * z - w * x);
  const fz = -(1 - 2 * (x * x + y * y));
  const yaw = Math.atan2(fx, -fz) * (180 / Math.PI);
  const pitch = Math.asin(clamp(fy, -1, 1)) * (180 / Math.PI);
  return [yaw, pitch];
}

/** コンパクト JSON モーションファイル（*.motion.json）を厳格検証・パースする。 */
export function parseMotionJson(
  text: string,
  sourceName = "motion.json",
): { readonly ok: true; readonly data: ParsedMotionData } | { readonly ok: false; readonly error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: `${sourceName}: JSON 構文が不正です。` };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: `${sourceName}: ルートは JSON オブジェクトである必要があります。` };
  }
  const obj = raw as Record<string, unknown>;
  const tracksObj = obj.tracks;
  if (typeof tracksObj !== "object" || tracksObj === null || Array.isArray(tracksObj)) {
    return { ok: false, error: `${sourceName}: "tracks" オブジェクトがありません。` };
  }
  const entries = Object.entries(tracksObj as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MAX_MOTION_TRACKS) {
    return { ok: false, error: `${sourceName}: tracks 数は 1〜${MAX_MOTION_TRACKS} 個にしてください。` };
  }

  const tracks: Record<string, MotionTrackData> = {};
  for (const [name, tVal] of entries) {
    if (typeof tVal !== "object" || tVal === null || Array.isArray(tVal)) {
      return { ok: false, error: `${sourceName}: track "${name}" がオブジェクトではありません。` };
    }
    const tObj = tVal as Record<string, unknown>;
    const interpRaw = tObj.interpolation ?? "LINEAR";
    if (interpRaw !== "STEP" && interpRaw !== "LINEAR" && interpRaw !== "CUBICSPLINE") {
      return { ok: false, error: `${sourceName}: track "${name}" の interpolation "${String(interpRaw)}" が未対応です。` };
    }
    const keysRaw = tObj.keys;
    if (!Array.isArray(keysRaw) || keysRaw.length === 0 || keysRaw.length > MAX_MOTION_KEYFRAMES) {
      return { ok: false, error: `${sourceName}: track "${name}" の keys は 1〜${MAX_MOTION_KEYFRAMES} 件必要です。` };
    }
    const keys: MotionKeyframe[] = [];
    for (let i = 0; i < keysRaw.length; i++) {
      const k = keysRaw[i];
      if (!Array.isArray(k) || (k.length !== 4 && k.length !== 8)) {
        return { ok: false, error: `${sourceName}: track "${name}" keys[${i}] は [time,x,y,z] または [time,x,y,z,qx,qy,qz,qw] 形式です。` };
      }
      if (!k.every((v) => typeof v === "number" && Number.isFinite(v))) {
        return { ok: false, error: `${sourceName}: track "${name}" keys[${i}] に非有限値が含まれています。` };
      }
      const timeSec = k[0] as number;
      if (timeSec < 0 || (i > 0 && timeSec < keys[i - 1]!.timeSec)) {
        return { ok: false, error: `${sourceName}: track "${name}" keys[${i}] の時刻が負または降順です。` };
      }
      keys.push({
        timeSec,
        pos: [k[1] as number, k[2] as number, k[3] as number],
        ...(k.length === 8
          ? { rot: normalizeQuat([k[4] as number, k[5] as number, k[6] as number, k[7] as number]) }
          : {}),
      });
    }
    tracks[name] = {
      name,
      durationSec: keys[keys.length - 1]!.timeSec,
      interpolation: interpRaw,
      keys,
    };
  }

  const trackNames = Object.keys(tracks).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    ok: true,
    data: {
      source: sourceName,
      sha256: sha256Text(text),
      tracks,
      defaultTrack: trackNames[0]!,
    },
  };
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: unknown;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

const GLTF_TYPE_COMPONENTS: Readonly<Record<string, number>> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
};

function readGltfAccessor(
  accRaw: unknown,
  bufferViews: readonly unknown[],
  buffers: readonly Uint8Array[],
  label: string,
): { readonly ok: true; readonly values: Float64Array; readonly comps: number } | { readonly ok: false; readonly error: string } {
  if (!isPlainRecord(accRaw)) {
    return { ok: false, error: `${label}: accessor がオブジェクトではありません。` };
  }
  const acc = accRaw as unknown as GltfAccessor;
  if (acc.sparse !== undefined) {
    return { ok: false, error: `${label}: glTF sparse accessor は未対応です。密な accessor として書き出してください。` };
  }
  const comps = typeof acc.type === "string" ? GLTF_TYPE_COMPONENTS[acc.type] : undefined;
  if (!comps) {
    return { ok: false, error: `${label}: 未対応の accessor type "${String(acc.type)}" です。` };
  }
  if (!Number.isInteger(acc.count) || acc.count <= 0 || acc.count > MAX_MOTION_KEYFRAMES * 3) {
    return { ok: false, error: `${label}: accessor count (${String(acc.count)}) が範囲外です。` };
  }
  if (acc.bufferView === undefined || !Number.isInteger(acc.bufferView) || acc.bufferView < 0 || acc.bufferView >= bufferViews.length) {
    return { ok: false, error: `${label}: accessor の bufferView が欠落または範囲外です。` };
  }
  const bvRaw = bufferViews[acc.bufferView];
  if (!isPlainRecord(bvRaw)) {
    return { ok: false, error: `${label}: bufferView がオブジェクトではありません。` };
  }
  const bv = bvRaw as unknown as GltfBufferView;
  if (!Number.isInteger(bv.buffer) || bv.buffer < 0 || bv.buffer >= buffers.length) {
    return { ok: false, error: `${label}: bufferView.buffer が範囲外です。` };
  }
  const bin = buffers[bv.buffer]!;
  const compSize =
    acc.componentType === 5126 ? 4
      : acc.componentType === 5122 || acc.componentType === 5123 ? 2
        : acc.componentType === 5120 || acc.componentType === 5121 ? 1
          : 0;
  if (compSize === 0) {
    return { ok: false, error: `${label}: 未対応の componentType (${String(acc.componentType)}) です。` };
  }
  const bvOff = bv.byteOffset ?? 0;
  const accOff = acc.byteOffset ?? 0;
  if (
    !Number.isInteger(bvOff) || !Number.isInteger(accOff) || !Number.isInteger(bv.byteLength) ||
    bvOff < 0 || accOff < 0 || bv.byteLength < 0 || bvOff + bv.byteLength > bin.byteLength
  ) {
    return { ok: false, error: `${label}: bufferView のバイト境界が不正またはバッファ長を超えています。` };
  }
  const elemBytes = compSize * comps;
  const stride = bv.byteStride ?? elemBytes;
  if (!Number.isInteger(stride) || stride < elemBytes || stride > 4096) {
    return { ok: false, error: `${label}: byteStride (${String(stride)}) が不正または要素サイズ (${elemBytes}) 未満です。` };
  }
  const lastByte = accOff + (acc.count - 1) * stride + elemBytes;
  if (lastByte > bv.byteLength) {
    return { ok: false, error: `${label}: accessor が bufferView 境界を超えています。` };
  }

  const dv = new DataView(bin.buffer, bin.byteOffset + bvOff, bv.byteLength);
  const out = new Float64Array(acc.count * comps);
  const norm = acc.normalized === true;

  for (let i = 0; i < acc.count; i++) {
    const base = accOff + i * stride;
    for (let c = 0; c < comps; c++) {
      const off = base + c * compSize;
      let v = 0;
      if (acc.componentType === 5126) {
        v = dv.getFloat32(off, true);
      } else if (acc.componentType === 5122) {
        const s = dv.getInt16(off, true);
        v = norm ? Math.max(s / 32767, -1) : s;
      } else if (acc.componentType === 5123) {
        const u = dv.getUint16(off, true);
        v = norm ? u / 65535 : u;
      } else if (acc.componentType === 5120) {
        const s = dv.getInt8(off);
        v = norm ? Math.max(s / 127, -1) : s;
      } else {
        const u = dv.getUint8(off);
        v = norm ? u / 255 : u;
      }
      if (!Number.isFinite(v)) {
        return { ok: false, error: `${label}: accessor[${i}] に非有限値（NaN/Infinity）が含まれています。` };
      }
      out[i * comps + c] = v;
    }
  }
  return { ok: true, values: out, comps };
}

interface RawSamplerTrack {
  readonly times: Float64Array;
  readonly values: Float64Array;
  readonly comps: number;
  readonly interpolation: "STEP" | "LINEAR" | "CUBICSPLINE";
}

function evalSamplerVec(s: RawSamplerTrack, timeSec: number): number[] {
  const count = s.times.length;
  const c = s.comps;
  if (count === 0) return new Array<number>(c).fill(0);
  const valueAtKey = (k: number): number[] => {
    const base = s.interpolation === "CUBICSPLINE" ? (k * 3 + 1) * c : k * c;
    const out: number[] = [];
    for (let j = 0; j < c; j++) out.push(s.values[base + j]!);
    return out;
  };
  if (count === 1 || timeSec <= s.times[0]!) return valueAtKey(0);
  if (timeSec >= s.times[count - 1]!) return valueAtKey(count - 1);

  // 二分探索で区間 [k0, k0+1] を取得
  let lo = 0;
  let hi = count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s.times[mid]! <= timeSec) lo = mid;
    else hi = mid;
  }
  const t0 = s.times[lo]!;
  const t1 = s.times[hi]!;
  const dt = t1 - t0;
  if (dt <= 1e-12 || s.interpolation === "STEP") return valueAtKey(lo);
  const u = clamp((timeSec - t0) / dt, 0, 1);

  if (s.interpolation === "LINEAR") {
    const v0 = valueAtKey(lo);
    const v1 = valueAtKey(hi);
    if (c === 4) {
      return [...slerpQuat([v0[0]!, v0[1]!, v0[2]!, v0[3]!], [v1[0]!, v1[1]!, v1[2]!, v1[3]!], u)];
    }
    return v0.map((a, j) => a + (v1[j]! - a) * u);
  }

  // CUBICSPLINE（glTF 2.0 仕様 §C.1）
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  const out: number[] = [];
  for (let j = 0; j < c; j++) {
    const vk = s.values[(lo * 3 + 1) * c + j]!;
    const bk = s.values[(lo * 3 + 2) * c + j]!;
    const ak1 = s.values[(hi * 3 + 0) * c + j]!;
    const vk1 = s.values[(hi * 3 + 1) * c + j]!;
    out.push(h00 * vk + h10 * dt * bk + h01 * vk1 + h11 * dt * ak1);
  }
  if (c === 4) {
    return [...normalizeQuat([out[0]!, out[1]!, out[2]!, out[3]!])];
  }
  return out;
}

/**
 * glTF 2.0 JSON と解決済みバイナリバッファ群からモーション軌跡を抽出する。
 * 親ノード階層を辿ってワールド空間 TRS を合成するため、親ボーンに追従する静的 weapon_tip 等も正しく動く。
 */
export function parseGltfJsonWithBuffers(
  gltfJson: unknown,
  buffers: readonly Uint8Array[],
  sourceName: string,
  combinedSha256: string,
  options: { readonly space?: "world" | "local"; readonly animation?: string } = {},
): { readonly ok: true; readonly data: ParsedMotionData } | { readonly ok: false; readonly error: string } {
  if (typeof gltfJson !== "object" || gltfJson === null || Array.isArray(gltfJson)) {
    return { ok: false, error: `${sourceName}: glTF JSON ルートがオブジェクトではありません。` };
  }
  const doc = gltfJson as Record<string, unknown>;
  const nodesRaw = Array.isArray(doc.nodes) ? doc.nodes : [];
  const animsRaw = Array.isArray(doc.animations) ? doc.animations : [];
  const bvsRaw = Array.isArray(doc.bufferViews) ? doc.bufferViews : [];
  const accsRaw = Array.isArray(doc.accessors) ? doc.accessors : [];

  if (nodesRaw.length === 0 || animsRaw.length === 0) {
    return { ok: false, error: `${sourceName}: glTF に nodes または animations が含まれていません。` };
  }
  for (let i = 0; i < nodesRaw.length; i++) {
    if (!isPlainRecord(nodesRaw[i])) {
      return { ok: false, error: `${sourceName}: nodes[${i}] がオブジェクトではありません。` };
    }
  }
  for (let i = 0; i < animsRaw.length; i++) {
    if (!isPlainRecord(animsRaw[i])) {
      return { ok: false, error: `${sourceName}: animations[${i}] がオブジェクトではありません。` };
    }
  }
  const nodes = nodesRaw as Record<string, unknown>[];
  const anims = animsRaw as Record<string, unknown>[];

  // 親子関係マップ構築（重複親・循環階層を厳格拒否）
  const parentOf = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    const ch = nodes[i]!.children;
    if (Array.isArray(ch)) {
      for (const cid of ch) {
        if (typeof cid !== "number" || !Number.isInteger(cid) || cid < 0 || cid >= nodes.length) {
          return { ok: false, error: `${sourceName}: nodes[${i}].children の参照 "${String(cid)}" が範囲外です。` };
        }
        if (parentOf[cid] !== -1) {
          return { ok: false, error: `${sourceName}: ノード ${cid} に複数の親が設定されています。` };
        }
        parentOf[cid] = i;
      }
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    let cur = i;
    const seen = new Set<number>();
    while (cur >= 0) {
      if (seen.has(cur)) {
        return { ok: false, error: `${sourceName}: ノード階層に循環参照が含まれています（node ${cur}）。` };
      }
      seen.add(cur);
      cur = parentOf[cur]!;
    }
  }

  // 対象アニメーションの選択（name 指定または先頭）
  let anim = anims[0]!;
  if (options.animation) {
    const found = anims.find((a) => a.name === options.animation);
    if (!found) {
      return { ok: false, error: `${sourceName}: アニメーション "${options.animation}" が見つかりません。` };
    }
    anim = found;
  }

  const channelsRaw = Array.isArray(anim.channels) ? anim.channels : [];
  const samplersRaw = Array.isArray(anim.samplers) ? anim.samplers : [];

  // ノード別 T / R / S サンプラー収集と厳密 float64 タイムスタンプ集合の構築
  const nodeT = new Map<number, RawSamplerTrack>();
  const nodeR = new Map<number, RawSamplerTrack>();
  const nodeS = new Map<number, RawSamplerTrack>();
  const allTimeSet = new Set<number>();
  let maxAnimTime = 0;
  const MAX_EVAL_TIMES = 4096;
  const MAX_TOTAL_CELLS = 262_144;

  for (let ci = 0; ci < channelsRaw.length; ci++) {
    const ch = channelsRaw[ci];
    if (!isPlainRecord(ch)) {
      return { ok: false, error: `${sourceName}: channel[${ci}] がオブジェクトではありません。` };
    }
    const target = isPlainRecord(ch.target) ? ch.target : undefined;
    const samplerIdx = ch.sampler;
    if (!target || typeof target.path !== "string") continue;
    if (target.node === undefined) continue;
    if (!Number.isInteger(target.node) || !Number.isInteger(samplerIdx)) {
      return { ok: false, error: `${sourceName}: channel[${ci}] の node または sampler インデックスが整数ではありません。` };
    }
    const nodeIdx = target.node as number;
    const sIdx = samplerIdx as number;
    if (nodeIdx < 0 || nodeIdx >= nodes.length || sIdx < 0 || sIdx >= samplersRaw.length) {
      return { ok: false, error: `${sourceName}: channel[${ci}] の node/sampler インデックスが範囲外です。` };
    }
    if (target.path !== "translation" && target.path !== "rotation" && target.path !== "scale") continue;

    const smp = samplersRaw[sIdx];
    if (!isPlainRecord(smp)) {
      return { ok: false, error: `${sourceName}: sampler[${sIdx}] がオブジェクトではありません。` };
    }
    const inIdx = smp.input;
    const outIdx = smp.output;
    if (
      !Number.isInteger(inIdx) || !Number.isInteger(outIdx) ||
      (inIdx as number) < 0 || (inIdx as number) >= accsRaw.length ||
      (outIdx as number) < 0 || (outIdx as number) >= accsRaw.length
    ) {
      return { ok: false, error: `${sourceName}: channel[${ci}] の sampler accessor インデックスが不正です。` };
    }
    const interpRaw = smp.interpolation ?? "LINEAR";
    if (interpRaw !== "STEP" && interpRaw !== "LINEAR" && interpRaw !== "CUBICSPLINE") {
      return { ok: false, error: `${sourceName}: channel[${ci}] の interpolation "${String(interpRaw)}" は未対応です。` };
    }

    const inRes = readGltfAccessor(accsRaw[inIdx as number], bvsRaw, buffers, `${sourceName}.input[${inIdx}]`);
    if (!inRes.ok) return inRes;
    if (inRes.comps !== 1) {
      return { ok: false, error: `${sourceName}: channel[${ci}] の input accessor は SCALAR である必要があります。` };
    }
    const outRes = readGltfAccessor(accsRaw[outIdx as number], bvsRaw, buffers, `${sourceName}.output[${outIdx}]`);
    if (!outRes.ok) return outRes;
    const expectedComps = target.path === "rotation" ? 4 : 3;
    if (outRes.comps !== expectedComps) {
      return { ok: false, error: `${sourceName}: channel[${ci}] (${target.path}) の output は ${expectedComps === 4 ? "VEC4" : "VEC3"} である必要があります。` };
    }

    const keyCount = inRes.values.length;
    const expectedOutCount = interpRaw === "CUBICSPLINE" ? keyCount * 3 : keyCount;
    if (outRes.values.length !== expectedOutCount * outRes.comps) {
      return { ok: false, error: `${sourceName}: channel[${ci}] の output キー数が interpolation(${interpRaw}) と一致しません。` };
    }

    for (let k = 0; k < keyCount; k++) {
      const tk = inRes.values[k]!;
      if (tk < 0 || (k > 0 && tk < inRes.values[k - 1]!)) {
        return { ok: false, error: `${sourceName}: channel[${ci}] の時刻配列が昇順ではありません。` };
      }
      allTimeSet.add(tk);
      if (allTimeSet.size > MAX_EVAL_TIMES) {
        return { ok: false, error: `${sourceName}: アニメーションのユニーク時刻数が上限 (${MAX_EVAL_TIMES}) を超えています。` };
      }
      if (tk > maxAnimTime) maxAnimTime = tk;
    }

    const rawTrack: RawSamplerTrack = {
      times: inRes.values,
      values: outRes.values,
      comps: outRes.comps,
      interpolation: interpRaw,
    };
    if (target.path === "translation") nodeT.set(nodeIdx, rawTrack);
    else if (target.path === "rotation") nodeR.set(nodeIdx, rawTrack);
    else if (target.path === "scale") nodeS.set(nodeIdx, rawTrack);
  }

  if (allTimeSet.size === 0) {
    return { ok: false, error: `${sourceName}: 有効な translation / rotation / scale アニメーションチャンネルがありません。` };
  }

  const maxTrackCount = Math.min(nodes.length, MAX_MOTION_TRACKS);
  const exactKeyTimes = [...allTimeSet].sort((a, b) => a - b);
  const perTrackBudget = Math.max(exactKeyTimes.length, Math.min(MAX_EVAL_TIMES, Math.floor(MAX_TOTAL_CELLS / Math.max(1, maxTrackCount))));
  if (exactKeyTimes.length * maxTrackCount > MAX_TOTAL_CELLS) {
    return {
      ok: false,
      error: `${sourceName}: トラック数 (${maxTrackCount}) × キー時刻数 (${exactKeyTimes.length}) が評価上限 (${MAX_TOTAL_CELLS}) を超えています。`,
    };
  }

  // ワールド空間合成のため、元キー時刻（厳密 float64）＋等間隔リサンプリング（予算上限内で最大 60fps）を構築
  const sampleTimesSet = new Set<number>(exactKeyTimes);
  const extraBudget = Math.max(0, perTrackBudget - exactKeyTimes.length);
  const denseSteps = Math.min(2048, extraBudget + 2, Math.max(2, Math.ceil(maxAnimTime * 60) + 1));
  for (let i = 0; i < denseSteps; i++) {
    if (sampleTimesSet.size >= perTrackBudget) break;
    const t = denseSteps <= 1 ? 0 : (i / (denseSteps - 1)) * maxAnimTime;
    sampleTimesSet.add(t);
  }
  const denseSampleTimes = [...sampleTimesSet].sort((a, b) => a - b);

  const evalLocalMat = (nodeIdx: number, tSec: number): Mat4 => {
    const n = nodes[nodeIdx]!;
    const hasAnim = nodeT.has(nodeIdx) || nodeR.has(nodeIdx) || nodeS.has(nodeIdx);
    if (!hasAnim && Array.isArray(n.matrix) && n.matrix.length === 16) {
      const m = new Float64Array(16);
      for (let i = 0; i < 16; i++) m[i] = finiteOr(n.matrix[i], i % 5 === 0 ? 1 : 0);
      return m;
    }
    const baseT: Vec3 = Array.isArray(n.translation) && n.translation.length === 3
      ? [finiteOr(n.translation[0], 0), finiteOr(n.translation[1], 0), finiteOr(n.translation[2], 0)]
      : [0, 0, 0];
    // w=0（180°回転）や scale=0 を破壊しないよう finiteOr を使用
    const baseR: Quat = Array.isArray(n.rotation) && n.rotation.length === 4
      ? normalizeQuat([finiteOr(n.rotation[0], 0), finiteOr(n.rotation[1], 0), finiteOr(n.rotation[2], 0), finiteOr(n.rotation[3], 1)])
      : [0, 0, 0, 1];
    const baseS: Vec3 = Array.isArray(n.scale) && n.scale.length === 3
      ? [finiteOr(n.scale[0], 1), finiteOr(n.scale[1], 1), finiteOr(n.scale[2], 1)]
      : [1, 1, 1];

    const tVal = nodeT.has(nodeIdx) ? (evalSamplerVec(nodeT.get(nodeIdx)!, tSec) as Vec3) : baseT;
    const rVal = nodeR.has(nodeIdx) ? (evalSamplerVec(nodeR.get(nodeIdx)!, tSec) as Quat) : baseR;
    const sVal = nodeS.has(nodeIdx) ? (evalSamplerVec(nodeS.get(nodeIdx)!, tSec) as Vec3) : baseS;
    return mat4FromTrs(tVal, rVal, sVal);
  };

  const space = options.space ?? "world";
  const getAncestorChain = (nodeIdx: number): number[] => {
    if (space === "local") return [nodeIdx];
    const chain: number[] = [];
    let cur = nodeIdx;
    while (cur >= 0) {
      chain.push(cur);
      cur = parentOf[cur]!;
    }
    return chain;
  };
  const evalNodePose = (chain: readonly number[], tSec: number): { pos: Vec3; rot: Quat } => {
    let world = mat4Identity();
    for (let i = chain.length - 1; i >= 0; i--) {
      world = mat4Multiply(world, evalLocalMat(chain[i]!, tSec));
    }
    return { pos: [world[12]!, world[13]!, world[14]!], rot: mat4ToQuat(world) };
  };

  const tracks: Record<string, MotionTrackData> = {};
  for (let ni = 0; ni < maxTrackCount; ni++) {
    const rawName = typeof nodes[ni]?.name === "string" && (nodes[ni]!.name as string).trim()
      ? (nodes[ni]!.name as string).trim()
      : `node_${ni}`;
    const name = Object.hasOwn(tracks, rawName) ? `${rawName}_${ni}` : rawName;
    const chain = getAncestorChain(ni);
    // 関連チャンネルがすべて STEP 補間なら厳密キー時刻のみ保持して STEP 階段挙動を壊さない
    let hasAnySampler = false;
    let allStep = true;
    for (const ci of chain) {
      for (const sm of [nodeT.get(ci), nodeR.get(ci), nodeS.get(ci)]) {
        if (sm) {
          hasAnySampler = true;
          if (sm.interpolation !== "STEP") allStep = false;
        }
      }
    }
    const isStepOnly = hasAnySampler && allStep;
    const timesToUse = isStepOnly ? exactKeyTimes : denseSampleTimes;
    const keys: MotionKeyframe[] = timesToUse.map((tSec) => {
      const pose = evalNodePose(chain, tSec);
      return { timeSec: tSec, pos: pose.pos, rot: pose.rot };
    });
    tracks[name] = {
      name,
      durationSec: maxAnimTime,
      interpolation: isStepOnly ? "STEP" : "LINEAR",
      keys,
    };
  }

  const names = Object.keys(tracks).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    ok: true,
    data: {
      source: sourceName,
      sha256: combinedSha256,
      tracks,
      defaultTrack: names[0]!,
    },
  };
}

/** バイナリ glTF 2.0 (`.glb`) をゼロ依存純 TS で安全に検証・パースする。 */
export function parseGlbBinary(
  bytes: Uint8Array,
  sourceName = "motion.glb",
  options: { readonly space?: "world" | "local"; readonly animation?: string } = {},
): { readonly ok: true; readonly data: ParsedMotionData } | { readonly ok: false; readonly error: string } {
  if (bytes.byteLength < 20) {
    return { ok: false, error: `${sourceName}: GLB ヘッダが短すぎます。` };
  }
  if (bytes.byteLength > MAX_GLB_BYTES) {
    return { ok: false, error: `${sourceName}: GLB ファイルサイズが上限（${MAX_GLB_BYTES} B）を超えています。` };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  const totalLen = dv.getUint32(8, true);
  if (magic !== 0x46546c67) {
    return { ok: false, error: `${sourceName}: 不正な GLB マジック（glTF ではありません）。` };
  }
  if (version !== 2) {
    return { ok: false, error: `${sourceName}: 未対応の glTF バージョン (${version}) です（v2 のみ対応）。` };
  }
  if (totalLen !== bytes.byteLength || totalLen < 20 || (totalLen & 3) !== 0) {
    return { ok: false, error: `${sourceName}: GLB ヘッダ長 (${totalLen}) がファイル長 (${bytes.byteLength}) または 4 バイト境界と一致しません。` };
  }

  let offset = 12;
  let jsonChunk: Uint8Array | null = null;
  let binChunk: Uint8Array | null = null;
  let chunkIndex = 0;

  while (offset + 8 <= totalLen) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    offset += 8;
    if ((chunkLen & 3) !== 0 || chunkLen > totalLen - offset) {
      return { ok: false, error: `${sourceName}: GLB チャンク長 (${chunkLen}) が不正またはファイル境界を超えています。` };
    }
    if (chunkIndex === 0 && chunkType !== 0x4e4f534a) {
      return { ok: false, error: `${sourceName}: GLB の先頭チャンクは JSON である必要があります。` };
    }
    const slice = bytes.subarray(offset, offset + chunkLen);
    if (chunkType === 0x4e4f534a && !jsonChunk) jsonChunk = slice; // "JSON"
    else if (chunkType === 0x004e4942 && !binChunk) binChunk = slice; // "BIN\0"
    offset += chunkLen;
    chunkIndex++;
  }
  if (offset !== totalLen) {
    return { ok: false, error: `${sourceName}: GLB 末尾に不正な余剰バイトがあります。` };
  }

  if (!jsonChunk) {
    return { ok: false, error: `${sourceName}: GLB に JSON チャンクがありません。` };
  }
  const jsonText = decodeUtf8Strict(jsonChunk);
  if (jsonText === null) {
    return { ok: false, error: `${sourceName}: GLB の JSON チャンクに不正な UTF-8 バイト列が含まれています。` };
  }
  let gltfJson: unknown;
  try {
    gltfJson = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: `${sourceName}: GLB の JSON チャンクが壊れています。` };
  }

  const buffers = binChunk ? [binChunk] : [];
  return parseGltfJsonWithBuffers(gltfJson, buffers, sourceName, sha256Bytes(bytes), options);
}

/** テスト・見本アセット生成用の軽量 glTF 2.0 バイナリ（.glb）ビルダー（完全決定的）。 */
export function buildMinimalGlb(spec: {
  readonly parentName: string;
  readonly childName: string;
  readonly childOffset: readonly [number, number, number];
  readonly times: readonly number[];
  readonly parentRotations: readonly (readonly [number, number, number, number])[];
  readonly parentTranslations?: readonly (readonly [number, number, number])[];
}): Uint8Array {
  const n = spec.times.length;
  const hasT = spec.parentTranslations !== undefined && spec.parentTranslations.length === n;
  const tBytes = n * 4;
  const rBytes = n * 16;
  const pBytes = hasT ? n * 12 : 0;
  const binRawLen = tBytes + rBytes + pBytes;
  const binPaddedLen = (binRawLen + 3) & ~3;
  const bin = new Uint8Array(binPaddedLen);
  const bdv = new DataView(bin.buffer);

  let minT = spec.times[0] ?? 0;
  let maxT = spec.times[n - 1] ?? 0;
  for (let i = 0; i < n; i++) {
    const tk = spec.times[i]!;
    if (tk < minT) minT = tk;
    if (tk > maxT) maxT = tk;
    bdv.setFloat32(i * 4, tk, true);
  }
  for (let i = 0; i < n; i++) {
    const q = normalizeQuat(spec.parentRotations[i]!);
    const off = tBytes + i * 16;
    bdv.setFloat32(off + 0, q[0], true);
    bdv.setFloat32(off + 4, q[1], true);
    bdv.setFloat32(off + 8, q[2], true);
    bdv.setFloat32(off + 12, q[3], true);
  }
  if (hasT) {
    for (let i = 0; i < n; i++) {
      const p = spec.parentTranslations![i]!;
      const off = tBytes + rBytes + i * 12;
      bdv.setFloat32(off + 0, p[0], true);
      bdv.setFloat32(off + 4, p[1], true);
      bdv.setFloat32(off + 8, p[2], true);
    }
  }

  const bufferViews: Record<string, number>[] = [
    { buffer: 0, byteOffset: 0, byteLength: tBytes },
    { buffer: 0, byteOffset: tBytes, byteLength: rBytes },
  ];
  const accessors: Record<string, unknown>[] = [
    { bufferView: 0, componentType: 5126, count: n, type: "SCALAR", min: [minT], max: [maxT] },
    { bufferView: 1, componentType: 5126, count: n, type: "VEC4" },
  ];
  const samplers: Record<string, unknown>[] = [{ input: 0, interpolation: "LINEAR", output: 1 }];
  const channels: Record<string, unknown>[] = [{ sampler: 0, target: { node: 0, path: "rotation" } }];

  if (hasT) {
    bufferViews.push({ buffer: 0, byteOffset: tBytes + rBytes, byteLength: pBytes });
    accessors.push({ bufferView: 2, componentType: 5126, count: n, type: "VEC3" });
    samplers.push({ input: 0, interpolation: "LINEAR", output: 2 });
    channels.push({ sampler: 1, target: { node: 0, path: "translation" } });
  }

  const gltf = {
    asset: { version: "2.0", generator: "segraph" },
    nodes: [
      { name: spec.parentName, children: [1] },
      { name: spec.childName, translation: [...spec.childOffset] },
    ],
    animations: [{ name: "action", samplers, channels }],
    buffers: [{ byteLength: binRawLen }],
    bufferViews,
    accessors,
  };

  const jsonBytesRaw = encodeUtf8(JSON.stringify(gltf));
  const jsonPaddedLen = (jsonBytesRaw.byteLength + 3) & ~3;
  const jsonBytes = new Uint8Array(jsonPaddedLen).fill(0x20); // space padding per glTF spec
  jsonBytes.set(jsonBytesRaw);

  const totalLen = 12 + 8 + jsonPaddedLen + 8 + binPaddedLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonPaddedLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const binHeaderOff = 20 + jsonPaddedLen;
  dv.setUint32(binHeaderOff, binPaddedLen, true);
  dv.setUint32(binHeaderOff + 4, 0x004e4942, true);
  out.set(bin, binHeaderOff + 8);
  return out;
}

/** スタンドアロン mod.motion 用 inlineKeys ("0:0, 0.15:1, 0.4:0.1") を解析・検証する。 */
export function parseInlineMotionKeys(
  raw: string,
): { readonly ok: true; readonly keys: readonly (readonly [number, number])[] } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, keys: [] };
  const tokens = trimmed.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length > 256) {
    return { ok: false, error: "inlineKeys は最大 256 キーまでです。" };
  }
  const keys: [number, number][] = [];
  for (let i = 0; i < tokens.length; i++) {
    const parts = tokens[i]!.split(":").map((s) => s.trim());
    if (parts.length !== 2) {
      return { ok: false, error: `inlineKeys[${i}] "${tokens[i]}" は "timeSec:value" 形式で書きます。` };
    }
    const t = Number(parts[0]);
    const v = Number(parts[1]);
    if (!Number.isFinite(t) || t < 0 || t > 30) {
      return { ok: false, error: `inlineKeys[${i}] の時刻 "${parts[0]}" が 0〜30 秒の範囲外です。` };
    }
    if (!Number.isFinite(v) || Math.abs(v) > 1e6) {
      return { ok: false, error: `inlineKeys[${i}] の値 "${parts[1]}" が不正です。` };
    }
    if (i > 0 && t < keys[i - 1]![0]) {
      return { ok: false, error: `inlineKeys[${i}] の時刻が昇順ではありません。` };
    }
    keys.push([t, v]);
  }
  return { ok: true, keys };
}

/** モーショントラックから指定チャンネルのサンプル精度配列（長さ numSamples）を算出する。 */
export function evaluateMotionTrackChannel(
  track: MotionTrackData,
  channel: MotionChannelKind,
  opts: {
    readonly numSamples: number;
    readonly sampleRate: number;
    readonly startSec: number;
    readonly timeScale: number;
    readonly wrap: "clamp" | "loop";
    readonly outputMode: "normalized" | "physical";
    readonly inMin?: number;
    readonly inMax?: number;
  },
): Float64Array {
  const N = opts.numSamples;
  const sr = opts.sampleRate;
  const out = new Float64Array(N);
  const keys = track.keys;
  if (keys.length === 0 || N === 0) return out;

  // 制御ブロック刻み（32 サンプルごと）で姿勢・位置・角度を評価してから微分＆線形補間（超高速＋滑らか）
  const step = 32;
  const M = Math.ceil(N / step) + 1;
  const dtStep = step / sr;
  const posX = new Float64Array(M);
  const posY = new Float64Array(M);
  const posZ = new Float64Array(M);
  const rots: Quat[] = new Array(M);
  const dur = Math.max(1e-6, track.durationSec);

  const tFirst = keys[0]!.timeSec;
  const tLast = keys[keys.length - 1]!.timeSec;
  const clipSpan = Math.max(0, tLast - tFirst);

  const samplePoseAtClipTime = (tClip: number): { pos: Vec3; rot: Quat } => {
    const t = clamp(tClip, tFirst, tLast);
    if (keys.length === 1 || t <= tFirst) {
      return { pos: [...keys[0]!.pos], rot: keys[0]!.rot ? [...keys[0]!.rot] : [0, 0, 0, 1] };
    }
    if (t >= tLast) {
      const last = keys[keys.length - 1]!;
      return { pos: [...last.pos], rot: last.rot ? [...last.rot] : [0, 0, 0, 1] };
    }
    let lo = 0;
    let hi = keys.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (keys[mid]!.timeSec <= t) lo = mid;
      else hi = mid;
    }
    const k0 = keys[lo]!;
    const k1 = keys[hi]!;
    const d = k1.timeSec - k0.timeSec;
    if (d <= 1e-12 || track.interpolation === "STEP") {
      return { pos: [...k0.pos], rot: k0.rot ? [...k0.rot] : [0, 0, 0, 1] };
    }
    const u = clamp((t - k0.timeSec) / d, 0, 1);
    const p: Vec3 = [
      k0.pos[0] + (k1.pos[0] - k0.pos[0]) * u,
      k0.pos[1] + (k1.pos[1] - k0.pos[1]) * u,
      k0.pos[2] + (k1.pos[2] - k0.pos[2]) * u,
    ];
    const q = k0.rot && k1.rot ? slerpQuat(k0.rot, k1.rot, u) : k0.rot ? [...k0.rot] as Quat : [0, 0, 0, 1] as Quat;
    return { pos: p, rot: q };
  };

  const toClipTime = (tAudio: number): number => {
    const tRaw = opts.startSec + tAudio * opts.timeScale;
    if (opts.wrap === "loop" && dur > 1e-6) {
      return ((tRaw % dur) + dur) % dur;
    }
    return clamp(tRaw, tFirst, tLast);
  };

  const clipTimes = new Float64Array(M);
  const wrappedSeam = new Uint8Array(M);
  for (let m = 0; m < M; m++) {
    const tClip = toClipTime((m * step) / sr);
    clipTimes[m] = tClip;
    if (m > 0 && opts.wrap === "loop" && tClip < clipTimes[m - 1]!) {
      wrappedSeam[m] = 1;
    }
    const pose = samplePoseAtClipTime(tClip);
    posX[m] = pose.pos[0];
    posY[m] = pose.pos[1];
    posZ[m] = pose.pos[2];
    rots[m] = pose.rot;
  }

  const rawBlock = new Float64Array(M);
  const vx = new Float64Array(M);
  const vy = new Float64Array(M);
  const vz = new Float64Array(M);
  const spd = new Float64Array(M);
  const acc = new Float64Array(M);
  const angSpd = new Float64Array(M);

  // ループ境界での非閉軌跡ワープによる偽スパイクを防ぐため、wrap="loop" 時はクリップ連続時間内で局所微分する
  const hClip = Math.min(Math.max(1e-5, dtStep * Math.abs(opts.timeScale)), Math.max(1e-5, clipSpan * 0.25));
  const evalClipVel = (tClip: number): { readonly vx: number; readonly vy: number; readonly vz: number; readonly ang: number } => {
    if (clipSpan <= 1e-9) return { vx: 0, vy: 0, vz: 0, ang: 0 };
    const t0 = Math.max(tFirst, tClip - hClip);
    const t1 = Math.min(tLast, tClip + hClip);
    const dClip = t1 - t0;
    if (dClip <= 1e-9) return { vx: 0, vy: 0, vz: 0, ang: 0 };
    const p0 = samplePoseAtClipTime(t0);
    const p1 = samplePoseAtClipTime(t1);
    const scale = opts.timeScale / dClip;
    return {
      vx: (p1.pos[0] - p0.pos[0]) * scale,
      vy: (p1.pos[1] - p0.pos[1]) * scale,
      vz: (p1.pos[2] - p0.pos[2]) * scale,
      ang: (quatAngleRad(p0.rot, p1.rot) * Math.abs(opts.timeScale)) / dClip,
    };
  };

  for (let m = 0; m < M; m++) {
    if (opts.wrap === "loop") {
      const v = evalClipVel(clipTimes[m]!);
      vx[m] = v.vx;
      vy[m] = v.vy;
      vz[m] = v.vz;
      spd[m] = Math.hypot(v.vx, v.vy, v.vz);
      angSpd[m] = v.ang;
    } else {
      const prev = Math.max(0, m - 1);
      const next = Math.min(M - 1, m + 1);
      const dt = Math.max(1e-6, (next - prev) * dtStep);
      vx[m] = (posX[next]! - posX[prev]!) / dt;
      vy[m] = (posY[next]! - posY[prev]!) / dt;
      vz[m] = (posZ[next]! - posZ[prev]!) / dt;
      spd[m] = Math.hypot(vx[m]!, vy[m]!, vz[m]!);
      angSpd[m] = quatAngleRad(rots[prev]!, rots[next]!) / dt;
    }
  }
  for (let m = 0; m < M; m++) {
    if (opts.wrap === "loop") {
      const tc = clipTimes[m]!;
      const t0 = Math.max(tFirst, tc - hClip);
      const t1 = Math.min(tLast, tc + hClip);
      const dClip = t1 - t0;
      if (dClip > 1e-9) {
        const v0 = evalClipVel(t0);
        const v1 = evalClipVel(t1);
        acc[m] = (Math.hypot(v1.vx - v0.vx, v1.vy - v0.vy, v1.vz - v0.vz) * Math.abs(opts.timeScale)) / dClip;
      }
    } else {
      const prev = Math.max(0, m - 1);
      const next = Math.min(M - 1, m + 1);
      const dt = Math.max(1e-6, (next - prev) * dtStep);
      acc[m] = Math.hypot(vx[next]! - vx[prev]!, vy[next]! - vy[prev]!, vz[next]! - vz[prev]!) / dt;
    }
  }

  if (channel === "speed") {
    rawBlock.set(spd);
  } else if (channel === "accel") {
    rawBlock.set(acc);
  } else if (channel === "jerk") {
    for (let m = 0; m < M; m++) {
      const prev = m > 0 && !wrappedSeam[m] ? m - 1 : m;
      const next = m + 1 < M && !wrappedSeam[m + 1] ? m + 1 : m;
      const dt = Math.max(1e-6, (next - prev) * dtStep);
      rawBlock[m] = next > prev ? Math.abs(acc[next]! - acc[prev]!) / dt : 0;
    }
  } else if (channel === "angularSpeed") {
    rawBlock.set(angSpd);
  } else if (channel === "contact") {
    // 急減速ピーク（速度低下＋高加速度）を検出し、32 サンプル制御レートでも落ちないよう >= 8ms パルス幅を保持
    let maxSpd = 0;
    for (let m = 0; m < M; m++) if (spd[m]! > maxSpd) maxSpd = spd[m]!;
    const holdBlocks = Math.max(12, Math.round((0.008 * sr) / step));
    const decel = new Float64Array(M);
    let maxDecel = 0;
    for (let m = 1; m < M; m++) {
      if (wrappedSeam[m]) continue; // ループ終端→始端の切替で偽接触を出さない
      const drop = Math.max(0, spd[m - 1]! - spd[m]!) / dtStep;
      decel[m] = drop;
      if (drop > maxDecel) maxDecel = drop;
    }
    if (maxSpd > 1e-6 && maxDecel > 1e-6) {
      const thresh = maxDecel * 0.42;
      for (let m = 1; m < M - 1; m++) {
        if (decel[m]! >= thresh && decel[m]! >= decel[m - 1]! && decel[m]! >= decel[m + 1]!) {
          const strength = clamp(decel[m]! / maxDecel, 0.2, 1.0);
          for (let h = 0; h < holdBlocks && m + h < M; h++) {
            const env = strength * (1 - h / holdBlocks);
            if (env > rawBlock[m + h]!) rawBlock[m + h] = env;
          }
        }
      }
    }
  } else if (channel === "yaw" || channel === "pitch") {
    // 角度アンラップにより ±180° 境界の急反転を防止
    let unwrapOffset = 0;
    let prevAngle = 0;
    for (let m = 0; m < M; m++) {
      const [yw, pt] = quatToYawPitchDeg(rots[m]!);
      const a = channel === "yaw" ? yw : pt;
      if (m > 0 && channel === "yaw") {
        const diff = a - prevAngle;
        if (diff > 180) unwrapOffset -= 360;
        else if (diff < -180) unwrapOffset += 360;
      }
      prevAngle = a;
      rawBlock[m] = a + unwrapOffset;
    }
  } else if (channel === "posX") {
    rawBlock.set(posX);
  } else if (channel === "posY") {
    rawBlock.set(posY);
  } else {
    rawBlock.set(posZ);
  }

  // normalized vs physical 変換
  if (opts.outputMode === "normalized" && channel !== "contact") {
    let lo = opts.inMin !== undefined && Number.isFinite(opts.inMin) ? opts.inMin : Number.POSITIVE_INFINITY;
    let hi = opts.inMax !== undefined && Number.isFinite(opts.inMax) ? opts.inMax : Number.NEGATIVE_INFINITY;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = Number.POSITIVE_INFINITY;
      hi = Number.NEGATIVE_INFINITY;
      for (let m = 0; m < M; m++) {
        if (rawBlock[m]! < lo) lo = rawBlock[m]!;
        if (rawBlock[m]! > hi) hi = rawBlock[m]!;
      }
    }
    const span = hi - lo;
    if (span > 1e-9) {
      for (let m = 0; m < M; m++) rawBlock[m] = clamp((rawBlock[m]! - lo) / span, 0, 1);
    } else {
      rawBlock.fill(0);
    }
  }

  // サンプル精度へ線形補間展開
  for (let i = 0; i < N; i++) {
    const b = i / step;
    const idx = b | 0;
    const frac = b - idx;
    const a = rawBlock[Math.min(M - 1, idx)]!;
    const c = rawBlock[Math.min(M - 1, idx + 1)]!;
    out[i] = a + (c - a) * frac;
  }
  return out;
}

export interface MotionAudioCorrespondence {
  readonly trackName: string;
  readonly motionPeakTimeMs: number;
  readonly audioPeakTimeMs: number;
  /** audioPeakTimeMs - motionPeakTimeMs（負＝音が先行、正＝音が後追い。自動整列は既定無効）。 */
  readonly motionPeakLagMs: number;
  readonly contactCandidateTimesMs: readonly number[];
  readonly unvoicedMotionWindows: readonly { readonly startMs: number; readonly endMs: number }[];
  readonly staticAudioWindows: readonly { readonly startMs: number; readonly endMs: number }[];
  readonly visible: readonly string[];
  readonly conveyBySound: readonly string[];
  /** Audio Sheet 描画用のダウンサンプル正規化速度カーブ（長さ 240）。 */
  readonly velocityCurve: readonly number[];
}

/** 動作軌跡とレンダ済み音声の対応関係を非強制で観測・診断する（Audio Sheet 動作レーン用）。 */
export function analyzeMotionAudioCorrespondence(
  compiledMotion: CompiledMotion,
  audioBuf: StereoBuffer,
  sampleRate: number,
): MotionAudioCorrespondence | null {
  const track = compiledMotion.data?.tracks[compiledMotion.track];
  if (!track) return null;
  const N = audioBuf.length;
  const spd = evaluateMotionTrackChannel(track, "speed", {
    numSamples: N,
    sampleRate,
    startSec: compiledMotion.startSec,
    timeScale: compiledMotion.timeScale,
    wrap: compiledMotion.wrap,
    outputMode: "normalized",
  });
  const contacts = evaluateMotionTrackChannel(track, "contact", {
    numSamples: N,
    sampleRate,
    startSec: compiledMotion.startSec,
    timeScale: compiledMotion.timeScale,
    wrap: compiledMotion.wrap,
    outputMode: "normalized",
  });

  // ピーク時刻検出
  let maxSpd = 0;
  let maxSpdIdx = 0;
  let maxAud = 0;
  let maxAudIdx = 0;
  for (let i = 0; i < N; i++) {
    if (spd[i]! > maxSpd) {
      maxSpd = spd[i]!;
      maxSpdIdx = i;
    }
    const a = Math.max(Math.abs(audioBuf.left[i]!), Math.abs(audioBuf.right[i]!));
    if (a > maxAud) {
      maxAud = a;
      maxAudIdx = i;
    }
  }
  const motionPeakTimeMs = Math.round(((maxSpdIdx / sampleRate) * 1000) * 10) / 10;
  const audioPeakTimeMs = Math.round(((maxAudIdx / sampleRate) * 1000) * 10) / 10;

  // 接触候補ピーク時刻
  const contactCandidateTimesMs: number[] = [];
  let inContact = false;
  for (let i = 0; i < N; i++) {
    if (!inContact && contacts[i]! > 0.35) {
      inContact = true;
      contactCandidateTimesMs.push(Math.round(((i / sampleRate) * 1000) * 10) / 10);
      if (contactCandidateTimesMs.length >= 16) break;
    } else if (inContact && contacts[i]! < 0.1) {
      inContact = false;
    }
  }

  // 20ms スライスで「動いているのに無音」「静止しているのに主張する音」を検出
  const sliceLen = Math.max(16, Math.round(sampleRate * 0.02));
  const sliceCount = Math.max(1, Math.floor(N / sliceLen));
  const unvoicedMotionWindows: { startMs: number; endMs: number }[] = [];
  const staticAudioWindows: { startMs: number; endMs: number }[] = [];
  let curUnv: { startMs: number; endMs: number } | null = null;
  let curSta: { startMs: number; endMs: number } | null = null;

  for (let s = 0; s < sliceCount; s++) {
    const i0 = s * sliceLen;
    const i1 = Math.min(N, i0 + sliceLen);
    let mAvg = 0;
    let aRms = 0;
    for (let i = i0; i < i1; i++) {
      mAvg += spd[i]!;
      const x = 0.5 * (audioBuf.left[i]! + audioBuf.right[i]!);
      aRms += x * x;
    }
    mAvg /= i1 - i0;
    const aNorm = maxAud > 1e-6 ? Math.sqrt(aRms / (i1 - i0)) / maxAud : 0;
    const ms0 = Math.round((i0 / sampleRate) * 1000);
    const ms1 = Math.round((i1 / sampleRate) * 1000);

    if (mAvg > 0.45 && aNorm < 0.06) {
      if (!curUnv) curUnv = { startMs: ms0, endMs: ms1 };
      else curUnv.endMs = ms1;
    } else if (curUnv) {
      if (curUnv.endMs - curUnv.startMs >= 40) unvoicedMotionWindows.push(curUnv);
      curUnv = null;
    }

    if (mAvg < 0.08 && aNorm > 0.35) {
      if (!curSta) curSta = { startMs: ms0, endMs: ms1 };
      else curSta.endMs = ms1;
    } else if (curSta) {
      if (curSta.endMs - curSta.startMs >= 40) staticAudioWindows.push(curSta);
      curSta = null;
    }
  }
  if (curUnv && curUnv.endMs - curUnv.startMs >= 40) unvoicedMotionWindows.push(curUnv);
  if (curSta && curSta.endMs - curSta.startMs >= 40) staticAudioWindows.push(curSta);

  const curveLen = 240;
  const velocityCurve: number[] = [];
  for (let c = 0; c < curveLen; c++) {
    const idx = Math.min(N - 1, Math.floor((c / (curveLen - 1)) * Math.max(0, N - 1)));
    velocityCurve.push(Math.round(spd[idx]! * 1000) / 1000);
  }

  return {
    trackName: compiledMotion.track,
    motionPeakTimeMs,
    audioPeakTimeMs,
    motionPeakLagMs: Math.round((audioPeakTimeMs - motionPeakTimeMs) * 10) / 10,
    contactCandidateTimesMs,
    unvoicedMotionWindows,
    staticAudioWindows,
    visible: compiledMotion.visible,
    conveyBySound: compiledMotion.conveyBySound,
    velocityCurve,
  };
}
