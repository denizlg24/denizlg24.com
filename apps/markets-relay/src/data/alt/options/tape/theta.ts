import { AltUnavailable } from "../../types";
import type { Fill } from "./types";

/**
 * ThetaData's local terminal: every OPRA trade paired with the best bid and
 * ask at that moment. The subscription is for personal use, so whoever serves
 * these datasets has to limit who can read them.
 */
const baseUrl = () => process.env.THETADATA_URL?.replace(/\/$/, "") || null;
export const tapeConfigured = () => baseUrl() !== null;

/** Requests the plan allows at once: 4 on Standard, 8 on Pro. */
const concurrency = () =>
  Math.max(2, Number(process.env.THETADATA_CONCURRENCY) || 4);
const TIMEOUT_MS = 60_000;

let active = 0;
const waiting: { background: boolean; start: () => void }[] = [];

function admit() {
  for (;;) {
    // One slot always stays free for a reader who is waiting.
    const index = waiting.findIndex(
      ({ background }) => active < concurrency() - (background ? 1 : 0),
    );
    if (index < 0) return;
    active += 1;
    waiting.splice(index, 1)[0]?.start();
  }
}

async function withSlot<T>(background: boolean, run: () => Promise<T>) {
  await new Promise<void>((start) => {
    const entry = { background, start };
    if (background) waiting.push(entry);
    else waiting.unshift(entry);
    admit();
  });
  try {
    return await run();
  } finally {
    active -= 1;
    admit();
  }
}

const occPattern = /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

export function parseOcc(contract: string) {
  const match = occPattern.exec(contract);
  if (!match) return null;
  const [, root = "", year, month, day, letter, strike] = match;
  return {
    root,
    expiry: `20${year}-${month}-${day}`,
    side: letter === "C" ? ("call" as const) : ("put" as const),
    strike: Number(strike) / 1000,
  };
}

const occ = (root: string, expiry: string, side: string, strike: number) =>
  `${root}${expiry.slice(2).replaceAll("-", "")}${side === "call" ? "C" : "P"}${String(Math.round(strike * 1000)).padStart(8, "0")}`;

const indexRoots: Record<string, string[]> = {
  "^SPX": ["SPX", "SPXW"],
  "^GSPC": ["SPX", "SPXW"],
  "^NDX": ["NDX", "NDXP"],
  "^RUT": ["RUT", "RUTW"],
  "^VIX": ["VIX", "VIXW"],
};
/** Option roots of a Yahoo symbol: indices trade weeklies under their own. */
export const rootsOf = (symbol: string) =>
  indexRoots[symbol] ?? [symbol.replace(/[^A-Z0-9]/g, "")];

const two = (value: number) => String(value).padStart(2, "0");
export const clock = (ms: number) =>
  `${two(Math.floor(ms / 3_600_000))}:${two(Math.floor(ms / 60_000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, "0")}`;

function msOfDay(stamp: string) {
  const match = /T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(stamp);
  if (!match) return null;
  const [, hours, minutes, seconds, fraction = "0"] = match;
  return (
    ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 +
    Number(fraction.padEnd(3, "0"))
  );
}

const columns = [
  "symbol",
  "expiration",
  "strike",
  "right",
  "trade_timestamp",
  "sequence",
  "condition",
  "size",
  "exchange",
  "price",
  "bid",
  "ask",
] as const;
type Column = (typeof columns)[number];

function splitRow(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  return [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
    ([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain ?? "",
  );
}

/** Reads the CSV by its header, so added or moved columns do not matter. */
export function parseFills(csv: string): Fill[] {
  const lines = csv.split(/\r?\n/);
  const header = splitRow(lines[0] ?? "").map((name) => name.trim());
  const at = new Map<Column, number>();
  for (const column of columns) {
    const index = header.indexOf(column);
    if (index < 0)
      throw new AltUnavailable(
        `ThetaData's trades no longer carry "${column}".`,
        502,
        false,
      );
    at.set(column, index);
  }
  const fills: Fill[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const cells = splitRow(line);
    const text = (column: Column) => cells[at.get(column) ?? -1] ?? "";
    const value = (column: Column) => Number(text(column) || Number.NaN);
    const ms = msOfDay(text("trade_timestamp"));
    const right = text("right").toUpperCase();
    const size = value("size");
    const price = value("price");
    const strike = value("strike");
    const side = right.startsWith("C")
      ? "call"
      : right.startsWith("P")
        ? "put"
        : null;
    if (
      ms == null ||
      !side ||
      !Number.isFinite(size) ||
      !Number.isFinite(price) ||
      !Number.isFinite(strike)
    )
      continue;
    const expiry = text("expiration");
    fills.push({
      contract: occ(text("symbol"), expiry, side, strike),
      side,
      strike,
      expiry,
      ms,
      sequence: value("sequence"),
      condition: value("condition"),
      size,
      exchange: value("exchange"),
      price,
      bid: value("bid") || 0,
      ask: value("ask") || 0,
    });
  }
  return fills;
}

const NO_DATA = 472;
const failures: Record<number, { message: string; transient: boolean }> = {
  404: {
    message: "The ThetaData terminal is out of date for this request.",
    transient: false,
  },
  471: {
    message:
      "The ThetaData plan does not include option trades. It needs Options Standard or Pro.",
    transient: false,
  },
  478: {
    message: "ThetaData dropped the session: another terminal may be running.",
    transient: true,
  },
};

async function request(path: string, params: URLSearchParams) {
  const base = baseUrl();
  if (!base)
    throw new AltUnavailable(
      "Option trades need a ThetaData subscription (THETADATA_URL).",
      503,
      false,
    );
  const response = await fetch(`${base}${path}?${params}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!response)
    throw new AltUnavailable("The ThetaData terminal did not answer.", 503);
  if (response.status === NO_DATA) return null;
  if (!response.ok) {
    const known = failures[response.status];
    throw new AltUnavailable(
      known?.message ?? `ThetaData answered ${response.status}.`,
      502,
      known?.transient ?? true,
    );
  }
  return response.text();
}

/** Trades of one root, or of one contract, over an inclusive stretch of a session. */
export function fetchFills(
  query: {
    root: string;
    contract?: { expiry: string; side: "call" | "put"; strike: number };
    date: string;
    fromMs: number;
    toMs: number;
  },
  background = false,
): Promise<Fill[]> {
  const { root, contract, date, fromMs, toMs } = query;
  const params = new URLSearchParams({
    symbol: root,
    expiration: contract?.expiry ?? "*",
    strike: contract ? contract.strike.toFixed(3) : "*",
    right: contract?.side ?? "both",
    date,
    start_time: clock(fromMs),
    end_time: clock(toMs),
    format: "csv",
  });
  return withSlot(background, async () => {
    const csv = await request("/v3/option/history/trade_quote", params);
    return csv === null ? [] : parseFills(csv);
  });
}
