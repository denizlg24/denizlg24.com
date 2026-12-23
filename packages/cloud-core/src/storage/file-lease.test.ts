import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type FileHandle,
  mkdir,
  mkdtemp,
  open,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type OpenFileGuard,
  openFileGuard,
  openForWriteBelow,
} from "./file-lease";

/** Leases are a Linux facility; CI runs this there. */
const describeLinux = process.platform === "linux" ? describe : describe.skip;

let directory = "";
let path = "";
const handles: FileHandle[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "file-lease-"));
  path = join(directory, "note.txt");
  await writeFile(path, "bytes");
});

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
  await rm(directory, { recursive: true, force: true });
});

async function hold(flags: string): Promise<FileHandle> {
  const handle = await open(path, flags);
  handles.push(handle);
  return handle;
}

describeLinux("whether anyone has a file open for writing", () => {
  it("is no for a file nobody has open, or has open to read", async () => {
    expect(await openFileGuard.openForWrite(path)).toBe(false);
    await hold("r");
    expect(await openFileGuard.openForWrite(path)).toBe(false);
  });

  it("is yes while a writer holds it, and no once it lets go", async () => {
    const writer = await hold("r+");
    expect(await openFileGuard.openForWrite(path)).toBe(true);
    await writer.close();
    handles.length = 0;
    expect(await openFileGuard.openForWrite(path)).toBe(false);
  });
});

describeLinux("claiming a file nobody else has open", () => {
  it("succeeds on a closed file and can be done again after release", async () => {
    const first = await openFileGuard.claim(path);
    expect(first?.intact()).toBe(true);
    await first?.release();
    const second = await openFileGuard.claim(path);
    expect(second).not.toBeNull();
    await second?.release();
  });

  it("is refused while anyone has it open, even to read", async () => {
    const reader = await hold("r");
    expect(await openFileGuard.claim(path)).toBeNull();
    await reader.close();
    handles.length = 0;
    await hold("r+");
    expect(await openFileGuard.claim(path)).toBeNull();
  });

  it("notices someone trying to open it, who gets through after release", async () => {
    const lease = await openFileGuard.claim(path);
    if (!lease) throw new Error("the lease was refused");
    const reader = Bun.spawn(["cat", path], { stdout: "pipe" });
    const deadline = Date.now() + 5_000;
    while (lease.intact() && Date.now() < deadline) await Bun.sleep(20);
    expect(lease.intact()).toBe(false);
    await lease.release();
    expect(await new Response(reader.stdout).text()).toBe("bytes");
    expect(await reader.exited).toBe(0);
  });
});

describe.skipIf(process.platform === "linux")("off Linux", () => {
  it("reads every file as unused", async () => {
    await hold("r+");
    expect(await openFileGuard.openForWrite(path)).toBe(false);
    const lease = await openFileGuard.claim(path);
    expect(lease?.intact()).toBe(true);
    await lease?.release();
  });
});

describe("whether anything in a folder is open for writing", () => {
  async function tree(...paths: string[]): Promise<void> {
    for (const relative of paths) {
      await mkdir(join(directory, relative, ".."), { recursive: true });
      await writeFile(join(directory, relative), "bytes");
    }
  }

  const guardWith = (...open: string[]): OpenFileGuard => ({
    claim: async () => null,
    openForWrite: async (path) =>
      open.some((relative) => join(directory, relative) === path),
  });

  const below = (guard: OpenFileGuard, relative: string) =>
    openForWriteBelow(guard, join(directory, relative));

  it("is yes for a file directly inside or any number of levels down", async () => {
    await tree("a/one.txt", "a/b/c/two.txt");
    expect(await below(guardWith("a/one.txt"), "a")).toBe(true);
    expect(await below(guardWith("a/b/c/two.txt"), "a")).toBe(true);
  });

  it("is no when every file is closed, or there is none", async () => {
    await tree("a/one.txt", "a/b/two.txt");
    await mkdir(join(directory, "empty"));
    expect(await below(guardWith(), "a")).toBe(false);
    expect(await below(guardWith("a/one.txt"), "empty")).toBe(false);
  });

  it("does not count a sibling whose name starts the same", async () => {
    await tree("a/b/closed.txt", "a/bc/open.txt");
    expect(await below(guardWith("a/bc/open.txt"), "a/b")).toBe(false);
  });

  it("answers for a single file too", async () => {
    await tree("a/one.txt", "a/two.txt");
    expect(await below(guardWith("a/one.txt"), "a/one.txt")).toBe(true);
    expect(await below(guardWith("a/one.txt"), "a/two.txt")).toBe(false);
  });
});
