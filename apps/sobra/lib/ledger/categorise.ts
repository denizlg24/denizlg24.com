import {
  and,
  desc,
  eq,
  gt,
  gte,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/db";
import { categories, payments, shops } from "@/db/schema";
import { gatewayModels } from "@/lib/ai/models";
import { type AskedShop, type Models, placeShops } from "@/lib/ai/place";
import { addDays } from "@/lib/money/dates";
import { money } from "@/lib/money/format";

const ASK_AT_ONCE = 12;
const ASK_IN_ALL = 120;
/** Old payments nobody placed stay uncategorised rather than fill the list. */
const CHECK_DAYS = 45;

const open = (subject: string) =>
  and(
    eq(payments.subject, subject),
    isNull(payments.categoryId),
    or(isNull(payments.categorySource), ne(payments.categorySource, "user")),
    isNull(payments.transferId),
    eq(payments.excluded, false),
    ne(payments.state, "void"),
  );

/** Shops already known decide first: what the member said, then what was learned. */
async function applyShops(subject: string, today: string) {
  await db
    .update(payments)
    .set({
      categoryId: shops.categoryId,
      categorySource: "shop",
      toCheck: sql`${shops.unsure} and ${payments.date} >= ${addDays(today, -CHECK_DAYS)}`,
    })
    .from(shops)
    .where(
      and(
        open(subject),
        eq(shops.subject, payments.subject),
        eq(shops.key, payments.shopKey),
        or(sql`${shops.categoryId} is not null`, eq(shops.unsure, true)),
      ),
    );
}

/** Money in from somewhere never paid is income; from a shop, a refund. */
async function applyIncome(subject: string) {
  const income = await db.query.categories.findFirst({
    where: and(eq(categories.subject, subject), eq(categories.kind, "income")),
  });
  if (!income) return;
  const spentAt = alias(payments, "spent_at");
  await db
    .update(payments)
    .set({ categoryId: income.id, categorySource: "shop", toCheck: false })
    .where(
      and(
        open(subject),
        gt(payments.amountMinor, 0),
        notExists(
          db
            .select({ one: sql`1` })
            .from(spentAt)
            .where(
              and(
                eq(spentAt.subject, payments.subject),
                eq(spentAt.shopKey, payments.shopKey),
                lt(spentAt.amountMinor, 0),
              ),
            ),
        ),
      ),
    );
}

const withoutNumbers = (text: string) =>
  text
    .replace(/\S*\d{3,}\S*/g, " ")
    // An IBAN is often printed in groups, the last of them short.
    .replace(/\b[A-Z]{2}\d{2}\b|\b\d+\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

/** What may leave here about a payment: no account number, no reference. */
export function askable(payment: { shop: string; detail: string }) {
  const detail = withoutNumbers(payment.detail);
  const shop = withoutNumbers(payment.shop);
  if (!/\p{L}{2}/u.test(shop || detail)) return null;
  return shop && detail && detail.toLowerCase() !== shop.toLowerCase()
    ? `${shop}: ${detail}`
    : shop || detail;
}

async function unknownShops(subject: string): Promise<AskedShop[]> {
  const rows = await db
    .selectDistinctOn([payments.shopKey], {
      key: payments.shopKey,
      shop: payments.shop,
      detail: payments.detail,
      amountMinor: payments.amountMinor,
      currency: payments.currency,
      date: payments.date,
    })
    .from(payments)
    .where(
      and(
        open(subject),
        isNull(payments.categorySource),
        lt(payments.amountMinor, 0),
      ),
    )
    .orderBy(payments.shopKey, desc(payments.date));
  return rows
    .toSorted((left, right) => right.date.localeCompare(left.date))
    .slice(0, ASK_IN_ALL)
    .flatMap((row) => {
      const text = askable(row);
      if (!text) return [];
      return [
        {
          key: row.key,
          text,
          amount: money(Math.abs(row.amountMinor), row.currency),
        },
      ];
    });
}

async function saveCategory(subject: string, name: string, hint: string) {
  await db
    .insert(categories)
    .values({ subject, name, hint, origin: "ai" })
    .onConflictDoNothing();
  const row = await db.query.categories.findFirst({
    where: and(
      eq(categories.subject, subject),
      sql`lower(${categories.name}) = lower(${name})`,
    ),
  });
  return row?.id ?? null;
}

export async function categorise(
  subject: string,
  today: string,
  models: Models | null = gatewayModels(),
) {
  await applyShops(subject, today);
  await applyIncome(subject);
  if (models) {
    const unknown = await unknownShops(subject);
    for (let index = 0; index < unknown.length; index += ASK_AT_ONCE) {
      // Read again each round: a category made for one batch serves the next.
      const known = await db
        .select({
          id: categories.id,
          name: categories.name,
          hint: categories.hint,
        })
        .from(categories)
        .where(
          and(eq(categories.subject, subject), eq(categories.kind, "spending")),
        );
      const placements = await placeShops({
        shops: unknown.slice(index, index + ASK_AT_ONCE),
        categories: known,
        models,
      });
      const names = new Map(
        unknown.map((shop) => [shop.key, shop.text.split(":")[0] ?? shop.text]),
      );
      for (const place of placements) {
        const categoryId =
          place.kind === "new"
            ? await saveCategory(subject, place.name, place.hint)
            : place.categoryId;
        await db
          .insert(shops)
          .values({
            subject,
            key: place.key,
            name: names.get(place.key) ?? place.key,
            categoryId,
            source: "ai",
            confidence: place.kind === "known" ? place.confidence : null,
            unsure: place.kind === "unsure",
          })
          .onConflictDoNothing();
      }
    }
    await applyShops(subject, today);
  }
  // Whatever is still open waits for the member, and is asked again next time.
  await db
    .update(payments)
    .set({ toCheck: true })
    .where(and(open(subject), gte(payments.date, addDays(today, -CHECK_DAYS))));
}

/** A category that went away leaves its payments to be placed again. */
export async function reopen(subject: string, categoryId: string) {
  await db
    .delete(shops)
    .where(and(eq(shops.subject, subject), eq(shops.categoryId, categoryId)));
  await db
    .update(payments)
    .set({ categorySource: null })
    .where(
      and(eq(payments.subject, subject), eq(payments.categoryId, categoryId)),
    );
}
