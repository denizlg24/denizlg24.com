import {
  dividendDay,
  earningsDay,
  economicWeek,
  seasonPreview,
} from "../calendar/finviz";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { AltBadRequest } from "../types";

function date(params: URLSearchParams) {
  const value = params.get("date") ?? "";
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  )
    throw new AltBadRequest("date must be YYYY-MM-DD.");
  return value;
}

export const handlers: AltHandlers = {
  "calendar.season": () => seasonPreview(),
  "calendar.earnings": (p) => earningsDay(date(p)),
  "calendar.economic": (p) => economicWeek(date(p)),
  "calendar.dividends": (p) => dividendDay(date(p)),
};

/** Nightly copies archive how the estimates move into a season. */
export const warmers: AltWarmer[] = [
  { name: "earnings-season", everyMs: 6 * 3_600_000, run: seasonPreview },
];
