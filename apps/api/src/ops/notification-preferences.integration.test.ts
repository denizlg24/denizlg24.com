import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createDb } from "@repo/cloud-core";
import { notificationPreferences } from "@repo/cloud-core/db/schema";
import { updateNotificationMatrix } from "@repo/cloud-core/ops";
import type {
  NotificationChannel,
  NotificationDelivery,
  NotificationPayload,
  NotificationType,
} from "@repo/schemas/cloud";
import { sql } from "drizzle-orm";

import {
  databasePreferenceStore,
  type NotificationClaimStore,
  NotificationDispatcher,
  type NotificationPreferenceStore,
  type Notifier,
} from "./notifications";

/**
 * The dispatcher against the real preference matrix. Notifiers and the claim
 * store are fakes; only the preference store touches Postgres, which must be
 * migrated, disposable and named `*_test`.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

function payload(type: NotificationType): NotificationPayload {
  return {
    type,
    severity: type === "deployment_failed" ? "error" : "info",
    subjectKey: `${type}:${crypto.randomUUID()}`,
    title: `${type} happened`,
    message: "details",
  };
}

function openClaims(): NotificationClaimStore {
  return {
    async claim() {
      return true;
    },
    async markSent() {},
  };
}

function fakeNotifier(
  channel: NotificationChannel,
): Notifier & { calls: NotificationPayload[] } {
  const calls: NotificationPayload[] = [];
  return {
    calls,
    channel,
    enabled: true,
    target: null,
    async send(input) {
      calls.push(input);
      return true;
    },
  };
}

function deliveryFor(
  deliveries: readonly NotificationDelivery[],
  channel: NotificationChannel,
): NotificationDelivery | undefined {
  return deliveries.find((delivery) => delivery.channel === channel);
}

function setup(preferences: NotificationPreferenceStore) {
  const email = fakeNotifier("email");
  const webhook = fakeNotifier("webhook");
  const mobile = fakeNotifier("mobile");
  const dispatcher = new NotificationDispatcher({
    claims: openClaims(),
    notifiers: [email, webhook, mobile],
    preferences,
  });
  return { dispatcher, email, webhook, mobile };
}

describe("NotificationDispatcher with a failing preference store", () => {
  test("delivers on every channel when the preference lookup throws", async () => {
    const throwing: NotificationPreferenceStore = {
      async disabledChannels() {
        throw new Error("preferences unavailable");
      },
    };
    const { dispatcher, email, webhook, mobile } = setup(throwing);

    const result = await dispatcher.dispatch(payload("deployment_failed"));

    expect(result.suppressed).toBe(false);
    for (const channel of ["email", "webhook", "mobile"] as const) {
      expect(deliveryFor(result.deliveries, channel)).toMatchObject({
        enabled: true,
        sent: true,
      });
    }
    expect(email.calls).toHaveLength(1);
    expect(webhook.calls).toHaveLength(1);
    expect(mobile.calls).toHaveLength(1);
  });
});

describeDb("NotificationDispatcher with databasePreferenceStore", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });

  beforeEach(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(sql`TRUNCATE TABLE ${notificationPreferences}`);
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  test("with nothing disabled, every channel delivers", async () => {
    const { dispatcher, email, webhook, mobile } = setup(
      databasePreferenceStore(db),
    );
    const result = await dispatcher.dispatch(payload("deployment_failed"));
    expect(result.deliveries.every((delivery) => delivery.sent)).toBe(true);
    expect(email.calls).toHaveLength(1);
    expect(webhook.calls).toHaveLength(1);
    expect(mobile.calls).toHaveLength(1);
  });

  test("a channel disabled for a type is not sent for it, the others still are", async () => {
    await updateNotificationMatrix(db, { deployment_failed: { email: false } });
    const { dispatcher, email, webhook, mobile } = setup(
      databasePreferenceStore(db),
    );

    const result = await dispatcher.dispatch(payload("deployment_failed"));

    expect(deliveryFor(result.deliveries, "email")).toMatchObject({
      channel: "email",
      enabled: false,
      sent: false,
    });
    expect(deliveryFor(result.deliveries, "webhook")).toMatchObject({
      enabled: true,
      sent: true,
    });
    expect(deliveryFor(result.deliveries, "mobile")).toMatchObject({
      enabled: true,
      sent: true,
    });
    expect(email.calls).toHaveLength(0);
    expect(webhook.calls).toHaveLength(1);
    expect(mobile.calls).toHaveLength(1);
  });

  test("a channel disabled for one type still delivers other types", async () => {
    await updateNotificationMatrix(db, { deployment_failed: { email: false } });
    const { dispatcher, email } = setup(databasePreferenceStore(db));

    const result = await dispatcher.dispatch(payload("production_deployed"));

    expect(deliveryFor(result.deliveries, "email")).toMatchObject({
      enabled: true,
      sent: true,
    });
    expect(email.calls).toHaveLength(1);
  });

  test("several channels disabled for a type are all skipped", async () => {
    await updateNotificationMatrix(db, {
      deployment_failed: { email: false, mobile: false },
    });
    const { dispatcher, email, webhook, mobile } = setup(
      databasePreferenceStore(db),
    );

    const result = await dispatcher.dispatch(payload("deployment_failed"));

    expect(deliveryFor(result.deliveries, "email")).toMatchObject({
      enabled: false,
      sent: false,
    });
    expect(deliveryFor(result.deliveries, "mobile")).toMatchObject({
      enabled: false,
      sent: false,
    });
    expect(email.calls).toHaveLength(0);
    expect(mobile.calls).toHaveLength(0);
    expect(webhook.calls).toHaveLength(1);
  });

  test("a forced dispatch ignores the matrix", async () => {
    await updateNotificationMatrix(db, {
      deployment_failed: { email: false, webhook: false, mobile: false },
    });
    const { dispatcher, email, webhook, mobile } = setup(
      databasePreferenceStore(db),
    );

    const result = await dispatcher.dispatch(payload("deployment_failed"), {
      force: true,
    });

    for (const channel of ["email", "webhook", "mobile"] as const) {
      expect(deliveryFor(result.deliveries, channel)).toMatchObject({
        sent: true,
      });
    }
    expect(email.calls).toHaveLength(1);
    expect(webhook.calls).toHaveLength(1);
    expect(mobile.calls).toHaveLength(1);
  });

  test("re-enabling a channel resumes delivery on it", async () => {
    await updateNotificationMatrix(db, { deployment_failed: { email: false } });
    await updateNotificationMatrix(db, { deployment_failed: { email: true } });
    const { dispatcher, email } = setup(databasePreferenceStore(db));

    await dispatcher.dispatch(payload("deployment_failed"));

    expect(email.calls).toHaveLength(1);
  });

  test("the store reports exactly the disabled channels for a type", async () => {
    await updateNotificationMatrix(db, {
      production_deployed: { webhook: false },
    });
    const store = databasePreferenceStore(db);
    expect([...(await store.disabledChannels("production_deployed"))]).toEqual([
      "webhook",
    ]);
    expect([...(await store.disabledChannels("deployment_failed"))]).toEqual(
      [],
    );
  });
});
