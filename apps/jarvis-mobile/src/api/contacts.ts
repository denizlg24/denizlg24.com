import type { ContactListResponse } from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export function useContacts() {
  return useQuery({
    queryKey: ["contacts"],
    queryFn: () => api.request<ContactListResponse>("contacts"),
  });
}
