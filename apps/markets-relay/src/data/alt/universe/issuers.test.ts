import { describe, expect, test } from "bun:test";
import { issuerOf } from "./issuers";

const plain = "Some Global Equity Fund";

describe("the published issuer", () => {
  test("SPDR and State Street are one house", () => {
    const spdr = issuerOf("SPDR", plain);
    expect(spdr).toBeTruthy();
    expect(issuerOf("State Street Investment Management", plain)).toBe(spdr);
  });

  test.each([
    ["J.P. Morgan ETF", "JPMorgan"],
    ["JPMorgan", "JPMorgan"],
    ["UBS ETF", "UBS"],
    ["Fidelity Investments", "Fidelity"],
    ["BlackRock", "BlackRock"],
  ])("%s is %s", (published, house) => {
    expect(issuerOf(published, plain)).toBe(house);
  });

  test("comes before the fund's name", () => {
    expect(issuerOf("BlackRock", "WisdomTree Sugar")).toBe("BlackRock");
  });

  test.each([
    ["Victory Capital Management Inc.", "Victory Capital Management"],
    ["Quillfeather Partners", "Quillfeather Partners"],
    ["Quillfeather Partners LLC", "Quillfeather Partners"],
    ["Quillfeather Partners, LLC", "Quillfeather Partners"],
    ["Quillfeather Partners Ltd.", "Quillfeather Partners"],
  ])(
    "an unknown one is kept without its corporate form: %s",
    (published, house) => {
      expect(issuerOf(published, plain)).toBe(house);
    },
  );

  test("a corporate form inside the name stays", () => {
    expect(issuerOf("Incline Capital", plain)).toBe("Incline Capital");
  });

  test("a house's own spelling does not change again", () => {
    for (const published of [
      "SPDR",
      "J.P. Morgan ETF",
      "UBS ETF",
      "Fidelity Investments",
      "BlackRock",
      "Victory Capital Management Inc.",
    ]) {
      const house = issuerOf(published, plain);
      expect([published, issuerOf(house, plain)]).toEqual([published, house]);
    }
  });
});

describe("without a published issuer", () => {
  test.each([
    ["Multi Units Luxembourg - Amundi STOXX Europe 600 UCITS ETF", "Amundi"],
    ["WisdomTree Sugar", "WisdomTree"],
  ])("the house is read from the name: %s", (name, house) => {
    expect(issuerOf(null, name)).toBe(house);
    expect(issuerOf(undefined, name)).toBe(house);
  });

  test("the house is spelled as it is when published", () => {
    expect(issuerOf(null, "SPDR S&P 500 UCITS ETF")).toBe(
      issuerOf("SPDR", plain),
    );
    expect(issuerOf(null, "JPMorgan Ultra-Short Income ETF")).toBe("JPMorgan");
  });

  test("a name of no known house gives nothing", () => {
    expect(issuerOf(null, plain)).toBeNull();
    expect(issuerOf(null, "")).toBeNull();
  });
});
