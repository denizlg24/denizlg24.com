import { beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("server-only", () => ({}));

type Ibkr = typeof import("./ibkr");
let parseFlexStatement: Ibkr["parseFlexStatement"];

beforeAll(async () => {
  ({ parseFlexStatement } = await import("./ibkr"));
});

const row = (attributes: Record<string, string>) => {
  const all = {
    accountId: "U7654321",
    currency: "USD",
    assetCategory: "STK",
    listingExchange: "NASDAQ",
    levelOfDetail: "SUMMARY",
    reportDate: "20261119",
    ...attributes,
  };
  return `<OpenPosition ${Object.entries(all)
    .map(([key, value]) => `${key}="${value}"`)
    .join(" ")} />`;
};

const statement = (
  ...rows: string[]
) => `<FlexQueryResponse queryName="Stockwatcher" type="AF">
<FlexStatements count="1">
<FlexStatement accountId="U7654321" fromDate="20261119" toDate="20261119" period="LastBusinessDay" whenGenerated="20261120;083000">
<OpenPositions>
${rows.join("\n")}
</OpenPositions>
<CashReport>
<CashReportCurrency accountId="U7654321" currency="USD" endingCash="4200.5" />
</CashReport>
</FlexStatement>
</FlexStatements>
</FlexQueryResponse>`;

const tesla = row({
  symbol: "TSLA",
  position: "-5",
  costBasisPrice: "300",
  costBasisMoney: "-1500",
});
const apple = row({
  symbol: "AAPL",
  position: "10",
  costBasisPrice: "150.5",
  costBasisMoney: "1505",
});

const parse = (...rows: string[]) => {
  const { accounts, skipped } = parseFlexStatement(statement(...rows));
  expect(accounts).toHaveLength(1);
  return { lots: accounts[0].lots, skipped };
};

describe("short stock positions in a Flex statement", () => {
  test("become a short lot with positive quantity and price", () => {
    const { lots } = parse(tesla);
    expect(lots).toEqual([
      {
        account: "U7654321",
        symbol: "TSLA",
        currency: "USD",
        side: "short",
        quantity: 5,
        price: 300,
        date: "2026-11-19",
      },
    ]);
  });

  test("are not skipped", () => {
    expect(parse(tesla).skipped).toEqual([]);
  });

  test("are priced at basis over quantity whatever the basis sign", () => {
    for (const costBasisMoney of ["-1001", "1001"]) {
      const { lots } = parse(
        row({ symbol: "TSLA", position: "-4", costBasisMoney }),
      );
      expect(lots).toHaveLength(1);
      expect(lots[0].side).toBe("short");
      expect(lots[0].quantity).toBe(4);
      expect(lots[0].price).toBeCloseTo(250.25, 9);
    }
  });

  test("keep each lot's own size, price and open date", () => {
    const { lots, skipped } = parse(
      row({ symbol: "TSLA", position: "-5", costBasisMoney: "-1500" }),
      row({
        symbol: "TSLA",
        position: "-3",
        costBasisMoney: "-960",
        levelOfDetail: "LOT",
        openDateTime: "20260301;101500",
      }),
      row({
        symbol: "TSLA",
        position: "-2",
        costBasisMoney: "-540",
        levelOfDetail: "LOT",
        openDateTime: "20260610;141000",
      }),
    );
    expect(
      lots.map(({ side, quantity, price, date }) => ({
        side,
        quantity,
        price,
        date,
      })),
    ).toEqual([
      { side: "short", quantity: 3, price: 320, date: "2026-03-01" },
      { side: "short", quantity: 2, price: 270, date: "2026-06-10" },
    ]);
    expect(skipped).toEqual([]);
  });

  test("in London are quoted in pence like the longs", () => {
    const { lots } = parse(
      row({
        symbol: "VOD",
        currency: "GBP",
        listingExchange: "LSE",
        position: "-1000",
        costBasisMoney: "-700",
      }),
    );
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({
      symbol: "VOD.L",
      currency: "GBp",
      side: "short",
      quantity: 1000,
    });
    expect(lots[0].price).toBeCloseTo(70, 9);
  });
});

describe("everything else in a Flex statement", () => {
  test("a long position stays a buy lot beside a short", () => {
    const { lots } = parse(apple, tesla);
    expect(lots.find((lot) => lot.symbol === "AAPL")).toEqual({
      account: "U7654321",
      symbol: "AAPL",
      currency: "USD",
      side: "buy",
      quantity: 10,
      price: 150.5,
      date: "2026-11-19",
    });
    expect(lots.map((lot) => [lot.symbol, lot.side]).sort()).toEqual([
      ["AAPL", "buy"],
      ["TSLA", "short"],
    ]);
  });

  test("a short option is still skipped", () => {
    const { lots, skipped } = parse(
      tesla,
      row({
        symbol: "AAPL  261218C00250000",
        assetCategory: "OPT",
        listingExchange: "CBOE",
        position: "-1",
        costBasisMoney: "-500",
      }),
    );
    expect(lots.map((lot) => lot.symbol)).toEqual(["TSLA"]);
    expect(skipped).toHaveLength(1);
  });
});
