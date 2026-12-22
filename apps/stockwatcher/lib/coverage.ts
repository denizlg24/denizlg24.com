import "server-only";
import { z } from "zod";
import type { DebtRatings, EtfFlows } from "./alt/market/finviz-types";
import { type Coverage, coverageSchema, hasRows } from "./coverage-types";
import { history } from "./market";
import { debtRatings, fundCredit } from "./rating-lookup";
import { remember } from "./redis";
import { relay } from "./relay-data";
import { relayDataset } from "./relay-datasets";
import type { SecurityFunction } from "./terminal";
import { hasVolume } from "./volume";

type Probe = () => Promise<boolean>;

const alt =
  (
    dataset: string,
    params: Record<string, string | number>,
    fields: readonly string[],
  ): Probe =>
  async () =>
    hasRows((await relayDataset(dataset, params)).data, fields);

const fromRelay =
  (load: () => Promise<unknown>, fields: readonly string[]): Probe =>
  async () =>
    hasRows(await load(), fields);

/** An agency letter, an estimate or at least one leverage figure. */
const hasCredit = ({ latest, history, synthetic, debt }: DebtRatings) =>
  latest.length > 0 ||
  history.length > 0 ||
  synthetic != null ||
  [debt.total, debt.net, debt.toEbitda, debt.toEquity].some(
    (value) => value != null,
  );

const optionExpiries = (symbol: string) =>
  alt("yahoo.options", { symbol, ttl: 3600 }, [
    "optionChain.result.0.expirationDates",
  ]);

function probes(symbol: string): [SecurityFunction, Probe[]][] {
  const company: [SecurityFunction, Probe[]][] = symbol.startsWith("^")
    ? []
    : [
        [
          "FA",
          [
            fromRelay(
              () => relay.financials(symbol, "income", "yearly"),
              ["periods"],
            ),
          ],
        ],
        [
          "ANR",
          [fromRelay(() => relay.analysts(symbol), ["trend", "changes"])],
        ],
        ["ERN", [fromRelay(() => relay.earnings(symbol), ["history"])]],
        [
          "HDS",
          [
            fromRelay(
              () => relay.holders(symbol),
              ["institutions", "funds", "insiders"],
            ),
          ],
        ],
        ["MGMT", [fromRelay(() => relay.people(symbol), ["officers"])]],
        ["DVD", [fromRelay(() => relay.actions(symbol), ["actions"])]],
        [
          "CRPR",
          [
            async () => hasCredit((await debtRatings(symbol)).data),
            async () => (await fundCredit(symbol)) !== null,
          ],
        ],
        [
          "FLOW",
          [
            async () => {
              const { data } = await relayDataset<EtfFlows>("etf.flows", {
                symbol,
              });
              return data.daily.length > 0 || data.monthly.length > 0;
            },
          ],
        ],
      ];
  return [
    ...company,
    ["OMON", [optionExpiries(symbol)]],
    [
      "IVOL",
      [
        optionExpiries(symbol),
        alt("options.iv", { symbol, days: 365 }, ["points"]),
      ],
    ],
    ["VOLU", [async () => hasVolume((await history(symbol, 1, "1d")).points)]],
    ["CN", [fromRelay(() => relay.news(symbol, 25), ["news"])]],
    [
      "CONG",
      [
        alt("congress.holdings", { symbol, days: 730, limit: 100 }, [
          "trades",
          "holders",
        ]),
      ],
    ],
    ["INST", [alt("13f.holders", { symbol }, ["holders"])]],
    [
      "EXEC",
      [
        alt("comp.exec", { symbol }, [
          "summaryTable.rows",
          "payVersusPerformance",
        ]),
      ],
    ],
    ["ETF", [alt("etf.holdings", { symbol }, ["holdings"])]],
    ["CONT", [alt("contracts.ticker", { symbol }, ["recipients", "actions"])]],
    ["PACS", [alt("pac.ticker", { symbol }, ["committees", "contributions"])]],
    [
      "SI",
      [
        alt("shorts.ticker", { symbol }, [
          "interest",
          "fails",
          "shortVolume.points",
        ]),
      ],
    ],
    ["DARK", [alt("offexchange.ticker", { symbol, days: 30 }, ["points"])]],
    [
      "APPR",
      [
        alt("apps.ticker", { symbol }, ["apps"]),
        alt("play.ticker", { symbol, days: 180 }, ["packages"]),
      ],
    ],
    ["WIKI", [alt("wiki.ticker", { symbol, days: 90 }, ["points"])]],
    ["WARN", [alt("warn.ticker", { symbol }, ["notices"])]],
    ["WSB", [alt("wsb.ticker", { symbol, days: 30 }, ["series"])]],
    [
      "ACFT",
      [alt("flights.ticker", { symbol, days: 90 }, ["aircraft", "flights"])],
    ],
  ];
}

const TIMEOUT_MS = 12_000;
const timedOut = Symbol("timeout");

async function check(list: Probe[]): Promise<boolean | null> {
  const outcomes = await Promise.all(
    list.map(async (probe) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([
          probe(),
          new Promise<typeof timedOut>((resolve) => {
            timer = setTimeout(() => resolve(timedOut), TIMEOUT_MS);
          }),
        ]);
        return value === timedOut ? null : value;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  if (outcomes.some((outcome) => outcome === true)) return true;
  if (outcomes.some((outcome) => outcome === null)) return null;
  return false;
}

/**
 * Which security functions have something to show for a ticker. A function
 * whose sources all fail or come back empty is false; one still loading
 * after the timeout is left out, so it stays visible.
 */
export async function coverage(symbol: string): Promise<Coverage> {
  const entry = await remember({
    key: `coverage:v2:${symbol}`,
    ttlMs: 10 * 60_000,
    schema: z.object({ coverage: coverageSchema, complete: z.boolean() }),
    ttlFor: (value) => (value.complete ? 6 * 3_600_000 : 10 * 60_000),
    load: async () => {
      const entries = await Promise.all(
        probes(symbol).map(
          async ([code, list]) => [code, await check(list)] as const,
        ),
      );
      const result: Coverage = {};
      let complete = true;
      for (const [code, value] of entries) {
        if (value === null) complete = false;
        else result[code] = value;
      }
      return { coverage: result, complete };
    },
  });
  return entry.coverage;
}
