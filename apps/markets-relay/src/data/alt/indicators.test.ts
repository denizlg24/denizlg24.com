import { expect, test } from "bun:test";
import {
  atlanta,
  fedContract,
  gpuHistory,
  impliedRates,
  margin,
  releases,
  rentals,
  sectorTable,
  tokenHistory,
  tokens,
} from "./indicators";

test("GDPNow keeps the observation date distinct from the forecast quarter", () => {
  expect(
    atlanta(
      'var forecastDates = ["9/1/2025","9/2/2025"];var forecastQuarters = ["9/30/2025","9/30/2025"];var gdpForecast = [-1.23,null];',
    ),
  ).toEqual([{ label: "2025:Q3", date: "2025-09-01", value: -1.23 }]);
});
const row = (...values: string[]) =>
  `<tr>${values.map((v) => `<td>${v}</td>`).join("")}</tr>`;
test("monthly releases distinguish unavailable values and handle January", () => {
  const html = `${row("ISM Services Prices", "49.2", "—", "points", "Jan 2026")}"temporalCoverage": "2000-01-01/2026-01-31"${row("", "Actual", "Previous")}${row("", "0", "-1")}`;
  expect(releases(html, "test")).toEqual([
    { label: "ISM Services Prices", date: "2026-01", value: 49.2 },
    { label: "test", date: "2025-12", value: -1 },
    { label: "test", date: "2026-01", value: 0 },
  ]);
});
test("FINRA converts millions and uses both free credit balances", () => {
  expect(
    margin(row("Feb-25", "2,000", "600", "400")).map((r) => r.value),
  ).toEqual([2, 2]);
  expect(margin(row("Feb-25", "2,000", "0", "0"))).toHaveLength(1);
});
test("rental median is per GPU and the ranking uses weekly prompt plus completion tokens", () => {
  const offers = [
    { gpu_name: "A", num_gpus: 4, dph_total: 12 },
    { gpu_name: "A", num_gpus: 2, dph_total: 10 },
  ];
  expect(rentals(JSON.stringify({ offers }))[0]?.value).toBe(4);
  const data = [
    {
      date: "2026-01-01 00:00:00",
      model_permaslug: "a",
      total_prompt_tokens: 1e12,
      total_completion_tokens: 2e12,
    },
  ];
  expect(
    tokens(
      JSON.stringify({
        data,
        dataUpdateCount: 1,
        queryKey: ["rankings", "models", { view: "week" }],
      }),
    )[0]?.value,
  ).toBe(3);
  const variants = ["a", "a:free"].map((variant_permaslug, i) => ({
    ...data[0],
    variant_permaslug,
    total_completion_tokens: (1 - i) * 1e12,
  }));
  const ranked = tokens(
    JSON.stringify({
      data: variants,
      dataUpdateCount: 1,
      queryKey: ["rankings", "models", { view: "week" }],
    }),
  );
  expect(ranked.map((r) => [r.label, r.value])).toEqual([
    ["a", 2],
    ["a:free", 1],
  ]);
  expect(tokens("no rankings")).toEqual([]);
});
test("Finviz omits the header row closing tag", () => {
  const table = sectorTable(
    `<thead><tr><th>No.</th><th>Name</th><th>Change</th></thead>${row("1", "Energy", "2%")}`,
  );
  expect(table.rows).toEqual([["1", "Energy", "2%"]]);
});

test("weekly throughput includes the residual bucket and excludes partial or incomplete weeks", () => {
  const data = [
    { x: "2026-12-14", ys: { a: 3e12 } },
    { x: "2026-12-21", ys: { a: 2e12, Others: 1e12 } },
    { x: "2026-12-28", ys: { a: 1e12, Others: 1e12 } },
  ];
  expect(
    tokenHistory(JSON.stringify({ data: { data } }), Date.parse("2026-12-31")),
  ).toEqual([{ label: "All models", date: "2026-12-21", value: 3 }]);
});
test("GPU indices keep the cloud count and omit missing closes", () => {
  const daily = [
    { date: "2026-12-30", clouds: 17, close: 3.99 },
    { date: "2026-12-29", clouds: 4, close: null },
  ];
  const indexes = [{ gpu_name: "H100 SXM", daily }];
  expect(gpuHistory(JSON.stringify({ indexes, stale: false }))).toEqual([
    { date: "2026-12-30", count: 17, label: "H100 SXM", value: 3.99 },
  ]);
  expect(() => gpuHistory(JSON.stringify({ indexes, stale: true }))).toThrow();
});

test("Fed funds quotes follow contract months across years and keep the latest print per session", () => {
  const contract = fedContract(1, new Date("2026-12-30T12:00Z"));
  expect(contract).toEqual({ month: "2027-01", symbol: "ZQF27.CBT" });
  expect(fedContract(6, new Date("2026-12-30T12:00Z")).symbol).toBe(
    "ZQM27.CBT",
  );
  const day = Date.parse("2026-12-29T15:00Z") / 1000;
  const text = JSON.stringify({
    chart: {
      result: [
        {
          meta: { symbol: contract.symbol },
          timestamp: [day, day + 3600, day + 86400],
          indicators: { quote: [{ close: [96, 96.125, null] }] },
        },
      ],
    },
  });
  expect(impliedRates(text, contract)).toEqual([
    { date: "2026-12-29", label: "2027-01", value: 3.875 },
  ]);
});
