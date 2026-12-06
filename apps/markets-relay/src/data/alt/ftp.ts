import { connect, type Socket } from "node:net";
import { AltUnavailable } from "./types";

type Reply = { code: number; text: string };

/** Reads complete FTP control replies, joining multi-line `123-…` blocks. */
function replyReader(socket: Socket) {
  let buffer = "";
  const queue: Reply[] = [];
  const waiting: ((reply: Reply) => void)[] = [];
  let failure: Error | null = null;
  const failed: ((error: Error) => void)[] = [];
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const match = /^(\d{3}) [^\r\n]*\r?\n/m.exec(buffer);
      if (!match) break;
      const end = match.index + match[0].length;
      const reply = { code: Number(match[1]), text: buffer.slice(0, end) };
      buffer = buffer.slice(end);
      const next = waiting.shift();
      if (next) next(reply);
      else queue.push(reply);
    }
  });
  const fail = (error: Error) => {
    failure = error;
    for (const reject of failed.splice(0)) reject(error);
  };
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("FTP control connection closed.")));
  return () =>
    new Promise<Reply>((resolve, reject) => {
      const ready = queue.shift();
      if (ready) return resolve(ready);
      if (failure) return reject(failure);
      waiting.push(resolve);
      failed.push(reject);
    });
}

function open(host: string, port: number, timeoutMs: number) {
  return new Promise<Socket>((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs, () =>
      socket.destroy(new Error("FTP connection timed out.")),
    );
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

/**
 * Downloads one file over anonymous-style passive FTP. Node has no FTP
 * client and the IBKR borrow file is published only over FTP.
 */
export async function ftpDownload(options: {
  label: string;
  host: string;
  user: string;
  password?: string;
  path: string;
  timeoutMs?: number;
  maxBytes?: number;
}): Promise<Buffer> {
  const { label, host, user, path } = options;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBytes = options.maxBytes ?? 20_000_000;
  let control: Socket | null = null;
  let data: Socket | null = null;
  try {
    control = await open(host, 21, timeoutMs);
    const next = replyReader(control);
    const send = async (command: string, ok: (code: number) => boolean) => {
      control?.write(`${command}\r\n`);
      const reply = await next();
      if (!ok(reply.code))
        throw new Error(`${command.split(" ")[0]} answered ${reply.code}.`);
      return reply;
    };
    const greeting = await next();
    if (greeting.code !== 220)
      throw new Error(`greeting answered ${greeting.code}.`);
    const login = await send(
      `USER ${user}`,
      (code) => code === 230 || code === 331,
    );
    if (login.code === 331)
      await send(`PASS ${options.password ?? ""}`, (code) => code === 230);
    await send("TYPE I", (code) => code === 200);
    const pasv = await send("PASV", (code) => code === 227);
    const numbers = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(pasv.text);
    if (!numbers) throw new Error("PASV reply had no address.");
    const port = Number(numbers[5]) * 256 + Number(numbers[6]);
    // Use the control host, not the advertised address: servers behind NAT advertise private ones.
    data = await open(host, port, timeoutMs);
    const chunks: Buffer[] = [];
    let size = 0;
    const body = new Promise<Buffer>((resolve, reject) => {
      data?.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          data?.destroy(new Error("file is larger than expected."));
          return;
        }
        chunks.push(chunk);
      });
      data?.once("end", () => resolve(Buffer.concat(chunks)));
      data?.once("error", reject);
    });
    await send(`RETR ${path}`, (code) => code === 150 || code === 125);
    const file = await body;
    await next().catch(() => null);
    control.write("QUIT\r\n");
    return file;
  } catch (error) {
    throw new AltUnavailable(
      `${label} did not answer: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  } finally {
    data?.destroy();
    control?.destroy();
  }
}
