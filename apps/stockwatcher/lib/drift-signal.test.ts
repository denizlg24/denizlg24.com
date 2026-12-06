import { describe, expect, test } from "bun:test";
import { driftSignalCode } from "./drift-signal";

const run = (code: string, data: unknown) =>
  new Function("data", "ta", code)(data, {}) as {
    trigger: boolean;
    value: number;
    message: string | null;
  };

const book = (
  positions: { symbol: string; quantity: number; currency?: string }[],
) => ({
  id: "b1",
  name: "Core",
  broker: false,
  targets: { AAA: 50, BBB: 50 },
  positions: positions.map((p) => ({
    currency: "USD",
    cost: 0,
    realized: 0,
    ...p,
  })),
});

const quote = (price: number, currency = "USD") => ({ price, currency });

describe("drift signal", () => {
  test("stays quiet inside the band", () => {
    const result = run(driftSignalCode("b1", 5), {
      portfolio: [
        book([
          { symbol: "AAA", quantity: 10 },
          { symbol: "BBB", quantity: 10 },
        ]),
      ],
      quotes: { AAA: quote(52), BBB: quote(48) },
    });
    expect(result.trigger).toBe(false);
    expect(result.value).toBe(2);
  });

  test("fires and names the positions that drifted", () => {
    const result = run(driftSignalCode("b1", 5), {
      portfolio: [
        book([
          { symbol: "AAA", quantity: 10 },
          { symbol: "BBB", quantity: 10 },
        ]),
      ],
      quotes: { AAA: quote(70), BBB: quote(30) },
    });
    expect(result.trigger).toBe(true);
    expect(result.message).toBe("AAA +20.0pp, BBB -20.0pp from target in Core");
  });

  test("values pence quotes for pound positions", () => {
    const result = run(driftSignalCode("b1", 5), {
      portfolio: [
        book([
          { symbol: "AAA", quantity: 10, currency: "GBP" },
          { symbol: "BBB", quantity: 1000, currency: "GBP" },
        ]),
      ],
      quotes: { AAA: quote(100, "GBP"), BBB: quote(100, "GBp") },
    });
    expect(result.trigger).toBe(false);
  });
});
