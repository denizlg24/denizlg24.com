import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BranchTieringAgent } from "./branch-tiering-agent";
import type { HeldLease, OpenFileGuard } from "./file-lease";
import { PROTECTED_XATTR_KEYS } from "./metadata";
import type { XattrBackend } from "./xattr";

const FILE_ID = "50000000-0000-4000-8000-000000000006";
const PATH = "acct/note.bin";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

/** Keyed by inode, as real xattrs are, so they follow a link or a rename. */
class InodeXattrBackend implements XattrBackend {
  readonly #values = new Map<string, Map<string, string>>();

  async #bucket(path: string): Promise<Map<string, string>> {
    const { dev, ino } = await stat(path);
    const key = `${dev}:${ino}`;
    const bucket = this.#values.get(key) ?? new Map<string, string>();
    this.#values.set(key, bucket);
    return bucket;
  }

  async get(path: string, key: string): Promise<string | null> {
    return (await this.#bucket(path)).get(key) ?? null;
  }
  async list(path: string): Promise<Record<string, string>> {
    return Object.fromEntries(await this.#bucket(path));
  }
  async set(path: string, key: string, value: string): Promise<void> {
    (await this.#bucket(path)).set(key, value);
  }
  async remove(path: string, key: string): Promise<void> {
    (await this.#bucket(path)).delete(key);
  }
  async copy(source: string, destination: string, key: string): Promise<void> {
    const value = await this.get(source, key);
    if (value !== null) await this.set(destination, key, value);
  }
}

/** Stands in for the kernel: who has the file open, and who tries to. */
class FakeGuard implements OpenFileGuard {
  held = 0;
  readonly claimed: string[] = [];
  openElsewhere = false;
  /** Whether a lease, once taken, is still unbroken when asked. */
  staysIntact = true;
  readonly openForWriting = new Set<string>();
  onClaim: (path: string) => Promise<void> = async () => {};

  async claim(path: string): Promise<HeldLease | null> {
    this.claimed.push(path);
    await this.onClaim(path);
    if (this.openElsewhere) return null;
    this.held += 1;
    let released = false;
    return {
      intact: () => this.staysIntact,
      release: async () => {
        if (!released) this.held -= 1;
        released = true;
      },
    };
  }

  async openForWrite(path: string): Promise<boolean> {
    return this.openForWriting.has(path);
  }
}

async function fixture(contents = "original bytes") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tier-open-")));
  roots.push(root);
  const ssd = join(root, "ssd");
  const hdd = join(root, "hdd");
  for (const branch of [ssd, hdd]) {
    await mkdir(join(branch, "acct"), { recursive: true });
    // An empty branch root reads as unmounted.
    await writeFile(join(branch, ".keep"), "");
  }
  const xattr = new InodeXattrBackend();
  const guard = new FakeGuard();
  const source = join(ssd, PATH);
  const destination = join(hdd, PATH);
  await writeFile(source, contents);
  await xattr.set(source, PROTECTED_XATTR_KEYS.id, FILE_ID);
  return {
    agent: new BranchTieringAgent({ hdd, ssd }, xattr, guard),
    destination,
    guard,
    hdd,
    move: {
      expectedChecksum: createHash("sha256").update(contents).digest("hex"),
      expectedId: FILE_ID,
      relativePath: PATH,
      toTier: "hdd" as const,
    },
    source,
    ssd,
    xattr,
  };
}

const namesIn = (branch: string) => readdir(join(branch, "acct"));

describe("moving a file while others use it", () => {
  it("defers a file that is open elsewhere", async () => {
    const { agent, guard, hdd, move, source, ssd } = await fixture();
    guard.openElsewhere = true;
    expect(await agent.move(move)).toMatchObject({
      outcome: "deferred",
      reason: "open-elsewhere",
    });
    expect(await readFile(source, "utf8")).toBe("original bytes");
    expect(await namesIn(ssd)).toEqual(["note.bin"]);
    expect(await namesIn(hdd)).toEqual([]);
  });

  it("moves it once it is closed", async () => {
    const { agent, destination, guard, move, ssd } = await fixture();
    guard.openElsewhere = true;
    await agent.move(move);
    guard.openElsewhere = false;
    expect((await agent.move(move)).outcome).toBe("moved");
    expect(await readFile(destination, "utf8")).toBe("original bytes");
    expect(await namesIn(ssd)).toEqual([]);
  });

  it("defers a file someone tries to open during the move", async () => {
    const { agent, guard, hdd, move, source } = await fixture();
    guard.staysIntact = false;
    expect((await agent.move(move)).outcome).toBe("deferred");
    expect(await readFile(source, "utf8")).toBe("original bytes");
    expect(await namesIn(hdd)).toEqual([]);
  });

  it("claims the source it is about to remove", async () => {
    const { agent, guard, move, source } = await fixture();
    await agent.move(move);
    expect(guard.claimed).toContain(source);
  });

  it("lets go of the file whatever the outcome", async () => {
    const moved = await fixture();
    await moved.agent.move(moved.move);
    expect(moved.guard.held).toBe(0);

    const interrupted = await fixture();
    interrupted.guard.staysIntact = false;
    await interrupted.agent.move(interrupted.move);
    expect(interrupted.guard.held).toBe(0);

    const blocked = await fixture();
    blocked.guard.onClaim = () => writeFile(blocked.destination, "in the way");
    await blocked.agent.move(blocked.move);
    expect(blocked.guard.held).toBe(0);
  });
});

describe("a source that changes while it is being copied", () => {
  it("is deferred when its bytes no longer match the plan", async () => {
    const { agent, hdd, move, source } = await fixture();
    await writeFile(source, "edited over the drive");
    expect((await agent.move(move)).outcome).toBe("deferred");
    expect(await readFile(source, "utf8")).toBe("edited over the drive");
    expect(await namesIn(hdd)).toEqual([]);
  });

  it("is deferred when it is rewritten under the mover", async () => {
    const { agent, guard, hdd, move, source } = await fixture();
    // Same length, so only the content and the timestamps give it away.
    guard.onClaim = async (path) => {
      if (path !== source) return;
      await writeFile(source, "rewritten byte");
      const later = new Date(Date.now() + 5_000);
      await utimes(source, later, later);
    };
    expect((await agent.move(move)).outcome).toBe("deferred");
    expect(await readFile(source, "utf8")).toBe("rewritten byte");
    expect(await namesIn(hdd)).toEqual([]);
  });

  it("is deferred when it grows under the mover", async () => {
    const { agent, guard, hdd, move, source } = await fixture();
    guard.onClaim = async (path) => {
      if (path === source) await writeFile(source, " appended", { flag: "a" });
    };
    expect((await agent.move(move)).outcome).toBe("deferred");
    expect(await readFile(source, "utf8")).toBe("original bytes appended");
    expect(await namesIn(hdd)).toEqual([]);
  });
});

describe("a source that is only touched while it is being copied", () => {
  it("is deferred, since a write may have come with it", async () => {
    const { agent, guard, hdd, move, source } = await fixture();
    guard.onClaim = async (path) => {
      const later = new Date(Date.now() + 5_000);
      if (path === source) await utimes(source, later, later);
    };
    expect((await agent.move(move)).outcome).toBe("deferred");
    expect(await readFile(source, "utf8")).toBe("original bytes");
    expect(await namesIn(hdd)).toEqual([]);
  });
});

describe("a destination that already exists", () => {
  it("is never overwritten, even when it appears at the last moment", async () => {
    const { agent, destination, guard, hdd, move, source } = await fixture();
    guard.onClaim = () => writeFile(destination, "someone else's");
    expect((await agent.move(move)).outcome).not.toBe("moved");
    expect(await readFile(destination, "utf8")).toBe("someone else's");
    expect(await readFile(source, "utf8")).toBe("original bytes");
    expect(await namesIn(hdd)).toEqual(["note.bin"]);
  });
});

describe("what a move carries across", () => {
  it("keeps a client's named streams", async () => {
    const { agent, destination, move, source, xattr } = await fixture();
    const streams = {
      "user.DosStream.AFP_AfpInfo:$DATA": "AFP\u0000info",
      "user.DosStream.com.apple.metadata:_kMDItemUserTags:$DATA": "red",
      "user.DosStream.Zone.Identifier:$DATA": "[ZoneTransfer]\r\nZoneId=3",
    };
    for (const [key, value] of Object.entries(streams)) {
      await xattr.set(source, key, value);
    }
    expect((await agent.move(move)).outcome).toBe("moved");
    expect(await xattr.list(destination)).toMatchObject(streams);
  });

  it("keeps the protected identity", async () => {
    const { agent, destination, move, source, xattr } = await fixture();
    const identity = {
      [PROTECTED_XATTR_KEYS.checksum]: move.expectedChecksum,
      [PROTECTED_XATTR_KEYS.checksumState]: "verified",
      [PROTECTED_XATTR_KEYS.createdAt]: "2026-07-02T10:00:00Z",
      [PROTECTED_XATTR_KEYS.id]: FILE_ID,
      [PROTECTED_XATTR_KEYS.mimeType]: "application/pdf",
      [PROTECTED_XATTR_KEYS.ownerId]: "30000000-0000-4000-8000-000000000003",
      [PROTECTED_XATTR_KEYS.schemaVersion]: "1",
    };
    for (const [key, value] of Object.entries(identity)) {
      await xattr.set(source, key, value);
    }
    expect((await agent.move(move)).outcome).toBe("moved");
    expect(await xattr.list(destination)).toMatchObject(identity);
  });

  it("keeps the modification time a client sees", async () => {
    const { agent, destination, move, source } = await fixture();
    const modified = new Date("2024-03-01T09:30:00Z");
    await utimes(source, modified, modified);
    expect((await agent.move(move)).outcome).toBe("moved");
    expect((await stat(destination)).mtime.toISOString()).toBe(
      "2024-03-01T09:30:00.000Z",
    );
  });
});

describe("whether a file is open for writing", () => {
  it("looks at whichever branch holds it", async () => {
    const { agent, guard, hdd, source } = await fixture();
    expect(await agent.openForWrite(PATH)).toBe(false);
    guard.openForWriting.add(source);
    expect(await agent.openForWrite(PATH)).toBe(true);

    const cold = join(hdd, "acct", "cold.bin");
    await writeFile(cold, "cold");
    expect(await agent.openForWrite("acct/cold.bin")).toBe(false);
    guard.openForWriting.add(cold);
    expect(await agent.openForWrite("acct/cold.bin")).toBe(true);
  });

  it("is no for a file that does not exist", async () => {
    const { agent } = await fixture();
    expect(await agent.openForWrite("acct/missing.bin")).toBe(false);
  });

  it("refuses a path that leaves the branch", async () => {
    const { agent } = await fixture();
    await expect(agent.openForWrite("../outside.bin")).rejects.toThrow();
  });
});
