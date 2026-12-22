import { describe, expect, it } from "bun:test";

import {
  ACTIVITY_PAGE_SIZE,
  type ActivityRange,
  activityKey,
  activityPage,
  activityQueryFromKey,
  activityRange,
  facetDays,
  statusClassOf,
  type UrlReader,
} from "./activity";

function url(query: string): UrlReader {
  const params = new URLSearchParams(query);
  return {
    get: (key) => params.get(key) ?? "",
    getAll: (key) => params.getAll(key),
  };
}

function key(query: string, page = 1): string {
  return activityKey(url(query), page);
}

const NOW = Date.parse("2025-12-11T12:00:00.000Z");
const HOUR = 3_600_000;

describe("activityRange", () => {
  it("accepts every known range", () => {
    const ranges: ActivityRange[] = ["1h", "24h", "7d", "30d", "90d"];
    for (const range of ranges) expect(activityRange(range)).toBe(range);
  });

  it("defaults anything else to 24h", () => {
    expect(activityRange("")).toBe("24h");
    expect(activityRange("2h")).toBe("24h");
    expect(activityRange("7D")).toBe("24h");
    expect(activityRange(" 7d")).toBe("24h");
    expect(activityRange("toString")).toBe("24h");
  });
});

describe("facetDays", () => {
  it("covers each range in whole days", () => {
    expect(facetDays("1h")).toBe(1);
    expect(facetDays("24h")).toBe(1);
    expect(facetDays("7d")).toBe(7);
    expect(facetDays("30d")).toBe(30);
    expect(facetDays("90d")).toBe(90);
  });
});

describe("statusClassOf", () => {
  it("is null without a status", () => {
    expect(statusClassOf(null)).toBeNull();
  });

  it("buckets 5xx as server errors", () => {
    expect(statusClassOf(500)).toBe("server_error");
    expect(statusClassOf(503)).toBe("server_error");
    expect(statusClassOf(599)).toBe("server_error");
  });

  it("buckets 4xx as client errors", () => {
    expect(statusClassOf(400)).toBe("client_error");
    expect(statusClassOf(404)).toBe("client_error");
    expect(statusClassOf(499)).toBe("client_error");
  });

  it("buckets everything below 400 as success", () => {
    expect(statusClassOf(399)).toBe("success");
    expect(statusClassOf(301)).toBe("success");
    expect(statusClassOf(200)).toBe("success");
    expect(statusClassOf(101)).toBe("success");
  });
});

describe("activityPage", () => {
  it("floors a fractional page", () => {
    expect(activityPage("1.5")).toBe(1);
    expect(activityPage("2.9")).toBe(2);
  });

  it("keeps a whole page", () => {
    expect(activityPage("7")).toBe(7);
  });

  it("falls back to 1 for anything that is not a finite page of at least 1", () => {
    for (const raw of ["Infinity", "NaN", "", "-3", "0", "1e300"]) {
      expect(activityPage(raw)).toBe(1);
    }
  });
});

describe("activityKey", () => {
  it("is the same whatever the parameter order", () => {
    expect(key("category=auth&severity=error&q=login&range=7d")).toBe(
      key("range=7d&q=login&severity=error&category=auth"),
    );
  });

  it("is the same whatever the order of list values", () => {
    expect(key("category=storage&category=auth")).toBe(
      key("category=auth&category=storage"),
    );
    expect(key("method=POST&method=GET")).toBe(key("method=GET&method=POST"));
  });

  it("deduplicates list values", () => {
    expect(key("category=auth&category=auth&severity=warn&severity=warn")).toBe(
      key("category=auth&severity=warn"),
    );
  });

  it("drops unknown list values", () => {
    expect(key("category=auth&category=nope")).toBe(key("category=auth"));
    expect(key("severity=fatal")).toBe(key(""));
    expect(key("actorType=robot&actorType=user")).toBe(key("actorType=user"));
    expect(key("method=FETCH&method=get")).toBe(key(""));
  });

  it("ignores unknown parameters", () => {
    expect(key("foo=bar&category=auth")).toBe(key("category=auth"));
  });

  it("distinguishes different filters", () => {
    expect(key("category=auth")).not.toBe(key("category=storage"));
    expect(key("severity=warn")).not.toBe(key(""));
    expect(key("q=a")).not.toBe(key("q=b"));
    expect(key("actorId=a")).not.toBe(key("action=a"));
  });

  it("keeps a valid status class and drops an invalid one", () => {
    expect(key("status=server_error")).not.toBe(key(""));
    expect(key("status=bogus")).toBe(key(""));
    expect(key("status=500")).toBe(key(""));
  });

  it("trims text filters and drops empty ones", () => {
    expect(key("q=%20%20login%20")).toBe(key("q=login"));
    expect(key("q=%20%20%20")).toBe(key(""));
    expect(key("actorId=%20u1%20")).toBe(key("actorId=u1"));
    expect(key("action=%20")).toBe(key(""));
    expect(key("pathPrefix=%20/api%20")).toBe(key("pathPrefix=/api"));
    expect(key("ip=%20%20")).toBe(key(""));
  });

  it("caps q at 255 characters", () => {
    expect(key(`q=${"a".repeat(300)}`)).toBe(key(`q=${"a".repeat(255)}`));
    expect(key(`q=${"a".repeat(255)}`)).not.toBe(key(`q=${"a".repeat(254)}`));
  });

  it("caps each text filter at the API query schema's limit", () => {
    const caps: Array<[string, number]> = [
      ["actorId", 255],
      ["action", 128],
      ["pathPrefix", 512],
      ["ip", 64],
    ];
    for (const [name, cap] of caps) {
      expect(key(`${name}=${"a".repeat(cap + 50)}`)).toBe(
        key(`${name}=${"a".repeat(cap)}`),
      );
      expect(key(`${name}=${"a".repeat(cap)}`)).not.toBe(
        key(`${name}=${"a".repeat(cap - 1)}`),
      );
    }
  });

  it("caps text filters after trimming", () => {
    expect(key(`ip=%20%20%20${"a".repeat(64)}%20%20`)).toBe(
      key(`ip=${"a".repeat(64)}`),
    );
    expect(key(`q=%20${"a".repeat(255)}%20`)).toBe(key(`q=${"a".repeat(255)}`));
  });

  it("defaults the range to 24h", () => {
    expect(key("")).toBe(key("range=24h"));
    expect(key("range=bogus")).toBe(key("range=24h"));
    expect(key("range=7d")).not.toBe(key("range=24h"));
  });

  it("includes the page", () => {
    expect(key("", 2)).not.toBe(key("", 1));
    expect(key("", 3)).toBe(key("", 3));
  });

  it("clamps the page to at least 1", () => {
    expect(key("", 0)).toBe(key("", 1));
    expect(key("", -4)).toBe(key("", 1));
  });

  it("keys an infinite page as page 1", () => {
    expect(key("", Number.POSITIVE_INFINITY)).toBe(key("", 1));
    expect(
      activityQueryFromKey(key("", Number.POSITIVE_INFINITY), NOW).page,
    ).toBe(1);
  });

  it("keys a fractional page 1.5 as page 1", () => {
    expect(key("", 1.5)).toBe(key("", 1));
    expect(activityQueryFromKey(key("", 1.5), NOW).page).toBe(1);
  });
});

describe("activityQueryFromKey", () => {
  it("restores the page and the page size", () => {
    const query = activityQueryFromKey(key("", 3), NOW);
    expect(query.page).toBe(3);
    expect(query.limit).toBe(50);
    expect(ACTIVITY_PAGE_SIZE).toBe(50);
  });

  it("restores a clamped page as 1", () => {
    expect(activityQueryFromKey(key("", 0), NOW).page).toBe(1);
  });

  it("resolves from against now by the range", () => {
    const cases: Array<[string, number]> = [
      ["1h", 1],
      ["24h", 24],
      ["7d", 168],
      ["30d", 720],
      ["90d", 2_160],
    ];
    for (const [range, hours] of cases) {
      expect(activityQueryFromKey(key(`range=${range}`), NOW).from).toBe(
        new Date(NOW - hours * HOUR).toISOString(),
      );
    }
  });

  it("resolves the default range as 24 hours", () => {
    expect(activityQueryFromKey(key("range=nope"), NOW).from).toBe(
      new Date(NOW - 24 * HOUR).toISOString(),
    );
  });

  it("slides the window with now while the key stays fixed", () => {
    const k = key("range=1h");
    const later = NOW + 10 * 60_000;
    expect(activityQueryFromKey(k, later).from).toBe(
      new Date(later - HOUR).toISOString(),
    );
  });

  it("restores lists sorted, deduplicated and limited to known values", () => {
    const query = activityQueryFromKey(
      key(
        [
          "category=storage",
          "category=auth",
          "category=auth",
          "category=nope",
          "severity=warn",
          "severity=error",
          "actorType=user",
          "actorType=system",
          "actorType=robot",
          "method=POST",
          "method=GET",
          "method=FETCH",
        ].join("&"),
      ),
      NOW,
    );
    expect(query.category).toEqual(["auth", "storage"]);
    expect(query.severity).toEqual(["error", "warn"]);
    expect(query.actorType).toEqual(["system", "user"]);
    expect(query.method).toEqual(["GET", "POST"]);
  });

  it("leaves empty lists undefined", () => {
    const query = activityQueryFromKey(key("category=nope"), NOW);
    expect(query.category).toBeUndefined();
    expect(query.severity).toBeUndefined();
    expect(query.actorType).toBeUndefined();
    expect(query.method).toBeUndefined();
  });

  it("restores the status class", () => {
    expect(
      activityQueryFromKey(key("status=client_error"), NOW).statusClass,
    ).toBe("client_error");
    expect(
      activityQueryFromKey(key("status=bogus"), NOW).statusClass,
    ).toBeUndefined();
  });

  it("restores trimmed text filters", () => {
    const query = activityQueryFromKey(
      key(
        "q=%20login%20&actorId=%20u1&action=auth.sign_in_failed&pathPrefix=/api/&ip=10.0.0.1%20",
      ),
      NOW,
    );
    expect(query.q).toBe("login");
    expect(query.actorId).toBe("u1");
    expect(query.action).toBe("auth.sign_in_failed");
    expect(query.pathPrefix).toBe("/api/");
    expect(query.ip).toBe("10.0.0.1");
  });

  it("leaves absent text filters undefined", () => {
    const query = activityQueryFromKey(key("q=%20"), NOW);
    expect(query.q).toBeUndefined();
    expect(query.actorId).toBeUndefined();
    expect(query.action).toBeUndefined();
    expect(query.pathPrefix).toBeUndefined();
    expect(query.ip).toBeUndefined();
  });

  it("restores capped text filters", () => {
    const query = activityQueryFromKey(
      key(
        [
          `q=${"b".repeat(400)}`,
          `actorId=${"c".repeat(400)}`,
          `action=${"d".repeat(400)}`,
          `pathPrefix=/${"e".repeat(700)}`,
          `ip=${"f".repeat(100)}`,
        ].join("&"),
      ),
      NOW,
    );
    expect(query.q).toBe("b".repeat(255));
    expect(query.actorId).toBe("c".repeat(255));
    expect(query.action).toBe("d".repeat(128));
    expect(query.pathPrefix).toBe(`/${"e".repeat(511)}`);
    expect(query.ip).toBe("f".repeat(64));
  });

  it("round-trips text with key-like characters", () => {
    const tricky = "a&b=c|d,e:f g%h;i";
    const query = activityQueryFromKey(
      key(`q=${encodeURIComponent(tricky)}`),
      NOW,
    );
    expect(query.q).toBe(tricky);
  });
});
