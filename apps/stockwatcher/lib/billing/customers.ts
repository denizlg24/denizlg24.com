import "server-only";
import { store } from "@/lib/db";

/**
 * The Stripe customer behind each user. The portal resolves the customer only
 * from here, never from client input. `stockwatcher_stripe_customers` on
 * Postgres, `stripe_customers` on the SQLite preview store.
 */
export async function storedCustomerId(userId: string): Promise<string | null> {
  const s = await store();
  if (s.kind === "pg") {
    const [row] = await s.sql<{ customer_id: string }[]>`
      SELECT customer_id FROM stockwatcher_stripe_customers WHERE user_id = ${userId}`;
    return row?.customer_id ?? null;
  }
  const row = s.db
    .prepare("SELECT customer_id FROM stripe_customers WHERE user_id = ?")
    .get(userId);
  return row ? String(row.customer_id) : null;
}

/**
 * Records the user's customer once. When two requests race to create one, the
 * first write wins and the loser is told which id to use.
 */
export async function saveCustomerId(
  userId: string,
  customerId: string,
): Promise<string> {
  const s = await store();
  if (s.kind === "pg") {
    await s.sql`
      INSERT INTO stockwatcher_stripe_customers (user_id, customer_id, created_at)
      VALUES (${userId}, ${customerId}, ${new Date()})
      ON CONFLICT (user_id) DO NOTHING`;
  } else {
    s.db
      .prepare(
        "INSERT INTO stripe_customers (user_id, customer_id, created_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO NOTHING",
      )
      .run(userId, customerId, Date.now());
  }
  return (await storedCustomerId(userId)) ?? customerId;
}

/** The user who owns a customer id, for webhooks that only carry the customer. */
export async function userForCustomer(
  customerId: string,
): Promise<string | null> {
  const s = await store();
  if (s.kind === "pg") {
    const [row] = await s.sql<{ user_id: string }[]>`
      SELECT user_id FROM stockwatcher_stripe_customers WHERE customer_id = ${customerId}`;
    return row?.user_id ?? null;
  }
  const row = s.db
    .prepare("SELECT user_id FROM stripe_customers WHERE customer_id = ?")
    .get(customerId);
  return row ? String(row.user_id) : null;
}

/** Drops a mapping whose customer no longer exists in Stripe. */
export async function forgetCustomer(customerId: string) {
  const s = await store();
  if (s.kind === "pg") {
    await s.sql`
      DELETE FROM stockwatcher_stripe_customers WHERE customer_id = ${customerId}`;
    return;
  }
  s.db
    .prepare("DELETE FROM stripe_customers WHERE customer_id = ?")
    .run(customerId);
}
