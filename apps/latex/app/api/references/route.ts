import { z } from "zod";

import { limit, route } from "@/lib/http/route";
import { searchReferences } from "@/lib/references";

export const GET = route(async (request, viewer) => {
  limit(`references:${viewer.id}`, 40);
  const query = z
    .string()
    .trim()
    .min(3, "Type a little more")
    .max(300)
    .parse(new URL(request.url).searchParams.get("q"));
  return Response.json({
    references: await searchReferences(query, request.signal),
  });
});
