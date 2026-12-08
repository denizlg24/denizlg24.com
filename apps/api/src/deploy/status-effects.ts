import type { Database } from "@repo/cloud-core";
import { deployTargets } from "@repo/cloud-core/db/schema";
import {
  type DeploymentStatusWrite,
  supersedeOlderDeployments,
} from "@repo/cloud-core/deploy";
import { findPlatformSiteForTarget } from "@repo/cloud-core/platform";
import { isTerminalDeploymentStatus } from "@repo/schemas/cloud";
import { eq } from "drizzle-orm";

import type { NotificationDispatcher } from "../ops/notifications";
import type { GithubSurfaces } from "./github-surfaces";
import { platformDeploymentNotification } from "./notify";
import type { ForgeOps } from "./ops";
import type { DeploymentScreenshots } from "./screenshots";
import type { SiteIcons } from "./site-icons";

const DEFAULT_CONSOLE_URL = "https://cloud.denizlg24.com";

export interface DeploymentStatusEffectsOptions {
  db: Database;
  forge: Pick<
    ForgeOps,
    "publishRoutes" | "releaseDeployment" | "releaseSuperseded"
  >;
  notifications?: Pick<NotificationDispatcher, "dispatch">;
  github: { surfaces: Pick<GithubSurfaces, "onFinished"> } | null;
  screenshots?: Pick<DeploymentScreenshots, "captureInBackground">;
  siteIcons?: Pick<SiteIcons, "refreshInBackground">;
  consoleUrl?: string;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What a status report from the agent owes the rest of the platform, run after
 * the report is answered.
 *
 * It used to run inside the request: superseding, releasing DNS records,
 * publishing routes and reporting to GitHub all sat between the agent's write
 * and its response, so a slow Cloudflare call made the agent's 10 s client give
 * up on a report that had already been stored — and the heartbeat then repeated
 * every one of those effects each 30 s. Effects are now keyed on the
 * transition the write made (`previousStatus` → `status`), so only the report
 * that moves a row into `ready` supersedes and publishes, and only the one that
 * moves it into another terminal status releases it, and either announces it.
 *
 * Effects of one deployment run in arrival order; different deployments do not
 * wait for each other. Every step is best-effort and logged — the status itself
 * is already durable, and the interrupted sweep and the nightly reconcilers
 * catch whatever a failed step leaves behind.
 */
export class DeploymentStatusEffects {
  readonly #options: DeploymentStatusEffectsOptions;
  readonly #chains = new Map<string, Promise<void>>();

  constructor(options: DeploymentStatusEffectsOptions) {
    this.#options = options;
  }

  schedule(write: DeploymentStatusWrite): void {
    if (!write.applied) return;
    const id = write.row.id;
    const tail = this.#chains.get(id) ?? Promise.resolve();
    const next = tail.then(() => this.#run(write));
    this.#chains.set(id, next);
    void next.finally(() => {
      if (this.#chains.get(id) === next) this.#chains.delete(id);
    });
  }

  /** Resolves once every effect scheduled so far has settled. */
  async idle(): Promise<void> {
    while (this.#chains.size > 0) {
      await Promise.all([...this.#chains.values()]);
    }
  }

  async #run(write: DeploymentStatusWrite): Promise<void> {
    const { row, previousStatus } = write;
    if (row.status === previousStatus) return;
    const { forge, db } = this.#options;
    // Each step stands alone: a release that times out must not keep the new
    // deployment's routes from being published.
    if (row.status === "ready") {
      await this.#step(row, "supersede", async () =>
        forge.releaseSuperseded(
          await supersedeOlderDeployments(db, {
            targetId: row.targetId,
            kind: row.kind,
            environmentId: row.environmentId,
            keepDeploymentId: row.id,
          }),
        ),
      );
      // The agent routed the deployment's own hostname when the gate passed;
      // this adds the slot's stable name on top, which is what makes a custom
      // domain — or an environment's hostname — follow the release rather
      // than lag it. A preview has no stable name and needs nothing here.
      if (row.kind !== "preview") {
        await this.#step(row, "publish-routes", () => forge.publishRoutes(row));
      }
      await this.#step(row, "screenshot", async () => {
        this.#options.screenshots?.captureInBackground(row);
      });
      await this.#step(row, "site-icon", async () => {
        this.#options.siteIcons?.refreshInBackground(row);
      });
    } else if (isTerminalDeploymentStatus(row.status)) {
      await this.#step(row, "release", () => forge.releaseDeployment(row));
    }
    if (isTerminalDeploymentStatus(row.status)) await this.#announce(write);
  }

  async #step(
    row: DeploymentStatusWrite["row"],
    step: string,
    effect: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await effect();
    } catch (error) {
      console.error("[deploy] status side effect failed", {
        deploymentId: row.id,
        status: row.status,
        step,
        error: describe(error),
      });
    }
  }

  async #announce({ row }: DeploymentStatusWrite): Promise<void> {
    const { db, notifications, github } = this.#options;
    try {
      const target = await db.query.deployTargets.findFirst({
        where: eq(deployTargets.id, row.targetId),
      });
      if (notifications) {
        const site = await findPlatformSiteForTarget(db, row.targetId).catch(
          () => null,
        );
        const payload = site
          ? platformDeploymentNotification(
              row,
              site,
              this.#options.consoleUrl ?? DEFAULT_CONSOLE_URL,
            )
          : null;
        if (payload) {
          await notifications.dispatch(payload).catch((error: unknown) => {
            console.error("[deploy] deployment notification failed", error);
          });
        } else if (row.status === "failed" && !site) {
          // The live deployment keeps serving, so nothing else would say so.
          await notifications
            .dispatch({
              type: "forge_deploy_failed",
              severity: "error",
              subjectKey: row.id,
              title: `${target?.name ?? "Deployment"} failed`,
              message: (row.error ?? "The deployment failed").slice(0, 4_000),
            })
            .catch((error: unknown) => {
              console.error("[deploy] failure notification failed", error);
            });
        }
      }
      if (github && target) await github.surfaces.onFinished(row, target);
    } catch (error) {
      console.error("[deploy] status announcement failed", {
        deploymentId: row.id,
        error: describe(error),
      });
    }
  }
}
