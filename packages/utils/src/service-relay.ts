export interface ServiceTarget {
  url: string;
  token: string;
}

/** Null unless both halves of the setting are there. */
export function serviceTarget(
  url: string | undefined,
  token: string | undefined,
): ServiceTarget | null {
  const trimmed = url?.trim();
  const secret = token?.trim();
  return trimmed && secret ? { url: trimmed, token: secret } : null;
}

// Named rather than copied: the caller's cookies and token are not the
// service's business.
const REQUEST_HEADERS = ["accept", "content-type", "range"];
const RESPONSE_HEADERS = [
  "accept-ranges",
  "content-disposition",
  "content-range",
  "content-type",
  "x-content-type-options",
];

function refusal(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

/**
 * Passes an already authorised request on to an internal service with that
 * service's own token. Bodies stream both ways, and a caller that goes away
 * takes its long poll with it.
 */
export async function relayToService(
  request: Request,
  options: { target: ServiceTarget | null; path: string; name: string },
): Promise<Response> {
  const { target, path, name } = options;
  if (!target) {
    return refusal(503, "NOT_CONFIGURED", `${name} is not configured`);
  }
  const url = new URL(target.url);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${path.replace(/^\/+/, "")}`;
  url.search = new URL(request.url).search;

  const headers = new Headers({ authorization: `Bearer ${target.token}` });
  for (const header of REQUEST_HEADERS) {
    const value = request.headers.get(header);
    if (value) headers.set(header, value);
  }
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    redirect: "manual",
    signal: request.signal,
  };
  if (request.body && request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
    init.duplex = "half";
  }

  let upstream: Response;
  try {
    upstream = await fetch(url, init);
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    console.error(`[relay] ${name} did not answer`, error);
    return refusal(502, "UNREACHABLE", `${name} does not answer`);
  }
  if (upstream.status === 401) {
    // Ours, not the caller's: passed on, it would sign them out.
    return refusal(502, "MISCONFIGURED", `${name} refused this server's token`);
  }
  const relayed = new Headers({ "cache-control": "no-store" });
  for (const header of RESPONSE_HEADERS) {
    const value = upstream.headers.get(header);
    if (value) relayed.set(header, value);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: relayed,
  });
}
