import type { SafeNotificationEvent } from "@repo/schemas/cloud";
import type {
  AccessToken,
  NotificationChannelStatus,
  NotificationMatrix,
} from "@repo/schemas/platform";
import { createQuery } from "./platform-store";
import { accessTokens, notifications } from "./settings-api";

export const SINGLE = "_";
export const HISTORY_LIMIT = 100;

export const accessTokensQuery = createQuery<AccessToken[]>(() =>
  accessTokens.list(),
);

export const notificationChannelsQuery = createQuery<
  NotificationChannelStatus[]
>(() => notifications.channels());

export const notificationPreferencesQuery = createQuery<NotificationMatrix>(
  () => notifications.preferences(),
);

export const notificationHistoryQuery = createQuery<SafeNotificationEvent[]>(
  () => notifications.history(HISTORY_LIMIT),
);
