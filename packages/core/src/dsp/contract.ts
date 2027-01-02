// 共有部品（parts）の音響インターフェース契約検査＆原因切り分けエンジン（純粋 TypeScript・外部依存ゼロ・Wave 25）。
// 部品単体の出力バッファを音響解析し、「共有部品側の契約違反」と「組み合わせ・ミキシング側の破綻」を切り分ける。

import type { AcousticBandName, CompiledGraph, PartContractSpec, PartSiteInfo } from "../graph/types";
import { analyzeAudio, type AudioWarning } from "./analyze";
import type { StereoBuffer } from "./buffer";

export interface PartContractViolation {
  readonly metric:
    | "peakDb"
    | "rmsDb"
    | "maxLeadingSilenceMs"
    | "maxDurationMs"
    | "dominantBands"
    | "maxDcOffset"
    | "maxMonoLossDb";
  readonly actual: string;
  readonly expected: string;
  readonly message: string;
  readonly hint: string;
}

export interface PartContractReport {
  readonly siteId: string;
  readonly partName: string;
  readonly from?: string;
  readonly sourcePart?: string;
  readonly sha256?: string;
  readonly passed: boolean;
  readonly violations: readonly PartContractViolation[];
  readonly metrics: {
    readonly peakDb: number;
    readonly rmsDb: number;
    readonly leadingSilenceMs: number;
    readonly activeDurationMs: number;
    readonly dominantBand: AcousticBandName;
    readonly dcOffset: number;
    readonly monoLossDb: number;
  };
}

export type FailureAttribution = "ok" | "part_contract_violation" | "composition_failure" | "both";

function findDominantBand(bands: Readonly<Record<AcousticBandName, number>>): AcousticBandName | null {
  const keys: AcousticBandName[] = ["sub", "bass", "lowMid", "mid", "presence", "air"];
  let total = 0;
  let best: AcousticBandName = "mid";
  let bestVal = -1;
  for (const k of keys) {
    const v = Number.isFinite(bands[k]) ? bands[k] : 0;
    total += v;
    if (v > bestVal) {
      bestVal = v;
      best = k;
    }
  }
  return total <= 1e-9 ? null : best;
}

/** 単一バッファに対して部品の音響契約を評価する。 */
export function evaluateSinglePartContract(
  site: PartSiteInfo,
  contract: PartContractSpec,
  buffer: StereoBuffer,
  graph: CompiledGraph,
): PartContractReport {
  const stats = analyzeAudio(buffer, buffer, graph.audio);
  const s = stats.summary;
  const detectedBand = findDominantBand(s.bands);
  const dominantBand: AcousticBandName = detectedBand ?? "mid";
  const violations: PartContractViolation[] = [];

  // 丸め前の正確な Peak / RMS / DC を直接計測して境界判定の丸めすり抜けを防ぐ
  let exactPeakLin = 0;
  let sumSq = 0;
  let sumL = 0;
  let sumR = 0;
  const n = buffer.length;
  for (let i = 0; i < n; i++) {
    const l = buffer.left[i]!;
    const r = buffer.right[i]!;
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > exactPeakLin) exactPeakLin = al;
    if (ar > exactPeakLin) exactPeakLin = ar;
    sumSq += 0.5 * (l * l + r * r);
    sumL += l;
    sumR += r;
  }
  const exactPeakDb = exactPeakLin > 1e-12 ? 20 * Math.log10(exactPeakLin) : -120;
  const exactRmsLin = n > 0 ? Math.sqrt(sumSq / n) : 0;
  const exactRmsDb = exactRmsLin > 1e-12 ? 20 * Math.log10(exactRmsLin) : -120;
  const exactDcOffset = n > 0 ? Math.max(Math.abs(sumL / n), Math.abs(sumR / n)) : 0;

  if (contract.peakDb) {
    const [minDb, maxDb] = contract.peakDb;
    if (exactPeakDb < minDb || exactPeakDb > maxDb) {
      violations.push({
        metric: "peakDb",
        actual: `${exactPeakDb.toFixed(2)} dBFS`,
        expected: `[${minDb}, ${maxDb}] dBFS`,
        message: `部品 "${site.siteId}"（part.${site.partName}）のピーク ${exactPeakDb.toFixed(2)}dB が契約範囲 [${minDb}, ${maxDb}]dB 外です。`,
        hint: exactPeakDb < minDb ? "部品内の出力ゲインを上げるか励振を強める。" : "部品内の出力ゲインを下げるかリミッターで抑える。",
      });
    }
  }

  if (contract.rmsDb) {
    const [minDb, maxDb] = contract.rmsDb;
    if (exactRmsDb < minDb || exactRmsDb > maxDb) {
      violations.push({
        metric: "rmsDb",
        actual: `${exactRmsDb.toFixed(2)} dBFS`,
        expected: `[${minDb}, ${maxDb}] dBFS`,
        message: `部品 "${site.siteId}"（part.${site.partName}）の RMS ${exactRmsDb.toFixed(2)}dB が契約範囲 [${minDb}, ${maxDb}]dB 外です。`,
        hint: "部品内の減衰・コンプレッション・ゲインを調整して実効音量を契約範囲内へ収める。",
      });
    }
  }

  if (contract.maxLeadingSilenceMs !== undefined && !graph.audio.loop && s.leadingSilenceMs > contract.maxLeadingSilenceMs) {
    violations.push({
      metric: "maxLeadingSilenceMs",
      actual: `${s.leadingSilenceMs.toFixed(1)} ms`,
      expected: `<= ${contract.maxLeadingSilenceMs} ms`,
      message: `部品 "${site.siteId}"（part.${site.partName}）の先頭無音 ${s.leadingSilenceMs.toFixed(1)}ms が契約上限 ${contract.maxLeadingSilenceMs}ms を超えています。`,
      hint: "部品内部の start / offset / attack を見直して発音開始を前詰めする。",
    });
  }

  if (contract.maxDurationMs !== undefined && s.activeDurationMs > contract.maxDurationMs) {
    violations.push({
      metric: "maxDurationMs",
      actual: `${s.activeDurationMs.toFixed(1)} ms`,
      expected: `<= ${contract.maxDurationMs} ms`,
      message: `部品 "${site.siteId}"（part.${site.partName}）の有効長 ${s.activeDurationMs.toFixed(1)}ms が契約上限 ${contract.maxDurationMs}ms を超えています。`,
      hint: "部品内部の decay / release を短くしてテールを収束させる。",
    });
  }

  if (contract.dominantBands && contract.dominantBands.length > 0 && (detectedBand === null || !contract.dominantBands.includes(detectedBand))) {
    violations.push({
      metric: "dominantBands",
      actual: detectedBand ?? "silent",
      expected: contract.dominantBands.join(" | "),
      message: `部品 "${site.siteId}"（part.${site.partName}）の主帯域が "${detectedBand ?? "silent"}" で、契約（${contract.dominantBands.join("/")}）から逸脱しています。`,
      hint: "部品内のフィルタ帯域・共振周波数を見直し、本来の担当帯域へ戻す。",
    });
  }

  if (contract.maxDcOffset !== undefined && exactDcOffset > contract.maxDcOffset) {
    violations.push({
      metric: "maxDcOffset",
      actual: `${exactDcOffset.toFixed(4)}`,
      expected: `<= ${contract.maxDcOffset}`,
      message: `部品 "${site.siteId}"（part.${site.partName}）の DC オフセット ${exactDcOffset.toFixed(4)} が契約上限 ${contract.maxDcOffset} を超えています。`,
      hint: "部品末尾に 30Hz ハイパスまたは dcBlock 付きリミッターを入れる。",
    });
  }

  if (contract.maxMonoLossDb !== undefined && s.monoLossDb > contract.maxMonoLossDb) {
    violations.push({
      metric: "maxMonoLossDb",
      actual: `${s.monoLossDb.toFixed(2)} dB`,
      expected: `<= ${contract.maxMonoLossDb} dB`,
      message: `部品 "${site.siteId}"（part.${site.partName}）のモノラル低下 ${s.monoLossDb.toFixed(2)}dB が契約上限 ${contract.maxMonoLossDb}dB を超えています。`,
      hint: "部品内のステレオ幅や左右位相差を狭める。",
    });
  }

  return {
    siteId: site.siteId,
    partName: site.partName,
    ...(site.from ? { from: site.from } : {}),
    ...(site.sourcePart ? { sourcePart: site.sourcePart } : {}),
    ...(site.sha256 ? { sha256: site.sha256 } : {}),
    passed: violations.length === 0,
    violations,
    metrics: {
      peakDb: s.peakDb,
      rmsDb: s.rmsDb,
      leadingSilenceMs: s.leadingSilenceMs,
      activeDurationMs: s.activeDurationMs,
      dominantBand,
      dcOffset: s.dcOffset,
      monoLossDb: s.monoLossDb,
    },
  };
}

/** グラフ内の全契約付き part サイトを検査する。 */
export function evaluatePartContracts(
  graph: CompiledGraph,
  partSiteBuffers: ReadonlyMap<string, StereoBuffer> | undefined,
): PartContractReport[] {
  if (!graph.partSites || graph.partSites.length === 0 || !partSiteBuffers) return [];
  const reports: PartContractReport[] = [];
  for (const site of graph.partSites) {
    if (!site.contract) continue;
    const buf = partSiteBuffers.get(site.siteId);
    if (!buf) continue;
    reports.push(evaluateSinglePartContract(site, site.contract, buf, graph));
  }
  return reports;
}

/** 共有部品側の契約違反か、最終合成（組み合わせ）側の問題かを切り分ける。 */
export function classifyFailureAttribution(
  contractReports: readonly PartContractReport[],
  finalWarnings: readonly AudioWarning[],
): FailureAttribution {
  const hasPartFail = contractReports.some((r) => !r.passed);
  const hasFinalFail = finalWarnings.length > 0;
  if (hasPartFail && hasFinalFail) return "both";
  if (hasPartFail) return "part_contract_violation";
  if (hasFinalFail) return "composition_failure";
  return "ok";
}
