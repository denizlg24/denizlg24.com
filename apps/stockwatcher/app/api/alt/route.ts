import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import { mayReadDataset } from "@/lib/licensed-data";
import { relayDatasetResponse } from "@/lib/relay-datasets";

const datasetPattern = /^[a-z0-9]+(\.[a-z0-9]+)+$/;

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in to view this data." }, 401);
  const params = new URL(request.url).searchParams;
  const dataset = params.get("dataset") ?? "";
  if (!datasetPattern.test(dataset))
    return json({ error: "Unknown dataset." }, 404);
  if (!mayReadDataset(user, dataset))
    return json({ error: "This data is not available to you." }, 403);
  params.delete("dataset");
  try {
    const response =
      dataset === "market.indicators" || dataset === "market.sectors"
        ? await fetch(`http://127.0.0.1:3124/${dataset}?${params}`, {
            cache: "no-store",
          })
        : await relayDatasetResponse(dataset, params);
    const body: unknown = await response.json().catch(() => null);
    if (response.ok) return json(body);
    const detail =
      body && typeof body === "object" && "detail" in body
        ? String(body.detail)
        : "This data is unavailable right now.";
    return json(
      { error: detail },
      response.status === 401 ? 502 : response.status,
    );
  } catch (error) {
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json({ error: "The markets relay did not respond." }, 502);
  }
}
