import { describe, expect, test } from "bun:test";
import { type Command, parseCommand, parseTrade } from "./terminal";

describe("short and cover tickets", () => {
  test("SHORT with a price is a short ticket", () => {
    const ticket = { side: "short", quantity: 50, symbol: "TSLA", price: 400 };
    expect(parseTrade("SHORT 50 TSLA @ 400")).toMatchObject(ticket);
    expect(parseCommand("SHORT 50 TSLA @ 400")).toMatchObject({
      kind: "trade",
      ticket,
    });
  });

  test("COVER without a price leaves the price open", () => {
    const ticket = { side: "cover", quantity: 50, symbol: "TSLA", price: null };
    expect(parseTrade("COVER 50 TSLA")).toMatchObject(ticket);
    expect(parseCommand("COVER 50 TSLA")).toMatchObject({
      kind: "trade",
      ticket,
    });
  });

  test("case, separators and decimals read as they do for a buy", () => {
    expect(parseTrade("short 1,200 asml.as @ 380.5")).toMatchObject({
      side: "short",
      quantity: 1200,
      symbol: "ASML.AS",
      price: 380.5,
    });
  });

  test("an open security does not capture a ticket", () => {
    expect(parseCommand("SHORT 50 TSLA @ 400", "AAPL")).toMatchObject({
      kind: "trade",
      ticket: { side: "short", symbol: "TSLA" },
    });
    expect(parseCommand("COVER 50 TSLA", "AAPL")).toMatchObject({
      kind: "trade",
      ticket: { side: "cover", symbol: "TSLA" },
    });
  });

  test("BUY is unchanged", () => {
    expect(parseCommand("BUY 100 AAPL @ 180")).toEqual({
      kind: "trade",
      ticket: { side: "buy", quantity: 100, symbol: "AAPL", price: 180 },
    });
  });
});

describe("a bare SHORT", () => {
  test("is not a trade", () => {
    expect(parseTrade("SHORT")).toBeNull();
  });

  test("opens the short interest monitor, with or without a security", () => {
    const monitor: Command = { kind: "monitor", fn: "SI" };
    expect(parseCommand("SHORT")).toEqual(monitor);
    expect(parseCommand("SHORT", "TSLA")).toEqual(monitor);
  });

  test("opens the same monitor as a bare SI", () => {
    expect(parseCommand("SI", "TSLA")).toEqual({ kind: "monitor", fn: "SI" });
  });

  test("after a ticker opens that security's short interest", () => {
    const security: Command = { kind: "security", ticker: "TSLA", fn: "SI" };
    expect(parseCommand("TSLA SHORT")).toEqual(security);
    expect(parseCommand("TSLA SHORT", "AAPL")).toEqual(security);
  });
});
