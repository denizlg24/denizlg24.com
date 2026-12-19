import { describe, expect, it } from "bun:test";

import {
  type MountFs,
  mountPresenceProbe,
  parseProcMounts,
  STORAGE_TIMEOUT_MS,
} from "./storage";

const PROC_MOUNTS = [
  "sysfs /sys sysfs rw,nosuid,nodev,noexec,relatime 0 0",
  "/dev/nvme0n1p2 / ext4 rw,relatime 0 0",
  "/dev/nvme0n1p3 /mnt/ssd ext4 rw,noatime 0 0",
  "mergerfs /mnt/hdd fuse.mergerfs rw,relatime,user_id=0,group_id=0 0 0",
  "",
].join("\n");

function fakeFs(options: {
  devices: Record<string, number>;
  mounts?: string;
}): { fs: MountFs; reads: () => number } {
  let reads = 0;
  return {
    reads: () => reads,
    fs: {
      deviceOf: async (path) => {
        const device = options.devices[path];
        if (device === undefined) {
          throw Object.assign(
            new Error(`ENOENT: no such file, stat '${path}'`),
            {
              code: "ENOENT",
            },
          );
        }
        return device;
      },
      readMounts: async () => {
        reads += 1;
        return options.mounts ?? PROC_MOUNTS;
      },
    },
  };
}

describe("parseProcMounts", () => {
  it("reads the mountpoint and fstype of every line", () => {
    expect(parseProcMounts(PROC_MOUNTS)).toEqual([
      { mountpoint: "/sys", fstype: "sysfs" },
      { mountpoint: "/", fstype: "ext4" },
      { mountpoint: "/mnt/ssd", fstype: "ext4" },
      { mountpoint: "/mnt/hdd", fstype: "fuse.mergerfs" },
    ]);
  });

  it("returns nothing for empty text", () => {
    expect(parseProcMounts("")).toEqual([]);
  });

  it("decodes octal-escaped spaces in a mountpoint", () => {
    expect(
      parseProcMounts("/dev/sdb1 /mnt/backup\\040drive ext4 rw 0 0\n"),
    ).toEqual([{ mountpoint: "/mnt/backup drive", fstype: "ext4" }]);
  });
});

describe("mountPresenceProbe", () => {
  it("passes a real mountpoint whose device differs from its parent's", async () => {
    const { fs } = fakeFs({ devices: { "/mnt/ssd": 66307, "/mnt": 66306 } });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/ssd", fstype: null },
      fs,
    )();
    expect(outcome.kind).toBe("ok");
  });

  it("fails hard on an empty directory on the parent's filesystem", async () => {
    const { fs } = fakeFs({ devices: { "/mnt/ssd": 66306, "/mnt": 66306 } });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/ssd", fstype: null },
      fs,
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard when the path is missing", async () => {
    const { fs } = fakeFs({ devices: { "/mnt": 66306 } });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/ssd", fstype: null },
      fs,
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("passes a named fstype listed as fuse.mergerfs", async () => {
    const { fs } = fakeFs({ devices: { "/mnt/hdd": 52, "/mnt": 66306 } });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/hdd", fstype: "mergerfs" },
      fs,
    )();
    expect(outcome.kind).toBe("ok");
  });

  it("passes a named fstype listed exactly as mergerfs", async () => {
    const { fs } = fakeFs({
      devices: { "/mnt/hdd": 52, "/mnt": 66306 },
      mounts: "mergerfs /mnt/hdd mergerfs rw 0 0\n",
    });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/hdd", fstype: "mergerfs" },
      fs,
    )();
    expect(outcome.kind).toBe("ok");
  });

  it("fails hard when the path is mounted with another fstype", async () => {
    const { fs } = fakeFs({
      devices: { "/mnt/hdd": 2065, "/mnt": 66306 },
      mounts: "/dev/sdb1 /mnt/hdd ext4 rw 0 0\n",
    });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/hdd", fstype: "mergerfs" },
      fs,
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard when the named fstype is mounted only at another path", async () => {
    const { fs } = fakeFs({
      devices: { "/mnt/hdd": 2065, "/mnt": 66306 },
      mounts: [
        "/dev/sdb1 /mnt/hdd ext4 rw 0 0",
        "mergerfs /mnt/pool fuse.mergerfs rw 0 0",
      ].join("\n"),
    });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/hdd", fstype: "mergerfs" },
      fs,
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard when a named fstype's path is absent from /proc/mounts", async () => {
    const { fs } = fakeFs({
      devices: { "/mnt/hdd": 2065, "/mnt": 66306 },
      mounts: "/dev/nvme0n1p2 / ext4 rw 0 0\n",
    });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/hdd", fstype: "mergerfs" },
      fs,
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard on a named fstype over a plain directory even when /proc/mounts lists it", async () => {
    const { fs } = fakeFs({ devices: { "/mnt/hdd": 66306, "/mnt": 66306 } });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/hdd", fstype: "mergerfs" },
      fs,
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("names the path in its failure message", async () => {
    const { fs } = fakeFs({ devices: { "/mnt/ssd": 66306, "/mnt": 66306 } });
    const outcome = await mountPresenceProbe(
      { path: "/mnt/ssd", fstype: null },
      fs,
    )();
    expect(outcome.kind === "hard" ? outcome.message : "").toContain(
      "/mnt/ssd",
    );
  });
});

describe("mountPresenceProbe on a hung mount", () => {
  it(
    "keeps at most one stat in flight per mount path and reads a pending one as a timeout",
    async () => {
      const calls: string[] = [];
      const fs: MountFs = {
        deviceOf: (path) => {
          calls.push(path);
          if (path === "/mnt/hung") return new Promise<number>(() => {});
          return Promise.resolve(66306);
        },
        readMounts: async () => PROC_MOUNTS,
      };
      const probe = mountPresenceProbe({ path: "/mnt/hung", fstype: null }, fs);
      const first = await probe();
      const second = await probe();
      expect(first.kind).toBe("timeout");
      expect(second.kind).toBe("timeout");
      expect(calls.filter((path) => path === "/mnt/hung").length).toBe(1);
    },
    STORAGE_TIMEOUT_MS * 2 + 5_000,
  );
});
