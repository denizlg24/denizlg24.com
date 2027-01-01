import { expect, test } from "bun:test";
import { matches, nearby } from "./nearby";
import { isNewer } from "./version";

test("matches familiar names across accents and rejects incidental generic words", () => {
  expect(matches("MERCADÃO CENTRO", "Mercadao")).toBe(true);
  expect(matches("Main Market", "Corner Market")).toBe(false);
  expect(matches("Atlas", "Atlasia")).toBe(false);
  expect(matches("Green Market", "Green House")).toBe(false);
  expect(matches("Green Market", "Green Market")).toBe(true);
  expect(matches("Shop Lisbon", "Other Lisbon")).toBe(false);
});
test("nearest matched shops leave room for the area fence", () => {
  const elements = Array.from({ length: 30 }, (_, i) => ({
    center: { lat: 0, lon: (30 - i) / 10000 },
    tags: { name: "Atlas" },
  }));
  const result = nearby(
    {
      elements: [
        ...elements,
        { lat: 0, lon: 0, tags: {} },
        { lat: 0, lon: 1, tags: { name: "Atlas" } },
      ],
    },
    { latitude: 0, longitude: 0 },
    ["Atlas"],
  );
  expect(result).toHaveLength(19);
  expect(result[0]?.longitude).toBe(0.0001);
});
test("only newer stable APK versions are offered", () => {
  expect(isNewer("0.10.0", "0.9.9")).toBe(true);
  for (const version of ["0.9.0", "0.9.9", "1.0.0-rc", "bad"])
    expect(isNewer(version, "0.9.9")).toBe(false);
});
