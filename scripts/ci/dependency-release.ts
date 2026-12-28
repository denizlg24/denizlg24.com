#!/usr/bin/env bun
/**
 * Ships the dependency sprint's pull request: merges it once CI is green on
 * the reviewed commit, approves the release gates that merge raised, follows
 * every release and checks the sites. One pass per launch; launchd repeats it.
 *
 * It runs as the owner, so it executes nothing from the pull request: the
 * sprint installs and tests the new packages inside its sandbox.
 *
 *   bun scripts/ci/dependency-release.ts [--dry-run]
 */
import { mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const REPO = "denizlg24/denizlg24.com";
export const SPRINT_BRANCH_PREFIX = "deps/auto-";
const SPRINT_AUTHOR = "app/denizlg24-forge";
const ACTIONS_BRANCH_PREFIX = "dependabot/github_actions/";
const DEPENDABOT_AUTHOR = "app/dependabot";
/** Runs on every pull request, so its absence means CI has not started. */
const FIRST_CHECK = "Select relevant checks";
const APPROVABLE_ENVIRONMENTS = new Set(["forge", "terraform-production"]);
const MAX_ATTEMPTS = 3;
const SETTLE_MS = 3 * 60_000;
const FOLLOW_LIMIT_MS = 6 * 60 * 60_000;
const ADOPT_MS = 24 * 60 * 60_000;

const SITES: Record<string, string> = {
  api: "https://api.denizlg24.com/healthz",
  site: "https://denizlg24.com/",
  web: "https://admin.denizlg24.com/",
  "ai-gateway": "https://ai-gateway.denizlg24.com/healthz",
  auth: "https://auth.denizlg24.com/",
  browser: "https://browser.denizlg24.com/",
  cloud: "https://cloud.denizlg24.com/",
  "email-classifier": "https://classifier.denizlg24.com/",
  envoy: "https://envoy.denizlg24.com/",
  forge: "https://forge.denizlg24.com/",
  latex: "https://latex.denizlg24.com/healthz",
  llms: "https://llms.denizlg24.com/healthz",
  macros: "https://macros.denizlg24.com/",
  "macros-admin": "https://macros-admin.denizlg24.com/healthz",
  "macros-vision": "https://macros-vision.denizlg24.com/",
  mcp: "https://mcp.denizlg24.com/",
  nutrition: "https://nutrition.denizlg24.com/health",
  print: "https://print.denizlg24.com/healthz",
  sandbox: "https://sandbox.denizlg24.com/",
  sobra: "https://sobra.denizlg24.com/healthz",
  speech: "https://speech.denizlg24.com/",
  status: "https://status.denizlg24.com/",
  stockwatcher: "https://stockwatcher.denizlg24.com/",
  storage: "https://storage.denizlg24.com/",
  stream: "https://stream.denizlg24.com/",
  "stream-relay": "https://stream-relay.denizlg24.com/",
};

export interface Check {
  name: string;
  state: "pass" | "pending" | "fail" | "skipping" | "cancel";
}

export interface PullRequest {
  author: string;
  headRef: string;
  title: string;
  draft: boolean;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  /** Empty when nobody has reviewed. */
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | "";
  /** The changes were requested on a commit that is no longer the head. */
  reviewStale: boolean;
  files: string[];
  checks: Check[];
}

export const STALE_REVIEW = "the review is about an older commit";

export interface Review {
  reviewer: string;
  state: string;
  commit: string;
}

/**
 * Whether every review that still blocks is about an older commit. `reviews`
 * is oldest first; a comment leaves its author's earlier verdict standing.
 */
export function isReviewStale(reviews: Review[], head: string): boolean {
  const verdicts = new Map<string, Review>();
  for (const review of reviews) {
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) {
      verdicts.set(review.reviewer, review);
    }
  }
  const blocking = [...verdicts.values()].filter(
    (review) => review.state === "CHANGES_REQUESTED",
  );
  return (
    blocking.length > 0 && blocking.every((review) => review.commit !== head)
  );
}

export interface MainRun {
  name: string;
  status: string;
}

export type MergeDecision =
  | { action: "merge" }
  /** `hold` needs a person and is reported; `wait` resolves by itself. */
  | { action: "ignore" | "wait" | "hold"; reason: string };

const isProtected = (path: string) =>
  path.startsWith(".github/") ||
  path.startsWith("infra/") ||
  /(^|\/)(drizzle|migrations)\//.test(path);

function isMajorOrUnknown(title: string): boolean {
  // A pinned commit reads as a hash, which says nothing about the size.
  const versions = / from v?(\d+)(?:\.\d+)* to v?(\d+)(?:\.\d+)*(?=\s|$)/.exec(
    title,
  );
  return !versions || versions[1] !== versions[2];
}

export function decideMerge(
  pull: PullRequest,
  mainRuns: MainRun[],
): MergeDecision {
  const fromSprint =
    pull.author === SPRINT_AUTHOR &&
    pull.headRef.startsWith(SPRINT_BRANCH_PREFIX);
  const fromActions =
    pull.author === DEPENDABOT_AUTHOR &&
    pull.headRef.startsWith(ACTIONS_BRANCH_PREFIX);
  if (!fromSprint && !fromActions) {
    return { action: "ignore", reason: "not a dependency release" };
  }
  // The sprint leaves draft only after its review approved the change.
  if (pull.draft) return { action: "wait", reason: "still a draft" };

  if (fromSprint) {
    const path = pull.files.find(isProtected);
    if (path) return { action: "hold", reason: `it changes ${path}` };
  } else {
    const path = pull.files.find(
      (file) => !file.startsWith(".github/workflows/"),
    );
    if (path) return { action: "hold", reason: `it changes ${path}` };
    if (isMajorOrUnknown(pull.title)) {
      return { action: "hold", reason: "it is a major workflow action update" };
    }
  }

  // A push cancels the checks of the commit before it, so only a finished set
  // says anything about failure.
  const started = pull.checks.some(
    (check) =>
      check.name === FIRST_CHECK &&
      check.state !== "pending" &&
      check.state !== "skipping",
  );
  if (!started || pull.checks.some((check) => check.state === "pending")) {
    return { action: "wait", reason: "CI has not finished" };
  }
  const failed = pull.checks.find(
    (check) => check.state === "fail" || check.state === "cancel",
  );
  if (failed) return { action: "hold", reason: `${failed.name} failed` };
  if (pull.mergeable === "CONFLICTING") {
    return { action: "hold", reason: "it conflicts with main" };
  }
  if (pull.mergeable === "UNKNOWN") {
    return { action: "wait", reason: "GitHub has not computed mergeability" };
  }
  if (pull.reviewDecision === "CHANGES_REQUESTED") {
    return pull.reviewStale
      ? { action: "wait", reason: STALE_REVIEW }
      : { action: "hold", reason: "a review requested changes" };
  }

  // A release covers everything on main, so merging now would also ship a
  // commit whose own release is still waiting for the owner.
  const waiting = mainRuns.find((run) => run.status === "waiting");
  if (waiting) {
    return {
      action: "hold",
      reason: `${waiting.name} on main is waiting for approval`,
    };
  }
  const busy = mainRuns.find((run) => run.status !== "completed");
  if (busy)
    return { action: "wait", reason: `${busy.name} on main is running` };
  return { action: "merge" };
}

export interface ReleaseRun {
  name: string;
  status: string;
  conclusion: string | null;
  attempt: number;
  pendingEnvironments: string[];
}

export type RunDecision =
  | { action: "done" | "wait" | "approve" }
  /** Terraform compares against the plan it approved, so only a whole new run can succeed. */
  | { action: "rerun"; scope: "all" | "failed" }
  | { action: "failed"; reason: string };

export function decideRun(run: ReleaseRun): RunDecision {
  if (run.status === "waiting") {
    const outside = run.pendingEnvironments.find(
      (name) => !APPROVABLE_ENVIRONMENTS.has(name),
    );
    if (outside) {
      return { action: "failed", reason: `${run.name} waits for ${outside}` };
    }
    return { action: run.pendingEnvironments.length > 0 ? "approve" : "wait" };
  }
  if (run.status !== "completed") return { action: "wait" };
  if (["success", "skipped", "neutral"].includes(run.conclusion ?? "")) {
    return { action: "done" };
  }
  if (run.attempt < MAX_ATTEMPTS) {
    return {
      action: "rerun",
      scope: run.name === "Terraform" ? "all" : "failed",
    };
  }
  return {
    action: "failed",
    reason: `${run.name} ended as ${run.conclusion ?? "unknown"} ${run.attempt} times`,
  };
}

/**
 * Site deploys go after the host releases: installing a new deploy agent
 * restarts it, and that cancels every build in progress. `otherHostsBusy` is
 * the same for a merge other than the one these runs belong to.
 */
export function orderApprovals<T extends { name: string }>(
  runs: { run: T; decision: RunDecision }[],
  otherHostsBusy: boolean,
): T[] {
  const approvable = runs
    .filter(({ decision }) => decision.action === "approve")
    .map(({ run }) => run);
  const hostsBusy =
    otherHostsBusy ||
    runs.some(
      ({ run, decision }) =>
        run.name !== "Terraform" &&
        decision.action !== "done" &&
        decision.action !== "failed",
    );
  return approvable.filter((run) => !hostsBusy || run.name !== "Terraform");
}

export type FollowOutcome =
  | { state: "following" }
  /** Late, but GitHub may still be waiting on it: tell the owner, keep going. */
  | { state: "overdue" }
  | { state: "verify" }
  | { state: "failed"; reasons: string[] };

export function followOutcome(
  decisions: RunDecision[],
  elapsedMs: number,
): FollowOutcome {
  const open = decisions.some(
    (decision) => decision.action !== "done" && decision.action !== "failed",
  );
  const reasons = decisions.flatMap((decision) =>
    decision.action === "failed" ? [decision.reason] : [],
  );
  if (elapsedMs > FOLLOW_LIMIT_MS) {
    if (open) return { state: "overdue" };
    if (decisions.length === 0) {
      return { state: "failed", reasons: ["no release ever started"] };
    }
  }
  // GitHub lists a merge's runs over the first minute or two.
  if (open || decisions.length === 0 || elapsedMs < SETTLE_MS) {
    return { state: "following" };
  }
  return reasons.length > 0
    ? { state: "failed", reasons }
    : { state: "verify" };
}

interface Release {
  pr: number;
  sha: string;
  mergedAt: string;
  state: "following" | "done" | "failed";
  overdueReported?: boolean;
}

interface State {
  releases: Release[];
  /** Holds already reported, as `<pr>:<reason>`. */
  reported: string[];
  /** When a new review was last asked for, by pull request number. */
  reviewAskedAt?: Record<string, number>;
}

const STATE_FILE = join(
  homedir(),
  ".local/state/dependency-release/state.json",
);
const REVIEW_INTERVAL_MS = 65 * 60_000;
const dryRun = process.argv.includes("--dry-run");

async function gh(args: string[]): Promise<string> {
  const proc = Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`gh ${args.slice(0, 3).join(" ")}: ${stderr.trim()}`);
  }
  return stdout;
}

const log = (message: string) =>
  console.log(`${new Date().toISOString()} ${message}`);

async function act(description: string, args: string[]) {
  log(`${dryRun ? "would " : ""}${description}`);
  if (!dryRun) await gh(args);
}

/** One refused action must not stop the others; the next pass tries it again. */
async function attempt(description: string, args: string[]): Promise<boolean> {
  try {
    await act(description, args);
    return true;
  } catch (error) {
    log(`could not ${description}: ${error}`);
    return false;
  }
}

async function report(pr: number, title: string, body: string) {
  await act(`report on #${pr}: ${title}`, [
    "pr",
    "comment",
    String(pr),
    "-R",
    REPO,
    "--body",
    `**${title}**\n\n${body}`,
  ]);
  if (dryRun) return;
  Bun.spawnSync([
    "osascript",
    "-e",
    "on run argv",
    "-e",
    'display notification (item 1 of argv) with title "Dependency release"',
    "-e",
    "end run",
    `#${pr}: ${title}`,
  ]);
}

async function loadState(): Promise<State> {
  const file = Bun.file(STATE_FILE);
  if (!(await file.exists())) return { releases: [], reported: [] };
  const state: State = await file.json();
  return state;
}

async function saveState(state: State) {
  if (dryRun) return;
  await mkdir(dirname(STATE_FILE), { recursive: true });
  await Bun.write(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 2));
  await rename(`${STATE_FILE}.tmp`, STATE_FILE);
}

interface ListedPull {
  number: number;
  headRefName: string;
  mergeCommit: { oid: string } | null;
  mergedAt: string | null;
}

async function listPulls(state: "open" | "merged"): Promise<ListedPull[]> {
  const pulls: ListedPull[] = JSON.parse(
    await gh([
      "pr",
      "list",
      "-R",
      REPO,
      "--state",
      state,
      "--base",
      "main",
      "--limit",
      "50",
      "--json",
      "number,headRefName,mergeCommit,mergedAt",
    ]),
  );
  return pulls.filter(
    (pull) =>
      pull.headRefName.startsWith(SPRINT_BRANCH_PREFIX) ||
      (state === "open" && pull.headRefName.startsWith(ACTIONS_BRANCH_PREFIX)),
  );
}

async function readPull(
  number: number,
): Promise<{ pull: PullRequest; sha: string }> {
  const view: {
    author: { login: string };
    headRefName: string;
    headRefOid: string;
    title: string;
    isDraft: boolean;
    mergeable: PullRequest["mergeable"];
    reviewDecision: PullRequest["reviewDecision"];
  } = JSON.parse(
    await gh([
      "pr",
      "view",
      String(number),
      "-R",
      REPO,
      "--json",
      "author,headRefName,headRefOid,title,isDraft,mergeable,reviewDecision",
    ]),
  );
  const reviews: Review[] = (
    await gh([
      "api",
      "--paginate",
      `repos/${REPO}/pulls/${number}/reviews?per_page=100`,
      "--jq",
      '.[] | {reviewer: (.user.login // ""), state, commit: (.commit_id // "")} | @json',
    ])
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  // `gh pr view` stops at 100 files, which would hide a protected path.
  const files = (
    await gh([
      "api",
      "--paginate",
      `repos/${REPO}/pulls/${number}/files?per_page=100`,
      "--jq",
      ".[] | .filename, (.previous_filename // empty)",
    ])
  )
    .split("\n")
    .filter(Boolean);
  return {
    sha: view.headRefOid,
    pull: {
      author: view.author.login,
      headRef: view.headRefName,
      title: view.title,
      draft: view.isDraft,
      mergeable: view.mergeable,
      reviewDecision: view.reviewDecision,
      reviewStale: isReviewStale(reviews, view.headRefOid),
      files,
      checks: await readChecks(number),
    },
  };
}

async function readChecks(number: number): Promise<Check[]> {
  // `gh pr checks` exits non-zero while checks are pending or failed.
  const proc = Bun.spawn(
    ["gh", "pr", "checks", String(number), "-R", REPO, "--json", "name,bucket"],
    { stdout: "pipe", stderr: "ignore" },
  );
  const stdout = await new Response(proc.stdout).text();
  await proc.exited;
  if (!stdout.trim()) return [];
  const checks: { name: string; bucket: Check["state"] }[] = JSON.parse(stdout);
  return checks.map(({ name, bucket }) => ({ name, state: bucket }));
}

interface ListedRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  head_sha: string;
  event: string;
}

async function listRuns(query: string): Promise<ListedRun[]> {
  const response: { workflow_runs: ListedRun[] } = JSON.parse(
    await gh(["api", `repos/${REPO}/actions/runs?per_page=100&${query}`]),
  );
  return response.workflow_runs.filter((run) => run.event === "push");
}

/** Only the newest run of a workflow counts: a later one supersedes an unapproved release. */
async function mainRuns(): Promise<MainRun[]> {
  const latest = new Map<string, MainRun>();
  // Newest first.
  for (const run of await listRuns("branch=main")) {
    if (!latest.has(run.name)) latest.set(run.name, run);
  }
  return [...latest.values()];
}

/** A run still waiting for approval may never start, so it does not count. */
async function otherHostsBusy(sha: string): Promise<boolean> {
  return (await listRuns("branch=main")).some(
    (run) =>
      run.head_sha !== sha &&
      run.name !== "Terraform" &&
      ["in_progress", "queued"].includes(run.status),
  );
}

async function pendingEnvironments(runId: number) {
  const pending: {
    environment: { id: number; name: string };
    current_user_can_approve: boolean;
  }[] = JSON.parse(
    await gh([
      "api",
      `repos/${REPO}/actions/runs/${runId}/pending_deployments`,
    ]),
  );
  return pending.map((entry) => entry.environment);
}

async function reportHold(state: State, number: number, reason: string) {
  const key = `${number}:${reason}`;
  if (state.reported.includes(key)) return;
  await report(number, "Not merged", `This needs you: ${reason}.`);
  state.reported.push(key);
  await saveState(state);
}

/** CodeRabbit reviews this repository for free about once an hour. */
async function requestReview(state: State, number: number) {
  const askedAt = state.reviewAskedAt?.[number] ?? 0;
  if (Date.now() - askedAt < REVIEW_INTERVAL_MS) return;
  const asked = await attempt(`ask for a new review of #${number}`, [
    "pr",
    "comment",
    String(number),
    "-R",
    REPO,
    "--body",
    "@coderabbitai review",
  ]);
  if (!asked || dryRun) return;
  state.reviewAskedAt = { ...state.reviewAskedAt, [number]: Date.now() };
  await saveState(state);
}

async function mergePulls(state: State) {
  for (const { number } of await listPulls("open")) {
    const { pull, sha } = await readPull(number);
    const decision = decideMerge(pull, await mainRuns());
    if (decision.action !== "merge") {
      log(`#${number}: ${decision.action}, ${decision.reason}`);
      if (decision.reason === STALE_REVIEW) {
        await requestReview(state, number);
      }
      if (decision.action === "hold") {
        await reportHold(state, number, decision.reason);
      }
      continue;
    }
    const accepted = await attempt(`merge #${number} at ${sha}`, [
      "pr",
      "merge",
      String(number),
      "-R",
      REPO,
      "--merge",
      "--match-head-commit",
      sha,
    ]);
    if (!accepted) {
      await reportHold(state, number, "GitHub refused the merge");
      continue;
    }
    if (dryRun) return;
    const merged: { mergeCommit: { oid: string }; mergedAt: string } =
      JSON.parse(
        await gh([
          "pr",
          "view",
          String(number),
          "-R",
          REPO,
          "--json",
          "mergeCommit,mergedAt",
        ]),
      );
    state.releases.push({
      pr: number,
      sha: merged.mergeCommit.oid,
      mergedAt: merged.mergedAt,
      state: "following",
    });
    await saveState(state);
    // One release at a time: the next one waits for main to be quiet again.
    return;
  }
}

/** A dependency sprint merged from the dashboard is followed all the same. */
async function adoptMerged(state: State) {
  for (const pull of await listPulls("merged")) {
    if (!pull.mergeCommit || !pull.mergedAt) continue;
    if (Date.now() - Date.parse(pull.mergedAt) > ADOPT_MS) continue;
    if (state.releases.some((release) => release.pr === pull.number)) continue;
    state.releases.push({
      pr: pull.number,
      sha: pull.mergeCommit.oid,
      mergedAt: pull.mergedAt,
      state: "following",
    });
  }
}

async function unhealthySites(): Promise<string[]> {
  const results = await Promise.all(
    Object.entries(SITES).map(async ([name, url]) => {
      let last = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await Bun.sleep(20_000);
        try {
          const response = await fetch(url, {
            redirect: "manual",
            signal: AbortSignal.timeout(20_000),
          });
          if (response.status < 500) return null;
          last = String(response.status);
        } catch (error) {
          last = String(error);
        }
      }
      return `${name} (${url}): ${last}`;
    }),
  );
  return results.filter((result) => result !== null);
}

async function follow(release: Release) {
  const runs = await listRuns(`head_sha=${release.sha}`);
  const judged = await Promise.all(
    runs.map(async (run) => {
      try {
        const environments =
          run.status === "waiting" ? await pendingEnvironments(run.id) : [];
        const decision = decideRun({
          name: run.name,
          status: run.status,
          conclusion: run.conclusion,
          attempt: run.run_attempt,
          pendingEnvironments: environments.map(({ name }) => name),
        });
        return { run: { ...run, environments }, decision };
      } catch (error) {
        log(`could not read the gates of ${run.name}: ${error}`);
        const decision: RunDecision = { action: "wait" };
        return { run: { ...run, environments: [] }, decision };
      }
    }),
  );
  const approvals = orderApprovals(judged, await otherHostsBusy(release.sha));
  for (const run of approvals) {
    await attempt(`approve ${run.name} for #${release.pr}`, [
      "api",
      "-X",
      "POST",
      `repos/${REPO}/actions/runs/${run.id}/pending_deployments`,
      ...run.environments.flatMap(({ id }) => [
        "-F",
        `environment_ids[]=${id}`,
      ]),
      "-f",
      "state=approved",
      "-f",
      `comment=Dependency release #${release.pr}`,
    ]);
  }
  for (const { run, decision } of judged) {
    if (decision.action !== "rerun") continue;
    await attempt(`rerun ${run.name} for #${release.pr}`, [
      "run",
      "rerun",
      String(run.id),
      "-R",
      REPO,
      ...(decision.scope === "failed" ? ["--failed"] : []),
    ]);
  }

  const outcome = followOutcome(
    judged.map(({ decision }) => decision),
    Date.now() - Date.parse(release.mergedAt),
  );
  log(`#${release.pr}: ${outcome.state}, ${runs.length} runs`);
  if (outcome.state === "following") return;
  if (outcome.state === "overdue") {
    if (release.overdueReported) return;
    const open = judged
      .filter(({ decision }) => !["done", "failed"].includes(decision.action))
      .map(({ run }) => `- ${run.name}: ${run.status}`);
    await report(
      release.pr,
      "Release is late",
      `Not finished six hours after the merge. Still following:\n\n${open.join("\n")}`,
    );
    release.overdueReported = true;
    return;
  }

  const problems =
    outcome.state === "failed"
      ? outcome.reasons
      : (await unhealthySites()).map((site) => `${site} is not answering`);
  const listed = runs
    .map(
      (run) =>
        `- [${run.name}](https://github.com/${REPO}/actions/runs/${run.id}): ${run.conclusion ?? run.status}`,
    )
    .join("\n");
  if (problems.length > 0) {
    await report(
      release.pr,
      "Release failed",
      `${problems.map((problem) => `- ${problem}`).join("\n")}\n\n${listed}`,
    );
    release.state = "failed";
  } else {
    await report(
      release.pr,
      "Released",
      `Every release finished and all ${Object.keys(SITES).length} sites answer.\n\n${listed}`,
    );
    release.state = "done";
  }
}

async function main() {
  const state = await loadState();
  await adoptMerged(state);
  for (const release of state.releases) {
    if (release.state !== "following") continue;
    await follow(release);
    await saveState(state);
  }
  if (!state.releases.some((release) => release.state === "following")) {
    await mergePulls(state);
  }
  await saveState(state);
}

if (import.meta.main) await main();
