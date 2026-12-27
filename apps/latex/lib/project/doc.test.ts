import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import {
  addAsset,
  addText,
  files,
  fromManifest,
  listFiles,
  listTrash,
  type Manifest,
  mainFile,
  renameFile,
  restoreManifest,
  rewrite,
  settings,
  toManifest,
  trashFile,
  untrashFile,
} from "@/lib/project/doc";

const SHA = "ab".repeat(32);

function sync(a: Y.Doc, b: Y.Doc) {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, fromA);
  Y.applyUpdate(a, fromB);
}

function pair(seed?: (doc: Y.Doc) => void, swapped = false): [Y.Doc, Y.Doc] {
  const a = new Y.Doc();
  const b = new Y.Doc();
  a.clientID = swapped ? 200 : 100;
  b.clientID = swapped ? 100 : 200;
  seed?.(a);
  sync(a, b);
  return [a, b];
}

const paths = (doc: Y.Doc) =>
  listFiles(doc)
    .map((file) => file.path)
    .sort();

const idPaths = (doc: Y.Doc) =>
  listFiles(doc)
    .map((file) => `${file.id} ${file.path}`)
    .sort();

const texts = (doc: Y.Doc) =>
  Object.fromEntries(
    listFiles(doc).flatMap((file) =>
      file.kind === "text" ? [[file.path, file.text.toString()]] : [],
    ),
  );

function textOf(doc: Y.Doc, id: string): Y.Text {
  const file = [...listFiles(doc), ...listTrash(doc)].find(
    (entry) => entry.id === id,
  );
  if (file?.kind !== "text") throw new Error(`no text file ${id}`);
  return file.text;
}

function pathOf(doc: Y.Doc, id: string): string {
  const file = listFiles(doc).find((entry) => entry.id === id);
  if (!file) throw new Error(`no live file ${id}`);
  return file.path;
}

const distinctIgnoringCase = (doc: Y.Doc) =>
  new Set(paths(doc).map((path) => path.toLowerCase())).size;

describe("creating files", () => {
  test("an empty project has no files", () => {
    const doc = new Y.Doc();
    expect(listFiles(doc)).toEqual([]);
    expect(listTrash(doc)).toEqual([]);
  });

  test("a text file is listed with its id, path and content", () => {
    const doc = new Y.Doc();
    const id = addText(doc, "a/main.tex", "Olá");
    const [file, ...rest] = listFiles(doc);
    expect(rest).toEqual([]);
    expect(file?.id).toBe(id);
    expect(file?.path).toBe("a/main.tex");
    expect(file?.kind).toBe("text");
    expect(textOf(doc, id).toString()).toBe("Olá");
  });

  test("a text file without content starts empty", () => {
    const doc = new Y.Doc();
    expect(textOf(doc, addText(doc, "main.tex")).toString()).toBe("");
  });

  test("an asset is listed with its sha and size", () => {
    const doc = new Y.Doc();
    const id = addAsset(doc, "plot.png", { sha: SHA, size: 12 });
    expect(listFiles(doc)).toEqual([
      { id, path: "plot.png", kind: "asset", asset: { sha: SHA, size: 12 } },
    ]);
  });

  test.each(["", "../x.tex", "/x.tex", "a//b.tex", "C:\\x.tex"])(
    "creating at the unusable path %j throws and adds nothing",
    (path) => {
      const doc = new Y.Doc();
      expect(() => addText(doc, path, "x")).toThrow();
      expect(() => addAsset(doc, path, { sha: SHA, size: 1 })).toThrow();
      expect(listFiles(doc)).toEqual([]);
    },
  );
});

describe("two files at one path", () => {
  test.each([false, true])(
    "files created apart at the same path both survive (ids swapped: %p)",
    (swapped) => {
      const [a, b] = pair(undefined, swapped);
      addText(a, "intro.tex", "from A");
      addText(b, "intro.tex", "from B");
      sync(a, b);

      expect(listFiles(a)).toHaveLength(2);
      expect(distinctIgnoringCase(a)).toBe(2);
      expect(paths(a)).toContain("intro.tex");
      expect(Object.values(texts(a)).sort()).toEqual(["from A", "from B"]);
      expect(idPaths(b)).toEqual(idPaths(a));
    },
  );

  test("a text and an asset created apart at the same path both survive", () => {
    const [a, b] = pair();
    addText(a, "thing", "text");
    addAsset(b, "thing", { sha: SHA, size: 3 });
    sync(a, b);
    expect(
      listFiles(a)
        .map((file) => file.kind)
        .sort(),
    ).toEqual(["asset", "text"]);
    expect(distinctIgnoringCase(a)).toBe(2);
    expect(idPaths(b)).toEqual(idPaths(a));
  });

  test("paths that differ only by case are told apart by more than case", () => {
    const [a, b] = pair();
    addText(a, "Intro.tex", "A");
    addText(b, "intro.TEX", "B");
    sync(a, b);
    expect(listFiles(a)).toHaveLength(2);
    expect(distinctIgnoringCase(a)).toBe(2);
    expect(idPaths(b)).toEqual(idPaths(a));
  });

  test.each([
    [["a.tex", "a.tex", "a (2).tex"]],
    [["a (2).tex", "a.tex", "a.tex"]],
    [["a.tex", "a (2).tex", "a.tex"]],
  ])("a numbered name never takes the name of a real file: %j", (created) => {
    const doc = new Y.Doc();
    const ids = created.map((path, index) =>
      addText(doc, path, `${path} #${index}`),
    );
    const genuine = ids[created.indexOf("a (2).tex")] ?? "";

    expect(listFiles(doc)).toHaveLength(3);
    expect(distinctIgnoringCase(doc)).toBe(3);
    expect(pathOf(doc, genuine)).toBe("a (2).tex");
    expect(paths(doc)).toContain("a.tex");
  });

  test("a numbered name steers clear of a real file whatever its case", () => {
    const doc = new Y.Doc();
    addText(doc, "a.tex");
    addText(doc, "a.tex");
    const genuine = addText(doc, "A (2).TEX");
    expect(distinctIgnoringCase(doc)).toBe(3);
    expect(pathOf(doc, genuine)).toBe("A (2).TEX");
  });

  test('the genuine "a (2).tex" keeps its name when all three arrive from different replicas', () => {
    const docs = [11, 22, 33].map((clientID) => {
      const doc = new Y.Doc();
      doc.clientID = clientID;
      return doc;
    });
    const [a, b, c] = docs;
    if (!a || !b || !c) throw new Error("three replicas");
    addText(a, "a.tex", "one");
    addText(b, "a.tex", "two");
    const genuine = addText(c, "a (2).tex", "three");
    for (const doc of docs)
      for (const other of docs) if (doc !== other) sync(doc, other);

    for (const doc of docs) {
      expect(distinctIgnoringCase(doc)).toBe(3);
      expect(pathOf(doc, genuine)).toBe("a (2).tex");
      expect(idPaths(doc)).toEqual(idPaths(a));
      expect(Object.values(texts(doc)).sort()).toEqual(["one", "three", "two"]);
    }
  });

  test("a trashed file does not hold on to its path", () => {
    const doc = new Y.Doc();
    trashFile(doc, addText(doc, "a.tex", "old"));
    const id = addText(doc, "a.tex", "new");
    expect(pathOf(doc, id)).toBe("a.tex");
  });

  test("a file brought back from the trash onto a taken path gets its own path", () => {
    const doc = new Y.Doc();
    const old = addText(doc, "a.tex", "old");
    trashFile(doc, old);
    addText(doc, "a.tex", "new");
    untrashFile(doc, old);
    expect(distinctIgnoringCase(doc)).toBe(2);
    expect(Object.values(texts(doc)).sort()).toEqual(["new", "old"]);
  });
});

describe("renaming and trashing", () => {
  test("a rename changes the path and keeps id and content", () => {
    const doc = new Y.Doc();
    const id = addText(doc, "a.tex", "body");
    renameFile(doc, id, "sub/b.tex");
    expect(idPaths(doc)).toEqual([`${id} sub/b.tex`]);
    expect(textOf(doc, id).toString()).toBe("body");
  });

  test("a file renamed onto a taken path leaves both files with their own path", () => {
    const doc = new Y.Doc();
    const a = addText(doc, "a.tex", "A");
    addText(doc, "b.tex", "B");
    renameFile(doc, a, "b.tex");
    expect(distinctIgnoringCase(doc)).toBe(2);
    expect(Object.values(texts(doc)).sort()).toEqual(["A", "B"]);
  });

  test("a rename and an edit made apart both survive", () => {
    let id = "";
    const [a, b] = pair((doc) => {
      id = addText(doc, "a.tex", "hello");
    });
    renameFile(a, id, "b.tex");
    textOf(b, id).insert(5, " world");
    sync(a, b);
    for (const doc of [a, b]) {
      expect(texts(doc)).toEqual({ "b.tex": "hello world" });
      expect(listFiles(doc)[0]?.id).toBe(id);
    }
  });

  test("a trashed file moves from the files to the trash and back", () => {
    const doc = new Y.Doc();
    const id = addText(doc, "a.tex", "body");
    addText(doc, "b.tex");
    trashFile(doc, id);
    expect(paths(doc)).toEqual(["b.tex"]);
    expect(listTrash(doc).map((file) => [file.id, file.path])).toEqual([
      [id, "a.tex"],
    ]);
    untrashFile(doc, id);
    expect(paths(doc)).toEqual(["a.tex", "b.tex"]);
    expect(listTrash(doc)).toEqual([]);
    expect(textOf(doc, id).toString()).toBe("body");
  });

  test("a file trashed while someone types is trashed, with what they typed kept", () => {
    let id = "";
    const [a, b] = pair((doc) => {
      id = addText(doc, "a.tex", "hello");
    });
    trashFile(a, id);
    textOf(b, id).insert(5, " world");
    sync(a, b);
    for (const doc of [a, b]) {
      expect(listFiles(doc)).toEqual([]);
      expect(listTrash(doc).map((file) => file.id)).toEqual([id]);
    }
    untrashFile(b, id);
    sync(a, b);
    for (const doc of [a, b])
      expect(texts(doc)).toEqual({ "a.tex": "hello world" });
  });
});

describe("the main file", () => {
  test("there is none in an empty project or one without .tex files", () => {
    const doc = new Y.Doc();
    expect(mainFile(doc)).toBeNull();
    addText(doc, "refs.bib");
    addAsset(doc, "main.png", { sha: SHA, size: 1 });
    expect(mainFile(doc)).toBeNull();
  });

  test("the chosen file wins over main.tex", () => {
    const doc = new Y.Doc();
    addText(doc, "main.tex");
    const chosen = addText(doc, "thesis.tex");
    settings(doc).set("main", chosen);
    expect(mainFile(doc)?.id).toBe(chosen);
  });

  test("the choice follows a renamed file", () => {
    const doc = new Y.Doc();
    addText(doc, "main.tex");
    const chosen = addText(doc, "thesis.tex");
    settings(doc).set("main", chosen);
    renameFile(doc, chosen, "book.tex");
    expect(mainFile(doc)?.path).toBe("book.tex");
  });

  test("main.tex takes over when the chosen file is in the trash", () => {
    const doc = new Y.Doc();
    const chosen = addText(doc, "a.tex");
    const main = addText(doc, "main.tex");
    settings(doc).set("main", chosen);
    trashFile(doc, chosen);
    expect(mainFile(doc)?.id).toBe(main);
  });

  test("main.tex takes over when the choice names a file that never existed", () => {
    const doc = new Y.Doc();
    addText(doc, "a.tex");
    const main = addText(doc, "main.tex");
    settings(doc).set("main", "nobody");
    expect(mainFile(doc)?.id).toBe(main);
  });

  test("any .tex file does when there is no main.tex", () => {
    const doc = new Y.Doc();
    addText(doc, "refs.bib");
    const only = addText(doc, "paper.tex");
    expect(mainFile(doc)?.id).toBe(only);
  });

  test("a trashed .tex file is never the main one", () => {
    const doc = new Y.Doc();
    trashFile(doc, addText(doc, "main.tex"));
    expect(mainFile(doc)).toBeNull();
  });
});

describe("rewrite", () => {
  const lone = (content: string) => {
    const doc = new Y.Doc();
    return { doc, text: textOf(doc, addText(doc, "a.tex", content)) };
  };

  test.each([
    ["", ""],
    ["", "new"],
    ["old", ""],
    ["same", "same"],
    ["aaaa", "aaa"],
    ["aaa", "aaaa"],
    ["abc", "xyz"],
    ["one\ntwo\nthree\n", "one\n2\nthree\nfour\n"],
    ["olá", "olà"],
  ])("turns %j into %j", (before, after) => {
    const { text } = lone(before);
    rewrite(text, after);
    expect(text.toString()).toBe(after);
  });

  test.each([
    ["one emoji for a similar one", "a 😀 b", "a 😁 b"],
    ["an emoji for one sharing its second half", "x🐀y", "x😀y"],
    ["a mathematical letter for its neighbour", "𝐀𝐁", "𝐁𝐀"],
    ["an emoji inserted beside another", "😀😀", "😀😁😀"],
  ])(
    "replaces %s without breaking it, here and on another replica",
    (_, before, after) => {
      const { doc, text } = lone(before);
      rewrite(text, after);
      expect(text.toString()).toBe(after);
      const other = new Y.Doc();
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
      expect(texts(other)).toEqual({ "a.tex": after });
    },
  );

  test("reaches the wanted text for many random pairs", () => {
    let state = 42;
    const next = (bound: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * bound);
    };
    const alphabet = ["a", "b", "\n", " ", "é", "😀", "😁", "\\"];
    const word = () =>
      Array.from({ length: next(14) }, () => alphabet[next(8)] ?? "").join("");
    for (let round = 0; round < 400; round++) {
      const before = word();
      const after = word();
      const { text } = lone(before);
      rewrite(text, after);
      expect(text.toString()).toBe(after);
    }
  });

  test("an insertion made apart in an unchanged passage survives", () => {
    let id = "";
    const [a, b] = pair((doc) => {
      id = addText(doc, "a.tex", "First line.\nSecond line.\nThird line.\n");
    });
    textOf(b, id).insert("First".length, " bold");
    rewrite(textOf(a, id), "First line.\nSecond line.\nLast line.\n");
    sync(a, b);
    for (const doc of [a, b])
      expect(textOf(doc, id).toString()).toBe(
        "First bold line.\nSecond line.\nLast line.\n",
      );
  });

  test("an insertion between two changed passages survives", () => {
    let id = "";
    const [a, b] = pair((doc) => {
      id = addText(doc, "a.tex", "alpha\nkeep this line\nomega\n");
    });
    textOf(b, id).insert("alpha\nkeep".length, " all of");
    rewrite(textOf(a, id), "12345\nkeep this line\n67890\n");
    sync(a, b);
    for (const doc of [a, b])
      expect(textOf(doc, id).toString()).toBe(
        "12345\nkeep all of this line\n67890\n",
      );
  });
});

describe("manifests", () => {
  const manifest: Manifest = {
    main: "thesis.tex",
    files: [
      { id: "one", path: "main.tex", text: "not the main one" },
      { id: "two", path: "thesis.tex", text: "\\documentclass{book}\n😀" },
      { id: "three", path: "a/empty.bib", text: "" },
      { id: "four", path: "a/plot.png", asset: { sha: SHA, size: 42 } },
    ],
  };
  const contents = (value: Manifest) =>
    value.files
      .map(({ path, text, asset }) => ({ path, text, asset }))
      .sort((a, b) => a.path.localeCompare(b.path));

  test("paths, texts, assets and main survive the round trip", () => {
    const back = toManifest(fromManifest(manifest));
    expect(back.main).toBe("thesis.tex");
    expect(contents(back)).toEqual(contents(manifest));
  });

  test("an empty project survives the round trip", () => {
    expect(toManifest(fromManifest({ main: null, files: [] }))).toEqual({
      main: null,
      files: [],
    });
  });

  test("trashed files are not part of the manifest", () => {
    const doc = fromManifest(manifest);
    const file = listFiles(doc).find((entry) => entry.path === "a/plot.png");
    trashFile(doc, file?.id ?? "");
    expect(toManifest(doc).files.map((entry) => entry.path)).not.toContain(
      "a/plot.png",
    );
  });
});

describe("restoring a version", () => {
  test("texts, paths and main come back", () => {
    const doc = new Y.Doc();
    const main = addText(doc, "main.tex", "one\ntwo\n");
    const other = addText(doc, "other.tex", "other");
    settings(doc).set("main", main);
    const version = toManifest(doc);

    rewrite(textOf(doc, main), "all different");
    renameFile(doc, main, "sub/renamed.tex");
    settings(doc).set("main", other);

    restoreManifest(doc, version, "restore");
    expect(texts(doc)).toEqual({
      "main.tex": "one\ntwo\n",
      "other.tex": "other",
    });
    expect(mainFile(doc)?.path).toBe("main.tex");
    expect(toManifest(doc).main).toBe("main.tex");
  });

  test("a file created after the version goes to the trash with its text", () => {
    const doc = new Y.Doc();
    addText(doc, "main.tex", "m");
    const version = toManifest(doc);
    const later = addText(doc, "later.tex", "precious");
    restoreManifest(doc, version, null);
    expect(paths(doc)).toEqual(["main.tex"]);
    expect(listTrash(doc).map((file) => file.id)).toEqual([later]);
    expect(textOf(doc, later).toString()).toBe("precious");
  });

  test("files trashed since the version are live again", () => {
    const doc = new Y.Doc();
    const text = addText(doc, "a.tex", "text");
    const asset = addAsset(doc, "b.png", { sha: SHA, size: 9 });
    const version = toManifest(doc);
    trashFile(doc, text);
    trashFile(doc, asset);
    restoreManifest(doc, version, null);
    expect(paths(doc)).toEqual(["a.tex", "b.png"]);
    expect(texts(doc)).toEqual({ "a.tex": "text" });
    expect(listFiles(doc).find((file) => file.path === "b.png")).toMatchObject({
      kind: "asset",
      asset: { sha: SHA, size: 9 },
    });
  });

  test("a path given to a new file since goes back to the original", () => {
    const doc = new Y.Doc();
    const original = addText(doc, "a.tex", "original");
    const version = toManifest(doc);
    renameFile(doc, original, "b.tex");
    const usurper = addText(doc, "a.tex", "usurper");
    restoreManifest(doc, version, null);
    expect(texts(doc)).toEqual({ "a.tex": "original" });
    expect(textOf(doc, usurper).toString()).toBe("usurper");
  });

  test("a version can be restored into a document that never held its files", () => {
    const source = new Y.Doc();
    addText(source, "main.tex", "body");
    addAsset(source, "a.png", { sha: SHA, size: 1 });
    const doc = new Y.Doc();
    restoreManifest(doc, toManifest(source), null);
    expect(paths(doc)).toEqual(["a.png", "main.tex"]);
    expect(texts(doc)).toEqual({ "main.tex": "body" });
  });

  test("restoring the same version twice changes nothing the second time", () => {
    const doc = new Y.Doc();
    const id = addText(doc, "main.tex", "body");
    const version = toManifest(doc);
    textOf(doc, id).insert(0, "x");
    restoreManifest(doc, version, null);
    const once = idPaths(doc);
    restoreManifest(doc, version, null);
    expect(idPaths(doc)).toEqual(once);
    expect(texts(doc)).toEqual({ "main.tex": "body" });
    expect(listTrash(doc)).toEqual([]);
  });

  test("an edit made apart in an unchanged passage survives", () => {
    let id = "";
    const [a, b] = pair((doc) => {
      id = addText(doc, "main.tex", "First line.\nSecond line.\nThird line.\n");
    });
    const version = toManifest(a);
    rewrite(textOf(a, id), "First line.\nSecond line.\nChanged.\n");
    sync(a, b);
    textOf(b, id).insert("First".length, " bold");
    restoreManifest(a, version, null);
    sync(a, b);
    for (const doc of [a, b])
      expect(texts(doc)).toEqual({
        "main.tex": "First bold line.\nSecond line.\nThird line.\n",
      });
  });
});

describe("hostile content", () => {
  const survives = (doc: Y.Doc, good: string) => {
    expect(listFiles(doc).map((file) => file.id)).toEqual([good]);
    expect(listTrash(doc)).toEqual([]);
    expect(mainFile(doc)?.id).toBe(good);
    expect(toManifest(doc).files).toHaveLength(1);
  };

  test("entries that are not maps are skipped", () => {
    const doc = new Y.Doc();
    const good = addText(doc, "main.tex", "ok");
    const raw = doc.getMap<
      string | number | boolean | null | number[] | Y.Array<string> | Y.Text
    >("files");
    raw.set("string", "hello");
    raw.set("number", 7);
    raw.set("boolean", true);
    raw.set("null", null);
    raw.set("list", [1, 2]);
    raw.set("ylist", new Y.Array<string>());
    raw.set("ytext", new Y.Text("hi"));
    survives(doc, good);
  });

  test("a plain object dressed up as a file is skipped", () => {
    const doc = new Y.Doc();
    const good = addText(doc, "main.tex", "ok");
    doc
      .getMap<{ path: string; text: string }>("files")
      .set("plain", { path: "a.tex", text: "x" });
    survives(doc, good);
  });

  test("a file without a path is skipped", () => {
    const doc = new Y.Doc();
    const good = addText(doc, "main.tex", "ok");
    const bad = files(doc).get(addText(doc, "bad.tex", "x"));
    expect(bad?.get("path")).toBe("bad.tex");
    bad?.delete("path");
    survives(doc, good);
  });

  test.each(["../x", "/etc/passwd", ""])(
    "a file with the path %j is skipped",
    (path) => {
      const doc = new Y.Doc();
      const good = addText(doc, "main.tex", "ok");
      files(doc)
        .get(addText(doc, "bad.tex", "x"))
        ?.set("path", path);
      survives(doc, good);
    },
  );

  test("a file whose path is not a string is skipped", () => {
    const doc = new Y.Doc();
    const good = addText(doc, "main.tex", "ok");
    files(doc)
      .get(addText(doc, "bad.tex", "x"))
      ?.set("path", true);
    survives(doc, good);
  });

  test("a file with neither text nor asset is skipped", () => {
    const doc = new Y.Doc();
    const good = addText(doc, "main.tex", "ok");
    const bare = new Y.Map<string>();
    bare.set("path", "bare.tex");
    doc.getMap<Y.Map<string>>("files").set("bare", bare);
    survives(doc, good);
  });
});
