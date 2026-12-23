import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NamespaceMetadataClient } from "./metadata-client";
import { handleMetadataRequest, type SmbHostAgent } from "./metadata-handler";
import {
  MetadataClientError,
  type SmbSessionsPayload,
} from "./metadata-protocol";
import { NamespaceMetadataService } from "./metadata-service";
import { InMemoryXattrBackend } from "./xattr";

const ACCOUNT_ID = "30000000-0000-4000-8000-000000000003";
const PRINCIPAL = "dc-macbook-0123abcd";
const SECRET = "s3cret-value-that-must-stay-put-0123";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const SESSIONS: SmbSessionsPayload = {
  connections: [
    {
      at: Date.UTC(2026, 11, 20, 12),
      from: "100.64.0.5",
      principal: PRINCIPAL,
      share: "Personal",
    },
  ],
  open: [{ from: "100.64.0.5", principal: PRINCIPAL }],
};

function recordingAgent(overrides: Partial<SmbHostAgent> = {}): {
  agent: SmbHostAgent;
  calls: unknown[][];
} {
  const calls: unknown[][] = [];
  return {
    calls,
    agent: {
      provision: async (input) => {
        calls.push(["provision", input]);
      },
      revoke: async (principal) => {
        calls.push(["revoke", principal]);
      },
      principals: async () => [PRINCIPAL, "dc-phone-89abcdef"],
      sessions: async () => SESSIONS,
      writerOf: (relativePath) => {
        calls.push(["writerOf", relativePath]);
        return relativePath === "shared/report.pdf"
          ? { at: 1_766_000_000_000, principal: PRINCIPAL }
          : null;
      },
      openForWrite: async (relativePath) => {
        calls.push(["openForWrite", relativePath]);
        return relativePath === "shared/open.txt";
      },
      ...overrides,
    },
  };
}

async function hostService() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "smb-rpc-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    service: new NamespaceMetadataService(root, new InMemoryXattrBackend()),
  };
}

/** Client and handler joined by a real socket, so neither side is assumed. */
async function connect(agent?: SmbHostAgent) {
  const { root, service } = await hostService();
  const socketPath = join(root, "metadata.sock");
  const server = Bun.serve({
    unix: socketPath,
    async fetch(request) {
      const response = await handleMetadataRequest(
        service,
        await request.json(),
        undefined,
        undefined,
        agent,
      );
      return Response.json(response, { status: response.ok ? 200 : 409 });
    },
  });
  cleanups.push(() => server.stop(true));
  return new NamespaceMetadataClient({ socketPath, token: "unused-token" });
}

async function failure(attempt: Promise<unknown>): Promise<Error> {
  try {
    await attempt;
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("expected a rejection");
}

describe("SMB operations over the metadata socket", () => {
  it("provisions exactly the account it was asked for", async () => {
    const { agent, calls } = recordingAgent();
    const client = await connect(agent);
    const input = {
      accountId: ACCOUNT_ID,
      principal: PRINCIPAL,
      secret: SECRET,
    };
    await client.provisionSmb(input);
    expect(calls).toEqual([["provision", input]]);
  });

  it("revokes by principal", async () => {
    const { agent, calls } = recordingAgent();
    await (await connect(agent)).revokeSmb(PRINCIPAL);
    expect(calls).toEqual([["revoke", PRINCIPAL]]);
  });

  it("lists the principals Samba accepts", async () => {
    const client = await connect(recordingAgent().agent);
    expect(await client.smbPrincipals()).toEqual([
      PRINCIPAL,
      "dc-phone-89abcdef",
    ]);
  });

  it("carries sessions across unchanged", async () => {
    const client = await connect(recordingAgent().agent);
    expect(await client.smbSessions()).toEqual(SESSIONS);
  });

  it("says who wrote a path, and null when nobody is on record", async () => {
    const client = await connect(recordingAgent().agent);
    expect(await client.auditWriter("shared/report.pdf")).toEqual({
      at: 1_766_000_000_000,
      principal: PRINCIPAL,
    });
    expect(await client.auditWriter("shared/other.pdf")).toBeNull();
  });

  it("says whether a file is open for writing", async () => {
    const client = await connect(recordingAgent().agent);
    expect(await client.openForWrite("shared/open.txt")).toBe(true);
    expect(await client.openForWrite("shared/closed.txt")).toBe(false);
  });
});

describe("SMB operations that fail", () => {
  it("rejects every operation on a host without SMB", async () => {
    const client = await connect();
    for (const attempt of [
      client.provisionSmb({
        accountId: ACCOUNT_ID,
        principal: PRINCIPAL,
        secret: SECRET,
      }),
      client.revokeSmb(PRINCIPAL),
      client.smbPrincipals(),
      client.smbSessions(),
      client.openForWrite("shared/open.txt"),
    ]) {
      expect(await failure(attempt)).toBeInstanceOf(MetadataClientError);
    }
  });

  it("passes on neither the secret nor the host's own words", async () => {
    const detail = `/usr/local/libexec/smb.sh: bad password ${SECRET}`;
    const { agent } = recordingAgent({
      provision: async () => {
        throw new Error(detail);
      },
    });
    const { service } = await hostService();
    const response = await handleMetadataRequest(
      service,
      {
        op: "smb-provision",
        accountId: ACCOUNT_ID,
        principal: PRINCIPAL,
        secret: SECRET,
      },
      undefined,
      undefined,
      agent,
    );
    expect(response.ok).toBe(false);
    expect(JSON.stringify(response)).not.toContain(SECRET);
    expect(JSON.stringify(response)).not.toContain("/usr/local");

    const error = await failure(
      (await connect(agent)).provisionSmb({
        accountId: ACCOUNT_ID,
        principal: PRINCIPAL,
        secret: SECRET,
      }),
    );
    expect(error.message).not.toContain(SECRET);
  });

  it("refuses a malformed request before the host acts on it", async () => {
    const { agent, calls } = recordingAgent();
    const { service } = await hostService();
    for (const body of [
      { op: "smb-provision" },
      { op: "smb-provision", principal: PRINCIPAL, secret: SECRET },
      { op: "smb-provision", accountId: ACCOUNT_ID, secret: SECRET },
      { op: "smb-provision", accountId: ACCOUNT_ID, principal: PRINCIPAL },
      {
        op: "smb-provision",
        accountId: ACCOUNT_ID,
        principal: ["root"],
        secret: SECRET,
      },
      { op: "smb-revoke" },
      { op: "smb-revoke", principal: 7 },
      { op: "open-for-write" },
      { op: "audit-writer", relativePath: null },
    ]) {
      expect(
        await handleMetadataRequest(service, body, undefined, undefined, agent),
      ).toMatchObject({ code: "BAD_REQUEST", ok: false });
    }
    expect(calls).toEqual([]);
  });

  it("tells a host that is not there from one that could not check", async () => {
    const code = async (attempt: Promise<unknown>) => {
      const error = await failure(attempt);
      if (!(error instanceof MetadataClientError)) throw error;
      return error.code;
    };
    const { root } = await hostService();
    const absent = new NamespaceMetadataClient({
      socketPath: join(root, "nobody-listens.sock"),
      token: "unused-token",
    });
    expect(await code(absent.openForWrite("shared/open.txt"))).toBe(
      "UNAVAILABLE",
    );

    const broken = await connect(
      recordingAgent({
        openForWrite: async () => {
          throw new Error("fcntl: permission denied");
        },
      }).agent,
    );
    expect(await code(broken.openForWrite("shared/open.txt"))).toBe(
      "CHECK_FAILED",
    );
  });

  it("does not take a slow answer about an open file for an absent host", async () => {
    const client = await connect(
      recordingAgent({
        openForWrite: async () => {
          await Bun.sleep(1_000);
          return false;
        },
      }).agent,
    );
    const startedAt = performance.now();
    const error = await failure(client.openForWrite("shared/open.txt", 50));
    expect(error).toMatchObject({ code: "CHECK_FAILED" });
    expect(performance.now() - startedAt).toBeLessThan(900);
  });

  it("gives up on a host that is slow to list sessions", async () => {
    const { agent } = recordingAgent({
      sessions: async () => {
        await Bun.sleep(1_000);
        return SESSIONS;
      },
    });
    const client = await connect(agent);
    const startedAt = performance.now();
    expect(await failure(client.smbSessions(50))).toBeInstanceOf(
      MetadataClientError,
    );
    expect(performance.now() - startedAt).toBeLessThan(900);
  });
});
