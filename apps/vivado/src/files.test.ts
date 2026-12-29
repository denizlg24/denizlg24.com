import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AgentError } from "./errors";
import {
  matchGlobs,
  readTextIfSmall,
  resolveForWrite,
  resolveInside,
  walk,
  writeAtomic,
} from "./files";

const base = realpathSync(mkdtempSync(join(tmpdir(), "vivado-files-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let root = "";
let outside = "";
let count = 0;
beforeEach(() => {
  root = join(base, `${count++}`, "project");
  outside = `${root}-secret`;
  mkdirSync(root, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.v"), "secret");
});

function put(path: string, content = ""): string {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

async function refusal(promise: Promise<string>): Promise<AgentError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AgentError) return error;
    throw error;
  }
  throw new Error("the path was accepted");
}

describe("resolveInside", () => {
  test("returns the real path of a file and of a directory", async () => {
    const file = put("rtl/top.v");
    expect(await resolveInside(root, "rtl/top.v")).toBe(file);
    expect(await resolveInside(root, "rtl")).toBe(join(root, "rtl"));
  });

  test("a missing file is 404", async () => {
    expect((await refusal(resolveInside(root, "none.v"))).status).toBe(404);
  });

  test("leaving through .. is 404, even into a sibling with the same prefix", async () => {
    put("rtl/top.v");
    for (const path of [
      "..",
      "../project-secret/secret.v",
      "rtl/../../project-secret/secret.v",
    ]) {
      expect((await refusal(resolveInside(root, path))).status).toBe(404);
    }
  });

  test("a symlink out of the project is 404", async () => {
    symlinkSync(join(outside, "secret.v"), join(root, "file.v"));
    symlinkSync(outside, join(root, "dir"));
    symlinkSync(join(root, "nowhere"), join(root, "dangling"));
    for (const path of ["file.v", "dir", "dir/secret.v", "dangling"]) {
      expect((await refusal(resolveInside(root, path))).status).toBe(404);
    }
  });

  test("a symlink that stays inside gives its target", async () => {
    const file = put("rtl/top.v");
    symlinkSync("rtl/top.v", join(root, "link.v"));
    symlinkSync("rtl", join(root, "src"));
    expect(await resolveInside(root, "link.v")).toBe(file);
    expect(await resolveInside(root, "src/top.v")).toBe(file);
  });
});

describe("resolveForWrite", () => {
  test("creates the missing parents and not the file", async () => {
    const path = await resolveForWrite(root, "a/b/c.v");
    expect(path).toBe(join(root, "a/b/c.v"));
    expect(existsSync(join(root, "a/b"))).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  test("allows an existing file, leaving it as it was", async () => {
    const file = put("top.v", "old");
    expect(await resolveForWrite(root, "top.v")).toBe(file);
    expect(readFileSync(file, "utf8")).toBe("old");
  });

  test("refuses to leave through ..", async () => {
    await refusal(resolveForWrite(root, "../project-secret/new.v"));
    await refusal(resolveForWrite(root, "a/../../project-secret/new.v"));
    await refusal(resolveForWrite(root, "../elsewhere/new.v"));
    expect(readdirSync(outside)).toEqual(["secret.v"]);
    expect(existsSync(join(dirname(root), "elsewhere"))).toBe(false);
  });

  test("refuses a parent that links out, and creates nothing there", async () => {
    symlinkSync(outside, join(root, "link"));
    await refusal(resolveForWrite(root, "link/new.v"));
    await refusal(resolveForWrite(root, "link/deep/er/new.v"));
    expect(readdirSync(outside)).toEqual(["secret.v"]);
  });

  test("refuses to write over a symlink, wherever it points", async () => {
    put("top.v");
    symlinkSync(join(outside, "secret.v"), join(root, "out.v"));
    symlinkSync("top.v", join(root, "in.v"));
    symlinkSync(join(outside, "new.v"), join(root, "dangling.v"));
    for (const path of ["out.v", "in.v", "dangling.v"]) {
      await refusal(resolveForWrite(root, path));
    }
  });

  test("refuses to write over a directory", async () => {
    put("rtl/top.v");
    await refusal(resolveForWrite(root, "rtl"));
  });
});

const paths = async (includeGenerated?: boolean) => {
  const { files } = await walk(root, { limit: 1000, includeGenerated });
  return files.map((file) => file.path).sort();
};

describe("walk", () => {
  test("an empty project has no files", async () => {
    expect(await walk(root, { limit: 10 })).toEqual({
      files: [],
      truncated: false,
    });
  });

  test("gives each file's relative path, size and time", async () => {
    const file = put("rtl/top.v", "ação");
    const time = new Date("2026-12-29T10:00:00.000Z");
    utimesSync(file, time, time);
    const { files } = await walk(root, { limit: 10 });
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: "rtl/top.v", bytes: 6 });
    expect(Date.parse(files[0]?.modifiedAt ?? "")).toBe(time.getTime());
  });

  test("lists regular files only and follows no symlink", async () => {
    put("rtl/top.v");
    symlinkSync(join(outside, "secret.v"), join(root, "file.v"));
    symlinkSync(outside, join(root, "dir"));
    symlinkSync("..", join(root, "rtl/loop"));
    Bun.spawnSync(["mkfifo", join(root, "pipe")]);
    expect(await paths()).toEqual(["rtl/top.v"]);
  });

  const GENERATED = [
    ".git/HEAD",
    "node_modules/x/index.js",
    "p/blinky.runs/synth_1/top.dcp",
    "p/blinky.cache/wt/a",
    "p/blinky.sim/sim_1/b",
    "p/blinky.hw/c",
    "p/blinky.ip_user_files/d",
  ];

  test("skips generated directories at any depth", async () => {
    for (const path of GENERATED) put(path);
    put(".Xil/a");
    put("p/.Xil/b");
    put(".gitignore");
    put("p/blinky.xpr");
    expect(await paths()).toEqual([".gitignore", "p/blinky.xpr"]);
  });

  test("includeGenerated keeps all of them but .Xil", async () => {
    for (const path of GENERATED) put(path);
    put(".Xil/a");
    put("p/.Xil/b");
    put("top.v");
    expect(await paths(true)).toEqual([...GENERATED, "top.v"].sort());
  });

  test("is truncated only past the limit", async () => {
    for (const name of ["a", "b/c", "b/d"]) put(name);
    const exact = await walk(root, { limit: 3 });
    expect([exact.files.length, exact.truncated]).toEqual([3, false]);
    const over = await walk(root, { limit: 2 });
    expect([over.files.length, over.truncated]).toEqual([2, true]);
  });
});

describe("matchGlobs", () => {
  test("no pattern matches nothing", () => {
    expect(matchGlobs(["a.v"], [])).toEqual([]);
    expect(matchGlobs([], ["**/*.v"])).toEqual([]);
  });

  test("** matches at the root and at any depth", () => {
    expect(
      matchGlobs(["top.v", "rtl/a.v", "rtl/x/b.v", "a.sv"], ["**/*.v"]),
    ).toEqual(["top.v", "rtl/a.v", "rtl/x/b.v"]);
  });

  test("* stays in its directory", () => {
    expect(matchGlobs(["rtl/a.v", "rtl/x/b.v"], ["rtl/*.v"])).toEqual([
      "rtl/a.v",
    ]);
  });

  test("keeps the input order and lists a path once", () => {
    expect(
      matchGlobs(["z.v", "a.v", "m.sv"], ["**/*.sv", "a.v", "**/*.v", "*.v"]),
    ).toEqual(["z.v", "a.v", "m.sv"]);
  });

  test("results and .gen match only when the pattern names them", () => {
    const all = [
      "top.v",
      "results/netlist.v",
      "sub/results/netlist.v",
      "ip/fifo.gen/sim/fifo.v",
    ];
    expect(matchGlobs(all, ["**/*.v"])).toEqual(["top.v"]);
    expect(matchGlobs(all, ["results/*.v"])).toEqual(["results/netlist.v"]);
    expect(matchGlobs(all, ["**/results/*.v"])).toEqual([
      "results/netlist.v",
      "sub/results/netlist.v",
    ]);
    expect(matchGlobs(all, ["ip/fifo.gen/**/*.v"])).toEqual([
      "ip/fifo.gen/sim/fifo.v",
    ]);
    expect(matchGlobs(all, ["**/*.gen/**"])).toEqual([
      "ip/fifo.gen/sim/fifo.v",
    ]);
  });

  test("a name that only resembles them is an ordinary one", () => {
    const all = ["myresults/a.v", "results.v", "gen/b.v", "fifo.gen.v"];
    expect(matchGlobs(all, ["**/*.v"])).toEqual(all);
  });
});

describe("readTextIfSmall", () => {
  test("reads a file up to the limit and not past it", async () => {
    const file = put("top.v", "ação");
    expect(await readTextIfSmall(file, 6)).toBe("ação");
    expect(await readTextIfSmall(file, 5)).toBeNull();
    expect(await readTextIfSmall(put("empty.v"), 5)).toBe("");
  });

  test("a pipe nobody writes to is null, at once", async () => {
    const pipe = join(root, "pipe");
    Bun.spawnSync(["mkfifo", pipe]);
    const answer = await Promise.race([
      readTextIfSmall(pipe, 1_000),
      Bun.sleep(2_000).then(() => "blocked"),
    ]);
    // Opening both ends lets a reader stuck in open() go, so the run can end.
    if (answer === "blocked") Bun.spawnSync(["sh", "-c", `: <> "${pipe}"`]);
    expect(answer).toBeNull();
  }, 10_000);

  test("a symlink is refused, wherever it points", async () => {
    put("top.v", "x");
    symlinkSync("top.v", join(root, "in.v"));
    symlinkSync(join(outside, "secret.v"), join(root, "out.v"));
    for (const name of ["in.v", "out.v"]) {
      await expect(readTextIfSmall(join(root, name), 1_000)).rejects.toThrow();
    }
  });
});

describe("writeAtomic", () => {
  test("creates a file and replaces it", async () => {
    const path = join(root, "state.json");
    await writeAtomic(path, "one");
    await writeAtomic(path, "2");
    expect(readFileSync(path, "utf8")).toBe("2");
    expect(readdirSync(root)).toEqual(["state.json"]);
  });

  test("of many writes at once one wins whole, and nothing is left over", async () => {
    const path = join(root, "state.json");
    const values = Array.from({ length: 100 }, (_, i) =>
      `${i}`.padStart(4, "0").repeat(10_000),
    );
    await Promise.all(values.map((value) => writeAtomic(path, value)));
    expect(values.includes(readFileSync(path, "utf8"))).toBe(true);
    expect(readdirSync(root)).toEqual(["state.json"]);
  });
});
