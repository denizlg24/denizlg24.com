import { chmod, chown, lstat, readFile, unlink } from "node:fs/promises";

import {
  AttrCommandXattrBackend,
  BranchTieringAgent,
  handleMetadataRequest,
  isSupportedProtocolVersion,
  NamespaceMetadataService,
  openFileGuard,
  openForWriteBelow,
  readBranchMarkers,
  resolveNamespacePath,
  type SmbHostAgent,
  tokenMatches,
} from "@repo/cloud-core";

import { SmbAuditTail } from "./audit-tail";
import { configFromEnv } from "./config";
import { createSmbAgent, smbScriptPath } from "./smb-agent";
import { readSmbSessions } from "./smb-sessions";
import { watchStream } from "./watch-stream";
import { WatchBroadcaster } from "./watcher";

const config = configFromEnv();

/**
 * Refuses to serve unless the merged namespace is actually mounted.
 *
 * An unmounted branch presents as an empty directory, and a metadata service
 * answering NOT_FOUND for every entry is indistinguishable from mass deletion
 * to anything downstream. Checked at startup and again on every request, since
 * the watchdog can withdraw the mount underneath a running process.
 */
async function namespaceIsMounted(): Promise<boolean> {
  try {
    const stats = await lstat(config.witnessPath);
    if (!stats.isFile() || stats.isSymbolicLink()) return false;
    const value = await readFile(config.witnessPath, "utf8");
    return value.trimEnd() === config.witnessValue;
  } catch {
    return false;
  }
}

if (!(await namespaceIsMounted())) {
  console.error(
    `Namespace witness is absent or wrong at ${config.witnessPath}; refusing to start`,
  );
  process.exit(1);
}

const xattr = new AttrCommandXattrBackend();
// Beside the SMB account export, so the DR config capture carries it.
const service = new NamespaceMetadataService(
  config.namespaceRoot,
  xattr,
  "/var/lib/deniz-cloud/smb-host/streams",
);

// The only process on the box that may open a branch path. Absent until the
// host declares its branch roles, which is what keeps a not-yet-migrated
// deployment from answering tiering requests against a layout it does not have.
const tiering = config.branchRoots
  ? new BranchTieringAgent(config.branchRoots, xattr)
  : undefined;

// Started before the server so a write that arrives with the first request is
// already attributable. Best-effort by construction: see SmbAuditTail.
const auditTail = new SmbAuditTail({ namespaceRoot: config.namespaceRoot });
auditTail.start();

const smb: SmbHostAgent = {
  ...createSmbAgent(smbScriptPath()),
  async openForWrite(relativePath) {
    const { absolutePath } = await resolveNamespacePath(
      config.namespaceRoot,
      relativePath,
    );
    return openForWriteBelow(openFileGuard, absolutePath);
  },
  sessions: () => readSmbSessions({ auditTail }),
  writerOf: (relativePath) => auditTail.writerOf(relativePath),
};

// The health sentinel's probe target: `<name>-health.sock` beside the main one.
const healthSocketPath = config.socketPath.replace(/\.sock$/, "-health.sock");

// A stale socket from an unclean stop would make bind fail; only remove one
// that is actually a socket, never a regular file someone put there.
async function removeStaleSocket(path: string): Promise<void> {
  try {
    const stats = await lstat(path);
    if (stats.isSocket()) await unlink(path);
  } catch {
    // Nothing to clean up.
  }
}
await removeStaleSocket(config.socketPath);
await removeStaleSocket(healthSocketPath);

function deny(code: string, message: string, status: number): Response {
  return Response.json({ code, message, ok: false }, { status });
}

const watcher = new WatchBroadcaster({
  debounceMs: config.watchQuietMs,
  flushMs: config.watchQuietMs,
  maxPending: config.watchMaxPending,
  namespaceRoot: config.namespaceRoot,
});

async function healthResponse(): Promise<Response> {
  return (await namespaceIsMounted())
    ? Response.json({ status: "ok" })
    : deny("UNAVAILABLE", "Namespace is not mounted", 503);
}

const server = Bun.serve({
  async fetch(request, server) {
    // A folder check or a tier move can outlast the default idle timeout.
    server.timeout(request, 0);
    if (new URL(request.url).pathname === "/healthz") {
      return healthResponse();
    }
    if (request.method !== "POST") {
      return deny("BAD_REQUEST", "Only POST is supported", 405);
    }
    if (!tokenMatches(config.token, request.headers.get("x-metadata-token"))) {
      return deny("BAD_REQUEST", "Bad token", 403);
    }
    if (new URL(request.url).pathname === "/v1/watch") {
      if (
        !isSupportedProtocolVersion(request.headers.get("x-metadata-version"))
      ) {
        return deny("BAD_REQUEST", "Unsupported protocol version", 400);
      }
      if (!(await namespaceIsMounted())) {
        return deny("UNAVAILABLE", "Namespace is not mounted", 503);
      }
      return watchStream(request, (send) => watcher.subscribe(send));
    }
    if (
      !isSupportedProtocolVersion(request.headers.get("x-metadata-version"))
    ) {
      return deny("BAD_REQUEST", "Unsupported protocol version", 400);
    }
    if (!(await namespaceIsMounted())) {
      return deny("UNAVAILABLE", "Namespace is not mounted", 503);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return deny("BAD_REQUEST", "Body is not JSON", 400);
    }
    const response = await handleMetadataRequest(
      service,
      body,
      () => readBranchMarkers(config.branchPaths),
      tiering,
      smb,
    );
    return Response.json(response, { status: response.ok ? 200 : 409 });
  },
  unix: config.socketPath,
});

// Root-owned, group-owned by the storage gid, mode 0660.
//
// The group must be the *numeric* storage gid rather than a dedicated host
// group: the API reaches this socket from inside a container whose user is
// uid/gid 1000, and container group membership is resolved against the
// container's own /etc/group. A host-only group name means the socket is
// simply unreadable there, and every download fails closed with 503 while the
// service looks healthy.
await chown(config.socketPath, 0, config.socketGid);
await chmod(config.socketPath, 0o660);

// The main socket's group is the storage gid, which can read every family
// file, so the sentinel is not put in it. This one answers `GET /healthz`
// and nothing else, carries no data and no token, and is world-connectable.
const healthServer = Bun.serve({
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/healthz") {
      return healthResponse();
    }
    return deny("BAD_REQUEST", "Not found", 404);
  },
  unix: healthSocketPath,
});
await chmod(healthSocketPath, 0o666);

console.info(
  JSON.stringify({
    event: "listening",
    namespaceRoot: config.namespaceRoot,
    socket: config.socketPath,
    healthSocket: healthSocketPath,
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    auditTail.stop();
    watcher.stop();
    server.stop();
    healthServer.stop();
    void unlink(config.socketPath).catch(() => {});
    void unlink(healthSocketPath).catch(() => {});
    process.exit(0);
  });
}
