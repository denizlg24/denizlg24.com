import copy
import math
import unittest
from datetime import date
from decimal import Decimal

from fastapi import HTTPException

import ibkr_market as market


class SplitTickerTests(unittest.TestCase):
    def split(self, ticker):
        found = market.split_ticker(ticker)
        self.assertIsNotNone(found, ticker)
        return found

    def test_german_share_with_its_venues(self):
        symbol, currency, venues = self.split("SAP.DE")
        self.assertEqual((symbol, currency), ("SAP", "EUR"))
        self.assertIn("CHIXDE", venues)

    def test_share_class_is_dotted_for_ibkr(self):
        symbol, currency, venues = self.split("NOVO-B.CO")
        self.assertEqual((symbol, currency), ("NOVO.B", "DKK"))
        self.assertTrue(venues)

    def test_korean_share(self):
        symbol, currency, venues = self.split("005930.KS")
        self.assertEqual((symbol, currency), ("005930", "KRW"))
        self.assertIn("KRX", venues)

    def test_anything_without_a_known_market_is_none(self):
        for ticker in ("", "NVDA", "BRK-B", "SAP.XYZ", "SAP.", ".DE", "."):
            with self.subTest(ticker=ticker):
                self.assertIsNone(market.split_ticker(ticker))


class InstrumentTests(unittest.TestCase):
    def assert_contract(self, key, **expected):
        contract = market.instrument(key)
        self.assertEqual(
            {name: getattr(contract, name) for name in expected}, expected, key
        )

    def test_option(self):
        self.assert_contract(
            "OPT:NVDA:NVDA270115C00145000",
            secType="OPT",
            symbol="NVDA",
            lastTradeDateOrContractMonth="20270115",
            strike=145.0,
            right="C",
            currency="USD",
        )

    def test_index_weekly_option(self):
        self.assert_contract(
            "OPT:^SPX:SPXW270115P06000000",
            symbol="SPX",
            tradingClass="SPXW",
            strike=6000.0,
            right="P",
        )

    def test_european_share_at_a_named_venue(self):
        self.assert_contract(
            "EQ:SAP.DE@CHIXDE",
            secType="STK",
            symbol="SAP",
            exchange="CHIXDE",
            currency="EUR",
        )

    def test_every_venue_of_a_ticker_can_be_named(self):
        for ticker in ("SAP.DE", "NOVO-B.CO", "005930.KS"):
            symbol, currency, venues = market.split_ticker(ticker)
            for venue in venues:
                with self.subTest(ticker=ticker, venue=venue):
                    self.assert_contract(
                        f"EQ:{ticker}@{venue}",
                        symbol=symbol,
                        exchange=venue,
                        currency=currency,
                    )

    def test_share_without_a_venue_uses_the_first(self):
        first = next(iter(market.split_ticker("SAP.DE")[2]))
        self.assert_contract("EQ:SAP.DE", symbol="SAP", exchange=first, currency="EUR")

    def test_currency_pair(self):
        self.assert_contract("FX:EURUSD", secType="CASH", symbol="EUR", currency="USD")

    def test_spot_gold(self):
        self.assert_contract(
            "CMDTY:XAUUSD", secType="CMDTY", symbol="XAUUSD", currency="USD"
        )

    def test_index_cfd(self):
        self.assert_contract(
            "CFD:IBDE40", secType="CFD", symbol="IBDE40", currency="EUR"
        )

    def test_crypto(self):
        self.assert_contract(
            "CRYPTO:BTC", secType="CRYPTO", symbol="BTC", exchange="PAXOS"
        )

    def test_index(self):
        self.assert_contract("IND:BRTI", secType="IND", symbol="BRTI", exchange="CME")

    def test_fund(self):
        self.assert_contract(
            "FUND:VFIAX", secType="FUND", symbol="VFIAX", exchange="FUNDSERV"
        )

    def test_bond_by_contract_id(self):
        self.assert_contract("BOND:266292942", conId=266292942)

    def test_anything_else_is_unprocessable(self):
        for key in (
            "",
            ":",
            "garbage",
            "SAP.DE",
            "XYZ:SAP",
            "OPT",
            "OPT:NVDA",
            "OPT:NVDA:",
            "OPT:NVDA:garbage",
            "EQ:",
            "EQ:NVDA",
            "EQ:.DE",
            "EQ:SAP.XYZ",
            "EQ:SAP.DE@",
            "EQ:SAP.DE@KRX",
            "EQ:SAP.DE@NOWHERE",
            "FX:",
            "FX:EUR",
            "FX:EURUSDX",
            "CMDTY:",
            "CFD:",
            "CFD:NOPE",
            "CRYPTO:",
            "IND:",
            "FUND:",
            "BOND:",
            "BOND:abc",
            "BOND:12.5",
        ):
            with self.subTest(key=key):
                with self.assertRaises(HTTPException) as raised:
                    market.instrument(key)
                self.assertEqual(raised.exception.status_code, 422)


class NumberTests(unittest.TestCase):
    def test_positive_values_become_floats(self):
        for value, expected in (
            (5, 5.0),
            (1.25, 1.25),
            (Decimal("1.25"), 1.25),
            (1e-9, 1e-9),
            (9e299, 9e299),
        ):
            with self.subTest(value=value):
                found = market.number(value)
                self.assertIsInstance(found, float)
                self.assertEqual(found, expected)

    def test_values_that_say_nothing_are_none(self):
        for value in (
            None,
            math.nan,
            math.inf,
            -math.inf,
            Decimal("NaN"),
            Decimal("Infinity"),
            1.1e300,
            -1.1e300,
            1.7976931348623157e308,
            10**400,
            "abc",
            "",
            [],
            {},
            object(),
        ):
            for negative in (False, True):
                with self.subTest(value=repr(value)[:30], negative=negative):
                    self.assertIsNone(market.number(value, negative=negative))

    def test_zero_and_below_are_none_by_default(self):
        for value in (0, 0.0, -0.0, -1, -0.01, Decimal(0), Decimal(-3)):
            with self.subTest(value=value):
                self.assertIsNone(market.number(value))

    def test_zero_and_below_are_kept_on_request(self):
        for value, expected in (
            (0, 0.0),
            (-1, -1.0),
            (-0.01, -0.01),
            (Decimal("-3.5"), -3.5),
            (2, 2.0),
            (-9e299, -9e299),
        ):
            with self.subTest(value=value):
                found = market.number(value, negative=True)
                self.assertIsInstance(found, float)
                self.assertEqual(found, expected)


class ParseDescriptionTests(unittest.TestCase):
    def test_coupon_and_maturity(self):
        for text, coupon, matures in (
            ("AAPL 4 3/8 05/13/45", 4.375, date(2045, 5, 13)),
            ("T 5 11/15/36", 5, date(2036, 11, 15)),
            ("OBL 0 10/09/26", 0, date(2026, 10, 9)),
            ("X 0 5/8 12/31/27", 0.625, date(2027, 12, 31)),
            ("Y 5/8 01/01/30", 0.625, date(2030, 1, 1)),
            ("T 4 1/2 02/29/28", 4.5, date(2028, 2, 29)),
            ("T 11 1/4 02/15/35", 11.25, date(2035, 2, 15)),
        ):
            with self.subTest(text=text):
                self.assertEqual(market.parse_description(text), (coupon, matures))

    def test_issuer_names_may_contain_spaces(self):
        for text, coupon in (
            ("BANCO SANTANDER SA 4 3/8 05/13/45", 4.375),
            ("BANCO SANTANDER SA 5 05/13/45", 5),
            ("BANCO SANTANDER SA 5/8 05/13/45", 0.625),
        ):
            with self.subTest(text=text):
                self.assertEqual(
                    market.parse_description(text), (coupon, date(2045, 5, 13))
                )

    def test_descriptions_without_a_fixed_coupon_or_date_are_none(self):
        for text in (
            None,
            "",
            "ITALY Float 06/28/29",
            "UKT 3 1/2 PERP",
            "T 5",
            "T 05/13/45",
            "T 5 02/30/36",
            "T 5 02/29/27",
            "T 5 13/01/36",
            "T 5 00/10/36",
            "T 4 3/0 05/13/45",
            "Y 5/0 01/01/30",
        ):
            with self.subTest(text=text):
                self.assertIsNone(market.parse_description(text))


def clean_price(rate, coupon, years, paid):
    """The sum of every payment still to come, each discounted `paid` times a
    year at `rate` percent, less the interest earned since the last coupon."""
    left = years * paid
    count = math.ceil(left - 1e-9)
    first = left - (count - 1)
    growth = 1 + rate / 100 / paid
    payment = coupon / paid
    dirty = sum(payment / growth ** (first + index) for index in range(count))
    dirty += 100 / growth**left
    return dirty - payment * (1 - first)


class BondYieldTests(unittest.TestCase):
    def test_reference_price_matches_a_known_bond(self):
        # Two years of 3 each half year at 8%: 3/1.04 + 3/1.04^2 + 3/1.04^3
        # + 103/1.04^4 = 96.3701.
        self.assertAlmostEqual(clean_price(8, 6, 2, 2), 96.3701, places=4)

    def test_known_bond(self):
        self.assertAlmostEqual(market.bond_yield(96.3701, 6, 2, paid=2), 8, delta=0.01)

    def test_par_with_whole_periods_yields_the_coupon(self):
        for coupon in (0.625, 2, 4.375, 9):
            for years in (1, 2, 10, 30):
                for paid in (1, 2):
                    with self.subTest(coupon=coupon, years=years, paid=paid):
                        self.assertAlmostEqual(
                            market.bond_yield(100, coupon, years, paid=paid),
                            coupon,
                            delta=0.01,
                        )

    def test_zero_coupon_is_the_plain_discount(self):
        for price in (50, 90, 99, 101):
            for years in (0.5, 1, 3.3, 10):
                for paid in (1, 2):
                    with self.subTest(price=price, years=years, paid=paid):
                        growth = (100 / price) ** (1 / (years * paid))
                        self.assertAlmostEqual(
                            market.bond_yield(price, 0, years, paid=paid),
                            (growth - 1) * paid * 100,
                            delta=0.01,
                        )

    def test_a_price_leads_back_to_its_yield(self):
        for rate in (-0.5, 0, 0.5, 3, 7.25, 15, 30):
            for coupon in (0, 0.625, 4.375, 11.25):
                for years in (0.2, 0.5, 0.75, 1, 1.3, 4.9, 10, 18.62, 30):
                    for paid in (1, 2):
                        with self.subTest(
                            rate=rate, coupon=coupon, years=years, paid=paid
                        ):
                            price = clean_price(rate, coupon, years, paid)
                            self.assertAlmostEqual(
                                market.bond_yield(price, coupon, years, paid=paid),
                                rate,
                                delta=0.01,
                            )

    def test_two_payments_a_year_unless_said(self):
        price = clean_price(6, 3, 7.4, 2)
        self.assertAlmostEqual(market.bond_yield(price, 3, 7.4), 6, delta=0.01)

    def test_a_lower_price_yields_more(self):
        for coupon in (0, 4.375):
            for years in (0.75, 5, 18.62):
                with self.subTest(coupon=coupon, years=years):
                    yields = [
                        market.bond_yield(price, coupon, years)
                        for price in (110, 105, 100, 99.9, 95, 80, 60)
                    ]
                    self.assertEqual(yields, sorted(yields))
                    self.assertEqual(len(set(yields)), len(yields))

    def test_no_price_or_no_time_left_has_no_yield(self):
        for price, years in (
            (None, 5),
            (0, 5),
            (-1, 5),
            (100, None),
            (100, 0),
            (100, -0.5),
            (None, None),
        ):
            with self.subTest(price=price, years=years):
                self.assertIsNone(market.bond_yield(price, 4, years))


class TypicalTests(unittest.TestCase):
    def rows(self, **yields):
        return {
            int(key[1:]): {"conId": int(key[1:]), "price": 99.0, "yield": value}
            for key, value in yields.items()
        }

    def bonds(self, *ids):
        return [{"conId": each} for each in ids]

    def picked(self, rows, near):
        return [
            (row["tenor"], row["conId"], row["yield"])
            for row in market.typical(rows, near)
        ]

    def test_the_middle_of_three_and_five(self):
        rows = self.rows(b1=4.5, b2=4.1, b3=4.2, b4=4.4, b5=4.3)
        near = {5: self.bonds(1, 2, 3), 10: self.bonds(1, 2, 3, 4, 5)}
        self.assertEqual(self.picked(rows, near), [(5, 3, 4.2), (10, 5, 4.3)])

    def test_the_only_one_and_the_higher_of_two(self):
        rows = self.rows(b1=2.0, b2=2.3)
        near = {2: self.bonds(1), 5: self.bonds(1, 2), 10: self.bonds(2, 1)}
        self.assertEqual(
            self.picked(rows, near), [(2, 1, 2.0), (5, 2, 2.3), (10, 2, 2.3)]
        )

    def test_the_whole_row_comes_back_with_its_tenor(self):
        rows = self.rows(b1=2.0)
        self.assertEqual(
            market.typical(rows, {7: self.bonds(1)}),
            [{"conId": 1, "price": 99.0, "yield": 2.0, "tenor": 7}],
        )

    def test_bonds_without_a_yield_do_not_count(self):
        rows = self.rows(b1=None, b2=1.8, b3=None, b4=2.0, b5=2.2)
        near = {5: self.bonds(1, 2, 3, 4, 5)}
        self.assertEqual(self.picked(rows, near), [(5, 4, 2.0)])

    def test_zero_and_negative_yields_count(self):
        rows = self.rows(b1=-0.3, b2=0.0, b3=0.2)
        near = {2: self.bonds(1), 5: self.bonds(1, 2, 3)}
        self.assertEqual(self.picked(rows, near), [(2, 1, -0.3), (5, 2, 0.0)])

    def test_yields_far_below_the_highest_are_dropped_first(self):
        # Inflation-linked bonds yield 1.7 to 1.9 beside ordinary ones at 4.
        rows = self.rows(b1=1.7, b2=4.0, b3=1.8, b4=4.2, b5=1.9, b6=4.1)
        near = {10: self.bonds(1, 2, 3, 4, 5, 6)}
        self.assertEqual(self.picked(rows, near), [(10, 6, 4.1)])

    def test_dropping_starts_just_past_six_tenths(self):
        # 0.55 below the highest stays and 0.65 below goes.
        for lowest, middle in ((3.45, 2), (3.35, 3)):
            with self.subTest(lowest=lowest):
                rows = self.rows(b1=lowest, b2=3.8, b3=4.0)
                near = {5: self.bonds(1, 2, 3)}
                self.assertEqual(
                    self.picked(rows, near), [(5, middle, rows[middle]["yield"])]
                )

    def test_distance_is_from_the_highest_and_not_the_next(self):
        # Each is 0.4 below the one before, so only the first two are near.
        rows = self.rows(b1=4.0, b2=3.6, b3=3.2, b4=2.8, b5=2.4)
        near = {5: self.bonds(5, 4, 3, 2, 1)}
        self.assertEqual(self.picked(rows, near), [(5, 1, 4.0)])

    def test_each_tenor_has_its_own_highest(self):
        rows = self.rows(b1=1.0, b2=1.2, b3=1.1, b4=5.0)
        near = {2: self.bonds(1, 2, 3), 30: self.bonds(1, 2, 3, 4)}
        self.assertEqual(self.picked(rows, near), [(2, 3, 1.1), (30, 4, 5.0)])

    def test_negative_yields_are_measured_the_same_way(self):
        rows = self.rows(b1=-1.5, b2=-0.4, b3=-0.3, b4=-0.2)
        near = {2: self.bonds(1, 2, 3, 4)}
        self.assertEqual(self.picked(rows, near), [(2, 3, -0.3)])

    def test_tenors_without_any_yield_are_left_out(self):
        rows = self.rows(b1=None, b2=2.0)
        near = {2: [], 5: self.bonds(1), 10: self.bonds(2)}
        self.assertEqual(self.picked(rows, near), [(10, 2, 2.0)])
        self.assertEqual(market.typical({}, {}), [])

    def test_inputs_are_not_changed(self):
        rows = self.rows(b1=3.0, b2=1.0, b3=2.8)
        near = {5: self.bonds(1, 2, 3), 10: self.bonds(3, 1, 2)}
        before = copy.deepcopy((rows, near))
        found = market.typical(rows, near)
        self.assertEqual((rows, near), before)
        self.assertEqual([row["tenor"] for row in found], [5, 10])


if __name__ == "__main__":
    unittest.main()
