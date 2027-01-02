// 直交スロット合成「サウンドファミリー」・2D 判別マトリクス・変更影響分析・横断パラメータ表・共通部品抽出（純粋 TypeScript・外部依存ゼロ・Wave 25）。

import { classifyFailureAttribution, type FailureAttribution, type PartContractReport } from "../dsp/contract";
import { analyzeAudio, hasActiveNoteSequencer, type AudioStats } from "../dsp/analyze";
import { clamp, type StereoBuffer } from "../dsp/buffer";
import { renderGraph } from "../dsp/render";
import { evaluateAudioScore, type AudioQualityScore } from "../dsp/score";
import { computeAudioSignature, type AudioSignature } from "../dsp/suggest";
import { setGraphParamValue } from "../edit/ops";
import { validateText } from "../graph/compile";
import { parseJson } from "../graph/json";
import {
  flattenExternalPartsText,
  joinRelativePosix,
  parsePartContract,
  parsePartsSection,
  validateExternalPartPath,
} from "../graph/parts";
import { suggest } from "../graph/suggest";
import {
  IDENT_RE,
  type AcousticBandName,
  type AudioFileLoader,
  type Issue,
  type JsonObject,
  type JsonValue,
  type MotionFileLoader,
  type PartContractSpec,
  type PartFileLoader,
} from "../graph/types";

export interface FamilyAxisEntry {
  readonly id: string;
  readonly label: string;
  /** スロット差し替え時の参照先 *.se.json（ファミリーファイル基準の相対パス）。 */
  readonly from?: string;
  /** 参照元ファイル内の部品名。 */
  readonly part?: string;
  /** 任意でピン留めする SHA-256（省略時は自動算出）。 */
  readonly sha256?: string;
  /** このエントリ特有の音響契約上書き。 */
  readonly contract?: PartContractSpec;
  /** このエントリ選択時に原型 params へ適用する上書き値。 */
  readonly params?: Readonly<Record<string, number | boolean>>;
  /** このエントリ選択時の audio.duration 上書き（秒）。 */
  readonly duration?: number;
}

export interface FamilyAxisDef {
  readonly id: string;
  readonly label: string;
  /** 差し替える原型側の parts.<slot> 名（省略時は params 専用軸）。 */
  readonly slot?: string;
  readonly entries: readonly FamilyAxisEntry[];
}

export interface FamilyCellOverride {
  readonly params?: Readonly<Record<string, number | boolean>>;
  readonly duration?: number;
}

export interface SoundFamilySpec {
  readonly version: 1;
  readonly name: string;
  readonly description?: string;
  readonly archetype: string;
  readonly axes: readonly FamilyAxisDef[];
  readonly overrides: Readonly<Record<string, FamilyCellOverride>>;
  readonly discrimination: {
    readonly minAdjacentDistance: number;
    readonly rowAxis: string;
    readonly colAxis: string;
  };
}

export interface ParseFamilyResult {
  readonly spec?: SoundFamilySpec;
  readonly issues: Issue[];
}

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNum(v: JsonValue | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const FAMILY_TOP_KEYS = new Set(["version", "name", "description", "archetype", "axes", "overrides", "discrimination"]);
const AXIS_KEYS = new Set(["label", "slot", "entries"]);
const ENTRY_KEYS = new Set(["label", "from", "part", "sha256", "contract", "params", "audio"]);
const OVERRIDE_KEYS = new Set(["params", "audio"]);
const DISCRIMINATION_KEYS = new Set(["minAdjacentDistance", "rowAxis", "colAxis"]);

/** `*.family.json` を検証・解析する。 */
export function parseFamilySpec(text: string): ParseFamilyResult {
  const parsed = parseJson(text);
  const issues: Issue[] = [...parsed.issues];
  if (!isObject(parsed.value)) {
    if (issues.length === 0) {
      issues.push({
        severity: "error",
        code: "E_STRUCTURE",
        path: "",
        message: "ファミリー定義の最上位は JSON オブジェクトである必要があります。",
      });
    }
    return { issues };
  }

  const root = parsed.value;
  for (const k of Object.keys(root)) {
    if (!FAMILY_TOP_KEYS.has(k)) {
      const cand = suggest(k, FAMILY_TOP_KEYS);
      issues.push({
        severity: "error",
        code: "E_UNKNOWN_KEY",
        path: k,
        message: `ファミリー定義に未知のキー "${k}" があります。`,
        ...(cand ? { hint: `"${cand}" を使う。` } : {}),
      });
    }
  }

  if (root.version !== 1) {
    issues.push({
      severity: "error",
      code: "E_VERSION",
      path: "version",
      message: `未対応の version です（${JSON.stringify(root.version)}）。`,
      hint: '"version": 1 と書く。',
    });
  }

  const name = typeof root.name === "string" && root.name.trim().length > 0 ? root.name.trim() : "";
  if (!name) {
    issues.push({
      severity: "error",
      code: "E_STRUCTURE",
      path: "name",
      message: '"name"（ファミリー名）が必須です。',
    });
  }

  const description = typeof root.description === "string" ? root.description : undefined;
  const archetype = typeof root.archetype === "string" ? root.archetype.trim() : "";
  if (!archetype) {
    issues.push({
      severity: "error",
      code: "E_STRUCTURE",
      path: "archetype",
      message: '"archetype"（原型 *.se.json の相対パス）が必須です。',
    });
  } else {
    const pErr = validateExternalPartPath(archetype);
    if (pErr) {
      issues.push({ severity: "error", code: "E_PART_FILE", path: "archetype", message: pErr });
    }
  }

  const axes: FamilyAxisDef[] = [];
  if (!isObject(root.axes) || Object.keys(root.axes).length === 0) {
    issues.push({
      severity: "error",
      code: "E_STRUCTURE",
      path: "axes",
      message: '"axes" には 1 つ以上の直交軸を定義してください。',
    });
  } else {
    const usedSlots = new Set<string>();
    for (const [axisId, rawAxis] of Object.entries(root.axes)) {
      const aPath = `axes.${axisId}`;
      if (!IDENT_RE.test(axisId)) {
        issues.push({ severity: "error", code: "E_NAME", path: aPath, message: `軸名 "${axisId}" が命名規則に合いません。` });
      }
      if (!isObject(rawAxis)) {
        issues.push({ severity: "error", code: "E_STRUCTURE", path: aPath, message: `軸 "${axisId}" はオブジェクトで書きます。` });
        continue;
      }
      for (const k of Object.keys(rawAxis)) {
        if (!AXIS_KEYS.has(k)) {
          issues.push({ severity: "error", code: "E_UNKNOWN_KEY", path: `${aPath}.${k}`, message: `軸 "${axisId}" に未知のキー "${k}" があります。` });
        }
      }
      const label = typeof rawAxis.label === "string" && rawAxis.label.trim() ? rawAxis.label.trim() : axisId;
      let slot: string | undefined;
      if (rawAxis.slot !== undefined) {
        if (typeof rawAxis.slot !== "string" || !IDENT_RE.test(rawAxis.slot)) {
          issues.push({ severity: "error", code: "E_NAME", path: `${aPath}.slot`, message: `スロット名 "${String(rawAxis.slot)}" が不正です。` });
        } else if (usedSlots.has(rawAxis.slot)) {
          issues.push({ severity: "error", code: "E_STRUCTURE", path: `${aPath}.slot`, message: `スロット "${rawAxis.slot}" が複数軸で重複しています。` });
        } else {
          usedSlots.add(rawAxis.slot);
          slot = rawAxis.slot;
        }
      }

      const entries: FamilyAxisEntry[] = [];
      if (!isObject(rawAxis.entries) || Object.keys(rawAxis.entries).length === 0) {
        issues.push({ severity: "error", code: "E_STRUCTURE", path: `${aPath}.entries`, message: `軸 "${axisId}" に 1 件以上の entries を定義してください。` });
      } else {
        for (const [entryId, rawEntry] of Object.entries(rawAxis.entries)) {
          const ePath = `${aPath}.entries.${entryId}`;
          if (!IDENT_RE.test(entryId)) {
            issues.push({ severity: "error", code: "E_NAME", path: ePath, message: `エントリ名 "${entryId}" が命名規則に合いません。` });
          } else if (entryId.includes("__")) {
            issues.push({
              severity: "error",
              code: "E_NAME",
              path: ePath,
              message: `エントリ名 "${entryId}" に "__" は使えません（セル ID の軸区切りと衝突するため）。`,
            });
          }
          if (!isObject(rawEntry)) {
            issues.push({ severity: "error", code: "E_STRUCTURE", path: ePath, message: `エントリ "${entryId}" はオブジェクトで書きます。` });
            continue;
          }
          for (const k of Object.keys(rawEntry)) {
            if (!ENTRY_KEYS.has(k)) {
              issues.push({ severity: "error", code: "E_UNKNOWN_KEY", path: `${ePath}.${k}`, message: `エントリ "${entryId}" に未知のキー "${k}" があります。` });
            }
          }
          const eLabel = typeof rawEntry.label === "string" && rawEntry.label.trim() ? rawEntry.label.trim() : entryId;
          let from: string | undefined;
          let part: string | undefined;
          let sha256: string | undefined;
          if (slot !== undefined) {
            if (typeof rawEntry.from !== "string" || typeof rawEntry.part !== "string") {
              issues.push({
                severity: "error",
                code: "E_MISSING_PARAM",
                path: ePath,
                message: `スロット軸 "${axisId}" のエントリ "${entryId}" には "from" と "part" が必要です。`,
              });
            } else {
              const pErr = validateExternalPartPath(rawEntry.from);
              if (pErr) {
                issues.push({ severity: "error", code: "E_PART_FILE", path: `${ePath}.from`, message: pErr });
              } else {
                from = rawEntry.from;
                part = rawEntry.part;
              }
            }
          }
          if (rawEntry.sha256 !== undefined) {
            if (typeof rawEntry.sha256 !== "string") {
              issues.push({ severity: "error", code: "E_TYPE", path: `${ePath}.sha256`, message: '"sha256" は 8〜64 桁の 16 進文字列で書きます。' });
            } else if (!/^[0-9a-fA-F]{8,64}$/.test(rawEntry.sha256.trim())) {
              issues.push({ severity: "error", code: "E_PART_HASH", path: `${ePath}.sha256`, message: `不正な sha256 形式 "${rawEntry.sha256}" です。` });
            } else {
              sha256 = rawEntry.sha256.trim();
            }
          }
          const contract = parsePartContract(rawEntry.contract, `${ePath}.contract`, issues);

          let params: Record<string, number | boolean> | undefined;
          if (rawEntry.params !== undefined) {
            if (!isObject(rawEntry.params)) {
              issues.push({ severity: "error", code: "E_TYPE", path: `${ePath}.params`, message: '"params" はオブジェクトで書きます。' });
            } else {
              params = {};
              for (const [pk, pv] of Object.entries(rawEntry.params)) {
                if (typeof pv === "number" && Number.isFinite(pv)) params[pk] = pv;
                else if (typeof pv === "boolean") params[pk] = pv;
                else issues.push({ severity: "error", code: "E_TYPE", path: `${ePath}.params.${pk}`, message: `パラメータ "${pk}" は数値または真偽値で書きます。` });
              }
            }
          }

          let duration: number | undefined;
          if (rawEntry.audio !== undefined) {
            if (!isObject(rawEntry.audio)) {
              issues.push({ severity: "error", code: "E_TYPE", path: `${ePath}.audio`, message: '"audio" はオブジェクトで書きます。' });
            } else {
              for (const ak of Object.keys(rawEntry.audio)) {
                if (ak !== "duration") {
                  issues.push({ severity: "error", code: "E_UNKNOWN_KEY", path: `${ePath}.audio.${ak}`, message: `entry.audio に未知のキー "${ak}" があります。` });
                }
              }
              if (rawEntry.audio.duration !== undefined) {
                if (!isFiniteNum(rawEntry.audio.duration) || rawEntry.audio.duration < 0.01 || rawEntry.audio.duration > 30) {
                  issues.push({ severity: "error", code: "E_RANGE", path: `${ePath}.audio.duration`, message: "duration は 0.01〜30 秒で指定します。" });
                } else {
                  duration = rawEntry.audio.duration;
                }
              }
            }
          }

          entries.push({
            id: entryId,
            label: eLabel,
            ...(from ? { from } : {}),
            ...(part ? { part } : {}),
            ...(sha256 ? { sha256 } : {}),
            ...(contract ? { contract } : {}),
            ...(params ? { params } : {}),
            ...(duration !== undefined ? { duration } : {}),
          });
        }
      }

      axes.push({ id: axisId, label, ...(slot ? { slot } : {}), entries });
    }
  }

  const validCellIds = new Set<string>();
  if (axes.length > 0 && axes.every((a) => a.entries.length > 0)) {
    const walk = (idx: number, acc: string[]): void => {
      if (idx >= axes.length) {
        validCellIds.add(acc.join("__"));
        return;
      }
      for (const e of axes[idx]!.entries) {
        acc.push(e.id);
        walk(idx + 1, acc);
        acc.pop();
      }
    };
    walk(0, []);
  }

  const overrides: Record<string, FamilyCellOverride> = {};
  if (root.overrides !== undefined) {
    if (!isObject(root.overrides)) {
      issues.push({ severity: "error", code: "E_STRUCTURE", path: "overrides", message: '"overrides" はオブジェクトで書きます。' });
    } else {
      for (const [cellKey, rawOv] of Object.entries(root.overrides)) {
        const oPath = `overrides.${cellKey}`;
        if (validCellIds.size > 0 && !validCellIds.has(cellKey)) {
          issues.push({ severity: "error", code: "E_BAD_REF", path: oPath, message: `overrides のセル ID "${cellKey}" が直交軸の組合わせに存在しません。` });
          continue;
        }
        if (!isObject(rawOv)) {
          issues.push({ severity: "error", code: "E_STRUCTURE", path: oPath, message: `override "${cellKey}" はオブジェクトで書きます。` });
          continue;
        }
        for (const k of Object.keys(rawOv)) {
          if (!OVERRIDE_KEYS.has(k)) {
            issues.push({ severity: "error", code: "E_UNKNOWN_KEY", path: `${oPath}.${k}`, message: `override "${cellKey}" に未知のキー "${k}" があります。` });
          }
        }
        let params: Record<string, number | boolean> | undefined;
        if (rawOv.params !== undefined) {
          if (!isObject(rawOv.params)) {
            issues.push({ severity: "error", code: "E_TYPE", path: `${oPath}.params`, message: '"params" はオブジェクトで書きます。' });
          } else {
            params = {};
            for (const [pk, pv] of Object.entries(rawOv.params)) {
              if ((typeof pv === "number" && Number.isFinite(pv)) || typeof pv === "boolean") {
                params[pk] = pv;
              } else {
                issues.push({ severity: "error", code: "E_TYPE", path: `${oPath}.params.${pk}`, message: `パラメータ "${pk}" は数値または真偽値で書きます。` });
              }
            }
          }
        }
        let duration: number | undefined;
        if (rawOv.audio !== undefined) {
          if (!isObject(rawOv.audio)) {
            issues.push({ severity: "error", code: "E_TYPE", path: `${oPath}.audio`, message: '"audio" はオブジェクトで書きます。' });
          } else {
            for (const ak of Object.keys(rawOv.audio)) {
              if (ak !== "duration") {
                issues.push({ severity: "error", code: "E_UNKNOWN_KEY", path: `${oPath}.audio.${ak}`, message: `override.audio に未知のキー "${ak}" があります。` });
              }
            }
            if (rawOv.audio.duration !== undefined) {
              if (!isFiniteNum(rawOv.audio.duration) || rawOv.audio.duration < 0.01 || rawOv.audio.duration > 30) {
                issues.push({ severity: "error", code: "E_RANGE", path: `${oPath}.audio.duration`, message: "duration は 0.01〜30 秒で指定します。" });
              } else {
                duration = rawOv.audio.duration;
              }
            }
          }
        }
        overrides[cellKey] = {
          ...(params ? { params } : {}),
          ...(duration !== undefined ? { duration } : {}),
        };
      }
    }
  }

  let minAdjacentDistance = 0.14;
  let explicitRow: string | undefined;
  let explicitCol: string | undefined;
  if (root.discrimination !== undefined) {
    if (!isObject(root.discrimination)) {
      issues.push({ severity: "error", code: "E_STRUCTURE", path: "discrimination", message: '"discrimination" はオブジェクトで書きます。' });
    } else {
      for (const dk of Object.keys(root.discrimination)) {
        if (!DISCRIMINATION_KEYS.has(dk)) {
          issues.push({ severity: "error", code: "E_UNKNOWN_KEY", path: `discrimination.${dk}`, message: `discrimination に未知のキー "${dk}" があります。` });
        }
      }
      if (root.discrimination.minAdjacentDistance !== undefined) {
        if (!isFiniteNum(root.discrimination.minAdjacentDistance) || root.discrimination.minAdjacentDistance < 0 || root.discrimination.minAdjacentDistance > 1) {
          issues.push({ severity: "error", code: "E_RANGE", path: "discrimination.minAdjacentDistance", message: "minAdjacentDistance は 0〜1 の数値で指定します。" });
        } else {
          minAdjacentDistance = root.discrimination.minAdjacentDistance;
        }
      }
      if (root.discrimination.rowAxis !== undefined) {
        if (typeof root.discrimination.rowAxis !== "string") {
          issues.push({ severity: "error", code: "E_TYPE", path: "discrimination.rowAxis", message: '"rowAxis" は文字列で指定します。' });
        } else {
          explicitRow = root.discrimination.rowAxis;
        }
      }
      if (root.discrimination.colAxis !== undefined) {
        if (typeof root.discrimination.colAxis !== "string") {
          issues.push({ severity: "error", code: "E_TYPE", path: "discrimination.colAxis", message: '"colAxis" は文字列で指定します。' });
        } else {
          explicitCol = root.discrimination.colAxis;
        }
      }
    }
  }

  const rowAxis = explicitRow ?? axes[0]?.id ?? "";
  const colAxis =
    explicitCol ??
    (axes.length >= 2 ? (axes.find((a) => a.id !== rowAxis)?.id ?? axes[0]!.id) : rowAxis);
  const axisIds = new Set(axes.map((a) => a.id));
  if (axes.length > 0 && !axisIds.has(rowAxis)) {
    issues.push({ severity: "error", code: "E_BAD_REF", path: "discrimination.rowAxis", message: `rowAxis "${rowAxis}" が axes にありません。` });
  }
  if (axes.length > 0 && !axisIds.has(colAxis)) {
    issues.push({ severity: "error", code: "E_BAD_REF", path: "discrimination.colAxis", message: `colAxis "${colAxis}" が axes にありません。` });
  }
  if (axes.length >= 2 && rowAxis === colAxis) {
    issues.push({
      severity: "error",
      code: "E_STRUCTURE",
      path: "discrimination.colAxis",
      message: `2 軸以上のファミリーでは rowAxis と colAxis（"${rowAxis}"）に異なる軸を指定してください。`,
    });
  }

  if (issues.some((i) => i.severity === "error")) {
    return { issues };
  }

  return {
    spec: {
      version: 1,
      name,
      ...(description ? { description } : {}),
      archetype,
      axes,
      overrides,
      discrimination: { minAdjacentDistance, rowAxis, colAxis },
    },
    issues,
  };
}

export interface MaterializedCell {
  readonly cellId: string;
  readonly coords: Readonly<Record<string, string>>;
  readonly text: string;
  readonly partPins: readonly { readonly slot: string; readonly from: string; readonly part: string; readonly sha256: string }[];
}

/** 原型グラフ JSON へ直交スロット部品とセル固有パラメータ・尺上書きを差し込み、標準 *.se.json 文字列を決定的に生成する。 */
export function materializeFamilyCell(
  spec: SoundFamilySpec,
  archetypeText: string,
  coords: Readonly<Record<string, string>>,
  partLoader: PartFileLoader,
  options: { readonly flatten?: boolean; readonly outRelativePrefix?: string; readonly allowPartHashMismatch?: boolean } = {},
): { ok: true; cell: MaterializedCell } | { ok: false; error: string } {
  const parsed = parseJson(archetypeText);
  const archErr = parsed.issues.find((i) => i.severity === "error");
  if (archErr || !isObject(parsed.value)) {
    return { ok: false, error: archErr ? `原型グラフ構文エラー: ${archErr.message}` : "原型グラフを JSON オブジェクトとして読めません。" };
  }
  const baseObj = JSON.parse(JSON.stringify(parsed.value)) as JsonObject;
  const partsObj: JsonObject = isObject(baseObj.parts) ? { ...baseObj.parts } : {};
  const paramsObj: JsonObject = isObject(baseObj.params) ? { ...baseObj.params } : {};
  const audioObj: JsonObject = isObject(baseObj.audio) ? { ...baseObj.audio } : {};
  const nodesObj: JsonObject = isObject(baseObj.nodes) ? { ...baseObj.nodes } : {};

  // 原型グラフ自身の既存外部パーツ参照と audio.load パスをファミリーディレクトリ基準へ再計算（--flatten でない場合のみ outRelativePrefix 適用）
  const applyOutPrefix = (familyRel: string): string =>
    !options.flatten && options.outRelativePrefix
      ? joinRelativePosix(`${options.outRelativePrefix}/dummy.se.json`, familyRel)
      : familyRel;

  const slotSet = new Set(spec.axes.map((a) => a.slot).filter((s): s is string => Boolean(s)));
  for (const [pk, pv] of Object.entries(partsObj)) {
    if (slotSet.has(pk)) continue;
    if (isObject(pv) && typeof pv.from === "string") {
      const famRel = joinRelativePosix(spec.archetype, pv.from);
      partsObj[pk] = { ...pv, from: applyOutPrefix(famRel) };
    }
  }
  if (options.outRelativePrefix) {
    for (const [nk, nv] of Object.entries(nodesObj)) {
      if (isObject(nv) && nv.type === "audio.load" && typeof nv.file === "string") {
        const famRel = joinRelativePosix(spec.archetype, nv.file);
        nodesObj[nk] = { ...nv, file: joinRelativePosix(`${options.outRelativePrefix}/dummy.se.json`, famRel) };
      }
    }
  }
  if (isObject(baseObj.motion) && typeof baseObj.motion.file === "string") {
    const famRel = joinRelativePosix(spec.archetype, baseObj.motion.file);
    baseObj.motion = {
      ...baseObj.motion,
      file: options.outRelativePrefix
        ? joinRelativePosix(`${options.outRelativePrefix}/dummy.se.json`, famRel)
        : famRel,
    };
  }

  const cellKeyParts: string[] = [];
  const labelParts: string[] = [];
  const partPins: { slot: string; from: string; part: string; sha256: string }[] = [];

  for (const axis of spec.axes) {
    const entryId = coords[axis.id];
    const entry = axis.entries.find((e) => e.id === entryId);
    if (!entry) {
      return { ok: false, error: `軸 "${axis.id}" のエントリ "${String(entryId)}" が見つかりません。` };
    }
    cellKeyParts.push(entry.id);
    labelParts.push(entry.label);

    if (axis.slot && entry.from && entry.part) {
      // 原型側がスロット定義または part.<slot> 呼び出しを持つか検証
      const hasSlotInArch =
        Object.hasOwn(partsObj, axis.slot) ||
        Object.values(nodesObj).some((n) => isObject(n) && n.type === `part.${axis.slot}`);
      if (!hasSlotInArch) {
        return { ok: false, error: `軸 "${axis.id}" のスロット "${axis.slot}" が原型グラフに存在しません。` };
      }

      // 連鎖外部パーツも含めて parsePartsSection で正式解決し、末端ハッシュと供給ピンを検証する
      const resolveIssues: Issue[] = [];
      const resolvedMap = parsePartsSection(
        {
          [axis.slot]: {
            from: entry.from,
            part: entry.part,
            ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
          },
        },
        resolveIssues,
        { partLoader, allowHashMismatch: Boolean(options.allowPartHashMismatch) },
      );
      const resolveErr = resolveIssues.find((i) => i.severity === "error");
      const resolvedPart = resolvedMap[axis.slot];
      if (resolveErr || !resolvedPart?.sha256) {
        return {
          ok: false,
          error: `スロット "${axis.slot}" の部品 "${entry.from}#${entry.part}" を解決できません: ${resolveErr?.message ?? "不明なエラー"}`,
        };
      }
      const actualHash = resolvedPart.sha256;
      const pinHash = options.allowPartHashMismatch ? actualHash.slice(0, 16) : (entry.sha256 ?? actualHash.slice(0, 16));
      const effectiveFrom = applyOutPrefix(entry.from);

      // 原型側にスロット契約が宣言されていれば維持しつつ、エントリ側契約をマージ
      const existingSlot = isObject(partsObj[axis.slot]) ? (partsObj[axis.slot] as JsonObject) : undefined;
      const mergedContract =
        isObject(existingSlot?.contract) || entry.contract
          ? {
              ...(isObject(existingSlot?.contract) ? existingSlot.contract : {}),
              ...((entry.contract as unknown as JsonObject | undefined) ?? {}),
            }
          : undefined;

      partsObj[axis.slot] = {
        from: effectiveFrom,
        part: entry.part,
        sha256: pinHash,
        ...(mergedContract ? { contract: mergedContract } : {}),
      };
      partPins.push({ slot: axis.slot, from: entry.from, part: entry.part, sha256: actualHash });
    }

    if (entry.params) {
      for (const [pk, pv] of Object.entries(entry.params)) {
        if (!Object.hasOwn(paramsObj, pk)) {
          return { ok: false, error: `エントリ "${axis.id}.${entry.id}" のパラメータ "${pk}" が原型グラフの params に存在しません。` };
        }
        applyParamOverrideToJson(paramsObj, pk, pv);
      }
    }
    if (entry.duration !== undefined) {
      audioObj.duration = entry.duration;
    }
  }

  const cellId = cellKeyParts.join("__");
  const ov = spec.overrides[cellId];
  if (ov?.params) {
    for (const [pk, pv] of Object.entries(ov.params)) {
      if (!Object.hasOwn(paramsObj, pk)) {
        return { ok: false, error: `override "${cellId}" のパラメータ "${pk}" が原型グラフの params に存在しません。` };
      }
      applyParamOverrideToJson(paramsObj, pk, pv);
    }
  }
  if (ov?.duration !== undefined) {
    audioObj.duration = ov.duration;
  }

  baseObj.description = `${spec.name}: ${labelParts.join(" × ")}`;
  baseObj.audio = audioObj;
  baseObj.nodes = nodesObj;
  if (Object.keys(paramsObj).length > 0) baseObj.params = paramsObj;
  if (Object.keys(partsObj).length > 0) baseObj.parts = partsObj;

  let text = `${JSON.stringify(baseObj, null, 2)}\n`;
  if (options.flatten) {
    const flat = flattenExternalPartsText(text, partLoader);
    if (!flat.ok) {
      return { ok: false, error: flat.issues.map((i) => i.message).join("; ") };
    }
    text = flat.text;
  }

  return {
    ok: true,
    cell: { cellId, coords, text, partPins },
  };
}

function applyParamOverrideToJson(paramsObj: JsonObject, key: string, value: number | boolean): void {
  const cur = paramsObj[key];
  if (isObject(cur) && Object.hasOwn(cur, "value")) {
    paramsObj[key] = { ...cur, value };
  } else {
    paramsObj[key] = value;
  }
}

/** 2 つの AudioStats 間の聴感判別距離（0.0 = 同一音 〜 1.0 = 明確に異質）を決定的に計算する。 */
export function computePerceptualDistance(a: AudioStats, b: AudioStats): {
  readonly distance: number;
  readonly bandDist: number;
  readonly centroidDist: number;
  readonly flatnessDist: number;
  readonly attackDist: number;
  readonly durationDist: number;
} {
  const sa = a.summary;
  const sb = b.summary;
  const safeNum = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
  const bandKeys: AcousticBandName[] = ["sub", "bass", "lowMid", "mid", "presence", "air"];
  let bandL1 = 0;
  for (const k of bandKeys) bandL1 += Math.abs(safeNum(sa.bands[k], 0) - safeNum(sb.bands[k], 0));
  // L1 距離は理論最大 2.0 なので 0..1 へ正規化
  const bandDist = clamp(bandL1 / 1.4, 0, 1);

  const logCentA = Math.log2(Math.max(40, safeNum(sa.centroidHz, 40)));
  const logCentB = Math.log2(Math.max(40, safeNum(sb.centroidHz, 40)));
  const centroidDist = clamp(Math.abs(logCentA - logCentB) / 2.2, 0, 1);

  const flatnessDist = clamp(Math.abs(safeNum(sa.flatness, 0) - safeNum(sb.flatness, 0)) / 0.55, 0, 1);

  const logAtkA = Math.log10(Math.max(1, safeNum(sa.attackMs, 0) + 1));
  const logAtkB = Math.log10(Math.max(1, safeNum(sb.attackMs, 0) + 1));
  const attackDist = clamp(Math.abs(logAtkA - logAtkB) / 1.5, 0, 1);

  const logDurA = Math.log10(Math.max(20, safeNum(sa.activeDurationMs, 20)));
  const logDurB = Math.log10(Math.max(20, safeNum(sb.activeDurationMs, 20)));
  const durationDist = clamp(Math.abs(logDurA - logDurB) / 0.9, 0, 1);

  const distance = clamp(
    bandDist * 0.45 + centroidDist * 0.20 + flatnessDist * 0.15 + attackDist * 0.10 + durationDist * 0.10,
    0,
    1,
  );
  return {
    distance: Number(distance.toFixed(4)),
    bandDist: Number(bandDist.toFixed(4)),
    centroidDist: Number(centroidDist.toFixed(4)),
    flatnessDist: Number(flatnessDist.toFixed(4)),
    attackDist: Number(attackDist.toFixed(4)),
    durationDist: Number(durationDist.toFixed(4)),
  };
}

export interface FamilyMatrixCellReport {
  readonly cellId: string;
  readonly rowIndex: number;
  readonly colIndex: number;
  readonly rowId: string;
  readonly rowLabel: string;
  readonly colId: string;
  readonly colLabel: string;
  readonly coords: Readonly<Record<string, string>>;
  readonly buffer: StereoBuffer;
  readonly stats: AudioStats;
  readonly score: AudioQualityScore;
  readonly signature: AudioSignature;
  readonly partContracts: readonly PartContractReport[];
  readonly attribution: FailureAttribution;
  readonly graphText: string;
}

export interface FamilyDiscriminationCollision {
  readonly cellA: string;
  readonly cellB: string;
  readonly relation: "same_row" | "same_col" | "cross";
  readonly distance: number;
  readonly threshold: number;
  readonly advice: string;
}

export interface SharedPartContractSummary {
  readonly partKey: string;
  readonly from?: string;
  readonly partName: string;
  readonly checkedCells: number;
  readonly failedCells: number;
  readonly sampleViolations: readonly string[];
}

export interface FamilyMatrixReport {
  readonly familyName: string;
  readonly description?: string;
  readonly rowAxis: { readonly id: string; readonly label: string; readonly entries: readonly { id: string; label: string }[] };
  readonly colAxis: { readonly id: string; readonly label: string; readonly entries: readonly { id: string; label: string }[] };
  readonly threshold: number;
  readonly cells: readonly FamilyMatrixCellReport[];
  /** 隣接セル距離（横: row, col -> col+1）。 */
  readonly horizontalMargins: readonly { readonly row: number; readonly col: number; readonly distance: number }[];
  /** 隣接セル距離（縦: row -> row+1, col）。 */
  readonly verticalMargins: readonly { readonly row: number; readonly col: number; readonly distance: number }[];
  readonly minAdjacentMargin: number;
  readonly avgScore: number;
  readonly collisions: readonly FamilyDiscriminationCollision[];
  readonly partSummaries: readonly SharedPartContractSummary[];
  readonly ok: boolean;
}

function buildSeparationAdvice(
  a: FamilyMatrixCellReport,
  b: FamilyMatrixCellReport,
  dist: ReturnType<typeof computePerceptualDistance>,
): string {
  const hints: string[] = [];
  if (dist.bandDist < 0.14 && dist.centroidDist < 0.14) {
    hints.push(`スペクトル重心（${Math.round(a.stats.summary.centroidHz)}Hz vs ${Math.round(b.stats.summary.centroidHz)}Hz）が近接しているため、共振周波数比または EQ 帯域を離す`);
  }
  if (dist.attackDist < 0.12 && dist.durationDist < 0.12) {
    hints.push(`時間構造（Attack ${a.stats.summary.attackMs.toFixed(0)}ms / 長さ ${Math.round(a.stats.summary.activeDurationMs)}ms）が似ているため、減衰・アタック硬さに差を付ける`);
  }
  if (dist.flatnessDist < 0.12) {
    hints.push("ノイズ感（flatness）が近いため、tonality または摩擦/破片ノイズ比を変える");
  }
  return hints.length > 0 ? hints.join("。") : "スロット部品の材質共振または倍音バランスを差別化する。";
}

/** 2D 判別マトリクス（行軸 × 列軸）の全セルをレンダリング・契約検査・聴感距離解析する。 */
export function evaluateFamilyMatrix(
  spec: SoundFamilySpec,
  archetypeText: string,
  partLoader: PartFileLoader,
  audioLoader?: AudioFileLoader,
  fixedOtherAxes: Readonly<Record<string, string>> = {},
  evalOptions: { readonly allowPartHashMismatch?: boolean; readonly motionLoader?: MotionFileLoader } = {},
): { ok: true; report: FamilyMatrixReport } | { ok: false; error: string } {
  const rowAxisDef = spec.axes.find((a) => a.id === spec.discrimination.rowAxis) ?? spec.axes[0]!;
  const colAxisDef = spec.axes.find((a) => a.id === spec.discrimination.colAxis) ?? spec.axes[1] ?? rowAxisDef;
  const sameAxis = rowAxisDef.id === colAxisDef.id;

  const cells: FamilyMatrixCellReport[] = [];
  const rowEntries = rowAxisDef.entries;
  const colEntries = sameAxis ? [{ id: "default", label: "既定" }] : colAxisDef.entries;

  for (let r = 0; r < rowEntries.length; r++) {
    const rowE = rowEntries[r]!;
    for (let c = 0; c < colEntries.length; c++) {
      const colE = colEntries[c]!;
      const coords: Record<string, string> = {};
      for (const ax of spec.axes) {
        if (ax.id === rowAxisDef.id) coords[ax.id] = rowE.id;
        else if (!sameAxis && ax.id === colAxisDef.id) coords[ax.id] = colE.id;
        else coords[ax.id] = fixedOtherAxes[ax.id] ?? ax.entries[0]!.id;
      }

      const mat = materializeFamilyCell(spec, archetypeText, coords, partLoader, {
        allowPartHashMismatch: Boolean(evalOptions.allowPartHashMismatch),
      });
      if (!mat.ok) return { ok: false, error: `セル [${rowE.id} × ${colE.id}]: ${mat.error}` };

      const compiled = validateText(mat.cell.text, {
        partLoader,
        ...(audioLoader ? { audioLoader } : {}),
        ...(evalOptions.motionLoader ? { motionLoader: evalOptions.motionLoader } : {}),
        ...(evalOptions.allowPartHashMismatch ? { allowPartHashMismatch: true } : {}),
        skipParamRangeCheck: true,
        skipVariantCheck: true,
      });
      const errs = compiled.issues.filter((i) => i.severity === "error");
      if (errs.length > 0 || !compiled.graph) {
        return {
          ok: false,
          error: `セル [${mat.cell.cellId}] の検証に失敗しました: ${errs.map((e) => `${e.code} ${e.path}: ${e.message}`).join(" / ")}`,
        };
      }

      const rendered = renderGraph(compiled.graph, {
        ...(audioLoader ? { audioLoader } : {}),
        renderMode: "export",
      });
      const stats = analyzeAudio(rendered.buffer, rendered.stereoBeforeMono, compiled.graph.audio, {
        tonalGraph: hasActiveNoteSequencer(compiled.graph),
      });
      const score = evaluateAudioScore(stats);
      const signature = computeAudioSignature(stats);
      const partContracts = rendered.partContracts ?? [];
      const attribution = classifyFailureAttribution(partContracts, stats.warnings);

      cells.push({
        cellId: mat.cell.cellId,
        rowIndex: r,
        colIndex: c,
        rowId: rowE.id,
        rowLabel: rowE.label,
        colId: colE.id,
        colLabel: colE.label,
        coords,
        buffer: rendered.buffer,
        stats,
        score,
        signature,
        partContracts,
        attribution,
        graphText: mat.cell.text,
      });
    }
  }

  const grid = (r: number, c: number): FamilyMatrixCellReport | undefined =>
    cells.find((x) => x.rowIndex === r && x.colIndex === c);

  const horizontalMargins: { row: number; col: number; distance: number }[] = [];
  const verticalMargins: { row: number; col: number; distance: number }[] = [];
  const collisions: FamilyDiscriminationCollision[] = [];
  const threshold = spec.discrimination.minAdjacentDistance;

  for (let r = 0; r < rowEntries.length; r++) {
    for (let c = 0; c < colEntries.length - 1; c++) {
      const a = grid(r, c)!;
      const b = grid(r, c + 1)!;
      const d = computePerceptualDistance(a.stats, b.stats);
      horizontalMargins.push({ row: r, col: c, distance: d.distance });
    }
  }
  for (let r = 0; r < rowEntries.length - 1; r++) {
    for (let c = 0; c < colEntries.length; c++) {
      const a = grid(r, c)!;
      const b = grid(r + 1, c)!;
      const d = computePerceptualDistance(a.stats, b.stats);
      verticalMargins.push({ row: r, col: c, distance: d.distance });
    }
  }

  // 全ペアの聴感距離を検査し、閾値未満の衝突ペアを抽出
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      const a = cells[i]!;
      const b = cells[j]!;
      const d = computePerceptualDistance(a.stats, b.stats);
      if (d.distance < threshold) {
        const relation = a.rowIndex === b.rowIndex ? "same_row" : a.colIndex === b.colIndex ? "same_col" : "cross";
        collisions.push({
          cellA: a.cellId,
          cellB: b.cellId,
          relation,
          distance: d.distance,
          threshold,
          advice: buildSeparationAdvice(a, b, d),
        });
      }
    }
  }
  collisions.sort((a, b) => a.distance - b.distance);

  // 共有部品単位の契約サマリーを集計（同一セル内で同じ部品が複数サイトあってもセル単位 1 件で数える）
  const partMap = new Map<
    string,
    { from?: string; partName: string; checkedCells: Set<string>; failedCells: Set<string>; violations: Set<string> }
  >();
  for (const cell of cells) {
    for (const rep of cell.partContracts) {
      const key = rep.from ? `${rep.from}#${rep.sourcePart ?? rep.partName}` : rep.partName;
      let agg = partMap.get(key);
      if (!agg) {
        agg = {
          ...(rep.from ? { from: rep.from } : {}),
          partName: rep.sourcePart ?? rep.partName,
          checkedCells: new Set(),
          failedCells: new Set(),
          violations: new Set(),
        };
        partMap.set(key, agg);
      }
      agg.checkedCells.add(cell.cellId);
      if (!rep.passed) {
        agg.failedCells.add(cell.cellId);
        for (const v of rep.violations) agg.violations.add(`${v.metric}: ${v.actual} (期待 ${v.expected})`);
      }
    }
  }

  const partSummaries: SharedPartContractSummary[] = [...partMap.entries()]
    .map(([partKey, v]) => ({
      partKey,
      ...(v.from ? { from: v.from } : {}),
      partName: v.partName,
      checkedCells: v.checkedCells.size,
      failedCells: v.failedCells.size,
      sampleViolations: [...v.violations].slice(0, 3),
    }))
    .sort((a, b) => b.failedCells - a.failedCells || compareStrings(a.partKey, b.partKey));

  const allAdj = [...horizontalMargins.map((m) => m.distance), ...verticalMargins.map((m) => m.distance)];
  const minAdjacentMargin = allAdj.length > 0 ? Math.min(...allAdj) : 1.0;
  const avgScore = cells.length > 0 ? Math.round(cells.reduce((acc, c) => acc + c.score.score, 0) / cells.length) : 0;
  const hasContractFailure = partSummaries.some((p) => p.failedCells > 0);
  const hasWarnings = cells.some((c) => c.stats.warnings.length > 0);

  return {
    ok: true,
    report: {
      familyName: spec.name,
      ...(spec.description ? { description: spec.description } : {}),
      rowAxis: { id: rowAxisDef.id, label: rowAxisDef.label, entries: rowEntries.map((e) => ({ id: e.id, label: e.label })) },
      colAxis: sameAxis
        ? { id: "_single", label: "単軸", entries: [{ id: "default", label: "既定" }] }
        : { id: colAxisDef.id, label: colAxisDef.label, entries: colEntries.map((e) => ({ id: e.id, label: e.label })) },
      threshold,
      cells,
      horizontalMargins,
      verticalMargins,
      minAdjacentMargin: Number(minAdjacentMargin.toFixed(4)),
      avgScore,
      collisions,
      partSummaries,
      ok: !hasContractFailure && collisions.length === 0 && !hasWarnings,
    },
  };
}

export interface FamilyImpactCellDiff {
  readonly cellId: string;
  readonly changed: boolean;
  readonly scoreBefore: number;
  readonly scoreAfter: number;
  readonly lufsDeltaDb: number;
  readonly perceptualShift: number;
  readonly attributionBefore: FailureAttribution;
  readonly attributionAfter: FailureAttribution;
  readonly contractViolationsAfter: readonly string[];
}

export interface FamilyImpactReport {
  readonly familyName: string;
  readonly totalCells: number;
  readonly impactedCells: number;
  readonly unchangedCells: number;
  readonly newlyBrokenContracts: number;
  readonly minMarginBefore: number;
  readonly minMarginAfter: number;
  readonly cells: readonly FamilyImpactCellDiff[];
}

/** 共有部品の変更前後でファミリー全体（3 軸以上の全スライス含む）への影響を L/R 全サンプル比較で分析する。 */
export function analyzeFamilyImpact(
  spec: SoundFamilySpec,
  archetypeText: string,
  beforePartLoader: PartFileLoader,
  afterPartLoader: PartFileLoader,
  audioLoader?: AudioFileLoader,
  motionLoader?: MotionFileLoader,
): { ok: true; report: FamilyImpactReport; before: FamilyMatrixReport; after: FamilyMatrixReport } | { ok: false; error: string } {
  const rowAxisId = spec.discrimination.rowAxis;
  const colAxisId = spec.discrimination.colAxis;
  const extraAxes = spec.axes.filter((a) => a.id !== rowAxisId && a.id !== colAxisId);

  const slices: Record<string, string>[] = [];
  if (extraAxes.length === 0) {
    slices.push({});
  } else {
    const walk = (idx: number, cur: Record<string, string>): void => {
      if (idx >= extraAxes.length) {
        slices.push({ ...cur });
        return;
      }
      const ax = extraAxes[idx]!;
      for (const e of ax.entries) {
        cur[ax.id] = e.id;
        walk(idx + 1, cur);
      }
    };
    walk(0, {});
  }

  let primaryBefore: FamilyMatrixReport | null = null;
  let primaryAfter: FamilyMatrixReport | null = null;
  let minMarginBefore = 1.0;
  let minMarginAfter = 1.0;
  const diffs: FamilyImpactCellDiff[] = [];
  let impacted = 0;
  let newlyBroken = 0;

  for (const fixed of slices) {
    const beforeRes = evaluateFamilyMatrix(spec, archetypeText, beforePartLoader, audioLoader, fixed, {
      allowPartHashMismatch: true,
      ...(motionLoader ? { motionLoader } : {}),
    });
    if (!beforeRes.ok) return { ok: false, error: `変更前評価エラー: ${beforeRes.error}` };
    const afterRes = evaluateFamilyMatrix(spec, archetypeText, afterPartLoader, audioLoader, fixed, {
      allowPartHashMismatch: true,
      ...(motionLoader ? { motionLoader } : {}),
    });
    if (!afterRes.ok) return { ok: false, error: `変更後評価エラー: ${afterRes.error}` };

    if (!primaryBefore) primaryBefore = beforeRes.report;
    if (!primaryAfter) primaryAfter = afterRes.report;
    minMarginBefore = Math.min(minMarginBefore, beforeRes.report.minAdjacentMargin);
    minMarginAfter = Math.min(minMarginAfter, afterRes.report.minAdjacentMargin);

    const beforeMap = new Map(beforeRes.report.cells.map((c) => [c.cellId, c]));
    for (const afterCell of afterRes.report.cells) {
      const beforeCell = beforeMap.get(afterCell.cellId)!;
      const shift = computePerceptualDistance(beforeCell.stats, afterCell.stats).distance;
      const lufsDelta = Number((afterCell.stats.summary.lufs - beforeCell.stats.summary.lufs).toFixed(2));
      // L/R 両チャンネルの全サンプルを厳密比較する（片側チャンネルや短時間トランジェントの変化も見逃さない）
      let sampleDiff = 0;
      const len = Math.min(beforeCell.buffer.length, afterCell.buffer.length);
      for (let i = 0; i < len; i++) {
        const dL = Math.abs(beforeCell.buffer.left[i]! - afterCell.buffer.left[i]!);
        const dR = Math.abs(beforeCell.buffer.right[i]! - afterCell.buffer.right[i]!);
        const d = dL > dR ? dL : dR;
        if (d > sampleDiff) {
          sampleDiff = d;
          if (sampleDiff > 1e-6) break;
        }
      }
      const changed =
        beforeCell.buffer.length !== afterCell.buffer.length ||
        sampleDiff > 1e-6 ||
        shift > 0 ||
        Math.abs(lufsDelta) > 0.01;
      if (changed) impacted++;

      const beforeHasContractFail = beforeCell.partContracts.some((p) => !p.passed);
      const afterViolations = afterCell.partContracts.flatMap((p) => p.violations.map((v) => v.message));
      if (!beforeHasContractFail && afterViolations.length > 0) newlyBroken++;

      diffs.push({
        cellId: afterCell.cellId,
        changed,
        scoreBefore: beforeCell.score.score,
        scoreAfter: afterCell.score.score,
        lufsDeltaDb: lufsDelta,
        perceptualShift: shift,
        attributionBefore: beforeCell.attribution,
        attributionAfter: afterCell.attribution,
        contractViolationsAfter: afterViolations,
      });
    }
  }

  return {
    ok: true,
    before: primaryBefore!,
    after: primaryAfter!,
    report: {
      familyName: spec.name,
      totalCells: diffs.length,
      impactedCells: impacted,
      unchangedCells: diffs.length - impacted,
      newlyBrokenContracts: newlyBroken,
      minMarginBefore: Number(minMarginBefore.toFixed(4)),
      minMarginAfter: Number(minMarginAfter.toFixed(4)),
      cells: diffs,
    },
  };
}

// ---- プロジェクト横断パラメータ表＆相対 CST 一括編集 ----------------------------------------

export interface ParamTableEntry {
  readonly file: string;
  readonly name: string;
  readonly duration: number;
  readonly params: Readonly<Record<string, { value: number | boolean; min?: number; max?: number; unit?: string; type: string }>>;
}

export function readParamTableEntry(file: string, name: string, text: string): ParamTableEntry | null {
  const parsed = parseJson(text);
  if (!isObject(parsed.value)) return null;
  const audio = isObject(parsed.value.audio) ? parsed.value.audio : {};
  const duration = isFiniteNum(audio.duration) ? audio.duration : 0;
  const params: Record<string, { value: number | boolean; min?: number; max?: number; unit?: string; type: string }> = {};
  if (isObject(parsed.value.params)) {
    for (const [k, v] of Object.entries(parsed.value.params)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        params[k] = { value: v, type: "number" };
      } else if (typeof v === "boolean") {
        params[k] = { value: v, type: "bool" };
      } else if (isObject(v) && (typeof v.value === "number" || typeof v.value === "boolean")) {
        params[k] = {
          value: v.value,
          type: typeof v.type === "string" ? v.type : typeof v.value === "boolean" ? "bool" : "number",
          ...(isFiniteNum(v.min) ? { min: v.min } : {}),
          ...(isFiniteNum(v.max) ? { max: v.max } : {}),
          ...(typeof v.unit === "string" ? { unit: v.unit } : {}),
        };
      }
    }
  }
  return { file, name, duration, params };
}

/**
 * 数値式文字列（絶対値 `"0.5"`、加算 `"+0.1"` / `"-0.05"`、倍率 `"*1.15"`）を既存値へ適用し、
 * CST 最小差分で `*.se.json` テキストを更新する。
 */
export function applyRelativeParamEditText(
  text: string,
  paramName: string,
  expr: string,
  clampToRange = true,
): { changed: boolean; nextText: string; before?: number | boolean; after?: number | boolean; error?: string } {
  const entry = readParamTableEntry("", "", text);
  const p = entry?.params[paramName];
  if (!p) return { changed: false, nextText: text };

  const trimmed = expr.trim();
  if (trimmed.length === 0) {
    return { changed: false, nextText: text, error: `パラメータ "${paramName}" の値・式が空です。` };
  }
  if (p.type === "bool") {
    if (trimmed !== "true" && trimmed !== "false") {
      return { changed: false, nextText: text, error: `bool パラメータ "${paramName}" に "${expr}" は設定できません。` };
    }
    const nextVal = trimmed === "true";
    if (nextVal === p.value) return { changed: false, nextText: text, before: p.value, after: nextVal };
    return {
      changed: true,
      nextText: setGraphParamValue(text, paramName, nextVal),
      before: p.value,
      after: nextVal,
    };
  }

  const cur = Number(p.value);
  let nextNum: number;
  if (trimmed.startsWith("=")) {
    const operand = trimmed.slice(1).trim();
    if (operand.length === 0) return { changed: false, nextText: text, error: `絶対値が空です: "${expr}"` };
    const abs = Number(operand);
    if (!Number.isFinite(abs)) return { changed: false, nextText: text, error: `不正な絶対値 "${expr}" です。` };
    nextNum = abs;
  } else if (trimmed.startsWith("+") || trimmed.startsWith("-")) {
    const operand = trimmed.slice(1).trim();
    if (operand.length === 0) return { changed: false, nextText: text, error: `不正な相対値 "${expr}" です。` };
    const delta = Number(trimmed);
    if (!Number.isFinite(delta)) return { changed: false, nextText: text, error: `不正な相対値 "${expr}" です。` };
    nextNum = cur + delta;
  } else if (trimmed.startsWith("*")) {
    const operand = trimmed.slice(1).trim();
    if (operand.length === 0) return { changed: false, nextText: text, error: `倍率が空です: "${expr}"` };
    const factor = Number(operand);
    if (!Number.isFinite(factor)) return { changed: false, nextText: text, error: `不正な倍率 "${expr}" です。` };
    nextNum = cur * factor;
  } else {
    const abs = Number(trimmed);
    if (!Number.isFinite(abs)) return { changed: false, nextText: text, error: `不正な数値 "${expr}" です。` };
    nextNum = abs;
  }

  if (!Number.isFinite(nextNum)) {
    return { changed: false, nextText: text, error: `計算結果が有限数値の範囲外になりました（"${expr}"）。` };
  }

  const applyClamp = (v: number): number => {
    if (!clampToRange) return v;
    let out = v;
    if (p.min !== undefined) out = Math.max(p.min, out);
    if (p.max !== undefined) out = Math.min(p.max, out);
    return out;
  };

  if (p.type === "int") {
    nextNum = applyClamp(Math.round(applyClamp(nextNum)));
    if (p.min !== undefined && nextNum < p.min) nextNum = Math.ceil(p.min);
    if (p.max !== undefined && nextNum > p.max) nextNum = Math.floor(p.max);
  } else {
    nextNum = applyClamp(nextNum);
    if (nextNum !== 0) {
      const rounded = Math.abs(nextNum) < 1e-4 ? Number(nextNum.toPrecision(8)) : Number(nextNum.toFixed(6));
      nextNum = applyClamp(rounded);
    }
  }
  if (nextNum === 0) nextNum = 0; // -0 正規化

  if (nextNum === cur) return { changed: false, nextText: text, before: cur, after: nextNum };
  return {
    changed: true,
    nextText: setGraphParamValue(text, paramName, nextNum),
    before: cur,
    after: nextNum,
  };
}

// ---- 既存グラフ群からの共通部品（parts）後追い自動抽出提案 ----------------------------------

export interface ExtractedPartCandidate {
  readonly signature: string;
  readonly chainTypes: readonly string[];
  readonly occurrenceCount: number;
  readonly files: readonly string[];
  readonly suggestedPartName: string;
}

/**
 * 複数の既存 *.se.json から繰り返し登場する 2〜3 ノード直列チェーン（例: filter.biquad -> distort.drive -> space.reverb）を検出し、
 * 後追いでの共有部品化（parts 抽出）候補として提案する。
 */
export function suggestSharedPartCandidates(
  graphs: readonly { readonly file: string; readonly text: string }[],
  minChainLen = 2,
): ExtractedPartCandidate[] {
  const hits = new Map<string, { chainTypes: string[]; files: Set<string> }>();

  for (const item of graphs) {
    const parsed = parseJson(item.text);
    if (!isObject(parsed.value) || !isObject(parsed.value.nodes)) continue;
    const nodes = parsed.value.nodes;

    const typeOf = (id: string): string | null => {
      const n = nodes[id];
      return isObject(n) && typeof n.type === "string" && !n.type.startsWith("output.") && !n.type.startsWith("part.")
        ? n.type
        : null;
    };

    const primaryIn = (id: string): string | null => {
      const n = nodes[id];
      if (!isObject(n)) return null;
      if (typeof n.in === "string") return n.in;
      return null;
    };

    const seenInFile = new Set<string>();
    for (const nodeId of Object.keys(nodes)) {
      const tEnd = typeOf(nodeId);
      if (!tEnd) continue;

      // 長さ minChainLen..maxChainLen の直列チェーンスライスを抽出
      const maxChainLen = Math.max(3, Math.min(8, Math.floor(minChainLen)));
      const chain: string[] = [tEnd];
      let cur = primaryIn(nodeId);
      while (cur && chain.length < maxChainLen) {
        const tPrev = typeOf(cur);
        if (!tPrev) break;
        chain.unshift(tPrev);
        if (chain.length >= minChainLen) {
          const sig = chain.join(" -> ");
          if (!seenInFile.has(sig)) {
            seenInFile.add(sig);
            let rec = hits.get(sig);
            if (!rec) {
              rec = { chainTypes: [...chain], files: new Set() };
              hits.set(sig, rec);
            }
            rec.files.add(item.file);
          }
        }
        cur = primaryIn(cur);
      }
    }
  }

  return [...hits.entries()]
    .filter(([, v]) => v.files.size >= 2)
    .map(([signature, v]) => {
      const suffix = v.chainTypes.map((t) => t.split(".")[1] ?? t).join("_");
      return {
        signature,
        chainTypes: v.chainTypes,
        occurrenceCount: v.files.size,
        files: [...v.files].sort(),
        suggestedPartName: `shared_${suffix}`.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 32),
      };
    })
    .sort((a, b) => b.occurrenceCount - a.occurrenceCount || b.chainTypes.length - a.chainTypes.length || compareStrings(a.signature, b.signature));
}
