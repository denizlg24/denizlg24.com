import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { projects } from "@/db/schema";
import { projectRoute } from "@/lib/http/route";
import { membersChanged } from "@/lib/projects";
import { publish } from "@/lib/sync/bus";

const patchSchema = z.object({
  name: z.string().trim().min(1, "Give the project a name").max(100).optional(),
  archived: z.boolean().optional(),
});

export const PATCH = projectRoute("own", async (request, _viewer, { id }) => {
  const { name, archived } = patchSchema.parse(await request.json());
  await db
    .update(projects)
    .set({
      ...(name !== undefined && { name }),
      ...(archived !== undefined && {
        archivedAt: archived ? new Date() : null,
      }),
    })
    .where(eq(projects.id, id));
  if (name !== undefined)
    await publish({
      kind: "notice",
      project: id,
      notice: { type: "renamed", name },
    });
  return new Response(null, { status: 204 });
});

export const DELETE = projectRoute("own", async (_request, _viewer, { id }) => {
  await db.delete(projects).where(eq(projects.id, id));
  await membersChanged(id);
  return new Response(null, { status: 204 });
});
