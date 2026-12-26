import { describe, expect, test } from "bun:test";
import type { CompanyFacts, FactEntry } from "../../sec-data";
import { compactFacts, type FactRow, joinFacts, type TagFacts } from "./facts";

const NOW = new Date("2026-03-15T00:00:00Z");

const document = (
  tags: Record<string, Record<string, FactEntry[]>>,
  entityName = "Example Corp",
): CompanyFacts => ({
  entityName,
  facts: {
    "us-gaap": Object.fromEntries(
      Object.entries(tags).map(([tag, units]) => [tag, { units }]),
    ),
  },
});

const compact = (facts: CompanyFacts): TagFacts[] =>
  compactFacts(facts, new Set(Object.keys(facts.facts["us-gaap"] ?? {})), NOW);

const rowsOf = (facts: TagFacts[], tag: string): FactRow[] => {
  const matches = facts.filter((fact) => fact.tag === tag);
  expect(matches).toHaveLength(1);
  return matches[0]?.rows ?? [];
};

const annual = (year: number, val: number, filedIn = year + 1): FactEntry => ({
  start: `${year}-01-01`,
  end: `${year}-12-31`,
  val,
  // The SEC stamps a comparative with the filing's year, not the period's.
  fy: filedIn - 1,
  fp: "FY",
  form: "10-K",
  filed: `${filedIn}-02-20`,
  accn: `0000000001-${filedIn}-000001`,
});

const quarter = (
  start: string,
  end: string,
  val: number,
  fp: string,
  filed: string,
): FactEntry => ({
  start,
  end,
  val,
  fy: 2025,
  fp,
  form: "10-Q",
  filed,
  accn: `0000000001-${filed}`,
});

describe("compactFacts", () => {
  test("writes a period as start, end, value, fiscal year, period and form", () => {
    expect(
      compact(document({ Revenues: { USD: [annual(2025, 500)] } })),
    ).toEqual([
      {
        tag: "Revenues",
        unit: "USD",
        rows: [["2025-01-01", "2025-12-31", 500, 2025, "FY", "10-K"]],
      },
    ]);
  });

  test("keeps one row per period with the restated value", () => {
    const rows = rowsOf(
      compact(
        document({
          Revenues: {
            USD: [annual(2024, 100), annual(2024, 95, 2026), annual(2025, 120)],
          },
        }),
      ),
      "Revenues",
    );
    expect(rows.map(([, end, value]) => [end, value])).toEqual([
      ["2024-12-31", 95],
      ["2025-12-31", 120],
    ]);
  });

  test("labels a period as the first filing to report it did", () => {
    const rows = rowsOf(
      compact(
        document({
          Revenues: {
            USD: [annual(2024, 100), annual(2024, 95, 2026), annual(2025, 120)],
          },
        }),
      ),
      "Revenues",
    );
    expect(rows.map(([, , , fy, fp]) => [fy, fp])).toEqual([
      [2024, "FY"],
      [2025, "FY"],
    ]);
  });

  test("goes by the filing date, whatever order the filings are listed in", () => {
    const rows = rowsOf(
      compact(
        document({
          Revenues: { USD: [annual(2024, 95, 2026), annual(2024, 100)] },
        }),
      ),
      "Revenues",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.[2]).toBe(95);
    expect(rows[0]?.[3]).toBe(2024);
  });

  test("keeps a quarter and the year to date ending the same day apart", () => {
    const rows = rowsOf(
      compact(
        document({
          Revenues: {
            USD: [
              quarter("2025-01-01", "2025-06-30", 210, "Q2", "2025-08-01"),
              quarter("2025-04-01", "2025-06-30", 110, "Q2", "2025-08-01"),
            ],
          },
        }),
      ),
      "Revenues",
    );
    expect(rows.map(([start, , value]) => `${start} ${value}`).sort()).toEqual([
      "2025-01-01 210",
      "2025-04-01 110",
    ]);
  });

  test("leaves the start of a balance-sheet instant null", () => {
    const { start: _, ...entry } = annual(2025, 900);
    expect(
      rowsOf(compact(document({ Assets: { USD: [entry] } })), "Assets"),
    ).toEqual([[null, "2025-12-31", 900, 2025, "FY", "10-K"]]);
  });

  test("leaves missing fiscal labels null", () => {
    const { fy: _fy, fp: _fp, ...entry } = annual(2025, 500);
    const rows = rowsOf(
      compact(document({ Revenues: { USD: [entry] } })),
      "Revenues",
    );
    expect(rows[0]?.slice(3, 5)).toEqual([null, null]);
  });

  test("puts periods in date order", () => {
    const rows = rowsOf(
      compact(
        document({
          Revenues: {
            USD: [annual(2025, 3), annual(2023, 1), annual(2024, 2)],
          },
        }),
      ),
      "Revenues",
    );
    expect(rows.map(([, end]) => end)).toEqual([
      "2023-12-31",
      "2024-12-31",
      "2025-12-31",
    ]);
  });

  test("prefers dollars to another currency, whichever is listed first", () => {
    const usd = [annual(2025, 110)];
    const eur = [annual(2025, 100)];
    for (const units of [
      { EUR: eur, USD: usd },
      { USD: usd, EUR: eur },
    ]) {
      const facts = compact(document({ Revenues: units }));
      expect(facts.map(({ unit }) => unit)).toEqual(["USD"]);
      expect(rowsOf(facts, "Revenues")[0]?.[2]).toBe(110);
    }
  });

  test("keeps the unit a tag has when that is not dollars", () => {
    const tag = "WeightedAverageNumberOfDilutedSharesOutstanding";
    expect(
      compact(document({ [tag]: { shares: [annual(2025, 1_000)] } })).map(
        ({ unit }) => unit,
      ),
    ).toEqual(["shares"]);
  });
});

describe("compactFacts filing forms", () => {
  const filing = (
    form: string,
    val: number,
    filed: string,
    year = 2025,
  ): FactEntry => ({
    ...annual(year, val),
    form,
    filed,
    accn: `0000000001-${filed}`,
  });
  const values = (...entries: FactEntry[]) =>
    compact(document({ NetIncomeLoss: { USD: entries } })).flatMap(({ rows }) =>
      rows.map(([, end, value]) => [end, value]),
    );

  const tenK = filing("10-K", 500, "2026-02-01");

  for (const form of ["DEF 14A", "DEFA14A", "PRE 14A"]) {
    test(`ignores a ${form} filed after the 10-K`, () => {
      expect(values(tenK, filing(form, 0.5, "2026-03-01"))).toEqual([
        ["2025-12-31", 500],
      ]);
    });

    test(`leaves out a period only a ${form} reports`, () => {
      expect(values(tenK, filing(form, 480, "2026-03-01", 2024))).toEqual([
        ["2025-12-31", 500],
      ]);
      expect(values(filing(form, 480, "2026-03-01"))).toEqual([]);
    });
  }

  test("does not label a period as an earlier proxy statement did", () => {
    const proxy = { ...filing("DEF 14A", 1, "2026-01-10"), fy: 2031, fp: "Q2" };
    expect(
      rowsOf(
        compact(document({ NetIncomeLoss: { USD: [proxy, tenK] } })),
        "NetIncomeLoss",
      ),
    ).toEqual([["2025-01-01", "2025-12-31", 500, 2025, "FY", "10-K"]]);
  });

  test("keeps the reporting currency when only a proxy uses dollars", () => {
    const facts = compact(
      document({
        NetIncomeLoss: {
          USD: [filing("DEF 14A", 550, "2026-03-01")],
          EUR: [filing("20-F", 500, "2026-02-01")],
        },
      }),
    );
    expect(facts.map(({ unit }) => unit)).toEqual(["EUR"]);
    expect(rowsOf(facts, "NetIncomeLoss")[0]?.[2]).toBe(500);
  });

  for (const form of ["10-K", "10-Q", "10-K/A", "20-F", "40-F", "8-K"]) {
    test(`counts a ${form}, the later filing winning`, () => {
      const later = filing(form, 510, "2026-02-20");
      const earlier = filing(form, 490, "2026-01-10");
      expect(values(later)).toEqual([["2025-12-31", 510]]);
      expect(values(tenK, later)).toEqual([["2025-12-31", 510]]);
      expect(values(earlier, tenK)).toEqual([["2025-12-31", 500]]);
    });
  }

  test("takes the amendment when a proxy follows it", () => {
    expect(
      values(
        filing("DEF 14A", 0.5, "2026-03-05"),
        filing("10-K/A", 495, "2026-02-25"),
        tenK,
      ),
    ).toEqual([["2025-12-31", 495]]);
  });
});

describe("joinFacts", () => {
  const former = document(
    {
      Revenues: {
        USD: [annual(2022, 80), annual(2023, 90), annual(2024, 100)],
      },
      GrossProfit: { USD: [annual(2024, 40)] },
    },
    "Old Corp",
  );
  const current = document(
    {
      Revenues: { USD: [annual(2024, 104), annual(2025, 120)] },
      NetIncomeLoss: { USD: [annual(2025, 12)] },
    },
    "New Holdings",
  );
  const values = (facts: CompanyFacts, tag: string) =>
    rowsOf(compact(facts), tag).map(([, end, value]) => [end, value]);

  test("makes one date-ordered series, the successor winning shared periods", () => {
    expect(values(joinFacts(current, former), "Revenues")).toEqual([
      ["2022-12-31", 80],
      ["2023-12-31", 90],
      ["2024-12-31", 104],
      ["2025-12-31", 120],
    ]);
  });

  test("lets the successor win a period the predecessor filed later", () => {
    const late = document({ Revenues: { USD: [annual(2024, 100, 2026)] } });
    const early = document({ Revenues: { USD: [annual(2024, 104, 2025)] } });
    expect(values(joinFacts(early, late), "Revenues")).toEqual([
      ["2024-12-31", 104],
    ]);
  });

  test("keeps tags only one of the registrants has", () => {
    const joined = joinFacts(current, former);
    expect(values(joined, "GrossProfit")).toEqual([["2024-12-31", 40]]);
    expect(values(joined, "NetIncomeLoss")).toEqual([["2025-12-31", 12]]);
  });

  test("keeps units only one of the registrants has", () => {
    const joined = joinFacts(
      document({ Revenues: { USD: [annual(2025, 120)] } }),
      document({ Revenues: { EUR: [annual(2024, 90)] } }),
    );
    const units = joined.facts["us-gaap"]?.Revenues?.units ?? {};
    expect(Object.keys(units).sort()).toEqual(["EUR", "USD"]);
  });

  test("keeps the current registrant's name", () => {
    expect(joinFacts(current, former).entityName).toBe("New Holdings");
  });

  test("leaves both documents as they were", () => {
    const before = structuredClone({ current, former });
    joinFacts(current, former);
    expect({ current, former }).toEqual(before);
  });
});
