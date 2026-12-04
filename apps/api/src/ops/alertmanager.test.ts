import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import {
  ALERTMANAGER_WEBHOOK_MAX_BYTES,
  type AlertmanagerAlert,
  type AlertmanagerWebhook,
  alertmanagerWebhookResultSchema,
  apiErrorResponseSchema,
  type NotificationChannel,
  type NotificationPayload,
} from "@repo/schemas/cloud";
import { Hono } from "hono";

import { alertmanagerRoutes, toNotificationPayload } from "./alertmanager";
import {
  type NotificationClaimStore,
  NotificationDispatcher,
  type Notifier,
} from "./notifications";

const TOKEN = "am-hook-secret-4f9e1c7d";
const PATH = "/api/ops/alertmanager/webhook";
const T0 = new Date("2026-12-03T10:00:00.000Z");
const HOUR = 3_600_000;

function alert(overrides: Partial<AlertmanagerAlert> = {}): AlertmanagerAlert {
  return {
    status: "firing",
    labels: { alertname: "HostDiskFilling", severity: "page" },
    annotations: {
      summary: "Root disk above 90%",
      description: "/ on pi-cloud is 91.4% full",
    },
    startsAt: "2026-12-03T09:58:12.345Z",
    endsAt: "0001-01-01T00:00:00Z",
    generatorURL: "http://prometheus:9090/graph",
    fingerprint: "a1b2c3d4e5f60718",
    ...overrides,
  };
}

function webhook(
  alerts: AlertmanagerAlert[],
  overrides: Partial<AlertmanagerWebhook> = {},
): AlertmanagerWebhook {
  return {
    version: "4",
    groupKey: '{}:{alertname="HostDiskFilling"}',
    truncatedAlerts: 0,
    status: alerts.some((entry) => entry.status === "firing")
      ? "firing"
      : "resolved",
    receiver: "api",
    groupLabels: {},
    commonLabels: {},
    commonAnnotations: {},
    externalURL: "http://alertmanager:9093",
    alerts,
    ...overrides,
  };
}

/** The persisted cooldown semantics of the claim store, held in memory. */
function memoryClaims(fail = false): NotificationClaimStore {
  const lastSent = new Map<string, number>();
  return {
    async claim(eventKey, _payload, now, cooldownMs) {
      if (fail) throw new Error("postgres is down");
      const sent = lastSent.get(eventKey);
      return sent === undefined || now.getTime() - sent >= cooldownMs;
    },
    async markSent(eventKey, now) {
      lastSent.set(eventKey, now.getTime());
    },
  };
}

type Outcome = "ok" | "not-sent" | "throw";

function recordingNotifier(
  channel: NotificationChannel,
  outcomes: Outcome[] = [],
): Notifier & { calls: NotificationPayload[] } {
  const calls: NotificationPayload[] = [];
  return {
    calls,
    channel,
    enabled: true,
    async send(input) {
      calls.push(input);
      const outcome = outcomes.shift() ?? "ok";
      if (outcome === "throw") throw new Error(`${channel} unreachable`);
      return outcome === "ok";
    },
  };
}

interface Harness {
  app: Hono;
  mobile: ReturnType<typeof recordingNotifier>;
  email: ReturnType<typeof recordingNotifier>;
  webhookChannel: ReturnType<typeof recordingNotifier>;
  recorded: NotificationPayload[];
}

function harness(
  options: {
    token?: string | undefined;
    mobileOutcomes?: Outcome[];
    claimsFail?: boolean;
  } = {},
): Harness {
  const mobile = recordingNotifier("mobile", options.mobileOutcomes);
  const email = recordingNotifier("email");
  const webhookChannel = recordingNotifier("webhook");
  const recorded: NotificationPayload[] = [];
  const dispatcher = new NotificationDispatcher({
    claims: memoryClaims(options.claimsFail),
    notifiers: [email, webhookChannel, mobile],
    now: () => new Date(),
  });
  const app = new Hono();
  app.route(
    "/api/ops/alertmanager",
    alertmanagerRoutes({
      token: "token" in options ? options.token : TOKEN,
      notifications: {
        dispatch(payload, dispatchOptions) {
          recorded.push(payload);
          return dispatcher.dispatch(payload, dispatchOptions);
        },
      },
    }),
  );
  return { app, mobile, email, webhookChannel, recorded };
}

function post(
  app: Hono,
  body: BodyInit,
  headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` },
): Promise<Response> {
  return Promise.resolve(
    app.request(PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
  );
}

function deliver(app: Hono, payload: AlertmanagerWebhook): Promise<Response> {
  return post(app, JSON.stringify(payload));
}

async function errorOf(
  response: Response,
): Promise<{ status: number; code: string; text: string }> {
  const text = await response.text();
  const parsed = apiErrorResponseSchema.parse(JSON.parse(text));
  return { status: response.status, code: parsed.error.code, text };
}

async function resultOf(response: Response) {
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toContain(TOKEN);
  return alertmanagerWebhookResultSchema.parse(JSON.parse(text));
}

beforeEach(() => {
  setSystemTime(T0);
});

afterEach(() => {
  setSystemTime();
});

describe("POST /api/ops/alertmanager/webhook authentication", () => {
  it("answers 503 ALERTMANAGER_WEBHOOK_DISABLED when no token is configured", async () => {
    const { app, recorded } = harness({ token: undefined });
    const error = await errorOf(await deliver(app, webhook([alert()])));
    expect(error.status).toBe(503);
    expect(error.code).toBe("ALERTMANAGER_WEBHOOK_DISABLED");
    expect(recorded).toHaveLength(0);
  });

  it("answers 401 ALERTMANAGER_UNAUTHORIZED without an authorization header", async () => {
    const { app, recorded } = harness();
    const error = await errorOf(
      await post(app, JSON.stringify(webhook([alert()])), {}),
    );
    expect(error.status).toBe(401);
    expect(error.code).toBe("ALERTMANAGER_UNAUTHORIZED");
    expect(recorded).toHaveLength(0);
  });

  for (const [label, header] of [
    ["a wrong token", "Bearer not-the-token"],
    ["the token with a suffix", `Bearer ${TOKEN}x`],
    ["a prefix of the token", `Bearer ${TOKEN.slice(0, -1)}`],
    ["the token under another scheme", `Basic ${TOKEN}`],
    ["the bare token", TOKEN],
    ["an empty bearer", "Bearer "],
  ] as const) {
    it(`answers 401 ALERTMANAGER_UNAUTHORIZED for ${label}`, async () => {
      const { app, recorded, mobile } = harness();
      const error = await errorOf(
        await post(app, JSON.stringify(webhook([alert()])), {
          authorization: header,
        }),
      );
      expect(error.status).toBe(401);
      expect(error.code).toBe("ALERTMANAGER_UNAUTHORIZED");
      expect(error.text).not.toContain(TOKEN);
      expect(recorded).toHaveLength(0);
      expect(mobile.calls).toHaveLength(0);
    });
  }

  it("never echoes the token in any response body", async () => {
    const bodies: string[] = [];
    const { app } = harness();
    bodies.push(await (await deliver(app, webhook([alert()]))).text());
    bodies.push(await (await post(app, "{not json")).text());
    bodies.push(
      await (await post(app, JSON.stringify({ version: "3" }))).text(),
    );
    bodies.push(
      await (
        await post(app, "{}", { authorization: `Bearer ${TOKEN}-wrong` })
      ).text(),
    );
    const failing = harness({ claimsFail: true });
    bodies.push(await (await deliver(failing.app, webhook([alert()]))).text());
    for (const body of bodies) expect(body).not.toContain(TOKEN);
  });
});

describe("POST /api/ops/alertmanager/webhook body handling", () => {
  it("answers 413 PAYLOAD_TOO_LARGE when Content-Length exceeds 512 KiB", async () => {
    const { app, recorded } = harness();
    const body = JSON.stringify(webhook([alert()]));
    const error = await errorOf(
      await post(app, body, {
        authorization: `Bearer ${TOKEN}`,
        "content-length": String(ALERTMANAGER_WEBHOOK_MAX_BYTES + 1),
      }),
    );
    expect(error.status).toBe(413);
    expect(error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(recorded).toHaveLength(0);
  });

  it("answers 413 PAYLOAD_TOO_LARGE for a streamed body over 512 KiB with no Content-Length", async () => {
    const { app, recorded } = harness();
    const json = JSON.stringify(webhook([alert()]));
    const padded =
      json + " ".repeat(ALERTMANAGER_WEBHOOK_MAX_BYTES + 1 - json.length);
    const bytes = new TextEncoder().encode(padded);
    expect(bytes.byteLength).toBe(ALERTMANAGER_WEBHOOK_MAX_BYTES + 1);
    const chunk = 64 * 1_024;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
          controller.enqueue(bytes.slice(offset, offset + chunk));
        }
        controller.close();
      },
    });
    const request = new Request(`http://localhost${PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
      },
      body: stream,
    });
    expect(request.headers.get("content-length")).toBeNull();
    const error = await errorOf(await app.request(request));
    expect(error.status).toBe(413);
    expect(error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(recorded).toHaveLength(0);
  });

  it("answers 413 for an oversized body even when Content-Length understates it", async () => {
    const { app, recorded } = harness();
    const json = JSON.stringify(webhook([alert()]));
    const padded =
      json + " ".repeat(ALERTMANAGER_WEBHOOK_MAX_BYTES + 10 - json.length);
    const response = await post(app, padded, {
      authorization: `Bearer ${TOKEN}`,
      "content-length": "100",
    });
    // The header may make the body unreadable past 100 bytes; either way the
    // oversized payload must not be processed as a valid delivery.
    expect(response.status).not.toBe(200);
    expect(recorded).toHaveLength(0);
  });

  it("accepts a body of exactly 512 KiB", async () => {
    const { app, recorded } = harness();
    const json = JSON.stringify(
      webhook([alert({ labels: { severity: "warn" } })]),
    );
    const padded =
      json + " ".repeat(ALERTMANAGER_WEBHOOK_MAX_BYTES - json.length);
    expect(new TextEncoder().encode(padded).byteLength).toBe(
      ALERTMANAGER_WEBHOOK_MAX_BYTES,
    );
    const result = await resultOf(await post(app, padded));
    expect(result.alerts).toBe(1);
    expect(recorded).toHaveLength(1);
  });

  it("answers 400 INVALID_JSON for malformed JSON", async () => {
    const { app, recorded } = harness();
    const error = await errorOf(await post(app, '{"version":"4",'));
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_JSON");
    expect(recorded).toHaveLength(0);
  });

  it("answers 400 INVALID_JSON for an empty body", async () => {
    const { app } = harness();
    const error = await errorOf(await post(app, ""));
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_JSON");
  });

  it("answers 400 INVALID_PAYLOAD for a version 3 payload", async () => {
    const { app, recorded } = harness();
    const payload = { ...webhook([alert()]), version: "3" };
    const error = await errorOf(await post(app, JSON.stringify(payload)));
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_PAYLOAD");
    expect(recorded).toHaveLength(0);
  });

  it("answers 400 INVALID_PAYLOAD for an alert missing its fingerprint", async () => {
    const { app, recorded } = harness();
    const { fingerprint: _dropped, ...bare } = alert();
    const payload = { ...webhook([]), alerts: [bare] };
    const error = await errorOf(await post(app, JSON.stringify(payload)));
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_PAYLOAD");
    expect(recorded).toHaveLength(0);
  });

  it("answers 400 INVALID_PAYLOAD for 501 alerts and records none of them", async () => {
    const { app, recorded } = harness();
    const alerts = Array.from({ length: 501 }, (_, index) =>
      alert({ fingerprint: `fp-${index}`, labels: { severity: "warn" } }),
    );
    const error = await errorOf(await deliver(app, webhook(alerts)));
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_PAYLOAD");
    expect(recorded).toHaveLength(0);
  });

  it("answers 400 INVALID_PAYLOAD for a JSON array", async () => {
    const { app } = harness();
    const error = await errorOf(await post(app, "[]"));
    expect(error.status).toBe(400);
    expect(error.code).toBe("INVALID_PAYLOAD");
  });
});

describe("toNotificationPayload", () => {
  it("maps a firing page alert to an error metric_rule", () => {
    const payload = toNotificationPayload(
      alert({
        labels: { alertname: "ApiDown", severity: "page" },
        annotations: {
          summary: "API is down",
          description: "No scrape for 2m",
        },
      }),
    );
    expect(payload.type).toBe("metric_rule");
    expect(payload.severity).toBe("error");
    expect(payload.title).toBe("API is down");
    expect(payload.message).toBe("No scrape for 2m");
  });

  it("maps a firing warn alert to a warn metric_rule", () => {
    const payload = toNotificationPayload(
      alert({ labels: { alertname: "DiskFilling", severity: "warn" } }),
    );
    expect(payload.type).toBe("metric_rule");
    expect(payload.severity).toBe("warn");
  });

  it("maps a firing alert of any other severity to warn", () => {
    const labelSets: Record<string, string>[] = [
      { alertname: "X", severity: "critical" },
      { alertname: "X", severity: "info" },
      { alertname: "X" },
    ];
    for (const labels of labelSets) {
      expect(toNotificationPayload(alert({ labels })).severity).toBe("warn");
    }
  });

  it("maps a resolved alert to an info metric_rule_resolved with a Resolved: title", () => {
    for (const severity of ["page", "warn"]) {
      const payload = toNotificationPayload(
        alert({
          status: "resolved",
          labels: { alertname: "ApiDown", severity },
          annotations: { summary: "API is down", description: "Back after 4m" },
        }),
      );
      expect(payload.type).toBe("metric_rule_resolved");
      expect(payload.severity).toBe("info");
      expect(payload.title).toBe("Resolved: API is down");
      expect(payload.message).toBe("Back after 4m");
    }
  });

  it("carries alertname, severity, instance, job, mountpoint and device in details", () => {
    const payload = toNotificationPayload(
      alert({
        labels: {
          alertname: "HostDiskFilling",
          severity: "page",
          instance: "pi-cloud:9100",
          job: "node",
          mountpoint: "/srv/hdd",
          device: "/dev/sda1",
        },
      }),
    );
    expect(payload.details).toMatchObject({
      alertname: "HostDiskFilling",
      severity: "page",
      instance: "pi-cloud:9100",
      job: "node",
      mountpoint: "/srv/hdd",
      device: "/dev/sda1",
    });
  });

  it("omits instance, job, mountpoint and device when the labels lack them", () => {
    const payload = toNotificationPayload(
      alert({ labels: { alertname: "ApiErrorRate", severity: "warn" } }),
    );
    expect(payload.details).toMatchObject({
      alertname: "ApiErrorRate",
      severity: "warn",
    });
    for (const key of ["instance", "job", "mountpoint", "device"]) {
      expect(payload.details).not.toHaveProperty(key);
    }
  });
});

describe("POST /api/ops/alertmanager/webhook recording and push", () => {
  it("records every alert, page and warn alike", async () => {
    const { app, recorded } = harness();
    const alerts = [
      alert({
        fingerprint: "fp-page",
        labels: { alertname: "A", severity: "page" },
      }),
      alert({
        fingerprint: "fp-warn",
        labels: { alertname: "B", severity: "warn" },
      }),
      alert({ fingerprint: "fp-none", labels: { alertname: "C" } }),
    ];
    const result = await resultOf(await deliver(app, webhook(alerts)));
    expect(result.alerts).toBe(3);
    expect(result.recorded).toBe(3);
    expect(
      recorded.map((payload) => payload.details?.alertname).sort(),
    ).toEqual(["A", "B", "C"]);
  });

  it("records the mapped type, severity, title and message", async () => {
    const { app, recorded } = harness();
    const alerts = [
      alert({
        fingerprint: "fp-1",
        labels: { alertname: "ApiDown", severity: "page", job: "api" },
        annotations: {
          summary: "API is down",
          description: "No scrape for 2m",
        },
      }),
      alert({
        fingerprint: "fp-2",
        status: "resolved",
        labels: { alertname: "Swap", severity: "warn" },
        annotations: { summary: "Swap in use", description: "Cleared" },
      }),
    ];
    await resultOf(await deliver(app, webhook(alerts)));
    const byName = new Map(
      recorded.map((payload) => [payload.details?.alertname, payload]),
    );
    expect(byName.get("ApiDown")).toMatchObject({
      type: "metric_rule",
      severity: "error",
      title: "API is down",
      message: "No scrape for 2m",
      details: { alertname: "ApiDown", severity: "page", job: "api" },
    });
    expect(byName.get("Swap")).toMatchObject({
      type: "metric_rule_resolved",
      severity: "info",
      title: "Resolved: Swap in use",
      message: "Cleared",
    });
  });

  it("takes each alert's own status, not the group's", async () => {
    const { app, recorded } = harness();
    const alerts = [
      alert({
        fingerprint: "fp-a",
        labels: { alertname: "Firing", severity: "warn" },
      }),
      alert({
        fingerprint: "fp-b",
        status: "resolved",
        labels: { alertname: "Cleared", severity: "warn" },
      }),
    ];
    await resultOf(await deliver(app, webhook(alerts, { status: "firing" })));
    const types = new Map(
      recorded.map((payload) => [payload.details?.alertname, payload.type]),
    );
    expect(types.get("Firing")).toBe("metric_rule");
    expect(types.get("Cleared")).toBe("metric_rule_resolved");
  });

  it("pushes a firing page alert to the phone", async () => {
    const { app, mobile } = harness();
    const result = await resultOf(await deliver(app, webhook([alert()])));
    expect(mobile.calls).toHaveLength(1);
    expect(mobile.calls[0]?.title).toBe("Root disk above 90%");
    expect(result).toEqual({
      alerts: 1,
      recorded: 1,
      pushed: 1,
      duplicates: 0,
    });
  });

  it("pushes a resolved page alert to the phone", async () => {
    const { app, mobile } = harness();
    const result = await resultOf(
      await deliver(app, webhook([alert({ status: "resolved" })])),
    );
    expect(mobile.calls).toHaveLength(1);
    expect(mobile.calls[0]?.title).toBe("Resolved: Root disk above 90%");
    expect(result).toEqual({
      alerts: 1,
      recorded: 1,
      pushed: 1,
      duplicates: 0,
    });
  });

  it("keeps warn and unlabelled alerts off the phone", async () => {
    const { app, mobile } = harness();
    const alerts = [
      alert({
        fingerprint: "fp-w",
        labels: { alertname: "W", severity: "warn" },
      }),
      alert({
        fingerprint: "fp-wr",
        status: "resolved",
        labels: { alertname: "WR", severity: "warn" },
      }),
      alert({
        fingerprint: "fp-c",
        labels: { alertname: "C", severity: "critical" },
      }),
      alert({ fingerprint: "fp-n", labels: { alertname: "N" } }),
    ];
    const result = await resultOf(await deliver(app, webhook(alerts)));
    expect(mobile.calls).toHaveLength(0);
    expect(result).toEqual({
      alerts: 4,
      recorded: 4,
      pushed: 0,
      duplicates: 0,
    });
  });

  it("never uses the email or webhook channels", async () => {
    const { app, email, webhookChannel } = harness();
    const alerts = [
      alert({ fingerprint: "fp-p" }),
      alert({
        fingerprint: "fp-w",
        labels: { alertname: "W", severity: "warn" },
      }),
      alert({ fingerprint: "fp-r", status: "resolved" }),
    ];
    await resultOf(await deliver(app, webhook(alerts)));
    expect(email.calls).toHaveLength(0);
    expect(webhookChannel.calls).toHaveLength(0);
  });

  it("counts a mixed delivery: two pages pushed, one warn recorded only", async () => {
    const { app, mobile } = harness();
    const alerts = [
      alert({
        fingerprint: "fp-1",
        labels: { alertname: "ApiDown", severity: "page" },
      }),
      alert({
        fingerprint: "fp-2",
        labels: { alertname: "PgDown", severity: "page" },
      }),
      alert({
        fingerprint: "fp-3",
        labels: { alertname: "Swap", severity: "warn" },
      }),
    ];
    const result = await resultOf(await deliver(app, webhook(alerts)));
    expect(mobile.calls).toHaveLength(2);
    expect(result).toEqual({
      alerts: 3,
      recorded: 3,
      pushed: 2,
      duplicates: 0,
    });
  });

  it("answers zeros for a delivery with no alerts", async () => {
    const { app, mobile } = harness();
    const result = await resultOf(await deliver(app, webhook([])));
    expect(result).toEqual({
      alerts: 0,
      recorded: 0,
      pushed: 0,
      duplicates: 0,
    });
    expect(mobile.calls).toHaveLength(0);
  });
});

describe("POST /api/ops/alertmanager/webhook idempotency", () => {
  it("does not push a repeat delivery of an already-pushed alert, and counts it a duplicate", async () => {
    const { app, mobile } = harness();
    await resultOf(await deliver(app, webhook([alert()])));
    setSystemTime(new Date(T0.getTime() + 5 * 60_000));
    const repeat = await resultOf(await deliver(app, webhook([alert()])));
    expect(mobile.calls).toHaveLength(1);
    expect(repeat).toEqual({
      alerts: 1,
      recorded: 1,
      pushed: 0,
      duplicates: 1,
    });
  });

  it("still records a repeat delivery in the history", async () => {
    const { app, recorded } = harness();
    await resultOf(await deliver(app, webhook([alert()])));
    setSystemTime(new Date(T0.getTime() + 5 * 60_000));
    await resultOf(await deliver(app, webhook([alert()])));
    expect(recorded).toHaveLength(2);
  });

  it("still treats a repeat as a duplicate just inside six hours", async () => {
    const { app, mobile } = harness();
    await resultOf(await deliver(app, webhook([alert()])));
    setSystemTime(new Date(T0.getTime() + 6 * HOUR - 60_000));
    const repeat = await resultOf(await deliver(app, webhook([alert()])));
    expect(mobile.calls).toHaveLength(1);
    expect(repeat.duplicates).toBe(1);
  });

  it("pushes the same alert again once six hours have passed", async () => {
    const { app, mobile } = harness();
    await resultOf(await deliver(app, webhook([alert()])));
    setSystemTime(new Date(T0.getTime() + 7 * HOUR));
    const repeat = await resultOf(await deliver(app, webhook([alert()])));
    expect(mobile.calls).toHaveLength(2);
    expect(repeat).toEqual({
      alerts: 1,
      recorded: 1,
      pushed: 1,
      duplicates: 0,
    });
  });

  it("retries a push that was not delivered", async () => {
    const { app, mobile } = harness({ mobileOutcomes: ["not-sent", "ok"] });
    const first = await resultOf(await deliver(app, webhook([alert()])));
    expect(first).toEqual({ alerts: 1, recorded: 1, pushed: 0, duplicates: 0 });
    setSystemTime(new Date(T0.getTime() + 60_000));
    const second = await resultOf(await deliver(app, webhook([alert()])));
    expect(mobile.calls).toHaveLength(2);
    expect(second).toEqual({
      alerts: 1,
      recorded: 1,
      pushed: 1,
      duplicates: 0,
    });
  });

  it("retries a push whose channel threw", async () => {
    const { app, mobile } = harness({ mobileOutcomes: ["throw", "ok"] });
    const first = await resultOf(await deliver(app, webhook([alert()])));
    expect(first.pushed).toBe(0);
    expect(first.duplicates).toBe(0);
    setSystemTime(new Date(T0.getTime() + 60_000));
    const second = await resultOf(await deliver(app, webhook([alert()])));
    expect(mobile.calls).toHaveLength(2);
    expect(second.pushed).toBe(1);
  });

  it("pushes the resolution of an alert that was pushed firing", async () => {
    const { app, mobile } = harness();
    await resultOf(await deliver(app, webhook([alert()])));
    setSystemTime(new Date(T0.getTime() + 10 * 60_000));
    const resolved = await resultOf(
      await deliver(
        app,
        webhook([
          alert({ status: "resolved", endsAt: "2026-12-03T10:09:00Z" }),
        ]),
      ),
    );
    expect(mobile.calls).toHaveLength(2);
    expect(mobile.calls[1]?.type).toBe("metric_rule_resolved");
    expect(resolved).toEqual({
      alerts: 1,
      recorded: 1,
      pushed: 1,
      duplicates: 0,
    });
  });

  it("pushes a new firing of the same fingerprint with a different startsAt", async () => {
    const { app, mobile } = harness();
    await resultOf(await deliver(app, webhook([alert()])));
    setSystemTime(new Date(T0.getTime() + 30 * 60_000));
    const refired = await resultOf(
      await deliver(
        app,
        webhook([alert({ startsAt: "2026-12-03T10:25:00Z" })]),
      ),
    );
    expect(mobile.calls).toHaveLength(2);
    expect(refired).toEqual({
      alerts: 1,
      recorded: 1,
      pushed: 1,
      duplicates: 0,
    });
  });

  it("keeps different fingerprints independent", async () => {
    const { app, mobile } = harness();
    await resultOf(
      await deliver(app, webhook([alert({ fingerprint: "fp-x" })])),
    );
    const other = await resultOf(
      await deliver(app, webhook([alert({ fingerprint: "fp-y" })])),
    );
    expect(mobile.calls).toHaveLength(2);
    expect(other.duplicates).toBe(0);
  });

  it("counts duplicates and new pushes separately within one delivery", async () => {
    const { app, mobile } = harness();
    await resultOf(
      await deliver(app, webhook([alert({ fingerprint: "fp-old" })])),
    );
    const mixed = await resultOf(
      await deliver(
        app,
        webhook([
          alert({ fingerprint: "fp-old" }),
          alert({ fingerprint: "fp-new" }),
          alert({
            fingerprint: "fp-warn",
            labels: { alertname: "W", severity: "warn" },
          }),
        ]),
      ),
    );
    expect(mobile.calls).toHaveLength(2);
    expect(mixed).toEqual({ alerts: 3, recorded: 3, pushed: 1, duplicates: 1 });
  });
});

describe("POST /api/ops/alertmanager/webhook record failures", () => {
  it("answers 500 RECORD_FAILED when the history store fails", async () => {
    const { app, mobile } = harness({ claimsFail: true });
    const error = await errorOf(await deliver(app, webhook([alert()])));
    expect(error.status).toBe(500);
    expect(error.code).toBe("RECORD_FAILED");
    expect(mobile.calls).toHaveLength(0);
  });

  it("answers 500 RECORD_FAILED when recording any one alert fails", async () => {
    let calls = 0;
    const app = new Hono();
    app.route(
      "/api/ops/alertmanager",
      alertmanagerRoutes({
        token: TOKEN,
        notifications: {
          async dispatch() {
            calls += 1;
            if (calls === 2) throw new Error("insert failed");
            return { suppressed: false, deliveries: [] };
          },
        },
      }),
    );
    const alerts = [
      alert({
        fingerprint: "fp-1",
        labels: { alertname: "A", severity: "warn" },
      }),
      alert({
        fingerprint: "fp-2",
        labels: { alertname: "B", severity: "warn" },
      }),
      alert({
        fingerprint: "fp-3",
        labels: { alertname: "C", severity: "warn" },
      }),
    ];
    const error = await errorOf(await deliver(app, webhook(alerts)));
    expect(error.status).toBe(500);
    expect(error.code).toBe("RECORD_FAILED");
    expect(error.text).not.toContain(TOKEN);
  });
});
