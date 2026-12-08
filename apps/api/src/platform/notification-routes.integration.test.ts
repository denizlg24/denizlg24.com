import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
  users,
} from "@repo/cloud-core";
import {
  notificationEvents,
  notificationPreferences,
} from "@repo/cloud-core/db/schema";
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationPayload,
  type NotificationType,
} from "@repo/schemas/cloud";
import {
  type NotificationMatrix,
  notificationChannelListSchema,
  notificationHistorySchema,
  notificationPreferencesSchema,
  platformErrorResponseSchema,
  testNotificationResultSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import {
  databaseClaimStore,
  databasePreferenceStore,
  EmailNotifier,
  type FetchLike,
  MobileNotifier,
  NotificationDispatcher,
  WebhookNotifier,
} from "../ops/notifications";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth and notification tables are truncated. Email and webhook delivery
 * go through recording fetch stubs; mobile is left unconfigured.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const CONSOLE_URL = "https://console.denizlg24.test";

const WEBHOOK_HOST = "hooks.example.net";
const WEBHOOK_URL = `https://${WEBHOOK_HOST}/services/T000/B000/s3cr3t-path?token=hook-secret`;
const EMAIL_LOCAL_PART = "deniz.private.inbox";
const EMAIL_TO = `${EMAIL_LOCAL_PART}@example.org`;
const EMAIL_API_KEY = "re_test_api_key_never_shown";

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

function recordingFetch(): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (input) => {
      calls.push(input);
      return Response.json({ id: crypto.randomUUID() });
    },
  };
}

function allEnabled(): Record<string, Record<string, boolean>> {
  const matrix: Record<string, Record<string, boolean>> = {};
  for (const type of NOTIFICATION_TYPES) {
    const row: Record<string, boolean> = {};
    for (const channel of NOTIFICATION_CHANNELS) row[channel] = true;
    matrix[type] = row;
  }
  return matrix;
}

function withOff(
  off: readonly [NotificationType, NotificationChannel][],
): Record<string, Record<string, boolean>> {
  const matrix = allEnabled();
  for (const [type, channel] of off) {
    const row = matrix[type];
    if (row !== undefined) row[channel] = false;
  }
  return matrix;
}

function asPlain(
  matrix: NotificationMatrix,
): Record<string, Record<string, boolean>> {
  const plain: Record<string, Record<string, boolean>> = {};
  for (const [type, row] of Object.entries(matrix)) plain[type] = { ...row };
  return plain;
}

describeDb("notification routes under /platform/v1/notifications", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [],
  });

  const emailFetch = recordingFetch();
  const webhookFetch = recordingFetch();
  const dispatcher = new NotificationDispatcher({
    claims: databaseClaimStore(db),
    preferences: databasePreferenceStore(db),
    notifiers: [
      new EmailNotifier({
        apiKey: EMAIL_API_KEY,
        from: "cloud@denizlg24.test",
        to: EMAIL_TO,
        fetchImplementation: emailFetch.fetch,
      }),
      new WebhookNotifier(WEBHOOK_URL, webhookFetch.fetch),
      new MobileNotifier({ url: undefined, token: undefined }),
    ],
  });

  function appWith(notifications: NotificationDispatcher | null) {
    return createCloudApiApp({
      auth,
      db,
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [],
      resourceManager: resourceManagerRoutes({
        db,
        kms: null,
        notifications,
        consoleUrl: CONSOLE_URL,
      }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "notification-routes-preview-share-secret",
      }),
    });
  }

  const app = appWith(dispatcher);
  const unwiredApp = appWith(null);

  let cookie = "";

  async function seedSuperuser(username: string): Promise<string> {
    const id = crypto.randomUUID();
    const password = `${username}-password-123`;
    const hash = await Bun.password.hash(password, {
      algorithm: "argon2id",
      memoryCost: 65_536,
      timeCost: 3,
    });
    const now = new Date();
    await db.insert(authUser).values({
      id,
      createdAt: now,
      displayUsername: username,
      email: `${username}@example.com`,
      emailVerified: false,
      name: username,
      realm: "cloud",
      role: "admin",
      status: "active",
      twoFactorEnabled: false,
      updatedAt: now,
      username,
    });
    await db.insert(authAccount).values({
      id: `credential:${id}`,
      accountId: id,
      createdAt: now,
      issuer: CREDENTIAL_ACCOUNT_ISSUER,
      password: hash,
      providerId: "credential",
      updatedAt: now,
      userId: id,
    });
    await db.insert(users).values({
      id,
      createdAt: now,
      email: `${username}@example.com`,
      passwordHash: hash,
      role: "superuser",
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username,
    });
    const signIn = await auth.api.signInUsername({
      body: { password, username },
      returnHeaders: true,
    });
    await db
      .update(authUser)
      .set({ twoFactorEnabled: true })
      .where(eq(authUser.id, id));
    return cookieHeader(signIn.headers);
  }

  async function call(
    path: string,
    init: { method?: string; json?: unknown } = {},
    target: ReturnType<typeof appWith> = app,
  ): Promise<Response> {
    const headers: Record<string, string> = { cookie };
    if (init.json !== undefined) headers["content-type"] = "application/json";
    return await target.request(`${BASE}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    });
  }

  async function expectError(
    response: Response,
    status: number,
    code?: string,
  ): Promise<void> {
    expect(response.status).toBe(status);
    const body = platformErrorResponseSchema.parse(await response.json());
    if (code !== undefined) expect(body.error.code).toBe(code);
  }

  async function putMatrix(matrix: unknown): Promise<Response> {
    return await call("/notifications/preferences", {
      method: "PUT",
      json: { matrix },
    });
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${notificationPreferences}, ${notificationEvents}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    cookie = await seedSuperuser("notify-owner");
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("preferences", () => {
    test("a fresh database answers every type x channel enabled", async () => {
      const response = await call("/notifications/preferences");
      expect(response.status).toBe(200);
      const body = notificationPreferencesSchema.parse(await response.json());
      expect(asPlain(body.matrix)).toEqual(allEnabled());
    });

    test("PUT of one cell answers the full matrix with only that cell off", async () => {
      const response = await putMatrix({ deployment_failed: { email: false } });
      expect(response.status).toBe(200);
      const body = notificationPreferencesSchema.parse(await response.json());
      expect(asPlain(body.matrix)).toEqual(
        withOff([["deployment_failed", "email"]]),
      );
    });

    test("GET reflects the PUT", async () => {
      const body = notificationPreferencesSchema.parse(
        await (await call("/notifications/preferences")).json(),
      );
      expect(asPlain(body.matrix)).toEqual(
        withOff([["deployment_failed", "email"]]),
      );
    });

    test("a later PUT of another cell keeps the earlier change", async () => {
      const response = await putMatrix({
        production_deployed: { mobile: false },
      });
      expect(response.status).toBe(200);
      const body = notificationPreferencesSchema.parse(await response.json());
      expect(asPlain(body.matrix)).toEqual(
        withOff([
          ["deployment_failed", "email"],
          ["production_deployed", "mobile"],
        ]),
      );
    });

    test("an unknown type is 400 INVALID_INPUT and changes nothing", async () => {
      await expectError(
        await putMatrix({ not_a_type: { email: false } }),
        400,
        "INVALID_INPUT",
      );
      const body = notificationPreferencesSchema.parse(
        await (await call("/notifications/preferences")).json(),
      );
      expect(asPlain(body.matrix)).toEqual(
        withOff([
          ["deployment_failed", "email"],
          ["production_deployed", "mobile"],
        ]),
      );
    });

    test("an unknown channel is 400 INVALID_INPUT and changes nothing", async () => {
      await expectError(
        await putMatrix({ deployment_failed: { sms: false, webhook: false } }),
        400,
        "INVALID_INPUT",
      );
      const body = notificationPreferencesSchema.parse(
        await (await call("/notifications/preferences")).json(),
      );
      expect(body.matrix.deployment_failed?.webhook).toBe(true);
    });

    test("restoring both cells brings back the all-enabled matrix", async () => {
      const response = await putMatrix({
        deployment_failed: { email: true },
        production_deployed: { mobile: true },
      });
      const body = notificationPreferencesSchema.parse(await response.json());
      expect(asPlain(body.matrix)).toEqual(allEnabled());
    });
  });

  describe("channels", () => {
    test("lists every channel with whether it is configured", async () => {
      const response = await call("/notifications/channels");
      expect(response.status).toBe(200);
      const body = notificationChannelListSchema.parse(await response.json());
      expect(body.value.map((row) => row.channel).sort()).toEqual(
        [...NOTIFICATION_CHANNELS].sort(),
      );
      const configured = Object.fromEntries(
        body.value.map((row) => [row.channel, row.configured]),
      );
      expect(configured).toEqual({ email: true, webhook: true, mobile: false });
    });

    test("a configured webhook shows only its host", async () => {
      const body = notificationChannelListSchema.parse(
        await (await call("/notifications/channels")).json(),
      );
      const webhook = body.value.find((row) => row.channel === "webhook");
      expect(webhook?.target).toBe(WEBHOOK_HOST);
    });

    test("a configured email is masked: the full local part never appears", async () => {
      const body = notificationChannelListSchema.parse(
        await (await call("/notifications/channels")).json(),
      );
      const email = body.value.find((row) => row.channel === "email");
      expect(email?.target).not.toBeNull();
      expect(email?.target ?? "").not.toContain(EMAIL_LOCAL_PART);
      expect(email?.target ?? "").not.toBe(EMAIL_TO);
    });

    test("an unconfigured channel has a null target", async () => {
      const body = notificationChannelListSchema.parse(
        await (await call("/notifications/channels")).json(),
      );
      const mobile = body.value.find((row) => row.channel === "mobile");
      expect(mobile?.target).toBeNull();
    });

    test("no credential, path or full address appears anywhere in the response", async () => {
      const text = await (await call("/notifications/channels")).text();
      for (const secret of [
        EMAIL_API_KEY,
        EMAIL_LOCAL_PART,
        "s3cr3t-path",
        "hook-secret",
        "/services/",
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    test("without a dispatcher, answers 503 NOTIFICATIONS_NOT_CONFIGURED", async () => {
      await expectError(
        await call("/notifications/channels", {}, unwiredApp),
        503,
        "NOTIFICATIONS_NOT_CONFIGURED",
      );
    });
  });

  describe("test sends", () => {
    test("sends to the channel even with the test type disabled on it", async () => {
      expect(
        (await putMatrix({ test: { webhook: false, email: false } })).status,
      ).toBe(200);
      const before = webhookFetch.calls.length;
      const response = await call("/notifications/test", {
        method: "POST",
        json: { channel: "webhook" },
      });
      expect(response.status).toBe(200);
      const body = testNotificationResultSchema.parse(await response.json());
      const webhook = body.deliveries.find(
        (delivery) => delivery.channel === "webhook",
      );
      expect(webhook).toMatchObject({ enabled: true, sent: true });
      expect(webhookFetch.calls.length).toBe(before + 1);
    });

    test("a repeat right away still sends: the cooldown is ignored", async () => {
      const before = webhookFetch.calls.length;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await call("/notifications/test", {
          method: "POST",
          json: { channel: "webhook" },
        });
        expect(response.status).toBe(200);
        const body = testNotificationResultSchema.parse(await response.json());
        expect(
          body.deliveries.find((delivery) => delivery.channel === "webhook"),
        ).toMatchObject({ sent: true });
      }
      expect(webhookFetch.calls.length).toBe(before + 2);
    });

    test("sends a test email through the email channel", async () => {
      const before = emailFetch.calls.length;
      const response = await call("/notifications/test", {
        method: "POST",
        json: { channel: "email" },
      });
      expect(response.status).toBe(200);
      const body = testNotificationResultSchema.parse(await response.json());
      expect(
        body.deliveries.find((delivery) => delivery.channel === "email"),
      ).toMatchObject({ sent: true });
      expect(emailFetch.calls.length).toBe(before + 1);
    });

    test("an unconfigured channel is 409 CHANNEL_NOT_CONFIGURED", async () => {
      await expectError(
        await call("/notifications/test", {
          method: "POST",
          json: { channel: "mobile" },
        }),
        409,
        "CHANNEL_NOT_CONFIGURED",
      );
    });

    test("an unknown channel is 400", async () => {
      await expectError(
        await call("/notifications/test", {
          method: "POST",
          json: { channel: "sms" },
        }),
        400,
      );
    });

    test("without a dispatcher, answers 503 NOTIFICATIONS_NOT_CONFIGURED", async () => {
      await expectError(
        await call(
          "/notifications/test",
          { method: "POST", json: { channel: "webhook" } },
          unwiredApp,
        ),
        503,
        "NOTIFICATIONS_NOT_CONFIGURED",
      );
    });
  });

  describe("history", () => {
    const COUNT = 60;
    const BASE_MS = Date.parse("2026-11-01T00:00:00.000Z");
    /** lastSeenAt per event index; deliberately not the insertion or firstSeen order. */
    const lastSeenMinutes = (index: number) => (index * 37) % COUNT;
    let expectedOrder: string[] = [];

    function payload(index: number): NotificationPayload {
      return {
        type: "backup_failed",
        severity: "error",
        subjectKey: `subject-${index}`,
        title: `Event ${index}`,
        message: `message ${index}`,
      };
    }

    beforeAll(async () => {
      await db.execute(sql`TRUNCATE TABLE ${notificationEvents}`);
      const rows = Array.from({ length: COUNT }, (_, index) => ({
        id: crypto.randomUUID(),
        eventKey: `history:${index}`,
        type: "backup_failed" as const,
        severity: "error" as const,
        firstSeenAt: new Date(BASE_MS - index * 60_000),
        lastSeenAt: new Date(BASE_MS + lastSeenMinutes(index) * 60_000),
        lastSentAt: null,
        sendCount: 1,
        suppressedCount: 0,
        lastPayload: payload(index),
      }));
      await db.insert(notificationEvents).values(rows);
      expectedOrder = [...rows]
        .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
        .map((row) => row.id);
    });

    async function history(query = ""): Promise<string[]> {
      const response = await call(`/notifications/history${query}`);
      expect(response.status).toBe(200);
      return notificationHistorySchema
        .parse(await response.json())
        .value.map((event) => event.id);
    }

    test("defaults to the 50 most recently seen, newest first", async () => {
      expect(await history()).toEqual(expectedOrder.slice(0, 50));
    });

    test("honours a smaller limit", async () => {
      expect(await history("?limit=3")).toEqual(expectedOrder.slice(0, 3));
    });

    test("limit 1 answers only the most recently seen event", async () => {
      expect(await history("?limit=1")).toEqual(expectedOrder.slice(0, 1));
    });

    test("limit 200 answers everything there is", async () => {
      expect(await history("?limit=200")).toEqual(expectedOrder);
    });

    test("refuses a limit of 0, 201 or one that is not a number", async () => {
      for (const limit of ["0", "201", "abc", "-5", "2.5"]) {
        const response = await call(`/notifications/history?limit=${limit}`);
        expect({ limit, status: response.status }).toEqual({
          limit,
          status: 400,
        });
      }
    });

    test("carries the stored payload", async () => {
      const response = await call("/notifications/history?limit=1");
      const [first] = notificationHistorySchema.parse(
        await response.json(),
      ).value;
      expect(first?.lastPayload?.type).toBe("backup_failed");
      expect(first?.eventKey.startsWith("history:")).toBe(true);
    });
  });
});
