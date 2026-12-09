// 位置（layout）のないノードの決定的自動配置（左→右の信号フロー段組み）。

export interface LayoutNode {
  id: string;
  inputs: readonly string[];
}

export type Position = readonly [number, number];

export interface LayoutOptions {
  /** ノードの大きさ `[幅, 高さ]`。既定は 180×120。 */
  size?: (id: string) => readonly [number, number];
  /** 段と段の間隔。既定は 56。 */
  columnGap?: number;
  /** 同じ段のノードの間隔。既定は 28。 */
  rowGap?: number;
}

const DEFAULT_SIZE: readonly [number, number] = [180, 120];

/** 全ノードの位置を返す。fixed にあるノードはその位置を維持し、ないノードだけ自動配置する。 */
export function autoLayout(
  nodes: readonly LayoutNode[],
  fixed: Readonly<Record<string, Position>> = {},
  options: LayoutOptions = {},
): Record<string, [number, number]> {
  const sizeOf = options.size ?? (() => DEFAULT_SIZE);
  const columnGap = options.columnGap ?? 56;
  const rowGap = options.rowGap ?? 28;

  const ids = nodes.map((node) => node.id);
  const known = new Set(ids);
  const fileOrder = new Map(ids.map((id, index) => [id, index]));
  const inputs = new Map(
    nodes.map((node) => [node.id, [...new Set(node.inputs)].filter((id) => known.has(id) && id !== node.id)]),
  );
  const consumers = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const id of ids) for (const source of inputs.get(id)!) consumers.get(source)!.push(id);

  // 出力側からの深さで段を決める（使う側のすぐ左に置くと線が短くなる）
  const fromSink = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (id: string): number => {
    const cached = fromSink.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let value = 0;
    for (const consumer of consumers.get(id)!) value = Math.max(value, depth(consumer) + 1);
    visiting.delete(id);
    fromSink.set(id, value);
    return value;
  };
  const deepest = Math.max(0, ...ids.map(depth));
  const columns: string[][] = Array.from({ length: deepest + 1 }, () => []);
  for (const id of ids) columns[deepest - depth(id)]!.push(id);

  // 段の中の並びを接続先の平均位置で整列（交差低減）
  const rowOf = new Map<string, number>();
  for (const column of columns) column.forEach((id, row) => rowOf.set(id, row));
  const sortBy = (column: string[], neighbors: (id: string) => readonly string[]): void => {
    const key = new Map(
      column.map((id) => {
        const rows = neighbors(id).map((other) => rowOf.get(other)!);
        return [id, rows.length === 0 ? rowOf.get(id)! : rows.reduce((sum, row) => sum + row, 0) / rows.length];
      }),
    );
    column.sort((a, b) => key.get(a)! - key.get(b)! || fileOrder.get(a)! - fileOrder.get(b)!);
    column.forEach((id, row) => rowOf.set(id, row));
  };
  for (let round = 0; round < 2; round++) {
    for (let c = columns.length - 2; c >= 0; c--) sortBy(columns[c]!, (id) => consumers.get(id)!);
    for (let c = 1; c < columns.length; c++) sortBy(columns[c]!, (id) => inputs.get(id)!);
  }

  const auto: Record<string, [number, number]> = {};
  const columnWidth = columns.map((column) => Math.max(0, ...column.map((id) => sizeOf(id)[0])));
  const columnHeight = columns.map(
    (column) => column.reduce((sum, id) => sum + sizeOf(id)[1], 0) + rowGap * Math.max(0, column.length - 1),
  );
  const tallest = Math.max(0, ...columnHeight);
  let x = 0;
  columns.forEach((column, c) => {
    let y = Math.round((tallest - columnHeight[c]!) / 2);
    for (const id of column) {
      auto[id] = [x, y];
      y += sizeOf(id)[1] + rowGap;
    }
    x += columnWidth[c]! + columnGap;
  });

  const inOrder = (positions: Record<string, [number, number]>): Record<string, [number, number]> =>
    Object.fromEntries(ids.map((id) => [id, positions[id]!]));
  const fixedIds = ids.filter((id) => Object.hasOwn(fixed, id));
  if (fixedIds.length === 0) return inOrder(auto);

  const result: Record<string, [number, number]> = { ...auto };
  for (const id of fixedIds) result[id] = [Math.round(fixed[id]![0]), Math.round(fixed[id]![1])];
  return inOrder(result);
}
