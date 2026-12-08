import { describe, expect, test } from "bun:test";

import { type IconSiteCandidate, pickGroupIconSite } from "./site-icon-store";

function at(iso: string): Date {
  return new Date(iso);
}

describe("pickGroupIconSite", () => {
  test("empty input gives null", () => {
    expect(pickGroupIconSite([], undefined)).toBeNull();
    expect(pickGroupIconSite([], "anything")).toBeNull();
  });

  test("the site named like the product wins over a newer one", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "shop-web", latestReadyAt: at("2026-12-05T00:00:00Z") },
      { site: "shop", latestReadyAt: at("2026-01-01T00:00:00Z") },
    ];
    expect(pickGroupIconSite(candidates, "shop")).toBe("shop");
  });

  test("the product site wins even when it has never been ready", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "alpha", latestReadyAt: at("2026-12-05T00:00:00Z") },
      { site: "product-site", latestReadyAt: null },
    ];
    expect(pickGroupIconSite(candidates, "product-site")).toBe("product-site");
  });

  test("without a product, picks the newest ready site", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "older", latestReadyAt: at("2026-12-01T00:00:00Z") },
      { site: "newest", latestReadyAt: at("2026-12-03T00:00:00Z") },
      { site: "middle", latestReadyAt: at("2026-12-02T00:00:00Z") },
    ];
    expect(pickGroupIconSite(candidates, undefined)).toBe("newest");
  });

  test("a product naming no candidate falls back to the newest ready site", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "older", latestReadyAt: at("2026-12-01T00:00:00Z") },
      { site: "newest", latestReadyAt: at("2026-12-03T00:00:00Z") },
    ];
    expect(pickGroupIconSite(candidates, "missing")).toBe("newest");
  });

  test("the product must equal the site name, not merely appear in it", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "shop-web", latestReadyAt: at("2026-12-01T00:00:00Z") },
      { site: "shopping", latestReadyAt: at("2026-12-02T00:00:00Z") },
      { site: "eshop", latestReadyAt: at("2026-12-03T00:00:00Z") },
    ];
    expect(pickGroupIconSite(candidates, "shop")).toBe("eshop");
  });

  test("sites never ready come after any ready site", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "aaa-never", latestReadyAt: null },
      { site: "zzz-ready", latestReadyAt: at("2020-01-01T00:00:00Z") },
      { site: "bbb-never", latestReadyAt: null },
    ];
    expect(pickGroupIconSite(candidates, undefined)).toBe("zzz-ready");
  });

  test("when no site was ever ready, the name that sorts first wins", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "zeta", latestReadyAt: null },
      { site: "alpha", latestReadyAt: null },
      { site: "mid", latestReadyAt: null },
    ];
    expect(pickGroupIconSite(candidates, undefined)).toBe("alpha");
  });

  test("equal ready times go to the name that sorts first", () => {
    const same = "2026-12-04T12:00:00Z";
    const candidates: IconSiteCandidate[] = [
      { site: "web-b", latestReadyAt: at(same) },
      { site: "web-a", latestReadyAt: at(same) },
      { site: "web-c", latestReadyAt: at(same) },
      { site: "aaa-older", latestReadyAt: at("2026-12-04T11:59:59Z") },
    ];
    expect(pickGroupIconSite(candidates, undefined)).toBe("web-a");
  });

  test("the pick does not depend on input order", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "c", latestReadyAt: at("2026-12-02T00:00:00Z") },
      { site: "a", latestReadyAt: null },
      { site: "b", latestReadyAt: at("2026-12-02T00:00:00Z") },
      { site: "d", latestReadyAt: at("2026-12-01T00:00:00Z") },
    ];
    const reversed = [...candidates].reverse();
    expect(pickGroupIconSite(candidates, undefined)).toBe("b");
    expect(pickGroupIconSite(reversed, undefined)).toBe("b");
  });

  test("a single candidate is picked whatever its ready time", () => {
    expect(
      pickGroupIconSite([{ site: "only", latestReadyAt: null }], undefined),
    ).toBe("only");
  });

  test("does not mutate its input", () => {
    const candidates: IconSiteCandidate[] = [
      { site: "b", latestReadyAt: null },
      { site: "a", latestReadyAt: at("2026-12-01T00:00:00Z") },
    ];
    const before = candidates.map((candidate) => candidate.site);
    pickGroupIconSite(candidates, undefined);
    expect(candidates.map((candidate) => candidate.site)).toEqual(before);
  });
});
