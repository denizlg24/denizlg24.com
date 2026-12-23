import { ownerRoute, refuse } from "@/lib/route";
import { loadPayload } from "@/lib/traces";

/** One stored body, loaded when its tab opens: they reach tens of megabytes. */
export const GET = ownerRoute<{ id: string }>(async (request, { id }) => {
  const params = new URL(request.url).searchParams;
  const payload = await loadPayload(id);
  if (!payload) return refuse(404, "Not stored");
  const part = params.get("part") === "response" ? "response" : "request";
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };
  if (params.has("download"))
    headers["Content-Disposition"] =
      `attachment; filename="${id}-${part}.json"`;
  return new Response(
    JSON.stringify(payload[part], null, params.has("download") ? 2 : 0),
    { headers },
  );
});
