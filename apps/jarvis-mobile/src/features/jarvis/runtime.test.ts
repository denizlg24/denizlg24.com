import { describe, expect, test } from "bun:test";
import { sessionForLink } from "./links";

describe("sessionForLink", () => {
  test("listen starts a conversation", () => {
    expect(sessionForLink("jarvis://listen")).toEqual({ mode: "talk" });
  });

  test("listen with an alert opens on that alert", () => {
    expect(sessionForLink("jarvis://listen?alert=abc")).toEqual({
      mode: "alert",
      alertId: "abc",
    });
  });

  test("brief has Jarvis speak first", () => {
    expect(sessionForLink("jarvis://brief")).toEqual({ mode: "brief" });
  });

  test.each([
    null,
    "",
    "jarvis://hours",
    "https://x",
    "jarvis://inbox/triage/abc",
  ])("asks for no session from %p", (link) => {
    expect(sessionForLink(link)).toBeNull();
  });
});
