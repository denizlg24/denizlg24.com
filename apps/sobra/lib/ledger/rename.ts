import { and, eq, inArray, ne } from "drizzle-orm";

import { db } from "@/db";
import { payments, recurring, shops } from "@/db/schema";
import { shopKey, shopName } from "@/lib/money/identity";

const stale = (key: string) => shopKey(key) !== key;

/**
 * Payments keep the key they were read with. When the rules for reading a name
 * improve, whatever hangs on the old key moves with it: a bill that was
 * confirmed or dismissed, and where the member said a shop belongs.
 */
export async function renameShops(subject: string): Promise<void> {
  const [paid, rules, places] = await Promise.all([
    db
      .selectDistinct({ key: payments.shopKey })
      .from(payments)
      .where(eq(payments.subject, subject)),
    db
      .select({ id: recurring.id, key: recurring.shopKey })
      .from(recurring)
      .where(eq(recurring.subject, subject)),
    db.select().from(shops).where(eq(shops.subject, subject)),
  ]);
  const oldKeys = paid.map((row) => row.key).filter(stale);
  const oldRules = rules.flatMap(({ id, key }) =>
    key && stale(key) ? [{ id, key }] : [],
  );
  const oldPlaces = places.filter((place) => stale(place.key));
  if (oldKeys.length + oldRules.length + oldPlaces.length === 0) return;

  await db.transaction(async (tx) => {
    const renamed = new Map<string, string>();
    const rows =
      oldKeys.length === 0
        ? []
        : await tx
            .select({
              id: payments.id,
              key: payments.shopKey,
              shop: payments.shop,
              detail: payments.detail,
              renamed: payments.renamed,
            })
            .from(payments)
            .where(
              and(
                eq(payments.subject, subject),
                inArray(payments.shopKey, oldKeys),
              ),
            );
    for (const row of rows) {
      const bare = shopKey(row.key);
      const read = shopKey(row.detail);
      // The bank may have named the party apart from the text.
      const fromDetail = read.split(" ")[0] === bare.split(" ")[0];
      const key = fromDetail ? read : bare;
      renamed.set(row.key, key);
      await tx
        .update(payments)
        .set({
          shopKey: key,
          ...(row.renamed
            ? {}
            : { shop: shopName(fromDetail ? row.detail : row.shop) }),
        })
        .where(eq(payments.id, row.id));
    }
    const newKey = (key: string) => renamed.get(key) ?? shopKey(key);

    for (const rule of oldRules) {
      await tx
        .update(recurring)
        .set({ shopKey: newKey(rule.key) })
        .where(eq(recurring.id, rule.id));
    }
    for (const place of oldPlaces) {
      const moved = tx
        .insert(shops)
        .values({ ...place, key: newKey(place.key) });
      const { name, categoryId, source, confidence, unsure, updatedAt } = place;
      // Two old names can become one; what a person said wins.
      await (place.source === "user"
        ? moved.onConflictDoUpdate({
            target: [shops.subject, shops.key],
            set: { name, categoryId, source, confidence, unsure, updatedAt },
            setWhere: ne(shops.source, "user"),
          })
        : moved.onConflictDoNothing());
      await tx
        .delete(shops)
        .where(and(eq(shops.subject, subject), eq(shops.key, place.key)));
    }
  });
}
