import { describe, expect, test } from "bun:test";
import {
  CODING_RUN_TERMINAL_PAGE_CHARS,
  type RunnerTerminalInputResponse,
  type RunnerTerminalRequest,
  runnerTerminalRequestSchema,
  type TerminalInputEvent,
} from "@repo/schemas";
import type { StdinAttach } from "./engine";
import { silentLogger } from "./log";
import {
  isTerminalReport,
  pumpInput,
  stripTerminal,
  TerminalSink,
} from "./terminal";

const RUN_ID = "6720f0a1b2c3d4e5f6a7b8c9";
const NAME = `agent-run-${RUN_ID}`;

/** A stdin attach whose writes, exclusive or not, never interleave. */
function serialisedAttach(write: (data: string) => Promise<void>): StdinAttach {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };
  return {
    write: (data) => enqueue(() => write(data)),
    exclusive: (work) => enqueue(() => work(write)),
    close: () => {},
  };
}

function recordingWeb() {
  const requests: RunnerTerminalRequest[] = [];
  return {
    requests,
    web: {
      terminal: async (runId: string, request: RunnerTerminalRequest) => {
        expect(runId).toBe(RUN_ID);
        requests.push(request);
      },
    },
  };
}

function expectContiguous(requests: RunnerTerminalRequest[], whole: string) {
  for (const request of requests) {
    expect(() => runnerTerminalRequestSchema.parse(request)).not.toThrow();
  }
  const chunks = requests.flatMap((request) => request.chunks);
  let offset = 0;
  for (const chunk of chunks) {
    expect(chunk.offset).toBe(offset);
    offset += chunk.data.length;
  }
  expect(chunks.map((chunk) => chunk.data).join("")).toBe(whole);
}

describe("TerminalSink", () => {
  test("posts what was added as chunks contiguous from offset 0", async () => {
    const { web, requests } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    const pieces = [
      "\u001b[2J\u001b[H",
      "╭─ Claude Code ─╮\r\n",
      "héllo 🙂 wörld\r\n",
      "> ",
    ];
    for (const piece of pieces) sink.add(piece);
    await sink.close();
    expectContiguous(requests, pieces.join(""));
  });

  test("offsets count UTF-16 code units", async () => {
    const { web, requests } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    sink.add("🙂🙂");
    await sink.flush();
    sink.add("x");
    await sink.close();
    const chunks = requests.flatMap((request) => request.chunks);
    const last = chunks.at(-1);
    // Two astral characters are four UTF-16 units, so "x" starts at 4.
    expect(last?.offset).toBe(4);
    expect(last?.data.endsWith("x")).toBe(true);
    expectContiguous(requests, "🙂🙂x");
  });

  test("a flush in the middle does not break the offsets", async () => {
    const { web, requests } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    sink.add("first\r\n");
    await sink.flush();
    expect(
      requests.flatMap((request) => request.chunks).length,
    ).toBeGreaterThan(0);
    sink.add("second\r\n");
    sink.add("third\r\n");
    await sink.close();
    expectContiguous(requests, "first\r\nsecond\r\nthird\r\n");
  });

  test("large output is split into chunks web accepts", async () => {
    const { web, requests } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    const line = `${"0123456789".repeat(12)}\r\n`;
    const whole = line.repeat(10_000);
    sink.add(whole);
    await sink.close();
    for (const chunk of requests.flatMap((request) => request.chunks)) {
      expect(chunk.data.length).toBeGreaterThan(0);
      expect(chunk.data.length).toBeLessThanOrEqual(
        CODING_RUN_TERMINAL_PAGE_CHARS,
      );
    }
    expectContiguous(requests, whole);
  });

  test("nothing added posts nothing", async () => {
    const { web, requests } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    sink.add("");
    await sink.close();
    expect(requests.flatMap((request) => request.chunks)).toEqual([]);
  });
});

describe("pumpInput", () => {
  function setup(
    batches: TerminalInputEvent[][],
    options: { failWrite?: string } = {},
  ) {
    const writes: string[] = [];
    const attempted: string[] = [];
    const resizes: Array<[string, number, number]> = [];
    let ownerInputs = 0;
    let active = true;
    const controller = new AbortController();
    let call = 0;
    const deps = {
      runId: RUN_ID,
      name: NAME,
      web: {
        terminalInput: async (
          runId: string,
          signal?: AbortSignal,
        ): Promise<RunnerTerminalInputResponse> => {
          expect(runId).toBe(RUN_ID);
          const batch = batches[call];
          call += 1;
          if (batch !== undefined) return { events: batch, live: true };
          active = false;
          controller.abort();
          if (signal !== undefined && !signal.aborted) {
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          }
          return { events: [], live: false };
        },
      },
      docker: {
        resize: async (name: string, cols: number, rows: number) => {
          resizes.push([name, cols, rows]);
        },
      },
      attach: serialisedAttach(async (data: string) => {
        attempted.push(data);
        if (data === options.failWrite) throw new Error("socket closed");
        writes.push(data);
      }),
      active: () => active,
      signal: controller.signal,
      onOwnerInput: () => {
        ownerInputs += 1;
      },
      sleep: (ms: number) =>
        new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 2))),
      log: silentLogger,
    };
    return {
      deps,
      writes,
      attempted,
      resizes,
      ownerInputs: () => ownerInputs,
    };
  }

  test("writes typed input to stdin in order, across pulls", async () => {
    const pump = setup([
      [
        { kind: "input", data: "fix the bug" },
        { kind: "input", data: "\r" },
      ],
      [{ kind: "input", data: "y" }],
    ]);
    await pumpInput(pump.deps);
    expect(pump.writes).toEqual(["fix the bug", "\r", "y"]);
  });

  test("resize events resize the container", async () => {
    const pump = setup([
      [
        { kind: "resize", cols: 100, rows: 30 },
        { kind: "input", data: "a" },
        { kind: "resize", cols: 80, rows: 24 },
      ],
    ]);
    await pumpInput(pump.deps);
    expect(pump.resizes).toContainEqual([NAME, 100, 30]);
    expect(pump.resizes).toContainEqual([NAME, 80, 24]);
    const order = pump.resizes.filter(
      ([, cols]) => cols === 100 || cols === 80,
    );
    expect(order.map(([, cols]) => cols)).toEqual([100, 80]);
    expect(pump.writes).toEqual(["a"]);
  });

  test("typed input is reported as owner input", async () => {
    const pump = setup([
      [
        { kind: "input", data: "a" },
        { kind: "input", data: "b" },
      ],
    ]);
    await pumpInput(pump.deps);
    expect(pump.ownerInputs()).toBeGreaterThanOrEqual(1);
  });

  test("terminal reports reach stdin but are not owner input", async () => {
    const pump = setup([
      [
        { kind: "input", data: "\u001b[I" },
        { kind: "input", data: "\u001b[12;40R" },
        { kind: "input", data: "\u001b]11;rgb:0000/0000/0000\u0007" },
      ],
    ]);
    await pumpInput(pump.deps);
    expect(pump.writes).toEqual([
      "\u001b[I",
      "\u001b[12;40R",
      "\u001b]11;rgb:0000/0000/0000\u0007",
    ]);
    expect(pump.ownerInputs()).toBe(0);
  });

  test("a resize alone is not owner input", async () => {
    const pump = setup([[{ kind: "resize", cols: 100, rows: 30 }]]);
    await pumpInput(pump.deps);
    expect(pump.ownerInputs()).toBe(0);
  });

  test("an input that fails to apply is lost, not retried, and the rest still go", async () => {
    const pump = setup(
      [
        [
          { kind: "input", data: "lost" },
          { kind: "input", data: "kept" },
        ],
        [{ kind: "input", data: "later" }],
      ],
      { failWrite: "lost" },
    );
    await pumpInput(pump.deps);
    expect(pump.attempted.filter((data) => data === "lost")).toHaveLength(1);
    expect(pump.writes).toEqual(["kept", "later"]);
  });

  test("returns once the run is no longer active", async () => {
    const pump = setup([]);
    await pumpInput(pump.deps);
    expect(pump.writes).toEqual([]);
  });
});

describe("isTerminalReport", () => {
  const ESC = "\u001b";
  const BEL = "\u0007";
  const ST = `${ESC}\\`;

  const reports: Array<[string, string]> = [
    ["focus in", `${ESC}[I`],
    ["focus out", `${ESC}[O`],
    ["DA", `${ESC}[?1;2c`],
    ["DA with more parameters", `${ESC}[?62;22;52c`],
    ["DA2", `${ESC}[>0;276;0c`],
    ["cursor position", `${ESC}[12;40R`],
    ["DECRQM", `${ESC}[?2004;2$y`],
    ["OSC 10 ending in BEL", `${ESC}]10;rgb:ffff/ffff/ffff${BEL}`],
    ["OSC 11 ending in BEL", `${ESC}]11;rgb:1e1e/1e1e/2e2e${BEL}`],
    ["OSC 10 ending in ST", `${ESC}]10;rgb:ffff/ffff/ffff${ST}`],
    ["OSC 11 ending in ST", `${ESC}]11;rgb:0000/0000/0000${ST}`],
    ["several reports in one write", `${ESC}[I${ESC}[?1;2c${ESC}[12;40R`],
    [
      "colour replies back to back",
      `${ESC}]10;rgb:ffff/ffff/ffff${BEL}${ESC}]11;rgb:0000/0000/0000${ST}`,
    ],
  ];

  for (const [name, data] of reports) {
    test(`${name} is a report`, () => {
      expect(isTerminalReport(data)).toBe(true);
    });
  }

  const typing: Array<[string, string]> = [
    ["a letter", "a"],
    ["a word", "hello"],
    ["Enter", "\r"],
    ["arrow up", `${ESC}[A`],
    ["arrow down", `${ESC}[B`],
    ["Escape", ESC],
    ["Ctrl-C", "\u0003"],
    ["typing then a report", `y${ESC}[I`],
    ["a report then typing", `${ESC}[12;40Rhello`],
    ["a report then Enter", `${ESC}[O\r`],
  ];

  for (const [name, data] of typing) {
    test(`${name} is not a report`, () => {
      expect(isTerminalReport(data)).toBe(false);
    });
  }
});

describe("stripTerminal", () => {
  const ESC = "\u001b";

  test("plain text is unchanged", () => {
    expect(stripTerminal("hello world")).toBe("hello world");
    expect(stripTerminal("héllo 🙂")).toBe("héllo 🙂");
  });

  test("SGR colours are removed", () => {
    expect(stripTerminal(`${ESC}[31mred${ESC}[0m plain`)).toBe("red plain");
    expect(stripTerminal(`${ESC}[1;38;5;208mbold${ESC}[m`)).toBe("bold");
  });

  test("cursor movement and screen clears are removed", () => {
    expect(stripTerminal(`${ESC}[2J${ESC}[Hhello${ESC}[3;5H`)).toBe("hello");
  });

  test("private modes are removed", () => {
    expect(stripTerminal(`${ESC}[?25lhi${ESC}[?25h${ESC}[?2004h`)).toBe("hi");
  });

  test("OSC sequences are removed, BEL- or ST-terminated", () => {
    expect(stripTerminal(`${ESC}]0;Claude Code\u0007text`)).toBe("text");
    expect(
      stripTerminal(`${ESC}]8;;https://x.dev${ESC}\\link${ESC}]8;;${ESC}\\`),
    ).toBe("link");
  });

  test("an error between escapes comes through readable", () => {
    expect(
      stripTerminal(
        `${ESC}[?25l${ESC}[31mError:${ESC}[39m ${ESC}[1mENOSPC${ESC}[22m no space left`,
      ),
    ).toBe("Error: ENOSPC no space left");
  });
});

describe("TerminalSink.tail", () => {
  const ESC = "\u001b";

  test("is empty before anything is posted", () => {
    const { web } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    expect(sink.tail()).toBe("");
  });

  test("is the visible text of short output", async () => {
    const { web } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    sink.add(`${ESC}[2J${ESC}[H`);
    sink.add(`${ESC}[31mError:${ESC}[0m boom`);
    await sink.close();
    expect(sink.tail()).toBe("Error: boom");
  });

  test("keeps at most the last 4 KB of visible output", async () => {
    const { web } = recordingWeb();
    const sink = new TerminalSink(RUN_ID, web, silentLogger);
    let visible = "";
    for (let line = 0; line < 2_000; line += 1) {
      const text = `line ${String(line).padStart(5, "0")} of output `;
      sink.add(`${ESC}[32m${text}${ESC}[0m`);
      visible += text;
    }
    sink.add("THE END");
    visible += "THE END";
    await sink.close();
    const tail = sink.tail();
    expect(tail.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(tail, "utf8")).toBeLessThanOrEqual(4096);
    expect(tail).not.toContain(ESC);
    expect(visible.endsWith(tail)).toBe(true);
    expect(tail.endsWith("THE END")).toBe(true);
  });
});
