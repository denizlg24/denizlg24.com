import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LogReader, parseMessage } from "./log";

const encode = (text: string) => new TextEncoder().encode(text);
const START = new Date("2026-12-29T10:00:00.000Z");
const LATER = new Date("2026-12-29T10:05:30.000Z");

const FLOW_LOG = new Uint8Array(
  readFileSync(join(import.meta.dir, "fixtures/flow-log.txt")),
);

/** A reader on a clock the test moves. */
function reader() {
  const clock = { now: START };
  return { log: new LogReader(() => clock.now), clock };
}

const outcome = (log: LogReader) => ({
  counts: { ...log.counts },
  messages: log.messages,
  stages: log.stages,
});

const outline = (log: LogReader) =>
  log.stages.map((stage) => `${stage.id} ${stage.status}`);

describe("parseMessage", () => {
  test("reads severity, id, text and a location inside the project", () => {
    expect(
      parseMessage(
        "ERROR: [Synth 8-439] module 'x' not found [/work/rtl/top.v:12]",
      ),
    ).toEqual({
      severity: "error",
      id: "Synth 8-439",
      text: "module 'x' not found",
      file: "rtl/top.v",
      line: 12,
    });
  });

  test("CRITICAL WARNING is critical", () => {
    expect(
      parseMessage("CRITICAL WARNING: [Timing 38-282] The design failed."),
    ).toEqual({
      severity: "critical",
      id: "Timing 38-282",
      text: "The design failed.",
      file: null,
      line: null,
    });
  });

  test("WARNING is a warning", () => {
    expect(
      parseMessage("WARNING: [Synth 8-7080] Parallel synthesis not used"),
    ).toEqual({
      severity: "warning",
      id: "Synth 8-7080",
      text: "Parallel synthesis not used",
      file: null,
      line: null,
    });
  });

  test("INFO is info", () => {
    expect(
      parseMessage("INFO: [Route 35-16] Router Completed Successfully"),
    ).toEqual({
      severity: "info",
      id: "Route 35-16",
      text: "Router Completed Successfully",
      file: null,
      line: null,
    });
  });

  test("a message without an id has a null id", () => {
    expect(parseMessage("ERROR: something broke")).toEqual({
      severity: "error",
      id: null,
      text: "something broke",
      file: null,
      line: null,
    });
  });

  test("ids of every shape Vivado prints are read", () => {
    const id = (value: string) => parseMessage(`ERROR: [${value}] text`)?.id;
    expect(id("DRC NSTD-1")).toBe("DRC NSTD-1");
    expect(id("Vivado_Tcl 4-383")).toBe("Vivado_Tcl 4-383");
    expect(id("USF-XSim-62")).toBe("USF-XSim-62");
  });

  test("brackets inside the text stay in the text", () => {
    expect(
      parseMessage(
        "WARNING: [Synth 8-6859] multi-driven net on pin q[3] of 'a_reg[3]/Q' [/work/top.v:9]",
      ),
    ).toEqual({
      severity: "warning",
      id: "Synth 8-6859",
      text: "multi-driven net on pin q[3] of 'a_reg[3]/Q'",
      file: "top.v",
      line: 9,
    });
  });

  test("a trailing bus range is not a location", () => {
    expect(
      parseMessage("WARNING: [Synth 8-689] width mismatch on data[15:8]"),
    ).toEqual({
      severity: "warning",
      id: "Synth 8-689",
      text: "width mismatch on data[15:8]",
      file: null,
      line: null,
    });
  });

  test("a trailing bus range after a space is not a location", () => {
    expect(
      parseMessage("WARNING: [Synth 8-689] unused bits [15:8]"),
    ).toMatchObject({ text: "unused bits [15:8]", file: null, line: null });
  });

  test("a path with spaces is a location", () => {
    expect(
      parseMessage("INFO: [Synth 8-1] ok [/work/my rtl/top.sv:3]"),
    ).toMatchObject({ text: "ok", file: "my rtl/top.sv", line: 3 });
  });

  test.each(["Fatal", "Error", "Failure"])(
    "a simulator %s line is an error without an id",
    (word) => {
      expect(parseMessage(`${word}: count is 3, expected 4`)).toEqual({
        severity: "error",
        id: null,
        text: "count is 3, expected 4",
        file: null,
        line: null,
      });
    },
  );

  test.each([
    "",
    "Command: synth_design -top blinky",
    "synth_design completed successfully",
    "Note: reset released",
    "Phase 1 Retarget",
    "# ERROR: [Common 17-39] echoed",
    "Report found 3 ERROR: lines",
    "WARNINGS: 3",
    "INFORMATION: none",
  ])("%p is not a message", (line) => {
    expect(parseMessage(line)).toBeNull();
  });
});

describe("LogReader messages", () => {
  test("starts empty", () => {
    const { log } = reader();
    expect(outcome(log)).toEqual({
      counts: { error: 0, critical: 0, warning: 0, info: 0 },
      messages: [],
      stages: [],
    });
  });

  test("counts every message by severity", () => {
    const { log } = reader();
    log.push(
      encode(
        [
          "ERROR: [A 1-1] a",
          "CRITICAL WARNING: [A 1-2] b",
          "CRITICAL WARNING: [A 1-2] c",
          "WARNING: [A 1-3] d",
          "INFO: [A 1-4] e",
          "INFO: [A 1-4] e",
          "INFO: [A 1-4] e",
          "Fatal: f",
          "plain",
          "",
        ].join("\n"),
      ),
    );
    expect(log.counts).toEqual({ error: 2, critical: 2, warning: 1, info: 3 });
  });

  test("folds identical messages and counts them", () => {
    const { log } = reader();
    log.push(encode("INFO: [A 1-4] e\nWARNING: [A 1-3] d\nINFO: [A 1-4] e\n"));
    expect(log.messages).toHaveLength(2);
    expect(log.messages).toContainEqual({
      severity: "info",
      id: "A 1-4",
      text: "e",
      file: null,
      line: null,
      count: 2,
    });
    expect(log.messages).toContainEqual({
      severity: "warning",
      id: "A 1-3",
      text: "d",
      file: null,
      line: null,
      count: 1,
    });
  });

  test("the same text on another line, id or severity is another message", () => {
    const { log } = reader();
    log.push(
      encode(
        [
          "INFO: [A 1-4] e [/work/a.v:1]",
          "INFO: [A 1-4] e [/work/a.v:2]",
          "INFO: [A 1-4] e [/work/b.v:1]",
          "INFO: [A 1-5] e [/work/a.v:1]",
          "WARNING: [A 1-4] e [/work/a.v:1]",
          "",
        ].join("\n"),
      ),
    );
    expect(log.messages.map((message) => message.count)).toEqual([
      1, 1, 1, 1, 1,
    ]);
  });

  test("an unfinished last line waits for the end", () => {
    const { log } = reader();
    log.push(encode("ERROR: [A 1-1] cut sho"));
    expect(log.counts.error).toBe(0);
    log.push(encode("rt"));
    log.end(false);
    expect(log.messages).toEqual([
      {
        severity: "error",
        id: "A 1-1",
        text: "cut short",
        file: null,
        line: null,
        count: 1,
      },
    ]);
  });
});

describe("LogReader stages", () => {
  test.each([
    "synth_design",
    "opt_design",
    "place_design",
    "phys_opt_design",
    "route_design",
    "write_bitstream",
  ])("%s runs from its command to its completion", (command) => {
    const { log, clock } = reader();
    expect(log.push(encode(`Command: ${command} -directive Explore\n`))).toBe(
      false,
    );
    expect(log.stages).toEqual([
      {
        id: command,
        status: "running",
        startedAt: START.toISOString(),
        finishedAt: null,
      },
    ]);
    clock.now = LATER;
    expect(log.push(encode(`${command} completed successfully\n`))).toBe(true);
    expect(log.stages).toEqual([
      {
        id: command,
        status: "done",
        startedAt: START.toISOString(),
        finishedAt: LATER.toISOString(),
      },
    ]);
  });

  test("a command without arguments starts a stage", () => {
    const { log } = reader();
    log.push(encode("Command: opt_design\n"));
    expect(outline(log)).toEqual(["opt_design running"]);
  });

  test("a failed command ends its stage", () => {
    const { log, clock } = reader();
    log.push(encode("Command: synth_design -top x\n"));
    clock.now = LATER;
    expect(log.push(encode("synth_design failed\n"))).toBe(true);
    expect(log.stages).toEqual([
      {
        id: "synth_design",
        status: "failed",
        startedAt: START.toISOString(),
        finishedAt: LATER.toISOString(),
      },
    ]);
  });

  test("reports are not stages", () => {
    const { log } = reader();
    expect(
      log.push(
        encode(
          "Command: report_drc -file results/drc.rpt\nreport_drc completed successfully\n",
        ),
      ),
    ).toBe(false);
    expect(log.stages).toEqual([]);
  });

  test("another command's completion does not end the running stage", () => {
    const { log } = reader();
    log.push(encode("Command: route_design\n"));
    expect(
      log.push(
        encode(
          " Verification completed successfully\nreport_drc completed successfully\n",
        ),
      ),
    ).toBe(false);
    expect(outline(log)).toEqual(["route_design running"]);
  });

  test("a completion without a start ends nothing", () => {
    const { log } = reader();
    expect(log.push(encode("synth_design completed successfully\n"))).toBe(
      false,
    );
    expect(log.stages).toEqual([]);
  });

  test("explicit marks run a stage of any name", () => {
    const { log, clock } = reader();
    expect(log.push(encode("::stage begin compile\n"))).toBe(false);
    expect(outline(log)).toEqual(["compile running"]);
    clock.now = LATER;
    expect(log.push(encode("::stage end compile\n"))).toBe(true);
    expect(log.push(encode("::stage begin simulate\n"))).toBe(false);
    expect(log.push(encode("::stage fail simulate\n"))).toBe(true);
    expect(outline(log)).toEqual(["compile done", "simulate failed"]);
    expect(log.stages[0]?.finishedAt).toBe(LATER.toISOString());
  });

  test("a push with no stage end returns false, even after an earlier end", () => {
    const { log } = reader();
    expect(
      log.push(encode("::stage begin a\n::stage end a\n::stage begin b\n")),
    ).toBe(true);
    expect(log.push(encode("INFO: [A 1-1] hello\n"))).toBe(false);
    expect(log.push(encode(""))).toBe(false);
  });

  test("the same command twice gives two stages", () => {
    const { log } = reader();
    log.push(
      encode(
        "Command: synth_design -lint\nsynth_design completed successfully\nCommand: synth_design\n",
      ),
    );
    expect(outline(log)).toEqual(["synth_design done", "synth_design running"]);
    log.push(encode("synth_design failed\n"));
    expect(outline(log)).toEqual(["synth_design done", "synth_design failed"]);
  });

  test("a successful end closes a running stage as done", () => {
    const { log, clock } = reader();
    log.push(encode("Command: route_design\n"));
    clock.now = LATER;
    log.end(true);
    expect(log.stages).toEqual([
      {
        id: "route_design",
        status: "done",
        startedAt: START.toISOString(),
        finishedAt: LATER.toISOString(),
      },
    ]);
  });

  test("a failed end fails only the running stage", () => {
    const { log } = reader();
    log.push(encode("::stage begin a\n::stage end a\n::stage begin b\n"));
    log.end(false);
    expect(outline(log)).toEqual(["a done", "b failed"]);
  });

  test("the last line counts without a newline", () => {
    const { log } = reader();
    log.push(
      encode("Command: synth_design\nsynth_design completed successfully"),
    );
    log.end(false);
    expect(outline(log)).toEqual(["synth_design done"]);
  });
});

describe("LogReader over split bytes", () => {
  const text = [
    "Command: synth_design -top ação",
    "WARNING: [Synth 8-1] módulo 'ação' 😀 日本 [/work/rtl/é.v:3]",
    "synth_design completed successfully",
    "INFO: [Synth 8-2] fim",
    "",
  ].join("\n");
  const bytes = encode(text);

  test("a line with multi-byte text is read whole", () => {
    const { log } = reader();
    log.push(bytes);
    expect(log.messages[0]).toEqual({
      severity: "warning",
      id: "Synth 8-1",
      text: "módulo 'ação' 😀 日本",
      file: "rtl/é.v",
      line: 3,
      count: 1,
    });
  });

  test("any split point gives the same outcome and one stage end", () => {
    const whole = reader().log;
    whole.push(bytes);
    for (let cut = 0; cut <= bytes.length; cut++) {
      const { log } = reader();
      const ends = [
        log.push(bytes.slice(0, cut)),
        log.push(bytes.slice(cut)),
      ].filter(Boolean);
      expect(outcome(log)).toEqual(outcome(whole));
      expect(ends).toHaveLength(1);
    }
  });

  test.each([1, 7, 4096])(
    "the real log in chunks of %d bytes gives the same outcome",
    (size) => {
      const whole = reader().log;
      whole.push(FLOW_LOG);
      whole.end(true);
      const { log } = reader();
      let ends = 0;
      for (let at = 0; at < FLOW_LOG.length; at += size) {
        if (log.push(FLOW_LOG.slice(at, at + size))) ends++;
      }
      log.end(true);
      expect(outcome(log)).toEqual(outcome(whole));
      if (size === 1) expect(ends).toBe(7);
    },
  );
});

describe("LogReader on a real build", () => {
  const log = reader().log;
  const ended = log.push(FLOW_LOG);

  test("finds the seven stages, all done", () => {
    expect(ended).toBe(true);
    expect(outline(log)).toEqual([
      "synth_design done",
      "synth_design done",
      "opt_design done",
      "place_design done",
      "phys_opt_design done",
      "route_design done",
      "write_bitstream done",
    ]);
  });

  test("counts 2 warnings and 157 infos", () => {
    expect(log.counts).toEqual({
      error: 0,
      critical: 0,
      warning: 2,
      info: 157,
    });
  });

  test("folds the 159 lines into the 134 distinct ones", () => {
    expect(log.messages).toHaveLength(134);
    expect(log.messages.reduce((sum, message) => sum + message.count, 0)).toBe(
      159,
    );
    expect(log.messages).toContainEqual({
      severity: "info",
      id: "Synth 8-6157",
      text: "synthesizing module 'blinky'",
      file: "top.sv",
      line: 1,
      count: 2,
    });
    expect(log.messages).toContainEqual({
      severity: "info",
      id: "Timing 38-35",
      text: "Done setting XDC timing constraints.",
      file: null,
      line: null,
      count: 5,
    });
  });
});

describe("what a long log may cost", () => {
  const kept = (log: LogReader, severity: string) =>
    log.messages.filter((message) => message.severity === severity).length;
  const numbered = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => `${prefix} message ${i}\n`).join(
      "",
    );

  test("ten thousand distinct errors are kept, and every one counted", () => {
    const { log } = reader();
    log.push(encode(numbered("ERROR: [Synth 8-1]", 10_000)));
    expect(kept(log, "error")).toBe(10_000);
    log.push(encode(numbered("ERROR: [Synth 8-2]", 2_500)));
    expect(kept(log, "error")).toBe(10_000);
    expect(log.counts.error).toBe(12_500);
  });

  test("five thousand distinct others are kept, and every one counted", () => {
    const { log } = reader();
    log.push(encode(numbered("WARNING: [Synth 8-1]", 4_000)));
    log.push(encode(numbered("INFO: [Synth 8-1]", 4_000)));
    log.push(encode(numbered("CRITICAL WARNING: [Synth 8-1]", 4_000)));
    expect(log.messages).toHaveLength(5_000);
    expect({ ...log.counts }).toEqual({
      error: 0,
      critical: 4_000,
      warning: 4_000,
      info: 4_000,
    });
  });

  test("a flood of warnings does not push out an error", () => {
    const { log } = reader();
    log.push(encode(numbered("WARNING: [Synth 8-1]", 8_000)));
    log.push(encode("ERROR: [Synth 8-439] module 'x' not found\n"));
    expect(kept(log, "error")).toBe(1);
  });

  test("a message already kept is still folded once the list is full", () => {
    const { log } = reader();
    log.push(encode(numbered("WARNING: [Synth 8-1]", 6_000)));
    log.push(encode("WARNING: [Synth 8-1] message 0\n"));
    const first = log.messages.find((message) => message.text === "message 0");
    expect(first?.count).toBe(2);
    expect(log.messages).toHaveLength(5_000);
  });

  test("at most five hundred stages are kept", () => {
    const { log } = reader();
    const stage = "Command: opt_design\nopt_design completed successfully\n";
    log.push(encode(stage.repeat(1_200)));
    log.end(true);
    expect(log.stages.length).toBeGreaterThan(0);
    expect(log.stages.length).toBeLessThanOrEqual(500);
  });

  test.each([
    ["spaces", " ".repeat(2_000)],
    ["spaces before a bracket", `ERROR: x${" ".repeat(2_000)}[`],
    ["spaces before an id", `WARNING:${" ".repeat(2_000)}x`],
    ["spaces inside a message", `INFO: [A 1-1] a${" ".repeat(2_000)}b`],
  ])(
    "four megabytes of lines padded with %s are read in time",
    (_n, line) => {
      const { log } = reader();
      const text = encode(
        `${line}\n`.repeat(Math.ceil((4 * 1024 * 1024) / line.length)),
      );
      const start = performance.now();
      for (let from = 0; from < text.length; from += 65_536) {
        log.push(text.subarray(from, from + 65_536));
      }
      log.end(true);
      expect(performance.now() - start).toBeLessThan(2_500);
    },
    60_000,
  );

  test("one line of four megabytes, in small pieces, is read in time", () => {
    const { log } = reader();
    const piece = encode(" ".repeat(4_096));
    const start = performance.now();
    for (let turn = 0; turn < 1_024; turn++) log.push(piece);
    log.push(encode("\nERROR: [A 1-1] after\n"));
    expect(performance.now() - start).toBeLessThan(2_500);
    expect(log.counts.error).toBe(1);
  }, 60_000);
});
