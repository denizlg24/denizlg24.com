import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { members } from "@/db/schema";
import { HttpError, projectRoute } from "@/lib/http/route";
import { listInvites, listMembers, membersChanged } from "@/lib/projects";

export const GET = projectRoute("view", async (_request, _viewer, project) =>
  Response.json({
    members: await listMembers(project.id),
    // A link is as good as the access it gives.
    invites: project.role === "owner" ? await listInvites(project.id) : [],
  }),
);

const changeSchema = z.object({
  person: z.string().min(1),
  role: z.enum(["editor", "viewer"]),
});

export const PATCH = projectRoute("own", async (request, _viewer, { id }) => {
  const { person, role } = changeSchema.parse(await request.json());
  await db
    .update(members)
    .set({ role })
    .where(
      and(
        eq(members.projectId, id),
        eq(members.personId, person),
        ne(members.role, "owner"),
      ),
    );
  await membersChanged(id);
  return new Response(null, { status: 204 });
});

/** The owner removes someone, or anyone else leaves. */
export const DELETE = projectRoute("view", async (request, viewer, project) => {
  const person = new URL(request.url).searchParams.get("person") ?? viewer.id;
  if (person !== viewer.id && project.role !== "owner")
    throw new HttpError(403, "Only the owner can do that");
  await db
    .delete(members)
    .where(
      and(
        eq(members.projectId, project.id),
        eq(members.personId, person),
        ne(members.role, "owner"),
      ),
    );
  await membersChanged(project.id);
  return new Response(null, { status: 204 });
});
