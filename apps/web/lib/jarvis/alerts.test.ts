import { describe, expect, mock, test } from "bun:test";
import type { DashboardNotificationKind } from "@repo/schemas";

process.env.MONGODB_URI ??= "mongodb://127.0.0.1:27017/test";
process.env.MONGO_RESOURCE_URI ??= "mongodb://127.0.0.1:27017/test-resources";

mock.module("server-only", () => ({}));
mock.module("@/lib/mongodb", () => ({ connectDB: async () => {} }));

const { JARVIS_ALERT_KINDS, jarvisAlertUrl } = await import("./alerts");

const QUALIFYING: readonly DashboardNotificationKind[] = [
  "incident",
  "resource_down",
  "margin_call",
  "stop_triggered",
  "triage_urgent",
  "assignment_due",
  "forge_deploy_failed",
  "backup_failed",
  "new_sign_in",
  "credential_changed",
  "sprint_run_failed",
  "task_failed",
];

const NOT_QUALIFYING: readonly DashboardNotificationKind[] = [
  "morning_brief",
  "chat_reply",
  "budget_projected",
  "memory_review",
];

describe("JARVIS_ALERT_KINDS", () => {
  for (const kind of QUALIFYING) {
    test(`a ${kind} push creates a Jarvis alert`, () => {
      expect(JARVIS_ALERT_KINDS.has(kind)).toBe(true);
    });
  }

  for (const kind of NOT_QUALIFYING) {
    test(`a ${kind} push does not create a Jarvis alert`, () => {
      expect(JARVIS_ALERT_KINDS.has(kind)).toBe(false);
    });
  }
});

describe("jarvisAlertUrl", () => {
  test("opens Jarvis listening on the alert", () => {
    expect(jarvisAlertUrl("675f0c1e2a9b4c0012ab34cd")).toBe(
      "jarvis://listen?alert=675f0c1e2a9b4c0012ab34cd",
    );
  });
});
