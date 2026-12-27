import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { and, eq, inArray } from "drizzle-orm";
import { Client } from "pg";
import { type WebSocket, WebSocketServer } from "ws";

import { databaseSsl, databaseUrl, db } from "@/db";
import { members } from "@/db/schema";
import type { Role } from "@/lib/project/roles";
import { type BusMessage, CHANNEL, INSTANCE } from "@/lib/sync/bus";
import {
  decodeClient,
  encodeServer,
  PROTOCOL,
  type Refusal,
  type ServerMessage,
} from "@/lib/sync/protocol";
import { readTicket } from "@/lib/sync/ticket";
import type { Presence } from "./awareness";
import { type Peer, Room } from "./room";

const HELLO_MS = 10_000;
const IDLE_MS = 30_000;
const SWEEP_MS = 20_000;
const MAX_MESSAGE = 8 * 1024 * 1024;
const MAX_BACKLOG = 16 * 1024 * 1024;
const MESSAGES_PER_SECOND = 120;
/** Codes 4000–4999 are the application's own. */
const CLOSE: Record<Refusal, number> = {
  ticket: 4401,
  access: 4403,
  protocol: 4400,
  limit: 4413,
  retry: 4503,
};

class SocketPeer implements Peer {
  alive = true;
  private budget = MESSAGES_PER_SECOND * 2;
  private refilledAt = Date.now();

  constructor(
    private readonly socket: WebSocket,
    readonly person: Presence,
    public role: Role,
  ) {}

  send(message: ServerMessage): void {
    if (this.socket.readyState !== this.socket.OPEN) return;
    if (this.socket.bufferedAmount > MAX_BACKLOG) {
      // It will reconnect and ask for what it is missing.
      this.socket.terminate();
      return;
    }
    this.socket.send(encodeServer(message));
  }

  close(reason: Refusal, message: string): void {
    this.send({ type: "refused", reason, message });
    this.socket.close(CLOSE[reason], reason);
  }

  spend(): boolean {
    const now = Date.now();
    this.budget = Math.min(
      MESSAGES_PER_SECOND * 2,
      this.budget + ((now - this.refilledAt) / 1_000) * MESSAGES_PER_SECOND,
    );
    this.refilledAt = now;
    this.budget -= 1;
    return this.budget >= 0;
  }
}

async function roleOf(
  projectId: string,
  personId: string,
): Promise<Role | null> {
  const [row] = await db
    .select({ role: members.role })
    .from(members)
    .where(
      and(eq(members.projectId, projectId), eq(members.personId, personId)),
    );
  return row?.role ?? null;
}

export class SyncServer {
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE,
  });
  private readonly rooms = new Map<string, Promise<Room | null>>();
  private readonly open = new Map<string, Room>();
  private readonly idle = new Map<string, NodeJS.Timeout>();
  private readonly alive = new Set<{ peer: SocketPeer; socket: WebSocket }>();
  private readonly sweeper = setInterval(() => this.sweep(), SWEEP_MS);
  private listener: Client | null = null;
  private stopping = false;

  constructor(private readonly origins: ReadonlySet<string>) {}

  async start(): Promise<void> {
    await this.listen();
  }

  /** Missed notifications are made up for by reading the log on reconnect. */
  private async listen(): Promise<void> {
    const client = new Client({
      connectionString: databaseUrl,
      ssl: databaseSsl ? true : undefined,
      keepAlive: true,
    });
    const lost = () => {
      if (this.listener !== client || this.stopping) return;
      this.listener = null;
      const retry = () => {
        if (this.stopping) return;
        this.listen().catch(() => setTimeout(retry, 2_000));
      };
      setTimeout(retry, 500);
    };
    client.on("error", lost);
    client.on("end", lost);
    client.on("notification", ({ payload }) => {
      if (payload) this.onBus(JSON.parse(payload));
    });
    this.listener = client;
    try {
      await client.connect();
      await client.query(`listen ${CHANNEL}`);
    } catch (error) {
      this.listener = null;
      await client.end().catch(() => undefined);
      throw error;
    }
    for (const room of this.open.values()) void room.follow();
  }

  private onBus(message: BusMessage): void {
    const room = this.open.get(message.project);
    if (!room) return;
    if (message.kind === "access") void this.recheck(room);
    else if (message.from !== INSTANCE) room.onBus(message);
  }

  /** Membership is read again, so a removed collaborator is cut off at once. */
  private async recheck(room: Room): Promise<void> {
    const people = [...new Set([...room.peers].map((peer) => peer.person.id))];
    if (!people.length) return;
    try {
      const rows = await db
        .select({ person: members.personId, role: members.role })
        .from(members)
        .where(
          and(
            eq(members.projectId, room.id),
            inArray(members.personId, people),
          ),
        );
      const roles = new Map(rows.map((row) => [row.person, row.role]));
      for (const peer of room.peers) {
        const role = roles.get(peer.person.id);
        if (!role) peer.close("access", "You no longer have access");
        else if (role !== peer.role) {
          peer.role = role;
          peer.send({ type: "role", role });
        }
      }
    } catch (error) {
      console.error("sync: could not recheck access", room.id, error);
    }
  }

  private sweep(): void {
    for (const entry of this.alive) {
      if (!entry.peer.alive) {
        entry.socket.terminate();
        continue;
      }
      entry.peer.alive = false;
      entry.socket.ping();
    }
    for (const room of this.open.values()) {
      void this.recheck(room);
      void room.follow();
    }
  }

  private room(id: string): Promise<Room | null> {
    let pending = this.rooms.get(id);
    if (!pending) {
      const forget = () => {
        this.rooms.delete(id);
        this.open.delete(id);
      };
      pending = Room.open(id, forget).then(
        (room) => {
          if (room) this.open.set(id, room);
          else forget();
          return room;
        },
        (error: unknown) => {
          forget();
          throw error;
        },
      );
      this.rooms.set(id, pending);
    }
    return pending;
  }

  private release(room: Room): void {
    if (room.peers.size || this.idle.has(room.id)) return;
    this.idle.set(
      room.id,
      setTimeout(() => {
        this.idle.delete(room.id);
        if (room.peers.size || this.open.get(room.id) !== room) return;
        this.rooms.delete(room.id);
        this.open.delete(room.id);
        void room.close();
      }, IDLE_MS),
    );
  }

  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (
      this.stopping ||
      !request.headers.origin ||
      !this.origins.has(request.headers.origin)
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    this.sockets.handleUpgrade(request, socket, head, (ws) => this.accept(ws));
  }

  private accept(socket: WebSocket): void {
    socket.binaryType = "nodebuffer";
    let session: { peer: SocketPeer; room: Room } | null = null;
    let entry: { peer: SocketPeer; socket: WebSocket } | null = null;
    const refuse = (reason: Refusal, message: string) => {
      socket.send(encodeServer({ type: "refused", reason, message }));
      socket.close(CLOSE[reason], reason);
    };
    const timer = setTimeout(
      () => refuse("ticket", "No sign-in arrived"),
      HELLO_MS,
    );

    const greet = async (data: Buffer) => {
      const hello = decodeClient(data);
      if (hello.type !== "hello") return refuse("protocol", "Say hello first");
      if (hello.protocol !== PROTOCOL)
        return refuse("protocol", "Reload to get the current editor");
      const ticket = readTicket(hello.ticket);
      if (!ticket) return refuse("ticket", "The sign-in has expired");
      const role = await roleOf(ticket.project, ticket.person);
      if (!role) return refuse("access", "You do not have access");
      const room = await this.room(ticket.project);
      if (!room) return refuse("access", "This project no longer exists");
      if (socket.readyState !== socket.OPEN) return this.release(room);
      const waiting = this.idle.get(room.id);
      if (waiting) clearTimeout(waiting);
      this.idle.delete(room.id);
      const peer = new SocketPeer(
        socket,
        { id: ticket.person, name: ticket.name },
        role,
      );
      session = { peer, room };
      entry = { peer, socket };
      this.alive.add(entry);
      await room.join(peer, hello.vector);
    };

    const handle = async (data: Buffer) => {
      if (!session) return greet(data);
      const { peer, room } = session;
      if (!peer.spend()) return peer.close("limit", "Too many messages");
      const message = decodeClient(data);
      if (message.type === "update")
        await room.receive(peer, message.n, message.body);
      else if (message.type === "awareness")
        room.receivePresence(peer, message.body);
      else if (message.type === "ping") peer.send({ type: "pong" });
    };

    // One at a time and in order: an update may only follow the ones before it.
    let queue: Promise<void> = Promise.resolve();
    socket.on("message", (data) => {
      if (!Buffer.isBuffer(data)) return;
      queue = queue
        .then(() => handle(data))
        .catch((error: unknown) => {
          console.error("sync: dropped a connection", error);
          refuse("retry", "Something went wrong");
        });
      clearTimeout(timer);
    });
    socket.on("pong", () => {
      if (session) session.peer.alive = true;
    });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(timer);
      if (entry) this.alive.delete(entry);
      void queue.then(() => {
        if (!session) return;
        session.room.leave(session.peer);
        this.release(session.room);
      });
    });
  }

  /** Every editor is told to reconnect; a new process is already taking over. */
  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.sweeper);
    for (const timer of this.idle.values()) clearTimeout(timer);
    const rooms = [...this.open.values()];
    await Promise.all(rooms.map((room) => room.close()));
    for (const { socket } of this.alive) socket.close(1012, "restarting");
    await this.listener?.end().catch(() => undefined);
  }
}
