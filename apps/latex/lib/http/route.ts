import "server-only";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { members } from "@/db/schema";
import { publicUrl } from "@/lib/config";
import { canWrite, type Role } from "@/lib/project/roles";
import { currentViewer, type Viewer } from "@/lib/viewer";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const fail = (status: number, message: string) =>
  Response.json({ error: message }, { status });

function assertSameOrigin(request: Request): void {
  if (request.method === "GET" || request.method === "HEAD") return;
  if (request.headers.get("origin") !== new URL(publicUrl()).origin)
    throw new HttpError(403, "Request refused");
}

const windows = new Map<string, { since: number; count: number }>();

/** A fixed window per person and per process: enough to stop a runaway loop. */
export function limit(key: string, most: number, perMs = 60_000): void {
  const now = Date.now();
  if (windows.size > 10_000)
    for (const [name, entry] of windows)
      if (now - entry.since > perMs) windows.delete(name);
  const entry = windows.get(key);
  if (!entry || now - entry.since > perMs) {
    windows.set(key, { since: now, count: 1 });
    return;
  }
  entry.count += 1;
  if (entry.count > most)
    throw new HttpError(429, "That is a lot at once. Wait a minute.");
}

export function route<Context>(
  handler: (
    request: Request,
    viewer: Viewer,
    context: Context,
  ) => Promise<Response>,
) {
  return async (request: Request, context: Context): Promise<Response> => {
    try {
      assertSameOrigin(request);
      const viewer = await currentViewer();
      if (!viewer) return fail(401, "Sign in to continue");
      return await handler(request, viewer, context);
    } catch (error) {
      if (error instanceof HttpError) return fail(error.status, error.message);
      if (error instanceof z.ZodError)
        return fail(400, error.issues[0]?.message ?? "Invalid request");
      console.error(request.method, new URL(request.url).pathname, error);
      return fail(500, "Something went wrong on our side");
    }
  };
}

export type ProjectContext = { params: Promise<{ id: string }> };

export async function requireRole(
  projectId: string,
  viewer: Viewer,
  need: "view" | "edit" | "own",
): Promise<Role> {
  const missing = new HttpError(404, "No such project");
  if (!z.uuid().safeParse(projectId).success) throw missing;
  const [row] = await db
    .select({ role: members.role })
    .from(members)
    .where(
      and(eq(members.projectId, projectId), eq(members.personId, viewer.id)),
    );
  if (!row) throw missing;
  if (need === "edit" && !canWrite(row.role))
    throw new HttpError(403, "You can read this project, not change it");
  if (need === "own" && row.role !== "owner")
    throw new HttpError(403, "Only the owner can do that");
  return row.role;
}

export function projectRoute<Context extends ProjectContext>(
  need: "view" | "edit" | "own",
  handler: (
    request: Request,
    viewer: Viewer,
    project: { id: string; role: Role },
    context: Context,
  ) => Promise<Response>,
) {
  return route<Context>(async (request, viewer, context) => {
    const { id } = await context.params;
    const role = await requireRole(id, viewer, need);
    return handler(request, viewer, { id, role }, context);
  });
}
