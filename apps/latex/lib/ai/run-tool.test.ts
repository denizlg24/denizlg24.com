import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { runTool, type ToolHost } from "@/lib/ai/run-tool";
import { applyProposal, rejectProposal } from "@/lib/project/anchor";
import {
  type AssetRef,
  addAsset,
  addText,
  listFiles,
  proposals,
  trashFile,
} from "@/lib/project/doc";

const image: AssetRef = { sha: "cd".repeat(32), size: 90 };

const MAIN = `alpha
beta
gamma delta
epsilon
zeta`;

function project(changes: Partial<Omit<ToolHost, "doc">> = {}) {
  const doc = new Y.Doc();
  const main = addText(doc, "main.tex", MAIN);
  const chapter = addText(
    doc,
    "chapters/two.tex",
    "First words\nThe GAMMA rays\nx^2 + y",
  );
  const old = addText(doc, "old.tex", "gamma in the trash");
  addAsset(doc, "figures/plot.png", image);
  trashFile(doc, old);
  const host: ToolHost = {
    doc,
    person: "Ada",
    canWrite: true,
    build: null,
    ...changes,
  };
  return { doc, host, main, chapter };
}

const textOf = (doc: Y.Doc, path: string) => {
  for (const file of listFiles(doc))
    if (file.path === path && file.kind === "text") return file.text.toString();
  throw new Error(`${path} is not a text file`);
};

const lineWith = (answer: string, words: string) =>
  answer.split("\n").find((line) => line.includes(words)) ?? "";

/** What a tool answers when it cannot do what was asked: the word, and why. */
const REFUSAL = /^Error: \S/;

describe("list_files", () => {
  test("names every live file, uploads too, and nothing from the trash", async () => {
    const { host } = project();
    const answer = await runTool(host, { toolName: "list_files", input: {} });
    expect(answer).toContain("main.tex");
    expect(answer).toContain("chapters/two.tex");
    expect(answer).toContain("figures/plot.png");
    expect(answer).not.toContain("old.tex");
  });
});

describe("read_file", () => {
  test("gives every line with its number", async () => {
    const { host } = project();
    const answer = await runTool(host, {
      toolName: "read_file",
      input: { path: "main.tex" },
    });
    MAIN.split("\n").forEach((line, index) => {
      expect(lineWith(answer, line)).toMatch(
        new RegExp(`^\\s*${index + 1}\\b`),
      );
    });
  });

  test("gives only the lines asked for, with their own numbers", async () => {
    const { host } = project();
    const answer = await runTool(host, {
      toolName: "read_file",
      input: { path: "main.tex", fromLine: 2, toLine: 3 },
    });
    expect(lineWith(answer, "beta")).toMatch(/^\s*2\b/);
    expect(lineWith(answer, "gamma delta")).toMatch(/^\s*3\b/);
    expect(answer).not.toContain("alpha");
    expect(answer).not.toContain("epsilon");
    expect(answer).not.toContain("zeta");
  });

  test("reads one line, from a line to the end, and up to a line", async () => {
    const { host } = project();
    const read = (range: { fromLine?: number; toLine?: number }) =>
      runTool(host, {
        toolName: "read_file",
        input: { path: "main.tex", ...range },
      });
    const one = await read({ fromLine: 4, toLine: 4 });
    expect(lineWith(one, "epsilon")).toMatch(/^\s*4\b/);
    expect(one).not.toContain("gamma");
    expect(one).not.toContain("zeta");

    const tail = await read({ fromLine: 4 });
    expect(tail).toContain("epsilon");
    expect(tail).toContain("zeta");
    expect(tail).not.toContain("gamma");

    const head = await read({ toLine: 2 });
    expect(head).toContain("alpha");
    expect(head).toContain("beta");
    expect(head).not.toContain("gamma");
  });

  test("a huge file is cut short and the answer says there is more", async () => {
    const { doc, host } = project();
    const lines = Array.from({ length: 100_000 }, (_, i) => `row-${i + 1}-end`);
    addText(doc, "huge.tex", lines.join("\n"));
    const answer = await runTool(host, {
      toolName: "read_file",
      input: { path: "huge.tex" },
    });
    expect(answer).toContain("row-1-end");
    expect(answer).not.toContain("row-100000-end");
    expect(answer.length).toBeLessThan(200_000);
    expect(answer).toMatch(
      /\bmore\b|\bremain|\btruncat|\bleft\b|\bcontinue|\bread on\b/i,
    );
  });

  test("the end of a huge file can be asked for", async () => {
    const { doc, host } = project();
    const lines = Array.from({ length: 100_000 }, (_, i) => `row-${i + 1}-end`);
    addText(doc, "huge.tex", lines.join("\n"));
    const answer = await runTool(host, {
      toolName: "read_file",
      input: { path: "huge.tex", fromLine: 99_999, toLine: 100_000 },
    });
    expect(lineWith(answer, "row-100000-end")).toMatch(/^\s*100000\b/);
    expect(answer).not.toContain("row-99998-end");
  });

  test("a file that is one enormous line is cut short too", async () => {
    const { doc, host } = project();
    addText(doc, "huge.tex", "lorem ".repeat(400_000));
    const answer = await runTool(host, {
      toolName: "read_file",
      input: { path: "huge.tex" },
    });
    expect(answer.length).toBeLessThan(200_000);
  });

  for (const [name, path] of [
    ["missing", "nowhere.tex"],
    ["an upload", "figures/plot.png"],
    ["in the trash", "old.tex"],
  ])
    test(`refuses a file that is ${name}`, async () => {
      const { host } = project();
      expect(
        await runTool(host, { toolName: "read_file", input: { path } }),
      ).toMatch(REFUSAL);
    });
});

describe("search", () => {
  const search = (host: ToolHost, phrase: string) =>
    runTool(host, { toolName: "search", input: { phrase } });

  test("reports the file and line of each match, whatever the case", async () => {
    const { host } = project();
    for (const phrase of ["gamma", "GaMmA"]) {
      const answer = await search(host, phrase);
      expect(answer).toMatch(/main\.tex\D*3\b/);
      expect(answer).toMatch(/chapters\/two\.tex\D*2\b/);
      expect(answer).not.toContain("old.tex");
    }
  });

  test("a phrase is words, not a pattern", async () => {
    const { host } = project();
    expect(await search(host, "x^2 +")).toMatch(/chapters\/two\.tex\D*3\b/);
    expect(await search(host, "g.mma")).not.toContain("main.tex");
  });

  test("says so when nothing matches", async () => {
    const { host } = project();
    const answer = await search(host, "quaternion");
    expect(answer).toMatch(/\bno\b|\bnot\b|\bnothing\b|\bnone\b|\bnowhere\b/i);
    expect(answer).not.toContain("main.tex");
  });
});

describe("propose_edit", () => {
  const propose = (
    host: ToolHost,
    changes: Partial<{ path: string; find: string; replace: string }> = {},
  ) =>
    runTool(host, {
      toolName: "propose_edit",
      input: {
        path: "main.tex",
        find: "gamma delta",
        replace: "gamma and delta",
        why: "Reads better",
        ...changes,
      },
    });

  test("records one offer and leaves the text alone", async () => {
    const { doc, host, main } = project();
    expect(await propose(host)).not.toMatch(REFUSAL);
    expect(textOf(doc, "main.tex")).toBe(MAIN);
    const offers = [...proposals(doc).values()];
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      file: main,
      before: "gamma delta",
      after: "gamma and delta",
      why: "Reads better",
      state: "open",
    });
  });

  test("finds a passage that runs over several lines", async () => {
    const { doc, host } = project();
    await propose(host, { find: "beta\ngamma", replace: "beta gamma" });
    expect(textOf(doc, "main.tex")).toBe(MAIN);
    expect(proposals(doc).size).toBe(1);
  });

  test("may offer to delete a passage", async () => {
    const { doc, host } = project();
    await propose(host, { replace: "" });
    expect([...proposals(doc).values()][0]?.after).toBe("");
    expect(textOf(doc, "main.tex")).toBe(MAIN);
  });

  test("two edits are two offers", async () => {
    const { doc, host } = project();
    await propose(host);
    await propose(host, { find: "alpha", replace: "omega" });
    expect(proposals(doc).size).toBe(2);
    expect(textOf(doc, "main.tex")).toBe(MAIN);
  });

  test("the same edit again, while the first is open, is refused", async () => {
    const { doc, host } = project();
    await propose(host);
    expect(await propose(host)).toMatch(REFUSAL);
    expect(proposals(doc).size).toBe(1);
  });

  test("the same edit may be offered again once the first is turned down", async () => {
    const { doc, host } = project();
    await propose(host);
    for (const id of proposals(doc).keys()) rejectProposal(doc, id, "Ada");
    expect(await propose(host)).not.toMatch(REFUSAL);
    const states = [...proposals(doc).values()].map(({ state }) => state);
    expect(states.sort()).toEqual(["open", "rejected"]);
  });

  test("another wording for the same passage is another offer", async () => {
    const { doc, host } = project();
    await propose(host);
    expect(await propose(host, { replace: "gamma, delta" })).not.toMatch(
      REFUSAL,
    );
    expect(proposals(doc).size).toBe(2);
  });

  const refused: Record<
    string,
    Partial<{ path: string; find: string; replace: string }>
  > = {
    "a file that does not exist": { path: "nowhere.tex" },
    "a file in the trash": { path: "old.tex", find: "trash", replace: "bin" },
    "an upload": { path: "figures/plot.png" },
    "words that are not there": { find: "quaternion" },
    "words written in another case": { find: "Gamma Delta" },
    "words that are there twice": { find: "eta", replace: "ETA" },
    "nothing for nothing": { find: "", replace: "" },
    "an addition to a file that does not exist": {
      path: "nowhere.tex",
      find: "",
    },
    "an addition to an upload": { path: "figures/plot.png", find: "" },
    "a change that changes nothing": { replace: "gamma delta" },
  };

  for (const [name, changes] of Object.entries(refused))
    test(`refuses ${name} and records nothing`, async () => {
      const { doc, host } = project();
      expect(await propose(host, changes)).toMatch(REFUSAL);
      expect(proposals(doc).size).toBe(0);
      expect(textOf(doc, "main.tex")).toBe(MAIN);
    });

  test("refuses a person who may only read and records nothing", async () => {
    const { doc, host } = project({ canWrite: false });
    for (const find of ["gamma delta", ""])
      expect(await propose(host, { find })).toMatch(REFUSAL);
    expect(proposals(doc).size).toBe(0);
    expect(textOf(doc, "main.tex")).toBe(MAIN);
  });

  describe("without words to find, adds to the end", () => {
    for (const [name, before, accepted] of [
      ["on a line of its own", "one\ntwo", "one\ntwo\nthree"],
      ["straight after a final newline", "one\ntwo\n", "one\ntwo\nthree"],
      ["as the first words of an empty file", "", "three"],
    ])
      test(name, async () => {
        const { doc, host } = project();
        addText(doc, "notes.tex", before);
        const answer = await propose(host, {
          path: "notes.tex",
          find: "",
          replace: "three",
        });
        expect(answer).not.toMatch(REFUSAL);
        expect(textOf(doc, "notes.tex")).toBe(before);

        const ids = [...proposals(doc).keys()];
        expect(ids).toHaveLength(1);
        for (const id of ids)
          expect(applyProposal(doc, id, "Ada", null)).toBe("ready");
        expect(textOf(doc, "notes.tex")).toBe(accepted);
      });

    test("nothing to add to an empty file is refused", async () => {
      const { doc, host } = project();
      addText(doc, "notes.tex", "");
      expect(
        await propose(host, { path: "notes.tex", find: "", replace: "" }),
      ).toMatch(REFUSAL);
      expect(proposals(doc).size).toBe(0);
    });

    test("the same addition again, while the first is open, is refused", async () => {
      for (const before of ["one", "one\n", ""]) {
        const { doc, host } = project();
        addText(doc, "notes.tex", before);
        const addition = { path: "notes.tex", find: "", replace: "three" };
        await propose(host, addition);
        expect(await propose(host, addition)).toMatch(REFUSAL);
        expect(proposals(doc).size).toBe(1);
      }
    });
  });
});
