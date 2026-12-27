import { fromBase64, toBase64 } from "lib0/buffer";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { colourFor } from "@/lib/people";
import { toManifest } from "@/lib/project/doc";
import { canWrite, type Role } from "@/lib/project/roles";
import { keepVersion } from "@/lib/project/versions";
import { type BusMessage, publish } from "@/lib/sync/bus";
import {
  append,
  compact,
  type Entry,
  loadDoc,
  ProjectGoneError,
  readAfter,
} from "@/lib/sync/log";
import type { Refusal, ServerMessage } from "@/lib/sync/protocol";
import { type Presence, stampAwareness } from "./awareness";

/** The colour travels with the name, so every window draws a person alike. */
function inkFor(person: Presence) {
  const color = colourFor(person.id);
  return { ...person, color, colorLight: `${color}33` };
}

export interface Peer {
  readonly person: Presence;
  role: Role;
  send(message: ServerMessage): void;
  close(reason: Refusal, message: string): void;
}

interface Outgoing {
  peer: Peer;
  /** The change itself, or null when the document already had it. */
  body: Uint8Array | null;
  ack: number | null;
}

const COMPACT_AFTER = 200;
const VERSION_EVERY_MS = 10 * 60_000;
const PRESENCE_EVERY_MS = 50;
const MAX_STATE_BYTES = 16 * 1024 * 1024;
const RETRIES_MS = [100, 400, 1_500, 4_000];

const FROM_LOG = Symbol("log");
const FROM_BUS = Symbol("bus");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * One project as this process holds it. Any number of processes may hold the
 * same project; the log in Postgres is what they agree through.
 */
export class Room {
  readonly peers = new Set<Peer>();
  readonly awareness: Awareness;
  private readonly clients = new Map<number, Peer>();
  private readonly presence = new Set<number>();
  private presenceTimer: NodeJS.Timeout | null = null;
  private outbox: Outgoing[] = [];
  private flushing: Promise<void> | null = null;
  private catching: Promise<void> | null = null;
  private authors = new Set<string>();
  private versionAt = Date.now();
  private versionSeq: number;
  private bytes: number;
  private dead = false;
  private closing = false;

  private constructor(
    readonly id: string,
    readonly doc: Y.Doc,
    private seq: number,
    private loose: number,
    private readonly onDead: (room: Room) => void,
  ) {
    this.versionSeq = seq;
    this.bytes = Y.encodeStateAsUpdate(doc).byteLength;
    this.awareness = new Awareness(doc);
    this.awareness.setLocalState(null);
    doc.on("update", this.onChange);
    this.awareness.on("update", this.onPresence);
  }

  static async open(
    id: string,
    onDead: (room: Room) => void,
  ): Promise<Room | null> {
    const loaded = await loadDoc(id);
    return loaded
      ? new Room(id, loaded.doc, loaded.seq, loaded.loose, onDead)
      : null;
  }

  async join(peer: Peer, vector: Uint8Array): Promise<void> {
    // Settled first, so a newcomer normally sees only committed work. Work that
    // lands in between is harmless: an update is idempotent, and if its commit
    // failed its author would send it again.
    await this.flushing;
    if (this.dead || this.closing) {
      peer.close("retry", "The project is reloading");
      return;
    }
    this.peers.add(peer);
    peer.send({
      type: "welcome",
      role: peer.role,
      vector: Y.encodeStateVector(this.doc),
      body: Y.encodeStateAsUpdate(this.doc, vector),
    });
    const present = [...this.awareness.getStates().keys()];
    if (present.length)
      peer.send({
        type: "awareness",
        body: encodeAwarenessUpdate(this.awareness, present),
      });
  }

  leave(peer: Peer): void {
    this.peers.delete(peer);
    const gone = [...this.clients]
      .filter(([, holder]) => holder === peer)
      .map(([client]) => client);
    for (const client of gone) this.clients.delete(client);
    removeAwarenessStates(this.awareness, gone, peer);
  }

  async receive(peer: Peer, n: number, body: Uint8Array): Promise<void> {
    if (!canWrite(peer.role)) {
      peer.send({ type: "role", role: peer.role });
      return;
    }
    if (this.bytes + body.byteLength > MAX_STATE_BYTES) {
      peer.close("limit", "This project has reached its size limit");
      return;
    }
    // Parsed whole before any of it touches the document.
    Y.decodeUpdate(body);
    if (!this.integrate(peer, body)) {
      await this.catchUp();
      if (this.dead) return;
      if (!this.integrate(peer, body)) {
        peer.send({ type: "resync", vector: Y.encodeStateVector(this.doc) });
        return;
      }
    }
    this.outbox.push({ peer, body: null, ack: n });
    this.flush();
  }

  /** False when the update builds on something this process has not seen. */
  private integrate(peer: Peer, body: Uint8Array): boolean {
    Y.applyUpdate(this.doc, body, peer);
    const { store } = this.doc;
    if (store.pendingStructs === null && store.pendingDs === null) return true;
    // Its author will send it again complete. Left in place, a single broken
    // update would make every later one look incomplete.
    store.pendingStructs = null;
    store.pendingDs = null;
    return false;
  }

  private readonly onChange = (body: Uint8Array, origin: unknown) => {
    this.bytes += body.byteLength;
    if (origin === FROM_LOG) {
      this.broadcast({ type: "update", body });
      return;
    }
    const peer = [...this.peers].find((known) => known === origin);
    if (peer) this.outbox.push({ peer, body, ack: null });
  };

  private flush(): void {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null;
      if (this.outbox.length && !this.dead) this.flush();
    });
  }

  private async drain(): Promise<void> {
    while (this.outbox.length && !this.dead) {
      const batch = this.outbox;
      this.outbox = [];
      const written = await this.commit(batch);
      if (!written) return;
      for (const { peer, body, ack } of batch) {
        if (body) this.broadcast({ type: "update", body }, peer);
        if (ack !== null) peer.send({ type: "ack", n: ack });
      }
    }
    if (this.loose > COMPACT_AFTER) await this.compact();
    if (Date.now() - this.versionAt > VERSION_EVERY_MS)
      await this.keepVersion();
  }

  private async commit(batch: readonly Outgoing[]): Promise<boolean> {
    const entries: Entry[] = [];
    let bodies: Uint8Array[] = [];
    let author: string | null = null;
    const close = () => {
      if (author !== null && bodies.length)
        entries.push({ authorId: author, body: Y.mergeUpdates(bodies) });
      bodies = [];
    };
    for (const { peer, body } of batch) {
      if (!body) continue;
      if (peer.person.id !== author) close();
      author = peer.person.id;
      bodies.push(body);
      this.authors.add(author);
    }
    close();
    if (!entries.length) return true;

    for (let attempt = 0; ; attempt += 1) {
      try {
        const head = await append(this.id, entries);
        this.loose += entries.length;
        // Anything in between came from another process.
        if (head - entries.length === this.seq) this.seq = head;
        else await this.catchUp();
        return true;
      } catch (error) {
        const delay = RETRIES_MS[attempt];
        if (error instanceof ProjectGoneError || delay === undefined) {
          console.error("sync: could not write the log", this.id, error);
          this.kill("The project could not be saved");
          return false;
        }
        await wait(delay);
      }
    }
  }

  /**
   * Reads the log from where this process stopped. Notifications only say when
   * to look; a lost one costs time, never an update.
   */
  catchUp(): Promise<void> {
    this.catching ??= this.readLog().finally(() => {
      this.catching = null;
    });
    return this.catching;
  }

  private async readLog(): Promise<void> {
    if (this.dead) return;
    const tail = await readAfter(this.id, this.seq);
    if (!tail) {
      this.kill("The project no longer exists");
      return;
    }
    if (tail.snapshot) Y.applyUpdate(this.doc, tail.snapshot, FROM_LOG);
    for (const body of tail.bodies) Y.applyUpdate(this.doc, body, FROM_LOG);
    this.seq = Math.max(this.seq, tail.seq);
    this.loose = tail.loose;
  }

  receivePresence(peer: Peer, update: Uint8Array): void {
    const stamped = stampAwareness(update, inkFor(peer.person), (client) => {
      const holder = this.clients.get(client);
      if (holder && holder.person.id !== peer.person.id) return false;
      // One editor, one cursor. A reconnecting editor takes its own back.
      const mine = [...this.clients].find(([, held]) => held === peer);
      if (mine && mine[0] !== client) return false;
      this.clients.set(client, peer);
      return true;
    });
    if (stamped) applyAwarenessUpdate(this.awareness, stamped, peer);
  }

  private readonly onPresence = (
    change: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    const changed = [...change.added, ...change.updated, ...change.removed];
    const body = encodeAwarenessUpdate(this.awareness, changed);
    this.broadcast({ type: "awareness", body });
    if (origin === FROM_BUS) return;
    for (const client of changed) this.presence.add(client);
    this.presenceTimer ??= setTimeout(() => {
      this.presenceTimer = null;
      const clients = [...this.presence];
      this.presence.clear();
      void publish({
        kind: "awareness",
        project: this.id,
        body: toBase64(encodeAwarenessUpdate(this.awareness, clients)),
      }).catch(() => {
        // The next cursor move carries the same information.
      });
    }, PRESENCE_EVERY_MS);
  };

  onBus(message: BusMessage): void {
    if (message.kind === "log" && message.head > this.seq) void this.follow();
    else if (message.kind === "awareness")
      applyAwarenessUpdate(this.awareness, fromBase64(message.body), FROM_BUS);
    else if (message.kind === "notice")
      this.broadcast({ type: "notice", notice: message.notice });
  }

  async follow(): Promise<void> {
    try {
      await this.catchUp();
    } catch (error) {
      console.error("sync: could not read the log", this.id, error);
    }
  }

  private broadcast(message: ServerMessage, except?: Peer): void {
    for (const peer of this.peers) if (peer !== except) peer.send(message);
  }

  private async compact(): Promise<void> {
    try {
      await compact(this.id);
      this.loose = 0;
      this.bytes = Y.encodeStateAsUpdate(this.doc).byteLength;
    } catch (error) {
      console.error("sync: compaction failed", this.id, error);
    }
  }

  private async keepVersion(): Promise<void> {
    if (this.seq <= this.versionSeq) return;
    const authors = [...this.authors];
    const seq = this.seq;
    try {
      await keepVersion({
        projectId: this.id,
        seq,
        manifest: toManifest(this.doc),
        authors,
      });
      this.versionAt = Date.now();
      this.versionSeq = seq;
      for (const author of authors) this.authors.delete(author);
    } catch (error) {
      console.error("sync: could not keep a version", this.id, error);
    }
  }

  private kill(message: string): void {
    if (this.dead) return;
    this.dead = true;
    for (const peer of this.peers) peer.close("retry", message);
    this.dispose();
    this.onDead(this);
  }

  /** Writes out what is left, then lets go of the project. */
  async close(): Promise<void> {
    this.closing = true;
    while (this.flushing) await this.flushing;
    if (this.dead) return;
    await this.keepVersion();
    this.dead = true;
    this.dispose();
  }

  private dispose(): void {
    if (this.presenceTimer) clearTimeout(this.presenceTimer);
    this.doc.off("update", this.onChange);
    this.awareness.off("update", this.onPresence);
    this.awareness.destroy();
    this.doc.destroy();
  }
}
