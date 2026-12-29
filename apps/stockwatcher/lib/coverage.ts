import "server-only";
import { z } from "zod";
import type { DebtRatings, EtfFlows } from "./alt/market/finviz-types";
import { AltUnavailable } from "./alt/types";
import {
  type Coverage,
  type CoverageAnswer,
  coverageSchema,
  hasRows,
} from "./coverage-types";
import { history } from "./market";
import { debtRatings, fundCredit } from "./rating-lookup";
import { cacheGet, cacheSet } from "./redis";
import { RelayUnavailable, relay } from "./relay-data";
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
    ["STWT", [alt("stocktwits.ticker", { symbol }, ["days"])]],
    ["WSB", [alt("wsb.ticker", { symbol, days: 30 }, ["series"])]],
    [
      "ACFT",
      [alt("flights.ticker", { symbol, days: 90 }, ["aircraft", "flights"])],
    ],
  ];
}

const TIMEOUT_MS = 25_000;
/** How long a first request waits for the quick probes before answering. */
const FIRST_ANSWER_MS = 1_200;
const HOUR_MS = 3_600_000;
const FRESH_MS = 6 * HOUR_MS;
const RETRY_MS = 10 * 60_000;
const KEEP_MS = 45 * 24 * HOUR_MS;

/** The source answered that there is nothing, as opposed to not answering. */
const nothingThere = (error: unknown) =>
  (error instanceof AltUnavailable && !error.transient) ||
  (error instanceof RelayUnavailable && error.status === 404);

/** True or false when the sources settle it, null when one never answered. */
async function check(list: Probe[]): Promise<boolean | null> {
  const outcomes = await Promise.all(
    list.map(async (probe) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          probe(),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), TIMEOUT_MS);
          }),
        ]);
      } catch (error) {
        return nothingThere(error) ? false : null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  if (outcomes.includes(true)) return true;
  return outcomes.includes(null) ? null : false;
}

const storedSchema = z.object({
  coverage: coverageSchema,
  at: z.number(),
  settled: z.boolean(),
});
type Stored = z.infer<typeof storedSchema>;
const keyOf = (symbol: string) => `coverage:v4:${symbol}`;

type Run = { coverage: Coverage; done: Promise<Coverage> };
const runs = new Map<string, Run>();

/** Probes every source, one run per ticker at a time; `coverage` fills as they answer. */
function probe(symbol: string, previous: Stored | null): Run {
  const running = runs.get(symbol);
  if (running) return running;
  const found: Coverage = {};
  const done = (async () => {
    let settled = true;
    await Promise.all(
      probes(symbol).map(async ([code, list]) => {
        const value = await check(list);
        if (value !== null) {
          found[code] = value;
          return;
        }
        // A source that is down says nothing new: keep what was last known.
        settled = false;
        const before = previous?.coverage[code];
        if (before !== undefined) found[code] = before;
      }),
    );
    await cacheSet(
      keyOf(symbol),
      { coverage: found, at: Date.now(), settled } satisfies Stored,
      KEEP_MS,
    );
    return found;
  })().finally(() => runs.delete(symbol));
  const run = { coverage: found, done };
  runs.set(symbol, run);
  return run;
}

const isDue = (stored: Stored) =>
  Date.now() - stored.at > (stored.settled ? FRESH_MS : RETRY_MS);

/**
 * Which security functions have something to show for a ticker. What was last
 * known is returned at once, however old, and checked again behind it. A
 * ticker never seen before gets what the quick sources say within a second
 * or so, marked incomplete, and the caller asks again.
 */
export async function coverage(symbol: string): Promise<CoverageAnswer> {
  const stored = await cacheGet(keyOf(symbol), storedSchema);
  if (stored) {
    if (isDue(stored)) void probe(symbol, stored).done.catch(() => undefined);
    return { coverage: stored.coverage, complete: true };
  }
  const run = probe(symbol, null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const complete = await Promise.race([
    run.done.then(() => true),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), FIRST_ANSWER_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  return { coverage: { ...run.coverage }, complete };
}

/** Probes up to `limit` tickers that have never been seen or are due. */
export async function warmCoverage(symbols: readonly string[], limit: number) {
  let left = limit;
  for (const symbol of symbols) {
    if (left <= 0) return;
    const stored = await cacheGet(keyOf(symbol), storedSchema);
    if (stored && !isDue(stored)) continue;
    left--;
    await probe(symbol, stored).done.catch(() => undefined);
  }
}
