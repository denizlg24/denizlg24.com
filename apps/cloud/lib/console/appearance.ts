/**
 * Console appearance preferences: client-side only, one JSON document in
 * localStorage. The theme keeps its own key (`@repo/cloud-ui/theme`).
 */

export const APPEARANCE_STORAGE_KEY = "cloud:appearance";
/** The shell's last collapsed state, written on every toggle. */
export const SIDEBAR_COLLAPSED_KEY = "cloud:sidebar-collapsed";

export const DENSITIES = ["comfortable", "compact"] as const;
export type Density = (typeof DENSITIES)[number];

export const SIDEBAR_DEFAULTS = ["remember", "expanded", "collapsed"] as const;
export type SidebarDefault = (typeof SIDEBAR_DEFAULTS)[number];

export const MOTION_PREFERENCES = ["system", "reduce"] as const;
export type MotionPreference = (typeof MOTION_PREFERENCES)[number];

export interface Appearance {
  density: Density;
  sidebar: SidebarDefault;
  motion: MotionPreference;
}

export const DEFAULT_APPEARANCE: Appearance = {
  density: "comfortable",
  sidebar: "remember",
  motion: "system",
};

function pick<T extends string>(
  options: readonly T[],
  value: unknown,
  fallback: T,
): T {
  return options.find((option) => option === value) ?? fallback;
}

/**
 * Never throws: unreadable JSON, a non-object, or an unknown value for one
 * field falls back to the default for that field only.
 */
export function parseAppearance(raw: string | null): Appearance {
  if (raw === null) return DEFAULT_APPEARANCE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_APPEARANCE;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return DEFAULT_APPEARANCE;
  }
  const record = new Map(Object.entries(parsed));
  return {
    density: pick(DENSITIES, record.get("density"), DEFAULT_APPEARANCE.density),
    sidebar: pick(
      SIDEBAR_DEFAULTS,
      record.get("sidebar"),
      DEFAULT_APPEARANCE.sidebar,
    ),
    motion: pick(
      MOTION_PREFERENCES,
      record.get("motion"),
      DEFAULT_APPEARANCE.motion,
    ),
  };
}

export function serializeAppearance(appearance: Appearance): string {
  return JSON.stringify({
    density: appearance.density,
    sidebar: appearance.sidebar,
    motion: appearance.motion,
  });
}

/** `lastCollapsed` is the raw `SIDEBAR_COLLAPSED_KEY` value; only `"1"` means collapsed. */
export function initialSidebarCollapsed(
  appearance: Appearance,
  lastCollapsed: string | null,
): boolean {
  switch (appearance.sidebar) {
    case "expanded":
      return false;
    case "collapsed":
      return true;
    default:
      return lastCollapsed === "1";
  }
}

/** The attributes `<html>` carries; `globals.css` keys the `compact:` variant and the motion override on them. */
export function appearanceAttributes(
  appearance: Appearance,
): Record<"data-density" | "data-motion", string> {
  return {
    "data-density": appearance.density,
    "data-motion": appearance.motion,
  };
}

/**
 * Runs before first paint from the root layout, like the theme script, so a
 * compact or reduced-motion console never renders one frame without it.
 */
export const appearanceScript = `(() => {
  try {
    var raw = window.localStorage.getItem(${JSON.stringify(APPEARANCE_STORAGE_KEY)});
    var value = raw ? JSON.parse(raw) : null;
    var root = document.documentElement;
    root.setAttribute("data-density", value && value.density === "compact" ? "compact" : "comfortable");
    root.setAttribute("data-motion", value && value.motion === "reduce" ? "reduce" : "system");
  } catch (_) {}
})();`;
