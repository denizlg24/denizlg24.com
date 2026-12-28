import { expect, test } from "bun:test";
import { findTransfers, type TransferCandidate } from "./transfers";

function row(
  id: string,
  accountId: string,
  date: string,
  amountMinor: number,
  currency = "EUR",
): TransferCandidate {
  return { id, accountId, date, amountMinor, currency };
}

test("pairs money leaving one account with the same amount reaching another", () => {
  expect(
    findTransfers([
      row("out", "main", "2026-12-10", -5000),
      row("in", "savings", "2026-12-11", 5000),
    ]),
  ).toEqual([{ outId: "out", inId: "in" }]);
});

test("pairs money that arrives dated before it left", () => {
  expect(
    findTransfers([
      row("in", "savings", "2026-12-09", 5000),
      row("out", "main", "2026-12-10", -5000),
    ]),
  ).toEqual([{ outId: "out", inId: "in" }]);
});

test("pairs at 3 days apart and not at 4", () => {
  const out = row("out", "main", "2026-12-10", -5000);
  expect(
    findTransfers([out, row("in", "savings", "2026-12-13", 5000)]),
  ).toHaveLength(1);
  expect(
    findTransfers([out, row("in", "savings", "2026-12-14", 5000)]),
  ).toEqual([]);
});

test.each([
  ["the amount is a cent off", row("in", "savings", "2026-12-10", 5001)],
  ["the currency differs", row("in", "savings", "2026-12-10", 5000, "DKK")],
  ["the account is the same", row("in", "main", "2026-12-10", 5000)],
  ["both went out", row("in", "savings", "2026-12-10", -5000)],
])("does not pair when %s", (_, other) => {
  expect(
    findTransfers([row("out", "main", "2026-12-10", -5000), other]),
  ).toEqual([]);
});

test("nothing in, nothing out", () => {
  expect(findTransfers([])).toEqual([]);
});

test("prefers the nearest arrival", () => {
  expect(
    findTransfers([
      row("out", "main", "2026-12-10", -5000),
      row("far", "savings", "2026-12-12", 5000),
      row("near", "savings", "2026-12-11", 5000),
    ]),
  ).toEqual([{ outId: "out", inId: "near" }]);
});

test("gives a lone arrival to the nearest departure, not the first", () => {
  expect(
    findTransfers([
      row("early", "main", "2026-12-10", -5000),
      row("same-day", "main", "2026-12-12", -5000),
      row("in", "savings", "2026-12-12", 5000),
    ]),
  ).toEqual([{ outId: "same-day", inId: "in" }]);
});

test("pairs only possible matches, one to one, and leaves none behind", () => {
  let state = 7;
  const pick = (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  const possible = (out: TransferCandidate, into: TransferCandidate) =>
    out.amountMinor < 0 &&
    out.amountMinor === -into.amountMinor &&
    out.currency === into.currency &&
    out.accountId !== into.accountId &&
    Math.abs(Date.parse(out.date) - Date.parse(into.date)) <= 3 * 86_400_000;

  for (let round = 0; round < 200; round++) {
    const rows = Array.from({ length: 12 }, (_, index) =>
      row(
        `p${index}`,
        `account${pick(3)}`,
        `2026-12-${String(1 + pick(12)).padStart(2, "0")}`,
        (1 + pick(2)) * 1000 * (pick(2) === 0 ? 1 : -1),
        pick(4) === 0 ? "DKK" : "EUR",
      ),
    );
    const byId = new Map(rows.map((item) => [item.id, item]));
    const pairs = findTransfers(rows);
    const used = new Set(pairs.flatMap((pair) => [pair.outId, pair.inId]));
    const hint = JSON.stringify({ rows, pairs });

    expect(used.size, hint).toBe(pairs.length * 2);
    for (const pair of pairs) {
      const out = byId.get(pair.outId);
      const into = byId.get(pair.inId);
      expect(out && into && possible(out, into), hint).toBe(true);
    }
    const left = rows.filter((item) => !used.has(item.id));
    expect(
      left.some((out) => left.some((into) => possible(out, into))),
      hint,
    ).toBe(false);
  }
});
