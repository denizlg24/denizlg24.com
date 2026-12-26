"use client";

import { type CSSProperties, useState } from "react";
import { Provenance } from "@/components/alt/market";
import { isMissing, Stat } from "@/components/options/parts";
import { Change, Empty, Failure, Loading, Tick } from "@/components/shared";
import {
  type BestSide,
  bestSide,
  homeExchange,
  isQuoted,
  spreadBps,
  venueName,
} from "@/lib/ibkr";
import type { IbkrBook, IbkrListing, IbkrQuote } from "@/lib/ibkr-types";
import {
  bpText,
  priceText,
  QUOTES_MS,
  StateBadge,
  sizeText,
  useIbkrFeed,
} from "./shared";

declare module "react" {
  interface CSSProperties {
    "--depth"?: string;
  }
}

const changeOf = ({ last, previousClose }: IbkrQuote) =>
  last != null && previousClose ? (last / previousClose - 1) * 100 : null;

/** A European or Asian share on the venues beside its home exchange. */
export function LiveBook({ ticker }: { ticker: string }) {
  const home = homeExchange(ticker);
  const listing = useIbkrFeed<IbkrListing>(
    "listing",
    home ? { ticker } : null,
    QUOTES_MS,
  );
  const [chosen, setChosen] = useState<string>();
  const venues = listing.data?.data.venues ?? [];
  const venue = chosen ?? venues[0]?.venue;
  const book = useIbkrFeed<IbkrBook>(
    "book",
    venue ? { ticker, venue } : null,
    QUOTES_MS,
  );
  if (!home)
    return (
      <Empty title={`No live book for ${ticker}`}>
        It covers European, Korean and Abu Dhabi listings, such as ASML.AS.
      </Empty>
    );
  if (!listing.data)
    return isMissing(listing.error) ? (
      <Empty title={`${ticker} is not quoted on these venues`} />
    ) : listing.error ? (
      <Failure error={listing.error} retry={listing.retry} />
    ) : (
      <Loading message="Loading venues" />
    );
  const { currency } = listing.data.data;
  const unit = currency === "GBP" ? "pence" : currency;
  const digits = currency === "KRW" ? 0 : undefined;
  const price = (value: number | null | undefined) => priceText(value, digits);
  const open = venues.some(isQuoted);
  const bid = bestSide(venues, "bid");
  const ask = bestSide(venues, "ask");
  const best = { bid: bid?.price, ask: ask?.price };
  const close = venues.find((item) => item.previousClose != null);
  const at = (side: BestSide | null) =>
    side
      ? `× ${sizeText(side.size)} · ${side.venues.map(venueName).join(", ")}`
      : undefined;
  return (
    <div className="term-stack live">
      <div className="live-head">
        <StateBadge
          state={listing.broken ? "broken" : open ? "live" : "closed"}
        />
        <p className="opt-note">
          {home.isVenue
            ? `Quotes from ${home.exchange}`
            : `Quotes from alternative venues, not from ${home.exchange}`}
          , in {unit}.
          {open ? "" : " Nobody is quoting now; the previous close is shown."}
        </p>
      </div>
      <dl className="quant-stats opt-stats live-best">
        <Stat
          label="Best bid"
          value={<Tick value={bid?.price} format={price} />}
          sub={at(bid)}
        />
        <Stat
          label="Best offer"
          value={<Tick value={ask?.price} format={price} />}
          sub={at(ask)}
        />
        <Stat
          label="Spread"
          value={bpText(spreadBps(best))}
          sub={open ? "bp" : undefined}
          hint="Best offer less best bid, in basis points of the middle"
        />
        <Stat label="Previous close" value={price(close?.previousClose)} />
      </dl>
      <div className="desk-table-wrap">
        <table className="data-table term-table live-table">
          <thead>
            <tr>
              <th>Venue</th>
              <th className="num">Bid</th>
              <th className="num">Size</th>
              <th className="num">Ask</th>
              <th className="num">Size</th>
              <th className="num">Spread bp</th>
              <th className="num">Last</th>
              <th className="num">Change</th>
              <th className="num">Volume</th>
            </tr>
          </thead>
          <tbody>
            {venues.map((item) => (
              <tr
                key={item.key}
                className={item.venue === venue ? "selected" : undefined}
                title={item.error ?? undefined}
              >
                <th scope="row">
                  <button
                    type="button"
                    className="security-link"
                    aria-pressed={item.venue === venue}
                    title="Show its order book"
                    onClick={() => setChosen(item.venue)}
                  >
                    {venueName(item.venue ?? "")}
                  </button>{" "}
                  <small className="muted">{item.venue}</small>
                </th>
                <td className="num" data-best={same(item.bid, bid)}>
                  <Tick value={item.bid} format={price} />
                </td>
                <td className="num muted">{sizeText(item.bidSize)}</td>
                <td className="num" data-best={same(item.ask, ask)}>
                  <Tick value={item.ask} format={price} />
                </td>
                <td className="num muted">{sizeText(item.askSize)}</td>
                <td className="num">{bpText(spreadBps(item))}</td>
                <td className="num">
                  <Tick value={item.last} format={price} />
                </td>
                <td className="num">
                  <Change value={changeOf(item)} />
                </td>
                <td className="num">{sizeText(item.volume)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {venue ? (
        <section className="term-block">
          <h3>Order book, {venueName(venue)}</h3>
          {book.data ? (
            <Ladder book={book.data.data} price={price} open={open} />
          ) : book.error ? (
            <Failure error={book.error} retry={book.retry} />
          ) : (
            <Loading message="Loading the order book" />
          )}
        </section>
      ) : null}
      <Provenance result={listing.data} />
    </div>
  );
}

const same = (price: number | null | undefined, best: BestSide | null) =>
  (price != null && price === best?.price) || undefined;

const summed = (levels: IbkrBook["bids"]) => {
  let total = 0;
  return levels.map((level) => {
    total += level.size;
    return { ...level, total };
  });
};

function Ladder({
  book,
  price,
  open,
}: {
  book: IbkrBook;
  price: (value: number | null | undefined) => string;
  open: boolean;
}) {
  const bids = summed(book.bids);
  const asks = summed(book.asks);
  const rows = Math.max(bids.length, asks.length);
  if (!rows)
    return (
      <Empty
        title={
          open
            ? `No orders showing on ${venueName(book.venue)}`
            : "The book is empty while the market is closed"
        }
      />
    );
  const largest = Math.max(...[...bids, ...asks].map((level) => level.size));
  const depth = (size: number | undefined): CSSProperties => ({
    "--depth": `${((size ?? 0) / largest) * 100}%`,
  });
  return (
    <table className="data-table term-table live-ladder">
      <thead>
        <tr>
          <th className="num">Total</th>
          <th className="num">Size</th>
          <th className="num">Bid</th>
          <th>Ask</th>
          <th>Size</th>
          <th>Total</th>
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: rows }, (_, index) => {
          const bid = bids[index];
          const ask = asks[index];
          return (
            <tr key={index}>
              <td className="num muted">{sizeText(bid?.total)}</td>
              <td className="num" data-depth="bid" style={depth(bid?.size)}>
                {sizeText(bid?.size)}
              </td>
              <td className="num positive">{price(bid?.price)}</td>
              <td className="negative">{price(ask?.price)}</td>
              <td data-depth="ask" style={depth(ask?.size)}>
                {sizeText(ask?.size)}
              </td>
              <td className="muted">{sizeText(ask?.total)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
