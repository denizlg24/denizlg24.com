const DAY_MS = 86_400_000;

/** Secrets expiring within this many days need attention, as on the overview. */
export const EXPIRY_WINDOW_DAYS = 14;

export type ExpiryState = "never" | "later" | "expiring" | "expired";

export function expiryState(
  expiresAt: string | null,
  now: number,
  windowDays = EXPIRY_WINDOW_DAYS,
): ExpiryState {
  if (expiresAt === null) return "never";
  const at = Date.parse(expiresAt);
  if (Number.isNaN(at)) return "never";
  if (at <= now) return "expired";
  return at - now <= windowDays * DAY_MS ? "expiring" : "later";
}

/** Seconds left of a reveal that started at `revealedAt`, never negative. */
export function revealRemaining(
  revealedAt: number,
  now: number,
  durationMs: number,
): number {
  return Math.max(0, Math.ceil((revealedAt + durationMs - now) / 1000));
}

/**
 * `yyyy-MM-dd` from a date picker to an ISO instant at local midnight, and
 * back; null for empty or malformed input.
 */
export function dateToInstant(day: string | undefined): string | null {
  if (!day) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function instantToDate(instant: string | null): string | undefined {
  if (instant === null) return undefined;
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return undefined;
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
