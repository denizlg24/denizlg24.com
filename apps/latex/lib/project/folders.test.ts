import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import {
  addAsset,
  addText,
  fromManifest,
  listFiles,
  listTrash,
  restoreManifest,
  toManifest,
  untrashFile,
} from "@/lib/project/doc";
import {
  assertFree,
  createFile,
  createFolder,
  emptyFolders,
  isInside,
  listFolders,
  moveFile,
  moveFolder,
  pathIn,
  placeIn,
  removeFile,
  removeFolder,
  restoreFile,
} from "@/lib/project/folders";

const SHA = "cd".repeat(32);

const project = (...paths: string[]) => {
  const doc = new Y.Doc();
  for (const path of paths) addText(doc, path, `text of ${path}`);
  return doc;
};

const paths = (doc: Y.Doc) =>
  listFiles(doc)
    .map((file) => file.path)
    .sort();
const folders = (doc: Y.Doc) => [...listFolders(doc)].sort();
const empties = (doc: Y.Doc) => [...emptyFolders(doc)].sort();

function idOf(doc: Y.Doc, path: string): string {
  const file = listFiles(doc).find((entry) => entry.path === path);
  if (!file) throw new Error(`no live file at ${path}`);
  return file.id;
}

const contents = (doc: Y.Doc) =>
  Object.fromEntries(
    listFiles(doc).map((file) => [
      file.id,
      [file.path, file.kind === "text" ? file.text.toString() : file.asset.sha],
    ]),
  );

const snapshot = (doc: Y.Doc) => ({
  files: contents(doc),
  folders: folders(doc),
  empties: empties(doc),
  trash: listTrash(doc)
    .map((file) => `${file.id} ${file.path}`)
    .sort(),
});

function refuses(doc: Y.Doc, act: () => void) {
  const before = snapshot(doc);
  expect(act).toThrow();
  expect(snapshot(doc)).toEqual(before);
}

function sync(a: Y.Doc, b: Y.Doc) {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, fromA);
  Y.applyUpdate(a, fromB);
}

function pair(seed: (doc: Y.Doc) => void): [Y.Doc, Y.Doc] {
  const a = new Y.Doc();
  const b = new Y.Doc();
  a.clientID = 100;
  b.clientID = 200;
  seed(a);
  sync(a, b);
  return [a, b];
}

describe("isInside", () => {
  test.each([
    ["a/b.tex", "a", true],
    ["a/b/c.tex", "a", true],
    ["a/b/c.tex", "a/b", true],
    ["a/b", "a", true],
    ["ab/c.tex", "a", false],
    ["a", "a", false],
    ["a/b", "a/b", false],
    ["a", "a/b", false],
    ["b/a/c.tex", "a", false],
    ["main.tex", "", true],
    ["a/b.tex", "", true],
  ])("%j inside %j is %p", (path, folder, expected) => {
    expect(isInside(path, folder)).toBe(expected);
  });
});

describe("pathIn", () => {
  test.each([
    ["figures", "old/plot.png", "figures/plot.png"],
    ["", "old/plot.png", "plot.png"],
    ["a/b", "x/y/plot.png", "a/b/plot.png"],
    ["figures", "plot.png", "figures/plot.png"],
    ["", "plot.png", "plot.png"],
  ])("in %j, %j becomes %j", (folder, path, expected) => {
    expect(pathIn(folder, path)).toBe(expected);
  });
});

describe("listing folders", () => {
  test("an empty project and one with only top-level files have none", () => {
    expect(listFolders(new Y.Doc())).toEqual([]);
    const doc = project("main.tex");
    expect(listFolders(doc)).toEqual([]);
    expect(emptyFolders(doc)).toEqual([]);
  });

  test("every ancestor of a file is listed", () => {
    expect(folders(project("a/b/c.tex"))).toEqual(["a", "a/b"]);
  });

  test("a folder shared by several files is listed once", () => {
    const doc = project("a/one.tex", "a/two.tex", "a/b/three.tex");
    expect(folders(doc)).toEqual(["a", "a/b"]);
  });

  test("an asset's folders are listed", () => {
    const doc = new Y.Doc();
    addAsset(doc, "figures/raw/plot.png", { sha: SHA, size: 4 });
    expect(folders(doc)).toEqual(["figures", "figures/raw"]);
  });

  test("a created folder is listed with its ancestors", () => {
    const doc = new Y.Doc();
    expect(createFolder(doc, "a/b/c")).toBe("a/b/c");
    expect(folders(doc)).toEqual(["a", "a/b", "a/b/c"]);
  });

  test("a created folder that gains a file is still listed once", () => {
    const doc = new Y.Doc();
    createFolder(doc, "a/b");
    createFile(doc, "a/b/c.tex");
    expect(folders(doc)).toEqual(["a", "a/b"]);
    expect(empties(doc)).toEqual([]);
  });

  test("only folders with no file anywhere beneath them are empty", () => {
    const doc = project("full/deep/x.tex");
    createFolder(doc, "full/hollow");
    createFolder(doc, "bare/inner");
    expect(empties(doc)).toEqual(["bare", "bare/inner", "full/hollow"]);
  });

  test("a file in a similarly named folder does not fill a folder", () => {
    const doc = project("figures/x.tex");
    createFolder(doc, "fig");
    expect(empties(doc)).toEqual(["fig"]);
  });
});

describe("creating", () => {
  test("a created file is listed under the returned id and starts empty", () => {
    const doc = new Y.Doc();
    const id = createFile(doc, "chapters/one.tex");
    expect(contents(doc)).toEqual({ [id]: ["chapters/one.tex", ""] });
    expect(folders(doc)).toEqual(["chapters"]);
  });

  test.each([
    ["the same path", "Notes"],
    ["the path in another case", "notes"],
  ])("nothing can be created where a file has %s", (_, path) => {
    const doc = project("Notes");
    refuses(doc, () => createFile(doc, path));
    refuses(doc, () => createFolder(doc, path));
  });

  test.each([
    ["the same path", "Notes"],
    ["the path in another case", "nOTES"],
  ])("nothing can be created where an empty folder has %s", (_, path) => {
    const doc = new Y.Doc();
    createFolder(doc, "Notes");
    refuses(doc, () => createFile(doc, path));
    refuses(doc, () => createFolder(doc, path));
  });

  test.each(["a", "A", "a/b", "a/B"])(
    "nothing can be created at %j when files give that folder",
    (path) => {
      const doc = project("a/b/c.tex");
      refuses(doc, () => createFile(doc, path));
      refuses(doc, () => createFolder(doc, path));
    },
  );

  test.each(["main.tex/x.tex", "main.tex/deep/x.tex"])(
    "nothing can be created beneath a file: %j",
    (path) => {
      const doc = project("main.tex");
      refuses(doc, () => createFile(doc, path));
      refuses(doc, () => createFolder(doc, path));
    },
  );

  test.each(["", "..", "../x", "a/../b"])(
    "the unusable name %j is refused",
    (path) => {
      const doc = project("main.tex");
      refuses(doc, () => createFile(doc, path));
      refuses(doc, () => createFolder(doc, path));
    },
  );

  test("the path of a deleted file can be used again", () => {
    const doc = project("a.tex");
    removeFile(doc, idOf(doc, "a.tex"));
    createFile(doc, "a.tex");
    expect(paths(doc)).toEqual(["a.tex"]);
  });
});

describe("assertFree", () => {
  test("a free path passes", () => {
    const doc = project("a.tex");
    expect(() => assertFree(doc, "b.tex")).not.toThrow();
  });

  test("a file's or folder's path is refused, ignoring case", () => {
    const doc = project("a.tex", "sub/b.tex");
    for (const path of ["a.tex", "A.TEX", "sub", "SUB"])
      expect(() => assertFree(doc, path)).toThrow();
  });

  test("the excepted file does not stand in its own way, others do", () => {
    const doc = project("a.tex", "b.tex", "sub/c.tex");
    const id = idOf(doc, "a.tex");
    expect(() => assertFree(doc, "A.tex", id)).not.toThrow();
    expect(() => assertFree(doc, "b.tex", id)).toThrow();
    expect(() => assertFree(doc, "sub", id)).toThrow();
  });
});

describe("moving a file", () => {
  test("its path changes, its id and contents stay", () => {
    const doc = project("a.tex");
    const id = idOf(doc, "a.tex");
    moveFile(doc, id, "x/y/b.tex");
    expect(contents(doc)).toEqual({ [id]: ["x/y/b.tex", "text of a.tex"] });
    expect(folders(doc)).toEqual(["x", "x/y"]);
  });

  test("an asset moves too", () => {
    const doc = new Y.Doc();
    const id = addAsset(doc, "plot.png", { sha: SHA, size: 4 });
    moveFile(doc, id, "figures/plot.png");
    expect(listFiles(doc)).toEqual([
      {
        id,
        path: "figures/plot.png",
        kind: "asset",
        asset: { sha: SHA, size: 4 },
      },
    ]);
  });

  test.each(["b.tex", "B.tex", "sub", "SUB", "hollow"])(
    "moving onto the taken path %j is refused",
    (path) => {
      const doc = project("a.tex", "b.tex", "sub/c.tex");
      createFolder(doc, "hollow");
      const id = idOf(doc, "a.tex");
      refuses(doc, () => moveFile(doc, id, path));
    },
  );

  test("moving to its own path changes nothing", () => {
    const doc = project("sub/a.tex", "b.tex");
    const before = snapshot(doc);
    moveFile(doc, idOf(doc, "sub/a.tex"), "sub/a.tex");
    expect(snapshot(doc)).toEqual(before);
  });

  test("only the case of its name can change", () => {
    const doc = project("sub/notes.tex");
    const id = idOf(doc, "sub/notes.tex");
    moveFile(doc, id, "sub/Notes.tex");
    expect(contents(doc)).toEqual({
      [id]: ["sub/Notes.tex", "text of sub/notes.tex"],
    });
    expect(folders(doc)).toEqual(["sub"]);
  });

  test("the folder left by its last file remains, empty", () => {
    const doc = project("a/b/c.tex");
    moveFile(doc, idOf(doc, "a/b/c.tex"), "c.tex");
    expect(paths(doc)).toEqual(["c.tex"]);
    expect(folders(doc)).toEqual(["a", "a/b"]);
    expect(empties(doc)).toEqual(["a", "a/b"]);
  });
});

describe("removing a file", () => {
  test("it goes to the trash and its folder remains, empty", () => {
    const doc = project("a/b/c.tex", "main.tex");
    const id = idOf(doc, "a/b/c.tex");
    removeFile(doc, id);
    expect(paths(doc)).toEqual(["main.tex"]);
    expect(listTrash(doc).map((file) => file.id)).toEqual([id]);
    expect(folders(doc)).toEqual(["a", "a/b"]);
    expect(empties(doc)).toEqual(["a", "a/b"]);
  });

  test("a folder with another file left is not empty", () => {
    const doc = project("a/one.tex", "a/two.tex");
    removeFile(doc, idOf(doc, "a/one.tex"));
    expect(folders(doc)).toEqual(["a"]);
    expect(empties(doc)).toEqual([]);
  });
});

describe("moving a folder", () => {
  test("files at any depth and empty subfolders move, ids and contents stay", () => {
    const doc = project("fig/a.tex", "fig/sub/deep/b.tex", "main.tex");
    createFolder(doc, "fig/hollow/inner");
    const a = idOf(doc, "fig/a.tex");
    const b = idOf(doc, "fig/sub/deep/b.tex");
    const main = idOf(doc, "main.tex");
    moveFolder(doc, "fig", "images");
    expect(contents(doc)).toEqual({
      [a]: ["images/a.tex", "text of fig/a.tex"],
      [b]: ["images/sub/deep/b.tex", "text of fig/sub/deep/b.tex"],
      [main]: ["main.tex", "text of main.tex"],
    });
    expect(folders(doc)).toEqual([
      "images",
      "images/hollow",
      "images/hollow/inner",
      "images/sub",
      "images/sub/deep",
    ]);
    expect(empties(doc)).toEqual(["images/hollow", "images/hollow/inner"]);
  });

  test("an empty folder moves", () => {
    const doc = new Y.Doc();
    createFolder(doc, "a");
    moveFolder(doc, "a", "b");
    expect(folders(doc)).toEqual(["b"]);
  });

  test("a sibling with a similar prefix is untouched", () => {
    const doc = project("fig/a.tex", "figures/b.tex");
    createFolder(doc, "fig-old");
    moveFolder(doc, "fig", "images");
    expect(paths(doc)).toEqual(["figures/b.tex", "images/a.tex"]);
    expect(folders(doc)).toEqual(["fig-old", "figures", "images"]);
  });

  test("a folder can move into a sibling whose name it begins", () => {
    const doc = project("fig/a.tex", "figures/b.tex");
    moveFolder(doc, "fig", "figures/fig");
    expect(paths(doc)).toEqual(["figures/b.tex", "figures/fig/a.tex"]);
    expect(folders(doc)).toEqual(["figures", "figures/fig"]);
  });

  test("a subfolder named like its parent moves with it once", () => {
    const doc = project("a/a/a.tex");
    moveFolder(doc, "a", "b");
    expect(paths(doc)).toEqual(["b/a/a.tex"]);
    expect(folders(doc)).toEqual(["b", "b/a"]);
  });

  test.each([
    ["a file", "main.tex"],
    ["a file in another case", "MAIN.tex"],
    ["a folder with files", "full"],
    ["a folder in another case", "Full"],
    ["an empty folder", "hollow"],
  ])("moving onto %s is refused, never merged", (_, to) => {
    const doc = project("fig/a.tex", "main.tex", "full/b.tex");
    createFolder(doc, "hollow");
    createFolder(doc, "fig/empty");
    refuses(doc, () => moveFolder(doc, "fig", to));
  });

  test.each(["a/new", "a/b/new", "a/a"])(
    "moving a folder into itself or a descendant is refused: %j",
    (to) => {
      const doc = project("a/x.tex", "a/b/y.tex");
      refuses(doc, () => moveFolder(doc, "a", to));
    },
  );

  test("only the case of its name can change", () => {
    const doc = project("fig/a.tex", "fig/sub/b.tex");
    createFolder(doc, "fig/hollow");
    const a = idOf(doc, "fig/a.tex");
    moveFolder(doc, "fig", "Fig");
    expect(paths(doc)).toEqual(["Fig/a.tex", "Fig/sub/b.tex"]);
    expect(idOf(doc, "Fig/a.tex")).toBe(a);
    expect(folders(doc)).toEqual(["Fig", "Fig/hollow", "Fig/sub"]);
  });

  test("the former parent remains when it becomes empty", () => {
    const doc = project("p/q/a/x.tex");
    moveFolder(doc, "p/q/a", "a");
    expect(paths(doc)).toEqual(["a/x.tex"]);
    expect(folders(doc)).toEqual(["a", "p", "p/q"]);
    expect(empties(doc)).toEqual(["p", "p/q"]);
  });

  test("moving there and back gives the original project", () => {
    const doc = project("p/a/x.tex", "p/a/b/y.tex", "main.tex");
    createFolder(doc, "p/a/hollow");
    const before = snapshot(doc);
    moveFolder(doc, "p/a", "z");
    moveFolder(doc, "z", "p/a");
    expect(snapshot(doc)).toEqual(before);
  });
});

describe("removing a folder", () => {
  test("its files at any depth go to the trash and are counted", () => {
    const doc = project("p/a/x.tex", "p/a/b/c/y.tex", "main.tex");
    createFolder(doc, "p/a/hollow");
    const gone = [idOf(doc, "p/a/x.tex"), idOf(doc, "p/a/b/c/y.tex")];
    expect(removeFolder(doc, "p/a")).toBe(2);
    expect(paths(doc)).toEqual(["main.tex"]);
    expect(
      listTrash(doc)
        .map((file) => file.id)
        .sort(),
    ).toEqual(gone.sort());
    expect(folders(doc)).toEqual(["p"]);
    expect(empties(doc)).toEqual(["p"]);
  });

  test("an empty folder goes, counting no files", () => {
    const doc = project("main.tex");
    createFolder(doc, "a/b");
    expect(removeFolder(doc, "a")).toBe(0);
    expect(folders(doc)).toEqual([]);
    expect(listTrash(doc)).toEqual([]);
  });

  test("a file deleted earlier is not counted again", () => {
    const doc = project("a/x.tex", "a/y.tex");
    removeFile(doc, idOf(doc, "a/x.tex"));
    expect(removeFolder(doc, "a")).toBe(1);
    expect(listTrash(doc)).toHaveLength(2);
    expect(folders(doc)).toEqual([]);
  });

  test("siblings with a similar prefix are kept", () => {
    const doc = project("fig/a.tex", "figures/b.tex", "fig.tex");
    createFolder(doc, "fig-old");
    expect(removeFolder(doc, "fig")).toBe(1);
    expect(paths(doc)).toEqual(["fig.tex", "figures/b.tex"]);
    expect(folders(doc)).toEqual(["fig-old", "figures"]);
  });

  test("a restored file is back at its path and its folder is listed again", () => {
    const doc = project("p/a/x.tex", "p/a/y.tex");
    const id = idOf(doc, "p/a/x.tex");
    removeFolder(doc, "p/a");
    untrashFile(doc, id);
    expect(contents(doc)).toEqual({ [id]: ["p/a/x.tex", "text of p/a/x.tex"] });
    expect(folders(doc)).toEqual(["p", "p/a"]);
  });

  test("a folder can be created again at the removed path", () => {
    const doc = project("a/x.tex");
    removeFolder(doc, "a");
    createFolder(doc, "a");
    expect(folders(doc)).toEqual(["a"]);
    expect(empties(doc)).toEqual(["a"]);
  });
});

describe("two people on one project", () => {
  const agree = (a: Y.Doc, b: Y.Doc) => {
    sync(a, b);
    expect(folders(b)).toEqual(folders(a));
    expect(empties(b)).toEqual(empties(a));
    expect(new Set(folders(a)).size).toBe(folders(a).length);
  };

  test("folders created apart are listed by both", () => {
    const [a, b] = pair(() => {});
    createFolder(a, "one/deep");
    createFolder(b, "two");
    agree(a, b);
    expect(folders(a)).toEqual(["one", "one/deep", "two"]);
  });

  test("the same folder created apart is listed once", () => {
    const [a, b] = pair(() => {});
    createFolder(a, "notes");
    createFolder(b, "notes");
    agree(a, b);
    expect(folders(a)).toEqual(["notes"]);
  });

  test("a folder emptied by one is seen empty by the other", () => {
    const [a, b] = pair((doc) => {
      addText(doc, "p/x.tex");
    });
    moveFile(a, idOf(a, "p/x.tex"), "x.tex");
    agree(a, b);
    expect(empties(b)).toEqual(["p"]);
  });

  test("a folder moved by one while the other creates one elsewhere", () => {
    const [a, b] = pair((doc) => {
      addText(doc, "fig/x.tex");
      createFolder(doc, "fig/hollow");
    });
    moveFolder(a, "fig", "images");
    createFolder(b, "notes");
    agree(a, b);
    expect(folders(b)).toEqual(["images", "images/hollow", "notes"]);
  });

  test("a file added apart to a folder being removed keeps its folder listed", () => {
    const [a, b] = pair((doc) => {
      addText(doc, "a/x.tex");
    });
    removeFolder(a, "a");
    createFile(b, "a/new.tex");
    agree(a, b);
    expect(paths(a)).toEqual(["a/new.tex"]);
    expect(folders(a)).toEqual(["a"]);
  });
});

describe("folders in manifests", () => {
  test("empty folders survive the round trip", () => {
    const doc = project("a/x.tex");
    createFolder(doc, "a/hollow");
    createFolder(doc, "bare/inner");
    const back = fromManifest(toManifest(doc));
    expect(folders(back)).toEqual(["a", "a/hollow", "bare", "bare/inner"]);
    expect(empties(back)).toEqual(["a/hollow", "bare", "bare/inner"]);
    expect(paths(back)).toEqual(["a/x.tex"]);
  });

  test("a project without empty folders has no folders property", () => {
    expect("folders" in toManifest(new Y.Doc())).toBe(false);
    expect("folders" in toManifest(project("a/b/x.tex"))).toBe(false);
  });

  test("the property goes once the empty folder is filled or removed", () => {
    const doc = new Y.Doc();
    createFolder(doc, "a");
    createFolder(doc, "b");
    expect("folders" in toManifest(doc)).toBe(true);
    createFile(doc, "a/x.tex");
    removeFolder(doc, "b");
    expect("folders" in toManifest(doc)).toBe(false);
  });

  test("restoring a version brings back a removed empty folder", () => {
    const doc = project("main.tex");
    createFolder(doc, "a/hollow");
    const version = toManifest(doc);
    removeFolder(doc, "a");
    restoreManifest(doc, version, null);
    expect(folders(doc)).toEqual(["a", "a/hollow"]);
    expect(empties(doc)).toEqual(["a", "a/hollow"]);
  });

  test("restoring a version undoes a folder's move and later folders", () => {
    const doc = project("fig/x.tex");
    createFolder(doc, "fig/hollow");
    const before = snapshot(doc);
    const version = toManifest(doc);
    moveFolder(doc, "fig", "images");
    createFolder(doc, "later");
    restoreManifest(doc, version, null);
    expect(snapshot(doc)).toEqual(before);
  });
});

describe("folder names ignore case", () => {
  const seeded = () => project("chapters/a.tex", "main.tex");

  test("a file created beneath another spelling lands in the existing folder", () => {
    const doc = seeded();
    const id = createFile(doc, "Chapters/b.tex");
    expect(listFiles(doc).find((file) => file.id === id)?.path).toBe(
      "chapters/b.tex",
    );
    expect(folders(doc)).toEqual(["chapters"]);
  });

  test("a folder created beneath another spelling lands in the existing folder", () => {
    const doc = seeded();
    expect(createFolder(doc, "Chapters/New")).toBe("chapters/New");
    expect(folders(doc)).toEqual(["chapters", "chapters/New"]);
  });

  test("a file moved beneath another spelling lands in the existing folder", () => {
    const doc = seeded();
    const id = idOf(doc, "main.tex");
    moveFile(doc, id, "CHAPTERS/Main.tex");
    expect(contents(doc)[id]).toEqual([
      "chapters/Main.tex",
      "text of main.tex",
    ]);
    expect(folders(doc)).toEqual(["chapters"]);
  });

  test("a folder moved beneath another spelling lands in the existing folder", () => {
    const doc = project("chapters/a.tex", "fig/x.tex");
    createFolder(doc, "fig/hollow");
    moveFolder(doc, "fig", "Chapters/Fig");
    expect(paths(doc)).toEqual(["chapters/Fig/x.tex", "chapters/a.tex"]);
    expect(folders(doc)).toEqual([
      "chapters",
      "chapters/Fig",
      "chapters/Fig/hollow",
    ]);
  });

  test("an empty folder's spelling wins too", () => {
    const doc = new Y.Doc();
    createFolder(doc, "Notes");
    createFile(doc, "notes/a.tex");
    expect(paths(doc)).toEqual(["Notes/a.tex"]);
    expect(folders(doc)).toEqual(["Notes"]);
  });

  test("every existing level keeps its spelling, new levels keep the one given", () => {
    const doc = project("Part/one/x.tex");
    createFile(doc, "part/ONE/Two/Y.tex");
    expect(paths(doc)).toEqual(["Part/one/Two/Y.tex", "Part/one/x.tex"]);
    expect(folders(doc)).toEqual(["Part", "Part/one", "Part/one/Two"]);
  });

  test("a path taken in the existing folder is refused through another spelling", () => {
    const doc = project("chapters/a.tex", "main.tex");
    refuses(doc, () => createFile(doc, "Chapters/A.tex"));
    refuses(doc, () => createFolder(doc, "Chapters/a.tex"));
    refuses(doc, () => moveFile(doc, idOf(doc, "main.tex"), "Chapters/a.tex"));
  });

  test("a nested folder can change the case of its own name", () => {
    const doc = project("Part/one/x.tex", "Part/y.tex");
    moveFolder(doc, "Part/one", "part/One");
    expect(paths(doc)).toEqual(["Part/One/x.tex", "Part/y.tex"]);
    expect(folders(doc)).toEqual(["Part", "Part/One"]);
  });

  test("the new spelling wins once a folder has changed case", () => {
    const doc = seeded();
    moveFolder(doc, "chapters", "Chapters");
    createFile(doc, "chapters/b.tex");
    expect(paths(doc)).toEqual([
      "Chapters/a.tex",
      "Chapters/b.tex",
      "main.tex",
    ]);
    expect(folders(doc)).toEqual(["Chapters"]);
  });

  test.each(["A/b", "A/new/deep", "A/a"])(
    "a folder cannot move into itself spelled differently: %j",
    (to) => {
      const doc = project("a/x.tex", "a/sub/y.tex");
      refuses(doc, () => moveFolder(doc, "a", to));
    },
  );

  test("two spellings created apart both stay, and both people see the same", () => {
    const [a, b] = pair(() => {});
    const first = createFile(a, "Notes/a.tex");
    const second = createFile(b, "notes/b.tex");
    sync(a, b);
    for (const doc of [a, b]) {
      expect(contents(doc)).toEqual({
        [first]: ["Notes/a.tex", ""],
        [second]: ["notes/b.tex", ""],
      });
      expect(folders(doc)).toEqual(["Notes", "notes"]);
    }
  });
});

describe("placeIn", () => {
  test.each([
    ["Chapters/b.tex", "chapters/b.tex"],
    ["CHAPTERS/deep/New/b.tex", "chapters/Deep/New/b.tex"],
    ["Other/b.tex", "Other/b.tex"],
    ["New.tex", "New.tex"],
    ["chaptersX/b.tex", "chaptersX/b.tex"],
    [" .\\Chapters\\b.tex ", "chapters/b.tex"],
  ])("%j is placed at %j", (path, expected) => {
    const doc = project("chapters/a.tex");
    createFolder(doc, "chapters/Deep");
    const before = snapshot(doc);
    expect(placeIn(doc, path)).toBe(expected);
    expect(snapshot(doc)).toEqual(before);
  });

  test.each(["", "..", "../x", "a/../b", "/x", "a//b"])(
    "the unusable path %j throws",
    (path) => {
      expect(() => placeIn(new Y.Doc(), path)).toThrow();
    },
  );
});

describe("restoring a file from the trash", () => {
  test("it is back at its path with id and contents, its folder listed", () => {
    const doc = project("p/a/x.tex");
    const id = idOf(doc, "p/a/x.tex");
    removeFolder(doc, "p");
    restoreFile(doc, id);
    expect(contents(doc)).toEqual({ [id]: ["p/a/x.tex", "text of p/a/x.tex"] });
    expect(folders(doc)).toEqual(["p", "p/a"]);
    expect(listTrash(doc)).toEqual([]);
  });

  test.each(["notes", "Notes"])(
    "it stays in the trash when the folder %j now has its path",
    (folder) => {
      const doc = project("notes");
      const id = idOf(doc, "notes");
      removeFile(doc, id);
      createFolder(doc, folder);
      refuses(doc, () => restoreFile(doc, id));
      expect(listTrash(doc).map((file) => file.id)).toEqual([id]);
    },
  );

  test("it stays in the trash when files now give a folder its path", () => {
    const doc = project("notes");
    const id = idOf(doc, "notes");
    removeFile(doc, id);
    createFile(doc, "notes/a.tex");
    refuses(doc, () => restoreFile(doc, id));
  });

  test.each([
    ["its folder", "p/a/x.tex", "p/a"],
    ["a folder further up", "p/a/x.tex", "p"],
    ["its folder, in another case", "p/x.tex", "P"],
  ])("it stays in the trash when %s is now a file", (_, path, usurper) => {
    const doc = project(path);
    const id = idOf(doc, path);
    removeFolder(doc, "p");
    createFile(doc, usurper);
    refuses(doc, () => restoreFile(doc, id));
    expect(listTrash(doc).map((file) => file.id)).toEqual([id]);
  });

  test("it can be restored once what stood in its way is gone", () => {
    const doc = project("notes");
    const id = idOf(doc, "notes");
    removeFile(doc, id);
    createFolder(doc, "notes");
    expect(() => restoreFile(doc, id)).toThrow();
    removeFolder(doc, "notes");
    restoreFile(doc, id);
    expect(idOf(doc, "notes")).toBe(id);
  });

  test("with another file at its path both are live under their own names", () => {
    const doc = project("a.tex");
    const old = idOf(doc, "a.tex");
    removeFile(doc, old);
    const fresh = createFile(doc, "a.tex");
    restoreFile(doc, old);
    expect(
      listFiles(doc)
        .map((file) => file.id)
        .sort(),
    ).toEqual([old, fresh].sort());
    expect(paths(doc)).toEqual(["a (2).tex", "a.tex"]);
    expect(listTrash(doc)).toEqual([]);
  });

  test("it joins its folder as that is spelled now", () => {
    const doc = project("notes/a.tex");
    const id = idOf(doc, "notes/a.tex");
    removeFolder(doc, "notes");
    createFolder(doc, "Notes");
    restoreFile(doc, id);
    expect(idOf(doc, "Notes/a.tex")).toBe(id);
    expect(folders(doc)).toEqual(["Notes"]);
  });

  test("an unknown id does nothing", () => {
    const doc = project("a.tex", "b.tex");
    removeFile(doc, idOf(doc, "a.tex"));
    const before = snapshot(doc);
    expect(() => restoreFile(doc, "nobody")).not.toThrow();
    expect(snapshot(doc)).toEqual(before);
  });
});

describe("many random changes", () => {
  const ancestors = (path: string) =>
    path
      .split("/")
      .slice(0, -1)
      .map((_, index, parts) => parts.slice(0, index + 1).join("/"));
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const beneath = (path: string, folder: string) =>
    path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);

  test("the project matches a plain model of files and folders", () => {
    let state = 7;
    const next = (bound: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * bound);
    };
    const pick = (from: string[]) => from[next(from.length)] ?? "";
    const anyPath = () =>
      Array.from({ length: 1 + next(3) }, () =>
        pick(["a", "A", "ab", "b", "B"]),
      ).join("/");

    for (let round = 0; round < 80; round++) {
      const doc = new Y.Doc();
      const files = new Map<string, string>();
      const trash = new Map<string, string>();
      const known = new Set<string>();
      const isFolder = (path: string) =>
        [...known].some((folder) => same(folder, path));
      const isFile = (path: string) =>
        [...files.values()].some((file) => same(file, path));
      const taken = (path: string) => isFolder(path) || isFile(path);
      const underFile = (path: string) => ancestors(path).some(isFile);
      const place = (path: string) => {
        const parts = path.split("/");
        const name = parts.pop() ?? "";
        let folder = "";
        for (const part of parts) {
          const given = folder ? `${folder}/${part}` : part;
          folder = [...known].find((entry) => same(entry, given)) ?? given;
        }
        return folder ? `${folder}/${name}` : name;
      };
      const learn = (path: string) => {
        for (const folder of ancestors(path)) known.add(folder);
      };
      const discard = (id: string) => {
        trash.set(id, files.get(id) ?? "");
        files.delete(id);
      };

      for (let step = 0; step < 40; step++) {
        const given = anyPath();
        const path = place(given);
        const id = pick([...files.keys()]);
        const folder = pick([...known]);
        const trashed = pick([...trash.keys()]);
        const action = next(7);
        if (action === 0) {
          if (taken(path) || underFile(path))
            expect(() => createFile(doc, given)).toThrow();
          else {
            files.set(createFile(doc, given), path);
            learn(path);
          }
        } else if (action === 1) {
          if (taken(path) || underFile(path))
            expect(() => createFolder(doc, given)).toThrow();
          else {
            expect(createFolder(doc, given)).toBe(path);
            known.add(path);
            learn(path);
          }
        } else if (action === 2 && id && !underFile(path)) {
          if (!same(files.get(id) ?? "", path) && taken(path))
            expect(() => moveFile(doc, id, given)).toThrow();
          else {
            moveFile(doc, id, given);
            files.set(id, path);
            learn(path);
          }
        } else if (
          action === 3 &&
          folder &&
          folder !== path &&
          !underFile(path)
        ) {
          if (beneath(path, folder) || (!same(path, folder) && taken(path)))
            expect(() => moveFolder(doc, folder, given)).toThrow();
          else {
            moveFolder(doc, folder, given);
            const moved = (old: string) =>
              old === folder || old.startsWith(`${folder}/`)
                ? path + old.slice(folder.length)
                : old;
            for (const [key, old] of files) files.set(key, moved(old));
            const renamed = [...known].map(moved);
            known.clear();
            for (const entry of renamed) known.add(entry);
            learn(path);
          }
        } else if (action === 4 && id) {
          removeFile(doc, id);
          discard(id);
        } else if (action === 5 && folder) {
          const inside = [...files].filter(([, old]) =>
            old.startsWith(`${folder}/`),
          );
          expect(removeFolder(doc, folder)).toBe(inside.length);
          for (const [key] of inside) discard(key);
          for (const entry of [...known])
            if (entry === folder || entry.startsWith(`${folder}/`))
              known.delete(entry);
        } else if (action === 6 && trashed) {
          const former = place(trash.get(trashed) ?? "");
          if (isFolder(former) || underFile(former))
            expect(() => restoreFile(doc, trashed)).toThrow();
          else if (!isFile(former)) {
            restoreFile(doc, trashed);
            trash.delete(trashed);
            files.set(trashed, former);
            learn(former);
          }
        }

        expect(
          Object.fromEntries(
            listFiles(doc).map((file) => [file.id, file.path]),
          ),
        ).toEqual(Object.fromEntries(files));
        expect(
          listTrash(doc)
            .map((file) => file.id)
            .sort(),
        ).toEqual([...trash.keys()].sort());
        expect(folders(doc)).toEqual([...known].sort());
        expect(empties(doc)).toEqual(
          [...known]
            .filter(
              (entry) =>
                ![...files.values()].some((file) =>
                  file.startsWith(`${entry}/`),
                ),
            )
            .sort(),
        );
      }
    }
  });
});
