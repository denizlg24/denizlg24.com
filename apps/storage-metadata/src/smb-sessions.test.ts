import { afterEach, describe, expect, it } from "bun:test";

import { SmbAuditTail } from "./audit-tail";
import { readSmbSessions } from "./smb-sessions";

const PRINCIPAL = "dc-macbook-0123abcd";
const TABLE = [
  "Samba version 4.19.5-Ubuntu",
  "PID     Username     Group    Machine                              Protocol Version  Encryption  Signing",
  "-------------------------------------------------------------------------------------------------------",
  `1234    ${PRINCIPAL}  storage  100.64.0.5 (ipv4:100.64.0.5:52344)   SMB3_11  -  AES-128-GMAC`,
  "",
].join("\n");
const CONNECTIONS = [
  {
    at: Date.UTC(2026, 11, 20, 12),
    from: "100.64.0.5",
    principal: PRINCIPAL,
    share: "Personal",
  },
];

const tails: SmbAuditTail[] = [];

afterEach(() => {
  for (const tail of tails.splice(0)) tail.stop();
});

/** An audit tail fed by hand instead of by journald. */
function tailOf(): { tail: SmbAuditTail; write: (text: string) => void } {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stdout = new ReadableStream<Uint8Array>({
    start(created) {
      controller = created;
    },
  });
  const tail = new SmbAuditTail({
    namespaceRoot: "/srv/deniz-cloud/storage",
    spawn: () => ({ stdout, kill: () => undefined }),
  });
  tails.push(tail);
  tail.start();
  return {
    tail,
    write: (text) => controller?.enqueue(new TextEncoder().encode(text)),
  };
}

async function eventually(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition() && Date.now() < deadline) await Bun.sleep(10);
}

describe("what the host reports about SMB sessions", () => {
  it("joins past sign-ins with the sessions open now", async () => {
    expect(
      await readSmbSessions({
        auditTail: { connections: () => CONNECTIONS },
        smbstatus: async () => TABLE,
      }),
    ).toEqual({
      connections: CONNECTIONS,
      open: [{ from: "100.64.0.5", principal: PRINCIPAL }],
    });
  });

  it("still reports past sign-ins when smbstatus fails", async () => {
    const sessions = await readSmbSessions({
      auditTail: { connections: () => CONNECTIONS },
      smbstatus: async () => {
        throw new Error("smbstatus: command not found");
      },
    });
    expect(sessions.connections).toEqual(CONNECTIONS);
    expect(sessions.open).toEqual([]);
  });
});

describe("following Samba's audit log", () => {
  it("learns sign-ins and writers, across lines split between reads", async () => {
    const { tail, write } = tailOf();
    write(`${PRINCIPAL}|100.64.0.5|Personal|connect|ok|Pers`);
    write(
      `onal\n${PRINCIPAL}|100.64.0.5|Shared|create_file|ok|0x80|file|create|/srv/deniz-cloud/storage/shared/a.pdf\n`,
    );
    await eventually(() => tail.writerOf("shared/a.pdf") !== null);
    expect(tail.connectionOf(PRINCIPAL)).toMatchObject({
      from: "100.64.0.5",
      share: "Personal",
    });
    expect(tail.writerOf("shared/a.pdf")?.principal).toBe(PRINCIPAL);
    expect(tail.writerOf("shared/b.pdf")).toBeNull();
  });

  it("does not count a failed sign-in", async () => {
    const { tail, write } = tailOf();
    write(`${PRINCIPAL}|100.64.0.5|Personal|connect|fail|Personal\n`);
    write("dc-other-89abcdef|100.64.0.6|Personal|connect|ok|Personal\n");
    await eventually(() => tail.connectionOf("dc-other-89abcdef") !== null);
    expect(tail.connections().map((entry) => entry.principal)).toEqual([
      "dc-other-89abcdef",
    ]);
  });

  const CREATE =
    "|100.64.0.5|Shared|create_file|ok|0x80|file|create|/srv/deniz-cloud/storage/shared/";
  const journal = (message: unknown) =>
    `${JSON.stringify({ MESSAGE: message, PRIORITY: "5", SYSLOG_IDENTIFIER: "smbd_audit" })}\n`;

  it("reads the message out of journald's JSON", async () => {
    const { tail, write } = tailOf();
    write(journal(`${PRINCIPAL}|100.64.0.5|Personal|connect|ok|Personal`));
    write(journal(`${PRINCIPAL}${CREATE}relatório "final".pdf`));
    await eventually(
      () => tail.writerOf('shared/relatório "final".pdf') !== null,
    );
    expect(tail.connectionOf(PRINCIPAL)).toMatchObject({
      from: "100.64.0.5",
      share: "Personal",
    });
    expect(tail.writerOf('shared/relatório "final".pdf')?.principal).toBe(
      PRINCIPAL,
    );
  });

  // journald writes a message that is not valid UTF-8 as an array of bytes.
  it("ignores a message that is not text, and reads on", async () => {
    const { tail, write } = tailOf();
    const bytes = [...new TextEncoder().encode(`${PRINCIPAL}${CREATE}b.pdf`)];
    for (const message of [bytes, null, 7, { text: "x" }]) {
      write(journal(message));
    }
    write(`${JSON.stringify({ PRIORITY: "5" })}\n`);
    write(journal(`${PRINCIPAL}${CREATE}after.pdf`));
    await eventually(() => tail.writerOf("shared/after.pdf") !== null);
    expect(tail.writerOf("shared/after.pdf")?.principal).toBe(PRINCIPAL);
    expect(tail.writerOf("shared/b.pdf")).toBeNull();
    expect(tail.size).toBe(1);
  });

  // A file can be named so that its second line reads as someone else's entry.
  it("ignores a message holding a newline, whichever line is forged", async () => {
    const { tail, write } = tailOf();
    write(
      journal(`${PRINCIPAL}${CREATE}x\ndc-victim-89abcdef${CREATE}forged.pdf`),
    );
    write(
      journal(
        `${PRINCIPAL}${CREATE}y\ndc-victim-89abcdef|100.64.0.6|Personal|connect|ok|Personal`,
      ),
    );
    write(journal(`${PRINCIPAL}${CREATE}after.pdf`));
    await eventually(() => tail.writerOf("shared/after.pdf") !== null);
    expect(tail.writerOf("shared/forged.pdf")).toBeNull();
    expect(tail.connectionOf("dc-victim-89abcdef")).toBeNull();
    expect(tail.size).toBe(1);
  });

  it("answers nothing when journald cannot be read", () => {
    const tail = new SmbAuditTail({
      namespaceRoot: "/srv/deniz-cloud/storage",
      spawn: () => {
        throw new Error("journalctl: not found");
      },
    });
    tails.push(tail);
    expect(() => tail.start()).not.toThrow();
    expect(tail.writerOf("shared/a.pdf")).toBeNull();
    expect(tail.connections()).toEqual([]);
  });
});
