import { appOrigin } from "@/lib/auth";
import { mcpHandler } from "@/lib/mcp/server";
import { verifyToken } from "@/lib/mcp/tokens";
import { allow } from "@/lib/redis";

const problem = (status: number, error: string, headers?: HeadersInit) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

async function handle(request: Request) {
  const identity = await verifyToken(request.headers.get("authorization"));
  if (!identity)
    return problem(
      401,
      "Create an access token under Account → MCP and send it as a Bearer token.",
      { "WWW-Authenticate": 'Bearer realm="stockwatcher"' },
    );
  if (!(await allow(`mcp:${identity.tokenId}`, 120, 60_000)))
    return problem(429, "Too many requests; slow down.", {
      "Retry-After": "60",
    });
  return mcpHandler(identity.user, identity.scope, appOrigin(request)).fetch(
    request,
    {
      authInfo: {
        token: identity.tokenId,
        clientId: identity.tokenId,
        scopes: [identity.scope],
      },
    },
  );
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
