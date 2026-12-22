import type { AltHandlers, AltWarmer } from "../handler-types";
import { issuerRatings } from "../ratings/issuer";
import { AltBadRequest } from "../types";

export const handlers: AltHandlers = {
  "ratings.issuer": (params) => {
    const symbol = params.get("symbol")?.trim().toUpperCase();
    if (!symbol || !/^[A-Z0-9][A-Z0-9.-]{0,11}$/.test(symbol))
      throw new AltBadRequest("symbol is required.");
    return issuerRatings(symbol);
  },
};

export const warmers: AltWarmer[] = [];
