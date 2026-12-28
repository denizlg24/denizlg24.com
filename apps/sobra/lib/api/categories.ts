import type { SobraCategory } from "@repo/schemas/sobra";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  budgetCategories,
  categories,
  payments,
  recurring,
  shops,
} from "@/db/schema";
import { reopen } from "@/lib/ledger/categorise";
import { Refusal } from "@/lib/session";
import { ownCategory } from "./payments";

export async function listCategories(
  subject: string,
): Promise<SobraCategory[]> {
  return db
    .select({
      id: categories.id,
      name: categories.name,
      kind: categories.kind,
      origin: categories.origin,
      budgetId: budgetCategories.budgetId,
      payments: sql<number>`(select count(*)::int from ${payments} where ${payments.categoryId} = ${categories.id} and ${payments.state} <> 'void')`,
    })
    .from(categories)
    .leftJoin(budgetCategories, eq(budgetCategories.categoryId, categories.id))
    .where(eq(categories.subject, subject))
    .orderBy(sql`lower(${categories.name})`);
}

async function refuseTaken(subject: string, name: string, except?: string) {
  const taken = await db.query.categories.findFirst({
    where: and(
      eq(categories.subject, subject),
      sql`lower(${categories.name}) = lower(${name})`,
    ),
  });
  if (taken && taken.id !== except) throw new Refusal(409, "name_taken");
}

export async function addCategory(subject: string, name: string) {
  await refuseTaken(subject, name);
  const [row] = await db
    .insert(categories)
    .values({ subject, name })
    .returning({ id: categories.id });
  return { id: row?.id };
}

async function theCategory(subject: string, id: string) {
  const row = await db.query.categories.findFirst({
    where: and(eq(categories.id, id), eq(categories.subject, subject)),
  });
  if (!row) throw new Refusal(404, "not_found");
  return row;
}

export async function renameCategory(
  subject: string,
  id: string,
  name: string,
) {
  await theCategory(subject, id);
  await refuseTaken(subject, name, id);
  await db.update(categories).set({ name }).where(eq(categories.id, id));
}

/** Its payments move to another category, or are placed again from scratch. */
export async function removeCategory(
  subject: string,
  id: string,
  moveTo: string | null,
) {
  const own = await theCategory(subject, id);
  if (own.kind === "income") throw new Refusal(409, "income_is_needed");
  if (moveTo) {
    if (moveTo === id) throw new Refusal(400, "same_category");
    await ownCategory(subject, moveTo);
    await db.transaction(async (tx) => {
      for (const table of [payments, shops, recurring]) {
        await tx
          .update(table)
          .set({ categoryId: moveTo })
          .where(eq(table.categoryId, id));
      }
      await tx.delete(categories).where(eq(categories.id, id));
    });
    return;
  }
  await reopen(subject, id);
  await db.delete(categories).where(eq(categories.id, id));
}
