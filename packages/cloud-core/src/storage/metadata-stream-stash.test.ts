import { afterEach, describe, expect, it } from "bun:test";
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

async function fixture(options: { stash?: boolean } = {}) {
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
    stashDir,
    xattr,
    service: new NamespaceMetadataService(
      namespace,
      xattr,
      options.stash === false ? undefined : stashDir,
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
