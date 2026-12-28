import { createHash } from "node:crypto";

import { daysBetween } from "./dates";
import { rereadAs, shopKey } from "./identity";

export interface Incoming {
  providerId: string | null;
  state: "pending" | "booked";
  date: string;
  amountMinor: number;
  currency: string;
  /** The counterparty when the bank names one. */
  party: string | null;
  detail: string;
}

export interface Stored {
  id: string;
  providerId: string | null;
  contentKey: string;
  state: "pending" | "booked" | "void";
  date: string;
  amountMinor: number;
  currency: string;
  shopKey: string;
  detail: string;
}

export interface Row extends Incoming {
  contentKey: string;
  shopKey: string;
}

export interface IngestPlan {
  insert: Row[];
  update: { id: string; row: Row }[];
  /** Pending payments the bank has stopped listing. */
  gone: string[];
}

/** A fuel pump or a hotel holds one amount and books another. */
const PROMOTION_DAYS = 5;
const PROMOTION_SHARE = 0.15;
/** Some banks hand the same reference out again; never across this gap. */
const SAME_ID_DAYS = 14;

function contentKey(row: Row, occurrence: number): string {
  const parts = [
    row.date,
    row.amountMinor,
    row.currency,
    row.shopKey,
    ...(occurrence > 0 ? [`#${occurrence}`] : []),
  ];
  return createHash("sha256").update(parts.join("\0")).digest("hex");
}

function closeAmount(held: number, booked: number): boolean {
  if (Math.sign(held) !== Math.sign(booked)) return false;
  return Math.abs(held - booked) <= Math.abs(held) * PROMOTION_SHARE;
}

function sameContent(stored: Stored, row: Row): boolean {
  return (
    stored.date === row.date &&
    stored.amountMinor === row.amountMinor &&
    stored.currency === row.currency &&
    (stored.shopKey === row.shopKey ||
      (stored.detail === row.detail && rereadAs(stored.shopKey, row.shopKey)))
  );
}

/** The same payment can be listed as held and as booked in one answer. */
function withoutHolds(incoming: readonly Incoming[]): Incoming[] {
  return incoming.filter(
    (row) =>
      row.state === "booked" ||
      row.providerId === null ||
      !incoming.some(
        (other) =>
          other.state === "booked" &&
          other.providerId === row.providerId &&
          other.currency === row.currency &&
          Math.sign(other.amountMinor) === Math.sign(row.amountMinor) &&
          Math.abs(daysBetween(other.date, row.date)) <= SAME_ID_DAYS,
      ),
  );
}

/**
 * Decides what a bank's answer changes, without touching anything.
 *
 * A payment is recognised by the bank's id, then by its content (some banks
 * mint a new id every night), then as a pending payment that has now booked.
 * Each stored row is claimed once, so two identical coffees on one day stay two.
 */
export function planIngest(input: {
  incoming: readonly Incoming[];
  stored: readonly Stored[];
  /** Set when the bank answered for the whole span, so absence means something. */
  window: { from: string; to: string } | null;
}): IngestPlan {
  const plan: IngestPlan = { insert: [], update: [], gone: [] };
  const claimed = new Set<string>();
  const usedKeys = new Set(input.stored.map((row) => row.contentKey));
  const rows = withoutHolds(input.incoming).map(
    (row): Row => ({
      ...row,
      contentKey: "",
      shopKey: shopKey(row.party ?? row.detail),
    }),
  );

  const matches = new Map<Row, Stored>();
  const claim = (row: Row, test: (stored: Stored) => boolean) => {
    if (matches.has(row)) return;
    const found = input.stored.find(
      (stored) => !claimed.has(stored.id) && test(stored),
    );
    if (!found) return;
    claimed.add(found.id);
    matches.set(row, found);
  };

  // Every row gets its certain match before any gets a likely one.
  for (const row of rows) {
    claim(
      row,
      (stored) =>
        row.providerId !== null &&
        stored.providerId === row.providerId &&
        stored.currency === row.currency &&
        Math.sign(stored.amountMinor) === Math.sign(row.amountMinor) &&
        Math.abs(daysBetween(stored.date, row.date)) <= SAME_ID_DAYS &&
        (stored.state !== "booked" || stored.amountMinor === row.amountMinor),
    );
  }
  // Look-alikes are told apart by state, then by both lacking an id. Taking
  // the first would let one steal the other's row and be inserted again.
  const alike: ((stored: Stored, row: Row) => boolean)[] = [
    (stored, row) =>
      stored.state === row.state && stored.providerId === row.providerId,
    (stored, row) => stored.state === row.state,
    () => true,
  ];
  for (const close of alike) {
    for (const row of rows) {
      claim(row, (stored) => sameContent(stored, row) && close(stored, row));
    }
  }
  for (const row of rows) {
    if (row.state !== "booked" || matches.has(row)) continue;
    const pending = input.stored
      .filter(
        (stored) =>
          stored.state === "pending" &&
          !claimed.has(stored.id) &&
          stored.currency === row.currency &&
          stored.shopKey === row.shopKey &&
          Math.abs(daysBetween(stored.date, row.date)) <= PROMOTION_DAYS &&
          closeAmount(stored.amountMinor, row.amountMinor),
      )
      .sort(
        (left, right) =>
          Math.abs(left.amountMinor - row.amountMinor) -
            Math.abs(right.amountMinor - row.amountMinor) ||
          Math.abs(daysBetween(left.date, row.date)) -
            Math.abs(daysBetween(right.date, row.date)),
      )[0];
    if (pending) claim(row, (stored) => stored.id === pending.id);
  }

  for (const row of rows) {
    const stored = matches.get(row);
    if (!stored) {
      let copy = 0;
      let key = contentKey(row, copy);
      while (usedKeys.has(key)) key = contentKey(row, ++copy);
      usedKeys.add(key);
      plan.insert.push({ ...row, contentKey: key });
      continue;
    }
    // A booked payment never goes back to pending: banks list both for a while.
    const state = stored.state === "booked" ? "booked" : row.state;
    if (
      stored.state !== state ||
      stored.amountMinor !== row.amountMinor ||
      stored.date !== row.date ||
      stored.detail !== row.detail ||
      stored.shopKey !== row.shopKey ||
      stored.providerId !== row.providerId
    ) {
      plan.update.push({
        id: stored.id,
        row: { ...row, state, contentKey: stored.contentKey },
      });
    }
  }

  const { window } = input;
  if (window) {
    for (const stored of input.stored) {
      if (
        stored.state === "pending" &&
        !claimed.has(stored.id) &&
        stored.date >= window.from &&
        stored.date <= window.to
      ) {
        plan.gone.push(stored.id);
      }
    }
  }
  return plan;
}
