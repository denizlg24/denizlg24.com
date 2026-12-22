import type { Database } from "@repo/cloud-core";
import {
  type FetchedSiteIcon,
  fetchSiteIcon,
  resolveIconHostname,
  type StoredSiteIcon,
  saveSiteIcon,
} from "@repo/cloud-core/platform";
import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";

const RETRY_DELAY_MS = 5_000;

export interface SiteIconsOptions {
  db: Database;
  /** Replaced in tests; the default reads the live page through the guarded transport. */
  fetchIcon?: (hostname: string) => Promise<FetchedSiteIcon | null>;
  log?: (message: string, error?: unknown) => void;
  retryDelayMs?: number;
}

export class SiteIconHostUnavailableError extends Error {
  constructor() {
    super("The site has no hostname to read an icon from");
    this.name = "SiteIconHostUnavailableError";
  }
}

/** Reads a site's favicon from its public page and keeps one per site. */
export class SiteIcons {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly options: SiteIconsOptions) {}

  /**
   * Fetches and stores, replacing any earlier icon. Null when the page offers
   * none, in which case an existing icon is kept. Throws
   * `SiteIconHostUnavailableError` for a site that has never been ready.
   */
  refresh(targetId: string): Promise<StoredSiteIcon | null> {
    const previous = this.inFlight.get(targetId) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => this.fetchAndStore(targetId));
    this.inFlight.set(targetId, run);
    const release = () => {
      if (this.inFlight.get(targetId) === run) this.inFlight.delete(targetId);
    };
    run.then(release, release);
    return run;
  }

  private async fetchAndStore(
    targetId: string,
  ): Promise<StoredSiteIcon | null> {
    const hostname = await resolveIconHostname(this.options.db, targetId);
    if (!hostname) throw new SiteIconHostUnavailableError();
    const fetched = await (this.options.fetchIcon ?? fetchSiteIcon)(hostname);
    return fetched ? saveSiteIcon(this.options.db, targetId, fetched) : null;
  }

  /**
   * Fire and forget: a deployment going healthy never waits on, or fails
   * because of, an icon. One retry covers a route or certificate that is a few
   * seconds behind the status write.
   */
  refreshInBackground(deployment: {
    targetId: string;
    kind: DeploymentKind;
    status: DeploymentStatus;
  }): void {
    if (deployment.status !== "ready" || deployment.kind !== "production") {
      return;
    }
    void this.refreshWithRetry(deployment.targetId).catch((error: unknown) => {
      this.options.log?.(`icon of target ${deployment.targetId} failed`, error);
    });
  }

  private async refreshWithRetry(targetId: string): Promise<void> {
    if (await this.refresh(targetId)) return;
    await new Promise((resolve) =>
      setTimeout(resolve, this.options.retryDelayMs ?? RETRY_DELAY_MS),
    );
    await this.refresh(targetId);
  }
}
