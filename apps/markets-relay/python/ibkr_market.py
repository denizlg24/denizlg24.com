"""Live quotes, order books and bonds from the owner's IB Gateway.

An instrument is named by a key, `KIND:rest`, so readers can ask for any mix:

    OPT:NVDA:NVDA270115C00145000   EQ:SAP.DE        EQ:SAP.DE@CHIXDE
    FX:EURUSD   CMDTY:XAUUSD   CFD:IBDE40   CRYPTO:BTC   IND:BRTI
    FUND:VFIAX  BOND:266292942

A line stays open while someone keeps reading it. IBKR allows 100 at once.
"""

import asyncio
import logging
import math
import re
import time
from datetime import UTC, date, datetime

from fastapi import HTTPException
from ib_async import CFD, Bond, Contract, Crypto, Forex, Stock
from ib_async.wrapper import RequestError

import ibkr

log = logging.getLogger("uvicorn.error")
MAX_LINES = 90
MAX_BOOKS = 3
MAX_KEYS = 60
IDLE_SECONDS = 45
FIRST_WAIT = 4
UNKNOWN_SECONDS = 3600
FAILED_SECONDS = 300
BOOK_ROWS = 10
BONDS_SECONDS = 12 * 3600
PICKS_SECONDS = 3600
PICK_WAIT = 12
REMEMBER_SECONDS = 6 * 3600
# Percentage points below its neighbours at which a yield is not a plain bond's.
REAL_YIELD_GAP = 0.6

# Yahoo suffix: currency and the venues whose quotes the free feeds carry. The
# European home exchanges themselves are not subscribed.
MARKETS = {
    "DE": ("EUR", ("CHIXDE", "BATEDE", "TGATE")),
    "AS": ("EUR", ("CHIXEN", "BATEEN", "TGATE")),
    "PA": ("EUR", ("CHIXEN", "BATEEN", "TGATE")),
    "BR": ("EUR", ("CHIXEN", "BATEEN", "TGATE")),
    "MI": ("EUR", ("CHIXIT", "BATEIT", "TGATE")),
    "MC": ("EUR", ("CHIXES", "BATEES")),
    # London shares are quoted in pence.
    "L": ("GBP", ("CHIXUK", "BATEUK", "AQXEUK")),
    "SW": ("CHF", ("CHIXCH", "BATECH", "AQXECH")),
    "CO": ("DKK", ("CHIXDK", "BATEDK")),
    "OL": ("NOK", ("CHIXNO", "BATENO")),
    "ST": ("SEK", ("CHIXSE", "BATESE")),
    "HE": ("EUR", ("CHIXFI", "TGATE")),
    "KS": ("KRW", ("KRX",)),
    "AE": ("AED", ("ADX",)),
}
CFDS = {
    "IBUS500": "USD",
    "IBUS30": "USD",
    "IBUST100": "USD",
    "IBDE40": "EUR",
    "IBEU50": "EUR",
    "IBFR40": "EUR",
    "IBGB100": "GBP",
    "IBES35": "EUR",
    "IBNL25": "EUR",
    "IBCH20": "CHF",
    "IBJP225": "JPY",
    "IBHK50": "HKD",
    "IBAU200": "AUD",
}
# Governments: IBKR's issuers (it splits German Bunds and Bobls), coupons a year.
GOVERNMENTS = {
    "US": (("US-T",), 2),
    "DE": (("e1388817", "e1369827"), 1),
    "FR": (("e1672081",), 1),
    "IT": (("e1676399",), 2),
    "ES": (("e1676424",), 1),
    "GB": (("e1665352",), 2),
    "NL": (("e1672085",), 1),
    "PT": (("e1669288",), 1),
}
NAME = re.compile(r"[A-Z0-9.\-]{1,20}")
DESCRIPTION = re.compile(
    r"^(?P<issuer>.+?) (?P<coupon>\d+(?:\.\d+)?|\d+ \d/\d+|\d/\d+) "
    r"(?P<month>\d\d)/(?P<day>\d\d)/(?P<year>\d\d)$"
)


def split_ticker(ticker):
    """A Yahoo ticker as (symbol at IBKR, currency, venues)."""
    symbol, _, suffix = ticker.rpartition(".")
    market = MARKETS.get(suffix)
    if not symbol or market is None or not NAME.fullmatch(symbol):
        return None
    if suffix == "L" and len(symbol) < 3:
        # London pads short codes with a dot, which Yahoo leaves out.
        symbol += "."
    return symbol.replace("-", "."), *market


def instrument(key):
    """The IBKR contract a key stands for."""
    kind, _, rest = key.partition(":")
    if kind == "OPT":
        symbol, _, occ = rest.partition(":")
        return ibkr.parse_contract(symbol, occ)
    if kind == "EQ":
        ticker, at, venue = rest.partition("@")
        if (found := split_ticker(ticker)) and bool(at) == bool(venue):
            symbol, currency, venues = found
            if not venue or venue in venues:
                return Stock(symbol, venue or venues[0], currency)
    elif kind == "CFD" and rest in CFDS:
        return CFD(rest, "SMART", CFDS[rest])
    elif kind == "FX" and re.fullmatch(r"[A-Z]{6}", rest):
        return Forex(rest)
    elif kind == "CMDTY" and re.fullmatch(r"X[A-Z]{5}", rest):
        return Contract(
            secType="CMDTY", symbol=rest, exchange="SMART", currency=rest[3:]
        )
    elif kind == "CRYPTO" and re.fullmatch(r"[A-Z]{2,6}", rest):
        return Crypto(rest, "PAXOS", "USD")
    elif kind == "IND" and rest == "BRTI":
        return Contract(secType="IND", symbol=rest, exchange="CME", currency="USD")
    elif kind == "FUND" and re.fullmatch(r"[A-Z]{5}", rest):
        return Contract(
            secType="FUND", symbol=rest, exchange="FUNDSERV", currency="USD"
        )
    elif kind == "BOND" and re.fullmatch(r"\d{1,12}", rest):
        return Bond(conId=int(rest), exchange="SMART")
    raise HTTPException(422, f"Unknown instrument {key[:40]}")


def number(value, negative=False):
    """IBKR says "nothing" with None, NaN, -1 and the largest float."""
    try:
        value = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(value) or abs(value) > 1e300:
        return None
    return value if negative or value > 0 else None


def parse_description(text):
    """(coupon in percent, maturity) from "AAPL 4 3/8 05/13/45"."""
    match = DESCRIPTION.match(text or "")
    if not match:
        return None
    coupon = 0.0
    for part in match["coupon"].split():
        top, _, bottom = part.partition("/")
        if bottom and not int(bottom):
            return None
        coupon += float(top) / float(bottom) if bottom else float(top)
    try:
        maturity = date(
            2000 + int(match["year"]), int(match["month"]), int(match["day"])
        )
    except ValueError:
        return None
    return coupon, maturity


def bond_yield(price, coupon, years, paid=2):
    """Yield to maturity in percent from a clean price, compounded `paid` times a year.

    Accrued interest is counted from the last coupon, as if coupons ran back
    from maturity in even steps.
    """
    if not price or price <= 0 or years is None or years <= 0:
        return None
    periods = math.ceil(years * paid - 1e-9)
    first = years * paid - (periods - 1)
    dirty = price + coupon / paid * (1 - first)

    def value(rate):
        step = 1 + rate / 100 / paid
        coupons = sum(coupon / paid / step ** (first + n) for n in range(periods))
        return coupons + 100 / step ** (first + periods - 1)

    low, high = -50.0, 10_000.0
    if not value(high) <= dirty <= value(low):
        return None
    for _ in range(80):
        middle = (low + high) / 2
        if value(middle) > dirty:
            low = middle
        else:
            high = middle
    return round((low + high) / 2, 4)


def typical(rows, near_tenor):
    """One bond per tenor: the middle yield of the few nearest to it.

    IBKR does not mark inflation-linked bonds. Theirs is a real yield, well
    below their neighbours', so those are passed over first.
    """
    picked = []
    for tenor, near in near_tenor.items():
        priced = sorted(
            (
                rows[bond["conId"]]
                for bond in near
                if rows[bond["conId"]]["yield"] is not None
            ),
            key=lambda row: row["yield"],
        )
        if priced:
            floor = priced[-1]["yield"] - REAL_YIELD_GAP
            priced = [row for row in priced if row["yield"] >= floor]
            picked.append(priced[len(priced) // 2] | {"tenor": tenor})
    return picked


class Line:
    """One open quote subscription."""

    def __init__(self, key):
        self.key, self.used = key, time.monotonic()
        self.contract = self.ticker = self.error = None
        self.failed_at = None
        self.changed = None
        self.first = asyncio.Event()
        self.opening = None

    def on_update(self, ticker):
        self.changed = time.time()
        if number(ticker.last) or number(ticker.bid) or number(ticker.close):
            self.first.set()

    def quote(self):
        ticker = self.ticker
        base = {"key": self.key, "error": self.error}
        if ticker is None:
            return base
        contract = self.contract
        greeks = ticker.modelGreeks
        bid, ask = number(ticker.bid), number(ticker.ask)
        last, close = number(ticker.last), number(ticker.close)
        base |= {
            "name": contract.localSymbol or contract.symbol,
            "venue": contract.exchange,
            "currency": contract.currency or None,
            "conId": contract.conId,
            "bid": bid,
            "ask": ask,
            "bidSize": number(ticker.bidSize) if bid else None,
            "askSize": number(ticker.askSize) if ask else None,
            "last": last,
            "lastSize": number(ticker.lastSize) if last else None,
            "previousClose": close,
            "open": number(ticker.open),
            "high": number(ticker.high),
            "low": number(ticker.low),
            "volume": number(ticker.volume),
            "at": self.changed and round(self.changed * 1000),
            # 1 live, 2 frozen at the close, 3 delayed, 4 delayed and frozen.
            "live": getattr(ticker.marketDataType, "value", ticker.marketDataType) == 1,
        }
        if contract.secType == "OPT":
            base["greeks"] = greeks and {
                "iv": number(greeks.impliedVol),
                "delta": number(greeks.delta, True),
                "gamma": number(greeks.gamma, True),
                "vega": number(greeks.vega, True),
                "theta": number(greeks.theta, True),
                "price": number(greeks.optPrice),
                "underlying": number(greeks.undPrice),
            }
        return base


class Market:
    def __init__(self, gateway):
        self.gateway = gateway
        self.lines, self.books, self.bonds = {}, {}, {}
        self.known = {}
        self.picks, self.finding, self.remembered = {}, {}, {}
        # Finding the typical bonds opens three lines a tenor for a moment.
        self.picking = asyncio.Semaphore(1)
        self.opening = asyncio.Semaphore(8)
        self.sweeper = None
        gateway.ib.errorEvent += self.on_error
        gateway.ib.disconnectedEvent += self.on_disconnect

    def on_disconnect(self):
        for line in self.lines.values():
            self.remember(line)
        self.lines.clear()
        self.books.clear()

    def on_error(self, _request, code, message, contract, *_rest):
        # 10091: the underlying is not subscribed, the option itself is.
        if contract is None or code < 200 or 2100 <= code < 2200 or code == 10091:
            return
        for line in self.lines.values():
            if line.contract is not None and line.contract == contract:
                line.error = ibkr.NOTICES.get(code) and (
                    ibkr.BUSY
                    if code == 10197
                    else "Not in the account's subscriptions."
                )
                if line.error is None:
                    line.error = message[:160]
                line.first.set()

    def sweep(self):
        now = time.monotonic()
        ib = self.gateway.ib
        for key, line in list(self.lines.items()):
            if now - line.used > IDLE_SECONDS and (
                line.failed_at is None or now - line.failed_at > FAILED_SECONDS
            ):
                self.close(line)
                del self.lines[key]
        for key, book in list(self.books.items()):
            if now - book["used"] > IDLE_SECONDS:
                if ib.isConnected():
                    ib.cancelMktDepth(book["contract"])
                del self.books[key]

    def close(self, line):
        self.remember(line)
        if line.ticker is not None and self.gateway.ib.isConnected():
            line.ticker.updateEvent -= line.on_update
            self.gateway.ib.cancelMktData(line.contract)
        line.ticker = None

    def remember(self, line):
        """Keeps a closed line's prices, to show while it is opened again."""
        quote = line.quote()
        if quote.get("previousClose") or quote.get("last"):
            now = time.monotonic()
            self.remembered[line.key] = (
                now,
                quote
                | {"live": False, "greeks": None}
                | dict.fromkeys(("bid", "ask", "bidSize", "askSize")),
            )
            for key, (at, _) in list(self.remembered.items()):
                if now - at > REMEMBER_SECONDS:
                    del self.remembered[key]

    def latest(self, key):
        line = self.lines[key]
        held = self.remembered.get(key)
        if held and not line.first.is_set() and not line.error:
            return held[1]
        return line.quote()

    async def keep_swept(self):
        while self.lines or self.books:
            await asyncio.sleep(10)
            self.sweep()

    def start_sweeping(self):
        if self.sweeper is None or self.sweeper.done():
            self.sweeper = asyncio.create_task(self.keep_swept())

    async def resolve(self, key):
        """The qualified contract, remembered; a miss is remembered for an hour."""
        known = self.known.get(key)
        if known and (known[0] is not None or time.monotonic() - known[1] < 3600):
            return known[0]
        contract = instrument(key)
        ib = await self.gateway.connected()
        try:
            async with self.opening:
                found = await asyncio.wait_for(ib.qualifyContractsAsync(contract), 10)
        except RequestError as error:
            if error.code != 200:
                raise
            found = None
        contract = found[0] if found and found[0] is not None else None
        self.known[key] = (contract, time.monotonic())
        return contract

    async def open(self, line):
        try:
            contract = await self.resolve(line.key)
            if contract is None:
                line.error = "IBKR does not list it."
                line.failed_at = time.monotonic()
                return
            if self.lines.get(line.key) is not line:
                return
            line.contract = contract
            line.ticker = self.gateway.ib.reqMktData(contract)
            line.ticker.updateEvent += line.on_update
            await asyncio.wait_for(line.first.wait(), FIRST_WAIT)
        except TimeoutError:
            pass
        except (RequestError, OSError) as error:
            log.warning("IBKR quote %s failed (%s)", line.key, str(error)[:160])
            line.error = "IBKR did not answer."
            line.failed_at = time.monotonic()

    async def quotes(self, keys):
        await self.gateway.connected()
        now = time.monotonic()
        waiting = []
        for key in keys:
            instrument(key)
            line = self.lines.get(key)
            if line is None:
                if len(self.lines) >= MAX_LINES:
                    self.evict(set(keys))
                line = self.lines[key] = Line(key)
                line.opening = asyncio.create_task(self.open(line))
            line.used = now
            if not line.opening.done():
                waiting.append(line.opening)
        self.start_sweeping()
        if waiting:
            await asyncio.wait(waiting, timeout=FIRST_WAIT + 4)
        return [self.latest(key) for key in keys if key in self.lines]

    def evict(self, wanted):
        """Makes room by closing the line read longest ago."""
        spare = [line for key, line in self.lines.items() if key not in wanted]
        if not spare:
            raise HTTPException(503, "Too many live quotes are open")
        oldest = min(spare, key=lambda line: line.used)
        self.close(oldest)
        del self.lines[oldest.key]

    async def listing(self, ticker):
        """One European or Asian stock: its quote on every venue we receive."""
        found = split_ticker(ticker)
        if found is None:
            raise HTTPException(404, "No live venue for this ticker")
        rows = await self.quotes([f"EQ:{ticker}@{venue}" for venue in found[2]])
        rows = [row for row in rows if row.get("conId")]
        if not rows:
            raise HTTPException(404, "IBKR does not list this ticker")
        return {"ticker": ticker, "currency": found[1], "venues": rows}

    async def book(self, ticker, venue):
        found = split_ticker(ticker)
        if found is None or venue not in found[2]:
            raise HTTPException(404, "No order book for this ticker")
        key = f"EQ:{ticker}@{venue}"
        contract = await self.resolve(key)
        if contract is None:
            raise HTTPException(404, "IBKR does not list it on this venue")
        book = self.books.get(key)
        if book is None:
            ib = await self.gateway.connected()
            while len(self.books) >= MAX_BOOKS:
                oldest = min(self.books, key=lambda item: self.books[item]["used"])
                ib.cancelMktDepth(self.books.pop(oldest)["contract"])
            ticker_ = ib.reqMktDepth(contract, BOOK_ROWS)
            book = self.books[key] = {
                "contract": contract,
                "ticker": ticker_,
                "used": time.monotonic(),
            }
            await asyncio.sleep(1.5)
        book["used"] = time.monotonic()
        self.start_sweeping()

        def side(levels):
            return [
                {"price": float(level.price), "size": float(level.size)}
                for level in levels
                if number(level.price) and number(level.size)
            ]

        return {
            "ticker": ticker,
            "venue": venue,
            "currency": found[1],
            "bids": side(book["ticker"].domBids),
            "asks": side(book["ticker"].domAsks),
        }

    async def issuer_bonds(self, issuer):
        """An issuer's outstanding fixed-coupon bonds, soonest maturity first."""
        held = self.bonds.get(issuer)
        if held and time.monotonic() - held[0] < BONDS_SECONDS:
            return held[1]
        ib = await self.gateway.connected()
        codes = (
            GOVERNMENTS[issuer.removeprefix("GOV-")][0]
            if issuer.startswith("GOV-")
            else (issuer,)
        )
        wanted = [
            Contract(secType="BOND", issuerId=code)
            if code.startswith("e")
            else Contract(secType="BOND", symbol=code, currency="USD", exchange="SMART")
            for code in codes
        ]
        try:
            details = [
                detail
                for contract in wanted
                for detail in await asyncio.wait_for(
                    ib.reqContractDetailsAsync(contract), 25
                )
                or []
            ]
        except RequestError as error:
            if error.code != 200:
                raise HTTPException(502, "IBKR did not send the bonds") from error
            details = []
        except TimeoutError as error:
            raise HTTPException(502, "IBKR did not send the bonds") from error
        today, rows = datetime.now(UTC).date(), {}
        for detail in details:
            parsed = parse_description(detail.descAppend)
            reasons = " ".join(
                reason.description for reason in detail.ineligibilityReasonList or []
            )
            if not parsed or parsed[1] <= today or "Redeemed" in reasons:
                continue
            isin = next(
                (tag.value for tag in detail.secIdList or [] if tag.tag == "ISIN"), None
            )
            rows[detail.contract.conId] = {
                "conId": detail.contract.conId,
                "name": detail.descAppend,
                "coupon": parsed[0],
                "maturity": parsed[1].isoformat(),
                "isin": isin,
                "currency": detail.contract.currency or None,
            }
            # Listed once per exchange, most of them not subscribed.
            detail.contract.exchange = "SMART"
            self.known[f"BOND:{detail.contract.conId}"] = (
                detail.contract,
                time.monotonic(),
            )
        found = sorted(rows.values(), key=lambda row: row["maturity"])
        self.bonds[issuer] = (time.monotonic(), found)
        return found

    async def bond_board(self, issuer, tenors, limit):
        """Bonds with prices and yields: all of them, or one for each tenor."""
        if not tenors:
            return await self.priced_bonds(issuer, tenors, limit)
        key = (issuer, tuple(tenors))
        held = self.picks.get(key)
        if held and time.monotonic() < held[0]:
            return await self.priced_bonds(issuer, tenors, limit, held[1])
        # Pricing the candidates can take longer than a reader should wait.
        task = self.finding.get(key)
        if task is None or task.done():
            if task is not None and not task.cancelled() and task.exception():
                del self.finding[key]
                raise task.exception()
            task = self.finding[key] = asyncio.create_task(self.find(key, limit))
        await asyncio.wait([task], timeout=FIRST_WAIT)
        if task.done():
            del self.finding[key]
            return task.result()
        return {"issuer": issuer, "total": 0, "bonds": [], "loading": True}

    async def find(self, key, limit):
        """Prices the few bonds nearest each tenor and settles on one of them."""
        issuer, tenors = key
        async with self.picking:
            board = await self.priced_bonds(issuer, tenors, limit)
            asked = board.pop("asked")
            lines = [self.lines[key] for key in asked if key in self.lines]
            waiting = [
                asyncio.create_task(line.first.wait())
                for line in lines
                if not line.first.is_set() and not line.error
            ]
            if waiting:
                _, late = await asyncio.wait(waiting, timeout=PICK_WAIT)
                for waiter in late:
                    waiter.cancel()
                board = await self.priced_bonds(issuer, tenors, limit)
                board.pop("asked")
            picked = {bond["conId"]: bond["tenor"] for bond in board["bonds"]}
            if picked:
                self.picks[key] = (time.monotonic() + PICKS_SECONDS, picked)
            for name in asked:
                if int(name.removeprefix("BOND:")) not in picked:
                    self.release(name)
        return board

    def release(self, key):
        if line := self.lines.pop(key, None):
            self.close(line)

    async def priced_bonds(self, issuer, tenors, limit, picked=None):
        government = issuer.removeprefix("GOV-")
        if issuer != government and government not in GOVERNMENTS:
            raise HTTPException(404, "No bonds of that government")
        paid = GOVERNMENTS[government][1] if issuer != government else 2
        bonds = await self.issuer_bonds(issuer)
        today = datetime.now(UTC).date()

        def years(bond):
            return (date.fromisoformat(bond["maturity"]) - today).days / 365.25

        total = len(bonds)
        near_tenor = {}
        if picked:
            bonds = [
                bond | {"tenor": picked[bond["conId"]]}
                for bond in bonds
                if bond["conId"] in picked
            ]
        elif tenors:
            for tenor in tenors:
                near = [
                    bond
                    for bond in bonds
                    if bond["coupon"]
                    and abs(years(bond) - tenor) <= max(0.25, tenor * 0.15)
                ]
                near.sort(key=lambda bond: abs(years(bond) - tenor))
                near_tenor[tenor] = near[:3]
            bonds = list(
                {
                    bond["conId"]: bond for near in near_tenor.values() for bond in near
                }.values()
            )
        else:
            bonds = bonds[:limit]
        quotes = {
            quote["key"]: quote
            for quote in (
                await self.quotes([f"BOND:{bond['conId']}" for bond in bonds])
                if bonds
                else []
            )
        }
        rows = []
        for bond in bonds:
            quote = quotes.get(f"BOND:{bond['conId']}", {})
            bid, ask = quote.get("bid"), quote.get("ask")
            price = (
                (bid + ask) / 2
                if bid and ask
                else quote.get("last") or quote.get("previousClose")
            )
            left = years(bond)
            rows.append(
                bond
                | {
                    "years": round(left, 2),
                    "price": price,
                    "yield": bond_yield(price, bond["coupon"], left, paid),
                    "live": bool(bid and ask),
                    "bid": bid,
                    "ask": ask,
                    "bidSize": quote.get("bidSize"),
                    "askSize": quote.get("askSize"),
                    "previousClose": quote.get("previousClose"),
                    "previousYield": bond_yield(
                        quote.get("previousClose"), bond["coupon"], left, paid
                    ),
                    "error": quote.get("error"),
                }
            )
        if tenors and not picked:
            asked = list({f"BOND:{row['conId']}" for row in rows})
            rows = typical({row["conId"]: row for row in rows}, near_tenor)[:limit]
            return {"issuer": issuer, "total": total, "bonds": rows, "asked": asked}
        return {"issuer": issuer, "total": total, "bonds": rows}


_market = None


def market():
    global _market
    if _market is None:
        _market = Market(ibkr.shared())
    return _market
