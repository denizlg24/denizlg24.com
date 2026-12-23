import { requestMessages } from "@/lib/conversation";
import { loadRequest } from "@/lib/requests";
import { json, ownerRoute, refuse } from "@/lib/route";

/** Every turn uncut, for a conversation the page only shipped the end of. */
export const GET = ownerRoute<{ id: string }>(async (_request, { id }) => {
  const stored = await loadRequest(id);
  return stored
    ? json({ messages: requestMessages(stored.request) })
    : refuse(404, "Not stored");
});
