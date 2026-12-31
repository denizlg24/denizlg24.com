import { currentUser, json } from "@/lib/auth";
import {
  balance,
  billingEnabled,
  ledger,
  usageByDay,
} from "@/lib/billing/credits";
import { creditPacks, stripeReady } from "@/lib/billing/stripe";

export async function GET() {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to view credits." }, 401);
  if (!billingEnabled() || user.demo) return json({ enabled: false });
  try {
    // The first balance read can post a monthly grant. Let it commit before reading the ledger.
    const current = await balance(user.id);
    const [entries, days, packs] = await Promise.all([
      ledger(user.id, 100),
      usageByDay(user.id, 30),
      stripeReady()
        ? creditPacks().catch((error: unknown) => {
            console.warn("Stripe prices unavailable", {
              name: error instanceof Error ? error.name : "UnknownError",
            });
            return [];
          })
        : Promise.resolve([]),
    ]);
    return json({
      enabled: true,
      purchasable: stripeReady(),
      balance: current,
      ledger: entries,
      days,
      packs,
    });
  } catch {
    return json({ error: "Credits could not be loaded." }, 502);
  }
}
