import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VivadoTerminal } from "@repo/schemas/cloud";
import { AgentError } from "./errors";
import { OutputBuffer, Terminals } from "./terminals";
import { FakeTmux } from "./terminals.test-util";

const HALF_PAIR =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Reads on from `after` until nothing is left. */
function drain(buffer: OutputBuffer, after: number) {
  const pages: string[] = [];
  let cursor = after;
  for (let turn = 0; turn < 10_000; turn++) {
    const page = buffer.read(cursor);
    if (page.data === "") return { pages, cursor };
    pages.push(page.data);
    cursor = page.cursor;
  }
  throw new Error("reading never ends");
}

const never = () => new AbortController().signal;

describe("OutputBuffer", () => {
  test("is empty at first", () => {
    const buffer = new OutputBuffer();
    expect(buffer.read(0)).toEqual({
      cursor: buffer.end,
      truncated: false,
      data: "",
    });
  });

  test("reads everything from the beginning", () => {
    const buffer = new OutputBuffer();
    buffer.push("hello ");
    buffer.push("world");
    expect(buffer.read(0)).toEqual({
      cursor: buffer.end,
      truncated: false,
      data: "hello world",
    });
  });

  test("reading on gives each push exactly once", () => {
    const buffer = new OutputBuffer();
    let cursor = 0;
    let seen = "";
    for (const text of ["one", "", "dois ação", "😀", "\r\n"]) {
      buffer.push(text);
      const page = buffer.read(cursor);
      expect(page.truncated).toBe(false);
      expect(page.data).toBe(text);
      seen += page.data;
      cursor = page.cursor;
    }
    expect(seen).toBe("onedois ação😀\r\n");
    expect(buffer.read(cursor)).toEqual({ cursor, truncated: false, data: "" });
  });

  test("a cursor inside a push continues from there", () => {
    const buffer = new OutputBuffer();
    buffer.push("ab");
    const { cursor } = buffer.read(0);
    buffer.push("cd");
    buffer.push("ef");
    expect(buffer.read(cursor).data).toBe("cdef");
  });

  test("a cursor beyond the end starts over", () => {
    const buffer = new OutputBuffer();
    buffer.push("fresh");
    expect(buffer.read(buffer.end + 50)).toEqual({
      cursor: buffer.end,
      truncated: true,
      data: "fresh",
    });
  });

  test("a cursor from before a restarted buffer starts over", () => {
    const buffer = new OutputBuffer(1_000);
    expect(buffer.end).toBe(1_000);
    buffer.push("fresh");
    expect(buffer.read(400)).toEqual({
      cursor: buffer.end,
      truncated: true,
      data: "fresh",
    });
    expect(buffer.read(1_000)).toMatchObject({
      truncated: false,
      data: "fresh",
    });
  });

  test("a reader left too far behind gets what is kept", () => {
    const buffer = new OutputBuffer();
    buffer.push("start");
    const { cursor } = buffer.read(0);
    const block = `${"0123456789abcde".repeat(4_369)}\n`;
    let all = "start";
    for (let index = 0; index < 1_000; index++) {
      buffer.push(block);
      all += block;
    }
    const page = buffer.read(cursor);
    expect(page.truncated).toBe(true);
    const { pages } = drain(buffer, page.cursor);
    const kept = page.data + pages.join("");
    expect(kept.length).toBeGreaterThan(block.length);
    expect(all.endsWith(kept)).toBe(true);
  });

  test.each(["", "a", "ab"])(
    "a large backlog after %p comes in pages of whole characters",
    (prefix) => {
      const buffer = new OutputBuffer();
      const text = prefix + "😀".repeat(400_000);
      buffer.push(text);
      const { pages } = drain(buffer, 0);
      expect(pages.length).toBeGreaterThan(1);
      expect(pages.filter((page) => HALF_PAIR.test(page))).toEqual([]);
      expect(text.endsWith(pages.join(""))).toBe(true);
    },
  );

  test("many small pushes come back whole", () => {
    const buffer = new OutputBuffer();
    let text = "";
    for (let index = 0; index < 5_000; index++) {
      buffer.push(`${index} é\n`);
      text += `${index} é\n`;
    }
    expect(drain(buffer, 0).pages.join("")).toBe(text);
  });
});

describe("OutputBuffer.wait", () => {
  const timed = async (promise: Promise<void>) => {
    const start = performance.now();
    await promise;
    return performance.now() - start;
  };

  test("ends on a push", async () => {
    const buffer = new OutputBuffer();
    const waiting = timed(buffer.wait(4_000, never()));
    setTimeout(() => buffer.push("x"), 30);
    expect(await waiting).toBeLessThan(2_000);
    expect(buffer.read(0).data).toBe("x");
  });

  test("ends every reader's wait", async () => {
    const buffer = new OutputBuffer();
    const waiting = timed(
      Promise.all([
        buffer.wait(4_000, never()),
        buffer.wait(4_000, never()),
      ]).then(() => undefined),
    );
    buffer.push("x");
    expect(await waiting).toBeLessThan(2_000);
  });

  test("ends on its timeout", async () => {
    const elapsed = await timed(new OutputBuffer().wait(80, never()));
    expect(elapsed).toBeGreaterThanOrEqual(70);
    expect(elapsed).toBeLessThan(2_000);
  });

  test("ends on an abort, before or during the wait", async () => {
    const controller = new AbortController();
    const waiting = timed(new OutputBuffer().wait(4_000, controller.signal));
    setTimeout(() => controller.abort(), 30);
    expect(await waiting).toBeLessThan(2_000);
    expect(
      await timed(new OutputBuffer().wait(4_000, controller.signal)),
    ).toBeLessThan(2_000);
  });
});

describe("Terminals", () => {
  const base = mkdtempSync(join(tmpdir(), "vivado-terminals-"));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  let root = "";
  let tclWork = "";
  let tmux = new FakeTmux();
  let running: Terminals[] = [];
  let snapshots: string[][] = [];
  let snapshot = async (_project: string, destination: string) => {
    mkdirSync(destination, { recursive: true });
    writeFileSync(join(destination, "top.v"), "module top;");
  };
  const copy = snapshot;

  beforeEach(() => {
    root = mkdtempSync(join(base, "run-"));
    tclWork = join(root, "tcl-work");
    mkdirSync(tclWork);
    tmux = new FakeTmux();
    snapshots = [];
    snapshot = copy;
  });
  afterEach(() => {
    for (const terminals of running) terminals.stop();
    running = [];
  });

  const statePath = () => join(root, "terminals.json");
  const work = () => readdirSync(tclWork).sort();

  function open(): Terminals {
    const terminals = new Terminals({
      containers: tmux.containers,
      run: tmux.run,
      statePath: statePath(),
      tclWork,
      snapshot: async (project, destination) => {
        snapshots.push([project, destination]);
        await snapshot(project, destination);
      },
      idleMs: 3_600_000,
      log: () => {},
    });
    running.push(terminals);
    return terminals;
  }

  async function started(): Promise<Terminals> {
    const terminals = open();
    await terminals.start();
    return terminals;
  }

  /** The directory tmux was told to open the session in. */
  function opened(terminal: VivadoTerminal): string | undefined {
    return tmux.sessions.get(terminal.id)?.directory;
  }

  test("a Tcl console works on a copy of the project of its own", async () => {
    const terminals = await started();
    const one = await terminals.create({ kind: "tcl", projectId: "p" }, null);
    const two = await terminals.create({ kind: "tcl", projectId: "p" }, null);
    expect(one.id).not.toBe(two.id);
    expect(snapshots).toEqual([
      ["p", join(tclWork, one.id)],
      ["p", join(tclWork, two.id)],
    ]);
    expect(opened(one)).toBe(`/work/${one.id}`);
    expect(opened(two)).toBe(`/work/${two.id}`);
    expect(readFileSync(join(tclWork, one.id, "top.v"), "utf8")).toBe(
      "module top;",
    );
  });

  test("a shell opens in the project itself, without a copy", async () => {
    const terminals = await started();
    const shell = await terminals.create(
      { kind: "shell", projectId: "p" },
      null,
    );
    expect(opened(shell)).toBe("/work/p");
    expect(snapshots).toEqual([]);
    expect(work()).toEqual([]);
  });

  test("closing a console deletes its copy and no other", async () => {
    const terminals = await started();
    const one = await terminals.create({ kind: "tcl", projectId: "p" }, null);
    const two = await terminals.create({ kind: "tcl", projectId: "p" }, null);
    await terminals.close(one.id);
    expect(work()).toEqual([two.id]);
    expect(terminals.list().map((terminal) => terminal.id)).toEqual([two.id]);
  });

  test("a snapshot that fails leaves no directory and no record", async () => {
    const terminals = await started();
    snapshot = async (_project, destination) => {
      mkdirSync(destination, { recursive: true });
      writeFileSync(join(destination, "half.v"), "");
      throw new Error("no space left on device");
    };
    await expect(
      terminals.create({ kind: "tcl", projectId: "p" }, null),
    ).rejects.toThrow();
    expect(work()).toEqual([]);
    expect(terminals.list()).toEqual([]);
    expect([...tmux.sessions.keys()]).toEqual([]);
    expect((await started()).list()).toEqual([]);
  });

  test("start keeps open consoles and clears copies nobody has", async () => {
    const first = await started();
    const kept = await first.create({ kind: "tcl", projectId: "p" }, null);
    first.stop();
    for (const name of ["0123456789ab", "ba9876543210"]) {
      mkdirSync(join(tclWork, name));
      writeFileSync(join(tclWork, name, "top.v"), "");
    }
    const second = await started();
    expect(second.list().map((terminal) => terminal.id)).toEqual([kept.id]);
    expect(work()).toEqual([kept.id]);
  });

  test("with an unreadable state nothing is removed", async () => {
    const first = await started();
    const kept = await first.create({ kind: "tcl", projectId: "p" }, null);
    first.stop();
    mkdirSync(join(tclWork, "0123456789ab"));
    writeFileSync(statePath(), "{{ half");
    tmux.removed.length = 0;
    await started();
    expect(tmux.removed).toEqual([]);
    expect(work()).toEqual(["0123456789ab", kept.id].sort());
    expect(existsSync(join(tclWork, kept.id, "top.v"))).toBe(true);
  });

  test("start survives a first sweep that fails", async () => {
    const first = await started();
    const kept = await first.create({ kind: "tcl", projectId: "p" }, null);
    first.stop();
    tmux.down = true;
    const second = await started();
    expect(second.list().map((terminal) => terminal.id)).toEqual([kept.id]);
    expect(work()).toEqual([kept.id]);
  });

  test("requireTcl gives a Tcl console and nothing else", async () => {
    const terminals = await started();
    const tcl = await terminals.create({ kind: "tcl", projectId: "p" }, null);
    const shell = await terminals.create({ kind: "shell" }, null);
    expect(terminals.requireTcl(tcl.id)).toEqual(tcl);
    for (const id of [shell.id, "0123456789ab"]) {
      let error: unknown = null;
      try {
        terminals.requireTcl(id);
      } catch (reason) {
        error = reason;
      }
      expect(error).toBeInstanceOf(AgentError);
      expect(error).toMatchObject({ status: 404 });
    }
  });
});
