import { currentUser, json } from "@/lib/auth";
import { sp500Sectors } from "@/lib/benchmark-sectors";

export const maxDuration = 120;

export async function GET() {
  if (!(await currentUser()))
    return json({ error: "Sign in to view benchmark weights." }, 401);
  try {
    return json(await sp500Sectors());
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Benchmark weights are unavailable.",
      },
      502,
    );
  }
}
