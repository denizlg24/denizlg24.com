import { sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { claims } from "@/db/schema";
import { projectRoute } from "@/lib/http/route";

/**
 * Accepting an edit replaces text, and two replicas doing it at once would
 * insert the replacement twice: a CRDT merges both, it cannot tell they are the
 * same decision. So the database picks one editor. A claim whose holder
 * vanished before acting can be taken over after ten seconds.
 */
export const POST = projectRoute("edit", async (request, _viewer, { id }) => {
  const { key, holder } = z
    .object({ key: z.uuid(), holder: z.uuid() })
    .parse(await request.json());
  const won = await db
    .insert(claims)
    .values({ projectId: id, key, holder })
    .onConflictDoUpdate({
      target: [claims.projectId, claims.key],
      set: { holder, createdAt: new Date() },
      setWhere: sql`${claims.holder} = ${holder} or ${claims.createdAt} < now() - interval '10 seconds'`,
    })
    .returning({ key: claims.key });
  return won.length
    ? new Response(null, { status: 204 })
    : Response.json(
        { error: "Someone else is deciding this one" },
        { status: 409 },
      );
});
