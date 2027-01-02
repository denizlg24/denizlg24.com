import { describe, expect, test } from "bun:test";
import {
  DASHBOARD_NOTIFICATION_KINDS,
  DASHBOARD_NOTIFICATIONS,
  mobileNotifyInputSchema,
  notificationEnabled,
  resolveMobileNotify,
} from "./dashboard-notifications";

describe("dashboard notifications", () => {
  test("every kind has a spec", () => {
    for (const kind of DASHBOARD_NOTIFICATION_KINDS) {
      expect(DASHBOARD_NOTIFICATIONS[kind].label.length).toBeGreaterThan(0);
    }
  });

  test("a missing toggle means the kind's default", () => {
    expect(notificationEnabled(undefined, "task_finished")).toBe(false);
    expect(notificationEnabled({}, "order_filled")).toBe(true);
    expect(notificationEnabled({ order_filled: false }, "order_filled")).toBe(
      false,
    );
  });

  test("cloud types map onto kinds, noise maps to nothing", () => {
    expect(resolveMobileNotify({ cloudType: "container_oom" })).toEqual({
      kind: "container_unhealthy",
    });
    expect(resolveMobileNotify({ cloudType: "metric_rule_resolved" })).toEqual({
      kind: "metric_alert",
      level: "passive",
    });
    expect(resolveMobileNotify({ cloudType: "backup_completed" })).toBeNull();
    expect(resolveMobileNotify({ kind: "incident", level: "passive" })).toEqual(
      {
        kind: "incident",
        level: "passive",
      },
    );
  });

  test.each(["synthesis_finished", "synthesis_failed"] as const)(
    "%s reaches the phone as a finished synthesis, under Infra",
    (cloudType) => {
      const input = mobileNotifyInputSchema.parse({
        cloudType,
        title: "blinky synth",
        dedupeKey: "k",
      });
      const resolved = resolveMobileNotify(input);
      expect(resolved?.kind).toBe("synthesis_done");
      expect(DASHBOARD_NOTIFICATIONS.synthesis_done.group).toBe("Infra");
    },
  );

  test.each(["host_job_finished", "host_job_failed"] as const)(
    "%s reaches the phone as an ended job",
    (cloudType) => {
      const input = mobileNotifyInputSchema.parse({
        cloudType,
        title: "Nightly regression",
        dedupeKey: "k",
      });
      expect(resolveMobileNotify(input)?.kind).toBe("host_job_done");
    },
  );

  test("a request names a kind or a cloud type, and links stay in the app", () => {
    expect(
      mobileNotifyInputSchema.safeParse({ title: "x", dedupeKey: "k" }).success,
    ).toBe(false);
    expect(
      mobileNotifyInputSchema.safeParse({
        kind: "incident",
        title: "x",
        dedupeKey: "k",
        url: "https://evil.example",
      }).success,
    ).toBe(false);
  });
});
