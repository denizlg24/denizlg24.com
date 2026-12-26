import {
  aggressorOf,
  CONTRACT_SIZE,
  isBlock,
  isCancel,
  isMultiLeg,
  isSweep,
} from "./classify";
import type {
  Fill,
  TapeContract,
  TapeFlow,
  TapeOrder,
  TapeSummary,
} from "./types";

/** A sweep reaches its exchanges over a few hundred milliseconds. */
const SWEEP_WINDOW_MS = 300;
const KEEP_RECENT = 1_500;
const KEEP_AT_MOST = 12_000;
const FIRST_FLOOR = 10_000;

const emptyFlow = (): TapeFlow => ({
  callBuy: 0,
  callSell: 0,
  putBuy: 0,
  putSell: 0,
  unsigned: 0,
  multiLeg: 0,
});

type Held = Omit<TapeOrder, "id" | "time" | "exchanges"> & {
  ms: number;
  lastMs: number;
  sequence: number;
  condition: number;
  venue: number;
  /** Only once a second exchange joins: most orders have one. */
  venues: Set<number> | null;
};

/** A cell cut out of a CSV keeps the whole reply in memory; a copy does not. */
const copy = (text: string) => Buffer.from(text).toString();

const flowKey = ({
  side,
  aggressor,
  multiLeg,
}: Pick<TapeOrder, "side" | "aggressor" | "multiLeg">): keyof TapeFlow => {
  if (multiLeg) return "multiLeg";
  if (aggressor !== "buy" && aggressor !== "sell") return "unsigned";
  if (side === "call") return aggressor === "buy" ? "callBuy" : "callSell";
  return aggressor === "buy" ? "putBuy" : "putSell";
};

/** Midnight in New York on a date, as an instant. */
export function midnight(date: string) {
  const noon = new Date(`${date}T12:00:00Z`);
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(noon),
  );
  return Date.parse(`${date}T00:00:00Z`) + (12 - hour) * 3_600_000;
}

/**
 * One session's trades of a symbol or contract, added up as they arrive.
 * Totals cover every trade; the list keeps the latest orders and the larger
 * older ones, unless `keepAll`.
 */
export class Tape {
  readonly summary: TapeSummary = {
    flow: emptyFlow(),
    volume: 0,
    premium: 0,
    callVolume: 0,
    putVolume: 0,
    sweepPremium: 0,
    blockPremium: 0,
    trades: 0,
  };
  listedFrom = 0;
  private readonly start: number;
  private orders: Held[] = [];
  private readonly open = new Map<string, Held>();
  private readonly minutes = new Map<number, TapeFlow>();
  private readonly contracts = new Map<string, TapeContract>();
  private seen = new Map<string, number>();
  /** Cancels whose print has not arrived; sources may send the latest first. */
  private early: Fill[] = [];

  constructor(
    readonly session: string,
    private readonly keepAll = false,
    /** Off when times are too coarse to tell one order's fills from another's. */
    private readonly joinFills = true,
  ) {
    this.start = midnight(session);
  }

  instant(ms: number) {
    return new Date(this.start + ms).toISOString();
  }

  /** Adds trades in any order; ones already added are skipped. */
  ingest(fills: Fill[]) {
    const fresh = fills
      .filter((fill) => {
        const key = `${fill.contract}|${fill.ms}|${fill.sequence}|${fill.exchange}`;
        if (this.seen.has(key)) return false;
        this.seen.set(key, fill.ms);
        return true;
      })
      .sort((a, b) => a.ms - b.ms || a.sequence - b.sequence);
    for (const fill of fresh)
      if (isCancel(fill.condition)) this.cancel(fill);
      else this.add(fill);
    const early = this.early.sort((a, b) => a.ms - b.ms);
    this.early = [];
    for (const fill of early) this.cancel(fill);
    this.prune();
  }

  /** Forgets which trades were seen before `ms`; nothing earlier is asked for again. */
  settle(ms: number) {
    this.seen = new Map([...this.seen].filter(([, at]) => at >= ms));
  }

  private add(fill: Fill) {
    const { summary } = this;
    const premium = fill.price * fill.size * CONTRACT_SIZE;
    const aggressor =
      fill.aggressor === undefined ? aggressorOf(fill) : fill.aggressor;
    const sweep = isSweep(fill.condition);
    const block = isBlock(fill.size, premium);
    const multiLeg = isMultiLeg(fill.condition);
    const { side, strike } = fill;
    this.count({ side, aggressor, multiLeg }, fill.ms, premium);
    summary.trades += 1;
    summary.volume += fill.size;
    summary.premium += premium;
    summary[side === "call" ? "callVolume" : "putVolume"] += fill.size;
    if (sweep) summary.sweepPremium += premium;
    if (block) summary.blockPremium += premium;

    const totals = this.contracts.get(fill.contract) ?? {
      contract: copy(fill.contract),
      side,
      strike,
      expiry: copy(fill.expiry),
      volume: 0,
      premium: 0,
      buyVolume: 0,
      sellVolume: 0,
      sweeps: 0,
      last: fill.price,
    };
    totals.volume += fill.size;
    totals.premium += premium;
    if (!multiLeg && aggressor === "buy") totals.buyVolume += fill.size;
    if (!multiLeg && aggressor === "sell") totals.sellVolume += fill.size;
    totals.last = fill.price;
    const { contract, expiry } = totals;
    this.contracts.set(contract, totals);

    const held = this.open.get(contract);
    if (
      this.joinFills &&
      held &&
      held.condition === fill.condition &&
      held.aggressor === aggressor &&
      fill.ms - held.lastMs <= (sweep ? SWEEP_WINDOW_MS : 0)
    ) {
      const size = held.size + fill.size;
      held.price = (held.price * held.size + fill.price * fill.size) / size;
      held.size = size;
      held.premium += premium;
      held.lastMs = fill.ms;
      held.fills += 1;
      held.block ||= block;
      if (fill.exchange !== held.venue) {
        held.venues ??= new Set([held.venue]);
        held.venues.add(fill.exchange);
      }
      return;
    }
    if (sweep) totals.sweeps += 1;
    const order: Held = {
      sequence: fill.sequence,
      ms: fill.ms,
      lastMs: fill.ms,
      condition: fill.condition,
      contract,
      side,
      strike,
      expiry,
      size: fill.size,
      price: fill.price,
      premium,
      bid: fill.bid,
      ask: fill.ask,
      aggressor,
      averaged: fill.averaged ?? false,
      sweep,
      block,
      multiLeg,
      fills: 1,
      venue: fill.exchange,
      venues: null,
    };
    this.open.set(contract, order);
    this.orders.push(order);
  }

  private count(
    kind: Pick<TapeOrder, "side" | "aggressor" | "multiLeg">,
    ms: number,
    premium: number,
  ) {
    const key = flowKey(kind);
    const minute = Math.floor(ms / 60_000);
    const flow = this.minutes.get(minute) ?? emptyFlow();
    flow[key] += premium;
    this.minutes.set(minute, flow);
    this.summary.flow[key] += premium;
  }

  /**
   * Takes back the latest single print of that size and price. One no longer
   * listed stays counted: only its totals are kept, not which side it was on.
   */
  private cancel(fill: Fill) {
    let index = this.orders.length - 1;
    for (; index >= 0; index--) {
      const held = this.orders[index];
      if (
        held?.contract === fill.contract &&
        held.fills === 1 &&
        held.size === fill.size &&
        held.price === fill.price &&
        held.ms <= fill.ms
      )
        break;
    }
    const [order] = index < 0 ? [] : this.orders.splice(index, 1);
    if (!order) {
      // With every order kept, one that is missing has yet to be loaded.
      if (this.keepAll) this.early.push(fill);
      return;
    }
    const { summary } = this;
    this.count(order, order.ms, -order.premium);
    summary.trades -= 1;
    summary.volume -= order.size;
    summary.premium -= order.premium;
    summary[order.side === "call" ? "callVolume" : "putVolume"] -= order.size;
    if (order.sweep) summary.sweepPremium -= order.premium;
    if (order.block) summary.blockPremium -= order.premium;
    const totals = this.contracts.get(order.contract);
    if (totals) {
      totals.volume -= order.size;
      totals.premium -= order.premium;
      if (!order.multiLeg && order.aggressor === "buy")
        totals.buyVolume -= order.size;
      if (!order.multiLeg && order.aggressor === "sell")
        totals.sellVolume -= order.size;
      if (order.sweep) totals.sweeps -= 1;
    }
    if (this.open.get(order.contract) === order)
      this.open.delete(order.contract);
  }

  private prune() {
    if (this.keepAll) return;
    const drop = () => {
      const recent = this.orders.length - KEEP_RECENT;
      this.orders = this.orders.filter(
        (order, i) => i >= recent || order.premium >= this.listedFrom,
      );
    };
    if (this.orders.length <= KEEP_RECENT * 2) return;
    this.listedFrom ||= FIRST_FLOOR;
    drop();
    while (this.orders.length > KEEP_AT_MOST) {
      this.listedFrom *= 2;
      drop();
    }
  }

  list(minPremium = 0): TapeOrder[] {
    return this.orders
      .filter((order) => order.premium >= minPremium)
      .map(
        ({
          ms,
          sequence,
          lastMs: _last,
          condition: _condition,
          venue: _venue,
          venues,
          ...order
        }) => ({
          ...order,
          id: `${order.contract}-${ms}-${sequence}`,
          time: this.instant(ms),
          exchanges: venues?.size ?? 1,
        }),
      );
  }

  byMinute() {
    return [...this.minutes]
      .sort(([a], [b]) => a - b)
      .map(([minute, flow]) => ({
        time: this.instant(minute * 60_000),
        ...flow,
      }));
  }

  topContracts(limit: number): TapeContract[] {
    return [...this.contracts.values()]
      .filter((item) => item.volume > 0)
      .sort((a, b) => b.premium - a.premium)
      .slice(0, limit);
  }
}
