import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { invites } from "@/db/schema";
import { projectRoute } from "@/lib/http/route";
import { renewInvite } from "@/lib/projects";

const roleSchema = z.enum(["editor", "viewer"]);

export const POST = projectRoute("own", async (request, _viewer, { id }) => {
  const { role } = z.object({ role: roleSchema }).parse(await request.json());
  return Response.json({ role, token: await renewInvite(id, role) });
});

export const DELETE = projectRoute("own", async (request, _viewer, { id }) => {
  const role = roleSchema.parse(new URL(request.url).searchParams.get("role"));
  await db
    .delete(invites)
    .where(and(eq(invites.projectId, id), eq(invites.role, role)));
  return new Response(null, { status: 204 });
});
