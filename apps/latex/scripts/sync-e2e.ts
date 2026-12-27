/** Runs the sync protocol against a live server with practice sign-in. */
import WebSocket from "ws";
import * as Y from "yjs";
import { listFiles, type TextFile } from "@/lib/project/doc";
import {
  decodeServer,
  encodeClient,
  PROTOCOL,
  type ServerMessage,
  SYNC_PATH,
} from "@/lib/sync/protocol";

const base = (process.env.LATEX_E2E_URL ?? "http://localhost:3017").replace(
  /\/$/,
  "",
);
const socketUrl = `${base.replace(/^http/, "ws")}${SYNC_PATH}`;
const REMOTE = Symbol("remote");
const PATIENCE = 15_000;
/** Long enough for a wrongly forwarded update to show up. */
const SETTLE = 1_500;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function until(what: string, holds: () => boolean) {
  const deadline = Date.now() + PATIENCE;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await pause(20);
  }
}

function must(holds: boolean, complaint: string) {
  if (!holds) throw new Error(complaint);
}

class Person {
  private constructor(
    readonly name: string,
    private readonly cookie: string,
  ) {}

  static async signIn(name: string) {
    const response = await fetch(
      `${base}/practice?as=${encodeURIComponent(name)}`,
      { redirect: "manual" },
    );
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(";", 1)[0])
      .join("; ");
    must(cookie !== "", `no session for ${name} (${response.status})`);
    return new Person(name, cookie);
  }

  request(path: string, method = "GET", body?: object) {
    return fetch(`${base}${path}`, {
      method,
      redirect: "manual",
      headers: {
        cookie: this.cookie,
        origin: base,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  /** The string at `field` of a JSON answer. */
  async ask(field: string, path: string, method = "GET", body?: object) {
    const response = await this.request(path, method, body);
    const text = await response.text();
    must(
      response.ok,
      `${method} ${path}: ${response.status} ${text.slice(0, 200)}`,
    );
    const answer: unknown = JSON.parse(text);
    if (typeof answer === "object" && answer !== null)
      for (const [key, value] of Object.entries(answer))
        if (key === field && typeof value === "string") return value;
    throw new Error(`${method} ${path}: no ${field} in ${text.slice(0, 200)}`);
  }

  ticket(project: string) {
    return this.ask("ticket", `/api/projects/${project}/ticket`);
  }

  async accept(project: string, invite: string) {
    const response = await this.request(`/doc/${project}?invite=${invite}`);
    await response.arrayBuffer();
    must(
      response.status < 400,
      `${this.name} could not join: ${response.status}`,
    );
  }
}

/** One socket speaking the protocol, and nothing kept for it. */
class Wire {
  readonly heard: ServerMessage[] = [];
  closed = false;
  private readonly socket: WebSocket;

  constructor(onMessage?: (message: ServerMessage) => void) {
    this.socket = new WebSocket(socketUrl, { headers: { Origin: base } });
    this.socket.binaryType = "arraybuffer";
    this.socket.on("message", (data) => {
      if (!(data instanceof ArrayBuffer)) throw new Error("not a binary frame");
      const message = decodeServer(new Uint8Array(data));
      this.heard.push(message);
      onMessage?.(message);
    });
    this.socket.on("close", () => {
      this.closed = true;
    });
    this.socket.on("error", () => {
      this.closed = true;
    });
  }

  async greet(ticket: string, vector: Uint8Array) {
    await until(
      "the socket to open",
      () => this.closed || this.socket.readyState === WebSocket.OPEN,
    );
    must(!this.closed, "the socket closed before hello");
    this.socket.send(
      encodeClient({ type: "hello", protocol: PROTOCOL, ticket, vector }),
    );
  }

  update(n: number, body: Uint8Array) {
    if (this.socket.readyState === WebSocket.OPEN)
      this.socket.send(encodeClient({ type: "update", n, body }));
  }

  of<T extends ServerMessage["type"]>(type: T) {
    return this.heard.filter(
      (message): message is Extract<ServerMessage, { type: T }> =>
        message.type === type,
    );
  }

  async close() {
    this.socket.close();
    await until("the socket to close", () => this.closed);
  }
}

/** An editor as the protocol describes one, written from the description. */
class Editor {
  readonly doc = new Y.Doc();
  wire: Wire | null = null;
  private sent = 0;
  private acknowledged = 0;

  constructor(
    readonly person: Person,
    readonly project: string,
  ) {
    this.doc.on("update", (body: Uint8Array, origin: unknown) => {
      if (origin !== REMOTE) this.send(body);
    });
  }

  private send(body: Uint8Array) {
    if (!this.wire || this.wire.closed) return;
    this.sent++;
    this.wire.update(this.sent, body);
  }

  private hear(message: ServerMessage) {
    if (message.type === "welcome" || message.type === "update")
      Y.applyUpdate(this.doc, message.body, REMOTE);
    if (message.type === "welcome" || message.type === "resync")
      this.send(Y.encodeStateAsUpdate(this.doc, message.vector));
    if (message.type === "ack")
      this.acknowledged = Math.max(this.acknowledged, message.n);
  }

  async connect() {
    const ticket = await this.person.ticket(this.project);
    const wire = new Wire((message) => this.hear(message));
    this.sent = 0;
    this.acknowledged = 0;
    await wire.greet(ticket, Y.encodeStateVector(this.doc));
    this.wire = wire;
    await until("a welcome", () => {
      const refused = wire.of("refused")[0];
      must(!refused, `refused: ${refused?.reason} ${refused?.message}`);
      must(!wire.closed, "closed before a welcome");
      return wire.of("welcome").length > 0;
    });
    return this;
  }

  async disconnect() {
    await this.wire?.close();
    this.wire = null;
  }

  saved() {
    return until(
      `${this.person.name}'s edits to be acknowledged`,
      () => this.acknowledged >= this.sent,
    );
  }

  private get main(): TextFile {
    for (const file of listFiles(this.doc))
      if (file.kind === "text" && file.path.endsWith(".tex")) return file;
    throw new Error("the project has no .tex file");
  }

  get text() {
    return this.main.text.toString();
  }

  insert(at: number, words: string) {
    this.main.text.insert(at, words);
  }

  insertAnywhere(words: string) {
    this.insert(Math.floor(Math.random() * (this.main.text.length + 1)), words);
  }
}

const count = (text: string, words: string) => text.split(words).length - 1;

const same = (editors: Editor[]) =>
  new Set(editors.map((editor) => editor.text)).size === 1;

let failures = 0;

async function check(name: string, run: () => Promise<string | undefined>) {
  const started = Date.now();
  try {
    const detail = await run();
    console.log(
      `ok    ${name} (${Date.now() - started} ms${detail ? `, ${detail}` : ""})`,
    );
  } catch (error) {
    failures++;
    console.log(
      `FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const run = crypto.randomUUID().slice(0, 8);
const [owner, writer, reader] = await Promise.all([
  Person.signIn(`Ada ${run}`),
  Person.signIn(`Bruno ${run}`),
  Person.signIn(`Clara ${run}`),
]);
const project = await owner.ask("id", "/api/projects", "POST", {
  name: `Sync e2e ${run}`,
  template: "article",
});

const open = new Set<Editor>();
async function join(person: Person) {
  const editor = new Editor(person, project);
  open.add(editor);
  return editor.connect();
}
async function leaveAll() {
  await Promise.all([...open].map((editor) => editor.disconnect()));
  open.clear();
}

try {
  for (const [person, role] of [
    [writer, "editor"],
    [reader, "viewer"],
  ] as const) {
    const invites = `/api/projects/${project}/invites`;
    await person.accept(
      project,
      await owner.ask("token", invites, "POST", { role }),
    );
  }

  await check("random edits from four clients converge", async () => {
    const editors = await Promise.all([owner, owner, writer, writer].map(join));
    const before = editors[0].text;
    const each = 100;
    /** One character per insert: nobody can type into the middle of one. */
    const mark = (client: number, index: number) =>
      String.fromCharCode(0x4e00 + client * each + index);
    await Promise.all(
      editors.map(async (editor, client) => {
        for (let index = 0; index < each; index++) {
          editor.insertAnywhere(mark(client, index));
          await pause(8 + Math.random() * 8);
        }
      }),
    );
    await Promise.all(editors.map((editor) => editor.saved()));
    await until(
      "four identical texts with every insert",
      () => same(editors) && editors[0].text.length >= before.length + 4 * each,
    );
    await pause(300);
    must(same(editors), "the texts came apart again");
    for (const { text } of editors) {
      for (let client = 0; client < 4; client++)
        for (let index = 0; index < each; index++) {
          const found = count(text, mark(client, index));
          must(
            found === 1,
            `insert ${client}/${index} is there ${found} times`,
          );
        }
      must(
        text.replace(/[\u4e00-\u4f8f]/g, "") === before,
        "the text that was there before changed",
      );
    }
    return `${4 * each} inserts`;
  });
  await leaveAll();

  await check("edits made while disconnected merge on reconnect", async () => {
    const [ada, bruno] = await Promise.all([owner, writer].map(join));
    await ada.disconnect();
    ada.insert(0, "%offline-one\n");
    bruno.insert(0, "%online\n");
    await bruno.saved();
    ada.insert(ada.text.length, "\n%offline-two");
    must(!bruno.text.includes("offline"), "an offline edit was sent");
    await ada.connect();
    await until("both to hold everything", () => {
      const words = ["%offline-one", "%offline-two", "%online"];
      return (
        same([ada, bruno]) && words.every((word) => count(ada.text, word) === 1)
      );
    });
    return undefined;
  });
  await leaveAll();

  await check("an acknowledged edit outlives everyone leaving", async () => {
    const ada = await join(owner);
    ada.insert(0, "%acknowledged\n");
    await ada.saved();
    await leaveAll();
    const fresh = await join(writer);
    must(
      count(fresh.text, "%acknowledged") === 1,
      `found ${count(fresh.text, "%acknowledged")} times`,
    );
    return undefined;
  });
  await leaveAll();

  await check("a viewer's edit reaches nobody", async () => {
    const [ada, bruno, clara] = await Promise.all(
      [owner, writer, reader].map(join),
    );
    const role = clara.wire?.of("welcome")[0]?.role;
    must(role === "viewer", `the viewer was welcomed as ${role}`);
    clara.insert(0, "%from-the-viewer\n");
    await pause(SETTLE);
    ada.insert(0, "%after-the-viewer\n");
    await ada.saved();
    await until("an editor's edit to arrive", () =>
      bruno.text.includes("%after-the-viewer"),
    );
    const fresh = await join(owner);
    must(
      fresh.text.includes("%after-the-viewer"),
      "an editor's edit was not stored",
    );
    for (const editor of [ada, bruno, fresh])
      must(
        !editor.text.includes("%from-the-viewer"),
        "the viewer's edit was applied",
      );
    return undefined;
  });
  await leaveAll();

  await check("an update missing its dependency triggers resync", async () => {
    const watcher = await join(writer);
    const source = new Editor(owner, project);
    const wire = new Wire();
    await wire.greet(
      await owner.ticket(project),
      Y.encodeStateVector(source.doc),
    );
    await until("a welcome", () => wire.of("welcome").length > 0);
    const welcome = wire.of("welcome")[0];
    Y.applyUpdate(source.doc, welcome.body, REMOTE);
    const updates: Uint8Array[] = [];
    source.doc.on("update", (body: Uint8Array) => updates.push(body));
    source.insert(0, "%first\n");
    source.insert("%first\n".length, "%second\n");
    must(updates.length === 2, `expected two updates, got ${updates.length}`);

    const heardBefore = watcher.wire?.of("update").length ?? 0;
    wire.update(1, updates[1]);
    await until("a resync", () => wire.of("resync").length > 0);
    await pause(SETTLE);
    must(
      (watcher.wire?.of("update").length ?? 0) === heardBefore,
      "the incomplete update was forwarded",
    );
    must(wire.of("ack").length === 0, "the incomplete update was acknowledged");

    const { vector } = wire.of("resync")[0];
    wire.update(2, Y.encodeStateAsUpdate(source.doc, vector));
    await until("the whole edit to be acknowledged", () =>
      wire.of("ack").some((message) => message.n >= 2),
    );
    await until("the whole edit to reach the other", () =>
      watcher.text.includes("%first\n%second\n"),
    );
    must(watcher.text === source.text, "the two texts differ");
    await wire.close();
    return undefined;
  });
  await leaveAll();

  const real = await owner.ticket(project);
  for (const [name, ticket] of [
    ["an invented ticket", "not-a-ticket"],
    ["an empty ticket", ""],
    ["an altered ticket", (real[0] === "A" ? "B" : "A") + real.slice(1)],
  ])
    await check(`${name} is refused`, async () => {
      const wire = new Wire();
      await wire.greet(ticket, Y.encodeStateVector(new Y.Doc()));
      await until("the socket to close", () => wire.closed);
      must(wire.of("welcome").length === 0, "it was welcomed");
      const reason = wire.of("refused")[0]?.reason;
      must(reason === "ticket", `refused with ${reason ?? "no reason"}`);
      return undefined;
    });

  await check("one of ten simultaneous claims wins", async () => {
    const key = crypto.randomUUID();
    const statuses = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const response = await owner.request(
          `/api/projects/${project}/claims`,
          "POST",
          { key, holder: crypto.randomUUID() },
        );
        await response.arrayBuffer();
        return response.status;
      }),
    );
    const seen = [...statuses].sort().join(" ");
    must(statuses.filter((status) => status === 204).length === 1, seen);
    return seen;
  });
} catch (error) {
  failures++;
  console.log(
    `FAIL  setup: ${error instanceof Error ? error.message : String(error)}`,
  );
} finally {
  await leaveAll().catch(() => {});
  await check("the project is deleted", async () => {
    const response = await owner.request(`/api/projects/${project}`, "DELETE");
    must(response.ok, `status ${response.status}`);
    return undefined;
  });
}

process.exit(failures > 0 ? 1 : 0);
