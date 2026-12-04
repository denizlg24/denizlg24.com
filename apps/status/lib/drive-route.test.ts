import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

type DriveFilter = { _id: string };
type DriveRow = Record<string, unknown>;
type ReplaceOptions = { upsert?: boolean };

const replaceOne = mock(
  async (
    _filter: DriveFilter,
    _replacement: DriveRow,
    _options?: ReplaceOptions,
  ) => ({ matchedCount: 0, upsertedCount: 1 }),
);
const revalidateTag = mock((_tag: string, _profile?: unknown) => {});
const collections = mock(async () => ({ drives: { replaceOne } }));

const realCache = { ...(await import("next/cache")) };
const realDb = { ...(await import("@/lib/db")) };
mock.module("server-only", () => ({}));
mock.module("next/cache", () => ({ ...realCache, revalidateTag }));
mock.module("@/lib/db", () => ({ ...realDb, collections }));
afterAll(() => {
  mock.module("next/cache", () => realCache);
  mock.module("@/lib/db", () => realDb);
});

const { POST } = await import("../app/api/drive/route");

const token = "recovery-drive-token-".repeat(2);
const storedFields = [
  "_id",
  "phase",
  "problem",
  "health",
  "mode",
  "maintenanceUntil",
  "lastSnapshot",
  "freeBytes",
  "totalBytes",
  "appVersion",
  "os",
  "reportedAt",
];

type DriveState = Record<string, unknown>;
const validState = (): DriveState => ({
  phase: "connected",
  driveId: "recovery-test",
  health: "Verified",
  server: {
    mode: "append-only",
    lastSnapshot: { pi: "2026-12-03T12:00:00Z" },
    freeBytes: 100,
    totalBytes: 1000,
  },
  checkedAt: "2026-12-03T12:01:00Z",
});
const validBody = (state: DriveState = validState()) => ({
  app: "recovery-drive",
  version: "0.1.0",
  os: "darwin/arm64",
  state,
});
const request = (
  body: string,
  authorization: string | null = `Bearer ${token}`,
) =>
  new Request("https://status.example.test/api/drive", {
    method: "POST",
    headers: authorization ? { authorization } : {},
    body,
  });
const post = (body: unknown, authorization?: string | null) =>
  POST(request(JSON.stringify(body), authorization));

const onlyWrite = () => {
  expect(replaceOne).toHaveBeenCalledTimes(1);
  const [filter, replacement, options] = replaceOne.mock.calls[0];
  return { filter, replacement, options };
};

describe("recovery drive report route", () => {
  beforeEach(() => {
    process.env.STATUS_RECOVERY_DRIVE_TOKEN = token;
    replaceOne.mockClear();
    revalidateTag.mockClear();
    collections.mockClear();
  });

  test("accepts a valid report and answers accepted", async () => {
    const response = await post(validBody());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: true });
  });

  test("upserts the report keyed by the drive id", async () => {
    const before = Date.now();
    await post(validBody());
    const after = Date.now();
    const { filter, replacement, options } = onlyWrite();
    expect(filter).toEqual({ _id: "recovery-test" });
    expect(options?.upsert).toBe(true);
    expect(replacement).toMatchObject({
      phase: "connected",
      problem: null,
      health: "Verified",
      mode: "append-only",
      maintenanceUntil: null,
      lastSnapshot: { pi: "2026-12-03T12:00:00Z" },
      freeBytes: 100,
      totalBytes: 1000,
      appVersion: "0.1.0",
      os: "darwin/arm64",
    });
    if ("_id" in replacement) expect(replacement._id).toBe("recovery-test");
    const reportedAt = replacement.reportedAt;
    expect(typeof reportedAt).toBe("string");
    if (typeof reportedAt !== "string") return;
    expect(new Date(reportedAt).toISOString()).toBe(reportedAt);
    expect(Date.parse(reportedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(reportedAt)).toBeLessThanOrEqual(after);
  });

  test("revalidates the public status tag after storing a report", async () => {
    await post(validBody());
    expect(revalidateTag).toHaveBeenCalledTimes(1);
    expect(revalidateTag.mock.calls[0][0]).toBe("status-public");
  });

  test("stores the problem text and maintenance window when reported", async () => {
    const state = validState();
    state.phase = "problem";
    state.problem = "Disk is almost full";
    state.server = {
      mode: "maintenance",
      maintenanceUntil: "2026-12-03T14:00:00Z",
      lastSnapshot: {
        pi: "2026-12-03T12:00:00Z",
        forge: "2026-12-03T11:00:00Z",
      },
      freeBytes: 0,
      totalBytes: 1000,
    };
    const response = await post(validBody(state));
    expect(response.status).toBe(200);
    expect(onlyWrite().replacement).toMatchObject({
      phase: "problem",
      problem: "Disk is almost full",
      mode: "maintenance",
      maintenanceUntil: "2026-12-03T14:00:00Z",
      lastSnapshot: {
        pi: "2026-12-03T12:00:00Z",
        forge: "2026-12-03T11:00:00Z",
      },
      freeBytes: 0,
    });
  });

  test("a report without server details stores empty server fields", async () => {
    const state = validState();
    delete state.server;
    state.phase = "no-drive";
    const response = await post(validBody(state));
    expect(response.status).toBe(200);
    expect(onlyWrite().replacement).toMatchObject({
      phase: "no-drive",
      mode: null,
      maintenanceUntil: null,
      lastSnapshot: {},
      freeBytes: null,
      totalBytes: null,
    });
  });

  test("unknown state fields are accepted but not stored", async () => {
    const state = validState();
    state.root = "/Volumes/DZRECOVERY";
    state.address = "100.64.0.9:8000";
    const response = await post(validBody(state));
    expect(response.status).toBe(200);
    const { replacement } = onlyWrite();
    for (const key of Object.keys(replacement))
      expect(storedFields).toContain(key);
    expect(JSON.stringify(replacement)).not.toContain("DZRECOVERY");
    expect(JSON.stringify(replacement)).not.toContain("100.64.0.9");
  });
});

describe("recovery drive route authentication", () => {
  beforeEach(() => {
    process.env.STATUS_RECOVERY_DRIVE_TOKEN = token;
    replaceOne.mockClear();
    revalidateTag.mockClear();
  });

  test("a missing authorization header is refused", async () => {
    const response = await post(validBody(), null);
    expect(response.status).toBe(401);
    expect(replaceOne).not.toHaveBeenCalled();
  });

  test("a wrong bearer token is refused", async () => {
    const response = await post(validBody(), `Bearer ${token}x`);
    expect(response.status).toBe(401);
    expect(replaceOne).not.toHaveBeenCalled();
  });

  test("the token without the Bearer scheme is refused", async () => {
    const response = await post(validBody(), token);
    expect(response.status).toBe(401);
  });

  test("every request is refused while the token is unset", async () => {
    delete process.env.STATUS_RECOVERY_DRIVE_TOKEN;
    for (const authorization of [null, "Bearer ", "Bearer undefined"]) {
      const response = await post(validBody(), authorization);
      expect(response.status).toBe(401);
    }
    expect(replaceOne).not.toHaveBeenCalled();
  });

  test("an unset token refuses even an oversized body with 401", async () => {
    delete process.env.STATUS_RECOVERY_DRIVE_TOKEN;
    const response = await POST(request("x".repeat(20_000), null));
    expect(response.status).toBe(401);
  });

  test("a configured token shorter than 32 characters refuses even a matching header", async () => {
    const short = "a".repeat(31);
    process.env.STATUS_RECOVERY_DRIVE_TOKEN = short;
    const response = await post(validBody(), `Bearer ${short}`);
    expect(response.status).toBe(401);
    expect(replaceOne).not.toHaveBeenCalled();
  });

  test("a configured token of exactly 32 characters is accepted", async () => {
    const exact = "b".repeat(32);
    process.env.STATUS_RECOVERY_DRIVE_TOKEN = exact;
    const response = await post(validBody(), `Bearer ${exact}`);
    expect(response.status).toBe(200);
  });
});

describe("recovery drive route input checks", () => {
  beforeEach(() => {
    process.env.STATUS_RECOVERY_DRIVE_TOKEN = token;
    replaceOne.mockClear();
    revalidateTag.mockClear();
  });

  test("a body of exactly 16384 characters is within the limit", async () => {
    const json = JSON.stringify(validBody());
    const padded = json + " ".repeat(16_384 - json.length);
    expect(padded.length).toBe(16_384);
    const response = await POST(request(padded));
    expect(response.status).toBe(200);
  });

  test("a body over 16384 characters is refused as too large", async () => {
    const json = JSON.stringify(validBody());
    const padded = json + " ".repeat(16_385 - json.length);
    expect(padded.length).toBe(16_385);
    const response = await POST(request(padded));
    expect(response.status).toBe(413);
    expect(replaceOne).not.toHaveBeenCalled();
  });

  test("a non-JSON body is refused as invalid JSON", async () => {
    const response = await POST(request("{not json"));
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Invalid JSON");
    expect(replaceOne).not.toHaveBeenCalled();
  });

  const rejected: [string, () => unknown][] = [
    [
      "an app other than recovery-drive",
      () => ({
        ...validBody(),
        app: "something-else",
      }),
    ],
    ["a drive id of AB", () => validBody({ ...validState(), driveId: "AB" })],
    [
      "a missing drive id",
      () => {
        const state = validState();
        delete state.driveId;
        return validBody(state);
      },
    ],
    ["an unknown phase", () => validBody({ ...validState(), phase: "other" })],
    [
      "a lastSnapshot key that is not a profile",
      () =>
        validBody({
          ...validState(),
          server: {
            mode: "append-only",
            lastSnapshot: { evil: "2026-12-03T12:00:00Z" },
            freeBytes: 100,
            totalBytes: 1000,
          },
        }),
    ],
    [
      "negative free bytes",
      () =>
        validBody({
          ...validState(),
          server: {
            mode: "append-only",
            lastSnapshot: { pi: "2026-12-03T12:00:00Z" },
            freeBytes: -1,
            totalBytes: 1000,
          },
        }),
    ],
    [
      "a checkedAt that is not an ISO datetime",
      () => validBody({ ...validState(), checkedAt: "yesterday" }),
    ],
  ];
  for (const [name, body] of rejected)
    test(`refuses ${name} without storing anything`, async () => {
      const response = await post(body());
      expect(response.status).toBe(400);
      expect(replaceOne).not.toHaveBeenCalled();
      expect(revalidateTag).not.toHaveBeenCalled();
    });
});
