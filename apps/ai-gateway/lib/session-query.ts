import type { SortState } from "@repo/console/sort";

export const SESSION_SORTS = [
  "last",
  "turns",
  "input",
  "output",
  "cost",
  "span",
] as const;
export type SessionSort = (typeof SESSION_SORTS)[number];
export const DEFAULT_SESSION_SORT: SortState<SessionSort> = {
  key: "last",
  desc: true,
};
export const SESSION_PAGE = 50;

/** The number of the first turn shown when only the newest of `total` are. */
export function firstTurnNumber(total: number, shown: number): number {
  return Math.max(0, total - shown) + 1;
}
