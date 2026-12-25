import { z } from "zod";
import { adminOrigin } from "./admin-origin";

const contributionsSchema = z.object({
  totalContributions: z.number(),
  weeks: z.array(
    z.object({
      contributionDays: z.array(
        z.object({ date: z.string(), contributionCount: z.number() }),
      ),
    }),
  ),
});

const commitSchema = z.object({
  oid: z.string(),
  messageHeadline: z.string(),
  committedDate: z.string(),
  url: z.string(),
  repoName: z.string(),
});
export type Commit = z.infer<typeof commitSchema>;

export interface Contributions {
  total: number;
  days: { date: string; count: number }[];
}

/** GitHub is decoration here, so a failure hides it instead of the page. */
async function read<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  if (process.env.SITE_CONTENT === "sample") return null;
  try {
    const response = await fetch(`${adminOrigin()}${path}`, {
      next: { revalidate: 3_600 },
    });
    if (!response.ok) return null;
    return schema.parse(await response.json());
  } catch {
    return null;
  }
}

export async function getContributions(): Promise<Contributions | null> {
  const data = await read("/api/github/contributions", contributionsSchema);
  if (!data) return null;
  return {
    total: data.totalContributions,
    days: data.weeks
      .flatMap((week) => week.contributionDays)
      .map((day) => ({ date: day.date, count: day.contributionCount })),
  };
}

export async function getRecentCommits(): Promise<Commit[]> {
  return (await read("/api/github/commits", z.array(commitSchema))) ?? [];
}
