import { SITE_CLIENT_IP_HEADER, SITE_SECRET_HEADER } from "@repo/schemas/site";
import { adminOrigin } from "./admin-origin";

const MAX_BODY_BYTES = 64 * 1024;

function visitorAddress(headers: Headers): string | null {
  return (
    headers.get("cf-connecting-ip")?.trim() ||
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    null
  );
}

/**
 * Sends a visitor's form to the admin API and names the visitor, whose address
 * the API limits by. Nothing else of the request is passed on.
 */
export async function forwardForm(request: Request): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const headers = new Headers({ accept: "application/json" });
  for (const name of ["content-type", "user-agent"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const secret = process.env.REVALIDATE_SECRET?.trim();
  if (secret) headers.set(SITE_SECRET_HEADER, secret);
  const address = visitorAddress(request.headers);
  if (secret && address) headers.set(SITE_CLIENT_IP_HEADER, address);

  let body: string | undefined;
  if (request.method !== "GET") {
    body = await request.text();
    if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
      return Response.json({ error: "Request is too large" }, { status: 413 });
    }
  }

  try {
    const response = await fetch(`${adminOrigin()}${pathname}${search}`, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const passed = new Headers({
      "content-type":
        response.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    });
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter) passed.set("retry-after", retryAfter);
    return new Response(response.body, {
      status: response.status,
      headers: passed,
    });
  } catch (error) {
    console.error(`Failed to forward ${request.method} ${pathname}`, error);
    return Response.json(
      { error: "Something went wrong. Please try again later." },
      { status: 502 },
    );
  }
}
