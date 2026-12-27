import { z } from "zod";

import { HttpError, limit, route } from "@/lib/http/route";
import { MAX_ARCHIVE, readArchive, readOverleafLink } from "@/lib/import";
import { createProject } from "@/lib/projects";

export const POST = route(async (request, viewer) => {
  limit(`create:${viewer.id}`, 20);
  const json = request.headers.get("content-type")?.includes("json");
  let source: Awaited<ReturnType<typeof readOverleafLink>>;
  if (json) {
    const { url } = z.object({ url: z.url() }).parse(await request.json());
    source = await readOverleafLink(url);
  } else {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_ARCHIVE)
      throw new HttpError(413, "The ZIP is larger than 50 MB");
    const name = new URL(request.url).searchParams.get("name") ?? "";
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.byteLength > MAX_ARCHIVE)
      throw new HttpError(413, "The ZIP is larger than 50 MB");
    source = readArchive(
      body,
      name
        .replace(/\.zip$/i, "")
        .trim()
        .slice(0, 100) || "Imported project",
    );
  }
  const id = await createProject({ viewer, ...source });
  return Response.json({ id }, { status: 201 });
});
