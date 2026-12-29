import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import { fundRegions } from "@/lib/funds";
import { fundSymbols, listedFunds } from "@/lib/funds-data";

export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view this data." }, 401);
  const params = new URL(request.url).searchParams;
  if (params.has("symbols")) return json(await fundSymbols());
  const region = fundRegions.find(
    (item) => item === (params.get("region") ?? "europe"),
  );
  if (!region) return json({ error: "Unknown region." }, 400);
  try {
    return json(await listedFunds(region));
  } catch (error) {
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json({ error: "The fund list is unavailable right now." }, 502);
  }
}
