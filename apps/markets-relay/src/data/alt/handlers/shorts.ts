import type { AltHandlers, AltWarmer } from "../handler-types";
import { shortSorts } from "../market/short-types";
import {
  failsTop,
  shortTicker,
  shortTop,
  warmBorrow,
  warmShorts,
} from "../market/shorts";
import { AltBadRequest } from "../types";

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

export const handlers: AltHandlers = {
  "shorts.ticker": (p) => {
    const symbol = p.get("symbol")?.trim().toUpperCase();
    if (!symbol) throw new AltBadRequest("symbol is required.");
    return shortTicker(symbol);
  },
  "shorts.top": (p) => {
    const sort = p.get("sort") ?? "daysToCover";
    const match = shortSorts.find((item) => item === sort);
    if (!match)
      throw new AltBadRequest(`sort must be one of ${shortSorts.join(", ")}.`);
    return shortTop(
      match,
      integer(p, "limit", 50, 1, 200),
      integer(p, "minVolume", 500_000, 0, 1_000_000_000),
    );
  },
  "shorts.fails": (p) => failsTop(integer(p, "limit", 50, 1, 200)),
};

const minutes = (n: number) => n * 60_000;

export const warmers: AltWarmer[] = [
  { name: "ibkr-borrow", everyMs: minutes(20), run: warmBorrow },
  { name: "finra-short-interest", everyMs: minutes(360), run: warmShorts },
];
