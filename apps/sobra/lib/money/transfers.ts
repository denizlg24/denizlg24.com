import { daysBetween } from "./dates";

export interface TransferCandidate {
  id: string;
  accountId: string;
  date: string;
  amountMinor: number;
  currency: string;
}

const MAX_DAYS = 3;

/**
 * Money moved between a member's own accounts: the same amount out of one and
 * into another within three days. Nearest dates pair first, each payment once.
 */
export function findTransfers(
  rows: readonly TransferCandidate[],
): { outId: string; inId: string }[] {
  const pairs = rows
    .filter((row) => row.amountMinor < 0)
    .flatMap((out) =>
      rows
        .filter(
          (into) =>
            into.amountMinor === -out.amountMinor &&
            into.currency === out.currency &&
            into.accountId !== out.accountId &&
            Math.abs(daysBetween(out.date, into.date)) <= MAX_DAYS,
        )
        .map((into) => ({
          outId: out.id,
          inId: into.id,
          gap: Math.abs(daysBetween(out.date, into.date)),
        })),
    )
    .sort((left, right) => left.gap - right.gap);
  const used = new Set<string>();
  return pairs.flatMap(({ outId, inId }) => {
    if (used.has(outId) || used.has(inId)) return [];
    used.add(outId);
    used.add(inId);
    return [{ outId, inId }];
  });
}
