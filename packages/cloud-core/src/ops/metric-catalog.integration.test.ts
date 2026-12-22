import { afterAll, describe, expect, it } from "bun:test";
import {
  type MetricCatalogEntry,
  metricCatalogEntrySchema,
} from "@repo/schemas/cloud";
import { like } from "drizzle-orm";

import { createDb } from "../db";
import { metricsSamples } from "../db/schema";
import { metricCatalog } from "./metric-catalog";

const RUN_INFRA = process.env.RUN_CLOUD_INFRA_TESTS === "1";
const describeInfra = RUN_INFRA ? describe : describe.skip;
const DATABASE_URL =
  process.env.CLOUD_TEST_DATABASE_URL ??
  "postgresql://denizcloud:devpassword@localhost:5433/denizcloud";

const MINUTE = 60_000;
const token = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
/** Every kind this file writes starts with this, so cleanup is one LIKE. */
const root = `mct${token}`;

function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * MINUTE);
}

function byName(
  entries: MetricCatalogEntry[],
  name: string,
): MetricCatalogEntry[] {
  return entries.filter((entry) => entry.name === name);
}

describeInfra("metricCatalog", () => {
  const db = createDb(DATABASE_URL, { max: 1 });

  afterAll(async () => {
    await db
      .delete(metricsSamples)
      .where(like(metricsSamples.kind, `${root}%`));
    await db
      .delete(metricsSamples)
      .where(like(metricsSamples.key, `%${token}%`));
    await db.$client.end();
  });

  it("names each series <kind>:<key>", async () => {
    const kind = `${root}_names`;
    await db
      .insert(metricsSamples)
      .values([
        { ts: minutesAgo(5), kind, key: "cpu.usage_percent", value: 1 },
      ]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: kind,
    });

    expect(entries.map((entry) => entry.name)).toEqual([
      `${kind}:cpu.usage_percent`,
    ]);
  });

  it("returns entries that satisfy the wire schema", async () => {
    const kind = `${root}_shape`;
    await db
      .insert(metricsSamples)
      .values([{ ts: minutesAgo(3), kind, key: "load.per_core", value: 0.75 }]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: kind,
    });

    expect(entries).toHaveLength(1);
    for (const entry of entries) {
      expect(metricCatalogEntrySchema.safeParse(entry).success).toBe(true);
    }
  });

  it("includes a series sampled inside the window and omits one sampled only before it", async () => {
    const kind = `${root}_window`;
    await db.insert(metricsSamples).values([
      { ts: minutesAgo(50), kind, key: "recent.value", value: 1 },
      { ts: minutesAgo(70), kind, key: "stale.value", value: 2 },
      { ts: minutesAgo(600), kind, key: "ancient.value", value: 3 },
    ]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: kind,
    });

    expect(entries.map((entry) => entry.name).sort()).toEqual([
      `${kind}:recent.value`,
    ]);
  });

  it("widens the window with sinceHours", async () => {
    const kind = `${root}_wide`;
    await db.insert(metricsSamples).values([
      { ts: minutesAgo(50), kind, key: "recent.value", value: 1 },
      { ts: minutesAgo(150), kind, key: "older.value", value: 2 },
      { ts: minutesAgo(300), kind, key: "outside.value", value: 3 },
    ]);

    const entries = await metricCatalog(db, {
      sinceHours: 3,
      kindPrefix: kind,
    });

    expect(entries.map((entry) => entry.name).sort()).toEqual([
      `${kind}:older.value`,
      `${kind}:recent.value`,
    ]);
  });

  it("returns nothing when no series has a sample in the window", async () => {
    const kind = `${root}_empty`;
    await db
      .insert(metricsSamples)
      .values([{ ts: minutesAgo(180), kind, key: "old.value", value: 1 }]);

    expect(
      await metricCatalog(db, { sinceHours: 1, kindPrefix: kind }),
    ).toEqual([]);
  });

  it("lists a series once however many samples it has", async () => {
    const kind = `${root}_distinct`;
    await db.insert(metricsSamples).values([
      { ts: minutesAgo(30), kind, key: "a.value", value: 1 },
      { ts: minutesAgo(20), kind, key: "a.value", value: 2 },
      { ts: minutesAgo(10), kind, key: "a.value", value: 3 },
      { ts: minutesAgo(10), kind, key: "b.value", value: 4 },
    ]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: kind,
    });

    expect(entries.map((entry) => entry.name).sort()).toEqual([
      `${kind}:a.value`,
      `${kind}:b.value`,
    ]);
  });

  it("lists a series once when it has both raw and rolled-up rows", async () => {
    const kind = `${root}_rollup`;
    await db.insert(metricsSamples).values([
      {
        ts: minutesAgo(40),
        kind,
        key: "mixed.value",
        value: 5,
        intervalSeconds: 300,
      },
      { ts: minutesAgo(5), kind, key: "mixed.value", value: 6 },
    ]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: kind,
    });

    expect(byName(entries, `${kind}:mixed.value`)).toHaveLength(1);
  });

  it("reports the most recent sample's value and time", async () => {
    const kind = `${root}_last`;
    const newest = minutesAgo(2);
    // Inserted out of order so insertion order cannot stand in for time order.
    await db.insert(metricsSamples).values([
      { ts: minutesAgo(15), kind, key: "temp.value", value: 11 },
      { ts: newest, kind, key: "temp.value", value: 33 },
      { ts: minutesAgo(45), kind, key: "temp.value", value: 99 },
    ]);

    const [entry] = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: kind,
    });

    expect(entry?.lastValue).toBe(33);
    expect(entry?.lastSeenAt).not.toBeNull();
    expect(new Date(entry?.lastSeenAt ?? 0).getTime()).toBe(newest.getTime());
  });

  it("keeps only kinds that start with kindPrefix", async () => {
    const family = `${root}_fam`;
    await db.insert(metricsSamples).values([
      { ts: minutesAgo(5), kind: family, key: "x.value", value: 1 },
      { ts: minutesAgo(5), kind: `${family}-sub`, key: "y.value", value: 2 },
      { ts: minutesAgo(5), kind: `z${family}`, key: "z.value", value: 3 },
      {
        ts: minutesAgo(5),
        kind: `${root}_other`,
        key: `${family}.v`,
        value: 4,
      },
    ]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: family,
    });

    expect(entries.map((entry) => entry.name).sort()).toEqual([
      `${family}-sub:y.value`,
      `${family}:x.value`,
    ]);
  });

  it("treats an underscore in kindPrefix literally, not as a wildcard", async () => {
    const base = `${root}us`;
    await db.insert(metricsSamples).values([
      { ts: minutesAgo(5), kind: `${base}_a`, key: "v.value", value: 1 },
      { ts: minutesAgo(5), kind: `${base}xa`, key: "v.value", value: 2 },
    ]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: `${base}_`,
    });

    expect(entries.map((entry) => entry.name)).toEqual([`${base}_a:v.value`]);
  });

  it("treats a percent sign in kindPrefix literally, not as a wildcard", async () => {
    const base = `${root}pc`;
    await db
      .insert(metricsSamples)
      .values([
        { ts: minutesAgo(5), kind: `${base}abc`, key: "v.value", value: 1 },
      ]);

    expect(
      await metricCatalog(db, { sinceHours: 1, kindPrefix: `${base}%` }),
    ).toEqual([]);
  });

  it("returns every kind when kindPrefix is omitted", async () => {
    const first = `${root}_all1`;
    const second = `${root}_all2`;
    await db.insert(metricsSamples).values([
      { ts: minutesAgo(5), kind: first, key: "v.value", value: 1 },
      { ts: minutesAgo(5), kind: second, key: "v.value", value: 2 },
    ]);

    const names = (await metricCatalog(db, { sinceHours: 1 })).map(
      (entry) => entry.name,
    );

    expect(names).toContain(`${first}:v.value`);
    expect(names).toContain(`${second}:v.value`);
  });

  it("labels, groups and unit-tags a disk series", async () => {
    const device = `cat${token}`;
    const key = `/dev/${device}.usage_percent`;
    await db
      .insert(metricsSamples)
      .values([{ ts: minutesAgo(5), kind: "disk", key, value: 42 }]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: "disk",
    });
    const [entry] = byName(entries, `disk:${key}`);

    expect(entry).toEqual({
      name: `disk:${key}`,
      label: `${device} usage`,
      group: "disks",
      unit: "percent",
      lastValue: 42,
      lastSeenAt: entry?.lastSeenAt ?? null,
    });
  });

  it("resolves a container id to the container's name", async () => {
    const id = `${token}${"ab".repeat(26)}`;
    const key = `${id}.cpu_percent`;
    await db
      .insert(metricsSamples)
      .values([{ ts: minutesAgo(5), kind: "container", key, value: 7 }]);

    const entries = await metricCatalog(db, {
      sinceHours: 1,
      kindPrefix: "container",
      containerNames: new Map([[id, "api"]]),
    });
    const [entry] = byName(entries, `container:${key}`);

    expect(entry?.label).toBe("api cpu");
    expect(entry?.group).toBe("containers");
    expect(entry?.unit).toBe("percent");
  });
});
