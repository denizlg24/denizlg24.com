import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { assets } from "@/db/schema";
import { HttpError, limit, projectRoute } from "@/lib/http/route";

const MAX_FILE = 25 * 1024 * 1024;
const MAX_PROJECT = 150 * 1024 * 1024;

export const POST = projectRoute("edit", async (request, viewer, { id }) => {
  limit(`upload:${viewer.id}`, 120);
  const tooLarge = new HttpError(413, "Files can be up to 25 MB");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FILE)
    throw tooLarge;
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_FILE) throw tooLarge;
  const [used] = await db
    .select({ bytes: sql<number>`coalesce(sum(${assets.size}), 0)::int` })
    .from(assets)
    .where(eq(assets.projectId, id));
  if ((used?.bytes ?? 0) + body.byteLength > MAX_PROJECT)
    throw new HttpError(413, "This project has reached 150 MB of files");
  const sha = createHash("sha256").update(body).digest("hex");
  await db
    .insert(assets)
    .values({ projectId: id, sha, size: body.byteLength, body })
    .onConflictDoNothing();
  return Response.json({ sha, size: body.byteLength }, { status: 201 });
});
