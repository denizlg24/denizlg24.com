import { connect } from "node:net";

import { type Probe, runProbe } from "../probes";

export const SMB_TIMEOUT_MS = 3_000;
export const SMB_BUDGET_MS = 1_000;

const HEADER_BYTES = 64;
const DIALECTS = [0x0300, 0x0302];

export interface SmbAddress {
  host: string;
  port: number;
}

/** An SMB2 NEGOTIATE request, framed for direct TCP. */
export function negotiateRequest(): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write("\xfeSMB", "latin1");
  header.writeUInt16LE(HEADER_BYTES, 4);

  const body = Buffer.alloc(36 + DIALECTS.length * 2);
  body.writeUInt16LE(36, 0);
  body.writeUInt16LE(DIALECTS.length, 2);
  // Signing enabled; the server requires it.
  body.writeUInt16LE(1, 4);
  DIALECTS.forEach((dialect, index) => {
    body.writeUInt16LE(dialect, 36 + index * 2);
  });

  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length + body.length);
  return Buffer.concat([length, header, body]);
}

/** null while the reply is incomplete. */
export function negotiateAccepted(reply: Buffer): boolean | null {
  if (reply.length < 4 + HEADER_BYTES) return null;
  return (
    reply.toString("latin1", 4, 8) === "\xfeSMB" && reply.readUInt32LE(12) === 0
  );
}

function negotiate(address: SmbAddress, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = connect(address.port, address.host);
    let reply = Buffer.alloc(0);
    const finish = (settle: () => void): void => {
      signal.removeEventListener("abort", abort);
      socket.destroy();
      settle();
    };
    const abort = (): void => finish(() => reject(signal.reason));
    signal.addEventListener("abort", abort, { once: true });
    socket.on("connect", () => socket.write(negotiateRequest()));
    socket.on("data", (chunk) => {
      reply = Buffer.concat([reply, Buffer.from(chunk)]);
      const accepted = negotiateAccepted(reply);
      if (accepted !== null) finish(() => resolve(accepted));
    });
    socket.on("error", (error) => finish(() => reject(error)));
    socket.on("close", () => finish(() => resolve(false)));
  });
}

export function smbProbe(address: SmbAddress): Probe {
  return () =>
    runProbe(SMB_TIMEOUT_MS, async (signal) =>
      (await negotiate(address, signal))
        ? { kind: "ok" }
        : { kind: "hard", message: "SMB negotiate was refused" },
    );
}
