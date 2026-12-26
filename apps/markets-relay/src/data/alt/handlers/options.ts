import type { AltHandlers, AltWarmer } from "../handler-types";
import { ivBoard, optionHistory, seedIvHistory } from "../options/board";
import { contractsBefore } from "../options/day";
import { optionFlow, warmFlow } from "../options/flow";
import { ivHistory, warmIvArchive } from "../options/iv";
import {
  optionTape,
  optionTapeMarket,
  type TapeFilter,
  tapeSources,
  warmTape,
} from "../options/tape/service";
import { AltBadRequest, AltUnavailable } from "../types";

function integer(
  params: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
) {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new AltBadRequest(
      `${name} must be an integer from ${min} to ${max}.`,
    );
  return value;
}

function symbolParam(params: URLSearchParams) {
  const symbol = params.get("symbol")?.trim().toUpperCase();
  if (!symbol || !/^[A-Z0-9^][A-Z0-9.-]{0,11}$/.test(symbol))
    throw new AltBadRequest("symbol is required.");
  return symbol;
}

function oneOf<T extends string>(
  params: URLSearchParams,
  name: string,
  allowed: readonly [T, ...T[]],
): T {
  const raw = params.get(name) || allowed[0];
  const found = allowed.find((item) => item === raw);
  if (!found)
    throw new AltBadRequest(`${name} must be one of ${allowed.join(", ")}.`);
  return found;
}

const tapeFilter = (params: URLSearchParams): TapeFilter => ({
  minPremium: integer(params, "minPremium", 0, 0, 1_000_000_000),
  minDays: integer(params, "minDays", 0, 0, 5_000),
  maxDays: integer(params, "maxDays", 5_000, 0, 5_000),
  side: oneOf(params, "side", ["all", "call", "put"]),
  aggressor: oneOf(params, "aggressor", ["all", "buy", "sell"]),
  kind: oneOf(params, "kind", ["all", "sweep", "block", "single", "multi"]),
  sort: oneOf(params, "sort", ["time", "premium"]),
  limit: integer(params, "limit", 200, 1, 10_000),
});

export const handlers: AltHandlers = {
  /** Licensed for personal use: callers decide who may read `options.tape*`. */
  "options.tape": (params) => {
    const date = params.get("date") || null;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))
      throw new AltBadRequest("date is YYYY-MM-DD.");
    return optionTape(
      symbolParam(params),
      params.get("contract") || null,
      date,
      tapeFilter(params),
    );
  },
  "options.tape.sources": async () => ({
    data: tapeSources(),
    source: "Relay configuration",
    asOf: null,
    fetchedAt: Date.now(),
    stale: false,
  }),
  "options.tape.market": (params) => optionTapeMarket(tapeFilter(params)),
  "options.iv": (params) =>
    ivHistory(symbolParam(params), integer(params, "days", 365, 1, 3650)),
  "options.history": (params) =>
    optionHistory(symbolParam(params), integer(params, "days", 365, 1, 3650)),
  "options.board": () => ivBoard(),
  /** The chain as archived on the last session before `before`, for open-interest changes. */
  "options.contracts": async (params) => {
    const before = params.get("before") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(before))
      throw new AltBadRequest("before is a date.");
    const found = await contractsBefore(symbolParam(params), before);
    if (!found)
      throw new AltUnavailable("No earlier chain is archived.", 404, false);
    return {
      data: found,
      source: "relay archive of Yahoo Finance chains",
      asOf: found.date,
      fetchedAt: Date.now(),
      stale: false,
    };
  },
  "options.flow": (params) => {
    const side = params.get("side") || "all";
    if (side !== "all" && side !== "call" && side !== "put")
      throw new AltBadRequest("side must be all, call or put.");
    return optionFlow({
      limit: integer(params, "limit", 100, 1, 500),
      minPremium: integer(params, "minPremium", 0, 0, 1_000_000_000),
      side,
    });
  },
};

export const warmers: AltWarmer[] = [
  { name: "options-iv", everyMs: 30 * 60_000, run: warmIvArchive },
  { name: "options-seed", everyMs: 30 * 60_000, run: seedIvHistory },
  { name: "options-flow", everyMs: 20 * 60_000, run: warmFlow },
  { name: "options-tape", everyMs: 60_000, run: warmTape },
];
