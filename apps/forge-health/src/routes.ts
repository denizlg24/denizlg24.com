import { timingSafeEqual } from "node:crypto";
import type { ForgeHealth, ForgeHealthSnapshot } from "@repo/schemas/cloud";
import { Hono } from "hono";

import { renderMetrics } from "./metrics";

export const MIN_TOKEN_LENGTH = 32;

/** Constant-time bearer comparison; a missing or short configured token never matches. */
export function acceptsBearer(
  configured: string | null | undefined,
  authorization: string | undefined,
): boolean {
  if (!configured || configured.length < MIN_TOKEN_LENGTH) return false;
  const match = /^Bearer (.+)$/.exec(authorization ?? "");
  if (!match?.[1]) return false;
  const expected = Buffer.from(configured);
  const actual = Buffer.from(match[1]);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface HealthAppOptions {
  readFullSnapshot?: () => ForgeHealthSnapshot;
  /** Absent or too short, `/v1/snapshot` does not exist. */
  readToken?: () => Promise<string | null>;
}

export function createHealthApp(
  readSnapshot: () => ForgeHealth,
  options: HealthAppOptions = {},
): Hono {
  const app = new Hono();

  // Never calls out: the whole point of this process is that this route cannot
  // be slowed by whatever it is reporting on.
  app.get("/healthz", (context) => {
    const snapshot = readSnapshot();
    return context.json(snapshot, snapshot.status === "down" ? 503 : 200);
  });

  const { readFullSnapshot, readToken } = options;
  if (readFullSnapshot) {
    app.get("/v1/snapshot", async (context) => {
      const token = readToken ? await readToken().catch(() => null) : null;
      if (!acceptsBearer(token, context.req.header("authorization"))) {
        return context.notFound();
      }
      context.header("Cache-Control", "no-store");
      return context.json(readFullSnapshot());
    });

    app.get("/metrics", (context) =>
      context.text(renderMetrics(readFullSnapshot()), 200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      }),
    );
  }

  return app;
}
