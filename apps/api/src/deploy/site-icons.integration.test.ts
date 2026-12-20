import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createDb } from "@repo/cloud-core";
import {
  deployments,
  deploySiteIcons,
  deployTargets,
  projects,
  users,
} from "@repo/cloud-core/db/schema";
import {
  type FetchedSiteIcon,
  findSiteIconByTarget,
  type StoredSiteIcon,
} from "@repo/cloud-core/platform";
import { sql } from "drizzle-orm";

import { SiteIcons } from "./site-icons";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the project, deploy and icon tables are truncated before every test. The
 * page is never read: `fetchIcon` is a controllable fake.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const PROJECT = "5c1c0000-0000-4000-8000-000000000001";
const OWNER = "5c1c0000-0000-4000-8000-0000000000ff";
const TARGET_A = "5c1c0000-0002-4000-8000-000000000001";
const TARGET_B = "5c1c0000-0002-4000-8000-000000000002";
const DEPLOYMENT_A = "5c1c0000-0005-4000-8000-000000000001";
const DEPLOYMENT_B = "5c1c0000-0005-4000-8000-000000000002";

function png(tag: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag]);
}

function icon(tag: number): FetchedSiteIcon {
  return {
    contentType: "image/png",
    bytes: png(tag),
    sourceUrl: `https://example.com/icon-${tag}.png`,
  };
}

interface PendingFetch {
  hostname: string;
  resolve: (value: FetchedSiteIcon | null) => void;
  reject: (error: Error) => void;
}

/** Every call parks until the test settles it, so the test decides the order of completion. */
class GatedFetch {
  readonly calls: PendingFetch[] = [];

  readonly fetchIcon = (hostname: string): Promise<FetchedSiteIcon | null> =>
    new Promise<FetchedSiteIcon | null>((resolve, reject) => {
      this.calls.push({ hostname, resolve, reject });
    });

  call(index: number): PendingFetch {
    const pending = this.calls[index];
    if (pending === undefined) throw new Error(`no fetch call #${index}`);
    return pending;
  }
}

async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}

type Settled =
  | { state: "pending" }
  | { state: "fulfilled"; value: StoredSiteIcon | null }
  | { state: "rejected"; error: unknown };

function bytesOf(stored: StoredSiteIcon | null): Uint8Array | null {
  return stored === null ? null : new Uint8Array(stored.bytes);
}

function track(promise: Promise<StoredSiteIcon | null>): () => Settled {
  let settled: Settled = { state: "pending" };
  promise.then(
    (value) => {
      settled = { state: "fulfilled", value };
    },
    (error: unknown) => {
      settled = { state: "rejected", error };
    },
  );
  return () => settled;
}

describeDb("SiteIcons.refresh", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 4,
  });
  let gate: GatedFetch;
  let icons: SiteIcons;

  async function target(
    id: string,
    deploymentId: string,
    name: string,
  ): Promise<void> {
    await db.insert(deployTargets).values({
      id,
      projectId: PROJECT,
      name,
      repoOwner: "denizlg24",
      repoName: name,
    });
    const ready = new Date("2026-12-01T00:01:00.000Z");
    await db.insert(deployments).values({
      id: deploymentId,
      targetId: id,
      kind: "production",
      status: "ready",
      gitRef: "main",
      gitSha: "a".repeat(40),
      hostname: `${name}.forge.example.com`,
      memoryReservationMb: 256,
      memoryCeilingMb: 512,
      triggeredBy: "git",
      prNumber: null,
      createdAt: new Date(ready.getTime() - 60_000),
      readyAt: ready,
    });
  }

  async function storedBytes(targetId: string): Promise<Uint8Array | null> {
    return bytesOf(await findSiteIconByTarget(db, targetId));
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
  });

  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE TABLE ${deploySiteIcons}, ${deployments}, ${deployTargets}, ${projects}, ${users} CASCADE`,
    );
    await db.insert(users).values({
      id: OWNER,
      email: "owner@example.com",
      passwordHash: "not-a-real-hash",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      username: "owner",
    });
    await db.insert(projects).values({
      id: PROJECT,
      name: "Icons",
      slug: "icons",
      ownerId: OWNER,
    });
    await target(TARGET_A, DEPLOYMENT_A, "icons-a");
    await target(TARGET_B, DEPLOYMENT_B, "icons-b");
    gate = new GatedFetch();
    icons = new SiteIcons({
      db,
      fetchIcon: gate.fetchIcon,
      log: () => {},
      retryDelayMs: 10,
    });
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  test("a second refresh of the same site does not fetch while the first is running", async () => {
    const first = icons.refresh(TARGET_A);
    const second = icons.refresh(TARGET_A);
    await waitUntil(() => gate.calls.length >= 1, "the first fetch");
    await Bun.sleep(100);
    expect(gate.calls).toHaveLength(1);

    gate.call(0).resolve(icon(1));
    await first;
    await waitUntil(() => gate.calls.length >= 2, "the second fetch");
    gate.call(1).resolve(icon(2));
    await second;
  });

  test("the later of two overlapping refreshes of one site is the one stored", async () => {
    const first = icons.refresh(TARGET_A);
    const second = icons.refresh(TARGET_A);
    await waitUntil(() => gate.calls.length >= 1, "the first fetch");
    gate.call(0).resolve(icon(1));
    await waitUntil(() => gate.calls.length >= 2, "the second fetch");
    gate.call(1).resolve(icon(2));

    const [firstStored, secondStored] = await Promise.all([first, second]);
    expect(bytesOf(firstStored)).toEqual(png(1));
    expect(bytesOf(secondStored)).toEqual(png(2));
    expect(await storedBytes(TARGET_A)).toEqual(png(2));
  });

  test("the first refresh of a site settles before the second one fetches", async () => {
    const first = track(icons.refresh(TARGET_A));
    const second = icons.refresh(TARGET_A);
    await waitUntil(() => gate.calls.length >= 1, "the first fetch");
    gate.call(0).resolve(icon(1));
    await waitUntil(() => gate.calls.length >= 2, "the second fetch");
    expect(first().state).toBe("fulfilled");
    gate.call(1).resolve(icon(2));
    await second;
  });

  test("refreshes of different sites fetch at the same time", async () => {
    const a = icons.refresh(TARGET_A);
    const b = icons.refresh(TARGET_B);
    await waitUntil(
      () => gate.calls.length >= 2,
      "both sites to fetch before either finishes",
    );
    expect(new Set(gate.calls.map((call) => call.hostname)).size).toBe(2);

    gate.call(1).resolve(icon(20));
    gate.call(0).resolve(icon(10));
    await Promise.all([a, b]);
    const stored = [await storedBytes(TARGET_A), await storedBytes(TARGET_B)];
    expect(stored).toContainEqual(png(10));
    expect(stored).toContainEqual(png(20));
  });

  test("a refresh of one site is not held up by a hung refresh of another", async () => {
    icons.refresh(TARGET_A).catch(() => {});
    await waitUntil(() => gate.calls.length >= 1, "the hung fetch");
    const b = icons.refresh(TARGET_B);
    await waitUntil(() => gate.calls.length >= 2, "the other site's fetch");
    gate.call(1).resolve(icon(7));
    expect(bytesOf(await b)).toEqual(png(7));
    expect(await storedBytes(TARGET_B)).toEqual(png(7));
    gate.call(0).resolve(null);
  });

  test("a failed refresh does not block the next one for that site", async () => {
    const failed = track(icons.refresh(TARGET_A));
    await waitUntil(() => gate.calls.length >= 1, "the failing fetch");
    gate.call(0).reject(new Error("page unreachable"));
    await waitUntil(() => failed().state !== "pending", "the failure");

    const next = icons.refresh(TARGET_A);
    await waitUntil(() => gate.calls.length >= 2, "the next fetch");
    gate.call(1).resolve(icon(3));
    expect(bytesOf(await next)).toEqual(png(3));
    expect(await storedBytes(TARGET_A)).toEqual(png(3));
  });

  test("a refresh queued behind one that fails still runs and stores", async () => {
    const failed = icons.refresh(TARGET_A);
    failed.catch(() => {});
    const queued = icons.refresh(TARGET_A);
    await waitUntil(() => gate.calls.length >= 1, "the failing fetch");
    gate.call(0).reject(new Error("page unreachable"));

    await waitUntil(() => gate.calls.length >= 2, "the queued fetch");
    gate.call(1).resolve(icon(4));
    expect(bytesOf(await queued)).toEqual(png(4));
    expect(await storedBytes(TARGET_A)).toEqual(png(4));
  });
});
