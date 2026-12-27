import { latestBuild } from "@/lib/compile/builds";
import { projectRoute } from "@/lib/http/route";

export const GET = projectRoute("view", async (_request, _viewer, { id }) => {
  const [latest, good] = await Promise.all([
    latestBuild(id),
    latestBuild(id, true),
  ]);
  return Response.json(
    { latest, good },
    { headers: { "cache-control": "no-store" } },
  );
});
