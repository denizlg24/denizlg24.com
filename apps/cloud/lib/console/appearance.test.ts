import { describe, expect, test } from "bun:test";

import {
  APPEARANCE_STORAGE_KEY,
  type Appearance,
  appearanceAttributes,
  DEFAULT_APPEARANCE,
  type Density,
  initialSidebarCollapsed,
  type MotionPreference,
  parseAppearance,
  SIDEBAR_COLLAPSED_KEY,
  type SidebarDefault,
  serializeAppearance,
} from "./appearance";

const DEFAULTS: Appearance = {
  density: "comfortable",
  sidebar: "remember",
  motion: "system",
};

const ALL_DENSITIES: Density[] = ["comfortable", "compact"];
const ALL_SIDEBARS: SidebarDefault[] = ["remember", "expanded", "collapsed"];
const ALL_MOTIONS: MotionPreference[] = ["system", "reduce"];

function everyAppearance(): Appearance[] {
  return ALL_DENSITIES.flatMap((density) =>
    ALL_SIDEBARS.flatMap((sidebar) =>
      ALL_MOTIONS.map((motion) => ({ density, sidebar, motion })),
    ),
  );
}

describe("storage keys", () => {
  test("appearance lives under cloud:appearance", () => {
    expect(APPEARANCE_STORAGE_KEY).toBe("cloud:appearance");
  });

  test("the last sidebar state lives under cloud:sidebar-collapsed", () => {
    expect(SIDEBAR_COLLAPSED_KEY).toBe("cloud:sidebar-collapsed");
  });
});

describe("defaults", () => {
  test("default appearance is comfortable, remember, system", () => {
    expect(DEFAULT_APPEARANCE).toEqual(DEFAULTS);
  });
});

describe("parseAppearance", () => {
  test("nothing stored gives the defaults", () => {
    expect(parseAppearance(null)).toEqual(DEFAULTS);
  });

  test.each([
    ["empty string", ""],
    ["truncated object", '{"density":"compact"'],
    ["bare word", "compact"],
    ["single quotes", "{'density':'compact'}"],
  ])("invalid JSON (%s) gives the defaults without throwing", (_, raw) => {
    expect(() => parseAppearance(raw)).not.toThrow();
    expect(parseAppearance(raw)).toEqual(DEFAULTS);
  });

  test.each([
    ["empty array", "[]"],
    ["array of values", '["compact","collapsed","reduce"]'],
    [
      "array holding an appearance",
      '[{"density":"compact","sidebar":"collapsed","motion":"reduce"}]',
    ],
  ])("an array (%s) gives the defaults", (_, raw) => {
    expect(parseAppearance(raw)).toEqual(DEFAULTS);
  });

  test.each([
    ["JSON null", "null"],
    ["number", "42"],
    ["string", '"compact"'],
    ["boolean", "true"],
  ])("a non-object (%s) gives the defaults", (_, raw) => {
    expect(parseAppearance(raw)).toEqual(DEFAULTS);
  });

  test("an empty object gives the defaults", () => {
    expect(parseAppearance("{}")).toEqual(DEFAULTS);
  });

  test("a known density with an unknown sidebar keeps the density and defaults the rest", () => {
    expect(parseAppearance('{"density":"compact","sidebar":"bogus"}')).toEqual({
      density: "compact",
      sidebar: "remember",
      motion: "system",
    });
  });

  test("only the motion field set keeps it and defaults the others", () => {
    expect(parseAppearance('{"motion":"reduce"}')).toEqual({
      density: "comfortable",
      sidebar: "remember",
      motion: "reduce",
    });
  });

  test("only the sidebar field set keeps it and defaults the others", () => {
    expect(parseAppearance('{"sidebar":"collapsed"}')).toEqual({
      density: "comfortable",
      sidebar: "collapsed",
      motion: "system",
    });
  });

  test("an unknown density falls back alone while valid siblings survive", () => {
    expect(
      parseAppearance(
        '{"density":"spacious","sidebar":"expanded","motion":"reduce"}',
      ),
    ).toEqual({
      density: "comfortable",
      sidebar: "expanded",
      motion: "reduce",
    });
  });

  test("an unknown motion falls back alone while valid siblings survive", () => {
    expect(
      parseAppearance(
        '{"density":"compact","sidebar":"collapsed","motion":"fast"}',
      ),
    ).toEqual({ density: "compact", sidebar: "collapsed", motion: "system" });
  });

  test("values of the wrong JSON type fall back per field", () => {
    expect(
      parseAppearance('{"density":1,"sidebar":true,"motion":null}'),
    ).toEqual(DEFAULTS);
  });

  test("values are matched case-sensitively", () => {
    expect(
      parseAppearance(
        '{"density":"Compact","sidebar":"COLLAPSED","motion":"Reduce"}',
      ),
    ).toEqual(DEFAULTS);
  });

  test("every allowed combination is read back as stored", () => {
    for (const appearance of everyAppearance()) {
      expect(parseAppearance(JSON.stringify(appearance))).toEqual(appearance);
    }
  });

  test("extra stored keys are not carried into the result", () => {
    expect(
      parseAppearance(
        '{"density":"compact","sidebar":"expanded","motion":"reduce","theme":"dark"}',
      ),
    ).toEqual({ density: "compact", sidebar: "expanded", motion: "reduce" });
  });
});

describe("serializeAppearance", () => {
  test("round-trips every allowed combination through parseAppearance", () => {
    for (const appearance of everyAppearance()) {
      expect(parseAppearance(serializeAppearance(appearance))).toEqual(
        appearance,
      );
    }
  });

  test("writes valid JSON", () => {
    const raw = serializeAppearance({
      density: "compact",
      sidebar: "collapsed",
      motion: "reduce",
    });
    expect(() => JSON.parse(raw)).not.toThrow();
  });

  test("drops keys that are not part of the appearance", () => {
    const withExtra = {
      density: "compact" as const,
      sidebar: "expanded" as const,
      motion: "reduce" as const,
      theme: "dark",
      version: 3,
    };
    const parsed: object = JSON.parse(serializeAppearance(withExtra));
    expect(Object.keys(parsed).sort()).toEqual([
      "density",
      "motion",
      "sidebar",
    ]);
    expect(parseAppearance(serializeAppearance(withExtra))).toEqual({
      density: "compact",
      sidebar: "expanded",
      motion: "reduce",
    });
  });
});

describe("initialSidebarCollapsed", () => {
  const withSidebar = (sidebar: SidebarDefault): Appearance => ({
    ...DEFAULTS,
    sidebar,
  });

  test.each([["1"], ["0"], [null], ["true"]])(
    "expanded starts open whatever was last stored (%p)",
    (last) => {
      expect(initialSidebarCollapsed(withSidebar("expanded"), last)).toBe(
        false,
      );
    },
  );

  test.each([["1"], ["0"], [null], ["true"]])(
    "collapsed starts collapsed whatever was last stored (%p)",
    (last) => {
      expect(initialSidebarCollapsed(withSidebar("collapsed"), last)).toBe(
        true,
      );
    },
  );

  test('remember restores a collapsed sidebar when the last state is "1"', () => {
    expect(initialSidebarCollapsed(withSidebar("remember"), "1")).toBe(true);
  });

  test.each([["0"], [null], [""], ["true"], ["01"], [" 1"]])(
    'remember starts open for any last state other than "1" (%p)',
    (last) => {
      expect(initialSidebarCollapsed(withSidebar("remember"), last)).toBe(
        false,
      );
    },
  );

  test("density and motion do not affect the initial sidebar state", () => {
    const compactReduced: Appearance = {
      density: "compact",
      sidebar: "remember",
      motion: "reduce",
    };
    expect(initialSidebarCollapsed(compactReduced, "1")).toBe(true);
    expect(initialSidebarCollapsed(compactReduced, null)).toBe(false);
  });
});

describe("appearanceAttributes", () => {
  test("mirrors density and motion onto data attributes", () => {
    expect(
      appearanceAttributes({
        density: "compact",
        sidebar: "collapsed",
        motion: "reduce",
      }),
    ).toEqual({ "data-density": "compact", "data-motion": "reduce" });
  });

  test("the defaults give comfortable and system", () => {
    expect(appearanceAttributes(DEFAULTS)).toEqual({
      "data-density": "comfortable",
      "data-motion": "system",
    });
  });

  test("the sidebar preference is not exposed as an attribute", () => {
    expect(
      Object.keys(
        appearanceAttributes({ ...DEFAULTS, sidebar: "expanded" }),
      ).sort(),
    ).toEqual(["data-density", "data-motion"]);
  });
});
