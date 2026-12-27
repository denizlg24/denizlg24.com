import { eq } from "drizzle-orm";

import { db } from "@/db";
import { assets, projects } from "@/db/schema";
import { HttpError, projectRoute } from "@/lib/http/route";
import { writeArchive } from "@/lib/import";
import { toManifest } from "@/lib/project/doc";
import { loadDoc } from "@/lib/sync/log";

export const GET = projectRoute("view", async (_request, _viewer, { id }) => {
  const [loaded, [project], bodies] = await Promise.all([
    loadDoc(id),
    db
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.id, id)),
    db
      .select({ sha: assets.sha, body: assets.body })
      .from(assets)
      .where(eq(assets.projectId, id)),
  ]);
  if (!loaded || !project) throw new HttpError(404, "No such project");
  const zip = writeArchive(
    toManifest(loaded.doc),
    new Map(bodies.map((row) => [row.sha, row.body])),
  );
  return new Response(new Uint8Array(zip), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(project.name)}.zip`,
    },
  });
});
