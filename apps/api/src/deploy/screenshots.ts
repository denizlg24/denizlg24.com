import type { Database } from "@repo/cloud-core";
import { deployments } from "@repo/cloud-core/db/schema";
import {
  type CapturableDeployment,
  type StoredScreenshot,
  saveDeploymentScreenshot,
} from "@repo/cloud-core/platform";
import { FORGE_PREVIEW_SHARE_QUERY } from "@repo/schemas/cloud";
import { SCREENSHOT_CONTENT_TYPE } from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import { generatePreviewShareToken } from "../forge/preview-share";

export const SCREENSHOT_WIDTH = 1280;
export const SCREENSHOT_HEIGHT = 800;
const SETTLE_MS = 1_500;
const REQUEST_TIMEOUT_MS = 40_000;
const RETRY_DELAY_MS = 5_000;

export interface CapturedImage {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  width: number;
  height: number;
}

export interface ScreenshotRequest {
  url: string;
  width: number;
  height: number;
  waitMs: number;
}

/** What the API needs from a browser; apps/browser's `/screenshot` is the production one. */
export interface ScreenshotClient {
  capture(request: ScreenshotRequest): Promise<CapturedImage>;
}

export class ScreenshotUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScreenshotUnavailableError";
  }
}

export class HttpScreenshotClient implements ScreenshotClient {
  constructor(
    private readonly options: {
      baseUrl: string;
      token: string;
      fetch?: typeof fetch;
      timeoutMs?: number;
    },
  ) {}

  async capture(request: ScreenshotRequest): Promise<CapturedImage> {
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(new URL("/screenshot", this.options.baseUrl), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(
          this.options.timeoutMs ?? REQUEST_TIMEOUT_MS,
        ),
      });
    } catch (error) {
      throw new ScreenshotUnavailableError(
        error instanceof Error ? error.message : "The browser is unreachable",
      );
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new ScreenshotUnavailableError(
        `The browser answered ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      );
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.startsWith(SCREENSHOT_CONTENT_TYPE)) {
      throw new ScreenshotUnavailableError(
        `The browser returned ${contentType || "no content type"}`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0) {
      throw new ScreenshotUnavailableError("The browser returned no image");
    }
    return {
      bytes,
      contentType: SCREENSHOT_CONTENT_TYPE,
      width:
        Number(response.headers.get("x-screenshot-width")) || request.width,
      height:
        Number(response.headers.get("x-screenshot-height")) || request.height,
    };
  }
}

/** Null (screenshots off) unless the browser's URL and a bearer are both set. */
export function screenshotClientFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ScreenshotClient | null {
  const baseUrl = env.BROWSER_URL?.trim();
  const token =
    env.BROWSER_SCREENSHOT_TOKEN?.trim() || env.BROWSER_MCP_TOKEN?.trim();
  if (!baseUrl || !token) return null;
  return new HttpScreenshotClient({ baseUrl, token });
}

export interface DeploymentScreenshotsOptions {
  db: Database;
  client: ScreenshotClient;
  /** Signs the share link a preview needs to be reachable by the browser. */
  previewShareSecret: string;
  log?: (message: string, error?: unknown) => void;
  retryDelayMs?: number;
}

/** Kinds that get a capture when they go healthy; environments are not shown anywhere. */
const CAPTURED_KINDS: readonly CapturableDeployment["kind"][] = [
  "production",
  "preview",
];

export class DeploymentScreenshots {
  constructor(private readonly options: DeploymentScreenshotsOptions) {}

  private async urlFor(
    deployment: Pick<CapturableDeployment, "id" | "kind" | "hostname">,
  ): Promise<string> {
    const url = new URL(`https://${deployment.hostname}/`);
    if (deployment.kind === "preview") {
      url.searchParams.set(
        FORGE_PREVIEW_SHARE_QUERY,
        await generatePreviewShareToken(
          this.options.db,
          deployment.id,
          "30m",
          this.options.previewShareSecret,
        ),
      );
    }
    return url.toString();
  }

  /** Captures and stores, replacing any earlier image. Throws when the browser cannot. */
  async capture(
    deployment: Pick<CapturableDeployment, "id" | "kind" | "hostname">,
  ): Promise<StoredScreenshot> {
    const image = await this.options.client.capture({
      url: await this.urlFor(deployment),
      width: SCREENSHOT_WIDTH,
      height: SCREENSHOT_HEIGHT,
      waitMs: SETTLE_MS,
    });
    return saveDeploymentScreenshot(this.options.db, {
      deploymentId: deployment.id,
      contentType: image.contentType,
      bytes: image.bytes,
      width: image.width,
      height: image.height,
    });
  }

  /**
   * Fire and forget: a deployment going healthy never waits on, or fails
   * because of, a screenshot. One retry covers a route or certificate that is
   * a few seconds behind the status write.
   */
  captureInBackground(
    deployment: Pick<
      CapturableDeployment,
      "id" | "kind" | "hostname" | "status"
    >,
  ): void {
    if (deployment.status !== "ready") return;
    if (!CAPTURED_KINDS.includes(deployment.kind)) return;
    void this.captureWithRetry(deployment).catch((error: unknown) => {
      this.options.log?.(
        `screenshot of deployment ${deployment.id} failed`,
        error,
      );
    });
  }

  private async captureWithRetry(
    deployment: Pick<CapturableDeployment, "id" | "kind" | "hostname">,
  ): Promise<void> {
    try {
      await this.capture(deployment);
    } catch {
      await new Promise((resolve) =>
        setTimeout(resolve, this.options.retryDelayMs ?? RETRY_DELAY_MS),
      );
      await this.stillExists(deployment.id);
      await this.capture(deployment);
    }
  }

  private async stillExists(id: string): Promise<void> {
    const [row] = await this.options.db
      .select({ id: deployments.id })
      .from(deployments)
      .where(eq(deployments.id, id))
      .limit(1);
    if (!row) throw new Error("the deployment was deleted before the retry");
  }
}
