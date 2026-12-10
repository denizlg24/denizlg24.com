import { describe, expect, it } from "bun:test";

import {
  type AlertmanagerAlert,
  type AlertmanagerWebhook,
  alertmanagerWebhookSchema,
} from "./alertmanager";

function alert(overrides: Partial<AlertmanagerAlert> = {}): AlertmanagerAlert {
  return {
    status: "firing",
    labels: {
      alertname: "HostDiskFilling",
      severity: "page",
      instance: "pi-cloud:9100",
      job: "node",
      mountpoint: "/",
      device: "/dev/nvme0n1p2",
    },
    annotations: {
      summary: "Root disk above 90%",
      description: "/ on pi-cloud is 91.4% full",
    },
    startsAt: "2026-12-03T09:58:12.345Z",
    endsAt: "0001-01-01T00:00:00Z",
    generatorURL: "http://prometheus:9090/graph?g0.expr=disk",
    fingerprint: "a1b2c3d4e5f60718",
    ...overrides,
  };
}

function webhook(
  overrides: Partial<AlertmanagerWebhook> = {},
): AlertmanagerWebhook {
  return {
    version: "4",
    groupKey: '{}:{alertname="HostDiskFilling"}',
    truncatedAlerts: 0,
    status: "firing",
    receiver: "api",
    groupLabels: { alertname: "HostDiskFilling" },
    commonLabels: { alertname: "HostDiskFilling", severity: "page" },
    commonAnnotations: { summary: "Root disk above 90%" },
    externalURL: "http://alertmanager:9093",
    alerts: [alert()],
    ...overrides,
  };
}

function withoutKey(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

describe("alertmanagerWebhookSchema", () => {
  it("accepts a complete v4 payload", () => {
    const input = webhook();
    const parsed = alertmanagerWebhookSchema.safeParse(input);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual(input);
  });

  it("accepts a resolved group with a resolved alert", () => {
    const input = webhook({
      status: "resolved",
      alerts: [alert({ status: "resolved", endsAt: "2026-12-03T10:12:00Z" })],
    });
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(true);
  });

  it("accepts a payload without externalURL and truncatedAlerts", () => {
    const input = withoutKey(
      withoutKey(webhook(), "externalURL"),
      "truncatedAlerts",
    );
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(true);
  });

  it("accepts an alert without endsAt and generatorURL", () => {
    const bare = withoutKey(withoutKey(alert(), "endsAt"), "generatorURL");
    const input = { ...webhook(), alerts: [bare] };
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(true);
  });

  it("accepts empty label and annotation sets", () => {
    const input = webhook({
      groupLabels: {},
      commonLabels: {},
      commonAnnotations: {},
      alerts: [alert({ labels: {}, annotations: {} })],
    });
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(true);
  });

  it('rejects a version other than "4"', () => {
    for (const version of ["3", "5", "", 4]) {
      const input = { ...webhook(), version };
      expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(false);
    }
  });

  it("rejects a missing version", () => {
    const input = withoutKey(webhook(), "version");
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(false);
  });

  for (const field of [
    "groupKey",
    "status",
    "receiver",
    "groupLabels",
    "commonLabels",
    "commonAnnotations",
    "alerts",
  ]) {
    it(`rejects a payload missing ${field}`, () => {
      const input = withoutKey(webhook(), field);
      expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(false);
    });
  }

  for (const field of [
    "status",
    "labels",
    "annotations",
    "startsAt",
    "fingerprint",
  ]) {
    it(`rejects an alert missing ${field}`, () => {
      const input = { ...webhook(), alerts: [withoutKey(alert(), field)] };
      expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(false);
    });
  }

  it("rejects a group status other than firing or resolved", () => {
    const input = { ...webhook(), status: "pending" };
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(false);
  });

  it("rejects an alert status other than firing or resolved", () => {
    const input = {
      ...webhook(),
      alerts: [{ ...alert(), status: "silenced" }],
    };
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(false);
  });

  it("rejects a non-string label value", () => {
    const input = {
      ...webhook(),
      alerts: [{ ...alert(), labels: { alertname: "X", count: 3 } }],
    };
    expect(alertmanagerWebhookSchema.safeParse(input).success).toBe(false);
  });

  it("accepts exactly 500 alerts", () => {
    const alerts = Array.from({ length: 500 }, (_, index) =>
      alert({ fingerprint: `fp${index}` }),
    );
    expect(
      alertmanagerWebhookSchema.safeParse(webhook({ alerts })).success,
    ).toBe(true);
  });

  it("rejects 501 alerts", () => {
    const alerts = Array.from({ length: 501 }, (_, index) =>
      alert({ fingerprint: `fp${index}` }),
    );
    expect(
      alertmanagerWebhookSchema.safeParse(webhook({ alerts })).success,
    ).toBe(false);
  });
});
