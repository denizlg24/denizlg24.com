import { directAllowed } from "@/lib/ai/access";
import { listCredentials } from "@/lib/ai/credentials";
import { listModels } from "@/lib/ai/models";
import type { AiStatus } from "@/lib/ai/providers";
import { route } from "@/lib/http/route";

export const GET = route(async (_request, viewer) => {
  const [credentials, models] = await Promise.all([
    listCredentials(viewer.id),
    listModels(),
  ]);
  const status: AiStatus = { credentials, models, direct: directAllowed() };
  return Response.json(status, { headers: { "cache-control": "no-store" } });
});
