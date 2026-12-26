import type { TapeBands, TapeOrder } from "./types";

const NEAR_ASK = 0.55;
const NEAR_BID = 0.45;

type Judged = Pick<
  TapeOrder,
  "premium" | "price" | "bid" | "ask" | "aggressor" | "multiLeg" | "averaged"
>;

/** Where a trade met the spread. */
function bandOf(order: Judged): Exclude<keyof TapeBands, "exact"> {
  const { aggressor, multiLeg, price, bid, ask } = order;
  if (multiLeg) return "spreads";
  if (aggressor === "buy") return "ask";
  if (aggressor === "sell") return "bid";
  if (aggressor === null || !(ask > bid)) return "unknown";
  // Rounded, or cent prices miss the exact edges by a hair.
  const place = Number(((price - bid) / (ask - bid)).toFixed(9));
  return place > NEAR_ASK ? "nearAsk" : place < NEAR_BID ? "nearBid" : "middle";
}

export function bandsOf(orders: Judged[]): TapeBands {
  const bands: TapeBands = {
    ask: 0,
    nearAsk: 0,
    middle: 0,
    nearBid: 0,
    bid: 0,
    unknown: 0,
    spreads: 0,
    exact: 0,
  };
  for (const order of orders) {
    const band = bandOf(order);
    bands[band] += order.premium;
    if (band !== "spreads" && band !== "unknown" && !order.averaged)
      bands.exact += order.premium;
  }
  return bands;
}
