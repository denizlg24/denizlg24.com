import type { NoteSummaryListResponse } from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export function useNotes() {
  return useQuery({
    queryKey: ["notes", ""],
    queryFn: async () =>
      (
        await api.request<NoteSummaryListResponse>("notes", {
          query: { summary: 1, limit: 60 },
        })
      ).notes,
  });
}
