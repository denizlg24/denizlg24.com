import { loadProgress } from "@/lib/evals";
import { json, ownerRoute, refuse } from "@/lib/route";

export const GET = ownerRoute<{ id: string }>(async (_request, { id }) => {
  const progress = await loadProgress(id);
  return progress ? json(progress) : refuse(404, "No such eval");
});
