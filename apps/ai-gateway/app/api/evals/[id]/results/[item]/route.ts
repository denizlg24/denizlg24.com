import { loadResult } from "@/lib/evals";
import { json, ownerRoute, refuse } from "@/lib/route";

/** One result in full, for the row that was opened. */
export const GET = ownerRoute<{ id: string; item: string }>(
  async (_request, { id, item }) => {
    const result = await loadResult(id, item);
    return result ? json(result) : refuse(404, "No such result");
  },
);
