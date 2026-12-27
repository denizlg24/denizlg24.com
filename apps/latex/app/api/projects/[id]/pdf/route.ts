import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { builds, projects } from "@/db/schema";
import { HttpError, projectRoute } from "@/lib/http/route";

export const GET = projectRoute("view", async (request, _viewer, { id }) => {
  const query = new URL(request.url).searchParams;
  const build = z.uuid().parse(query.get("build"));
  const [row] = await db
    .select({ pdf: builds.pdf, name: projects.name })
    .from(builds)
    .innerJoin(projects, eq(projects.id, builds.projectId))
    .where(and(eq(builds.projectId, id), eq(builds.id, build)));
  if (!row?.pdf) throw new HttpError(404, "That build is gone");
  return new Response(new Uint8Array(row.pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `${query.has("download") ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(row.name)}.pdf`,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
});
