import { JarvisNative } from "@modules/jarvis-native";
import type { DashboardToday } from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const todayKey = ["today"] as const;

/** The Today, board todos, next class and budget widgets all read this payload. */
export function useToday() {
  return useQuery({
    queryKey: todayKey,
    queryFn: async () => {
      const today = await api.request<DashboardToday>("dashboard/today");
      JarvisNative?.setToday(JSON.stringify(today));
      return today;
    },
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
  });
}
