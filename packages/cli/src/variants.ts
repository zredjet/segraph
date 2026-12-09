// バリアント（--variant / variants セクション）とマシンガン防止バリエーション（--variations N）の解決（Phase 4）。

import { Prng, type CompiledGraph } from "@segraph/core";

export interface VariantSpec {
  /** 出力名に付ける接尾辞（例: "small" -> "<stem>-small"）。 */
  readonly name: string;
  /** --variant に直接書かれた params 上書き（空ならグラフ内 variants.<name> を引く）。 */
  readonly inlineOverrides: Readonly<Record<string, string>>;
}

export interface VariationPlan {
  /** 0 始まりの連番インデックス（1 本だけのときは 0）。 */
  readonly index: number;
  /** 出力ファイル接尾辞（複数時は "_01", "_02"...、単発時は ""）。 */
  readonly suffix: string;
  /** seed 等の params 上書き（文字列表現）。 */
  readonly overrides: Readonly<Record<string, string>>;
  /** マシンガン防止の微小ピッチ揺らぎ（半音、0 で無変調）。 */
  readonly pitchJitterSt: number;
}

const VARIANT_NAME_RE = /^[a-zA-Z0-9_-]+$/;

/** `--variant <name>` または `--variant <name>:k=v,k2=v2` を解釈する。 */
export function parseVariantFlags(rawList: readonly string[]): { variants: VariantSpec[]; error?: string } {
  const seen = new Set<string>();
  const variants: VariantSpec[] = [];
  for (const item of rawList) {
    const colon = item.indexOf(":");
    const name = (colon >= 0 ? item.slice(0, colon) : item).trim();
    if (!VARIANT_NAME_RE.test(name)) {
      return {
        variants: [],
        error: `バリアント名 "${name}" は英数字・ハイフン・アンダースコアだけで書きます（例: --variant small:pitch=1200）。`,
      };
    }
    if (seen.has(name)) {
      return { variants: [], error: `バリアント名 "${name}" が重複しています。` };
    }
    seen.add(name);
    const inlineOverrides: Record<string, string> = {};
    if (colon >= 0) {
      const body = item.slice(colon + 1).trim();
      if (body.length > 0) {
        for (const pair of body.split(",")) {
          const eq = pair.indexOf("=");
          if (eq <= 0) {
            return { variants: [], error: `--variant ${name} の "${pair}" は 名前=値 の形で書きます。` };
          }
          inlineOverrides[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
        }
      }
    }
    variants.push({ name, inlineOverrides });
  }
  return { variants };
}

export interface ResolvedVariantItem {
  readonly name: string | null;
  readonly overrides: Record<string, string>;
  readonly durationOverride?: number;
}

/** グラフ内 variants とコマンドライン上書きを統合して、レンダリング／評価対象のバリアント一覧を返す。 */
export function resolveVariantsForGraph(
  graph: CompiledGraph,
  baseOverrides: Readonly<Record<string, string>>,
  requested: readonly VariantSpec[],
  useAllGraphVariants = false,
): { items: ResolvedVariantItem[]; error?: string } {
  const graphVariants = graph.variants ?? {};
  const graphVariantAudio = graph.variantAudio ?? {};

  if (requested.length === 0) {
    if (useAllGraphVariants && Object.keys(graphVariants).length > 0) {
      // デフォルト（name: null）を先頭に含め、続けて定義済み全バリアントを展開する
      const items: ResolvedVariantItem[] = [{ name: null, overrides: { ...baseOverrides } }];
      for (const [name, ov] of Object.entries(graphVariants)) {
        const durOv = graphVariantAudio[name]?.duration;
        items.push({
          name,
          overrides: {
            ...baseOverrides,
            ...Object.fromEntries(Object.entries(ov).map(([k, v]) => [k, String(v)])),
          },
          ...(durOv !== undefined ? { durationOverride: durOv } : {}),
        });
      }
      return { items };
    }
    return { items: [{ name: null, overrides: { ...baseOverrides } }] };
  }

  const items: ResolvedVariantItem[] = [];
  for (const spec of requested) {
    const merged: Record<string, string> = { ...baseOverrides };
    let durationOverride: number | undefined = graphVariantAudio[spec.name]?.duration;
    const fromGraph = graphVariants[spec.name];
    if (fromGraph) {
      for (const [k, v] of Object.entries(fromGraph)) merged[k] = String(v);
    } else if (Object.keys(spec.inlineOverrides).length === 0) {
      const known = Object.keys(graphVariants);
      return {
        items: [],
        error: `グラフ内に variants."${spec.name}" がありません。${known.length > 0 ? `定義済み: ${known.join(", ")}。` : "param=値 を続けて指定するかグラフの variants に定義する。"}`,
      };
    }
    for (const [k, v] of Object.entries(spec.inlineOverrides)) {
      if (k === "audio.duration") {
        const d = Number(v);
        if (!Number.isFinite(d) || d < 0.01 || d > 30.0) {
          return {
            items: [],
            error: `--variant ${spec.name} の audio.duration="${v}" は 0.01〜30.0 の数値（秒）で指定します。`,
          };
        }
        durationOverride = d;
      } else {
        merged[k] = v;
      }
    }
    items.push({
      name: spec.name,
      overrides: merged,
      ...(durationOverride !== undefined ? { durationOverride } : {}),
    });
  }
  return { items };
}

/**
 * `--variations N` に対する決定的なバリエーション計画（seed 変更＋微小ピッチ揺らぎ）を生成する。
 * N <= 1 のときは原音 1 本（揺らぎ 0）。
 */
export function buildVariationPlans(
  graph: CompiledGraph,
  baseOverrides: Readonly<Record<string, string>>,
  count: number,
  pitchJitterMaxSt = 0.45,
): VariationPlan[] {
  if (count <= 1) {
    return [{ index: 0, suffix: "", overrides: { ...baseOverrides }, pitchJitterSt: 0 }];
  }

  const seedParam = graph.params.seed;
  const baseSeed =
    baseOverrides.seed !== undefined && Number.isInteger(Number(baseOverrides.seed))
      ? Number(baseOverrides.seed)
      : seedParam && seedParam.type === "int"
        ? Number(seedParam.value)
        : 1;
  const seedMin = seedParam?.min ?? 0;
  const seedMax = seedParam?.max ?? 999999;
  const seedSpan = Math.max(1, Math.floor(seedMax - seedMin + 1));

  const prng = new Prng(baseSeed, 0x56415201);
  const plans: VariationPlan[] = [];
  for (let i = 0; i < count; i++) {
    const suffix = `_${String(i + 1).padStart(2, "0")}`;
    const overrides: Record<string, string> = { ...baseOverrides };
    if (seedParam && seedParam.type === "int") {
      // 1 本目は元の seed、2 本目以降は決定的に非衝突な seed へ散らす
      const nextSeed = i === 0 ? baseSeed : seedMin + (((baseSeed - seedMin + i * 137) % seedSpan) + seedSpan) % seedSpan;
      overrides.seed = String(Math.round(nextSeed));
    }
    const pitchJitterSt =
      i === 0 || graph.audio.loop || pitchJitterMaxSt <= 0
        ? 0
        : Math.round(prng.nextBipolar() * pitchJitterMaxSt * 100) / 100;
    plans.push({ index: i, suffix, overrides, pitchJitterSt });
  }
  return plans;
}
