import { describe, expect, test } from "bun:test";
import {
  appOrigins,
  catalog,
  groups,
  healthPaths,
  internalOrigins,
} from "./catalog";

const ids = catalog.map((service) => service.id);

function unknownKeys(map: Readonly<Record<string, string>>): string[] {
  return Object.keys(map).filter((id) => !ids.includes(id));
}

describe("catalog", () => {
  test("every service id is unique", () => {
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  test("every service's group is a known group", () => {
    const known = new Set<string>(groups);
    expect(catalog.filter((service) => !known.has(service.group))).toEqual([]);
  });

  test("every app origin belongs to a catalog service", () => {
    expect(unknownKeys(appOrigins)).toEqual([]);
  });

  test("every internal origin belongs to a catalog service", () => {
    expect(unknownKeys(internalOrigins)).toEqual([]);
  });

  test("every health path belongs to a catalog service", () => {
    expect(unknownKeys(healthPaths)).toEqual([]);
  });

  test("no service has both an app origin and an internal origin", () => {
    expect(
      Object.keys(appOrigins).filter((id) =>
        Object.hasOwn(internalOrigins, id),
      ),
    ).toEqual([]);
  });

  test("every app origin is https", () => {
    expect(
      Object.values(appOrigins).filter(
        (origin) => new URL(origin).protocol !== "https:",
      ),
    ).toEqual([]);
  });
});
