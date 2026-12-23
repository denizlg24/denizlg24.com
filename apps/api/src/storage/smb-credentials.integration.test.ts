import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { createApiKey, createProject } from "@repo/cloud-core";
import { folders, smbCredentials } from "@repo/cloud-core/db/schema";
import { buildUserRootPath } from "@repo/cloud-core/storage";
import { smbServerResponseSchema } from "@repo/schemas/cloud";
import { eq } from "drizzle-orm";

import {
  API,
  createSmbHarness,
  errorCode,
  SMB_HOST,
  type SmbHarness,
  type TestAccount,
} from "./smb.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, user and project tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const CREDENTIALS = "/api/storage/smb-credentials";

let harness: SmbHarness;
let owner: TestAccount;
let ana: TestAccount;
let rui: TestAccount;
let counter = 0;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  harness = await createSmbHarness(DATABASE_URL);
  owner = await harness.createAccount("owner", "superuser");
  ana = await harness.createAccount("ana");
  rui = await harness.createAccount("rui");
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
  return harness.createAccount(`fresh-${counter}`);
}

async function rowsOf(account: TestAccount) {
  return harness.db
    .select()
    .from(smbCredentials)
    .where(eq(smbCredentials.userId, account.id));
}

/** Everything written to the console while `run` was in flight. */
async function consoleDuring(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const record = (...args: Parameters<typeof console.log>) => {
    lines.push(Bun.inspect(args, { depth: 10 }));
  };
  const spies = [
    spyOn(console, "log").mockImplementation(record),
    spyOn(console, "info").mockImplementation(record),
    spyOn(console, "warn").mockImplementation(record),
    spyOn(console, "error").mockImplementation(record),
    spyOn(console, "debug").mockImplementation(record),
  ];
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines.join("\n");
}

describeDb("who may use the SMB routes", () => {
  it("refuses a caller who is not signed in", async () => {
    const refused = [
      await harness.call("GET", "/api/storage/smb", null),
      await harness.call("GET", CREDENTIALS, null),
      await harness.call("POST", CREDENTIALS, null, { deviceName: "Laptop" }),
      await harness.call(
        "DELETE",
        `${CREDENTIALS}/${crypto.randomUUID()}`,
        null,
      ),
    ];
    expect(refused.map((response) => response.status)).toEqual([
      401, 401, 401, 401,
    ]);
    expect(harness.host.provisionCalls).toEqual([]);
  });

  it("refuses a project API key on every route", async () => {
    const device = await harness.issue(ana, "Laptop");
    const project = await createProject(harness.db, {
      name: "Keyed",
      slug: `keyed-${crypto.randomUUID().slice(0, 8)}`,
      ownerId: ana.id,
      storageRootPath: join(harness.namespaceRoot, "keyed"),
    });
    const { key } = await createApiKey(harness.db, {
      userId: ana.id,
      projectId: project.id,
      name: "all storage scopes",
      scopes: ["storage:read", "storage:write", "storage:delete"],
    });
    const headers = {
      "Content-Type": "application/json",
      "X-API-Key": key,
    };
    // The key itself is good: it is the SMB routes that refuse it.
    expect(
      (
        await harness.app.request(`${API}/api/storage/folders/roots`, {
          headers,
        })
      ).status,
    ).toBe(200);

    const refused = [
      await harness.app.request(`${API}/api/storage/smb`, { headers }),
      await harness.app.request(`${API}${CREDENTIALS}`, { headers }),
      await harness.app.request(`${API}${CREDENTIALS}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ deviceName: "From a key" }),
      }),
      await harness.app.request(`${API}${CREDENTIALS}/${device.id}`, {
        method: "DELETE",
        headers,
      }),
    ];
    for (const response of refused) {
      expect([401, 403]).toContain(response.status);
    }
    expect((await rowsOf(ana)).map((row) => row.revokedAt)).toEqual([null]);
    expect(harness.host.accounts.size).toBe(1);
  });
});

describeDb("a service client acting for the superuser", () => {
  const withToken = (
    method: string,
    path: string,
    token: string,
    body?: unknown,
  ) =>
    Promise.resolve(
      harness.app.request(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );

  it("is accepted elsewhere as that superuser", async () => {
    const response = await withToken(
      "GET",
      "/api/me",
      await harness.machineToken(owner),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { username: owner.username },
    });
  });

  for (const query of ["", "?owner=all"]) {
    it(`cannot issue a device (query "${query}")`, async () => {
      const token = await harness.machineToken(owner);
      const response = await withToken(
        "POST",
        `${CREDENTIALS}${query}`,
        token,
        {
          deviceName: "Laptop",
        },
      );
      expect(response.status).toBe(403);
      expect(await errorCode(response)).toBe("FORBIDDEN");
      expect(await harness.db.select().from(smbCredentials)).toEqual([]);
      expect(harness.host.provisionCalls).toEqual([]);
    });

    it(`cannot revoke a device (query "${query}")`, async () => {
      const token = await harness.machineToken(owner);
      const own = await harness.issue(owner, "Desktop");
      const other = await harness.issue(ana, "Laptop");
      const before = await harness.db.select().from(smbCredentials);
      await harness.flushActivity();
      harness.activity.length = 0;

      for (const id of [own.id, other.id, crypto.randomUUID()]) {
        const response = await withToken(
          "DELETE",
          `${CREDENTIALS}/${id}${query}`,
          token,
        );
        expect(response.status).toBe(403);
        expect(await errorCode(response)).toBe("FORBIDDEN");
      }
      expect(await harness.db.select().from(smbCredentials)).toEqual(before);
      expect(harness.host.revokeCalls).toEqual([]);
      expect([...harness.host.accounts.keys()].sort()).toEqual(
        [own.principal, other.principal].sort(),
      );
      await harness.flushActivity();
      expect(
        harness.activity.filter(
          (entry) => entry.action === "storage.smb_device_revoked",
        ),
      ).toEqual([]);
    });
  }
});

describeDb("GET /api/storage/smb", () => {
  it("describes the server to a signed-in user", async () => {
    const response = await harness.call("GET", "/api/storage/smb", ana);
    expect(response.status).toBe(200);
    const { data } = smbServerResponseSchema.parse(await response.json());
    expect(data.available).toBe(true);
    expect(data.host).toBe(SMB_HOST);
    expect(data.maxDevices).toBe(10);
    expect(data.shares.map((share) => [share.smbUrl, share.uncPath])).toEqual([
      [`smb://${SMB_HOST}/Personal`, `\\\\${SMB_HOST}\\Personal`],
      [`smb://${SMB_HOST}/Shared`, `\\\\${SMB_HOST}\\Shared`],
    ]);
  });

  it("reports no drives, and issues nothing, without a server host", async () => {
    const without = [
      harness.appWith(undefined),
      harness.appWith({ ...harness.smbOptions, host: null }),
    ];
    for (const app of without) {
      const response = await harness.call(
        "GET",
        "/api/storage/smb",
        ana,
        undefined,
        app,
      );
      expect(response.status).toBe(200);
      expect(smbServerResponseSchema.parse(await response.json()).data).toEqual(
        { available: false, host: null, maxDevices: 10, shares: [] },
      );

      const created = await harness.call(
        "POST",
        CREDENTIALS,
        ana,
        { deviceName: "Laptop" },
        app,
      );
      expect(created.status).toBe(503);
      expect(await errorCode(created)).toBe("SMB_UNAVAILABLE");
    }
    expect(await rowsOf(ana)).toEqual([]);
    expect(harness.host.provisionCalls).toEqual([]);
  });
});

describeDb("issuing a device credential", () => {
  it("answers 201 with the credential and the secret the host was given", async () => {
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const issued = await harness.issue(ana, "Ana's MacBook", {
      platform: "mac",
      expiresAt,
    });

    expect(issued.deviceName).toBe("Ana's MacBook");
    expect(issued.platform).toBe("mac");
    expect(issued.expiresAt && new Date(issued.expiresAt).toISOString()).toBe(
      expiresAt,
    );
    expect(issued.lastAuthenticatedAt).toBeNull();
    expect(issued.lastAuthenticatedFrom).toBeNull();
    expect(harness.host.provisionCalls).toEqual([
      {
        accountId: ana.id,
        principal: issued.principal,
        secret: issued.secret,
      },
    ]);
  });

  it("never expires when no expiry is given", async () => {
    expect((await harness.issue(ana, "Laptop")).expiresAt).toBeNull();
  });

  it("gives two devices of the same name separate names and secrets", async () => {
    const first = await harness.issue(ana, "Laptop");
    const second = await harness.issue(ana, "Laptop");
    expect(second.principal).not.toBe(first.principal);
    expect(second.secret).not.toBe(first.secret);
  });

  it("creates the user's root folder before asking the host", async () => {
    const newcomer = await freshAccount();
    const rootPath = buildUserRootPath(newcomer.id);
    const seen: { row: boolean; directory: boolean }[] = [];
    harness.host.beforeProvision = async () => {
      const rows = await harness.db
        .select({ id: folders.id })
        .from(folders)
        .where(eq(folders.path, rootPath));
      seen.push({
        row: rows.length === 1,
        directory: existsSync(join(harness.namespaceRoot, rootPath)),
      });
    };
    await harness.issue(newcomer, "Laptop");
    expect(seen).toEqual([{ row: true, directory: true }]);
  });

  it("cannot be done for another user", async () => {
    const response = await harness.call("POST", CREDENTIALS, ana, {
      deviceName: "Laptop",
      userId: rui.id,
      ownerId: rui.id,
      accountId: rui.id,
    });
    expect([201, 400]).toContain(response.status);
    expect(await rowsOf(rui)).toEqual([]);
    for (const call of harness.host.provisionCalls) {
      expect(call.accountId).toBe(ana.id);
    }
  });

  it("refuses a malformed body with INVALID_INPUT", async () => {
    for (const body of [
      {},
      { deviceName: "" },
      { deviceName: "   " },
      { deviceName: 7 },
      { deviceName: null },
      { deviceName: "Laptop", platform: "amiga" },
      { deviceName: "Laptop", expiresAt: "tomorrow" },
      { deviceName: "Laptop", expiresAt: 1_800_000_000 },
      [],
      "Laptop",
    ]) {
      const response = await harness.call("POST", CREDENTIALS, ana, body);
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe("INVALID_INPUT");
    }
    expect(harness.host.provisionCalls).toEqual([]);
    expect(await rowsOf(ana)).toEqual([]);
  });

  it("refuses a body that is not JSON with INVALID_INPUT", async () => {
    const response = await harness.app.request(`${API}${CREDENTIALS}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ana.cookie,
        Origin: "https://storage.denizlg24.com",
      },
      body: "{not json",
    });
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("INVALID_INPUT");
  });

  it("refuses a name with no latin letter or digit", async () => {
    for (const deviceName of ["!!!", "日本語", "Ноутбук", "🎄🎄", "---"]) {
      const response = await harness.call("POST", CREDENTIALS, ana, {
        deviceName,
      });
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe("INVALID_DEVICE_NAME");
    }
    expect(harness.host.provisionCalls).toEqual([]);
    expect(await rowsOf(ana)).toEqual([]);
  });

  it("refuses an expiry that has already passed", async () => {
    for (const expiresAt of [
      "2001-01-01T00:00:00Z",
      new Date(Date.now() - 1_000).toISOString(),
    ]) {
      const response = await harness.call("POST", CREDENTIALS, ana, {
        deviceName: "Laptop",
        expiresAt,
      });
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe("INVALID_INPUT");
    }
    expect(harness.host.provisionCalls).toEqual([]);
    expect(await rowsOf(ana)).toEqual([]);
  });

  for (const [label, deviceName] of [
    ["path separators", "../../etc/passwd"],
    ["backslashes", "..\\..\\windows\\system32"],
    ["a NUL", "lap\u0000top"],
    ["a newline", "laptop\nroot:x:0:0"],
    ["a carriage return and an ini section", "laptop\r\n[global]"],
    ["a semicolon", "laptop; rm -rf /"],
    ["a command substitution", "laptop $(reboot)"],
    ["backticks", "laptop `id`"],
    ["a pipe", "laptop | tee /etc/samba/smb.conf"],
    ["a redirection", "laptop && id > /tmp/x"],
    ["a leading dash", "-laptop --force"],
    ["a bidi override", "lap\u202etop"],
    ["250 characters", `laptop ${"a".repeat(243)}`],
  ] as const) {
    it(`gives the host a plain account name for a device name with ${label}`, async () => {
      const response = await harness.call("POST", CREDENTIALS, ana, {
        deviceName,
      });
      // Accepted under a safe name, or refused before the host hears of it.
      expect([201, 400]).toContain(response.status);
      expect(harness.host.provisionCalls).toHaveLength(
        response.status === 201 ? 1 : 0,
      );
      for (const call of harness.host.provisionCalls) {
        expect(call.principal).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
        expect(call.secret).toMatch(/^[\x21-\x7e]+$/);
        expect(call.accountId).toBe(ana.id);
      }
    });
  }

  it("refuses a name of ten thousand characters", async () => {
    const response = await harness.call("POST", CREDENTIALS, ana, {
      deviceName: "a".repeat(10_000),
    });
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("INVALID_INPUT");
    expect(harness.host.provisionCalls).toEqual([]);
  });
});

describeDb("the device limit", () => {
  it("allows ten devices and refuses the eleventh", async () => {
    for (let index = 1; index <= 10; index += 1) {
      await harness.issue(ana, `Device ${index}`);
    }
    const response = await harness.call("POST", CREDENTIALS, ana, {
      deviceName: "Device 11",
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("DEVICE_LIMIT_REACHED");
    expect(harness.host.accounts.size).toBe(10);
    expect(await harness.devices(ana)).toHaveLength(10);
  });

  it("does not stand in for a malformed request", async () => {
    for (let index = 1; index <= 10; index += 1) {
      await harness.issue(ana, `Device ${index}`);
    }
    const refused = await harness.call("POST", CREDENTIALS, ana, {});
    expect(refused.status).toBe(400);
    expect(await errorCode(refused)).toBe("INVALID_INPUT");
  });

  it("counts each user's devices separately", async () => {
    for (let index = 1; index <= 10; index += 1) {
      await harness.issue(ana, `Device ${index}`);
    }
    expect((await harness.issue(rui, "Laptop")).deviceName).toBe("Laptop");
  });

  it("frees a place when a device is revoked", async () => {
    const first = await harness.issue(ana, "Device 1");
    for (let index = 2; index <= 10; index += 1) {
      await harness.issue(ana, `Device ${index}`);
    }
    expect(
      (await harness.call("DELETE", `${CREDENTIALS}/${first.id}`, ana)).status,
    ).toBe(200);
    expect((await harness.issue(ana, "Device 11")).deviceName).toBe(
      "Device 11",
    );
  });

  it("holds against two concurrent creates for the last place", async () => {
    for (let index = 1; index <= 9; index += 1) {
      await harness.issue(ana, `Device ${index}`);
    }
    // Both creates have to be past any check before either finishes.
    harness.host.beforeProvision = () => Bun.sleep(100);
    const responses = await Promise.all(
      ["Left", "Right"].map((deviceName) =>
        harness.call("POST", CREDENTIALS, ana, { deviceName }),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    const refused = responses.find((response) => response.status === 409);
    expect(refused && (await errorCode(refused))).toBe("DEVICE_LIMIT_REACHED");
    expect(await harness.devices(ana)).toHaveLength(10);
    expect(harness.host.accounts.size).toBe(10);
  });
});

describeDb("a host that refuses to provision", () => {
  const HOST_DETAIL = "/usr/local/libexec/posix-smb-credential.sh exited 7";

  it("answers 502, leaves no row and says nothing about the host", async () => {
    harness.host.beforeProvision = async () => {
      throw new Error(HOST_DETAIL);
    };
    const response = await harness.call("POST", CREDENTIALS, ana, {
      deviceName: "Laptop",
    });
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).toContain("SMB_PROVISION_FAILED");
    expect(text).not.toContain("posix-smb-credential");
    expect(text).not.toContain("exited 7");
    expect(await rowsOf(ana)).toEqual([]);
    expect(await harness.devices(ana)).toEqual([]);
  });

  it("does not use up one of the ten places", async () => {
    harness.host.beforeProvision = async () => {
      throw new Error(HOST_DETAIL);
    };
    for (let index = 0; index < 11; index += 1) {
      const response = await harness.call("POST", CREDENTIALS, ana, {
        deviceName: "Laptop",
      });
      expect(response.status).toBe(502);
    }
  });

  it("keeps the secret out of the error body and the logs", async () => {
    const secrets: string[] = [];
    harness.host.beforeProvision = async () => {
      const secret = harness.host.provisionCalls.at(-1)?.secret ?? "";
      secrets.push(secret);
      throw new Error(`smbpasswd refused password ${secret}`);
    };
    let body = "";
    const logged = await consoleDuring(async () => {
      const response = await harness.call("POST", CREDENTIALS, ana, {
        deviceName: "Laptop",
      });
      expect(response.status).toBe(502);
      body = await response.text();
    });
    await harness.flushActivity();
    const [secret] = secrets;
    if (!secret) throw new Error("the host was never asked");
    expect(body).not.toContain(secret);
    expect(logged).not.toContain(secret);
    expect(JSON.stringify(harness.activity)).not.toContain(secret);
  });
});

describeDb("where a secret can be found afterwards", () => {
  it("is only in the create response", async () => {
    let secret = "";
    const logged = await consoleDuring(async () => {
      ({ secret } = await harness.issue(ana, "Laptop"));
    });
    await harness.flushActivity();

    const own = await harness.call("GET", CREDENTIALS, ana);
    const all = await harness.call("GET", `${CREDENTIALS}?owner=all`, owner);
    for (const text of [await own.text(), await all.text()]) {
      expect(text).toContain("Laptop");
      expect(text).not.toContain(secret);
      expect(text).not.toContain('"secret"');
    }
    expect(JSON.stringify(await rowsOf(ana))).not.toContain(secret);
    expect(logged).not.toContain(secret);
    expect(JSON.stringify(harness.activity)).not.toContain(secret);
  });
});

describeDb("listing devices", () => {
  it("shows a user their own devices only", async () => {
    const mine = await harness.issue(ana, "Ana laptop");
    await harness.issue(rui, "Rui laptop");
    expect((await harness.devices(ana)).map((device) => device.id)).toEqual([
      mine.id,
    ]);
    expect(await harness.devices(owner)).toEqual([]);
  });

  it("names no owner in a user's own list", async () => {
    await harness.issue(ana, "Laptop");
    const [device] = await harness.devices(ana);
    expect(device?.ownerId).toBeUndefined();
    expect(device?.ownerUsername).toBeUndefined();
  });

  it("lists everyone's devices with their owners for the superuser", async () => {
    await harness.issue(ana, "Ana laptop");
    await harness.issue(rui, "Rui laptop");
    const all = await harness.devices(owner, "?owner=all");
    expect(
      all
        .map((device) => [
          device.deviceName,
          device.ownerId,
          device.ownerUsername,
        ])
        .sort(),
    ).toEqual([
      ["Ana laptop", ana.id, "ana"],
      ["Rui laptop", rui.id, "rui"],
    ]);
  });

  it("refuses everyone's devices to anyone else", async () => {
    await harness.issue(rui, "Rui laptop");
    const response = await harness.call("GET", `${CREDENTIALS}?owner=all`, ana);
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(text).toContain('"FORBIDDEN"');
    expect(text).not.toContain("Rui laptop");
  });
});

describeDb("the last sign-in", () => {
  const signIn = (principal: string, at: string, from: string) => ({
    at: Date.parse(at),
    from,
    principal,
    share: "Personal",
  });
  const NOON = "2026-12-20T12:00:00.000Z";
  const LATER = "2026-12-20T18:30:00.000Z";

  async function lastSignIn(account: TestAccount) {
    const [device] = await harness.devices(account);
    return {
      at: device?.lastAuthenticatedAt
        ? new Date(device.lastAuthenticatedAt).toISOString()
        : null,
      from: device?.lastAuthenticatedFrom ?? null,
    };
  }

  it("is saved when the host saw the device", async () => {
    const { principal } = await harness.issue(ana, "Laptop");
    harness.host.sessions = {
      connections: [signIn(principal, NOON, "100.64.0.5")],
      open: [],
    };
    expect(await lastSignIn(ana)).toEqual({ at: NOON, from: "100.64.0.5" });

    // The host forgets on a restart; what was saved has to stand on its own.
    harness.host.sessions = { connections: [], open: [] };
    expect(await lastSignIn(ana)).toEqual({ at: NOON, from: "100.64.0.5" });
  });

  it("moves forward to a newer observation and never back", async () => {
    const { principal } = await harness.issue(ana, "Laptop");
    harness.host.sessions = {
      connections: [signIn(principal, NOON, "100.64.0.5")],
      open: [],
    };
    await harness.devices(ana);
    harness.host.sessions = {
      connections: [signIn(principal, LATER, "100.64.0.9")],
      open: [],
    };
    expect(await lastSignIn(ana)).toEqual({ at: LATER, from: "100.64.0.9" });
    harness.host.sessions = {
      connections: [signIn(principal, NOON, "100.64.0.5")],
      open: [],
    };
    expect(await lastSignIn(ana)).toEqual({ at: LATER, from: "100.64.0.9" });
  });

  it("belongs to the device that signed in and no other", async () => {
    const { principal } = await harness.issue(rui, "Rui laptop");
    await harness.issue(ana, "Ana laptop");
    harness.host.sessions = {
      connections: [signIn(principal, NOON, "100.64.0.5")],
      open: [{ from: "100.64.0.5", principal }],
    };
    expect(await lastSignIn(ana)).toEqual({ at: null, from: null });
    expect((await harness.devices(ana))[0]?.connected).not.toBe(true);
    expect((await harness.devices(rui))[0]?.connected).toBe(true);
  });

  it("stays as stored, and the list still answers, when the host is down", async () => {
    const { principal } = await harness.issue(ana, "Laptop");
    harness.host.sessions = {
      connections: [signIn(principal, NOON, "100.64.0.5")],
      open: [],
    };
    await harness.devices(ana);
    harness.host.sessions = null;
    expect(await lastSignIn(ana)).toEqual({ at: NOON, from: "100.64.0.5" });
    expect(await harness.devices(owner, "?owner=all")).toHaveLength(1);
  });

  it("is refreshed in the superuser's list too", async () => {
    const { principal } = await harness.issue(ana, "Laptop");
    harness.host.sessions = {
      connections: [signIn(principal, NOON, "100.64.0.5")],
      open: [],
    };
    const [device] = await harness.devices(owner, "?owner=all");
    expect(device?.lastAuthenticatedFrom).toBe("100.64.0.5");
  });
});

describeDb("revoking a device", () => {
  it("answers with the id, tells the host and drops it from the list", async () => {
    const device = await harness.issue(ana, "Laptop");
    const response = await harness.call(
      "DELETE",
      `${CREDENTIALS}/${device.id}`,
      ana,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { id: device.id } });
    expect(harness.host.accounts.has(device.principal)).toBe(false);
    expect(await harness.devices(ana)).toEqual([]);
  });

  it("leaves the user's other devices alone", async () => {
    const gone = await harness.issue(ana, "Old laptop");
    const kept = await harness.issue(ana, "New laptop");
    await harness.call("DELETE", `${CREDENTIALS}/${gone.id}`, ana);
    expect([...harness.host.accounts.keys()]).toEqual([kept.principal]);
    expect((await harness.devices(ana)).map((device) => device.id)).toEqual([
      kept.id,
    ]);
  });

  it("marks the row before telling the host", async () => {
    const device = await harness.issue(ana, "Laptop");
    const markedWhenAsked: boolean[] = [];
    harness.host.beforeRevoke = async () => {
      const row = await harness.credentialRow(device.id);
      markedWhenAsked.push(row?.revokedAt instanceof Date);
    };
    await harness.call("DELETE", `${CREDENTIALS}/${device.id}`, ana);
    expect(markedWhenAsked).toEqual([true]);
  });

  it("answers 404 for another user's device and leaves it working", async () => {
    const device = await harness.issue(rui, "Rui laptop");
    const response = await harness.call(
      "DELETE",
      `${CREDENTIALS}/${device.id}`,
      ana,
    );
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe("NOT_FOUND");
    expect(harness.host.revokeCalls).toEqual([]);
    expect((await harness.credentialRow(device.id))?.revokedAt).toBeNull();
  });

  it("answers 404 for an unknown id and for one that is not a UUID", async () => {
    for (const id of [
      crypto.randomUUID(),
      "42",
      "not-a-uuid",
      "%27%20OR%201%3D1",
      "%00",
    ]) {
      const response = await harness.call(
        "DELETE",
        `${CREDENTIALS}/${id}`,
        ana,
      );
      expect(response.status).toBe(404);
      expect(await errorCode(response)).toBe("NOT_FOUND");
    }
    expect(harness.host.revokeCalls).toEqual([]);
  });

  it("answers 502 when the host fails, and a later sweep finishes it", async () => {
    const device = await harness.issue(ana, "Laptop");
    harness.host.beforeRevoke = async () => {
      throw new Error("/usr/local/libexec/posix-smb-credential.sh exited 9");
    };
    const response = await harness.call(
      "DELETE",
      `${CREDENTIALS}/${device.id}`,
      ana,
    );
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).toContain('"SMB_REVOKE_PENDING"');
    expect(text).not.toContain("posix-smb-credential");
    expect((await harness.credentialRow(device.id))?.revokedAt).toBeInstanceOf(
      Date,
    );
    expect(harness.host.accounts.has(device.principal)).toBe(true);

    harness.host.beforeRevoke = async () => {};
    await harness.sweep();
    expect(harness.host.accounts.has(device.principal)).toBe(false);
  });
});

describeDb("a superuser revoking anyone's device", () => {
  const revokeAny = (
    id: string,
    account: TestAccount,
    app: Pick<SmbHarness["app"], "request"> = harness.app,
  ) =>
    harness.call(
      "DELETE",
      `${CREDENTIALS}/${id}?owner=all`,
      account,
      undefined,
      app,
    );

  /** The revocations recorded so far, as the activity log would store them. */
  async function recorded() {
    await harness.flushActivity();
    return harness.activity.filter(
      (entry) => entry.action === "storage.smb_device_revoked",
    );
  }

  it("answers with the id, tells the host and spares the others", async () => {
    const gone = await harness.issue(ana, "Old laptop");
    const kept = await harness.issue(ana, "New laptop");
    const response = await revokeAny(gone.id, owner);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { id: gone.id } });
    expect([...harness.host.accounts.keys()]).toEqual([kept.principal]);
    expect((await harness.devices(ana)).map((device) => device.id)).toEqual([
      kept.id,
    ]);
  });

  it("works on the superuser's own device", async () => {
    const device = await harness.issue(owner, "Desktop");
    expect((await revokeAny(device.id, owner)).status).toBe(200);
    expect(harness.host.accounts.has(device.principal)).toBe(false);
  });

  it("marks the row before telling the host", async () => {
    const device = await harness.issue(ana, "Laptop");
    const markedWhenAsked: boolean[] = [];
    harness.host.beforeRevoke = async () => {
      const row = await harness.credentialRow(device.id);
      markedWhenAsked.push(row?.revokedAt instanceof Date);
    };
    await revokeAny(device.id, owner);
    expect(markedWhenAsked).toEqual([true]);
  });

  it("answers 404 for an id that does not exist or is not a UUID", async () => {
    for (const id of [crypto.randomUUID(), "not-a-uuid"]) {
      const response = await revokeAny(id, owner);
      expect(response.status).toBe(404);
      expect(await errorCode(response)).toBe("NOT_FOUND");
    }
    expect(harness.host.revokeCalls).toEqual([]);
  });

  it("answers 502 when the host fails, with the device already marked", async () => {
    const device = await harness.issue(ana, "Laptop");
    harness.host.beforeRevoke = async () => {
      throw new Error("/usr/local/libexec/posix-smb-credential.sh exited 9");
    };
    const response = await revokeAny(device.id, owner);
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).toContain('"SMB_REVOKE_PENDING"');
    expect(text).not.toContain("posix-smb-credential");
    expect((await harness.credentialRow(device.id))?.revokedAt).toBeInstanceOf(
      Date,
    );
  });

  it("needs the parameter: without it someone else's device is not found", async () => {
    const device = await harness.issue(ana, "Laptop");
    const response = await harness.call(
      "DELETE",
      `${CREDENTIALS}/${device.id}`,
      owner,
    );
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe("NOT_FOUND");
    expect(harness.host.accounts.has(device.principal)).toBe(true);
    expect((await harness.credentialRow(device.id))?.revokedAt).toBeNull();
  });

  it("is forbidden to anyone else, even for their own device", async () => {
    const own = await harness.issue(ana, "Ana laptop");
    const other = await harness.issue(rui, "Rui laptop");
    for (const id of [own.id, other.id, crypto.randomUUID()]) {
      const response = await revokeAny(id, ana);
      expect(response.status).toBe(403);
      expect(await errorCode(response)).toBe("FORBIDDEN");
    }
    expect(harness.host.revokeCalls).toEqual([]);
    expect((await harness.credentialRow(own.id))?.revokedAt).toBeNull();
    expect((await harness.credentialRow(other.id))?.revokedAt).toBeNull();
    expect(await recorded()).toEqual([]);
  });

  it("answers 503 without a server host, as for one's own device", async () => {
    const device = await harness.issue(ana, "Laptop");
    const app = harness.appWith(undefined);
    const responses = [
      await revokeAny(device.id, owner, app),
      await harness.call(
        "DELETE",
        `${CREDENTIALS}/${device.id}`,
        ana,
        undefined,
        app,
      ),
    ];
    for (const response of responses) {
      expect(response.status).toBe(503);
      expect(await errorCode(response)).toBe("SMB_UNAVAILABLE");
    }
  });

  for (const [outcome, hostFails] of [
    ["when it succeeds", false],
    ["when the host fails", true],
  ] as const) {
    it(`is recorded with who, whose and which, ${outcome}`, async () => {
      const device = await harness.issue(ana, "Laptop");
      await harness.flushActivity();
      harness.activity.length = 0;
      if (hostFails) {
        harness.host.beforeRevoke = async () => {
          throw new Error("smbpasswd failed");
        };
      }
      expect((await revokeAny(device.id, owner)).status).toBe(
        hostFails ? 502 : 200,
      );

      const entries = await recorded();
      expect(entries).toHaveLength(1);
      const [entry] = entries;
      expect(entry?.actorType).toBe("user");
      expect(entry?.actorId).toBe(owner.id);
      expect(entry?.targetId).toBe(ana.id);
      const details = JSON.stringify(entry);
      expect(details).toContain(device.id);
      expect(details).toContain(device.principal);
      expect(JSON.stringify(harness.activity)).not.toContain(device.secret);
    });
  }
});

afterEach(async () => {
  if (!DATABASE_URL) return;
  await harness.flushActivity();
  harness.activity.length = 0;
});
