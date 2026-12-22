import { describe, expect, it } from "bun:test";
import type {
  ObservabilityAlert,
  ObservabilityLogStream,
  ObservabilityMatcher,
} from "@repo/schemas/cloud";

import {
  alertSeverity,
  compareNs,
  compileMatcherRegex,
  defaultLogQuery,
  differingLabels,
  flattenStreams,
  formatMatcher,
  formatSpan,
  formatStep,
  formatValue,
  inferUnit,
  isFiring,
  isHeartbeat,
  type LabelSet,
  type LogLevel,
  type LogRow,
  labelKey,
  logLevel,
  logRange,
  logRangeSeconds,
  MATCHER_OPERATORS,
  type MatcherOperator,
  matcherIssues,
  matcherMatches,
  matcherOperator,
  matchersForLabels,
  mergeLogRows,
  metricRange,
  newerPageStart,
  olderPageEnd,
  operatorFlags,
  parseMatcher,
  presetEnd,
  rangeSeconds,
  seriesName,
  silencedAlerts,
  silenceHref,
  silenceMatches,
  stepFor,
  toLocalInput,
} from "./observability";

const ALLOWED_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600,
  43200, 86400,
];

function referenceStep(seconds: number, points = 240): number {
  const bound = Math.max(seconds / 1000, seconds / points);
  const step = ALLOWED_STEPS.find((candidate) => candidate >= bound);
  return step ?? Math.ceil(bound);
}

function matcher(
  name: string,
  op: MatcherOperator,
  value: string,
): ObservabilityMatcher {
  return {
    name,
    value,
    isEqual: op === "=" || op === "=~",
    isRegex: op === "=~" || op === "!~",
  };
}

let fingerprintCounter = 0;

function alert(
  overrides: Partial<ObservabilityAlert> = {},
): ObservabilityAlert {
  fingerprintCounter += 1;
  const name = overrides.name ?? "HighCPU";
  return {
    fingerprint: `fp-${fingerprintCounter}`,
    name,
    severity: "warning",
    state: "active",
    startsAt: "2026-12-18T10:00:00Z",
    endsAt: null,
    summary: "",
    labels: { alertname: name },
    annotations: {},
    silencedBy: [],
    inhibitedBy: [],
    ...overrides,
  };
}

function withUnit(text: string): { value: number; unit: string } | null {
  const match = /^(-?\d+(?:\.\d+)?) (\S+)$/.exec(text);
  if (!match?.[1] || !match[2]) return null;
  return { value: Number(match[1]), unit: match[2] };
}

describe("metricRange / rangeSeconds", () => {
  it("accepts every known range name", () => {
    for (const name of ["15m", "1h", "6h", "24h", "3d", "7d"] as const) {
      expect(metricRange(name)).toBe(name);
    }
  });

  it("falls back to 1h for anything else", () => {
    expect(metricRange("")).toBe("1h");
    expect(metricRange("2h")).toBe("1h");
    expect(metricRange("5m")).toBe("1h");
    expect(metricRange("garbage")).toBe("1h");
  });

  it("gives each range its length in seconds", () => {
    expect(rangeSeconds("15m")).toBe(900);
    expect(rangeSeconds("1h")).toBe(3600);
    expect(rangeSeconds("6h")).toBe(21600);
    expect(rangeSeconds("24h")).toBe(86400);
    expect(rangeSeconds("3d")).toBe(259200);
    expect(rangeSeconds("7d")).toBe(604800);
  });
});

describe("stepFor", () => {
  it("picks the smallest round step giving at most 240 points for each range", () => {
    expect(stepFor(900)).toBe(5);
    expect(stepFor(3600)).toBe(15);
    expect(stepFor(21600)).toBe(120);
    expect(stepFor(86400)).toBe(600);
    expect(stepFor(259200)).toBe(1800);
    expect(stepFor(604800)).toBe(3600);
  });

  it("uses 1s for very short ranges", () => {
    expect(stepFor(60)).toBe(1);
  });

  it("accepts a step that lands exactly on the bound", () => {
    expect(stepFor(240 * 30)).toBe(30);
  });

  it("honours a custom point count", () => {
    expect(stepFor(3600, 60)).toBe(60);
    expect(stepFor(3600, 1000)).toBe(5);
  });

  it("never goes under range/1000 even when more points are asked for", () => {
    expect(stepFor(3600, 10000)).toBe(5);
    expect(stepFor(60000, 100000)).toBe(60);
  });

  it("returns the ceiling of the bound beyond a day", () => {
    expect(stepFor(240 * 172800)).toBe(172800);
    expect(stepFor(240 * 100000 + 120)).toBe(100001);
  });

  it("matches the reference definition and the floor across many ranges", () => {
    const ranges = [
      1, 30, 299, 300, 901, 3599, 7201, 43200, 100000, 777777, 2_000_000,
      30_000_000,
    ];
    for (const seconds of ranges) {
      for (const points of [10, 240, 1000, 5000]) {
        const step = stepFor(seconds, points);
        expect(step).toBe(referenceStep(seconds, points));
        expect(step).toBeGreaterThanOrEqual(seconds / 1000);
      }
    }
  });
});

describe("formatStep", () => {
  it("prints whole days", () => {
    expect(formatStep(86400)).toBe("1d");
    expect(formatStep(172800)).toBe("2d");
  });

  it("prints whole hours", () => {
    expect(formatStep(7200)).toBe("2h");
    expect(formatStep(3600)).toBe("1h");
  });

  it("prints whole minutes, including more than 60 of them", () => {
    expect(formatStep(300)).toBe("5m");
    expect(formatStep(60)).toBe("1m");
    expect(formatStep(5400)).toBe("90m");
  });

  it("prints plain seconds otherwise", () => {
    expect(formatStep(15)).toBe("15s");
    expect(formatStep(90)).toBe("90s");
    expect(formatStep(1)).toBe("1s");
  });
});

describe("inferUnit", () => {
  it("reads :percent and _percent as a percentage", () => {
    expect(inferUnit("instance:node_cpu:percent")).toBe("percent");
    expect(inferUnit("avg(disk_used_percent)")).toBe("percent");
  });

  it("reads a leading 100 * as a percentage", () => {
    expect(inferUnit("100 * (1 - node_memory_MemAvailable_bytes)")).toBe(
      "percent",
    );
  });

  it("lets a percentage win over a bytes rate", () => {
    expect(inferUnit("100 * rate(x_bytes_total[5m])")).toBe("percent");
  });

  it("reads a quantile over a _seconds_bucket as seconds", () => {
    expect(
      inferUnit(
        "histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket[5m])) by (le))",
      ),
    ).toBe("seconds");
  });

  it("reads a quantile over a non-seconds histogram as a rate", () => {
    expect(
      inferUnit("histogram_quantile(0.9, rate(request_size_bucket[5m]))"),
    ).toBe("rate");
  });

  it("reads a rate of a bytes counter as bytes per second", () => {
    expect(inferUnit("rate(node_network_receive_bytes_total[5m])")).toBe(
      "bytesRate",
    );
  });

  it("reads irate and deriv of a non-bytes counter as a rate", () => {
    expect(inferUnit("irate(http_requests_total[1m])")).toBe("rate");
    expect(inferUnit("deriv(node_memory_free_bytes[5m])")).toBe("rate");
  });

  it("reads a bytes gauge as bytes", () => {
    expect(inferUnit("node_memory_MemAvailable_bytes")).toBe("bytes");
    expect(inferUnit("foo_bytes / bar_seconds")).toBe("bytes");
  });

  it("reads a seconds gauge as seconds unless time() is involved", () => {
    expect(inferUnit("node_boot_time_seconds")).toBe("seconds");
    expect(inferUnit("time() - node_boot_time_seconds")).toBe("none");
  });

  it("reads anything else as unitless", () => {
    expect(inferUnit("up")).toBe("none");
    expect(inferUnit("count(up)")).toBe("none");
  });

  it("ignores case", () => {
    expect(inferUnit("FOO_PERCENT")).toBe("percent");
    expect(inferUnit("RATE(foo_total[5m])")).toBe("rate");
    expect(inferUnit("HISTOGRAM_QUANTILE(0.9, FOO_SECONDS_BUCKET)")).toBe(
      "seconds",
    );
    expect(inferUnit("Node_Memory_Bytes")).toBe("bytes");
  });
});

describe("formatValue: special values", () => {
  it("prints NaN as NaN", () => {
    expect(formatValue(Number.NaN, "none")).toBe("NaN");
    expect(formatValue(Number.NaN, "bytes")).toBe("NaN");
  });

  it("prints both infinities as ∞", () => {
    expect(formatValue(Number.POSITIVE_INFINITY, "none")).toBe("∞");
    expect(formatValue(Number.NEGATIVE_INFINITY, "none")).toBe("∞");
    expect(formatValue(Number.POSITIVE_INFINITY, "percent")).toBe("∞");
  });
});

describe("formatValue: percent", () => {
  it("uses two decimals under 10, trailing zeros trimmed", () => {
    expect(formatValue(5, "percent")).toBe("5%");
    expect(formatValue(5.126, "percent")).toBe("5.13%");
    expect(formatValue(5.1, "percent")).toBe("5.1%");
    expect(formatValue(0.5, "percent")).toBe("0.5%");
    expect(formatValue(9.999, "percent")).toBe("10%");
  });

  it("uses one decimal from 10, trailing zeros trimmed", () => {
    expect(formatValue(12.34, "percent")).toBe("12.3%");
    expect(formatValue(12.04, "percent")).toBe("12%");
    expect(formatValue(100, "percent")).toBe("100%");
  });

  it("prints zero as 0%", () => {
    expect(formatValue(0, "percent")).toBe("0%");
  });
});

describe("formatValue: bytes", () => {
  it("prints 1536 as 1.5 KiB", () => {
    expect(formatValue(1536, "bytes")).toBe("1.5 KiB");
  });

  it("keeps values under 1024 in bytes", () => {
    expect(withUnit(formatValue(512, "bytes"))).toEqual({
      value: 512,
      unit: "B",
    });
    expect(withUnit(formatValue(1023, "bytes"))).toEqual({
      value: 1023,
      unit: "B",
    });
    expect(withUnit(formatValue(0, "bytes"))).toEqual({ value: 0, unit: "B" });
  });

  it("steps up by 1024 through KiB, MiB, GiB, TiB and PiB", () => {
    expect(withUnit(formatValue(1024, "bytes"))).toEqual({
      value: 1,
      unit: "KiB",
    });
    expect(withUnit(formatValue(3 * 1024 ** 2, "bytes"))).toEqual({
      value: 3,
      unit: "MiB",
    });
    expect(withUnit(formatValue(2 * 1024 ** 3, "bytes"))).toEqual({
      value: 2,
      unit: "GiB",
    });
    expect(withUnit(formatValue(5 * 1024 ** 4, "bytes"))).toEqual({
      value: 5,
      unit: "TiB",
    });
    expect(withUnit(formatValue(7 * 1024 ** 5, "bytes"))).toEqual({
      value: 7,
      unit: "PiB",
    });
  });

  it("stops at PiB", () => {
    expect(withUnit(formatValue(1024 ** 6, "bytes"))).toEqual({
      value: 1024,
      unit: "PiB",
    });
  });
});

describe("formatValue: seconds", () => {
  it("prints zero as 0 s", () => {
    expect(formatValue(0, "seconds")).toBe("0 s");
  });

  it("uses µs under a millisecond", () => {
    const half = withUnit(formatValue(0.0005, "seconds"));
    expect(half?.unit).toBe("µs");
    expect(half?.value).toBeCloseTo(500, 1);
    const almost = withUnit(formatValue(0.000999, "seconds"));
    expect(almost?.unit).toBe("µs");
    expect(almost?.value).toBeCloseTo(999, 0);
  });

  it("uses ms from a millisecond to under a second", () => {
    const one = withUnit(formatValue(0.001, "seconds"));
    expect(one?.unit).toBe("ms");
    expect(one?.value).toBeCloseTo(1, 3);
    const quarter = withUnit(formatValue(0.25, "seconds"));
    expect(quarter?.unit).toBe("ms");
    expect(quarter?.value).toBeCloseTo(250, 1);
  });

  it("uses s from one second to under 120", () => {
    expect(withUnit(formatValue(1, "seconds"))).toEqual({
      value: 1,
      unit: "s",
    });
    expect(withUnit(formatValue(119, "seconds"))).toEqual({
      value: 119,
      unit: "s",
    });
  });

  it("uses min from 120 s to under 7200 s", () => {
    expect(withUnit(formatValue(120, "seconds"))).toEqual({
      value: 2,
      unit: "min",
    });
    expect(withUnit(formatValue(7140, "seconds"))).toEqual({
      value: 119,
      unit: "min",
    });
  });

  it("uses h from 7200 s to under 172800 s", () => {
    expect(withUnit(formatValue(7200, "seconds"))).toEqual({
      value: 2,
      unit: "h",
    });
    expect(withUnit(formatValue(169200, "seconds"))).toEqual({
      value: 47,
      unit: "h",
    });
  });

  it("uses d from 172800 s", () => {
    expect(withUnit(formatValue(172800, "seconds"))).toEqual({
      value: 2,
      unit: "d",
    });
    expect(withUnit(formatValue(864000, "seconds"))).toEqual({
      value: 10,
      unit: "d",
    });
  });
});

describe("formatValue: rates", () => {
  it("prints a rate as the plain number per second", () => {
    expect(formatValue(1500, "rate")).toBe(`${formatValue(1500, "none")}/s`);
    expect(formatValue(1500, "rate")).toBe("1500/s");
    expect(formatValue(0, "rate")).toBe("0/s");
  });

  it("prints a bytes rate as bytes per second", () => {
    expect(formatValue(1536, "bytesRate")).toBe("1.5 KiB/s");
  });
});

describe("formatValue: none", () => {
  it("prints zero as 0", () => {
    expect(formatValue(0, "none")).toBe("0");
  });

  it("uses T, G and M with at most two decimals, trailing zeros trimmed", () => {
    expect(formatValue(1.5e12, "none")).toBe("1.5T");
    expect(formatValue(2e9, "none")).toBe("2G");
    expect(formatValue(3.456e6, "none")).toBe("3.46M");
    expect(formatValue(1e6, "none")).toBe("1M");
  });

  it("uses k from 10000", () => {
    const text = formatValue(12345, "none");
    expect(text.endsWith("k")).toBe(true);
    const value = Number(text.slice(0, -1));
    expect(Math.abs(value - 12.345)).toBeLessThan(0.5);
  });

  it("prints integers from 100 to under 10000", () => {
    expect(formatValue(100, "none")).toBe("100");
    expect(formatValue(123.4, "none")).toBe("123");
    expect(formatValue(9999, "none")).toBe("9999");
  });

  it("prints at most two decimals from 1 to under 100, trailing zeros trimmed", () => {
    expect(formatValue(1, "none")).toBe("1");
    expect(formatValue(1.234, "none")).toBe("1.23");
    expect(formatValue(99.123, "none")).toBe("99.12");
    expect(formatValue(2.5, "none")).toBe("2.5");
    expect(formatValue(1.999, "none")).toBe("2");
  });

  it("prints at most four decimals from 0.001 to under 1, trailing zeros trimmed", () => {
    expect(formatValue(0.5, "none")).toBe("0.5");
    expect(formatValue(0.012345, "none")).toBe("0.0123");
    expect(formatValue(0.001, "none")).toBe("0.001");
  });

  it("goes exponential below 0.001", () => {
    const text = formatValue(0.0005, "none");
    expect(text).toMatch(/e-0*4$/);
    expect(Number(text)).toBeCloseTo(0.0005, 8);
  });

  it("defaults to the unitless form", () => {
    expect(formatValue(1.5e12)).toBe(formatValue(1.5e12, "none"));
    expect(formatValue(0.5)).toBe(formatValue(0.5, "none"));
  });
});

describe("differingLabels", () => {
  it("returns nothing for fewer than two sets", () => {
    expect(differingLabels([])).toEqual([]);
    expect(differingLabels([{ job: "api", instance: "a" }])).toEqual([]);
  });

  it("returns nothing for identical sets", () => {
    expect(
      differingLabels([
        { job: "api", instance: "a" },
        { instance: "a", job: "api" },
      ]),
    ).toEqual([]);
  });

  it("lists the names whose values differ, alphabetically", () => {
    expect(
      differingLabels([
        { __name__: "up", job: "a", instance: "x", env: "prod" },
        { __name__: "up", job: "b", instance: "y", env: "prod" },
      ]),
    ).toEqual(["instance", "job"]);
  });

  it("puts __name__ first", () => {
    expect(
      differingLabels([
        { __name__: "b_metric", a: "1", z: "1" },
        { __name__: "a_metric", a: "2", z: "2" },
      ]),
    ).toEqual(["__name__", "a", "z"]);
  });

  it("counts a label missing from some sets as differing", () => {
    expect(differingLabels([{ a: "1", b: "1" }, { a: "1" }])).toEqual(["b"]);
  });

  it("notices a difference in only the last of many sets", () => {
    expect(
      differingLabels([
        { job: "api", mode: "idle" },
        { job: "api", mode: "idle" },
        { job: "api", mode: "user" },
      ]),
    ).toEqual(["mode"]);
  });
});

describe("seriesName", () => {
  const set: LabelSet = {
    __name__: "up",
    job: "api",
    instance: "h:9100",
  };

  it("prints only the given keys, without the metric name when __name__ is not among them", () => {
    expect(seriesName(set, ["instance", "job"])).toBe(
      '{instance="h:9100", job="api"}',
    );
    expect(seriesName(set, ["job"])).toBe('{job="api"}');
  });

  it("prefixes the metric name when __name__ is among the keys", () => {
    expect(seriesName(set, ["__name__", "job"])).toBe('up{job="api"}');
  });

  it("prints every label sorted when no keys are given", () => {
    expect(seriesName(set, [])).toBe('up{instance="h:9100", job="api"}');
    expect(seriesName({ b: "2", a: "1" }, [])).toBe('{a="1", b="2"}');
  });

  it("prints the metric name alone when no pairs remain", () => {
    expect(seriesName(set, ["__name__"])).toBe("up");
    expect(seriesName({ __name__: "up" }, [])).toBe("up");
  });

  it("prints {} for an empty set", () => {
    expect(seriesName({}, [])).toBe("{}");
  });
});

describe("labelKey", () => {
  it("is independent of key order", () => {
    expect(labelKey({ a: "1", b: "2" })).toBe(labelKey({ b: "2", a: "1" }));
  });

  it("differs for different values", () => {
    expect(labelKey({ a: "1" })).not.toBe(labelKey({ a: "2" }));
  });

  it("differs when a label is added, even with an empty value", () => {
    expect(labelKey({ a: "1" })).not.toBe(labelKey({ a: "1", b: "" }));
  });

  it("does not collide when separators appear inside values", () => {
    expect(labelKey({ a: "1,b=2" })).not.toBe(labelKey({ a: "1", b: "2" }));
    expect(labelKey({ a: '1",b="2' })).not.toBe(labelKey({ a: "1", b: "2" }));
    expect(labelKey({ a: "x=", b: "y" })).not.toBe(
      labelKey({ a: "x", b: "=y" }),
    );
    expect(labelKey({ a: 'x"', b: "y" })).not.toBe(
      labelKey({ a: "x", b: '"y' }),
    );
    expect(labelKey({ a: "x,", b: "y" })).not.toBe(
      labelKey({ a: "x", b: ",y" }),
    );
  });
});

describe("alert predicates", () => {
  it("treats heartbeat=true as the heartbeat", () => {
    expect(isHeartbeat({ labels: { heartbeat: "true" } })).toBe(true);
    expect(isHeartbeat({ labels: { heartbeat: "false" } })).toBe(false);
    expect(isHeartbeat({ labels: {} })).toBe(false);
  });

  it("counts an active alert as firing", () => {
    expect(isFiring(alert())).toBe(true);
  });

  it("does not count suppressed or unprocessed alerts as firing", () => {
    expect(isFiring(alert({ state: "suppressed" }))).toBe(false);
    expect(isFiring(alert({ state: "unprocessed" }))).toBe(false);
  });

  it("does not count the active heartbeat as firing", () => {
    expect(
      isFiring(
        alert({
          name: "Watchdog",
          labels: { alertname: "Watchdog", heartbeat: "true" },
        }),
      ),
    ).toBe(false);
  });

  it("maps page to critical and everything else to warning", () => {
    expect(alertSeverity({ severity: "page" })).toBe("critical");
    expect(alertSeverity({ severity: "warning" })).toBe("warning");
    expect(alertSeverity({ severity: "critical" })).toBe("warning");
    expect(alertSeverity({ severity: null })).toBe("warning");
  });
});

describe("matcher operators", () => {
  it("names each flag combination", () => {
    expect(matcherOperator({ isEqual: true, isRegex: false })).toBe("=");
    expect(matcherOperator({ isEqual: false, isRegex: false })).toBe("!=");
    expect(matcherOperator({ isEqual: true, isRegex: true })).toBe("=~");
    expect(matcherOperator({ isEqual: false, isRegex: true })).toBe("!~");
  });

  it("round-trips every operator through its flags", () => {
    for (const op of ["=", "!=", "=~", "!~"] as const) {
      expect(matcherOperator(operatorFlags(op))).toBe(op);
    }
    expect([...MATCHER_OPERATORS].sort()).toEqual(["!=", "!~", "=", "=~"]);
  });
});

describe("formatMatcher / parseMatcher", () => {
  it("formats each operator in selector syntax", () => {
    expect(formatMatcher(matcher("job", "=", "api"))).toBe('job="api"');
    expect(formatMatcher(matcher("job", "!=", "api"))).toBe('job!="api"');
    expect(formatMatcher(matcher("job", "=~", "a.*"))).toBe('job=~"a.*"');
    expect(formatMatcher(matcher("job", "!~", "a.*"))).toBe('job!~"a.*"');
  });

  it("escapes backslash, quote and newline", () => {
    expect(formatMatcher(matcher("msg", "=", 'say "hi"\\path\nnext'))).toBe(
      'msg="say \\"hi\\"\\\\path\\nnext"',
    );
  });

  it("parses what it formats, for every operator and awkward values", () => {
    const cases = [
      matcher("job", "=", "api"),
      matcher("job", "!=", "api"),
      matcher("instance", "=~", "forge:.*"),
      matcher("__name__", "!~", "node_.+"),
      matcher("env", "=", ""),
      matcher("msg", "=", 'say "hi"\\path\nnext'),
      matcher("re", "=~", 'a\\.b|"c"'),
    ];
    for (const original of cases) {
      expect(parseMatcher(formatMatcher(original))).toEqual(original);
    }
  });

  it("allows whitespace around the parts", () => {
    expect(parseMatcher('  job  =~  "a.*"  ')).toEqual(
      matcher("job", "=~", "a.*"),
    );
    expect(parseMatcher('job != "api"')).toEqual(matcher("job", "!=", "api"));
  });

  it("refuses an invalid label name", () => {
    expect(parseMatcher('9job="x"')).toBeNull();
    expect(parseMatcher('my-label="x"')).toBeNull();
    expect(parseMatcher('="x"')).toBeNull();
  });

  it("refuses an unquoted or unterminated value", () => {
    expect(parseMatcher("job=api")).toBeNull();
    expect(parseMatcher('job="api')).toBeNull();
  });

  it("refuses text without an operator", () => {
    expect(parseMatcher('job "api"')).toBeNull();
    expect(parseMatcher("job")).toBeNull();
    expect(parseMatcher("")).toBeNull();
  });

  it("refuses trailing text after the value", () => {
    expect(parseMatcher('job="api" extra')).toBeNull();
  });
});

describe("matchersForLabels", () => {
  it("makes one equality matcher per label, alertname first then alphabetical", () => {
    expect(
      matchersForLabels({ job: "api", alertname: "HighCPU", instance: "h" }),
    ).toEqual([
      matcher("alertname", "=", "HighCPU"),
      matcher("instance", "=", "h"),
      matcher("job", "=", "api"),
    ]);
  });

  it("sorts alphabetically when there is no alertname", () => {
    expect(matchersForLabels({ z: "1", a: "2" })).toEqual([
      matcher("a", "=", "2"),
      matcher("z", "=", "1"),
    ]);
  });

  it("makes nothing for no labels", () => {
    expect(matchersForLabels({})).toEqual([]);
  });
});

describe("compileMatcherRegex", () => {
  it("anchors at both ends", () => {
    const prefix = compileMatcherRegex("a.*");
    expect(prefix?.test("abc")).toBe(true);
    const inner = compileMatcherRegex("b");
    expect(inner?.test("abc")).toBe(false);
  });

  it("anchors the whole alternation", () => {
    const regex = compileMatcherRegex("b|abc");
    expect(regex?.test("abc")).toBe(true);
    expect(regex?.test("b")).toBe(true);
    expect(regex?.test("bxx")).toBe(false);
    expect(regex?.test("xabc")).toBe(false);
  });

  it("returns null when it does not compile", () => {
    expect(compileMatcherRegex("(")).toBeNull();
    expect(compileMatcherRegex("[")).toBeNull();
  });
});

describe("matcherMatches", () => {
  it("matches an equal value", () => {
    expect(matcherMatches(matcher("job", "=", "api"), { job: "api" })).toBe(
      true,
    );
    expect(matcherMatches(matcher("job", "=", "api"), { job: "web" })).toBe(
      false,
    );
  });

  it("treats a missing label as the empty string", () => {
    expect(matcherMatches(matcher("env", "=", ""), {})).toBe(true);
    expect(matcherMatches(matcher("env", "=", "prod"), {})).toBe(false);
    expect(matcherMatches(matcher("env", "!=", "prod"), {})).toBe(true);
    expect(matcherMatches(matcher("env", "=~", ".*"), {})).toBe(true);
    expect(matcherMatches(matcher("env", "=~", ".+"), {})).toBe(false);
    expect(matcherMatches(matcher("env", "!~", ".+"), {})).toBe(true);
  });

  it("negates with !=", () => {
    expect(matcherMatches(matcher("job", "!=", "api"), { job: "api" })).toBe(
      false,
    );
    expect(matcherMatches(matcher("job", "!=", "api"), { job: "web" })).toBe(
      true,
    );
  });

  it("anchors regexes", () => {
    expect(matcherMatches(matcher("job", "=~", "a.*"), { job: "api" })).toBe(
      true,
    );
    expect(matcherMatches(matcher("job", "=~", "pi"), { job: "api" })).toBe(
      false,
    );
  });

  it("negates with !~", () => {
    expect(matcherMatches(matcher("job", "!~", "a.*"), { job: "api" })).toBe(
      false,
    );
    expect(matcherMatches(matcher("job", "!~", "a.*"), { job: "web" })).toBe(
      true,
    );
  });

  it("never matches with a regex that does not compile, negated or not", () => {
    expect(matcherMatches(matcher("job", "=~", "("), { job: "(" })).toBe(false);
    expect(matcherMatches(matcher("job", "!~", "("), { job: "api" })).toBe(
      false,
    );
  });
});

describe("silenceMatches", () => {
  const labels: LabelSet = { alertname: "DiskFull", instance: "forge" };

  it("matches when every matcher holds", () => {
    expect(
      silenceMatches(
        [
          matcher("alertname", "=", "DiskFull"),
          matcher("instance", "=~", "f.*"),
        ],
        labels,
      ),
    ).toBe(true);
  });

  it("does not match when one matcher fails", () => {
    expect(
      silenceMatches(
        [matcher("alertname", "=", "DiskFull"), matcher("instance", "=", "pi")],
        labels,
      ),
    ).toBe(false);
  });

  it("never matches with no matchers", () => {
    expect(silenceMatches([], labels)).toBe(false);
  });
});

describe("matcherIssues", () => {
  it("finds nothing wrong with a valid list", () => {
    expect(matcherIssues([matcher("job", "=", "api")])).toEqual([]);
    expect(
      matcherIssues([matcher("job", "=~", ".*"), matcher("env", "=", "prod")]),
    ).toEqual([]);
  });

  it("asks for a matcher when the list is empty", () => {
    const issues = matcherIssues([]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ index: -1, message: "Add a matcher" });
  });

  it("requires a label name", () => {
    expect(matcherIssues([matcher("", "=", "x")])).toEqual([
      { index: 0, field: "name", message: "Label required" },
    ]);
  });

  it("refuses an invalid label name", () => {
    expect(matcherIssues([matcher("9bad", "=", "x")])).toEqual([
      { index: 0, field: "name", message: "Invalid label name" },
    ]);
  });

  it("points at the matcher with the problem", () => {
    expect(
      matcherIssues([
        matcher("job", "=", "api"),
        matcher("bad-name", "=", "x"),
      ]),
    ).toEqual([{ index: 1, field: "name", message: "Invalid label name" }]);
  });

  it("refuses a regex that does not compile", () => {
    expect(matcherIssues([matcher("job", "=~", "(")])).toEqual([
      { index: 0, field: "value", message: "Invalid regex" },
    ]);
  });

  it("flags a list whose every matcher matches the empty label set", () => {
    for (const list of [
      [matcher("job", "=~", ".*")],
      [matcher("env", "=", "")],
      [matcher("job", "!=", "api")],
      [matcher("job", "!=", "api"), matcher("env", "=~", ".*")],
    ]) {
      const issues = matcherIssues(list);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.index).toBe(-1);
    }
  });
});

describe("presetEnd / toLocalInput", () => {
  it("adds each preset's length to now", () => {
    const now = 1_700_000_000_000;
    expect(presetEnd("1h", now)).toBe(now + 3_600_000);
    expect(presetEnd("4h", now)).toBe(now + 14_400_000);
    expect(presetEnd("1d", now)).toBe(now + 86_400_000);
    expect(presetEnd("7d", now)).toBe(now + 604_800_000);
  });

  it("prints local time zero-padded to the minute", () => {
    expect(toLocalInput(new Date(2026, 0, 5, 3, 7).getTime())).toBe(
      "2026-01-05T03:07",
    );
    expect(toLocalInput(new Date(2026, 11, 31, 23, 59).getTime())).toBe(
      "2026-12-31T23:59",
    );
  });

  it("drops seconds and milliseconds", () => {
    expect(toLocalInput(new Date(2026, 0, 5, 3, 7, 59, 999).getTime())).toBe(
      "2026-01-05T03:07",
    );
  });
});

describe("silencedAlerts", () => {
  const diskA = alert({
    name: "DiskFull",
    labels: { alertname: "DiskFull", instance: "a" },
  });
  const cpu = alert({
    name: "HighCPU",
    labels: { alertname: "HighCPU", instance: "a" },
  });
  const diskB = alert({
    name: "DiskFull",
    labels: { alertname: "DiskFull", instance: "b" },
  });
  const heartbeat = alert({
    name: "Watchdog",
    labels: { alertname: "Watchdog", heartbeat: "true" },
  });

  it("returns the alerts the matchers cover, in order", () => {
    expect(
      silencedAlerts({ matchers: [matcher("alertname", "=", "DiskFull")] }, [
        diskA,
        cpu,
        diskB,
      ]),
    ).toEqual([diskA, diskB]);
  });

  it("includes the heartbeat when it matches", () => {
    expect(
      silencedAlerts({ matchers: [matcher("heartbeat", "=", "true")] }, [
        cpu,
        heartbeat,
      ]),
    ).toEqual([heartbeat]);
  });

  it("covers nothing with no matchers", () => {
    expect(silencedAlerts({ matchers: [] }, [diskA, cpu])).toEqual([]);
  });
});

describe("formatSpan", () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  it("prints <1m under a minute and for negative spans", () => {
    expect(formatSpan(0)).toBe("<1m");
    expect(formatSpan(59_999)).toBe("<1m");
    expect(formatSpan(-5_000)).toBe("<1m");
    expect(formatSpan(-2 * HOUR)).toBe("<1m");
  });

  it("prints whole minutes under an hour", () => {
    expect(formatSpan(MINUTE)).toBe("1m");
    expect(formatSpan(59 * MINUTE)).toBe("59m");
  });

  it("prints hours, with minutes when there are some, under 48h", () => {
    expect(formatSpan(HOUR)).toBe("1h");
    expect(formatSpan(HOUR + 5 * MINUTE)).toBe("1h 5m");
    expect(formatSpan(47 * HOUR + 59 * MINUTE)).toBe("47h 59m");
  });

  it("prints days, with hours when there are some, from 48h", () => {
    expect(formatSpan(2 * DAY)).toBe("2d");
    expect(formatSpan(2 * DAY + 4 * HOUR)).toBe("2d 4h");
    expect(formatSpan(2 * DAY + 4 * HOUR + 30 * MINUTE)).toBe("2d 4h");
    expect(formatSpan(3 * DAY + 30 * MINUTE)).toBe("3d");
  });
});

describe("silenceHref", () => {
  const PATH = "/observability/alerts/silences/new";

  it("puts one m param per matcher, in order, plus the comment", () => {
    const href = silenceHref(
      [matcher("job", "=", "api"), matcher("alertname", "=~", "Disk.*")],
      "maintenance",
    );
    const url = new URL(href, "http://forge.local");
    expect(url.pathname).toBe(PATH);
    expect(url.searchParams.getAll("m")).toEqual([
      'job="api"',
      'alertname=~"Disk.*"',
    ]);
    expect(url.searchParams.get("comment")).toBe("maintenance");
  });

  it("leaves the comment out when none is given", () => {
    const url = new URL(
      silenceHref([matcher("job", "!=", "a&b")]),
      "http://forge.local",
    );
    expect(url.searchParams.getAll("m")).toEqual(['job!="a&b"']);
    expect(url.searchParams.has("comment")).toBe(false);
  });

  it("carries only the comment when there are no matchers", () => {
    const url = new URL(silenceHref([], "note"), "http://forge.local");
    expect(url.searchParams.getAll("m")).toEqual([]);
    expect(url.searchParams.get("comment")).toBe("note");
  });

  it("is the bare path when both are empty", () => {
    expect(silenceHref([])).toBe(PATH);
  });
});

describe("compareNs", () => {
  it("orders nanosecond strings beyond double precision", () => {
    expect(
      compareNs("1700000000123456789", "1700000000123456790"),
    ).toBeLessThan(0);
    expect(
      compareNs("1700000000123456790", "1700000000123456789"),
    ).toBeGreaterThan(0);
  });

  it("returns 0 for equal strings", () => {
    expect(compareNs("1700000000123456789", "1700000000123456789")).toBe(0);
  });

  it("treats a longer string as larger", () => {
    expect(compareNs("10", "9")).toBeGreaterThan(0);
    expect(compareNs("999999999999999999", "1000000000000000000")).toBeLessThan(
      0,
    );
  });
});

function stream(
  labels: LabelSet,
  entries: readonly [string, string][],
): ObservabilityLogStream {
  return {
    labels: { ...labels },
    entries: entries.map(([tsNs, line]) => ({
      tsNs,
      ts: Math.floor(Number(tsNs) / 1e6),
      line,
    })),
  };
}

describe("flattenStreams", () => {
  it("returns every entry oldest first with its stream's labels", () => {
    const rows = flattenStreams([
      stream({ job: "api" }, [
        ["1700000000003000000", "api 3"],
        ["1700000000001000000", "api 1"],
      ]),
      stream({ job: "web" }, [["1700000000002000000", "web 2"]]),
    ]);
    expect(rows.map((row) => row.line)).toEqual(["api 1", "web 2", "api 3"]);
    expect(rows.map((row) => row.labels.job)).toEqual(["api", "web", "api"]);
    expect(rows.map((row) => row.tsNs)).toEqual([
      "1700000000001000000",
      "1700000000002000000",
      "1700000000003000000",
    ]);
  });

  it("orders entries in the same millisecond by nanoseconds", () => {
    const rows = flattenStreams([
      stream({ job: "api" }, [
        ["1700000000000000002", "second"],
        ["1700000000000000001", "first"],
      ]),
    ]);
    expect(rows.map((row) => row.line)).toEqual(["first", "second"]);
  });

  it("keeps stream order on identical timestamps", () => {
    const rows = flattenStreams([
      stream({ job: "a" }, [["1700000000000000000", "from a"]]),
      stream({ job: "b" }, [["1700000000000000000", "from b"]]),
    ]);
    expect(rows.map((row) => row.line)).toEqual(["from a", "from b"]);
  });

  it("gives distinct ids to entries differing in stream, time or line", () => {
    const rows = flattenStreams([
      stream({ job: "a" }, [
        ["1700000000000000000", "same"],
        ["1700000000000000000", "other"],
        ["1700000000000000001", "same"],
      ]),
      stream({ job: "b" }, [["1700000000000000000", "same"]]),
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
  });

  it("gives the same entry the same id across separate pages", () => {
    const page = (): ObservabilityLogStream[] => [
      stream({ job: "a", env: "prod" }, [["1700000000000000000", "hello"]]),
    ];
    const first = flattenStreams(page());
    const second = flattenStreams([
      stream({ env: "prod", job: "a" }, [["1700000000000000000", "hello"]]),
    ]);
    expect(first[0]?.id).toBe(second[0]?.id ?? "missing");
  });

  it("returns nothing for no streams", () => {
    expect(flattenStreams([])).toEqual([]);
  });
});

function row(id: string, tsNs: string): LogRow {
  return {
    id,
    tsNs,
    ts: Math.floor(Number(tsNs) / 1e6),
    line: id,
    labels: { job: "api" },
    stream: "s",
  };
}

function nsAt(ms: number): string {
  return `${1_700_000_000_000 + ms}000000`;
}

describe("mergeLogRows", () => {
  it("drops repeats by id", () => {
    const merged = mergeLogRows(
      [row("r1", nsAt(1)), row("r2", nsAt(2))],
      [row("r2", nsAt(2)), row("r3", nsAt(3))],
    );
    expect(merged.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
  });

  it("sorts oldest first whichever page is older", () => {
    const merged = mergeLogRows(
      [row("r3", nsAt(3)), row("r4", nsAt(4))],
      [row("r1", nsAt(1)), row("r2", nsAt(2))],
    );
    expect(merged.map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4"]);
  });

  it("sorts by nanoseconds within a millisecond", () => {
    const merged = mergeLogRows(
      [row("late", "1700000000000000009")],
      [row("early", "1700000000000000001")],
    );
    expect(merged.map((r) => r.id)).toEqual(["early", "late"]);
  });

  it("keeps the newest rows past the cap by default", () => {
    const rows = [1, 2, 3, 4, 5].map((n) => row(`r${n}`, nsAt(n)));
    const merged = mergeLogRows(rows.slice(0, 2), rows.slice(2), 3);
    expect(merged.map((r) => r.id)).toEqual(["r3", "r4", "r5"]);
  });

  it("keeps the oldest rows past the cap when asked", () => {
    const rows = [1, 2, 3, 4, 5].map((n) => row(`r${n}`, nsAt(n)));
    const merged = mergeLogRows(rows.slice(0, 2), rows.slice(2), 3, "oldest");
    expect(merged.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
  });

  it("caps at 5000 by default", () => {
    const current = Array.from({ length: 3000 }, (_, i) =>
      row(`r${i}`, nsAt(i)),
    );
    const incoming = Array.from({ length: 3000 }, (_, i) =>
      row(`r${i + 3000}`, nsAt(i + 3000)),
    );
    const merged = mergeLogRows(current, incoming);
    expect(merged).toHaveLength(5000);
    expect(merged[0]?.id).toBe("r1000");
    expect(merged.at(-1)?.id).toBe("r5999");
  });
});

describe("log paging bounds", () => {
  it("pages older from the start of the next millisecond", () => {
    expect(olderPageEnd("1700000000123456789")).toBe("1700000000.124");
  });

  it("pages newer from the entry's own millisecond", () => {
    expect(newerPageStart("1700000000123456789")).toBe("1700000000.123");
  });

  it("zero-pads the milliseconds", () => {
    expect(olderPageEnd("1700000000008999999")).toBe("1700000000.009");
    expect(newerPageStart("1700000000005000000")).toBe("1700000000.005");
  });

  it("floors without double rounding the nanoseconds up", () => {
    expect(newerPageStart("1700000000123999999")).toBe("1700000000.123");
    expect(olderPageEnd("1700000000123999999")).toBe("1700000000.124");
  });

  it("carries into the next second", () => {
    expect(Number(olderPageEnd("1700000000999999999"))).toBe(1700000001);
  });
});

describe("logLevel: labels", () => {
  it("maps the level label", () => {
    const cases: [string, LogLevel][] = [
      ["fatal", "error"],
      ["panic", "error"],
      ["critical", "error"],
      ["crit", "error"],
      ["error", "error"],
      ["err", "error"],
      ["warning", "warn"],
      ["warn", "warn"],
      ["info", "info"],
      ["notice", "info"],
      ["debug", "debug"],
      ["trace", "debug"],
    ];
    for (const [label, level] of cases) {
      expect(logLevel("plain line", { level: label })).toBe(level);
    }
  });

  it("uses detected_level when there is no level label", () => {
    expect(logLevel("plain line", { detected_level: "warn" })).toBe("warn");
    expect(logLevel("plain line", { detected_level: "trace" })).toBe("debug");
  });

  it("prefers the level label over detected_level", () => {
    expect(
      logLevel("plain line", { level: "debug", detected_level: "error" }),
    ).toBe("debug");
  });

  it("prefers a label over the line's content", () => {
    expect(logLevel("ERROR: something broke", { level: "info" })).toBe("info");
  });

  it("falls through detected_level=unknown to the line", () => {
    expect(
      logLevel('{"level":"error","msg":"x"}', { detected_level: "unknown" }),
    ).toBe("error");
    expect(logLevel("plain line", { detected_level: "unknown" })).toBeNull();
  });
});

describe("logLevel: structured fields", () => {
  it("reads a JSON level, severity or lvl field", () => {
    expect(logLevel('{"msg":"x","level":"warn"}')).toBe("warn");
    expect(logLevel('{"severity":"debug","msg":"x"}')).toBe("debug");
    expect(logLevel('{"lvl":"info"}')).toBe("info");
    expect(logLevel('{"level":"fatal"}')).toBe("error");
  });

  it("reads a logfmt level field", () => {
    expect(logLevel("ts=1 level=error msg=boom")).toBe("error");
    expect(logLevel("level=warning msg=slow")).toBe("warn");
  });

  it("prefers the structured field over words in the message", () => {
    expect(logLevel('{"level":"info","msg":"error count 0"}')).toBe("info");
    expect(logLevel('level=debug msg="retry after error"')).toBe("debug");
  });
});

describe("logLevel: bare words", () => {
  it("reads error-like words as error", () => {
    expect(logLevel("ERROR: connection refused")).toBe("error");
    expect(logLevel("panic: runtime error: index out of range")).toBe("error");
    expect(logLevel("Uncaught TypeError: x is undefined")).toBe("error");
    expect(logLevel("unhandled Exception in thread main")).toBe("error");
    expect(logLevel("FATAL could not start")).toBe("error");
  });

  it("reads warn and warning as warn", () => {
    expect(logLevel("WARNING: disk almost full")).toBe("warn");
    expect(logLevel("[warn] slow query")).toBe("warn");
  });

  it("returns null when nothing indicates a level", () => {
    expect(logLevel("GET /healthz 200 3ms")).toBeNull();
    expect(logLevel("info: started")).toBeNull();
    expect(logLevel("")).toBeNull();
  });

  it("does not match error inside a longer word", () => {
    expect(logLevel("no terrors here")).toBeNull();
  });
});

describe("logRange", () => {
  it("accepts every log range name", () => {
    for (const name of ["5m", "15m", "1h", "6h", "24h", "7d"] as const) {
      expect(logRange(name)).toBe(name);
    }
  });

  it("falls back to 1h for anything else, including metric-only ranges", () => {
    expect(logRange("3d")).toBe("1h");
    expect(logRange("")).toBe("1h");
    expect(logRange("30m")).toBe("1h");
  });

  it("gives each range its length in seconds", () => {
    expect(logRangeSeconds("5m")).toBe(300);
    expect(logRangeSeconds("15m")).toBe(900);
    expect(logRangeSeconds("1h")).toBe(3600);
    expect(logRangeSeconds("6h")).toBe(21600);
    expect(logRangeSeconds("24h")).toBe(86400);
    expect(logRangeSeconds("7d")).toBe(604800);
  });
});

describe("defaultLogQuery", () => {
  it("prefers the api job", () => {
    expect(defaultLogQuery(["job"], ["web", "api"])).toBe('{job="api"}');
  });

  it("falls back to the first job", () => {
    expect(defaultLogQuery(["job"], ["web", "picron"])).toBe('{job="web"}');
  });

  it("falls back to any stream of the first label not starting with __", () => {
    expect(defaultLogQuery(["__stream_shard__", "container", "job"], [])).toBe(
      '{container=~".+"}',
    );
  });

  it("falls back to any job when there are no usable labels", () => {
    expect(defaultLogQuery([], [])).toBe('{job=~".+"}');
    expect(defaultLogQuery(["__internal"], [])).toBe('{job=~".+"}');
  });
});
