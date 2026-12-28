import type { SobraPaymentsQuery } from "@repo/schemas/sobra";
import { addDays } from "@/lib/dates";
import { createStore } from "@/lib/store";

export type PaymentsSearch = Partial<
  Omit<SobraPaymentsQuery, "offset" | "limit">
>;

export type PeriodChoice = SobraPaymentsQuery["period"] | "week" | "custom";
export type SortChoice = "newest" | "oldest" | "largest" | "smallest" | "shop";

export interface Span {
  from: string;
  to: string;
}

export interface Filters {
  period: PeriodChoice;
  /** Only read when `period` is `custom`. */
  custom: Span | null;
  flow: SobraPaymentsQuery["flow"];
  budget: string | null;
  category: string | null;
  account: string | null;
  min: number | null;
  max: number | null;
  sort: SortChoice;
}

export const noFilters: Filters = {
  period: "this",
  custom: null,
  flow: "spending",
  budget: null,
  category: null,
  account: null,
  min: null,
  max: null,
  sort: "newest",
};

/** Kept outside the screen: other tabs open Spending already filtered. */
export const filterStore = createStore<Filters>(noFilters);
export const searchStore = createStore("");

const SORTS: Record<SortChoice, Pick<SobraPaymentsQuery, "sort" | "dir">> = {
  newest: { sort: "date", dir: "desc" },
  oldest: { sort: "date", dir: "asc" },
  largest: { sort: "amount", dir: "desc" },
  smallest: { sort: "amount", dir: "asc" },
  shop: { sort: "shop", dir: "asc" },
};

export function byDate(sort: SortChoice): boolean {
  return SORTS[sort].sort === "date";
}

/** The dates a choice of days covers; null for the server's own periods. */
export function spanOf(filters: Filters, today: string): Span | null {
  if (filters.period === "week") return { from: addDays(today, -6), to: today };
  return filters.period === "custom" ? filters.custom : null;
}

export function toSearch(
  filters: Filters,
  { today, q, day }: { today: string; q: string; day: Span | null },
): PaymentsSearch {
  const span = spanOf(filters, today);
  const picked = day ?? span;
  return {
    ...SORTS[filters.sort],
    period:
      filters.period === "week" || filters.period === "custom"
        ? "all"
        : filters.period,
    from: picked?.from,
    to: picked?.to,
    q: q.trim() || undefined,
    flow: filters.flow,
    budget: filters.budget ?? undefined,
    category: filters.category ?? undefined,
    account: filters.account ?? undefined,
    min: filters.min ?? undefined,
    max: filters.max ?? undefined,
  };
}

export function countFilters(filters: Filters): number {
  return (Object.keys(noFilters) as (keyof Filters)[]).filter(
    (key) => key !== "custom" && filters[key] !== noFilters[key],
  ).length;
}
