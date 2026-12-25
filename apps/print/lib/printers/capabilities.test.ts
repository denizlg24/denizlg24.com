import { describe, expect, it } from "bun:test";

import { PAPERS } from "@/lib/contract";
import type { Attributes, IppValue } from "@/lib/ipp/encoding";

import { describePrinter, formatFor } from "./capabilities";

const attributes = (entries: Record<string, IppValue[]> = {}): Attributes =>
  new Map(Object.entries(entries));

const statusOf = (...reasons: string[]) =>
  describePrinter(attributes({ "printer-state-reasons": reasons })).status;

describe("formatFor", () => {
  it("prefers PDF, wherever it is listed", () => {
    expect(
      formatFor({
        formats: ["image/urf", "image/pwg-raster", "application/pdf"],
      }),
    ).toBe("application/pdf");
  });

  it("takes PWG raster over Apple raster", () => {
    expect(formatFor({ formats: ["image/urf", "image/pwg-raster"] })).toBe(
      "image/pwg-raster",
    );
  });

  it("takes Apple raster when it is all there is", () => {
    expect(formatFor({ formats: ["image/jpeg", "image/urf"] })).toBe(
      "image/urf",
    );
  });

  it("is null when there is nothing to send", () => {
    expect(formatFor({ formats: [] })).toBeNull();
    expect(
      formatFor({ formats: ["application/octet-stream", "image/jpeg"] }),
    ).toBeNull();
  });
});

describe("describePrinter", () => {
  it("describes a whole colour printer", () => {
    const printer = describePrinter(
      attributes({
        "printer-uuid": ["urn:uuid:1c9f2a10-7f2b-4f8e-9d2a-3b1f5f0e9a11"],
        "printer-make-and-model": ["HP Color LaserJet MFP M283fdw"],
        "document-format-supported": ["application/pdf", "image/urf"],
        "color-supported": [true],
        "print-color-mode-supported": ["auto", "color", "monochrome"],
        "sides-supported": [
          "one-sided",
          "two-sided-long-edge",
          "two-sided-short-edge",
        ],
        "media-supported": [
          "na_letter_8.5x11in",
          "iso_a4_210x297mm",
          "iso_b5_176x250mm",
        ],
        "copies-supported": [{ low: 1, high: 40 }],
        "printer-state-reasons": ["none"],
        "marker-names": ["Black", "Cyan"],
        "marker-levels": [70, 35],
      }),
    );
    expect(printer.uuid).toContain("1c9f2a10-7f2b-4f8e-9d2a-3b1f5f0e9a11");
    expect(printer.model).toBe("HP Color LaserJet MFP M283fdw");
    expect(printer.capabilities.color).toBe(true);
    expect(printer.capabilities.doubleSided).toBe(true);
    expect(printer.capabilities.papers.toSorted()).toEqual(["a4", "letter"]);
    expect(formatFor(printer.capabilities)).toBe("application/pdf");
    expect(printer.status.problems).toEqual([]);
    expect(printer.status.warnings).toEqual([]);
    expect(printer.status.supplies.map(({ level }) => level)).toEqual([70, 35]);
  });

  it("still describes a printer that says nothing about itself", () => {
    const printer = describePrinter(attributes());
    expect(printer.uuid).toBeNull();
    expect(printer.model).toBeNull();
    expect(printer.capabilities.color).toBe(false);
    expect(printer.capabilities.doubleSided).toBe(false);
    expect(printer.capabilities.maxCopies).toBeGreaterThanOrEqual(1);
    expect(printer.capabilities.resolution).toBeGreaterThan(0);
    expect(printer.status).toEqual({
      problems: [],
      warnings: [],
      supplies: [],
    });
  });

  it.each<[string, Record<string, IppValue[]>, boolean]>([
    ["color-supported is true", { "color-supported": [true] }, true],
    [
      "print-color-mode-supported has color",
      { "print-color-mode-supported": ["monochrome", "color"] },
      true,
    ],
    ["color-supported is false", { "color-supported": [false] }, false],
    [
      "print-color-mode-supported has no color",
      { "print-color-mode-supported": ["auto", "monochrome"] },
      false,
    ],
  ])("when %s, colour is %p", (_, entries, color) => {
    expect(describePrinter(attributes(entries)).capabilities.color).toBe(color);
  });

  it.each([
    [["one-sided", "two-sided-long-edge"], true],
    [["two-sided-long-edge"], true],
    [["one-sided", "two-sided-short-edge"], false],
    [["two-sided-short-edge"], false],
    [["one-sided"], false],
  ])("with the sides %p, double sided is %p", (sides, doubleSided) => {
    const printer = describePrinter(attributes({ "sides-supported": sides }));
    expect(printer.capabilities.doubleSided).toBe(doubleSided);
  });

  it("offers every paper of the app's list the printer takes", () => {
    const { capabilities } = describePrinter(
      attributes({
        "media-supported": Object.values(PAPERS).map(({ keyword }) => keyword),
      }),
    );
    expect(capabilities.papers.toSorted()).toEqual([
      "a3",
      "a4",
      "a5",
      "letter",
      "photo",
    ]);
  });

  it("offers no paper the printer does not take", () => {
    const { capabilities } = describePrinter(
      attributes({
        "media-supported": ["iso_a5_148x210mm", "iso_a6_105x148mm"],
      }),
    );
    expect(capabilities.papers).toEqual(["a5"]);
  });
});

describe("the printer's status", () => {
  it("has no problems when the reason is none", () => {
    expect(statusOf("none")).toEqual({
      problems: [],
      warnings: [],
      supplies: [],
    });
  });

  const stopping: [string, RegExp][] = [
    ["media-empty", /paper/i],
    ["media-jam", /jam/i],
    ["cover-open", /open/i],
  ];
  const withSuffixes = (...suffixes: string[]) =>
    stopping.flatMap(([reason, words]) =>
      suffixes.map((suffix): [string, string, RegExp] => [
        reason + suffix,
        reason,
        words,
      ]),
    );

  it.each(withSuffixes("", "-error"))(
    "puts the problem %s in plain English",
    (given, bare, words) => {
      const { problems, warnings } = statusOf(given);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(words);
      expect(problems[0]).not.toContain(bare);
      expect(problems).toEqual(statusOf(bare).problems);
      expect(warnings).toEqual([]);
    },
  );

  // RFC 8011, 5.4.12: only an error stops the printer.
  it.each(withSuffixes("-warning", "-report"))(
    "makes %s a warning, in the words of the problem",
    (given, bare, words) => {
      const { problems, warnings } = statusOf(given);
      expect(problems).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(words);
      expect(warnings).toEqual(statusOf(bare).problems);
    },
  );

  it("names every problem", () => {
    expect(statusOf("media-empty-error", "cover-open").problems).toHaveLength(
      2,
    );
  });

  it.each([
    "toner-low",
    "toner-low-warning",
    "toner-low-report",
    "marker-supply-low",
    "marker-supply-low-warning",
  ])("makes %s a warning, not a problem", (reason) => {
    const { problems, warnings } = statusOf(reason);
    expect(problems).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/toner|ink/i);
    expect(warnings[0]).not.toContain(reason);
  });

  it("keeps problems and warnings apart", () => {
    const { problems, warnings } = statusOf("toner-low", "media-jam-error");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/jam/i);
    expect(warnings).toHaveLength(1);
  });

  it("gives the level of each supply, empty and full included", () => {
    const { supplies } = describePrinter(
      attributes({
        "marker-names": ["Black", "Cyan", "Yellow"],
        "marker-levels": [100, 0, 42],
      }),
    ).status;
    expect(supplies).toEqual([
      { name: "Black", level: 100 },
      { name: "Cyan", level: 0 },
      { name: "Yellow", level: 42 },
    ]);
  });

  it("leaves out unknown levels without shifting the others", () => {
    const { supplies } = describePrinter(
      attributes({
        "marker-names": ["Black", "Cyan", "Magenta", "Yellow"],
        "marker-levels": [-1, 80, -2, 5],
      }),
    ).status;
    expect(supplies).toEqual([
      { name: "Cyan", level: 80 },
      { name: "Yellow", level: 5 },
    ]);
  });
});
