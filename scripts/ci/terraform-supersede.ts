#!/usr/bin/env bun
/**
 * Keeps an overtaken push run from deploying over a newer commit.
 *
 *   bun scripts/ci/terraform-supersede.ts state <state.json> <commit-sha>
 *   bun scripts/ci/terraform-supersede.ts plan <plan.json>
 *
 * `state` exits 0 to apply, 3 to skip and 1 when the recorded commit cannot be
 * compared. `plan` exits 1 when a deployment would be replaced destroy-first,
 * which loses the recorded commit if the new deployment fails.
 */
import {
  DEPLOYMENT_TYPE,
  evaluatePlan,
  isRecord,
  moduleResources,
  type ResourceChange,
  readJson,
} from "./terraform-plan-guard";

const COMMIT_SHA = /^[0-9a-f]{40}$/;
const SKIP_EXIT = 3;

/** Whether the run's commit is an ancestor of a recorded one. */
export type Ancestry = "ancestor" | "not-ancestor" | "unknown";

export interface RecordedCommit {
  /** Null when state holds something that is not a commit id. */
  sha: string | null;
  ancestry: Ancestry;
}

export interface ApplyDecision {
  action: "apply" | "skip" | "refuse";
  summary: string;
}

export function recordedCommits(state: unknown): (string | null)[] {
  if (!isRecord(state) || typeof state.format_version !== "string") {
    throw new Error("Cannot read the state: unexpected shape");
  }
  const root = isRecord(state.values) ? state.values.root_module : undefined;
  return moduleResources(root).flatMap((resource) => {
    if (!isRecord(resource) || resource.type !== DEPLOYMENT_TYPE) return [];
    const sha = isRecord(resource.values) ? resource.values.commit_sha : null;
    const commit = typeof sha === "string" ? sha.toLowerCase() : "";
    return [COMMIT_SHA.test(commit) ? commit : null];
  });
}

export function decideApply(
  candidate: string,
  recorded: readonly RecordedCommit[],
): ApplyDecision {
  if (recorded.length === 0) {
    return { action: "apply", summary: "No commit recorded, applying" };
  }
  const others = recorded.filter(({ sha }) => sha !== candidate);
  const unknown = others.find(
    ({ sha, ancestry }) => sha === null || ancestry === "unknown",
  );
  if (unknown) {
    return {
      action: "refuse",
      summary: `Refused: cannot compare ${candidate} with the recorded ${unknown.sha ?? "value, which is not a commit id"}. Dispatch the workflow to deploy it`,
    };
  }
  const newer = others.find(({ ancestry }) => ancestry === "ancestor");
  if (newer) {
    return {
      action: "skip",
      summary: `Skipped: ${candidate} is older than the recorded ${newer.sha}`,
    };
  }
  return { action: "apply", summary: "Not overtaken, applying" };
}

export function destroyFirstDeployments(
  changes: readonly ResourceChange[],
): string[] {
  return changes
    .filter(
      ({ type, actions }) =>
        type === DEPLOYMENT_TYPE &&
        actions[0] === "delete" &&
        actions.includes("create"),
    )
    .map(({ address }) => address);
}

async function ancestry(
  candidate: string,
  recorded: string | null,
): Promise<Ancestry> {
  if (recorded === null) return "unknown";
  const proc = Bun.spawn(
    ["git", "merge-base", "--is-ancestor", candidate, recorded],
    { stdout: "ignore", stderr: "ignore" },
  );
  const code = await proc.exited;
  if (code === 0) return "ancestor";
  // A shallow clone also answers 1 when the history between them is missing.
  return code === 1 && !(await isShallow()) ? "not-ancestor" : "unknown";
}

async function isShallow(): Promise<boolean> {
  const proc = Bun.spawn(["git", "rev-parse", "--is-shallow-repository"], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const output = await new Response(proc.stdout).text();
  await proc.exited;
  return output.trim() !== "false";
}

async function main() {
  const [command, path, candidate, ...rest] = process.argv.slice(2);
  if (command === "plan" && path && !candidate) {
    const addresses = destroyFirstDeployments(
      evaluatePlan(await readJson(path)).changes,
    );
    if (addresses.length === 0) return;
    console.log(
      `Apply is refused, set create_before_destroy on: ${addresses.join(", ")}`,
    );
    process.exit(1);
  }
  if (
    command !== "state" ||
    !path ||
    rest.length > 0 ||
    !COMMIT_SHA.test(candidate ?? "")
  ) {
    console.error(
      "usage: terraform-supersede.ts state <state.json> <commit-sha> | plan <plan.json>",
    );
    process.exit(2);
  }
  const sha = candidate ?? "";
  const recorded = await Promise.all(
    recordedCommits(await readJson(path)).map(async (commit) => ({
      sha: commit,
      ancestry: await ancestry(sha, commit),
    })),
  );
  const decision = decideApply(sha, recorded);
  console.log(decision.summary);
  if (decision.action === "skip") process.exit(SKIP_EXIT);
  if (decision.action === "refuse") process.exit(1);
}

if (import.meta.main) await main();
