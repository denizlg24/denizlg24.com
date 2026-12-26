import asyncio
import random
import unittest
from collections import Counter
from contextvars import ContextVar
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from ib_async import (
    BarData,
    HistoricalTickBidAsk,
    HistoricalTickLast,
    Option,
    TickAttribBidAsk,
    TickAttribLast,
)

import ibkr

NEW_YORK = ZoneInfo("America/New_York")
EPSILON = 1e-6


class Clock:
    def __init__(self, now=1_000.0):
        self.now = now

    def __call__(self):
        return self.now


def usable(quotes):
    return [(bid, ask) for bid, ask in quotes if 0 <= bid < ask]


class PacerTests(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.pacer = ibkr.Pacer(clock=self.clock)

    def spend(self, cost, past=False):
        """Records a request once it may go out, as a caller would."""
        self.clock.now += self.pacer.delay(cost)
        self.clock.now += EPSILON
        self.pacer.spend(cost, past=past)

    def test_fresh_pacer_has_no_delay_and_room_for_past(self):
        self.assertEqual(self.pacer.delay(1), 0)
        self.assertEqual(self.pacer.delay(55), 0)
        self.assertTrue(self.pacer.has_room_for_past())

    def test_requests_are_a_gap_apart(self):
        self.pacer.spend(1)
        self.assertAlmostEqual(self.pacer.delay(1), 0.4)
        self.clock.now += 0.1
        self.assertAlmostEqual(self.pacer.delay(1), 0.3)
        self.clock.now += 0.3 + EPSILON
        self.assertEqual(self.pacer.delay(1), 0)

    def test_asking_for_the_delay_records_nothing(self):
        for _ in range(100):
            self.assertEqual(self.pacer.delay(10), 0)

    def test_limit_can_be_filled_exactly(self):
        self.pacer.spend(54)
        self.clock.now += 10
        self.assertEqual(self.pacer.delay(1), 0)
        self.assertGreater(self.pacer.delay(2), 0)

    def test_full_window_waits_for_the_oldest_request_to_expire(self):
        self.pacer.spend(30)
        self.clock.now += 100
        self.pacer.spend(25)
        self.clock.now += 50
        self.assertAlmostEqual(self.pacer.delay(1), 450)
        self.assertAlmostEqual(self.pacer.delay(30), 450)
        self.assertAlmostEqual(self.pacer.delay(31), 550)

    def test_nothing_is_owed_once_the_window_has_passed(self):
        self.pacer.spend(55)
        self.clock.now += 600 + EPSILON
        self.assertEqual(self.pacer.delay(55), 0)

    def test_past_requests_count_towards_the_limit(self):
        self.pacer.spend(25, past=True)
        self.clock.now += 1
        self.pacer.spend(30)
        self.clock.now += 1
        self.assertAlmostEqual(self.pacer.delay(1), 598)

    def test_room_for_past_ends_when_its_share_is_spent(self):
        self.spend(24, past=True)
        self.assertTrue(self.pacer.has_room_for_past())
        self.spend(1, past=True)
        self.assertFalse(self.pacer.has_room_for_past())

    def test_room_for_past_returns_when_the_spending_expires(self):
        self.pacer.spend(10, past=True)
        self.clock.now += 100
        self.pacer.spend(15, past=True)
        self.clock.now += 499
        self.assertFalse(self.pacer.has_room_for_past())
        self.clock.now += 1 + EPSILON
        self.assertTrue(self.pacer.has_room_for_past())

    def test_a_reserve_is_kept_back_from_the_past_share(self):
        self.spend(16, past=True)
        self.assertTrue(self.pacer.has_room_for_past(reserve=8))
        self.spend(1, past=True)
        self.assertFalse(self.pacer.has_room_for_past(reserve=8))
        self.assertTrue(self.pacer.has_room_for_past(reserve=7))
        self.assertTrue(self.pacer.has_room_for_past())

    def test_a_reserve_of_the_whole_share_leaves_no_room(self):
        self.assertTrue(self.pacer.has_room_for_past(reserve=24))
        self.assertFalse(self.pacer.has_room_for_past(reserve=25))

    def test_ordinary_requests_do_not_touch_the_reserve(self):
        self.spend(50)
        self.assertTrue(self.pacer.has_room_for_past(reserve=8))

    def test_ordinary_requests_leave_room_for_past(self):
        self.spend(55)
        self.assertTrue(self.pacer.has_room_for_past())
        self.spend(24, past=True)
        self.spend(20)
        self.assertTrue(self.pacer.has_room_for_past())

    def test_given_limits_replace_the_defaults(self):
        pacer = ibkr.Pacer(limit=3, past=2, window=10.0, gap=1.0, clock=self.clock)
        pacer.spend(2, past=True)
        self.assertFalse(pacer.has_room_for_past())
        self.assertAlmostEqual(pacer.delay(1), 1)
        self.assertAlmostEqual(pacer.delay(2), 10)

    def test_any_schedule_waits_exactly_as_long_as_the_rules_ask(self):
        limit, window, gap = 55, 600.0, 0.4
        for seed in range(20):
            chance = random.Random(seed)
            clock = Clock()
            pacer = ibkr.Pacer(clock=clock)
            sent = []
            for _ in range(150):
                clock.now += chance.choice([0, 0, 0.1, 1, 30, 200])
                cost = chance.choice([1, 1, 2, 10, 40])
                allowed = [clock.now]
                if sent:
                    allowed.append(sent[-1][0] + gap)
                for at, _spent in sent:
                    later = sum(spent for when, spent in sent if when >= at)
                    if later + cost > limit:
                        allowed.append(at + window)
                delay = pacer.delay(cost)
                self.assertGreaterEqual(delay, 0)
                self.assertAlmostEqual(delay, max(allowed) - clock.now, places=3)
                clock.now += delay + EPSILON
                self.assertEqual(pacer.delay(cost), 0)
                pacer.spend(cost, past=chance.random() < 0.5)
                sent.append((clock.now, cost))
            for at, _spent in sent:
                inside = [spent for when, spent in sent if at <= when < at + window]
                self.assertLessEqual(sum(inside), limit)


class SideFromQuotesTests(unittest.TestCase):
    def test_at_or_above_the_ask_is_a_buy(self):
        for price in (1.2, 1.3):
            self.assertEqual(
                ibkr.side_from_quotes(price, [(1.0, 1.2)]), ("buy", 1.0, 1.2)
            )

    def test_at_or_below_the_bid_is_a_sell(self):
        for price in (1.0, 0.9):
            self.assertEqual(
                ibkr.side_from_quotes(price, [(1.0, 1.2)]), ("sell", 1.0, 1.2)
            )

    def test_inside_every_quote_is_mid(self):
        self.assertEqual(ibkr.side_from_quotes(1.1, [(1.0, 1.2)]), ("mid", 1.0, 1.2))

    def test_the_quote_that_was_crossed_is_returned(self):
        quotes = [(1.0, 1.3), (1.0, 1.2), (1.1, 1.4)]
        self.assertEqual(ibkr.side_from_quotes(1.2, quotes), ("buy", 1.0, 1.2))
        quotes = [(1.0, 1.3), (1.1, 1.4), (0.9, 1.2)]
        self.assertEqual(ibkr.side_from_quotes(1.1, quotes), ("sell", 1.1, 1.4))

    def test_a_price_that_met_both_sides_has_none(self):
        self.assertEqual(
            ibkr.side_from_quotes(1.2, [(1.0, 1.2), (1.2, 1.4)]), (None, 0.0, 0.0)
        )

    def test_no_usable_quote_has_no_side(self):
        for quotes in ([], [(-1, 1.2)], [(1.2, 1.2)], [(1.3, 1.2)], [(0, 0)]):
            self.assertEqual(ibkr.side_from_quotes(1.2, quotes), (None, 0.0, 0.0))

    def test_unusable_quotes_are_passed_over(self):
        quotes = [(-1, 1.1), (1.3, 1.2), (1.1, 1.1), (1.0, 1.2)]
        self.assertEqual(ibkr.side_from_quotes(1.1, quotes), ("mid", 1.0, 1.2))

    def test_a_zero_bid_is_usable(self):
        self.assertEqual(ibkr.side_from_quotes(0.05, [(0, 0.05)]), ("buy", 0, 0.05))
        self.assertEqual(ibkr.side_from_quotes(0.03, [(0, 0.05)]), ("mid", 0, 0.05))

    def test_any_quotes_follow_the_rule_and_justify_the_side(self):
        chance = random.Random(7)
        seen = Counter()
        for _ in range(5_000):
            quotes = [
                (chance.randint(-1, 8), chance.randint(0, 9))
                for _ in range(chance.randint(0, 4))
            ]
            price = chance.randint(0, 9)
            good = usable(quotes)
            bought = any(price >= ask for _bid, ask in good)
            sold = any(price <= bid for bid, _ask in good)
            if not good or (bought and sold):
                expected = None
            else:
                expected = "buy" if bought else "sell" if sold else "mid"
            side, bid, ask = ibkr.side_from_quotes(price, quotes)
            self.assertEqual(side, expected, (price, quotes))
            seen[side] += 1
            if side is None:
                self.assertEqual((bid, ask), (0.0, 0.0))
                continue
            self.assertIn((bid, ask), good)
            if side == "buy":
                self.assertGreaterEqual(price, ask)
            elif side == "sell":
                self.assertLessEqual(price, bid)
            else:
                self.assertTrue(bid < price < ask)
        self.assertEqual(set(seen), {"buy", "sell", "mid", None})


class SideFromAverageTests(unittest.TestCase):
    def test_side_by_place_in_the_spread(self):
        # A spread of 20 puts the 15% marks at 13 and 27.
        for price, side in (
            (5, "sell"),
            (10, "sell"),
            (12.9, "sell"),
            (13.1, "mid"),
            (20, "mid"),
            (26.9, "mid"),
            (27.1, "buy"),
            (30, "buy"),
            (35, "buy"),
        ):
            with self.subTest(price=price):
                self.assertEqual(ibkr.side_from_average(price, 10, 30), (side, 10, 30))

    def test_a_zero_bid_is_usable(self):
        self.assertEqual(ibkr.side_from_average(0.05, 0, 0.05), ("buy", 0, 0.05))

    def test_unusable_quote_has_no_side(self):
        for bid, ask in ((-1, 1.2), (1.2, 1.2), (1.3, 1.2), (0, 0)):
            with self.subTest(bid=bid, ask=ask):
                self.assertEqual(
                    ibkr.side_from_average(1.2, bid, ask), (None, 0.0, 0.0)
                )


class ParseContractTests(unittest.TestCase):
    def described(self, symbol, occ):
        contract = ibkr.parse_contract(symbol, occ)
        self.assertIsInstance(contract, Option)
        return (
            contract.symbol,
            contract.lastTradeDateOrContractMonth,
            contract.strike,
            contract.right,
            contract.tradingClass,
            contract.exchange,
            contract.currency,
        )

    def test_plain_call(self):
        self.assertEqual(
            self.described("NVDA", "NVDA270115C00145000"),
            ("NVDA", "20270115", 145.0, "C", "NVDA", "SMART", "USD"),
        )

    def test_put_with_a_fractional_strike(self):
        self.assertEqual(
            self.described("F", "F261218P00012500"),
            ("F", "20261218", 12.5, "P", "F", "SMART", "USD"),
        )

    def test_share_class_is_spaced_for_ibkr(self):
        self.assertEqual(
            self.described("BRK-B", "BRKB270115C00500000"),
            ("BRK B", "20270115", 500.0, "C", "BRKB", "SMART", "USD"),
        )

    def test_index_weeklies_keep_their_trading_class(self):
        for symbol in ("^SPX", "^GSPC"):
            with self.subTest(symbol=symbol):
                self.assertEqual(
                    self.described(symbol, "SPXW270115P06000000"),
                    ("SPX", "20270115", 6000.0, "P", "SPXW", "SMART", "USD"),
                )

    def test_bad_contract_text_is_unprocessable(self):
        for occ in (
            "",
            "NVDA",
            "garbage",
            "NVDA270115X00145000",
            "NVDA270115C145",
            "NVDA270115C001450000",
            "NVDA271315C00145000",
            "270115C00145000",
        ):
            with self.subTest(occ=occ):
                with self.assertRaises(HTTPException) as raised:
                    ibkr.parse_contract("NVDA", occ)
                self.assertEqual(raised.exception.status_code, 422)


class QuotesTests(unittest.TestCase):
    def setUp(self):
        self.quotes = ibkr.Quotes()

    def test_nothing_before_any_quote(self):
        self.assertIsNone(self.quotes.during(100))

    def test_unknown_before_the_first_quote(self):
        self.quotes.add(100, 1.0, 1.2)
        self.assertIsNone(self.quotes.during(98))

    def test_a_quote_stays_in_force_until_the_next(self):
        self.quotes.add(100, 1.0, 1.2)
        self.quotes.add(110.5, 1.1, 1.3)
        self.assertEqual(self.quotes.during(105), [(1.0, 1.2)])
        self.assertEqual(self.quotes.during(115), [(1.1, 1.3)])

    def test_a_second_has_every_quote_in_force_during_it(self):
        self.quotes.add(100, 1.0, 1.2)
        self.quotes.add(110.4, 1.1, 1.3)
        self.quotes.add(110.6, 1.2, 1.4)
        self.quotes.add(120, 1.3, 1.5)
        self.assertCountEqual(
            self.quotes.during(110), [(1.0, 1.2), (1.1, 1.3), (1.2, 1.4)]
        )

    def test_unknown_after_streaming_stops(self):
        self.quotes.add(100, 1.0, 1.2)
        self.quotes.stop(110)
        self.assertEqual(self.quotes.during(105), [(1.0, 1.2)])
        self.assertIsNone(self.quotes.during(112))

    def test_unknown_in_the_second_streaming_stopped(self):
        self.quotes.add(100, 1.0, 1.2)
        self.quotes.stop(110.5)
        self.assertIsNone(self.quotes.during(110))

    def test_unknown_across_a_gap(self):
        self.quotes.add(100, 1.0, 1.2)
        self.quotes.stop(110)
        self.quotes.add(120, 1.1, 1.3)
        self.assertEqual(self.quotes.during(105), [(1.0, 1.2)])
        for second in (112, 115, 118):
            self.assertIsNone(self.quotes.during(second))
        self.assertEqual(self.quotes.during(125), [(1.1, 1.3)])

    def test_a_gap_inside_one_second_makes_it_unknown(self):
        self.quotes.add(100, 1.0, 1.2)
        self.quotes.stop(110.4)
        self.quotes.add(110.6, 1.0, 1.2)
        self.assertIsNone(self.quotes.during(110))
        self.assertEqual(self.quotes.during(112), [(1.0, 1.2)])

    def test_the_same_quote_after_a_gap_does_not_bridge_it(self):
        self.quotes.add(100, 1.0, 1.2)
        self.quotes.stop(110)
        self.quotes.add(120, 1.0, 1.2)
        self.assertIsNone(self.quotes.during(115))
        self.assertEqual(self.quotes.during(122), [(1.0, 1.2)])

    def test_repeating_a_quote_changes_nothing(self):
        for at in (100, 101, 103.5, 104.5, 109):
            self.quotes.add(at, 1.0, 1.2)
        for second in (102, 104, 106, 112):
            self.assertEqual(set(self.quotes.during(second)), {(1.0, 1.2)})

    def test_stopping_before_any_quote_leaves_it_unknown(self):
        self.quotes.stop(100)
        self.assertIsNone(self.quotes.during(105))
        self.quotes.add(110, 1.0, 1.2)
        self.assertEqual(self.quotes.during(112), [(1.0, 1.2)])


def instant(value):
    """The moment meant by a bound given to ib_async, in any form it takes."""
    if isinstance(value, datetime):
        return value.astimezone(UTC) if value.tzinfo else value.astimezone()
    if not value:
        return None
    text = str(value)
    if "-" in text:
        return datetime.strptime(text, "%Y%m%d-%H:%M:%S").replace(tzinfo=UTC)
    day, time, *zone = text.split(" ")
    if not zone:
        raise ValueError(f"a bound without a time zone: {text}")
    return datetime.strptime(f"{day} {time}", "%Y%m%d %H:%M:%S").replace(
        tzinfo=ZoneInfo(zone[0])
    )


UNITS = {"S": 1, "D": 86_400, "W": 604_800}
SIZES = {"sec": 1, "secs": 1, "min": 60, "mins": 60, "hour": 3_600, "hours": 3_600}


# The cost and share the gateway was told, seen from inside the request.
billed = ContextVar("billed", default=None)


class FakeIB:
    """IBKR's history as documented, over trades given as (New York second of
    day, price, size, exchange[, conditions]) and exact quotes given as
    (second, bid, ask). `quote` gives the averages of a second."""

    def __init__(self, session, trades, quote, seed=0, exact=()):
        self.midnight = datetime(
            session.year, session.month, session.day, tzinfo=NEW_YORK
        )
        self.ticks = [
            HistoricalTickLast(
                self.at(second), TickAttribLast(), price, size, exchange, "".join(rest)
            )
            for second, price, size, exchange, *rest in sorted(
                trades, key=lambda t: t[0]
            )
        ]
        self.exact = [
            HistoricalTickBidAsk(self.at(second), TickAttribBidAsk(), bid, ask, 1, 1)
            for second, bid, ask in sorted(exact, key=lambda q: q[0])
        ]
        self.looked = []
        self.quote = quote
        self.chance = random.Random(seed)
        self.pages = []

    def at(self, second):
        return (self.midnight + timedelta(seconds=second)).astimezone(UTC)

    async def latency(self):
        await asyncio.sleep(self.chance.choice([0, 0.001, 0.005]))

    async def qualifyContractsAsync(self, *contracts):
        for contract in contracts:
            contract.conId = 1
        return list(contracts)

    async def reqHistoricalTicksAsync(
        self, contract, start, end, count, what, rth, *_rest, **_options
    ):
        await self.latency()
        if what not in ("TRADES", "BID_ASK"):
            raise AssertionError(f"unexpected ticks: {what}")
        start, end = instant(start), instant(end)
        if what == "BID_ASK":
            self.looked.append(
                SimpleNamespace(
                    contract=contract,
                    start=start,
                    second=(end - self.at(0)).total_seconds() - 1,
                    count=count,
                    rth=rth,
                    billed=billed.get(),
                )
            )
        found = [
            tick
            for tick in (self.ticks if what == "TRADES" else self.exact)
            if (start is None or tick.time >= start)
            and (end is None or tick.time <= end)
        ]
        count = min(count, 1_000)
        if len(found) > count:
            if start is not None:
                edge = found[count - 1].time
                found = [tick for tick in found if tick.time <= edge]
            else:
                edge = found[-count].time
                found = [tick for tick in found if tick.time >= edge]
        if what == "TRADES":
            self.pages.append(len(found))
        return found

    async def reqHistoricalDataAsync(
        self,
        _contract,
        endDateTime,
        durationStr,
        barSizeSetting,
        whatToShow,
        *_rest,
        **_options,
    ):
        await self.latency()
        if whatToShow != "BID_ASK":
            raise AssertionError(f"unexpected bars: {whatToShow}")
        amount, unit = durationStr.split(" ")
        width, name = barSizeSetting.split(" ")
        step = int(width) * SIZES[name]
        end = instant(endDateTime) or datetime.now(UTC)
        until = (end - self.midnight.astimezone(UTC)).total_seconds()
        since = until - int(amount) * UNITS[unit]
        bars = []
        for second in range(9 * 3_600 + 1_800, 16 * 3_600 + 900, step):
            if second + step > since and second < until:
                bid, ask = (Decimal(str(side)) for side in self.quote(second))
                bars.append(
                    BarData(
                        date=self.at(second), open=bid, high=ask, low=bid, close=ask
                    )
                )
        return bars


class FakeGateway:
    def __init__(self, ib, room=lambda _reserve: True):
        self.ib = ib
        self.pacer = SimpleNamespace(
            has_room_for_past=lambda reserve=0: room(reserve),
            delay=lambda _cost: 0,
            spend=lambda _cost, past=False: None,
        )
        self.conditions = []

    async def connected(self):
        return self.ib

    async def history(self, request, cost=1, past=False):
        token = billed.set((cost, past))
        try:
            return await request()
        finally:
            billed.reset(token)

    def note_condition(self, text):
        self.conditions.append(text)


OPEN = 34_200
CLOSE = 58_500
WINTER = date(2026, 1, 14)
SUMMER = date(2026, 7, 15)


def steady(_second):
    return (1.0, 2.0)


class TapeCase(unittest.IsolatedAsyncioTestCase):
    def start(
        self,
        trades,
        quote=steady,
        session=WINTER,
        seed=0,
        exact=(),
        room=lambda _reserve: True,
    ):
        self.ib = FakeIB(session, trades, quote, seed, exact)
        self.contract = ibkr.parse_contract("NVDA", "NVDA270115C00145000")
        tape = ibkr.Tape(FakeGateway(self.ib, room), self.contract, session)
        self.assertFalse(tape.finished)
        return tape

    async def until(self, reached, tape, touching=False):
        try:
            async with asyncio.timeout(8):
                while not reached():
                    if touching:
                        tape.touch()
                    await asyncio.sleep(0.005)
        except TimeoutError:
            self.fail(
                f"not there after 8 s: {len(tape.fills)} of {len(self.ib.ticks)} "
                f"trades held, {len(self.ib.pages)} pages and "
                f"{len(self.ib.looked)} looks at quotes asked for"
            )

    async def load(self, trades, touches=1, **given):
        tape = self.start(trades, **given)
        for _ in range(touches):
            tape.touch()
            await asyncio.sleep(0)
        await self.until(lambda: tape.finished, tape)
        return [dict(fill) for fill in tape.fills]


class TapeTests(TapeCase):
    """Trades here stay below 10,000 of premium, where averages have the last
    word."""

    def assert_holds(self, fills, trades):
        """Every trade once, each second numbered from 0 without holes."""
        held = Counter(
            (fill["ms"] // 1_000, fill["price"], fill["size"], fill["exchange"])
            for fill in fills
        )
        self.assertEqual(len(fills), len(trades))
        self.assertEqual(held, Counter(trades))
        seconds = {}
        for fill in fills:
            seconds.setdefault(fill["ms"], []).append(fill["sequence"])
        for ms, sequences in seconds.items():
            self.assertEqual(sorted(sequences), list(range(len(sequences))), ms)

    async def test_a_fill_carries_the_trade_and_its_average_quote(self):
        fills = await self.load([(36_000, 1.9, 7, "CBOE")])
        self.assertEqual(
            fills,
            [
                {
                    "ms": 36_000_000,
                    "sequence": 0,
                    "size": 7,
                    "exchange": "CBOE",
                    "price": 1.9,
                    "bid": 1.0,
                    "ask": 2.0,
                    "aggressor": "buy",
                    "averaged": True,
                    "condition": "",
                }
            ],
        )
        self.assertEqual(self.ib.looked, [])

    async def test_a_fill_carries_the_trade_conditions(self):
        given = {1: "", 2: "I", 3: "f", 4: "S"}
        fills = await self.load(
            [
                (36_000 + size, 1.5, size, "CBOE", condition)
                for size, condition in given.items()
            ]
        )
        self.assertEqual({fill["size"]: fill["condition"] for fill in fills}, given)

    async def test_times_are_new_york_in_summer_too(self):
        fills = await self.load([(36_000, 1.5, 1, "ISE")], session=SUMMER)
        self.assertEqual([fill["ms"] for fill in fills], [36_000_000])

    async def test_a_session_without_trades_finishes_empty(self):
        self.assertEqual(await self.load([]), [])

    async def test_the_open_and_the_last_second_are_covered(self):
        trades = [(OPEN, 1.5, 1, "ISE"), (CLOSE - 1, 1.5, 2, "ISE")]
        self.assert_holds(await self.load(trades), trades)

    async def test_trades_share_a_second_in_the_order_they_came(self):
        prices = [1.1, 1.9, 1.5, 1.5, 1.2]
        fills = await self.load([(40_000, price, 1, "ISE") for price in prices])
        fills.sort(key=lambda fill: fill["sequence"])
        self.assertEqual([fill["sequence"] for fill in fills], [0, 1, 2, 3, 4])
        self.assertEqual([fill["price"] for fill in fills], prices)

    async def test_each_trade_is_judged_by_the_quote_of_its_time(self):
        def drifting(second):
            bid = 1 + (second // 60 - OPEN // 60) * 0.01
            return (round(bid, 2), round(bid + 1, 2))

        trades, expected = [], {}
        for minute, (place, side) in enumerate(
            [(0.95, "buy"), (0.5, "mid"), (0.05, "sell")] * 100
        ):
            second = OPEN + minute * 60 + 30
            bid, ask = drifting(second)
            trades.append((second, round(bid + place, 2), 1, "ISE"))
            expected[second * 1_000] = (side, bid, ask)
        fills = await self.load(trades, quote=drifting)
        self.assert_holds(fills, trades)
        for fill in fills:
            side, bid, ask = expected[fill["ms"]]
            self.assertEqual(fill["aggressor"], side, fill)
            self.assertAlmostEqual(fill["bid"], bid)
            self.assertAlmostEqual(fill["ask"], ask)
            self.assertIs(fill["averaged"], True)

    async def test_an_empty_quote_gives_no_side(self):
        fills = await self.load([(40_000, 1.5, 1, "ISE")], quote=lambda _second: (0, 0))
        self.assertEqual([fill["aggressor"] for fill in fills], [None])

    async def test_a_thousand_trades_and_one_either_way(self):
        for count in (999, 1_000, 1_001):
            with self.subTest(count=count):
                trades = [
                    (OPEN + index * 20, 1.5, index % 60 + 1, "ISE")
                    for index in range(count)
                ]
                self.assert_holds(await self.load(trades), trades)

    async def test_a_page_edge_inside_a_busy_second(self):
        # Seven to a second never divide 1000, so every edge falls inside one.
        trades = [
            (OPEN + 600 + index // 7, 1.5, index % 3 + 1, "ISE")
            for index in range(3_500)
        ]
        self.assert_holds(await self.load(trades), trades)
        self.assertGreater(max(self.ib.pages), 1_000)

    async def test_more_than_a_page_in_one_second(self):
        trades = [(40_000, 1.5, 1, "ISE")] * 1_500
        trades += [(39_999, 1.4, 1, "ISE")] * 3 + [(40_001, 1.6, 1, "ISE")] * 3
        self.assert_holds(await self.load(trades), trades)

    async def test_busy_sessions_are_complete(self):
        for seed in range(3):
            with self.subTest(seed=seed):
                chance = random.Random(seed)
                seconds = [
                    chance.choice(
                        [
                            chance.randrange(OPEN, OPEN + 120),
                            chance.randrange(OPEN, CLOSE),
                            chance.randrange(57_500, 57_600),
                        ]
                    )
                    for _ in range(4_200)
                ]
                trades = [
                    (
                        second,
                        chance.choice([1.05, 1.5, 1.95]),
                        chance.randint(1, 3),
                        chance.choice(["ISE", "CBOE", "PHLX"]),
                    )
                    for second in seconds
                ]
                self.assert_holds(await self.load(trades, seed=seed), trades)

    async def test_touching_while_loading_does_not_repeat_trades(self):
        trades = [(OPEN + index * 9, 1.5, 1, "ISE") for index in range(2_300)]
        self.assert_holds(await self.load(trades, touches=5), trades)


NOON = 43_200


def by_size(fills):
    return {fill["size"]: fill for fill in fills}


def judged(fill):
    return (fill["aggressor"], fill["bid"], fill["ask"], fill["averaged"])


class ExactQuotesTests(TapeCase):
    """Averages say 1 to 2, so a trade at 1.5 is mid until its own quotes are
    looked at. 100 contracts at 1.5 are 15,000 of premium."""

    BEFORE = (NOON - 60, 1.0, 2.0)
    AVERAGE = ("mid", 1.0, 2.0, True)

    async def test_a_large_trade_is_judged_by_the_quote_it_met(self):
        for price, bid, ask, side in (
            (1.5, 1.4, 1.5, "buy"),
            (1.5, 1.5, 1.6, "sell"),
            (1.5, 1.4, 1.6, "mid"),
        ):
            with self.subTest(side=side):
                fills = await self.load(
                    [(NOON, price, 100, "ISE")],
                    exact=[self.BEFORE, (NOON - 5, bid, ask)],
                )
                self.assertEqual(
                    [judged(fill) for fill in fills], [(side, bid, ask, False)]
                )

    async def test_the_rest_of_the_trade_stays_as_it_was(self):
        [fill] = await self.load(
            [(NOON, 1.5, 100, "ISE", "I")],
            exact=[self.BEFORE, (NOON - 5, 1.4, 1.5)],
        )
        self.assertEqual(
            fill,
            {
                "ms": NOON * 1_000,
                "sequence": 0,
                "size": 100,
                "exchange": "ISE",
                "price": 1.5,
                "bid": 1.4,
                "ask": 1.5,
                "aggressor": "buy",
                "averaged": False,
                "condition": "I",
            },
        )

    async def test_the_request_is_the_last_thousand_quotes_as_past_spending(self):
        for session in (WINTER, SUMMER):
            with self.subTest(session=session):
                await self.load(
                    [(NOON, 1.5, 100, "ISE")],
                    session=session,
                    exact=[self.BEFORE],
                )
                [look] = self.ib.looked
                self.assertEqual(look.contract, self.contract)
                self.assertIsNone(look.start)
                self.assertEqual(look.second, NOON)
                self.assertEqual(look.count, 1_000)
                self.assertIs(look.rth, True)
                self.assertEqual(look.billed, (2, True))

    async def test_only_ten_thousand_of_premium_is_worth_a_look(self):
        # 50 at 2 are 10,000 exactly; 49 are 9,800.
        for size, looks in ((49, []), (50, [NOON]), (51, [NOON])):
            with self.subTest(size=size):
                [fill] = await self.load(
                    [(NOON, 2.0, size, "ISE")],
                    exact=[self.BEFORE, (NOON - 5, 2.0, 2.5)],
                )
                self.assertEqual([look.second for look in self.ib.looked], looks)
                self.assertEqual(fill["averaged"], not looks)

    async def test_trades_of_a_spread_are_not_looked_at(self):
        letters = [*"fghijklmnopqrstu"]
        fills = await self.load(
            [
                (NOON + index * 10, 1.5, 100, "ISE", letter)
                for index, letter in enumerate(letters)
            ],
            exact=[self.BEFORE, (NOON - 5, 1.4, 1.5)],
        )
        self.assertEqual(self.ib.looked, [])
        self.assertEqual({judged(fill) for fill in fills}, {self.AVERAGE})

    async def test_other_conditions_are_looked_at(self):
        for condition in ("", *"abcdeISFGHU"):
            with self.subTest(condition=condition):
                [fill] = await self.load(
                    [(NOON, 1.5, 100, "ISE", condition)],
                    exact=[self.BEFORE, (NOON - 5, 1.4, 1.5)],
                )
                self.assertEqual(judged(fill), ("buy", 1.4, 1.5, False))

    async def test_every_quote_of_the_second_counts_and_the_one_before(self):
        cases = {
            "the one before was crossed": (
                [(NOON - 5, 1.4, 1.5), (NOON, 1.4, 1.7)],
                ("buy", 1.4, 1.5, False),
            ),
            "a later one in the second was crossed": (
                [(NOON - 5, 1.3, 1.7), (NOON, 1.4, 1.7), (NOON, 1.5, 1.7)],
                ("sell", 1.5, 1.7, False),
            ),
            "only an older one was crossed": (
                [(NOON - 9, 1.4, 1.5), (NOON - 5, 1.3, 1.7)],
                ("mid", 1.3, 1.7, False),
            ),
            "only the next second's was crossed": (
                [(NOON - 5, 1.3, 1.7), (NOON + 1, 1.4, 1.5)],
                ("mid", 1.3, 1.7, False),
            ),
        }
        for name, (quotes, expected) in cases.items():
            with self.subTest(name):
                [fill] = await self.load(
                    [(NOON, 1.5, 100, "ISE")], exact=[self.BEFORE, *quotes]
                )
                self.assertEqual(judged(fill), expected)

    async def test_a_trade_that_met_both_sides_stays_as_it_was(self):
        [fill] = await self.load(
            [(NOON, 1.5, 100, "ISE")],
            exact=[self.BEFORE, (NOON - 5, 1.4, 1.5), (NOON, 1.5, 1.6)],
        )
        self.assertEqual(judged(fill), self.AVERAGE)
        self.assertEqual(len(self.ib.looked), 1)

    async def test_a_trade_without_quotes_stays_as_it_was(self):
        for name, exact in (
            ("none at all", []),
            ("none before its second", [(NOON, 1.4, 1.5)]),
            ("none usable", [self.BEFORE, (NOON - 5, 0.0, 0.0)]),
        ):
            with self.subTest(name):
                [fill] = await self.load([(NOON, 1.5, 100, "ISE")], exact=exact)
                self.assertEqual(judged(fill), self.AVERAGE)
                self.assertEqual(len(self.ib.looked), 1)

    async def test_every_trade_inside_the_range_is_judged_with_it(self):
        fills = await self.load(
            [
                (NOON - 101, 1.5, 1, "ISE"),
                (NOON - 100, 1.5, 2, "ISE"),
                (NOON - 99, 1.5, 3, "ISE"),
                (NOON - 50, 1.5, 4, "ISE"),
                (NOON, 1.5, 100, "ISE"),
                (NOON, 1.5, 5, "ISE"),
                (NOON + 1, 1.5, 6, "ISE"),
                (NOON + 50, 1.5, 7, "ISE"),
            ],
            exact=[
                (NOON - 100, 1.5, 1.8),
                (NOON - 60, 1.2, 1.5),
                (NOON - 10, 1.4, 1.6),
                (NOON + 20, 1.5, 1.6),
            ],
        )
        self.assertEqual(
            {size: judged(fill) for size, fill in by_size(fills).items()},
            {
                1: self.AVERAGE,
                2: self.AVERAGE,
                3: ("sell", 1.5, 1.8, False),
                4: ("buy", 1.2, 1.5, False),
                100: ("mid", 1.4, 1.6, False),
                5: ("mid", 1.4, 1.6, False),
                6: self.AVERAGE,
                7: self.AVERAGE,
            },
        )

    async def test_a_spread_inside_the_range_is_judged_with_it(self):
        fills = await self.load(
            [(NOON - 20, 1.5, 200, "ISE", "f"), (NOON, 1.5, 100, "ISE")],
            exact=[self.BEFORE, (NOON - 40, 1.4, 1.5)],
        )
        self.assertEqual([look.second for look in self.ib.looked], [NOON])
        self.assertEqual({judged(fill) for fill in fills}, {("buy", 1.4, 1.5, False)})

    async def test_the_largest_goes_first(self):
        # The larger is the earlier one, so it cannot cover the other.
        await self.load(
            [(NOON, 1.5, 300, "ISE"), (NOON + 100, 1.5, 200, "ISE")],
            exact=[self.BEFORE],
        )
        self.assertEqual([look.second for look in self.ib.looked], [NOON, NOON + 100])

    async def test_premium_and_not_size_makes_the_largest(self):
        await self.load(
            [(NOON, 9.0, 100, "ISE"), (NOON + 100, 1.5, 300, "ISE")],
            exact=[self.BEFORE],
        )
        self.assertEqual([look.second for look in self.ib.looked], [NOON, NOON + 100])

    async def test_a_trade_already_judged_is_not_looked_at_again(self):
        fills = await self.load(
            [(NOON, 1.5, 200, "ISE"), (NOON + 100, 1.5, 300, "ISE")],
            exact=[self.BEFORE, (NOON - 5, 1.4, 1.5)],
        )
        self.assertEqual([look.second for look in self.ib.looked], [NOON + 100])
        self.assertEqual({judged(fill) for fill in fills}, {("buy", 1.4, 1.5, False)})

    async def test_touching_does_not_repeat_a_look(self):
        await self.load([(NOON, 1.5, 100, "ISE")], exact=[self.BEFORE], touches=5)
        self.assertEqual(len(self.ib.looked), 1)

    async def test_at_most_twenty_looks(self):
        # Quotes come twice a second, so a thousand reach back 500 seconds and
        # no look covers a neighbour 900 seconds away.
        sizes = [100 + index for index in range(25)]
        random.Random(3).shuffle(sizes)
        trades = [
            (OPEN + 600 + index * 900, 1.5, size, "ISE")
            for index, size in enumerate(sizes)
        ]
        when = {size: second for second, _price, size, _exchange in trades}
        largest = sorted(sizes, reverse=True)
        fills = await self.load(
            trades,
            exact=[(OPEN + half // 2, 1.4, 1.5) for half in range(48_600)],
        )
        self.assert_same_trades(fills, trades)
        self.assertEqual(
            [look.second for look in self.ib.looked],
            [when[size] for size in largest[:20]],
        )
        self.assertEqual(
            {fill["size"] for fill in fills if not fill["averaged"]},
            set(largest[:20]),
        )

    def assert_same_trades(self, fills, trades):
        self.assertEqual(
            Counter((fill["ms"] // 1_000, fill["size"]) for fill in fills),
            Counter((second, size) for second, _price, size, _exchange in trades),
        )

    async def held_back(self, exact):
        """A tape with all its trades but no room yet to look at quotes."""
        self.reserves = set()
        self.open = False

        def room(reserve):
            self.reserves.add(reserve)
            return self.open or reserve < 8

        trades = [(NOON, 1.5, 100, "ISE"), (NOON + 9, 1.5, 1, "ISE")]
        tape = self.start(trades, exact=exact, room=room)
        tape.touch()
        await self.until(lambda: len(tape.fills) == 2, tape)
        for _ in range(40):
            tape.touch()
            await asyncio.sleep(0.005)
        return tape

    async def test_nothing_is_looked_at_without_room_for_it(self):
        tape = await self.held_back([self.BEFORE, (NOON - 5, 1.4, 1.5)])
        self.assertEqual(self.ib.looked, [])
        self.assertIn(8, self.reserves)
        self.assertEqual({judged(fill) for fill in tape.fills}, {self.AVERAGE})
        self.assertFalse(tape.finished)

    async def test_looking_goes_on_once_there_is_room(self):
        tape = await self.held_back([self.BEFORE, (NOON - 5, 1.4, 1.5)])
        self.open = True
        await self.until(lambda: tape.finished, tape, touching=True)
        self.assertEqual(
            {size: judged(fill) for size, fill in by_size(tape.fills).items()},
            {100: ("buy", 1.4, 1.5, False), 1: self.AVERAGE},
        )

    async def test_readers_start_over_when_sides_change(self):
        tape = await self.held_back([self.BEFORE, (NOON - 5, 1.4, 1.5)])
        before = tape.run
        self.open = True
        await self.until(lambda: tape.finished, tape, touching=True)
        self.assertNotEqual(tape.run, before)

    async def test_readers_go_on_when_no_side_changes(self):
        tape = await self.held_back([])
        before = tape.run
        self.open = True
        await self.until(lambda: tape.finished, tape, touching=True)
        self.assertEqual(len(self.ib.looked), 1)
        self.assertEqual(tape.run, before)

    async def test_a_finished_tape_has_had_its_last_look(self):
        trades = [(NOON, 1.5, 300, "ISE"), (NOON + 100, 1.5, 200, "ISE")]
        for count in (1, 2):
            with self.subTest(count=count):
                tape = self.start(
                    trades[:count],
                    exact=[self.BEFORE, (NOON - 5, 1.4, 1.5), (NOON + 50, 1.4, 1.5)],
                )
                # Slow enough that a look takes many turns of the reader.
                self.ib.latency = lambda: asyncio.sleep(0.05)
                tape.touch()
                await self.until(lambda tape=tape: tape.finished, tape)
                run = tape.run
                self.assertEqual(
                    [judged(fill) for fill in tape.fills],
                    [("buy", 1.4, 1.5, False)] * count,
                )
                await asyncio.sleep(0.2)
                self.assertEqual(tape.run, run)

    async def test_a_tape_without_large_trades_needs_no_room(self):
        await self.load([(NOON, 1.5, 10, "ISE")], room=lambda reserve: reserve < 8)
        self.assertEqual(self.ib.looked, [])

    async def test_a_busy_session_keeps_every_trade_once(self):
        chance = random.Random(11)
        trades = [
            (chance.randrange(OPEN, CLOSE), 1.5, chance.choice([1, 2, 80, 150]), "ISE")
            for _ in range(2_500)
        ]
        quotes = [
            (OPEN + index * 3, *chance.choice([(1.4, 1.5), (1.5, 1.6), (1.4, 1.6)]))
            for index in range(8_100)
        ]
        fills = await self.load(trades, exact=quotes)
        self.assert_same_trades(fills, trades)
        self.assertLessEqual(len(self.ib.looked), 20)
        seen = Counter()
        for fill in fills:
            seen[fill["averaged"]] += 1
            if fill["averaged"]:
                self.assertEqual(judged(fill), self.AVERAGE)
                continue
            # Quotes are three seconds apart, so a second has one or two.
            second = fill["ms"] // 1_000
            last = (second - OPEN) // 3
            met = [quotes[last]]
            if quotes[last][0] == second and last:
                met.append(quotes[last - 1])
            met = [(bid, ask) for _second, bid, ask in met]
            self.assertIn((fill["bid"], fill["ask"]), met)
            side = {(1.4, 1.5): "buy", (1.5, 1.6): "sell", (1.4, 1.6): "mid"}
            self.assertEqual(fill["aggressor"], side[(fill["bid"], fill["ask"])])
        self.assertGreater(seen[False], 0)


if __name__ == "__main__":
    unittest.main()
