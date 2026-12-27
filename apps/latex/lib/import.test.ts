import { describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import type { Manifest } from "@/lib/project/doc";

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

const { readArchive, writeArchive } = await import("@/lib/import");

const ARTICLE =
  "\\documentclass{article}\n\\begin{document}Hi\\end{document}\n";
const PNG = Uint8Array.of(
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0,
  0,
  0,
  0x0d,
  0xff,
  0xfe,
);
const sha256 = (body: Uint8Array) =>
  createHash("sha256").update(body).digest("hex");

const zip = (entries: Record<string, string | Uint8Array>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(entries).map(([path, body]) => [
        path,
        typeof body === "string" ? strToU8(body) : body,
      ]),
    ),
  );

const read = (entries: Record<string, string | Uint8Array>) =>
  readArchive(zip(entries), "paper");

const pathsOf = (manifest: Manifest) =>
  manifest.files.map((file) => file.path).sort();

const textAt = (manifest: Manifest, path: string) =>
  manifest.files.find((file) => file.path === path)?.text;

function refusal(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
}

describe("reading an archive", () => {
  test("a realistic export comes in whole and clean", () => {
    const { manifest, assets, template } = read({
      "my-paper/": new Uint8Array(),
      "my-paper/main.tex":
        "\\documentclass[conference]{IEEEtran}\r\n\\input{sections/intro}\r\n",
      "my-paper/sections/": new Uint8Array(),
      "my-paper/sections/intro.tex": "Olá\n",
      "my-paper/refs.bib": "@book{a}\n",
      "my-paper/figures/plot.png": PNG,
      "my-paper/.DS_Store": Uint8Array.of(0, 1, 2),
      "my-paper/figures/.DS_Store": Uint8Array.of(0, 1, 2),
      "my-paper/.git/HEAD": "ref: refs/heads/main\n",
      "__MACOSX/my-paper/._main.tex": Uint8Array.of(0, 5, 22, 7),
    });
    expect(pathsOf(manifest)).toEqual([
      "figures/plot.png",
      "main.tex",
      "refs.bib",
      "sections/intro.tex",
    ]);
    expect(manifest.main).toBe("main.tex");
    expect(template).toBe("ieee");
    expect(textAt(manifest, "main.tex")).toBe(
      "\\documentclass[conference]{IEEEtran}\n\\input{sections/intro}\n",
    );
    expect(textAt(manifest, "sections/intro.tex")).toBe("Olá\n");
    expect(assets.map((asset) => asset.sha)).toEqual([sha256(PNG)]);
  });

  test("folders are kept when there is more than one at the top", () => {
    const { manifest } = read({
      "main.tex": ARTICLE,
      "a/one.tex": "1",
      "b/two.tex": "2",
    });
    expect(pathsOf(manifest)).toEqual(["a/one.tex", "b/two.tex", "main.tex"]);
  });

  test("entries that climb out of the project are skipped", () => {
    const { manifest } = read({
      "main.tex": ARTICLE,
      "../x": "evil",
      "../../etc/evil.tex": "evil",
      "a/../../evil.tex": "evil",
    });
    expect(pathsOf(manifest)).toEqual(["main.tex"]);
  });

  test("a binary file becomes an asset with its hash, size and bytes", () => {
    const { manifest, assets } = read({ "main.tex": ARTICLE, "a.png": PNG });
    const file = manifest.files.find((entry) => entry.path === "a.png");
    expect(file?.text).toBeUndefined();
    expect(file?.asset).toEqual({ sha: sha256(PNG), size: 14 });
    expect(assets).toHaveLength(1);
    expect(assets[0]?.sha).toBe(sha256(PNG));
    expect(Buffer.from(assets[0]?.body ?? []).equals(PNG)).toBe(true);
  });

  test("text in Latin-1 is read, not refused", () => {
    const { manifest } = read({
      "main.tex": ARTICLE,
      "velho.tex": Uint8Array.of(0x63, 0x61, 0x66, 0xe9, 0x0a),
    });
    expect(textAt(manifest, "velho.tex")).toBe("café\n");
  });
});

describe("finding the main file", () => {
  test("it is the file with the document class, whatever its name", () => {
    expect(
      read({ "aaa.tex": "Just a chapter", "paper.tex": ARTICLE }).manifest.main,
    ).toBe("paper.tex");
  });

  test("main.tex wins over another file with a class", () => {
    expect(
      read({ "aaa.tex": ARTICLE, "main.tex": ARTICLE, "zzz.tex": ARTICLE })
        .manifest.main,
    ).toBe("main.tex");
  });

  test("a shallower file wins over a deeper one", () => {
    expect(
      read({ "a/b/deep.tex": ARTICLE, "zpaper.tex": ARTICLE }).manifest.main,
    ).toBe("zpaper.tex");
  });

  test("a commented-out class does not count", () => {
    const { manifest, template } = read({
      "main.tex": "% \\documentclass{book}\nA chapter\n",
      "real.tex": "%\\documentclass{letter}\n\\documentclass{article}\n",
    });
    expect(manifest.main).toBe("real.tex");
    expect(template).toBe("article");
  });
});

describe("the template follows the class", () => {
  test.each([
    ["\\documentclass[conference]{IEEEtran}", "ieee"],
    ["\\documentclass[runningheads]{llncs}", "lncs"],
    ["\\documentclass[sigconf]{acmart}", "acm"],
    ["\\documentclass[preprint,12pt]{elsarticle}", "elsevier"],
    ["\\documentclass{book}", "thesis"],
    ["\\documentclass[\n  11pt,\n  a4paper\n]{report}", "thesis"],
    ["\\documentclass{letter}", "letter"],
    ["\\documentclass{article}", "article"],
    ["\\documentclass{somethingelse}", "article"],
  ] as const)("%s", (line, template) => {
    expect(read({ "main.tex": `${line}\n` }).template).toBe(template);
  });
});

describe("what is refused", () => {
  test.each([
    ["bytes that are not a zip", strToU8("this is not a zip file at all")],
    ["nothing", new Uint8Array()],
    ["a zip cut short", zip({ "main.tex": ARTICLE }).slice(0, 40)],
    ["a zip without a .tex file", zip({ "a.png": PNG, "notes.txt": "hi" })],
    ["an empty zip", zip({})],
    ["a zip whose only .tex is junk", zip({ "__MACOSX/main.tex": ARTICLE })],
  ])("%s, with a 422", (_, body) => {
    const error = refusal(() => readArchive(body, "x"));
    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty("status", 422);
  });
});

describe("writing an archive", () => {
  test("what is written is read back the same", () => {
    const other = Uint8Array.of(0xff, 0xd8, 0xff, 0, 1, 2, 3);
    const png = { sha: sha256(PNG), size: PNG.length };
    const jpg = { sha: sha256(other), size: other.length };
    const manifest: Manifest = {
      main: "paper.tex",
      files: [
        { id: "1", path: "paper.tex", text: `${ARTICLE}% ção 😀\n` },
        { id: "2", path: "capítulos/um.tex", text: "" },
        { id: "3", path: "refs.bib", text: "@book{a}\n" },
        { id: "4", path: "img/a.png", asset: png },
        { id: "5", path: "img/same.png", asset: png },
        { id: "6", path: "img/b.jpg", asset: jpg },
      ],
    };
    const bodies = new Map([
      [png.sha, PNG],
      [jpg.sha, other],
    ]);
    const back = readArchive(writeArchive(manifest, bodies), "paper");

    const contents = (value: Manifest) =>
      value.files
        .map(({ path, text, asset }) => ({ path, text, asset }))
        .sort((a, b) => a.path.localeCompare(b.path));
    expect(contents(back.manifest)).toEqual(contents(manifest));
    expect(back.manifest.main).toBe("paper.tex");
    for (const { sha, body } of back.assets) {
      expect(sha256(body)).toBe(sha);
      expect(bodies.has(sha)).toBe(true);
    }
    expect(new Set(back.assets.map((asset) => asset.sha))).toEqual(
      new Set(bodies.keys()),
    );
  });
});
