import { expect, test } from "bun:test";
import { dashboardFromHash, dashboardLink } from "./assistant-types";
import { deskSchema } from "./desk";
import { localDesk, proposal, proposedDesk, starters } from "./desk-setup";
import { parseCommand } from "./terminal";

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

test("Forecast monitors are addressable without a dashboard", () => {
  for (const fn of ["FED", "GDP", "AIX", "ECO", "MKTC"]) {
    const state = { view: "monitor" as const, fn };
    expect(dashboardFromHash(dashboardLink(state).slice(1))).toEqual(state);
  }
});

test("each forecast monitor opens from its code and its aliases", () => {
  const commands = [
    ["GDP", ["GDP", "GDPNOW"]],
    ["FED", ["FED", "FEDWATCH", "FEDFUNDS", "FOMC", "WIRP"]],
    ["AIX", ["AIX", "GPU"]],
    ["MKTC", ["MKTC", "MARGIN"]],
    ["ECO", ["ECO", "MACRO"]],
  ] as const;
  for (const [fn, typed] of commands)
    for (const text of typed)
      expect(parseCommand(text), text).toEqual({ kind: "monitor", fn });
});
