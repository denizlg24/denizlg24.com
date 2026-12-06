import { z } from "zod";
import { createSignal } from "@/lib/ai/signal-tools";
import { currentUser, json, sameOrigin } from "@/lib/auth";
import { readWorkspace } from "@/lib/db";
import { driftNote, driftSignalCode } from "@/lib/drift-signal";
import { updateWorkspace } from "@/lib/memory";

const body = z.object({
  bookId: z.uuid(),
  threshold: z.number().gt(0).max(50).nullable(),
});

/**
 * Sets or removes a book's drift alert. The signal's code is generated here
 * from the book and the band, never taken from the client, so it can be
 * created outside the assistant; it is test-run before it is saved.
 */
export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to set alerts." }, 401);
  if (!sameOrigin(request)) return json({ error: "Origin not allowed" }, 403);
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return json(
      { error: "Choose a portfolio and a band up to 50 points." },
      400,
    );
  const { bookId, threshold } = parsed.data;
  const workspace = (await readWorkspace(user.id)).data;
  const book = workspace.books.find((item) => item.id === bookId);
  if (!book) return json({ error: "That portfolio does not exist." }, 404);
  if (threshold != null && !Object.keys(book.targets ?? {}).length)
    return json({ error: "Save target weights first." }, 400);
  try {
    await updateWorkspace(user.id, (current) => ({
      ...current,
      signals: current.signals.filter(
        (item) => item.note !== driftNote(bookId),
      ),
    }));
    if (threshold == null) return json({ removed: true });
    const { created, reading } = await createSignal(user.id, {
      name: `Drift · ${book.name}`.slice(0, 80),
      data: { portfolio: true, driftBand: threshold },
      code: driftSignalCode(bookId, threshold),
      cadence: "daily",
      repeat: "rearm",
      note: driftNote(bookId),
    });
    return json({ signal: created.id, reading });
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "The alert could not be saved.",
      },
      400,
    );
  }
}
