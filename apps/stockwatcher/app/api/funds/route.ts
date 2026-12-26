import { AltUnavailable } from "@/lib/alt/types";
import { currentUser, json } from "@/lib/auth";
import { europeFunds } from "@/lib/funds-data";

export async function GET() {
  if (!(await currentUser()))
    return json({ error: "Sign in to view this data." }, 401);
  try {
    return json(await europeFunds());
  } catch (error) {
    if (error instanceof AltUnavailable)
      return json({ error: error.message }, error.status);
    return json({ error: "The fund list is unavailable right now." }, 502);
  }
}
