import { describe, expect, test } from "bun:test";

import { describeCron, outcomeLabel, runTone } from "./schedule";

describe("describeCron", () => {
  test("a daily time reads as Daily at HH:MM", () => {
    expect(describeCron("0 3 * * *")).toBe("Daily at 03:00");
  });

  test("a daily afternoon time is zero-padded 24-hour", () => {
    expect(describeCron("30 14 * * *")).toBe("Daily at 14:30");
  });

  test("every N minutes reads as Every N minutes", () => {
    expect(describeCron("*/15 * * * *")).toBe("Every 15 minutes");
    expect(describeCron("*/5 * * * *")).toBe("Every 5 minutes");
  });

  test("an hourly minute reads as Hourly at :MM", () => {
    expect(describeCron("5 * * * *")).toBe("Hourly at :05");
  });

  test("weekdays at a time read as HH:MM on Mon–Fri", () => {
    expect(describeCron("0 9 * * 1-5")).toBe("09:00 on Mon–Fri");
  });

  test("a monthly day names the time and the day", () => {
    const text = describeCron("0 3 1 * *");
    expect(text).not.toBeNull();
    expect(text).toContain("03:00");
    expect(text).toMatch(/\b1\b/);
    expect(text).not.toBe("Daily at 03:00");
  });

  test("an hourly minute on one day of the month names the day", () => {
    expect(describeCron("5 * 1 * *")).toBe("Hourly at :05, day 1");
  });

  test("a single weekday is named", () => {
    const text = describeCron("0 9 * * 1");
    expect(text).toContain("09:00");
    expect(text).toContain("Mon");
    expect(text).not.toContain("Fri");
  });

  test("every minute has a phrase", () => {
    const text = describeCron("* * * * *");
    expect(text).not.toBeNull();
    expect(text?.length).toBeGreaterThan(0);
  });

  test("an expression it cannot phrase still gets a non-empty line", () => {
    const text = describeCron("7,19 3-5 */2 1,6 *");
    expect(text).not.toBeNull();
    expect(text?.length).toBeGreaterThan(0);
  });

  test("an unphrasable expression is not mislabelled as daily", () => {
    expect(describeCron("7,19 3-5 */2 1,6 *")).not.toMatch(/^Daily/);
  });

  test("an invalid expression is null", () => {
    expect(describeCron("0 9 * *")).toBeNull();
    expect(describeCron("not cron")).toBeNull();
    expect(describeCron("")).toBeNull();
  });
});

describe("runTone", () => {
  test("success is good", () => {
    expect(runTone("success")).toBe("good");
  });

  test("failed and resolve_failed are critical or warning, never good", () => {
    for (const status of ["failed", "resolve_failed"]) {
      expect(["critical", "warning"]).toContain(runTone(status));
    }
  });

  test("an unknown status reads muted", () => {
    expect(runTone("something-new")).toBe("muted");
  });
});

describe("outcomeLabel", () => {
  test("underscores become spaces", () => {
    expect(outcomeLabel("resolve_failed")).toBe("resolve failed");
    expect(outcomeLabel("success")).toBe("success");
  });
});
