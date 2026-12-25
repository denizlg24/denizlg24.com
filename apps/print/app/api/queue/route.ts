import { markWatched } from "@/lib/jobs/watching";
import { readOverview } from "@/lib/overview";
import { currentViewer } from "@/lib/viewer";

export async function GET() {
  const viewer = await currentViewer();
  if (!viewer) return Response.json({ error: "Signed out" }, { status: 401 });
  markWatched();
  return Response.json(await readOverview(viewer), {
    headers: { "Cache-Control": "no-store" },
  });
}
