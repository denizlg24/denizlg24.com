import "server-only";
import { withCategories } from "./fund-class";
import {
  type FundRegion,
  type FundResult,
  fundResultSchema,
  fundSnapshotSchema,
} from "./funds";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";
import type { FundSymbols } from "./universe";

const datasets: Record<FundRegion, string> = {
  us: "universe.funds.us",
  europe: "universe.funds",
};

export const listedFunds = (region: FundRegion): Promise<FundResult> =>
  remember({
    key: `funds:${region}:v4`,
    ttlMs: 10 * 60_000,
    ttlFor: (value) =>
      value.stale || value.data.uncategorised ? 60_000 : 10 * 60_000,
    schema: fundResultSchema,
    load: async () => {
      const result = await relayDataset(
        datasets[region],
        {},
        fundSnapshotSchema,
      );
      const { rows, pending } = await withCategories(result.data.rows);
      return {
        ...result,
        data: { ...result.data, rows, uncategorised: pending },
      };
    },
  });

/** Every listing of every fund; a region the relay is still building is empty. */
export async function fundSymbols(): Promise<FundSymbols> {
  const symbols = async (region: FundRegion) => {
    const result = await listedFunds(region).catch(() => null);
    return (result?.data.rows ?? []).flatMap((row) =>
      row.listings.map((listing) => listing.symbol),
    );
  };
  const [us, europe] = await Promise.all([symbols("us"), symbols("europe")]);
  return { us, europe };
}
