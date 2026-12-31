import type {
  FedPath,
  MacroPoint,
  MarginRow,
  NowcastPoint,
  NowcastQuarter,
  Revision,
  TokenWeek,
} from "./alt/macro/types";

const DAY = 86_400_000;

export const historyRanges = ["1Y", "3Y", "5Y", "10Y", "Max"] as const;
export type HistoryRange = (typeof historyRanges)[number];
const rangeYears: Record<HistoryRange, number> = {
  "1Y": 1,
  "3Y": 3,
  "5Y": 5,
  "10Y": 10,
  Max: 100,
};

const yearsBefore = (date: string, years: number) =>
  `${Number(date.slice(0, 4)) - years}${date.slice(4)}`;

/** Counted back from the last reading, so a slow series keeps its full window. */
export function within(points: MacroPoint[], range: HistoryRange) {
  const last = points.at(-1);
  if (!last) return [];
  const from = yearsBefore(last[0], rangeYears[range]);
  return points.filter(([date]) => date >= from);
}

/** The last value at least `days` old, unless the nearest one is far older still. */
export function before(points: MacroPoint[], days: number, slack = 45) {
  const last = points.at(-1);
  if (!last) return null;
  const at = Date.parse(last[0]) - days * DAY;
  const hit = points.findLast(([date]) => Date.parse(date) <= at);
  return hit && at - Date.parse(hit[0]) <= slack * DAY ? hit[1] : null;
}

/** Each reading less the one a year earlier. */
export function yearChange(points: MacroPoint[]): MacroPoint[] {
  let start = 0;
  return points.flatMap(([date, value], i): MacroPoint[] => {
    const target = yearsBefore(date, 1);
    while (start < i && points[start + 1][0] <= target) start++;
    const prior = points[start];
    const near =
      prior[0] <= target &&
      Date.parse(target) - Date.parse(prior[0]) <= 20 * DAY;
    return near ? [[date, value - prior[1]]] : [];
  });
}

export type Standing = {
  low: number;
  high: number;
  mean: number;
  deviation: number;
  /** Share of readings at or below the last one, 0 to 100. */
  percentile: number;
  /** Standard deviations from the mean; null when nothing moved. */
  z: number | null;
};
export function standing(points: MacroPoint[]): Standing | null {
  const last = points.at(-1);
  if (!last) return null;
  const values = points.map(([, value]) => value);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const low = Math.min(...values);
  const high = Math.max(...values);
  // Rounding in the mean gives a flat series a tiny spread, so test the ends.
  const deviation =
    low === high
      ? 0
      : Math.sqrt(
          values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
            values.length,
        );
  return {
    low,
    high,
    mean,
    deviation,
    percentile:
      (values.filter((value) => value <= last[1]).length / values.length) * 100,
    z: deviation > 0 ? (last[1] - mean) / deviation : null,
  };
}

export function zScores(points: MacroPoint[]): MacroPoint[] {
  const stats = standing(points);
  if (!stats || stats.deviation === 0) return [];
  return points.map(([date, value]) => [
    date,
    (value - stats.mean) / stats.deviation,
  ]);
}

/** The last reading in each calendar month. */
export const byMonth = (points: MacroPoint[]) =>
  new Map(points.map(([date, value]) => [date.slice(0, 7), value]));

const addMonths = (month: string, count: number) => {
  const index =
    Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
};

const flat = (values: number[]) => values.every((value) => value === values[0]);

function correlation(pairs: [number, number][]) {
  if (flat(pairs.map(([a]) => a)) || flat(pairs.map(([, b]) => b))) return null;
  const n = pairs.length;
  const meanA = pairs.reduce((sum, [a]) => sum + a, 0) / n;
  const meanB = pairs.reduce((sum, [, b]) => sum + b, 0) / n;
  let both = 0;
  let varA = 0;
  let varB = 0;
  for (const [a, b] of pairs) {
    both += (a - meanA) * (b - meanB);
    varA += (a - meanA) ** 2;
    varB += (b - meanB) ** 2;
  }
  return both / Math.sqrt(varA * varB);
}

export type Lag = { lag: number; correlation: number; months: number };
const MIN_PAIRS = 16;

/**
 * How closely `first` tracks `second` read `lag` months later. The best lag
 * above zero means the first series tends to move ahead of the second.
 */
export function leadLag(
  first: MacroPoint[],
  second: MacroPoint[],
  reach = 18,
): Lag[] {
  const a = byMonth(first);
  const b = byMonth(second);
  return Array.from({ length: reach * 2 + 1 }, (_, i) => i - reach).flatMap(
    (lag) => {
      const pairs = [...a].flatMap(([month, value]): [number, number][] => {
        const other = b.get(addMonths(month, lag));
        return other === undefined ? [] : [[value, other]];
      });
      const value = pairs.length >= MIN_PAIRS ? correlation(pairs) : null;
      return value === null
        ? []
        : [{ lag, correlation: value, months: pairs.length }];
    },
  );
}

export const strongest = (lags: Lag[]) =>
  lags.reduce<Lag | null>(
    (best, row) =>
      !best || Math.abs(row.correlation) > Math.abs(best.correlation)
        ? row
        : best,
    null,
  );

/** The chances of each decision that one meeting's priced move implies. */
export function moveOdds(from: number, to: number) {
  const steps = (to - from) / 0.25;
  const moved = Math.min(1, Math.abs(steps));
  return {
    cut: steps < 0 ? moved : 0,
    hold: 1 - moved,
    hike: steps > 0 ? moved : 0,
  };
}

/** The decision each meeting prices on its own, next to the total expected by then. */
export const decisions = (path: FedPath) =>
  path.meetings.map((meeting, i) => {
    const from = i ? path.meetings[i - 1].rate : path.effective;
    return {
      date: meeting.date,
      rate: meeting.rate,
      total: (meeting.rate - path.effective) * 100,
      odds: moveOdds(from, meeting.rate),
      kalshi: path.kalshi.find((row) => row.date === meeting.date) ?? null,
    };
  });

export const targetRange = (path: FedPath, steps: number) => {
  const low = path.target.low + steps * 0.25;
  return `${low.toFixed(2)}–${(low + path.target.high - path.target.low).toFixed(2)}`;
};

/** The path as it was priced on the last day at least `days` before the latest. */
export function pathBefore(path: FedPath, days: number) {
  const last = path.history.at(-1);
  if (!last) return null;
  const at = Date.parse(last.date) - days * DAY;
  return (
    path.history.findLast(
      (row) =>
        Date.parse(row.date) <= at && row.rates.some((rate) => rate !== null),
    ) ?? null
  );
}

export type Verdict = {
  quarter: string;
  forecast: number;
  actual: number;
  error: number;
};
/** The last forecast before each quarter's first official estimate. */
export function trackRecord(quarters: NowcastQuarter[]): Verdict[] {
  return quarters.flatMap(({ quarter, points, actual }) => {
    const last = actual && points.findLast((row) => row.date <= actual.date);
    return last
      ? [
          {
            quarter,
            forecast: last.value,
            actual: actual.value,
            error: actual.value - last.value,
          },
        ]
      : [];
  });
}
/** The middle miss, ignoring sign: 2020's quarters would swamp an average. */
export function typicalMiss(record: Verdict[]) {
  if (!record.length) return null;
  const misses = record.map((row) => Math.abs(row.error)).sort((a, b) => a - b);
  const middle = Math.floor(misses.length / 2);
  return misses.length % 2
    ? misses[middle]
    : (misses[middle - 1] + misses[middle]) / 2;
}

export type NowcastMove = NowcastPoint & { move: number | null };
export const nowcastMoves = (points: NowcastPoint[]): NowcastMove[] =>
  points.map((point, i) => ({
    ...point,
    move: i ? point.value - points[i - 1].value : null,
  }));

export type MarginView = {
  date: string;
  debt: number;
  stocks: number | null;
  /** Percent over twelve months. */
  debtGrowth: number | null;
  stocksGrowth: number | null;
  /** Debt over free credit. */
  leverage: number | null;
};
export function marginView(rows: MarginRow[]): MarginView[] {
  const byKey = new Map(rows.map((row) => [row.month, row]));
  const growth = (now: number | null, then: number | null | undefined) =>
    now !== null && then ? (now / then - 1) * 100 : null;
  return rows.map((row) => {
    const prior = byKey.get(addMonths(row.month, -12));
    return {
      date: `${row.month}-01`,
      debt: row.debt,
      stocks: row.stocks,
      debtGrowth: growth(row.debt, prior?.debt),
      stocksGrowth: growth(row.stocks, prior?.stocks),
      leverage: row.credit > 0 ? row.debt / row.credit : null,
    };
  });
}

/** The labs with the most tokens over the last month of weeks, then everyone else as "Other". */
export function labShares(weeks: TokenWeek[], count = 7) {
  const recent = new Map<string, number>();
  for (const week of weeks.slice(-4))
    for (const row of week.models)
      recent.set(row.lab, (recent.get(row.lab) ?? 0) + row.tokens);
  const labs = [...recent]
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(([lab]) => lab);
  return {
    labs,
    rows: weeks.map((week) => {
      const tokens: Record<string, number> = Object.fromEntries(
        labs.map((lab) => [lab, 0]),
      );
      for (const row of week.models)
        if (row.lab in tokens) tokens[row.lab] += row.tokens;
      const named = Object.values(tokens).reduce(
        (sum, value) => sum + value,
        0,
      );
      return {
        date: week.week,
        total: week.total,
        tokens,
        other: Math.max(0, week.total - named),
      };
    }),
  };
}

export type SectorRevision = {
  sector: string;
  companies: number;
  up: number;
  down: number;
  /** Raises less cuts over all changes, percent. */
  breadth: number | null;
  /** Weighted by market cap, percent. */
  change90: number | null;
};
export function revisionsBySector(rows: Revision[]): SectorRevision[] {
  const sectors = new Map<string, Revision[]>();
  for (const row of rows)
    sectors.set(row.sector, [...(sectors.get(row.sector) ?? []), row]);
  return [...sectors]
    .map(([sector, members]) => {
      const up = members.reduce((sum, row) => sum + row.up, 0);
      const down = members.reduce((sum, row) => sum + row.down, 0);
      const known = members.flatMap((row) =>
        row.change90 === null
          ? []
          : [{ change: row.change90, weight: row.marketCap }],
      );
      const weight = known.reduce((sum, row) => sum + row.weight, 0);
      return {
        sector,
        companies: members.length,
        up,
        down,
        breadth: up + down ? ((up - down) / (up + down)) * 100 : null,
        change90: weight
          ? known.reduce((sum, row) => sum + row.change * row.weight, 0) /
            weight
          : null,
      };
    })
    .sort((a, b) => (b.breadth ?? -101) - (a.breadth ?? -101));
}
