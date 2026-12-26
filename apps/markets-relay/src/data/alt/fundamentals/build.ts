import { errorMessage } from "../../../archive/util";
import { allTickers, fetchCompanyFacts } from "../../sec-data";
import { singleFlight, startInBackground } from "../background";
import { mapLimit } from "../congress/pool";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";
import { universeSnapshot } from "../universe/build";
import { aliasTags } from "./alias-tags";
import { compactFacts, joinFacts, predecessors, type TagFacts } from "./facts";
import { computeMetrics, type Metrics, metricTags } from "./metrics";
import { companies, companyAges, readFacts, saveCompany } from "./store";

const HOUR = 3_600_000;
/** Largest companies are re-read daily, the rest weekly: filings are quarterly. */
const LARGE = 1000;
const LARGE_TTL_MS = 22 * HOUR;
const SMALL_TTL_MS = 7 * 24 * HOUR;
const PER_RUN = 700;
/** Leaves most of the SEC's request budget to people waiting for a page. */
const BACKGROUND_CONCURRENCY = 2;
const REQUEST_CONCURRENCY = 6;
const REQUEST_BUDGET_MS = 45_000;
const kept = new Set([...metricTags, ...aliasTags]);

/** Companies without XBRL facts, so a fund or a new listing is asked once a day. */
const absent = new Map<string, number>();
const isAbsent = (cik: string) =>
  Date.now() - (absent.get(cik) ?? 0) < LARGE_TTL_MS;

const refreshCompany = (cik: string) =>
  singleFlight(`sec-facts:${cik}`, async () => {
    try {
      const former = predecessors[cik];
      const current = await fetchCompanyFacts(cik);
      const document = former
        ? joinFacts(current, await fetchCompanyFacts(former))
        : current;
      const facts = compactFacts(document, kept);
      await saveCompany(cik, document.entityName, facts, computeMetrics(facts));
      return true;
    } catch (error) {
      if (/HTTP 404/.test(errorMessage(error))) {
        absent.set(cik, Date.now());
        return false;
      }
      throw error;
    }
  });

/** Yahoo and the SEC both write share classes with a dash (BRK-B). */
async function cikBySymbol() {
  return new Map((await allTickers()).map((row) => [row.ticker, row.cik]));
}

async function refresh() {
  const [{ data }, ciks, ages] = await Promise.all([
    universeSnapshot(),
    cikBySymbol(),
    companyAges(),
  ]);
  const bySize = [...data.rows].sort(
    (a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0),
  );
  const due = [
    ...new Set(bySize.flatMap((row) => ciks.get(row.symbol) ?? [])),
  ].filter((cik, index) => {
    const ttl = index < LARGE ? LARGE_TTL_MS : SMALL_TTL_MS;
    return !isAbsent(cik) && Date.now() - (ages.get(cik) ?? 0) > ttl;
  });
  // Never read before beats stale, whatever the size.
  const queue = [
    ...due.filter((cik) => !ages.has(cik)),
    ...due.filter((cik) => ages.has(cik)),
  ].slice(0, PER_RUN);
  let failed = 0;
  await mapLimit(queue, BACKGROUND_CONCURRENCY, async (cik) => {
    await refreshCompany(cik).catch(() => failed++);
  });
  if (failed > queue.length / 2)
    throw new Error(`${failed} of ${queue.length} company facts failed.`);
}

export const warmFundamentals = () => singleFlight("fundamentals", refresh);

export type FactsAnswer = {
  companies: Record<string, { name: string; facts: TagFacts[] }>;
  /** No SEC registrant, no XBRL facts, or not read in time (`pending`). */
  missing: string[];
  pending: string[];
};

/** Facts for many symbols at once: stored copies straight away, unseen companies read now. */
export async function factsFor(
  symbols: string[],
  tags: string[],
  since: string,
): Promise<AltResult<FactsAnswer>> {
  if (!symbols.length || !tags.length)
    throw new AltBadRequest("symbols and tags are required.");
  const [ciks, ages] = await Promise.all([
    cikBySymbol().catch(() => {
      throw new AltUnavailable("SEC EDGAR is unavailable right now.");
    }),
    companyAges(),
  ]);
  const wanted = symbols.map((symbol) => ({ symbol, cik: ciks.get(symbol) }));
  const unseen = [
    ...new Set(
      wanted.flatMap(({ cik }) =>
        cik && !ages.has(cik) && !isAbsent(cik) ? [cik] : [],
      ),
    ),
  ];
  const until = Date.now() + REQUEST_BUDGET_MS;
  const late = new Set<string>();
  await mapLimit(unseen, REQUEST_CONCURRENCY, async (cik) => {
    if (Date.now() > until) {
      late.add(cik);
      return;
    }
    await refreshCompany(cik).catch(() => late.add(cik));
  });
  for (const { cik } of wanted) {
    const at = cik ? ages.get(cik) : undefined;
    if (cik && at && symbols.length <= 20 && Date.now() - at > LARGE_TTL_MS)
      startInBackground(`sec-facts:${cik}`, () => refreshCompany(cik));
  }
  const known = [...new Set(wanted.flatMap(({ cik }) => cik ?? []))];
  const [facts, stored] = await Promise.all([
    readFacts(known, tags, since),
    companies(),
  ]);
  const answer: FactsAnswer = { companies: {}, missing: [], pending: [] };
  for (const { symbol, cik } of wanted) {
    const company = cik ? stored.get(cik) : undefined;
    if (cik && company)
      answer.companies[symbol] = {
        name: company.name,
        facts: facts.get(cik) ?? [],
      };
    else if (cik && late.has(cik)) answer.pending.push(symbol);
    else answer.missing.push(symbol);
  }
  return {
    data: answer,
    source: "SEC EDGAR XBRL company facts",
    asOf: null,
    fetchedAt: Date.now(),
    stale: false,
  };
}

export type MetricsSnapshot = { metrics: Record<string, Metrics> };

/** Computed ratios for every stock of the universe whose filings have been read. */
export async function metricsSnapshot(): Promise<AltResult<MetricsSnapshot>> {
  const [{ data }, ciks, stored] = await Promise.all([
    universeSnapshot(),
    cikBySymbol(),
    companies(),
  ]);
  startInBackground("fundamentals", refresh);
  const metrics: Record<string, Metrics> = {};
  let oldest = Date.now();
  for (const { symbol } of data.rows) {
    const company = stored.get(ciks.get(symbol) ?? "");
    if (!company?.metrics) continue;
    metrics[symbol] = company.metrics;
    oldest = Math.min(oldest, company.at);
  }
  if (!Object.keys(metrics).length)
    throw new AltUnavailable(
      "Company filings are being read. Try again in a few minutes.",
      503,
    );
  return {
    data: { metrics },
    source: "SEC EDGAR XBRL company facts",
    asOf: null,
    fetchedAt: oldest,
    stale: false,
  };
}
