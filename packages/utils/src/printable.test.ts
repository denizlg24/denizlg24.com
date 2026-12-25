import { describe, expect, it } from "bun:test";

import { ACCEPTED, extensionOf, printableKind } from "./printable";

const IMAGES = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "heic",
  "heif",
  "avif",
  "bmp",
  "tif",
  "tiff",
];
const OFFICE = [
  "doc",
  "docx",
  "odt",
  "rtf",
  "txt",
  "xls",
  "xlsx",
  "ods",
  "csv",
  "ppt",
  "pptx",
  "odp",
];

describe("printableKind", () => {
  it("recognises a PDF", () => {
    expect(printableKind("letter.pdf")).toBe("pdf");
  });

  it.each(IMAGES)("recognises .%s as a picture", (extension) => {
    expect(printableKind(`holiday.${extension}`)).toBe("image");
  });

  it.each(OFFICE)("recognises .%s as an office document", (extension) => {
    expect(printableKind(`report.${extension}`)).toBe("office");
  });

  it("ignores the case of the extension", () => {
    expect(printableKind("SCAN.PDF")).toBe("pdf");
    expect(printableKind("IMG_0001.HeIc")).toBe("image");
    expect(printableKind("Budget.XLSX")).toBe("office");
  });

  it.each([
    "setup.exe",
    "film.mp4",
    "page.html",
    "drawing.svg",
    "archive.zip",
    "letter.pdfx",
    "letter.xpdf",
  ])("refuses %s", (name) => {
    expect(printableKind(name)).toBeNull();
  });

  it.each(["", "README", "pdf", "letter.", "."])(
    "refuses %p, which has no extension",
    (name) => {
      expect(printableKind(name)).toBeNull();
    },
  );

  it.each([".pdf", ".png", ".docx"])("refuses the dotfile %s", (name) => {
    expect(printableKind(name)).toBeNull();
  });

  it("still reads the extension of a hidden file that has one", () => {
    expect(printableKind(".hidden.pdf")).toBe("pdf");
  });

  it("counts only the last extension", () => {
    expect(printableKind("a.pdf.exe")).toBeNull();
    expect(printableKind("a.exe.pdf")).toBe("pdf");
    expect(printableKind("v1.2 final.docx")).toBe("office");
  });

  it.each(["a.constructor", "a.toString", "a.__proto__", "a.hasOwnProperty"])(
    "refuses %s, whose extension is the name of an object property",
    (name) => {
      expect(printableKind(name)).toBeNull();
    },
  );
});

describe("extensionOf", () => {
  it("gives the extension in lower case without the dot", () => {
    expect(extensionOf("letter.pdf")).toBe("pdf");
    expect(extensionOf("SCAN.JPeG")).toBe("jpeg");
  });

  it("gives the last extension", () => {
    expect(extensionOf("backup.tar.gz")).toBe("gz");
  });

  it.each(["", "README", "letter."])("is empty for %p", (name) => {
    expect(extensionOf(name)).toBe("");
  });
});

describe("ACCEPTED", () => {
  const entries = ACCEPTED.split(",").map((entry) => entry.trim());

  it("lists dotted extensions", () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry).toMatch(/^\.[a-z0-9]+$/);
  });

  it("lists only what can be printed", () => {
    const refused = entries.filter(
      (entry) => printableKind(`file${entry}`) === null,
    );
    expect(refused).toEqual([]);
  });
});
