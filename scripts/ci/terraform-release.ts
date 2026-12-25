#!/usr/bin/env bun
/**
 * What one release approval covers, from the plans computed before it.
 *
 *   bun scripts/ci/terraform-release.ts record <plan.json> --workspace <name> --commit <sha> --out <file>
 *   bun scripts/ci/terraform-release.ts deployed <state.json> --workspace <name> --commit <sha> --out <file>
 *   bun scripts/ci/terraform-release.ts collect <directory> --matrix <json> --commit <sha> --summary <file> [--skip-dev]
 *   bun scripts/ci/terraform-release.ts approve --plans <json>
 *   bun scripts/ci/terraform-release.ts check <plan.json> --workspace <name> --commit <sha> --plans <json>
 *
 * `record` and `deployed` write the files `collect` reads: addresses, actions
 * and a digest, never an attribute's value. `collect` prints `any`, `matrix` and
 * `plans` for $GITHUB_OUTPUT. `check` exits 1 when the plan is not the approved
 * one.
 */
import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  evaluatePlan,
  isRecord,
  planLines,
  readJson,
  stateDeployments,
} from "./terraform-plan-guard";

const DIGEST = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const WORKSPACE = /^[a-z][a-z0-9-]{1,62}$/;
const API_URL = "https://api.denizlg24.com";
/** Both as in packages/schemas/src/platform/github-oidc.ts. */
const APPROVAL_PATH = "/platform/v1/auth/github/approve";
const OIDC_AUDIENCE = "deniz-cloud:terraform";

/** Attributes the platform moves without anyone changing the configuration. */
const VOLATILE = new Set(["etag", "provisioning_state", "status"]);
const SENSITIVE = "(sensitive)";

export interface ApprovedPlan {
  workspace: string;
  commitSha: string;
  digest: string;
}

export interface PlanRecord extends ApprovedPlan {
  changes: number;
  lines: string[];
}

export interface DevRecord {
  workspace: string;
  commitSha: string;
  deployments: string[];
}

export interface ReleaseEntry {
  workspace: string;
  dev: boolean;
  /** The selected matrix entry, passed through as it came. */
  entry: Record<string, unknown>;
}

export interface Release {
  released: { entry: ReleaseEntry; plan: PlanRecord }[];
  held: { workspace: string; reason: string }[];
}

/**
 * `sensitive` is the plan's own shape of what is sensitive: true for a whole
 * value, else an object or list holding the marks of its children.
 */
function normalise(value: unknown, sensitive?: unknown): unknown {
  if (sensitive === true) return SENSITIVE;
  if (Array.isArray(value)) {
    const marks = Array.isArray(sensitive) ? sensitive : [];
    return value.map((item, index) => normalise(item, marks[index]));
  }
  if (!isRecord(value)) return value;
  const marks = isRecord(sensitive) ? sensitive : {};
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, normalise(value[key], marks[key])]),
  );
}

function attributes(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !VOLATILE.has(key)),
  );
}

/**
 * Covers what an apply would do and the result it aims at, not what is there
 * now: an earlier release landing in between changes the prior state of every
 * plan behind it. Sensitive values are left out, so a changed one shows only
 * through the change itself.
 */
export function planDigest(plan: unknown): string {
  const { changes } = evaluatePlan(plan);
  const wanted = new Set(changes.map(({ address }) => address));
  const all =
    isRecord(plan) && Array.isArray(plan.resource_changes)
      ? plan.resource_changes
      : [];
  const normalised = all
    .flatMap((resource) => {
      if (!isRecord(resource) || !isRecord(resource.change)) return [];
      const { address, type, change } = resource;
      if (typeof address !== "string" || !wanted.has(address)) return [];
      return [
        {
          address,
          type,
          actions: change.actions,
          after: normalise(attributes(change.after), change.after_sensitive),
          unknown: normalise(attributes(change.after_unknown)),
        },
      ];
    })
    .sort((a, b) => (a.address < b.address ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(normalised)).digest("hex");
}

function isStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

export function parseApprovedPlans(value: unknown): ApprovedPlan[] {
  if (!Array.isArray(value)) throw new Error("The plans are not a list");
  return value.map((plan) => {
    if (
      !isRecord(plan) ||
      typeof plan.workspace !== "string" ||
      !WORKSPACE.test(plan.workspace) ||
      typeof plan.commitSha !== "string" ||
      !COMMIT.test(plan.commitSha) ||
      typeof plan.digest !== "string" ||
      !DIGEST.test(plan.digest)
    ) {
      throw new Error("A plan has an unexpected shape");
    }
    const { workspace, commitSha, digest } = plan;
    return { workspace, commitSha, digest };
  });
}

function parsePlanRecord(value: unknown): PlanRecord {
  const [plan] = parseApprovedPlans([value]);
  if (
    !plan ||
    !isRecord(value) ||
    typeof value.changes !== "number" ||
    !isStrings(value.lines)
  ) {
    throw new Error("A plan record has an unexpected shape");
  }
  return { ...plan, changes: value.changes, lines: value.lines };
}

function parseDevRecord(value: unknown): DevRecord {
  if (
    !isRecord(value) ||
    typeof value.workspace !== "string" ||
    typeof value.commitSha !== "string" ||
    !isStrings(value.deployments)
  ) {
    throw new Error("A dev record has an unexpected shape");
  }
  const { workspace, commitSha, deployments } = value;
  return { workspace, commitSha, deployments };
}

export function parseMatrix(value: unknown): ReleaseEntry[] {
  if (!isRecord(value) || !Array.isArray(value.include)) {
    throw new Error("The matrix has an unexpected shape");
  }
  return value.include.map((entry) => {
    if (!isRecord(entry) || typeof entry.workspace !== "string") {
      throw new Error("A matrix entry has no workspace");
    }
    return { workspace: entry.workspace, dev: entry.dev === true, entry };
  });
}

/** A workspace is released only with a plan and, where it has dev, a healthy dev. */
export function assembleRelease(
  selected: readonly ReleaseEntry[],
  plans: readonly PlanRecord[],
  deployed: readonly DevRecord[],
  options: { commitSha: string; skipDev: boolean },
): Release {
  const release: Release = { released: [], held: [] };
  for (const entry of selected) {
    const { workspace } = entry;
    const mine = (record: { workspace: string; commitSha: string }) =>
      record.workspace === workspace && record.commitSha === options.commitSha;
    const plan = plans.find(mine);
    if (!plan) {
      release.held.push({ workspace, reason: "no plan, see its job" });
    } else if (plan.changes === 0) {
      release.held.push({ workspace, reason: "nothing to apply" });
    } else if (entry.dev && !options.skipDev && !deployed.some(mine)) {
      release.held.push({
        workspace,
        reason: "dev did not deploy this commit, see its job",
      });
    } else {
      release.released.push({ entry, plan });
    }
  }
  return release;
}

export function releaseSummary(release: Release, commitSha: string): string[] {
  const lines = [`## Production release of ${commitSha}`, ""];
  if (release.released.length === 0) lines.push("Nothing to approve.", "");
  for (const { entry, plan } of release.released) {
    lines.push(
      `### ${entry.workspace}`,
      ...plan.lines,
      "",
      `Digest \`${plan.digest.slice(0, 12)}\``,
      "",
    );
  }
  if (release.held.length > 0) {
    lines.push(
      "### Held back",
      ...release.held.map(
        ({ workspace, reason }) => `- ${workspace}: ${reason}`,
      ),
      "",
    );
  }
  return lines;
}

export function releaseOutputs(release: Release): string[] {
  return [
    `any=${release.released.length > 0}`,
    `matrix=${JSON.stringify({
      include: release.released.map(({ entry }) => entry.entry),
    })}`,
    `plans=${JSON.stringify(
      release.released.map(
        ({ plan: { workspace, commitSha, digest } }): ApprovedPlan => ({
          workspace,
          commitSha,
          digest,
        }),
      ),
    )}`,
  ];
}

/** Null when `plan` is the approved one, else why it is not. */
export function refusedPlan(
  plan: unknown,
  target: { workspace: string; commitSha: string },
  approved: readonly ApprovedPlan[],
): string | null {
  const match = approved.find(
    ({ workspace }) => workspace === target.workspace,
  );
  if (!match) return `${target.workspace} was not approved in this run`;
  if (match.commitSha !== target.commitSha) {
    return `${match.commitSha} was approved, not ${target.commitSha}`;
  }
  const digest = planDigest(plan);
  return digest === match.digest
    ? null
    : `the plan is no longer the approved one (${match.digest.slice(0, 12)}, now ${digest.slice(0, 12)})`;
}

async function readRecords<T>(
  directory: string,
  prefix: string,
  parse: (value: unknown) => T,
): Promise<T[]> {
  const files = await Array.fromAsync(
    new Bun.Glob(`**/${prefix}-*.json`).scan(directory),
  );
  return Promise.all(
    files
      .sort()
      .map(async (file) => parse(await readJson(join(directory, file)))),
  );
}

async function idToken(): Promise<string> {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const secret = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !secret) throw new Error("The job needs `id-token: write`");
  const target = new URL(url);
  target.searchParams.set("audience", OIDC_AUDIENCE);
  const response = await fetch(target, {
    headers: { authorization: `bearer ${secret}` },
    signal: AbortSignal.timeout(30_000),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(body) || typeof body.value !== "string") {
    throw new Error(`GitHub answered ${response.status} without an ID token`);
  }
  console.error(`::add-mask::${body.value}`);
  return body.value;
}

async function approve(plans: ApprovedPlan[]): Promise<void> {
  const token = await idToken();
  const response = await fetch(`${API_URL}${APPROVAL_PATH}`, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, plans }),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok) {
    console.log(`Approved: ${plans.map((plan) => plan.workspace).join(", ")}`);
    return;
  }
  const body: unknown = await response.json().catch(() => null);
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  throw new Error(
    `The approval was refused: ${response.status} ${String(error.code ?? "")}`,
  );
}

const USAGE =
  "usage: terraform-release.ts record|deployed|collect|approve|check (see the file header)";

function readArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        workspace: { type: "string", default: "" },
        commit: { type: "string", default: "" },
        out: { type: "string", default: "" },
        matrix: { type: "string", default: "" },
        plans: { type: "string", default: "" },
        summary: { type: "string", default: "" },
        "skip-dev": { type: "boolean", default: false },
      },
    });
  } catch {
    console.error(USAGE);
    return process.exit(2);
  }
}

async function main() {
  const { values, positionals } = readArguments();
  const [command, path = "", ...rest] = positionals;
  const target = { workspace: values.workspace, commitSha: values.commit };
  const named = WORKSPACE.test(values.workspace) && COMMIT.test(values.commit);

  if (rest.length === 0) {
    if (command === "record" && path && named && values.out) {
      const plan = await readJson(path);
      const report = evaluatePlan(plan);
      const record: PlanRecord = {
        ...target,
        digest: planDigest(plan),
        changes: report.changes.length,
        lines: planLines(report),
      };
      await Bun.write(values.out, JSON.stringify(record));
      return;
    }
    if (command === "deployed" && path && named && values.out) {
      const record: DevRecord = {
        ...target,
        deployments: stateDeployments(await readJson(path)).map(({ id }) => id),
      };
      await Bun.write(values.out, JSON.stringify(record));
      return;
    }
    if (
      command === "collect" &&
      path &&
      values.matrix &&
      COMMIT.test(values.commit)
    ) {
      const release = assembleRelease(
        parseMatrix(JSON.parse(values.matrix)),
        await readRecords(path, "plan", parsePlanRecord),
        await readRecords(path, "dev", parseDevRecord),
        { commitSha: values.commit, skipDev: values["skip-dev"] },
      );
      if (values.summary) {
        const lines = releaseSummary(release, values.commit);
        await appendFile(values.summary, `${lines.join("\n")}\n`);
      }
      for (const line of releaseOutputs(release)) console.log(line);
      return;
    }
    if (command === "approve" && !path && values.plans) {
      await approve(parseApprovedPlans(JSON.parse(values.plans)));
      return;
    }
    if (command === "check" && path && named && values.plans) {
      const refused = refusedPlan(
        await readJson(path),
        target,
        parseApprovedPlans(JSON.parse(values.plans)),
      );
      if (!refused) {
        console.log("The plan is the approved one");
        return;
      }
      console.log(`Apply is refused: ${refused}. Run the workflow again`);
      process.exit(1);
    }
  }
  console.error(USAGE);
  process.exit(2);
}

if (import.meta.main) await main();
