import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type FileHandle,
  mkdtemp,
  open,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openFileGuard } from "./file-lease";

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
