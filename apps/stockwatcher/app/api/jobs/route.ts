import { currentUser, json } from "@/lib/auth";
import { jobsEnabled } from "@/lib/jobs/client";
import { activeJob } from "@/lib/jobs/queue";

/** The computation the user is waiting on, with how far it is; null when none is going. */
export async function GET() {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in first." }, 401);
  return json({
    job: jobsEnabled() ? await activeJob(user.id, "compute") : null,
  });
}
