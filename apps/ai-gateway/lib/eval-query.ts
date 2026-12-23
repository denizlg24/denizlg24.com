import { parseSort, type SortState } from "@repo/console/sort";

export const RESULT_PAGE = 50;

export const RESULT_SHOWS = ["low", "error", "good"] as const;
export type ResultShow = (typeof RESULT_SHOWS)[number];
export const COMPARE_SHOWS = ["worse", "better", "differs"] as const;
export type CompareShow = (typeof COMPARE_SHOWS)[number];

interface ListQuery<S extends string> {
  q: string;
  show: S[];
  page: number;
}

export interface ResultQuery extends ListQuery<ResultShow> {
  /** `item`, `time`, or the name of a score. */
  sort: SortState<string>;
}
export type CompareQuery = ListQuery<CompareShow>;

function parseList<S extends string>(
  params: URLSearchParams,
  shows: readonly S[],
): ListQuery<S> {
  const wanted = params.getAll("show");
  const page = Number(params.get("page"));
  return {
    q: (params.get("q") ?? "").trim().slice(0, 200),
    show: shows.filter((show) => wanted.includes(show)),
    page: Number.isSafeInteger(page) && page > 0 ? Math.min(page, 10_000) : 0,
  };
}

/** The results list of one run; `scores` are the names it can sort by. */
export function parseResultQuery(
  params: URLSearchParams,
  scores: readonly string[],
): ResultQuery {
  return {
    ...parseList(params, RESULT_SHOWS),
    sort: parseSort(params.get("sort") ?? "", ["item", "time", ...scores], {
      key: "item",
      desc: false,
    }),
  };
}

export function parseCompareQuery(params: URLSearchParams): CompareQuery {
  return parseList(params, COMPARE_SHOWS);
}
