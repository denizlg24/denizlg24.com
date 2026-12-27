import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { builds } from "@/db/schema";
import { HttpError, projectRoute } from "@/lib/http/route";

export const GET = projectRoute("view", async (request, _viewer, { id }) => {
  const build = z.uuid().parse(new URL(request.url).searchParams.get("build"));
  const [row] = await db
    .select({ synctex: builds.synctex })
    .from(builds)
    .where(and(eq(builds.projectId, id), eq(builds.id, build)));
  if (!row?.synctex) throw new HttpError(404, "That build has no source map");
  return new Response(new Uint8Array(row.synctex), {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
});
