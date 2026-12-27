import { z } from "zod";

import { limit, projectRoute } from "@/lib/http/route";
import { duplicateProject } from "@/lib/projects";

const bodySchema = z.object({
  name: z.string().trim().min(1, "Give it a name").max(100).optional(),
  isTemplate: z.boolean().default(false),
});

export const POST = projectRoute("view", async (request, viewer, { id }) => {
  limit(`create:${viewer.id}`, 20);
  const as = bodySchema.parse(await request.json());
  return Response.json(
    { id: await duplicateProject(id, viewer, as) },
    { status: 201 },
  );
});
