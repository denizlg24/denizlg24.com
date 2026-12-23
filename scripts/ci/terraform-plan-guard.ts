#!/usr/bin/env bun
/**
 * Reads `tofu show -json` output and prints only resource addresses, actions and
 * deployment ids: the log is public and the JSON holds sensitive values.
 *
 *   bun scripts/ci/terraform-plan-guard.ts plan <plan.json> [--allow-destroy | --report-only]
 *   bun scripts/ci/terraform-plan-guard.ts deployments <state.json>
 *
 * `plan` exits 1 when anything but a deployment would be destroyed or replaced.
 */
import { parseArgs } from "node:util";

/** Replacing one deploys; destroying one only forgets it. */
export const DEPLOYMENT_TYPE = "deniz_site_deployment";
const ACTIONS = ["no-op", "read", "create", "update", "delete", "forget"];

export interface ResourceChange {
  address: string;
  type: string;
  actions: string[];
}

export interface PlanReport {
  add: number;
  change: number;
  destroy: number;
  changes: ResourceChange[];
  /** The changes that destroy or replace something other than a deployment. */
  destructive: ResourceChange[];
}

export interface Deployment {
  address: string;
  id: string;
  status: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAction(value: unknown): value is string {
  return typeof value === "string" && ACTIONS.includes(value);
}

function unreadable(what: string): Error {
  return new Error(`Cannot read the ${what}: unexpected shape`);
}

function parseChange(value: unknown): ResourceChange {
  if (!isRecord(value) || !isRecord(value.change)) throw unreadable("plan");
  const { address, type } = value;
  const { actions } = value.change;
  if (
    typeof address !== "string" ||
    typeof type !== "string" ||
    !Array.isArray(actions) ||
    actions.length === 0 ||
    !actions.every(isAction)
  ) {
    throw unreadable("plan");
  }
  return { address, type, actions };
}

/** Throws rather than pass a plan it does not understand. */
export function evaluatePlan(plan: unknown): PlanReport {
  if (!isRecord(plan) || typeof plan.format_version !== "string") {
    throw unreadable("plan");
  }
  const resourceChanges = plan.resource_changes ?? [];
  if (!Array.isArray(resourceChanges)) throw unreadable("plan");
  const changes = resourceChanges
    .map(parseChange)
    .filter(({ actions }) =>
      actions.some((action) => action !== "no-op" && action !== "read"),
    );
  const count = (action: string) =>
    changes.filter(({ actions }) => actions.includes(action)).length;
  return {
    add: count("create"),
    change: count("update"),
    destroy: count("delete"),
    changes,
    destructive: changes.filter(
      ({ type, actions }) =>
        type !== DEPLOYMENT_TYPE && actions.includes("delete"),
    ),
  };
}

export function planLines(report: PlanReport): string[] {
  return [
    `Plan: ${report.add} to add, ${report.change} to change, ${report.destroy} to destroy`,
    ...report.changes.map(
      ({ address, actions }) => `- \`${address}\`: ${actions.join(", ")}`,
    ),
  ];
}

export function moduleResources(module: unknown): unknown[] {
  if (!isRecord(module)) return [];
  const own = Array.isArray(module.resources) ? module.resources : [];
  const children = Array.isArray(module.child_modules)
    ? module.child_modules
    : [];
  return [...own, ...children.flatMap(moduleResources)];
}

/** The deployments a `tofu show -json` of the state records. */
export function stateDeployments(state: unknown): Deployment[] {
  if (!isRecord(state)) throw unreadable("state");
  const root = isRecord(state.values) ? state.values.root_module : undefined;
  return moduleResources(root).flatMap((resource) => {
    if (!isRecord(resource) || resource.type !== DEPLOYMENT_TYPE) return [];
    const { address, values } = resource;
    if (typeof address !== "string" || !isRecord(values)) return [];
    const { id, status } = values;
    return typeof id === "string" && typeof status === "string"
      ? [{ address, id, status }]
      : [];
  });
}

export async function readJson(path: string): Promise<unknown> {
  try {
    return await Bun.file(path).json();
  } catch {
    // The parser's own message can quote the file.
    throw new Error(`${path} is not readable JSON`);
  }
}

function readArguments() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        "allow-destroy": { type: "boolean", default: false },
        "report-only": { type: "boolean", default: false },
      },
    });
    const [command, path, ...rest] = positionals;
    if (
      path &&
      rest.length === 0 &&
      (command === "plan" || command === "deployments")
    ) {
      return { values, command, path };
    }
  } catch {
    // An unknown flag must not exit 1, which means a refused plan.
  }
  console.error("usage: terraform-plan-guard.ts plan|deployments <file.json>");
  return process.exit(2);
}

async function main() {
  const { values, command, path } = readArguments();
  const json = await readJson(path);

  if (command === "deployments") {
    const deployments = stateDeployments(json);
    if (deployments.length === 0) console.log("Deployment: none recorded");
    for (const { address, id, status } of deployments) {
      console.log(`Deployment \`${address}\`: ${id} (${status})`);
    }
    return;
  }

  const report = evaluatePlan(json);
  for (const line of planLines(report)) console.log(line);
  if (report.destructive.length === 0) return;
  const addresses = report.destructive.map(({ address }) => address).join(", ");
  if (values["allow-destroy"]) {
    console.log(`Destroying or replacing, as allowed: ${addresses}`);
    return;
  }
  if (values["report-only"]) {
    console.log(
      `Report only: an apply would be refused, it destroys or replaces: ${addresses}`,
    );
    return;
  }
  console.log(`Apply is refused, it destroys or replaces: ${addresses}`);
  process.exit(1);
}

if (import.meta.main) await main();
