import { etfFlows } from "../etf/fund";
import type { AltHandlers, AltWarmer } from "../handler-types";
import { AltBadRequest } from "../types";

export const handlers: AltHandlers = {
  "etf.flows": (params) => {
    const symbol = params.get("symbol")?.trim().toUpperCase();
    if (!symbol || !/^[A-Z0-9][A-Z0-9.-]{0,9}$/.test(symbol))
      throw new AltBadRequest("symbol is required.");
    return etfFlows(symbol);
  },
};

export const warmers: AltWarmer[] = [];
