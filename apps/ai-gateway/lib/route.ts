import "server-only";
import { connection } from "next/server";
import { AccessError, requireOwner, requireSameOrigin } from "./auth";

const noStore = { "Cache-Control": "no-store" };

export function refuse(status: number, message: string): Response {
  return Response.json({ error: message }, { status, headers: noStore });
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: noStore });
}

/** Every route handler of the console: the owner's session first, then the work. */
export function ownerRoute<P extends Record<string, string>>(
  handler: (request: Request, params: P) => Promise<Response>,
) {
  return async (request: Request, context: { params: Promise<P> }) => {
    await connection();
    try {
      await requireOwner();
      if (request.method !== "GET") await requireSameOrigin();
      return await handler(request, await context.params);
    } catch (error) {
      if (error instanceof AccessError)
        return refuse(error.status, error.message);
      console.error(
        "Console route failed",
        error instanceof Error ? error.name : "unknown",
      );
      return refuse(500, "Request failed");
    }
  };
}
