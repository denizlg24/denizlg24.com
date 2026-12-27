import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { people, versions } from "@/db/schema";
import { HttpError, projectRoute } from "@/lib/http/route";
import { toManifest } from "@/lib/project/doc";
import { keepVersion } from "@/lib/project/versions";
import { publish } from "@/lib/sync/bus";
import { loadDoc } from "@/lib/sync/log";

export const GET = projectRoute("view", async (_request, _viewer, { id }) => {
  const rows = await db
    .select({
      id: versions.id,
      label: versions.label,
      authors: versions.authors,
      createdAt: versions.createdAt,
    })
    .from(versions)
    .where(eq(versions.projectId, id))
    .orderBy(desc(versions.createdAt))
    .limit(200);
  const ids = [...new Set(rows.flatMap((row) => row.authors))];
  const names = new Map(
    ids.length
      ? (
          await db
            .select({ id: people.id, name: people.name })
            .from(people)
            .where(inArray(people.id, ids))
        ).map((row) => [row.id, row.name] as const)
      : [],
  );
  return Response.json({
    versions: rows.map((row) => ({
      id: row.id,
      label: row.label,
      at: row.createdAt.toISOString(),
      authors: row.authors.flatMap((author) => names.get(author) ?? []),
    })),
  });
});

export const POST = projectRoute("edit", async (request, viewer, { id }) => {
  const { label } = z
    .object({ label: z.string().trim().min(1, "Name the version").max(80) })
    .parse(await request.json());
  const loaded = await loadDoc(id);
  if (!loaded) throw new HttpError(404, "No such project");
  await keepVersion({
    projectId: id,
    seq: loaded.seq,
    manifest: toManifest(loaded.doc),
    authors: [viewer.id],
    label,
  });
  await publish({ kind: "notice", project: id, notice: { type: "version" } });
  return new Response(null, { status: 201 });
});
