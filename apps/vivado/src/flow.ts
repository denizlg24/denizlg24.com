import type { VivadoDesign, VivadoFlow } from "@repo/schemas/cloud";
import { AgentError } from "./errors";
import { shellWord, tclList, tclWord } from "./tcl";

export interface MatchedFiles {
  sources: string[];
  constraints: string[];
  simSources: string[];
  ip: string[];
}

export interface FlowPlan {
  /** Run inside the job's container, in its copy of the project. */
  tool: "vivado" | "bash";
  argv: string[];
  /** Written beside the job and mounted read-only at `/run/job`. */
  script: { name: string; content: string } | null;
  /** One line for the queue. */
  command: string;
}

export const JOB_SCRIPT_DIR = "/run/job";

function refuse(message: string): never {
  throw new AgentError(422, "DESIGN_INCOMPLETE", message);
}

const SYSTEM_VERILOG = /\.(sv|svh)$/i;
const VERILOG = /\.(v|vh)$/i;
const VHDL = /\.(vhd|vhdl)$/i;
const MEMORY = /\.(mem|mif|coe|hex|dat)$/i;

function assignments(values: Record<string, string>): string[] {
  return Object.entries(values).map(([name, value]) =>
    value === "" ? name : `${name}=${value}`,
  );
}

/** Marks stages Vivado's own `Command:` lines do not. */
const TCL_PRELUDE = `
proc dz_stage {id body} {
  puts "::stage begin $id"
  if {[catch {uplevel #0 $body} message options]} {
    puts "::stage fail $id"
    return -options $options $message
  }
  puts "::stage end $id"
}
file mkdir results
`.trim();

function readSources(design: VivadoDesign, files: MatchedFiles): string {
  const verilog = files.sources.filter((path) => VERILOG.test(path));
  const system = files.sources.filter((path) => SYSTEM_VERILOG.test(path));
  const vhdl = files.sources.filter((path) => VHDL.test(path));
  const memory = files.sources.filter((path) => MEMORY.test(path));
  const lines = [
    `create_project -in_memory -part ${tclWord(design.part ?? "")}`,
    "set_property source_mgmt_mode All [current_project]",
  ];
  if (design.includeDirs.length > 0) {
    lines.push(
      `set_property include_dirs ${tclList(design.includeDirs)} [current_fileset]`,
    );
  }
  if (vhdl.length > 0) lines.push(`read_vhdl -vhdl2008 ${tclList(vhdl)}`);
  if (system.length > 0) lines.push(`read_verilog -sv ${tclList(system)}`);
  if (verilog.length > 0) lines.push(`read_verilog ${tclList(verilog)}`);
  if (memory.length > 0) lines.push(`read_mem ${tclList(memory)}`);
  const cores = files.ip.filter((path) => path.endsWith(".xci"));
  const diagrams = files.ip.filter((path) => path.endsWith(".bd"));
  if (cores.length > 0) {
    lines.push(
      "dz_stage ip {",
      `  read_ip ${tclList(cores)}`,
      "  set locked [get_ips -quiet -filter {IS_LOCKED}]",
      "  if {[llength $locked]} { upgrade_ip $locked }",
      "  generate_target all [get_ips]",
      "  synth_ip [get_ips]",
      "}",
    );
  }
  if (diagrams.length > 0) {
    lines.push(
      "dz_stage block_design {",
      `  read_bd ${tclList(diagrams)}`,
      `  foreach bd [get_files ${tclList(diagrams)}] {`,
      "    set_property synth_checkpoint_mode None $bd",
      "    generate_target all $bd",
      "  }",
      "}",
    );
  }
  if (files.constraints.length > 0) {
    lines.push(`read_xdc ${tclList(files.constraints)}`);
  }
  lines.push("update_compile_order -fileset sources_1");
  return lines.join("\n");
}

function synthOptions(design: VivadoDesign): string {
  const parts = [
    `-top ${tclWord(design.top ?? "")}`,
    `-part ${tclWord(design.part ?? "")}`,
  ];
  if (design.includeDirs.length > 0) {
    parts.push(`-include_dirs ${tclList(design.includeDirs)}`);
  }
  for (const define of assignments(design.defines)) {
    parts.push(`-verilog_define ${tclWord(define)}`);
  }
  for (const generic of assignments(design.generics)) {
    parts.push(`-generic ${tclWord(generic)}`);
  }
  return parts.join(" ");
}

const SYNTH_REPORTS = `
write_checkpoint -force results/synth.dcp
report_utilization -file results/synth_utilization.rpt
report_utilization -hierarchical -file results/synth_utilization_hierarchy.rpt
report_timing_summary -file results/synth_timing.rpt
report_methodology -file results/synth_methodology.rpt
`.trim();

const ROUTE_REPORTS = `
write_checkpoint -force results/route.dcp
report_route_status -file results/route_status.rpt
report_timing_summary -max_paths 10 -file results/route_timing.rpt
report_utilization -file results/route_utilization.rpt
report_utilization -hierarchical -file results/route_utilization_hierarchy.rpt
report_clock_utilization -file results/route_clocks.rpt
report_io -file results/route_io.rpt
report_power -file results/route_power.rpt
report_drc -file results/route_drc.rpt
report_methodology -file results/route_methodology.rpt
report_cdc -file results/route_cdc.rpt
`.trim();

function implementation(design: VivadoDesign): string {
  const lines = [
    "opt_design",
    `place_design -directive ${design.placeDirective}`,
  ];
  if (design.physOpt) lines.push("phys_opt_design");
  lines.push(`route_design -directive ${design.routeDirective}`);
  if (design.physOpt) {
    lines.push(
      "set worst [get_property SLACK [get_timing_paths -quiet -delay_type max]]",
      'if {$worst ne "" && $worst < 0} { phys_opt_design }',
    );
  }
  return `${lines.join("\n")}\n${ROUTE_REPORTS}`;
}

function bitstream(top: string): string {
  return [
    `write_bitstream -force -bin_file ${tclWord(`results/${top}.bit`)}`,
    "if {[llength [get_debug_cores -quiet]]} {",
    `  write_debug_probes -force ${tclWord(`results/${top}.ltx`)}`,
    "}",
  ].join("\n");
}

function fileFlow(
  flow: "lint" | "synth" | "impl" | "bitstream",
  design: VivadoDesign,
  files: MatchedFiles,
): string {
  const { top, part } = design;
  if (!top) refuse("No top");
  if (!part) refuse("No part");
  if (files.sources.length + files.ip.length === 0) refuse("No sources match");
  if (flow === "bitstream" && design.outOfContext) {
    refuse("Out of context has no bitstream");
  }
  const sections = [TCL_PRELUDE, readSources(design, files)];
  if (flow === "lint") {
    sections.push(
      `synth_design ${synthOptions(design)} -lint -file results/lint.rpt`,
    );
    return `${sections.join("\n")}\n`;
  }
  sections.push(
    `synth_design ${synthOptions(design)} -directive ${design.synthDirective} -flatten_hierarchy ${design.flatten}${design.outOfContext ? " -mode out_of_context" : ""}`,
    SYNTH_REPORTS,
  );
  if (flow !== "synth") sections.push(implementation(design));
  if (flow === "bitstream") sections.push(bitstream(top));
  return `${sections.join("\n")}\n`;
}

/** Runs the project's own runs, whose strategies live in the `.xpr`. */
function projectFlow(
  flow: "lint" | "synth" | "impl" | "bitstream",
  design: VivadoDesign,
  xpr: string,
): string {
  const sections = [
    TCL_PRELUDE,
    `open_project ${tclWord(xpr)}`,
    ...(design.part
      ? [`set_property part ${tclWord(design.part)} [current_project]`]
      : []),
    ...(design.top
      ? [
          `set_property top ${tclWord(design.top)} [current_fileset]`,
          "update_compile_order -fileset sources_1",
        ]
      : []),
    "set locked [get_ips -quiet -filter {IS_LOCKED}]",
    "if {[llength $locked]} { upgrade_ip $locked }",
    "set dz_top [get_property top [current_fileset]]",
  ];
  if (flow === "lint") {
    sections.push(
      "synth_design -top $dz_top -part [get_property part [current_project]] -lint -file results/lint.rpt",
    );
    return `${sections.join("\n")}\n`;
  }
  sections.push(
    "proc dz_run {run args} {",
    "  launch_runs $run -jobs 4 {*}$args",
    "  wait_on_run $run",
    '  if {[get_property PROGRESS [get_runs $run]] ne "100%"} {',
    '    error "$run: [get_property STATUS [get_runs $run]]"',
    "  }",
    "}",
    "dz_stage synth_1 {",
    "  reset_run synth_1",
    "  dz_run synth_1",
    "}",
    "open_run synth_1",
    SYNTH_REPORTS,
  );
  if (flow !== "synth") {
    sections.push(
      "close_design",
      `dz_stage impl_1 { dz_run impl_1${flow === "bitstream" ? " -to_step write_bitstream" : ""} }`,
      "open_run impl_1",
      ROUTE_REPORTS,
    );
  }
  if (flow === "bitstream") {
    sections.push(
      "foreach built [glob -nocomplain -directory [get_property DIRECTORY [get_runs impl_1]] *.bit *.bin *.ltx] {",
      "  file copy -force $built results/",
      "}",
    );
  }
  return `${sections.join("\n")}\n`;
}

/**
 * xsim exits 0 after `$fatal` and failed assertions, so the log decides. The
 * waveform is written as VCD, which other viewers read, and as Vivado's WDB.
 */
function simulation(design: VivadoDesign, files: MatchedFiles): string {
  const { simTop } = design;
  if (!simTop) refuse("No simulation top");
  const all = [...files.sources, ...files.simSources];
  const system = all.filter((path) => SYSTEM_VERILOG.test(path));
  const verilog = all.filter((path) => VERILOG.test(path));
  const vhdl = all.filter((path) => VHDL.test(path));
  if (system.length + verilog.length + vhdl.length === 0)
    refuse("No sources match");
  const words = (values: readonly string[]) => values.map(shellWord).join(" ");
  const options = [
    ...design.includeDirs.flatMap((path) => ["-i", path]),
    ...assignments(design.defines).flatMap((define) => ["-d", define]),
  ];
  const generics = assignments(design.generics).flatMap((generic) => [
    "-generic_top",
    generic,
  ]);
  const wave = [
    "log_wave -recursive /",
    "open_vcd results/wave.vcd",
    "log_vcd /*",
    `run ${design.simTime}`,
    "close_vcd",
    "quit",
  ].join("\n");
  return `${[
    "set -euo pipefail",
    "mkdir -p results",
    'stage() { local id=$1; shift; echo "::stage begin $id"; if "$@"; then echo "::stage end $id"; else echo "::stage fail $id"; exit 1; fi; }',
    "compile() {",
    // xvlog must not see VHDL and vice versa, and either may be absent.
    vhdl.length > 0 ? `  xvhdl -nolog -2008 ${words(vhdl)} || return 1` : "",
    system.length > 0
      ? `  xvlog -nolog -sv ${words([...options, ...system])} || return 1`
      : "",
    // Plain Verilog, as synthesis reads it: `logic` is a legal name there.
    verilog.length > 0
      ? `  xvlog -nolog ${words([...options, ...verilog])} || return 1`
      : "",
    "}",
    "simulate() {",
    "  xsim dz_sim -nolog -wdb results/wave.wdb -tclbatch /tmp/wave.tcl | tee /tmp/sim.log || return 1",
    "  ! grep -qE '^(Fatal|Error|FATAL_ERROR|Failure):' /tmp/sim.log",
    "}",
    `cat > /tmp/wave.tcl <<'DZ_WAVE'\n${wave}\nDZ_WAVE`,
    "stage compile compile",
    `stage elaborate xelab -nolog -debug typical -relax -s dz_sim ${words([...generics, simTop])}`,
    "stage simulate simulate",
  ]
    .filter(Boolean)
    .join("\n")}\n`;
}

const BATCH = ["-mode", "batch", "-nojournal", "-nolog", "-notrace"];

export function planFlow(
  flow: VivadoFlow,
  design: VivadoDesign,
  files: MatchedFiles,
): FlowPlan {
  if (flow === "script") {
    const { script, scriptArgs } = design;
    if (!script) refuse("No script");
    return {
      tool: "vivado",
      argv: [
        "-mode",
        "batch",
        "-nojournal",
        "-nolog",
        "-source",
        // Absolute: the shell starts it in the directory it was typed in.
        `/work/${script}`,
        ...(scriptArgs.length > 0 ? ["-tclargs", ...scriptArgs] : []),
      ],
      script: null,
      command: [script, ...scriptArgs].join(" "),
    };
  }
  if (flow === "sim") {
    return {
      tool: "bash",
      argv: [`${JOB_SCRIPT_DIR}/job.sh`],
      script: { name: "job.sh", content: simulation(design, files) },
      command: [design.simTop, design.simTime].filter(Boolean).join(" · "),
    };
  }
  const content = design.xpr
    ? projectFlow(flow, design, design.xpr)
    : fileFlow(flow, design, files);
  return {
    tool: "vivado",
    argv: [...BATCH, "-source", `${JOB_SCRIPT_DIR}/job.tcl`],
    script: { name: "job.tcl", content },
    command: [design.xpr, design.top, design.part].filter(Boolean).join(" · "),
  };
}
