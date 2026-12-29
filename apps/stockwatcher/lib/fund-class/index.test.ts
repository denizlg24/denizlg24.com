import {
  afterAll,
  beforeAll,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import type { FundRow } from "../funds";

mock.module("server-only", () => ({}));

const envNames = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_OIDC_TOKEN",
  "REDIS_URL",
] as const;
const originalEnv = envNames.map((name) => [name, process.env[name]] as const);
for (const name of envNames) delete process.env[name];

const { withCategories } = await import("./index");

const network = spyOn(globalThis, "fetch");

beforeAll(() => {
  for (const name of envNames) delete process.env[name];
  network.mockRejectedValue(new Error("No network in tests"));
});

afterAll(() => {
  network.mockRestore();
  for (const [name, value] of originalEnv)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

const fund = (symbol: string, figures: Partial<FundRow> = {}): FundRow => ({
  symbol,
  name: `${symbol} UCITS ETF`,
  exchange: "XETRA",
  currency: "EUR",
  rate: 1.1,
  price: 100,
  change: -0.5,
  volume: 1000,
  averageVolume: 2000,
  dividendYield: 1.2,
  expenseRatio: 0.2,
  turnover: 1_000_000,
  performance: {
    "1W": 1,
    "1M": 2,
    "3M": 3,
    "6M": null,
    YTD: 5,
    "1Y": 6,
  },
  listings: [{ symbol, exchange: "XETRA", currency: "EUR" }],
  category: null,
  ...figures,
});

const others = ({
  category: _category,
  categoryEstimated: _estimated,
  ...rest
}: FundRow) => rest;

describe("fund categories without an AI key", () => {
  const rows = [
    fund("ZED", { category: "Large Blend", family: "Vanguard" }),
    fund("NONE", { income: "accumulating", optionable: null }),
    fund("EMRG", { category: "Diversified Emerging Mkts", assets: 1e9 }),
    fund("ALSO"),
    fund("BEAR", { category: "Trading--Inverse Debt", return3Y: -40 }),
  ];

  test("a published category is kept, in plain words", async () => {
    const result = await withCategories(rows);
    expect(result.rows.map((row) => [row.symbol, row.category])).toEqual([
      ["ZED", "Large Blend"],
      ["NONE", null],
      ["EMRG", "Diversified Emerging Markets"],
      ["ALSO", null],
      ["BEAR", "Inverse Debt"],
    ]);
  });

  test("no category is marked as estimated", async () => {
    const result = await withCategories(rows);
    expect(result.rows).toHaveLength(rows.length);
    expect(result.rows.filter((row) => row.categoryEstimated)).toEqual([]);
  });

  test("nothing is pending", async () => {
    expect((await withCategories(rows)).pending).toBe(0);
    expect((await withCategories([fund("NONE")])).pending).toBe(0);
  });

  test("the order and every other field stay the same", async () => {
    const result = await withCategories(rows);
    expect(result.rows.map(others)).toEqual(rows.map(others));
  });

  test("the rows given are left as they were", async () => {
    const before = structuredClone(rows);
    await withCategories(rows);
    expect(rows).toEqual(before);
  });

  test("applying it again changes nothing", async () => {
    const once = await withCategories(rows);
    expect(await withCategories(once.rows)).toEqual(once);
  });

  test("no funds give no funds", async () => {
    expect(await withCategories([])).toEqual({ rows: [], pending: 0 });
  });

  test("nothing is asked over the network", async () => {
    network.mockClear();
    await withCategories(rows);
    expect(network).not.toHaveBeenCalled();
  });
});
