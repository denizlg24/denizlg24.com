import { describe, expect, it, mock } from "bun:test";

import { type JobOptions, PAPERS, paperSchema } from "@/lib/contract";
import type { Capabilities } from "@/lib/printers/capabilities";

// The marker throws outside the react-server condition, and lib/auth cannot load
// inside it, so one run covers both only with the marker out of the way.
mock.module("server-only", () => ({}));
const { jobAttributes } = await import("./render");

const options = (overrides: Partial<JobOptions> = {}): JobOptions => ({
  copies: 1,
  color: false,
  doubleSided: false,
  paper: "a4",
  pages: null,
  ...overrides,
});

const printer = (overrides: Partial<Capabilities> = {}): Capabilities => ({
  formats: ["application/pdf"],
  color: true,
  doubleSided: true,
  papers: ["a4", "a5", "a3", "letter", "photo"],
  maxCopies: 99,
  scaling: ["auto", "fit", "fill", "none"],
  colorModes: ["auto", "color", "monochrome"],
  resolution: 600,
  rasterTypes: ["srgb_8", "sgray_8"],
  sheetBack: "normal",
  ...overrides,
});

const MONO = printer({ color: false, colorModes: ["monochrome"] });

function sent(
  name: string,
  job: JobOptions,
  capabilities: Capabilities,
  landscape = false,
) {
  return jobAttributes(job, capabilities, landscape).find(
    (attribute) => attribute.name === name,
  )?.value;
}

describe("jobAttributes", () => {
  it("asks a colour printer for colour", () => {
    expect(sent("print-color-mode", options({ color: true }), printer())).toBe(
      "color",
    );
  });

  it("asks a colour printer for monochrome when colour is off", () => {
    expect(sent("print-color-mode", options(), printer())).toBe("monochrome");
  });

  it("sends colour asked of a mono printer as monochrome", () => {
    expect(sent("print-color-mode", options({ color: true }), MONO)).toBe(
      "monochrome",
    );
  });

  it("never asks for colour of a printer that names no colour modes", () => {
    const silent = printer({ color: false, colorModes: [] });
    expect(sent("print-color-mode", options({ color: true }), silent)).not.toBe(
      "color",
    );
  });

  it("prints one side unless asked for two", () => {
    expect(sent("sides", options(), printer())).toBe("one-sided");
    expect(sent("sides", options(), printer(), true)).toBe("one-sided");
  });

  it("turns two-sided portrait pages on the long edge", () => {
    expect(sent("sides", options({ doubleSided: true }), printer())).toBe(
      "two-sided-long-edge",
    );
  });

  it("turns two-sided landscape pages on the short edge", () => {
    expect(sent("sides", options({ doubleSided: true }), printer(), true)).toBe(
      "two-sided-short-edge",
    );
  });

  it.each([
    [true, false],
    [true, true],
    [false, false],
    [false, true],
  ])(
    "says nothing of sides to a single-sided printer (two asked: %p, landscape: %p)",
    (doubleSided, landscape) => {
      const names = jobAttributes(
        options({ doubleSided }),
        printer({ doubleSided: false }),
        landscape,
      ).map(({ name }) => name);
      expect(names).not.toContain("sides");
    },
  );

  it.each(paperSchema.options)("asks for %s by its keyword", (paper) => {
    expect(sent("media", options({ paper }), printer())).toBe(
      PAPERS[paper].keyword,
    );
  });

  it("asks for the copies", () => {
    expect(sent("copies", options({ copies: 3 }), printer())).toBe(3);
  });

  it("never asks for more copies than the printer makes", () => {
    const copies = sent(
      "copies",
      options({ copies: 5 }),
      printer({ maxCopies: 2 }),
    );
    expect(copies === undefined || Number(copies) <= 2).toBe(true);
  });

  it.each([[["auto"]], [["none"]], [["fit", "fill"]], [[]]])(
    "asks only for a scaling among %p",
    (scaling: string[]) => {
      const asked = sent("print-scaling", options(), printer({ scaling }));
      expect(asked === undefined || scaling.includes(String(asked))).toBe(true);
    },
  );

  it("sends no attribute twice", () => {
    const names = jobAttributes(
      options({ copies: 2, color: true, doubleSided: true }),
      printer(),
      true,
    ).map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
  });
});
