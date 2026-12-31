import { expect, test } from "bun:test";
import { deskSchema } from "./desk";
import { localDesk, proposal, proposedDesk, starters } from "./desk-setup";
import { macro, transform } from "./market-indicators";

const uuid = () => crypto.randomUUID();

test("the model can only select safe widgets, never supply content, ids or billing options", () => {
  expect(proposal.safeParse([{ kind: "brief" }]).success).toBe(false);
  expect(
    proposal.safeParse([{ kind: "insight", body: "external" }]).success,
  ).toBe(false);
  const draft = proposedDesk(
    proposal.parse([
      { kind: "chart", symbol: "nvda", wide: true, id: "fake" },
      { kind: "chart", symbol: "NVDA" },
      { kind: "chart", symbol: "bad symbol" },
      { kind: "economy", body: "alternate" },
    ]),
    uuid,
  );
  expect(draft.widgets).toEqual([
    { id: expect.any(String), kind: "chart", symbol: "NVDA", span: 2 },
    { id: expect.any(String), kind: "economy", span: 1 },
  ]);
  expect(deskSchema.parse(draft)).toEqual(draft);
  expect(() => proposedDesk([{ kind: "chart" }], uuid)).toThrow();
});
test("fallback charts preserve complete exchange, class, index and FX symbols", () => {
  const symbols = [
    "BRK.B",
    "SAP.DE",
    "^GSPC",
    "NVDA",
    "BTC-USD",
    "EURUSD=X",
    "0700.HK",
  ];
  const desk = localDesk(`Track ${symbols.join(", ")} in 2026.`, uuid);
  expect(
    desk.widgets.map((w) => (w.kind === "chart" ? w.symbol : null)),
  ).toEqual(symbols);
});
test("starter prompts provide distinct, editable layouts offline", () => {
  const layouts = starters.map((p) =>
    localDesk(p, uuid).widgets.map((w) => w.kind),
  );
  expect(layouts).toEqual([
    ["economy", "chart"],
    ["compute", "chart", "chart"],
    ["holdings", "watchlist", "catalysts", "alerts"],
  ]);
});
test("all 22 series have distinct chart destinations and missing months never shift the comparison", () => {
  expect(new Set(macro.map((m) => m.url)).size).toBe(22);
  const series = [
    { date: "2025-01-01", value: 100 },
    { date: "2026-01-01", value: 125 },
    { date: "2026-02-01", value: 108 },
  ];
  expect(transform(series, "annual")).toEqual([
    { date: "2026-01-01", value: 25 },
  ]);
  expect(transform(series, "monthly")).toEqual([
    { date: "2026-02-01", value: -17 },
  ]);
});
