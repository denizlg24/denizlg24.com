/**
 * The host side of coherence.py, run inside the harness container as root: the
 * production mover, open-file guard and audit parsers against the live smbd.
 *
 * Usage: bun host.ts move|move-raced|busy <namespace-relative path> [ssd|hdd]
 */
import { utimes } from "node:fs/promises";

import { BranchTieringAgent } from "../../../packages/cloud-core/src/storage/branch-tiering-agent";
import { openFileGuard } from "../../../packages/cloud-core/src/storage/file-lease";
import { computeChecksum } from "../../../packages/cloud-core/src/storage/fs";
import { PROTECTED_XATTR_KEYS } from "../../../packages/cloud-core/src/storage/metadata";
import { AttrCommandXattrBackend } from "../../../packages/cloud-core/src/storage/xattr";

const [command, relativePath = "", tier = "hdd"] = process.argv.slice(2);
const roots = { hdd: "/branches/hdd", ssd: "/branches/ssd" };
const xattr = new AttrCommandXattrBackend();
const agent = new BranchTieringAgent(roots, xattr);

if (command === "busy") {
  const merged = await openFileGuard.openForWrite(
    `/srv/deniz-cloud/storage/${relativePath}`,
  );
  console.log(
    JSON.stringify({
      branches: await agent.openForWrite(relativePath),
      merged,
    }),
  );
} else {
  const toTier = tier === "ssd" ? "ssd" : "hdd";
  const source = `${roots[toTier === "ssd" ? "hdd" : "ssd"]}/${relativePath}`;
  const id = "30000000-0000-4000-8000-000000000003";
  await xattr.set(source, PROTECTED_XATTR_KEYS.id, id).catch(() => {});
  const checksum = await computeChecksum(source);
  // `move-raced` rewrites the mtime after the checksum the mover plans with,
  // standing in for a write that lands mid-copy.
  const racing =
    command === "move-raced"
      ? new BranchTieringAgent(roots, xattr, {
          openForWrite: (path) => openFileGuard.openForWrite(path),
          async claim(path) {
            await utimes(path, new Date(), new Date(Date.now() + 5_000));
            return openFileGuard.claim(path);
          },
        })
      : agent;
  console.log(
    JSON.stringify(
      await racing.move({
        expectedChecksum: checksum,
        expectedId: id,
        relativePath,
        toTier,
      }),
    ),
  );
}
