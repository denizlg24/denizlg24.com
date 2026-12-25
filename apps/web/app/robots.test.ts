import { describe, expect, test } from "bun:test";
import robots from "./robots";

describe("robots", () => {
  test("disallows the whole origin for every user agent", () => {
    const rules = [robots().rules].flat();

    // Next writes a rule without a user agent as `User-Agent: *`.
    expect(rules.flatMap((rule) => rule.userAgent ?? "*")).toContain("*");
    for (const rule of rules) {
      expect([rule.disallow].flat()).toContain("/");
      expect(rule.allow).toBeUndefined();
    }
  });
});
