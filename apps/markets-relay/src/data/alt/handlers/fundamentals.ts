import {
  factsFor,
  metricsSnapshot,
  warmFundamentals,
} from "../fundamentals/build";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { AltBadRequest } from "../types";

const MAX_SYMBOLS = 600;
const MAX_TAGS = 120;
const items = (params: URLSearchParams, name: string) => [
  ...new Set(
    (params.get(name) ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  ),
];

export const handlers: AltHandlers = {
  /** `symbols` and `tags` are comma lists, `since` a year. */
  "sec.facts": (params) => {
    const symbols = items(params, "symbols").map((item) => item.toUpperCase());
    const tags = items(params, "tags");
    const since = params.get("since") ?? "2009";
    if (symbols.length > MAX_SYMBOLS || tags.length > MAX_TAGS)
      throw new AltBadRequest(
        `At most ${MAX_SYMBOLS} symbols and ${MAX_TAGS} tags.`,
      );
    if (tags.some((tag) => !/^[A-Za-z0-9_]{2,200}$/.test(tag)))
      throw new AltBadRequest("tags are XBRL element names.");
    if (!/^\d{4}$/.test(since)) throw new AltBadRequest("since is a year.");
    return factsFor(symbols, tags, since);
  },
  "fundamentals.metrics": () => metricsSnapshot(),
};

export const warmers: AltWarmer[] = [
  { name: "sec-fundamentals", everyMs: 30 * 60_000, run: warmFundamentals },
];
