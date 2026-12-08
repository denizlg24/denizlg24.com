import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createDb } from "@repo/cloud-core";
import {
  deployDeploymentScreenshots,
  deployEnvironments,
  deployments,
  deployTargets,
  projects,
  users,
} from "@repo/cloud-core/db/schema";
import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import { eq, sql } from "drizzle-orm";

import {
  type CapturedImage,
  DeploymentScreenshots,
  type ScreenshotClient,
  type ScreenshotRequest,
  ScreenshotUnavailableError,
} from "./screenshots";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the project and deploy tables are truncated before every test. The browser
 * is a fake `ScreenshotClient`; nothing here launches Chromium.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const PROJECT = "5c0f0000-0000-4000-8000-000000000001";
const OWNER = "5c0f0000-0000-4000-8000-0000000000ff";
const TARGET = "5c0f0000-0002-4000-8000-000000000001";
const ENVIRONMENT = "5c0f0000-0003-4000-8000-000000000001";
const SHARE_SECRET = "deployment-screenshots-preview-share-secret-32b";

let sequence = 0;
function uuid(): string {
  sequence += 1;
  return `5c0f0000-0004-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function webp(tag: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0x52,
    0x49,
    0x46,
    0x46,
    0x0d,
    0x00,
    0x00,
    0x00,
    0x57,
    0x45,
    0x42,
    0x50,
    0x56,
    0x50,
    0x38,
    0x20,
    tag,
  ]);
}

type Step = "ok" | "fail" | "throw-sync";

/** Answers each capture with the next scripted step; "ok" once the script runs out. */
class FakeClient implements ScreenshotClient {
  readonly requests: ScreenshotRequest[] = [];
  script: Step[] = [];

  capture(request: ScreenshotRequest): Promise<CapturedImage> {
    this.requests.push(request);
    const step = this.script.shift() ?? "ok";
    if (step === "throw-sync")
      throw new ScreenshotUnavailableError("browser exploded synchronously");
    if (step === "fail")
      return Promise.reject(new ScreenshotUnavailableError("browser said no"));
    return Promise.resolve({
      bytes: webp(this.requests.length),
      contentType: "image/webp",
      width: request.width,
      height: request.height,
    });
  }
}

async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}

describeDb("DeploymentScreenshots", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  let client: FakeClient;
  let screenshots: DeploymentScreenshots;
  const logged: string[] = [];

  async function deployment(
    kind: DeploymentKind = "production",
    status: DeploymentStatus = "ready",
  ): Promise<{
    id: string;
    kind: DeploymentKind;
    status: DeploymentStatus;
    hostname: string;
  }> {
    const id = uuid();
    const hostname = `${id}.forge.example.com`;
    await db.insert(deployments).values({
      id,
      targetId: TARGET,
      kind,
      environmentId: kind === "environment" ? ENVIRONMENT : null,
      status,
      gitRef: kind === "preview" ? "refs/pull/7/head" : "main",
      gitSha: "a".repeat(40),
      hostname,
      memoryReservationMb: 256,
      memoryCeilingMb: 512,
      triggeredBy: "git",
      prNumber: kind === "preview" ? 7 : null,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      readyAt: status === "ready" ? new Date("2026-12-01T00:01:00.000Z") : null,
    });
    return { id, kind, status, hostname };
  }

  async function stored(id: string) {
    return await db
      .select()
      .from(deployDeploymentScreenshots)
      .where(eq(deployDeploymentScreenshots.deploymentId, id));
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
  });

  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE TABLE ${deployDeploymentScreenshots}, ${deployments}, ${deployTargets}, ${projects}, ${users} CASCADE`,
    );
    await db.insert(users).values({
      id: OWNER,
      email: "owner@example.com",
      passwordHash: "not-a-real-hash",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      username: "owner",
    });
    await db.insert(projects).values({
      id: PROJECT,
      name: "Shots",
      slug: "shots",
      ownerId: OWNER,
    });
    await db.insert(deployTargets).values({
      id: TARGET,
      projectId: PROJECT,
      name: "shots-web",
      repoOwner: "denizlg24",
      repoName: "shots",
    });
    await db.insert(deployEnvironments).values({
      id: ENVIRONMENT,
      targetId: TARGET,
      name: "staging",
      hostname: "staging.shots.forge.example.com",
    });
    client = new FakeClient();
    logged.length = 0;
    screenshots = new DeploymentScreenshots({
      db,
      client,
      previewShareSecret: SHARE_SECRET,
      log: (message) => {
        logged.push(message);
      },
      retryDelayMs: 10,
    });
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("capture", () => {
    test("captures https://<hostname>/ for a production deployment", async () => {
      const dep = await deployment("production");
      await screenshots.capture(dep);
      expect(client.requests).toHaveLength(1);
      expect(client.requests[0]?.url).toBe(`https://${dep.hostname}/`);
    });

    test("stores the bytes with width, height and content type", async () => {
      const dep = await deployment("production");
      const saved = await screenshots.capture(dep);
      const request = client.requests[0];
      if (request === undefined) throw new Error("no capture request");
      expect(saved.deploymentId).toBe(dep.id);
      expect(new Uint8Array(saved.bytes)).toEqual(webp(1));
      expect(saved.contentType).toBe("image/webp");
      expect(saved.width).toBe(request.width);
      expect(saved.height).toBe(request.height);

      const rows = await stored(dep.id);
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(new Uint8Array(row?.bytes ?? [])).toEqual(webp(1));
      expect(row?.contentType).toBe("image/webp");
      expect(row?.width).toBe(request.width);
      expect(row?.height).toBe(request.height);
    });

    test("a second capture of the same deployment replaces the first", async () => {
      const dep = await deployment("production");
      await screenshots.capture(dep);
      await screenshots.capture(dep);
      const rows = await stored(dep.id);
      expect(rows).toHaveLength(1);
      expect(new Uint8Array(rows[0]?.bytes ?? [])).toEqual(webp(2));
    });

    test("a preview capture targets its hostname with a __forge_share parameter", async () => {
      const dep = await deployment("preview");
      await screenshots.capture(dep);
      const url = new URL(client.requests[0]?.url ?? "");
      expect(url.protocol).toBe("https:");
      expect(url.hostname).toBe(dep.hostname);
      expect(url.pathname).toBe("/");
      expect(
        url.searchParams.get("__forge_share")?.length ?? 0,
      ).toBeGreaterThan(0);
    });

    test("a production capture carries no __forge_share parameter", async () => {
      const dep = await deployment("production");
      await screenshots.capture(dep);
      const url = new URL(client.requests[0]?.url ?? "");
      expect(url.searchParams.has("__forge_share")).toBe(false);
    });

    test("throws when the browser cannot capture, storing nothing", async () => {
      const dep = await deployment("production");
      client.script = ["fail", "fail"];
      let threw = false;
      try {
        await screenshots.capture(dep);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(await stored(dep.id)).toHaveLength(0);
    });
  });

  describe("captureInBackground", () => {
    test("captures and stores a ready production deployment", async () => {
      const dep = await deployment("production", "ready");
      screenshots.captureInBackground(dep);
      await waitUntil(
        async () => (await stored(dep.id)).length === 1,
        "the screenshot to be stored",
      );
      expect(client.requests[0]?.url).toBe(`https://${dep.hostname}/`);
    });

    test("captures a ready preview deployment through its share link", async () => {
      const dep = await deployment("preview", "ready");
      screenshots.captureInBackground(dep);
      await waitUntil(
        async () => (await stored(dep.id)).length === 1,
        "the preview screenshot to be stored",
      );
      const url = new URL(client.requests[0]?.url ?? "");
      expect(url.hostname).toBe(dep.hostname);
      expect(url.searchParams.has("__forge_share")).toBe(true);
    });

    for (const status of [
      "queued",
      "building",
      "deploying",
      "failed",
      "cancelled",
      "superseded",
    ] as const) {
      test(`ignores a ${status} deployment`, async () => {
        const dep = await deployment("production", status);
        screenshots.captureInBackground(dep);
        await Bun.sleep(100);
        expect(client.requests).toHaveLength(0);
        expect(await stored(dep.id)).toHaveLength(0);
      });
    }

    test("ignores an environment deployment even when ready", async () => {
      const dep = await deployment("environment", "ready");
      screenshots.captureInBackground(dep);
      await Bun.sleep(100);
      expect(client.requests).toHaveLength(0);
      expect(await stored(dep.id)).toHaveLength(0);
    });

    test("retries once after a failure and stores the second attempt", async () => {
      const dep = await deployment("production", "ready");
      client.script = ["fail"];
      screenshots.captureInBackground(dep);
      await waitUntil(
        async () => (await stored(dep.id)).length === 1,
        "the retried screenshot to be stored",
      );
      expect(client.requests).toHaveLength(2);
    });

    test("gives up after one retry without storing or rejecting", async () => {
      const dep = await deployment("production", "ready");
      client.script = ["fail", "fail", "fail"];
      screenshots.captureInBackground(dep);
      await waitUntil(() => client.requests.length >= 2, "the retry");
      await Bun.sleep(150);
      expect(client.requests).toHaveLength(2);
      expect(await stored(dep.id)).toHaveLength(0);
    });

    test("never throws, even when the client throws synchronously", async () => {
      const dep = await deployment("production", "ready");
      client.script = ["throw-sync", "throw-sync"];
      expect(() => screenshots.captureInBackground(dep)).not.toThrow();
      await Bun.sleep(150);
      expect(await stored(dep.id)).toHaveLength(0);
    });

    test("returns before the capture finishes", async () => {
      const dep = await deployment("production", "ready");
      const result = screenshots.captureInBackground(dep);
      expect(result).toBeUndefined();
      expect(await stored(dep.id)).toHaveLength(0);
      await waitUntil(
        async () => (await stored(dep.id)).length === 1,
        "the screenshot to be stored",
      );
    });
  });
});
