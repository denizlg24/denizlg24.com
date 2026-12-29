import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VivadoMetrics, VivadoUtilization } from "@repo/schemas/cloud";
import {
  collectMetrics,
  parsePower,
  parseRules,
  parseTiming,
  parseUnrouted,
  parseUtilization,
  readHeader,
} from "./reports";

const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, `fixtures/${name}.txt`), "utf8");

const SYNTH_TIMING = fixture("synth_timing");
const ROUTE_TIMING = fixture("route_timing");
const SYNTH_UTIL = fixture("synth_utilization");
const ROUTE_UTIL = fixture("route_utilization");
const HIER_UTIL = fixture("synth_utilization_hier");
const POWER = fixture("power");
const DRC = fixture("drc");
const METHODOLOGY = fixture("methodology");
const LINT = fixture("lint");
const ROUTE_STATUS = fixture("route_status");

/** Fails when the fixture no longer holds what a variant is built from. */
function swap(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`not in the fixture: ${from}`);
  return text.replace(from, () => to);
}

const withState = (text: string, state: string) =>
  text.replace(/^(\| Design State\s*: ).*$/m, `$1${state}`);

describe("readHeader", () => {
  test.each([
    ["synth_timing", "report_timing_summary", "synth"],
    ["route_timing", "report_timing_summary", "route"],
    ["synth_utilization", "report_utilization", "synth"],
    ["synth_utilization_hier", "report_utilization", "synth"],
    ["route_utilization", "report_utilization", "route"],
    ["power", "report_power", "route"],
    ["drc", "report_drc", "route"],
    ["methodology", "report_methodology", "route"],
    ["lint", "report_lint", null],
    ["route_status", "report_route_status", "route"],
  ] as const)("%s.txt is %s at %p", (name, command, state) => {
    expect(readHeader(fixture(name))).toEqual({ command, state });
  });

  test.each([
    ["Synthesized", "synth"],
    ["Placed", "place"],
    ["Fully Placed", "place"],
    ["Routed", "route"],
    ["Fully Routed", "route"],
  ] as const)("design state %s is %s", (printed, state) => {
    expect(readHeader(withState(DRC, printed))?.state).toBe(state);
  });

  test("a report without a design state has none", () => {
    const text = DRC.replace(/^\| Design State.*\n/m, "");
    expect(readHeader(text)).toEqual({ command: "report_drc", state: null });
  });

  test.each([
    "",
    "hello\nworld\n",
    "Command: synth_design -top blinky\nsynth_design completed successfully\n",
    "module blinky(input clk);\nendmodule\n",
  ])("%p is not a report", (text) => {
    expect(readHeader(text)).toBeNull();
  });
});

/** The figures' cells, each right-aligned under its heading. */
interface Cells {
  wns?: string;
  tns?: string;
  setupFailing?: string;
  whs?: string;
  ths?: string;
  holdFailing?: string;
  wpws?: string;
}

const HEADINGS: Record<keyof Cells, string> = {
  wns: "WNS(ns)",
  tns: "TNS(ns)",
  setupFailing: "TNS Failing Endpoints",
  whs: "WHS(ns)",
  ths: "THS(ns)",
  holdFailing: "THS Failing Endpoints",
  wpws: "WPWS(ns)",
};
const CELL_NAMES = [
  "wns",
  "tns",
  "setupFailing",
  "whs",
  "ths",
  "holdFailing",
  "wpws",
] as const satisfies readonly (keyof Cells)[];

function writeCells(heading: string, row: string, cells: Cells): string {
  let out = row;
  for (const name of CELL_NAMES) {
    const value = cells[name];
    if (value === undefined) continue;
    const end = heading.indexOf(HEADINGS[name]) + HEADINGS[name].length;
    const width = Math.max(value.length, HEADINGS[name].length);
    out = out.slice(0, end - width) + value.padStart(width) + out.slice(end);
  }
  return out;
}

/** The lines of a titled section of the timing report: its heading, rule and rows. */
function table(lines: readonly string[], title: string, headingStart: RegExp) {
  const titled = lines.indexOf(`| ${title}`);
  const heading = lines.findIndex(
    (line, index) => index > titled && headingStart.test(line),
  );
  if (titled < 0 || heading < 0) throw new Error(`no ${title} in the fixture`);
  return { heading, row: heading + 2 };
}

const at = (lines: readonly string[], index: number): string => {
  const line = lines[index];
  if (line === undefined) throw new Error(`no line ${index}`);
  return line;
};

function withSummary(text: string, cells: Cells): string {
  const lines = text.split("\n");
  const { heading, row } = table(lines, "Design Timing Summary", /^ +WNS/);
  lines[row] = writeCells(at(lines, heading), at(lines, row), cells);
  return lines.join("\n");
}

interface Clock {
  /** Indented two spaces a level when generated. */
  name: string;
  periodNs: number;
  cells: Cells;
}

/** Rewrites the clock and intra-clock tables for these clocks, widening the name column as Vivado does. */
function withClocks(text: string, clocks: readonly Clock[]): string {
  const lines = text.split("\n");
  const width = Math.max(
    "sys_clk".length,
    ...clocks.map((clock) => clock.name.length),
  );
  const widen = (line: string) =>
    line.slice(0, 7) + " ".repeat(width - 7) + line.slice(7);

  const intra = table(lines, "Intra Clock Table", /^Clock/);
  const intraRow = at(lines, intra.row).slice("sys_clk".length);
  const heading = widen(at(lines, intra.heading));
  lines.splice(
    intra.heading,
    3,
    heading,
    widen(at(lines, intra.heading + 1)),
    ...clocks.map((clock) =>
      writeCells(heading, clock.name.padEnd(width) + intraRow, clock.cells),
    ),
  );

  const summary = table(lines, "Clock Summary", /^Clock/);
  lines.splice(
    summary.heading,
    3,
    widen(at(lines, summary.heading)),
    widen(at(lines, summary.heading + 1)),
    ...clocks.map((clock) => {
      const waveform = `{0.000 ${(clock.periodNs / 2).toFixed(3)}}`;
      const frequency = (1000 / clock.periodNs).toFixed(3);
      return `${clock.name.padEnd(width + 2)}${waveform.padEnd(19)}${clock.periodNs.toFixed(3).padEnd(16)}${frequency.padEnd(16)}`;
    }),
  );
  return lines.join("\n");
}

const PULSE_WIDTH_ONLY: Cells = {
  wns: "",
  tns: "",
  setupFailing: "",
  whs: "",
  ths: "",
  holdFailing: "",
};

/** The totals beside the failing counts, which `Cells` leaves alone. */
const blankTotals = (text: string, name: string) =>
  text
    .split("\n")
    .map((line) =>
      line.startsWith(name) && / {60}/.test(line)
        ? line.replace(/ 24(?= )/g, "   ")
        : line,
    )
    .join("\n");

describe("parseTiming", () => {
  test("reads the synthesis estimate", () => {
    const timing = parseTiming(SYNTH_TIMING);
    expect(timing).toMatchObject({
      wnsNs: 7.096,
      tnsNs: 0,
      setupFailing: 0,
      whsNs: 0.213,
      thsNs: 0,
      holdFailing: 0,
      wpwsNs: 4.5,
      clocks: [{ name: "sys_clk", periodNs: 10, wnsNs: 7.096 }],
    });
    expect(timing?.clocks[0]?.fmaxMhz).toBeCloseTo(1000 / (10 - 7.096), 1);
  });

  test("reads the routed timing", () => {
    const timing = parseTiming(ROUTE_TIMING);
    expect(timing).toMatchObject({
      wnsNs: 7.324,
      tnsNs: 0,
      setupFailing: 0,
      whsNs: 0.324,
      thsNs: 0,
      holdFailing: 0,
      wpwsNs: 4.5,
      clocks: [{ name: "sys_clk", periodNs: 10, wnsNs: 7.324 }],
    });
    expect(timing?.clocks[0]?.fmaxMhz).toBeCloseTo(1000 / (10 - 7.324), 1);
  });

  test("reads negative slacks and failing endpoints", () => {
    const text = withSummary(ROUTE_TIMING, {
      wns: "-2.500",
      tns: "-12345.678",
      setupFailing: "1042",
      whs: "-0.051",
      ths: "-0.102",
      holdFailing: "2",
      wpws: "-0.155",
    });
    expect(parseTiming(text)).toMatchObject({
      wnsNs: -2.5,
      tnsNs: -12345.678,
      setupFailing: 1042,
      whsNs: -0.051,
      thsNs: -0.102,
      holdFailing: 2,
      wpwsNs: -0.155,
    });
  });

  test("an unconstrained design has null slacks and no failures", () => {
    const text = withClocks(
      withSummary(ROUTE_TIMING, {
        wns: "NA",
        tns: "NA",
        setupFailing: "NA",
        whs: "NA",
        ths: "NA",
        holdFailing: "NA",
        wpws: "NA",
      }),
      [],
    );
    expect(parseTiming(text)).toEqual({
      wnsNs: null,
      tnsNs: null,
      setupFailing: 0,
      whsNs: null,
      thsNs: null,
      holdFailing: 0,
      wpwsNs: null,
      clocks: [],
    });
  });

  test("NA setup leaves the hold figures alone", () => {
    const text = withSummary(ROUTE_TIMING, {
      wns: "NA",
      tns: "NA",
      setupFailing: "NA",
    });
    expect(parseTiming(text)).toMatchObject({
      wnsNs: null,
      tnsNs: null,
      setupFailing: 0,
      whsNs: 0.324,
      thsNs: 0,
      holdFailing: 0,
      wpwsNs: 4.5,
    });
  });

  test("a clock that misses timing has an fmax below its frequency", () => {
    const text = withClocks(ROUTE_TIMING, [
      { name: "sys_clk", periodNs: 10, cells: { wns: "-2.500" } },
    ]);
    expect(parseTiming(text)?.clocks).toEqual([
      { name: "sys_clk", periodNs: 10, wnsNs: -2.5, fmaxMhz: 80 },
    ]);
  });

  test("a clock that just meets timing runs at its own frequency", () => {
    const text = withClocks(ROUTE_TIMING, [
      { name: "sys_clk", periodNs: 8, cells: { wns: "0.000" } },
    ]);
    expect(parseTiming(text)?.clocks).toEqual([
      { name: "sys_clk", periodNs: 8, wnsNs: 0, fmaxMhz: 125 },
    ]);
  });

  test("lists generated clocks by name, at any depth", () => {
    const text = withClocks(ROUTE_TIMING, [
      { name: "sys_clk", periodNs: 10, cells: { wns: "7.500" } },
      { name: "  clk_out1_clk_wiz_0", periodNs: 5, cells: { wns: "1.000" } },
      { name: "    clk_div2", periodNs: 20, cells: { wns: "-5.000" } },
    ]);
    expect(parseTiming(text)?.clocks).toEqual([
      { name: "sys_clk", periodNs: 10, wnsNs: 7.5, fmaxMhz: 400 },
      { name: "clk_out1_clk_wiz_0", periodNs: 5, wnsNs: 1, fmaxMhz: 250 },
      { name: "clk_div2", periodNs: 20, wnsNs: -5, fmaxMhz: 40 },
    ]);
  });

  test("a clock with only pulse width figures has no slack or fmax", () => {
    const text = blankTotals(
      withClocks(ROUTE_TIMING, [
        { name: "sys_clk", periodNs: 10, cells: PULSE_WIDTH_ONLY },
        { name: "  clk_out1_clk_wiz_0", periodNs: 5, cells: { wns: "1.000" } },
      ]),
      "sys_clk",
    );
    expect(parseTiming(text)?.clocks).toEqual([
      { name: "sys_clk", periodNs: 10, wnsNs: null, fmaxMhz: null },
      { name: "clk_out1_clk_wiz_0", periodNs: 5, wnsNs: 1, fmaxMhz: 250 },
    ]);
  });

  test("a clock's figures come from its own row", () => {
    const text = withClocks(ROUTE_TIMING, [
      { name: "clk", periodNs: 10, cells: { wns: "2.000" } },
      { name: "clk_fast", periodNs: 4, cells: { wns: "1.500" } },
    ]);
    expect(parseTiming(text)?.clocks).toEqual([
      { name: "clk", periodNs: 10, wnsNs: 2, fmaxMhz: 125 },
      { name: "clk_fast", periodNs: 4, wnsNs: 1.5, fmaxMhz: 400 },
    ]);
  });

  test.each([
    ["nothing", ""],
    ["a utilization report", ROUTE_UTIL],
    ["a power report", POWER],
    [
      "a timing report without the summary",
      ROUTE_TIMING.slice(0, ROUTE_TIMING.indexOf("| Design Timing Summary")),
    ],
  ])("%s has no timing", (_name, text) => {
    expect(parseTiming(text)).toBeNull();
  });
});

const BLINKY_USE: VivadoUtilization[] = [
  { resource: "LUT", used: 1, available: 63_400 },
  { resource: "LUTRAM", used: 0, available: 19_000 },
  { resource: "FF", used: 24, available: 126_800 },
  { resource: "BRAM", used: 0, available: 135 },
  { resource: "DSP", used: 0, available: 240 },
  { resource: "IO", used: 6, available: 210 },
  { resource: "BUFG", used: 1, available: 32 },
  { resource: "MMCM", used: 0, available: 6 },
  { resource: "PLL", used: 0, available: 6 },
];

const byResource = (rows: readonly VivadoUtilization[]) =>
  [...rows].sort((a, b) => a.resource.localeCompare(b.resource));

describe("parseUtilization", () => {
  test("reads each resource once from a synthesis report", () => {
    expect(byResource(parseUtilization(SYNTH_UTIL))).toEqual(
      byResource(BLINKY_USE),
    );
  });

  test("reads each resource once from a routed report", () => {
    expect(byResource(parseUtilization(ROUTE_UTIL))).toEqual(
      byResource(BLINKY_USE),
    );
  });

  test("reads half block RAM tiles", () => {
    const text = swap(
      ROUTE_UTIL,
      "| Block RAM Tile |    0 |",
      "| Block RAM Tile |  1.5 |",
    );
    expect(parseUtilization(text)).toContainEqual({
      resource: "BRAM",
      used: 1.5,
      available: 135,
    });
  });

  test("reads UltraScale names and UltraRAM", () => {
    let text = swap(SYNTH_UTIL, "| Slice LUTs*  ", "| CLB LUTs*    ");
    text = swap(text, "| Slice Registers ", "| CLB Registers   ");
    text = swap(
      text,
      "|   RAMB18       |    0 |     0 |          0 |       270 |  0.00 |",
      "|   RAMB18       |    0 |     0 |          0 |       270 |  0.00 |\n| URAM           |   12 |     0 |          0 |        96 | 12.50 |",
    );
    const rows = parseUtilization(text);
    expect(rows).toContainEqual({
      resource: "LUT",
      used: 1,
      available: 63_400,
    });
    expect(rows).toContainEqual({
      resource: "FF",
      used: 24,
      available: 126_800,
    });
    expect(rows).toContainEqual({ resource: "URAM", used: 12, available: 96 });
  });

  test("leaves out a resource the report does not have", () => {
    const text = ROUTE_UTIL.replace(/^\| DSPs .*\n/m, "");
    expect(byResource(parseUtilization(text))).toEqual(
      byResource(BLINKY_USE.filter((row) => row.resource !== "DSP")),
    );
  });

  test("the hierarchical report has no device totals", () => {
    expect(parseUtilization(HIER_UTIL)).toEqual([]);
  });

  test("other text has none", () => {
    expect(parseUtilization("")).toEqual([]);
    expect(parseUtilization(ROUTE_TIMING)).toEqual([]);
  });
});

describe("parsePower", () => {
  test("reads the summary", () => {
    expect(parsePower(POWER)).toEqual({
      totalW: 0.101,
      dynamicW: 0.004,
      staticW: 0.097,
      junctionC: 25.5,
    });
  });

  test("reads figures above ten watts", () => {
    let text = swap(POWER, "| 0.101 ", "| 12.345");
    text = swap(text, "| 0.004 ", "| 11.000");
    text = swap(text, "| 0.097 ", "| 1.345 ");
    text = swap(text, "| 25.5 ", "| 101.2");
    expect(parsePower(text)).toEqual({
      totalW: 12.345,
      dynamicW: 11,
      staticW: 1.345,
      junctionC: 101.2,
    });
  });

  test("other text has none", () => {
    expect(parsePower("")).toBeNull();
    expect(parsePower(ROUTE_UTIL)).toBeNull();
  });
});

const DRC_RULE = {
  rule: "CFGBVS-1",
  severity: "Warning",
  description: "Missing CFGBVS and CONFIG_VOLTAGE Design Properties",
  count: 1,
};
const METHODOLOGY_RULE = {
  rule: "TIMING-18",
  severity: "Warning",
  description: "Missing input or output delay",
  count: 5,
};
const DRC_ROW =
  "| CFGBVS-1 | Warning  | Missing CFGBVS and CONFIG_VOLTAGE Design Properties | 1      |\n";

/** A linter report with findings, in both its summary and its detail table. */
const LINT_FOUND = swap(
  swap(
    LINT,
    "+---------+----------+--------------+----------+------------------+\n\n",
    `+---------+----------+--------------+----------+------------------+
| ASSIGN-6 | WARNING  | 3            | 0        | Net read but not driven |
| CLOCK-1  | CRITICAL WARNING | 1    | 0        | Clock used as data |
+---------+----------+--------------+----------+------------------+

`,
  ),
  "* create_waiver can",
  `| ASSIGN-6#1 | Net read but not driven | blinky | cnt | blinky | /work/top.sv | 4 |
+---------+-------------+----------+------+---------------+----------+-------------+
* create_waiver can`,
);
const LINT_RULES = [
  {
    rule: "ASSIGN-6",
    severity: "WARNING",
    description: "Net read but not driven",
    count: 3,
  },
  {
    rule: "CLOCK-1",
    severity: "CRITICAL WARNING",
    description: "Clock used as data",
    count: 1,
  },
];

describe("parseRules", () => {
  test("reads a DRC summary", () => {
    expect(parseRules(DRC)).toEqual([DRC_RULE]);
  });

  test("reads a methodology summary", () => {
    expect(parseRules(METHODOLOGY)).toEqual([METHODOLOGY_RULE]);
  });

  test("reads every row", () => {
    const text = swap(
      DRC,
      DRC_ROW,
      `${DRC_ROW}| NSTD-1   | Critical Warning | Unspecified I/O Standard | 12     |\n`,
    );
    expect(parseRules(text)).toEqual([
      DRC_RULE,
      {
        rule: "NSTD-1",
        severity: "Critical Warning",
        description: "Unspecified I/O Standard",
        count: 12,
      },
    ]);
  });

  test("reads a linter summary and not its detail table", () => {
    expect(parseRules(LINT_FOUND)).toEqual(LINT_RULES);
  });

  test("a clean linter report has no rules", () => {
    expect(parseRules(LINT)).toEqual([]);
  });

  test("a clean DRC report has no rules", () => {
    expect(parseRules(swap(DRC, DRC_ROW, ""))).toEqual([]);
  });

  test("empty text has no rules", () => {
    expect(parseRules("")).toEqual([]);
  });
});

const withUnrouted = (count: number) =>
  swap(
    ROUTE_STATUS,
    "# of nets with routing errors.......... :           0 :",
    `# of nets with routing errors.......... : ${String(count).padStart(11)} :`,
  );

describe("parseUnrouted", () => {
  test("a fully routed design has none", () => {
    expect(parseUnrouted(ROUTE_STATUS)).toBe(0);
  });

  test("reads the nets with routing errors", () => {
    expect(parseUnrouted(withUnrouted(1234))).toBe(1234);
  });

  test("other text is not a route status", () => {
    expect(parseUnrouted("")).toBeNull();
    expect(parseUnrouted(ROUTE_TIMING)).toBeNull();
  });
});

const EMPTY: VivadoMetrics = {
  from: null,
  timing: null,
  utilization: [],
  power: null,
  drc: null,
  methodology: null,
  lint: null,
  unroutedNets: null,
};

const reports = (...texts: string[]) =>
  texts.map((text, index) => ({ text, modifiedAt: 1_000 + index }));

describe("collectMetrics", () => {
  test("nothing gives null", () => {
    expect(collectMetrics([])).toBeNull();
  });

  test("text without figures gives null", () => {
    expect(
      collectMetrics(reports("", "hello", "module blinky; endmodule")),
    ).toBeNull();
  });

  test("a whole build gives every figure, from the routed reports", () => {
    const metrics = collectMetrics(
      reports(
        LINT,
        SYNTH_UTIL,
        HIER_UTIL,
        SYNTH_TIMING,
        ROUTE_TIMING,
        ROUTE_UTIL,
        ROUTE_STATUS,
        POWER,
        DRC,
        METHODOLOGY,
      ),
    );
    expect(metrics).toMatchObject({
      from: "route",
      timing: { wnsNs: 7.324, whsNs: 0.324 },
      power: {
        totalW: 0.101,
        dynamicW: 0.004,
        staticW: 0.097,
        junctionC: 25.5,
      },
      drc: [DRC_RULE],
      methodology: [METHODOLOGY_RULE],
      lint: [],
      unroutedNets: 0,
    });
    expect(byResource(metrics?.utilization ?? [])).toEqual(
      byResource(BLINKY_USE),
    );
  });

  test("the order reports are given in does not matter", () => {
    const all = reports(
      SYNTH_UTIL,
      HIER_UTIL,
      SYNTH_TIMING,
      ROUTE_TIMING,
      ROUTE_UTIL,
      ROUTE_STATUS,
      POWER,
      DRC,
      METHODOLOGY,
      LINT_FOUND,
    );
    expect(collectMetrics([...all].reverse())).toEqual(collectMetrics(all));
  });

  test("kinds that are missing are null", () => {
    expect(collectMetrics(reports(POWER))).toEqual({
      ...EMPTY,
      power: {
        totalW: 0.101,
        dynamicW: 0.004,
        staticW: 0.097,
        junctionC: 25.5,
      },
    });
    expect(collectMetrics(reports(withUnrouted(3)))).toEqual({
      ...EMPTY,
      unroutedNets: 3,
    });
    expect(collectMetrics(reports(LINT_FOUND))).toEqual({
      ...EMPTY,
      lint: LINT_RULES,
    });
  });

  test("a routed report beats a newer synthesis one", () => {
    const metrics = collectMetrics([
      { text: SYNTH_TIMING, modifiedAt: 2_000 },
      { text: ROUTE_TIMING, modifiedAt: 1_000 },
    ]);
    expect(metrics?.timing?.wnsNs).toBe(7.324);
    expect(metrics?.from).toBe("route");
  });

  test("a placed report beats a newer synthesis one and loses to a routed one", () => {
    const placed = withSummary(withState(SYNTH_TIMING, "Placed"), {
      wns: "6.500",
    });
    const synth = { text: SYNTH_TIMING, modifiedAt: 3_000 };
    const place = { text: placed, modifiedAt: 2_000 };
    const route = { text: ROUTE_TIMING, modifiedAt: 1_000 };
    const early = collectMetrics([synth, place]);
    expect([early?.from, early?.timing?.wnsNs]).toEqual(["place", 6.5]);
    const late = collectMetrics([synth, place, route]);
    expect([late?.from, late?.timing?.wnsNs]).toEqual(["route", 7.324]);
  });

  test("the newest report of the same state wins", () => {
    const older = {
      text: withSummary(ROUTE_TIMING, { wns: "1.000" }),
      modifiedAt: 1_000,
    };
    const newer = {
      text: withSummary(ROUTE_TIMING, { wns: "2.000" }),
      modifiedAt: 2_000,
    };
    expect(collectMetrics([older, newer])?.timing?.wnsNs).toBe(2);
    expect(collectMetrics([newer, older])?.timing?.wnsNs).toBe(2);
  });

  test("each kind is picked on its own, and `from` follows the timing", () => {
    const metrics = collectMetrics(reports(ROUTE_UTIL, SYNTH_TIMING));
    expect(metrics?.from).toBe("synth");
    expect(metrics?.timing?.wnsNs).toBe(7.096);
    expect(metrics?.utilization).toContainEqual({
      resource: "FF",
      used: 24,
      available: 126_800,
    });
  });

  test("without timing, `from` follows the utilization", () => {
    expect(collectMetrics(reports(SYNTH_UTIL))?.from).toBe("synth");
    expect(collectMetrics(reports(SYNTH_UTIL, ROUTE_UTIL))?.from).toBe("route");
  });

  test("a newer hierarchical report does not hide the device totals", () => {
    const metrics = collectMetrics([
      { text: SYNTH_UTIL, modifiedAt: 1_000 },
      { text: HIER_UTIL, modifiedAt: 2_000 },
    ]);
    expect(byResource(metrics?.utilization ?? [])).toEqual(
      byResource(BLINKY_USE),
    );
  });

  test("a hierarchical report alone holds no figures", () => {
    expect(collectMetrics(reports(HIER_UTIL))).toBeNull();
  });
});
