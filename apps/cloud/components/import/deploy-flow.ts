import type {
  Operation,
  PlatformErrorDetail,
  Tags,
} from "@repo/schemas/platform";
import { detailOf } from "@/components/create/shared";
import { platform } from "@/lib/platform";
import {
  ALL,
  estateQuery,
  groupContentsQuery,
  groupsQuery,
  operationsQuery,
} from "@/lib/platform-queries";
import { sites } from "@/lib/product-api";
import type { CreateSiteRequest } from "@/lib/product-schemas";

export const DEPLOY_STEPS = ["group", "site", "build"] as const;
export type DeployStep = (typeof DEPLOY_STEPS)[number];

export const STEP_LABEL: Record<DeployStep, string> = {
  group: "Group",
  site: "Site",
  build: "Build",
};

export type StepStatus = "pending" | "running" | "done" | "skipped" | "failed";

export interface DeployProgress {
  steps: Record<DeployStep, StepStatus>;
  operation: Operation | null;
  error: PlatformErrorDetail | null;
}

export interface DeployRequest {
  group: string;
  /** Set when the group does not exist yet; created with these tags first. */
  newGroupTags: Tags | null;
  siteId: string;
  site: string;
  body: CreateSiteRequest;
  /** Steps already finished by an earlier attempt. */
  done: ReadonlySet<DeployStep>;
}

const POLL_MS = 1_500;
/** How long to wait for the create's own first deployment before asking for one. */
const FIRST_DEPLOYMENT_WAIT_MS = 15_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isOpen(operation: Operation): boolean {
  return operation.status === "Accepted" || operation.status === "Running";
}

class StepError extends Error {
  constructor(
    readonly step: DeployStep,
    readonly detail: PlatformErrorDetail,
  ) {
    super(detail.message);
  }
}

async function follow(
  operation: Operation,
  onUpdate: (operation: Operation) => void,
): Promise<Operation> {
  let current = operation;
  onUpdate(current);
  while (isOpen(current)) {
    await wait(POLL_MS);
    try {
      current = (await platform.operations.get(current.id)).data;
      onUpdate(current);
    } catch {
      // A dropped poll is retried; the operation itself carries on.
    }
  }
  operationsQuery.invalidate(ALL);
  return current;
}

/**
 * The create's own first deployment, else one asked for with deploy-now. The
 * site provider queues a production build as part of creating the target,
 * so asking straight away would build the same commit twice.
 */
async function firstDeployment(
  group: string,
  site: string,
  siteId: string,
): Promise<string> {
  const deadline = Date.now() + FIRST_DEPLOYMENT_WAIT_MS;
  while (Date.now() < deadline) {
    const page = await platform.deployments.list({ group, site, limit: 1 });
    const [latest] = page.value;
    if (latest) return latest.id;
    await wait(POLL_MS);
  }
  return (await sites.deploy(siteId)).deploymentId;
}

/**
 * Runs import's Deploy: the group if it is new, the site with its settings in
 * one write, then the first production deployment. Resolves to the
 * deployment id; `onProgress` sees every step change. A failure reports the
 * step it stopped at, and a retry passes the finished steps in `done`.
 */
export async function runImportDeploy(
  request: DeployRequest,
  onProgress: (progress: DeployProgress) => void,
): Promise<{ deploymentId: string } | { failed: DeployStep }> {
  const steps: Record<DeployStep, StepStatus> = {
    group: request.newGroupTags === null ? "skipped" : "pending",
    site: "pending",
    build: "pending",
  };
  for (const step of request.done) steps[step] = "done";
  let operation: Operation | null = null;
  const emit = (error: PlatformErrorDetail | null = null) =>
    onProgress({ steps: { ...steps }, operation, error });

  const run = async <T>(step: DeployStep, task: () => Promise<T>) => {
    steps[step] = "running";
    emit();
    try {
      const result = await task();
      steps[step] = "done";
      emit();
      return result;
    } catch (error) {
      throw new StepError(
        step,
        error instanceof StepError ? error.detail : detailOf(error),
      );
    }
  };

  try {
    if (steps.group === "pending" && request.newGroupTags !== null) {
      const tags = request.newGroupTags;
      await run("group", async () => {
        await platform.groups.put(
          request.group,
          { tags },
          { ifNoneMatch: "*" },
        );
        groupsQuery.invalidate(ALL);
      });
    }
    if (steps.site !== "done") {
      await run("site", async () => {
        const result = await sites.create(request.siteId, request.body);
        if (result.kind === "accepted") {
          const finished = await follow(result.operation, (next) => {
            operation = next;
            emit();
          });
          if (finished.status !== "Succeeded") {
            throw new StepError(
              "site",
              finished.error ?? {
                code: finished.status.toUpperCase(),
                message: `Operation ${finished.status.toLowerCase()}`,
              },
            );
          }
        }
        groupContentsQuery.invalidate(request.group);
        estateQuery.invalidate(ALL);
      });
    }
    const deploymentId = await run("build", () =>
      firstDeployment(request.group, request.site, request.siteId),
    );
    return { deploymentId };
  } catch (error) {
    const failed = error instanceof StepError ? error.step : "build";
    steps[failed] = "failed";
    emit(error instanceof StepError ? error.detail : detailOf(error));
    return { failed };
  }
}
