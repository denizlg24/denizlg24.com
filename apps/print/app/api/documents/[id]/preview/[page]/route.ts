import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { documents } from "@/db/schema";
import { previewPage } from "@/lib/documents/convert";
import { currentViewer } from "@/lib/viewer";

const paramsSchema = z.object({
  id: z.uuid(),
  page: z.coerce.number().int().positive(),
});

export async function GET(
  _: Request,
  { params }: RouteContext<"/api/documents/[id]/preview/[page]">,
) {
  const viewer = await currentViewer();
  if (!viewer) return new Response(null, { status: 401 });
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return new Response(null, { status: 404 });
  const { id, page } = parsed.data;
  const document = await db.query.documents.findFirst({
    columns: { pdf: true, pages: true },
    where: and(eq(documents.id, id), eq(documents.owner, viewer.subject)),
  });
  if (!document || page > document.pages) {
    return new Response(null, { status: 404 });
  }
  const image = await previewPage(document.pdf, page);
  return new Response(new Uint8Array(image), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=86400, immutable",
    },
  });
}
