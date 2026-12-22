import { describe, expect, test } from "bun:test";
import { ApiError } from "@repo/cloud-ui/api-error";

import { isNotificationsNotConfigured } from "./settings-api";

describe("isNotificationsNotConfigured", () => {
  test("an ApiError coded NOTIFICATIONS_NOT_CONFIGURED is not-configured", () => {
    expect(
      isNotificationsNotConfigured(
        new ApiError("NOTIFICATIONS_NOT_CONFIGURED", "not configured", 503),
      ),
    ).toBe(true);
  });

  test("the code decides, not the status", () => {
    expect(
      isNotificationsNotConfigured(
        new ApiError("NOTIFICATIONS_NOT_CONFIGURED", "not configured", 409),
      ),
    ).toBe(true);
  });

  test("a 503 with another code is not not-configured", () => {
    expect(
      isNotificationsNotConfigured(
        new ApiError("SERVICE_UNAVAILABLE", "down", 503),
      ),
    ).toBe(false);
  });

  test("a 503 with no code is not not-configured", () => {
    expect(isNotificationsNotConfigured(new ApiError("", "down", 503))).toBe(
      false,
    );
  });

  test("a plain Error carrying the code as its message is not not-configured", () => {
    expect(
      isNotificationsNotConfigured(new Error("NOTIFICATIONS_NOT_CONFIGURED")),
    ).toBe(false);
  });

  test.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "NOTIFICATIONS_NOT_CONFIGURED"],
    [
      "a look-alike object",
      { code: "NOTIFICATIONS_NOT_CONFIGURED", status: 503 },
    ],
  ])("%s is not not-configured", (_, value) => {
    expect(isNotificationsNotConfigured(value)).toBe(false);
  });
});
