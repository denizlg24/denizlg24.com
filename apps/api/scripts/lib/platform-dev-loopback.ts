import type { Socket } from "bun";

interface Pipe {
  peer: Socket<Pipe> | null;
  /** Bytes the kernel buffer refused, written again on `drain`. */
  outbox: Uint8Array[];
  /** Client bytes that arrived before the upstream connection opened. */
  early: Uint8Array[];
  closed: boolean;
}

function newPipe(): Pipe {
  return { peer: null, outbox: [], early: [], closed: false };
}

function send(to: Socket<Pipe>, chunk: Uint8Array): void {
  if (to.data.outbox.length > 0) {
    to.data.outbox.push(chunk);
    return;
  }
  const written = to.write(chunk);
  if (written < chunk.length) to.data.outbox.push(chunk.subarray(written));
}

function drain(socket: Socket<Pipe>): void {
  const { outbox } = socket.data;
  while (outbox.length > 0) {
    const chunk = outbox[0];
    if (!chunk) return;
    const written = socket.write(chunk);
    if (written < chunk.length) {
      outbox[0] = chunk.subarray(written);
      return;
    }
    outbox.shift();
  }
}

function close(socket: Socket<Pipe>): void {
  socket.data.closed = true;
  socket.data.peer?.end();
}

/**
 * Relays 127.0.0.1:`port` to `targetHost`:`port`, so a listener bound to one
 * non-loopback address stays reachable as `localhost` for the browser and
 * host processes. Plain TCP, so websockets pass through untouched.
 */
export function forwardLoopback(port: number, targetHost: string): () => void {
  const listener = Bun.listen<Pipe>({
    hostname: "127.0.0.1",
    port,
    data: newPipe(),
    socket: {
      open(client) {
        client.data = newPipe();
        void Bun.connect<Pipe>({
          hostname: targetHost,
          port,
          data: newPipe(),
          socket: {
            open(upstream) {
              upstream.data = newPipe();
              if (client.data.closed) {
                upstream.end();
                return;
              }
              upstream.data.peer = client;
              client.data.peer = upstream;
              for (const chunk of client.data.early.splice(0)) {
                send(upstream, chunk);
              }
            },
            data: (upstream, chunk) => {
              if (upstream.data.peer) send(upstream.data.peer, chunk);
            },
            drain,
            close,
            error: close,
          },
        }).catch(() => client.end());
      },
      data(client, chunk) {
        if (client.data.peer) send(client.data.peer, chunk);
        else client.data.early.push(chunk);
      },
      drain,
      close,
      error: close,
    },
  });
  return () => listener.stop(true);
}
