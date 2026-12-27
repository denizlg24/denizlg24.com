import { describe, expect, mock, test } from "bun:test";
import type { Reference } from "@/lib/references";

// next/navigation reaches for client React, which does not load under the
// react-server condition the suite runs with.
mock.module("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const { toReference } = await import("@/lib/references");

type Work = Parameters<typeof toReference>[0];

const people = (...names: string[]): Work["authorships"] =>
  names.map((display_name) => ({ author: { display_name } }));

const venue = (display_name: string): Work["primary_location"] => ({
  source: { display_name },
});

const godel: Work = {
  id: "https://openalex.org/W1",
  doi: "https://doi.org/10.1007/BF01700692",
  display_name:
    "On formally undecidable propositions of Principia Mathematica and related systems",
  publication_year: 1931,
  type: "article",
  cited_by_count: 2500,
  is_retracted: false,
  authorships: people("Kurt Gödel"),
  primary_location: venue("Monatshefte für Mathematik und Physik"),
  biblio: {
    volume: "38",
    issue: "1",
    first_page: "173",
    last_page: "198",
  },
};

function reference(changes: Partial<Work> = {}): Reference {
  const made = toReference({ ...godel, ...changes });
  if (!made) throw new Error("expected a reference");
  return made;
}

function depth(bibtex: string) {
  let level = 0;
  for (const character of bibtex) {
    if (character === "{") level++;
    if (character === "}") level--;
    if (level < 0) return level;
  }
  return level;
}

describe("the reference", () => {
  test("carries the work's facts", () => {
    expect(reference()).toMatchObject({
      title: godel.display_name,
      authors: ["Kurt Gödel"],
      year: 1931,
      venue: "Monatshefte für Mathematik und Physik",
      citations: 2500,
    });
  });

  test.each([[null], [undefined], [""], ["   "]])(
    "there is none for the title %j",
    (display_name) => {
      expect(toReference({ ...godel, display_name })).toBeNull();
    },
  );
});

describe("the key", () => {
  test.each([
    [
      "Kurt Gödel",
      1931,
      "On formally undecidable propositions",
      "godel1931formally",
    ],
    [
      "Claude E. Shannon",
      1948,
      "A Mathematical Theory of Communication",
      "shannon1948mathematical",
    ],
    ["Donald Knuth", 1968, "The Art of Computer Programming", "knuth1968art"],
    [
      "Ashish Vaswani",
      2017,
      "Attention Is All You Need",
      "vaswani2017attention",
    ],
    ["José Peña", 2001, "Éléments d'analyse", "pena2001elements"],
    [
      "Jan Łukasiewicz",
      1920,
      "Logic with three values",
      "lukasiewicz1920logic",
    ],
  ])("%s, %d, %s gives %s", (author, publication_year, display_name, key) => {
    const made = reference({
      authorships: people(author, "Someone Else"),
      publication_year,
      display_name,
    });
    expect(made.key).toBe(key);
    expect(made.bibtex).toContain(`{${key},`);
  });

  test("is still usable without authors or year", () => {
    const made = reference({ authorships: [], publication_year: null });
    expect(made.key).toMatch(/^[a-z0-9]+$/);
    expect(made.year).toBeNull();
    expect(depth(made.bibtex)).toBe(0);
  });
});

describe("the BibTeX entry", () => {
  test("a journal paper is an @article", () => {
    expect(reference().bibtex).toStartWith("@article{godel1931formally,");
  });

  test.each([
    "Proceedings of the 31st International Symposium on Things",
    "International Conference on Machine Learning",
  ])("a paper in %s is @inproceedings", (name) => {
    expect(reference({ primary_location: venue(name) }).bibtex).toStartWith(
      "@inproceedings{godel1931formally,",
    );
  });

  test("a book is a @book", () => {
    expect(
      reference({ type: "book", primary_location: null }).bibtex,
    ).toStartWith("@book{godel1931formally,");
  });

  test("authors are joined with and", () => {
    const made = reference({
      authorships: people("Plato", "Aristotle", "Zeno"),
    });
    expect(made.authors).toEqual(["Plato", "Aristotle", "Zeno"]);
    expect(made.bibtex).toContain("Plato and Aristotle and Zeno");
  });

  test("a page range has two hyphens", () => {
    expect(reference().bibtex).toContain("173--198");
  });

  test("a single page has no range", () => {
    const { bibtex } = reference({
      biblio: { first_page: "173", last_page: null },
    });
    expect(bibtex).toContain("173");
    expect(bibtex).not.toContain("--");
  });

  test("the DOI is bare", () => {
    const { bibtex } = reference();
    expect(bibtex).toContain("10.1007/BF01700692");
    expect(bibtex).not.toMatch(/doi\s*=\s*[{"]https?:/i);
  });

  test("a work with nothing but a title still makes a balanced entry", () => {
    const { bibtex } = reference({
      doi: null,
      type: null,
      primary_location: null,
      biblio: null,
    });
    expect(bibtex).toStartWith("@");
    expect(bibtex).not.toMatch(/null|undefined/);
    expect(depth(bibtex)).toBe(0);
  });

  test("ampersands and percent signs in the title are escaped", () => {
    const { bibtex } = reference({ display_name: "R&D at 100% speed" });
    expect(bibtex).toContain("R\\&D at 100\\% speed");
    expect(bibtex).not.toMatch(/[^\\][&%]/);
  });

  test.each([
    "Plain title",
    "An unclosed { brace",
    "An unopened } brace",
    "}{ backwards",
    "A {balanced} one",
    "Trailing backslash \\",
  ])("braces balance for the title %j", (display_name) => {
    expect(depth(reference({ display_name }).bibtex)).toBe(0);
  });
});
