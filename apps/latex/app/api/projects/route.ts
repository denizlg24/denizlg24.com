import { z } from "zod";

import { limit, route } from "@/lib/http/route";
import { createProject, templateManifest } from "@/lib/projects";
import { TEMPLATE_IDS } from "@/lib/templates";

const createSchema = z.object({
  name: z.string().trim().min(1, "Give the project a name").max(100),
  template: z.enum(TEMPLATE_IDS),
});

export const POST = route(async (request, viewer) => {
  limit(`create:${viewer.id}`, 20);
  const { name, template } = createSchema.parse(await request.json());
  const id = await createProject({
    viewer,
    name,
    template,
    manifest: templateManifest(template, name),
  });
  return Response.json({ id }, { status: 201 });
});
