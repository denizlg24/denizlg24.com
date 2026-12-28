import {
  focusManager,
  notifyManager,
  onlineManager,
  QueryClient,
} from "@tanstack/react-query";
import { AppState } from "react-native";
import { ApiError } from "./errors";

// Timers can stall in React Native until the next native event, so results go
// out on a microtask instead of React Query's setTimeout.
notifyManager.setScheduler(queueMicrotask);
onlineManager.setOnline(true);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) =>
        count < 2 && !(error instanceof ApiError && error.status < 500),
    },
    mutations: { retry: 0 },
  },
});

export function wireFocus() {
  const subscription = AppState.addEventListener("change", (state) => {
    focusManager.setFocused(state === "active");
  });
  return () => subscription.remove();
}

const SETTLES_MS = [900, 2500];
let pending: ReturnType<typeof setTimeout>[] = [];

/**
 * The server answers a write first and reworks totals, categories and alerts
 * after, so everything is read again now and once more when that is done.
 */
export function refreshAll() {
  for (const timer of pending) clearTimeout(timer);
  void queryClient.invalidateQueries();
  pending = SETTLES_MS.map((wait) =>
    setTimeout(() => void queryClient.invalidateQueries(), wait),
  );
}
