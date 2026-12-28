import { directAllowed } from "@/lib/ai/access";
import { listCredentials } from "@/lib/ai/credentials";
import { listModels } from "@/lib/ai/models";
import type { AiStatus } from "@/lib/ai/providers";
import { creditsStatus } from "@/lib/billing/meter";
import { route } from "@/lib/http/route";

export const GET = route(async (_request, viewer) => {
  const [credentials, models, credits] = await Promise.all([
    listCredentials(viewer.id),
    listModels(),
    creditsStatus(viewer.id),
  ]);
  const status: AiStatus = {
    credentials,
    models,
    credits,
    direct: directAllowed(),
  };
  return Response.json(status, { headers: { "cache-control": "no-store" } });
});
