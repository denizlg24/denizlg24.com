import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { traces, usageCounters } from "@repo/llm-core/schema";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import {
  createDatabase,
  databaseUrl,
  finalTrace,
  seedKey,
  seedModel,
  seedPrompt,
  seedUsage,
  type TestDatabase,
  tracesOf,
  usageOf,
  windowStart,
} from "./database";

const suite = databaseUrl ? describe : describe.skip;

describe("usage windows", () => {
  const at = new Date("2026-12-31T23:59:42.500Z");
  test("start on UTC boundaries", () => {
    expect(windowStart("minute", at).toISOString()).toBe(
      "2026-12-31T23:59:00.000Z",
    );
    expect(windowStart("day", at).toISOString()).toBe(
      "2026-12-31T00:00:00.000Z",
    );
    expect(windowStart("month", at).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });
  test("roll over the year", () => {
    for (const window of ["minute", "day", "month"] as const) {
      expect(windowStart(window, at, 1).toISOString()).toBe(
        "2027-01-01T00:00:00.000Z",
      );
    }
  });
});

suite("test database", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createDatabase();
    await migrate(db.orm, {
      migrationsFolder: join(
        import.meta.dir,
        "../../../../packages/llm-core/drizzle",
      ),
    });
  });
  afterAll(() => db?.drop());

  test("holds seeded keys, models, prompts and usage", async () => {
    const key = await seedKey(db, { requestsPerMinute: 3 });
    const model = await seedModel(db, { upstreamUrl: "http://localhost:1" });
    await seedPrompt(
      db,
      [{ messages: [{ role: "system", content: "Be brief" }], params: {} }],
      1,
    );
    await seedUsage(db, key.id, "minute", { requests: 2, tokens: 5 });
    expect(await usageOf(db, key.id, "minute")).toEqual({
      requests: 4,
      tokens: 10,
    });
    expect((await db.orm.select().from(usageCounters)).length).toBe(2);

    await db.orm.insert(traces).values({
      id: "tr_000000000000000000000001",
      keyId: key.id,
      keyName: key.name,
      modelId: model.id,
      endpoint: "messages",
      status: "ok",
      startedAt: new Date(),
    });
    expect((await finalTrace(db, "tr_000000000000000000000001")).keyId).toBe(
      key.id,
    );
    expect((await tracesOf(db, key.id)).length).toBe(1);
  });
});
