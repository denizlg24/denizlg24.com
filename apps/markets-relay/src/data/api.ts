import { z } from "zod";
import { altHandlers } from "./alt/registry";
import { AltUnavailable } from "./alt/types";
import { documentVersions, readDocument } from "./store";

const json = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const documentQuery = z.object({
  source: z.string().min(1).max(80),
  key: z.string().max(400),
});

const versionsQuery = z.object({
  source: z.string().min(1).max(80),
  key: z.string().max(400),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

/**
 * `GET /v1/data` lists the datasets, `GET /v1/data/<dataset>?…` returns one
 * as `{ data, source, asOf, fetchedAt, stale }`, and `GET /v1/data/versions`
 * reads a stored document's archived payloads; `GET /v1/data/document`
 * returns one stored document as is, without fetching.
 */
export async function handleDataRequest(url: URL): Promise<Response> {
  const name = decodeURIComponent(
    url.pathname.slice("/v1/data".length),
  ).replace(/^\//, "");
  if (!name) return json({ datasets: Object.keys(altHandlers).sort() });
  if (name === "document") {
    const query = documentQuery.safeParse(Object.fromEntries(url.searchParams));
    if (!query.success) return json({ detail: "Invalid query" }, 400);
    const stored = await readDocument(query.data.source, query.data.key);
    return stored
      ? json({ value: stored.value, fetchedAt: stored.fetchedAt })
      : json({ detail: "Not stored" }, 404);
  }
  if (name === "versions") {
    const query = versionsQuery.safeParse(Object.fromEntries(url.searchParams));
    if (!query.success) return json({ detail: "Invalid query" }, 400);
    const { source, key, limit } = query.data;
    return json({ versions: await documentVersions(source, key, limit) });
  }
  const handler = Object.hasOwn(altHandlers, name)
    ? altHandlers[name]
    : undefined;
  if (!handler) return json({ detail: "Unknown dataset" }, 404);
  try {
    return json(await handler(url.searchParams));
  } catch (error) {
    if (error instanceof AltUnavailable)
      return json(
        { detail: error.message, transient: error.transient },
        error.status,
      );
    console.error("[markets-relay] dataset failed", {
      dataset: name,
      error: error instanceof Error ? error.message.slice(0, 300) : "unknown",
    });
    return json({ detail: "This data is unavailable right now." }, 502);
  }
}
