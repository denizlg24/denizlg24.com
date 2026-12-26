"use client";

import { Provenance } from "@/components/alt/market";
import { Change, Failure, Loading, Tick } from "@/components/shared";
import { isQuoted, midOf, spreadBps } from "@/lib/ibkr";
import type { IbkrQuote, IbkrQuotes } from "@/lib/ibkr-types";
import {
  bpText,
  priceText,
  QUOTES_MS,
  StateBadge,
  useIbkrFeed,
} from "./shared";

type Instrument = readonly [key: string, name: string, digits: number];
type Group = {
  title: string;
  note?: string;
  items: readonly Instrument[];
};

const groups: Group[] = [
  {
    title: "Index CFDs",
    note: "contracts that track the index, not the index itself",
    items: [
      ["CFD:IBUS500", "S&P 500", 2],
      ["CFD:IBUS30", "Dow Jones 30", 2],
      ["CFD:IBUST100", "Nasdaq 100", 2],
      ["CFD:IBDE40", "DAX 40", 2],
      ["CFD:IBEU50", "Euro Stoxx 50", 2],
      ["CFD:IBFR40", "CAC 40", 2],
      ["CFD:IBGB100", "FTSE 100", 2],
      ["CFD:IBES35", "IBEX 35", 2],
      ["CFD:IBNL25", "AEX 25", 2],
      ["CFD:IBCH20", "SMI 20", 2],
      ["CFD:IBJP225", "Nikkei 225", 2],
      ["CFD:IBHK50", "Hong Kong 50", 2],
      ["CFD:IBAU200", "ASX 200", 2],
    ],
  },
  {
    title: "Currencies",
    items: [
      ["FX:EURUSD", "Euro / dollar", 5],
      ["FX:GBPUSD", "Pound / dollar", 5],
      ["FX:USDJPY", "Dollar / yen", 3],
      ["FX:USDCHF", "Dollar / franc", 5],
      ["FX:EURGBP", "Euro / pound", 5],
      ["FX:EURCHF", "Euro / franc", 5],
      ["FX:AUDUSD", "Aussie / dollar", 5],
      ["FX:USDCAD", "Dollar / loonie", 5],
      ["FX:EURSEK", "Euro / Swedish krona", 5],
      ["FX:EURNOK", "Euro / Norwegian krone", 5],
    ],
  },
  {
    title: "Metals",
    note: "spot, dollars an ounce",
    items: [
      ["CMDTY:XAUUSD", "Gold", 2],
      ["CMDTY:XAGUSD", "Silver", 3],
      ["CMDTY:XPTUSD", "Platinum", 2],
    ],
  },
  {
    title: "Crypto",
    note: "dollars, on Paxos",
    items: [
      ["CRYPTO:BTC", "Bitcoin", 2],
      ["IND:BRTI", "CME CF Bitcoin index", 2],
      ["CRYPTO:ETH", "Ether", 2],
      ["CRYPTO:SOL", "Solana", 2],
      ["CRYPTO:XRP", "XRP", 4],
      ["CRYPTO:LTC", "Litecoin", 2],
      ["CRYPTO:BCH", "Bitcoin Cash", 2],
      ["CRYPTO:DOGE", "Dogecoin", 5],
    ],
  },
  {
    title: "Funds",
    note: "priced once a day, after the close",
    items: [["FUND:VFIAX", "Vanguard 500 Index", 2]],
  },
];
const keys = groups
  .flatMap((group) => group.items.map(([key]) => key))
  .join(",");

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** An index is published, never quoted, so its last value is what shows it open. */
const isOpen = (quote: IbkrQuote | undefined) =>
  quote !== undefined &&
  (isQuoted(quote) || (quote.key.startsWith("IND:") && quote.last != null));

export function LiveMarkets() {
  const feed = useIbkrFeed<IbkrQuotes>("quotes", { keys }, QUOTES_MS);
  if (!feed.data)
    return feed.error ? (
      <Failure error={feed.error} retry={feed.retry} />
    ) : (
      <Loading message="Loading live markets" />
    );
  const quotes = new Map(
    feed.data.data.quotes.map((quote) => [quote.key, quote]),
  );
  return (
    <div className="term-stack live">
      <div className="desk-table-wrap">
        <table className="data-table term-table live-table">
          <thead>
            <tr>
              <th>Instrument</th>
              <th className="num">Prev close</th>
              <th
                className="num"
                title="Last trade, or the middle of the quote"
              >
                Price
              </th>
              <th className="num">Change</th>
              <th className="num">Bid</th>
              <th className="num">Ask</th>
              <th className="num">Spread bp</th>
              <th className="live-range-head">Day range</th>
              <th className="num">Updated</th>
            </tr>
          </thead>
          {groups.map((group) => {
            const open = group.items.some(([key]) => isOpen(quotes.get(key)));
            const fund = group.items.every(([key]) => key.startsWith("FUND:"));
            return (
              <tbody key={group.title}>
                <tr className="live-group">
                  <th colSpan={9} scope="colgroup">
                    <span>
                      <b>{group.title}</b>
                      {fund ? null : (
                        <StateBadge
                          state={
                            feed.broken ? "broken" : open ? "live" : "closed"
                          }
                        />
                      )}
                      {group.note ? <small>{group.note}</small> : null}
                    </span>
                  </th>
                </tr>
                {group.items.map((item) => (
                  <Row
                    key={item[0]}
                    instrument={item}
                    quote={quotes.get(item[0])}
                  />
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
      <Provenance result={feed.data} />
    </div>
  );
}

function Row({
  instrument: [key, name, digits],
  quote,
}: {
  instrument: Instrument;
  quote: IbkrQuote | undefined;
}) {
  const format = (value: number | null | undefined) => priceText(value, digits);
  const open = isOpen(quote);
  const price = quote ? (quote.last ?? midOf(quote)) : null;
  const close = quote?.previousClose;
  return (
    <tr title={quote?.error ?? undefined}>
      <th scope="row">
        {name} <small className="muted">{key.split(":")[1]}</small>
      </th>
      <td className="num muted">{format(close)}</td>
      <td className="num">
        <b>
          <Tick value={price} format={format} />
        </b>
      </td>
      <td className="num">
        <Change
          value={price != null && close ? (price / close - 1) * 100 : null}
        />
      </td>
      <td className="num">
        <Tick value={quote?.bid} format={format} />
      </td>
      <td className="num">
        <Tick value={quote?.ask} format={format} />
      </td>
      <td className="num">{quote ? bpText(spreadBps(quote)) : "—"}</td>
      <td>
        <DayRange
          low={quote?.low}
          high={quote?.high}
          price={price}
          format={format}
        />
      </td>
      <td className="num muted">
        {open && quote?.at ? clock.format(quote.at) : "—"}
      </td>
    </tr>
  );
}

function DayRange({
  low,
  high,
  price,
  format,
}: {
  low: number | null | undefined;
  high: number | null | undefined;
  price: number | null;
  format: (value: number) => string;
}) {
  if (low == null || high == null || high <= low)
    return <span className="muted">—</span>;
  const place =
    price == null
      ? null
      : Math.min(1, Math.max(0, (price - low) / (high - low))) * 100;
  return (
    <span className="live-range">
      <small>{format(low)}</small>
      <i aria-hidden>
        {place == null ? null : <b style={{ left: `${place}%` }} />}
      </i>
      <small>{format(high)}</small>
    </span>
  );
}
