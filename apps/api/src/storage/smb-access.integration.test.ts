import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";

import { authUser, users } from "@repo/cloud-core";
import { smbCredentials } from "@repo/cloud-core/db/schema";
import { reconcileSmbAccess } from "@repo/cloud-core/storage";
import { eq } from "drizzle-orm";

import { createSmbAccessSweep } from "./smb";
import {
  createSmbHarness,
  type SmbHarness,
  type TestAccount,
  waitUntil,
} from "./smb.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, user and project tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

let harness: SmbHarness;
let owner: TestAccount;
/** An account in good standing, whose device no test may disturb. */
let bystander: TestAccount;
let counter = 0;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  harness = await createSmbHarness(DATABASE_URL);
  owner = await harness.createAccount("owner", "superuser");
  bystander = await harness.createAccount("bystander");
}, 30_000);

afterAll(async () => {
  if (DATABASE_URL) await harness.close();
});

beforeEach(async () => {
  if (!DATABASE_URL) return;
  harness.host.reset();
  await harness.db.delete(smbCredentials);
});

function freshAccount(): Promise<TestAccount> {
  counter += 1;
  return harness.createAccount(`person-${counter}`);
}

function setAuthUser(
  account: TestAccount,
  values: Partial<typeof authUser.$inferInsert>,
) {
  return harness.db
    .update(authUser)
    .set(values)
    .where(eq(authUser.id, account.id));
}

const LOSES_ACCESS: [string, (account: TestAccount) => Promise<unknown>][] = [
  ["banned", (account) => setAuthUser(account, { banned: true })],
  [
    "set back to pending",
    (account) => setAuthUser(account, { status: "pending" }),
  ],
  [
    "pending in the cloud's own user table",
    (account) =>
      harness.db
        .update(users)
        .set({ status: "pending" })
        .where(eq(users.id, account.id)),
  ],
  [
    "deleted",
    async (account) => {
      await harness.db.delete(users).where(eq(users.id, account.id));
      await harness.db.delete(authUser).where(eq(authUser.id, account.id));
    },
  ],
];

describeDb("the access sweep", () => {
  for (const [state, change] of LOSES_ACCESS) {
    it(`revokes the devices of an account that was ${state}`, async () => {
      const account = await freshAccount();
      const first = await harness.issue(account, "Laptop");
      const second = await harness.issue(account, "Phone");
      const other = await harness.issue(bystander, "Laptop");
      await change(account);

      await harness.sweep();
      expect([...harness.host.revokeCalls].sort()).toEqual(
        [first.principal, second.principal].sort(),
      );
      expect([...harness.host.accounts.keys()]).toEqual([other.principal]);
      expect((await harness.credentialRow(other.id))?.revokedAt).toBeNull();
    });
  }

  it("stops listing the devices of a banned account", async () => {
    const account = await freshAccount();
    await harness.issue(account, "Laptop");
    const other = await harness.issue(bystander, "Laptop");
    await setAuthUser(account, { banned: true });
    await harness.sweep();
    expect(
      (await harness.devices(owner, "?owner=all")).map((device) => device.id),
    ).toEqual([other.id]);
  });

  it("revokes a device once its own expiry passes, and only that one", async () => {
    const soon = new Date(Date.now() + 1_200).toISOString();
    const expiring = await harness.issue(bystander, "Borrowed", {
      expiresAt: soon,
    });
    const later = await harness.issue(bystander, "Laptop", {
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await harness.sweep();
    expect(harness.host.accounts.size).toBe(2);

    await Bun.sleep(1_300);
    await harness.sweep();
    expect(harness.host.accounts.has(expiring.principal)).toBe(false);
    expect(harness.host.accounts.has(later.principal)).toBe(true);
  });

  it("leaves active accounts' devices untouched", async () => {
    const mine = await harness.issue(owner, "Desktop");
    const theirs = await harness.issue(bystander, "Laptop");
    await harness.sweep();
    expect(harness.host.revokeCalls).toEqual([]);
    expect((await harness.credentialRow(mine.id))?.revokedAt).toBeNull();
    expect((await harness.credentialRow(theirs.id))?.revokedAt).toBeNull();
  });

  it("revokes an account Samba knows and the database does not", async () => {
    const known = await harness.issue(bystander, "Laptop");
    harness.host.accounts.set("dc-orphan-0123abcd", {
      accountId: bystander.id,
      secret: "unused",
    });
    await harness.sweep();
    expect([...harness.host.accounts.keys()]).toEqual([known.principal]);
  });

  it("carries on past a device the host fails to revoke, and retries it", async () => {
    const account = await freshAccount();
    const stuck = await harness.issue(account, "Laptop");
    const fine = await harness.issue(account, "Phone");
    await setAuthUser(account, { banned: true });
    harness.host.beforeRevoke = async (principal) => {
      if (principal === stuck.principal) throw new Error("smbpasswd failed");
    };
    await harness.sweep().catch(() => undefined);
    expect(harness.host.accounts.has(fine.principal)).toBe(false);

    harness.host.beforeRevoke = async () => {};
    await harness.sweep();
    expect(harness.host.accounts.has(stuck.principal)).toBe(false);
  });

  it("tells its caller what it revoked", async () => {
    const account = await freshAccount();
    const device = await harness.issue(account, "Laptop");
    await harness.issue(bystander, "Laptop");
    await setAuthUser(account, { banned: true });
    expect(await reconcileSmbAccess(harness.db, harness.host)).toEqual({
      revoked: [device.principal],
    });
    expect(await reconcileSmbAccess(harness.db, harness.host)).toEqual({
      revoked: [],
    });
  });
});

describeDb("alerts about the access sweep", () => {
  let reachable = true;

  /** Runs sweeps that fail or succeed in turn, noting each alert's run. */
  async function alertsAfter(
    runs: ("fails" | "succeeds")[],
    fail: () => void = () => {
      reachable = false;
    },
  ): Promise<string[]> {
    const alerts: string[] = [];
    let run = 0;
    reachable = true;
    const sweep = createSmbAccessSweep(
      harness.db,
      {
        principals: async () => {
          if (!reachable) throw new Error("the host is gone");
          return harness.host.principals();
        },
        revoke: (principal) => harness.host.revoke(principal),
      },
      async () => harness.host.sessions,
      {
        failing: async () => {
          alerts.push(`failing after run ${run}`);
        },
        recovered: async () => {
          alerts.push(`recovered after run ${run}`);
        },
      },
    );
    for (const outcome of runs) {
      run += 1;
      reachable = true;
      harness.host.beforeRevoke = async () => {};
      if (outcome === "fails") fail();
      // Whether a failed run also rejects is not what these tests are about.
      await sweep().catch(() => undefined);
    }
    return alerts;
  }

  it("stay quiet while it works", async () => {
    expect(await alertsAfter(["succeeds", "succeeds", "succeeds"])).toEqual([]);
  });

  it("stay quiet for two failed runs in a row, and for their recovery", async () => {
    expect(
      await alertsAfter(["fails", "fails", "succeeds", "succeeds"]),
    ).toEqual([]);
  });

  it("fire on the third failed run in a row and not again", async () => {
    expect(
      await alertsAfter(["fails", "fails", "fails", "fails", "fails", "fails"]),
    ).toEqual(["failing after run 3"]);
  });

  it("count consecutive failures only", async () => {
    expect(
      await alertsAfter(["fails", "fails", "succeeds", "fails", "fails"]),
    ).toEqual([]);
  });

  it("report the recovery once, on the first run that works", async () => {
    expect(
      await alertsAfter([
        "fails",
        "fails",
        "fails",
        "fails",
        "succeeds",
        "succeeds",
      ]),
    ).toEqual(["failing after run 3", "recovered after run 5"]);
  });

  it("fire again for a second outage", async () => {
    expect(
      await alertsAfter([
        "fails",
        "fails",
        "fails",
        "succeeds",
        "fails",
        "fails",
        "fails",
        "succeeds",
      ]),
    ).toEqual([
      "failing after run 3",
      "recovered after run 4",
      "failing after run 7",
      "recovered after run 8",
    ]);
  });

  // A banned person's device that Samba goes on accepting is the failure the
  // sweep exists to prevent, so a run that leaves one behind has failed.
  it("count a run that could not revoke a device as failed", async () => {
    const account = await freshAccount();
    await harness.issue(account, "Laptop");
    await setAuthUser(account, { banned: true });
    expect(
      await alertsAfter(["fails", "fails", "fails", "succeeds"], () => {
        harness.host.beforeRevoke = async () => {
          throw new Error("smbstatus failed");
        };
      }),
    ).toEqual(["failing after run 3", "recovered after run 4"]);
    expect(harness.host.accounts.size).toBe(0);
  });
});

describeDb("an admin action through the API", () => {
  it("cuts a banned user's devices off at once", async () => {
    const account = await freshAccount();
    const device = await harness.issue(account, "Laptop");
    const other = await harness.issue(bystander, "Laptop");
    const response = await harness.call(
      "POST",
      "/api/auth/admin/ban-user",
      owner,
      { userId: account.id },
    );
    expect(response.status).toBe(200);
    expect(
      await waitUntil(() => !harness.host.accounts.has(device.principal)),
    ).toBe(true);
    expect(harness.host.accounts.has(other.principal)).toBe(true);
  });

  it("cuts a removed user's devices off at once", async () => {
    const account = await freshAccount();
    const device = await harness.issue(account, "Laptop");
    const other = await harness.issue(bystander, "Laptop");
    const response = await harness.call(
      "POST",
      "/api/auth/admin/remove-user",
      owner,
      { userId: account.id },
    );
    expect(response.status).toBe(200);
    expect(
      await waitUntil(() => !harness.host.accounts.has(device.principal)),
    ).toBe(true);
    expect(harness.host.accounts.has(other.principal)).toBe(true);
  });

  it("changes nothing when it is refused", async () => {
    const account = await freshAccount();
    const device = await harness.issue(account, "Laptop");
    for (const action of ["ban-user", "remove-user"]) {
      const response = await harness.call(
        "POST",
        `/api/auth/admin/${action}`,
        bystander,
        { userId: account.id },
      );
      expect(response.status).toBe(403);
    }
    await Bun.sleep(100);
    expect(harness.host.accounts.has(device.principal)).toBe(true);
    expect(await harness.devices(account)).toHaveLength(1);
  });
});
