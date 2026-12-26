"""Trades of single option contracts from an IB Gateway, each with its quote.

IBKR streams no option trades. It serves them as history, stamped to the
second, so each open contract is polled and its quotes are streamed to tell
which side a trade was on. Trades from before the stream started get the
average bid and ask of their five seconds instead, and the largest of those
are then judged again by the exact quotes around them.
"""

import asyncio
import logging
import math
import os
import re
import time
import uuid
from bisect import bisect_left, bisect_right
from collections import deque
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from ib_async import IB, Option
from ib_async.ib import StartupFetchNONE
from ib_async.wrapper import RequestError

log = logging.getLogger("uvicorn.error")
NEW_YORK = ZoneInfo("America/New_York")
OPEN = 9 * 3600 + 30 * 60
CLOSE = 16 * 3600 + 15 * 60
OCC = re.compile(r"([A-Z]{1,6})(\d{2})(0[1-9]|1[0-2])([0-2]\d|3[01])([CP])(\d{8})")
INDICES = {"GSPC": "SPX"}

BATCH = 1000
POLL_SECONDS = 20
# A trade can reach IBKR's history a few seconds after it happened.
SETTLE_SECONDS = 5
BAR_SECONDS = 5
CHUNK_SECONDS = 3600
IDLE_SECONDS = 60
RETRY_SECONDS = 15
KEEP_SECONDS = 1800
MAX_OPEN = 5
MAX_KEPT = 20
PAGE = 5000
# Average quotes place many trades wrongly, so the money is looked at closer.
REFINE_TRADES = 20
REFINE_PREMIUM = 10_000
# OPRA message types whose price is set by a whole order, not this contract's quote.
MULTI_LEG = frozenset("fghijklmnopqrstu")

MISSING = "The IBKR account has no live OPRA subscription for this contract."
BUSY = "IBKR is sending live quotes to another session of this login."
NOTICES = {
    354: MISSING,
    10089: MISSING,
    10090: MISSING,
    10168: MISSING,
    10186: MISSING,
    10197: BUSY,
}


class Pacer:
    """IBKR allows 60 history requests in ten minutes, and six in two seconds
    for one contract. Quote history counts twice. Loading the past may use only
    part of that, or it would stop the polls for new trades."""

    def __init__(self, limit=55, past=25, window=600.0, gap=0.4, clock=time.monotonic):
        self.limit, self.past, self.window, self.gap = limit, past, window, gap
        self.clock = clock
        self.spent, self.spent_past = deque(), deque()

    def _expire(self):
        since = self.clock() - self.window
        for spent in (self.spent, self.spent_past):
            while spent and spent[0] <= since:
                spent.popleft()

    def delay(self, cost):
        """Seconds until a request of this cost may go out."""
        self._expire()
        now = self.clock()
        wait = self.spent[-1] + self.gap - now if self.spent else 0
        over = len(self.spent) + cost - self.limit
        if over > 0:
            wait = max(wait, self.spent[over - 1] + self.window - now)
        return max(0, wait)

    def has_room_for_past(self, reserve=0):
        self._expire()
        return len(self.spent_past) < self.past - reserve

    def spend(self, cost, past=False):
        now = self.clock()
        self.spent.extend([now] * cost)
        if past:
            self.spent_past.extend([now] * cost)


def side_from_quotes(price, quotes):
    """The side of a trade given every (bid, ask) seen in its second.

    Returns (side, bid, ask): "buy" at an ask, "sell" at a bid, "mid" between
    them all, and None when both a bid and an ask match.
    """
    usable = [(bid, ask) for bid, ask in quotes if 0 <= bid < ask]
    if not usable:
        return None, 0.0, 0.0
    asks = [quote for quote in usable if price >= quote[1]]
    bids = [quote for quote in usable if price <= quote[0]]
    if asks and bids:
        return None, 0.0, 0.0
    if asks:
        return "buy", *asks[-1]
    if bids:
        return "sell", *bids[-1]
    return "mid", *usable[-1]


def side_from_average(price, bid, ask):
    """The side of a trade given its interval's average quote.

    Averages sit between the quotes that traded, so near an edge counts as at it.
    """
    if not 0 <= bid < ask:
        return None, 0.0, 0.0
    place = (price - bid) / (ask - bid)
    side = "buy" if place >= 0.85 else "sell" if place <= 0.15 else "mid"
    return side, bid, ask


def parse_contract(symbol, contract):
    match = OCC.fullmatch(contract)
    if not match:
        raise HTTPException(422, "contract is an OCC symbol")
    root, year, month, day, right, strike = match.groups()
    name = symbol.removeprefix("^")
    return Option(
        symbol=INDICES.get(name, name).replace("-", " "),
        lastTradeDateOrContractMonth=f"20{year}{month}{day}",
        strike=int(strike) / 1000,
        right=right,
        exchange="SMART",
        currency="USD",
        multiplier="100",
        tradingClass=root,
    )


def valid(value):
    return isinstance(value, int | float) and math.isfinite(value) and value >= 0


class Quotes:
    """Quotes as they arrived, and the stretches during which they did."""

    def __init__(self):
        self.times, self.values, self.spans = [], [], []
        self.live = False

    def add(self, at, bid, ask):
        if not self.live:
            self.live = True
            self.spans.append([at, None])
        if not self.values or self.values[-1] != (bid, ask):
            self.times.append(at)
            self.values.append((bid, ask))

    def stop(self, at):
        if self.live:
            self.spans[-1][1] = at
        self.live = False

    def during(self, second):
        """Quotes in force in a second, or None when they were not streaming.

        Our clock and IBKR's differ a little, hence the margin.
        """
        start, end = second - 0.3, second + 1.3
        if not any(
            since <= start and (until is None or end <= until)
            for since, until in self.spans
        ):
            return None
        first = max(0, bisect_right(self.times, start) - 1)
        return self.values[first : bisect_right(self.times, end)]


class Tape:
    """One contract's trades in one session, filled in from the latest back."""

    def __init__(self, gateway, contract, session):
        self.gateway, self.contract = gateway, contract
        midnight = datetime.combine(session, datetime.min.time(), NEW_YORK)
        self.midnight = midnight.timestamp()
        self.run = uuid.uuid4().hex
        self.fills = []
        self.averages, self.averaged_to = {}, {}
        self.quotes = Quotes()
        self.high = self.low = None
        self.filled = False
        self.refined, self.looked = 0, set()
        self.refining = False
        self.notice = self.error = None
        self.used = time.monotonic()
        self.task = None
        self.retry_at = 0
        self.progress = asyncio.Event()

    @property
    def opened(self):
        return self.midnight + OPEN

    @property
    def closed(self):
        return self.midnight + CLOSE

    @property
    def ended(self):
        return time.time() > self.closed + 120

    @property
    def finished(self):
        return (
            self.filled
            and self.ended
            and self.high >= self.closed
            and not self.refining
            and self.unclear() is None
        )

    def clock(self, at):
        """Milliseconds into the New York day."""
        return None if at is None else round((at - self.midnight) * 1000)

    def touch(self):
        self.used = time.monotonic()
        idle = self.task is None or self.task.done()
        if idle and not self.finished and self.used >= self.retry_at:
            self.task = asyncio.create_task(self.follow())

    async def follow(self):
        ticker = None

        def on_quote(update):
            if valid(update.bid) and valid(update.ask) and update.ask > 0:
                self.notice = None
                self.quotes.add(time.time(), update.bid, update.ask)

        try:
            ib = await self.gateway.connected()
            if not self.contract.conId:
                found = await ib.qualifyContractsAsync(self.contract)
                if not found or found[0] is None:
                    raise HTTPException(404, "IBKR does not list this contract")
            if not self.ended:
                ticker = ib.reqMktData(self.contract)
                ticker.updateEvent += on_quote
            if self.high is None:
                self.high = self.low = min(
                    self.closed, max(self.opened, int(time.time()) - SETTLE_SECONDS)
                )
            polled = -math.inf
            while not self.finished and time.monotonic() - self.used < IDLE_SECONDS:
                due = polled + POLL_SECONDS - time.monotonic()
                if self.high < self.closed and due <= 0:
                    polled = time.monotonic()
                    await self.forward(ib)
                elif not self.filled and self.gateway.pacer.has_room_for_past():
                    await self.backward(ib)
                elif (
                    self.filled
                    and self.gateway.pacer.has_room_for_past(reserve=8)
                    and (fill := self.unclear())
                ):
                    self.refining = True
                    try:
                        await self.refine(ib, fill)
                    finally:
                        self.refining = False
                else:
                    await asyncio.sleep(1)
                self.error = None
                self.progress.set()
        except HTTPException as error:
            self.error = error
            self.retry_at = time.monotonic() + RETRY_SECONDS
        except Exception as error:
            expected = isinstance(error, RequestError | OSError | TimeoutError)
            log.warning(
                "IBKR trades failed (%s)", str(error)[:200], exc_info=not expected
            )
            self.error = HTTPException(502, "IBKR did not send this contract's trades")
            self.retry_at = time.monotonic() + RETRY_SECONDS
        finally:
            self.quotes.stop(time.time())
            if ticker is not None:
                ticker.updateEvent -= on_quote
                if self.gateway.ib.isConnected():
                    self.gateway.ib.cancelMktData(self.contract)
            self.progress.set()

    async def forward(self, ib):
        """Trades since the last poll."""
        while True:
            until = min(self.closed, int(time.time()) - SETTLE_SECONDS)
            if until <= self.high:
                return
            ticks = await self.gateway.history(
                lambda: ib.reqHistoricalTicksAsync(
                    self.contract, self.moment(self.high), "", BATCH, "TRADES", True
                )
            )
            full = len(ticks) >= BATCH
            if full:
                # The last second may be cut short, unless it is all there is.
                last = int(ticks[-1].time.timestamp())
                until = min(until, max(last, self.high + 1))
            await self.add(ib, ticks, self.high, until)
            self.high = until
            if not full:
                return

    async def backward(self, ib):
        """The batch of trades before the earliest one held."""
        for end in (self.low, self.low - 1):
            ticks = await self.gateway.history(
                lambda end=end: ib.reqHistoricalTicksAsync(
                    self.contract, "", self.moment(end), BATCH, "TRADES", True
                ),
                past=True,
            )
            # The second already held can fill a whole batch by itself.
            if len(ticks) < BATCH or ticks[0].time.timestamp() < self.low:
                break
        since = self.opened
        if len(ticks) >= BATCH:
            first = int(ticks[0].time.timestamp())
            since = max(since, min(first + 1, self.low - 1))
        await self.add(ib, ticks, since, self.low)
        self.low = since
        self.filled = since <= self.opened

    async def add(self, ib, ticks, since, until):
        """Keeps the trades of whole seconds in [since, until), sides worked out."""
        found, place, previous = [], 0, None
        for tick in ticks:
            second = int(tick.time.timestamp())
            place = place + 1 if second == previous else 0
            previous = second
            if since <= second < until and tick.size > 0:
                found.append((second, place, tick))
        for second, place, tick in found:
            seen = self.quotes.during(second)
            if seen is None:
                await self.average(ib, second)
                bar = self.averages.get(second // BAR_SECONDS)
                side, bid, ask = side_from_average(tick.price, *(bar or (0, 0)))
            else:
                side, bid, ask = side_from_quotes(tick.price, seen)
            if tick.specialConditions:
                self.gateway.note_condition(tick.specialConditions)
            self.fills.append(
                {
                    "ms": self.clock(second),
                    "sequence": place,
                    "size": float(tick.size),
                    "exchange": tick.exchange,
                    "price": tick.price,
                    "bid": bid,
                    "ask": ask,
                    "aggressor": side,
                    "averaged": seen is None,
                    "condition": tick.specialConditions or "",
                }
            )

    def unclear(self):
        """The largest trade still judged by an average quote, if worth asking."""
        if self.refined >= REFINE_TRADES:
            return None
        return max(
            (
                fill
                for fill in self.fills
                if fill["averaged"]
                and fill["ms"] not in self.looked
                and fill["price"] * fill["size"] * 100 >= REFINE_PREMIUM
                and not MULTI_LEG.intersection(fill["condition"])
            ),
            key=lambda fill: fill["price"] * fill["size"],
            default=None,
        )

    async def refine(self, ib, fill):
        """Judges a trade, and any others in reach, by the exact quotes."""
        self.looked.add(fill["ms"])
        self.refined += 1
        end = self.midnight + fill["ms"] / 1000 + 1
        ticks = await self.gateway.history(
            lambda: ib.reqHistoricalTicksAsync(
                self.contract, "", self.moment(end), BATCH, "BID_ASK", True
            ),
            cost=2,
            past=True,
        )
        if not ticks:
            return
        times = [int(tick.time.timestamp()) for tick in ticks]
        changed = False
        for other in self.fills:
            second = round(self.midnight + other["ms"] / 1000)
            # The quote in force when the second began has to be among them.
            if not other["averaged"] or not times[0] < second < end:
                continue
            first = bisect_left(times, second) - 1
            seen = [
                (float(tick.priceBid), float(tick.priceAsk))
                for tick in ticks[first : bisect_right(times, second)]
            ]
            side, bid, ask = side_from_quotes(other["price"], seen)
            if side is None:
                continue
            other.update(aggressor=side, bid=bid, ask=ask, averaged=False)
            changed = True
        if changed:
            # Readers hold the old sides, so they have to start over.
            self.run = uuid.uuid4().hex

    async def average(self, ib, second):
        """Loads the hour of average quotes a second falls in."""
        chunk = int((second - self.opened) // CHUNK_SECONDS)
        # The hour in progress is loaded as far as it goes, then again if needed.
        if second < self.averaged_to.get(chunk, 0):
            return
        end = min(
            self.closed, self.opened + (chunk + 1) * CHUNK_SECONDS, int(time.time())
        )
        bars = await self.gateway.history(
            lambda: ib.reqHistoricalDataAsync(
                self.contract,
                self.moment(end),
                f"{CHUNK_SECONDS} S",
                f"{BAR_SECONDS} secs",
                "BID_ASK",
                True,
                formatDate=2,
            ),
            cost=2,
            past=True,
        )
        for bar in bars:
            if (
                isinstance(bar.date, datetime)
                and bar.open is not None
                and bar.close is not None
            ):
                # BID_ASK bars open at the average bid and close at the average ask.
                key = int(bar.date.timestamp()) // BAR_SECONDS
                self.averages[key] = (float(bar.open), float(bar.close))
        self.averaged_to[chunk] = max(end, second + 1)

    @staticmethod
    def moment(at):
        return datetime.fromtimestamp(int(at), UTC)


class Gateway:
    def __init__(self, address):
        host, _, port = address.partition(":")
        self.host, self.port = host, int(port or 4001)
        self.ib = IB()
        self.ib.RaiseRequestErrors = True
        self.ib.errorEvent += self.on_error
        self.pacer = Pacer()
        self.connecting = asyncio.Lock()
        self.tapes = {}
        self.conditions = set()

    async def connected(self):
        async with self.connecting:
            if not self.ib.isConnected():
                try:
                    await self.ib.connectAsync(
                        self.host,
                        self.port,
                        clientId=int(os.environ.get("IBKR_CLIENT_ID") or 71),
                        timeout=8,
                        readonly=True,
                        fetchFields=StartupFetchNONE,
                    )
                except (OSError, TimeoutError, ConnectionError) as error:
                    raise HTTPException(
                        503, "The IBKR gateway is not logged in"
                    ) from error
                self.ib.reqMarketDataType(1)
        return self.ib

    async def history(self, request, cost=1, past=False):
        """One paced history request; no data comes back as an empty list."""
        for last in (False, True):
            while delay := self.pacer.delay(cost):
                await asyncio.sleep(delay)
            self.pacer.spend(cost, past)
            try:
                return await asyncio.wait_for(request(), 40)
            except RequestError as error:
                text = error.message.lower()
                if "no data" in text:
                    return []
                if error.code in NOTICES:
                    raise HTTPException(502, NOTICES[error.code]) from error
                if "pacing" not in text or last:
                    raise
                await asyncio.sleep(60)

    def on_error(self, _request, code, _message, contract, *_rest):
        if code in NOTICES and contract is not None:
            for tape in self.tapes.values():
                if tape.contract.conId == contract.conId:
                    tape.notice = NOTICES[code]
                    tape.quotes.stop(time.time())

    def note_condition(self, text):
        if text not in self.conditions and len(self.conditions) < 200:
            self.conditions.add(text)
            log.info("IBKR option trade condition seen: %r", text)

    def tape(self, symbol, contract, session):
        now = time.monotonic()
        for key, tape in list(self.tapes.items()):
            if now - tape.used > KEEP_SECONDS:
                del self.tapes[key]
        key = (contract, session)
        if key not in self.tapes:
            running = [
                tape
                for tape in self.tapes.values()
                if tape.task is not None and not tape.task.done()
            ]
            if len(running) >= MAX_OPEN:
                raise HTTPException(
                    503,
                    f"Already following {MAX_OPEN} contracts. Try again in a minute.",
                )
            self.tapes[key] = Tape(self, parse_contract(symbol, contract), session)
            while len(self.tapes) > MAX_KEPT:
                oldest = min(self.tapes, key=lambda item: self.tapes[item].used)
                if tape := self.tapes.pop(oldest):
                    tape.task and tape.task.cancel()
        return self.tapes[key]


gateway = None


def shared():
    """The one connection every IBKR route uses."""
    global gateway
    address = os.environ.get("IBKR_GATEWAY")
    if not address:
        raise HTTPException(503, "IBKR_GATEWAY is not set")
    if gateway is None:
        gateway = Gateway(address)
    return gateway


async def option_fills(symbol, contract, session: date, run, after):
    """Trades found since `after`, in the order they were found."""
    if session > datetime.now(NEW_YORK).date():
        raise HTTPException(422, "That session has not traded yet")
    tape = shared().tape(symbol, contract, session)
    tape.touch()
    offset = after if run == tape.run else 0
    if offset >= len(tape.fills) and not tape.finished:
        tape.progress.clear()
        try:
            await asyncio.wait_for(tape.progress.wait(), 6 if not tape.fills else 1)
        except TimeoutError:
            pass
    if tape.error and not tape.fills:
        raise tape.error
    page = tape.fills[offset : offset + PAGE]
    return {
        "run": tape.run,
        "fills": page,
        "next": offset + len(page),
        "more": offset + len(page) < len(tape.fills),
        "coveredFrom": tape.clock(tape.low),
        "coveredTo": tape.clock(tape.high),
        "filled": tape.filled,
        "complete": tape.finished,
        "live": tape.quotes.live,
        "notice": tape.error.detail if tape.error else tape.notice,
    }
