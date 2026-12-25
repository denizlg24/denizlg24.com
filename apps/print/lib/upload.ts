import { printableKind } from "@repo/utils/printable";
import {
  documentSchema,
  errorSchema,
  MAX_UPLOAD_BYTES,
  type PrintDocument,
} from "@/lib/contract";

/** Its message is ready to be shown. */
export class UploadError extends Error {}

export async function uploadDocument(
  name: string,
  body: Blob,
): Promise<PrintDocument> {
  if (!printableKind(name)) {
    throw new UploadError(
      `We can’t print “${name}”. PDFs, pictures and Office documents work.`,
    );
  }
  if (body.size > MAX_UPLOAD_BYTES) {
    throw new UploadError(`“${name}” is too large. The limit is 50 MB.`);
  }
  let response: Response;
  try {
    response = await fetch("/api/documents", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-File-Name": encodeURIComponent(name),
      },
      body,
    });
  } catch {
    throw new UploadError("We lost the connection. Try again.");
  }
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = errorSchema.safeParse(answer).data?.error;
    throw new UploadError(
      `“${name}”: ${reason ?? "Something went wrong. Try again."}`,
    );
  }
  return documentSchema.parse(answer);
}
