import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AttrCommandXattrBackend } from "./xattr";

/**
 * attr(1) prints names and values escaped, so these go through the real
 * commands on a real filesystem. infra/samba/tests runs them in its container.
 */
const describeAttr =
  process.platform === "linux" &&
  Bun.which("getfattr") &&
  Bun.which("setfattr") &&
  Bun.which("python3")
    ? describe
    : describe.skip;

const NAMES = [
  "user.DosStream.plain:$DATA",
  "user.DosStream.a=b=c:$DATA",
  "user.DosStream.line\nbreak:$DATA",
  "user.DosStream.back\\slash:$DATA",
  "user.DosStream.looks\\012escaped:$DATA",
  "user.DosStream.=\n\\ção:$DATA",
];

const xattr = new AttrCommandXattrBackend();
let directory = "";
let source = "";
let destination = "";

/** The kernel's own view, which owes nothing to attr(1) or to the backend. */
function python(script: string, ...args: string[]): string {
  const run = Bun.spawnSync([
    "python3",
    "-c",
    `import os,sys\n${script}`,
    ...args,
  ]);
  if (!run.success) throw new Error(run.stderr.toString());
  return run.stdout.toString();
}

const store = (path: string, name: string, value: Uint8Array) =>
  python(
    "os.setxattr(sys.argv[1], sys.argv[2], bytes.fromhex(sys.argv[3]))",
    path,
    name,
    Buffer.from(value).toString("hex"),
  );

/** Every `user.` attribute on the file, values in hex. */
function stored(path: string): Record<string, string> {
  const lines = python(
    "p=sys.argv[1]\nfor n in os.listxattr(p):\n  if n.startswith('user.'): print(n.encode().hex() + ' ' + os.getxattr(p, n).hex())",
    path,
  );
  return Object.fromEntries(
    lines
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [name = "", value = ""] = line.split(" ");
        return [Buffer.from(name, "hex").toString(), value];
      }),
  );
}

const hex = (value: string | Uint8Array) => Buffer.from(value).toString("hex");

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "attr-"));
  source = join(directory, "source=1.txt");
  destination = join(directory, "destination.txt");
  await writeFile(source, "bytes");
  await writeFile(destination, "bytes");
});

afterEach(() => rm(directory, { recursive: true, force: true }));

describeAttr("attributes whose names need escaping", () => {
  it("are all listed under their real names with their values", async () => {
    const expected = Object.fromEntries(
      NAMES.map((name, index) => [name, `value ${index}`]),
    );
    for (const [name, value] of Object.entries(expected)) {
      store(source, name, Buffer.from(value));
    }
    const listed = await xattr.list(source);
    expect(
      Object.fromEntries(
        Object.entries(listed).filter(([name]) => name.startsWith("user.")),
      ),
    ).toEqual(expected);
  });

  for (const name of NAMES) {
    it(`are read by name: ${JSON.stringify(name)}`, async () => {
      store(source, name, Buffer.from("from outside"));
      expect(await xattr.get(source, name)).toBe("from outside");
    });

    it(`are written by name: ${JSON.stringify(name)}`, async () => {
      await xattr.set(source, name, "from here");
      expect(stored(source)).toEqual({ [name]: hex("from here") });
    });

    it(`are removed by name: ${JSON.stringify(name)}`, async () => {
      store(source, name, Buffer.from("from outside"));
      await xattr.remove(source, name);
      expect(stored(source)).toEqual({});
    });
  }
});

describeAttr("attributes whose values need escaping", () => {
  const TEXTS = [
    "a=b",
    "first\nsecond\n",
    "back\\slash \\012 \\n",
    'she said "yes"',
    "ção 日本",
    "0x41",
    "0sQUJD",
    " padded ",
  ];

  for (const text of TEXTS) {
    it(`are listed as they are: ${JSON.stringify(text)}`, async () => {
      store(source, "user.text", Buffer.from(text));
      expect((await xattr.list(source))["user.text"]).toBe(text);
    });

    it(`are read as they are: ${JSON.stringify(text)}`, async () => {
      store(source, "user.text", Buffer.from(text));
      expect(await xattr.get(source, "user.text")).toBe(text);
    });

    it(`are written as they are: ${JSON.stringify(text)}`, async () => {
      await xattr.set(source, "user.text", text);
      expect(stored(source)).toEqual({ "user.text": hex(text) });
    });
  }
});

describeAttr("copying an attribute between files", () => {
  const EVERY_BYTE = Uint8Array.from({ length: 256 }, (_, index) => index);

  for (const name of NAMES) {
    it(`carries name and bytes intact: ${JSON.stringify(name)}`, async () => {
      store(source, name, EVERY_BYTE);
      await xattr.copy(source, destination, name);
      expect(stored(destination)).toEqual({ [name]: hex(EVERY_BYTE) });
      expect(stored(source)).toEqual({ [name]: hex(EVERY_BYTE) });
    });
  }

  it("carries an empty value and one of nothing but line breaks", async () => {
    store(source, "user.empty", new Uint8Array());
    store(source, "user.breaks", Buffer.from("\n\n\n"));
    await xattr.copy(source, destination, "user.empty");
    await xattr.copy(source, destination, "user.breaks");
    expect(stored(destination)).toEqual({
      "user.empty": "",
      "user.breaks": hex("\n\n\n"),
    });
  });

  it("skips one the source does not have", async () => {
    await xattr.copy(source, destination, "user.absent=1");
    expect(stored(destination)).toEqual({});
  });
});
