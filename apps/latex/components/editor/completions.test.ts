import { describe, expect, test } from "bun:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import * as Y from "yjs";
import { projectCompletions } from "@/components/editor/completions";
import { type AssetRef, addAsset, addText, trashFile } from "@/lib/project/doc";

const image: AssetRef = { sha: "ab".repeat(32), size: 1200 };

const BOOKS = `@comment{ignored, title = {Not an entry}}
@string{pub = "A Press"}
@preamble{"\\newcommand{\\x}{y}"}

@article{knuth1984,
  author = {Knuth, Donald},
  title = {Literate Programming},
  year = 1984,
}

@Book{lamport94,
  title = "A Document Preparation System",
  publisher = pub
}
`;
const PAPERS = `@inproceedings{he:2016-resnet, title={Deep Residual Learning}, year={2016}}
`;

const MAIN = `\\section{One}\\label{sec:one}
\\begin{equation}\\label{eq:mass}E=mc^2\\end{equation}`;
const CHAPTER = `\\chapter{Two}
\\label{ch:two}`;

function project() {
  const doc = new Y.Doc();
  return {
    doc,
    main: addText(doc, "main.tex", MAIN),
    chapter: addText(doc, "chapters/two.tex", CHAPTER),
    books: addText(doc, "books.bib", BOOKS),
    papers: addText(doc, "refs/papers.bib", PAPERS),
    plot: addAsset(doc, "figures/plot.png", image),
    logo: addAsset(doc, "logo.pdf", image),
  };
}

/** `|` in the text is the cursor. */
function complete(doc: Y.Doc, marked: string, explicit = true) {
  const at = marked.indexOf("|");
  const text = marked.slice(0, at) + marked.slice(at + 1);
  const state = EditorState.create({ doc: text });
  return projectCompletions(doc)(new CompletionContext(state, at, explicit));
}

const offered = (doc: Y.Doc, marked: string) =>
  complete(doc, marked)
    ?.options.map((option) => option.label)
    .sort() ?? null;

const KEYS = ["he:2016-resnet", "knuth1984", "lamport94"];
const LABELS = ["ch:two", "eq:mass", "sec:one"];

describe("citations", () => {
  for (const command of [
    "\\cite{|}",
    "\\cite{|",
    "\\citep{|}",
    "\\citet{|}",
    "\\parencite{|}",
    "\\textcite{|}",
    "\\autocite{|}",
    "\\autocite[12]{|}",
    "\\autocite[see][p.~12]{|}",
    "\\citep[see][]{|}",
    "As shown \\textbf{by \\cite{|}}",
  ])
    test(`${command} offers every entry of every .bib file`, () => {
      expect(offered(project().doc, command)).toEqual(KEYS);
    });

  test("an entry shows its title", () => {
    const options = complete(project().doc, "\\cite{|}")?.options ?? [];
    expect(
      Object.fromEntries(options.map(({ label, detail }) => [label, detail])),
    ).toEqual({
      knuth1984: "Literate Programming",
      lamport94: "A Document Preparation System",
      "he:2016-resnet": "Deep Residual Learning",
    });
  });

  test("offers appear while typing as well as on request", () => {
    for (const explicit of [true, false])
      expect(
        complete(project().doc, "\\cite{knu|}", explicit)?.options.map(
          (option) => option.label,
        ),
      ).toContain("knuth1984");
  });

  test("completes from the brace", () => {
    expect(complete(project().doc, "See \\cite{knu|}")?.from).toBe(
      "See \\cite{".length,
    );
    expect(complete(project().doc, "\\autocite[12]{|}")?.from).toBe(
      "\\autocite[12]{".length,
    );
  });

  test("completes only what follows the last comma and its space", () => {
    const doc = project().doc;
    for (const before of [
      "\\cite{lamport94,",
      "\\cite{lamport94, ",
      "\\cite{lamport94,he:2016-resnet,  ",
      "\\autocite[12]{lamport94, ",
    ])
      for (const typed of ["", "knu"]) {
        const result = complete(doc, `${before}${typed}|}`);
        expect(result?.from).toBe(before.length);
        expect(result?.options.map((option) => option.label)).toContain(
          "knuth1984",
        );
      }
  });

  test("a list continued on the next line is still a list", () => {
    const before = "\\cite{lamport94,\n  ";
    const result = complete(project().doc, `${before}knu|}`);
    expect(result?.from).toBe(before.length);
    expect(result?.options.map((option) => option.label)).toContain(
      "knuth1984",
    );
  });
});

describe("references", () => {
  for (const command of ["\\ref", "\\eqref", "\\cref", "\\autoref"])
    test(`${command} offers every label of every .tex file`, () => {
      expect(offered(project().doc, `${command}{|}`)).toEqual(LABELS);
    });
});

describe("files", () => {
  test("\\includegraphics offers uploads by path", () => {
    const expected = ["figures/plot.png", "logo.pdf"];
    expect(offered(project().doc, "\\includegraphics{|}")).toEqual(expected);
    expect(
      offered(project().doc, "\\includegraphics[width=0.5\\linewidth]{|}"),
    ).toEqual(expected);
  });

  test("\\input and \\include offer .tex files without the extension", () => {
    for (const command of ["\\input", "\\include"])
      expect(offered(project().doc, `${command}{|}`)).toEqual([
        "chapters/two",
        "main",
      ]);
  });

  test("\\bibliography offers .bib files without the extension", () => {
    expect(offered(project().doc, "\\bibliography{|}")).toEqual([
      "books",
      "refs/papers",
    ]);
  });

  test("\\addbibresource offers .bib files with the extension", () => {
    expect(offered(project().doc, "\\addbibresource{|}")).toEqual([
      "books.bib",
      "refs/papers.bib",
    ]);
  });

  test("completes a path from the brace", () => {
    const before = "\\includegraphics[width=3cm]{";
    expect(complete(project().doc, `${before}figures/p|}`)?.from).toBe(
      before.length,
    );
  });
});

describe("where nothing is offered", () => {
  for (const place of [
    "|",
    "plain words|",
    "\\cite|",
    "\\cite|{knuth1984}",
    "\\cite{knuth1984}|",
    "\\cite{knuth1984} and more|",
    "\\cite[se|]{knuth1984}",
    "\\textbf{|}",
    "\\textbf{\\cite{knuth1984} and|}",
    "\\section{|}",
    "\\label{|}",
    "{|}",
  ])
    test(place, () => {
      expect(complete(project().doc, place)).toBeNull();
    });

  test("a project with nothing of the kind", () => {
    const doc = new Y.Doc();
    addText(doc, "main.tex", "Hello");
    addText(doc, "empty.bib", "@comment{nothing}");
    for (const command of ["\\cite", "\\ref", "\\includegraphics"])
      expect(complete(doc, `${command}{|}`)).toBeNull();
  });

  test("a project without files", () => {
    for (const command of ["\\input", "\\bibliography", "\\addbibresource"])
      expect(complete(new Y.Doc(), `${command}{|}`)).toBeNull();
  });
});

describe("as the project changes", () => {
  test("files in the trash are not offered", () => {
    const { doc, books, chapter, plot } = project();
    for (const id of [books, chapter, plot]) trashFile(doc, id);
    expect(offered(doc, "\\cite{|}")).toEqual(["he:2016-resnet"]);
    expect(offered(doc, "\\ref{|}")).toEqual(["eq:mass", "sec:one"]);
    expect(offered(doc, "\\includegraphics{|}")).toEqual(["logo.pdf"]);
    expect(offered(doc, "\\input{|}")).toEqual(["main"]);
    expect(offered(doc, "\\bibliography{|}")).toEqual(["refs/papers"]);
  });

  test("one source sees what was added after it was made", () => {
    const doc = new Y.Doc();
    const source = projectCompletions(doc);
    const state = EditorState.create({ doc: "\\cite{" });
    const ask = () => source(new CompletionContext(state, 6, true));
    expect(ask()).toBeNull();
    addText(doc, "books.bib", BOOKS);
    expect(ask()?.options.map((option) => option.label)).toContain("knuth1984");
  });
});
