import { describe, expect, test } from "bun:test";
import type { RunnerMergeCommand, RunnerMergeResult } from "@repo/schemas";
import { type CommandDeps, handleMerge } from "./commands";
import type { Pull } from "./github";

const SHA = "a".repeat(40);
const MERGE_SHA = "c".repeat(40);

const command: RunnerMergeCommand = {
  type: "merge",
  sprintId: "s1",
  repo: "denizlg24/sprint-e2e",
  prNumber: 7,
  sha: SHA,
};

function pull(ref: string, overrides: Partial<Pull> = {}): Pull {
  return {
    number: 7,
    node_id: "PR_node",
    html_url: "https://github.com/denizlg24/sprint-e2e/pull/7",
    state: "open",
    draft: false,
    head: { sha: SHA, ref },
    ...overrides,
  };
}

function deps(getPull: () => Promise<Pull>) {
  const merges: [string, number, string][] = [];
  const reports: { sprintId: string; result: RunnerMergeResult }[] = [];
  const value: CommandDeps = {
    web: {
      mergeResult: async (sprintId, result) => {
        reports.push({ sprintId, result });
      },
      prState: async () => {},
    },
    runTokens: {
      get: async () => ({
        token: "ghs",
        expiresAt: Date.now() + 3_600_000,
        permissions: { contents: "write" },
      }),
    },
    github: () => ({
      getPull,
      merge: async (repo, number, sha) => {
        merges.push([repo, number, sha]);
        return { ok: true, sha: MERGE_SHA };
      },
    }),
  };
  return { value, merges, reports };
}

describe("handleMerge", () => {
  test.each([
    "incident-fix/7",
    "incident-fix/auto-1-9f2c",
    "incident-fix/nested/deeper",
  ])("refuses a pull request from %s and tells web", async (ref) => {
    const { value, merges, reports } = deps(async () => pull(ref));
    await handleMerge(command, value);
    expect(merges).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.sprintId).toBe("s1");
    expect(reports[0]?.result.ok).toBe(false);
    expect(reports[0]?.result.mergeSha).toBeUndefined();
    expect(reports[0]?.result.error).toBeTruthy();
  });

  test.each([
    "sprint/e2e-ab12",
    "incident-fixes/7",
    "sprint/incident-fix/7",
    "incident-fix",
  ])("merges %s at the commanded sha", async (ref) => {
    const { value, merges, reports } = deps(async () => pull(ref));
    await handleMerge(command, value);
    expect(merges).toEqual([["denizlg24/sprint-e2e", 7, SHA]]);
    expect(reports).toEqual([
      { sprintId: "s1", result: { ok: true, mergeSha: MERGE_SHA } },
    ]);
  });

  test("merges nothing while the head branch cannot be read", async () => {
    const { value, merges } = deps(async () => {
      throw new Error("GitHub is down");
    });
    await handleMerge(command, value).catch(() => {});
    expect(merges).toEqual([]);
  });
});
