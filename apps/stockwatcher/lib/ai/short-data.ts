import "server-only";
import type { ShortTicker } from "@/lib/alt/market/short-types";
import { mapLimit } from "@/lib/pool";
import {
  borrowPerDay,
  hasShortData,
  shortFigures,
} from "@/lib/portfolio-shorts";
import { relayDataset } from "@/lib/relay-datasets";

const MAX_SYMBOLS = 20;
const concurrency = 4;

export type ShortRequest = {
  symbol: string;
  /** Market value of a held short, for the borrow cost estimate. */
  shortValue?: number | null;
};

/** Short interest and borrow figures per symbol; US listings only. */
export async function shortData(requests: ShortRequest[]) {
  const covered = requests.filter((item) => hasShortData(item.symbol));
  const rows = await mapLimit(
    covered.slice(0, MAX_SYMBOLS),
    concurrency,
    async ({ symbol, shortValue }) => {
      try {
        const result = await relayDataset<ShortTicker>("shorts.ticker", {
          symbol,
        });
        const figures = shortFigures(result.data);
        return {
          symbol,
          ...figures,
          estimatedBorrowPerDay: borrowPerDay(
            shortValue ?? null,
            figures.feeRate,
          ),
          source: result.source,
          asOf: result.asOf,
          stale: result.stale,
        };
      } catch (error) {
        return {
          symbol,
          unavailable:
            error instanceof Error ? error.message : "No short data.",
        };
      }
    },
  );
  return {
    rows,
    notCovered: requests
      .filter((item) => !hasShortData(item.symbol))
      .map((item) => item.symbol),
    omitted: covered.slice(MAX_SYMBOLS).map((item) => item.symbol),
    note: "Short interest is FINRA's twice-monthly figure and borrow terms are IBKR's, US listings only. percentOfFloat is a fraction; fee and rebate are annual percent. estimatedBorrowPerDay is an estimate (value x fee / 360) for held shorts.",
  };
}
