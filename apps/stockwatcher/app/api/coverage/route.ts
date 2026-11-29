import { currentUser, json } from "@/lib/auth";
import { coverage } from "@/lib/coverage";
import { symbolPattern } from "@/lib/universes";

export async function GET(request: Request) {
  if (!(await currentUser()))
    return json({ error: "Sign in to view security data." }, 401);
  const symbol = (
    new URL(request.url).searchParams.get("symbol") ?? ""
  ).toUpperCase();
  if (!symbolPattern.test(symbol))
    return json({ error: "Choose a valid symbol." }, 400);
  return json(await coverage(symbol));
}
