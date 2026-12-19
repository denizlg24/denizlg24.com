export interface SortState<K extends string> {
  key: K;
  desc: boolean;
}

/** `name` -> ascending, `-modified` -> descending; unknown keys fall back. */
export function parseSort<K extends string>(
  raw: string,
  keys: readonly K[],
  fallback: SortState<K>,
): SortState<K> {
  const desc = raw.startsWith("-");
  const name = desc ? raw.slice(1) : raw;
  const key = keys.find((candidate) => candidate === name);
  return key === undefined ? fallback : { key, desc };
}

export function formatSort<K extends string>(state: SortState<K>): string {
  return state.desc ? `-${state.key}` : state.key;
}

/** Clicking the sorted column flips it; another column starts at its natural direction. */
export function toggleSort<K extends string>(
  current: SortState<K>,
  key: K,
  descendingFirst: readonly K[] = [],
): SortState<K> {
  if (current.key === key) return { key, desc: !current.desc };
  return { key, desc: descendingFirst.includes(key) };
}

type SortValue = string | number | null;

/** Nulls last in either direction; ties keep input order. */
export function sortRows<T, K extends string>(
  rows: readonly T[],
  state: SortState<K>,
  value: (row: T, key: K) => SortValue,
): T[] {
  return rows
    .map((row, index) => ({ row, index, sortValue: value(row, state.key) }))
    .sort((a, b) => {
      if (a.sortValue === null || b.sortValue === null) {
        if (a.sortValue === b.sortValue) return a.index - b.index;
        return a.sortValue === null ? 1 : -1;
      }
      const order =
        typeof a.sortValue === "number" && typeof b.sortValue === "number"
          ? a.sortValue - b.sortValue
          : String(a.sortValue).localeCompare(String(b.sortValue));
      return (state.desc ? -order : order) || a.index - b.index;
    })
    .map(({ row }) => row);
}
