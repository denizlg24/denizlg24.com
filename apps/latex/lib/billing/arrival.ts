/** Stripe's side of a checkout that has been left. */
export interface CheckoutState {
  credits: number;
  expired: boolean;
  /** Finished, with a way to pay that takes days to clear. */
  settling: boolean;
}

export interface CheckoutRead {
  /** Null when Stripe could not be asked. */
  checkout: CheckoutState | null;
  /** Whether the credits are on the account: only the webhook puts them there. */
  booked: boolean;
}

export type Arrival = "added" | "settling" | "expired" | "late";

/** What one look says for certain, or null to look again. */
export function arrivalIn({ checkout, booked }: CheckoutRead): Arrival | null {
  if (booked) return "added";
  if (checkout?.expired) return "expired";
  return checkout?.settling ? "settling" : null;
}

/** Looks until it is certain, for about a minute. */
export async function awaitArrival(
  read: () => Promise<CheckoutRead>,
  wait: (ms: number) => Promise<void>,
  tries = 25,
): Promise<Arrival> {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (attempt) await wait(attempt < 5 ? 1_500 : 3_000);
    const found = await read().then(arrivalIn, () => null);
    if (found) return found;
  }
  return "late";
}

export const ARRIVALS: Record<Arrival, string> = {
  added: "Your credits are here.",
  settling:
    "Your payment is on its way. The credits arrive when it clears, which can take a few days.",
  expired: "That checkout expired. Nothing was charged.",
  late: "Stripe has not confirmed the payment yet. If it went through, your credits will be here in a few minutes.",
};
