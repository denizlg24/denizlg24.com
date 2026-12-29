import { z } from "zod";
import { errorMessage, sleep } from "../../../archive/util";
import { readDocument, writeDocument } from "../../store";
import { singleFlight, startInBackground } from "../background";
import type { Cached } from "../cache";
import { fundFlows, peekFundFlows } from "./fund-flows";
import {
  type FundHistory,
  fundHistorySchema,
  readFundHistory,
} from "./fund-history";
import { type Harvested, harvest } from "./harvest";
import { issuerOf } from "./issuers";
import { optionableSymbols, peekOptionable } from "./optionable";
import type { FundRow } from "./types";
import { peekXetra, xetraIndex, xetraList } from "./xetra";

export type FundRegion = "us" | "europe";
type Basics = Pick<
  FundRow,
  "symbol" | "name" | "currency" | "price" | "dividendYield"
> & {
  /** The issuer Yahoo names; US funds only. */
  family: string | null;
  symbols: string[];
};
type Extras = Pick<
  FundRow,
  | "family"
  | "assets"
  | "income"
  | "optionable"
  | "dividendYield"
  | "dividendGrowth"
  | "dividendGrowth3Y"
  | "return3Y"
  | "return5Y"
  | "flowMonth"
  | "flow3M"
  | "flow1Y"
>;

const SOURCE = "universe";
const HISTORY_TTL_MS = 7 * 86_400_000;
/** Funds read per run, about three minutes of them; the first pass takes a few hourly runs. */
const HISTORY_LIMIT = 2500;
const PAUSE_MS = 150;
const historyDoc = z.record(
  z.string(),
  z.object({ at: z.number(), value: fundHistorySchema.nullable() }),
);
const historyKey = (region: FundRegion) => `funds-${region}-history`;

async function loadHistory(
  region: FundRegion,
): Promise<Harvested<FundHistory>> {
  const stored = await readDocument(SOURCE, historyKey(region));
  const parsed = stored ? historyDoc.safeParse(stored.value) : null;
  return parsed?.success ? parsed.data : {};
}

export type HistorySymbol = { symbol: string; maxJump?: number };

/** `funds` go busiest first, so that the first runs cover what people look at. */
async function refreshHistory(region: FundRegion, funds: HistorySymbol[]) {
  const jumps = new Map(funds.map(({ symbol, maxJump }) => [symbol, maxJump]));
  const result = await harvest({
    symbols: funds.map(({ symbol }) => symbol),
    held: await loadHistory(region),
    read: async (symbol) => {
      const history = await readFundHistory(symbol, jumps.get(symbol));
      await sleep(PAUSE_MS);
      return history;
    },
    save: (entries) =>
      writeDocument(SOURCE, historyKey(region), entries, { versions: false }),
    maxAgeMs: HISTORY_TTL_MS,
    limit: HISTORY_LIMIT,
  });
  if (result.read || result.failed)
    console.log("[markets-relay] fund histories", { region, ...result });
}
export const warmHistory = (region: FundRegion, funds: HistorySymbol[]) =>
  singleFlight(historyKey(region), () => refreshHistory(region, funds));

/** The stored copy now, and a refresh behind the reader's back when it is due. */
async function ready<T>(
  name: string,
  peek: () => Promise<T | null>,
  refresh: () => Promise<Cached<T>>,
): Promise<T | null> {
  startInBackground(`fund-extras-${name}`, refresh);
  return peek().catch((error: unknown) => {
    console.warn("[markets-relay] fund extras unreadable", {
      name,
      error: errorMessage(error).slice(0, 160),
    });
    return null;
  });
}

/** A price this far from the stored series means a split since it was read. */
const REBASED = 0.4;
const percentOver = (value: number | null, base: number | null) =>
  value != null && base ? (value / base - 1) * 100 : null;

export function historyFigures(
  history: FundHistory | null | undefined,
  price: number | null,
) {
  const usable =
    history != null &&
    price != null &&
    Math.abs(price / history.latest - 1) <= REBASED;
  const paid = history?.paid ?? null;
  const growth3Y = percentOver(paid, history?.paid3Y ?? null);
  return {
    return3Y: usable ? percentOver(price, history.close3Y) : null,
    return5Y: usable ? percentOver(price, history.close5Y) : null,
    paidYield: usable && paid != null ? (paid / price) * 100 : null,
    dividendGrowth: percentOver(paid, history?.paid1Y ?? null),
    /** A year, over the three. */
    dividendGrowth3Y:
      growth3Y == null ? null : ((1 + growth3Y / 100) ** (1 / 3) - 1) * 100,
  };
}

/** What a share class says it does with income: `(Acc)`, `Dist`, `USD Inc`. */
export function incomeOf(name: string): FundRow["income"] {
  if (/\bacc(?:um(?:ulating|ulation)?)?\b|\bcapitali[sz]ation\b/i.test(name))
    return "accumulating";
  return /\b(?:dist?(?:ributing|ribution|r)?|dis)\b|\binc(?:ome)?\)?$/i.test(
    name,
  )
    ? "distributing"
    : null;
}

/** Everything known of a fund beyond its quote. `eur` is USD for one euro. */
export async function fundExtras(
  region: FundRegion,
  eur: number | undefined,
): Promise<(fund: Basics) => Extras> {
  const us = region === "us";
  const [history, xetra, optionable, flows] = await Promise.all([
    loadHistory(region),
    us ? null : ready("xetra", peekXetra, xetraList),
    us ? ready("optionable", peekOptionable, optionableSymbols) : null,
    us ? ready("flows", peekFundFlows, fundFlows) : null,
  ]);
  const inXetra = xetra ? xetraIndex(xetra.products) : () => null;
  const options = optionable ? new Set(optionable) : null;
  return (fund) => {
    const product = inXetra(fund);
    const figures = historyFigures(history[fund.symbol]?.value, fund.price);
    const flow = flows?.[fund.symbol];
    const income =
      product?.income ??
      (us ? null : incomeOf(fund.name)) ??
      (figures.dividendGrowth != null || figures.paidYield
        ? "distributing"
        : null);
    return {
      family: issuerOf(product?.issuer ?? fund.family, fund.name),
      assets: product?.assets && eur ? product.assets * eur : null,
      income,
      optionable: options ? options.has(fund.symbol) : null,
      // Yahoo leaves most European yields out, and pays pence listings in either unit.
      dividendYield:
        fund.dividendYield ||
        (fund.currency === "GBp" ? null : figures.paidYield) ||
        fund.dividendYield,
      dividendGrowth: figures.dividendGrowth,
      dividendGrowth3Y: figures.dividendGrowth3Y,
      return3Y: figures.return3Y,
      return5Y: figures.return5Y,
      flowMonth: flow?.month ?? null,
      flow3M: flow?.quarter ?? null,
      flow1Y: flow?.year ?? null,
    };
  };
}
