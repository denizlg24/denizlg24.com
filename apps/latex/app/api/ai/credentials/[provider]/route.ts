import { z } from "zod";

import { removeCredential, saveCredential } from "@/lib/ai/credentials";
import { isCredentialProvider } from "@/lib/ai/providers";
import { HttpError, limit, route } from "@/lib/http/route";

type Context = { params: Promise<{ provider: string }> };

async function providerFrom(context: Context) {
  const { provider } = await context.params;
  if (!isCredentialProvider(provider))
    throw new HttpError(404, "No such provider");
  return provider;
}

export const PUT = route<Context>(async (request, viewer, context) => {
  limit(`key:${viewer.id}`, 15);
  const provider = await providerFrom(context);
  const { key } = z
    .object({ key: z.string().trim().min(1, "Paste the key").max(500) })
    .parse(await request.json());
  return Response.json(await saveCredential(viewer.id, provider, key));
});

export const DELETE = route<Context>(async (_request, viewer, context) => {
  await removeCredential(viewer.id, await providerFrom(context));
  return new Response(null, { status: 204 });
});
