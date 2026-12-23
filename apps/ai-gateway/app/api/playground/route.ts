import { gatewayFetch } from "@/lib/gateway";
import { playgroundSchema } from "@/lib/playground";
import { ownerRoute, refuse } from "@/lib/route";

/** Streams `/internal/chat` through; hanging up here hangs up there. */
export const POST = ownerRoute(async (request) => {
  const parsed = playgroundSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success)
    return refuse(400, parsed.error.issues[0]?.message ?? "Invalid request");
  const { model, messages, params, prompt } = parsed.data;
  if (messages.length === 0 && !prompt) return refuse(400, "No messages");
  let response: Response | null;
  try {
    response = await gatewayFetch("/internal/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...params,
        model,
        messages,
        ...(prompt ? { prompt } : {}),
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: request.signal,
    });
  } catch {
    return refuse(502, "The gateway did not answer");
  }
  if (!response) return refuse(503, "No gateway configured");
  const headers = new Headers({
    "Content-Type": response.headers.get("content-type") ?? "application/json",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  const traceId = response.headers.get("x-trace-id");
  if (traceId) headers.set("x-trace-id", traceId);
  return new Response(response.body, { status: response.status, headers });
});
