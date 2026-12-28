import { eq } from "drizzle-orm";

import { db } from "@/db";
import { categories, type MemberRow, members } from "@/db/schema";

const STARTING_CATEGORIES: {
  name: string;
  hint: string;
  kind?: "income";
}[] = [
  { name: "Groceries", hint: "supermarkets, bakeries, butchers, food markets" },
  { name: "Eating out", hint: "restaurants, cafés, bars, food delivery" },
  {
    name: "Transport",
    hint: "fuel, parking, tolls, public transport, taxis, car repairs",
  },
  { name: "Home", hint: "rent, mortgage, furniture, repairs, cleaning" },
  {
    name: "Bills",
    hint: "electricity, gas, water, internet, phone, insurance, bank fees, taxes",
  },
  {
    name: "Health",
    hint: "pharmacies, doctors, dentists, opticians, gyms; never vets or pets",
  },
  { name: "Shopping", hint: "clothes, electronics, online shops, gifts" },
  {
    name: "Fun",
    hint: "cinema, streaming, music, games, hobbies, sports events",
  },
  { name: "Travel", hint: "flights, hotels, trains between cities, holidays" },
  { name: "Income", hint: "salary, allowance, money received", kind: "income" },
];

export async function findMember(subject: string): Promise<MemberRow | null> {
  const row = await db.query.members.findFirst({
    where: eq(members.subject, subject),
  });
  return row ?? null;
}

export async function createMember(input: {
  subject: string;
  name: string;
  timezone?: string;
}): Promise<MemberRow> {
  await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(members)
      .values(input)
      .onConflictDoNothing()
      .returning();
    if (!created) return;
    await tx.insert(categories).values(
      STARTING_CATEGORIES.map((category) => ({
        ...category,
        subject: input.subject,
        origin: "default" as const,
      })),
    );
  });
  const member = await findMember(input.subject);
  if (!member) throw new Error("member_missing");
  return member;
}
