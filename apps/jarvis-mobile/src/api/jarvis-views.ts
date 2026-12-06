import type {
  JarvisPinnedView,
  JarvisPinViewRequest,
  JarvisReorderViewsRequest,
  JarvisView,
} from "@repo/schemas";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { queryClient } from "@/lib/query";

export const pinnedViewsKey = ["jarvis", "views"] as const;

export function usePinnedViews() {
  return useQuery({
    queryKey: pinnedViewsKey,
    queryFn: () => api.request<JarvisPinnedView[]>("jarvis/views"),
    staleTime: 60_000,
  });
}

function replaceInCache(next: JarvisPinnedView) {
  queryClient.setQueryData<JarvisPinnedView[]>(pinnedViewsKey, (current) => {
    if (!current) return [next];
    const index = current.findIndex((view) => view.id === next.id);
    if (index === -1) return [...current, next];
    return current.map((view) => (view.id === next.id ? next : view));
  });
}

export async function pinJarvisView(
  view: JarvisView,
): Promise<JarvisPinnedView> {
  const body: JarvisPinViewRequest = { view };
  const pinned = await api.request<JarvisPinnedView>("jarvis/views", {
    method: "POST",
    body,
  });
  replaceInCache(pinned);
  return pinned;
}

/** Re-composes the view from its stored request on the server. */
export function useRefreshPinnedView() {
  return useMutation({
    mutationFn: (id: string) =>
      api.request<JarvisPinnedView>(`jarvis/views/${id}/refresh`, {
        method: "POST",
      }),
    onSuccess: replaceInCache,
  });
}

export function useUnpinView() {
  return useMutation({
    mutationFn: (id: string) =>
      api.request<{ ok: true }>(`jarvis/views/${id}`, { method: "DELETE" }),
    onSuccess: (_result, id) =>
      queryClient.setQueryData<JarvisPinnedView[]>(pinnedViewsKey, (current) =>
        current?.filter((view) => view.id !== id),
      ),
  });
}

export function useReorderViews() {
  return useMutation({
    mutationFn: (ids: string[]) => {
      const body: JarvisReorderViewsRequest = { ids };
      return api.request<JarvisPinnedView[]>("jarvis/views/order", {
        method: "PUT",
        body,
      });
    },
    onSuccess: (views) => queryClient.setQueryData(pinnedViewsKey, views),
  });
}
