import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostDirectorySchema, hostTextFileSchema } from "@repo/schemas/cloud";
import { AgentError } from "./errors";
import {
  listDirectory,
  openInside,
  readText,
  removeInside,
  writeInside,
} from "./files";

const LIMIT = 512 * 1_024;
const base = mkdtempSync(join(tmpdir(), "host-jobs-files-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let root: string;
/** Next to the root, and its name starts with the root's. */
let outside: string;

beforeEach(() => {
  const both = mkdtempSync(join(base, "case-"));
  root = join(both, "work");
  outside = join(both, "work-secret");
  mkdirSync(root);
  mkdirSync(join(outside, "sub"), { recursive: true });
  writeFileSync(join(outside, "secret"), "secret\n");
  writeFileSync(join(outside, "sub", "deep"), "deep\n");
});

const inside = (path: string) => join(root, path);
const put = (path: string, content: string | Uint8Array) =>
  writeFileSync(inside(path), content);
const fifo = (path: string) => {
  expect(Bun.spawnSync(["mkfifo", inside(path)]).exitCode).toBe(0);
};
const stream = (content: string | Uint8Array<ArrayBuffer>) =>
  new Blob([content]).stream();

/** Every path below `directory`, to see that nothing was left or added. */
const tree = (directory: string) =>
  readdirSync(directory, { recursive: true }).map(String).sort();

async function refusal(action: Promise<unknown>): Promise<AgentError> {
  const error = await action.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof AgentError)) {
    throw new Error(`Not refused with an AgentError: ${String(error)}`);
  }
  return error;
}

async function read(path: string): Promise<string> {
  const handle = await openInside(root, path);
  try {
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

function expectOutsideUntouched() {
  expect(tree(outside)).toEqual(["secret", "sub", "sub/deep"]);
  expect(readFileSync(join(outside, "secret"), "utf8")).toBe("secret\n");
  expect(readFileSync(join(outside, "sub", "deep"), "utf8")).toBe("deep\n");
}

describe("listDirectory", () => {
  test("lists directories first, then by name, with kinds and sizes", async () => {
    mkdirSync(inside("zeta"));
    mkdirSync(inside("beta"));
    put("delta.txt", "12345");
    put("alpha.txt", "");
    symlinkSync("delta.txt", inside("charlie"));
    fifo("echo");
    const listing = await listDirectory(root, "");
    expect(hostDirectorySchema.parse(listing)).toEqual(listing);
    expect(listing.path).toBe("");
    expect(listing.truncated).toBe(false);
    expect(
      listing.entries.map(({ name, kind, bytes }) => [name, kind, bytes]),
    ).toEqual([
      ["beta", "directory", null],
      ["zeta", "directory", null],
      ["alpha.txt", "file", 0],
      ["charlie", "link", null],
      ["delta.txt", "file", 5],
      ["echo", "other", null],
    ]);
  });

  test("lists a directory further down, and an empty one", async () => {
    mkdirSync(inside("a/b/empty"), { recursive: true });
    put("a/b/file", "x");
    const listing = await listDirectory(root, "a/b");
    expect(listing.path).toBe("a/b");
    expect(listing.entries.map(({ name }) => name)).toEqual(["empty", "file"]);
    expect((await listDirectory(root, "a/b/empty")).entries).toEqual([]);
  });

  test("shows a link that points nowhere", async () => {
    symlinkSync(join(outside, "gone"), inside("dangling"));
    const { entries } = await listDirectory(root, "");
    expect(entries).toMatchObject([
      { name: "dangling", kind: "link", bytes: null },
    ]);
  });

  test("a missing directory is a 404", async () => {
    expect((await refusal(listDirectory(root, "none"))).status).toBe(404);
  });

  test("refuses a file", async () => {
    put("file", "x");
    await refusal(listDirectory(root, "file"));
  });
});

describe("readText", () => {
  test("reads a whole file", async () => {
    put("log", "olá\nmundo");
    const text = await readText(root, "log");
    expect(hostTextFileSchema.parse(text)).toEqual(text);
    expect(text).toMatchObject({
      path: "log",
      data: "olá\nmundo",
      bytes: 10,
      truncated: false,
    });
  });

  test("reads an empty file", async () => {
    put("empty", "");
    expect(await readText(root, "empty")).toMatchObject({
      data: "",
      bytes: 0,
      truncated: false,
    });
  });

  test("leaves a file of exactly 512 KB whole", async () => {
    const content = `first\n${"x".repeat(LIMIT - 6)}`;
    put("exact", content);
    const text = await readText(root, "exact");
    expect(text.truncated).toBe(false);
    expect(text.data === content).toBe(true);
  });

  test("keeps the last 512 KB of a longer file, from a line start", async () => {
    // Lines of 100 bytes: 524,288 bytes hold 5,242 whole ones and a part.
    const line = (index: number) => `${String(index).padStart(99, "0")}\n`;
    const lines = Array.from({ length: 6_000 }, (_, index) => line(index));
    put("long", lines.join(""));
    const text = await readText(root, "long");
    expect(text.truncated).toBe(true);
    expect(text.bytes).toBe(600_000);
    expect(text.data.length).toBe(524_200);
    expect(text.data === lines.slice(-5_242).join("")).toBe(true);
  });

  test("does not split a character where it cuts", async () => {
    const line = `${"漢".repeat(33)}\n`;
    put("wide", line.repeat(6_000));
    const text = await readText(root, "wide");
    expect(text.truncated).toBe(true);
    expect(text.data === line.repeat(5_242)).toBe(true);
  });

  test("refuses a file with a NUL byte with 415", async () => {
    put("binary", Uint8Array.of(0x61, 0x00, 0x62));
    expect((await refusal(readText(root, "binary"))).status).toBe(415);
  });
});

describe("writeInside", () => {
  test("creates a file and its missing directories", async () => {
    await writeInside(root, "a/b/c.txt", stream("hello"));
    expect(readFileSync(inside("a/b/c.txt"), "utf8")).toBe("hello");
    expect(tree(root)).toEqual(["a", "a/b", "a/b/c.txt"]);
  });

  test("replaces a longer file whole and leaves nothing else", async () => {
    put("file", "a much longer content than the next");
    await writeInside(root, "file", stream("short"));
    expect(readFileSync(inside("file"), "utf8")).toBe("short");
    expect(tree(root)).toEqual(["file"]);
  });

  test("null makes an empty file, over an old one too", async () => {
    await writeInside(root, "new", null);
    put("old", "content");
    await writeInside(root, "old", null);
    expect(statSync(inside("new")).size).toBe(0);
    expect(statSync(inside("old")).size).toBe(0);
  });

  test("keeps binary content exactly", async () => {
    const content = Uint8Array.from({ length: 1_500_000 }, (_, i) => i % 251);
    await writeInside(root, "blob", stream(content));
    expect(readFileSync(inside("blob")).equals(content)).toBe(true);
  });

  test("keeps an executable file executable, and a plain one plain", async () => {
    put("run.sh", "old");
    chmodSync(inside("run.sh"), 0o755);
    put("data", "old");
    chmodSync(inside("data"), 0o644);
    await writeInside(root, "run.sh", stream("new"));
    await writeInside(root, "data", stream("new"));
    expect(statSync(inside("run.sh")).mode & 0o100).toBe(0o100);
    expect(statSync(inside("data")).mode & 0o111).toBe(0);
  });

  const broken = () => {
    let sent = false;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return controller.error(new Error("connection lost"));
        sent = true;
        controller.enqueue(new TextEncoder().encode("half of it"));
      },
    });
  };

  test("a broken upload keeps the old file and leaves nothing behind", async () => {
    put("file", "old");
    await expect(writeInside(root, "file", broken())).rejects.toThrow();
    expect(readFileSync(inside("file"), "utf8")).toBe("old");
    expect(tree(root)).toEqual(["file"]);
  });

  test("a broken upload of a new file creates no file", async () => {
    await expect(writeInside(root, "new", broken())).rejects.toThrow();
    expect(tree(root)).toEqual([]);
  });

  test("refuses to replace a directory and leaves nothing behind", async () => {
    mkdirSync(inside("directory"));
    put("directory/kept", "x");
    await refusal(writeInside(root, "directory", stream("x")));
    expect(tree(root)).toEqual(["directory", "directory/kept"]);
  });

  test("refuses a parent that is a file", async () => {
    put("file", "old");
    await refusal(writeInside(root, "file/below", stream("x")));
    expect(tree(root)).toEqual(["file"]);
    expect(readFileSync(inside("file"), "utf8")).toBe("old");
  });

  test("two writes at once leave one of them whole", async () => {
    const first = "a".repeat(200_000);
    const second = "b".repeat(200_000);
    await Promise.all([
      writeInside(root, "file", stream(first)),
      writeInside(root, "file", stream(second)),
    ]);
    expect([first, second]).toContain(readFileSync(inside("file"), "utf8"));
    expect(tree(root)).toEqual(["file"]);
  });
});

describe("removeInside", () => {
  test("removes a file and nothing else", async () => {
    put("gone", "x");
    put("kept", "x");
    await removeInside(root, "gone");
    expect(tree(root)).toEqual(["kept"]);
  });

  test("refuses a directory with 409", async () => {
    mkdirSync(inside("directory"));
    expect((await refusal(removeInside(root, "directory"))).status).toBe(409);
    expect(existsSync(inside("directory"))).toBe(true);
  });

  test("a missing file is a 404", async () => {
    expect((await refusal(removeInside(root, "none"))).status).toBe(404);
    expect((await refusal(removeInside(root, "none/below"))).status).toBe(404);
  });

  test("removes a link and not its target", async () => {
    put("target", "kept");
    symlinkSync("target", inside("near"));
    symlinkSync(join(outside, "secret"), inside("far"));
    symlinkSync(outside, inside("directory"));
    symlinkSync(join(outside, "none"), inside("dangling"));
    for (const link of ["near", "far", "directory", "dangling"]) {
      await removeInside(root, link);
    }
    expect(tree(root)).toEqual(["target"]);
    expect(readFileSync(inside("target"), "utf8")).toBe("kept");
    expectOutsideUntouched();
  });
});

describe("openInside", () => {
  test("opens a file to read", async () => {
    mkdirSync(inside("a"));
    put("a/file", "content");
    expect(await read("a/file")).toBe("content");
  });

  test("a missing file is a 404", async () => {
    expect((await refusal(openInside(root, "none"))).status).toBe(404);
    expect((await refusal(openInside(root, "none/below"))).status).toBe(404);
    expect((await refusal(readText(root, "none"))).status).toBe(404);
  });

  test("refuses a directory", async () => {
    mkdirSync(inside("directory"));
    await refusal(openInside(root, "directory"));
    await refusal(readText(root, "directory"));
  });

  test("follows links that stay inside", async () => {
    mkdirSync(inside("real"));
    put("real/file", "content");
    symlinkSync("real/file", inside("relative"));
    symlinkSync(inside("real/file"), inside("absolute"));
    symlinkSync("real", inside("directory"));
    expect(await read("relative")).toBe("content");
    expect(await read("absolute")).toBe("content");
    expect(await read("directory/file")).toBe("content");
    expect((await readText(root, "relative")).data).toBe("content");
    expect((await listDirectory(root, "directory")).entries).toHaveLength(1);
  });
});

describe("a FIFO is refused at once", () => {
  test("to read", async () => {
    fifo("pipe");
    symlinkSync("pipe", inside("link"));
    await refusal(openInside(root, "pipe"));
    await refusal(readText(root, "pipe"));
    await refusal(openInside(root, "link"));
  }, 2_000);

  test("to write, or it is replaced, but never waited for", async () => {
    fifo("pipe");
    await writeInside(root, "pipe", stream("x")).catch(() => {});
    expect(tree(root)).toEqual(["pipe"]);
  }, 2_000);
});

describe("nothing leaves the root", () => {
  beforeEach(() => {
    mkdirSync(inside("a"));
    symlinkSync(join(outside, "secret"), inside("file"));
    symlinkSync("../../work-secret/secret", inside("a/file"));
    symlinkSync(outside, inside("directory"));
    symlinkSync("../../work-secret", inside("a/directory"));
    symlinkSync(join(outside, "none"), inside("dangling"));
    symlinkSync("directory", inside("twice"));
    symlinkSync("loop", inside("loop"));
  });

  const files = [
    "file",
    "a/file",
    "directory/secret",
    "directory/sub/deep",
    "a/directory/secret",
    "twice/secret",
    "directory/none",
    "dangling",
    "loop",
    "../work-secret/secret",
    "a/../../work-secret/secret",
    "directory/../work-secret/secret",
  ];

  test.each(files)("reading %s", async (path) => {
    await refusal(openInside(root, path));
    await refusal(readText(root, path));
  });

  test.each([
    "directory",
    "directory/sub",
    "a/directory",
    "twice",
    "..",
    "../work-secret",
    "a/../..",
  ])("listing %s", async (path) => {
    await refusal(listDirectory(root, path));
  });

  test.each([
    "directory/secret",
    "directory/new",
    "directory/new/deeper",
    "a/directory/sub/new",
    "twice/secret",
    "dangling/new",
    "../work-secret/secret",
    "../work-secret/new",
    "a/../../work-secret/new",
    "../new",
  ])("writing %s", async (path) => {
    await refusal(writeInside(root, path, stream("planted")));
    expectOutsideUntouched();
    expect(readdirSync(join(root, "..")).sort()).toEqual([
      "work",
      "work-secret",
    ]);
  });

  // The link itself may be replaced or refused; its target may not change.
  test.each(["file", "a/file", "dangling", "directory", "twice"])(
    "writing over the link %s",
    async (path) => {
      const refused = await writeInside(root, path, stream("planted")).then(
        () => false,
        () => true,
      );
      expectOutsideUntouched();
      expect(readdirSync(root)).toHaveLength(6);
      expect(readdirSync(inside("a"))).toHaveLength(2);
      expect(lstatSync(inside(path)).isSymbolicLink()).toBe(refused);
    },
  );

  test.each([
    "directory/secret",
    "directory/sub/deep",
    "a/directory/secret",
    "twice/secret",
    "../work-secret/secret",
    "a/../../work-secret/secret",
  ])("removing %s", async (path) => {
    await refusal(removeInside(root, path));
    expectOutsideUntouched();
  });
});
