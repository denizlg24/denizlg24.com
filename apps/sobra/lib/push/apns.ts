import {
  type ApnsClient,
  createApnsClient,
  parseApnsPrivateKey,
} from "@repo/utils/apns";

import { APP_SCHEME } from "@/lib/config";
import type { Send } from "./send";

let client: ApnsClient | null | undefined;

function apns(): ApnsClient | null {
  if (client !== undefined) return client;
  const keyId = process.env.APNS_KEY_ID?.trim();
  const teamId = process.env.APNS_TEAM_ID?.trim();
  const key = process.env.APNS_PRIVATE_KEY?.trim();
  client =
    keyId && teamId && key
      ? createApnsClient({
          keyId,
          teamId,
          privateKey: parseApnsPrivateKey(key),
        })
      : null;
  return client;
}

export const sendApns: Send = async (device, message) => {
  const sender = apns();
  if (!sender) return { outcome: "failed", detail: "not_configured" };
  const result = await sender.send({
    environment: device.environment ?? "production",
    token: device.address,
    topic: APP_SCHEME,
    pushType: "alert",
    priority: 10,
    collapseId: message.id,
    expiresInSeconds: 24 * 60 * 60,
    payload: {
      aps: {
        alert: { title: message.title, body: message.body },
        sound: "default",
      },
      // expo-notifications reads a remote push's data from `body`.
      body: { href: message.href },
    },
  });
  return {
    outcome:
      result.outcome === "sent"
        ? "sent"
        : result.outcome === "disable"
          ? "gone"
          : "failed",
    detail: result.reason,
  };
};
