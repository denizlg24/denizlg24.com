import { isMarketHoliday } from "../../../holidays";
import { mapLimit } from "../../congress/pool";
import { currentSession, newYorkDate } from "../../market-time";
import { AltBadRequest, type AltResult, AltUnavailable } from "../../types";
import { liquidSymbols } from "../liquid";
import { bandsOf } from "./bands";
import { ibkrConfigured, ibkrFills, toFill } from "./ibkr";
import { midnight, Tape } from "./tape";
import { fetchFills, parseOcc, rootsOf, tapeConfigured } from "./theta";
import type {
  OptionTape,
  OptionTapeMarket,
  TapeOrder,
  TapeProgress,
} from "./types";

export const TAPE_SOURCE = "ThetaData (OPRA)";
const MINUTE = 60_000;
const OPEN_MS = 9.5 * 60 * MINUTE;
/** Index and ETF options trade a quarter of an hour past the bell. */
const END_MS = 16.25 * 60 * MINUTE;
/** Trades can be reported a little late, so each poll goes back over this much. */
const OVERLAP_MS = 15_000;
const SETTLE_MS = 2 * MINUTE;
const POLL_MS = 4_000;
/** A first load answers with what it has after this long. */
const FIRST_WAIT_MS = 5_000;
const FIRST_SLICE_MS = 5 * MINUTE;
const IDLE_MS = 30 * MINUTE;
const MAX_IDLE = 24;

type Entry = {
  symbol: string;
  contract: string | null;
  tape: Tape;
  /** Everything up to here is loaded. */
  coveredMs: number;
  sliceMs: number;
  complete: boolean;
  polledAt: number;
  usedAt: number;
  market: boolean;
  running: Promise<void> | null;
  error: Error | null;
};

const entries = new Map<string, Entry>();

/** The session that is trading or last traded, holidays included. */
function sessionNow(): string {
  let day = currentSession();
  while (isMarketHoliday(day))
    // Midday the day before it, which resolves to that weekday or an earlier one.
    day = currentSession(new Date(midnight(day) - 12 * 60 * MINUTE));
  return day;
}

/** How far into a session the clock is, in milliseconds since midnight. */
const reached = (session: string) =>
  session === newYorkDate(new Date())
    ? Math.min(END_MS, Date.now() - midnight(session))
    : END_MS;

async function load(entry: Entry, background: boolean) {
  const { tape, symbol } = entry;
  const parsed = entry.contract ? parseOcc(entry.contract) : null;
  const roots = parsed ? [parsed.root] : rootsOf(symbol);
  for (;;) {
    const target = Math.floor(reached(tape.session));
    const fromMs = Math.max(OPEN_MS, entry.coveredMs - OVERLAP_MS);
    if (target <= fromMs) return;
    const toMs = Math.min(
      target,
      entry.coveredMs + (parsed ? END_MS : entry.sliceMs),
    );
    const sets = await Promise.all(
      roots.map((root) =>
        fetchFills(
          {
            root,
            contract: parsed ?? undefined,
            date: tape.session,
            fromMs,
            toMs,
          },
          background,
        ),
      ),
    );
    const fills = sets.flat();
    tape.ingest(fills);
    tape.settle(toMs - OVERLAP_MS);
    entry.coveredMs = toMs;
    if (fills.length < 20_000)
      entry.sliceMs = Math.min(END_MS, entry.sliceMs * 2);
    else if (fills.length > 80_000)
      entry.sliceMs = Math.max(MINUTE / 2, entry.sliceMs / 2);
    if (toMs < target) continue;
    entry.complete = Date.now() >= midnight(tape.session) + END_MS + SETTLE_MS;
    return;
  }
}

/** Brings an entry up to date; callers at the same time share one load. */
function refresh(entry: Entry, background = false): Promise<void> {
  if (entry.complete) return Promise.resolve();
  entry.running ??= load(entry, background)
    .then(
      () => {
        entry.error = null;
      },
      (error: unknown) => {
        entry.error =
          error instanceof Error ? error : new Error("Trades failed to load");
      },
    )
    .finally(() => {
      entry.running = null;
      entry.polledAt = Date.now();
    });
  return entry.running;
}

function evict(session: string) {
  const now = Date.now();
  const idle = [...entries]
    .filter(([, entry]) => !entry.market && !entry.running)
    .sort(([, a], [, b]) => b.usedAt - a.usedAt);
  idle.forEach(([key, entry], i) => {
    if (i >= MAX_IDLE || now - entry.usedAt > IDLE_MS) entries.delete(key);
  });
  for (const [key, entry] of entries)
    if (entry.market && entry.tape.session !== session && !entry.running)
      entries.delete(key);
}

function entryFor(symbol: string, contract: string | null, session: string) {
  const key = `${contract ?? symbol}|${session}`;
  const known = entries.get(key);
  if (known) return known;
  const entry: Entry = {
    symbol,
    contract,
    tape: new Tape(session, contract !== null),
    coveredMs: OPEN_MS,
    sliceMs: FIRST_SLICE_MS,
    complete: false,
    polledAt: 0,
    usedAt: Date.now(),
    market: false,
    running: null,
    error: null,
  };
  entries.set(key, entry);
  return entry;
}

function progressOf(entry: Entry): TapeProgress {
  const { tape, coveredMs, complete } = entry;
  const due = reached(tape.session) - OPEN_MS;
  return {
    source: "thetadata",
    notice: null,
    session: tape.session,
    coveredFrom: coveredMs > OPEN_MS ? tape.instant(OPEN_MS) : null,
    coveredTo: coveredMs > OPEN_MS ? tape.instant(coveredMs) : null,
    progress:
      complete || due <= 0 ? 1 : Math.min(1, (coveredMs - OPEN_MS) / due),
    complete,
  };
}

export type TapeFilter = {
  minPremium: number;
  /** Days to expiry from the session, both ends included. */
  minDays: number;
  maxDays: number;
  side: "all" | "call" | "put";
  aggressor: "all" | "buy" | "sell";
  kind: "all" | "sweep" | "block" | "single" | "multi";
  sort: "time" | "premium";
  limit: number;
};

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

const matches = (filter: TapeFilter, session: string) => (order: TapeOrder) => {
  const days = daysBetween(session, order.expiry);
  return (
    days >= filter.minDays &&
    days <= filter.maxDays &&
    (filter.side === "all" || order.side === filter.side) &&
    (filter.aggressor === "all" ||
      // A spread's own price is not on either side of this contract's quote.
      (!order.multiLeg && order.aggressor === filter.aggressor)) &&
    (filter.kind === "all" ||
      (filter.kind === "sweep" && order.sweep) ||
      (filter.kind === "block" && order.block) ||
      (filter.kind === "single" && !order.multiLeg) ||
      (filter.kind === "multi" && order.multiLeg))
  );
};

const inOrder =
  (sort: TapeFilter["sort"]) =>
  (a: TapeOrder, b: TapeOrder): number =>
    sort === "premium"
      ? b.premium - a.premium
      : b.time.localeCompare(a.time) || b.premium - a.premium;

function requireTape() {
  if (!tapeConfigured())
    throw new AltUnavailable(
      "Trades across contracts need a ThetaData subscription (THETADATA_URL).",
      503,
      false,
    );
}

/** What the relay can serve trades for, so callers offer nothing else. */
export const tapeSources = () => ({
  contracts: tapeConfigured() || ibkrConfigured(),
  tickers: tapeConfigured(),
  /** Quotes, order books and bonds from IBKR (`ibkr.*`). */
  live: ibkrConfigured(),
});

function present(
  symbol: string,
  contract: string | null,
  tape: Tape,
  progress: TapeProgress,
  filter: TapeFilter,
): OptionTape {
  const orders = tape
    .list(filter.minPremium)
    .filter(matches(filter, tape.session))
    .sort(inOrder(filter.sort));
  return {
    symbol,
    contract,
    ...progress,
    ...tape.summary,
    bands: contract ? bandsOf(tape.list()) : null,
    minutes: tape.byMinute(),
    contracts: tape.topContracts(100),
    orders: orders.slice(0, filter.limit),
    matched: orders.length,
    listedFrom: tape.listedFrom,
  };
}

type Followed = { tape: Tape; run: string; after: number; usedAt: number };
const followed = new Map<string, Followed>();
const IBKR_SOURCE = "Interactive Brokers (OPRA)";

/** One contract's trades from IBKR, picking up where the last read stopped. */
async function ibkrTape(
  symbol: string,
  contract: string,
  session: string,
  filter: TapeFilter,
): Promise<AltResult<OptionTape>> {
  const parsed = parseOcc(contract);
  if (!parsed) throw new AltBadRequest("contract is an OCC symbol.");
  const now = Date.now();
  for (const [key, entry] of followed)
    if (now - entry.usedAt > IDLE_MS) followed.delete(key);
  const key = `${contract}|${session}`;
  for (;;) {
    const known = followed.get(key);
    const page = await ibkrFills({
      symbol,
      contract,
      session,
      run: known?.run ?? "",
      after: known?.after ?? 0,
    });
    // Another reader may have taken the same page while this one waited.
    let entry = followed.get(key);
    if (entry !== known) continue;
    if (!entry || entry.run !== page.run) {
      entry = {
        tape: new Tape(session, true, false),
        run: page.run,
        after: 0,
        usedAt: now,
      };
      followed.set(key, entry);
    } else if (entry.after + page.fills.length !== page.next) continue;
    const { tape } = entry;
    tape.ingest(
      page.fills.map((fill) => toFill(fill, { ...parsed, contract })),
    );
    entry.after = page.next;
    entry.usedAt = now;
    if (page.more) continue;
    const { coveredFrom, coveredTo } = page;
    const due = reached(session) - OPEN_MS;
    const progress: TapeProgress = {
      source: "ibkr",
      session,
      coveredFrom: coveredFrom == null ? null : tape.instant(coveredFrom),
      coveredTo: coveredTo == null ? null : tape.instant(coveredTo),
      progress:
        page.filled || due <= 0
          ? 1
          : coveredFrom == null || coveredTo == null
            ? 0
            : Math.min(1, (coveredTo - coveredFrom) / due),
      complete: page.complete,
      notice: page.notice,
    };
    return {
      data: present(symbol, contract, tape, progress, filter),
      source: IBKR_SOURCE,
      asOf: progress.coveredTo ?? session,
      fetchedAt: now,
      stale: false,
    };
  }
}

/** Every trade of a symbol, or of one contract, in a session: today's unless `date`. */
export async function optionTape(
  symbol: string,
  contract: string | null,
  date: string | null,
  filter: TapeFilter,
): Promise<AltResult<OptionTape>> {
  if (!contract || !ibkrConfigured()) requireTape();
  if (contract && !parseOcc(contract))
    throw new AltBadRequest("contract is an OCC symbol.");
  const session = sessionNow();
  if (date && date > session)
    throw new AltBadRequest("That session has not traded yet.");
  if (contract && !tapeConfigured())
    return ibkrTape(symbol, contract, date ?? session, filter);
  evict(session);
  const entry = entryFor(symbol, contract, date ?? session);
  entry.usedAt = Date.now();
  if (Date.now() - entry.polledAt >= POLL_MS || entry.running)
    await Promise.race([refresh(entry), Bun.sleep(FIRST_WAIT_MS)]);
  if (entry.error && entry.coveredMs === OPEN_MS) throw entry.error;
  const progress = progressOf(entry);
  return {
    data: present(symbol, contract, entry.tape, progress, filter),
    source: TAPE_SOURCE,
    asOf: progress.coveredTo ?? progress.session,
    fetchedAt: entry.polledAt || Date.now(),
    stale: entry.error !== null,
  };
}

/** The largest orders and net premium across the names the relay watches. */
export async function optionTapeMarket(
  filter: TapeFilter,
): Promise<AltResult<OptionTapeMarket>> {
  requireTape();
  const watched = [...entries.values()].filter((entry) => entry.market);
  const loaded = watched.filter((entry) => entry.coveredMs > OPEN_MS);
  const newest = loaded.reduce((latest, entry) => {
    const { session } = entry.tape;
    return session > latest ? session : latest;
  }, "");
  if (!newest)
    throw (
      watched.find((entry) => entry.error)?.error ??
      new AltUnavailable("Trades are being loaded. Try again in a minute.", 503)
    );
  const current = loaded.filter((entry) => entry.tape.session === newest);
  const orders = current
    .flatMap(({ symbol, tape }) =>
      tape
        .list(filter.minPremium)
        .filter(matches(filter, newest))
        .map((order) => ({ ...order, symbol })),
    )
    .sort(inOrder(filter.sort));
  const polledAt = Math.max(...current.map((entry) => entry.polledAt));
  return {
    data: {
      session: newest,
      watched: liquidSymbols.length,
      covered: current.length,
      symbols: current
        .filter((entry) => entry.tape.summary.trades > 0)
        .map((entry) => ({
          symbol: entry.symbol,
          ...entry.tape.summary,
          coveredTo: progressOf(entry).coveredTo,
        }))
        .sort((a, b) => b.premium - a.premium),
      orders: orders.slice(0, filter.limit),
      matched: orders.length,
    },
    source: TAPE_SOURCE,
    asOf: newest,
    fetchedAt: polledAt || Date.now(),
    stale: current.some((entry) => entry.error !== null),
  };
}

/** Keeps the liquid names' tapes current, leaving a request slot for readers. */
export async function warmTape() {
  if (!tapeConfigured()) return;
  const session = sessionNow();
  if (session === newYorkDate(new Date()) && reached(session) <= OPEN_MS)
    return;
  evict(session);
  let refused: Error | null = null;
  await mapLimit(liquidSymbols, 3, async (symbol) => {
    if (refused) return;
    const entry = entryFor(symbol, null, session);
    entry.market = true;
    await refresh(entry, true);
    if (entry.error instanceof AltUnavailable && !entry.error.transient)
      refused = entry.error;
  });
  if (refused) throw refused;
}
