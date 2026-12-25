import { db } from "@/db";
import { documents } from "@/db/schema";
import { MAX_UPLOAD_BYTES } from "@/lib/contract";
import { DocumentError, toPdf } from "@/lib/documents/convert";
import { currentViewer, isSameOrigin } from "@/lib/viewer";

const refuse = (error: string, status: number) =>
  Response.json({ error }, { status });

function decodeName(value: string | null): string | null {
  try {
    const name = decodeURIComponent(value ?? "").trim();
    return name ? name.slice(0, 255) : null;
  } catch {
    return null;
  }
}

/** The file is the body and its name the `X-File-Name` header, URI encoded. */
export async function POST(request: Request) {
  if (!(await isSameOrigin())) return refuse("Not allowed", 403);
  const viewer = await currentViewer();
  if (!viewer) return refuse("You’re signed out. Reload the page.", 401);
  const name = decodeName(request.headers.get("x-file-name"));
  if (!name) return refuse("The file has no name.", 400);
  // No length means it can't be refused before it is in memory.
  const length = Number(request.headers.get("content-length") ?? Number.NaN);
  if (!(length <= MAX_UPLOAD_BYTES)) {
    return refuse("That file is too large. The limit is 50 MB.", 413);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0) return refuse("That file is empty.", 400);
  if (bytes.length !== length) {
    return refuse("The file didn’t arrive whole. Try again.", 400);
  }
  try {
    const { pdf, pages, landscape } = await toPdf(name, bytes);
    const [document] = await db
      .insert(documents)
      .values({ owner: viewer.subject, name, pdf, pages, landscape })
      .returning({
        id: documents.id,
        name: documents.name,
        pages: documents.pages,
      });
    return Response.json(document, { status: 201 });
  } catch (error) {
    if (error instanceof DocumentError) return refuse(error.message, 422);
    throw error;
  }
}
