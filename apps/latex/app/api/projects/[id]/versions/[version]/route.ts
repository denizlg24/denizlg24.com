import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { versions } from "@/db/schema";
import { HttpError, projectRoute } from "@/lib/http/route";
import { unpackManifest } from "@/lib/project/versions";

type Context = { params: Promise<{ id: string; version: string }> };

export const GET = projectRoute<Context>(
  "view",
  async (_request, _viewer, { id }, context) => {
    const version = z.uuid().parse((await context.params).version);
    const [row] = await db
      .select({ manifest: versions.manifest })
      .from(versions)
      .where(and(eq(versions.projectId, id), eq(versions.id, version)));
    if (!row) throw new HttpError(404, "No such version");
    return Response.json(unpackManifest(row.manifest));
  },
);
