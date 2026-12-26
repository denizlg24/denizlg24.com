/** European listings of European companies and funds, out of everything quoted there. */

export type Listing = {
  symbol: string;
  currency?: string;
  exchange?: string;
  longName?: string;
  shortName?: string;
  regularMarketPrice?: number;
  regularMarketTime?: number;
  averageDailyVolume3Month?: number;
  marketCap?: number;
};
export type Rates = Record<string, number>;

export const exchangeNames: Record<string, string> = {
  GER: "Xetra",
  PAR: "Euronext Paris",
  AMS: "Euronext Amsterdam",
  BRU: "Euronext Brussels",
  LIS: "Euronext Lisbon",
  ISE: "Euronext Dublin",
  OSL: "Oslo Børs",
  MIL: "Borsa Italiana",
  MCE: "Bolsa de Madrid",
  LSE: "London",
  EBS: "SIX Swiss",
  STO: "Nasdaq Stockholm",
  CPH: "Nasdaq Copenhagen",
  HEL: "Nasdaq Helsinki",
  VIE: "Vienna",
};

/**
 * A day's trading over the company's value. At home it is a thousandth or
 * so; Apple in Frankfurt trades a few millionths of Apple.
 */
const HOME_TURNOVER = 5e-5;
/** London's codes for quoting other exchanges' shares, such as 0R2V.L. */
const FOREIGN_LINE = /^0[A-Z0-9]{3}\.L$/;
const FORGOTTEN_MS = 14 * 86_400_000;

/** `GBp` and its like are hundredths of the currency they are named after. */
export const majorOf = (currency: string) =>
  currency === "GBp" ? "GBP" : currency;

export const rateOf = (currency: string | undefined, rates: Rates) => {
  const rate = currency ? rates[majorOf(currency)] : undefined;
  return rate && currency !== majorOf(currency ?? "") ? rate / 100 : rate;
};

/** USD traded on a usual day. */
export const usualTurnover = (listing: Listing, rates: Rates) =>
  (listing.averageDailyVolume3Month ?? 0) *
  (listing.regularMarketPrice ?? 0) *
  (rateOf(listing.currency, rates) ?? 0);

const capOf = (listing: Listing, rates: Rates) =>
  (listing.marketCap ?? 0) * (rates[majorOf(listing.currency ?? "")] ?? 0);

/** A company's name without what varies between its listings. */
export const nameKey = (listing: Listing) =>
  (listing.longName ?? listing.shortName ?? listing.symbol)
    .toLowerCase()
    .replace(/\(publ\)/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");

function groups<T extends Listing>(listings: T[], rates: Rates) {
  const byName = new Map<string, T[]>();
  for (const listing of listings) {
    const key = nameKey(listing);
    const held = byName.get(key);
    if (held) held.push(listing);
    else byName.set(key, [listing]);
  }
  return [...byName.values()].map((group) =>
    [...group].sort(
      (a, b) => usualTurnover(b, rates) - usualTurnover(a, rates),
    ),
  );
}

const current = (listing: Listing, now: number) =>
  !FOREIGN_LINE.test(listing.symbol) &&
  (listing.regularMarketTime ?? 0) * 1000 > now - FORGOTTEN_MS;

/** Each company once, at its busiest listing, share classes included. Caps come out in USD. */
export function homeStocks<T extends Listing>(
  listings: T[],
  rates: Rates,
  minCap: number,
  now = Date.now(),
): T[] {
  const kept = listings.flatMap((listing) => {
    const cap = capOf(listing, rates);
    return rateOf(listing.currency, rates) !== undefined &&
      current(listing, now) &&
      cap >= minCap &&
      usualTurnover(listing, rates) >= cap * HOME_TURNOVER
      ? [{ ...listing, marketCap: cap }]
      : [];
  });
  return groups(kept, rates).flatMap(([busiest]) => (busiest ? [busiest] : []));
}

/** Each fund once: its listings, busiest first, and what they trade together. */
export function tradedFunds<T extends Listing>(
  listings: T[],
  rates: Rates,
  minTurnover: number,
  now = Date.now(),
): { listings: T[]; turnover: number }[] {
  return groups(
    listings.filter(
      (listing) => current(listing, now) && usualTurnover(listing, rates) > 0,
    ),
    rates,
  )
    .map((group) => ({
      listings: group,
      turnover: group.reduce(
        (total, listing) => total + usualTurnover(listing, rates),
        0,
      ),
    }))
    .filter(({ turnover }) => turnover >= minTurnover);
}
