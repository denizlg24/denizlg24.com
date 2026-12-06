import { workHoursOverviewSchema } from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const hoursKeys = { overview: ["hours"] as const };

export function useOverview(enabled = true) {
  return useQuery({
    queryKey: hoursKeys.overview,
    enabled,
    queryFn: async ({ signal }) =>
      workHoursOverviewSchema.parse(await api.request("hours", { signal })),
  });
}
