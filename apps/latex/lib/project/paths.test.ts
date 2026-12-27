import { describe, expect, test } from "bun:test";
import {
  baseName,
  extension,
  isTextPath,
  normalizePath,
  numbered,
} from "@/lib/project/paths";

describe("normalizePath", () => {
  test.each([
    "main.tex",
    "chapters/one/intro.tex",
    "Makefile",
    "figures/plot (2).png",
    "capítulos/introdução.tex",
    "图/图一.png",
    "with space/my file.tex",
    "dots..in/a..b.tex",
    ".latexmkrc",
  ])("leaves an ordinary path alone: %s", (path) => {
    expect(normalizePath(path)).toBe(path);
  });

  test.each([
    ["  main.tex  ", "main.tex"],
    ["chapters\\one.tex", "chapters/one.tex"],
    ["./main.tex", "main.tex"],
    [".\\chapters\\one.tex", "chapters/one.tex"],
    ["  ./a/b.tex ", "a/b.tex"],
  ])("cleans %j into %j", (given, wanted) => {
    expect(normalizePath(given)).toBe(wanted);
  });

  test.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["absolute", "/etc/passwd"],
    ["absolute with a backslash", "\\server\\share"],
    ["drive letter", "C:/work/main.tex"],
    ["drive letter with backslashes", "C:\\work\\main.tex"],
    ["lowercase drive letter", "c:/main.tex"],
    ["just a dot", "."],
    ["just two dots", ".."],
    ["just a dot and a slash", "./"],
    ["climbing out", "../main.tex"],
    ["climbing out after ./", "./../main.tex"],
    ["climbing in the middle", "a/../b.tex"],
    ["climbing with backslashes", "a\\..\\..\\b.tex"],
    ["climbing at the end", "a/.."],
    ["dot in the middle", "a/./b.tex"],
    ["empty segment", "a//b.tex"],
    ["trailing slash", "a/"],
    ["null byte", "a\u0000.tex"],
    ["newline inside", "a\nb.tex"],
    ["tab inside", "a\tb.tex"],
    ["delete character", "a\u007fb.tex"],
  ])("refuses a path that is %s", (_, path) => {
    expect(normalizePath(path)).toBeNull();
  });

  test("accepts 240 characters and refuses 241", () => {
    const longest = `${"a".repeat(236)}.tex`;
    expect(longest).toHaveLength(240);
    expect(normalizePath(longest)).toBe(longest);
    expect(normalizePath(`a${longest}`)).toBeNull();
  });

  test("gives the same answer when run on its own result", () => {
    const once = normalizePath(" .\\a\\b.tex ");
    expect(once).toBe("a/b.tex");
    expect(normalizePath(once ?? "")).toBe(once);
  });
});

describe("numbered", () => {
  test.each([
    ["a/figure.png", 2, "a/figure (2).png"],
    ["main.tex", 3, "main (3).tex"],
    ["Makefile", 2, "Makefile (2)"],
    ["a/b/Makefile", 12, "a/b/Makefile (12)"],
    ["archive.tar.gz", 2, "archive.tar (2).gz"],
    ["v1.2/notes", 2, "v1.2/notes (2)"],
  ])("%s with %d is %s", (path, n, wanted) => {
    expect(numbered(path, n)).toBe(wanted);
  });
});

describe("isTextPath", () => {
  test.each([
    "main.tex",
    "refs.bib",
    "a/style.sty",
    "IEEEtran.cls",
    "notes.txt",
    "data.csv",
    "Makefile",
    "a/LICENSE",
    "v1.2/notes",
    "MAIN.TEX",
    "Refs.Bib",
  ])("%s is text", (path) => {
    expect(isTextPath(path)).toBe(true);
  });

  test.each([
    "plot.png",
    "paper.pdf",
    "photo.jpg",
    "all.zip",
    "PLOT.PNG",
    "a/Photo.JPG",
    "main.tex.pdf",
  ])("%s is not text", (path) => {
    expect(isTextPath(path)).toBe(false);
  });
});

describe("parts of a path", () => {
  test("the base name is what follows the last slash", () => {
    expect(baseName("a/b/main.tex")).toBe("main.tex");
    expect(baseName("main.tex")).toBe("main.tex");
  });

  test("the extension comes from the base name, not from a folder", () => {
    expect(extension("a/b/main.tex").replace(/^\./, "")).toBe("tex");
    expect(extension("Makefile")).toBe("");
    expect(extension("v1.2/notes")).toBe("");
  });
});
