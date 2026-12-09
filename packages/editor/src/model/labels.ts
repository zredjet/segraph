// ノード種別・カテゴリ・パラメータ説明文の GUI 表示ラベル（ノード定義から自動導出）。

const CATEGORY_LABELS: Record<string, string> = {
  osc: "発振器",
  noise: "ノイズ",
  phys: "物理モデル",
  seq: "シーケンス",
  grain: "グラニュラー",
  audio: "音声入力",
  env: "エンベロープ",
  filter: "フィルタ",
  distort: "歪み・質感",
  mod: "変調",
  pitch: "ピッチ",
  time: "時間演出",
  spectral: "スペクトル",
  space: "空間・ステレオ",
  dyn: "ダイナミクス",
  mix: "ミックス",
  part: "部品",
  output: "出力",
};

const CATEGORY_COLORS: Record<string, string> = {
  osc: "#38bdf8",
  noise: "#60a5fa",
  phys: "#a78bfa",
  seq: "#f472b6",
  grain: "#06b6d4",
  audio: "#2dd4bf",
  env: "#fbbf24",
  filter: "#34d399",
  distort: "#fb7185",
  mod: "#c084fc",
  pitch: "#818cf8",
  time: "#eab308",
  spectral: "#e879f9",
  space: "#22d3ee",
  dyn: "#f97316",
  mix: "#94a3b8",
  part: "#ec4899",
  output: "#10b981",
};

export const CATEGORY_ORDER = [
  "osc",
  "noise",
  "phys",
  "seq",
  "grain",
  "audio",
  "env",
  "filter",
  "distort",
  "mod",
  "pitch",
  "time",
  "spectral",
  "space",
  "dyn",
  "mix",
  "part",
  "output",
] as const;

export function nodeCategory(type: string): string {
  const dot = type.indexOf(".");
  return dot >= 0 ? type.slice(0, dot) : type;
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function categoryColor(type: string): string {
  return CATEGORY_COLORS[nodeCategory(type)] ?? "#64748b";
}

/** doc の最初の 1 文（末尾かっこ書き除く）を GUI 項目名にする（SPEC 7 章）。 */
export function shortLabel(doc: string): string {
  const cut = doc.split(/[。．]/)[0] ?? doc;
  const cleaned = cut.replace(/[（(][^）)]*[）)]\s*$/, "").trim();
  return cleaned || doc;
}

/** ノード summary の 1 行要約。 */
export function shortSummary(summary: string): string {
  const first = summary.split(/[。．]/)[0] ?? summary;
  return first.length > 48 ? `${first.slice(0, 47)}…` : first;
}
