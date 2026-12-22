import type { AltHandlers, AltWarmer } from "../handler-types";
import { optionFlow, warmFlow } from "../options/flow";
import { ivHistory, warmIvArchive } from "../options/iv";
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
  "options.iv": (params) => {
    const symbol = params.get("symbol")?.trim().toUpperCase();
    if (!symbol || !/^[A-Z0-9^][A-Z0-9.-]{0,11}$/.test(symbol))
      throw new AltBadRequest("symbol is required.");
    return ivHistory(symbol, integer(params, "days", 365, 1, 3650));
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
  { name: "options-flow", everyMs: 20 * 60_000, run: warmFlow },
];
