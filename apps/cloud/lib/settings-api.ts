import { sendRequest } from "@repo/cloud-ui/api-client";
import { isApiError } from "@repo/cloud-ui/api-error";
import type {
  NotificationChannel,
  NotificationDelivery,
  SafeNotificationEvent,
} from "@repo/schemas/cloud";
import {
  type AccessToken,
  accessTokenListSchema,
  type CreateAccessTokenRequest,
  type CreatedAccessToken,
  createdAccessTokenSchema,
  type NotificationChannelStatus,
  type NotificationMatrix,
  notificationChannelListSchema,
  notificationHistorySchema,
  notificationPreferencesSchema,
  PLATFORM_API_PREFIX,
  PLATFORM_CALLER_HEADER,
  type PutNotificationPreferencesRequest,
  testNotificationResultSchema,
} from "@repo/schemas/platform";
import type { z } from "zod";

/** The console's settings API: personal access tokens and notifications (plan 042 B2). */

const CALLER_HEADERS = { [PLATFORM_CALLER_HEADER]: "portal" };

async function request<T extends z.ZodType>(
  schema: T,
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT";
    body?: object;
    query?: Record<string, number>;
  } = {},
): Promise<z.output<T>> {
  const response = await sendRequest(`${PLATFORM_API_PREFIX}${path}`, {
    ...options,
    headers: CALLER_HEADERS,
  });
  return schema.parse(await response.json());
}

export const NOTIFICATIONS_NOT_CONFIGURED = "NOTIFICATIONS_NOT_CONFIGURED";

/** The host runs no notification dispatcher: channels and test sends answer this. */
export function isNotificationsNotConfigured(error: unknown): boolean {
  return isApiError(error) && error.code === NOTIFICATIONS_NOT_CONFIGURED;
}

export const accessTokens = {
  list: async (): Promise<AccessToken[]> =>
    (await request(accessTokenListSchema, "/accessTokens")).value,
  create: (body: CreateAccessTokenRequest): Promise<CreatedAccessToken> =>
    request(createdAccessTokenSchema, "/accessTokens", {
      method: "POST",
      body,
    }),
  revoke: async (id: string): Promise<void> => {
    await sendRequest(
      `${PLATFORM_API_PREFIX}/accessTokens/${encodeURIComponent(id)}`,
      { method: "DELETE", headers: CALLER_HEADERS },
    );
  },
};

export const notifications = {
  channels: async (): Promise<NotificationChannelStatus[]> =>
    (await request(notificationChannelListSchema, "/notifications/channels"))
      .value,
  preferences: async (): Promise<NotificationMatrix> =>
    (await request(notificationPreferencesSchema, "/notifications/preferences"))
      .matrix,
  /** Merges the named cells and answers the full matrix. */
  updatePreferences: async (
    matrix: PutNotificationPreferencesRequest["matrix"],
  ): Promise<NotificationMatrix> =>
    (
      await request(
        notificationPreferencesSchema,
        "/notifications/preferences",
        { method: "PUT", body: { matrix } },
      )
    ).matrix,
  test: async (channel: NotificationChannel): Promise<NotificationDelivery[]> =>
    (
      await request(testNotificationResultSchema, "/notifications/test", {
        method: "POST",
        body: { channel },
      })
    ).deliveries,
  history: async (limit: number): Promise<SafeNotificationEvent[]> =>
    (
      await request(notificationHistorySchema, "/notifications/history", {
        query: { limit },
      })
    ).value,
};
