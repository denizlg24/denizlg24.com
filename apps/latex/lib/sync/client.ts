import { IndexeddbPersistence } from "y-indexeddb";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";

import type { Role } from "@/lib/project/roles";
import {
  type ClientMessage,
  decodeServer,
  encodeClient,
  PROTOCOL,
  type ProjectNotice,
  type Refusal,
  SYNC_PATH,
} from "./protocol";

export type SyncState =
  | "connecting"
  /** Every change here is in the project's log. */
  | "saved"
  | "saving"
  | "offline"
  | "refused";

export interface SyncSnapshot {
  state: SyncState;
  role: Role;
  /** The document has been filled from this device or the server. */
  ready: boolean;
  refusal: { reason: Refusal; message: string } | null;
}

const FROM_SERVER = Symbol("server");
const PING_MS = 15_000;
const SILENT_MS = 35_000;
const SEND_AFTER_MS = 40;

/** The browser's own echo of a refusal that retrying will not change. */
const FINAL: readonly Refusal[] = ["access", "protocol", "limit"];

export class SyncClient {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  private readonly stored: IndexeddbPersistence;
  private socket: WebSocket | null = null;
  private snapshot: SyncSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(notice: ProjectNotice) => void>();
  private waiting: Uint8Array[] = [];
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private n = 0;
  private acked = 0;
  private attempt = 0;
  private welcomed = false;
  private heardAt = 0;
  private stopped = false;

  constructor(
    private readonly project: string,
    person: { id: string; name: string; color: string; colorLight: string },
    role: Role,
  ) {
    this.snapshot = {
      state: "connecting",
      role,
      ready: false,
      refusal: null,
    };
    // Kept per person: a shared computer must not show one of them the other's.
    this.stored = new IndexeddbPersistence(
      `latex:${person.id}:${project}`,
      this.doc,
    );
    this.stored.on("synced", () => {
      if (this.doc.getMap("files").size) this.set({ ready: true });
    });
    this.awareness.setLocalStateField("user", person);
    this.doc.on("update", this.onLocalChange);
    this.awareness.on("update", this.onLocalPresence);
    window.addEventListener("online", this.retryNow);
    window.addEventListener("offline", this.dropped);
    window.addEventListener("beforeunload", this.onUnload);
    document.addEventListener("visibilitychange", this.onVisible);
    void this.connect();
  }

  getSnapshot = (): SyncSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  onNotice(listener: (notice: ProjectNotice) => void): () => void {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  }

  private set(change: Partial<SyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }

  private settle(): void {
    const { state } = this.snapshot;
    if (!this.welcomed || state === "refused") return;
    const saved = this.acked === this.n && !this.waiting.length;
    this.set({ state: saved ? "saved" : "saving" });
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.socket) return;
    let ticket: string;
    try {
      const response = await fetch(`/api/projects/${this.project}/ticket`);
      if (response.status === 404)
        return this.refuse("access", "You no longer have access");
      if (response.status === 401)
        return this.refuse("access", "Sign in again to keep editing");
      if (!response.ok) throw new Error(`${response.status}`);
      ({ ticket } = await response.json());
    } catch {
      return this.dropped();
    }
    if (this.stopped || this.socket) return;
    const url = new URL(SYNC_PATH, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onopen = () => {
      this.heardAt = Date.now();
      this.send({
        type: "hello",
        protocol: PROTOCOL,
        ticket,
        vector: Y.encodeStateVector(this.doc),
      });
      this.pingTimer = setInterval(() => {
        // A laptop that slept can hold a socket the server gave up on.
        if (Date.now() - this.heardAt > SILENT_MS) this.dropped();
        else this.send({ type: "ping" });
      }, PING_MS);
    };
    socket.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (this.socket === socket) this.receive(new Uint8Array(event.data));
    };
    socket.onclose = () => {
      if (this.socket === socket) this.dropped();
    };
  }

  private send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(encodeClient(message));
  }

  private receive(data: Uint8Array): void {
    this.heardAt = Date.now();
    const message = decodeServer(data);
    switch (message.type) {
      case "welcome": {
        Y.applyUpdate(this.doc, message.body, FROM_SERVER);
        this.welcomed = true;
        this.attempt = 0;
        this.set({ role: message.role, ready: true, refusal: null });
        this.sendMissing(message.vector);
        // A new clock: the server has already retired the old one.
        this.awareness.setLocalState(this.awareness.getLocalState());
        break;
      }
      case "resync":
        this.sendMissing(message.vector);
        break;
      case "update":
        Y.applyUpdate(this.doc, message.body, FROM_SERVER);
        break;
      case "ack":
        // Each one covers everything before it.
        this.acked = Math.max(this.acked, message.n);
        this.settle();
        break;
      case "awareness":
        applyAwarenessUpdate(this.awareness, message.body, FROM_SERVER);
        break;
      case "role":
        this.set({ role: message.role });
        break;
      case "notice":
        if (message.notice)
          for (const listener of this.noticeListeners) listener(message.notice);
        break;
      case "refused":
        if (FINAL.includes(message.reason))
          this.refuse(message.reason, message.message);
        break;
      case "pong":
        break;
    }
  }

  /** Everything the server's vector lacks, as one update. */
  private sendMissing(vector: Uint8Array): void {
    this.waiting = [];
    if (this.snapshot.role === "viewer") {
      this.acked = this.n;
      this.settle();
      return;
    }
    const known = Y.decodeStateVector(vector);
    const mine = Y.decodeStateVector(Y.encodeStateVector(this.doc));
    const ahead = [...mine].some(
      ([client, clock]) => (known.get(client) ?? 0) < clock,
    );
    // Deletions carry no clock, so an unacknowledged one must be sent as well.
    if (ahead || this.acked < this.n || this.offlineEdits)
      this.sendUpdate(Y.encodeStateAsUpdate(this.doc, vector));
    this.offlineEdits = false;
    this.settle();
  }
  /** Until the first welcome, what this device stored may be news. */
  private offlineEdits = true;

  private sendUpdate(body: Uint8Array): void {
    this.n += 1;
    this.send({ type: "update", n: this.n, body });
    this.settle();
  }

  private readonly onLocalChange = (body: Uint8Array, origin: unknown) => {
    if (origin === FROM_SERVER || origin === this.stored) return;
    if (!this.welcomed) {
      this.offlineEdits = true;
      return;
    }
    this.waiting.push(body);
    this.sendTimer ??= setTimeout(this.flush, SEND_AFTER_MS);
    this.settle();
  };

  private readonly flush = () => {
    this.sendTimer = null;
    if (!this.waiting.length || !this.welcomed) return;
    const body = Y.mergeUpdates(this.waiting);
    this.waiting = [];
    this.sendUpdate(body);
  };

  private readonly onLocalPresence = (_change: unknown, origin: unknown) => {
    if (origin === "local") this.sendPresence();
  };

  private sendPresence(): void {
    if (!this.welcomed || !this.awareness.getLocalState()) return;
    this.send({
      type: "awareness",
      body: encodeAwarenessUpdate(this.awareness, [this.doc.clientID]),
    });
  }

  private readonly dropped = () => {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    const { socket } = this;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      socket.close();
    }
    if (this.waiting.length) this.offlineEdits = true;
    this.waiting = [];
    this.welcomed = false;
    const others = [...this.awareness.getStates().keys()].filter(
      (client) => client !== this.doc.clientID,
    );
    removeAwarenessStates(this.awareness, others, FROM_SERVER);
    // Forgotten entirely, or their return at the same clock would be ignored.
    for (const client of others) this.awareness.meta.delete(client);
    if (this.stopped || this.snapshot.state === "refused") return;
    this.set({ state: "offline" });
    this.attempt += 1;
    // Spread out, so a restart is not met by every editor at once.
    const delay =
      Math.min(15_000, 400 * 2 ** Math.min(this.attempt, 6)) *
      (0.5 + Math.random() / 2);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  };

  readonly retryNow = () => {
    if (this.socket || this.stopped || this.snapshot.state === "refused")
      return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    void this.connect();
  };

  private readonly onVisible = () => {
    if (document.visibilityState === "visible") this.retryNow();
  };

  private readonly onUnload = (event: BeforeUnloadEvent) => {
    this.flush();
    const unsaved = this.waiting.length || this.acked < this.n;
    // They are kept on this device either way; this only gives them a moment.
    if (unsaved && this.snapshot.state === "saving") event.preventDefault();
  };

  private refuse(reason: Refusal, message: string): void {
    this.set({ state: "refused", refusal: { reason, message } });
    const { socket } = this;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      socket.close();
    }
  }

  /** Resolves once everything typed so far is in the project's log. */
  saved(timeoutMs = 8_000): Promise<boolean> {
    this.flush();
    if (this.snapshot.state === "saved") return Promise.resolve(true);
    return new Promise((done) => {
      const finish = (value: boolean) => {
        clearTimeout(timer);
        unsubscribe();
        done(value);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      const unsubscribe = this.subscribe(() => {
        if (this.snapshot.state === "saved") finish(true);
        else if (this.snapshot.state === "refused") finish(false);
      });
    });
  }

  destroy(): void {
    this.flush();
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.sendTimer) clearTimeout(this.sendTimer);
    window.removeEventListener("online", this.retryNow);
    window.removeEventListener("offline", this.dropped);
    window.removeEventListener("beforeunload", this.onUnload);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.dropped();
    this.awareness.destroy();
    void this.stored.destroy();
    this.doc.destroy();
  }
}
