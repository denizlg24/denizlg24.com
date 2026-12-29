import { describe, expect, test } from "bun:test";
import { parseDirectory } from "./optionable";

const header = "Company Name, Stock Symbol, DPM Name, Post/Station, Other";
const line = (company: string, symbol: string) =>
  `"${company}","${symbol}","Citadel Securities","8/1","-"`;
const symbols = (...lines: string[]) =>
  parseDirectory([header, ...lines].join("\n")).sort();

describe("the directory of symbols with options", () => {
  test("gives the symbol of each line and not the header", () => {
    expect(
      symbols(line("Apple", "AAPL"), line("SPDR S&P 500 ETF", "SPY")),
    ).toEqual(["AAPL", "SPY"]);
  });

  test("a comma in the company's name does not move the symbol", () => {
    expect(
      symbols(line("Agilent Technologies, Inc.", "A"), line("X, Y, Z", "XYZ")),
    ).toEqual(["A", "XYZ"]);
  });

  test.each(["BRK.B", "BRK/B"])("%s is spelled with a dash", (symbol) => {
    expect(symbols(line("Berkshire Hathaway, Inc.", symbol))).toEqual([
      "BRK-B",
    ]);
  });

  test("a symbol listed twice is given once, however it is spelled", () => {
    expect(
      symbols(
        line("Berkshire", "BRK.B"),
        line("Apple", "AAPL"),
        line("Berkshire", "BRK/B"),
        line("Apple", "AAPL"),
      ),
    ).toEqual(["AAPL", "BRK-B"]);
  });

  test("Windows line ends and blank lines are no symbols", () => {
    expect(
      parseDirectory(
        [header, line("Apple", "AAPL"), "", line("Tesla", "TSLA"), ""].join(
          "\r\n",
        ),
      ).sort(),
    ).toEqual(["AAPL", "TSLA"]);
  });
});
