/** Below this WCAG relative luminance a brand reads as black: it follows the text colour. */
export const MONOCHROME_LUMINANCE = 0.04;

/**
 * WCAG's 3:1 floor for graphics, raised to text contrast on the dark theme:
 * thin-stroked marks (PostgreSQL's elephant) still vanish at 3:1 on the
 * dark tile.
 */
export const MARK_MIN_CONTRAST = { light: 3, dark: 4.5 } as const;

/** The surfaces a mark sits on in each theme (`--surface`), the harder of page and tile. */
export const MARK_SURFACES = { light: "#F1F3E0", dark: "#3D463C" } as const;

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) return null;
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b]
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

function linear(value: number): number {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminanceOf([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG relative luminance of a `RRGGBB` hex (with or without `#`); null if malformed. */
export function relativeLuminance(hex: string): number | null {
  const rgb = parseHex(hex);
  return rgb ? luminanceOf(rgb) : null;
}

/** WCAG contrast ratio between two hexes (1–21); null if either is malformed. */
export function contrastRatio(a: string, b: string): number | null {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mix(from: Rgb, to: Rgb, t: number): Rgb {
  return [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
  ];
}

/**
 * The brand colour moved toward white (on a dark surface) or black (on a light
 * one) in 5% steps until it reaches `minContrast` against `surface`. The
 * colour itself when it already does.
 */
export function legibleOn(
  hex: string,
  surface: string,
  minContrast: number = MARK_MIN_CONTRAST.light,
): string {
  const rgb = parseHex(hex);
  const base = parseHex(surface);
  if (!rgb || !base) return hex;
  const target: Rgb = luminanceOf(base) < 0.18 ? [255, 255, 255] : [0, 0, 0];
  for (let step = 0; step <= 20; step += 1) {
    const candidate = toHex(mix(rgb, target, step / 20));
    if ((contrastRatio(candidate, surface) ?? 0) >= minContrast) {
      return candidate;
    }
  }
  return toHex(target);
}

/**
 * The fills a brand mark uses: `null` for near-black brands (Next.js, Rust,
 * GitHub, …) and malformed hexes, which follow `currentColor`; otherwise the
 * brand colour per theme, adjusted only as far as legibility needs: 3:1
 * against the light surface, 4.5:1 against the dark one.
 */
export function brandFills(
  hex: string,
): { light: string; dark: string } | null {
  const luminance = relativeLuminance(hex);
  if (luminance === null || luminance < MONOCHROME_LUMINANCE) return null;
  const brand = `#${hex.trim().replace(/^#/, "").toUpperCase()}`;
  return {
    light: legibleOn(brand, MARK_SURFACES.light, MARK_MIN_CONTRAST.light),
    dark: legibleOn(brand, MARK_SURFACES.dark, MARK_MIN_CONTRAST.dark),
  };
}
