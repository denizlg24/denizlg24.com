import { describe, expect, test } from "bun:test";
import { monthlyFlows, parseFlowReport } from "./monthly";

type Flow = { sales: string; redemption: string; reinvestment: string };

const flow = (sales: string, redemption: string, reinvestment: string) => ({
  sales,
  redemption,
  reinvestment,
});
const element = (n: number, value: Flow) =>
  `<mon${n}Flow redemption="${value.redemption}" reinvestment="${value.reinvestment}" sales="${value.sales}"/>`;

const classReturns = (ids: string[]) =>
  ids
    .map(
      (id) =>
        `<monthlyTotReturn classId="${id}" rtn1="1.10" rtn2="-0.40" rtn3="2.05"/>`,
    )
    .join("");

const nport = (
  reportDate: string,
  months: [Flow, Flow, Flow],
  classIds = ["C000000001"],
) => `<?xml version="1.0" encoding="UTF-8"?>
<edgarSubmission xmlns="http://www.sec.gov/edgar/nport"><headerData><submissionType>NPORT-P</submissionType></headerData>
<formData><genInfo><regName>ACME FUNDS</regName><seriesName>ACME INDEX FUND</seriesName><seriesId>S000000001</seriesId><repPdEnd>2026-12-31</repPdEnd><repPdDate>${reportDate}</repPdDate></genInfo>
<fundInfo><totAssets>2000.00</totAssets><netAssets>1900.50</netAssets>
<returnInfo><monthlyTotReturns>${classReturns(classIds)}</monthlyTotReturns></returnInfo>
${months.map((value, i) => element(i + 1, value)).join("\n")}
</fundInfo></formData></edgarSubmission>`;

const first = flow("100.00", "40.00", "5.00");
const second = flow("200.00", "250.00", "0.00");
const third = flow("300.50", "100.25", "7.75");
const quarter = nport("2026-09-30", [first, second, third]);

const monthsOf = (rows: { month: string }[]) =>
  rows.map(({ month }) => month.slice(0, 7));

describe("parseFlowReport", () => {
  test("reads the fund header", () => {
    expect(parseFlowReport(quarter)).toMatchObject({
      registrant: "ACME FUNDS",
      series: "ACME INDEX FUND",
      seriesId: "S000000001",
      reportDate: "2026-09-30",
      netAssets: 1900.5,
    });
  });

  test("reads the three months of flows", () => {
    expect(parseFlowReport(quarter).months).toEqual([
      { sales: 100, redemptions: 40, reinvested: 5 },
      { sales: 200, redemptions: 250, reinvested: 0 },
      { sales: 300.5, redemptions: 100.25, reinvested: 7.75 },
    ]);
  });

  test("reads N/A as missing and 0 as zero", () => {
    const report = parseFlowReport(
      nport("2026-09-30", [flow("N/A", "0.00", "N/A"), second, third]),
    );
    expect(report.months[0]).toEqual({
      sales: null,
      redemptions: 0,
      reinvested: null,
    });
  });
});

describe("monthlyFlows", () => {
  test("maps the figures to the three months ending at the report period", () => {
    const rows = monthlyFlows([parseFlowReport(quarter)]);
    expect(monthsOf(rows)).toEqual(["2026-07", "2026-08", "2026-09"]);
    // net = sales + reinvestment - redemptions
    expect(rows).toMatchObject([
      { inflow: 100, outflow: 40, reinvested: 5, net: 65 },
      { inflow: 200, outflow: 250, reinvested: 0, net: -50 },
      { inflow: 300.5, outflow: 100.25, reinvested: 7.75, net: 208 },
    ]);
  });

  test.each([
    ["2026-01-31", ["2025-11", "2025-12", "2026-01"]],
    ["2026-05-31", ["2026-03", "2026-04", "2026-05"]],
    ["2026-04-30", ["2026-02", "2026-03", "2026-04"]],
    ["2026-02-28", ["2025-12", "2026-01", "2026-02"]],
  ])("counts back whole months from %s", (reportDate, expected) => {
    expect(
      monthsOf(
        monthlyFlows([
          parseFlowReport(nport(reportDate, [first, second, third])),
        ]),
      ),
    ).toEqual(expected);
  });

  test("keeps a missing figure null instead of zero", () => {
    const [july] = monthlyFlows([
      parseFlowReport(
        nport("2026-09-30", [flow("N/A", "40.00", "5.00"), second, third]),
      ),
    ]);
    expect(july).toMatchObject({
      inflow: null,
      outflow: 40,
      reinvested: 5,
      net: null,
    });
  });

  test("has no net flow when redemptions are missing", () => {
    const [july] = monthlyFlows([
      parseFlowReport(
        nport("2026-09-30", [flow("100.00", "N/A", "5.00"), second, third]),
      ),
    ]);
    expect(july).toMatchObject({ inflow: 100, outflow: null, net: null });
  });

  test("does not report a missing reinvestment as zero", () => {
    const [july] = monthlyFlows([
      parseFlowReport(
        nport("2026-09-30", [flow("100.00", "40.00", "N/A"), second, third]),
      ),
    ]);
    expect(july).toMatchObject({ inflow: 100, outflow: 40, reinvested: null });
  });

  test("orders the months of several filings oldest first", () => {
    const newer = parseFlowReport(quarter);
    const older = parseFlowReport(nport("2026-06-30", [third, second, first]));
    expect(monthsOf(monthlyFlows([newer, older]))).toEqual([
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
    ]);
  });

  test("lets an amendment replace the filing it corrects", () => {
    const amended = parseFlowReport(
      nport("2026-09-30", [flow("111.00", "11.00", "0.00"), second, third]),
    );
    const rows = monthlyFlows([amended, parseFlowReport(quarter)]);
    expect(monthsOf(rows)).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect(rows[0]).toMatchObject({ inflow: 111, outflow: 11, net: 100 });
  });

  test("lets a later filing win the months it shares with an earlier one", () => {
    const later = parseFlowReport(
      nport("2026-10-31", [
        flow("222.00", "22.00", "0.00"),
        flow("333.00", "33.00", "0.00"),
        flow("444.00", "44.00", "0.00"),
      ]),
    );
    const rows = monthlyFlows([later, parseFlowReport(quarter)]);
    expect(monthsOf(rows)).toEqual([
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
    ]);
    expect(rows.map(({ net }) => net)).toEqual([65, 200, 300, 400]);
  });

  test("counts the series once however many share classes it has", () => {
    const report = parseFlowReport(
      nport(
        "2026-09-30",
        [first, second, third],
        ["C000000001", "C000000002", "C000000003"],
      ),
    );
    expect(monthlyFlows([report])).toEqual(
      monthlyFlows([parseFlowReport(quarter)]),
    );
  });

  test("returns nothing for no filings", () => {
    expect(monthlyFlows([])).toEqual([]);
  });
});
