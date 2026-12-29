import { describe, expect, test } from "bun:test";
import { vivadoProjectIdSchema } from "@repo/schemas/cloud";
import { parseStatus, remoteUrl, repositoryName } from "./git";

const SHA = "3f2a9c1d5e7b8a6f4c0d2e1b9a8f7c6d5e4b3a21";
const HASHES = `${"a".repeat(40)} ${"b".repeat(40)}`;
const REMOTE = "https://github.com/denizlg24/blinky.git";

const porcelain = (...lines: string[]) => `${lines.join("\n")}\n`;
const HEAD = [
  `# branch.oid ${SHA}`,
  "# branch.head main",
  "# branch.upstream origin/main",
  "# branch.ab +0 -0",
];

describe("parseStatus", () => {
  test("reads a clean branch", () => {
    const git = parseStatus(porcelain(...HEAD), "Add a counter", REMOTE);
    expect(git).toMatchObject({
      branch: "main",
      subject: "Add a counter",
      remote: REMOTE,
      dirty: false,
      behind: 0,
    });
    expect(git.commit?.length).toBeGreaterThanOrEqual(7);
    expect(SHA.startsWith(git.commit ?? "-")).toBe(true);
  });

  test("counts the commits behind, not those ahead", () => {
    const text = porcelain(...HEAD.slice(0, 3), "# branch.ab +12 -3");
    expect(parseStatus(text, "x", REMOTE).behind).toBe(3);
  });

  test("without an upstream there is no behind", () => {
    const text = porcelain(...HEAD.slice(0, 2));
    expect(parseStatus(text, "x", REMOTE).behind).toBeNull();
  });

  test("an upstream that is gone has no behind", () => {
    const text = porcelain(...HEAD.slice(0, 3));
    expect(parseStatus(text, "x", REMOTE).behind).toBeNull();
  });

  test("a detached head has a commit and no branch", () => {
    const git = parseStatus(
      porcelain(`# branch.oid ${SHA}`, "# branch.head (detached)"),
      "x",
      REMOTE,
    );
    expect(git.branch).toBeNull();
    expect(git.commit).not.toBeNull();
  });

  test("before the first commit there is a branch and no commit", () => {
    expect(
      parseStatus(
        porcelain("# branch.oid (initial)", "# branch.head main", "? top.v"),
        "",
        "",
      ),
    ).toEqual({
      commit: null,
      branch: "main",
      subject: null,
      remote: null,
      dirty: true,
      behind: null,
    });
  });

  test.each([
    ["modified", `1 .M N... 100644 100644 100644 ${HASHES} top.v`],
    ["staged", `1 A. N... 000000 100644 100644 ${HASHES} top.v`],
    ["renamed", `2 R. N... 100644 100644 100644 ${HASHES} R100 b.v\ta.v`],
    [
      "unmerged",
      `u UU N... 100644 100644 100644 100644 ${HASHES} ${"c".repeat(40)} top.v`,
    ],
    ["untracked", "? new.v"],
  ])("a %s file makes it dirty", (_name, line) => {
    expect(parseStatus(porcelain(...HEAD, line), "x", REMOTE).dirty).toBe(true);
  });

  test.each([
    "https://deniz:ghp_secret@github.com/denizlg24/blinky.git",
    "https://ghp_secret@github.com/denizlg24/blinky.git",
    "https://x-access-token:ghp_secret@github.com/denizlg24/blinky.git",
  ])("removes the credentials from %s", (remote) => {
    expect(parseStatus(porcelain(...HEAD), "x", remote).remote).toBe(REMOTE);
  });

  test("an ssh remote is kept", () => {
    const remote = "git@github.com:denizlg24/blinky.git";
    expect(parseStatus(porcelain(...HEAD), "x", remote).remote).toBe(remote);
  });
});

describe("repositoryName", () => {
  test.each([
    ["denizlg24/blinky", "blinky"],
    ["denizlg24/my_core.v2", "my_core.v2"],
    ["https://github.com/denizlg24/blinky", "blinky"],
    ["https://github.com/denizlg24/blinky.git", "blinky"],
    ["https://github.com/denizlg24/blinky/", "blinky"],
    ["https://github.com/denizlg24/blinky.git/", "blinky"],
    ["https://gitlab.com/group/sub/blinky.git", "blinky"],
    ["git@github.com:denizlg24/blinky.git", "blinky"],
    ["git@example.com:blinky.git", "blinky"],
  ])("%s is %s", (repository, name) => {
    expect(repositoryName(repository)).toBe(name);
  });

  test.each([
    "denizlg24/.github",
    "denizlg24/_private",
    "https://example.com/o/a~b.git",
    "https://example.com/o/two%20words",
    `https://example.com/o/${"x".repeat(150)}`,
  ])("%s still gives a valid project id", (repository) => {
    const name = repositoryName(repository);
    expect(vivadoProjectIdSchema.safeParse(name).success).toBe(true);
  });
});

describe("remoteUrl", () => {
  test("owner/name means GitHub", () => {
    expect(remoteUrl("denizlg24/blinky")).toMatch(
      /^https:\/\/github\.com\/denizlg24\/blinky(\.git)?$/,
    );
  });

  test.each([REMOTE, "git@example.com:o/blinky.git"])(
    "%s is already a remote",
    (remote) => {
      expect(remoteUrl(remote)).toBe(remote);
    },
  );
});
