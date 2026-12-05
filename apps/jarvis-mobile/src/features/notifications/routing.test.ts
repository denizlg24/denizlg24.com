import { describe, expect, test } from "bun:test";
import { pathFromUrl } from "./routing";

describe("pathFromUrl", () => {
  test("maps the jarvis scheme to a path", () => {
    expect(pathFromUrl("jarvis://inbox/triage/abc")).toBe("/inbox/triage/abc");
    expect(pathFromUrl("jarvis://listen")).toBe("/listen");
  });

  test("keeps the query string of a jarvis link", () => {
    expect(pathFromUrl("jarvis://money?view=budget")).toBe(
      "/money?view=budget",
    );
  });

  test("still maps the legacy dashboard scheme", () => {
    expect(pathFromUrl("dashboard://inbox/triage/abc")).toBe(
      "/inbox/triage/abc",
    );
    expect(pathFromUrl("dashboard://money?view=budget")).toBe(
      "/money?view=budget",
    );
  });

  test("ignores any other scheme", () => {
    expect(pathFromUrl("https://example.com")).toBeNull();
    expect(pathFromUrl("macros://today")).toBeNull();
  });

  test("ignores non-strings", () => {
    expect(pathFromUrl(undefined)).toBeNull();
    expect(pathFromUrl(null)).toBeNull();
    expect(pathFromUrl(42)).toBeNull();
    expect(pathFromUrl({ url: "jarvis://inbox" })).toBeNull();
  });
});
