import { describe, expect, test } from "bun:test";

const { appendBorrowPoint, failFiles, parseFails, parseIbkrBorrow } =
  await import("./shorts");
const { toAuction } = await import("../rates/auctions");

describe("parseIbkrBorrow", () => {
  const file = [
    "#BOF|2026.11.29|10:11:01",
    "#SYM|CUR|NAME|CON|ISIN|REBATERATE|FEERATE|AVAILABLE|FIGI|",
    "GME|USD|GAMESTOP CORP-CLASS A|36285627|XXXX|3.4762|0.4038|>10000000|BBG|",
    "BYND|USD|BEYOND MEAT INC|910444967|XXXX|-26.1788|30.0588|900|BBG|",
    "BF B|USD|BROWN-FORMAN CORP-CLASS B|4931|XXXX|3.4660|0.4140|550000|BBG|",
    "BFH PRA|USD|BREAD FINL PREF|834535020|XXXX|-7.55|11.43|2000|BBG|",
    "049323AB4|USD|CB ATLAS 06.625% 27|557991763|XXXX|3.63|0.25|300000|BBG|",
    "SAP|EUR|SAP SE|1|XXXX|1|0.3|1000|BBG|",
    "#EOF|5",
  ].join("\n");

  test("reads the timestamp and keeps USD equities with Yahoo symbols", () => {
    const doc = parseIbkrBorrow(file);
    expect(doc.asOf).toBe("2026-11-29T10:11:01");
    expect(doc.rows.map((row) => row[0])).toEqual(["GME", "BYND", "BF-B"]);
  });

  test("keeps the >10M marker apart from the amount", () => {
    const [gme, bynd] = parseIbkrBorrow(file).rows;
    expect(gme).toEqual([
      "GME",
      "GAMESTOP CORP-CLASS A",
      3.4762,
      0.4038,
      10_000_000,
      true,
    ]);
    expect(bynd?.[3]).toBe(30.0588);
    expect(bynd?.[4]).toBe(900);
    expect(bynd?.[5]).toBe(false);
  });
});

describe("parseFails", () => {
  const file = [
    "SETTLEMENT DATE|CUSIP|SYMBOL|QUANTITY (FAILS)|DESCRIPTION|PRICE",
    "20261015|B5950S113|MDXH|5964|MDXHEALTH SA |0.63",
    "20261016|36467W109|GME|500000|GAMESTOP CORP |26.10",
    "20261017|36467W109|GME|100|GAMESTOP CORP |.",
    "Trailer record count 3",
  ].join("\n");

  test("drops fails under $10k but keeps unpriced rows", () => {
    expect(parseFails(file)).toEqual([
      ["2026-10-16", "GME", "GAMESTOP CORP", 500000, 26.1],
      ["2026-10-17", "GME", "GAMESTOP CORP", 100, null],
    ]);
  });
});

test("failFiles walks half months newest first", () => {
  expect(failFiles(new Date("2026-01-20T00:00:00Z"), 4)).toEqual([
    "202601b",
    "202601a",
    "202512b",
    "202512a",
  ]);
});

test("toAuction reads results and bidder shares of the competitive award", () => {
  const auction = toAuction({
    cusip: "91282CSA0",
    securityType: "Note",
    securityTerm: "7-Year",
    competitiveAuctionCloseDate: "2026-11-25T00:00:00",
    issueDate: "2026-11-30T00:00:00",
    maturityDate: "2033-11-30T00:00:00",
    offeringAmount: "44000000000",
    highYield: "4.708",
    bidToCoverRatio: "2.43",
    indirectBiddersCompetitiveParAwarded: "25000000000",
    directBiddersCompetitiveParAwarded: "15000000000",
    primaryDealersCompetitiveParAwarded: "10000000000",
    reopening: "No",
  });
  expect(auction).toMatchObject({
    auctionDate: "2026-11-25",
    maturityDate: "2033-11-30",
    highYield: 4.708,
    bidToCover: 2.43,
    indirect: 0.5,
    direct: 0.3,
    dealers: 0.2,
    reopening: false,
  });
});

describe("appendBorrowPoint", () => {
  test("keeps changes intraday and drops unchanged snapshots", () => {
    let points = appendBorrowPoint([], ["2026-11-27T09:00:00", 0.5, 1000]);
    points = appendBorrowPoint(points, ["2026-11-27T09:15:00", 0.5, 1020]);
    points = appendBorrowPoint(points, ["2026-11-27T09:30:00", 1.2, 1020]);
    points = appendBorrowPoint(points, ["2026-11-27T09:30:00", 1.2, 1020]);
    expect(points.map((p) => p[0])).toEqual([
      "2026-11-27T09:00:00",
      "2026-11-27T09:30:00",
    ]);
  });

  test("compacts older days to their last point", () => {
    const old: [string, number, number][] = [
      ["2026-10-01T09:00:00", 0.5, 1000],
      ["2026-10-01T15:00:00", 3, 1000],
      ["2026-11-20T09:00:00", 3, 1000],
    ];
    const points = appendBorrowPoint(old, ["2026-11-27T09:00:00", 3, 900]);
    expect(points.map((p) => p[0])).toEqual([
      "2026-10-01T15:00:00",
      "2026-11-20T09:00:00",
      "2026-11-27T09:00:00",
    ]);
  });
});
