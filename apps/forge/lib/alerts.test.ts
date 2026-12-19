import { describe, expect, it } from "bun:test";
import {
  type AlertRule,
  type AlertRuleUnit,
  alertRuleCreateSchema,
  alertRuleUpdateSchema,
  type MetricCatalogEntry,
  type SafeNotificationEvent,
} from "@repo/schemas/cloud";

import {
  conditionText,
  formatMetricValue,
  formatSeconds,
  lastFiredByRule,
  parseSeconds,
  parseThreshold,
  ruleInput,
  secondsInput,
  seriesSource,
  suggestRule,
  suggestThreshold,
  thresholdInput,
} from "./alerts";

type FiredEvent = Pick<
  SafeNotificationEvent,
  "type" | "eventKey" | "lastSeenAt"
>;

function rule(overrides: Partial<AlertRule> = {}): AlertRule {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    name: "cpu hot",
    description: "the fan is loud",
    enabled: false,
    series: "host:cpu.usage_percent",
    aggregate: "max",
    windowSeconds: 300,
    comparison: "gt",
    threshold: 75,
    forSeconds: 0,
    severity: "error",
    cooldownMinutes: 15,
    unit: "percent",
    state: "firing",
    stateSince: "2025-12-11T03:00:00.000Z",
    breachingSince: "2025-12-11T02:55:00.000Z",
    lastValue: 91.2,
    lastEvaluatedAt: "2025-12-11T03:00:30.000Z",
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2025-12-02T00:00:00.000Z",
    ...overrides,
  };
}

function entry(
  overrides: Partial<MetricCatalogEntry> = {},
): MetricCatalogEntry {
  return {
    name: "host:swap.usage_percent",
    label: "Swap usage",
    group: "Host",
    unit: "percent",
    lastValue: null,
    lastSeenAt: null,
    ...overrides,
  };
}

describe("formatSeconds", () => {
  it("shows the two largest units", () => {
    expect(formatSeconds(90_061)).toBe("1d 1h");
    expect(formatSeconds(125)).toBe("2m 5s");
    expect(formatSeconds(3_661)).toBe("1h 1m");
  });

  it("shows a single unit when it is exact", () => {
    expect(formatSeconds(86_400)).toBe("1d");
    expect(formatSeconds(3_600)).toBe("1h");
    expect(formatSeconds(300)).toBe("5m");
    expect(formatSeconds(59)).toBe("59s");
  });

  it("shows zero as 0s", () => {
    expect(formatSeconds(0)).toBe("0s");
  });

  it("keeps the sign of a negative value", () => {
    expect(formatSeconds(-90)).toBe("-1m 30s");
    expect(formatSeconds(-3_600)).toBe("-1h");
  });
});

describe("formatMetricValue", () => {
  it("shows percentages to one decimal", () => {
    expect(formatMetricValue(80, "percent")).toBe("80.0%");
    expect(formatMetricValue(80.04, "percent")).toBe("80.0%");
    expect(formatMetricValue(7.25, "percent")).toBe("7.3%");
  });

  it("shows temperatures to one decimal", () => {
    expect(formatMetricValue(80, "celsius")).toBe("80.0°C");
  });

  it("shows ratios to two decimals", () => {
    expect(formatMetricValue(2, "ratio")).toBe("2.00");
    expect(formatMetricValue(0.125, "ratio")).toBe("0.13");
  });

  it("groups counts", () => {
    expect(formatMetricValue(1_500, "count")).toBe("1,500");
    expect(formatMetricValue(1_234_567, "count")).toBe("1,234,567");
    expect(formatMetricValue(3, "count")).toBe("3");
  });

  it("shows seconds as a duration", () => {
    expect(formatMetricValue(90_061, "seconds")).toBe("1d 1h");
    expect(formatMetricValue(300, "seconds")).toBe("5m");
  });

  it("shows small milliseconds to one decimal", () => {
    expect(formatMetricValue(9.87, "milliseconds")).toBe("9.9 ms");
    expect(formatMetricValue(0.5, "milliseconds")).toBe("0.5 ms");
  });

  it("shows milliseconds from 10 as integers", () => {
    expect(formatMetricValue(10, "milliseconds")).toBe("10 ms");
    expect(formatMetricValue(12.4, "milliseconds")).toBe("12 ms");
    expect(formatMetricValue(250, "milliseconds")).toBe("250 ms");
  });

  it("shows megahertz from 1000 as gigahertz", () => {
    expect(formatMetricValue(1_500, "megahertz")).toBe("1.50 GHz");
    expect(formatMetricValue(1_000, "megahertz")).toBe("1.00 GHz");
    expect(formatMetricValue(2_400, "megahertz")).toBe("2.40 GHz");
  });

  it("shows megahertz under 1000 as megahertz", () => {
    expect(formatMetricValue(600, "megahertz")).toBe("600 MHz");
    expect(formatMetricValue(999, "megahertz")).toBe("999 MHz");
  });
});

describe("parseSeconds", () => {
  it("reads a bare integer as seconds", () => {
    expect(parseSeconds("300")).toBe(300);
    expect(parseSeconds("0")).toBe(0);
  });

  it("reads units", () => {
    expect(parseSeconds("90s")).toBe(90);
    expect(parseSeconds("5m")).toBe(300);
    expect(parseSeconds("1h")).toBe(3_600);
    expect(parseSeconds("1.5d")).toBe(129_600);
  });

  it("is null for milliseconds and garbage", () => {
    expect(parseSeconds("500ms")).toBeNull();
    expect(parseSeconds("")).toBeNull();
    expect(parseSeconds("abc")).toBeNull();
    expect(parseSeconds("5w")).toBeNull();
  });
});

describe("secondsInput", () => {
  it("uses the largest exact unit", () => {
    expect(secondsInput(300)).toBe("5m");
    expect(secondsInput(86_400)).toBe("1d");
    expect(secondsInput(3_600)).toBe("1h");
    expect(secondsInput(7_200)).toBe("2h");
    expect(secondsInput(129_600)).toBe("36h");
  });

  it("falls back to seconds", () => {
    expect(secondsInput(90)).toBe("90s");
    expect(secondsInput(61)).toBe("61s");
    expect(secondsInput(0)).toBe("0s");
  });

  it("round-trips through parseSeconds", () => {
    for (const seconds of [
      0, 1, 59, 61, 90, 300, 3_600, 5_400, 86_400, 129_600,
    ]) {
      expect(parseSeconds(secondsInput(seconds))).toBe(seconds);
    }
  });
});

describe("parseThreshold", () => {
  it("reads sizes for byte units", () => {
    expect(parseThreshold("1MB", "bytes")).toBe(1_048_576);
    expect(parseThreshold("1.5 gb", "bytes")).toBe(1.5 * 1024 ** 3);
    expect(parseThreshold("2048", "bytes")).toBe(2_048);
  });

  it("allows a trailing /s for byte rates", () => {
    expect(parseThreshold("1MB/s", "bytes_per_second")).toBe(1_048_576);
    expect(parseThreshold("1MB", "bytes_per_second")).toBe(1_048_576);
  });

  it("reads durations for seconds", () => {
    expect(parseThreshold("15m", "seconds")).toBe(900);
    expect(parseThreshold("900", "seconds")).toBe(900);
  });

  it("reads plain numbers with an optional percent sign otherwise", () => {
    expect(parseThreshold("80", "percent")).toBe(80);
    expect(parseThreshold("80%", "percent")).toBe(80);
    expect(parseThreshold("2.5", "ratio")).toBe(2.5);
    expect(parseThreshold("400", "count")).toBe(400);
    expect(parseThreshold("85.5", "celsius")).toBe(85.5);
  });

  it("is null when unreadable", () => {
    expect(parseThreshold("", "count")).toBeNull();
    expect(parseThreshold("abc", "percent")).toBeNull();
    expect(parseThreshold("1MB", "count")).toBeNull();
    expect(parseThreshold("lots", "bytes")).toBeNull();
    expect(parseThreshold("500ms", "seconds")).toBeNull();
  });

  it("reads back what thresholdInput writes", () => {
    const cases: Array<[number, AlertRuleUnit]> = [
      [1_048_576, "bytes"],
      [1_048_576, "bytes_per_second"],
      [1_536, "bytes"],
      [900, "seconds"],
      [80, "percent"],
      [2.5, "ratio"],
      [1_500, "count"],
      [92, "celsius"],
    ];
    for (const [value, unit] of cases) {
      expect(parseThreshold(thresholdInput(value, unit), unit)).toBe(value);
    }
  });
});

describe("conditionText", () => {
  it("reads aggregate, window, comparison and threshold", () => {
    expect(
      conditionText({
        aggregate: "max",
        windowSeconds: 300,
        comparison: "gt",
        threshold: 75,
        unit: "percent",
        forSeconds: 0,
      }),
    ).toBe("max 5m > 75.0%");
  });

  it("adds the hold time when the breach must hold", () => {
    expect(
      conditionText({
        aggregate: "max",
        windowSeconds: 300,
        comparison: "gt",
        threshold: 75,
        unit: "percent",
        forSeconds: 300,
      }),
    ).toBe("max 5m > 75.0% for 5m");
  });

  it("renders the threshold in the rule's unit", () => {
    expect(
      conditionText({
        aggregate: "avg",
        windowSeconds: 600,
        comparison: "gt",
        threshold: 80,
        unit: "celsius",
        forSeconds: 900,
      }),
    ).toBe("avg 10m > 80.0°C for 15m");
  });
});

describe("seriesSource", () => {
  it("is the part before the first colon", () => {
    expect(seriesSource("host:swap.x")).toBe("host");
    expect(seriesSource("forge-host:cpu.temperature_celsius")).toBe(
      "forge-host",
    );
    expect(seriesSource("container:3f8a9b:cpu_percent")).toBe("container");
  });

  it("is the whole string without a colon", () => {
    expect(seriesSource("uptime")).toBe("uptime");
  });

  it("is the whole string when the colon leads", () => {
    expect(seriesSource(":host")).toBe(":host");
  });
});

describe("lastFiredByRule", () => {
  it("is empty for no events", () => {
    expect(lastFiredByRule([]).size).toBe(0);
  });

  it("keys firings by rule id", () => {
    const events: FiredEvent[] = [
      {
        type: "metric_rule",
        eventKey: "metric_rule:r1",
        lastSeenAt: "2025-12-11T03:00:00.000Z",
      },
      {
        type: "metric_rule",
        eventKey: "metric_rule:r2",
        lastSeenAt: "2025-12-10T03:00:00.000Z",
      },
    ];
    const map = lastFiredByRule(events);
    expect([...map.entries()].sort()).toEqual([
      ["r1", "2025-12-11T03:00:00.000Z"],
      ["r2", "2025-12-10T03:00:00.000Z"],
    ]);
  });

  it("keeps the latest lastSeenAt per rule whatever the order", () => {
    const early: FiredEvent = {
      type: "metric_rule",
      eventKey: "metric_rule:r1",
      lastSeenAt: "2025-12-10T03:00:00.000Z",
    };
    const late: FiredEvent = {
      type: "metric_rule",
      eventKey: "metric_rule:r1",
      lastSeenAt: "2025-12-11T03:00:00.000Z",
    };
    expect(lastFiredByRule([early, late]).get("r1")).toBe(late.lastSeenAt);
    expect(lastFiredByRule([late, early]).get("r1")).toBe(late.lastSeenAt);
  });

  it("ignores resolutions", () => {
    const events: FiredEvent[] = [
      {
        type: "metric_rule",
        eventKey: "metric_rule:r1",
        lastSeenAt: "2025-12-10T03:00:00.000Z",
      },
      {
        type: "metric_rule_resolved",
        eventKey: "metric_rule:r1",
        lastSeenAt: "2025-12-11T03:00:00.000Z",
      },
      {
        type: "metric_rule_resolved",
        eventKey: "metric_rule:r9",
        lastSeenAt: "2025-12-11T03:00:00.000Z",
      },
    ];
    const map = lastFiredByRule(events);
    expect(map.get("r1")).toBe("2025-12-10T03:00:00.000Z");
    expect(map.has("r9")).toBe(false);
  });

  it("ignores other types and other keys", () => {
    const events: FiredEvent[] = [
      {
        type: "disk_usage_high",
        eventKey: "metric_rule:r2",
        lastSeenAt: "2025-12-11T03:00:00.000Z",
      },
      {
        type: "metric_rule",
        eventKey: "disk:/data",
        lastSeenAt: "2025-12-11T03:00:00.000Z",
      },
      {
        type: "metric_rule",
        eventKey: "xmetric_rule:r3",
        lastSeenAt: "2025-12-11T03:00:00.000Z",
      },
    ];
    expect(lastFiredByRule(events).size).toBe(0);
  });
});

describe("suggestThreshold", () => {
  it("is 0 without an entry", () => {
    expect(suggestThreshold(null)).toBe(0);
  });

  it("is 80 for a percentage with no sample", () => {
    expect(suggestThreshold({ unit: "percent", lastValue: null })).toBe(80);
  });

  it("is 80 for a percentage sampled low", () => {
    expect(suggestThreshold({ unit: "percent", lastValue: 50 })).toBe(80);
    expect(suggestThreshold({ unit: "percent", lastValue: 0 })).toBe(80);
    expect(suggestThreshold({ unit: "percent", lastValue: 70 })).toBe(80);
  });

  it("is ten points above a percentage sampled high, rounded up", () => {
    expect(suggestThreshold({ unit: "percent", lastValue: 75.2 })).toBe(86);
    expect(suggestThreshold({ unit: "percent", lastValue: 71 })).toBe(81);
  });

  it("caps a percentage at 99", () => {
    expect(suggestThreshold({ unit: "percent", lastValue: 88.5 })).toBe(99);
    expect(suggestThreshold({ unit: "percent", lastValue: 89 })).toBe(99);
    expect(suggestThreshold({ unit: "percent", lastValue: 95 })).toBe(99);
    expect(suggestThreshold({ unit: "percent", lastValue: 100 })).toBe(99);
  });

  it("is 0 for other units with no sample", () => {
    expect(suggestThreshold({ unit: "count", lastValue: null })).toBe(0);
    expect(suggestThreshold({ unit: "bytes", lastValue: null })).toBe(0);
  });

  it("is 1 for other units sampled at 0", () => {
    expect(suggestThreshold({ unit: "count", lastValue: 0 })).toBe(1);
  });

  it("is half again the magnitude for other units, rounded up", () => {
    expect(suggestThreshold({ unit: "count", lastValue: 10 })).toBe(15);
    expect(suggestThreshold({ unit: "count", lastValue: 7 })).toBe(11);
    expect(suggestThreshold({ unit: "bytes", lastValue: 1_000 })).toBe(1_500);
    expect(suggestThreshold({ unit: "celsius", lastValue: 60 })).toBe(90);
    expect(suggestThreshold({ unit: "ratio", lastValue: 0.3 })).toBe(1);
    expect(suggestThreshold({ unit: "count", lastValue: -4 })).toBe(6);
  });
});

describe("suggestRule", () => {
  it("starts a rule over an entry at the create defaults", () => {
    const suggested = suggestRule(entry({ lastValue: 50 }));
    expect(Object.keys(suggested).sort()).toEqual(
      Object.keys(alertRuleCreateSchema.shape).sort(),
    );
    expect(suggested.name).toBe("Swap usage high");
    expect(suggested.series).toBe("host:swap.usage_percent");
    expect(suggested.unit).toBe("percent");
    expect(suggested.aggregate).toBe("avg");
    expect(suggested.windowSeconds).toBe(300);
    expect(suggested.comparison).toBe("gt");
    expect(suggested.forSeconds).toBe(0);
    expect(suggested.severity).toBe("warn");
    expect(suggested.cooldownMinutes).toBe(60);
    expect(suggested.enabled).toBe(true);
    expect(suggested.description).toBeNull();
  });

  it("suggests a rule the create schema accepts unchanged", () => {
    const suggested = suggestRule(
      entry({
        name: "db:redis.connected_clients",
        label: "Redis clients",
        unit: "count",
        lastValue: 40,
      }),
    );
    expect(alertRuleCreateSchema.parse(suggested)).toEqual(suggested);
  });

  it("takes the unit from the entry", () => {
    expect(suggestRule(entry({ unit: "bytes" })).unit).toBe("bytes");
  });

  it("starts an empty rule without an entry", () => {
    const suggested = suggestRule(null);
    expect(suggested.name).toBe("");
    expect(suggested.unit).toBe("count");
    expect(suggested.aggregate).toBe("avg");
    expect(suggested.windowSeconds).toBe(300);
    expect(suggested.comparison).toBe("gt");
    expect(suggested.forSeconds).toBe(0);
    expect(suggested.severity).toBe("warn");
    expect(suggested.cooldownMinutes).toBe(60);
    expect(suggested.enabled).toBe(true);
    expect(suggested.description).toBeNull();
  });
});

describe("ruleInput", () => {
  it("carries exactly the writable fields", () => {
    expect(Object.keys(ruleInput(rule())).sort()).toEqual(
      Object.keys(alertRuleCreateSchema.shape).sort(),
    );
  });

  it("copies each writable field from the rule", () => {
    const r = rule();
    expect(ruleInput(r)).toEqual({
      name: r.name,
      description: r.description,
      enabled: r.enabled,
      series: r.series,
      aggregate: r.aggregate,
      windowSeconds: r.windowSeconds,
      comparison: r.comparison,
      threshold: r.threshold,
      forSeconds: r.forSeconds,
      severity: r.severity,
      cooldownMinutes: r.cooldownMinutes,
      unit: r.unit,
    });
  });

  it("survives the update schema without any field reset to a default", () => {
    const input = ruleInput(rule());
    expect(alertRuleUpdateSchema.parse(input)).toEqual(input);
  });
});
