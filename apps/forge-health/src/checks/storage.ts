import { readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";

import { type FetchLike, type Probe, runProbe } from "../probes";

export const STORAGE_TIMEOUT_MS = 3_000;
export const STORAGE_BUDGET_MS = 1_000;

export interface MountSpec {
  path: string;
  /** Required filesystem type, e.g. `mergerfs`; null accepts any. */
  fstype: string | null;
}

export interface MountEntry {
  mountpoint: string;
  fstype: string;
}

export interface MountFs {
  deviceOf(path: string): Promise<number>;
  readMounts(): Promise<string>;
}

export const nodeMountFs: MountFs = {
  deviceOf: async (path) => (await stat(path)).dev,
  readMounts: () => readFile("/proc/mounts", "utf8"),
};

/** `/proc/mounts` escapes spaces and tabs in paths as octal. */
function unescapeMountField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

export function parseProcMounts(contents: string): MountEntry[] {
  return contents.split("\n").flatMap((line) => {
    const [, mountpoint, fstype] = line.split(" ");
    return mountpoint && fstype
      ? [{ mountpoint: unescapeMountField(mountpoint), fstype }]
      : [];
  });
}

function fstypeMatches(actual: string, wanted: string): boolean {
  return actual === wanted || actual === `fuse.${wanted}`;
}

const pendingByFs = new WeakMap<MountFs, Map<string, Promise<number>>>();

/**
 * A stat on a hung mount blocks a libuv worker thread until the kernel lets go,
 * so a new one per sample would drain the pool. While one is outstanding for a
 * path, callers share it and time out on `runProbe`'s clock instead.
 */
function singleFlight(fs: MountFs): MountFs["deviceOf"] {
  let pending = pendingByFs.get(fs);
  if (!pending) {
    pending = new Map();
    pendingByFs.set(fs, pending);
  }
  const inFlight = pending;
  return (path) => {
    const outstanding = inFlight.get(path);
    if (outstanding) return outstanding;
    const started = fs.deviceOf(path).finally(() => inFlight.delete(path));
    inFlight.set(path, started);
    return started;
  };
}

/**
 * An unmounted mount target is an ordinary empty directory that answers every
 * read, so existence proves nothing: the path must sit on a different device
 * than its parent, and a required fstype must be what `/proc/mounts` lists.
 */
export function mountPresenceProbe(
  spec: MountSpec,
  fs: MountFs = nodeMountFs,
): Probe {
  const deviceOf = singleFlight(fs);
  return () =>
    runProbe(STORAGE_TIMEOUT_MS, async () => {
      const [device, parentDevice] = await Promise.all([
        deviceOf(spec.path),
        deviceOf(dirname(spec.path)),
      ]);
      if (device === parentDevice) {
        return {
          kind: "hard",
          message: `${spec.path} is not a mountpoint`,
        };
      }
      if (spec.fstype !== null) {
        const wanted = spec.fstype;
        const entry = parseProcMounts(await fs.readMounts()).find(
          (candidate) => candidate.mountpoint === spec.path,
        );
        if (!entry || !fstypeMatches(entry.fstype, wanted)) {
          return {
            kind: "hard",
            message: `${spec.path} is not mounted as ${wanted}${entry ? ` (found ${entry.fstype})` : ""}`,
          };
        }
      }
      return { kind: "ok" };
    });
}

/** The metadata service answers `/healthz` on its unix socket, 503 when the namespace is not mounted. */
export function metadataServiceProbe(
  socketPath: string,
  fetchImplementation: FetchLike = fetch,
): Probe {
  return () =>
    runProbe(STORAGE_TIMEOUT_MS, async (signal) => {
      const response = await fetchImplementation("http://localhost/healthz", {
        unix: socketPath,
        signal,
      });
      return response.ok
        ? { kind: "ok" }
        : {
            kind: "hard",
            message: `storage-metadata /healthz answered ${response.status}`,
          };
    });
}
