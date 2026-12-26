import { describe, expect, test } from "bun:test";
import {
  fundamentalKeys,
  type StockFundamentals,
  type StockRow,
  type UniverseSnapshot,
} from "./universe";
import {
  type PackedUniverse,
  packedUniverseSchema,
  packUniverse,
  unpackUniverse,
} from "./universe-wire";

const noFundamentals: StockFundamentals = {
  revenueGrowth: null,
  revenueCagr3y: null,
  epsGrowth: null,
  grossMargin: null,
  operatingMargin: null,
  netMargin: null,
  fcfMargin: null,
  fcfYield: null,
  priceToSales: null,
  returnOnEquity: null,
  returnOnCapital: null,
  debtToEquity: null,
  currentRatio: null,
  shareCountChange: null,
};

const fundamentals: StockFundamentals = {
  revenueGrowth: 1.25,
  revenueCagr3y: -2.5,
  epsGrowth: 3.75,
  grossMargin: 74.99,
  operatingMargin: 0,
  netMargin: -6.01,
  fcfMargin: 7.5,
  fcfYield: -0.25,
  priceToSales: 9.1,
  returnOnEquity: 110.4,
  returnOnCapital: 11,
  debtToEquity: 0.12,
  currentRatio: 1.3,
  shareCountChange: null,
};

const chip: StockRow = {
  symbol: "CHIP",
  name: "Chip Corp.",
  exchange: "NASDAQ",
  sector: "Technology",
  industry: "Semiconductors",
  price: 120.25,
  change: -1.5,
  volume: 3_000_000,
  averageVolume: 2_500_000,
  averageVolume10d: 2_750_000,
  marketCap: 5_000_000_000,
  trailingPE: 31.5,
  forwardPE: 24.25,
  priceToBook: 8.75,
  dividendYield: 0.5,
  high52: 140.5,
  low52: 60.75,
  average50: 115.5,
  average200: 99.25,
  earnings: "2027-02-10",
  performance: {
    "1W": 1.5,
    "1M": -2.25,
    "3M": 0,
    "6M": 14.5,
    YTD: 40.25,
    "1Y": 250.75,
  },
};

const bank: StockRow = {
  ...chip,
  symbol: "BANK",
  name: "Bank & Co.",
  exchange: "NYSE",
  sector: "Financial Services",
  industry: "Banks",
  price: 45.5,
  earnings: null,
};

const bare: StockRow = {
  symbol: "BARE",
  name: "Bare Inc.",
  exchange: "NASDAQ",
  sector: null,
  industry: null,
  price: null,
  change: null,
  volume: null,
  averageVolume: null,
  averageVolume10d: null,
  marketCap: null,
  trailingPE: null,
  forwardPE: null,
  priceToBook: null,
  dividendYield: null,
  high52: null,
  low52: null,
  average50: null,
  average200: null,
  earnings: null,
  performance: {
    "1W": null,
    "1M": null,
    "3M": null,
    "6M": null,
    YTD: null,
    "1Y": null,
  },
};

const snapshot = (...rows: StockRow[]): UniverseSnapshot => ({
  rows,
  minMarketCap: 300_000_000,
});
const roundTrip = (value: UniverseSnapshot) =>
  unpackUniverse(packUniverse(value));

describe("packing a universe", () => {
  test("gives back the same rows, in order, without fundamentals", () => {
    const value = snapshot(chip, bare, bank);
    expect(roundTrip(value)).toEqual(value);
  });

  test("gives back the same rows with fundamentals", () => {
    const value = snapshot(
      { ...chip, fundamentals },
      { ...bank, fundamentals: { ...noFundamentals, grossMargin: 61.5 } },
    );
    expect(roundTrip(value)).toEqual(value);
  });

  test("survives JSON and the schema", () => {
    const value = snapshot(
      { ...chip, fundamentals },
      { ...bare, fundamentals: noFundamentals },
    );
    const wire: unknown = JSON.parse(JSON.stringify(packUniverse(value)));
    expect(unpackUniverse(packedUniverseSchema.parse(wire))).toEqual(value);
  });

  test("an empty universe stays empty", () => {
    expect(roundTrip(snapshot())).toEqual(snapshot());
  });

  test("fundamentals are rounded to 2 decimals", () => {
    const [row] = roundTrip(
      snapshot({
        ...chip,
        fundamentals: {
          ...fundamentals,
          revenueGrowth: 12.3449,
          netMargin: -3.4567,
          debtToEquity: 0.001,
        },
      }),
    ).rows;
    expect(row?.fundamentals?.revenueGrowth).toBe(12.34);
    expect(row?.fundamentals?.netMargin).toBe(-3.46);
    expect(row?.fundamentals?.debtToEquity).toBe(0);
  });

  test("leaves fundamentals out when no row has them", () => {
    const packed = packUniverse(snapshot(chip, bank));
    expect(packed.fundamentals).toBeUndefined();
    for (const row of unpackUniverse(packed).rows)
      expect(row.fundamentals).toBeUndefined();
  });

  test("a row without fundamentals among rows with them gets every ratio null", () => {
    const { rows } = roundTrip(snapshot(bank, { ...chip, fundamentals }, bare));
    expect(rows).toEqual([
      { ...bank, fundamentals: noFundamentals },
      { ...chip, fundamentals },
      { ...bare, fundamentals: noFundamentals },
    ]);
  });
});

describe("packing European rows", () => {
  const asml: StockRow = {
    ...chip,
    symbol: "ASML.AS",
    name: "ASML Holding N.V.",
    exchange: "Amsterdam",
    currency: "EUR",
    rate: 1.08347,
  };
  const shell: StockRow = {
    ...bank,
    symbol: "SHEL.L",
    name: "Shell plc",
    exchange: "London",
    currency: "GBP",
    rate: 1.27125,
  };
  const volvo: StockRow = {
    ...bare,
    symbol: "VOLV-B.ST",
    name: "AB Volvo",
    exchange: "Stockholm",
    currency: "SEK",
    rate: 0.091837,
  };
  const sap: StockRow = { ...asml, symbol: "SAP.DE", exchange: "XETRA" };
  const mixed = snapshot(asml, chip, shell, sap, bare, volvo, bank);
  const overTheWire = (value: UniverseSnapshot) => {
    const wire: unknown = JSON.parse(JSON.stringify(packUniverse(value)));
    return unpackUniverse(packedUniverseSchema.parse(wire));
  };

  test("keeps each row's currency and rate among US rows", () => {
    expect(roundTrip(mixed)).toEqual(mixed);
    expect(overTheWire(mixed)).toEqual(mixed);
  });

  test("leaves US rows without a currency or rate", () => {
    const rows = [
      ...overTheWire(mixed).rows,
      ...roundTrip(snapshot(chip)).rows,
    ];
    const home = rows.filter((row) =>
      ["CHIP", "BARE", "BANK"].includes(row.symbol),
    );
    expect(home).toHaveLength(4);
    for (const row of home) {
      expect(row).not.toHaveProperty("currency");
      expect(row).not.toHaveProperty("rate");
    }
  });

  test("a currency has one rate, shared by all its rows", () => {
    const packed = packUniverse(mixed);
    expect(packed.currencies.filter(({ code }) => code === "EUR")).toEqual([
      { code: "EUR", rate: 1.08347 },
    ]);
    const euros = unpackUniverse(packed).rows.filter(
      (row) => row.currency === "EUR",
    );
    expect(euros.map(({ symbol, rate }) => [symbol, rate])).toEqual([
      ["ASML.AS", 1.08347],
      ["SAP.DE", 1.08347],
    ]);
  });

  test("keeps currencies beside fundamentals", () => {
    const value = snapshot(
      { ...asml, fundamentals },
      { ...chip, fundamentals: noFundamentals },
    );
    expect(overTheWire(value)).toEqual(value);
  });

  for (const europe of [true, false])
    test(`keeps a snapshot whose European half is ${europe ? "ready" : "still being built"}`, () => {
      expect(overTheWire({ ...mixed, europe })).toEqual({ ...mixed, europe });
    });

  test("a snapshot that says nothing about Europe still says nothing", () => {
    expect(roundTrip(mixed).europe).toBeUndefined();
    expect(overTheWire(mixed).europe).toBeUndefined();
  });

  test("a value packed before currencies existed still unpacks", () => {
    const value = snapshot(chip, bare, bank);
    const {
      currency: _currency,
      currencies: _currencies,
      europe: _europe,
      ...older
    } = packUniverse(value);
    const wire: unknown = JSON.parse(JSON.stringify(older));
    const unpacked = unpackUniverse(packedUniverseSchema.parse(wire));
    expect(unpacked).toEqual(value);
    for (const row of unpacked.rows) {
      expect(row).not.toHaveProperty("currency");
      expect(row).not.toHaveProperty("rate");
    }
  });

  test("refuses a currency column shorter or longer than the others", () => {
    const packed = packUniverse(mixed);
    const column = packed.currency ?? [];
    const accepts = (currency: number[]) =>
      packedUniverseSchema.safeParse({ ...packed, currency }).success;
    expect(column).toHaveLength(mixed.rows.length);
    expect(accepts(column)).toBe(true);
    expect(accepts(column.slice(1))).toBe(false);
    expect(accepts([...column, ...column.slice(0, 1)])).toBe(false);
    expect(accepts([])).toBe(false);
  });
});

describe("packed universe schema", () => {
  const packed = packUniverse(
    snapshot({ ...chip, fundamentals }, { ...bank, fundamentals }),
  );
  const columns = [
    "symbol",
    "name",
    "exchange",
    "sector",
    "industry",
    "price",
    "change",
    "volume",
    "averageVolume",
    "averageVolume10d",
    "marketCap",
    "trailingPE",
    "forwardPE",
    "priceToBook",
    "dividendYield",
    "high52",
    "low52",
    "average50",
    "average200",
    "earnings",
    "w1",
    "m1",
    "m3",
    "m6",
    "ytd",
    "y1",
  ] satisfies (keyof PackedUniverse)[];
  const accepts = (value: unknown) =>
    packedUniverseSchema.safeParse(value).success;

  test("accepts what packing produces", () => {
    expect(accepts(packed)).toBe(true);
    expect(accepts(packUniverse(snapshot(chip, bare)))).toBe(true);
  });

  for (const column of columns)
    test(`rejects a ${column} column shorter or longer than the others`, () => {
      const values = packed[column];
      expect(accepts({ ...packed, [column]: values.slice(1) })).toBe(false);
      expect(
        accepts({ ...packed, [column]: [...values, ...values.slice(1)] }),
      ).toBe(false);
    });

  for (const key of fundamentalKeys)
    test(`rejects a ${key} column shorter or longer than the symbols`, () => {
      const withColumn = (length: number) => ({
        ...packed,
        fundamentals: {
          ...packed.fundamentals,
          [key]: Array.from({ length }, () => 1),
        },
      });
      expect(accepts(withColumn(2))).toBe(true);
      expect(accepts(withColumn(1))).toBe(false);
      expect(accepts(withColumn(3))).toBe(false);
    });
});
