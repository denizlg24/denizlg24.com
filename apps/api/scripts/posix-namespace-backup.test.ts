import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const backup = resolve(
  import.meta.dir,
  "../../../infra/scripts/posix-namespace-backup.sh",
);
const verify = resolve(
  import.meta.dir,
  "../../../infra/scripts/posix-namespace-restore-verify.sh",
);

describe("namespace backup and restore verification", () => {
  it("both scripts have valid shell syntax", () => {
    expect(Bun.spawnSync(["bash", "-n", backup]).exitCode).toBe(0);
    expect(Bun.spawnSync(["bash", "-n", verify]).exitCode).toBe(0);
  });

  it("backs up both branches rather than the merged view", () => {
    // A merged-view backup hides which branch holds a path, so a restore from
    // it cannot reproduce tier placement or diagnose a branch duplicate.
    const source = Bun.file(backup);
    expect(source).toBeDefined();
    const text = Bun.spawnSync(["cat", backup]).stdout.toString();
    expect(text).toContain("--xattrs-include='security.*'");
    expect(text).toContain("--acls");
    expect(text).toContain("--sparse");
    expect(text).toContain("mergedViewOnly:false");
  });

  it("refuses to back up a branch with no filesystem marker", () => {
    const result = Bun.spawnSync({
      cmd: ["bash", backup],
      env: {
        ...process.env,
        POSIX_BACKUP_HDD_BRANCH: "/nonexistent-hdd",
        POSIX_BACKUP_SSD_BRANCH: "/tmp",
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(result.exitCode).not.toBe(0);
    // Backing up an unmounted branch archives an empty directory, and that
    // restores as mass deletion. On the Pi this stops at the marker check; on
    // a dev machine it stops earlier at the missing GNU tooling.
    expect(result.stderr.toString()).toMatch(
      /marker is missing|is missing or unsafe|Required command is missing/,
    );
  });

  it("requires an absolute backup directory to verify", () => {
    const result = Bun.spawnSync({
      cmd: ["bash", verify, "--backup", "relative/path"],
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(result.exitCode).not.toBe(0);
  });
});

function reports(tool: string, name: string): boolean {
  if (!Bun.which(tool)) return false;
  const result = Bun.spawnSync([tool, "--version"]);
  return result.stdout.toString().includes(name);
}

const GNU_TOOLING =
  ["getfacl", "getfattr", "jq"].every((tool) => Bun.which(tool)) &&
  reports("tar", "GNU tar") &&
  reports("find", "GNU findutils");

const BRANCH_MARKER = ".denizcloud-branch.json";

describe.skipIf(!GNU_TOOLING)("namespace backup dry run", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { recursive: true })),
    );
  });

  /** Paths ending in a slash become empty directories, the others files. */
  async function fixture(
    tree: { ssd?: string[]; hdd?: string[]; store?: string[] },
    parent = "",
    storeName = "store",
  ) {
    const root = await mkdtemp(join(tmpdir(), "posix-namespace-backup-"));
    roots.push(root);
    const paths = {
      ssd: join(root, parent, "ssd"),
      hdd: join(root, parent, "hdd"),
      store: join(root, parent, storeName),
      destination: join(root, parent, "destination"),
    };
    const fill = async (base: string, entries: string[]) => {
      await mkdir(base, { recursive: true });
      for (const entry of entries) {
        const path = join(base, entry);
        if (entry.endsWith("/")) {
          await mkdir(path, { recursive: true });
        } else {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, "{}");
        }
      }
    };
    await fill(paths.ssd, [BRANCH_MARKER, ...(tree.ssd ?? [])]);
    await fill(paths.hdd, [BRANCH_MARKER, ...(tree.hdd ?? [])]);
    await fill(paths.store, tree.store ?? []);
    await fill(paths.destination, []);
    return { root, ...paths };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  function dryRun(data: Fixture): {
    entries: Record<"ssd" | "hdd" | "objectStore", number>;
  } {
    const result = Bun.spawnSync({
      cmd: ["bash", backup, "--dry-run"],
      env: {
        ...process.env,
        POSIX_BACKUP_SSD_BRANCH: data.ssd,
        POSIX_BACKUP_HDD_BRANCH: data.hdd,
        POSIX_BACKUP_OBJECT_STORE: data.store,
        POSIX_BACKUP_DESTINATION: data.destination,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect({
      exitCode: result.exitCode,
      stderr: result.stderr.toString(),
    }).toEqual({ exitCode: 0, stderr: expect.any(String) });
    return JSON.parse(result.stdout.toString());
  }

  // A branch holding nothing else is its root and its marker: 2 entries.

  it("counts files and directories, the roots included", async () => {
    const data = await fixture({
      // root, marker, users/, users/a.txt, users/empty/
      ssd: ["users/a.txt", "users/empty/"],
      // root, marker, b.txt
      hdd: ["b.txt"],
      // root, photos/, photos/bucket.json
      store: ["photos/bucket.json"],
    });
    expect(dryRun(data)).toMatchObject({
      entries: { ssd: 5, hdd: 3, objectStore: 3 },
    });
  });

  it("counts an empty object store as its root", async () => {
    expect(dryRun(await fixture({}))).toMatchObject({
      entries: { ssd: 2, hdd: 2, objectStore: 1 },
    });
  });

  it("leaves out the health bucket's objects and metadata", async () => {
    const data = await fixture({
      store: [
        "platform-health/bucket.json",
        "platform-health/objects/ab/cd/blob",
        "platform-health/objects/top",
        "platform-health/metadata/ab/blob.json",
        "platform-health/metadata/top.json",
      ],
    });
    // root, platform-health/, bucket.json
    expect(dryRun(data)).toMatchObject({ entries: { objectStore: 3 } });
  });

  it("leaves them out when they are empty", async () => {
    const data = await fixture({
      store: [
        "platform-health/bucket.json",
        "platform-health/objects/",
        "platform-health/metadata/",
      ],
    });
    expect(dryRun(data)).toMatchObject({ entries: { objectStore: 3 } });
  });

  it("counts everything else in the health bucket", async () => {
    const data = await fixture({
      store: [
        "platform-health/bucket.json",
        "platform-health/objects/blob",
        "platform-health/objects-old/blob",
        "platform-health/metadata.json",
        "platform-health/uploads/objects/part",
      ],
    });
    // root, platform-health/, bucket.json, objects-old/, its blob,
    // metadata.json, uploads/, uploads/objects/, its part
    expect(dryRun(data)).toMatchObject({ entries: { objectStore: 9 } });
  });

  it("counts every other bucket in full", async () => {
    const data = await fixture({
      store: [
        "photos/bucket.json",
        "photos/objects/blob",
        "photos/metadata/blob.json",
        "platform-health-old/objects/blob",
        "my-platform-health/metadata/blob.json",
        "nested/platform-health/objects/blob",
      ],
    });
    // root 1, photos 6, platform-health-old 3, my-platform-health 3, nested 4
    expect(dryRun(data)).toMatchObject({ entries: { objectStore: 17 } });
  });

  it("counts a health folder inside a namespace branch", async () => {
    const data = await fixture({
      ssd: ["platform-health/objects/a", "platform-health/metadata/a.json"],
      hdd: ["users/platform-health/objects/a"],
    });
    // ssd: 2, platform-health/, objects/, a, metadata/, a.json
    // hdd: 2, users/, platform-health/, objects/, a
    expect(dryRun(data)).toMatchObject({
      entries: { ssd: 7, hdd: 6, objectStore: 1 },
    });
  });

  it("goes by the place in the store, not by the store's own path", async () => {
    const data = await fixture(
      {
        ssd: ["a"],
        hdd: ["b"],
        store: ["photos/objects/blob", "platform-health/objects/blob"],
      },
      "platform-health/objects",
    );
    // store: root, photos/, objects/, blob, platform-health/
    expect(dryRun(data)).toMatchObject({
      entries: { ssd: 3, hdd: 3, objectStore: 5 },
    });
  });

  it.each(["store[1]", "store*", "store?", "store\\1", "[a-z]*\\?"])(
    "takes a store named %s literally",
    async (name) => {
      const data = await fixture(
        {
          store: [
            "platform-health/bucket.json",
            "platform-health/objects/blob",
            "platform-health/metadata/blob.json",
            "photos/objects/blob",
            "nested/platform-health/objects/blob",
          ],
        },
        "",
        name,
      );
      // root 1, platform-health/ and bucket.json 2, photos 3, nested 4
      expect(dryRun(data)).toMatchObject({
        entries: { ssd: 2, hdd: 2, objectStore: 10 },
      });
    },
  );

  it("leaves out synthetic recovery directories everywhere", async () => {
    const data = await fixture({
      ssd: [".dr-synthetic/a/b", "users/.dr-synthetic/c", "users/kept"],
      hdd: [".dr-synthetic/", "kept"],
      store: [
        ".dr-synthetic/a",
        "photos/.dr-synthetic/a",
        "photos/objects/.dr-synthetic/a",
        "photos/objects/kept",
      ],
    });
    // ssd: 2, users/, kept; hdd: 2, kept; store: root, photos/, objects/, kept
    expect(dryRun(data)).toMatchObject({
      entries: { ssd: 4, hdd: 3, objectStore: 4 },
    });
  });

  it("writes nothing", async () => {
    const data = await fixture({
      ssd: ["users/a.txt"],
      hdd: ["b.txt"],
      store: ["platform-health/bucket.json", "platform-health/objects/blob"],
    });
    const before = (await readdir(data.root, { recursive: true })).sort();
    dryRun(data);
    const after = (await readdir(data.root, { recursive: true })).sort();
    expect(after).toEqual(before);
    expect(await readdir(data.destination)).toEqual([]);
  });
});
