import { and, eq, ne, sql } from "drizzle-orm";

import { db } from "@/db";
import { payments, recurring, shops } from "@/db/schema";
import { rereadAs, shopKey, shopName } from "@/lib/money/identity";

const stale = (key: string) => shopKey(key) !== key;

const rawText = and(
  eq(payments.renamed, false),
  sql`${payments.shop} = left(btrim(${payments.detail}), 60)`,
);

/**
 * Payments keep the key they were read with. When the rules for reading a name
 * improve, whatever hangs on the old key moves with it: a bill that was
 * confirmed or dismissed, and where the member said a shop belongs.
 */
export async function renameShops(subject: string): Promise<void> {
  const [paid, rules, places, unread] = await Promise.all([
    db
      .selectDistinct({ key: payments.shopKey })
      .from(payments)
      .where(eq(payments.subject, subject)),
    db
      .select({ key: recurring.shopKey })
      .from(recurring)
      .where(eq(recurring.subject, subject)),
    db.select({ key: shops.key }).from(shops).where(eq(shops.subject, subject)),
    // No name was found in these, so they show the bank's text.
    db
      .selectDistinct({ shop: payments.shop })
      .from(payments)
      .where(and(eq(payments.subject, subject), rawText)),
  ]);
  if (
    ![...paid, ...rules, ...places].some(({ key }) => key && stale(key)) &&
    !unread.some(({ shop }) => shopName(shop) !== shop)
  ) {
    return;
  }

  // Read again under a lock: a sync or the member may be changing them.
  await db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: payments.id,
        key: payments.shopKey,
        shop: payments.shop,
        detail: payments.detail,
        renamed: payments.renamed,
      })
      .from(payments)
      .where(eq(payments.subject, subject))
      .orderBy(payments.date, payments.id)
      .for("update");
    /** One old key can turn out to be several shops; the latest is last. */
    const moved = new Map<string, Set<string>>();
    for (const row of rows) {
      const read = shopKey(row.detail);
      // The bank may have named the party apart from the text.
      const fromDetail = rereadAs(row.key, read);
      const key = !stale(row.key)
        ? row.key
        : fromDetail
          ? read
          : shopKey(row.key);
      const raw = row.shop === row.detail.trim().slice(0, 60);
      const shop =
        row.renamed || (key === row.key && !raw)
          ? row.shop
          : shopName(fromDetail ? row.detail : row.shop);
      if (key !== row.key) {
        const keys = moved.get(row.key) ?? new Set();
        keys.delete(key);
        moved.set(row.key, keys.add(key));
      }
      if (key === row.key && shop === row.shop) continue;
      await tx
        .update(payments)
        .set({ shopKey: key, shop })
        .where(eq(payments.id, row.id));
    }
    const newKeys = (key: string) => [...(moved.get(key) ?? [shopKey(key)])];

    const held = await tx
      .select({ id: recurring.id, key: recurring.shopKey })
      .from(recurring)
      .where(eq(recurring.subject, subject))
      .for("update");
    for (const { id, key } of held) {
      if (!key || !stale(key)) continue;
      await tx
        .update(recurring)
        .set({ shopKey: newKeys(key).at(-1) })
        .where(eq(recurring.id, id));
    }

    const known = await tx
      .select()
      .from(shops)
      .where(eq(shops.subject, subject))
      .for("update");
    for (const place of known) {
      if (!stale(place.key)) continue;
      const { name, categoryId, source, confidence, unsure, updatedAt } = place;
      for (const key of newKeys(place.key)) {
        const copy = tx.insert(shops).values({ ...place, key });
        // Two old names can become one; what a person said wins.
        await (source === "user"
          ? copy.onConflictDoUpdate({
              target: [shops.subject, shops.key],
              set: { name, categoryId, source, confidence, unsure, updatedAt },
              setWhere: ne(shops.source, "user"),
            })
          : copy.onConflictDoNothing());
      }
      await tx
        .delete(shops)
        .where(and(eq(shops.subject, subject), eq(shops.key, place.key)));
    }
  });
}
