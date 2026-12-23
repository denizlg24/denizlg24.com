import { afterEach, describe, expect, it } from "bun:test";
import type { TCPSocketListener } from "bun";

import { buildGroups } from "../build-groups";
import { checksConfigFromEnv } from "../checks-config";
import {
  negotiateAccepted,
  negotiateRequest,
  SMB_TIMEOUT_MS,
  smbProbe,
} from "./smb";

const listeners: TCPSocketListener[] = [];

afterEach(() => {
  for (const listener of listeners.splice(0)) listener.stop(true);
});

const STATUS_NOT_SUPPORTED = 0xc00000bb;
const COMMAND_NEGOTIATE = 0;

/**
 * An SMB2 NEGOTIATE response laid out from MS-SMB2 2.2.1.2 and 2.2.4: a 4-byte
 * direct-TCP length, the 64-byte header, then the 64-byte fixed body.
 */
function negotiateReply(status = 0): Buffer {
  const header = Buffer.alloc(64);
  header.write("\u00feSMB", 0, "latin1");
  header.writeUInt16LE(64, 4);
  header.writeUInt32LE(status, 8);
  header.writeUInt16LE(COMMAND_NEGOTIATE, 12);
  header.writeUInt16LE(1, 14);
  header.writeUInt32LE(1, 16); // SMB2_FLAGS_SERVER_TO_REDIR
  // An error response has a 9-byte body instead of the negotiate one.
  const body = Buffer.alloc(status === 0 ? 64 : 9);
  body.writeUInt16LE(status === 0 ? 65 : 9, 0);
  if (status === 0) {
    body.writeUInt16LE(1, 2);
    body.writeUInt16LE(0x0302, 4);
  }
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length + body.length, 0);
  return Buffer.concat([length, header, body]);
}

/** Answers a complete NEGOTIATE with `reply`, one chunk after another. */
function serve(
  reply: readonly Buffer[] | "close" | "silence",
  hostname = "127.0.0.1",
) {
  const received: Buffer[] = [];
  const listener = Bun.listen({
    hostname,
    port: 0,
    socket: {
      async data(socket, data) {
        received.push(Buffer.from(data));
        if (reply === "silence") return;
        if (reply === "close") {
          socket.end();
          return;
        }
        for (const chunk of reply) {
          socket.write(chunk);
          socket.flush();
          await Bun.sleep(5);
        }
      },
    },
  });
  listeners.push(listener);
  return { port: listener.port, received };
}

const probe = (port: number, host = "127.0.0.1") => smbProbe({ host, port })();

describe("the SMB2 negotiate request", () => {
  it("is a framed SMB2 NEGOTIATE offering at least one dialect", () => {
    const request = negotiateRequest();
    expect(request.readUInt32BE(0)).toBe(request.length - 4);
    expect(request.subarray(4, 8).toString("latin1")).toBe("\u00feSMB");
    expect(request.readUInt16LE(4 + 4)).toBe(64);
    expect(request.readUInt16LE(4 + 12)).toBe(COMMAND_NEGOTIATE);
    const body = request.subarray(4 + 64);
    expect(body.readUInt16LE(0)).toBe(36);
    const dialects = body.readUInt16LE(2);
    expect(dialects).toBeGreaterThan(0);
    for (let index = 0; index < dialects; index += 1) {
      expect([0x0202, 0x0210, 0x0300, 0x0302, 0x0311]).toContain(
        body.readUInt16LE(36 + index * 2),
      );
    }
  });
});

describe("reading the reply", () => {
  it("accepts a successful negotiate and refuses an error status", () => {
    expect(negotiateAccepted(negotiateReply())).toBe(true);
    expect(negotiateAccepted(negotiateReply(STATUS_NOT_SUPPORTED))).toBe(false);
  });

  it("waits for a reply that is still arriving", () => {
    const reply = negotiateReply();
    for (const length of [0, 1, 3, 4, 7]) {
      expect(negotiateAccepted(reply.subarray(0, length))).toBeNull();
    }
  });

  it("does not take another protocol for SMB", () => {
    expect(
      negotiateAccepted(
        Buffer.from(`HTTP/1.1 400 Bad Request\r\n${"x".repeat(200)}`),
      ),
    ).not.toBe(true);
  });
});

describe("the SMB health probe", () => {
  it("is ok when the server accepts the negotiate", async () => {
    const { port, received } = serve([negotiateReply()]);
    expect((await probe(port)).kind).toBe("ok");
    expect(Buffer.concat(received).equals(negotiateRequest())).toBe(true);
  });

  it("is ok when the reply arrives in pieces", async () => {
    const reply = negotiateReply();
    const { port } = serve([
      reply.subarray(0, 2),
      reply.subarray(2, 40),
      reply.subarray(40),
    ]);
    expect((await probe(port)).kind).toBe("ok");
  });

  it("reaches an IPv6 address", async () => {
    const { port } = serve([negotiateReply()], "::1");
    expect((await probe(port, "::1")).kind).toBe("ok");
  });

  it("fails hard when the server refuses the negotiate", async () => {
    const { port } = serve([negotiateReply(STATUS_NOT_SUPPORTED)]);
    expect((await probe(port)).kind).toBe("hard");
  });

  it("fails hard when the server hangs up without answering", async () => {
    const { port } = serve("close");
    expect((await probe(port)).kind).toBe("hard");
  });

  it("fails hard when nothing is listening", async () => {
    const { port } = serve("silence");
    for (const listener of listeners.splice(0)) listener.stop(true);
    expect((await probe(port)).kind).toBe("hard");
  });

  it(
    "times out on a server that accepts and says nothing",
    async () => {
      const { port } = serve("silence");
      expect((await probe(port)).kind).toBe("timeout");
    },
    SMB_TIMEOUT_MS + 3_000,
  );
});

describe("SMB_HEALTH_ADDRESS", () => {
  const smbOf = (value?: string) =>
    checksConfigFromEnv({ SMB_HEALTH_ADDRESS: value }).smb;

  it("runs no check when unset", () => {
    expect(checksConfigFromEnv({}).smb).toBeNull();
    expect(smbOf("")).toBeNull();
  });

  it("takes a host, on the SMB port", () => {
    expect(smbOf("100.64.0.1")).toEqual({ host: "100.64.0.1", port: 445 });
    expect(smbOf("forge.example.ts.net")).toEqual({
      host: "forge.example.ts.net",
      port: 445,
    });
  });

  it("takes a host and port", () => {
    expect(smbOf("100.64.0.1:4450")).toEqual({
      host: "100.64.0.1",
      port: 4450,
    });
  });

  it("takes a bracketed IPv6 address and port", () => {
    expect(smbOf("[fd7a:115c:a1e0::1]:445")).toEqual({
      host: "fd7a:115c:a1e0::1",
      port: 445,
    });
  });

  it("refuses an impossible port", () => {
    for (const value of ["host:0", "host:65536", "host:smb", "host:-1"]) {
      expect(() => smbOf(value)).toThrow();
    }
  });

  it("probes the address it names", async () => {
    const { port, received } = serve([negotiateReply()]);
    const built = buildGroups({
      config: checksConfigFromEnv({
        SMB_HEALTH_ADDRESS: `127.0.0.1:${port}`,
        FORGE_HEALTH_STATE_DIR: "/nonexistent/forge-health-test",
      }),
      readCredential: async () => "",
      underPressure: () => false,
      onError: () => undefined,
    });
    try {
      expect(built.groups).toHaveLength(1);
      for (const group of built.groups) await group.tick();
      expect(received.length).toBeGreaterThan(0);
    } finally {
      for (const group of built.groups) group.stop();
      await built.close();
    }
  });
});
