import { useWatchlists, useWidgetQuotes } from "@/api/markets";
import { useToday } from "@/api/today";
import { HoursSync } from "@/features/hours/native/hours-sync";
import { NotificationsSync } from "@/features/notifications/notifications-sync";
import { SpotlightSync } from "@/features/spotlight/spotlight-sync";

/**
 * Keeps the Today, board, next class and budget widgets (one payload) and the
 * watchlist widget fed now that no screen reads them. Queries refetch on
 * foreground through `wireFocus` and on their own interval while active.
 */
function WidgetSync() {
  useToday();
  const watchlists = useWatchlists();
  useWidgetQuotes(watchlists.data?.[0]?.tickers ?? []);
  return null;
}

/** Every headless writer: widgets, Live Activity, reminders, notifications, Spotlight. */
export function BackgroundSync() {
  return (
    <>
      <WidgetSync />
      <HoursSync />
      <NotificationsSync />
      <SpotlightSync />
    </>
  );
}
