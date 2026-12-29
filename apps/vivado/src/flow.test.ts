import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type VivadoDesignInput,
  type VivadoFlow,
  vivadoDesignSchema,
} from "@repo/schemas/cloud";
import { AgentError } from "./errors";
import { type FlowPlan, type MatchedFiles, planFlow } from "./flow";

const tclsh = Bun.which("tclsh");
const root = mkdtempSync(join(tmpdir(), "vivado-flow-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PART = "xc7a100tcsg324-1";
const BLINKY: VivadoDesignInput = { top: "blinky", part: PART };
const FILES: MatchedFiles = {
  sources: ["rtl/pkg.sv", "rtl/blinky.v", "rtl/counter.vhd"],
  constraints: ["pins.xdc"],
  simSources: ["tb/tb_blinky.sv"],
  ip: [],
};
const NO_FILES: MatchedFiles = {
  sources: [],
  constraints: [],
  simSources: [],
  ip: [],
};

const plan = (
  flow: VivadoFlow,
  design: VivadoDesignInput = BLINKY,
  files: MatchedFiles = FILES,
) => planFlow(flow, vivadoDesignSchema.parse(design), files);

function script(planned: FlowPlan) {
  if (planned.script === null) throw new Error("the plan has no script");
  return planned.script;
}

function refusal(
  flow: VivadoFlow,
  design: VivadoDesignInput,
  files: MatchedFiles = FILES,
): AgentError {
  try {
    plan(flow, design, files);
  } catch (error) {
    if (error instanceof AgentError) return error;
    throw error;
  }
  throw new Error("the flow was accepted");
}

let runs = 0;
function workspace(files: MatchedFiles): string {
  const work = join(root, `run-${runs++}`);
  mkdirSync(join(work, "results"), { recursive: true });
  for (const path of Object.values(files).flat()) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), "");
  }
  return work;
}

/** One word of a Vivado command, and its elements when it is a list. */
interface Word {
  value: string;
  elements: string[];
}
interface Call {
  name: string;
  words: Word[];
}

/**
 * Stands in for Vivado: real Tcl runs the script, and every command Tcl does
 * not know is recorded with the arguments it was given. `exec` is recorded too,
 * and never runs.
 */
const STUB = `
proc ::hex value { binary scan [encoding convertto utf-8 $value] H* out; return "x$out" }
proc ::record {name words} {
  set fields [list [::hex $name]]
  foreach word $words {
    set parts [list [::hex $word]]
    if {[string is list $word]} { foreach part $word { lappend parts [::hex $part] } }
    lappend fields [join $parts :]
  }
  puts stderr "CALL [join $fields ,]"
}
rename exec {}
proc exec args { ::record exec $args; return "" }
proc unknown {name args} {
  ::record $name $args
  if {$name eq "get_property"} {
    if {[lsearch -exact $args PROGRESS] >= 0} { return "100%" }
    if {[lsearch -exact $args STATUS] >= 0} { return "write_bitstream Complete!" }
    return ""
  }
  if {[string match get_* $name] || [string match current_* $name]} { return [lindex $args end] }
  return ""
}
`;

function tclCalls(planned: FlowPlan, files: MatchedFiles = FILES) {
  const work = workspace(files);
  const main = join(work, "main.tcl");
  const content = script(planned).content;
  writeFileSync(main, `${STUB}\n${content}`);
  const result = Bun.spawnSync([tclsh ?? "tclsh", "-encoding", "utf-8", main], {
    cwd: work,
    timeout: 20_000,
  });
  const lines = result.stderr.toString().trimEnd().split("\n");
  const read = (hex: string) =>
    Buffer.from(hex.slice(1), "hex").toString("utf8");
  const calls = lines
    .filter((line) => line.startsWith("CALL "))
    .map((line): Call => {
      const [name = "", ...words] = line.slice(5).split(",");
      return {
        name: read(name),
        words: words.map((word) => {
          const [value = "", ...elements] = word.split(":").map(read);
          return { value, elements };
        }),
      };
    });
  const errors = lines.filter((line) => line && !line.startsWith("CALL "));
  expect(errors).toEqual([]);
  expect(result.exitCode).toBe(0);
  return { calls, work };
}

const names = (calls: readonly Call[]) => calls.map((call) => call.name);
const named = (calls: readonly Call[], name: string) =>
  calls.filter((call) => call.name === name);
function only(calls: readonly Call[], name: string): Call {
  const [call, ...rest] = named(calls, name);
  if (call === undefined || rest.length > 0) {
    throw new Error(`expected one ${name}, got ${named(calls, name).length}`);
  }
  return call;
}
const values = (call: Call) => call.words.map((word) => word.value);
function option(call: Call, name: string): string | undefined {
  const index = values(call).indexOf(name);
  return index < 0 ? undefined : values(call)[index + 1];
}
/** The call was given this value, as a word or as an element of a list. */
const carries = (call: Call, value: string) =>
  call.words.some((word) => [word.value, ...word.elements].includes(value));
const isPath = (word: string, path: string) =>
  word === path || word.endsWith(`/${path}`);
const namesPath = (call: Call, path: string) =>
  call.words.some((word) =>
    [word.value, ...word.elements].some((value) => isPath(value, path)),
  );
const reader = (calls: readonly Call[], path: string) =>
  calls.filter(
    (call) => call.name.startsWith("read_") && namesPath(call, path),
  );
const intoResults = (call: Call) =>
  values(call).some((value) => /(^|\/)results\/[^/]/.test(value));

describe("planFlow refuses with 422", () => {
  const built = ["lint", "synth", "impl", "bitstream"] as const;

  test.each(built)("%s without a top", (flow) => {
    const error = refusal(flow, { part: PART });
    expect(error.status).toBe(422);
    expect(error.message).toContain("No top");
  });

  test.each(built)("%s without a part", (flow) => {
    const error = refusal(flow, { top: "blinky" });
    expect(error.status).toBe(422);
    expect(error.message).toContain("No part");
  });

  test.each(built)("%s without sources", (flow) => {
    const error = refusal(flow, BLINKY, { ...FILES, sources: [] });
    expect(error.status).toBe(422);
    expect(error.message).toContain("No sources match");
  });

  test("a simulation without a top", () => {
    const error = refusal("sim", BLINKY);
    expect(error.status).toBe(422);
    expect(error.message).toContain("No simulation top");
  });

  test("a simulation without sources", () => {
    const error = refusal("sim", { simTop: "tb_blinky" }, NO_FILES);
    expect(error.status).toBe(422);
    expect(error.message).toContain("No sources match");
  });

  test("a script flow without a script", () => {
    const error = refusal("script", BLINKY);
    expect(error.status).toBe(422);
    expect(error.message).toContain("No script");
  });

  test("with a code", () => {
    expect(refusal("synth", { part: PART }).code).not.toBe("");
  });
});

describe("the script flow", () => {
  test("sources the project's script in batch mode, without arguments", () => {
    const planned = plan("script", { script: "scripts/build.tcl" }, NO_FILES);
    expect(planned.tool).toBe("vivado");
    expect(planned.script).toBeNull();
    const { argv } = planned;
    expect(argv[argv.indexOf("-mode") + 1]).toBe("batch");
    expect(argv[argv.indexOf("-source") + 1]).toBe("/work/scripts/build.tcl");
    expect(argv).not.toContain("-tclargs");
  });

  test("passes its arguments last, unchanged", () => {
    const scriptArgs = ["release", "two words", "$(id)", "[exec id]", "-x"];
    const { argv } = plan(
      "script",
      { script: "build.tcl", scriptArgs },
      NO_FILES,
    );
    expect(argv.slice(argv.indexOf("-tclargs"))).toEqual([
      "-tclargs",
      ...scriptArgs,
    ]);
    expect(argv.indexOf("-source")).toBeLessThan(argv.indexOf("-tclargs"));
  });

  test("its command names the script", () => {
    expect(plan("script", { script: "build.tcl" }, NO_FILES).command).toContain(
      "build.tcl",
    );
  });
});

describe("a generated Vivado flow", () => {
  test.each(["lint", "synth", "impl", "bitstream"] as const)(
    "%s runs its own script in batch mode",
    (flow) => {
      const planned = plan(flow);
      expect(planned.tool).toBe("vivado");
      const { argv } = planned;
      expect(argv[argv.indexOf("-mode") + 1]).toBe("batch");
      expect(
        isPath(argv[argv.indexOf("-source") + 1] ?? "", script(planned).name),
      ).toBe(true);
      expect(argv).not.toContain("-tclargs");
      expect(planned.command).toContain("blinky");
    },
  );
});

describe.skipIf(tclsh === null)("synth", () => {
  test("synthesises the top for the part with the directive", () => {
    const { calls } = tclCalls(
      plan("synth", { ...BLINKY, synthDirective: "AreaOptimized_high" }),
    );
    const synth = only(calls, "synth_design");
    expect(option(synth, "-top")).toBe("blinky");
    expect(option(synth, "-part")).toBe(PART);
    expect(option(synth, "-directive")).toBe("AreaOptimized_high");
    expect(values(synth)).not.toContain("-lint");
  });

  test("writes a checkpoint and utilization and timing reports to results", () => {
    const { calls } = tclCalls(plan("synth"));
    const after = calls.slice(names(calls).indexOf("synth_design"));
    for (const name of [
      "write_checkpoint",
      "report_utilization",
      "report_timing_summary",
    ]) {
      expect(named(after, name).some(intoResults)).toBe(true);
    }
  });

  test("stops before implementation", () => {
    const ran = names(tclCalls(plan("synth")).calls);
    for (const name of [
      "opt_design",
      "place_design",
      "phys_opt_design",
      "route_design",
      "write_bitstream",
    ]) {
      expect(ran).not.toContain(name);
    }
  });

  test("reads each source in its language, before synthesis", () => {
    const { calls } = tclCalls(plan("synth"));
    const before = calls.slice(0, names(calls).indexOf("synth_design"));
    const [sv] = reader(before, "rtl/pkg.sv");
    const [v] = reader(before, "rtl/blinky.v");
    const [vhd] = reader(before, "rtl/counter.vhd");
    expect(sv?.name).toBe("read_verilog");
    expect(sv && values(sv)).toContain("-sv");
    expect(v?.name).toBe("read_verilog");
    expect(v && values(v)).not.toContain("-sv");
    expect(vhd?.name).toBe("read_vhdl");
  });

  test("keeps the order the sources were given in within a language", () => {
    const sources = ["z_pkg.sv", "m_mid.sv", "a_top.sv"];
    const { calls } = tclCalls(plan("synth", BLINKY, { ...FILES, sources }));
    const read = calls
      .filter((call) => call.name === "read_verilog")
      .flatMap((call) => call.words)
      .flatMap((word) =>
        word.elements.length > 1 ? word.elements : [word.value],
      )
      .filter((value) => value.endsWith(".sv"))
      .map((value) => value.split("/").at(-1));
    expect(read).toEqual(sources);
  });

  test("reads the constraints before synthesis", () => {
    const { calls } = tclCalls(plan("synth"));
    const before = calls.slice(0, names(calls).indexOf("synth_design"));
    expect(names(reader(before, "pins.xdc"))).toEqual(["read_xdc"]);
  });

  test("passes defines, generics and include directories to synthesis", () => {
    const { calls } = tclCalls(
      plan("synth", {
        ...BLINKY,
        defines: { SIM: "0", WIDTH: "24" },
        generics: { DEPTH: "512" },
        includeDirs: ["rtl/include"],
      }),
    );
    const synth = only(calls, "synth_design");
    expect(values(synth)).toContain("-verilog_define");
    expect(carries(synth, "SIM=0")).toBe(true);
    expect(carries(synth, "WIDTH=24")).toBe(true);
    expect(values(synth)).toContain("-generic");
    expect(carries(synth, "DEPTH=512")).toBe(true);
    expect(values(synth)).toContain("-include_dirs");
    expect(namesPath(synth, "rtl/include")).toBe(true);
  });

  test("leaves out the options the design does not use", () => {
    const synth = only(tclCalls(plan("synth")).calls, "synth_design");
    expect(values(synth)).not.toContain("-verilog_define");
    expect(values(synth)).not.toContain("-generic");
    expect(values(synth)).not.toContain("-include_dirs");
  });

  test("passes the flatten mode", () => {
    const { calls } = tclCalls(plan("synth", { ...BLINKY, flatten: "none" }));
    expect(option(only(calls, "synth_design"), "-flatten_hierarchy")).toBe(
      "none",
    );
  });

  test("loads the IP the design matched", () => {
    const files = { ...FILES, ip: ["ip/fifo.xci"] };
    const { calls } = tclCalls(plan("synth", BLINKY, files), files);
    expect(calls.some((call) => namesPath(call, "ip/fifo.xci"))).toBe(true);
  });
});

describe.skipIf(tclsh === null)("lint", () => {
  test("elaborates with the linter and writes no checkpoint", () => {
    const { calls } = tclCalls(plan("lint"));
    const synth = only(calls, "synth_design");
    expect(values(synth)).toContain("-lint");
    expect(option(synth, "-top")).toBe("blinky");
    expect(option(synth, "-part")).toBe(PART);
    for (const name of [
      "write_checkpoint",
      "place_design",
      "route_design",
      "write_bitstream",
    ]) {
      expect(names(calls)).not.toContain(name);
    }
  });
});

describe.skipIf(tclsh === null)("impl and bitstream", () => {
  const steps = [
    "synth_design",
    "opt_design",
    "place_design",
    "phys_opt_design",
    "route_design",
    "write_bitstream",
  ];
  const stepsOf = (calls: readonly Call[]) =>
    names(calls).filter((name) => steps.includes(name));

  test("impl runs every step in order, and writes no bitstream", () => {
    const { calls } = tclCalls(plan("impl"));
    expect(stepsOf(calls).filter((name) => name !== "phys_opt_design")).toEqual(
      ["synth_design", "opt_design", "place_design", "route_design"],
    );
    const ran = names(calls);
    expect(ran).toContain("phys_opt_design");
    expect(ran.indexOf("phys_opt_design")).toBeGreaterThan(
      ran.indexOf("place_design"),
    );
  });

  test("places and routes with the chosen directives", () => {
    const { calls } = tclCalls(
      plan("impl", {
        ...BLINKY,
        synthDirective: "PerformanceOptimized",
        placeDirective: "ExtraTimingOpt",
        routeDirective: "AggressiveExplore",
      }),
    );
    expect(option(only(calls, "synth_design"), "-directive")).toBe(
      "PerformanceOptimized",
    );
    expect(option(only(calls, "place_design"), "-directive")).toBe(
      "ExtraTimingOpt",
    );
    expect(option(only(calls, "route_design"), "-directive")).toBe(
      "AggressiveExplore",
    );
  });

  test("reports timing, power and DRC after routing, to results", () => {
    const { calls } = tclCalls(plan("impl"));
    const after = calls.slice(names(calls).indexOf("route_design"));
    for (const name of [
      "report_timing_summary",
      "report_power",
      "report_drc",
    ]) {
      expect(named(after, name).some(intoResults)).toBe(true);
    }
  });

  test("physOpt off leaves out phys_opt_design", () => {
    const { calls } = tclCalls(plan("impl", { ...BLINKY, physOpt: false }));
    expect(stepsOf(calls)).toEqual([
      "synth_design",
      "opt_design",
      "place_design",
      "route_design",
    ]);
  });

  test("bitstream writes results/<top>.bit after routing", () => {
    const { calls } = tclCalls(plan("bitstream"));
    expect(stepsOf(calls).at(-1)).toBe("write_bitstream");
    expect(
      namesPath(only(calls, "write_bitstream"), "results/blinky.bit"),
    ).toBe(true);
    expect(names(calls)).toContain("route_design");
  });
});

describe.skipIf(tclsh === null)("with an existing project", () => {
  const xpr = { xpr: "vivado/blinky.xpr" };
  const launched = (calls: readonly Call[], run: string) =>
    named(calls, "launch_runs").some((call) => carries(call, run));

  test("synth opens it and runs only synth_1", () => {
    const { calls } = tclCalls(plan("synth", xpr, NO_FILES), NO_FILES);
    expect(namesPath(only(calls, "open_project"), "vivado/blinky.xpr")).toBe(
      true,
    );
    expect(launched(calls, "synth_1")).toBe(true);
    expect(launched(calls, "impl_1")).toBe(false);
    expect(names(calls)).not.toContain("synth_design");
  });

  test.each(["impl", "bitstream"] as const)("%s runs impl_1 too", (flow) => {
    const { calls } = tclCalls(plan(flow, xpr, NO_FILES), NO_FILES);
    expect(namesPath(only(calls, "open_project"), "vivado/blinky.xpr")).toBe(
      true,
    );
    expect(launched(calls, "synth_1")).toBe(true);
    expect(launched(calls, "impl_1")).toBe(true);
  });

  test("a hostile project name is only a name", () => {
    const { calls } = tclCalls(
      plan("synth", { xpr: "a b/[exec id]$x.xpr" }, NO_FILES),
      NO_FILES,
    );
    expect(namesPath(only(calls, "open_project"), "a b/[exec id]$x.xpr")).toBe(
      true,
    );
    expect(names(calls)).not.toContain("exec");
  });
});

test.each(["lint", "synth", "impl", "bitstream"] as const)(
  "%s with an existing project needs no top, part or sources",
  (flow) => {
    const planned = plan(flow, { xpr: "blinky.xpr" }, NO_FILES);
    expect(planned.tool).toBe("vivado");
    expect(script(planned).content).toContain("open_project");
  },
);

const HOSTILE_NAMES = [
  "a[exec id].v",
  "x$(id).v",
  "$env(HOME).v",
  "two words.v",
  "semi;exec id.v",
  'quo"te.v',
  "brace}{.v",
  "back\\slash.v",
  "it's.v",
  "#hash.v",
];

describe.skipIf(tclsh === null)("hostile names in a Tcl script", () => {
  test("the stand-in for Vivado notices a command that runs", () => {
    const { calls } = tclCalls({
      tool: "vivado",
      argv: [],
      command: "",
      script: { name: "x.tcl", content: "read_verilog a[exec id].v" },
    });
    expect(names(calls)).toEqual(["exec", "read_verilog"]);
  });

  test("paths of every kind reach Vivado unchanged and run nothing", () => {
    const files: MatchedFiles = {
      sources: [...HOSTILE_NAMES, "s[exec id].sv", "h[exec id] $x.vhd"],
      constraints: ["c[exec id] ;$x.xdc"],
      simSources: [],
      ip: ["i[exec id] $x.xci"],
    };
    const { calls } = tclCalls(plan("bitstream", BLINKY, files), files);
    for (const path of [...files.sources, ...files.constraints]) {
      expect([path, reader(calls, path).length]).toEqual([path, 1]);
    }
    expect(calls.some((call) => namesPath(call, "i[exec id] $x.xci"))).toBe(
      true,
    );
    expect(names(calls)).not.toContain("exec");
  });

  test("a file name with line breaks reaches Vivado unchanged", () => {
    const path = "a\nexit\n.v";
    const files = { ...FILES, sources: [path] };
    const { calls } = tclCalls(plan("synth", BLINKY, files));
    expect(reader(calls, path)).toHaveLength(1);
    expect(names(calls)).toContain("synth_design");
  });

  test("defines, generics and include directories run nothing", () => {
    const { calls } = tclCalls(
      plan("synth", {
        ...BLINKY,
        defines: { A: "[exec id]", B: "$env(HOME)", C: '"two words"' },
        generics: { G: "}; exec id; {" },
        includeDirs: ["inc [exec id]"],
      }),
    );
    const synth = only(calls, "synth_design");
    expect(carries(synth, "A=[exec id]")).toBe(true);
    expect(carries(synth, "B=$env(HOME)")).toBe(true);
    expect(carries(synth, 'C="two words"')).toBe(true);
    expect(carries(synth, "G=}; exec id; {")).toBe(true);
    expect(namesPath(synth, "inc [exec id]")).toBe(true);
    expect(names(calls)).not.toContain("exec");
  });

  test("a top with a dollar sign keeps its name", () => {
    const { calls } = tclCalls(plan("bitstream", { ...BLINKY, top: "core$x" }));
    expect(option(only(calls, "synth_design"), "-top")).toBe("core$x");
    expect(
      namesPath(only(calls, "write_bitstream"), "results/core$x.bit"),
    ).toBe(true);
  });
});

/** Runs the simulation script for real, with the Xilinx tools replaced by recorders. */
function simulate(planned: FlowPlan, files: MatchedFiles, failing?: string) {
  const work = workspace(files);
  const bin = join(root, `bin-${runs++}`);
  mkdirSync(bin);
  const record = join(bin, "record");
  writeFileSync(record, "");
  for (const tool of ["xvlog", "xvhdl", "xelab", "xsim"]) {
    const path = join(bin, tool);
    writeFileSync(
      path,
      `#!/bin/sh
printf '%s\\0' ${tool} "$@" >> '${record}'
printf '\\1' >> '${record}'
exit ${tool === failing ? 1 : 0}
`,
    );
    chmodSync(path, 0o755);
  }
  const main = join(bin, "main.sh");
  writeFileSync(main, script(planned).content);
  const result = Bun.spawnSync(["bash", main], {
    cwd: work,
    timeout: 20_000,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  const calls = readFileSync(record, "utf8")
    .split("\u0001")
    .slice(0, -1)
    .map((call) => {
      const [tool = "", ...args] = call.split("\0").slice(0, -1);
      return { tool, args };
    });
  return { work, calls, exitCode: result.exitCode };
}

describe("sim", () => {
  const SIM: VivadoDesignInput = { simTop: "tb_blinky", simTime: "250 us" };

  test("is a valid bash script", () => {
    const planned = plan("sim", SIM);
    expect(planned.tool).toBe("bash");
    const path = join(root, "syntax.sh");
    writeFileSync(path, script(planned).content);
    const result = Bun.spawnSync(["bash", "-n", path]);
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(planned.argv.some((arg) => isPath(arg, script(planned).name))).toBe(
      true,
    );
  });

  test("needs neither the design's top nor a part", () => {
    expect(() => plan("sim", { simTop: "tb_blinky" })).not.toThrow();
  });

  test("compiles design and simulation sources, each in its language", () => {
    const files: MatchedFiles = {
      ...FILES,
      sources: [...FILES.sources, "rtl/types.svh", "rtl/defs.vh"],
    };
    const { calls, exitCode } = simulate(plan("sim", SIM, files), files);
    expect(exitCode).toBe(0);
    const compiled = [...files.sources, ...files.simSources].map((path) => [
      path,
      ...calls
        .filter(
          (call) =>
            ["xvlog", "xvhdl"].includes(call.tool) &&
            call.args.some((arg) => isPath(arg, path)),
        )
        .map((call) =>
          call.args.some((arg) => /^--?sv$/.test(arg))
            ? `${call.tool} -sv`
            : call.tool,
        ),
    ]);
    expect(compiled).toEqual([
      ["rtl/pkg.sv", "xvlog -sv"],
      ["rtl/blinky.v", "xvlog"],
      ["rtl/counter.vhd", "xvhdl"],
      ["rtl/types.svh", "xvlog -sv"],
      ["rtl/defs.vh", "xvlog"],
      ["tb/tb_blinky.sv", "xvlog -sv"],
    ]);
  });

  test("compiles, then elaborates the top, then runs it", () => {
    const { calls } = simulate(plan("sim", SIM), FILES);
    const tools = calls.map((call) => call.tool);
    expect(tools.slice(-2)).toEqual(["xelab", "xsim"]);
    expect(
      calls
        .find((call) => call.tool === "xelab")
        ?.args.some((arg) => /^(.*\.)?tb_blinky$/.test(arg)),
    ).toBe(true);
  });

  test("runs for the chosen time", () => {
    expect(script(plan("sim", SIM)).content).toMatch(/run 250\\? ?us/);
  });

  test("passes the defines to the Verilog compiler", () => {
    const { calls } = simulate(
      plan("sim", {
        ...SIM,
        defines: { WIDTH: "24", MSG: "$(touch pwned) x" },
      }),
      FILES,
    );
    const verilog = calls.filter((call) => call.tool === "xvlog");
    expect(verilog.length).toBeGreaterThan(0);
    for (const call of verilog) {
      expect(call.args).toContain("WIDTH=24");
      expect(call.args).toContain("MSG=$(touch pwned) x");
    }
  });

  test.each(["xvlog", "xelab", "xsim"])(
    "a failing %s fails the job",
    (tool) => {
      const { exitCode, calls } = simulate(plan("sim", SIM), FILES, tool);
      expect(exitCode).not.toBe(0);
      expect(calls.at(-1)?.tool).toBe(tool);
    },
  );

  test("hostile names reach the compiler unchanged and run nothing", () => {
    const files: MatchedFiles = {
      ...NO_FILES,
      sources: [
        ...HOSTILE_NAMES,
        "d$(touch pwned).v",
        "b`touch pwned`.v",
        "s;touch pwned;.v",
        "q';touch pwned;'.v",
      ],
      simSources: ["tb/t$(touch pwned) b.sv"],
    };
    const { work, calls } = simulate(plan("sim", SIM, files), files);
    const args = calls
      .filter((call) => call.tool === "xvlog")
      .flatMap((call) => call.args);
    for (const path of [...files.sources, ...files.simSources]) {
      expect([path, args.some((arg) => isPath(arg, path))]).toEqual([
        path,
        true,
      ]);
    }
    expect(existsSync(join(work, "pwned"))).toBe(false);
  });
});
