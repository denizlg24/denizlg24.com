import { describe, expect, test } from "bun:test";
import {
  VIVADO_FLOWS,
  type VivadoDesignPatch,
  type VivadoFlow,
  type VivadoOverview,
  vivadoProjectIdSchema,
} from "@repo/schemas/cloud";
import {
  defaultFlow,
  designBlocker,
  designPatchError,
  missingFields,
  pairsFromRecord,
  parseLines,
  projectIdFromRepository,
  recordFromPairs,
  remoteName,
  remoteWebUrl,
  runBlocker,
  withOnlyCandidates,
} from "./design";
import { design } from "./job.test-util";

const FILE_FLOWS = ["lint", "synth", "impl", "bitstream"] as const;
const PART = "xc7a100tcsg324-1";
const files = design({ top: "soc", part: PART });
const xpr = design({ xpr: "soc.xpr", sources: [], ip: [] });

const disk = { freeBytes: 100, totalBytes: 1_000, reserveBytes: 50 };
const ready: Pick<VivadoOverview, "installed" | "disk"> = {
  installed: true,
  disk,
};
const blocked = (value: typeof files, flow: VivadoFlow) =>
  runBlocker(value, flow, ready);

describe("which flows a design can run", () => {
  test.each(FILE_FLOWS)("%s runs from a top, a part and sources", (flow) => {
    expect(missingFields(files, flow)).toEqual([]);
    expect(designBlocker(files, flow)).toBeNull();
    expect(blocked(files, flow)).toBeNull();
  });

  test.each(FILE_FLOWS)("%s names what is missing", (flow) => {
    expect(missingFields(design({ part: PART }), flow)).toHaveLength(1);
    expect(missingFields(design({ top: "soc" }), flow)).toHaveLength(1);
    const both = missingFields(design(), flow);
    expect(new Set(both).size).toBe(2);
    expect(both).not.toContain("");
  });

  test.each(FILE_FLOWS)("%s is refused without a top", (flow) => {
    expect(blocked(design({ part: PART }), flow)).toBeTruthy();
  });

  test.each(FILE_FLOWS)("%s is refused without a part", (flow) => {
    expect(blocked(design({ top: "soc" }), flow)).toBeTruthy();
  });

  test.each(FILE_FLOWS)("%s is refused without sources and IP", (flow) => {
    expect(
      blocked(design({ top: "soc", part: PART, sources: [], ip: [] }), flow),
    ).toBeTruthy();
  });

  test.each(FILE_FLOWS)("%s runs from IP alone, or sources alone", (flow) => {
    const base = { top: "soc", part: PART };
    expect(
      blocked(design({ ...base, sources: [], ip: ["ip/soc.bd"] }), flow),
    ).toBeNull();
    expect(
      blocked(design({ ...base, sources: ["rtl/*.v"], ip: [] }), flow),
    ).toBeNull();
  });

  test.each(FILE_FLOWS)("%s takes everything from an xpr", (flow) => {
    expect(missingFields(xpr, flow)).toEqual([]);
    expect(blocked(xpr, flow)).toBeNull();
  });

  test("a core built out of context has no bitstream", () => {
    const core = design({ top: "soc", part: PART, outOfContext: true });
    expect(designBlocker(core, "bitstream")).toBeTruthy();
    expect(blocked(core, "bitstream")).toBeTruthy();
    expect(blocked(core, "synth")).toBeNull();
    expect(blocked(core, "impl")).toBeNull();
  });

  test("an xpr decides that for itself", () => {
    const core = design({ xpr: "soc.xpr", outOfContext: true });
    expect(designBlocker(core, "bitstream")).toBeNull();
    expect(blocked(core, "bitstream")).toBeNull();
  });

  test("sim needs a simulation top, with an xpr too", () => {
    expect(blocked(files, "sim")).toBeTruthy();
    expect(blocked(xpr, "sim")).toBeTruthy();
    expect(missingFields(files, "sim")).toHaveLength(1);
    expect(blocked(design({ simTop: "soc_tb" }), "sim")).toBeNull();
  });

  test("script needs a script and nothing else", () => {
    expect(blocked(files, "script")).toBeTruthy();
    expect(missingFields(files, "script")).toHaveLength(1);
    expect(blocked(design({ script: "build.tcl" }), "script")).toBeNull();
  });
});

describe("what the workstation refuses", () => {
  test("nothing runs before Vivado is installed", () => {
    expect(runBlocker(files, "synth", { installed: false, disk })).toBeTruthy();
  });

  test.each([
    [49, false],
    [50, true],
    [51, true],
  ])("%d bytes free of a reserve of 50", (freeBytes, runs) => {
    const reason = runBlocker(files, "synth", {
      installed: true,
      disk: { ...disk, freeBytes },
    });
    expect(reason === null).toBe(runs);
  });
});

describe("defaultFlow", () => {
  const all = design({
    top: "soc",
    part: PART,
    simTop: "soc_tb",
    script: "build.tcl",
  });

  test.each(VIVADO_FLOWS)("the last flow, %s, again", (flow) => {
    expect(defaultFlow(all, flow)).toBe(flow);
  });

  test("not when it is no longer possible", () => {
    const core = design({ top: "soc", part: PART, outOfContext: true });
    const flow = defaultFlow(core, "bitstream");
    expect(flow).not.toBe("bitstream");
    expect(designBlocker(core, flow)).toBeNull();
    expect(missingFields(core, flow)).toEqual([]);
  });

  test("the only one possible", () => {
    expect(defaultFlow(design({ script: "build.tcl" }), null)).toBe("script");
    expect(defaultFlow(design({ simTop: "soc_tb" }), "synth")).toBe("sim");
  });

  test("always a flow, even for an empty design", () => {
    expect(VIVADO_FLOWS).toContain(defaultFlow(design(), null));
  });
});

describe("withOnlyCandidates", () => {
  test("the only candidate fills an open top", () => {
    const before = design({ part: PART });
    expect(
      withOnlyCandidates(before, { tops: ["soc"], simTops: ["soc_tb"] }),
    ).toEqual({ ...before, top: "soc", simTop: "soc_tb" });
  });

  test("each top is judged by its own candidates", () => {
    const before = design();
    expect(
      withOnlyCandidates(before, { tops: ["soc"], simTops: ["a_tb", "b_tb"] }),
    ).toEqual({ ...before, top: "soc" });
    expect(withOnlyCandidates(before, { tops: [], simTops: ["a_tb"] })).toEqual(
      { ...before, simTop: "a_tb" },
    );
  });

  test("a top that is set stays", () => {
    const before = design({ top: "mine", simTop: "mine_tb" });
    expect(
      withOnlyCandidates(before, { tops: ["soc"], simTops: ["soc_tb"] }),
    ).toEqual(before);
  });

  test.each([
    ["no candidates", { tops: [], simTops: [] }],
    ["several", { tops: ["a", "b"], simTops: ["a_tb", "b_tb"] }],
    ["files not read yet", undefined],
  ])("%s leave it open", (_name, candidates) => {
    expect(withOnlyCandidates(design(), candidates)).toEqual(design());
  });

  test("the inputs are left as they were", () => {
    const before = design();
    const candidates = { tops: ["soc"], simTops: ["soc_tb"] };
    withOnlyCandidates(before, candidates);
    expect(before).toEqual(design());
    expect(candidates).toEqual({ tops: ["soc"], simTops: ["soc_tb"] });
  });

  test("it makes a design without a top runnable", () => {
    const open = design({ part: PART });
    expect(blocked(open, "synth")).toBeTruthy();
    expect(
      blocked(
        withOnlyCandidates(open, { tops: ["soc"], simTops: [] }),
        "synth",
      ),
    ).toBeNull();
  });
});

describe("designPatchError", () => {
  const fine: VivadoDesignPatch[] = [
    {},
    { top: null },
    { top: "soc_1", part: PART, simTime: "100 us" },
    { sources: ["rtl/**/*.sv"], defines: { WIDTH: "8", DEBUG: "" } },
  ];
  test.each(fine)("%p is fine", (patch) => {
    expect(designPatchError(patch)).toBeNull();
  });

  const wrong: VivadoDesignPatch[] = [
    { top: "1soc" },
    { part: "a b" },
    { sources: ["../other/*.v"] },
    { xpr: "/etc/passwd" },
    { simTime: "a while" },
    { defines: { "not a name": "1" } },
  ];
  test.each(wrong)("%p is not", (patch) => {
    expect(designPatchError(patch)).toBeTruthy();
  });
});

describe("parseLines", () => {
  test("one entry a line, without blanks", () => {
    expect(parseLines("rtl/**/*.v\n\n  ip/*.xci  \r\nlast")).toEqual([
      "rtl/**/*.v",
      "ip/*.xci",
      "last",
    ]);
    expect(parseLines("")).toEqual([]);
    expect(parseLines(" \n\n")).toEqual([]);
  });
});

describe("pairs", () => {
  test("a record survives the round trip", () => {
    const record = { WIDTH: "8", DEBUG: "", NAME: "a = b" };
    expect(recordFromPairs(pairsFromRecord(record))).toEqual({ record });
    expect(recordFromPairs(pairsFromRecord({}))).toEqual({ record: {} });
  });

  test("blank rows are dropped", () => {
    expect(
      recordFromPairs([
        { name: "", value: "" },
        { name: "WIDTH", value: "8" },
        { name: "  ", value: "" },
      ]),
    ).toEqual({ record: { WIDTH: "8" } });
  });

  test.each([
    ["a value without a name", [{ name: "", value: "8" }]],
    [
      "a repeated name",
      [
        { name: "WIDTH", value: "8" },
        { name: "WIDTH", value: "8" },
      ],
    ],
  ])("%s is an error", (_name, rows) => {
    const result = recordFromPairs(rows);
    expect("error" in result && result.error).toBeTruthy();
  });
});

describe("remotes", () => {
  test.each([
    "denizlg24/blinky.soc",
    "https://github.com/denizlg24/blinky.soc",
    "https://github.com/denizlg24/blinky.soc.git",
    "git@github.com:denizlg24/blinky.soc.git",
  ])("%s is the project blinky.soc", (repository) => {
    const id = projectIdFromRepository(repository);
    expect(id).toBe("blinky.soc");
    expect(vivadoProjectIdSchema.safeParse(id).success).toBe(true);
  });

  test.each([
    [
      "https://github.com/denizlg24/blinky",
      "https://github.com/denizlg24/blinky",
    ],
    [
      "https://github.com/denizlg24/blinky.git",
      "https://github.com/denizlg24/blinky",
    ],
    [
      "git@github.com:denizlg24/blinky.git",
      "https://github.com/denizlg24/blinky",
    ],
    ["/work/blinky", null],
    [null, null],
  ])("the page of %p is %p", (remote, expected) => {
    expect(remoteWebUrl(remote)).toBe(expected);
  });

  test.each([
    ["https://github.com/denizlg24/blinky", "denizlg24/blinky"],
    ["git@github.com:denizlg24/blinky", "denizlg24/blinky"],
    ["https://gitlab.com/group/sub/blinky", "sub/blinky"],
    [null, null],
  ])("the name of %p is %p", (remote, expected) => {
    expect(remoteName(remote)).toBe(expected);
  });
});
