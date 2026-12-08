import { describe, expect, test } from "bun:test";

import {
  brandFills,
  contrastRatio,
  legibleOn,
  MARK_MIN_CONTRAST,
  MARK_SURFACES,
  relativeLuminance,
} from "./brand-color";

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function referenceLuminance(hex: string): number {
  const digits = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) =>
    channel(Number.parseInt(digits.slice(i, i + 2), 16)),
  );
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function referenceContrast(a: string, b: string): number {
  const x = referenceLuminance(a);
  const y = referenceLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const UPPER_HEX = /^#[0-9A-F]{6}$/;

type PerTheme = { light: number; dark: number };

/** Widens the constant so the spec'd per-theme shape can be compared against it. */
function perTheme(value: number | PerTheme): number | PerTheme {
  return value;
}

describe("relativeLuminance", () => {
  test("black is 0 and white is 1", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#FFFFFF")).toBe(1);
  });

  test("accepts the hex without a leading #", () => {
    expect(relativeLuminance("FFFFFF")).toBe(1);
    expect(relativeLuminance("000000")).toBe(0);
  });

  test("is case-insensitive", () => {
    expect(relativeLuminance("#1da1f2")).toBe(relativeLuminance("#1DA1F2"));
  });

  test("pure red weighs 0.2126", () => {
    expect(relativeLuminance("#FF0000")).toBeCloseTo(0.2126, 6);
  });

  test("matches the WCAG formula for a mid-tone", () => {
    expect(relativeLuminance("#336791")).toBeCloseTo(
      referenceLuminance("#336791"),
      6,
    );
    expect(relativeLuminance("#808080")).toBeCloseTo(
      referenceLuminance("#808080"),
      6,
    );
  });

  test.each([
    ["3-digit hex", "#FFF"],
    ["3-digit hex without #", "fff"],
    ["5 digits", "#12345"],
    ["7 digits", "#1234567"],
    ["non-hex characters", "#GGGGGG"],
    ["a colour name", "red"],
    ["empty", ""],
  ])("is null for %s", (_label, hex) => {
    expect(relativeLuminance(hex)).toBeNull();
  });
});

describe("contrastRatio", () => {
  test("black against white is 21", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 6);
  });

  test("a colour against itself is 1", () => {
    expect(contrastRatio("#336791", "#336791")).toBeCloseTo(1, 6);
  });

  test("is symmetric", () => {
    const ab = contrastRatio("#1DA1F2", "#F1F3E0");
    const ba = contrastRatio("#F1F3E0", "#1DA1F2");
    expect(ab).not.toBeNull();
    expect(ab).toBeCloseTo(ba ?? Number.NaN, 9);
  });

  test("matches the WCAG formula", () => {
    expect(contrastRatio("#FF0000", "#3D463C")).toBeCloseTo(
      referenceContrast("#FF0000", "#3D463C"),
      6,
    );
  });

  test("is null when either side is malformed", () => {
    expect(contrastRatio("#FFF", "#000000")).toBeNull();
    expect(contrastRatio("#000000", "#FFF")).toBeNull();
    expect(contrastRatio("nope", "nope")).toBeNull();
  });
});

describe("legibleOn", () => {
  test("returns a colour that already reaches the minimum unchanged", () => {
    expect(legibleOn("#1a1a1a", "#FFFFFF")).toBe("#1a1a1a");
    expect(legibleOn("336791", "#F1F3E0")).toBe("336791");
  });

  test("darkens a colour on a light surface in 5% steps until it reaches 3:1", () => {
    // #FFFF00 mixed 40% toward black is #999900 (3.04:1 on white); 35% is 2.6:1.
    expect(legibleOn("#FFFF00", "#FFFFFF")).toBe("#999900");
  });

  test("lightens a colour on a dark surface in 5% steps until it reaches the minimum", () => {
    // #336791 mixed 50% toward white is #99B3C8 (4.50:1 on #3D463C); 45% is 4.1:1.
    expect(legibleOn("#336791", "#3D463C", 4.5)).toBe("#99B3C8");
  });

  test("an adjusted colour comes back as uppercase #RRGGBB", () => {
    expect(legibleOn("ffff00", "#FFFFFF")).toBe("#999900");
  });

  test("an adjusted colour reaches the minimum against the surface", () => {
    const result = legibleOn("#4FC08D", "#F1F3E0", 3);
    expect(result).toMatch(UPPER_HEX);
    expect(referenceContrast(result, "#F1F3E0")).toBeGreaterThanOrEqual(3);
  });

  test("an unreachable minimum ends at pure white on a dark surface", () => {
    expect(legibleOn("#808080", "#3D463C", 21)).toBe("#FFFFFF");
  });

  test("an unreachable minimum ends at pure black on a light surface", () => {
    expect(legibleOn("#808080", "#F1F3E0", 21)).toBe("#000000");
  });

  test("malformed input is returned unchanged", () => {
    expect(legibleOn("#FFF", "#FFFFFF")).toBe("#FFF");
    expect(legibleOn("brand", "#3D463C")).toBe("brand");
  });
});

describe("constants", () => {
  test("a mark needs 3:1 on light and 4.5:1 on dark", () => {
    expect(perTheme(MARK_MIN_CONTRAST)).toEqual({ light: 3, dark: 4.5 });
  });

  test("marks sit on #F1F3E0 in light and #3D463C in dark", () => {
    expect(MARK_SURFACES).toEqual({ light: "#F1F3E0", dark: "#3D463C" });
  });
});

describe("brandFills", () => {
  test.each([
    ["pure black", "#000000"],
    ["GitHub's near-black", "#181717"],
    ["a dark grey under 0.04 luminance", "#2F2F2F"],
  ])("is null for %s", (_label, hex) => {
    expect(brandFills(hex)).toBeNull();
  });

  test.each([
    ["3-digit hex", "#FFF"],
    ["a word", "teal"],
    ["empty", ""],
  ])("is null for malformed input (%s)", (_label, hex) => {
    expect(brandFills(hex)).toBeNull();
  });

  test("a grey just above 0.04 luminance still gets fills", () => {
    expect(brandFills("#3A3A3A")).not.toBeNull();
  });

  test("a colour passing on light keeps it there and is lightened for dark", () => {
    expect(brandFills("#336791")).toEqual({
      light: "#336791",
      dark: "#99B3C8",
    });
  });

  test("a colour passing on dark keeps it there and is darkened for light", () => {
    const fills = brandFills("#FFFF00");
    expect(fills).not.toBeNull();
    expect(fills?.dark).toBe("#FFFF00");
    const light = fills?.light ?? "";
    expect(light).toMatch(UPPER_HEX);
    expect(
      referenceContrast(light, MARK_SURFACES.light),
    ).toBeGreaterThanOrEqual(3);
    expect(referenceLuminance(light)).toBeLessThan(
      referenceLuminance("#FFFF00"),
    );
  });

  test("an unchanged fill is returned as uppercase #RRGGBB", () => {
    expect(brandFills("336791")?.light).toBe("#336791");
    expect(brandFills("#ffff00")?.dark).toBe("#FFFF00");
  });

  test.each([
    "#FF0000",
    "#E34F26",
    "#1DA1F2",
    "#61DAFB",
    "#3178C6",
    "#4FC08D",
    "#00ADD8",
    "#3A3A3A",
  ])(
    "%s gets a light fill of at least 3:1 and a dark fill of at least 4.5:1",
    (hex) => {
      const fills = brandFills(hex);
      expect(fills).not.toBeNull();
      const light = fills?.light ?? "";
      const dark = fills?.dark ?? "";
      expect(light).toMatch(UPPER_HEX);
      expect(dark).toMatch(UPPER_HEX);
      expect(
        referenceContrast(light, MARK_SURFACES.light),
      ).toBeGreaterThanOrEqual(3);
      expect(
        referenceContrast(dark, MARK_SURFACES.dark),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );
});
