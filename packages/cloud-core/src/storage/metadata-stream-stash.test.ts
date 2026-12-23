import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PROTECTED_XATTR_KEYS } from "./metadata";
import { NamespaceMetadataService } from "./metadata-service";
import { InMemoryXattrBackend, XattrError } from "./xattr";

const FILE_ID = "50000000-0000-4000-8000-000000000006";
const OWNER_ID = "30000000-0000-4000-8000-000000000003";
const CHECKSUM = "a".repeat(64);
const METADATA = {
  createdAt: "2026-07-02T10:00:00Z",
  id: FILE_ID,
  mimeType: "text/plain",
  ownerId: OWNER_ID,
};
/** Every attribute `assign` may write for the metadata above. */
const WRITTEN_KEYS = [
  PROTECTED_XATTR_KEYS.checksum,
  PROTECTED_XATTR_KEYS.checksumState,
  PROTECTED_XATTR_KEYS.createdAt,
  PROTECTED_XATTR_KEYS.id,
  PROTECTED_XATTR_KEYS.mimeType,
  PROTECTED_XATTR_KEYS.ownerId,
  PROTECTED_XATTR_KEYS.schemaVersion,
];

/** ext4's rule: everything attached to a file shares one fixed-size block. */
class OneBlockXattrBackend extends InMemoryXattrBackend {
  capacity = Number.POSITIVE_INFINITY;
  /** Refuse this key however much room there is. */
  refusedKey: string | null = null;

  override async set(path: string, key: string, value: string): Promise<void> {
    const attributes = { ...(await this.list(path)), [key]: value };
    const used = Object.entries(attributes).reduce(
      (total, [name, held]) => total + name.length + Buffer.byteLength(held),
      0,
    );
    if (key === this.refusedKey || used > this.capacity) {
      throw new XattrError(`No space left on device: ${key}`, "NO_SPACE");
    }
    await super.set(path, key, value);
  }
}

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture(options: { stash?: boolean; limitBytes?: number } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "stream-stash-")));
  roots.push(root);
  const namespace = join(root, "namespace");
  const stashDir = join(root, "streams");
  await mkdir(join(namespace, "shared"), { recursive: true });
  await mkdir(stashDir);
  const xattr = new OneBlockXattrBackend();
  const file = join(namespace, "shared", "photo.jpg");
  await writeFile(file, "bytes");
  return {
    file,
    namespace,
    stashDir,
    xattr,
    service: new NamespaceMetadataService(
      namespace,
      xattr,
      options.stash === false ? undefined : stashDir,
      options.limitBytes,
    ),
    /**
     * What each stash file holds: a stream may be kept as the file's contents
     * or as an attribute on it.
     */
    stashed: async () => {
      const held: string[][] = [];
      for (const entry of await readdir(stashDir, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name);
        const contents = await readFile(path, "utf8");
        held.push([
          ...(contents ? [contents] : []),
          ...Object.values(await xattr.list(path)),
        ]);
      }
      return held;
    },
  };
}

const SMALL = "s".repeat(300);
const LARGE = `${"l".repeat(1_500)}\n\t"quoted" = ção`;
const TAGS = "t".repeat(2_000);

/** Two streams, and a bigger attribute that is not a stream. */
async function crowded(options: { stash?: boolean } = {}) {
  const context = await fixture(options);
  const { file, xattr } = context;
  await xattr.set(file, "user.DosStream.AFP_Resource:$DATA", SMALL);
  await xattr.set(file, "user.DosStream.com.apple.lastuseddate:$DATA", LARGE);
  await xattr.set(file, "user.DOSATTRIB", TAGS);
  xattr.capacity = 4_096;
  return context;
}

describe("a file whose client streams leave no room for its identity", () => {
  it("gets its identity, and the largest stream moves out whole", async () => {
    const { file, service, stashed, xattr } = await crowded();
    const entry = await service.assign("shared/photo.jpg", {
      ...METADATA,
      checksum: CHECKSUM,
    });
    expect(entry.metadata).toMatchObject({ ...METADATA, checksum: CHECKSUM });
    expect((await service.stat("shared/photo.jpg")).metadata.id).toBe(FILE_ID);
    expect(await stashed()).toEqual([[LARGE]]);
    expect(
      await xattr.get(file, "user.DosStream.com.apple.lastuseddate:$DATA"),
    ).toBeNull();
  });

  it("keeps its other streams and attributes, even a larger one", async () => {
    const { file, service, xattr } = await crowded();
    await service.assign("shared/photo.jpg", {
      ...METADATA,
      checksum: CHECKSUM,
    });
    expect(await xattr.get(file, "user.DosStream.AFP_Resource:$DATA")).toBe(
      SMALL,
    );
    expect(await xattr.get(file, "user.DOSATTRIB")).toBe(TAGS);
  });

  it("makes room for a checksum recorded later too", async () => {
    const { file, service, stashed, xattr } = await fixture();
    await service.assign("shared/photo.jpg", METADATA);
    await xattr.set(file, "user.DosStream.late:$DATA", LARGE);
    const used = Object.entries(await xattr.list(file)).reduce(
      (total, [name, held]) => total + name.length + Buffer.byteLength(held),
      0,
    );
    xattr.capacity = used + 10;
    const entry = await service.recordChecksum("shared/photo.jpg", CHECKSUM);
    expect(entry.metadata).toMatchObject({
      checksum: CHECKSUM,
      checksumState: "verified",
      id: FILE_ID,
    });
    expect(await stashed()).toEqual([[LARGE]]);
  });

  it("gets a stash file of its own, though the stream names are the same", async () => {
    const { file, service, stashed, xattr } = await crowded();
    const second = file.replace("photo.jpg", "other.jpg");
    await writeFile(second, "bytes");
    const otherStream = "o".repeat(3_900);
    await xattr.set(
      second,
      "user.DosStream.com.apple.lastuseddate:$DATA",
      otherStream,
    );
    await service.assign("shared/photo.jpg", {
      ...METADATA,
      checksum: CHECKSUM,
    });
    await service.assign("shared/other.jpg", {
      ...METADATA,
      checksum: CHECKSUM,
      id: "50000000-0000-4000-8000-000000000007",
    });
    expect((await stashed()).sort()).toEqual([[LARGE], [otherStream]].sort());
  });

  it("is left alone when everything fits", async () => {
    const { file, service, stashed, xattr } = await crowded();
    xattr.capacity = Number.POSITIVE_INFINITY;
    await service.assign("shared/photo.jpg", METADATA);
    expect(await stashed()).toEqual([]);
    expect(
      await xattr.get(file, "user.DosStream.com.apple.lastuseddate:$DATA"),
    ).toBe(LARGE);
  });
});

describe("a file with no room and nothing to move", () => {
  it("fails without a stash directory, and keeps its streams", async () => {
    const { file, service, stashed, xattr } = await crowded({ stash: false });
    const before = await xattr.list(file);
    await expect(
      service.assign("shared/photo.jpg", { ...METADATA, checksum: CHECKSUM }),
    ).rejects.toThrow();
    expect(await service.readIdentityId("shared/photo.jpg")).toBeNull();
    expect(await stashed()).toEqual([]);
    expect(await xattr.list(file)).toMatchObject(before);
  });

  // Whichever attribute is the one that does not fit, a half-written identity
  // must not be left looking like a real one.
  for (const key of WRITTEN_KEYS) {
    it(`is left without an id when ${key} does not fit`, async () => {
      const { service, xattr } = await fixture();
      xattr.refusedKey = key;
      await expect(
        service.assign("shared/photo.jpg", { ...METADATA, checksum: CHECKSUM }),
      ).rejects.toThrow();
      expect(await service.readIdentityId("shared/photo.jpg")).toBeNull();
    });
  }

  it("keeps an id it already had when the rest cannot be added", async () => {
    const { service, xattr } = await fixture();
    await service.assign("shared/photo.jpg", METADATA);
    xattr.refusedKey = PROTECTED_XATTR_KEYS.checksum;
    await expect(
      service.assign("shared/photo.jpg", { ...METADATA, checksum: CHECKSUM }),
    ).rejects.toThrow();
    expect(await service.readIdentityId("shared/photo.jpg")).toBe(FILE_ID);
    await expect(
      service.recordChecksum("shared/photo.jpg", CHECKSUM),
    ).rejects.toThrow();
    expect(await service.readIdentityId("shared/photo.jpg")).toBe(FILE_ID);
  });
});

describe("the record of moved streams", () => {
  const STREAM = "user.DosStream.com.apple.lastuseddate:$DATA";
  /** Every stream here is under 4,096 bytes, so each counts for that much. */
  const BLOCK = 4_096;
  const GIB = 1024 ** 3;

  interface StashRecord {
    path: string;
    stream: string;
    stashed: string;
    bytes: number;
    stashedAt: string | number;
  }

  const recordsOf = async (stashDir: string): Promise<StashRecord[]> => {
    const text = await readFile(`${stashDir}.jsonl`, "utf8").catch(() => "");
    return text
      .split("\n")
      .filter((line) => line !== "")
      .map((line): StashRecord => JSON.parse(line));
  };

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  /** A file whose one stream has to move before it can have an identity. */
  async function crowd(
    context: Fixture,
    index: number,
    size = 3_900,
  ): Promise<{ relative: string; path: string; id: string; stream: string }> {
    const relative = `shared/crowded-${index}.jpg`;
    const path = join(context.namespace, relative);
    const stream = String(index).repeat(size);
    await writeFile(path, "bytes");
    context.xattr.capacity = Number.POSITIVE_INFINITY;
    await context.xattr.set(path, STREAM, stream);
    context.xattr.capacity = size + STREAM.length + 100;
    const id = `50000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    return { id, path, relative, stream };
  }

  async function assignCrowded(
    context: Fixture,
    index: number,
    service = context.service,
  ): Promise<void> {
    const { id, relative } = await crowd(context, index);
    await service.assign(relative, { ...METADATA, checksum: CHECKSUM, id });
  }

  /** The attempt's error and everything it logged. */
  async function refusedAssign(
    context: Fixture,
    index: number,
    service = context.service,
  ) {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((method) =>
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => JSON.stringify(arg)).join(" "));
      }),
    );
    const target = await crowd(context, index);
    try {
      await service.assign(target.relative, {
        ...METADATA,
        checksum: CHECKSUM,
        id: target.id,
      });
    } catch (error) {
      return { ...target, error, logged: logged.join("\n") };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    throw new Error("the assignment went through");
  }

  it("has one line per stream, saying where it came from and went", async () => {
    const context = await fixture();
    const startedAt = Date.now();
    await assignCrowded(context, 1);
    await assignCrowded(context, 2);
    const records = await recordsOf(context.stashDir);
    expect(records).toHaveLength(2);
    for (const [position, record] of records.entries()) {
      expect(record.path.endsWith(`shared/crowded-${position + 1}.jpg`)).toBe(
        true,
      );
      expect(record.stream).toContain("com.apple.lastuseddate");
      expect(record.bytes).toBe(BLOCK);
      const at = new Date(record.stashedAt).getTime();
      expect(at).toBeGreaterThanOrEqual(startedAt - 1_000);
      expect(at).toBeLessThanOrEqual(Date.now() + 1_000);
    }
    expect(
      records.map((record) => record.stashed.split("/").at(-1)).sort(),
    ).toEqual((await readdir(context.stashDir)).sort());
  });

  it("counts a larger stream in whole blocks", async () => {
    const context = await fixture();
    const { id, relative } = await crowd(context, 1, 5_000);
    await context.service.assign(relative, {
      ...METADATA,
      checksum: CHECKSUM,
      id,
    });
    expect((await recordsOf(context.stashDir))[0]?.bytes).toBe(2 * BLOCK);
  });

  it("lives beside the stash, which holds the streams and nothing else", async () => {
    const context = await fixture();
    await assignCrowded(context, 1);
    expect(await readdir(context.stashDir)).toHaveLength(1);
    expect(await context.stashed()).toEqual([["1".repeat(3_900)]]);
  });

  it("allows exactly the limit and refuses what goes beyond it", async () => {
    const context = await fixture({ limitBytes: 2 * BLOCK });
    await assignCrowded(context, 1);
    await assignCrowded(context, 2);
    const files = await readdir(context.stashDir);
    const records = await readFile(`${context.stashDir}.jsonl`, "utf8");

    const refused = await refusedAssign(context, 3);
    expect(refused.error).toMatchObject({ code: "NO_SPACE" });
    expect(refused.logged).toContain("client-stream-stash-full");
    expect(await context.xattr.get(refused.path, STREAM)).toBe(refused.stream);
    expect(await context.service.readIdentityId(refused.relative)).toBeNull();
    expect((await readdir(context.stashDir)).sort()).toEqual(files.sort());
    expect(await readFile(`${context.stashDir}.jsonl`, "utf8")).toBe(records);
  });

  it("refuses a stream that only partly fits under the limit", async () => {
    const context = await fixture({ limitBytes: 2 * BLOCK - 1 });
    await assignCrowded(context, 1);
    expect((await refusedAssign(context, 2)).error).toMatchObject({
      code: "NO_SPACE",
    });
  });

  it("counts what earlier instances moved", async () => {
    const context = await fixture({ limitBytes: 2 * BLOCK });
    await assignCrowded(context, 1);
    const restarted = () =>
      new NamespaceMetadataService(
        context.namespace,
        context.xattr,
        context.stashDir,
        2 * BLOCK,
      );
    await assignCrowded(context, 2, restarted());
    const refused = await refusedAssign(context, 3, restarted());
    expect(refused.error).toMatchObject({ code: "NO_SPACE" });
    expect(refused.logged).toContain("client-stream-stash-full");
  });

  it("holds when several files need room at once", async () => {
    const context = await fixture({ limitBytes: 2 * BLOCK });
    const targets = [];
    for (let index = 1; index <= 6; index += 1) {
      targets.push(await crowd(context, index));
    }
    const outcomes = await Promise.allSettled(
      targets.map(({ id, relative }) =>
        context.service.assign(relative, {
          ...METADATA,
          checksum: CHECKSUM,
          id,
        }),
      ),
    );
    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled"),
    ).toHaveLength(2);
    expect(await readdir(context.stashDir)).toHaveLength(2);
    expect(await recordsOf(context.stashDir)).toHaveLength(2);
  });

  it("stops at 1 GiB when no limit is given", async () => {
    const context = await fixture();
    await assignCrowded(context, 1);
    const index = `${context.stashDir}.jsonl`;
    const [record] = await recordsOf(context.stashDir);
    await writeFile(
      index,
      `${JSON.stringify({ ...record, bytes: GIB - BLOCK })}\n`,
    );
    const restarted = () =>
      new NamespaceMetadataService(
        context.namespace,
        context.xattr,
        context.stashDir,
      );
    await assignCrowded(context, 2, restarted());
    expect((await refusedAssign(context, 3, restarted())).error).toMatchObject({
      code: "NO_SPACE",
    });
  });
});
