import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { assets } from "@/db/schema";
import { HttpError, projectRoute } from "@/lib/http/route";
import { extension } from "@/lib/project/paths";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
};

type Context = { params: Promise<{ id: string; sha: string }> };

export const GET = projectRoute<Context>(
  "view",
  async (request, _viewer, { id }, context) => {
    const { sha } = await context.params;
    const [asset] = await db
      .select({ body: assets.body })
      .from(assets)
      .where(and(eq(assets.projectId, id), eq(assets.sha, sha)));
    if (!asset) throw new HttpError(404, "No such file");
    const name = new URL(request.url).searchParams.get("name") ?? "";
    return new Response(new Uint8Array(asset.body), {
      headers: {
        "content-type": TYPES[extension(name)] ?? "application/octet-stream",
        "cache-control": "private, max-age=31536000, immutable",
        // Somebody else's upload, on our origin: shown, never run.
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
      },
    });
  },
);
