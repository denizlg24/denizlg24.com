import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import { universeBody } from "@/lib/universe-data";

export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view this data." }, 401);
  try {
    const { etag, text } = await universeBody();
    const headers = new Headers({
      ETag: `W/${etag}`,
      "Cache-Control": "private, max-age=60",
      Vary: "Cookie",
    });
    if (request.headers.get("if-none-match")?.includes(etag))
      return new Response(null, { status: 304, headers });
    headers.set("Content-Type", "application/json");
    return new Response(text, { headers });
  } catch (error) {
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json({ error: "The stock universe is unavailable right now." }, 502);
  }
}
