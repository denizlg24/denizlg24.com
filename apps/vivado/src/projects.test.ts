import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type VivadoDesignPatch,
  type VivadoProject,
  vivadoProjectSchema,
} from "@repo/schemas/cloud";
import { configFromEnv, pathsFor } from "./config";
import { Containers } from "./containers";
import { AgentError } from "./errors";
import { Git } from "./git";
import { Projects } from "./projects";
import { JobStore } from "./store";

const base = realpathSync(mkdtempSync(join(tmpdir(), "vivado-projects-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const refused = async () => {
  throw new Error("no command may run");
};

let root = "";
let meta = "";
function write(directory: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  }
}

/** A clone that takes until the test lets it finish. */
class SlowGit extends Git {
  readonly started = Promise.withResolvers<void>();
  readonly release = Promise.withResolvers<void>();

  constructor(private readonly files: Record<string, string>) {
    const config = configFromEnv({ VIVADO_TOKEN: "t".repeat(32) });
    super(new Containers(config, pathsFor({ root: base }), refused), refused);
  }

  override async clone(id: string): Promise<void> {
    mkdirSync(join(root, id), { recursive: true });
    this.started.resolve();
    await this.release.promise;
    write(join(root, id), this.files);
  }

  override async init(id: string): Promise<void> {
    mkdirSync(join(root, id), { recursive: true });
  }

  override async status() {
    return null;
  }
}

let git = new SlowGit({});

function open(): Projects {
  return new Projects({
    root,
    metaRoot: meta,
    git,
    jobs: new JobStore(join(base, "jobs"), () => {}),
    containers: { snapshot: async () => {} },
    log: () => {},
  });
}

beforeEach(() => {
  const run = mkdtempSync(join(base, "run-"));
  root = join(run, "projects");
  meta = join(run, "meta");
  mkdirSync(root);
  mkdirSync(meta);
  git = new SlowGit({});
});

async function settled(projects: Projects, id: string): Promise<VivadoProject> {
  const limit = Date.now() + 5_000;
  while (Date.now() < limit) {
    const project = await projects.get(id);
    if (project.state !== "cloning") return project;
    await Bun.sleep(5);
  }
  throw new Error("the clone never ended");
}

const leaf = (name: string) => `module ${name}(input wire clk);\nendmodule\n`;
const bench = (name: string, child: string) =>
  `module ${name};\n  reg clk;\n  ${child} u0 (.clk(clk));\nendmodule\n`;
const REPOSITORY = "denizlg24/blinky";
const ONE_OF_EACH = {
  "rtl/soc.v": leaf("soc"),
  "tb/soc_tb.v": bench("soc_tb", "soc"),
  "vivado/soc.xpr": "<Project/>",
  "build.tcl": "synth_design\n",
};

/** Clones `files`, making `edits` while it runs. */
async function clone(
  files: Record<string, string>,
  edits: VivadoDesignPatch[] = [],
  design?: VivadoDesignPatch,
) {
  const slow = new SlowGit(files);
  git = slow;
  const projects = open();
  const created = await projects.create({ repository: REPOSITORY, design });
  expect(created).toMatchObject({ id: "blinky", state: "cloning" });
  await slow.started.promise;
  await Promise.all(edits.map((edit) => projects.update("blinky", edit)));
  slow.release.resolve();
  const project = await settled(projects, "blinky");
  expect(project.state).toBe("ready");
  return project;
}

describe("what a clone fills in", () => {
  test("the only candidate for each field", async () => {
    const project = await clone(ONE_OF_EACH);
    expect(vivadoProjectSchema.safeParse(project).error).toBeUndefined();
    expect(project.design).toMatchObject({
      xpr: "vivado/soc.xpr",
      top: "soc",
      simTop: "soc_tb",
      script: "build.tcl",
    });
  });

  test("nothing where there are several", async () => {
    const { design } = await clone({
      "rtl/a.v": leaf("alpha"),
      "rtl/b.v": leaf("beta"),
      "tb/a_tb.v": bench("a_tb", "alpha"),
      "tb/b_tb.v": bench("b_tb", "beta"),
      "a.xpr": "<Project/>",
      "b.xpr": "<Project/>",
      "a.tcl": "",
      "b.tcl": "",
    });
    expect(design).toMatchObject({
      xpr: null,
      top: null,
      simTop: null,
      script: null,
    });
  });

  test("nothing where there are none", async () => {
    const { design } = await clone({ "README.md": "hello" });
    expect(design).toMatchObject({
      xpr: null,
      top: null,
      simTop: null,
      script: null,
    });
  });

  test("not over what the project was created with", async () => {
    const { design } = await clone(ONE_OF_EACH, [], {
      top: "mine",
      script: "mine.tcl",
    });
    expect(design).toMatchObject({
      xpr: "vivado/soc.xpr",
      top: "mine",
      simTop: "soc_tb",
      script: "mine.tcl",
    });
  });

  test("not over an edit made while it ran", async () => {
    const { design } = await clone(ONE_OF_EACH, [
      { top: "mine" },
      { part: "xc7a100tcsg324-1", physOpt: false },
      { sources: ["rtl/*.v"] },
    ]);
    expect(design).toMatchObject({
      xpr: "vivado/soc.xpr",
      top: "mine",
      simTop: "soc_tb",
      script: "build.tcl",
      part: "xc7a100tcsg324-1",
      physOpt: false,
      sources: ["rtl/*.v"],
    });
  });

  test("a clone that fails keeps the edits too", async () => {
    const slow = new SlowGit({});
    git = slow;
    const projects = open();
    await projects.create({ repository: REPOSITORY });
    await slow.started.promise;
    await projects.update("blinky", { top: "mine" });
    slow.release.reject(new Error("no such repository"));
    const project = await settled(projects, "blinky");
    expect(project.state).toBe("failed");
    expect(project.error).toBeTruthy();
    expect(project.design.top).toBe("mine");
  });
});

describe("updates", () => {
  test("at once to different fields all persist", async () => {
    const projects = open();
    await projects.create({ id: "blinky" });
    const patches: VivadoDesignPatch[] = [
      { top: "soc" },
      { part: "xc7a100tcsg324-1" },
      { simTop: "soc_tb" },
      { simTime: "10 us" },
      { script: "build.tcl" },
      { flatten: "none" },
      { outOfContext: true },
      { defines: { WIDTH: "8" } },
      { constraints: ["pins.xdc"] },
    ];
    await Promise.all(patches.map((patch) => projects.update("blinky", patch)));
    const expected = Object.assign({}, ...patches);
    expect((await projects.get("blinky")).design).toMatchObject(expected);
    expect((await open().get("blinky")).design).toMatchObject(expected);
  });

  test("a later one wins, field by field", async () => {
    const projects = open();
    await projects.create({ id: "blinky" });
    await Promise.all([
      projects.update("blinky", { top: "one", part: "xc7a35tcpg236-1" }),
      projects.update("blinky", { top: "two" }),
    ]);
    expect((await projects.get("blinky")).design).toMatchObject({
      top: "two",
      part: "xc7a35tcpg236-1",
    });
  });
});

describe("start", () => {
  test("finishes interrupted deletions and touches nothing else", async () => {
    write(root, {
      ".deleted-blinky-1/rtl/top.v": "",
      "blinky/rtl/top.v": "",
      "deleted-by-hand/top.v": "",
    });
    mkdirSync(join(root, ".deleted-2"));
    const projects = open();
    await projects.start();
    const limit = Date.now() + 3_000;
    const left = () => readdirSync(root).sort();
    while (left().length > 2 && Date.now() < limit) await Bun.sleep(5);
    expect(left()).toEqual(["blinky", "deleted-by-hand"]);
    expect(existsSync(join(root, "blinky/rtl/top.v"))).toBe(true);
    expect((await projects.list()).map((project) => project.id).sort()).toEqual(
      ["blinky", "deleted-by-hand"],
    );
  });

  test("an empty root is fine", async () => {
    const projects = open();
    await projects.start();
    expect(await projects.list()).toEqual([]);
  });
});

describe("a project directory that is a symlink", () => {
  beforeEach(() => {
    write(join(root, "real"), { "rtl/top.v": "secret" });
    const outside = join(dirname(root), "outside");
    write(outside, { "rtl/top.v": "secret" });
    symlinkSync(outside, join(root, "out"));
    symlinkSync("real", join(root, "in"));
  });

  test("a real one beside it is served", async () => {
    await open().require("real");
    expect(await open().readText("real", "rtl/top.v")).toBe("secret");
  });

  const attempts: [
    string,
    (projects: Projects, id: string) => Promise<unknown>,
  ][] = [
    ["require", (projects, id) => projects.require(id)],
    ["get", (projects, id) => projects.get(id)],
    ["files", (projects, id) => projects.files(id)],
    ["readText", (projects, id) => projects.readText(id, "rtl/top.v")],
    ["update", (projects, id) => projects.update(id, { top: "x" })],
    [
      "write",
      (projects, id) =>
        projects.write(
          id,
          "new.v",
          new Request("http://agent/", { method: "PUT", body: "x" }),
        ),
    ],
    ["removeFile", (projects, id) => projects.removeFile(id, "rtl/top.v")],
  ];
  test.each(attempts)("%s refuses it", async (_name, attempt) => {
    for (const id of ["out", "in"]) {
      const error = await attempt(open(), id).then(
        () => null,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(AgentError);
    }
    expect(existsSync(join(root, "real/rtl/top.v"))).toBe(true);
    expect(existsSync(join(root, "out/rtl/top.v"))).toBe(true);
    expect(existsSync(join(root, "out/new.v"))).toBe(false);
  });

  test("it is not listed", async () => {
    const ids = (await open().list()).map((project) => project.id);
    expect(ids).toEqual(["real"]);
  });
});
