import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactKind, readMetrics } from "./artifacts";

describe("artifactKind", () => {
  test.each([
    ["results/route_timing.rpt", "report"],
    ["results/power.csv", "report"],
    ["results/top.bit", "bitstream"],
    ["results/top.bin", "bitstream"],
    ["results/top.mcs", "bitstream"],
    ["results/top.ltx", "bitstream"],
    ["results/top.xsa", "bitstream"],
    ["results/route.dcp", "checkpoint"],
    ["results/top.edf", "checkpoint"],
    ["results/wave.vcd", "waveform"],
    ["results/wave.wdb", "waveform"],
    ["results/run.log", "log"],
    ["results/run.jou", "log"],
    ["results/notes.txt", "other"],
    ["results/netlist/top.v", "other"],
    ["results/Makefile", "other"],
    ["top.bit", "bitstream"],
    ["build/reports/timing.rpt", "report"],
    ["vivado.log", "log"],
    ["rtl/top.v", null],
    ["pins.xdc", null],
    ["myresults/notes.txt", null],
    ["results.txt", null],
  ] as const)("%s is %p", (path, kind) => {
    expect(artifactKind(path)).toBe(kind);
  });
});

describe("readMetrics", () => {
  const base = mkdtempSync(join(tmpdir(), "vivado-artifacts-"));
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const SINCE = Date.parse("2026-12-29T10:00:00.000Z");
  const HOUR = 3_600_000;

  function work(reports: Record<string, number>): string {
    const root = mkdtempSync(join(base, "work-"));
    mkdirSync(join(root, "results"));
    for (const [name, at] of Object.entries(reports)) {
      const path = join(root, "results", `${name}.rpt`);
      copyFileSync(join(import.meta.dir, `fixtures/${name}.txt`), path);
      utimesSync(path, new Date(at), new Date(at));
    }
    return root;
  }

  test("a job without reports has no metrics", async () => {
    expect(await readMetrics(work({}), SINCE)).toBeNull();
  });

  test("reads the reports the job wrote", async () => {
    const metrics = await readMetrics(
      work({
        synth_timing: SINCE + HOUR,
        route_timing: SINCE + HOUR,
        power: SINCE + HOUR,
      }),
      SINCE,
    );
    expect(metrics?.from).toBe("route");
    expect(metrics?.timing?.wnsNs).toBe(7.324);
    expect(metrics?.power?.totalW).toBe(0.101);
  });

  test("ignores reports from before the job", async () => {
    const metrics = await readMetrics(
      work({ route_timing: SINCE - HOUR, synth_timing: SINCE + HOUR }),
      SINCE,
    );
    expect(metrics?.from).toBe("synth");
    expect(metrics?.timing?.wnsNs).toBe(7.096);
  });

  test("only old reports give nothing", async () => {
    expect(
      await readMetrics(work({ route_timing: SINCE - HOUR }), SINCE),
    ).toBeNull();
  });
});
