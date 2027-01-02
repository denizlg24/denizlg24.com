import { describe, expect, test } from "bun:test";
import type { z } from "zod";

import {
  createHostJobInputSchema,
  createHostWorkspaceInputSchema,
  HOST_JOB_STATUSES,
  hostJobProgressRuleSchema,
  hostPathSchema,
  hostWorkspaceIdSchema,
  isHostJobActive,
  updateHostJobInputSchema,
} from "./host-jobs";

describe("a path in a workspace", () => {
  test.each([
    "a",
    "train.py",
    "runs/2027-01-02/loss.csv",
    "a..b",
    "..a",
    "a..",
    "...",
    "dir..name/a..b",
    ".hidden/file",
    "with space & more?.txt",
    "ação/µ.txt",
  ])("%p is fine and stays as it is", (path) => {
    expect(hostPathSchema.parse(path)).toBe(path);
  });

  test.each([
    ["nothing", ""],
    ["the root of the host", "/"],
    ["an absolute path", "/etc/passwd"],
    ["the parent", ".."],
    ["a path that starts at the parent", "../other"],
    ["a path that climbs in the middle", "a/../b"],
    ["a path that ends at a parent", "a/.."],
    ["a path that climbs further than it went down", "a/../../b"],
    ["a newline", "a\nb"],
    ["a trailing newline", "a\n"],
    ["a NUL", "a\0b"],
  ])("%s is refused", (_name, path) => {
    expect(hostPathSchema.safeParse(path).success).toBe(false);
  });

  test("has 1 to 1000 characters", () => {
    expect(hostPathSchema.safeParse("x".repeat(1)).success).toBe(true);
    expect(hostPathSchema.safeParse("x".repeat(1_000)).success).toBe(true);
    expect(hostPathSchema.safeParse("x".repeat(1_001)).success).toBe(false);
  });
});

describe("a workspace's name", () => {
  test.each(["a", "7", "aznik-rtl", "Run_2.1", "a..b", "x".repeat(100)])(
    "%p is fine",
    (id) => {
      expect(hostWorkspaceIdSchema.parse(id)).toBe(id);
    },
  );

  test.each([
    "",
    ".",
    "..",
    ".git",
    "-rf",
    "_private",
    "a/b",
    "../a",
    "a b",
    "a\n",
    "a\0",
    "a;reboot",
    "$(id)",
    "ação",
    "x".repeat(101),
  ])("%p is refused", (id) => {
    expect(hostWorkspaceIdSchema.safeParse(id).success).toBe(false);
  });
});

describe("a progress rule", () => {
  test("a marked total needs no other", () => {
    expect(
      hostJobProgressRuleSchema.parse({ template: "step {done}/{total}" }),
    ).toEqual({ template: "step {done}/{total}", total: null });
  });

  test("a given total needs no mark", () => {
    expect(
      hostJobProgressRuleSchema.parse({ template: "layer {done}", total: 36 }),
    ).toEqual({ template: "layer {done}", total: 36 });
  });

  test.each([
    ["the total before the count", { template: "{total} left of {done}" }],
    ["nothing but the marks", { template: "{done}{total}" }],
  ])("%s is fine", (_name, rule) => {
    expect(hostJobProgressRuleSchema.safeParse(rule).success).toBe(true);
  });

  test.each([
    ["nothing", { template: "", total: 10 }],
    ["no count", { template: "step", total: 10 }],
    ["only a total", { template: "of {total}" }],
    ["a count twice", { template: "{done} {done}", total: 10 }],
    ["a count twice with a total", { template: "{done} {done}/{total}" }],
    ["a total twice", { template: "{done}/{total}/{total}" }],
    [
      "a total twice and one given",
      { template: "{done}/{total}{total}", total: 1 },
    ],
    ["no total", { template: "layer {done}" }],
    ["a null total", { template: "layer {done}", total: null }],
    ["a total of zero", { template: "layer {done}", total: 0 }],
    ["a total below zero", { template: "layer {done}", total: -1 }],
    ["marks in another case", { template: "layer {DONE}", total: 3 }],
    ["two lines", { template: "a\n{done}", total: 3 }],
  ])("%s is refused", (_name, rule) => {
    expect(hostJobProgressRuleSchema.safeParse(rule).success).toBe(false);
  });
});

describe("a new job", () => {
  const least = { workspaceId: "aznik", command: "make sim" };

  test("asks for 4 processors, 8 GB and a day, at the back of the queue", () => {
    expect(createHostJobInputSchema.parse(least)).toEqual({
      workspaceId: "aznik",
      command: "make sim",
      cpus: 4,
      memoryGb: 8,
      weight: 100,
      timeoutMinutes: 1440,
      interactive: false,
      resume: false,
      front: false,
    });
  });

  test("keeps what was asked for", () => {
    const asked = {
      workspaceId: "aznik",
      command: "python train.py",
      label: "Overnight run",
      cpus: 12,
      memoryGb: 48,
      weight: 20,
      timeoutMinutes: 2880,
      interactive: true,
      resume: true,
      progressRule: { template: "layer {done}", total: 36 },
      front: true,
    };
    expect(createHostJobInputSchema.parse(asked)).toEqual(asked);
  });

  test("the command is trimmed at its ends only", () => {
    expect(
      createHostJobInputSchema.parse({
        ...least,
        command: " \n cd sim\n  make all \n\n",
      }).command,
    ).toBe("cd sim\n  make all");
  });

  test.each(["", " ", "\n\t \n"])("the command %p is none", (command) => {
    expect(
      createHostJobInputSchema.safeParse({ ...least, command }).success,
    ).toBe(false);
  });

  test("a command has at most 20,000 characters", () => {
    const of = (length: number) =>
      createHostJobInputSchema.safeParse({
        ...least,
        command: "x".repeat(length),
      }).success;
    expect(of(20_000)).toBe(true);
    expect(of(20_001)).toBe(false);
  });

  test.each([
    ["no workspace", { command: "make" }],
    ["no command", { workspaceId: "aznik" }],
    ["a workspace that climbs", { ...least, workspaceId: "../etc" }],
    ["no processors", { ...least, cpus: 0 }],
    ["half a processor", { ...least, cpus: 0.5 }],
    ["no memory", { ...least, memoryGb: 0 }],
    ["no weight", { ...least, weight: 0 }],
    ["no time", { ...least, timeoutMinutes: 0 }],
    ["an empty label", { ...least, label: "  " }],
    ["a misspelt key", { ...least, timeoutMinute: 5 }],
    ["a key of a job that is no input", { ...least, status: "running" }],
    [
      "a progress rule without a total",
      { ...least, progressRule: { template: "{done}" } },
    ],
  ])("%s is refused", (_name, input) => {
    expect(createHostJobInputSchema.safeParse(input).success).toBe(false);
  });
});

describe("an update", () => {
  const single: z.infer<typeof updateHostJobInputSchema>[] = [
    { label: "Night run" },
    { label: null },
    { cpus: 2 },
    { memoryGb: 16 },
    { weight: 10 },
    { timeoutMinutes: 60 },
    { resume: false },
    { resume: true },
    { progressRule: null },
    { progressRule: { template: "layer {done}", total: 36 } },
  ];

  test.each(single)("of %j changes nothing else", (input) => {
    expect(updateHostJobInputSchema.parse(input)).toEqual(input);
    expect(Object.keys(updateHostJobInputSchema.parse(input))).toEqual(
      Object.keys(input),
    );
  });

  test("of nothing sets no defaults", () => {
    expect(Object.keys(updateHostJobInputSchema.parse({}))).toEqual([]);
  });

  test.each([
    { cpus: 0 },
    { memoryGb: 0 },
    { weight: 0 },
    { timeoutMinutes: 0 },
    { label: "" },
    { timeoutMinute: 5 },
    { cpus: 2, command: "id" },
    { front: true },
    { progressRule: { template: "no count", total: 1 } },
  ])("of %j is refused", (input) => {
    expect(updateHostJobInputSchema.safeParse(input).success).toBe(false);
  });
});

describe("a workspace's repository", () => {
  const parse = (repository: string) =>
    createHostWorkspaceInputSchema.safeParse({ id: "aznik", repository });

  test("may be left out", () => {
    expect(createHostWorkspaceInputSchema.parse({ id: "aznik" })).toEqual({
      id: "aznik",
    });
  });

  test.each([
    "https://github.com/denizlg24/denizlg24.com",
    "https://github.com/denizlg24/denizlg24.com.git",
    "https://git.example.test:8443/a/b.git",
  ])("%s is fine", (repository) => {
    expect(parse(repository).data?.repository).toBe(repository);
  });

  test.each([
    ["nothing", ""],
    ["http", "http://github.com/a/b"],
    ["ssh", "ssh://git@github.com/a/b"],
    ["the short form of ssh", "git@github.com:a/b.git"],
    ["git", "git://github.com/a/b"],
    ["a file", "file:///etc"],
    ["a command", "ext::sh -c id"],
    ["an option", "--upload-pack=id"],
    ["no scheme", "github.com/a/b"],
    ["a user", "https://user@github.com/a/b"],
    ["a user and a password", "https://user:secret@github.com/a/b"],
    ["a password alone", "https://:secret@github.com/a/b"],
    ["a single quote", "https://github.com/a/b'c"],
    ["a double quote", 'https://github.com/a/b"c'],
    ["a space", "https://github.com/a/b c"],
    ["a space at the end", "https://github.com/a/b "],
    ["a newline", "https://github.com/a/b\nid"],
  ])("%s is refused", (_name, repository) => {
    expect(parse(repository).success).toBe(false);
  });
});

test("only queued and running jobs are active", () => {
  expect(HOST_JOB_STATUSES.filter(isHostJobActive)).toEqual([
    "queued",
    "running",
  ]);
});
