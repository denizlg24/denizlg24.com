import { describe, expect, it } from "bun:test";
import type { AgentDeploymentRequest } from "@repo/schemas/cloud";

import { deploymentRequest } from "./fixtures";
import { buildArguments, buildInputsDigest, buildInputsKey } from "./promotion";

/** The build arguments Docker accepts without an `ARG`, per its reference. */
const PREDEFINED = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "FTP_PROXY",
  "ftp_proxy",
  "NO_PROXY",
  "no_proxy",
  "ALL_PROXY",
  "all_proxy",
];

/** What is listed beyond the names of a Dockerfile that declares none. */
function declared(...lines: string[]): string[] {
  const names = buildArguments(lines.join("\n"));
  const always = buildArguments("FROM scratch\n");
  if (names === null || always === null)
    throw new Error("the build reads everything");
  return [...new Set(names)].filter((name) => !always.includes(name)).sort();
}

describe("buildArguments", () => {
  it("always lists the proxy names beside the declared ones", () => {
    for (const dockerfile of ["", "FROM scratch\n", "FROM a\nARG COMMIT\n"])
      expect(buildArguments(dockerfile)).toEqual(
        expect.arrayContaining(PREDEFINED),
      );
  });

  it.each<[string, string[], string[]]>([
    [
      "one before and one after FROM",
      ["ARG TAG", "FROM a:$TAG", "ARG B"],
      ["B", "TAG"],
    ],
    ["a default", ["ARG PORT=3000"], ["PORT"]],
    ["an empty default", ["ARG PORT="], ["PORT"]],
    ["a default with an equals sign", ["ARG URL=https://x.test/?a=b"], ["URL"]],
    ["a quoted default with spaces", ['ARG NAME="a b" B'], ["B", "NAME"]],
    [
      "a quoted default that looks like another",
      ["ARG A='x B=y' C"],
      ["A", "C"],
    ],
    ["several on a line", ["ARG A B=2 C"], ["A", "B", "C"]],
    ["lower and mixed case instructions", ["arg a", "Arg B"], ["B", "a"]],
    [
      "names that differ by case",
      ["ARG TOKEN", "ARG token"],
      ["TOKEN", "token"],
    ],
    ["indentation and tabs", ["  ARG A", "\tARG\tB"], ["A", "B"]],
    [
      "underscores and digits",
      ["ARG NEXT_PUBLIC_API_2"],
      ["NEXT_PUBLIC_API_2"],
    ],
    [
      "one in a later stage",
      ["FROM a AS b", "RUN x", "FROM c", "ARG Z"],
      ["Z"],
    ],
    ["the same one twice", ["ARG A", "FROM a", "ARG A"], ["A"]],
  ])("lists %s", (_, lines, names) => {
    expect(declared(...lines)).toEqual(names);
  });

  it.each<[string, string[], string[]]>([
    ["a continuation", ["ARG A \\", "  B=2 \\", "  C"], ["A", "B", "C"]],
    ["a continuation right after ARG", ["ARG \\", "  A"], ["A"]],
    ["a continuation with trailing spaces", ["ARG A \\  ", "  B"], ["A", "B"]],
    [
      "a comment inside a continuation",
      ["ARG A \\", "# not C", "  B"],
      ["A", "B"],
    ],
    [
      "an empty line inside a continuation",
      ["ARG A \\", "", "  B"],
      ["A", "B"],
    ],
    [
      "another escape character",
      ["# escape=`", "FROM a", "ARG A `", "  B"],
      ["A", "B"],
    ],
  ])("follows %s", (_, lines, names) => {
    expect(declared(...lines)).toEqual(names);
  });

  it("reads Windows line endings", () => {
    const names = buildArguments("FROM a\r\nARG A\r\nARG B=1 \\\r\n  C\r\n");
    expect(names).toEqual(expect.arrayContaining(["A", "B", "C"]));
    expect(names?.filter((name) => /\s/.test(name))).toEqual([]);
  });

  it.each([
    ["a comment", "# ARG A"],
    ["an indented comment", "  # ARG A"],
    ["an ENV of that name", "ENV ARG=1"],
    ["an instruction that starts the same", "ARGUMENT A"],
    ["a shell command", "RUN echo ARG A"],
  ])("does not take %s for a declaration", (_, line) => {
    expect(declared("FROM a", line)).toEqual([]);
  });

  it.each([
    ["RUN --mount=type=secret,id=forge-env cat /run/secrets/forge-env"],
    ["RUN --mount=id=forge-env,type=secret make"],
    ["run --mount=type=secret,id=x make"],
    ["RUN --mount=type=cache,target=/c --mount=type=secret,id=x make"],
    ["RUN \\\n  --mount=type=secret,id=x \\\n  make"],
    ["RUN --mount=type=cache,target=/c \\\n  --mount=type=secret,id=x make"],
    ["RUN --mount=type=secret,id=x make\r"],
    ["RUN \\\r\n  --mount=type=secret,id=x make\r"],
    ["RUN --mount=type=cache,target=/c \\\n\n  --mount=type=secret,id=x make"],
  ])("is null when a secret is mounted: %j", (instruction) => {
    expect(buildArguments(`FROM a\nARG A\n${instruction}\n`)).toBeNull();
  });

  it("is a list when only a cache is mounted", () => {
    expect(
      declared("ARG A", "RUN --mount=type=cache,target=/root/.bun bun i"),
    ).toEqual(["A"]);
  });
});

describe("buildInputsDigest", () => {
  type Input = Parameters<typeof buildInputsDigest>[0];
  type Build = Partial<AgentDeploymentRequest["build"]>;

  const request = (build: Build = {}, sha = "a1".repeat(20)) => {
    const { repository, build: defaults } = deploymentRequest({
      repository: { owner: "denizlg24", name: "app", ref: "main", sha },
      build: {
        rootDirectory: "apps/x",
        dockerfilePath: "Dockerfile",
        ...build,
      },
    });
    return { repository, build: defaults };
  };
  const digest = (overrides: Partial<Input> = {}) =>
    buildInputsDigest({
      key: "key-1",
      request: request(),
      builder: "dockerfile",
      args: ["COMMIT", "API_URL"],
      env: { COMMIT: "1", API_URL: "https://x", UNLISTED: "u" },
      ...overrides,
    });

  it("is 64 hex characters and stable", () => {
    expect(digest()).toMatch(/^[0-9a-f]{64}$/);
    expect(digest()).toBe(digest());
  });

  it("does not depend on the order of the environment or the names", () => {
    expect(
      digest({
        env: { UNLISTED: "u", API_URL: "https://x", COMMIT: "1" },
      }),
    ).toBe(digest());
    expect(digest({ args: ["API_URL", "COMMIT"] })).toBe(digest());
  });

  it("does not depend on a variable the build cannot read", () => {
    const others: Record<string, string>[] = [
      { COMMIT: "1", API_URL: "https://x" },
      { COMMIT: "1", API_URL: "https://x", UNLISTED: "other", MORE: "m" },
    ];
    for (const env of others) expect(digest({ env })).toBe(digest());
  });

  it.each<[string, Partial<Input>]>([
    ["commit", { request: request({}, "b2".repeat(20)) }],
    ["builder", { builder: "nixpacks" }],
    ["root directory", { request: request({ rootDirectory: "apps/y" }) }],
    [
      "Dockerfile path",
      { request: request({ dockerfilePath: "Dockerfile.dev" }) },
    ],
    ["key", { key: "key-2" }],
    ["listed value", { env: { COMMIT: "2", API_URL: "https://x" } }],
    ["listed variable missing", { env: { COMMIT: "1" } }],
    ["listed variable empty", { env: { COMMIT: "1", API_URL: "" } }],
  ])("differs for another %s", (_, overrides) => {
    expect(digest(overrides)).not.toBe(digest());
  });

  it("tells a missing listed variable from an empty one", () => {
    expect(digest({ env: { COMMIT: "1" } })).not.toBe(
      digest({ env: { COMMIT: "1", API_URL: "" } }),
    );
  });

  it("does not confuse where one value ends and the next begins", () => {
    const pair = (A: string, B: string) =>
      digest({ args: ["A", "B"], env: { A, B } });
    expect(pair("x\nB=y", "z")).not.toBe(pair("x", "y\nB=z"));
    expect(pair("1", "2")).not.toBe(pair("2", "1"));
    expect(pair("12", "")).not.toBe(pair("1", "2"));
  });

  it("without names depends on the whole environment", () => {
    const all = (env: Record<string, string>) => digest({ args: null, env });
    const first = all({ A: "1", B: "2" });
    expect(all({ B: "2", A: "1" })).toBe(first);
    const others: Record<string, string>[] = [
      { A: "1", B: "3" },
      { A: "1" },
      { A: "1", B: "2", C: "" },
      { A: "1", C: "2" },
    ];
    for (const env of others) expect(all(env)).not.toBe(first);
  });

  it("does not depend on the start command of a Dockerfile", () => {
    expect(digest({ request: request({ startCommand: "bun start" }) })).toBe(
      digest(),
    );
  });

  it("does not depend on an image the run was told to promote", () => {
    const promote = {
      deploymentId: crypto.randomUUID(),
      reference: null,
      record: {
        imageId: `sha256:${"a".repeat(64)}`,
        builder: "dockerfile" as const,
        args: null,
        inputs: "b".repeat(64),
      },
    };
    expect(digest({ request: request({ promote }) })).toBe(digest());
  });

  it("the key differs per agent token and does not contain it", () => {
    const token = "t".repeat(48);
    expect(buildInputsKey(token)).toBe(buildInputsKey(token));
    expect(buildInputsKey(token)).not.toBe(buildInputsKey("u".repeat(48)));
    expect(buildInputsKey(token)).not.toContain(token);
  });
});
