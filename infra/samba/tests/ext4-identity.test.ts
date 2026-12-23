import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { NamespaceMetadataService } from "../../../packages/cloud-core/src/storage/metadata-service";
import { AttrCommandXattrBackend } from "../../../packages/cloud-core/src/storage/xattr";

/**
 * Identity against a client's streams on a real ext4, where every attribute of
 * a file shares one 4 KiB block. Needs root; setup.sh mounts the filesystem.
 */
const EXT4 = "/mnt/ext4";
const available = existsSync(join(EXT4, ".smb-tests"));
const describeExt4 = available ? describe : describe.skip;

const root = join(EXT4, "identity");
const namespace = join(root, "namespace");
const stashDir = join(root, "streams");
const file = join(namespace, "photo.jpg");
const METADATA = {
  createdAt: "2026-07-02T10:00:00Z",
  id: "50000000-0000-4000-8000-000000000006",
  mimeType: "image/jpeg",
  ownerId: "30000000-0000-4000-8000-000000000003",
};
const LARGEST = "user.DosStream.com.apple.ResourceFork=1:$DATA";
const SMALLER = "user.DosStream.AFP_AfpInfo:$DATA";
const largest = Buffer.from(
  Uint8Array.from({ length: 3_300 }, (_, index) => (index * 7) % 256),
);
const smaller = Buffer.from(
  Uint8Array.from({ length: 600 }, (_, index) => 255 - (index % 256)),
);

function python(script: string, ...args: string[]): string {
  const run = Bun.spawnSync([
    "python3",
    "-c",
    `import os,sys\n${script}`,
    ...args,
  ]);
  if (!run.success) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
}

const store = (name: string, value: Buffer) =>
  python(
    "os.setxattr(sys.argv[1], sys.argv[2], bytes.fromhex(sys.argv[3]))",
    file,
    name,
    value.toString("hex"),
  );

/** Hex of every value attached to `path`, by name. */
const attributes = (path: string) =>
  Object.fromEntries(
    python(
      "for n in os.listxattr(sys.argv[1]): print(n + ' ' + os.getxattr(sys.argv[1], n).hex())",
      path,
    )
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split(" ")),
  );

beforeEach(async () => {
  if (!available) return;
  await rm(root, { recursive: true, force: true });
  await mkdir(namespace, { recursive: true });
  await mkdir(stashDir);
  await writeFile(file, "bytes");
  store(LARGEST, largest);
  store(SMALLER, smaller);
});

afterEach(async () => {
  if (available) await rm(root, { recursive: true, force: true });
});

describeExt4("a photo a client filled with streams, on ext4", () => {
  it("gets its identity, and its largest stream is kept byte for byte", async () => {
    const service = new NamespaceMetadataService(
      namespace,
      new AttrCommandXattrBackend(),
      stashDir,
    );
    await service.assign("photo.jpg", {
      ...METADATA,
      checksum: "a".repeat(64),
    });
    expect((await service.stat("photo.jpg")).metadata).toMatchObject(METADATA);

    const held = attributes(file);
    expect(held[SMALLER]).toBe(smaller.toString("hex"));
    expect(held[LARGEST]).toBeUndefined();

    const stashed = await readdir(stashDir);
    expect(stashed).toHaveLength(1);
    const kept = join(stashDir, stashed[0] ?? "");
    expect([
      (await readFile(kept)).toString("hex"),
      ...Object.values(attributes(kept)),
    ]).toContain(largest.toString("hex"));
  });

  it("is refused, and left without an id, when there is nowhere to move it", async () => {
    const service = new NamespaceMetadataService(
      namespace,
      new AttrCommandXattrBackend(),
    );
    await expect(
      service.assign("photo.jpg", { ...METADATA, checksum: "a".repeat(64) }),
    ).rejects.toThrow();
    expect(await service.readIdentityId("photo.jpg")).toBeNull();
    const held = attributes(file);
    expect(held[LARGEST]).toBe(largest.toString("hex"));
    expect(held[SMALLER]).toBe(smaller.toString("hex"));
  });
});
