import type * as Y from "yjs";

import { ApiError, call } from "@/lib/api";
import { applyProposal, rejectProposal } from "./anchor";

/** Marks an accepted edit, so the file's own undo can take it back. */
export const ACCEPTED = Symbol("accepted");
const HOLDER = crypto.randomUUID();

/** Accepts an edit once, however many people press the button. */
export async function accept(
  doc: Y.Doc,
  project: string,
  id: string,
  person: string,
): Promise<string | null> {
  try {
    await call(`/api/projects/${project}/claims`, {
      method: "POST",
      json: { key: id, holder: HOLDER },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 0)
      return "Accepting needs a connection, so it happens only once.";
    return error instanceof Error ? error.message : "Try again";
  }
  switch (applyProposal(doc, id, person, ACCEPTED)) {
    case "moved-on":
      return "That passage has changed since. Ask for the edit again.";
    case "gone":
      return "The file it belongs to is gone.";
    default:
      return null;
  }
}

export const reject = rejectProposal;
